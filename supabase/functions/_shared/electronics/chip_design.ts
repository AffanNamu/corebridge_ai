// Chip layouts (docs/CHIP_LAYOUT.md): from the report of a finished, tested design to drawn silicon. No model has a say in it: the
// code and the tests are the ones that passed, the open chip tools draw and measure, and this file reads their verdict and writes it down.

import { CHIP_RUNNER } from './chip_runner.ts';
import { CHIP_STUDIO } from './chip_studio.ts';
import { codeFiles } from './package.ts';

export interface ChipDesign { title: string; top: string; clock: string | null; mhz: number; files: Record<string, string>; bench: { top: string; code: string } }

export interface ChipSpeed { setup: number; hold: number; mhz: number }
/** What chip_runner.py writes down. */
export interface ChipResult {
  tools: Record<string, string>; stage: 'synthesis' | 'layout' | 'done'; passed: boolean; problems: string[]; process: string;
  wanted_mhz?: number; mhz?: number | null; period?: number; cells?: number; eased?: { asked_mhz: number; tried_mhz: number };
  tries?: { side: number[]; density: number; mhz: number; seconds: number; faults: Record<string, number | null> }[];
  checks?: { name: string; faults: number | null; what: string }[];
  speeds?: Partial<Record<'slow' | 'usual' | 'fast', ChipSpeed>>;
  chip?: { size_um: number[]; wire_mm: number; vias: number | null; transistor_cells: number | null; power_mw: number; drop_mv: number };
  gates?: { run: boolean; passed: boolean; good: number; bad: string[]; ended: boolean; in_time: boolean };
  /** The proof that the finished netlist is the code (every register, every input), or why it settled nothing. */
  same?: { settled: boolean; same?: boolean; registers?: number; matched?: number; why?: string; where?: string[] };
  kinds?: Record<string, number>; pictures?: string[]; seconds?: number;
}

/** What the machine may take, and what the tool itself may use of it: the rest is for starting and for the way back. */
export const CHIP_SECONDS = 1_500;
const BUDGET = CHIP_SECONDS - 60;
/** Not "out" or "build": the handler of the machine gives nothing back from folders with such names. */
const FOLDER = 'chip';
export const CHIP_RESULT = `${FOLDER}/result.json`;
export const CHIP_KEEP = [CHIP_RESULT, `${FOLDER}/sheet.*.b64`, `${FOLDER}/files.*.b64`];
/** The checks a chip has to have passed, one by one. Without a clock there is no speed to check. */
const NEEDED = ['drc', 'lvs', 'antenna', 'xor', 'pins', 'load', 'edges'], TIMED = ['setup', 'hold'];
const MOST_MHZ = 250;

const plain = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, ' ');

