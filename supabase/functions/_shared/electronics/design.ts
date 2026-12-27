// Electronics and chip designs (docs/ELECTRONICS_AND_CHIPS.md): what a design may contain, what the real tools found, and
// the verdict. The verdict is worked out here from the tools' numbers. A model writes the design; it never says whether the
// design works. report.ts writes the result down.

import type { Replay } from './corrections.ts';
import type { ToolDefinition } from '../llm/tool_chat.ts';
import { EDA_RUNNER } from './runner.ts';
import { SCHEMATIC } from './schematic.ts';

export type Source = 'user' | 'aro';

/** Something the finished design must do, numbered R1, R2, ... Fixed once the architecture is accepted. */
export interface Requirement {
  id: string;
  text: string;
  source: Source;
}

export interface BlockPlan {
  /** The module's name. */
  name: string;
  purpose: string;
  /** What it does in each case, exactly: its test bench and its rules are written from this. */
  behaviour: string;
  /** The module's header with parameters and ports. */
  header: string;
  uses: string[];
}

/** What a user can ask to receive besides the design itself. Whether it was delivered is worked out in report.ts from the tools' results. */
export const DELIVERABLES = [
  'code', 'test_bench', 'simulation', 'waveforms', 'second_simulation', 'proof', 'fault_test', 'synthesis', 'gate_simulation', 'place_and_route', 'critical_path', 'resources', 'optimised_version',
  'block_diagram', 'animation', 'report', 'source_package', 'run_commands', 'power', 'board_layout', 'chip_layout', 'hardware_test', 'other',
] as const;
export type Deliverable = { text: string; kind: (typeof DELIVERABLES)[number] };

/** The architecture of a digital design: small blocks, each designed and checked before the next. The last one is the whole. */
export interface LogicPlan {
  title: string;
  summary: string;
  requirements: Requirement[];
  blocks: BlockPlan[];
  mhz: number;
  mhz_source: Source;
  assumptions: string[];
  /** Everything the user asked to receive, so that nothing they asked for is passed over in silence. */
  deliverables?: Deliverable[];
}

/** One block as the model wrote it. Its files have fixed names: block.sv, tb_block.sv (tests) and fv_block.sv (rules to prove). */
export interface LogicDesign {
  kind: 'logic';
  block: string;
  code: string;
  bench: string;
  rules: string;
  rule_list: { name: string; text: string; requirement?: string }[];
  notes: string;
  /** Corrected code of earlier blocks, by block name. */
  corrected: Record<string, string>;
}

export interface Need {
  measure: string;
  text: string;
  min?: number;
  max?: number;
  unit?: string;
  /** user: the figure is in the user's own words. aro: ARO chose it. */
  source: Source;
}

export interface Analysis {
  title: string;
  command: string;
  measures: { name: string; what: string }[];
  plot: string[];
}

export interface Part {
  ref: string;
  what: string;
  volts?: number;
  amps?: number;
  watts?: number;
  gate_volts?: number;
  /** Stands for something outside the circuit, such as the load. */
  outside?: boolean;
}

export interface CircuitDesign {
  kind: 'circuit';
  title: string;
  summary: string;
  netlist: string;
  analyses: Analysis[];
  needs: Need[];
  tolerance: { R: number; C: number; L: number };
  temperature: { min: number; max: number; source: Source };
  parts: Part[];
  assumptions: string[];
}

export type Design = LogicDesign | CircuitDesign;

/** The path that limits the clock. */
export interface SlowPath { from: string; to: string; ns: number; logic_ns: number; wire_ns: number; steps: number }

/** The blocks inside the finished design and the wires between them, as Yosys reads them, and what they held in a simulation that passed. */
export interface Structure {
  top: string;
  /** outputs: [port, bits, signed]. */
  parts: { id: string; block: string; outputs: [string, number, boolean][] }[];
  ports: [string, string, number][];
  /** From and to: a part, "" for the logic of the top block itself, "in" and "out" for its pins. */
  wires: { from: string; to: string; bits: number; ports: [string, string, number][] }[];
  run?: { tick: number; cycles: { t: number; values: Record<string, Record<string, string>> }[] } | null;
}

export interface Waves { from: number; to: number; tick: number; signals: { name: string; bits: number; at: [number, string][] }[] }
export interface Curves { title: string; log: boolean; xunit: string; unit: string; x: number[]; series: { name: string; y: number[] }[] }

export interface Crossing { from: string; from_clock: string; to: string; to_clock: string; kind: 'safe' | 'bus' | 'held' | 'bare'; bits: number }

/** The design next to a model of it that another turn wrote from the contract alone. */
export interface SecondOpinion {
  status: 'same' | 'different' | 'error' | 'not_run';
  /** The fault is in the model's code, not in the tools. */
  by_model?: boolean;
  cycles?: number; resets?: number; compared?: Record<string, number>; never?: string[]; still?: string[]; wrong?: Record<string, number>; first?: number; trace?: string; log?: string;
  /** Why the writer of the model stays with it, with the sentence of the contract. */
  says?: string;
}

/** The model as it was written, kept while its block is being worked on. */
export interface Reference {
  model: string;
  /** What the contract doesn't decide, in the words of the writer. */
  open: string[];
  /** Turns spent on it. */
  asked: number;
  says?: string;
  /** The version of the design it was last held against and stood. */
  at?: number;
  /** What to correct in the next turn. */
  fix?: string[];
  /** No usable model was written, and why. */
  none?: string;
}

/** result.json of eda_runner.py. */
export interface EdaResult {
  tools: Record<string, string>;
  picture?: boolean;
  seconds?: number;
  sha256?: Record<string, string>;
  // logic
  lint?: { errors: number; warnings: string[]; log: string };
  simulation?: {
    compiled?: boolean; passed?: boolean; ended?: boolean; timed_out?: boolean; checks?: { ok: boolean; name: string }[]; log: string; trace?: string;
    values?: Record<string, number | null>; errors?: string[]; code?: number;
  };
  synthesis?: { ok: boolean; latches: number; problems: string[]; gates: number; flipflops: number; log?: string };
  clocks?: number;
  /** Where a value goes from one clock to another, and what protects it there; only when there is more than one clock. */
  crossings?: Crossing[];
  crossings_problem?: string;
  second_simulation?: { compiled: boolean; passed: boolean; log: string; checks?: number; failed?: string[]; power_up?: { tried: number; passed: boolean; failed: string[]; log: string }; coverage?: { lines: number; reached: number; missed: string[] } };
  gates_simulation?: { compiled: boolean; passed: boolean; timed_out: boolean; log: string };
  proof?: {
    status: 'proven' | 'bounded' | 'failed' | 'unknown' | 'error'; cycles?: number; log: string; broken?: string[]; trace?: string;
    /** The assumptions leave no way for the design to run, so the proof says nothing. */
    idle?: boolean; reached?: boolean; unreached?: string[];
  };
  faults?: { tried: number; noticed: number; by_proof: number; by_reference?: number; missed: string[] };
  reference?: SecondOpinion;
  /** The circuit diagram, read back from its own lines and compared with the netlist. */
  schematic?: { ok: boolean; parts?: number; nets?: number; why?: string };
  chip?: { ok: boolean; device?: string; mhz?: number | null; used?: Record<string, [number, number]>; stopped?: boolean; log?: string; path?: SlowPath };
  structure?: Structure | null;
  waves?: Waves | null;
  curves?: Curves[];
  blocks?: Record<string, { passed: boolean; checks: number; log: string; proof?: string; reference?: string }>;
  // circuit
  stress?: { ref: string; what: 'volts' | 'amps' | 'watts' | 'gate_volts'; value: number; limit: number; percent: number }[];
  temperatures?: { celsius: number; values: Record<string, number | null>; failed: string[] }[];
  /** What the tests and rules of this version say about earlier, wrong versions. */
  earlier?: Replay[];
  builds?: { tried: number; good: number; failed: Record<string, number>; low: Record<string, number>; high: Record<string, number> };
}

