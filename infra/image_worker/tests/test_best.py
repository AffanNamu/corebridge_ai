"""ARO Image 2.0 (infra/image_worker/best.py and scene.py), offline: no GPU, weights or face finder are needed. The models
are fakes; the scene painter's process is a small script that speaks the same JSON lines.

  python3 -B -m unittest discover infra/image_worker/tests
"""
import base64
import hashlib
import io
import json
import os
import pathlib
import sys
import tempfile
import textwrap
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import best as B  # noqa: E402
import handler as H  # noqa: E402
import scene as S  # noqa: E402

SKIN, GOLD, MARBLE = [140, 85, 50], [235, 188, 71], [225, 224, 222]


def face(x, y=500, h=40, score=0.92, colour=SKIN):
    return [x, y, round(h * 0.75), h, score, colour]


def picture(w=2304, h=1728) -> Image.Image:
    x, y = np.linspace(0, 200, w), np.linspace(0, 200, h)
    return Image.fromarray(np.stack([np.tile(x, (h, 1)), np.tile(y[:, None], (1, w)), np.add.outer(y / 2, x / 2)], -1).astype(np.uint8))


FAKE_SCENE = textwrap.dedent('''
    import json, sys
    from PIL import Image
    print("noise from a library", file=sys.stderr)
    print(json.dumps({"ready": True, "load_ms": 7, "revision": "scene-revision"}), flush=True)
    for line in sys.stdin:
        q = json.loads(line)
        if q["op"] == "draw":
            if "BROKEN" in q["prompt"]:
                print(json.dumps({"error": "OutOfMemoryError: CUDA out of memory", "oom": True}), flush=True)
                continue
            if "STOP" in q["prompt"]:
                sys.exit(1)
            Image.new("RGB", (q["width"], q["height"]), (90, 120, 60)).save(q["to"])
            print(json.dumps({"ok": True, "ms": 5}), flush=True)
        else:
            w, h = Image.open(q["from"]).size
            faces = [[300, 500, 30, 40, 0.92, [140, 85, 50]], [450, 505, 30, 40, 0.92, [120, 75, 45]]] if w > 1700 else \\
                [[60, 50, 30, 40, 0.92, [140, 85, 50]], [210, 55, 30, 40, 0.92, [120, 75, 45]]]
            print(json.dumps({"ok": True, "faces": faces}), flush=True)
''')


class FakeModel:
    revision, load_ms, gpu = "klein-revision", 5, "Fake GPU"

    def __init__(self):
        self.calls, self.freed = [], 0

    def free(self):
        self.freed += 1

    def generate(self, prompt, width, height, steps, seed, refs):
        self.calls.append((prompt, width, height, steps, seed, [r.size for r in refs]))
        return refs[0]


