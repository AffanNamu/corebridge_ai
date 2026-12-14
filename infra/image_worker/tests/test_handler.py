"""ARO Image worker (infra/image_worker/handler.py), offline: input checks, the watermark, PNG labels, uploads, errors.
The model is a fake that draws a gradient, so no GPU, torch or weights are needed:

  python3 -B -m unittest discover infra/image_worker/tests
"""
import base64
import hashlib
import io
import json
import os
import sys
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import handler as H  # noqa: E402


def picture(w=512, h=512, seed=0) -> Image.Image:
    rng = np.random.default_rng(seed)
    x = np.linspace(0, 255, w)
    y = np.linspace(0, 255, h)
    arr = np.stack([np.add.outer(y / 2, x / 2), np.tile(x, (h, 1)), np.tile(y[:, None], (1, w))], -1)
    arr = arr + rng.normal(0, 10, arr.shape)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))


def png(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


class FakeModel:
    revision = "test-revision"
    load_ms = 5
    gpu = "Fake GPU"

    def __init__(self):
        self.calls = []

    def generate(self, prompt, width, height, steps, seed, refs):
        self.calls.append({"prompt": prompt, "width": width, "height": height, "steps": steps, "seed": seed, "refs": len(refs)})
        return picture(width, height, seed)


class WorkerTest(unittest.TestCase):
    def setUp(self):
        self.model = FakeModel()
        H._MODEL = self.model
        self.puts = {}
        self.gets = {}
        H._put = lambda url, body, ct: self.puts.__setitem__(url, (body, ct))
        H._get = lambda url, max_bytes=H.MAX_REF_BYTES: self.gets[url]

    def tearDown(self):
        H._MODEL = None

    def run_job(self, **inp):
        return H.handler({"input": inp})

    def error(self, out):
        self.assertIn("error", out)
        return json.loads(out["error"])

    def test_generates_marked_labelled_pngs(self):
        out = self.run_job(prompt="a red bicycle by a lake", width=512, height=384, count=2, seed=41,
                           upload_urls=["https://up/1", "https://up/2"], tag="0a1b2c3d")
        self.assertEqual([i["seed"] for i in out["images"]], [41, 42])
        self.assertEqual(out["model"], "black-forest-labs/FLUX.2-klein-4B")
        self.assertEqual(out["revision"], "test-revision")
        self.assertEqual([c["steps"] for c in self.model.calls], [4, 4])
        for i, url in enumerate(["https://up/1", "https://up/2"]):
            body, ct = self.puts[url]
            self.assertEqual(ct, "image/png")
            self.assertEqual(out["images"][i]["sha256"], hashlib.sha256(body).hexdigest())
            self.assertEqual(out["images"][i]["bytes"], len(body))
            img = Image.open(io.BytesIO(body))
            self.assertEqual(img.size, (512, 384))
            self.assertEqual(img.text["ai_generated"], "true")
            self.assertIn("FLUX.2 [klein] 4B", img.text["Software"])
            self.assertEqual(H.read_mark(img), {"marked": True, "tag": "0a1b2c3d", "confidence": H.read_mark(img)["confidence"]})

    def test_inline_reply_for_one_image(self):
        out = self.run_job(prompt="a red bicycle", width=256, height=256, seed=5, inline=True, tag="0a1b2c3d")
        self.assertEqual(self.puts, {}, "nothing uploaded")
        body = base64.b64decode(out["images"][0]["png_base64"])
        self.assertEqual(out["images"][0]["sha256"], hashlib.sha256(body).hexdigest())
        img = Image.open(io.BytesIO(body))
        self.assertEqual(img.text["ai_generated"], "true")
        self.assertTrue(H.read_mark(img)["marked"])

    def test_edit_passes_reference_images(self):
        self.gets["https://in/a.png"] = png(picture(800, 600))
        self.gets["https://in/b.png"] = png(picture(300, 300, 2))
        out = self.run_job(prompt="put the bag from image 2 on the table in image 1", reference_urls=["https://in/a.png", "https://in/b.png"],
                           upload_urls=["https://up/1"], seed=3)
        self.assertEqual(len(out["images"]), 1)
        self.assertEqual(self.model.calls[0]["refs"], 2)

    def test_rejects_bad_input_before_the_model(self):
        cases = [
            ({"prompt": "", "upload_urls": ["https://u"]}, "Say what to draw"),
            ({"prompt": "x" * 2001, "upload_urls": ["https://u"]}, "longer than"),
            ({"prompt": "cat", "width": 1000, "upload_urls": ["https://u"]}, "multiples of 16"),
            ({"prompt": "cat", "width": 1536, "height": 1600, "upload_urls": ["https://u"]}, "between"),
            ({"prompt": "cat", "width": 1536, "height": 1568, "upload_urls": ["https://u"]}, "between"),
            ({"prompt": "cat", "count": 5, "upload_urls": ["https://u"] * 5}, "between 1 and 4"),
            ({"prompt": "cat", "count": 2, "upload_urls": ["https://u"]}, "One upload link per image"),
            ({"prompt": "cat", "count": 2, "inline": True}, "Inline replies hold one image"),
            ({"prompt": "cat", "inline": "yes"}, "One upload link per image"),
            ({"prompt": "cat", "upload_urls": ["http://u"]}, "https"),
            ({"prompt": "cat", "reference_urls": ["file:///etc/passwd"], "upload_urls": ["https://u"]}, "https"),
            ({"prompt": "cat", "steps": 9, "upload_urls": ["https://u"]}, "between 1 and 8"),
            ({"prompt": "cat", "seed": 1.5, "upload_urls": ["https://u"]}, "whole number"),
            ({"prompt": "cat", "tag": "zz", "upload_urls": ["https://u"]}, "8 hex"),
            ({"prompt": "cat", "mode": "train", "upload_urls": ["https://u"]}, "Unknown mode"),
        ]
        for inp, words in cases:
            with self.subTest(inp=str(inp)[:60]):
                e = self.error(self.run_job(**inp))
                self.assertEqual(e["code"], "bad_input")
                self.assertIn(words, e["message"])
                self.assertFalse(e["retryable"])
        self.assertEqual(self.model.calls, [])
        self.assertEqual(self.puts, {})

    def test_too_many_pixels(self):
        e = self.error(self.run_job(prompt="cat", width=1536, height=1536, upload_urls=["https://u"]))
        self.assertIn("2 megapixels", e["message"])

    def test_reference_must_be_an_image(self):
        self.gets["https://in/x"] = b"<html>not an image</html>"
        e = self.error(self.run_job(prompt="edit", reference_urls=["https://in/x"], upload_urls=["https://u"]))
        self.assertIn("PNG, JPEG or WebP", e["message"])
        self.gets["https://in/y"] = b"\x89PNG\r\n\x1a\nbroken"
        e = self.error(self.run_job(prompt="edit", reference_urls=["https://in/y"], upload_urls=["https://u"]))
        self.assertIn("could not be read", e["message"])

    def test_large_reference_is_scaled_down(self):
        img = H.load_reference(png(picture(2000, 1000)))
        self.assertEqual(img.size, (1536, 768))

    def test_model_errors_are_retryable_and_hide_tracebacks(self):
        class Broken(FakeModel):
            def generate(self, *a):
                raise RuntimeError("CUDA out of memory. Tried to allocate 2 GiB")

        H._MODEL = Broken()
        e = self.error(self.run_job(prompt="cat", upload_urls=["https://u"]))
        self.assertEqual(e["code"], "out_of_memory")
        self.assertTrue(e["retryable"])
        self.assertNotIn("Tried to allocate", e["message"])

    def test_model_load_failure(self):
        H._MODEL = None
        old = H._model_factory

        def boom():
            raise OSError("disk full")

        H._model_factory = boom
        try:
            e = self.error(self.run_job(prompt="cat", upload_urls=["https://u"]))
        finally:
            H._model_factory = old
        self.assertEqual(e["code"], "model_load")
        self.assertTrue(e["retryable"])

    def test_detect_mode(self):
        marked = H.embed_mark(picture(640, 480), bytes.fromhex("deadbeef"))
        self.gets["https://f/marked.png"] = png(marked)
        self.gets["https://f/plain.png"] = png(picture(640, 480))
        self.assertEqual(self.run_job(mode="detect", source_url="https://f/marked.png")["tag"], "deadbeef")
        self.assertFalse(self.run_job(mode="detect", source_url="https://f/plain.png")["marked"])

    def test_only_the_apache_model(self):
        self.assertEqual(H.MODEL_ID, "black-forest-labs/FLUX.2-klein-4B")
        self.assertFalse(any(n in H.MODEL_ID for n in H.NON_COMMERCIAL))
        self.assertNotIn("flux-2-klein-4b.safetensors", " ".join(H.MODEL_FILES))


class WatermarkTest(unittest.TestCase):
    def test_invisible(self):
        a = picture(512, 512)
        b = H.embed_mark(a, b"\x01\x02\x03\x04")
        diff = np.asarray(a, float) - np.asarray(b, float)
        psnr = 10 * np.log10(255 ** 2 / np.mean(diff ** 2))
        self.assertGreater(psnr, 45)

    def test_survives_jpeg(self):
        b = H.embed_mark(picture(1024, 768), bytes.fromhex("cafe0001"))
        for q in (95, 85, 75):
            buf = io.BytesIO()
            b.save(buf, "JPEG", quality=q)
            with self.subTest(quality=q):
                self.assertEqual(H.read_mark(Image.open(buf))["tag"], "cafe0001")

    def test_no_false_marks(self):
        rng = np.random.default_rng(7)
        for i in range(10):
            img = Image.fromarray(rng.integers(0, 256, (256, 320, 3), dtype=np.uint8))
            self.assertFalse(H.read_mark(img)["marked"])
            self.assertFalse(H.read_mark(picture(300, 200, i))["marked"])

    def test_tiny_images_are_left_alone(self):
        img = picture(40, 40)
        self.assertEqual(H.embed_mark(img, b"abcd").size, (40, 40))
        self.assertFalse(H.read_mark(img)["marked"])


if __name__ == "__main__":
    unittest.main()
