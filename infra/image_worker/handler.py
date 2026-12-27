"""ARO Image 1.0 worker: text to image and image editing with FLUX.2 [klein] 4B on a RunPod Serverless GPU.

Model: black-forest-labs/FLUX.2-klein-4B (Apache-2.0 weights, commercial use allowed), pinned to one Hugging Face
commit (MODEL_REVISION). The 9B klein models and FLUX.2 [dev] are under a non-commercial licence and must never be
loaded here. The weights come from RunPod's model cache when the endpoint has one (/runpod-volume/huggingface-cache),
otherwise they are downloaded once per worker from Hugging Face at the pinned commit.

Input (job["input"]):
  mode:            "generate" (default) | "detect" | "best" (ARO Image 2.0, best.py; only where ARO_SCENE=1)
  prompt:          what to draw, or how to change the reference images (1..2000 characters)
  width, height:   256..1536, multiples of 16, at most 2 megapixels (default 1024 x 1024)
  count:           1..4 images (default 1); image i uses seed + i
  seed:            whole number (default: random, reported back)
  steps:           1..8 (default 4: the distilled model is made for 4)
  reference_urls:  0..4 https links to PNG, JPEG or WebP images to edit or combine (image editing)
  upload_urls:     one https upload link per image (a one-time Supabase signed upload URL); the PNG is PUT there
  tag:             8 hex characters that go into the invisible watermark (ARO's job tag)

  mode "detect": source_url (https) -> {"marked", "tag", "confidence"}: whether ARO's watermark is in the image.

Output: {"images": [{"index", "seed", "width", "height", "bytes", "sha256"}], "model", "revision", "load_ms",
"gen_ms", "gpu"}. Errors are returned as {"error": "<json {code, message, retryable}>"}, which RunPod reports as a
failed job; the jobs function reads code, message and retryable (aro-jobs/image_engine.ts).

Every image carries ARO's invisible watermark (a keyed mark in the 8x8 DCT of the brightness; it survives PNG and
JPEG re-saves at quality 60 and up at the same size, not crops or resizes) and PNG text fields saying it was made by
AI, as Black Forest Labs recommend for FLUX.2.
"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import random
import sys
import time
import urllib.request

import numpy as np
from PIL import Image, PngImagePlugin

MODEL_ID = "black-forest-labs/FLUX.2-klein-4B"
MODEL_REVISION = os.environ.get("IMAGE_MODEL_REVISION", "e7b7dc27f91deacad38e78976d1f2b499d76a294")
CACHE_ROOT = "/runpod-volume/huggingface-cache/hub"
DOWNLOAD_DIR = os.environ.get("IMAGE_MODEL_DIR", "/tmp/aro-image-model")
# The diffusers layout only; the single-file checkpoint (another 7.75 GB) and the sample pictures are not needed.
MODEL_FILES = ["model_index.json", "scheduler/*", "text_encoder/*", "tokenizer/*", "transformer/*", "vae/*"]
NON_COMMERCIAL = ("FLUX.2-klein-9B", "FLUX.2-klein-9b", "FLUX.2-klein-base-9B", "FLUX.2-dev")

MAX_PROMPT = 2000
MAX_SIDE = 1536
MIN_SIDE = 256
MAX_PIXELS = 2_097_152
MAX_COUNT = 4
MAX_REFS = 4
MAX_REF_BYTES = 12_000_000
REF_MAX_SIDE = 1536
SOFTWARE = "ARO Image 1.0 (FLUX.2 [klein] 4B by Black Forest Labs)"


class WorkerError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = False):
        super().__init__(message)
        self.code, self.message, self.retryable = code, message, retryable

    def payload(self) -> dict:
        return {"error": json.dumps({"code": self.code, "message": self.message, "retryable": self.retryable})}


# ---------------------------------------------------------------------------------------------------------------------
# ARO's invisible watermark (numpy only)
#
# Each 8x8 block of the brightness carries one bit of a 64-bit message (magic "AROI" + a 4-byte tag) in one
# mid-frequency DCT coefficient, by dithered quantisation (QIM). Blocks are assigned to bits in a keyed random order and
# each bit is spread over hundreds of blocks, so reading it back is a vote: it survives PNG and JPEG re-saves (quality 60
# and up) at the same size, not crops or resizes. The change is at most DELTA/2 in one coefficient (about 50 dB PSNR).

MARK_KEY = 0xA70_1A6E
MAGIC = b"AROI"
DELTA = 20.0
COEF = (3, 2)
BITS = 64


def _dct_matrix(n: int = 8) -> np.ndarray:
    m = np.zeros((n, n))
    for k in range(n):
        for i in range(n):
            m[k, i] = (np.sqrt(1 / n) if k == 0 else np.sqrt(2 / n)) * np.cos(np.pi * (2 * i + 1) * k / (2 * n))
    return m


_D = _dct_matrix()


def _ycbcr(rgb: np.ndarray):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    y = 0.299 * r + 0.587 * g + 0.114 * b
    cb = -0.168736 * r - 0.331264 * g + 0.5 * b
    cr = 0.5 * r - 0.418688 * g - 0.081312 * b
    return y, cb, cr


def _rgb(y, cb, cr) -> np.ndarray:
    r = y + 1.402 * cr
    g = y - 0.344136 * cb - 0.714136 * cr
    b = y + 1.772 * cb
    return np.stack([r, g, b], axis=-1)


def _layout(h: int, w: int):
    hb, wb = h // 8, w // 8
    n = hb * wb
    rng = np.random.default_rng(MARK_KEY)
    order = rng.permutation(n) % BITS
    dither = rng.uniform(0, DELTA, n)
    return hb, wb, order, dither


def _blocks(y: np.ndarray, hb: int, wb: int) -> np.ndarray:
    return y[: hb * 8, : wb * 8].reshape(hb, 8, wb, 8).transpose(0, 2, 1, 3)


def _message(tag: bytes) -> np.ndarray:
    return np.unpackbits(np.frombuffer(MAGIC + tag[:4].ljust(4, b"\0"), dtype=np.uint8))


def embed_mark(img: Image.Image, tag: bytes) -> Image.Image:
    rgb = np.asarray(img.convert("RGB"), dtype=np.float64)
    h, w = rgb.shape[:2]
    if h < 64 or w < 64:
        return img.convert("RGB")
    y, cb, cr = _ycbcr(rgb)
    hb, wb, order, dither = _layout(h, w)
    coefs = np.einsum("ij,abjk,lk->abil", _D, _blocks(y, hb, wb), _D)
    c = coefs[..., COEF[0], COEF[1]].reshape(-1)
    d = dither + _message(tag)[order] * (DELTA / 2)
    coefs[..., COEF[0], COEF[1]] = (np.round((c - d) / DELTA) * DELTA + d).reshape(hb, wb)
    spatial = np.einsum("ji,abjk,kl->abil", _D, coefs, _D)
    y2 = y.copy()
    y2[: hb * 8, : wb * 8] = spatial.transpose(0, 2, 1, 3).reshape(hb * 8, wb * 8)
    out = np.clip(np.round(_rgb(y2, cb, cr)), 0, 255).astype(np.uint8)
    return Image.fromarray(out, "RGB")


def read_mark(img: Image.Image) -> dict:
    rgb = np.asarray(img.convert("RGB"), dtype=np.float64)
    h, w = rgb.shape[:2]
    if h < 64 or w < 64:
        return {"marked": False, "tag": None, "confidence": 0.0}
    y, _, _ = _ycbcr(rgb)
    hb, wb, order, dither = _layout(h, w)
    coefs = np.einsum("ij,abjk,lk->abil", _D, _blocks(y, hb, wb), _D)
    c = coefs[..., COEF[0], COEF[1]].reshape(-1)
    soft = np.cos(np.pi * (c - dither) / (DELTA / 2))  # +1 near a bit-0 point, -1 near a bit-1 point
    votes = np.bincount(order, weights=soft, minlength=BITS)
    counts = np.maximum(np.bincount(order, minlength=BITS), 1)
    bits = (votes < 0).astype(np.uint8)
    data = np.packbits(bits).tobytes()
    confidence = float(np.mean(np.abs(votes) / counts))
    marked = data[:4] == MAGIC and confidence > 0.08
    return {"marked": bool(marked), "tag": data[4:8].hex() if marked else None, "confidence": round(confidence, 3)}


# ---------------------------------------------------------------------------------------------------------------------
# Input checks


def _int(v, name: str, lo: int, hi: int, default: int) -> int:
    if v is None:
        return default
    if isinstance(v, bool) or not isinstance(v, (int, float)) or int(v) != v:
        raise WorkerError("bad_input", f"{name} must be a whole number.")
    v = int(v)
    if not lo <= v <= hi:
        raise WorkerError("bad_input", f"{name} must be between {lo} and {hi}.")
    return v


def _https(url) -> str:
    if not isinstance(url, str) or not url.startswith("https://") or len(url) > 4000:
        raise WorkerError("bad_input", "Links must be https.")
    return url


def parse_input(inp: dict) -> dict:
    prompt = str(inp.get("prompt") or "").strip()
    if not prompt:
        raise WorkerError("bad_input", "Say what to draw.")
    if len(prompt) > MAX_PROMPT:
        raise WorkerError("bad_input", f"The description is longer than {MAX_PROMPT} characters.")
    width = _int(inp.get("width"), "width", MIN_SIDE, MAX_SIDE, 1024)
    height = _int(inp.get("height"), "height", MIN_SIDE, MAX_SIDE, 1024)
    if width % 16 or height % 16:
        raise WorkerError("bad_input", "Width and height must be multiples of 16.")
    if width * height > MAX_PIXELS:
        raise WorkerError("bad_input", "The image is too large (2 megapixels at most).")
    count = _int(inp.get("count"), "count", 1, MAX_COUNT, 1)
    steps = _int(inp.get("steps"), "steps", 1, 8, 4)
    seed = _int(inp.get("seed"), "seed", 0, 2**31 - 1, random.randrange(0, 2**31 - count))
    refs = inp.get("reference_urls") or []
    if not isinstance(refs, list) or len(refs) > MAX_REFS:
        raise WorkerError("bad_input", f"At most {MAX_REFS} reference images.")
    refs = [_https(u) for u in refs]
    uploads = inp.get("upload_urls")
    inline = inp.get("inline") is True and uploads is None
    if inline:
        # One image returned in the reply (base64) instead of uploaded: for owner tests from the RunPod console.
        if count != 1:
            raise WorkerError("bad_input", "Inline replies hold one image.")
        uploads = []
    elif not isinstance(uploads, list) or len(uploads) != count:
        raise WorkerError("bad_input", "One upload link per image is needed.")
    uploads = [_https(u) for u in uploads]
    tag = str(inp.get("tag") or "00000000")
    if len(tag) != 8 or any(ch not in "0123456789abcdef" for ch in tag):
        raise WorkerError("bad_input", "The tag must be 8 hex characters.")
    return {"prompt": prompt, "width": width, "height": height, "count": count, "steps": steps, "seed": seed,
            "refs": refs, "uploads": uploads, "inline": inline, "tag": bytes.fromhex(tag)}


# ---------------------------------------------------------------------------------------------------------------------
# Network (replaced in tests)


def _get(url: str, max_bytes: int = MAX_REF_BYTES) -> bytes:
    _https(url)
    req = urllib.request.Request(url, headers={"user-agent": "aro-image-worker"})
    with urllib.request.urlopen(req, timeout=60) as res:  # noqa: S310 - https only, checked above
        body = res.read(max_bytes + 1)
    if len(body) > max_bytes:
        raise WorkerError("bad_input", "A reference image is larger than 12 MB.")
    return body


def _put(url: str, body: bytes, content_type: str) -> None:
    _https(url)
    req = urllib.request.Request(url, data=body, method="PUT", headers={"content-type": content_type, "x-upsert": "true"})
    with urllib.request.urlopen(req, timeout=120) as res:  # noqa: S310 - https only, checked above
        if res.status >= 300:
            raise WorkerError("upload_failed", f"The upload was refused ({res.status}).", retryable=True)


def load_reference(body: bytes, resize: bool = True) -> Image.Image:
    head = body[:12]
    if not (head.startswith(b"\x89PNG") or head.startswith(b"\xff\xd8\xff") or (head[:4] == b"RIFF" and head[8:12] == b"WEBP")):
        raise WorkerError("bad_input", "Reference images must be PNG, JPEG or WebP.")
    Image.MAX_IMAGE_PIXELS = 40_000_000
    try:
        img = Image.open(io.BytesIO(body))
        img.load()
    except Exception as err:  # noqa: BLE001 - any decoder error means an unusable file
        raise WorkerError("bad_input", f"A reference image could not be read ({type(err).__name__}).") from err
    img = img.convert("RGB")
    scale = REF_MAX_SIDE / max(img.size)
    if resize and scale < 1:
        img = img.resize((max(16, round(img.width * scale)), max(16, round(img.height * scale))), Image.LANCZOS)
    return img


# ---------------------------------------------------------------------------------------------------------------------
# The model


def resolve_model_path() -> tuple[str, str]:
    """The local folder with the model, and the commit it is: RunPod's cache if present, else a pinned download."""
    root = os.path.join(CACHE_ROOT, "models--" + MODEL_ID.replace("/", "--"))
    snaps = os.path.join(root, "snapshots")
    pinned = os.path.join(snaps, MODEL_REVISION)
    if os.path.isfile(os.path.join(pinned, "model_index.json")):
        return pinned, MODEL_REVISION
    ref = os.path.join(root, "refs", "main")
    if os.path.isfile(ref):
        rev = open(ref).read().strip()
        if os.path.isfile(os.path.join(snaps, rev, "model_index.json")):
            return os.path.join(snaps, rev), rev
    from huggingface_hub import snapshot_download

    path = snapshot_download(MODEL_ID, revision=MODEL_REVISION, cache_dir=DOWNLOAD_DIR, allow_patterns=MODEL_FILES)
    return path, MODEL_REVISION


