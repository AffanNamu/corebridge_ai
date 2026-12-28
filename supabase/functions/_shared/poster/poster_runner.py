"""Turns one poster page into a print picture (PNG), a PDF with real letters and a small preview, on ARO's sandbox.

`JOB` is put in front of this program by draw.ts: {"html", "width", "height", "print": [mm, mm], "fonts", "uploads": {png, pdf, small}},
with "photo" and "logo" (links to the user's own pictures) and "ground" (the colour under the logo) when the poster has them.
The page measures itself first (page.ts, window.poster). This program measures what a page can't: how readable each line is on
the picture that is really behind it. Nothing is uploaded when something is wrong; the faults go back instead.
The last line of the output is ARO_POSTER and the result as JSON.
"""
import hashlib
import io
import json
import os
import re
import sys
import urllib.request

from PIL import Image, ImageOps
from playwright.sync_api import sync_playwright

Image.MAX_IMAGE_PIXELS = 60_000_000
MOST = 25_000_000


def faces(html: str, folder: str) -> str:
    """The font files this machine has, for the families the page names."""
    try:
        with open(f"{folder}/index.json", encoding="utf-8") as f:
            index = json.load(f)
    except (OSError, ValueError):
        return ""
    named = {n.strip().strip("'\"").lower() for stack in re.findall(r"font-family\s*:\s*([^;}<]+)", html) for n in stack.split(",")}
    css = []
    for fid in sorted({index[n] for n in named if n in index}):
        with open(f"{folder}/{fid}/face.css", encoding="utf-8") as f:
            css.append(f.read().replace("url(aro-fonts/", f"url(file://{os.path.abspath(folder)}/{fid}/"))
    return "".join(css)


def light(c) -> float:
    v = [x / 255 for x in c[:3]]
    v = [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in v]
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]


