// The written result of an electronics or chip design (docs/ELECTRONICS_AND_CHIPS.md), in Markdown: the result first, then what
// shows it, then what nobody has checked yet, then the design itself. Every figure is one the tools gave.

import { cautions, hazardIn, usedOnPatients } from '../visual/safety.ts';
import {
  amount, assumed, type CircuitDesign, type DoneBlock, type EdaResult, evidence, inside, type LogicDesign, type LogicPlan, proven, range, sources, STRESS_UNIT, type Verdict,
} from './design.ts';
import { comparedWithPicture, PICTURE_KINDS, type Seen } from './picture.ts';

const list = (xs: string[]) => xs.map((x) => `- ${x}`).join('\n');
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ');
const table = (head: string[], rows: string[][]) => ['| ' + head.join(' | ') + ' |', '|' + head.map(() => '---|').join(''), ...rows.map((r) => '| ' + r.map(cell).join(' | ') + ' |')];
const who = (s: 'user' | 'aro') => (s === 'user' ? 'You' : 'ARO');
const count = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : more}`;

/** Boards, layouts and mask files: named as not covered when the user asked for them. */
const LAYOUT = /\b(?:pcbs?|gerbers?|board layouts?|(?:pcb|board|mask|physical|chip) (?:layout|design|routing)|gds(?:ii)?|oasis file|place and route|tape-?out)\b/i;

/** What was not checked, in plain words. */
export function limits(kind: 'logic' | 'circuit', r: EdaResult, brief: string): string[] {
  const out = kind === 'logic'
    ? [
      'The proof covers the rules in this report and nothing else. A behaviour that no rule and no requirement mentions was not looked at.',
      r.chip?.ok
        ? 'The speed is for this FPGA type, worst case, with the pins not yet assigned. Another FPGA or a chip of your own gives other figures.'
        : 'Speed on a real chip type was not measured.',
      'Power, heat, a real board and radiation were not checked.',
      ...((r.clocks ?? 1) > 1 ? ['It uses more than one clock. Signals that cross from one clock to another can fail in a way that simulation doesn\'t show: have those crossings reviewed.'] : []),
    ]
    : [
      'Simulated, not built or measured. Parts use general models, not the makers\' own, so compare important figures with the data sheets.',
      'The part limits are the ones on the parts list above. Take the real ones from the data sheet of the part you buy.',
      'Board layout, interference, and how parts heat each other were not simulated.',
    ];
  if (LAYOUT.test(brief)) out.push('No board or chip layout was made: ARO can\'t do that yet, so there are no Gerber or GDSII files.');
  out.push('Not ready for manufacture. Have an engineer review it, then build and measure a first piece.');
  return out;
}

const SURE = { sure: 'Read clearly', likely: 'Likely', guess: 'A guess' };
const STATE = { same: 'Same', changed: '**Changed**', 'left out': '**Left out**', 'not compared': 'Not compared' };
/** What the design took from the user's picture, and where it differs. */
function fromPicture(s: Seen, d?: CircuitDesign): string[] {
  const out = ['## From your picture', '', `${PICTURE_KINDS[s.kind]}: ${s.title}. ARO read this from the picture, and you could correct it before the design began.`, ''];
  const now = new Map((d ? comparedWithPicture(s, d) : []).map((k) => [k.ref, k]));
  const how = (p: Seen['parts'][number]) => (p.basis === 'user' ? 'You' : p.basis === 'worked_out' ? `From ${p.from ?? 'its marking'}` : p.value ? SURE[p.sure] : '');
  if (s.parts.length) {
    out.push(...table(d ? ['Part', 'In the picture', 'How sure', 'In the design', ''] : ['Part', 'In the picture', 'How sure'], s.parts.map((p) => {
      const k = now.get(p.ref);
      return [p.ref, p.value || `${p.what} (value not readable)`, how(p), ...(d ? [k?.now ?? '', k ? STATE[k.state] : ''] : [])];
    })), '');
  }
  if (s.figures.length) out.push(...table(['Figure', 'Value', 'How sure'], s.figures.map((f) => [f.name, f.value, f.basis === 'user' ? 'You' : SURE[f.sure]])), '');
  if (s.unclear.length) out.push('Not clear in the picture:', '', list(s.unclear), '');
  return out;
}

const steps = (v: string) => v.split('\n').slice(0, 14).join('\n  ');
const open = (v: Verdict) => (v.passed && !v.weak.length ? [] : ['## Still open', '', ...[...v.problems, ...v.weak].map((p) => `- ${steps(p)}`), '']);

const PROOF = {
  proven: (_: EdaResult) => 'Proven for every input and every state', bounded: (r: EdaResult) => `True for the first ${r.proof!.cycles} clock cycles, for every input`,
  failed: () => '**Not true**: an example breaks them', unknown: () => 'Not settled: the proof took too long', error: () => '**Could not be read**',
};
const proofWords = (r: EdaResult) => (!r.proof ? 'Not done' : r.proof.idle ? '**Not valid**: the assumptions contradict each other' : PROOF[r.proof.status](r));

/** The report of a digital design. `d` is the last block that was tested, `done` the ones before it; `stoppedAt` is a later block that never got to a test. */
export function logicReport(plan: LogicPlan, d: LogicDesign, r: EdaResult, v: Verdict, done: DoneBlock[], brief: string, rounds: number, stoppedAt = d.block, seen?: Seen): string {
  const whole = d.block === plan.blocks[plan.blocks.length - 1].name;
  const good = v.passed && whole;
  const sim = r.simulation, s = r.synthesis, checks = sim?.checks ?? [], passed = checks.filter((c) => c.ok).length;
  const out = [`# ${plan.title}`, '',
    good ? `**Result: every requirement is met in the tools${proven(r) ? ', and its rules are proven for every input' : ''}.**`
      : whole ? '**Result: not finished. It does not meet everything yet, see "Still open".**'
      : `**Result: not finished. ${done.length + (stoppedAt === d.block ? 0 : 1)} of ${plan.blocks.length} blocks passed; the work stopped at ${stoppedAt}, see "Still open".**`,
    '', plan.summary, ''];

  out.push('## Requirements', '', ...table(['No.', 'Requirement', 'Asked by', 'Shown by', 'Result'], plan.requirements.map((q) => {
    const e = whole ? evidence(q, d, r) : { checks: [], rules: [] };
    const failed = whole && checks.some((c) => !c.ok && new RegExp(`\\b${q.id}\\b`).test(c.name));
    const shown = [e.checks.length ? count(e.checks.length, 'check') : '', e.rules.length ? count(e.rules.length, 'proven rule') : ''].filter(Boolean).join(' and ');
    return [q.id, q.text, who(q.source), shown || 'Nothing yet', failed ? '**Failed**' : e.rules.length ? (e.checks.length ? 'Proven and tested' : 'Proven') : e.checks.length ? 'Tested' : '**Open**'];
  })), '', 'Proven means true for every possible input. Tested means true for the cases that were run.', '');

  if (seen) out.push(...fromPicture(seen));
  if (whole) {
    const c = r.chip, two = r.second_simulation, f = r.faults;
    out.push('## How sure is it', '', ...table(['Step', 'Result', 'Tool'], [
      ['Code check', r.lint?.errors ? '**Errors**' : r.lint?.warnings.length ? `No errors; style remarks: ${r.lint.warnings.join(', ')}` : 'Nothing found', 'Verilator'],
      ['Simulation', `${passed} of ${count(checks.length, 'check')} passed`, 'Icarus Verilog'],
      ['The same tests in a second simulator', !two ? 'Not done' : !two.compiled ? 'Could not be run' : two.passed ? `Same results${two.coverage ? `; the tests reach ${two.coverage.reached} of ${two.coverage.lines} lines` : ''}` : '**Other results**', 'Verilator'],
      ['Turned into gates', s?.ok ? `${count(s.gates, 'gate')}, ${count(s.flipflops, 'flip-flop')}, ${s.latches ? `**${s.latches} unwanted latches**` : 'no unwanted latches'}` : '**Not possible**', 'Yosys'],
      ['The same tests on the gates', !r.gates_simulation ? 'Not done' : r.gates_simulation.passed ? 'Same results' : '**Other results**', 'Icarus Verilog'],
      ['Rules proven', proofWords(r), 'SymbiYosys'],
      ['Faults planted on purpose', f?.tried ? `${f.noticed} of ${f.tried} noticed` : 'Not done', 'Yosys'],
      ['Placed and wired on a real FPGA type', !c ? 'Not done' : !c.ok ? '**Not possible**' : `${c.device}: ${c.mhz ? `${c.mhz} MHz (needed: ${plan.mhz} MHz${plan.mhz_source === 'aro' ? ', chosen by ARO' : ''})` : 'fits'}`, 'nextpnr'],
      ['Built and measured', 'Not done', ''],
    ]), '');
    const used = Object.entries(c?.used ?? {}).filter(([, [n]]) => n);
    if (used.length) out.push(`On that FPGA it needs ${used.map(([k, [n, all]]) => `${n.toLocaleString('en')} ${k} (${(100 * n / all).toPrecision(2)}%)`).join(', ')}.`, '');
  }

  const blocks = [...done, ...(whole ? [] : [{ design: d, result: r, rounds }])];
  if (plan.blocks.length > 1) {
    out.push('## Blocks', '', 'Each block was designed, tested and proven by itself before the next one was built on it.', '',
      ...table(['Block', 'What it is for', 'Checks', 'Rules', 'Faults noticed', 'Gates'], plan.blocks.map((b) => {
        const x = b.name === d.block ? { result: r } : blocks.find((y) => y.design.block === b.name);
        const q = x?.result, n = q?.simulation?.checks ?? [];
        return [`\`${b.name}\``, b.purpose, q ? `${n.filter((c) => c.ok).length} of ${n.length}` : 'Not started', q ? (proven(q) ? 'Proven' : proofWords(q)) : '', q?.faults?.tried ? `${q.faults.noticed} of ${q.faults.tried}` : '', q?.synthesis?.ok ? q.synthesis.gates.toLocaleString('en') : ''];
      })), '');
    const again = Object.values(r.blocks ?? {});
    if (again.length) out.push(again.every((b) => b.passed && b.proof !== 'failed') ? 'At the end every block passed its own tests again, inside the finished design.' : '**At the end not every block passed its own tests again.**', '');
  }

  const rules = [...done.map((b) => b.design), d].flatMap((x) => x.rule_list.map((q) => ({ block: x.block, ...q })));
  if (rules.length) out.push('## The rules', '', ...table(['Block', 'Always true'], rules.map((x) => [`\`${x.block}\``, x.text])), '');
  const given = [...done.map((b) => b.design), d].flatMap((x) => assumed(x).map((a) => `\`${x.block}\`: \`${a}\``));
  if (given.length) out.push('The proofs take this for granted:', '', list(given), '');
  if (checks.length) out.push(`## Checks${plan.blocks.length > 1 ? (whole ? ' of the whole design' : ` of ${d.block}`) : ''}`, '', ...table(['Check', 'Result'], checks.slice(0, 80).map((c) => [c.name, c.ok ? 'Passed' : '**Failed**'])), '');
  out.push(...open(v));
  if (plan.assumptions.length) out.push('## What ARO assumed', '', list(plan.assumptions), '');
  out.push('## Not checked', '', list(limits('logic', r, brief)), '', '## Code', '');
  const files = sources(d, done);
  for (const x of [...done.map((b) => b.design), d]) {
    out.push(`### ${x.block}`, '', x.notes, '');
    for (const [name, code] of [[`${x.block}.sv`, files[`${x.block}.sv`]], [`tb_${x.block}.sv`, x.bench], [`fv_${x.block}.sv`, x.rules]]) out.push(`**${name}**`, '', '```systemverilog', code.trimEnd(), '```', '');
  }
  out.push('## Record', '', `Tools: ${Object.entries(r.tools).map((t) => t.join(' ')).join(', ')}. ${count(rounds, 'round')} of design and checking.`, '');
  const marks = Object.entries(r.sha256 ?? {});
  if (marks.length) out.push(...table(['File', 'SHA-256'], marks.map(([n, h]) => [n, `\`${h}\``])), '');
  return out.join('\n');
}

