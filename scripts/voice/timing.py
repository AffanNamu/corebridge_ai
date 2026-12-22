"""How far the speech model's own times are from the sounds one hears.

Speaks a list of sounds and moves the model's times against the recording: the shift with the most energy inside the
vowels, the most silence inside p and b and the most hiss inside s and sh is the real one. `soundLead` in
apps/mobile/lib/core/voice/lips.dart is what this measured.

  python timing.py <model_quantized.onnx> <voices.bin> <voices.json> <sounds.json>

sounds.json: {"<voice>": ["<sounds of a sentence>", ...]}. Needs numpy and onnxruntime.
"""
import json
import sys
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import onnxruntime as ort

FRAME, RATE, HOP = 0.025, 24000, 120


def main():
    model, voices, about, sentences = sys.argv[1:]
    about = json.load(open(about))
    alphabet, names = about['sounds'], about['names']
    styles = np.fromfile(voices, np.float16).reshape(len(names), about['rows'], 256).astype(np.float32)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    session = ort.InferenceSession(model, options)

    def one(job):
        voice, text = job
        ids = [0] + [alphabet[c] for c in text] + [0]
        style = styles[names.index(voice)][min((len(ids) - 2) // about['step'], about['rows'] - 1)][None]
        wave, lengths = session.run(['waveform', 'durations'], {'input_ids': np.array([ids], np.int64), 'style': style, 'speed': np.ones(1, np.float32)})
        wave, lengths = wave.ravel(), np.maximum(1, np.round(lengths.ravel()))
        assert wave.size == lengths.sum() * RATE * FRAME, 'the lengths no longer add up to the sound'
        at = np.concatenate([[0], np.cumsum(lengths)]) * FRAME
        n = len(wave) // HOP
        power = np.abs(np.fft.rfft(np.lib.stride_tricks.sliding_window_view(np.pad(wave, (240, 240)), 480)[::HOP][:n] * np.hanning(480))) ** 2
        hiss, loud = (np.log10(p.sum(1) + 1e-6) for p in (power[:, 90:], power))
        hiss, loud = hiss - hiss.mean(), loud - loud.mean()
        kinds = (('hiss', 'sʃʧ', hiss), ('stop', 'pb', -loud), ('vowel', 'AIOWaæɑɔiu', loud))
        return [(kind, at[i + 1], at[i + 2], curve) for i, c in enumerate(text) for kind, which, curve in kinds if c in which]

    jobs = [(v, s) for v, texts in json.load(open(sentences)).items() for s in texts]
    with ThreadPoolExecutor(4) as pool:
        found = [x for r in pool.map(one, jobs) for x in r]
    for kind in ('hiss', 'stop', 'vowel'):
        mean = {}
        for shift in range(-120, 61, 15):
            parts = [c[max(0, int((a + shift / 1000) * RATE / HOP)):max(1, int((b + shift / 1000) * RATE / HOP))] for k, a, b, c in found if k == kind]
            mean[shift] = float(np.mean([p.mean() for p in parts if len(p)]))
        print(f'{kind:6}{sum(k == kind for k, *_ in found):4} sounds, heard {max(mean, key=mean.get):+d} ms from the model\'s time')


main()
