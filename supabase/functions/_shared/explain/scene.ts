// ARO's design visualization (docs/DESIGN_VISUALIZATION.md): checks an explanation and lays it out. What comes in says which parts
// there are, what connects them and what each scene shows; where things stand, how wires run and how long a scene lasts is worked
// out here, never by a model. The result is what player.js draws.

import { isTape, type Tape } from '../video/tape.ts';
import { cleanLook, type FilmLook, PACE, paint, type Paint, type Pattern, type Finish, type Shape, shapeOf } from './look.ts';
import { PLAYER } from './player_text.ts';

export type Basis = 'concept' | 'design' | 'verified';
export type PartKind = 'compute' | 'memory' | 'control' | 'io' | 'power' | 'analog' | 'plain';
export const PART_KINDS: PartKind[] = ['compute', 'memory', 'control', 'io', 'power', 'analog', 'plain'];

export interface PartSpec { id: string; label: string; sub?: string; kind?: PartKind; /** Column and row, for a layout that is known. */ at?: [number, number]; /** Columns and rows it covers. */ span?: [number, number]; /** What it looks like (look.ts). */ shape?: Shape }
export interface LinkSpec { id: string; from: string; to: string; kind?: 'data' | 'control' | 'power'; bits?: number; label?: string; both?: boolean }
export interface Flow { step: number; link: string; value?: string; back?: boolean }
export interface Setting { step: number; part: string; text: string }
export interface WaveData { from: number; to: number; tick: number; signals: { name: string; bits: number; at: [number, string][] }[] }
export interface PlotData { log: boolean; xunit: string; unit: string; x: number[]; series: { name: string; y: number[] }[] }
export interface ResultRow { ok?: boolean; value: string; text: string; tool?: string }
export interface SceneSpec {
  title: string; say: string; view?: 'plan' | 'depth'; zoom?: boolean; show?: string[]; focus?: string[]; flows?: Flow[]; set?: Setting[];
  wave?: WaveData; plot?: PlotData; result?: ResultRow[]; basis?: Basis; seconds?: number;
}
export interface FilmSpec { title: string; ground?: string; look?: FilmLook; parts: PartSpec[]; links: LinkSpec[]; scenes: SceneSpec[] }

export interface FilmPart { id: string; label: string; sub?: string; kind: PartKind; x: number; y: number; z: number; w: number; d: number; h: number; plate?: boolean; shape?: Shape; color?: string }
export interface FilmLink { id: string; from: string; to: string; kind: 'data' | 'control' | 'power'; bits: number; label?: string; both?: boolean; path: [number, number][] }
export interface Film {
  title: string; floor: number; theme: 'dark' | 'light'; words: Record<string, string>; parts: FilmPart[]; links: FilmLink[]; scenes: (SceneSpec & { basis: Basis; seconds: number })[];
  /** How it is painted, when it is not ARO's own way. */
  paint?: Paint; style?: { pattern: Pattern; finish: Finish; big?: boolean };
  /** Shown as an old video tape. On a screen the player does it; for a video the sandbox does (filmVideo leaves it out). */
  tape?: Tape;
  mode?: 'video'; width?: number; height?: number; from?: number; length?: number; autoplay?: boolean;
}

export const LIMITS = { parts: 40, links: 80, scenes: 7, minScenes: 3, label: 22, sub: 28, title: 40, words: 22, value: 12, steps: 6, fresh: 6, bigGrid: 40 };
export const WORDS = { concept: 'Concept drawing', design: 'Drawn from the design', verified: 'Results of the tools', play: 'Play', pause: 'Pause' };

