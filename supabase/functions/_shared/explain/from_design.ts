// A film of a design that ARO made and tested (docs/DESIGN_VISUALIZATION.md). The blocks and wires are the ones Yosys read from the
// code, the numbers are the ones the parts held in the simulation that passed, the curves are ngspice's. No model has a say in it.

import type { Correction } from '../electronics/corrections.ts';
import type { Curves, EdaResult, Structure } from '../electronics/design.ts';
import { type Flow, type FilmSpec, LIMITS, type LinkSpec, type PartKind, type PartSpec, type ResultRow, type SceneSpec, type Setting } from './scene.ts';

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);
const kindOf = (name: string): PartKind => (/mem|ram|rom|fifo|buf|reg|cache|store/i.test(name) ? 'memory' : /ctrl|control|fsm|sched|arbit|decod|count/i.test(name) ? 'control' : /uart|spi|i2c|axi|bus|port|pin|io\b/i.test(name) ? 'io' : /mac|alu|mul|add|pe\b|cell|core|unit|sum|dsp/i.test(name) ? 'compute' : 'plain');
const numbers = (id: string) => [...id.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));

interface Drawn { parts: PartSpec[]; links: (LinkSpec & { port?: string })[]; array: boolean }

/** The blocks as they are in the design. Blocks made in two nested loops stand in rows and columns. */
function drawn(s: Structure): Drawn | null {
  if (!s.parts.length || s.parts.length > LIMITS.parts) return null;
  const at = s.parts.map((p) => numbers(p.id)), array = s.parts.length > 3 && at.every((n) => n.length === 2);
  const parts: PartSpec[] = s.parts.map((p, i) => ({
    id: p.id, kind: kindOf(p.block), ...(array ? { at: [at[i][1], at[i][0]] as [number, number] } : {}),
    label: clip(at[i].length ? `${p.block} ${at[i].join(',')}` : p.id.split('.').at(-1)!, LIMITS.label), ...(at[i].length || p.id.split('.').at(-1) === p.block ? {} : { sub: clip(p.block, LIMITS.sub) }),
  }));
  const ids = new Set(s.parts.map((p) => p.id)), links: Drawn['links'] = [];
  if (!array) {
    if (s.wires.some((w) => w.from === '' || w.to === '')) { parts.push({ id: '_top', label: clip(s.top, LIMITS.label), sub: 'its own logic', kind: 'plain' }); ids.add('_top'); }
    if (s.wires.some((w) => w.from === 'in')) { parts.unshift({ id: '_in', label: 'Inputs', kind: 'io' }); ids.add('_in'); }
    if (s.wires.some((w) => w.to === 'out')) { parts.push({ id: '_out', label: 'Outputs', kind: 'io' }); ids.add('_out'); }
  }
  const name = (x: string) => (x === '' ? '_top' : x === 'in' ? '_in' : x === 'out' ? '_out' : x);
  for (const w of [...s.wires].sort((a, b) => b.bits - a.bits)) {
    const from = name(w.from), to = name(w.to);
    if (!ids.has(from) || !ids.has(to) || links.length >= LIMITS.links) continue;
    const port = [...w.ports].sort((a, b) => b[2] - a[2])[0]?.[0];
    links.push({ id: `${from}>${to}`, from, to, bits: w.bits, kind: w.bits === 1 ? 'control' : 'data', ...(port && w.from !== '' && w.from !== 'in' ? { port } : {}) });
  }
  return { parts, links, array };
}

/** The busiest clock cycles of the recorded run, as numbers that move along the wires and numbers that the parts keep. */
function moving(s: Structure, d: Drawn): SceneSpec | null {
  const c = s.run?.cycles ?? [], steps = LIMITS.steps - 1;
  if (c.length < 2) return null;
  const grid = (id: string) => numbers(id), near = d.array ? s.parts.filter((p) => grid(p.id).every((n) => n < 2)) : s.parts.slice(0, 6);
  // What a part keeps: its widest output that goes nowhere else, or its widest one.
  const keeps = (p: Structure['parts'][number]) => { const sent = new Set(d.links.filter((l) => l.from === p.id).map((l) => l.port)); return [...p.outputs].sort((a, b) => Number(sent.has(a[0])) - Number(sent.has(b[0])) || b[1] - a[1])[0]?.[0]; };
  const shown = new Set(near.map((p) => p.id)), links = d.links.filter((l) => shown.has(l.from) && shown.has(l.to) && l.port && l.kind === 'data');
  const value = (i: number, id: string, port: string | undefined) => (port ? c[i]?.values[id]?.[port] : undefined);
  const changes = (i: number) => near.reduce((n, p) => n + Number(value(i, p.id, keeps(p)) !== value(i - 1, p.id, keeps(p))), 0) + links.reduce((n, l) => n + Number(value(i, l.from, l.port) !== value(i - 1, l.from, l.port)), 0);
  let first = 1, most = -1;
  for (let i = 1; i <= Math.max(1, c.length - steps); i++) { let n = 0; for (let k = 0; k < steps && i + k < c.length; k++) n += changes(i + k); if (n > most) { most = n; first = i; } }
  if (most <= 0) return null;
  const flows: Flow[] = [], set: Setting[] = [], kept = new Set<string>();
  for (let k = 0; k < steps && first + k < c.length; k++) {
    const i = first + k;
    for (const l of links) { const v = value(i, l.from, l.port); if (v !== undefined && v !== value(i - 1, l.from, l.port)) flows.push({ step: k + 1, link: l.id, value: clip(v, LIMITS.value) }); }
    for (const p of near) { const port = keeps(p), v = value(i, p.id, port); if (v !== undefined && (k === 0 || v !== value(i - 1, p.id, port))) { set.push({ step: k + 1, part: p.id, text: clip(v, LIMITS.value) }); kept.add(port!); } }
  }
  return {
    title: 'Numbers from the simulation', say: `${Math.min(steps, c.length - first)} clock cycles, as recorded. ${kept.size === 1 ? `The number on a block is its output ${[...kept][0]}.` : 'The number on a block is its widest output.'}`,
    focus: near.length < s.parts.length ? near.map((p) => p.id) : undefined, flows, set, basis: 'verified', seconds: 5,
  };
}

