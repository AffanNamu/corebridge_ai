#!/usr/bin/env python3
"""Makes the examples mouth_train.py learns from: ARO's own voices say sentences, and a large model moves a face to them.

  python mouth_examples.py <jobs.json> <folder with models> <Kokoro model> <output folder> [part of]

jobs.json: a list of {"sounds", "voice", "rate", "accent"}: the sounds of a sentence with its accent (sounds.dart), and the
voice as in voices.json. Start it twice with "0 2" and "1 2" to use more of the processor.

The large model is Ditto (https://github.com/antgroup/ditto-talkinghead, Apache-2.0): hubert.onnx, lmdm.onnx and the
settings file v0.4_hubert_cfg_trt_online.pkl of https://huggingface.co/digital-avatar/ditto-talkinghead. Only these three:
its repository also has face finders that are not for commercial use. No picture or recording of a person is needed. About
20 seconds a sentence on a computer without a graphics card. Needs numpy, scipy and onnxruntime.
"""
import json
import os
import pickle
import sys

import numpy as np
import onnxruntime as ort
from scipy.signal import resample_poly

VOICE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../apps/mobile/assets/voice/')
CLIP, OVERLAP, NUMBERS = 80, 10, 265


class Settings(pickle.Unpickler):
    """A pickle can run code; this one may only hold numbers."""

    def find_class(self, module, name):
        if module.split('.')[0] == 'numpy' and name in ('_reconstruct', 'ndarray', 'dtype', 'scalar', '_frombuffer'):
            return super().find_class(module, name)
        raise ValueError((module, name))


def load(file, threads=2):
    o = ort.SessionOptions()
    o.intra_op_num_threads = threads
    return ort.InferenceSession(file, o, providers=['CPUExecutionProvider'])


class Teacher:
    def __init__(self, folder, steps=12):
        self.ears_, self.model, self.steps = load(folder + '/hubert.onnx'), load(folder + '/lmdm.onnx'), steps
        with open(folder + '/v0.4_hubert_cfg_trt_online.pkl', 'rb') as f:
            c = Settings(f).load()['default_kwargs']
        a = np.cos((np.arange(1001) / 1000 + 8e-3) / 1.008 * np.pi / 2) ** 2
        self.kept = np.cumprod(1 - np.clip(1 - a[1:] / a[:-1], 0, 0.999)).astype(np.float32)
        face, first = c['ch_info'], c['ch_info']['x_s_info_lst'][0]
        self.start = np.concatenate([np.ravel(first[k]) - (k == 'scale') for k in ('scale', 'pitch', 'yaw', 'roll', 't', 'exp')]).astype(np.float32)[None]
        self.extra = np.concatenate([face['eye_open_lst'][0][0], face['eye_ball_lst'][0][0], np.ravel(face['sc'])]).astype(np.float32)
        self.limits = np.asarray(c['v_min_max_for_clip'])

    def hear(self, wave):
        n = int(np.ceil(len(wave) / 640))
        p = np.concatenate([np.zeros(6480 - 7 * 640, np.float32), wave, np.zeros(6480, np.float32)])
        out = [self.ears_.run(None, {'input_values': p[i * 640:i * 640 + 6480].reshape(1, -1).astype(np.float32)})[0].reshape(-1, 1024)[-14:-4].reshape(5, 2, 1024).mean(1) for i in range(0, n, 5)]
        return np.concatenate(out)[:n]

    def clip(self, start, heard, rng):
        times = [int(v) for v in np.linspace(-1, 999, self.steps + 1)][::-1]
        x = rng.standard_normal((1, CLIP, NUMBERS)).astype(np.float32)
        for t, then in zip(times[:-1], times[1:]):
            noise, clean = self.model.run(None, {'x': x, 'cond_frame': start, 'cond': heard, 'time_cond': np.array([t], np.int64)})[:2]
            if then < 0:
                return clean[0]
            a, b = self.kept[t], self.kept[then]
            g = np.sqrt((1 - a / b) * (1 - b) / (1 - a))
            x = (clean * np.sqrt(b) + np.sqrt(1 - b - g * g) * noise + g * rng.standard_normal(x.shape)).astype(np.float32)

    def __call__(self, wave, seed):
        """wave: 16,000 a second. Returns 25 a second x 265 numbers of LivePortrait."""
        heard, rng = self.hear(wave), np.random.default_rng(seed)
        mood = np.exp(8 * (np.arange(8) == 4))  # calm
        c = np.concatenate([heard, np.tile(np.concatenate([(mood / mood.sum()).astype(np.float32), self.extra]), (len(heard), 1))], 1)
        out, i = None, 0
        while out is None or len(out) < len(heard):
            q = c[i:i + CLIP]
            q = np.concatenate([q, np.repeat(q[-1:], CLIP - len(q), 0)])[None].astype(np.float32)
            start = self.start.copy()
            if out is not None:
                start[:, :202] = out[len(out) - OVERLAP, :202]
            p = self.clip(start, q, rng)
            if out is None:
                out = p
            else:
                w = np.arange(OVERLAP)[:, None] / OVERLAP
                out = np.concatenate([out[:-OVERLAP], out[-OVERLAP:] * (1 - w) + p[:OVERLAP] * w, p[OVERLAP:]])
            i += CLIP - OVERLAP
        return np.clip(out[:len(heard)], self.limits[0], self.limits[1])


def main():
    jobs, folder, kokoro, to = sys.argv[1:5]
    part, of = map(int, sys.argv[5:7] or (0, 1))
    about = json.load(open(VOICE + 'voices.json'))
    styles = np.fromfile(VOICE + 'voices.bin', np.float16).reshape(len(about['names']), about['rows'], 256).astype(np.float32)
    voice, teacher = load(kokoro), Teacher(folder)
    os.makedirs(to, exist_ok=True)
    for n, job in enumerate(json.load(open(jobs))):
        out = f'{to}/{n:04d}.npz'
        if n % of != part or os.path.exists(out):
            continue
        sounds, mix = [c for c in job['sounds'] if c in about['sounds']], job['voice'].split()
        row = min(about['rows'] - 1, len(sounds) // about['step'])
        style = sum(styles[about['names'].index(mix[k]), row] * (1 if len(mix) == 1 else int(mix[k + 1]) / 10) for k in range(0, len(mix), 2))[None]
        wave, lengths = voice.run(['waveform', 'durations'], {'input_ids': np.array([[0] + [about['sounds'][c] for c in sounds] + [0]], np.int64), 'style': style.astype(np.float32), 'speed': np.array([job['rate']], np.float32)})
        wave = wave.ravel() * min(2, 0.85 / np.abs(wave).max())
        wave = np.concatenate([np.zeros(7200, np.float32), wave, np.zeros(7200, np.float32)])
        motion = teacher(resample_poly(wave, 2, 3).astype(np.float32), n)
        np.savez_compressed(out, sounds=''.join(sounds), lengths=np.maximum(1, np.round(lengths.ravel())) * 0.025, wave=(wave * 32767).astype(np.int16), motion=motion.astype(np.float32), accent=job['accent'])


if __name__ == '__main__':
    main()
