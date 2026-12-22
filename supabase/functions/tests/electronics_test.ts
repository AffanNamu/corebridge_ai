// Electronics and chips (docs/ELECTRONICS_AND_CHIPS.md). The tool results are recordings of the real tools
// (scripts/record_electronics.ts); infra/sandbox/tests/test_electronics.py tests the tools' own judgement.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as chatRequest } from '../ai-router/handler.ts';
import { designFromPicture } from '../_shared/electronics/ask.ts';
import { electronicsDesign } from '../aro-jobs/electronics_engine.ts';
import { LIVE_ENGINES } from '../aro-jobs/engines.ts';
import { runJob } from '../aro-jobs/runner.ts';
import { aboutElectronics, designRequest } from '../_shared/electronics/ask.ts';
import { amount, buyable, type CircuitDesign, type EdaResult, judge, type LogicDesign, readBlock, readCircuit, readPlan } from '../_shared/electronics/design.ts';
import { EDA_RUNNER } from '../_shared/electronics/runner.ts';
import { proposePlan } from '../_shared/orchestrator.ts';
import { builtinEntries } from '../_shared/registry/builtin.ts';
import { CHIP_BRIEF, CHIP_TURNS, FILTER_BRIEF, FILTER_TURNS, type Kept, PLAN, runEngine, type Turn, world } from './electronics_world.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const RECORDED = JSON.parse(Deno.readTextFileSync(new URL('./fixtures/electronics.json', import.meta.url))) as { chip: Kept[]; filter: Kept[] };
const result = (k: Kept) => structuredClone(JSON.parse(k['aro-result.json'])) as EdaResult;
/** Plays the recordings back, one for each job. */
const played = (kept: Kept[]) => { let n = 0; return () => kept[n++] ?? (() => { throw new Error('one tool run too many'); })(); };

const plan = (() => { const r = readPlan(PLAN, CHIP_BRIEF); if ('problems' in r) throw new Error(r.problems.join('\n')); return r.plan; })();
const read = (turn: Turn, name: string) => readBlock(turn[1], plan, plan.blocks.find((b) => b.name === name)!);
const mac = (read(CHIP_TURNS[2], 'mac_pe') as { design: LogicDesign }).design, systolic = (read(CHIP_TURNS[4], 'systolic') as { design: LogicDesign }).design;
const filter = (readCircuit(FILTER_TURNS[1][1], FILTER_BRIEF) as { design: CircuitDesign }).design;

Deno.test('the checker in the functions is the checked-in one', () => {
  assertEquals(EDA_RUNNER, Deno.readTextFileSync(new URL('../_shared/electronics/eda_runner.py', import.meta.url)), 'run: deno run -A scripts/build_eda_runner.ts');
});

Deno.test('which messages are about electronics, and which ask for a design', () => {
  const cases: [string, string | null, string | null][] = [
    ['Design and simulate a 1 kHz low-pass filter for a 5 V signal', 'circuit', 'circuit'],
    ['make me a 12V to 5V buck converter that gives 2A', 'circuit', 'circuit'],
    ['I need a circuit that protects my board when somebody connects the battery the wrong way', 'circuit', 'circuit'],
    ['Write an SPI master in Verilog with a test bench', 'logic', 'logic'],
    ['design a systolic array in SystemVerilog for an AI accelerator', 'logic', 'logic'],
    ['build a UART receiver for my FPGA', 'logic', 'logic'],
    ['design a power supply for my amplifier and write a report', 'circuit', 'circuit'],
    // Questions are answered, not built.
    ['How does a buck converter work?', 'circuit', null],
    ['what is the difference between verilog and vhdl', 'logic', null],
    ['explain what a MOSFET is', 'circuit', null],
    ['Write a counter in VHDL', 'logic', null],
    // Something else that has electronics as its subject.
    ['make an app that calculates resistor values', 'circuit', null],
    ['make a presentation about transistors for my class', 'circuit', null],
    ['write an essay on FPGA design', 'logic', null],
    ['design a logo for my circuit design company', 'circuit', null],
    ['make 10 quiz questions about op-amps', 'circuit', null],
    ['my power supply is broken, help me fix it and test the capacitors', 'circuit', null],
    // Not electronics.
    ['what spice goes well with chicken', null, null],
    ['make me a circuit training plan for the gym', null, null],
    ['design a poster for the Formula 1 circuit', null, null],
    ['how do I cook jollof rice with chips', null, null],
    ['design me a dress', null, null],
    ['write a filter for my excel table', null, null],
  ];
  for (const [text, about, design] of cases) assertEquals([aboutElectronics(text), designRequest(text)], [about, design], text);
});