class Model:
    """FLUX.2 [klein] 4B, loaded once per worker."""

    def __init__(self):
        import torch
        from diffusers import Flux2KleinPipeline

        if any(name in MODEL_ID for name in NON_COMMERCIAL):
            raise WorkerError("licence", "Only the Apache-2.0 FLUX.2 [klein] 4B may be used.")
        started = time.time()
        path, self.revision = resolve_model_path()
        self.torch = torch
        self.pipe = Flux2KleinPipeline.from_pretrained(path, torch_dtype=torch.bfloat16)
        free = torch.cuda.get_device_properties(0).total_memory if torch.cuda.is_available() else 0
        if free >= 20 * 2**30:
            self.pipe.to("cuda")
        else:
            self.pipe.enable_model_cpu_offload()
        self.gpu = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu"
        self.load_ms = int((time.time() - started) * 1000)

    def free(self) -> None:
        """Gives memory that is not in use back to the GPU, for the scene painter's process (best.py)."""
        self.torch.cuda.empty_cache()

    def generate(self, prompt: str, width: int, height: int, steps: int, seed: int, refs: list[Image.Image]) -> Image.Image:
        gen = self.torch.Generator(device="cuda" if self.gpu != "cpu" else "cpu").manual_seed(seed)
        out = self.pipe(image=refs or None, prompt=prompt, width=width, height=height, num_inference_steps=steps,
                        guidance_scale=1.0, generator=gen)
        return out.images[0]


