"""ARO Image 2.0: a large, detailed picture in three steps (docs/ARO_IMAGE.md, "ARO Image 2.0").

  scene    HiDream-O1-Image-Dev-2604 (scene.py) lays out the whole picture at about 4 megapixels: it is good at putting
           many things in the right place, but faces come out smeared and surfaces look painted
  finish   FLUX.2 [klein] 4B (handler.py) goes over the whole picture as an edit, so stone, fur, skin, leaves and water
           get the texture of a photograph (photographs only; a drawing stays as it was drawn)
  people   small faces are found, and each group of people is cut out, drawn again at one megapixel and put back with
           soft edges. A repair that changes how many people there are, or moves things, is thrown away

Input (handler.py passes job["input"] when mode is "best"):
  prompt         the scene (1..2000 characters)
  width, height  one of SIZES
  photo          true: photograph (finish and people run); false: a drawing, painting, logo ...
  people         up to 12 short descriptions, one for each person, from left to right as they stand in the picture
  seed, tag      as in handler.py
  upload_urls    [one upload link for the PNG]; preview_url: one for a small JPEG (longest side 1280). Or inline: true

Output: handler.py's, plus "steps": {"scene_ms", "finish_ms", "people_ms", "groups", "repaired"} and, for the JPEG,
"preview": {"bytes", "sha256"}.
"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import random
import select
import subprocess
import sys
import tempfile
import threading
import time

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

# The sizes HiDream-O1 was made for.
SIZES = {(2048, 2048), (2304, 1728), (1728, 2304), (2560, 1440), (1440, 2560), (2496, 1664), (1664, 2496)}
SOFTWARE = "ARO Image 2.0 (HiDream-O1-Image by HiDream.ai and FLUX.2 [klein] 4B by Black Forest Labs)"
MODEL = "HiDream-O1-Image-Dev-2604 + FLUX.2-klein-4B"
PREVIEW_SIDE = 1280
STEPS = 4
MAX_GROUPS = 4
MAX_PER_GROUP = 3
# Faces this tall (in pixels) are repaired: smaller ones are a crowd far away, larger ones are drawn well already.
FACE_MIN, FACE_MAX = 22, 120
SCORE = 0.85
SCENE_START_S = 900
SCENE_DRAW_S = 300

FINISH = ("Make this a real photograph: keep every object, person, building, position, colour and framing exactly the same. "
          "Natural light, natural photographic texture on stone, fur, skin, leaves, water and metal, correct human faces.")
KEEP = (" Keep every person, pose, position, clothing, colour, background and framing exactly the same. Natural, calm, "
        "correct human faces with clear eyes, nose and mouth, realistic skin, hands with five fingers, real fabric "
        "texture. Statues, dolls and animals stay what they are. Sharp photorealistic photograph.")


class SceneError(Exception):
    def __init__(self, message: str, oom: bool = False):
        super().__init__(message)
        self.oom = oom


class Scene:
    """scene.py in its own process: started once per worker, asked in JSON lines."""

    def __init__(self, python: str, script: str):
        self.proc = subprocess.Popen([python, "-u", script], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.lock = threading.Lock()
        self.buffer = b""
        self.info: dict | None = None

    def _read(self, seconds: float) -> dict:
        end = time.time() + seconds
        fd = self.proc.stdout.fileno()
        while b"\n" not in self.buffer:
            left = end - time.time()
            if left <= 0 or not select.select([fd], [], [], left)[0]:
                self.proc.kill()
                raise SceneError("the scene painter did not answer in time")
            chunk = os.read(fd, 65536)
            if not chunk:
                raise SceneError("the scene painter stopped")
            self.buffer += chunk
        line, self.buffer = self.buffer.split(b"\n", 1)
        answer = json.loads(line)
        if answer.get("error"):
            raise SceneError(str(answer["error"]), answer.get("oom") is True)
        return answer

    def ready(self) -> dict:
        with self.lock:
            if self.info is None:
                self.info = self._read(SCENE_START_S)
            return self.info

    def ask(self, question: dict, seconds: float) -> dict:
        self.ready()
        with self.lock:
            try:
                self.proc.stdin.write(json.dumps(question).encode() + b"\n")
                self.proc.stdin.flush()
            except OSError as err:
                raise SceneError("the scene painter stopped") from err
            return self._read(seconds)

    def alive(self) -> bool:
        return self.proc.poll() is None


_SCENE = None


def scene() -> Scene:
    global _SCENE
    if _SCENE is None or not _SCENE.alive():
        here = os.path.dirname(os.path.abspath(__file__))
        _SCENE = Scene(os.environ.get("SCENE_PYTHON", sys.executable), os.environ.get("SCENE_SCRIPT", os.path.join(here, "scene.py")))
    return _SCENE


# ---------------------------------------------------------------------------------------------------------------------
# People


def is_person(face: list) -> bool:
    """A living face of a size worth repairing. In the tests of December 2026 skin of every tone had a hue of 6 to 28
    degrees, a golden statue and a lion 34 to 46, and white marble almost no colour."""
    _, _, _, h, score, (r, g, b) = face
    top, low = max(r, g, b), min(r, g, b)
    if score < SCORE or not FACE_MIN <= h <= FACE_MAX or top == 0 or (top - low) / top < 0.12:
        return False
    hue = 60 * (((g - b) / (top - low)) % 6 if top == r else (b - r) / (top - low) + 2 if top == g else (r - g) / (top - low) + 4)
    return hue <= 31 or hue >= 340


def groups(faces: list, width: int, height: int) -> list[tuple[tuple[int, int, int, int], list[int]]]:
    """Up to MAX_GROUPS boxes, each around one to three neighbours, with the numbers of the faces inside (left to right).
    A box reaches from above the head to below the hands; between two groups it ends halfway between the people."""
    order = sorted(range(len(faces)), key=lambda i: faces[i][0])
    rows: list[list[int]] = []
    for i in order:
        x, y, w, h = faces[i][:4]
        for row in rows:
            px, py, pw, ph = faces[row[-1]][:4]
            if len(row) < MAX_PER_GROUP and x - px < 7 * max(w, pw) and abs((y + h / 2) - (py + ph / 2)) < 1.8 * max(h, ph) and max(h, ph) < 1.7 * min(h, ph):
                row.append(i)
                break
        else:
            rows.append([i])
    out = []
    for row in rows:
        f = [faces[i] for i in row]
        size = max(v[3] for v in f)
        left, right = f[0][0] + f[0][2] / 2, f[-1][0] + f[-1][2] / 2
        top, bottom = min(v[1] for v in f) - 1.3 * size, max(v[1] for v in f) + 5.4 * size
        x0, x1 = left - 3 * size, right + 3 * size
        for j, other in enumerate(faces):
            c = other[0] + other[2] / 2
            if j in row or not top < other[1] < bottom:
                continue
            if c < left:
                x0 = max(x0, (c + left) / 2 - 12)
            elif c > right:
                x1 = min(x1, (c + right) / 2 + 12)
        box = (max(0, round(x0)), max(0, round(top)), min(width, round(x1)), min(height, round(bottom)))
        if box[2] - box[0] >= 48 and box[3] - box[1] >= 48:
            out.append((box, row))
    out.sort(key=lambda g: -max(faces[i][3] for i in g[1]))
    return out[:MAX_GROUPS]


def who(row: list[int], order: list[int], people: list[str]) -> str:
    """The words for one group. When the scene writer named as many people as were found, each gets their own words."""
    if not people:
        return "The people in this picture."
    if len(people) == len(order):
        names = [people[order.index(i)].rstrip(". ") for i in row]
        return (f"{names[0][:1].upper()}{names[0][1:]}." if len(names) == 1 else
                f"From left to right, {len(names)} people: " + "; ".join(names) + ".")
    return ("This is one part of a larger picture. It shows some of these people, each easy to tell by the clothes: "
            + "; ".join(p.rstrip(". ") for p in people) + ".")


def moved(before: Image.Image, after: Image.Image) -> float:
    """How different two cuts are, seen from afar (0 the same, 255 opposite): colours are compared without fine detail."""
    a, b = (np.asarray(i.convert("RGB").resize((24, 16), Image.BOX), dtype=np.float32) for i in (before, after))
    b = b + (a.mean(axis=(0, 1)) - b.mean(axis=(0, 1)))  # a little lighter or warmer is fine
    return float(np.abs(a - b).mean())


MAX_MOVED = 16.0


def repair_people(img: Image.Image, people: list[str], seed: int, draw, find) -> tuple[Image.Image, int, int]:
    """draw(prompt, width, height, seed, picture) -> picture; find(picture) -> faces. Returns the picture, how many
    groups were found and how many were repaired."""
    faces = [f for f in find(img) if is_person(f)]
    order = sorted(range(len(faces)), key=lambda i: faces[i][0])
    found = groups(faces, *img.size)
    done = 0
    for n, (box, row) in enumerate(found):
        cut = img.crop(box)
        w, h = cut.size
        k = (1_000_000 / (w * h)) ** 0.5
        big = (max(256, round(w * k / 16) * 16), max(256, round(h * k / 16) * 16))
        new = draw(who(row, order, people) + KEEP, big[0], big[1], seed + n, cut.resize(big, Image.LANCZOS)).convert("RGB")
        back = new.resize((w, h), Image.LANCZOS)
        had, has = (sum(1 for f in find(i) if f[4] >= SCORE - 0.05 and f[3] >= FACE_MIN * 0.7) for i in (cut, back))
        change = moved(cut, back)
        if has != had or change > MAX_MOVED:
            print(f"people: group {n} left as it was (faces {had} -> {has}, moved {change:.1f})", file=sys.stderr, flush=True)
            continue
        edge = max(8, min(w, h) // 14)
        # Soft edges, except where the cut touches the edge of the picture.
        mask = Image.new("L", (w + 4 * edge, h + 4 * edge), 0)
        x0, y0, x1, y1 = box
        ImageDraw.Draw(mask).rectangle((
            2 * edge + (edge if x0 > 0 else -2 * edge), 2 * edge + (edge if y0 > 0 else -2 * edge),
            2 * edge + w - (edge if x1 < img.width else -2 * edge), 2 * edge + h - (edge if y1 < img.height else -2 * edge)), fill=255)
        mask = mask.filter(ImageFilter.GaussianBlur(edge / 2.4)).crop((2 * edge, 2 * edge, 2 * edge + w, 2 * edge + h))
        img = img.copy()
        img.paste(back, box[:2], mask)
        done += 1
    return img, len(found), done


# ---------------------------------------------------------------------------------------------------------------------
# The job


def parse(inp: dict, H) -> dict:
    prompt = str(inp.get("prompt") or "").strip()
    if not prompt:
        raise H.WorkerError("bad_input", "Say what to draw.")
    if len(prompt) > H.MAX_PROMPT:
        raise H.WorkerError("bad_input", f"The description is longer than {H.MAX_PROMPT} characters.")
    size = (inp.get("width"), inp.get("height"))
    if size not in SIZES:
        raise H.WorkerError("bad_input", "That size is not one ARO Image 2.0 draws.")
    people = inp.get("people") or []
    if not isinstance(people, list) or any(not isinstance(p, str) for p in people):
        raise H.WorkerError("bad_input", "people must be a list of descriptions.")
    people = [" ".join(p.split())[:200] for p in people if p.strip()][:12]
    uploads, inline = inp.get("upload_urls"), inp.get("inline") is True and inp.get("upload_urls") is None
    if not inline and (not isinstance(uploads, list) or len(uploads) != 1):
        raise H.WorkerError("bad_input", "One upload link is needed.")
    tag = str(inp.get("tag") or "00000000")
    if len(tag) != 8 or any(ch not in "0123456789abcdef" for ch in tag):
        raise H.WorkerError("bad_input", "The tag must be 8 hex characters.")
    return {"prompt": prompt, "width": size[0], "height": size[1], "people": people, "photo": inp.get("photo") is not False,
            "seed": H._int(inp.get("seed"), "seed", 0, 2**31 - 64, random.randrange(0, 2**31 - 64)), "inline": inline,
            "upload": None if inline else H._https(uploads[0]), "tag": bytes.fromhex(tag),
            "preview": H._https(inp["preview_url"]) if inp.get("preview_url") else None}


def jpeg(img: Image.Image) -> bytes:
    small = img.copy()
    small.thumbnail((PREVIEW_SIDE, PREVIEW_SIDE), Image.LANCZOS)
    buf = io.BytesIO()
    small.save(buf, "JPEG", quality=88, optimize=True, comment=b"AI-generated with ARO Image")
    return buf.getvalue()


def generate(inp: dict, H) -> dict:
    p = parse(inp, H)
    painter = scene()  # starts loading now, while the other model loads here
    try:
        m = H.model()
        info = painter.ready()
    except SceneError as err:
        raise H.WorkerError("out_of_memory" if err.oom else "model_load", f"The scene model could not load ({err}).", retryable=True) from err
    except H.WorkerError:
        raise
    except Exception as err:  # noqa: BLE001
        raise H.WorkerError("model_load", f"The image model could not load ({type(err).__name__}).", retryable=True) from err

    def edit(prompt, width, height, seed, picture):
        out = m.generate(prompt, width, height, STEPS, seed, [picture])
        free = getattr(m, "free", None)
        if free:
            free()  # the other process shares the GPU
        return out

    started = time.time()
    steps = {"scene_ms": 0, "finish_ms": 0, "people_ms": 0, "groups": 0, "repaired": 0}
    with tempfile.TemporaryDirectory(prefix="aro-best-") as tmp:
        def find(picture):
            path = os.path.join(tmp, "faces.png")
            picture.save(path, compress_level=1)
            return painter.ask({"op": "faces", "from": path}, 60)["faces"]

        try:
            path = os.path.join(tmp, "scene.png")
            painter.ask({"op": "draw", "prompt": p["prompt"], "width": p["width"], "height": p["height"], "seed": p["seed"], "to": path}, SCENE_DRAW_S)
            img = Image.open(path).convert("RGB")
            steps["scene_ms"] = int((time.time() - started) * 1000)
            if p["photo"]:
                t = time.time()
                img = edit(FINISH, img.width, img.height, p["seed"], img).convert("RGB")
                steps["finish_ms"] = int((time.time() - t) * 1000)
        except Exception as err:  # noqa: BLE001
            oom = getattr(err, "oom", False) or "out of memory" in str(err).lower()
            print(f"best error: {type(err).__name__}: {err}", file=sys.stderr, flush=True)
            raise H.WorkerError("out_of_memory" if oom else "generate_failed", f"The image could not be made ({type(err).__name__}).", retryable=True) from err
        if p["photo"]:
            t = time.time()
            try:
                img, steps["groups"], steps["repaired"] = repair_people(img, p["people"], p["seed"] + 1, edit, find)
            except Exception as err:  # noqa: BLE001 - the picture is good without this step
                print(f"people: skipped ({type(err).__name__}: {err})", file=sys.stderr, flush=True)
            steps["people_ms"] = int((time.time() - t) * 1000)
    gen_ms = int((time.time() - started) * 1000)
    img = H.embed_mark(img, p["tag"])
    body = H.png_bytes(img, p["tag"], p["seed"], SOFTWARE)
    result = {"index": 0, "seed": p["seed"], "width": img.width, "height": img.height, "bytes": len(body), "sha256": hashlib.sha256(body).hexdigest()}
    small = jpeg(img)
    if p["inline"]:
        result["jpeg_base64"] = base64.b64encode(small).decode()  # the PNG is too large for a reply
    else:
        H._put(p["upload"], body, "image/png")
    out = {"images": [result], "model": MODEL, "revision": f"{info.get('revision', '')[:12]}+{m.revision[:12]}",
           "load_ms": max(int(info.get("load_ms", 0)), m.load_ms), "gen_ms": gen_ms, "gpu": m.gpu, "steps": steps}
    if p["preview"]:
        H._put(p["preview"], small, "image/jpeg")
        out["preview"] = {"bytes": len(small), "sha256": hashlib.sha256(small).hexdigest()}
    return out