export function circuitReport(d: CircuitDesign, r: EdaResult, v: Verdict, brief: string, rounds: number, seen?: Seen): string {
  const values = r.simulation?.values ?? {};
  const out = [`# ${d.title}`, '', v.passed ? '**Result: every requirement is met in the simulation.**' : '**Result: not finished. It does not meet everything yet, see "Still open".**', '', d.summary, ''];
  const danger = cautions(hazardIn(brief), usedOnPatients(brief), true);
  if (danger.length) out.push('## Safety first', '', list(danger), '');
  out.push('## Requirements', '', ...table(['Requirement', 'Asked by', 'Must be', 'Simulated', 'Result'], d.needs.map((n) => {
    const x = values[n.measure];
    return [n.text, who(n.source), range(n), typeof x === 'number' ? amount(x, n.unit) : 'no value', inside(n, x) ? 'Met' : '**Not met**'];
  })), '');
  if (seen) out.push(...fromPicture(seen, d));
  const b = r.builds, t = r.temperatures ?? [];
  const sure: string[][] = [];
  if (b?.tried) sure.push([`${b.tried} simulated builds with random part values (resistors ±${d.tolerance.R}%, capacitors ±${d.tolerance.C}%, coils ±${d.tolerance.L}%)`, `${b.good} of ${b.tried} met every requirement`]);
  if (t.length) sure.push([`From ${d.temperature.min} to ${d.temperature.max} °C${d.temperature.source === 'aro' ? ' (range chosen by ARO)' : ''}`, t.every((x) => !x.failed.length) ? 'Every requirement met at both ends' : `**Not met at ${t.filter((x) => x.failed.length).map((x) => `${x.celsius} °C`).join(' and ')}**`]);
  if (r.stress?.length) {
    const worst = [...r.stress].sort((x, y) => y.percent - x.percent)[0];
    sure.push(['Load on the parts', `${worst.ref} works hardest, at ${worst.percent}% of its limit`]);
  }
  if (sure.length) out.push('## How sure is it', '', ...table(['Check', 'Result'], sure), '');
  if (t.length) out.push('Only parts with a temperature in their model change with it: transistors and diodes do, plain resistors and capacitors here do not.', '');
  const load = (ref: string) => (r.stress ?? []).filter((x) => x.ref.toLowerCase() === ref.toLowerCase()).map((x) => `${amount(x.value, STRESS_UNIT[x.what])} of ${amount(x.limit, STRESS_UNIT[x.what])}${x.what === 'gate_volts' ? ' (gate)' : ''}, ${x.percent}%`).join('; ');
  out.push('## Parts', '', ...table(['Part', 'What', 'Load and limit'], d.parts.filter((p) => !p.outside).map((p) => [p.ref, p.what, load(p.ref) || 'not checked'])), '');
  const around = d.parts.filter((p) => p.outside);
  if (around.length) out.push(`Not part of the circuit, only there for the test: ${around.map((p) => `${p.ref} (${p.what})`).join(', ')}.`, '');
  out.push(...open(v));
  if (d.assumptions.length) out.push('## What ARO assumed', '', list(d.assumptions), '');
  out.push('## Not checked', '', list(limits('circuit', r, brief)), '', '## Netlist', '', '```spice', d.netlist.trimEnd(), '```', '', 'Analyses:', '',
    list(d.analyses.map((a) => `${a.title}: \`${a.command}\`${a.measures.length ? ` (${a.measures.map((m) => `\`${m.name} ${m.what}\``).join(', ')})` : ''}`)), '',
    '## Record', '', `Tools: ${Object.entries(r.tools).map((x) => x.join(' ')).join(', ')}. ${count(rounds, 'round')} of design and checking.`, '');
  return out.join('\n');
}