/** What is wrong with an explanation, for whoever wrote it. Empty when it can be drawn. */
export function problems(f: FilmSpec, own = false): string[] {
  const out: string[] = [], ids = new Set<string>(), wires = new Set<string>();
  const long = (what: string, s: string | undefined, most: number) => { if ((s ?? '').length > most) out.push(`${what} "${s!.slice(0, 40)}" is longer than ${most} characters.`); };
  if (!f.title?.trim()) out.push('The film needs a title.');
  long('The title', f.title, LIMITS.title);
  if ((!f.parts.length && !own) || f.parts.length > LIMITS.parts) out.push(`Give 1 to ${LIMITS.parts} parts.`);
  if (f.links.length > LIMITS.links) out.push(`Give at most ${LIMITS.links} links.`);
  for (const p of f.parts) {
    if (!/^[\w[\].]{1,60}$/.test(p.id)) out.push(`"${p.id}" can't be the id of a part: use letters, digits and _.`);
    if (ids.has(p.id)) out.push(`Two parts are called "${p.id}".`);
    ids.add(p.id);
    if (!p.label?.trim()) out.push(`The part ${p.id} needs a label.`);
    long(`The label of ${p.id}`, p.label, LIMITS.label);
    long(`The second line of ${p.id}`, p.sub, LIMITS.sub);
    if (p.kind && !PART_KINDS.includes(p.kind)) out.push(`The kind of ${p.id} must be one of ${PART_KINDS.join(', ')}.`);
  }
  for (const l of f.links) {
    if (wires.has(l.id)) out.push(`Two links are called "${l.id}".`);
    wires.add(l.id);
    if (l.from === l.to || !ids.has(l.from) || !ids.has(l.to)) out.push(`The link ${l.id} must join two different parts that exist.`);
    long(`The label of the link ${l.id}`, l.label, LIMITS.value);
  }
  if (f.scenes.length < (own ? 1 : LIMITS.minScenes) || f.scenes.length > LIMITS.scenes) out.push(`Give ${LIMITS.minScenes} to ${LIMITS.scenes} scenes.`);
  const shown = new Set<string>(), ends = new Map(f.links.map((l) => [l.id, l]));
  f.scenes.forEach((s, i) => {
    const at = `Scene ${i + 1}`;
    if (!s.title?.trim() || !s.say?.trim()) out.push(`${at} needs a title and a sentence.`);
    long(`${at}: the title`, s.title, LIMITS.title);
    if ((s.say ?? '').trim().split(/\s+/).length > LIMITS.words) out.push(`${at}: the sentence has more than ${LIMITS.words} words. Say one thing.`);
    for (const id of [...s.show ?? [], ...s.focus ?? [], ...(s.set ?? []).map((x) => x.part)]) if (!ids.has(id)) out.push(`${at} names the part "${id}", which does not exist.`);
    const fresh = (s.show ?? []).filter((id) => !shown.has(id));
    if (!own && fresh.length > LIMITS.fresh) out.push(`${at} shows ${fresh.length} new parts at once. Show at most ${LIMITS.fresh}.`);
    fresh.forEach((id) => shown.add(id));
    for (const id of [...s.focus ?? [], ...(s.set ?? []).map((x) => x.part)]) if (ids.has(id) && !shown.has(id)) out.push(`${at} uses the part "${id}" before any scene shows it.`);
    for (const x of s.flows ?? []) {
      const l = ends.get(x.link);
      if (!l) out.push(`${at} uses the link "${x.link}", which does not exist.`);
      else if (!shown.has(l.from) || !shown.has(l.to)) out.push(`${at} moves something along "${x.link}" before both its parts are shown.`);
      long(`${at}: the value`, x.value, LIMITS.value);
    }
    for (const x of s.set ?? []) long(`${at}: the value`, x.text, LIMITS.value);
    if ([...s.flows ?? [], ...s.set ?? []].some((x) => !Number.isInteger(x.step) || x.step < 1 || x.step > LIMITS.steps)) out.push(`${at}: steps are whole numbers from 1 to ${LIMITS.steps}.`);
    if (!own && (s.wave || s.plot || s.result || (s.basis && s.basis !== 'concept'))) out.push(`${at}: only ARO's tools can add measured results.`);
  });
  for (const id of ids) if (!shown.has(id)) out.push(`No scene shows the part "${id}".`);
  return [...new Set(out)];
}

// ------------------------------------------------------------------------------------------------------------- where parts stand

const STEP = 0.4, PART = { w: 3.2, d: 2, h: 0.5 }, GAP = { x: 2, y: 1.2 };
const HIGH: Partial<Record<Shape, number>> = { chip: 0.42, round: 1.15, gear: 0.45, passive: 0.5, diode: 0.5, connector: 0.85, coil: 0.8, battery: 0.8, panel: 0.16, screen: 0.3, module: 0.5 };

