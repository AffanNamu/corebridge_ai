// The parts library, the makers' data sheets and the limits read from them (docs/PARTS_LIBRARY.md), and that every part of ARO
// uses them. The rows are real; the data sheets are small PDFs made here, laid out like the makers' own.
// deno-lint-ignore-file no-explicit-any

import { assert, assertEquals, assertFalse, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';
import { PDFDocument, StandardFonts } from 'npm:pdf-lib@1.17.1';
import { handleRequest as chatRequest } from '../ai-router/handler.ts';
import { handleRequest as codeRequest } from '../aro-agent/handler.ts';
import { handleRequest as studioRequest } from '../aro-studio/handler.ts';
import { handleRequest as knowledgeRequest } from '../aro-knowledge/handler.ts';
import { electronicsDesign } from '../aro-jobs/electronics_engine.ts';
import { findParts, partNames, partText, searchParts } from '../_shared/parts/find.ts';
import { lookUpPart, partHelp, partsInMessage, partsNote, quoteNote, sheetLinks, wantsParts } from '../_shared/parts/help.ts';
import { agrees, checkParts, limitSource, ratingOf, withRealLimits } from '../_shared/parts/ratings.ts';
import { clearSheets, passagesFor, presentAddress, readSheet, type Sheet, SheetError, wrongQuotes } from '../_shared/parts/sheet.ts';
import { base, events, fakeRepo, githubFetch, request, scriptedModel, verify } from './agent_harness.ts';
import { world } from './electronics_world.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const ROWS: any[] = JSON.parse(Deno.readTextFileSync(new URL('./fixtures/parts.json', import.meta.url))).parts;

let shared: Promise<TestDb> | undefined;
const library = () => shared ??= (async () => {
  const db = await testDb();
  for (const [i, p] of ROWS.entries()) {
    await db.sql('insert into aro_part_pins (id, pins) values ($1, $2::jsonb)', [i + 1, JSON.stringify(p.pins)]);
    await db.sql('insert into aro_parts (id, name, key, stem, lib, about, words, sheet, package, pins_id, pin_count) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$1,$10)',
      [i + 1, p.name, p.key, p.stem, p.lib, p.about, p.words, p.sheet, p.package, p.pins.length]);
  }
  return db;
})();

/** A PDF with one table on each page: every row is a list of cells. */
async function pdf(pages: string[][][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  for (const rows of pages) {
    const page = doc.addPage([700, 800]);
    rows.forEach((cells, r) => cells.forEach((c, i) => c && page.drawText(c, { x: 40 + (i ? 200 + (i - 1) * 90 : 0), y: 750 - r * 18, size: 9, font })));
  }
  return await doc.save();
}
const MOSFET = [
  [['2N7002 N-channel MOSFET'], ['For small loads and level shifting.']],
  [['Absolute Maximum Ratings'], ['Parameter', 'Symbol', '2N7000', '2N7002', 'Unit'], ['Drain-Source Voltage', 'VDSS', '60', '', 'V'], ['Gate-Source Voltage - Continuous', 'VGSS', '±20', '', 'V'],
    ['Maximum Drain Current - Continuous', 'ID', '200', '115', 'mA'], ['Maximum Drain Current - Pulsed', 'IDM', '500', '800', 'mA'], ['Maximum Power Dissipation', 'PD', '400', '200', 'mW']],
];
const SENSOR = [
  [['BME280 combined sensor']],
  [['Absolute maximum ratings'], ['Parameter', 'Condition', 'Min', 'Max', 'Unit'], ['Voltage at any supply pin', 'VDD and VDDIO', '-0.3', '4.25', 'V'], ['Storage temperature', '65% rel. H.', '-45', '+85', '°C']],
  [['I2C address'], ['The 7-bit device address is 111011x. SDO to GND gives address 1110110 (0x76), SDO to VDDIO gives 1110111 (0x77).']],
];
const SHEETS: Record<string, string[][][]> = { '2N7002': MOSFET, BME280: SENSOR };
const addressOf = (name: string) => ROWS.find((p) => p.name === name).sheet as string;
/** The makers' sites. Parts without a sheet here refuse, as some makers do. */
function makers(more: (url: string, init?: RequestInit) => Promise<Response> | Response = () => new Response('no', { status: 403 })) {
  const opened: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const name = Object.keys(SHEETS).find((n) => presentAddress(addressOf(n)) === url || addressOf(n) === url);
    if (!name) return await more(url, init);
    opened.push(name);
    return new Response(await pdf(SHEETS[name]) as any, { headers: { 'content-type': 'application/pdf' } });
  }) as typeof fetch;
  return { fetchImpl, opened };
}
const paper = (...pages: string[]): Sheet => ({ url: 'https://maker.example/x.pdf', pages: pages.length, text: new Map(pages.map((t, i) => [i + 1, t])) } as Sheet);

