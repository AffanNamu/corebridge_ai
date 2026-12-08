"""ARO Sound and the frame check (infra/sandbox/handler.py): effects, music beds, ducking, the loudness master, caption
timing and lines, and the pre-render frame check. Needs NumPy and ffmpeg; the frame check also needs Playwright's
Chromium (skipped without it). Run in the sandbox image (.github/workflows/sandbox-image.yml) or locally:

  python -m unittest discover infra/sandbox/tests
"""
import os
import sys
import tempfile
import types
import unittest
import wave

sys.modules.setdefault("runpod", types.ModuleType("runpod"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import handler as H  # noqa: E402
import numpy as np  # noqa: E402

R = H.SOUND_RATE


def read_wav(path):
    with wave.open(path) as w:
        x = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32) / 32767
        return x.reshape(-1, w.getnchannels()).T, w.getframerate()


def fake_voice(seconds, rate=H.VOICE_RATE):
    """Syllable-like bursts (a 180 Hz tone switched at 4 Hz), silent between sentences."""
    t = np.arange(int(seconds * rate)) / rate
    on = ((np.sin(2 * np.pi * 4 * t) > 0) & ((t % 3) < 2.2)).astype(np.float32)
    return (0.3 * np.sin(2 * np.pi * 180 * t) * on).astype(np.float32)


class Effects(unittest.TestCase):
    def test_every_effect_is_short_finite_and_normalised(self):
        for kind in H.SOUND_CUES:
            x = H.sound_effect(kind, 1.0)
            self.assertTrue(np.isfinite(x).all(), kind)
            self.assertAlmostEqual(float(np.abs(x).max()), 1.0, places=3, msg=kind)
            self.assertLessEqual(len(x) / R, 3.0, kind)
        self.assertAlmostEqual(len(H.sound_effect("riser", 0.8)) / R, 0.8, places=2)
        with self.assertRaises(ValueError):
            H.sound_effect("explosion")

    def test_effects_are_deterministic(self):
        self.assertTrue(np.array_equal(H.sound_effect("whoosh", seed=3), H.sound_effect("whoosh", seed=3)))


class Beds(unittest.TestCase):
    def test_every_bed_is_stereo_at_its_level_and_fades(self):
        for name in H.SOUND_BEDS:
            x = H.music_bed(name, 12, 1)
            self.assertEqual(x.shape, (2, 12 * R), name)
            self.assertTrue(np.isfinite(x).all(), name)
            self.assertAlmostEqual(float(np.sqrt((x ** 2).mean())), H.BED_RMS, places=3, msg=name)
            self.assertLess(float(np.abs(x[:, :50]).max()), 0.01, f"{name} starts from silence")
            self.assertLess(float(np.abs(x[:, -50:]).max()), 0.01, f"{name} ends in silence")
        with self.assertRaises(ValueError):
            H.music_bed("polka", 5)

    def test_the_loop_has_no_click_where_it_repeats(self):
        bpm = H.BED_PLANS["calm"][0]
        loop = int(round(32 * 60.0 / bpm * R))
        x = H.music_bed("calm", loop / R * 2 + 4, 0)[0]
        jumps = np.abs(np.diff(x))
        self.assertLess(float(jumps[loop - 3:loop + 3].max()), float(np.percentile(jumps, 99.9)) * 2 + 1e-4)

    def test_drums_come_in_after_two_bars(self):
        bars2 = int(8 * 60.0 / H.BED_PLANS["drive"][0] * R)
        quiet = H.music_bed("drive", 20, 0)
        _, drums = H._bed_loop("drive", 0)
        self.assertGreater(float(np.abs(drums).max()), 0)
        early = float(np.sqrt((quiet[:, bars2 // 2:bars2 - 1000] ** 2).mean()))
        later = float(np.sqrt((quiet[:, bars2 + 1000:2 * bars2] ** 2).mean()))
        self.assertGreater(later, early, "the drums make the bed fuller once they come in")


class Mix(unittest.TestCase):
    def test_voice_music_and_effects_are_ducked_and_mastered(self):
        d = tempfile.mkdtemp()
        H._write_wav(f"{d}/voiceover.wav", fake_voice(9), H.VOICE_RATE)
        cues = [{"kind": "hit", "at": 0.05}, {"kind": "whoosh", "at": 2.4}, {"kind": "riser", "at": 8.0, "seconds": 1.2},
                {"kind": "chime", "at": 8.1}, {"kind": "nope", "at": 1}, {"kind": "pop", "at": 99}]
        facts = H.mix_sound(d, 11.0, "voiceover.wav", 0.3, "pulse", cues, 5)
        self.assertEqual(facts["music"], "pulse")
        self.assertEqual(facts["effects"], 4, "unknown kinds and cues after the end are skipped")
        self.assertTrue(facts["voice"])
        self.assertEqual(facts["ducking_db"], H.DUCK_DB)
        self.assertAlmostEqual(facts["lufs"], H.TARGET_LUFS, delta=0.6)
        self.assertLessEqual(facts["true_peak"], H.TARGET_TP + 0.3)
        x, rate = read_wav(f"{d}/sound.wav")
        self.assertEqual((x.shape[0], rate), (2, R))
        self.assertAlmostEqual(x.shape[1] / R, 11.0, delta=0.05)

    def test_the_music_dips_under_the_voice(self):
        n = 6 * R
        voice = np.zeros(n, dtype=np.float32)
        voice[2 * R:4 * R] = 0.2 * np.sin(2 * np.pi * 200 * np.arange(2 * R) / R)
        g = H._duck_gain(voice, n)
        self.assertAlmostEqual(float(g[R]), 1.0, places=2)
        self.assertAlmostEqual(float(g[3 * R]), 10 ** (H.DUCK_DB / 20), places=2)
        self.assertGreater(float(g[int(5.5 * R)]), 0.9, "back up after the voice stops")
        self.assertLess(float(g[2 * R - int(0.005 * R)]), 0.99, "starts to dip just before the word")

    def test_music_only(self):
        d = tempfile.mkdtemp()
        facts = H.mix_sound(d, 6.0, bed="calm", cues=[{"kind": "pop", "at": 1.0}])
        self.assertNotIn("voice", facts)
        self.assertNotIn("ducking_db", facts)
        self.assertAlmostEqual(facts["lufs"], H.TARGET_LUFS, delta=0.6)


@unittest.skipUnless(os.path.isfile(f"{H.VOICE_DIR}/aro_wm_det.onnx"), "needs the watermark models (sandbox image)")
class Mark(unittest.TestCase):
    def test_the_whole_mix_carries_the_mark(self):
        d = tempfile.mkdtemp()
        H.mix_sound(d, 8.0, bed="bright", cues=[{"kind": "hit", "at": 0.05}, {"kind": "chime", "at": 7.0}])
        path = f"{d}/sound.wav"
        before = H.detect_watermark(H._read_audio(path, H.WM_RATE), H.WM_RATE)
        self.assertFalse(before["aro"], before)
        H._mark_mix(path)
        after = H.detect_watermark(H._read_audio(path, H.WM_RATE), H.WM_RATE)
        self.assertTrue(after["aro"], after)
        x, rate = read_wav(path)
        self.assertEqual((x.shape[0], rate), (2, R))
        self.assertAlmostEqual(x.shape[1] / R, 8.0, delta=0.05)


class Captions(unittest.TestCase):
    TIMELINE = [{"text": "Why do three clinics never close at night?", "start": 0.0, "end": 2.4},
                {"text": "Because the sun, stored in batteries, keeps every light on.", "start": 2.7, "end": 6.2},
                {"text": "太阳能让诊所整夜开放，护士轮班工作。", "start": 6.5, "end": 9.0}]

    def test_words_fill_each_sentence_in_order(self):
        words = H.word_times(self.TIMELINE, 0.3)
        self.assertEqual(words[0]["w"], "Why")
        self.assertAlmostEqual(words[0]["start"], 0.3, places=2)
        self.assertAlmostEqual(words[7]["end"], 2.7, places=2, msg="night? ends with its sentence")
        self.assertTrue(all(a["end"] <= b["start"] + 1e-6 for a, b in zip(words, words[1:])))
        self.assertGreater(words[1]["end"] - words[1]["start"], 0)
        long, short = words[3], words[1]          # "clinics" takes longer to say than "do"
        self.assertGreater(long["end"] - long["start"], short["end"] - short["start"])
        cjk = [w for w in words if w["s"] == 2]
        self.assertEqual(cjk[0]["w"], "太")

    def test_lines_keep_to_sentences_and_commas(self):
        lines = H.caption_lines(H.word_times(self.TIMELINE, 0.3), "16:9", 10)
        texts = [" ".join(w["w"] for w in line["words"]) for line in lines]
        self.assertIn("Because the sun,", texts)
        self.assertFalse(any("night? Because" in t for t in texts), "a line never spans two sentences")
        self.assertTrue(all(a["end"] <= b["start"] for a, b in zip(lines, lines[1:])), "lines never overlap")
        self.assertTrue(all(0 <= w["at"] <= line["end"] - line["start"] for line in lines for w in line["words"]))
        vertical = H.caption_lines(H.word_times(self.TIMELINE, 0.3), "9:16", 10)
        self.assertTrue(all(len(line["words"]) <= 4 for line in vertical if not H._CJK.search(line["words"][0]["w"])))

    def test_captions_go_into_the_composition(self):
        lines = H.caption_lines(H.word_times(self.TIMELINE, 0.3), "16:9", 10)
        html = '<div id="root" data-duration="10">\n<!--aro:captions-->\n</div>'
        out, n = H.add_captions(html, lines)
        self.assertEqual(n, len(lines))
        self.assertIn('class="has-cap"', out)
        self.assertIn('<div class="clip cap" data-start="0.24"', out)
        self.assertIn('data-track-index="1"', out)
        self.assertIn("太</span><span", out, "CJK characters are not spaced")
        self.assertEqual(H.add_captions('<div id="root">', lines), ('<div id="root">', 0), "no mark, no captions")
        self.assertIn("&lt;b&gt;", H.add_captions(html, [{"start": 0, "end": 1, "words": [{"w": "<b>", "at": 0}]}])[0])


COMPOSITION = """<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; } #root { position: relative; width: 1920px; height: 1080px; overflow: hidden; background: #111; color: #eee; font-family: sans-serif; }
#root > section.beat { position: absolute; inset: 0; display: grid; place-items: center; padding: 0 160px; box-sizing: border-box; }
#root.has-cap > section.beat { padding-bottom: 190px; }
.stack { display: flex; flex-direction: column; gap: 30px; } .display { margin: 0; font-size: 150px; line-height: 1.04; }
#root > .cap { position: absolute; left: 0; right: 0; margin: 0 auto; bottom: 70px; width: max-content; font-size: 50px; }
</style></head><body>
<div id="root" data-composition-id="root" data-start="0" data-duration="6" data-width="1920" data-height="1080">
<section class="clip beat" data-start="0" data-duration="3" data-track-index="0"><div class="stack"><h1 class="display" style="font-size:300px;white-space:nowrap">Antidisestablishmentarianism</h1></div></section>
<section class="clip beat" data-start="3" data-duration="3" data-track-index="0"><div class="stack"><h1 class="display">Fits</h1></div></section>
<!--aro:captions-->
</div></body></html>"""


@unittest.skipUnless(os.path.isdir(H.BROWSERS), "needs Playwright's Chromium")
class FrameCheck(unittest.TestCase):
    def test_text_off_the_frame_is_shrunk_to_fit(self):
        d = tempfile.mkdtemp()
        with open(f"{d}/index.html", "w") as f:
            f.write(COMPOSITION)
        report = H.check_frames(d, __import__("time").time() + 300)
        self.assertNotIn("error", report, report)
        self.assertEqual(report["scenes"], 2)
        self.assertGreaterEqual(report["found"], 1)
        self.assertGreaterEqual(report["fixes"], 1)
        self.assertEqual(report["left"], [])
        with open(f"{d}/index.html") as f:
            html = f.read()
        self.assertTrue(html.startswith("<!doctype html>"))
        self.assertNotIn("data-qa", html, "the check leaves no marks")
        self.assertRegex(html, r"font-size: ?\d+px")
        self.assertIn('data-start="3"', html)

    def test_a_clean_composition_is_left_untouched(self):
        d = tempfile.mkdtemp()
        clean = COMPOSITION.replace("Antidisestablishmentarianism", "Short")
        with open(f"{d}/index.html", "w") as f:
            f.write(clean)
        report = H.check_frames(d, __import__("time").time() + 300)
        self.assertEqual((report["found"], report["fixes"], report["left"]), (0, 0, []))
        with open(f"{d}/index.html") as f:
            self.assertEqual(f.read(), clean)

    def test_composition_facts(self):
        self.assertEqual(H._composition_facts(COMPOSITION.replace('class="clip beat"', 'class="clip beat k-title"')),
                         ("16:9", 6.0, [(0.0, 3.0), (3.0, 3.0)]))


if __name__ == "__main__":
    unittest.main()