/** Column and row of each part: as given, or by the way things flow, sources left. */
export function cells(f: FilmSpec): Record<string, { c: number; r: number; w: number; h: number }> {
  const out: Record<string, { c: number; r: number; w: number; h: number }> = {};
  if (f.parts.every((p) => p.at)) {
    for (const p of f.parts) out[p.id] = { c: p.at![0], r: p.at![1], w: p.span?.[0] ?? 1, h: p.span?.[1] ?? 1 };
    return out;
  }
  const next: Record<string, string[]> = Object.fromEntries(f.parts.map((p) => [p.id, []])), before: Record<string, string[]> = Object.fromEntries(f.parts.map((p) => [p.id, []]));
  // A wire that closes a circle doesn't decide the order.
  const mark: Record<string, number> = {}, wires = f.links.filter((l) => next[l.from] && next[l.to]);
  const visit = (id: string) => {
    mark[id] = 1;
    for (const l of wires) if (l.from === id) { if (mark[l.to] === 1) continue; if (!next[id].includes(l.to)) { next[id].push(l.to); before[l.to].push(id); } if (!mark[l.to]) visit(l.to); }
    mark[id] = 2;
  };
  const entry = f.parts.filter((p) => !wires.some((l) => l.to === p.id));
  for (const p of [...entry, ...f.parts]) if (!mark[p.id]) visit(p.id);
  const layer: Record<string, number> = {}, depth = (id: string): number => layer[id] ??= before[id].length ? 1 + Math.max(...before[id].map(depth)) : 0;
  f.parts.forEach((p) => depth(p.id));
  // A source stands next to what it feeds, not at the far left.
  for (const p of f.parts) if (!before[p.id].length && next[p.id].length) layer[p.id] = Math.min(...next[p.id].map((id) => layer[id])) - 1;
  let columns: string[][] = [];
  f.parts.forEach((p) => (columns[layer[p.id]] ??= []).push(p.id));
  columns = Array.from(columns, (c) => c ?? []);
  // A long thin row of parts is folded; a very high column is split.
  columns = columns.flatMap((c) => (c.length > 5 ? [c.filter((_, i) => i % 2 === 0), c.filter((_, i) => i % 2 === 1)] : [c])).filter((c) => c.length);
  const place = () => { const y: Record<string, number> = {}; columns.forEach((c) => c.forEach((id, i) => { y[id] = i - (c.length - 1) / 2; })); return y; };
  for (let n = 0; n < 6; n++) {
    for (const c of n % 2 ? [...columns].reverse() : columns) {
      const y = place(), want = (id: string) => { const near = [...before[id], ...next[id]].map((x) => y[x]); return near.length ? near.reduce((a, b) => a + b, 0) / near.length : y[id]; };
      const w = new Map(c.map((id) => [id, want(id)]));
      c.sort((a, b) => w.get(a)! - w.get(b)! || y[a] - y[b]);
    }
  }
  if (columns.length > 6) {
    // Two rows, the second one running back, like a line that turns.
    const half = Math.ceil(columns.length / 2), high = Math.max(...columns.slice(0, half).map((c) => c.length));
    columns.forEach((c, i) => c.forEach((id, k) => { out[id] = { c: i < half ? i : columns.length - 1 - i, r: k + (i < half ? (high - c.length) / 2 : high), w: 1, h: 1 }; }));
    return out;
  }
  const high = Math.max(...columns.map((c) => c.length));
  columns.forEach((c, i) => c.forEach((id, k) => { out[id] = { c: i, r: k + (high - c.length) / 2, w: 1, h: 1 }; }));
  return out;
}

const snap = (v: number) => Math.round(v / STEP) * STEP;
const tidy = (v: number) => Math.round(v * 100) / 100;