/** The design in a report of electronics.design, or why it can't be drawn. */
export function chipOf(report: string, title: string): { design: ChipDesign } | { problem: string } {
  const all = codeFiles(report), rtl = Object.entries(all).filter(([n]) => /^(?!tb_|fv_)\w+\.sv$/.test(n));
  const tops = rtl.map(([n]) => n.slice(0, -3)).filter((n) => all[`tb_${n}.sv`]), top = tops[tops.length - 1];
  if (!top) return { problem: 'This is not the report of a digital chip design, so there is nothing to draw.' };
  // A register that is clocked by anything but the one clock would be measured wrongly, so it is not drawn at all.
  const clocks = new Set(rtl.flatMap(([, code]) => [...plain(code).matchAll(/\b(?:pos|neg)edge\s+(\w+)/g)].map((m) => m[1])).filter((n) => !/^(?:a?rst|a?reset|n?rst|nreset)/i.test(n)));
  if (clocks.size > 1) return { problem: `The design uses more than one clock (${[...clocks].join(', ')}). ARO draws blocks with one clock.` };
  const clock = [...clocks][0] ?? null, header = plain(all[`${top}.sv`]).match(new RegExp(`\\bmodule\\s+${top}\\b([\\s\\S]*?);`))?.[1] ?? '';
  if (clock && !new RegExp(`\\binput\\b[^,)]*\\b${clock}\\b`).test(header)) return { problem: `The clock ${clock} does not come from outside the design. ARO draws blocks whose clock is an input.` };
  const mhz = Number(report.match(/\(needed: ([\d.]+) MHz/)?.[1] ?? 50);
  return { design: { title, top, clock, mhz: Math.min(MOST_MHZ, Math.max(1, mhz)), files: Object.fromEntries(rtl), bench: { top: `tb_${top}`, code: all[`tb_${top}.sv`] } } };
}

/** What the machine gets, and the command. */
export const chipFiles = (d: ChipDesign) => ({
  files: { 'chip_runner.py': CHIP_RUNNER, 'chip_studio.py': CHIP_STUDIO, 'design.json': JSON.stringify(d) },
  command: `python3 chip_runner.py design.json ${FOLDER} ${BUDGET} --pack`,
});

export interface ChipVerdict { passed: boolean; problems: string[]; notes: string[] }
/** Nothing is passed because the tool says so: every single number has to be there and has to be right. */
export function judgeChip(d: ChipDesign, r: ChipResult): ChipVerdict {
  const problems = [...(r.problems ?? [])], found = new Map((r.checks ?? []).map((c) => [c.name, c]));
  if (!problems.length) {
    for (const n of [...NEEDED, ...(d.clock ? TIMED : [])]) if (found.get(n)?.faults !== 0) problems.push(`The check "${CHECKS[n][0]}" gave no clean result.`);
    if (!r.gates?.run || !r.gates.passed || !(r.gates.good > 0)) problems.push("The design's own tests were not passed on the finished gates.");
    if (!r.same || (r.same.settled && !r.same.same)) problems.push(r.same ? 'The finished chip is not the same as the code.' : 'The finished chip was not compared with the code.');
    if (d.clock && (['slow', 'usual', 'fast'] as const).some((k) => !((r.speeds?.[k]?.setup ?? -1) >= 0 && (r.speeds?.[k]?.hold ?? -1) >= 0))) problems.push('The speed was not measured in all nine conditions.');
    if (!r.passed || r.stage !== 'done') problems.push('The tools did not come to their end.');
  }
  const notes: string[] = [], got = r.mhz ?? 0;
  if (d.clock && got && got < d.mhz * 0.995) {
    notes.push(`The design was made for ${mhz(d.mhz)}. In this silicon it runs at ${mhz(got)}: SKY130 is an old, open process of 130 nm, and the clock has to be right for the slowest silicon, at 100 °C and too little voltage. For more speed the code needs more register stages, or a newer process.`);
  }
  if (r.same && !r.same.settled) notes.push(`Whether the finished chip is the same as the code for every input could not be settled: ${r.same.why}. Its own tests pass on the finished gates, but tests only try some inputs. Have this looked at before anything is made.`);
  return { passed: !problems.length, problems, notes };
}

const mhz = (v: number) => `${Number(v.toFixed(v < 10 ? 2 : 1))} MHz`;
const n = (v: number | null | undefined) => (v ?? 0).toLocaleString('en');
export const sizeOf = (r: ChipResult) => (r.chip ? r.chip.size_um.map((x) => Number((x / 1000).toFixed(2))).join(' × ') + ' mm' : '');

/** One line of what there is. */
export function chipMet(r: ChipResult): string {
  if (!r.chip) return r.cells ? `${n(r.cells)} cells, no layout yet` : 'no layout yet';
  return [`${sizeOf(r)}`, `${n(r.chip.transistor_cells)} cells`, r.mhz ? mhz(r.mhz) : ''].filter(Boolean).join(', ');
}

const CHECKS: Record<string, [name: string, what: string, tool: string]> = {
  drc: ["The factory's drawing rules", 'widths, distances and overlaps of every shape', 'Magic, KLayout, OpenROAD'],
  lvs: ['Silicon matches the circuit', 'the circuit is read back from the drawing and compared', 'Magic, Netgen'],
  antenna: ['Safe while it is made', 'no wire collects charge that could damage a gate', 'OpenROAD, Magic'],
  xor: ['Two programs draw the same', 'the drawings of Magic and KLayout laid over each other', 'KLayout'],
  pins: ['Every pin connected', 'no pin and no cell left without its wires', 'OpenROAD'],
  load: ['No gate drives too much', 'against the limits of the cell library', 'OpenSTA'],
  edges: ['Signals sharp enough', 'against the limits of the cell library', 'OpenSTA'],
  setup: ['Fast enough', 'nine conditions: slow, usual and fast silicon, each with thin, usual and thick wires', 'OpenSTA'],
  hold: ['Not too fast', 'the same nine conditions', 'OpenSTA'],
};
const KIND: Record<string, string> = { register: 'Memory (registers)', arithmetic: 'Adders and XOR', logic: 'Other logic', buffer: 'Drivers and clock' };
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ');
const table = (head: string[], rows: string[][]) => ['| ' + head.join(' | ') + ' |', '|' + head.map(() => '---|').join(''), ...rows.map((r) => '| ' + r.map(cell).join(' | ') + ' |')];

export function chipReport(d: ChipDesign, r: ChipResult, v: ChipVerdict): string {
  const out = [`# ${d.title}: chip layout`, '',
    v.passed ? '**Result: drawn silicon. It passes every check of the tools, and its layout file (GDSII) is ready.** It was not made or measured.'
      : '**Result: not finished. It does not pass every check yet, see "Still open". There is no layout file.**', '',
    `ARO took the tested code of "${d.title}", turned it into ${n(r.chip?.transistor_cells ?? r.cells)} cells of the open SKY130 process, placed them, connected them with ${r.chip ? `${(r.chip.wire_mm / 1000).toFixed(2)} m of ` : ''}wires, and checked the drawing.`, ''];
  if (!v.passed) out.push('## Still open', '', ...v.problems.slice(0, 12).map((p) => `- ${p}`), '');
  if (r.chip) {
    out.push('## The chip', '', ...table(['', ''], [
      ['Size', sizeOf(r)], ['Cells with transistors', n(r.chip.transistor_cells)], ...Object.entries(KIND).filter(([k]) => r.kinds?.[k]).map(([k, name]) => [`– ${name}`, n(r.kinds![k])]),
      ['Wires', `${(r.chip.wire_mm / 1000).toFixed(2)} m, ${n(r.chip.vias)} connections between the layers`], ...(r.mhz ? [['Clock', mhz(r.mhz)]] : []),
      ['Power, estimated', `${Number(r.chip.power_mw.toPrecision(2))} mW at 1.8 V`], ['Voltage lost in its supply lines', `${r.chip.drop_mv} mV`], ['Process', r.process],
    ]), '', 'The power is an estimate with usual activity, not with your data.', '');
  }
  if (r.checks?.length || r.gates) {
    const g = r.gates;
    out.push('## The checks', '', ...table(['Check', 'What it looks at', 'Result', 'Tool'], [
      ...(r.checks ?? []).filter((c) => CHECKS[c.name]).map((c) => [CHECKS[c.name][0], CHECKS[c.name][1], c.faults === null ? '**No result**' : c.faults ? `**${n(c.faults)} faults**` : '0 faults', CHECKS[c.name][2]]),
      ["The design's own tests on the finished gates", 'the same tests as before, now on the cells that were drawn', !g?.run ? 'Not run' : g.passed ? `${g.good} of ${g.good} passed` : '**Failed**', 'Icarus Verilog'],
      ...(r.same ? [['The silicon does what the code says', 'a proof for every input: each register takes the same next value', !r.same.settled ? 'Not settled' : r.same.same ? `Proven, all ${n(r.same.registers)} registers` : '**Not the same**', 'Yosys, ABC']] : []),
      ['Made and measured', '', 'Not done', ''],
    ]), '');
  }
  const s = r.speeds ?? {};
  if (d.clock && s.slow && s.usual && s.fast) {
    out.push('## How fast', '', ...table(['Silicon', 'Highest clock', 'To spare at the chosen clock'], ([['Slow, 100 °C, 1.6 V', s.slow], ['Usual, 25 °C, 1.8 V', s.usual], ['Fast, −40 °C, 1.95 V', s.fast]] as [string, ChipSpeed][])
      .map(([name, x]) => [name, mhz(x.mhz), `${x.setup.toFixed(2)} ns`])), '', `Each line is the worst of three thicknesses of wire. A chip has to work in all of them, so it is made for the slowest.`, '');
  }
  if (v.notes.length) out.push('## Worth a look', '', ...v.notes.map((x) => `- ${x}`), '');
  if ((r.tries?.length ?? 0) > 1) out.push('## What ARO corrected', '', ...r.tries!.slice(0, -1).map((t, i) => `- Layout ${i + 1} (${t.side.map((x) => Math.round(x)).join(' × ')} µm) had faults: ${Object.entries(t.faults).map(([k, x]) => `${CHECKS[k]?.[0] ?? k}: ${x ?? 'no result'}`).join(', ')}. The next one got more room.`), '');
  out.push('## What nobody has checked', '',
    '- No chip was made or measured. A chip engineer must look at it before money is spent on it.',
    '- SKY130 is open for learning and test chips. Its makers call the open files an experimental preview that is not meant for production. For a product, the design goes to a factory with a contract and its own files.',
    '- It is one block, not a whole chip: it has no pads for wires to the outside and no protection against static electricity. It goes into a frame that has them, such as those of the shuttle runs for open chips.',
    '- The layout checks compare the drawing with the design. Whether the design does its job is what its own tests and proofs show, in the report it was made from.',
    '- The factory runs checks of its own before it accepts a chip, and has the last word.', '',
    '## Files', '',
    v.passed ? '"Design files" holds the layout as GDSII or OASIS (the same in a smaller format), the finished gates, the outline for a larger chip (LEF), the timing limits, and the set-up to run it again. Open the layout with KLayout.' : '"Design files" holds the set-up and every number as far as it came, without a layout.', '',
    `Tools: ${Object.entries(r.tools ?? {}).map(([k, x]) => `${k} ${x}`).join(', ')}. SKY130 and its cells: Copyright The SkyWater PDK Authors, Apache-2.0.`, '');
  return out.join('\n');
}
