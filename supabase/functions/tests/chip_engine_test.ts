// Chip layouts (docs/CHIP_LAYOUT.md): from the report of a tested design to drawn silicon. What the chip tools said is recorded
// (fixtures/chips.json: the result.json of chip_runner.py for this very design); infra/board/tests/chip.py runs the tools themselves.
// deno-lint-ignore-file no-explicit-any

import { assert, assertEquals, assertFalse, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';
import { electronicsChip } from '../aro-jobs/chip_engine.ts';
import { electronicsDesign } from '../aro-jobs/electronics_engine.ts';
import { CHIP_KEEP, CHIP_SECONDS, chipFiles, chipMet, chipOf, chipReport, type ChipResult, judgeChip } from '../_shared/electronics/chip_design.ts';
import { CHIP_RUNNER } from '../_shared/electronics/chip_runner.ts';
import { CHIP_STUDIO } from '../_shared/electronics/chip_studio.ts';
import { electronicsBlock, siliconOf, wantsSilicon } from '../_shared/electronics/ask.ts';
import { designPackage } from '../_shared/electronics/package.ts';
import { filmOfChip } from '../_shared/explain/from_chip.ts';
import { problems } from '../_shared/explain/scene.ts';
import { proposeFilmChange, proposePlan, proposeSilicon } from '../_shared/orchestrator.ts';
import { CHIP_BRIEF, CHIP_TURNS, type Kept, runEngine, world } from './electronics_world.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const fixture = (n: string) => JSON.parse(Deno.readTextFileSync(new URL(`./fixtures/${n}.json`, import.meta.url)));
const drawn = fixture('chips') as { matrix: ChipResult; faulty: ChipResult };
// The same chip as if the drawing rules had found something: what chip_runner.py writes then (infra/board/tests/chip.py makes such faults).
drawn.faulty = { ...structuredClone(drawn.matrix), passed: false, problems: ['3 places that break the factory\'s drawing rules (Magic, KLayout and the router)'] };
drawn.faulty.checks!.find((c) => c.name === 'drc')!.faults = 3;
const ID = '00000000-0000-4000-8000-0000000000aa';

/** The report of the matrix multiplier, as electronics.design writes it. */
let made: Promise<any> | undefined;
const report = () => made ??= (async () => {
  const answers = fixture('electronics').chip as Kept[];
  let i = 0;
  const { end } = await runEngine(electronicsDesign, world(CHIP_TURNS, () => answers[i++]).ctx, { kind: 'logic', brief: CHIP_BRIEF });
  return end.asset;
})();
const design = async () => { const a = await report(), d = chipOf(a.version.text, a.title); assert('design' in d, JSON.stringify(d)); return d.design; };
const packed = (r: ChipResult): Kept => ({ 'chip/result.json': JSON.stringify(r), 'chip/sheet.0.b64': btoa('\xff\xd8\xffsheet'), 'chip/files.0.b64': btoa('PK\x03\x04files') });

/** The Library with one item, and the machine with one answer. */
async function draw(answers: Kept[], change: (a: any) => any = (a) => a, input: Record<string, unknown> = { from_assets: [ID] }) {
  const a = await report(), w = world([], () => answers[Math.min(w.jobs.length - 1, answers.length - 1)]), read: any[] = [];
  const db = { rpc: (name: string, args: any) => { read.push([name, args]); return Promise.resolve(change({ title: a.title, text: a.version.text, source: 'job', meta: a.version.meta })); } };
  const run = await runEngine(electronicsChip, { ...w.ctx, sandbox: undefined, boards: w.ctx.sandbox, db }, input, 'read');
  return { ...run, ...w, read };
}

Deno.test('chip_runner.ts and chip_studio.ts are the chip tools as they are', () => {
  for (const [ts, py] of [[CHIP_RUNNER, 'chip_runner'], [CHIP_STUDIO, 'chip_studio']]) assertEquals(ts, Deno.readTextFileSync(new URL(`../_shared/electronics/${py}.py`, import.meta.url)), 'run: deno run -A scripts/build_eda_runner.ts');
});

Deno.test('the design comes out of its report whole, or not at all', async () => {
  const d = await design();
  assertEquals([d.top, d.clock, d.mhz, Object.keys(d.files), d.bench.top], ['systolic', 'clk', 100, ['mac_pe.sv', 'systolic.sv'], 'tb_systolic']);
  assert(d.files['systolic.sv'].includes('module systolic') && d.bench.code.includes('module tb_systolic'));
  const file = (name: string, code: string) => `**${name}.sv**\n\n\`\`\`systemverilog\n${code}\n\`\`\`\n`, bench = file('tb_x', 'module tb_x; endmodule');
  const of = (code: string) => chipOf(`${file('x', code)}\n${bench}`, 'X') as any;
  assertStringIncludes(of('module x(input logic a, input logic b); always_ff @(posedge a) c <= 1; always_ff @(posedge b) d <= 1; endmodule').problem, 'more than one clock (a, b)');
  assertStringIncludes(of('module x(input logic clk); logic half; always_ff @(posedge half) d <= 1; endmodule').problem, 'half does not come from outside');
  // A reset is not a clock, a comment is not code, and pure logic has no clock at all.
  assertEquals(of('module x(input logic clk, input logic rst_n); // posedge old\n always_ff @(posedge clk or negedge rst_n) d <= 1; endmodule').design.clock, 'clk');
  assertEquals([of('module x(input logic a, output logic b); assign b = ~a; endmodule').design.clock, of('module x(input logic a); endmodule').design.mhz], [null, 50]);
  assertStringIncludes((chipOf('# A poem', 'A poem') as any).problem, 'nothing to draw');
});

Deno.test('the verdict needs every single number, not the word "passed"', async () => {
  const d = await design(), good = drawn.matrix;
  assertEquals(judgeChip(d, good).problems, []);
  const without = (f: (r: any) => void) => { const x = structuredClone(good); f(x); return judgeChip(d, x).passed; };
  for (const name of ['drc', 'lvs', 'antenna', 'xor', 'pins', 'load', 'edges', 'setup', 'hold']) {
    assertFalse(without((x) => x.checks = x.checks.filter((c: any) => c.name !== name)), `${name} missing`);
    assertFalse(without((x) => x.checks.find((c: any) => c.name === name).faults = null), `${name} without a result`);
    assertFalse(without((x) => x.checks.find((c: any) => c.name === name).faults = 1), `${name} with a fault`);
  }
  for (const f of [(x: any) => delete x.gates, (x: any) => delete x.same, (x: any) => x.same.same = false, (x: any) => x.gates.passed = false, (x: any) => x.gates.good = 0, (x: any) => delete x.speeds.slow, (x: any) => x.speeds.fast.hold = -0.1,
    (x: any) => x.passed = false, (x: any) => x.stage = 'layout', (x: any) => x.problems.push('no')]) assertFalse(without(f), String(f));
  // A proof that ran out of time proves nothing: that is said, and is not taken for a fault.
  const open = judgeChip(d, { ...good, same: { settled: false, why: 'the proof took too long' } });
  assertEquals([open.passed, open.notes.some((n) => n.includes('could not be settled: the proof took too long'))], [true, true]);
});

Deno.test('a finished design becomes silicon: the whole report is read, and no model is asked', async () => {
  const w = await draw([packed(drawn.matrix)]);
  assertEquals(w.end.kind, 'done', JSON.stringify(w.end));
  assertEquals([w.asked.length, w.read], [0, [['aro_asset_get', { p_user: 'u1', p_id: ID }]]]);
  assertEquals(Object.keys(w.jobs[0]).sort(), ['chip_runner.py', 'chip_studio.py', 'design.json']);
  assertEquals(JSON.parse(w.jobs[0]['design.json']).top, 'systolic');
  const { meta, text } = w.end.asset.version, folder = 'u1/electronics/00000000-0000-4000-8000-000000000001';
  assertEquals(w.pictures.map((p) => p.path), [`${folder}/plot.jpg`, `${folder}/board.zip`]);
  assertEquals([meta.checks.passed, meta.checks.kind, meta.poster_path, meta.checks.open], [true, 'chip', `${folder}/plot.jpg`, []]);
  assertEquals(problems(meta.film, true), []);
  for (const s of ['**Result: drawn silicon.', 'It was not made or measured.', 'GDSII', 'no pads', 'Slow, 100 °C, 1.6 V', '| Made and measured |  | Not done |', 'Proven, all 695 registers', 'not meant for production', 'The SkyWater PDK Authors']) assertStringIncludes(text, s);
  // Slower than the design was meant to be: said in the first lines a user sees, not only in the report.
  assertStringIncludes(w.end.output.summary, 'It was designed for 100 MHz; this process gives ');
  assertStringIncludes(text, 'In this silicon it runs at');
  // The export takes the package of the tools, not one made from the code in the text.
  assertEquals(designPackage(text), null);
});

Deno.test('a layout with faults is "not finished", says why, and promises no file', async () => {
  const { end } = await draw([packed(drawn.faulty)]);
  assertEquals([end.kind, end.asset.version.meta.checks.passed, end.asset.version.meta.checks.factory], ['done', false, false]);
  assertMatch(end.output.summary, /^Not finished: 3 places that break the factory/);
  for (const s of ['## Still open', '- 3 places that break the factory', 'There is no layout file.', 'without a layout']) assertStringIncludes(end.asset.version.text, s);
});

Deno.test('only a design that ARO tested and that passed is drawn', async () => {
  const no = async (change: (a: any) => any, input?: any) => { const { end, jobs } = await draw([packed(drawn.matrix)], change, input); assertEquals([end.kind, jobs.length], ['fail', 0]); return end.message; };
  assertStringIncludes(await no((a) => ({ ...a, meta: { checks: { ...a.meta.checks, passed: false } } })), 'has not passed all of its tests');
  assertStringIncludes(await no((a) => ({ ...a, source: 'user' })), 'not a digital chip design made by ARO');
  assertStringIncludes(await no((a) => ({ ...a, meta: { checks: { kind: 'circuit', passed: true } } })), 'not a digital chip design');
  assertStringIncludes(await no(() => null), 'not a digital chip design');
  assertStringIncludes(await no((a) => a, {}), 'no finished chip design');
  assertEquals([electronicsChip.validate!({}), electronicsChip.validate!({ from_assets: [ID] }), electronicsChip.validate!({ from_assets: ['x'] })], [null, null, 'Choose one finished chip design.']);
  const off: any = await electronicsChip.step({ step: 'read', stepState: {}, input: {} } as any, { storage: {}, db: {} } as any);
  assertEquals([off.kind, off.message], ['fail', "The chip layout tools aren't set up on this server yet."]);
});

Deno.test('a machine that gives nothing back is tried once more, then said plainly', async () => {
  const { end, jobs } = await draw([{}]);
  assertEquals([end.kind, end.message, jobs.length], ['fail', 'The chip layout tools could not be run. Try again later.', 2]);
  // A passed layout whose files were lost on the way is not a passed layout.
  const lost = await draw([{ 'chip/result.json': JSON.stringify(drawn.matrix) }]);
  assertEquals([lost.end.kind, lost.jobs.length], ['fail', 2]);
});

Deno.test('the way to the machine and back', async () => {
  const d = await design(), { command } = chipFiles(d), handler = Deno.readTextFileSync(new URL('../../../infra/sandbox/handler.py', import.meta.url));
  assert(Number(command.match(/ (\d+) --pack$/)![1]) < CHIP_SECONDS);
  const skipped = handler.match(/OUTPUT_DIRS = frozenset\(\{(.*?)\}\)/)![1];
  for (const k of CHIP_KEEP) assertFalse(skipped.includes(`"${k.split('/')[0]}"`), k);
  // The machine allows the time this needs only where the chip tools are (infra/board/image/Dockerfile).
  assertStringIncludes(Deno.readTextFileSync(new URL('../../../infra/board/image/Dockerfile', import.meta.url)), `ARO_REPO_SECONDS=${CHIP_SECONDS}`);
});

Deno.test('the film shows the cells and speeds of this very chip', async () => {
  const d = await design(), f = filmOfChip(d, drawn.matrix, judgeChip(d, drawn.matrix))!;
  assertEquals(problems(f, true), []);
  assertEquals(f.scenes.map((s) => s.basis), ['verified', 'design', 'verified', 'verified']);
  assertStringIncludes(f.scenes[0].say, drawn.matrix.chip!.transistor_cells!.toLocaleString('en'));
  const bad = filmOfChip(d, drawn.faulty, judgeChip(d, drawn.faulty))!;
  assertEquals(bad.scenes.at(-1)!.title, 'Not finished yet');
  assertEquals(filmOfChip(d, { ...drawn.matrix, chip: undefined }, judgeChip(d, drawn.matrix)), null);
  // Before there is a layout there is still something true to say.
  const early = { ...drawn.matrix, chip: undefined, checks: undefined, gates: undefined, speeds: {}, passed: false, stage: 'synthesis', cells: 90_000, problems: ['The design needs 90,000 cells; this tool takes up to 25,000.'] } as ChipResult;
  assertEquals(chipMet(early), '90,000 cells, no layout yet');
  assertStringIncludes(chipReport(d, early, judgeChip(d, early)), 'this tool takes up to 25,000');
});

Deno.test('chat: when a chip is drawn, and when it stays code', () => {
  const plan = (t: string, silicon = true) => proposePlan(t, { silicon })!;
  for (const t of ['Design a chip that multiplies two 4 × 4 matrices of int8 numbers', 'design an AI accelerator with a systolic array and give me the GDSII', 'Build an 8-bit counter in Verilog and make the tape-out layout']) {
    assert(wantsSilicon(t), t);
    const p = plan(t);
    assertEquals(p.jobs.map((j) => j.engine), ['electronics.design', 'electronics.chip'], t);
    assertEquals([p.jobs[1].input, p.jobs[1].depends_on], [{}, [0]]);
    assertStringIncludes(p.notes.join(' '), 'SKY130');
    // While it is off, nothing changes and nothing is promised.
    assertEquals(plan(t, false).jobs.length, 1);
  }
  for (const t of ['Write an SPI master in Verilog', 'Design a UART transmitter for my FPGA', 'design a 4 x 4 matrix multiplier for an fpga chip']) assertEquals(plan(t).jobs.map((j) => j.engine), ['electronics.design'], t);
  assertEquals(plan('Design and simulate a 1 kHz low-pass filter for a 5 V signal.').jobs.length, 1);

  for (const yes of ['now draw the silicon', 'make the GDSII of it', 'Turn it into silicon', 'draw its layout please', 'give me the chip layout']) assert(siliconOf(yes), yes);
  for (const no of ['what is GDSII?', 'make the page layout nicer', 'draw a cat', 'how do I tape out a chip?', 'make the layout of the PCB', 'turn it into a video', 'change the layout of my website']) assertFalse(siliconOf(no), no);
  const last = { engine: 'electronics.design', state: 'completed', asset_id: ID, input: { kind: 'logic' } };
  assertEquals(proposeSilicon(last)!.jobs, [{ engine: 'electronics.chip', title: 'Draw the silicon', input: { from_assets: [ID] } }]);
  for (const other of [undefined, { ...last, engine: 'image.generate' }, { ...last, state: 'failed' }, { ...last, asset_id: null }, { ...last, input: { kind: 'circuit' } }]) assertEquals(proposeSilicon(other), null);
  assertEquals(proposeFilmChange('make it blue', { ...last, engine: 'electronics.chip' })?.jobs[0].input, { from_assets: [ID], change: 'make it blue' });

  assertStringIncludes(electronicsBlock('logic', true), 'Gerber or GDSII files');
  assertFalse(electronicsBlock('logic', true, true, true).includes("can't make boards of four or more layers, GDSII"));
  assertStringIncludes(electronicsBlock('logic', true, true, true), 'SKY130');
});

Deno.test({ name: 'database: a chip layout is an engine of the Electronics Studio', ...pg, fn: async () => {
  const db = await testDb(), [row] = await db.sql<any>("select studio, status, credits_per_job from aro_engines where id = 'electronics.chip'");
  assertEquals([row.studio, row.status, row.credits_per_job], ['electronics', 'preview', 0]);
} });
