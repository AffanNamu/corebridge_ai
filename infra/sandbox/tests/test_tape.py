"""The old-tape look (infra/sandbox/handler.py, _tape): the same picture every time, greys without a tint, soft colour, sound
kept, a file that stays small, and the clean video when something fails. Needs NumPy and ffmpeg.

  python -m unittest discover infra/sandbox/tests
"""
import os
import subprocess
import sys
import tempfile
import time
import types
import unittest

sys.modules.setdefault("runpod", types.ModuleType("runpod"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import handler as H  # noqa: E402
import numpy as np  # noqa: E402

W, HH = 640, 480


def play(picture, kind="tape", index=0):
    t = H.TAPES[kind]
    return H.tape_frame(picture, index, t, H._tape_filters(W + 64, 14.318 * 640 / 754, t)).astype(float)


def film(folder, seconds=2, size="1280x720", sound=True):
    out = f"{folder}/out.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc2=s={size}:r=30:d={seconds}",
                    *(["-f", "lavfi", "-i", f"sine=440:d={seconds}"] if sound else []), "-pix_fmt", "yuv420p", out], check=True)
    return out


class Picture(unittest.TestCase):
    def test_the_same_moment_is_the_same_picture_and_the_next_has_other_grain(self):
        x = np.random.default_rng(1).integers(0, 255, (HH, W, 3), dtype=np.uint8)
        for kind in H.TAPES:
            self.assertTrue((play(x, kind, 5) == play(x, kind, 5)).all(), kind)
            self.assertFalse((play(x, kind, 5) == play(x, kind, 6)).all(), kind)

    def test_grey_stays_grey_and_as_bright(self):
        for level in (20, 128, 235):
            y = play(np.full((HH, W, 3), level, np.uint8))[: HH - 20]
            r, g, b = y.reshape(-1, 3).mean(0)
            self.assertLess(max(r, g, b) - min(r, g, b), 9, level)
            self.assertLess(abs(y.mean() - level), 16, level)

    def test_colour_smears_and_arrives_late_while_edges_of_light_stay(self):
        x = np.full((HH, W, 3), 60, np.uint8)
        x[:, 300:340] = (190, 20, 20)
        red = np.mean([play(x, "tape", i)[: HH - 20] for i in range(6)], axis=0).mean(0)
        red = red[:, 0] - red[:, 2]
        centre = float((red.clip(0) * np.arange(W)).sum() / red.clip(0).sum())
        self.assertGreater(centre, 321)  # 319.5 in the clean picture
        self.assertGreater(int((red > red.max() * 0.3).sum()), 42)  # 40 columns were red
        light = np.zeros((HH, W, 3), np.uint8)
        light[:, 320:] = 200
        step = np.mean([play(light, "tape", i)[: HH - 20] for i in range(6)], axis=0).mean(0).mean(1)
        self.assertLess(step[312], 30)
        self.assertGreater(step[330], 170)

    def test_more_wear_more_change(self):
        x = np.full((HH, W, 3), 120, np.uint8)
        x[100:380, 200:440] = (40, 90, 160)
        change = [np.abs(play(x, k)[: HH - 20] - x[: HH - 20]).mean() for k in ("tape_light", "tape", "tape_worn")]
        self.assertEqual(change, sorted(change))


class Video(unittest.TestCase):
    def test_size_length_and_sound_stay_and_the_file_is_not_huge(self):
        with tempfile.TemporaryDirectory() as d:
            for size in ("1280x720", "720x1280"):
                out = film(d, 2, size)
                made = H._tape(d, "out.mp4", "tape_worn", 30, time.time() + 120)
                self.assertEqual((made.get("look"), made.get("frames")), ("tape_worn", 60), made)
                facts = H._probe(out)
                self.assertEqual(f"{facts['width']}x{facts['height']}", size)
                self.assertAlmostEqual(facts["seconds"], 2, delta=0.1)
                sound = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_name", "-of", "csv=p=0", out], capture_output=True, text=True)
                self.assertEqual(sound.stdout.strip(), "aac")
                self.assertLess(os.path.getsize(out), 8000 / 8 * 1000 * 2 * 1.6)

    def test_a_silent_video_works_and_a_failure_keeps_the_clean_one(self):
        with tempfile.TemporaryDirectory() as d:
            out = film(d, 1, sound=False)
            self.assertNotIn("error", H._tape(d, "out.mp4", "tape", 30, time.time() + 60))
            clean = open(out, "rb").read()
            self.assertIn("error", H._tape(d, "out.mp4", "tape", 30, time.time() - 1))
            self.assertEqual(open(out, "rb").read(), clean)

    def test_only_a_known_look_is_given_and_a_failed_one_is_still_compressed(self):
        with tempfile.TemporaryDirectory() as d:
            film(d, 1)
            seen = []
            self.assertEqual(H._finish_look({"tape": "x; rm"}, d, 30, "film", time.time() + 90, lambda s: seen.append(s))[1], None)
            compression, tape = H._finish_look({"tape": "tape"}, d, 30, "film", time.time() + 90, lambda s: seen.append(s))
            self.assertEqual((compression["skipped"], tape["look"]), ("tape", "tape"))
            real, H._tape = H._tape, lambda *a: {"error": "no"}
            try:
                compression, tape = H._finish_look({"tape": "tape"}, d, 30, "film", time.time() + 90, lambda s: seen.append(s))
            finally:
                H._tape = real
            self.assertEqual(tape, {"error": "no"})
            self.assertNotEqual(compression.get("skipped"), "tape")


if __name__ == "__main__":
    unittest.main()
