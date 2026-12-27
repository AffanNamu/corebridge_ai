// The record of ARO's own mistakes in a design (docs/ELECTRONICS_AND_CHIPS.md): what a tool found, what was changed, and what the
// tools say about the wrong version when it is given the final tests and rules. All of it comes from the tools and from the
// difference between the files; the only words of the model are its explanation, and the report says so.

import { unifiedDiff } from '../diff.ts';
import { amount, type CircuitDesign, type Design, type DoneBlock, type EdaResult, type LogicDesign, type LogicPlan, range, sources } from './design.ts';

export interface Finding { step: string; tool: string; what: string }

/** What the final tests and rules say about an earlier version: `earlier` in the result of eda_runner.py. */
export interface Replay {
  id: number;
  compiled?: boolean;
  passed?: boolean;
  /** The test never came to its end. */
  hung?: boolean;
  checks?: number;
  failed?: string[];
  proof?: string;
  broken?: string[];
  /** What the independent model says about it. */
  reference?: string;
  /** Circuits: the same measurements on the earlier netlist. */
  values?: Record<string, number | null>;
  sha256?: Record<string, string>;
}

/** A version that did not pass, kept while its block is being worked on. */
export interface Failed {
  id: number;
  round: number;
  found: Finding[];
  /** The signals just before the fault, or the counterexample of the proof. */
  trace?: string;
  files: Record<string, string>;
  bench: string;
  rules: string;
}

export interface Correction {
  id: number;
  /** The block, or "circuit". */
  block: string;
  round: number;
  found: Finding[];
  trace?: string;
  /** From this version to the next one, for each file that changed. */
  patches: Record<string, string>;
  /** The test bench or the rules were changed as well. */
  tests_changed: boolean;
  /** The model's own explanation. */
  cause?: string;
  now: Finding[];
  replay?: Replay;
  /** Whether the tools show that the old version was wrong and the new one is not. */
  shown: 'test' | 'proof' | 'reference' | 'measured' | 'test_was_wrong' | 'not_shown';
}

/** How many wrong versions are given to the final tests. */
export const MOST_EARLIER = 3;
const MAX_TRACE = 1_800;
const names = (xs: string[] | undefined, most = 4) => { const all = xs ?? []; return all.slice(0, most).join('; ') + (all.length > most ? `; and ${all.length - most} more` : ''); };
const say = (found: boolean | number | undefined | null | string, step: string, tool: string, what: string): Finding[] => (found ? [{ step, tool, what }] : []);
const clean = (name: string) => name.replace(/\s+at \d+.*$/, '');