/** A block that passed, with what the tools found on it. */
export interface DoneBlock {
  design: LogicDesign;
  result: EdaResult;
  rounds: number;
  reference?: Reference;
}

export interface Verdict {
  /** Every requirement and check was met in the tools. */
  passed: boolean;
  /** What is wrong, for the next turn. */
  problems: string[];
  /** Passed, but not as sure as it should be: worth one more turn, and told to the user. */
  weak: string[];
}

export const RESULT_FILE = 'aro-result.json';
export const PLOT_FILE = 'aro-plot.txt';
/** The circuit diagram, for the program xschem. */
export const DRAWING_FILE = 'aro-circuit.sch';
export const EDA_SECONDS = 290;
export const MAX_BLOCKS = 12;
const TOOLS_NEEDED = { logic: ['Verilator', 'Icarus Verilog', 'Yosys', 'SymbiYosys', 'nextpnr'], circuit: ['ngspice'] } as const;
const DEFAULT_TOLERANCE = { R: 1, C: 10, L: 20 };
const DEFAULT_TEMPERATURE = { min: 0, max: 70 };
const MAX_CODE = 60_000;

const text = (description: string, maxLength = 400) => ({ type: 'string' as const, maxLength, description });
const SOURCE = { type: 'string' as const, enum: ['user', 'aro'], description: 'user when the user asked for it, aro when you chose it' };
const ASSUMPTIONS = { type: 'array' as const, maxItems: 10, items: text('Something the user did not say and you decided') };

export const PLAN_TOOL: ToolDefinition = {
  name: 'submit_architecture',
  description: 'Submit the requirements and the architecture of a digital design. Its blocks are designed and checked one after another afterwards.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['title', 'summary', 'requirements', 'blocks', 'clock_mhz'],
    properties: {
      title: text('Short name of the design', 90),
      summary: text('What it does and how it is built, in 2 to 6 plain sentences', 2000),
      requirements: {
        type: 'array', minItems: 1, maxItems: 40,
        items: { type: 'object', additionalProperties: false, required: ['text', 'source'], properties: { text: text('One thing the finished design must do, with its figures, that a test can decide', 300), source: SOURCE } },
      },
      blocks: {
        type: 'array', minItems: 1, maxItems: MAX_BLOCKS,
        items: {
          type: 'object', additionalProperties: false, required: ['name', 'purpose', 'behaviour', 'header'],
          properties: {
            name: text('Module name, like mac_pe', 40),
            purpose: text('What it is for, in one sentence', 300),
            behaviour: text('What it does in each case, exact enough to write its tests from: reset, latency in clock cycles, handshake, limits, number formats', 2500),
            header: text('The complete module header with parameters and ports, from "module" to ");"', 3000),
            uses: { type: 'array', maxItems: MAX_BLOCKS, items: text('Name of an earlier block it contains', 40) },
          },
        },
      },
      clock_mhz: { type: 'number', minimum: 0.001, maximum: 1000, description: 'The clock it has to run at on an FPGA' },
      deliverables: {
        type: 'array', maxItems: 40, description: 'Everything the user asked to receive besides the design working: files, analyses, drawings, films, layouts, measurements. Leave out nothing they named, also what no tool here can do',
        items: { type: 'object', additionalProperties: false, required: ['text', 'kind'], properties: { text: text('In the words of the user, short', 160), kind: { type: 'string', enum: [...DELIVERABLES], description: 'What it is; other when nothing fits' } } },
      },
      assumptions: ASSUMPTIONS,
    },
  },
};

export const BLOCK_TOOL: ToolDefinition = {
  name: 'submit_block',
  description: 'Submit one block in SystemVerilog with its test bench and the rules to prove. ARO runs the real tools on it.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['code', 'test_bench', 'rules', 'rule_list', 'notes'],
    properties: {
      code: { type: 'string', maxLength: MAX_CODE, description: 'The module of this block, with exactly the planned header' },
      test_bench: { type: 'string', maxLength: MAX_CODE, description: 'The module tb_<block>, without ports' },
      rules: { type: 'string', maxLength: 30_000, description: 'The module fv_<block>: its inputs are free, it contains the block, and it asserts what must always be true' },
      rule_list: {
        type: 'array', minItems: 1, maxItems: 20,
        items: {
          type: 'object', additionalProperties: false, required: ['name', 'text'],
          properties: { name: text('The label of the assert in the code', 60), text: text('What it says, in plain words', 300), requirement: text('Like R2, when it shows one of the requirements', 5) },
        },
      },
      notes: text('How the block works, in 1 to 3 plain sentences', 1000),
      correction: text('Only when you correct an earlier version: the cause of the mistake and what you changed, in 1 to 3 plain sentences', 800),
      corrected_blocks: {
        type: 'array', maxItems: 3, description: 'Only when an earlier block has a fault: its complete corrected module',
        items: { type: 'object', additionalProperties: false, required: ['name', 'code'], properties: { name: text('The block', 40), code: { type: 'string', maxLength: MAX_CODE } } },
      },
    },
  },
};

export const REFERENCE_TOOL: ToolDefinition = {
  name: 'submit_reference',
  description: 'Submit the model of the block in Python. ARO plays the same inputs to it and to the design and compares every output in every clock cycle.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['decision', 'model'],
    properties: {
      decision: { type: 'string', enum: ['first', 'corrected', 'stands'], description: 'first: the first version. corrected: the model was wrong and this one is right. stands: the model follows the contract and the design breaks it' },
      model: { type: 'string', maxLength: 20_000, description: 'The complete Python code with the class Reference; empty only when it stands' },
      reason: text('When corrected: what was wrong. When it stands: the sentence of the contract that the design breaks, word for word, and what the design does instead', 1000),
      open: { type: 'array', maxItems: 6, items: text('Something about an output that the contract does not decide, so you left it out', 240) },
    },
  },
};