// -------------------------------------------------------------------------------------------------------------- the library

Deno.test('part numbers are found in a message; quantities, plugs and standards are none', () => {
  assertEquals(partNames('Can I power my BME280 with 5V? I have 2 resistors of 10k and a 100nF cap on USB-C'), ['BME280']);
  assertEquals(partNames('STM32F103C8T6 and LM317 at 3.3V/500mA over RS-485'), ['STM32F103C8T6', 'LM317']);
  assertEquals(partNames('2N7000/2N7002, 1N4148 or MCP3008-I/P with 3V3, 4k7 and 5V/2A'), ['2N7000', '2N7002', '1N4148', 'MCP3008-I/P']);
  for (const t of ['my iPhone 15 has 128GB', 'mp4 at 1080p60 in 2026', 'What can I cook with 2 eggs?', 'see https://x.com/abc123/def4567']) assertEquals(partNames(t), [], t);
});

Deno.test({ name: 'a part is found under its own name and its ordering code, and never as another part', ...pg, fn: async () => {
  const db = await library();
  const of = async (n: string) => { const [f] = await findParts(db, [n], 4); return [f.match, ...f.parts.map((p) => p.name)]; };
  assertEquals(await of('bme280'), ['exact', 'BME280']);
  assertEquals(await of('LM358N'), ['order', 'LM358']);
  assertEquals(await of('SN74HC595N'), ['order', '74HC595']);
  assertEquals(await of('STM32F103C8T6'), ['order', 'STM32F103C8Tx']);
  assertEquals((await of('LM317')).slice(1).sort(), ['LM317_SOT-223', 'LM317_TO-220']);
  assertEquals(await of('A4988'), ['mention', 'Pololu_Breakout_A4988']);
  assertFalse((await of('LM35')).includes('LM358'), 'a temperature sensor is no amplifier');
  assertEquals(await of('XQ9999'), ['none']);
} });

Deno.test({ name: 'a search finds parts by what they do', ...pg, fn: async () => {
  const db = await library();
  assertEquals((await searchParts(db, '3.3 V LDO 500 mA SOT-223')).parts[0].name, 'LP38693MP-3.3');
  assertEquals((await searchParts(db, 'pressure and humidity sensor')).parts[0].name, 'BME280');
  assertEquals((await searchParts(db, 'zebra unicorn')).parts, []);
} });

Deno.test({ name: 'the library is for the server only', ...pg, fn: async () => {
  const db = await library();
  for (const role of ['anon', 'authenticated']) {
    await db.pg.exec(`set role ${role}`);
    try {
      await assertRejects(() => db.sql('select * from aro_parts'), Error, 'permission denied');
      await assertRejects(() => db.sql("select aro_parts_find(array['BME280'], 1)"), Error, 'permission denied');
    } finally { await db.pg.exec('reset role'); }
  }
} });

Deno.test({ name: 'a small part is shown with all pins; of a large one the pins that were asked for', ...pg, fn: async () => {
  const db = await library();
  const [small] = await findParts(db, ['LM358'], 1), [large] = await findParts(db, ['STM32F103C8T6'], 1);
  for (const pin of small.parts[0].pins!) assertStringIncludes(partText(small.parts[0]), pin[0]);
  assertStringIncludes(partText(large.parts[0], 'which pin is I2C1 SCL?'), 'I2C1_SCL');
} });

// ----------------------------------------------------------------------------------------------------------- the data sheets

