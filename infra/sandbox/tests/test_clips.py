"""ARO Clips (infra/sandbox/handler.py, modes clips_scan and clips_cut): reframing plans, the FFmpeg graph, caption
lines and ASS captions, and (when ffmpeg and the unprivileged `sandbox` user exist, as in the sandbox image) a real
cut of a small made-up video. The scan's models are tested by selftest.py in the image.

  python -m unittest discover infra/sandbox/tests
"""
import json
import os
import pwd
import shutil
import subprocess
import sys
import tempfile
import types
import unittest

sys.modules.setdefault("runpod", types.ModuleType("runpod"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import handler as H  # noqa: E402

W, HT = 1920, 1080
CROP_W = 608  # 1080 * 9 / 16, even


def faces(t0, t1, *centres, size=0.08, step=0.5):
    """Face samples every half second from t0 to t1, each with faces at the given x centres (biggest first)."""
    out, t = [], t0
    while t < t1:
        out.append([round(t, 2), [[c, 0.4, size if i == 0 else size * 0.9, 0.9] for i, c in enumerate(centres)]])
        t += step
    return out


class ReframeTest(unittest.TestCase):
    def test_one_speaker_is_cropped_around_the_face(self):
        shots = H.plan_reframe(100, 120, [], faces(100, 120, 0.7), W, HT)
        self.assertEqual(len(shots), 1)
        s = shots[0]
        self.assertEqual((s["from"], s["to"], s["mode"]), (0.0, 20.0, "crop"))
        self.assertEqual(s["x"] % 2, 0)
        self.assertAlmostEqual((s["x"] + CROP_W / 2) / W, 0.7, delta=0.01)

    def test_window_stays_inside_the_picture(self):
        left = H.plan_reframe(0, 10, [], faces(0, 10, 0.02), W, HT)[0]
        right = H.plan_reframe(0, 10, [], faces(0, 10, 0.99), W, HT)[0]
        self.assertEqual(left["x"], 0)
        self.assertEqual(right["x"], W - CROP_W)

    def test_no_face_and_two_far_apart_faces_are_fitted(self):
        self.assertEqual(H.plan_reframe(0, 10, [], faces(0, 10), W, HT)[0]["mode"], "fit")
        two = H.plan_reframe(0, 10, [], faces(0, 10, 0.2, 0.8), W, HT)
        self.assertEqual(two[0]["mode"], "fit")
        close = H.plan_reframe(0, 10, [], faces(0, 10, 0.45, 0.55), W, HT)
        self.assertEqual(close[0]["mode"], "crop")

    def test_each_shot_gets_its_own_window_and_cuts_are_relative(self):
        f = faces(50, 55, 0.3) + faces(55, 60) + faces(60, 70, 0.8)
        shots = H.plan_reframe(50, 70, [55.0, 60.0, 99.0], f, W, HT)
        self.assertEqual([(s["from"], s["to"], s["mode"]) for s in shots], [(0.0, 5.0, "crop"), (5.0, 10.0, "fit"), (10.0, 20.0, "crop")])
        self.assertLess(shots[0]["x"], shots[2]["x"])

    def test_same_framing_on_both_sides_of_a_cut_is_merged(self):
        shots = H.plan_reframe(0, 10, [5.0], faces(0, 10, 0.5), W, HT)
        self.assertEqual(len(shots), 1)

    def test_face_that_wanders_off_is_fitted(self):
        f = faces(0, 3, 0.1) + faces(3, 6, 0.5) + faces(6, 10, 0.9)
        self.assertEqual(H.plan_reframe(0, 10, [], f, W, HT)[0]["mode"], "fit")

    def test_vertical_source_is_shown_whole(self):
        shots = H.plan_reframe(0, 10, [], faces(0, 10, 0.5), 1080, 1920)
        self.assertEqual(shots[0]["mode"], "fit")

    def test_filter_graph(self):
        shots = [{"from": 0, "to": 5, "mode": "crop", "x": 100}, {"from": 5, "to": 8, "mode": "fit", "x": 0},
                 {"from": 8, "to": 12, "mode": "crop", "x": 900}]
        g = H.reframe_filter(shots, W, HT, 59.94, "captions.ass")
        self.assertIn("fps=30", g)
        self.assertIn(f"crop={CROP_W}:1080:'if(lt(t,5.000),100,900)':0", g)
        self.assertIn("enable='between(t,0.000,4.999)+between(t,8.000,11.999)'", g)
        self.assertIn("ass=captions.ass", g)
        self.assertTrue(g.endswith("format=yuv420p[v]"))
        only_crop = H.reframe_filter(shots[:1], W, HT, 25, "")
        self.assertNotIn("boxblur", only_crop)
        self.assertIn("fps=25", only_crop)
        only_fit = H.reframe_filter(shots[1:2], W, HT, 30, "")
        self.assertNotIn("crop=608", only_fit)
        self.assertIn("boxblur", only_fit)

    def test_parse_cuts(self):
        text = "frame:41  pts:41  pts_time:1.36667\nlavfi.scene_score=0.6\nframe:90 pts:90 pts_time:3\n"
        self.assertEqual(H.parse_cuts(text, 100), [101.367, 103.0])


class CaptionTest(unittest.TestCase):
    WORDS = [["Welcome", 0.0, 0.3], ["back", 0.3, 0.7], ["to", 0.7, 0.9], ["the", 0.9, 1.1], ["channel.", 1.1, 1.4],
             ["Today", 2.4, 2.6], ["{I}", 2.6, 2.8], ["\\want", 2.8, 3.0]]

    def test_chunks_break_at_three_words_sentences_and_pauses(self):
        chunks = H.caption_chunks(self.WORDS)
        self.assertEqual([[w[0] for w in c["words"]] for c in chunks],
                         [["Welcome", "back", "to"], ["the", "channel."], ["Today", "I", "want"]])
        self.assertEqual((chunks[0]["start"], chunks[0]["end"]), (0.0, 0.9))

    def test_long_words_make_shorter_lines(self):
        chunks = H.caption_chunks([["Internationalisation", 0, 1], ["matters", 1, 2], ["a lot", 2, 3]])
        self.assertEqual(len(chunks[0]["words"]), 1)

    def test_scripts_without_spaces(self):
        words = [[ch, i * 0.2, i * 0.2 + 0.2] for i, ch in enumerate("我们今天学习一个新的方法")]
        chunks = H.caption_chunks(words, "zh")
        self.assertGreater(len(chunks[0]["words"]), 3)
        ass = H.build_ass(words, "zh", 3)
        self.assertIn("我{\\c&HFFFFFF&}们今天学", ass.replace("{\\c&H0014FF39&}", ""))

    def test_ass_has_one_event_per_word_with_the_spoken_word_highlighted(self):
        ass = H.build_ass(self.WORDS, "en", 4)
        self.assertIn("PlayResX: 1080", ass)
        self.assertIn("Style: Word,Noto Sans,", ass)
        events = [line for line in ass.splitlines() if line.startswith("Dialogue:")]
        self.assertEqual(len(events), len(self.WORDS))
        self.assertTrue(events[0].startswith("Dialogue: 0,0:00:00.00,0:00:00.30,Word"))
        self.assertIn("{\\c&H0014FF39&}Welcome{\\c&HFFFFFF&} back to", events[0])
        self.assertIn("Welcome {\\c&H0014FF39&}back{\\c&HFFFFFF&} to", events[1])
        # The last word of a line stays up through a short pause (0.4 s), then the next line takes over.
        self.assertIn(",0:00:01.10,0:00:01.80,", events[4])
        self.assertNotIn("{I}", ass)
        self.assertNotIn("\\want", ass)

    def test_ass_time(self):
        self.assertEqual(H._ass_time(3725.456), "1:02:05.46")


def _can_cut() -> bool:
    try:
        pwd.getpwnam(H.USER)
    except KeyError:
        return False
    return os.geteuid() == 0 and bool(shutil.which("ffmpeg")) and "subtitles" in subprocess.run(
        ["ffmpeg", "-hide_banner", "-filters"], capture_output=True, text=True).stdout


@unittest.skipUnless(_can_cut(), "needs root, ffmpeg with libass and the sandbox user")
class CutTest(unittest.TestCase):
    def test_cut_makes_a_vertical_captioned_mastered_clip(self):
        root = tempfile.mkdtemp()
        os.chmod(root, 0o755)
        src = f"{root}/src.mp4"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25:duration=12",
                        "-f", "lavfi", "-i", "sine=frequency=220:duration=12:sample_rate=48000", "-af", "volume=0.05",
                        "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", src], check=True)
        os.chmod(src, 0o644)
        saved = {}
        net, https, put = H.FFMPEG_NET, H._https, H._put
        H.FFMPEG_NET = ["-protocol_whitelist", "file,https,tls,tcp,crypto"]
        H._https = lambda u: isinstance(u, str)
        H._put = lambda url, path, ct: saved.__setitem__(url, (shutil.copy(path, f"{root}/{url}"), ct))
        try:
            work = tempfile.mkdtemp(prefix="job-")
            r = H.clips_cut_job({"source_url": src, "start": 2, "end": 9, "cuts": [5.0],
                                 "faces": faces(2, 5, 0.6, size=0.1), "words": [["Hello", 2.2, 2.6], ["world.", 2.6, 3.0], ["Next", 6, 6.4]],
                                 "upload_url": "clip.mp4", "poster_upload_url": "poster.jpg"}, work, 300)
        finally:
            H.FFMPEG_NET, H._https, H._put = net, https, put
        self.assertEqual(r["exit_code"], 0, r.get("output"))
        clip = r["clip"]
        self.assertEqual((clip["width"], clip["height"]), (1080, 1920))
        self.assertAlmostEqual(clip["seconds"], 7, delta=0.15)
        self.assertEqual([s["mode"] for s in clip["shots"]], ["crop", "fit"])
        self.assertTrue(clip["captions"] and clip["poster"])
        self.assertAlmostEqual(clip["sound"]["lufs"], -14, delta=1)
        self.assertEqual(saved["clip.mp4"][1], "video/mp4")
        probe = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name", "-of", "json",
                                           f"{root}/clip.mp4"], capture_output=True, text=True).stdout)
        self.assertEqual(sorted(s["codec_name"] for s in probe["streams"]), ["aac", "h264"])
        shutil.rmtree(root, ignore_errors=True)

    def test_refuses_bad_input(self):
        self.assertIn("error", H.clips_cut_job({"source_url": "http://x", "upload_url": "https://y"}, "/tmp", 10))
        self.assertIn("error", H.clips_cut_job({"source_url": "https://x", "upload_url": "https://y", "start": 0, "end": 200}, "/tmp", 10))
        self.assertIn("error", H.clips_scan_job({"source_url": "https://x", "seconds": 999}, "/tmp", 10))
        self.assertIn("error", H.clips_scan_job({"source_url": "https://x", "language": "en; rm"}, "/tmp", 10))


class ModelsTest(unittest.TestCase):
    def test_image_fetcher_matches_the_handler(self):
        spec = {}
        with open(os.path.join(os.path.dirname(__file__), "..", "image", "fetch_clips.py")) as f:
            exec(f.read().split("\n# --- end of table")[0], spec)
        self.assertEqual(spec["FILES"], H.CLIPS_FILES)
        for rel, (url, sha) in H.CLIPS_FILES.items():
            self.assertTrue(url.startswith("https://huggingface.co/") and "/resolve/" in url and len(sha) == 64, rel)
            self.assertNotIn("/main/", url)


if __name__ == "__main__":
    unittest.main()