/** What each tool found wrong with a version. Empty for one that passed. */
export function findings(d: Design, r: EdaResult, plan?: LogicPlan): Finding[] {
  if (d.kind === 'circuit') {
    const v = r.simulation?.values ?? {};
    return [
      ...d.needs.filter((n) => { const x = v[n.measure]; return typeof x !== 'number' || (n.min !== undefined && x < n.min) || (n.max !== undefined && x > n.max); })
        .map((n) => ({ step: 'Simulation', tool: 'ngspice', what: `${n.text}: ${typeof v[n.measure] === 'number' ? amount(v[n.measure]!, n.unit) : 'no value'}, must be ${range(n)}` })),
      ...(r.stress ?? []).filter((x) => x.percent > 100).map((x) => ({ step: 'Load on the parts', tool: 'ngspice', what: `${x.ref} at ${x.percent}% of its limit` })),
      ...(r.temperatures ?? []).filter((t) => t.failed.length).map((t) => ({ step: 'Temperature', tool: 'ngspice', what: `Not met at ${t.celsius} °C: ${names(t.failed)}` })),
    ];
  }
  const sim = r.simulation, p = r.proof, two = r.second_simulation, s = r.synthesis;
  const wrong = (sim?.checks ?? []).filter((c) => !c.ok).map((c) => clean(c.name));
  return [
    ...say(r.lint?.errors, 'Code check', 'Verilator', 'The code has errors'),
    ...say(!r.lint?.errors && sim && !sim.compiled, 'Simulation', 'Icarus Verilog', 'It can\'t be compiled'),
    ...say(wrong.length, 'Simulation', 'Icarus Verilog', `${wrong.length} of ${sim?.checks?.length} checks failed: ${names(wrong)}`),
    ...say(sim?.compiled && !sim.passed && !wrong.length, 'Simulation', 'Icarus Verilog', sim?.timed_out ? 'The test never came to its end' : 'The test stopped with an error'),
    ...say(s?.latches, 'Turned into gates', 'Yosys', `${s?.latches} unwanted ${s?.latches === 1 ? 'latch' : 'latches'}`),
    ...say(s && !s.ok, 'Turned into gates', 'Yosys', 'It can\'t be turned into gates'),
    ...say(two?.compiled && !two.passed, 'Second simulator', 'Verilator', `Another result than in the first: ${names(two?.failed) || 'see its log'}`),
    ...say(r.gates_simulation?.compiled && !r.gates_simulation.passed, 'Tests on the gates', 'Icarus Verilog', 'The gates do something else than the code'),
    ...say(p?.status === 'failed', 'Proof', 'SymbiYosys', `Not always true: ${names(p?.broken) || 'a rule'}`),
    ...say(sim?.passed && r.reference?.status === 'different', 'Independent model', 'Python, Icarus Verilog', `Other results than the model written from the contract: ${names(Object.keys(r.reference?.wrong ?? {}))}`),
    ...say(p?.status === 'error', 'Proof', 'SymbiYosys', 'The rules can\'t be read'),
    ...say(p?.idle || p?.unreached?.length, 'Proof', 'SymbiYosys', 'The rules left out situations, so they proved less than they said'),
    ...Object.entries(r.blocks ?? {}).filter(([, b]) => !b.passed || b.proof === 'failed').map(([n]) => ({ step: 'Inner blocks', tool: 'Icarus Verilog, SymbiYosys', what: `${n} no longer passed its own tests` })),
    ...say(r.chip?.ok && plan && r.chip.mhz && r.chip.mhz < plan.mhz, 'Speed', 'nextpnr', `${r.chip?.mhz} MHz, needed: ${plan?.mhz} MHz`),
    ...say(r.chip && !r.chip.ok && !r.chip.stopped, 'Speed', 'nextpnr', 'It can\'t be placed on the FPGA'),
  ];
}

/** What the same steps say about the version that passed. */
function now(steps: string[], d: Design, r: EdaResult): Finding[] {
  const checks = r.simulation?.checks ?? [], ok = checks.filter((c) => c.ok).length;
  const v = r.simulation?.values ?? {}, of: Record<string, () => string> = {
    'Code check': () => (r.lint && !r.lint.errors ? 'No errors' : 'Errors'),
    Simulation: () => (d.kind === 'circuit' ? d.needs.map((n) => `${n.text}: ${typeof v[n.measure] === 'number' ? amount(v[n.measure]!, n.unit) : 'no value'}`).join('; ') : `${ok} of ${checks.length} checks passed`),
    'Turned into gates': () => (r.synthesis?.ok ? (r.synthesis.latches ? `${r.synthesis.latches} unwanted latches` : 'No unwanted latches') : 'Not possible'),
    'Second simulator': () => (r.second_simulation?.passed ? 'The same results' : 'Other results'),
    'Tests on the gates': () => (r.gates_simulation?.passed ? 'The same results' : 'Other results'),
    Proof: () => (r.proof?.status === 'proven' ? 'Proven for every input' : r.proof?.status === 'bounded' ? `Proven for the first ${r.proof.cycles} clock cycles` : `Not proven (${r.proof?.status ?? 'not run'})`),
    'Independent model': () => (r.reference?.status === 'same' ? `The same in ${r.reference.cycles?.toLocaleString('en')} clock cycles` : 'Not compared'),
    'Inner blocks': () => (Object.values(r.blocks ?? {}).every((b) => b.passed && b.proof !== 'failed') ? 'Each passes its own tests' : 'Not every one passes'),
    Speed: () => (r.chip?.mhz ? `${r.chip.mhz} MHz` : 'Not measured'),
    'Load on the parts': () => { const m = Math.max(0, ...(r.stress ?? []).map((x) => x.percent)); return `At most ${m}% of a limit`; },
    Temperature: () => ((r.temperatures ?? []).every((t) => !t.failed.length) ? 'Met at every temperature' : 'Not met'),
  };
  return [...new Set(steps)].map((step) => ({ step, tool: '', what: of[step]?.() ?? '' }));
}