def readable(ink, back: Image.Image, box: dict) -> float:
    """The contrast of the words with the tenth of their background that suits them least."""
    x0, y0, x1, y1 = [int(v) for v in (box["l"], box["t"], box["r"], box["b"])]
    part = back.crop((max(0, x0), max(0, y0), min(back.width, x1 + 1), min(back.height, y1 + 1)))
    # A line thinner than the letters' strokes doesn't matter: look at spots of a few points.
    part = part.resize((max(1, part.width // 6), max(1, part.height // 6)), Image.BOX)
    a = light(ink)
    found = sorted((max(a, b) + 0.05) / (min(a, b) + 0.05) for b in (light(p) for p in part.getdata()))
    return found[len(found) // 10]


def fetch(link: str) -> Image.Image:
    """One of the user's own pictures, upright, without its hidden notes (place, camera)."""
    if link.startswith("https://"):
        with urllib.request.urlopen(urllib.request.Request(link, headers={"user-agent": "ARO"}), timeout=60) as res:
            body = res.read(MOST + 1)
        if len(body) > MOST:
            raise ValueError("the picture is too large")
    else:
        with open(link, "rb") as f:
            body = f.read()
    im = Image.open(io.BytesIO(body), formats=("PNG", "JPEG", "WEBP"))
    im = ImageOps.exif_transpose(im)
    im.info.clear()
    return im


def find_faces(im: Image.Image, model: str) -> list:
    """Every face as left, top, right, bottom, each 0 to 1 (OpenCV's YuNet). Without the finder on this machine there are none."""
    try:
        import cv2
        import numpy as np
        small = im.copy()
        small.thumbnail((1280, 1280), Image.LANCZOS)
        w, h = small.size
        found = cv2.FaceDetectorYN.create(model, "", (w, h), 0.75, 0.3, 200).detect(np.asarray(small)[:, :, ::-1].copy())[1]
    except Exception:  # noqa: BLE001 - a poster can be made without it
        return []
    boxes = [(max(0.0, x / w), max(0.0, y / h), min(1.0, (x + a) / w), min(1.0, (y + b) / h), b) for x, y, a, b in (tuple(float(v) for v in f[:4]) for f in (found if found is not None else []))]
    # People far away in a crowd don't decide where the photo goes.
    tall = max((b[4] for b in boxes), default=0)
    return [[round(v, 4) for v in b[:4]] for b in boxes if b[4] >= tall * 0.4][:40]


def plate(im: Image.Image, ground: str) -> tuple:
    """The logo cut to its edges, and the ground it needs to be seen on this page (None: it needs none)."""
    im = im.convert("RGBA")
    alpha = im.getchannel("A")
    clear = alpha.getextrema()[0] < 128
    if clear:
        im = im.crop(alpha.point(lambda v: 255 if v > 16 else 0).getbbox() or im.getbbox())
    im.thumbnail((1200, 1200), Image.LANCZOS)
    small = im.resize((64, 64), Image.BOX)
    if not clear:
        edge = [small.getpixel(p)[:3] for p in ((0, 0), (63, 0), (0, 63), (63, 63))]
        return im, "#%02x%02x%02x" % tuple(sorted(c[i] for c in edge)[1] for i in range(3))
    seen = [p[:3] for p in small.getdata() if p[3] > 128] or [(0, 0, 0)]
    page = light([int(ground[i:i + 2], 16) for i in (1, 3, 5)])
    weak = lambda back: sum((max(light(p), back) + 0.05) / (min(light(p), back) + 0.05) < 2 for p in seen) / len(seen)  # noqa: E731
    if weak(page) < 0.12:
        return im, None
    return im, "#ffffff" if weak(1.0) <= weak(0.006) else "#111111"


def put(url: str, body: bytes, kind: str) -> None:
    if not url.startswith("https://"):
        raise ValueError("upload links must be https")
    req = urllib.request.Request(url, data=body, method="PUT", headers={"content-type": kind, "x-upsert": "true"})
    with urllib.request.urlopen(req, timeout=120) as res:
        if res.status >= 300:
            raise ValueError(f"the upload was refused ({res.status})")


def main(job: dict) -> dict:
    w, h, keep = job["width"], job["height"], job.get("keep")
    html = job["html"].replace("<head>", "<head><style>" + faces(job["html"], job.get("fonts") or "/opt/aro-fonts") + "</style>", 1)
    seen: list = []
    if job.get("photo"):
        photo = fetch(job["photo"]).convert("RGB")
        photo.thumbnail((5000, 5000), Image.LANCZOS)
        seen = find_faces(photo, job.get("yunet") or "/opt/aro-clips/yunet.onnx")
        photo.save("photo.jpg", quality=94, subsampling=0)
    under = None
    if job.get("logo"):
        logo, under = plate(fetch(job["logo"]), job.get("ground") or "#ffffff")
        logo.save("logo.png")
        if under:
            html = html.replace("</head>", f"<style>.logo{{background:{under};padding:{round(min(w, h) * 0.012)}px}}</style></head>", 1)
    with open("poster.html", "w", encoding="utf-8") as f:
        f.write(html)
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox", "--force-color-profile=srgb"])
        page = browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=2)
        # The page needs nothing from anywhere.
        page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(("file:", "data:")) else r.abort())
        page.add_init_script(f"window.aroFaces = {json.dumps(seen)}")
        page.goto("file://" + os.path.abspath("poster.html"))
        page.wait_for_function("window.ready === true", timeout=60_000)
        found = page.evaluate("window.poster")
        placed = page.evaluate("window.photo ? window.photo.scale : 0")
        inks = page.evaluate("[...document.querySelectorAll('[data-word]')].map((e) => { const c = getComputedStyle(e).color.match(/[\\d.]+/g).map(Number); return c.length > 3 && c[3] === 0 ? null : c.slice(0, 3); })")
        page.add_style_tag(content="[data-word]{color:transparent!important}")
        bare = Image.open(io.BytesIO(page.screenshot(scale="css"))).convert("RGB")
        page.evaluate("document.head.lastElementChild.remove()")
        faults, short = list(found["faults"]), min(w, h)
        for word, ink in zip(found["words"], inks):
            if ink is None:
                continue
            word["contrast"] = round(readable(ink, bare, word["box"]), 1)
            if word["contrast"] < (3 if word["size"] >= short * 0.034 else 4.5) - 0.05:
                faults.append(f"{word['name']} is hard to read on the picture")
        out = {"faults": faults, "title": found["title"], "words": [{k: v for k, v in x.items() if k != "box"} for x in found["words"]]}
        if faults:
            browser.close()
            return out
        png = page.screenshot(type="png")
        mm = job["print"]
        pdf = page.pdf(width=f"{mm[0]}mm", height=f"{mm[1]}mm", scale=mm[0] / 25.4 * 96 / w, print_background=True, margin={k: "0" for k in ("top", "right", "bottom", "left")}, page_ranges="1")
        browser.close()
    small = Image.open(io.BytesIO(png)).convert("RGB")
    small.thumbnail((720, 720), Image.LANCZOS)
    b = io.BytesIO()
    small.quantize(256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.FLOYDSTEINBERG).save(b, "PNG", optimize=True)
    for name, body, kind in (("png", png, "image/png"), ("pdf", pdf, "application/pdf"), ("small", b.getvalue(), "image/png")):
        if keep:
            with open(f"{keep}.{name}".replace(".small", ".small.png"), "wb") as f:
                f.write(body)
        else:
            put(job["uploads"][name], body, kind)
        out[name] = {"bytes": len(body), "sha256": hashlib.sha256(body).hexdigest()}
    out["pixels"] = [w * 2, h * 2]
    if placed:
        out["photo"] = {"faces": len(seen), "dpi": round(w / placed / (mm[0] / 25.4))}
    return out


if __name__ == "__main__":
    try:
        result = main(JOB)  # noqa: F821 - put in front by draw.ts
    except Exception as err:  # noqa: BLE001 - the reason goes back in words
        result = {"error": f"{type(err).__name__}: {str(err)[:300]}"}
    print("\nARO_POSTER " + json.dumps(result))
    sys.exit(1 if result.get("error") else 0)
