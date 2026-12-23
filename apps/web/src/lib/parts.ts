// ARO's parts library (docs/PARTS_LIBRARY.md). The app has the same: apps/mobile/lib/core/studios/parts.dart.

import { callFn } from './api';

/** [number, name, kind, other uses] */
export type Pin = [string, string, string, string[]?];
export interface PartRow { id: number; name: string; about: string; package: string; pin_count: number; sheet: string }
export interface PartFound { match: 'exact' | 'order' | 'family' | 'mention' | 'search'; whole: boolean; more: boolean; parts: PartRow[] }

export const findParts = (query: string, offset = 0) => callFn<PartFound>('aro-knowledge', 'parts_find', { query, offset });
export const getPart = (id: number) => callFn<{ part: PartRow & { pins: Pin[] } }>('aro-knowledge', 'part_get', { id }).then((r) => r.part);

/** What the user should know about how the results fit what they typed. */
export const matchNote = (f: PartFound): string =>
  !f.parts.length ? 'Nothing found. Check the number, or describe what the part does.'
    : f.match === 'order' ? 'Found by its ordering code. The end of the code stands for the package, temperature or packing.'
      : f.match === 'family' ? 'No part has exactly this name. These begin the same way and may differ from it.'
        : f.match === 'mention' ? 'No part has this name. These carry it or name it.'
          : f.match === 'search' && !f.whole ? 'Nothing matches every word. These are the nearest parts.' : '';

const KINDS: Record<string, string> = {
  in: 'Input', out: 'Output', 'in/out': 'Input or output', 'power in': 'Supply', 'power out': 'Supply output', 'three-state': 'Three-state output', passive: 'Passive', 'open collector': 'Open collector',
  'open emitter': 'Open emitter', 'not connected': 'Not connected', free: 'Free',
};
export const pinKind = (kind: string): string => KINDS[kind] ?? '';
/** "~{RESET}/PC6" in pieces; `low`: written with a line above, active when low. */
export const pinName = (name: string): { text: string; low: boolean }[] =>
  [...name.matchAll(/~\{([^}]*)\}|([^~]+|~)/g)].map((m) => (m[1] !== undefined ? { text: m[1], low: true } : { text: m[2]!, low: false })).filter((x) => x.text);
/** The pins whose number, name or other use has the words. */
export const pinsWith = (pins: Pin[], words: string): Pin[] => {
  const w = words.trim().toLowerCase();
  return w ? pins.filter((p) => p[0].toLowerCase() === w || [p[1], ...(p[3] ?? [])].some((n) => n.replace(/[~{}]/g, '').toLowerCase().includes(w))) : pins;
};
export const packageName = (p: string): string => p.replace(/_/g, ' ');