Deno.test({ name: 'a data sheet is read with its tables and pages, and only once', ...pg, fn: async () => {
  clearSheets();
  const m = makers(), sheet = await readSheet(addressOf('BME280'), 'maximum supply voltage', { fetchImpl: m.fetchImpl });
  assertEquals(sheet.pages, 3);
  assertStringIncludes(sheet.text.get(2)!, 'Voltage at any supply pin | VDD and VDDIO | -0.3 | 4.25 | V');
  assertEquals(passagesFor(sheet, 'which i2c address does it have?')[0].page, 3);
  assert(passagesFor(sheet, 'can it take 5V? what is the maximum voltage').some((p) => p.page === 2 && p.text.includes('4.25')));
  await readSheet(addressOf('BME280'), 'maximum supply voltage', { fetchImpl: m.fetchImpl });
  assertEquals(m.opened, ['BME280']);
} });

Deno.test('a site that refuses is respected and said; a web page is not taken for a data sheet', async () => {
  clearSheets();
  await assertRejects(() => readSheet('https://www.nxp.com/a.pdf', 'x', { fetchImpl: (() => Promise.resolve(new Response('no', { status: 403 }))) as any }), SheetError, 'nxp.com');
  await assertRejects(() => readSheet('https://www.nxp.com/b.pdf', 'x', { fetchImpl: (() => Promise.resolve(new Response('<html>hello</html>', { headers: { 'content-type': 'text/html' } }))) as any }), SheetError);
  await assertRejects(() => readSheet('http://169.254.169.254/latest', 'x', { fetchImpl: (() => { throw new Error('must not be asked'); }) as any }));
});

Deno.test('a figure that is not on the page it is quoted from is noticed', () => {
  const sheets = [{ name: 'LM317', sheet: paper('Input-to-output differential voltage | 40 | V', 'Output current | 1.5 | A') }];
  assertEquals(wrongQuotes('It bears 40 V [LM317 p. 1] and gives 1.5 A [LM317 p. 2].', sheets), []);
  const wrong = wrongQuotes('It bears 60 V [LM317 p. 1].', sheets);
  assertEquals(wrong.map((w) => [w.name, w.page]), [['LM317', 1]]);
  assertStringIncludes(quoteNote(wrong), "I couldn't find 60 V (LM317, page 1)");
  assertEquals(quoteNote([]), '');
});

// --------------------------------------------------------------------------------------------------------------- the limits

Deno.test('limits are read from the ways makers lay out their tables, and never guessed', () => {
  const r = (page: string, name: string, kind: any, limit: any) => ratingOf(paper(page), name, kind, limit)?.value;
  const columns = 'MAXIMUM RATINGS (TA = 25 °C unless otherwise noted)\nPARAMETER | SYMBOL | 1N5817 | 1N5818 | 1N5819 | UNIT\nMaximum repetitive peak reverse voltage | VRRM | 20 | 30 | 40 | V\nMaximum RMS voltage | VRMS | 14 | 21 | 28 | V\n' +
    'Maximum average forward rectified current\nIF(AV) | 1.0 | A\nat 0.375" (9.5 mm) lead length at TL = 90 °C\nPeak forward surge current | IFSM | 25 | A';
  assertEquals([r(columns, '1N5817', 'D', 'volts'), r(columns, '1N5819', 'D', 'volts'), r(columns, '1N5819', 'D', 'amps')], [20, 40, 1]);
  assertEquals(r(columns, '1N4007', 'D', 'volts'), undefined, 'a part the table does not name');
  const rows = 'ABSOLUTE MAXIMUM RATINGS\nParameter | Symbol | Value | Unit\nCollector-Base Voltage | VCBO | V\nBC546 | 80\nBC547 / BC550 | 50\nBC548 / BC549 | 30\nCollector-Emitter Voltage | VCEO | V\nBC546 | 65\nBC547 / BC550 | 45\nBC548 / BC549 | 30\n' +
    'Emitter-Base Voltage | VEBO | 6 | V\nCollector Current (DC) | IC | 100 | mA\nPeak Collector Current | ICM | 200 | mA';
  assertEquals([r(rows, 'BC547', 'Q', 'volts'), r(rows, 'BC548B', 'Q', 'volts'), r(rows, 'BC547', 'Q', 'amps')], [45, 30, 0.1]);
  const conditions = 'Absolute Maximum Ratings TA=25°C unless otherwise noted\nParameter | Symbol | Maximum | Units\nDrain-Source Voltage | VDS | -30 | V\nGate-Source Voltage | VGS | ±12 | V\nContinuous Drain | TA=25°C | -4\nID\n' +
    'Current | TA=70°C | -3.2 | A\nPulsed Drain Current | IDM | -27';
  assertEquals([r(conditions, 'AO3401A', 'M', 'volts'), r(conditions, 'AO3401A', 'M', 'amps'), r(conditions, 'AO3401A', 'M', 'gate_volts')], [30, 4, 12]);
  // "VGS=10 V" in the row of the current is a condition, not the limit of the gate.
  const gate = 'Maximum ratings\nParameter | Symbol | Conditions | Value | Unit\nContinuous drain current | ID | VGS=10 V, TC=25 °C | 45 | A\nGate source voltage | VGS | ±20 | V';
  assertEquals([r(gate, 'IPP060N06N', 'M', 'gate_volts'), r(gate, 'IPP060N06N', 'M', 'volts')], [20, undefined]);
  // The library's own words are the second lock.
  assertEquals([agrees(45, '0.8A Ic, 45V Vce, NPN Transistor', 'volts'), agrees(25, '0.8A Ic, 45V Vce, NPN Transistor', 'volts'), agrees(5, 'Something', 'amps')], [true, false, true]);
});

