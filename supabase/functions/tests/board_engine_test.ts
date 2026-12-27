// Circuit boards (docs/BOARDS.md): from a request to a report with its files. KiCad's answers are recorded ones
// (scripts/record_boards.ts); infra/board/tests runs KiCad itself.
// deno-lint-ignore-file no-explicit-any

import { assert, assertEquals, assertFalse, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';
import { electronicsBoard, MAX_ROUNDS } from '../aro-jobs/board_engine.ts';
import type { BoardResult } from '../_shared/electronics/board.ts';
import { type Board, eased, judgeBoard, KEEP, kept, knownOf, knownText, metOf, nearer, readBoard } from '../_shared/electronics/board_design.ts';
import { ordinary } from '../_shared/electronics/board_parts.ts';
import { PCB_RUNNER } from '../_shared/electronics/board_runner.ts';
import { boardRequest, designRequest, electronicsBlock } from '../_shared/electronics/ask.ts';
import { problems } from '../_shared/explain/scene.ts';
import { proposeFilmChange, proposePlan } from '../_shared/orchestrator.ts';
import { boardsFrom } from '../_shared/sandbox.ts';
import { BOARD_FIXTURE, boardWorld, SENSOR_BRIEF, SENSOR_TURNS, submitted, SUPPLY_BRIEF, SUPPLY_TURNS } from './board_world.ts';
import { type Kept, runEngine, type Turn } from './electronics_world.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const recorded = JSON.parse(Deno.readTextFileSync(BOARD_FIXTURE)) as { parts: any[]; supply: Kept[]; sensor: Kept[] };
const known = recorded.parts.map((p) => knownOf(p));
const playing = (turns: Turn[], answers: Kept[]) => { let i = 0; return boardWorld(turns, recorded.parts, () => answers[Math.min(i++, answers.length - 1)]); };
const good = (name: 'supply' | 'sensor') => JSON.parse(recorded[name][recorded[name].length - 1]['board/result.json']) as BoardResult;
const read = (args: Record<string, any>) => { const r = readBoard(args, known); assert('board' in r, JSON.stringify(r)); return r.board; };
const wrong = (args: Record<string, any>) => { const r = readBoard(args, known); return 'problems' in r ? r.problems.join('\n') : ''; };

Deno.test('board_runner.ts is the board tool as it is', () => {
  assertEquals(PCB_RUNNER, Deno.readTextFileSync(new URL('../_shared/electronics/pcb_runner.py', import.meta.url)), 'run: deno run -A scripts/build_eda_runner.ts');
});

Deno.test('ordinary parts: short names, sizes that exist, nothing made up', () => {
  assertEquals(ordinary('HEADER_6')?.slice(0, 2), ['Connector_Generic:Conn_01x06', 'Connector_PinHeader_2.54mm:PinHeader_1x06_P2.54mm_Vertical']);
  assertEquals(ordinary('HEADER_2x5')?.[0], 'Connector_Generic:Conn_02x05_Odd_Even');
  assert(ordinary('SCREW_2') && ordinary('JST_PH_2') && ordinary('R0603'));
  for (const no of ['HEADER_0', 'HEADER_99', 'SCREW_1', 'JST_PH_40', 'toString', 'R0604', '']) assertEquals(ordinary(no), null, no);
});

Deno.test('a design is refused in words before a machine is started', () => {
  const supply = submitted('supply');
  const change = (f: (d: any) => void) => { const d = structuredClone(supply); f(d); return wrong(d); };
  assertEquals(wrong(supply), '');
  assertStringIncludes(change((d) => d.parts[2].part = 'LM9999'), 'neither an ordinary part nor one of the parts that were looked up');
  assertStringIncludes(change((d) => d.volts.find((v: any) => v.net === 'VIN').max = 230), 'up to 60 V only');
  assertStringIncludes(change((d) => d.limits = []), 'say which voltage U1.1 (LM2596S-5) takes');
  assertStringIncludes(change((d) => d.volts = d.volts.filter((v: any) => v.net !== 'VIN')), 'VIN feeds U1');
  assertStringIncludes(change((d) => d.heat = []), 'how many watts U1');
  assertStringIncludes(change((d) => d.currents = []), 'how much current');
  assertStringIncludes(change((d) => d.nets.find((n: any) => n.name === 'GND').name = 'ZERO'), 'must be called GND');
  // Numbers that a model wrote as words or not at all change nothing silently.
  assertStringIncludes(change((d) => d.volts[0].min = 'low'), 'the lowest and the highest voltage');
  const b = read({ ...supply, ambient: 400, size_mm: [5, 9000] });
  assertEquals([b.design.ambient, b.design.size, b.design.free_io], [25, null, true]);
  // The chip has its library name, and its footprint comes from KiCad.
  assertEquals(b.design.parts.find((p) => p.ref === 'U1'), { ref: 'U1', symbol: 'Regulator_Switching:LM2596S-5', footprint: '', value: 'LM2596S-5.0', mpn: 'LM2596S-5.0/NOPB' });
  assertStringIncludes(knownText(known), '1 VIN (power in)');
});

Deno.test('a correction can not make the examination easier', () => {
  const first = read(submitted('sensor')), change = (f: (d: any) => void) => { const d = submitted('sensor'); f(d); return eased(first, read(d)).join('\n'); };
  assertEquals(change(() => {}), '');
  assertStringIncludes(change((d) => d.limits.find((l: any) => l.pin === 'U1.2').max = 6), '3 to 3.6 V for U1.2');
  assertStringIncludes(change((d) => d.heat[0].max = 200), 'data sheet limits of U2');
  assertStringIncludes(change((d) => d.currents.find((c: any) => c.net === '+3V3').to.find((t: any) => t.pin === 'J2.1').amps = 0.01), 'J2 has to give 0.1 A');
  assertStringIncludes(change((d) => d.ambient = 0), 'stays at 25 degrees');
  // Another part has limits of its own.
  const other = submitted('sensor');
  other.parts.find((p: any) => p.ref === 'U2').part = 'LM2596S-5';
  assertEquals(eased(first, { ...read(submitted('sensor')), names: { ...first.names, U2: 'LM2596S-5' }, design: { ...first.design, heat: [{ ref: 'U2', watts: 0.2, inside: 2, max: 150 }] } } as Board), []);
});

Deno.test('the verdict needs every single check, not the word "passed"', () => {
  const d = read(submitted('supply')).design, r = good('supply');
  assert(judgeBoard(d, r).passed);
  const without = (f: (r: any) => void) => { const x = structuredClone(r); f(x); return judgeBoard(d, x); };
  for (const f of [(x: any) => delete x.erc, (x: any) => delete x.drc, (x: any) => x.drc.open.push('a wire'), (x: any) => x.netlist.same--, (x: any) => delete x.current, (x: any) => x.current.pop(),
    (x: any) => x.current[0].worst.percent = 130, (x: any) => delete x.heat, (x: any) => x.heat = { error: 'no' }, (x: any) => x.factory = [], (x: any) => delete x.read_back, (x: any) => x.read_back.problems.push('a hole is missing'), (x: any) => x.passed = false, (x: any) => x.problems.push('hot')]) assertFalse(without(f).passed, String(f));
  // The tool says "unused", the form for the model "open".
  assertEquals(without((x) => x.problems = ['U1: list it under unused.']).problems, ['U1: list it under open.']);
  const early = { passed: false, stage: 'design', problems: ['a'] } as BoardResult, late = { passed: false, stage: 'heat', problems: ['a', 'b'] } as BoardResult;
  assert(nearer(r, late) < 0 && nearer(late, early) < 0 && nearer(early, { ...early, problems: ['a', 'b'] }) < 0);
  assertEquals(metOf(early), 'no board yet');
});

Deno.test('files come back in pieces, from a folder the machine looks into', () => {
  const skipped = Deno.readTextFileSync(new URL('../../../infra/sandbox/handler.py', import.meta.url)).match(/OUTPUT_DIRS = frozenset\(\{(.*?)\}\)/)![1];
  for (const k of KEEP) assertFalse(skipped.includes(`"${k.split('/')[0]}"`), k);
  const text = btoa('PK and the rest of it');
  assertEquals(new TextDecoder().decode(kept({ 'board/files.0.b64': text.slice(0, 8), 'board/files.1.b64': `${text.slice(8)}\n` }, 'files')!), 'PK and the rest of it');
  assertEquals([kept({}, 'files'), kept({ 'board/files.0.b64': '%%%' }, 'files')], [null, null]);
});

Deno.test({ name: 'a supply: refused, corrected, then a board with its files', ...pg, fn: async () => {
  const w = await playing(SUPPLY_TURNS, recorded.supply);
  const { end, stages } = await runEngine(electronicsBoard, w.ctx, { brief: SUPPLY_BRIEF }, 'parts');
  assertEquals(end.kind, 'done', JSON.stringify(end));
  assertEquals([stages.filter((s) => s.startsWith('Correcting')).length, w.jobs.length], [2, 2]);
  // The model saw the real pins, then the fault as KiCad's symbol shows it.
  assertStringIncludes(w.asked[1].user, 'part "LM2596S-5" in TO-263-5_TabPin3');
  assertStringIncludes(w.asked[1].user, '5 ~{ON}/OFF (in)');
  assertStringIncludes(w.asked[2].user, 'say which voltage U1.1');
  assertStringIncludes(w.asked[3].user, 'nothing is said about pin 5');
  const { meta, text } = end.asset.version, folder = 'u1/electronics/00000000-0000-4000-8000-000000000001';
  // The faulty first try has its picture too; the corrected board takes its place.
  assertEquals(w.pictures.map((p) => p.path), [`${folder}/plot.jpg`, `${folder}/board.zip`, `${folder}/plot.jpg`, `${folder}/board.zip`]);
  assertEquals([meta.checks.passed, meta.checks.kind, meta.checks.factory, meta.checks.open, meta.poster_path], [true, 'board', true, [], `${folder}/plot.jpg`]);
  assertEquals(problems(meta.film, true), []);
  assertStringIncludes(end.output.summary, 'It was not built or measured.');
  for (const s of ['**Result: a finished board.', '25 of 25 pins', 'nothing is said about pin 5', 'It is now on GND', 'Not for mains voltage', '| U1.1 (LM2596S-5) | 7 to 40 V | 20 to 28 V |']) assertStringIncludes(text, s);
} });

Deno.test({ name: 'a sensor board: the free pins of the module are listed, not hidden', ...pg, fn: async () => {
  const w = await playing(SENSOR_TURNS, recorded.sensor);
  const { end } = await runEngine(electronicsBoard, w.ctx, { brief: SENSOR_BRIEF }, 'parts');
  assertEquals(end.asset.version.meta.checks.passed, true);
  assertStringIncludes(end.asset.version.text, 'U1: 27 free pins are not used on this board');
  assertStringIncludes(end.asset.version.text, 'J1.A8 stays open: SBU');
} });

Deno.test({ name: 'a board that never passes is "not finished" and says why', ...pg, fn: async () => {
  const hot = { ...good('supply'), passed: false, stage: 'heat', problems: ['D1 gets about 140 degrees.'], factory: undefined };
  const w = await playing([SUPPLY_TURNS[0], ...Array(MAX_ROUNDS).fill(SUPPLY_TURNS[3])], [{ ...recorded.supply[1], 'board/result.json': JSON.stringify(hot) }]);
  const { end } = await runEngine(electronicsBoard, w.ctx, { brief: SUPPLY_BRIEF }, 'parts');
  assertEquals([w.jobs.length, end.asset.version.meta.checks.passed, end.asset.version.meta.checks.factory], [MAX_ROUNDS, false, false]);
  assertMatch(end.output.summary, /^Not finished/);
  assertStringIncludes(end.asset.version.text, '- D1 gets about 140 degrees.');
  assertStringIncludes(end.asset.version.text, 'There are no factory files.');
} });

Deno.test({ name: 'a part the library does not have comes with the nearest ones', ...pg, fn: async () => {
  const w = await playing([['submit_parts', { parts: [{ name: 'XYZ1234', does: '3.3V low dropout linear regulator' }, { name: 'R0603', does: 'resistor' }] }], ['submit_board', {}]], recorded.sensor);
  const job: any = { id: '1', userId: 'u1', step: 'parts', stepState: {}, input: { brief: SENSOR_BRIEF }, sources: [], attempt: 1, maxAttempts: 4 };
  const r: any = await electronicsBoard.step(job, w.ctx);
  assertStringIncludes(r.stepState.missing[0], 'XYZ1234 (3.3V low dropout linear regulator) is not in the library.');
  assertEquals(r.stepState.known.map((k: any) => k.name), ['AMS1117-3.3']);
} });

Deno.test('without the board machine nothing is promised', async () => {
  const end: any = await electronicsBoard.step({ step: 'parts', stepState: {}, input: { brief: SUPPLY_BRIEF } } as any, { storage: {}, db: {} } as any);
  assertEquals([end.kind, end.message], ['fail', "The circuit board tools aren't set up on this server yet."]);
  assertEquals(boardsFrom((n) => ({ SANDBOX_URL: 'https://code.example' } as any)[n]), undefined);
  const env = boardsFrom((n) => ({ SANDBOX_URL: 'https://code.example', SANDBOX_API_KEY: 'k', BOARD_SANDBOX_URL: 'https://boards.example', WORKSPACE_URL: 'https://w.example' } as any)[n])!.env;
  assertEquals([env('SANDBOX_URL'), env('SANDBOX_API_KEY'), env('WORKSPACE_URL')], ['https://boards.example', 'k', undefined]);
});

Deno.test('chat: a board is asked for, or not', () => {
  for (const yes of [SUPPLY_BRIEF, SENSOR_BRIEF, 'Design a PCB for a battery charger with USB-C', 'make me the gerber files for an ESP32 weather station', 'I want a breakout board for the MAX30102', 'Create a KiCad project for a 555 blinker', 'please design an arduino shield with two relays']) assert(boardRequest(yes), yes);
  for (const no of ['What is a PCB?', 'How do I design a circuit board?', 'make a dashboard for my shop', 'design a keyboard layout', 'my circuit board is broken, fix it', 'make a video about circuit boards', 'write an essay about printed circuit boards',
    'design and simulate a 1 kHz low-pass filter', 'build me a whiteboard app', 'create a poster of a circuit board', 'make a board of directors list']) assertFalse(boardRequest(no), no);
  const on = proposePlan(SUPPLY_BRIEF, { boards: true })!, off = proposePlan(SUPPLY_BRIEF)!;
  assertEquals([on.jobs[0].engine, on.autoStart], ['electronics.board', true]);
  assertEquals(off.jobs[0].engine, 'electronics.design');
  assertStringIncludes(off.notes.join(' '), "can't make board layouts");
  assertEquals(proposePlan('Design and simulate a 1 kHz low-pass filter for a 5 V signal.', { boards: true })!.jobs[0].engine, 'electronics.design');
  assertEquals(designRequest('Design a 4-bit counter in Verilog'), 'logic');
  const change = proposeFilmChange('make the board blue', { engine: 'electronics.board', state: 'completed', asset_id: '00000000-0000-4000-8000-000000000001' } as any);
  assertEquals(change?.jobs[0].input, { from_assets: ['00000000-0000-4000-8000-000000000001'], change: 'make the board blue' });
  assertStringIncludes(electronicsBlock('circuit', true), "ARO can't make board layouts, Gerber or GDSII files");
  assertStringIncludes(electronicsBlock('circuit', true, true), 'ARO can also make a circuit board');
  assertFalse(electronicsBlock('circuit', true, true).includes("can't make board layouts"));
});

Deno.test({ name: 'database: boards are an engine, and their files go with the report', ...pg, fn: async () => {
  const db = await testDb();
  const [row] = await db.sql<any>("select studio, status, credits_per_job from aro_engines where id = 'electronics.board'");
  assertEquals([row.studio, row.status, row.credits_per_job], ['electronics', 'preview', 0]);
  // The two migrations carry the same functions, so either order gives the same database.
  const [a, b] = ['20270122000000_aro_electronics', '20270125000000_aro_boards'].map((n) => Deno.readTextFileSync(new URL(`../../migrations/${n}.sql`, import.meta.url)).split('-- The result sheet of an electronics design')[1]);
  assertEquals(a, b);
} });