export const FASTER_TOOL: ToolDefinition = {
  name: 'submit_optimised_version',
  description: 'Submit an optimised version of the finished design. Its tests and rules stay as they are and ARO runs them on it.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['code', 'change'],
    properties: {
      code: { type: 'string', maxLength: MAX_CODE, description: 'The complete module of the whole design, with the same header' },
      change: text('What was changed and why it helps, in 1 to 4 plain sentences', 1200),
      corrected_blocks: {
        type: 'array', maxItems: 6, description: 'Inner blocks that change: their complete modules',
        items: { type: 'object', additionalProperties: false, required: ['name', 'code'], properties: { name: text('The block', 40), code: { type: 'string', maxLength: MAX_CODE } } },
      },
    },
  },
};

const rating = (what: string) => ({ type: 'number' as const, minimum: 0, description: what });

export const CIRCUIT_TOOL: ToolDefinition = {
  name: 'submit_circuit',
  description: 'Submit a circuit as an ngspice netlist, with the analyses to run and the requirements to check. ARO runs ngspice on it.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['title', 'summary', 'netlist', 'analyses', 'needs', 'parts'],
    properties: {
      title: text('Short name of the circuit', 90),
      summary: text('How it works and how the values were chosen, with the formulas, in 2 to 8 plain sentences', 3000),
      netlist: { type: 'string', maxLength: 30_000, description: 'Parts, sources, .model and .subckt lines only' },
      correction: text('Only when you correct an earlier version: the cause of the mistake and what you changed, in 1 to 3 plain sentences', 800),
      analyses: {
        type: 'array', minItems: 1, maxItems: 5,
        items: {
          type: 'object', additionalProperties: false, required: ['title', 'command', 'measures'],
          properties: {
            title: text('Like Start-up or Frequency response', 60),
            command: text('One of: tran STEP STOP, ac dec POINTS FROM TO, dc SOURCE FROM TO STEP, op', 120),
            measures: {
              type: 'array', maxItems: 10,
              items: {
                type: 'object', additionalProperties: false, required: ['name', 'what'],
                properties: { name: text('Letters, digits and _', 30), what: text('As after "meas tran NAME": avg v(out) from=5m to=10m. For op: an expression like v(out)', 200) },
              },
            },
            plot: { type: 'array', maxItems: 4, items: text('Like v(out) or vdb(out)', 60) },
          },
        },
      },
      needs: {
        type: 'array', minItems: 1, maxItems: 16,
        items: {
          type: 'object', additionalProperties: false, required: ['measure', 'text', 'source'],
          properties: {
            measure: text('Name of the measurement it is checked with', 30), text: text('The requirement in words', 200),
            min: { type: 'number' }, max: { type: 'number' }, unit: text('V, A, Hz, s, dB, W ...', 10), source: SOURCE,
          },
        },
      },
      parts: {
        type: 'array', minItems: 1, maxItems: 80,
        items: {
          type: 'object', additionalProperties: false, required: ['ref', 'what'],
          properties: {
            ref: text('As in the netlist, like C1', 20), what: text('Value and kind, like 10 uF ceramic X7R', 160),
            volts: rating('Highest voltage it may see: capacitors, diodes (reverse), transistors'), amps: rating('Highest current: coils (saturation), diodes (average), transistors'),
            watts: rating('Highest heat: resistors'), gate_volts: rating('Highest gate-source voltage: MOSFETs'),
            outside: { type: 'boolean', description: 'true when it only stands for the load or another thing outside the circuit' },
          },
        },
      },
      tolerance: {
        type: 'object', additionalProperties: false, description: 'Tolerance of the parts in percent',
        properties: { R: { type: 'number', minimum: 0, maximum: 30 }, C: { type: 'number', minimum: 0, maximum: 50 }, L: { type: 'number', minimum: 0, maximum: 50 } },
      },
      temperature: {
        type: 'object', additionalProperties: false, required: ['min', 'max'], description: 'The temperatures it has to work in, in degrees Celsius (0 to 70 when nothing is said)',
        properties: { min: { type: 'number', minimum: -65, maximum: 200 }, max: { type: 'number', minimum: -65, maximum: 200 } },
      },
      assumptions: ASSUMPTIONS,
    },
  },
};

/** The figures in a text, as plain numbers: "3.3V", "10 kHz", "4k7" gives 3.3, 10, 10000, ... */
function figures(s: string): number[] {
  const scale: Record<string, number> = { k: 1e3, M: 1e6, G: 1e9, m: 1e-3, u: 1e-6, 'µ': 1e-6, n: 1e-9, p: 1e-12 };
  const out: number[] = [];
  for (const m of s.replace(/(\d),(?=\d{3}\b)/g, '$1').matchAll(/(\d+(?:\.\d+)?)\s?([kMGmuµnp])?/g)) {
    out.push(Number(m[1]));
    if (m[2]) out.push(Number(m[1]) * scale[m[2]]);
  }
  return out;
}

const strings = (v: unknown, most: number) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => (x as string).trim()).slice(0, most) : []);
const tidy = (code: string) => code.replace(/\r\n/g, '\n').trimEnd() + '\n';
const noComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, ' ').replace(/"(?:[^"\\\n]|\\.)*"/g, '""');
const modules = (code: string) => [...noComments(code).matchAll(/\bmodule\s+(?:automatic\s+|static\s+)?([A-Za-z_]\w*)/g)].map((m) => m[1]);
const unique = (xs: string[], most = 15) => [...new Set(xs)].slice(0, most);

/** The names of the ports in a module header. */
export function portNames(header: string): string[] {
  let h = noComments(header).replace(/^[\s\S]*?\bmodule\s+(?:automatic\s+|static\s+)?\w+\s*/, '');
  if (h.startsWith('#')) {
    let depth = 0, end = 0;
    for (let i = h.indexOf('('); i >= 0 && i < h.length; i++) {
      if (h[i] === '(') depth++;
      else if (h[i] === ')' && --depth === 0) { end = i + 1; break; }
    }
    h = h.slice(end);
  }
  let depth = 0, list = '';
  for (const c of h.slice(h.indexOf('('))) {
    if (c === ')' && --depth === 0) break;
    if (depth > 0) list += c;
    if (c === '(') depth++;
  }
  // "[A-1:0] name [N]" and "= 0" around a name are not part of it.
  while (/\[[^[\]]*\]/.test(list)) list = list.replace(/\[[^[\]]*\]/g, ' ');
  return list.split(',').map((p) => p.replace(/=.*$/s, '').trim().split(/\s+/).pop() ?? '').filter((p) => /^[A-Za-z_]\w*$/.test(p));
}

const RESERVED = /^(?:aro_|tb_|fv_|\$)|^(?:module|input|output|logic|wire|reg|begin|end|design|gates|base|chip|blocks|sim)$/i;