Deno.test('a design request becomes a job; everything else keeps its own way', () => {
  const p = proposePlan('Design a 4x4 matrix multiplier in SystemVerilog and prove it')!;
  assertEquals([p.jobs[0].engine, p.jobs[0].input.kind, p.autoStart], ['electronics.design', 'logic', true]);
  assertStringIncludes(p.notes.join(' '), 'Nothing is built, measured or sent to a manufacturer');
  assertStringIncludes(proposePlan('Design a PCB with a 5V regulator')!.notes.join(' '), "can't make board layouts");
  assertEquals(proposePlan('Make a video about how transistors work')!.jobs[0].engine, 'video.motion');
  assertEquals(proposePlan('Make an excel sheet of resistor values for my shop')!.jobs[0].engine, 'sheet.xlsx');
  assertEquals(proposePlan('How do I design a low-pass filter?'), null);
  const doc = proposePlan('Design the circuit in this document\n\nATTACHED DOCUMENT: spec.pdf\n```document\nA 5 V regulator for 1 A.\n```');
  if (doc) assertEquals(doc.jobs[0].engine, 'electronics.design');
  assertEquals(Object.keys(LIVE_ENGINES).includes('electronics.design') && builtinEntries().some((e) => e.name === 'electronics.design' && e.status === 'preview'), true);
});

Deno.test('a chip design is made block by block, and every fault the tools find goes back to the model', async () => {
  const w = world(CHIP_TURNS, played(RECORDED.chip));
  const { end, stages } = await runEngine(electronicsDesign, w.ctx, { kind: 'logic', brief: CHIP_BRIEF });
  assertEquals(end.kind, 'done', end.message);
  assertEquals(stages.filter((s) => s.startsWith('Testing')), ['Testing and proving (1 of 2: mac_pe)', 'Testing and proving (1 of 2: mac_pe)', 'Testing and proving (2 of 2: systolic)', 'Testing and proving (2 of 2: systolic)']);
  // The sign fault is seen by the tests, the early result only by the proof.
  assertStringIncludes(w.asked[2].user, 'These checks failed in the simulation');
  assertStringIncludes(w.asked[4].user, 'These rules are not always true: R5_done_exactly_nine_cycles_after_the_last_column');
  const c = end.output.checks;
  assertEquals([c.passed, c.proven, c.blocks, c.met, c.faults, c.gates, c.open], [true, true, { planned: 2, passed: 2 }, '24 of 24 checks passed', { tried: 16, noticed: 16 }, 11857, []]);
  assertStringIncludes(end.output.summary, 'It was not built or measured.');
  const text: string = end.asset.version.text;
  for (const x of ['| R5 |', 'Proven and tested', 'Built and measured | Not done', 'Not ready for manufacture', '16 of 16 noticed', 'module systolic', 'SHA-256']) assertStringIncludes(text, x);
  assertEquals(end.asset.version.meta.poster_path, 'u1/electronics/00000000-0000-4000-8000-000000000001/plot.png');
  assert(w.pictures.length > 0);
  // The last job holds both blocks with their tests, so the first one is tested again inside the finished design.
  assertEquals(Object.keys(w.jobs.at(-1)!).filter((f) => f.endsWith('.sv')).sort(), ['fv_mac_pe.sv', 'fv_systolic.sv', 'mac_pe.sv', 'systolic.sv', 'tb_mac_pe.sv', 'tb_systolic.sv']);
});

Deno.test('a circuit that misses a requirement is corrected, and the user\'s figures stay', async () => {
  const w = world(FILTER_TURNS, played(RECORDED.filter));
  const { end } = await runEngine(electronicsDesign, w.ctx, { kind: 'circuit', brief: FILTER_BRIEF });
  assertEquals([end.kind, end.output.checks.passed, end.output.checks.met], ['done', true, '2 of 2 requirements met']);
  assertStringIncludes(w.asked[1].user, 'is not met');
  // A model that passes by asking for less is sent back.
  const easy = structuredClone(FILTER_TURNS[1]); easy[1].needs[0].min = 100;
  const again = world([FILTER_TURNS[0], easy, FILTER_TURNS[1]], played(RECORDED.filter));
  assertEquals((await runEngine(electronicsDesign, again.ctx, { kind: 'circuit', brief: FILTER_BRIEF })).end.output.checks.passed, true);
  assertEquals([again.asked.length, again.jobs.length], [3, 2]);
});