/** Keeps a version that did not pass. */
export function failed(id: number, round: number, d: Design, r: EdaResult, plan: LogicPlan | undefined, done: DoneBlock[]): Failed {
  const trace = r.simulation?.trace ?? r.proof?.trace ?? r.reference?.trace;
  return {
    id, round, found: findings(d, r, plan), ...(trace ? { trace: trace.length > MAX_TRACE ? `${trace.slice(0, MAX_TRACE)}\n...` : trace } : {}),
    ...(d.kind === 'logic' ? { files: sources(d, done), bench: d.bench, rules: d.rules } : { files: { 'circuit.cir': d.netlist.trimEnd() }, bench: JSON.stringify(d.analyses), rules: '' }),
  };
}

const end = (s: string) => s.trimEnd();
const changedFiles = (a: Record<string, string>, b: Record<string, string>) => Object.keys(b).filter((n) => a[n] !== undefined && end(a[n]) !== end(b[n]));

/** The earlier versions the runner has to give to the final tests, newest first: only those whose design is another one than now. */
export function earlier(all: Failed[], d: Design, done: DoneBlock[]): { list: Record<string, unknown>[]; files: Record<string, string> } {
  const files: Record<string, string> = {}, list: Record<string, unknown>[] = [];
  const mine = d.kind === 'logic' ? sources(d, done) : { 'circuit.cir': d.netlist };
  for (const f of [...all].reverse()) {
    const other = changedFiles(f.files, mine);
    if (!other.length || list.length >= MOST_EARLIER) continue;
    if (d.kind === 'circuit') { list.push({ id: f.id, netlist: f.files['circuit.cir'] }); continue; }
    const as = (n: string) => (other.includes(n) ? `was${f.id}_${n}` : n);
    for (const n of other) files[as(n)] = f.files[n];
    list.push({ id: f.id, files: Object.keys(mine).map(as), changed: other.map((n) => [as(n), n]) });
  }
  return { list, files };
}

/** Turns the failed versions of a block into corrections, now that a version passed. */
export function corrected(all: Failed[], block: string, d: Design, r: EdaResult, done: DoneBlock[], causes: Record<number, string>): Correction[] {
  const last = d.kind === 'logic' ? { files: sources(d, done), bench: d.bench, rules: d.rules } : { files: { 'circuit.cir': d.netlist.trimEnd() }, bench: JSON.stringify(d.analyses), rules: '' };
  return all.map((f, i): Correction => {
    const next = all[i + 1] ?? last;
    const patches = Object.fromEntries(changedFiles(f.files, next.files).map((n) => [n, unifiedDiff(n, end(f.files[n]), end(next.files[n]), 3, 4_000)]));
    const replay = (r.earlier ?? []).find((x) => x.id === f.id);
    const same = !changedFiles(f.files, last.files).length;
    const missed = d.kind === 'circuit' && replay?.values && d.needs.some((n) => { const x = replay.values![n.measure]; return typeof x !== 'number' || (n.min !== undefined && x < n.min) || (n.max !== undefined && x > n.max); });
    const measured = f.found.some((x) => ['Code check', 'Turned into gates', 'Tests on the gates', 'Speed', 'Load on the parts', 'Temperature'].includes(x.step));
    const shown = same ? 'test_was_wrong'
      : replay && (missed || replay.compiled === false || replay.hung || replay.failed?.length) ? 'test'
      : replay?.proof === 'failed' ? 'proof'
      : replay?.reference === 'different' ? 'reference'
      : measured ? 'measured'
      : replay?.passed && (replay.proof === 'proven' || replay.proof === 'bounded') && Object.keys(patches).length ? 'test_was_wrong' : 'not_shown';
    return {
      id: f.id, block, round: f.round, found: f.found, ...(f.trace ? { trace: f.trace } : {}), patches, tests_changed: end(f.bench) !== end(next.bench) || end(f.rules) !== end(next.rules),
      ...(causes[f.id] ? { cause: causes[f.id] } : {}), now: now(f.found.map((x) => x.step), d, r), ...(replay ? { replay } : {}), shown,
    };
  });
}

const table = (head: string[], rows: string[][]) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((c) => `| ${c.map((x) => String(x).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')).join(' | ')} |`)];
const two = (n: number) => String(n).padStart(2, '0');

