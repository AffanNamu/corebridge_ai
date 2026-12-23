// A film of a circuit board that ARO's board tool made (docs/BOARDS.md): its own parts and currents, and what the tool found.
// No model has a say in it.

import type { BoardDesign, BoardResult } from '../electronics/board.ts';
import type { Shape } from './look.ts';
import { type FilmSpec, type Flow, LIMITS, type LinkSpec, type PartKind, type PartSpec, type ResultRow, type SceneSpec } from './scene.ts';

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);
const KIND: Record<string, PartKind> = { U: 'compute', J: 'io', P: 'io', X: 'io', BT: 'power', L: 'power', D: 'power', Q: 'power', F: 'power', C: 'analog', R: 'analog', SW: 'control' };
const SHAPE: Record<string, Shape> = { U: 'chip', Q: 'chip', J: 'connector', P: 'connector', X: 'connector', BT: 'battery', L: 'coil', D: 'diode', F: 'passive', R: 'passive', C: 'passive' };
const amps = (a: number) => (Math.abs(a) < 1 ? `${Math.round(Math.abs(a) * 1000)} mA` : `${Number(Math.abs(a).toFixed(2))} A`);
const MOST = 9;

export function filmOfBoard(d: BoardDesign, r: BoardResult): FilmSpec | null {
  const b = r.board;
  if (!b) return null;
  // The parts that carry the current or get warm. Ground is the way back of everything and would cross the whole drawing.
  const roads = (d.currents ?? []).filter((c) => !/^(?:[ADP]?GND|VSS)$/.test(c.net)), order: string[] = [], add = (ref: string) => { if (order.length < MOST && !order.includes(ref)) order.push(ref); };
  const of = (pin: string) => pin.split('.')[0];
  for (const c of roads) { add(of(c.from)); Object.keys(c.to).forEach((p) => add(of(p))); }
  for (const h of r.heat?.parts ?? []) add(h.ref);
  if (order.length < 2) for (const p of d.parts) if (/^(?:U|J|Q)\d/.test(p.ref)) add(p.ref);
  const known = new Map(d.parts.map((p) => [p.ref, p])), main = order.filter((x) => known.has(x));
  if (!main.length) return null;
  const parts: PartSpec[] = main.map((ref) => ({ id: ref, label: clip(ref, LIMITS.label), sub: clip(known.get(ref)!.value, LIMITS.sub), kind: KIND[ref.replace(/\d+$/, '')] ?? 'plain', shape: known.get(ref)!.symbol.includes('Polarized') ? 'round' : SHAPE[ref.replace(/\d+$/, '')] ?? 'block' }));
  const links: LinkSpec[] = [], flows: Flow[] = [], on = new Set(main), reached = new Map<string, number>();
  for (const c of roads) for (const [pin, a] of Object.entries(c.to)) {
    // A negative current runs the other way.
    const [from, to] = a < 0 ? [of(pin), of(c.from)] : [of(c.from), of(pin)], id = `${from}>${to}`;
    if (from === to || !on.has(from) || !on.has(to) || links.some((l) => l.id === id) || links.length >= LIMITS.links) continue;
    links.push({ id, from, to, kind: 'power', label: clip(c.net, LIMITS.value) });
    const step = Math.min(LIMITS.steps, (reached.get(from) ?? 0) + 1);
    reached.set(to, Math.max(reached.get(to) ?? 0, step));
    flows.push({ step, link: id, value: amps(a) });
  }
  const [w, h] = b.size, scenes: SceneSpec[] = [];
  scenes.push({ title: 'The board', say: `${d.parts.length} parts on ${w} by ${h} millimetres. ${main.length < d.parts.length ? 'These are the ones that carry the power or get warm.' : 'These are all of them.'}`, view: 'depth', show: main, basis: 'design', seconds: 3.5 });
  if (flows.length) scenes.push({ title: 'The way of the current', say: 'The currents the board was designed for, from part to part. All of it returns through ground.', flows, basis: 'design', seconds: 4 });
  const warm = (r.heat?.parts ?? []).filter((x) => on.has(x.ref));
  if (r.heat && !r.heat.error && warm.length) scenes.push({ title: 'How warm it gets', say: `In still air of ${Math.round(r.heat.ambient)} degrees, at full load. Computed from the copper of this board.`, focus: warm.map((x) => x.ref), set: warm.map((x, i) => ({ step: Math.min(LIMITS.steps, i + 1), part: x.ref, text: `${Math.round(x.pads)} °C` })), basis: 'verified', seconds: 4 });
  const loads = (r.current ?? []).filter((c) => c.worst && !c.error), most = loads.length ? Math.max(...loads.map((c) => c.worst!.percent)) : null, faults = (r.erc?.errors.length ?? 0) + (r.drc?.errors.length ?? 0);
  const list: ResultRow[] = [
    { ok: !faults, value: `${faults} faults`, text: 'Rules of the schematic and the board', tool: 'KiCad ERC and DRC' },
    ...(r.netlist ? [{ ok: !r.netlist.different.length && !r.drc?.open.length, value: `${r.drc?.open.length ? `${r.drc.open.length} open` : `${r.netlist.same} of ${r.netlist.designed}`}`, text: r.drc?.open.length ? 'Connections are missing' : 'Pins joined as designed', tool: 'KiCad netlist' }] : []),
    ...(most !== null ? [{ ok: most <= 100, value: `${Math.round(most)}%`, text: 'Highest load of a track or via', tool: 'Direct current, against IPC-2221' }] : []),
    ...(r.heat && !r.heat.error ? [{ ok: r.heat.hottest <= 105, value: `${Math.round(r.heat.hottest)} °C`, text: 'Hottest place on the board', tool: 'Heat flow in copper and board' }] : []),
  ];
  scenes.push({ title: r.passed ? 'What the tools say' : 'Not finished yet', say: `${r.passed ? 'Checked in software.' : 'It does not pass everything yet.'} It was not built or measured.`, result: list, basis: 'verified', seconds: 4 });
  return { title: clip(d.title, LIMITS.title), look: { finish: 'real' }, parts, links, scenes };
}