function stand(f: FilmSpec, tall = false, look?: FilmLook): FilmPart[] {
  const at = cells(f), px = PART.w + GAP.x, py = PART.d + GAP.y;
  // A tall picture: columns become rows when that fills it better.
  const all = Object.values(at), wide = Math.max(...all.map((c) => c.c + c.w)) - Math.min(...all.map((c) => c.c)), high = Math.max(...all.map((c) => c.r + c.h)) - Math.min(...all.map((c) => c.r));
  if (tall && wide * px > high * py) for (const id in at) { const { c, r, w, h } = at[id]; at[id] = { c: r, r: c, w: h, h: w }; }
  return f.parts.map((p) => {
    const c = at[p.id], shape = look?.shapes?.[p.id] ?? p.shape ?? (look?.finish === 'real' ? shapeOf(p) : undefined), color = look?.colors?.[p.id] ?? look?.parts;
    return { id: p.id, label: p.label.trim(), ...(p.sub?.trim() ? { sub: p.sub.trim() } : {}), kind: p.kind ?? 'plain', x: tidy(snap(c.c * px)), y: tidy(snap(c.r * py)), z: 0, w: tidy(snap(c.w * px - GAP.x)), d: tidy(snap(c.h * py - GAP.y)), h: (shape && HIGH[shape]) ?? PART.h, ...(shape && shape !== 'block' ? { shape } : {}), ...(color ? { color } : {}) };
  });
}

// ------------------------------------------------------------------------------------------------------------------ how wires run

const SIDES: [number, number][] = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const COST = { bend: 1.6, cross: 2, along: 14, port: 5, edge: 0.6 };

