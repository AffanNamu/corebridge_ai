// Turning, cropping and enlarging a picture, in plain JavaScript (jpeg-js, BSD-3-Clause; upng-js, MIT). Used only when
// ARO Vision needs it: a phone photo stored on its side, or a small detail to look at again. PNG and JPEG only.

import jpeg from 'npm:jpeg-js@0.4.4';
import UPNG from 'npm:upng-js@2.1.0';
import type { PictureInfo } from './image_info.ts';

export interface Pixels {
  width: number;
  height: number;
  /** RGBA, 4 bytes a pixel. */
  data: Uint8Array;
}

/** Left, top, right, bottom in thousandths of the picture (0 to 1000), measured on the upright picture. */
export type Box = [number, number, number, number];

/** Decoding is done on the server's CPU, which each request has little of: larger pictures are read whole, never cropped. */
export const MAX_DECODE_PIXELS = 6_000_000;
const CROP_TARGET = 1024;
/** Below this many pixels on the short side, ARO Vision reads the words right but puts them too high or too low. */
const SHORT_SIDE = 700;
const LONG_SIDE = 2048;
const MAX_ENLARGE = 4;
const QUALITY = 88;

export function canDecode(info: PictureInfo): boolean {
  const n = info.width * info.height;
  return (info.type === 'image/jpeg' || info.type === 'image/png') && n > 0 && n <= MAX_DECODE_PIXELS;
}

/** The picture's pixels, turned upright. Throws when the file is damaged. */
export function decodePicture(bytes: Uint8Array, info: PictureInfo): Pixels {
  if (!canDecode(info)) throw new Error('This picture is not decoded.');
  let px: Pixels;
  if (info.type === 'image/jpeg') {
    const d = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: MAX_DECODE_PIXELS / 1e6, maxMemoryUsageInMB: 160 });
    px = { width: d.width, height: d.height, data: d.data as Uint8Array };
  } else {
    const d = UPNG.decode(bytes.slice().buffer);
    px = { width: d.width, height: d.height, data: new Uint8Array(UPNG.toRGBA8(d)[0]) };
  }
  return turn(px, info.orientation);
}

/** Applies an EXIF orientation (1 to 8). */
export function turn(p: Pixels, orientation: number): Pixels {
  if (orientation <= 1 || orientation > 8) return p;
  const { width: w, height: h } = p;
  const swap = orientation >= 5;
  const out: Pixels = { width: swap ? h : w, height: swap ? w : h, data: new Uint8Array(p.data.length) };
  const src = new Uint32Array(p.data.buffer, p.data.byteOffset, w * h);
  const dst = new Uint32Array(out.data.buffer);
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      let sx = x, sy = y;
      switch (orientation) {
        case 2: sx = w - 1 - x; break;
        case 3: sx = w - 1 - x; sy = h - 1 - y; break;
        case 4: sy = h - 1 - y; break;
        case 5: sx = y; sy = x; break;
        case 6: sx = y; sy = h - 1 - x; break;
        case 7: sx = w - 1 - y; sy = h - 1 - x; break;
        case 8: sx = w - 1 - y; sy = x; break;
      }
      dst[y * out.width + x] = src[sy * w + sx];
    }
  }
  return out;
}

/** The box with some room around it, never thinner than a twentieth of the picture. */
export function widen(box: Box): Box {
  const [l, t, r, b] = box;
  const grow = (a: number, z: number): [number, number] => {
    const pad = Math.max((z - a) * 0.2, (50 - (z - a)) / 2, 10);
    return [Math.max(0, Math.round(a - pad)), Math.min(1000, Math.round(z + pad))];
  };
  const [nl, nr] = grow(l, r);
  const [nt, nb] = grow(t, b);
  return [nl, nt, nr, nb];
}

/** How many times to enlarge a picture so that positions in it are read right (1: it is large enough). */
export function enlargeBy(width: number, height: number): number {
  return Math.max(1, Math.min(MAX_ENLARGE, SHORT_SIDE / Math.min(width, height), LONG_SIDE / Math.max(width, height)));
}

/** Cuts a region out and enlarges it (at most 4 times), as a JPEG. */
export function cropPicture(p: Pixels, box: Box): Uint8Array {
  const x0 = Math.min(p.width - 1, Math.floor(box[0] / 1000 * p.width));
  const y0 = Math.min(p.height - 1, Math.floor(box[1] / 1000 * p.height));
  const w = Math.max(1, Math.min(p.width - x0, Math.ceil((box[2] - box[0]) / 1000 * p.width)));
  const h = Math.max(1, Math.min(p.height - y0, Math.ceil((box[3] - box[1]) / 1000 * p.height)));
  return scaled(p, x0, y0, w, h, Math.max(0.05, Math.min(MAX_ENLARGE, CROP_TARGET / Math.max(w, h)), enlargeBy(w, h)));
}

/** The part of the picture that starts at x0, y0, made larger or smaller, as a JPEG. */
function scaled(p: Pixels, x0: number, y0: number, w: number, h: number, scale: number): Uint8Array {
  const ow = Math.max(1, Math.round(w * scale));
  const oh = Math.max(1, Math.round(h * scale));
  const out = new Uint8Array(ow * oh * 4);
  for (let y = 0; y < oh; y++) {
    const fy = Math.min(h - 1, Math.max(0, (y + 0.5) / scale - 0.5));
    const ya = Math.floor(fy), yb = Math.min(h - 1, ya + 1), wy = fy - ya;
    for (let x = 0; x < ow; x++) {
      const fx = Math.min(w - 1, Math.max(0, (x + 0.5) / scale - 0.5));
      const xa = Math.floor(fx), xb = Math.min(w - 1, xa + 1), wx = fx - xa;
      const a = ((y0 + ya) * p.width + x0 + xa) * 4, b = ((y0 + ya) * p.width + x0 + xb) * 4;
      const c = ((y0 + yb) * p.width + x0 + xa) * 4, d = ((y0 + yb) * p.width + x0 + xb) * 4;
      const at = (y * ow + x) * 4;
      // Transparent parts are shown on white: a JPEG has no transparency.
      const alpha = p.data[a + 3] / 255;
      for (let k = 0; k < 3; k++) {
        const v = (p.data[a + k] * (1 - wx) + p.data[b + k] * wx) * (1 - wy) + (p.data[c + k] * (1 - wx) + p.data[d + k] * wx) * wy;
        out[at + k] = v * alpha + 255 * (1 - alpha);
      }
      out[at + 3] = 255;
    }
  }
  return new Uint8Array(jpeg.encode({ data: out, width: ow, height: oh }, QUALITY).data);
}

/** The whole picture as an upright JPEG, `scale` times as large. */
export function encodePicture(p: Pixels, scale = 1): Uint8Array {
  if (scale !== 1) return scaled(p, 0, 0, p.width, p.height, scale);
  return new Uint8Array(jpeg.encode({ data: p.data, width: p.width, height: p.height }, QUALITY).data);
}

/** A box found inside a crop, in the original picture's thousandths. */
export function boxInPicture(inCrop: Box, crop: Box): Box {
  const w = crop[2] - crop[0], h = crop[3] - crop[1];
  return [
    Math.round(crop[0] + inCrop[0] / 1000 * w), Math.round(crop[1] + inCrop[1] / 1000 * h),
    Math.round(crop[0] + inCrop[2] / 1000 * w), Math.round(crop[1] + inCrop[3] / 1000 * h),
  ];
}
