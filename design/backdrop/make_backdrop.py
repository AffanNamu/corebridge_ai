"""Draws the ARO AI background: large, smooth folds of emerald light on near-black green (dark), and soft green on white (light).

One picture for the app and the website, so both look the same: tall for phones, wide for tablets and computers.
Run: python3 design/backdrop/make_backdrop.py   (needs numpy and Pillow; design/test_tokens.py checks that text stays readable on it)
"""
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
OUT = (ROOT / "apps/mobile/assets/backdrop", ROOT / "apps/web/public/backdrop")
SIZES = {"tall": (780, 1688), "wide": (1600, 1000)}

# Each fold is a sheet of light whose edge is a curve across the picture, from back to front:
# where the edge starts (left) and ends (right), its two swings, how far its light reaches, and how strong it is.
# Heights and reaches are parts of the picture's height.
FOLDS = [
    dict(a=0.30, b=-0.22, s1=0.10, p1=0.4, s2=0.030, p2=1.1, reach=0.42, light=0.78),
    dict(a=0.52, b=-0.02, s1=0.13, p1=1.0, s2=0.035, p2=2.4, reach=0.32, light=0.66),
    dict(a=1.02, b=0.56, s1=0.11, p1=2.2, s2=0.030, p2=0.2, reach=0.36, light=0.90),
    dict(a=1.16, b=0.80, s1=0.09, p1=3.0, s2=0.025, p2=1.6, reach=0.26, light=1.00),
]
DARK = dict(ground=("#03100B", "#05170F"), glow="#094530", sheen="#35C48A", shade=0.50)
LIGHT = dict(ground=("#F7FBF8", "#EEF7F1"), glow="#C2EBD4", sheen="#FFFFFF", shade=0.0)


def rgb(h: str) -> np.ndarray:
    return np.array([int(h[i:i + 2], 16) for i in (1, 3, 5)], dtype=np.float64) / 255


def smooth(x: np.ndarray, a: float, b: float) -> np.ndarray:
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def draw(size: tuple[int, int], look: dict, dark: bool) -> Image.Image:
    w, h = size
    y, x = np.mgrid[0:h, 0:w].astype(np.float64)
    x, y = x / (w - 1), y / (h - 1)
    down = smooth(y, 0, 1)[..., None]
    img = rgb(look["ground"][0]) * (1 - down) + rgb(look["ground"][1]) * down
    for i, f in enumerate(FOLDS):
        edge = f["a"] + (f["b"] - f["a"]) * x + f["s1"] * np.sin(np.pi * 1.25 * x + f["p1"]) + f["s2"] * np.sin(np.pi * 2.6 * x + f["p2"])
        slope = np.gradient(edge, axis=1) * (w - 1) * h / w
        d = (y - edge) / np.sqrt(1 + slope ** 2 * 0.35)
        inside = smooth(d, -0.004, 0.010)
        # Light falls off away from the edge, and is stronger where the fold turns towards the light (the right).
        along = 0.45 + 0.55 * smooth(x + 0.25 * np.sin(2 * np.pi * (x * 0.7 + i * 0.23)), 0.05, 1.05)
        body = np.exp(-np.clip(d, 0, None) / f["reach"] * 2.2) * inside * along * f["light"]
        rim = np.exp(-((d - 0.010) / 0.011) ** 2) * inside * along * f["light"]
        # A soft shadow of the sheet on the one behind it gives depth.
        cast = np.exp(-np.clip(-d, 0, None) / 0.07) * (1 - inside) * look["shade"] * along * f["light"]
        img = img * (1 - cast[..., None] * (0.7 if dark else 0.35))
        glow, sheen = rgb(look["glow"]), rgb(look["sheen"])
        img = img * (1 - body[..., None] * 0.85) + glow * body[..., None] * 0.85
        img = img + (sheen - img) * (rim[..., None] * (0.09 if dark else 0.60))
    if dark:
        # Calm in the middle, where words stand.
        calm = 1 - 0.35 * np.exp(-(((x - 0.45) / 0.42) ** 2 + ((y - 0.46) / 0.26) ** 2))
        img = rgb(look["ground"][0]) * (1 - calm[..., None]) + img * calm[..., None]
    # A grain too fine to see keeps the smooth dark parts from breaking into bands.
    noise = np.random.default_rng(7).normal(0, 0.55 / 255, (h, w, 1))
    return Image.fromarray((np.clip(img + noise, 0, 1) * 255 + 0.5).astype(np.uint8))


def main() -> None:
    for folder in OUT:
        folder.mkdir(parents=True, exist_ok=True)
    for name, look in (("dark", DARK), ("light", LIGHT)):
        for shape, size in SIZES.items():
            picture = draw(size, look, name == "dark")
            for folder in OUT:
                picture.save(folder / f"{name}-{shape}.webp", quality=97, method=6)


if __name__ == "__main__":
    main()