class PeopleTest(unittest.TestCase):
    def test_statues_animals_tiny_and_large_faces_are_left_alone(self):
        self.assertTrue(B.is_person(face(0)))
        self.assertTrue(B.is_person(face(0, colour=[46, 19, 11])), "very dark skin")
        self.assertTrue(B.is_person(face(0, colour=[224, 173, 141])), "light skin")
        for no in (face(0, colour=GOLD), face(0, colour=MARBLE), face(0, h=15), face(0, h=200), face(0, score=0.7), face(0, colour=[0, 0, 0])):
            self.assertFalse(B.is_person(no), no)

    def test_groups_hold_three_at_most_and_meet_between_people(self):
        faces = [face(x) for x in (900, 1050, 1200, 1350, 1500, 1650)]
        out = sorted(B.groups(faces, 2304, 1728))
        self.assertEqual([row for _, row in out], [[0, 1, 2], [3, 4, 5]])
        (a, _), (b, _) = out
        self.assertLess(abs(a[2] - 1290), 20, "the first group ends halfway to the fourth person")
        self.assertLess(a[2] - b[0], 40)
        self.assertLess(a[1], 500 - 40)
        self.assertGreater(a[3], 500 + 5 * 40)
        # Someone far behind is not put in one group with someone close by; boxes stay inside the picture.
        apart = B.groups([face(20, 30, h=100), face(150, 60, h=30)], 2304, 1728)
        self.assertEqual(sorted(len(r) for _, r in apart), [1, 1])
        for (x0, y0, x1, y1), _ in apart:
            self.assertTrue(0 <= x0 < x1 <= 2304 and 0 <= y0 < y1 <= 1728)
        self.assertLessEqual(len(B.groups([face(x * 400, y * 500) for x in range(5) for y in range(3)], 2304, 1728)), B.MAX_GROUPS)

    def test_each_person_gets_their_own_words_when_the_numbers_agree(self):
        people = ["a monk", "a priest.", "a nun"]
        self.assertEqual(B.who([1, 2], [0, 1, 2], people), "From left to right, 2 people: a priest; a nun.")
        self.assertEqual(B.who([0], [0, 1, 2], people), "A monk.")
        self.assertIn("some of these people", B.who([0], [0, 1], people))
        self.assertTrue(B.who([0], [0], []))

    def test_a_good_repair_is_put_back_with_soft_edges_a_bad_one_is_not(self):
        img = picture()
        here = [face(300), face(450)]

        def find(faces_after):
            seen = []

            def f(p):
                seen.append(p.size)
                return here if p.size == img.size else faces_after if len(seen) == 3 else [face(60), face(200)]
            return f

        lighter = lambda prompt, w, h, seed, p: Image.eval(p, lambda v: min(255, v + 30))  # noqa: E731
        out, found, done = B.repair_people(img, ["a man", "a woman"], 1, lighter, find([face(60), face(200)]))
        self.assertEqual((found, done), (1, 1))
        box = B.groups(here, *img.size)[0][0]
        a, b = np.asarray(img).astype(int), np.asarray(out).astype(int)
        self.assertGreater((b - a)[(box[1] + box[3]) // 2, (box[0] + box[2]) // 2].min(), 25)
        self.assertLessEqual(np.abs(b - a)[box[1], box[0]:box[2]].max(), 3, "no visible edge")
        self.assertEqual(np.abs(b - a)[:box[1]].max(), 0)
        # One head more than before, or a different scene: the picture stays as it was.
        out, _, done = B.repair_people(img, [], 1, lighter, find([face(60), face(200), face(320)]))
        self.assertEqual((done, out), (0, img))
        blocks = Image.fromarray((np.indices((4, 6)).sum(axis=0) % 2 * 200).astype(np.uint8)).convert("RGB")
        other = lambda prompt, w, h, seed, p: blocks.resize(p.size, Image.NEAREST)  # noqa: E731
        self.assertEqual(B.repair_people(img, [], 1, other, find([face(60), face(200)]))[2], 0)


class JobTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        script = os.path.join(self.dir.name, "fake_scene.py")
        pathlib.Path(script).write_text(FAKE_SCENE)
        self.model = H._MODEL = FakeModel()
        self.puts = {}
        self.put, H._put = H._put, lambda url, body, ct: self.puts.__setitem__(url, (body, ct))
        os.environ.update(ARO_SCENE="1", SCENE_PYTHON=sys.executable, SCENE_SCRIPT=script)
        B._SCENE = None

    def tearDown(self):
        if B._SCENE:
            B._SCENE.proc.kill()
            B._SCENE.proc.wait()
            B._SCENE.proc.stdin.close()
            B._SCENE.proc.stdout.close()
        B._SCENE = H._MODEL = None
        H._put = self.put
        for k in ("ARO_SCENE", "SCENE_PYTHON", "SCENE_SCRIPT"):
            os.environ.pop(k, None)
        self.dir.cleanup()

    def job(self, **over):
        return H.handler({"input": {"mode": "best", "prompt": "A garden", "width": 2304, "height": 1728, "seed": 5, "tag": "0badcafe",
                                    "people": ["a man", "a woman"], "upload_urls": ["https://x/up"], "preview_url": "https://x/small", **over}})

    def test_photo_scene_finish_people_and_a_small_preview(self):
        out = self.job()
        self.assertNotIn("error", out)
        self.assertEqual((out["steps"]["groups"], out["steps"]["repaired"]), (1, 1))
        first, second = self.model.calls
        self.assertEqual((first[0], first[1:4], first[5]), (B.FINISH, (2304, 1728, 4), [(2304, 1728)]))
        self.assertTrue(second[0].startswith("From left to right, 2 people: a man; a woman."))
        self.assertTrue(second[1] % 16 == second[2] % 16 == 0 and 0.85e6 < second[1] * second[2] < 1.15e6)
        self.assertEqual(self.model.freed, 2, "the GPU's spare memory goes back to the other process")
        body, kind = self.puts["https://x/up"]
        info = out["images"][0]
        self.assertEqual((kind, len(body), hashlib.sha256(body).hexdigest()), ("image/png", info["bytes"], info["sha256"]))
        img = Image.open(io.BytesIO(body))
        self.assertEqual((img.size, img.text["ai_generated"], img.text["Software"]), ((2304, 1728), "true", B.SOFTWARE))
        self.assertEqual(H.read_mark(img.convert("RGB"))["tag"], "0badcafe")
        small, kind = self.puts["https://x/small"]
        self.assertEqual((kind, max(Image.open(io.BytesIO(small)).size), len(small)), ("image/jpeg", 1280, out["preview"]["bytes"]))

    def test_a_drawing_is_left_as_it_was_drawn(self):
        out = self.job(photo=False)
        self.assertEqual((self.model.calls, out["steps"]["groups"]), ([], 0))

    def test_inline_gives_the_small_picture(self):
        out = self.job(upload_urls=None, preview_url=None, inline=True)
        self.assertEqual(max(Image.open(io.BytesIO(base64.b64decode(out["images"][0]["jpeg_base64"]))).size), 1280)
        self.assertEqual(self.puts, {})

    def test_trouble_is_reported_and_the_painter_starts_again(self):
        error = lambda out: json.loads(out["error"])  # noqa: E731
        self.assertEqual((error(self.job(prompt="BROKEN"))["code"], error(self.job(prompt="BROKEN"))["retryable"]), ("out_of_memory", True))
        self.assertEqual(error(self.job(prompt="STOP"))["code"], "generate_failed")
        B._SCENE.proc.stdin.close()
        B._SCENE.proc.stdout.close()
        B._SCENE.proc.wait()
        self.assertNotIn("error", self.job(), "a new process was started")
        for bad in ({"width": 1024, "height": 1024}, {"prompt": " "}, {"prompt": "x" * 2001}, {"upload_urls": []}, {"people": "a man"},
                    {"preview_url": "http://x"}, {"tag": "zz"}):
            self.assertEqual(error(self.job(**bad))["code"], "bad_input", bad)
        os.environ["ARO_SCENE"] = "0"
        self.assertEqual(error(self.job())["code"], "bad_input", "only where it is switched on")

    def test_a_failed_people_step_still_gives_the_picture(self):
        keep, B.repair_people = B.repair_people, lambda *a: 1 / 0
        try:
            self.assertNotIn("error", self.job())
        finally:
            B.repair_people = keep


class SceneProcessTest(unittest.TestCase):
    def test_every_question_gets_one_answer(self):
        class Painter:
            def draw(self, q):
                if q["seed"] == 2:
                    raise RuntimeError("CUDA out of memory. Tried to allocate")

        class Finder:
            def find(self, path):
                return [[1, 2, 3, 4, 0.9, [5, 6, 7]]]

        answers = []
        S.serve(Painter(), Finder(), ['{"op": "draw", "seed": 1}\n', '{"op": "draw", "seed": 2}\n', '{"op": "faces", "from": "a"}\n', '{"op": "x"}\n', "nonsense\n"], answers.append)
        self.assertEqual([answers[0]["ok"], answers[1]["oom"], answers[2]["faces"][0][4], "error" in answers[3], "error" in answers[4]], [True, True, 0.9, True, True])

    def test_a_changed_download_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "a")
            pathlib.Path(src).write_text("hello")
            dest = os.path.join(tmp, "b")
            S.fetch("file://" + src, hashlib.sha256(b"hello").hexdigest(), dest)
            self.assertEqual(pathlib.Path(dest).read_text(), "hello")
            with self.assertRaises(RuntimeError):
                S.fetch("file://" + src, "0" * 64, dest)
        self.assertEqual(len(S.CODE), 6)


if __name__ == "__main__":
    unittest.main()