Deno.test('a design that never works is delivered as not finished', async () => {
  const w = world(Array(8).fill(FILTER_TURNS[0]), () => RECORDED.filter[0]);
  const { end } = await runEngine(electronicsDesign, w.ctx, { kind: 'circuit', brief: FILTER_BRIEF });
  assertEquals([end.kind, end.output.checks.passed], ['done', false]);
  assertStringIncludes(end.output.summary, 'Not finished');
  assertFalse(/every requirement is met/i.test(end.asset.version.text));
});

Deno.test('without the tools ARO says so and claims nothing', async () => {
  const none = world(FILTER_TURNS, () => ({ 'aro-result.json': JSON.stringify({ tools: { ngspice: null }, simulation: { values: {} } }) }));
  const { end } = await runEngine(electronicsDesign, none.ctx, { kind: 'circuit', brief: FILTER_BRIEF });
  assertEquals(end.kind, 'fail');
  assertStringIncludes(end.message, "electronics tools aren't set up");
  assertEquals((await electronicsDesign.step({ id: 'x', userId: 'u1', input: { brief: FILTER_BRIEF }, step: 'design', stepState: {}, attempt: 1, maxAttempts: 4 }, { ...none.ctx, sandbox: undefined })).kind, 'fail');
});

Deno.test('only results of the tools make a verdict', () => {
  const good = result(RECORDED.chip[3]), first = result(RECORDED.chip[1]);
  assertEquals(judge(systolic, good, plan), { passed: true, problems: [], weak: [] });
  assertEquals(judge(mac, first, plan).passed, true);
  const says = (change: (r: EdaResult) => void) => { const r = structuredClone(good); change(r); const v = judge(systolic, r, plan); return [v.passed, [...v.problems, ...v.weak].join('\n')] as [boolean, string]; };
  const failing: [string, (r: EdaResult) => void, RegExp][] = [
    ['a proof under impossible assumptions', (r) => { r.proof!.idle = true; }, /nothing was really proven/],
    ['a proof that was stopped is no evidence for R5', (r) => { r.proof!.status = 'unknown'; }, /R5/],
    ['a cut-off number', (r) => { r.lint!.warnings = ['WIDTHTRUNC']; }, /WIDTHTRUNC/],
    ['a latch', (r) => { r.synthesis!.latches = 1; }, /1 unwanted latch/],
    ['another result in the second simulator', (r) => { r.second_simulation!.passed = false; }, /Verilator gives another result/],
    ['another result after synthesis', (r) => { r.gates_simulation!.passed = false; }, /After synthesis/],
    ['too slow for what the user asked', (r) => { r.chip!.mhz = 80; }, /too slow/],
    ['a broken inner block', (r) => { r.blocks!.mac_pe.passed = false; }, /mac_pe no longer passes/],
    ['no simulation at all', (r) => { delete r.simulation; }, /./],
  ];
  for (const [name, change, words] of failing) { const [passed, text] = says(change); assertFalse(passed, name); assert(words.test(text), `${name}: ${text}`); }
  // A weak spot is told, but it isn't a fault.
  const [passed, text] = says((r) => { r.faults = { ...r.faults!, noticed: 5, missed: ['systolic.sv:40'] }; });
  assert(passed && text.includes('not sharp enough'), text);

  const circuit = (change: (r: EdaResult) => void) => { const r = result(RECORDED.filter[1]); change(r); return judge(filter, r); };
  assertEquals(circuit(() => {}), { passed: true, problems: [], weak: [] });
  assertFalse(circuit((r) => { r.simulation!.values!.fc = null as any; }).passed, 'no value is not a pass');
  assertFalse(circuit((r) => { r.stress![0].percent = 130; }).passed, 'an overloaded part');
  assertEquals(circuit((r) => { r.stress![0].percent = 90; }).weak.length, 1);
});

