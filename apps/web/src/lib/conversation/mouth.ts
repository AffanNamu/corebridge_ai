import { KINDS, SCALES, TABLES } from './mouth-data.ts';
import type { Beat } from './speech.ts';

// How a mouth moves while it says something. People don't make one mouth for every sound: the jaw goes up and down softly
// with the syllables, and the lips are already on their way to the next sound. A small model has learned this from a large
// one that has seen many people talk (scripts/voice/mouth_train.py). The app has the same
// (apps/mobile/lib/core/avatar/mouth.dart), and both are tested with the same sentences.

/** The place of a mouth: how far the jaw is down, the lips from wide to round, and a smaller third movement. */
export interface MouthPlace { jaw: number; shape: number; third: number }
export const CLOSED: MouthPlace = { jaw: 0, shape: 0, third: 0 };

/** Pictures a sound (a beat's length of 1 is 80 ms, a picture 40 ms), and those before and after the words. */
const PER_BEAT = 2, BEFORE = 4, AFTER = 8;
const NARROW = 16, WIDE = 40, REACH = 7, SOFT = 0.22;

let read: Float32Array[] | undefined;
function tables(): Float32Array[] {
  if (read) return read;
  const text = atob(TABLES), bytes = new DataView(Uint8Array.from(text, (c) => c.charCodeAt(0)).buffer);
  let at = 0;
  return (read = [(KINDS.length + 1) * NARROW, WIDE * NARROW * REACH, WIDE, WIDE * WIDE * REACH, WIDE, WIDE * WIDE * REACH, WIDE, 3 * WIDE, 3].map((size, k) => {
    const out = Float32Array.from({ length: size }, (_, i) => bytes.getInt16((at + i) * 2, true) * SCALES[k]!);
    at += size;
    return out;
  }));
}

/**
 * Lips that touch must be seen to touch, whatever the jaw is about to do: how far it may be down for these sounds. Round lips
 * reach each other with a lower jaw.
 */
const SHUT: Record<string, number> = { m: 0.05, b: 0.05, p: 0.05, f: 0.6, v: 0.6 };

function layer(x: Float32Array, n: number, wide: number, by: Float32Array, plus: Float32Array): Float32Array {
  const size = wide * REACH, out = new Float32Array(n * WIDE), near = new Float32Array(size);
  for (let i = 0; i < n; i++) {
    for (let r = 0; r < REACH; r++) { const from = Math.min(n - 1, Math.max(0, i + r - (REACH >> 1))) * wide; near.set(x.subarray(from, from + wide), r * wide); }
    for (let o = 0; o < WIDE; o++) {
      let v = plus[o]!;
      for (let k = 0, w = o * size; k < size; k++, w++) v += near[k]! * by[w]!;
      if (v > 0) out[i * WIDE + o] = v;
    }
  }
  return out;
}

/** The mouth of a whole sentence, 25 places a second. */
export class MouthCurve {
  private places: Float32Array;

  constructor(beats: Beat[]) {
    const n = Math.ceil(beats.reduce((sum, b) => sum + b.long, 0) * PER_BEAT) + BEFORE + AFTER;
    const [sounds, a, aPlus, b, bPlus, c, cPlus, last, lastPlus] = tables() as [Float32Array, Float32Array, Float32Array, Float32Array, Float32Array, Float32Array, Float32Array, Float32Array, Float32Array];

    // Which sounds a picture belongs to, and how loud they are.
    let x: Float32Array = new Float32Array(n * NARROW);
    const silent = new Float32Array(n).fill(1);
    let at = BEFORE;
    for (const s of beats) {
      const end = at + s.long * PER_BEAT, kind = Math.max(0, KINDS.indexOf(s.sound)), loud = Math.log2(s.size);
      for (let i = Math.max(0, Math.floor(at) - 1); i < Math.min(n, Math.floor(end) + 2); i++) {
        const part = Math.min(end, i + 0.5) - Math.max(at, i - 0.5);
        if (part <= 0) continue;
        silent[i]! -= part;
        for (let k = 0; k < NARROW; k++) x[i * NARROW + k]! += part * (sounds[kind * NARROW + k]! + loud * sounds[KINDS.length * NARROW + k]!);
      }
      at = end;
    }
    for (let i = 0; i < n; i++) for (let k = 0; k < NARROW; k++) x[i * NARROW + k]! += Math.max(0, silent[i]!) * sounds[k]!;
    x = layer(layer(layer(x, n, NARROW, a, aPlus), n, WIDE, b, bPlus), n, WIDE, c, cPlus);
    const raw = new Float32Array(n * 3), out = (this.places = new Float32Array(n * 3));
    for (let i = 0; i < n; i++) {
      for (let o = 0; o < 3; o++) {
        let v = lastPlus[o]!;
        for (let k = 0; k < WIDE; k++) v += x[i * WIDE + k]! * last[o * WIDE + k]!;
        raw[i * 3 + o] = v;
      }
    }
    // A little of the pictures before and after: a jaw is heavy and never jumps.
    for (let k = 0; k < n * 3; k++) out[k] = (1 - 2 * SOFT) * raw[k]! + SOFT * (raw[k < 3 ? k : k - 3]! + raw[k + 3 < n * 3 ? k + 3 : k]!);

    at = BEFORE;
    for (const s of beats) {
      const middle = at + (s.long * PER_BEAT) / 2, most = SHUT[s.sound];
      at += s.long * PER_BEAT;
      if (most === undefined) continue;
      const k = Math.min(n - 1, Math.round(middle)), over = out[k * 3]! - most - out[k * 3 + 1]! * 0.6;
      if (over <= 0) continue;
      const half = 2.8 + (s.long * PER_BEAT) / 2;
      for (let i = Math.max(0, Math.ceil(middle - half)); i <= Math.min(n - 1, middle + half); i++) out[i * 3]! -= over * Math.cos((((i - middle) / half) * Math.PI) / 2) ** 2;
    }
  }

  /** The place at this moment of the sentence, in sounds. Between two pictures it goes on in a soft curve. */
  at(position: number): MouthPlace {
    const n = this.places.length / 3, p = Math.min(n - 1, Math.max(0, position * PER_BEAT + BEFORE)), i = Math.floor(p), t = p - i;
    const one = (o: number) => {
      const v = (k: number) => this.places[Math.min(n - 1, Math.max(0, k)) * 3 + o]!;
      const a = v(i - 1), b = v(i), c = v(i + 1), d = v(i + 2);
      return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
    };
    return { jaw: one(0), shape: one(1), third: one(2) };
  }
}