const rows = (all: Correction[]): ResultRow[] => all.filter((c) => c.shown === 'test' || c.shown === 'proof').slice(0, 2).flatMap((c) => {
  const p = c.replay, last = c.now.map((x) => x.what);
  // "Cut-off frequency: 722 Hz, must be ..." and what the same measurement says now.
  const m = c.block === 'circuit' ? c.found[0]?.what.match(/^(.+): ([^:]+), must be (.+)$/) : null;
  if (m) {
    const now = last.flatMap((x) => x.split('; ')).find((x) => x.startsWith(`${m[1]}: `))?.slice(m[1].length + 2);
    return [{ ok: false, value: m[2], text: m[1], tool: `First version; must be ${m[3]}` }, { ok: true, value: now ?? 'Passed', text: m[1], tool: 'Corrected version, the same measurement' }];
  }
  return [
    { ok: false, value: c.shown === 'proof' ? 'Proof failed' : p?.failed?.length ? `${p.failed.length} of ${p.checks} failed` : 'Test failed', text: `First version of ${c.block}`, tool: c.shown === 'proof' ? `All ${p?.checks} tests had passed; only the proof saw it` : 'With the final tests' },
    { ok: true, value: c.shown === 'proof' ? 'Proven' : (last.find((x) => /checks passed/.test(x)) ?? 'Passed').replace(' checks', ''), text: `Corrected ${c.block}`, tool: 'With the same tests and rules' },
  ];
});

/** The film of a design. `done` are the results that passed; a design that isn't finished gets a film that says so. */
export function filmOfDesign(title: string, r: EdaResult, passed: boolean, met: string, corrections: Correction[] = []): FilmSpec | null {
  const scenes: SceneSpec[] = [], s = r.structure, d = s ? drawn(s) : null;
  const name = clip(title.length > LIMITS.title ? title.replace(/\s*\([^)]*\)/g, '') : title, LIMITS.title);
  if (s && d) {
    const kinds = new Set(s.parts.map((p) => p.block));
    scenes.push({ title: 'The blocks', say: `${s.top} holds ${s.parts.length} ${s.parts.length === 1 ? 'block' : 'blocks'}${kinds.size === 1 && s.parts.length > 1 ? `, all of them ${[...kinds][0]}` : ''}. These are the blocks and wires in its code.`, view: 'depth', show: d.parts.map((p) => p.id), basis: 'design', seconds: 3.5 });
    const m = moving(s, d);
    if (m) scenes.push(m);
  }
  if (r.waves?.signals.length) scenes.push({ title: 'The signals', say: `The first signals of ${s?.top ?? 'the design'}, as the simulator recorded them.`, wave: { ...r.waves, signals: r.waves.signals.slice(0, 7) }, basis: 'verified', seconds: 3.5 });
  for (const c of (r.curves ?? []).slice(0, 2) as Curves[]) if (c.x.length > 1) scenes.push({ title: clip(c.title, LIMITS.title), say: 'Calculated by ngspice from the netlist of this circuit.', plot: { log: c.log, xunit: c.xunit, unit: c.unit, x: c.x, series: c.series.slice(0, 3) }, basis: 'verified', seconds: 4 });
  const wrong = rows(corrections);
  if (wrong.length) scenes.push({ title: 'Mistakes ARO corrected', say: 'The wrong versions were given to the same final tests and rules as the finished one.', result: wrong, basis: 'verified', seconds: 4 });
  const p = r.proof?.status, f = r.faults, list: ResultRow[] = [
    { ok: passed, value: met.replace(/ (?:checks passed|requirements met)$/, ''), text: r.builds || r.curves ? 'Requirements met' : 'Checks passed in the simulation', tool: Object.keys(r.tools).find((t) => /Icarus|ngspice/.test(t)) },
    ...(p === 'proven' || p === 'bounded' ? [{ ok: true, value: p === 'proven' ? 'Proven' : 'Proven for a time', text: p === 'proven' ? 'Its rules, for every input' : `Its rules, for ${r.proof!.cycles} clock cycles`, tool: 'SymbiYosys' }] : []),
    ...(f?.tried ? [{ ok: f.noticed === f.tried, value: `${f.noticed} of ${f.tried}`, text: 'Planted faults noticed', tool: 'Yosys' }] : []),
    ...(r.chip?.ok && r.chip.mhz ? [{ ok: true, value: `${r.chip.mhz} MHz`, text: 'On an ECP5 FPGA, by calculation', tool: 'nextpnr' }] : []),
    ...(r.builds?.tried ? [{ ok: r.builds.good === r.builds.tried, value: `${r.builds.good} of ${r.builds.tried}`, text: 'Simulated builds that pass', tool: 'ngspice' }] : []),
  ];
  scenes.push({ title: passed ? 'What the tools say' : 'Not finished yet', say: `${passed ? 'Tested in software.' : 'It does not meet everything yet.'} It was not built or measured.`, result: list, basis: 'verified', seconds: 4 });
  return { title: name, parts: d?.parts ?? [], links: (d?.links ?? []).map(({ port: _p, ...l }) => l), scenes };
}