Deno.test('designs that would fool the checks are refused', () => {
  const change = (key: string, edit: (s: string) => string) => {
    const t = structuredClone(CHIP_TURNS[2]); t[1][key] = edit(t[1][key]);
    const r = read(t, 'mac_pe'); return 'problems' in r ? r.problems.join('\n') : '';
  };
  const cases: [string, (s: string) => string, RegExp][] = [
    ['code', (s) => s.replace('valid_in,', 'valid_in, input logic extra,'), /port/i],
    ['code', (s) => s.replace('endmodule', '  /* verilator lint_off WIDTH */\nendmodule'), /lint_off/],
    ['code', (s) => s.replace('endmodule', '  initial $readmemh("/etc/passwd", acc);\nendmodule'), /readmemh/],
    ['test_bench', (s) => s.replace('endmodule', '  initial $system("id");\nendmodule'), /system/],
    ['test_bench', (s) => s.replace('endmodule', '  initial force dut.acc = 0;\nendmodule'), /force/],
    ['rules', (s) => s.replace('endmodule', '  assert property (@(posedge clk) 1);\nendmodule'), /not supported/],
    ['rules', (s) => s.replace(/R1_adds_the_exact_product|\b(R\d_\w+)\s*:\s*assert/, 'assert'), /rule_list|label/],
  ];
  for (const [key, edit, words] of cases) assert(words.test(change(key, edit)), `${words}: ${change(key, edit)}`);
  const net = (edit: (a: any) => void) => { const a = structuredClone(FILTER_TURNS[1][1]); edit(a); const r = readCircuit(a, FILTER_BRIEF); return 'problems' in r ? r.problems.join('\n') : ''; };
  assertEquals(net(() => {}), '');
  assert(/can't be used/.test(net((a) => { a.netlist += '\n.include /etc/passwd'; })));
  assert(/can't be used/.test(net((a) => { a.netlist += '\n.control\nshell id\n.endc'; })));
  assert(/not in parts: C1/.test(net((a) => { a.parts.pop(); })));
  assert(/needs its limit in parts: volts/.test(net((a) => { delete a.parts[1].volts; })));
  assert(/Nobody sells these values: C1 \(nearest: 160 nF\)/.test(net((a) => { a.netlist = a.netlist.replace('160n', '159n'); })));
});

Deno.test('values that shops sell', () => {
  for (const line of ['R1 a b 10k', 'R2 a b 4.99k', 'R3 a b 100', 'C1 a b 100n', 'C2 a b 4.7uF', 'R4 a b 1meg', 'R5 a b {rx}', 'L1 a b 25u', 'R6 a b 0.1', 'C3 a b 22p IC=0', 'V1 a 0 3.31']) assertEquals(buyable(line), null, line);
  assertEquals([buyable('R1 a b 10.3k'), buyable('C1 a b 159n'), buyable('R9 a b 1.03meg')], ['10 kΩ', '160 nF', '1 MΩ']);
  assertEquals([amount(0.0033, 'A'), amount(998.6, 'Hz'), amount(1.6e-7, 'F')], ['3.3 mA', '998.6 Hz', '160 nF']);
});

Deno.test({ name: 'through the job runner: the report is saved, shows its picture, and takes it along when it is deleted', ...pg, fn: async () => {
  const db = await testDb();
  const created = await db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: 'Filter', jobs: [{ engine: 'electronics.design', title: 'Filter', input: { brief: FILTER_BRIEF, kind: 'circuit' } }] }, p_approve: true });
  assert(created.plan, JSON.stringify(created));
  const w = world(FILTER_TURNS, played(RECORDED.filter));
  const deps = { db, engines: LIVE_ENGINES, deadline: Date.now() + 120_000, context: (_: unknown, timeLeft: () => number) => ({ ...w.ctx, timeLeft }) };
  let job: any;
  for (let i = 0; i < 8 && !['completed', 'failed'].includes(job?.state); i++) {
    await runJob(deps as any);
    job = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: created.plan.jobs[0].id });
  }
  assertEquals(job.state, 'completed', JSON.stringify(job));
  const [asset] = await db.sql<any>("select id, kind, title from aro_assets where user_id = 'u1'");
  assertEquals([asset.kind, asset.title], ['text', '1 kHz low-pass filter']);
  const picture = `u1/electronics/${job.id}/plot.png`;
  assertEquals(await db.rpc('aro_asset_posters', { p_user: 'u1', p_ids: [asset.id] }), { [asset.id]: picture });
  assertEquals(await db.rpc('aro_asset_posters', { p_user: 'u2', p_ids: [asset.id] }), {});
  // A path that points somewhere else is never signed or removed.
  for (const bad of ['u2/electronics/00000000-0000-4000-8000-000000000001/plot.png', 'u1/electronics/../../u2/plot.png', 'u1/electronics/x/plot.png']) {
    assertEquals((await db.sql<any>('select aro_electronics_picture($1, $2::jsonb) as p', ['u1', JSON.stringify({ poster_path: bad })]))[0].p, null, bad);
  }
  assertEquals(await db.rpc('aro_asset_delete', { p_user: 'u1', p_id: asset.id }), { deleted: true, files: [{ bucket: 'aro-assets', path: picture }] });
} });