const design: any = { kind: 'circuit', parts: [
  { ref: 'M1', what: '2N7002, N-channel MOSFET', volts: 100, amps: 0.3, gate_volts: 12 }, { ref: 'Q1', what: 'BC547 NPN', volts: 45, amps: 0.1 }, { ref: 'D1', what: 'Schottky diode', volts: 40, amps: 1 },
  { ref: 'R1', what: 'Metal film resistor', watts: 0.25 }, { ref: 'M9', what: '2N7002 of the board it drives', volts: 60, amps: 1, outside: true },
] };
Deno.test({ name: "a design is measured against the maker's limits, and the report says where each limit is from", ...pg, fn: async () => {
  clearSheets();
  const db = await library(), m = makers();
  const checked = await checkParts(db, design, [], { fetchImpl: m.fetchImpl });
  assertEquals(checked.map((c) => [c.ref, c.limits.volts?.value, c.limits.amps?.value, c.limits.gate_volts?.value]), [['M1', 60, 0.115, 20], ['Q1', undefined, undefined, undefined]]);
  const real = withRealLimits(design, checked);
  assertEquals([real.parts[0].volts, real.parts[0].amps, real.parts[0].gate_volts], [60, 0.115, 12], 'a lower limit of the designer stays');
  assertStringIncludes(limitSource(real.parts[0], checked), 'page 2: 60 V, 0.115 A, 20 V at the gate');
  assertStringIncludes(limitSource(design.parts[1], checked), 'not compared:');
  assertEquals([limitSource(design.parts[2], checked), limitSource(design.parts[3], checked)], ['typical, not compared with a data sheet', 'chosen for the design']);
  await checkParts(db, design, checked, { fetchImpl: () => { throw new Error('known parts are not looked up again'); } });
} });

const SWITCH = {
  title: 'Relay driver', summary: 'A MOSFET switches the relay.', netlist: 'V1 vcc 0 12\nV2 in 0 PULSE(0 5 0 1u 1u 5m 10m)\nM1 out g 0 0 NM\nR1 in g 100\nR2 vcc out 1k\n.model NM NMOS(VTO=1.6 KP=0.2)',
  analyses: [{ title: 'Switching', command: 'tran 5u 20m', measures: [{ name: 'vlow', what: 'min v(out)' }], plot: ['v(out)'] }],
  needs: [{ measure: 'vlow', text: 'The output is pulled low', max: 0.5, unit: 'V', source: 'aro' }],
  parts: [{ ref: 'M1', what: '2N7002, N-channel MOSFET', volts: 100, amps: 0.3, gate_volts: 20 }, { ref: 'R1', what: 'Resistor', watts: 0.25 }, { ref: 'R2', what: 'Relay coil', watts: 1, outside: true }], assumptions: [],
};
Deno.test({ name: 'the design engine gives the model the real part, tests against its limits, and reports them', ...pg, fn: async () => {
  clearSheets();
  const db = await library();
  const w = world([['submit_circuit', SWITCH]], () => ({}) as any), m = makers((url, init) => w.ctx.fetchImpl(url, init));
  const step = await electronicsDesign.step({ id: '00000000-0000-4000-8000-000000000001', userId: 'u1', step: 'design', stepState: {}, input: { kind: 'circuit', brief: 'Design and simulate a relay driver with a 2N7002 from 5 V logic, 12 V supply.' }, sources: [], attempt: 1, maxAttempts: 4 } as any,
    { ...w.ctx, db, fetchImpl: m.fetchImpl }) as any;
  assertStringIncludes(w.asked[0].user, "from ARO's parts library and the makers' data sheets");
  assertStringIncludes(w.asked[0].user, '[2N7002 p. 2]');
  assertEquals(step.step, 'check');
  assertEquals([step.stepState.design.parts[0].volts, step.stepState.design.parts[0].amps], [60, 0.115]);
  assertEquals(step.stepState.checked[0].limits.amps, { value: 0.115, page: 2 });
  assertEquals(m.opened, ['2N7002']);
} });