/** The architecture, or what is wrong with it. */
export function readPlan(a: Record<string, any>, brief: string): { plan: LogicPlan } | { problems: string[] } {
  const problems: string[] = [];
  const names: string[] = [];
  const said = figures(brief);
  // "You asked for this" is only said of a figure when it is in the user's own words.
  const asked = (q: string) => { const f = figures(q); return !f.length || f.some((x) => said.includes(x)); };
  const blocks: BlockPlan[] = (a.blocks as any[]).map((b) => {
    const name = String(b.name).trim();
    const uses = [...new Set(strings(b.uses, MAX_BLOCKS))];
    if (!/^[A-Za-z]\w{0,39}$/.test(name) || RESERVED.test(name)) problems.push(`"${name.slice(0, 40)}" can't be a block's name: use letters, digits and _, not starting with tb_, fv_ or aro_.`);
    if (names.some((n) => n.toLowerCase() === name.toLowerCase())) problems.push(`Two blocks are called "${name}".`);
    for (const u of uses) if (!names.includes(u)) problems.push(`Block ${name} uses "${u.slice(0, 40)}", which is not an earlier block. List the inner blocks first.`);
    if (modules(String(b.header))[0] !== name || !portNames(String(b.header)).length) problems.push(`The header of ${name} must be complete: "module ${name} ... ( ports );".`);
    names.push(name);
    return { name, purpose: String(b.purpose).trim(), behaviour: String(b.behaviour).trim(), header: String(b.header).replace(/\r\n/g, '\n').trim(), uses };
  });
  // The last block is the finished design, so every other one has to be inside it.
  const inside = new Set<string>([names[names.length - 1]]);
  for (const b of [...blocks].reverse()) if (inside.has(b.name)) b.uses.forEach((u) => inside.add(u));
  const outside = names.filter((n) => !inside.has(n));
  if (outside.length && !problems.length) problems.push(`The last block must be the whole design. ${outside.join(', ')} ${outside.length === 1 ? 'is' : 'are'} not used in it.`);
  if (problems.length) return { problems: unique(problems) };
  const mhz = Number(a.clock_mhz);
  return {
    plan: {
      title: String(a.title).trim(), summary: String(a.summary).trim(), blocks, mhz,
      mhz_source: /\b[kMG]?Hz\b/i.test(brief) && said.some((f) => f === mhz || Math.abs(f - mhz * 1e6) < 1) ? 'user' : 'aro',
      requirements: (a.requirements as any[]).map((q, i) => ({ id: `R${i + 1}`, text: String(q.text).trim(), source: q.source === 'user' && asked(String(q.text)) ? 'user' : 'aro' })),
      assumptions: strings(a.assumptions, 10),
      ...(a.deliverables?.length ? { deliverables: (a.deliverables as Deliverable[]).map((x) => ({ text: String(x.text).trim(), kind: x.kind })).filter((x) => x.text) } : {}),
    },
  };
}

const FORBIDDEN = /\$(?:system|fopen|fwrite|fdisplay|fscanf|readmem[bh]|writemem[bh]|value\$plusargs|test\$plusargs|dump\w+|sdf_annotate)\b/;