/** Wires along a grid, around every part: short, with few corners, and never on top of each other where there is another way. */
function route(parts: FilmPart[], links: LinkSpec[]): Map<string, [number, number][]> {
  const g = (v: number) => Math.round(v / STEP), margin = 4;
  const box = parts.map((p) => ({ id: p.id, a: g(p.x), b: g(p.y), c: g(p.x + p.w), d: g(p.y + p.d) }));
  const x0 = Math.min(...box.map((b) => b.a)) - margin, y0 = Math.min(...box.map((b) => b.b)) - margin, nx = Math.max(...box.map((b) => b.c)) + margin - x0 + 1, ny = Math.max(...box.map((b) => b.d)) + margin - y0 + 1;
  const full = new Uint8Array(nx * ny), near = new Uint8Array(nx * ny), used = new Uint8Array(nx * ny), ports = new Map<string, number>();
  for (const b of box) {
    for (let x = b.a; x <= b.c; x++) for (let y = b.b; y <= b.d; y++) full[(y - y0) * nx + x - x0] = 1;
    for (let x = b.a - 1; x <= b.c + 1; x++) for (let y = b.b - 1; y <= b.d + 1; y++) near[(y - y0) * nx + x - x0] = 1;
  }
  const where = new Map(box.map((b) => [b.id, b]));
  /** The places on a part's sides where a wire can start: [x, y, side]. */
  const sides = (id: string): [number, number, number][] => {
    const b = where.get(id)!, out: [number, number, number][] = [];
    for (let y = b.b + 1; y < b.d; y++) { out.push([b.c, y, 0]); out.push([b.a, y, 2]); }
    for (let x = b.a + 1; x < b.c; x++) { out.push([x, b.d, 1]); out.push([x, b.b, 3]); }
    return out;
  };
  const offMiddle = (id: string, [x, y, s]: [number, number, number]) => { const b = where.get(id)!; return s % 2 ? Math.abs(x - (b.a + b.c) / 2) : Math.abs(y - (b.b + b.d) / 2); };
  const portCost = (id: string, p: [number, number, number]) => (ports.get(`${p[0]},${p[1]}`) ?? 0) * COST.port * 4 + offMiddle(id, p) * 0.35;
  const out = new Map<string, [number, number][]>();
  const far = (l: LinkSpec) => { const a = where.get(l.from)!, b = where.get(l.to)!; return Math.abs(a.a + a.c - b.a - b.c) + Math.abs(a.b + a.d - b.b - b.d); };
  for (const l of [...links].sort((a, b) => far(a) - far(b))) {
    const cost = new Float64Array(nx * ny * 4).fill(Infinity), from = new Int32Array(nx * ny * 4).fill(-1);
    const heap: [number, number][] = [];
    const push = (c: number, n: number) => { heap.push([c, n]); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const top = heap[0], last = heap.pop()!; if (heap.length) { heap[0] = last; for (let i = 0;;) { let m = i; for (const k of [2 * i + 1, 2 * i + 2]) if (k < heap.length && heap[k][0] < heap[m][0]) m = k; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
    const start = new Map<number, [number, number, number]>(), goal = new Map<number, [number, number, number][]>();
    const cell = (x: number, y: number) => (y - y0) * nx + x - x0;
    for (const p of sides(l.from)) {
      const [dx, dy] = SIDES[p[2]], n = cell(p[0] + dx, p[1] + dy), c = portCost(l.from, p) + (used[n] & (p[2] % 2 ? 2 : 1) ? COST.along : 0);
      if (!full[n] && c < cost[n * 4 + p[2]]) { cost[n * 4 + p[2]] = c; start.set(n * 4 + p[2], p); push(c, n * 4 + p[2]); }
    }
    for (const p of sides(l.to)) { const [dx, dy] = SIDES[p[2]], n = cell(p[0] + dx, p[1] + dy); if (!full[n]) goal.set(n, [...goal.get(n) ?? [], p]); }
    let best = Infinity, end = -1, door: [number, number, number] | undefined;
    while (heap.length) {
      const [c, s] = pop();
      if (c >= best) break;
      if (c > cost[s]) continue;
      const n = s >> 2, d = s & 3;
      for (const p of goal.get(n) ?? []) {
        const q = c + portCost(l.to, p) + (d === (p[2] + 2) % 4 ? 0 : d === p[2] ? 50 : COST.bend);
        if (q < best) { best = q; end = s; door = p; }
      }
      const x = n % nx, y = (n - x) / nx;
      for (let e = 0; e < 4; e++) {
        if (e === (d + 2) % 4) continue;
        const X = x + SIDES[e][0], Y = y + SIDES[e][1];
        if (X < 0 || Y < 0 || X >= nx || Y >= ny) continue;
        const m = Y * nx + X;
        if (full[m]) continue;
        const flat = e % 2 ? 2 : 1, q = c + 1 + (e === d ? 0 : COST.bend) + (used[m] & flat ? COST.along : 0) + (used[m] & (3 - flat) ? COST.cross : 0) + (near[m] ? COST.edge : 0);
        if (q < cost[m * 4 + e]) { cost[m * 4 + e] = q; from[m * 4 + e] = s; push(q, m * 4 + e); }
      }
    }
    if (end < 0 || !door) continue;
    const pts: [number, number][] = [[door[0], door[1]]], cellsOn: number[] = [];
    let s = end;
    for (;;) { const n = s >> 2; cellsOn.push(s); pts.push([n % nx + x0, Math.floor(n / nx) + y0]); if (from[s] < 0) break; s = from[s]; }
    const first = start.get(s)!;
    pts.push([first[0], first[1]]);
    pts.reverse();
    for (const p of [first, door]) ports.set(`${p[0]},${p[1]}`, (ports.get(`${p[0]},${p[1]}`) ?? 0) + 1);
    for (let i = 1; i < pts.length; i++) for (const q of [pts[i - 1], pts[i]]) used[cell(q[0], q[1])] |= pts[i][0] === pts[i - 1][0] ? 2 : 1;
    const corners = pts.filter((p, i) => i === 0 || i === pts.length - 1 || !((pts[i - 1][0] === p[0] && p[0] === pts[i + 1][0]) || (pts[i - 1][1] === p[1] && p[1] === pts[i + 1][1])));
    out.set(l.id, corners.map(([x, y]) => [tidy(x * STEP), tidy(y * STEP)]));
  }
  return out;
}

// ------------------------------------------------------------------------------------------------------------------------ how long

export const LENGTH = { least: 12, most: 18, scene: [2.5, 6] as const };

/** Seconds one scene needs by itself. */
export function needs(s: SceneSpec): number {
  const steps = Math.max(0, ...(s.flows ?? []).map((x) => x.step), ...(s.set ?? []).map((x) => x.step)), chart = s.wave || s.plot ? 1.2 : 0;
  return Math.min(LENGTH.scene[1], Math.max(LENGTH.scene[0], 1.2 + Math.max(s.say.split(/\s+/).length * 0.17, steps * 0.75) + chart));
}

/** Seconds of each scene: long enough to read its sentence and to follow what moves, and about fifteen seconds in all. */
export function timing(scenes: SceneSpec[]): number[] {
  const own = scenes.map((s) => s.seconds ?? needs(s));
  const sum = own.reduce((a, b) => a + b, 0), k = scenes.some((s) => s.seconds) ? 1 : sum < LENGTH.least ? LENGTH.least / sum : sum > LENGTH.most ? LENGTH.most / sum : 1;
  return own.map((x) => Math.round(Math.max(2, x * k) * 10) / 10);
}

export interface Look { theme?: 'dark' | 'light'; words?: Partial<typeof WORDS>; basis?: Basis; /** For a picture that is higher than wide. */ tall?: boolean }

/** Lays an explanation out. Call `problems` first: this expects names that exist. */
export function compile(f: FilmSpec, look: Look = {}): Film {
  // Looks are stored with the film, so they are checked every time.
  const own = cleanLook(f.look), { theme, paint: colours } = paint(own, look.theme ?? 'dark'), pace = PACE[own?.pace ?? 'normal'];
  const parts = stand(f, look.tall, own), paths = parts.length ? route(parts, f.links) : new Map<string, [number, number][]>();
  const a = Math.min(...parts.map((p) => p.x)), b = Math.min(...parts.map((p) => p.y)), c = Math.max(...parts.map((p) => p.x + p.w)), d = Math.max(...parts.map((p) => p.y + p.d));
  const bends = [...paths.values()].flat(), pad = 1;
  const x0 = Math.min(a, ...bends.map((p) => p[0])) - pad, y0 = Math.min(b, ...bends.map((p) => p[1])) - pad, x1 = Math.max(c, ...bends.map((p) => p[0])) + pad, y1 = Math.max(d, ...bends.map((p) => p[1])) + pad;
  const plate: FilmPart = { id: '_ground', label: f.ground?.trim() ?? '', kind: 'plain', plate: true, x: tidy(x0), y: tidy(y0), z: -0.16, w: tidy(x1 - x0), d: tidy(y1 - y0 + (f.ground ? 0.4 : 0)), h: 0.16 };
  const seconds = timing(f.scenes);
  return {
    title: f.title.trim(), floor: 0, theme, ...(colours ? { paint: colours } : {}),
    ...(own ? { style: { pattern: own.pattern ?? (own.background2 ? 'gradient' : own.background ? 'plain' : 'glow'), finish: own.finish ?? 'blocks', ...(own.text === 'large' ? { big: true } : {}) } } : {}), words: { ...WORDS, ...look.words }, parts: parts.length ? [plate, ...parts] : [],
    ...(isTape(own?.tape) ? { tape: own.tape } : {}),
    links: f.links.filter((l) => paths.has(l.id)).map((l) => ({ id: l.id, from: l.from, to: l.to, kind: l.kind ?? 'data', bits: l.bits ?? 1, ...(l.label ? { label: l.label } : {}), ...(l.both ? { both: true } : {}), path: paths.get(l.id)! })),
    scenes: f.scenes.map((s, i) => ({ ...s, ...(own?.view ? { view: own.view === 'flat' ? 'plan' as const : 'depth' as const } : {}), basis: s.basis ?? look.basis ?? 'concept', seconds: Math.round(Math.max(2, seconds[i] * pace) * 10) / 10 })),
  };
}

/** Fields in one order: the database keeps an object's fields in its own order, and that must not make a scene look changed. */
const sorted = (_: string, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);

/** One mark for each scene of a video: the same mark means the same pictures, so a scene that did not change is not rendered again. Another
 * player draws other pictures, so it counts too. */
export async function sceneMarks(film: Film): Promise<string[]> {
  const of = async (x: unknown) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(x, sorted))))].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
  const all = [await of(PLAYER), film.title, film.floor, film.theme, film.paint ?? null, film.style ?? null, film.words, film.parts, film.links, film.width, film.height, film.scenes.map((s) => s.seconds)];
  const trace = (s: Film['scenes'][number]) => [s.show, s.set, s.focus, s.view, s.zoom, Math.max(0, ...(s.flows ?? []).map((x) => x.step)), !!(s.wave || s.plot || s.result)];
  return await Promise.all(film.scenes.map((s, i) => of([all, film.scenes.slice(0, i).map(trace), film.scenes[i - 1] ?? null, s, i])));
}