// ------------------------------------------------------------------------------------------------------ everywhere in ARO

Deno.test({ name: 'the tool: a part, its data sheet, a search, and honest answers when something is missing', ...pg, fn: async () => {
  clearSheets();
  const db = await library(), { fetchImpl } = makers();
  const sensor = await lookUpPart(db, { part: 'BME280', question: 'maximum supply voltage' }, { fetchImpl });
  for (const x of ['4.25', '[BME280 p. 2]', 'SDO']) assertStringIncludes(sensor, x);
  assertStringIncludes(await lookUpPart(db, { part: 'LM358', question: 'maximum supply voltage' }, { fetchImpl }), "couldn't be read");
  assertStringIncludes(await lookUpPart(db, { part: 'XQ9999' }, { fetchImpl }), "is not in ARO's parts library");
  assertStringIncludes(await lookUpPart(db, { search: 'pressure sensor' }), 'BME280');
  assertStringIncludes(await lookUpPart(null, { part: 'BME280' }), 'not available');
} });

Deno.test({ name: 'a message: follow-ups keep the part, other subjects start nothing', ...pg, fn: async () => {
  clearSheets();
  const db = await library(), deps = { fetchImpl: makers().fetchImpl };
  assertEquals((await partsInMessage(db, 'and what is its max supply voltage?', ['How do I wire a BME280?'], true, deps))?.sheets.map((s) => s.name), ['BME280']);
  assertEquals(await partsInMessage(db, 'What can I cook with yam?', ['How do I wire a BME280?'], false, deps), null);
  assertEquals(await partsInMessage(db, 'My order XQ9999 is late', [], false, deps), null);
  const pins = await partsInMessage(db, 'What is the pinout of the BME280?', [], true, { fetchImpl: () => { throw new Error('pins need no data sheet'); } });
  assertStringIncludes(partsNote(pins!), 'BME280');
  const h = await partHelp(db, ['BME280'], 'maximum supply voltage', deps);
  assertStringIncludes(sheetLinks(h, 'At most 4.25 V [BME280 p. 2].'), `[BME280](${h.sheets[0].url})`);
  assertEquals(sheetLinks(h, 'No idea.'), '');
} });

const aro: Record<string, string> = { ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/aro/openai/v1', ARO_MODEL_API_KEY: 'k', ADMIN_UIDS: 'u1' };
Deno.test({ name: 'chat: the model gets the part and the sheet; the answer gets the link and a warning for a figure that is not there', ...pg, fn: async () => {
  clearSheets();
  const db = await library();
  const ask = async (text: string, answer: string) => {
    const calls: any[] = [];
    const m = makers((_, init) => {
      if (typeof init?.body === 'string') calls.push(JSON.parse(init.body));
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    });
    const r = await chatRequest(new Request('http://x/ai-router', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' },
      body: JSON.stringify({ provider: 'aro', model: 'aro-1.5', messages: [{ role: 'user', content: text }] }) }), { verify, db, env: (n) => aro[n], fetchImpl: m.fetchImpl });
    const out = await r.text();
    if (!calls.length) throw new Error(`no model was asked: ${out.slice(0, 600)}`);
    const last = calls.findLast((c) => c.stream) ?? calls.at(-1);
    return { out, system: last.messages.filter((x: any) => x.role === 'system').map((x: any) => x.content).join('\n') };
  };
  const good = await ask('Can I run a BME280 on 5 V? What is its maximum supply voltage?', 'No. At most 4.25 V [BME280 p. 2].');
  for (const x of ['Parts named in this message', '4.25', '[BME280 p. 2]', 'This message is about electronics']) assertStringIncludes(good.system, x);
  assertStringIncludes(good.out, 'Data sheet: [BME280]');
  assertStringIncludes(good.out, 'Read the data sheet of BME280');
  assertFalse(good.out.includes('Check before you use'));
  const bad = await ask('Can I run a BME280 on 5 V? What is its maximum supply voltage?', 'Yes, up to 6 V [BME280 p. 2].');
  assertStringIncludes(bad.out, 'Check before you use this figure');
  assertFalse((await ask('What can I cook with yam and 2 eggs?', 'Fry it.')).system.includes('parts library'));
} });

