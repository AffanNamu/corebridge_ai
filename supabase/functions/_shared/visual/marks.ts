// Places in photos (docs/VISUAL_INTELLIGENCE.md): every mark is in thousandths of the upright photo, so it stays right at
// any size on any screen. A model never writes coordinates for a mark: it names a numbered part ("P3") that ARO Vision
// located, and code looks the place up. A part without a place can't be marked.

import type { Finding, PictureAnalysis, Sureness } from '../vision/analysis.ts';
import { type Box, boxInPicture, type Pixels } from '../vision/pixels.ts';

export type MarkKind = 'box' | 'arrow' | 'point' | 'highlight';
export const MARK_KINDS: readonly MarkKind[] = ['box', 'arrow', 'point', 'highlight'];

export const isKindOfMark = (v: unknown): v is MarkKind => MARK_KINDS.includes(v as MarkKind);

export interface Part {
  /** "P1", "P2"... over all photos of the turn. */
  ref: string;
  imageId: string;
  photo: number;
  text: string;
  box: Box;
  sure: Sureness;
  /** Written words, rather than a thing. */
  words: boolean;
}

/** Everything located in the photos, numbered. */
export function partsOf(photos: { id: string; n: number; report: PictureAnalysis | null }[], max = 40): Part[] {
  const out: Part[] = [];
  for (const p of photos) {
    if (!p.report) continue;
    const add = (f: Finding, words: boolean) => {
      if (!f.box || out.length >= max) return;
      // The same thing seen twice (whole picture and closer look): keep one.
      const twin = out.find((o) => o.imageId === p.id && o.words === words && overlap(o.box, f.box!) > 0.7 && o.text.toLowerCase() === f.text.toLowerCase());
      if (twin) return;
      out.push({ ref: `P${out.length + 1}`, imageId: p.id, photo: p.n, text: f.text.replace(/\s+/g, ' ').slice(0, 160), box: f.box, sure: f.sure ?? (words ? 'sure' : 'likely'), words });
    };
    p.report.objects.forEach((f) => add(f, false));
    p.report.details.filter((f) => f.basis === 'seen').forEach((f) => add(f, false));
    p.report.text.forEach((f) => add(f, true));
  }
  return out;
}

const SURE_TEXT: Record<Sureness, string> = { sure: 'clear', likely: 'likely, not certain', guess: 'a guess' };

/** The numbered parts for the model. Places in words only: numbers would invite it to make some up. */
export function partsText(parts: Part[]): string {
  return parts.map((p) => `${p.ref} (photo ${p.photo}, ${whereIs(p.box)}, ${SURE_TEXT[p.sure]}): ${p.words ? `written "${p.text}"` : p.text}`).join('\n');
}

/** "top left", "in the middle". */
export function whereIs(box: Box): string {
  const x = (box[0] + box[2]) / 2, y = (box[1] + box[3]) / 2;
  const h = x < 333 ? 'left' : x > 667 ? 'right' : '', v = y < 333 ? 'top' : y > 667 ? 'bottom' : '';
  return [v, h].filter(Boolean).join(' ') || 'in the middle';
}

/** Shared area over the smaller box's area. */
export function overlap(a: Box, b: Box): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1]));
}

export const validBox = (v: unknown): v is Box =>
  Array.isArray(v) && v.length === 4 && v.every((n) => Number.isInteger(n) && n >= 0 && n <= 1000) && v[2] > v[0] && v[3] > v[1];

/** Pixels in a picture drawn at this size. */
export const boxToPixels = (box: Box, width: number, height: number): Box => [box[0] / 1000 * width, box[1] / 1000 * height, box[2] / 1000 * width, box[3] / 1000 * height];

/** The box after the picture is turned clockwise by quarter turns. */
export function turnBox(box: Box, quarters: number): Box {
  let [l, t, r, b] = box;
  for (let i = 0; i < ((quarters % 4) + 4) % 4; i++) [l, t, r, b] = [1000 - b, l, 1000 - t, r];
  return [l, t, r, b];
}

/** The box as seen in a cut-out of the picture; null when it isn't in it. */
export function boxInCrop(box: Box, crop: Box): Box | null {
  const w = crop[2] - crop[0], h = crop[3] - crop[1];
  const x = (n: number) => Math.round(Math.max(0, Math.min(1000, (n - crop[0]) / w * 1000)));
  const y = (n: number) => Math.round(Math.max(0, Math.min(1000, (n - crop[1]) / h * 1000)));
  const out: Box = [x(box[0]), y(box[1]), x(box[2]), y(box[3])];
  return out[2] > out[0] && out[3] > out[1] ? out : null;
}

/** A report on a cut-out, moved to the places in the whole photo. */
export function reportInPicture(report: PictureAnalysis, crop: Box): PictureAnalysis {
  const move = (f: Finding): Finding => (f.box ? { ...f, box: boxInPicture(f.box, crop), closer: true } : f);
  return { ...report, text: report.text.map(move), objects: report.objects.map(move), details: report.details.map(move) };
}

// ---------------------------------------------------------------------------------------------------------- photo quality

export interface Quality {
  /** Mean brightness 0 to 255. */
  light: number;
  /** Spread of brightness. */
  contrast: number;
  /** How sharp edges are (variance of the Laplacian); low means blurred or empty. */
  sharp: number;
  /** For the user: what to do better. Empty when the photo is fine. */
  problems: string[];
}

/** Looks only at the pixels; made to complain rarely, about photos nobody could use. */
export function photoQuality(p: Pixels): Quality {
  const step = Math.max(1, Math.floor(Math.max(p.width, p.height) / 512));
  const w = Math.floor(p.width / step), h = Math.floor(p.height / step);
  const g = new Float32Array(w * h);
  let sum = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const at = (y * step * p.width + x * step) * 4;
      const v = 0.299 * p.data[at] + 0.587 * p.data[at + 1] + 0.114 * p.data[at + 2];
      g[y * w + x] = v;
      sum += v;
    }
  }
  const n = w * h || 1;
  const light = sum / n;
  let spread = 0;
  for (const v of g) spread += (v - light) ** 2;
  let lap = 0, lap2 = 0, m = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
      lap += l;
      lap2 += l * l;
      m++;
    }
  }
  const contrast = Math.sqrt(spread / n);
  const sharp = m ? lap2 / m - (lap / m) ** 2 : 0;
  const problems: string[] = [];
  if (light < 32) problems.push('The photo is very dark: add light or turn on the flash.');
  else if (light > 238 && contrast < 25) problems.push('The photo is washed out: move the light so it doesn\'t shine into the camera.');
  if (sharp < 12 && contrast >= 10 && light >= 32) problems.push('The photo is blurred: hold the phone still, tap the part to focus, and try again.');
  if (Math.min(p.width, p.height) < 300) problems.push('The photo is very small: go closer or send the original.');
  return { light, contrast, sharp, problems };
}
