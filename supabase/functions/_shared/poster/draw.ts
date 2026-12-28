// The poster's page as one job for the sandbox (docs/POSTERS.md), and what came back from it.

import { posterPage } from './page.ts';
import { POSTER_RUNNER } from './poster_runner.ts';
import { coloursOf, FORMATS, type PosterSpec } from './spec.ts';

export interface Drawn {
  faults: string[];
  title?: { size: number; lines: number };
  words?: { name: string; size: number; contrast?: number }[];
  png?: { bytes: number; sha256: string };
  pdf?: { bytes: number; sha256: string };
  small?: { bytes: number; sha256: string };
  pixels?: [number, number];
  /** The user's photo on it: how many faces were found, and its sharpness on paper in dots an inch. */
  photo?: { faces: number; dpi: number };
  error?: string;
}

/** The program for the sandbox. `photo` and `logo` are links to the user's own pictures; `fonts`, `keep` and
 * `yunet` are for a run on this computer (scripts and tests). */
export function posterProgram(spec: PosterSpec, seed: string, more: { uploads?: Record<'png' | 'pdf' | 'small', string>; photo?: string; logo?: string; fonts?: string; keep?: string; yunet?: string }): string {
  const { width, height, mm } = FORMATS[spec.format];
  // JSON inside JSON, in plain ASCII: a text Python reads as it is, whatever the poster says (an emoji is two codes in both).
  const job = JSON.stringify({ html: posterPage(spec, seed), width, height, print: mm, ...(spec.logo ? { ground: coloursOf(spec).ground } : {}), ...more }).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `import json as _json\nJOB = _json.loads(${JSON.stringify(job)})\n${POSTER_RUNNER}`;
}

export function readDrawn(output: unknown): Drawn | null {
  const line = String(output ?? '').split('\n').reverse().find((l) => l.startsWith('ARO_POSTER '));
  if (!line) return null;
  try {
    const x = JSON.parse(line.slice(11));
    return x && typeof x === 'object' ? { ...x, faults: Array.isArray(x.faults) ? x.faults.filter((f: unknown) => typeof f === 'string') : [] } : null;
  } catch {
    return null;
  }
}