Deno.test({ name: 'ARO Code and the Workspace get the tool for hardware work, and only then', ...pg, fn: async () => {
  clearSheets();
  assert(wantsParts('Write ESP32 firmware that reads a BME280 over I2C'));
  assertFalse(wantsParts('Build a landing page for my bakery'));
  const db = await library();
  const code = async (message: string) => {
    const model = scriptedModel([{ text: 'Looking it up.', calls: [{ name: 'look_up_part', args: { part: 'BME280', question: 'i2c address' } }] }, { text: 'It is 0x76.' }, { text: 'Done.' }, { text: 'Done.' }]);
    const repo = githubFetch(fakeRepo({ 'README.md': '# x\n' }), model.handler), m = makers((u, i) => repo(u, i));
    const out = await events(await codeRequest(request({ ...base, message }), { verify, db, fetchImpl: m.fetchImpl, env: () => undefined } as any));
    return { all: JSON.stringify(model.seen), out: JSON.stringify(out) };
  };
  const firmware = await code('Write ESP32 firmware that reads a BME280 over I2C');
  assertStringIncludes(firmware.all, '"look_up_part"');
  assertStringIncludes(firmware.all, '0x76');
  const page = scriptedModel([{ text: 'Which colours?' }]);
  await events(await codeRequest(request({ ...base, message: 'Build a landing page for my bakery' }), { verify, db, fetchImpl: githubFetch(fakeRepo({ 'README.md': '# x\n' }), page.handler), env: () => undefined } as any));
  assertFalse(JSON.stringify((page.seen[0] as any).tools ?? page.seen[0]).includes('look_up_part'));

  const studio = scriptedModel([{ text: 'Looking.', calls: [{ name: 'look_up_part', args: { part: 'BME280', question: 'i2c address' } }] }, { text: 'It is 0x76.' }]);
  const m = makers((u, i) => githubFetch(fakeRepo({ 'README.md': '# x\n' }), studio.handler)(u, i));
  const r = await studioRequest(new Request('http://x/aro-studio', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' },
    body: JSON.stringify({ provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', message: 'How do I wire a BME280 to my Arduino?' }) }), { verify, db, fetchImpl: m.fetchImpl, env: () => undefined } as any);
  await r.text();
  assertStringIncludes(JSON.stringify(studio.seen), '0x76');
} });

Deno.test({ name: 'the look-up in Electronics Studio: by number, by what it does, one part with its pins, signed in only', ...pg, fn: async () => {
  const db = await library();
  const call = async (body: unknown, who: any = verify) => {
    const r = await knowledgeRequest(new Request('http://x/aro-knowledge', { method: 'POST', body: JSON.stringify(body) }), { verify: who, db, env: () => undefined });
    return { status: r.status, ...await r.json() };
  };
  const one = await call({ action: 'parts_find', query: 'LM358N' });
  assertEquals([one.match, one.parts.map((p: any) => p.name), one.parts[0].pins], ['order', ['LM358'], undefined]);
  const found = await call({ action: 'parts_find', query: '3.3 V LDO 500 mA SOT-223' });
  assertEquals([found.match, found.whole, found.parts[0].name], ['search', true, 'LP38693MP-3.3']);
  assertEquals((await call({ action: 'parts_find', query: 'zebra unicorn' })).parts, []);
  const { part } = await call({ action: 'part_get', id: one.parts[0].id });
  assertEquals([part.name, part.pins.length], ['LM358', 8]);
  assert(part.sheet.startsWith('http'));
  assertEquals([(await call({ action: 'part_get', id: 999999 })).status, (await call({ action: 'part_get', id: '1' })).status, (await call({ action: 'parts_find', query: ' ' })).status], [404, 400, 400]);
  assertEquals((await call({ action: 'parts_find', query: 'LM358' }, () => Promise.resolve(null))).status, 401);
} });