/** What the final tests say about the old version, in one sentence. */
function verdict(c: Correction, d: Design): string {
  const p = c.replay;
  if (c.shown === 'test_was_wrong') {
    return Object.keys(c.patches).length
      ? 'The old version also passes the final tests and rules. So these do not show that the old design was wrong; the first test or rule was.'
      : 'The design was not changed. The mistake was in the test or in the rules, not in the design.';
  }
  if (c.shown === 'test' && p) {
    if (d.kind === 'circuit') return `The old circuit, measured with the final analyses: ${d.needs.map((n) => `${n.text}: ${typeof p.values?.[n.measure] === 'number' ? amount(p.values[n.measure]!, n.unit) : 'no value'} (must be ${range(n)})`).join('; ')}. It fails.`;
    if (p.compiled === false) return 'The old version can\'t even be compiled with the final tests.';
    if (p.failed?.length) return `The old version fails ${p.failed.length} of ${p.checks} final checks: ${names(p.failed.map(clean))}.`;
    return 'With the old version the final test never comes to its end.';
  }
  if (c.shown === 'proof') return `The old version passes all ${p?.checks} final checks: no test sees this mistake. The proof does: ${names(p?.broken) || 'a rule'} is not always true.`;
  if (c.shown === 'reference') return `The old version passes all ${p?.checks} final checks${p?.proof === 'proven' ? ' and keeps every rule' : ''}. Only the independent model, written from the contract alone, does something else than it.`;
  if (c.shown === 'measured') return 'The same tool was run on both versions; its two results are in the table above.';
  return 'The tools did not run the old version again, so only the first finding shows it.';
}

const SHOWN: Record<Correction['shown'], string> = {
  test: 'Yes: the old version fails the final tests', proof: 'Yes: the old version breaks a rule, by proof', reference: 'Yes: the old version differs from the independent model', measured: 'Yes: the same tool on both versions', test_was_wrong: 'The test was wrong, not the design', not_shown: '**No**',
};

/** The part of the report about the mistakes. `all` in the order they were made. */
export function correctionsPart(all: Correction[], d: Design, left: Failed[] = []): string[] {
  if (!all.length && !left.length) return [];
  const out = ['## Mistakes ARO found and corrected', ''];
  if (all.length) {
    const real = all.filter((c) => c.shown !== 'test_was_wrong').length;
    out.push(`${all.length === 1 ? 'Once' : `${all.length} times`} a version of ARO's was not right. The tools found it, ARO corrected it, and the wrong version was then given to the same final tests and rules as the finished one${real < all.length ? `. ${all.length - real === 1 ? 'Once' : `${all.length - real} times`} the test was wrong and not the design` : ''}.`, '',
      ...table(['No.', 'Where', 'Found by', 'What was wrong', 'After the correction', 'Shown on the old version'], all.map((c) => [String(c.id), `\`${c.block}\`, round ${c.round}`,
        [...new Set(c.found.map((f) => `${f.step} (${f.tool})`))].join(', '), c.found.map((f) => f.what).join('; '), c.now.map((f) => f.what).join('; '), SHOWN[c.shown]])), '');
  }
  for (const c of all) {
    out.push(`### Correction ${c.id}: ${c.block}`, '', verdict(c, d), '');
    if (c.cause) out.push(`ARO's explanation: ${c.cause}`, '');
    if (c.tests_changed && c.shown !== 'test_was_wrong') out.push('The test bench or the rules were changed too. No check and no rule may be dropped, and the old version was judged with the final ones.', '');
    if (c.trace) out.push('The signals when it went wrong:', '', '```text', c.trace.trimEnd(), '```', '');
    for (const [n, patch] of Object.entries(c.patches)) {
      out.push(`**corrections/${two(c.id)}_${n.replace(/\.\w+$/, '')}.patch**`, '', '```diff', `# Correction ${c.id}, ${c.block}, shown by: ${c.shown}`, patch.trimEnd(), '```', '');
    }
  }
  if (left.length) out.push(`Not corrected: ${left.map((f) => `round ${f.round}: ${f.found.map((x) => x.what).join('; ')}`).join('. ')}.`, '');
  out.push('This record holds what the tools could see. A mistake that no check, rule or measurement looks for is not in it.', '');
  return out;
}