Deno.test({ name: 'chat: electronics knowledge comes with an electronics question and goes with the next subject', ...pg, fn: async () => {
  const db = await testDb();
  const env: Record<string, string> = { ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/aro/openai/v1', ARO_MODEL_API_KEY: 'rp-aro-secret', ADMIN_UIDS: 'u1' };
  const chat = async (texts: string[]) => {
    const calls: string[] = [];
    const fetchImpl = ((_: string | URL | Request, init?: RequestInit) => {
      calls.push(typeof init?.body === 'string' ? init.body : '');
      return Promise.resolve(new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Here is my answer.' } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 } })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } }));
    }) as typeof fetch;
    const r = await chatRequest(new Request('http://x/ai-router', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify({
      provider: 'aro', model: 'aro-1.5', messages: texts.flatMap((t, i) => [...(i ? [{ role: 'assistant', content: 'Yes.' }] : []), { role: 'user', content: t }]), studioHints: true,
    }) }), { verify: () => Promise.resolve({ uid: 'u1' }), db, env: (n) => env[n], fetchImpl });
    return { frames: await r.text(), prompt: calls.join('\n') };
  };
  const question = 'What does the gate resistor of a MOSFET do?';
  const a = await chat([question]);
  assertStringIncludes(a.prompt, 'This message is about electronics.');
  assertStringIncludes(a.prompt, 'Nothing was simulated, measured or synthesised for this answer');
  assertStringIncludes(a.prompt, 'ARO can also design and test in the background');
  // The subject changes, and comes back.
  assertFalse((await chat([question, 'How do I cook jollof rice?'])).prompt.includes('This message is about electronics.'));
  assertStringIncludes((await chat([question, 'How do I cook jollof rice?', 'Back to the MOSFET: which gate voltage is enough?'])).prompt, 'This message is about electronics.');
  // A design request starts the job without asking a model.
  const d = await chat([FILTER_BRIEF]);
  assertEquals(d.prompt, '');
  assertStringIncludes(d.frames, 'real circuit simulator');
  // Switched off: the chat answers and promises no simulation.
  await db.sql("update aro_engines set status = 'off' where id = 'electronics.design'");
  const off = await chat([FILTER_BRIEF]);
  assertStringIncludes(off.prompt, "ARO can't run a circuit or chip simulator here");
} });

Deno.test('with a picture, "simulate this circuit" says enough; work on the picture stays with ARO Image', () => {
  for (const [t, want] of [
    ['Simulate this circuit', 'circuit'], ['Make this circuit better', 'circuit'], ['Turn this drawing into a tested circuit', 'circuit'], ['Improve this amplifier', 'circuit'], ['Rebuild this schematic for 12 V', 'circuit'],
    ['Build a chip from this block diagram', 'logic'], ['Turn this state machine into Verilog', 'logic'],
    ['Redraw this circuit', null], ['Remove the background of this circuit photo', null], ['What is wrong with this circuit?', null], ['Fix my broken circuit board', null], ['Make this for me', null],
    ['Test this diagram', null], ['Make a video about this circuit', null], ['Make this circuit board look realistic', null], ['Make this Formula 1 race circuit bigger', null], ['Design a poster with these chips', null], ['Make a website for this circuit shop', null],
  ] as const) assertEquals(designFromPicture(t), want, t);
});
