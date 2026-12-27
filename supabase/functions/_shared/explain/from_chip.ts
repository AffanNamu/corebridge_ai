// A film of a chip layout that ARO's chip tools drew (docs/CHIP_LAYOUT.md): its own cells, layers, speeds and checks. No model has a say in it.

import type { ChipDesign, ChipResult, ChipVerdict } from '../electronics/chip_design.ts';
import { type FilmSpec, type Flow, LIMITS, type LinkSpec, type PartSpec, type ResultRow, type SceneSpec } from './scene.ts';

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);
const count = (v: number | null | undefined) => (v ?? 0).toLocaleString('en');
const KINDS = [['register', 'Registers', 'memory'], ['arithmetic', 'Adders and XOR', 'compute'], ['logic', 'Other logic', 'control'], ['buffer', 'Drivers and clock', 'power']] as const;

export function filmOfChip(d: ChipDesign, r: ChipResult, v: ChipVerdict): FilmSpec | null {
  const c = r.chip, kinds = KINDS.filter(([k]) => r.kinds?.[k]);
  if (!c || !kinds.length) return null;
  const parts: PartSpec[] = kinds.map(([k, label, kind]) => ({ id: k, label, sub: `${count(r.kinds![k])} cells`, kind, shape: 'chip' }));
  // What every clocked chip does: the clock starts the registers, their numbers go through the logic and are kept again.
  const on = new Set(kinds.map(([k]) => k as string)), links: LinkSpec[] = [], flows: Flow[] = [];
  const go = (from: string, to: string, step: number, label: string, kind: 'data' | 'control' = 'data') => {
    if (!on.has(from) || !on.has(to)) return;
    links.push({ id: `${from}>${to}`, from, to, kind, label });
    flows.push({ step, link: `${from}>${to}` });
  };
  if (d.clock) go('buffer', 'register', 1, 'clock', 'control');
  go('register', 'arithmetic', 2, 'numbers'); go('register', 'logic', 2, 'bits'); go('arithmetic', 'logic', 3, 'results'); go('logic', 'register', 4, 'kept');
  const [w, h] = c.size_um.map((x) => Math.round(x)), scenes: SceneSpec[] = [
    { title: 'The silicon', say: `${count(c.transistor_cells)} cells on ${w} by ${h} thousandths of a millimetre, joined by ${(c.wire_mm / 1000).toFixed(2)} metres of wire.`, view: 'depth', show: parts.map((p) => p.id), basis: 'verified', seconds: 4 },
  ];
  if (flows.length > 1) scenes.push({ title: 'What happens each beat', say: d.clock ? 'The clock starts the registers. Their numbers pass through the logic and are kept again at the next beat.' : 'The inputs pass through the logic to the outputs.', flows, basis: 'design', seconds: 4 });
  const s = r.speeds ?? {};
  if (d.clock && s.slow && s.usual && s.fast) {
    scenes.push({ title: 'How fast it is', say: 'Silicon is never the same twice. The clock is set for the slowest, hottest chip.', result: [
      { value: `${Math.round(s.fast.mhz)} MHz`, text: 'Fast silicon, cold' }, { value: `${Math.round(s.usual.mhz)} MHz`, text: 'Usual silicon, 25 °C' }, { ok: s.slow.setup >= 0, value: `${Math.round(s.slow.mhz)} MHz`, text: 'Slow silicon, 100 °C', tool: 'OpenSTA' },
    ], basis: 'verified', seconds: 4 });
  }
  const faults = (k: string) => r.checks?.find((x) => x.name === k)?.faults, row = (k: string, text: string, tool: string): ResultRow[] => (faults(k) === undefined ? [] : [{ ok: faults(k) === 0, value: faults(k) === null ? 'no result' : `${count(faults(k))} faults`, text, tool }]);
  scenes.push({
    title: v.passed ? 'What the tools say' : 'Not finished yet', say: `${v.passed ? 'Checked in software.' : 'It does not pass everything yet.'} It was not made or measured.`, basis: 'verified', seconds: 4,
    result: [...row('drc', "The factory's drawing rules", 'Magic and KLayout'), ...row('lvs', 'Silicon matches the circuit', 'Netgen'), ...(r.gates?.run ? [{ ok: r.gates.passed, value: r.gates.passed ? `${r.gates.good} passed` : 'failed', text: 'Its own tests on the finished gates', tool: 'Icarus Verilog' }] : [])],
  });
  return scenes.length < LIMITS.minScenes ? null : { title: clip(d.title, LIMITS.title), look: { finish: 'real' }, parts, links, scenes };
}