/** One block as the model sent it, or what is wrong with it. */
export function readBlock(a: Record<string, any>, plan: LogicPlan, block: BlockPlan): { design: LogicDesign } | { problems: string[] } {
  const problems: string[] = [];
  const code = tidy(String(a.code)), bench = tidy(String(a.test_bench)), rules = tidy(String(a.rules));
  const corrected: Record<string, string> = {};
  const earlier = plan.blocks.slice(0, plan.blocks.indexOf(block)).map((b) => b.name);
  for (const c of (a.corrected_blocks ?? []) as { name: string; code: string }[]) {
    if (!earlier.includes(c.name)) problems.push(`"${c.name.slice(0, 40)}" is not an earlier block, so it can't be corrected here.`);
    else corrected[c.name] = tidy(c.code);
  }
  for (const [name, module, planned] of [[block.name, code, block], ...Object.entries(corrected).map(([n, c]) => [n, c, plan.blocks.find((b) => b.name === n)!])] as [string, string, BlockPlan][]) {
    const found = modules(module);
    if (!found.includes(name)) { problems.push(`There is no module "${name}" in its code.`); continue; }
    const extra = found.filter((m) => m !== name && !m.startsWith(`${name}_`));
    if (extra.length) problems.push(`The code of ${name} may only hold ${name} and helpers called ${name}_...: not ${extra.slice(0, 4).join(', ')}. The other blocks are added by ARO.`);
    const want = portNames(planned.header), have = portNames(noComments(module).slice(noComments(module).search(new RegExp(`\\bmodule\\s+(?:automatic\\s+|static\\s+)?${name}\\b`))));
    if (want.join() !== have.join()) problems.push(`The ports of ${name} must be exactly the planned ones, in that order: ${want.join(', ')}. Yours: ${have.join(', ')}.`);
  }
  const holds = (c: string) => new RegExp(`\\b${block.name}\\s*(?:#\\s*\\(|\\w+\\s*\\()`).test(noComments(c));
  if (modules(bench).join() !== `tb_${block.name}`) problems.push(`The test bench must be one module called tb_${block.name}.`);
  else if (!holds(bench)) problems.push(`tb_${block.name} doesn't contain ${block.name}.`);
  if (!/ARO_CHECK PASS/.test(bench) || !/ARO_CHECK FAIL/.test(bench)) problems.push('The test bench must print "ARO_CHECK PASS name" or "ARO_CHECK FAIL name" for each check.');
  if (!/ARO_END/.test(bench) || !/\$finish/.test(bench)) problems.push('The test bench must print ARO_END and call $finish when it is done.');
  const bare = noComments(rules);
  if (modules(rules).join() !== `fv_${block.name}`) problems.push(`The rules must be one module called fv_${block.name}.`);
  else if (!holds(rules)) problems.push(`fv_${block.name} doesn't contain ${block.name}.`);
  if (/\b(?:assert|assume|cover)\s+property\b|\bproperty\s+\w+\s*;/.test(bare)) problems.push('Rules as "assert property" are not supported. Write them as immediate asserts inside always_ff or always_comb, with $past for the cycle before.');
  const labels = [...bare.matchAll(/\b(\w+)\s*:\s*assert\b/g)].map((m) => m[1]);
  if (!labels.length) problems.push('Give every assert a label: "R2_no_overflow: assert (...);".');
  const ids = plan.requirements.map((q) => q.id);
  const rule_list = (a.rule_list as any[]).map((r) => ({ name: String(r.name).trim(), text: String(r.text).trim(), ...(ids.includes(r.requirement) ? { requirement: r.requirement as string } : {}) }));
  const unknown = rule_list.filter((r) => !labels.includes(r.name)).map((r) => r.name), unsaid = labels.filter((l) => !rule_list.some((r) => r.name === l));
  if (unknown.length) problems.push(`rule_list names rules that are not in the code: ${unknown.slice(0, 5).join(', ')}.`);
  if (unsaid.length) problems.push(`Say in rule_list what these rules mean: ${unsaid.slice(0, 5).join(', ')}.`);
  const all = [code, bench, rules, ...Object.values(corrected)];
  const bad = all.map((c) => noComments(c).match(FORBIDDEN)?.[0]).find(Boolean);
  if (bad) problems.push(`Don't use ${bad}: ARO records the signals itself, and a design may not read or write files.`);
  if (all.some((c) => /`include\b/.test(noComments(c)))) problems.push('Don\'t use `include: each block is one file.');
  // The rules may limit the inputs. Switching off a part of the design from outside would prove something else.
  if (/\b(?:force|bind|defparam)\b/.test(bare + noComments(bench))) problems.push('Don\'t use force, bind or defparam.');
  if (/\b(?:lint_off|translate_off|synthesis\s+(?:full|parallel)_case)\b/i.test(code)) problems.push('Don\'t switch off warnings or parts of the code with comments (lint_off, translate_off, full_case): correct what they point at.');
  if (problems.length) return { problems: unique(problems) };
  return { design: { kind: 'logic', block: block.name, code, bench, rules, rule_list, notes: String(a.notes).trim(), corrected } };
}

/** The model as it was submitted, or what is wrong with it. `last` is the one before. */
export function readReference(a: Record<string, any>, last?: Reference): { reference: Reference } | { problems: string[] } {
  const asked = (last?.asked ?? 0) + 1, model = tidy(String(a.model ?? '').replace(/^```\w*\n|\n```\s*$/g, '')), reason = String(a.reason ?? '').trim(), open = strings(a.open, 6);
  if (a.decision === 'stands' && last?.model) {
    if (reason.length < 20) return { problems: ['Say in reason which sentence of the contract the design breaks, word for word.'] };
    return { reference: { model: last.model, open: open.length ? open : last.open, asked, says: reason } };
  }
  if (!/^class\s+Reference\b/m.test(model)) return { problems: ['The code must hold a class called Reference with the methods reset, outputs and clock.'] };
  return { reference: { model, open, asked } };
}

const COMMAND = /^(?:tran|ac|dc|op)(?: +[A-Za-z0-9_.+-]+)*$/i;
const EXPRESSION = /^[\w\s.()+\-*/=,#@[\]'<>]+$/;
const DOT_LINES = /^\.(?:model|subckt|ends|param|ic|nodeset|func|global|options?|temp)\b/i;
/** The limits that matter for each kind of part. */
const LIMITS: Record<string, (keyof Part)[]> = { R: ['watts'], C: ['volts'], L: ['amps'], D: ['volts', 'amps'], Q: ['volts', 'amps'], M: ['volts', 'amps', 'gate_volts'] };

const E24 = [1, 1.1, 1.2, 1.3, 1.5, 1.6, 1.8, 2, 2.2, 2.4, 2.7, 3, 3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1, 10];
const E96 = Array.from({ length: 97 }, (_, i) => Number((10 ** (i / 96)).toPrecision(3)));
const SPICE_SCALE: Record<string, number> = { t: 1e12, g: 1e9, meg: 1e6, k: 1e3, '': 1, m: 1e-3, u: 1e-6, n: 1e-9, p: 1e-12, f: 1e-15 };

/** The nearest value a shop sells (E24, resistors also E96) when the part's plain value isn't one; null when it is, or isn't a plain number. */
export function buyable(line: string): string | null {
  const m = line.match(/^([RC])\w*\s+\S+\s+\S+\s+(\d+(?:\.\d+)?)(meg|[tgkmunpf])?[a-z]*(?:\s|$)/i);
  if (!m) return null;
  const value = Number(m[2]) * SPICE_SCALE[(m[3] ?? '').toLowerCase()];
  if (!(value > 0)) return null;
  const ten = 10 ** Math.floor(Math.log10(value) + 1e-9);
  const near = (series: number[]) => series.reduce((a, b) => (Math.abs(b * ten - value) < Math.abs(a * ten - value) ? b : a)) * ten;
  const best = [near(E24), ...(/r/i.test(m[1]) ? [near(E96)] : [])];
  if (best.some((b) => Math.abs(b - value) <= value * 0.002)) return null;
  return amount(best[0], /r/i.test(m[1]) ? 'Ω' : 'F');
}

/** The model's circuit, or what is wrong with it. */
export function readCircuit(a: Record<string, any>, brief: string): { design: CircuitDesign } | { problems: string[] } {
  const problems: string[] = [];
  const lines = String(a.netlist).replace(/\r\n/g, '\n').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
  // Analyses, measurements and the end of the file are ARO's: they come from the other fields.
  const kept = lines.filter((l) => !/^\s*\.(?:tran|ac|dc|op|meas(?:ure)?|print|plot|probe|save|end|title)\b/i.test(l)).map((l) => l.trim());
  if (kept.length > 400) problems.push('The netlist has more than 400 lines.');
  if (!kept.some((l) => /^[a-z]/i.test(l))) problems.push('The netlist has no parts.');
  if (!kept.some((l) => /^[a-z]\S*\s.*\b0\b/i.test(l) || /\bgnd\b/i.test(l))) problems.push('The circuit needs a ground: node 0.');
  for (const l of kept) {
    if (l.startsWith('.') && !DOT_LINES.test(l)) problems.push(`"${l.slice(0, 60)}" can't be used. Write every .model and .subckt in the netlist itself; no .include, .lib or .control.`);
    else if (!/^[A-Za-z.+*]/.test(l) || /[`$;]|\bfile\s*=/i.test(l)) problems.push(`"${l.slice(0, 60)}" is not a part, a model or a comment.`);
  }
  const names = new Set<string>();
  const analyses: Analysis[] = [];
  for (const x of a.analyses as any[]) {
    const command = String(x.command).trim().replace(/^\./, '').replace(/\s+/g, ' ');
    if (!COMMAND.test(command)) problems.push(`"${command.slice(0, 80)}" is not an analysis: use tran, ac, dc or op.`);
    const measures = (x.measures as any[]).map((m) => ({ name: String(m.name).trim().toLowerCase(), what: String(m.what).trim().replace(/\s+/g, ' ') }));
    for (const m of measures) {
      if (!/^[a-z]\w{0,29}$/.test(m.name) || names.has(m.name)) problems.push(`Measurement name "${m.name.slice(0, 40)}" must be letters, digits and _, and used once.`);
      if (!EXPRESSION.test(m.what)) problems.push(`Measurement ${m.name}: "${m.what.slice(0, 80)}" can't be used.`);
      names.add(m.name);
    }
    const plot = strings(x.plot, 4);
    for (const p of plot) if (!/^[\w()\-+*/.#,]+$/.test(p)) problems.push(`"${p.slice(0, 60)}" can't be drawn.`);
    analyses.push({ title: String(x.title).trim(), command, measures, plot });
  }
  const said = figures(brief);
  const inBrief = (v: number | undefined) => v !== undefined && v !== 0 && said.some((f) => f !== 0 && Math.abs(f - Math.abs(v)) <= Math.abs(f) * 0.25);
  const needs: Need[] = [];
  for (const n of a.needs as any[]) {
    const measure = String(n.measure).trim().toLowerCase();
    if (!names.has(measure)) problems.push(`Requirement "${String(n.text).slice(0, 60)}" is checked with "${measure.slice(0, 40)}", which is not measured.`);
    const min = typeof n.min === 'number' ? n.min : undefined, max = typeof n.max === 'number' ? n.max : undefined;
    if (min === undefined && max === undefined) problems.push(`Requirement "${String(n.text).slice(0, 60)}" needs a min or a max.`);
    if (min !== undefined && max !== undefined && min > max) problems.push(`Requirement "${String(n.text).slice(0, 60)}": min is larger than max.`);
    needs.push({
      measure, text: String(n.text).trim(), ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}), ...(n.unit ? { unit: String(n.unit).trim() } : {}),
      // "The user asked for this" only when the figure really is in their words.
      source: n.source === 'user' && (inBrief(min) || inBrief(max)) ? 'user' : 'aro',
    });
  }
  // Every real part is on the parts list, with the limits that can destroy it. Parts inside a .subckt belong to its maker.
  let depth = 0;
  const refs = kept.filter((l) => {
    if (/^\.subckt\b/i.test(l)) depth++;
    const mine = depth === 0;
    if (/^\.ends\b/i.test(l)) depth--;
    return mine && /^[RCLDQM]\w*\s/i.test(l);
  }).map((l) => l.split(/\s+/)[0]);
  const parts: Part[] = (a.parts as any[]).map((p) => ({
    ref: String(p.ref).trim(), what: String(p.what).trim(), ...(p.outside === true ? { outside: true } : {}),
    ...Object.fromEntries((['volts', 'amps', 'watts', 'gate_volts'] as const).filter((k) => typeof p[k] === 'number' && p[k] > 0).map((k) => [k, p[k]])),
  }));
  const listed = new Map(parts.map((p) => [p.ref.toLowerCase(), p]));
  const missing = refs.filter((r) => !listed.has(r.toLowerCase()));
  if (missing.length) problems.push(`These parts of the netlist are not in parts: ${missing.slice(0, 12).join(', ')}.`);
  for (const r of refs) {
    const p = listed.get(r.toLowerCase());
    const none = p && !p.outside ? LIMITS[r[0].toUpperCase()].filter((k) => p[k] === undefined) : [];
    if (none.length) problems.push(`${r} needs its limit in parts: ${none.join(', ')}.`);
  }
  if (refs.some((r) => !listed.get(r.toLowerCase())?.outside) && !analyses.some((x) => /^(?:tran|op)\b/i.test(x.command))) problems.push('Add a tran or op analysis, so the load on each part can be checked.');
  const odd = kept.filter((l) => !listed.get(l.split(/\s+/)[0].toLowerCase())?.outside).flatMap((l) => {
    const near = buyable(l);
    return near ? [`${l.split(/\s+/)[0]} (nearest: ${near})`] : [];
  });
  if (odd.length) problems.push(`Nobody sells these values: ${odd.slice(0, 12).join(', ')}. Use E24 values, for resistors also E96, or put two parts together.`);
  const t = a.temperature && a.temperature.min < a.temperature.max ? a.temperature : DEFAULT_TEMPERATURE;
  if (problems.length) return { problems: unique(problems) };
  return {
    design: {
      kind: 'circuit', title: a.title.trim(), summary: a.summary.trim(), netlist: kept.join('\n') + '\n', analyses, needs,
      tolerance: { ...DEFAULT_TOLERANCE, ...(a.tolerance ?? {}) }, parts, assumptions: strings(a.assumptions, 10),
      temperature: { min: t.min, max: t.max, source: /°|\bdegrees?\b|\bcelsius\b|\d ?C\b/i.test(brief) && said.includes(Math.abs(t.max)) ? 'user' : 'aro' },
    },
  };
}

const asserts = (d: LogicDesign) => (noComments(d.rules).match(/\bassert\s*\(/g) ?? []).length;
/** What the proof takes for granted, as it stands in the code. */
export const assumed = (d: LogicDesign): string[] => unique([...noComments(d.rules).matchAll(/^.*\bassume\s*\(.*$/gm)].map((m) => m[0].trim()), 20);

/** What a later version of a design may not quietly change: what the user asked for, and how much is tested. */
export function loosened(first: Design, now: Design, firstChecks = 0, checksNow = Infinity): string[] {
  const out: string[] = [];
  if (first.kind === 'circuit' && now.kind === 'circuit') {
    for (const n of first.needs.filter((x) => x.source === 'user')) {
      const same = now.needs.find((x) => x.measure === n.measure);
      if (!same || same.min !== n.min || same.max !== n.max) {
        out.push(`The user's requirement "${n.text}" (${n.measure}${n.min !== undefined ? `, min ${n.min}` : ''}${n.max !== undefined ? `, max ${n.max}` : ''}) was changed. Keep it exactly and change the circuit.`);
      }
    }
    for (const p of first.parts) {
      const same = now.parts.find((x) => x.ref.toLowerCase() === p.ref.toLowerCase());
      if (same?.outside && !p.outside) out.push(`${p.ref} is a real part of the circuit: don't mark it as outside.`);
    }
    if (first.temperature.source === 'user' && (now.temperature.min > first.temperature.min || now.temperature.max < first.temperature.max)) out.push(`Keep the temperatures from ${first.temperature.min} to ${first.temperature.max} °C.`);
  }
  if (first.kind === 'logic' && now.kind === 'logic' && asserts(now) < asserts(first)) out.push(`There were ${asserts(first)} rules to prove before and only ${asserts(now)} now. Keep every rule and correct the design.`);
  if (checksNow < firstChecks) out.push(`The test bench made ${firstChecks} checks before and only ${checksNow} now. Keep every check and correct the design.`);
  return out;
}

/** The design's code files as they stand: the earlier blocks, with any correction, and this one. */
export function sources(d: LogicDesign, done: DoneBlock[]): Record<string, string> {
  return Object.fromEntries([...done.map((b) => [`${b.design.block}.sv`, d.corrected[b.design.block] ?? b.design.code]), [`${d.block}.sv`, d.code]]);
}

/** The sandbox job for one design. For a block of a larger design, `done` holds the blocks before it. */
export function edaFiles(d: Design, plan?: LogicPlan, done: DoneBlock[] = [], was: { list: Record<string, unknown>[]; files: Record<string, string> } = { list: [], files: {} }, reference?: Reference): { files: Record<string, string>; command: string } {
  const files: Record<string, string> = {};
  let spec: Record<string, unknown>;
  if (d.kind === 'circuit') {
    spec = {
      kind: d.kind, title: d.title, netlist: d.netlist, analyses: d.analyses, needs: d.needs, tolerance: d.tolerance,
      temperatures: [d.temperature.min, d.temperature.max], parts: d.parts.filter((p) => !p.outside),
    };
  } else {
    const code = sources(d, done);
    const whole = d.block === plan!.blocks[plan!.blocks.length - 1].name;
    Object.assign(files, code, { [`tb_${d.block}.sv`]: d.bench, [`fv_${d.block}.sv`]: d.rules });
    // The finished design, or a corrected inner block: every earlier block has to pass its own tests again.
    const again = whole || Object.keys(d.corrected).length ? done : [];
    for (const b of again) Object.assign(files, { [`tb_${b.design.block}.sv`]: b.design.bench, [`fv_${b.design.block}.sv`]: b.design.rules });
    const names = (block: string) => ({ top: block, bench: `tb_${block}`, bench_file: `tb_${block}.sv`, formal: `fv_${block}`, formal_file: `fv_${block}.sv` });
    spec = {
      kind: d.kind, title: whole ? plan!.title : `${plan!.title}: ${d.block}`, ...names(d.block), files: Object.keys(code), covers: /\bcover\s*\(/.test(noComments(d.rules)),
      mhz: plan!.mhz, implement: whole, ...(reference?.model ? { reference: reference.model } : {}),
      blocks: again.map((b) => ({ ...names(b.design.block), files: Object.keys(code), ...(b.reference?.model ? { reference: b.reference.model } : {}) })), record: Object.keys(code),
    };
  }
  return { files: { ...files, ...was.files, 'design.json': JSON.stringify(was.list.length ? { ...spec, earlier: was.list } : spec), 'aro_eda_runner.py': EDA_RUNNER, ...(d.kind === 'circuit' ? { 'aro_schematic.py': SCHEMATIC } : {}) }, command: `ARO_EDA_SECONDS=${EDA_SECONDS - 30} python3 aro_eda_runner.py` };
}

/** The tools this server is missing (an older sandbox image). */
export const missingTools = (d: Design, r: EdaResult): string[] => TOOLS_NEEDED[d.kind].filter((t) => !r.tools?.[t]);

const list = (xs: string[]) => xs.map((x) => `- ${x}`).join('\n');
export const range = (n: Need) => (n.min !== undefined && n.max !== undefined ? `${amount(n.min, n.unit)} to ${amount(n.max, n.unit)}` : n.min !== undefined ? `at least ${amount(n.min, n.unit)}` : `at most ${amount(n.max!, n.unit)}`);

/** 0.0033 with "A" gives "3.3 mA". */
export function amount(v: number, unit = ''): string {
  if (v === 0 || /^(?:%|dB|deg|°)/i.test(unit) || !unit) return `${Number(v.toPrecision(4))}${unit ? ` ${unit}` : ''}`;
  const steps: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];
  const [size, name] = steps.find(([s]) => Math.abs(v) >= s * 0.99995) ?? steps[steps.length - 1];
  return `${Number((v / size).toPrecision(4))} ${name}${unit}`;
}

export const inside = (n: Need, v: number | null | undefined) => typeof v === 'number' && (n.min === undefined || v >= n.min) && (n.max === undefined || v <= n.max);
export const STRESS_UNIT = { volts: 'V', amps: 'A', watts: 'W', gate_volts: 'V' } as const;

/** A proof that counts: always true, under assumptions that let the design run. */
export const proven = (r: EdaResult) => r.proof?.status === 'proven' && r.proof.idle === false;

/** What shows that a requirement is met: passed checks named after it, and proven rules. */
export function evidence(q: Requirement, d: LogicDesign, r: EdaResult): { checks: string[]; rules: string[] } {
  const named = new RegExp(`\\b${q.id}\\b`);
  return {
    checks: (r.simulation?.checks ?? []).filter((c) => c.ok && named.test(c.name)).map((c) => c.name),
    rules: proven(r) ? d.rule_list.filter((x) => x.requirement === q.id).map((x) => x.text) : [],
  };
}

/** Verilator warnings that mean the hardware may not do what the code seems to say. LATCH is counted with the gates. */
export const REAL_FAULTS = new Set([
  'WIDTHTRUNC', 'WIDTHCONCAT', 'UNDRIVEN', 'MULTIDRIVEN', 'UNOPTFLAT', 'BLKSEQ', 'BLKANDNBLK', 'COMBDLY', 'CASEINCOMPLETE', 'CASEOVERLAP', 'CASEX',
  'SELRANGE', 'PINMISSING', 'PINCONNECTEMPTY', 'IMPLICIT', 'INFINITELOOP', 'CMPCONST', 'UNSIGNED', 'SYNCASYNCNET', 'INITIALDLY', 'ALWCOMBORDER',
]);

/** Whether the design does what it should, from the tools' results only. */
export function judge(d: Design, r: EdaResult, plan?: LogicPlan): Verdict {
  const problems: string[] = [], weak: string[] = [];
  if (d.kind === 'logic') judgeLogic(d, r, plan!, problems, weak);
  else judgeCircuit(d, r, problems, weak);
  return { passed: problems.length === 0, problems, weak };
}

function judgeLogic(d: LogicDesign, r: EdaResult, plan: LogicPlan, problems: string[], weak: string[]): void {
  const sim = r.simulation, s = r.synthesis, p = r.proof;
  const whole = d.block === plan.blocks[plan.blocks.length - 1].name;
  if (r.lint?.errors) problems.push(`Verilator found errors:\n${r.lint.log}`);
  const faults = r.lint?.warnings.filter((w) => REAL_FAULTS.has(w)) ?? [];
  if (faults.length && !r.lint?.errors) problems.push(`Verilator's warnings ${faults.join(', ')} are faults, not style. Correct each one in the code (don't switch the warning off):\n${r.lint!.log}`);
  if (!sim?.compiled) problems.push(`Icarus Verilog can't compile it:\n${sim?.log ?? ''}`);
  else if (!sim.passed) {
    const before = problems.length;
    const failed = (sim.checks ?? []).filter((c) => !c.ok).map((c) => c.name);
    if (failed.length) problems.push(`These checks failed in the simulation:\n${list(failed.slice(0, 20))}${sim.trace ? `\nThe signals in the clock cycles before the first fault (hex, just before each rising edge):\n${sim.trace}` : ''}`);
    if (sim.timed_out) problems.push('The simulation never ended. Give every wait a limit, and call $finish.');
    else if (!sim.ended) problems.push(`The test bench stopped before ARO_END:\n${sim.log.slice(-1500)}`);
    if (!sim.checks?.length) problems.push('The test bench made no check: print "ARO_CHECK PASS name" or "ARO_CHECK FAIL name" for each one.');
    if (problems.length === before) problems.push(`The simulation ended with an error:\n${sim.log.slice(-1500)}`);
  }
  if (!s?.ok) problems.push(`Yosys can't turn it into gates:\n${s?.log ?? ''}`);
  else {
    if (s.latches) problems.push(`${s.latches} unwanted ${s.latches === 1 ? 'latch' : 'latches'}: a combinational block does not set every output in every case.`);
    const wiring = s.problems.filter((x) => /multiple conflicting drivers|logic loop|has no driver|used but has no/i.test(x));
    if (wiring.length) problems.push(`Yosys found wiring faults:\n${list(wiring.slice(0, 8))}`);
  }
  // Rules for every input.
  if (p?.status === 'failed') problems.push(`These rules are not always true: ${(p.broken ?? []).join(', ') || 'see below'}. Either the design is wrong, or the rule allows an input that can never happen.\n${p.trace ? `An example that breaks them:\n${p.trace}` : p.log}`);
  else if (p?.status === 'error') problems.push(`The rules can't be read:\n${p.log}`);
  else if (p?.idle) problems.push('The assumptions in the rules contradict each other or keep the clock from running, so nothing was really proven. Assume only what the surroundings guarantee, such as a reset at the start.');
  else if (p?.unreached?.length) problems.push(`These situations in the rules can never happen, so they were not looked at: ${p.unreached.join(', ')}.`);
  else if (p?.status === 'unknown') weak.push('The proof took too long and settled nothing. Rules about control, counters and handshakes are quicker to prove than rules about large multiplications.');
  else if (sim?.passed && s?.ok && !p) weak.push('The rules were not proven.');
  // The same tests elsewhere.
  const two = r.second_simulation;
  if (two?.compiled && !two.passed) problems.push(`Verilator gives another result than Icarus Verilog with the same test bench: ${(two.failed ?? []).join(', ') || two.log}. That usually means a race: change inputs away from the clock edge and use non-blocking assignments for registers.`);
  else if (two && !two.compiled) weak.push(`The test bench doesn't run in Verilator, so there is no second opinion:\n${two.log.slice(0, 1200)}`);
  if (two?.power_up && !two.power_up.passed) problems.push(`With random values in the registers at power-up, as in a real chip, these checks fail: ${two.power_up.failed.join(', ') || two.power_up.log}. Reset every register that decides something, such as a state, a counter or a valid bit, and drive every input of the design from the start of the test bench.`);
  const bare = r.crossings?.filter((x) => x.kind === 'bare') ?? [];
  if (bare.length) problems.push(`Signals go from one clock to another without protection, which fails now and then in a real chip and never in a simulation. Send one bit through two registers of the new clock, one straight after the other and with nothing else reading the first; send several bits through a handshake or a FIFO with Gray-coded pointers:\n${list(bare.slice(0, 8).map((x) => `${x.from} (${x.from_clock}) is used by ${x.to} (${x.to_clock})`))}`);
  if ((r.clocks ?? 1) > 1 && r.crossings_problem) weak.push('The signals between the clocks could not be looked at.');
  if (two?.coverage && two.coverage.reached / two.coverage.lines < 0.9) weak.push(`The tests reach only ${two.coverage.reached} of ${two.coverage.lines} lines of the design. Not reached: ${two.coverage.missed.slice(0, 10).join(', ')}.`);
  const ref = r.reference;
  if (ref?.status === 'different' && sim?.passed) {
    problems.push(`Another engineer wrote a model of ${d.block} in Python from its contract alone, without seeing your code. In ${Object.entries(ref.wrong ?? {}).map(([n, k]) => `${k} clock cycles for ${n}`).join(', ')} (of ${ref.cycles} with random inputs) it expects something else.${
      ref.says ? ` They looked at it again and stay with it: ${ref.says}` : ''}\nRead the contract again. Correct the design and add a check of this case to the test bench. The cycles before the first difference:\n${ref.trace}`);
  }
  if (r.gates_simulation && !r.gates_simulation.passed) {
    const what = r.gates_simulation.compiled ? 'gives other results than the code' : "can't be run with this test bench (is a parameter of the top module changed in it, or an inner signal read?)";
    (r.gates_simulation.compiled ? problems : weak).push(`After synthesis the design ${what}.\n${r.gates_simulation.log}`);
  }
  for (const [name, b] of Object.entries(r.blocks ?? {})) {
    if (!b.passed) problems.push(`The block ${name} no longer passes its own tests:\n${b.log}`);
    if (b.proof === 'failed') problems.push(`The rules of the block ${name} are no longer true.`);
    if (b.reference === 'different') problems.push(`The block ${name} no longer does what the independent model of it does.`);
  }
  if (sim?.passed && (sim.checks?.length ?? 0) < 5) weak.push('Fewer than 5 checks: test reset, ordinary cases, the limits, and what must not happen.');
  if (whole && sim?.passed) {
    const open = plan.requirements.filter((q) => { const e = evidence(q, d, r); return !e.checks.length && !e.rules.length; });
    if (open.length) problems.push(`Nothing shows that these requirements are met. Start the name of a check with the number, like "${open[0].id} ...":\n${list(open.map((q) => `${q.id}: ${q.text}`))}`);
  }
  if (r.faults && r.faults.tried >= 5 && r.faults.noticed / r.faults.tried < 0.8) {
    weak.push(`The tests and rules are not sharp enough: ARO put ${r.faults.tried} faults into the design one at a time, and only ${r.faults.noticed} were noticed. Nobody noticed a fault at: ${r.faults.missed.slice(0, 8).join(', ')}.`);
  }
  if (r.chip) {
    if (!r.chip.ok) (r.chip.stopped ? weak : problems).push(r.chip.stopped ? 'Placing it on the FPGA took too long, so its speed is not known.' : `It can't be placed on the FPGA:\n${r.chip.log ?? ''}`);
    else if (typeof r.chip.mhz === 'number' && r.chip.mhz < plan.mhz) {
      (plan.mhz_source === 'user' ? problems : weak).push(`It is too slow: placed on ${r.chip.device} it reaches ${r.chip.mhz} MHz and has to run at ${plan.mhz} MHz. Add a register in the longest path, and keep the behaviour of the ports as planned.`);
    }
  }
}

function judgeCircuit(d: CircuitDesign, r: EdaResult, problems: string[], weak: string[]): void {
  const values = r.simulation?.values ?? {};
  const none = d.analyses.flatMap((a) => a.measures).filter((m) => typeof values[m.name] !== 'number');
  if (none.length) problems.push(`ngspice gave no value for ${none.map((m) => `${m.name} (${m.what})`).join('; ')}.\n${(r.simulation?.errors ?? []).slice(0, 10).join('\n') || (r.simulation?.log ?? '').slice(-1200)}`);
  for (const n of d.needs) {
    const v = values[n.measure];
    if (typeof v === 'number' && !inside(n, v)) problems.push(`"${n.text}" is not met: ${n.measure} is ${amount(v, n.unit)}, it must be ${range(n)}.`);
  }
  if (!problems.length && r.simulation?.code !== 0) problems.push(`ngspice stopped with an error:\n${(r.simulation?.errors ?? []).slice(0, 10).join('\n')}`);
  for (const x of r.stress ?? []) {
    const said = `${x.ref} sees ${amount(x.value, STRESS_UNIT[x.what])}${x.what === 'gate_volts' ? ' at its gate' : ''}, ${x.percent}% of its limit of ${amount(x.limit, STRESS_UNIT[x.what])}.`;
    if (x.percent > 100) problems.push(`${said} It would fail: choose a stronger part or change the circuit.`);
    else if (x.percent > 80) weak.push(`${said} Leave at least 20% spare.`);
  }
  const hot = (r.temperatures ?? []).filter((t) => t.failed.length);
  if (hot.length) {
    (d.temperature.source === 'user' ? problems : weak).push(`Not every requirement is met at every temperature: ${
      hot.map((t) => `at ${t.celsius} °C ${t.failed.map((m) => `${m} is ${t.values[m] ?? 'not there'}`).join(', ')}`).join('; ')}.`);
  }
  const b = r.builds;
  if (b && b.tried >= 20 && b.good / b.tried < 0.95) {
    weak.push(`With real part tolerances (R ${d.tolerance.R}%, C ${d.tolerance.C}%, L ${d.tolerance.L}%) only ${b.good} of ${b.tried} builds meet every requirement. Not met: ${
      Object.entries(b.failed).map(([m, n]) => `${m} in ${n} (from ${b.low[m]} to ${b.high[m]})`).join(', ')}.`);
  }
}