_MODEL = None
_model_factory = Model


def model():
    global _MODEL
    if _MODEL is None:
        _MODEL = _model_factory()
    return _MODEL


def png_bytes(img: Image.Image, tag: bytes, seed: int, software: str = SOFTWARE) -> bytes:
    info = PngImagePlugin.PngInfo()
    info.add_text("Software", software)
    info.add_text("ai_generated", "true")
    info.add_text("DigitalSourceType", "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia")
    info.add_text("aro_tag", tag.hex())
    info.add_text("seed", str(seed))
    buf = io.BytesIO()
    img.save(buf, "PNG", pnginfo=info, optimize=False)
    return buf.getvalue()


def generate(inp: dict) -> dict:
    p = parse_input(inp)
    refs = [load_reference(_get(u)) for u in p["refs"]]
    try:
        m = model()
    except WorkerError:
        raise
    except Exception as err:  # noqa: BLE001 - a model that will not load is reported, then the worker is replaced
        raise WorkerError("model_load", f"The image model could not load ({type(err).__name__}: {str(err)[:200]}).", retryable=True) from err
    started = time.time()
    images = []
    for i in range(p["count"]):
        seed = p["seed"] + i
        try:
            img = m.generate(p["prompt"], p["width"], p["height"], p["steps"], seed, refs)
        except Exception as err:  # noqa: BLE001
            oom = "out of memory" in str(err).lower()
            raise WorkerError("out_of_memory" if oom else "generate_failed", f"The image could not be made ({type(err).__name__}).", retryable=True) from err
        img = embed_mark(img.convert("RGB"), p["tag"])
        body = png_bytes(img, p["tag"], seed)
        if not p["inline"]:
            _put(p["uploads"][i], body, "image/png")
        images.append({"index": i, "seed": seed, "width": img.width, "height": img.height, "bytes": len(body),
                       "sha256": hashlib.sha256(body).hexdigest(),
                       **({"png_base64": base64.b64encode(body).decode()} if p["inline"] else {})})
    return {"images": images, "model": MODEL_ID, "revision": m.revision, "load_ms": m.load_ms,
            "gen_ms": int((time.time() - started) * 1000), "gpu": m.gpu}


def detect(inp: dict) -> dict:
    body = _get(_https(inp.get("source_url")), 30_000_000)
    return read_mark(load_reference(body, resize=False))


def handler(job):
    inp = job.get("input") or {}
    try:
        mode = inp.get("mode") or "generate"
        if mode == "generate":
            return generate(inp)
        if mode == "detect":
            return detect(inp)
        if mode == "best" and os.environ.get("ARO_SCENE") == "1":
            import best

            return best.generate(inp, sys.modules[__name__])
        raise WorkerError("bad_input", f"Unknown mode {mode!r}.")
    except WorkerError as err:
        return err.payload()
    except Exception as err:  # noqa: BLE001 - never leak a traceback to the caller
        print(f"worker error: {type(err).__name__}: {err}", file=sys.stderr)
        return WorkerError("worker_error", f"The image worker stopped ({type(err).__name__}).", retryable=True).payload()


if __name__ == "__main__":
    import runpod

    if os.environ.get("ARO_SCENE") == "1":
        # Both models load at once, before the first job is asked for.
        import best

        best.scene()

    runpod.serverless.start({"handler": handler})
