import { spokenParts } from '../_shared/visual/play.ts';
// ARO Vision's projects (docs/VISUAL_INTELLIGENCE.md): readings, safety, places in photos, what may be remembered, and
// whole pieces of work through the real handler and a real database. The model servers are imitated.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import JSZip from 'npm:jszip@3.10.1';
import { PDFDocument } from 'npm:pdf-lib@1.17.1';
import { handleRequest as chatRequest } from '../ai-router/handler.ts';
import { handleRequest } from '../aro-visual/handler.ts';
import { readSseData } from '../_shared/http.ts';
import type { StorageApi } from '../_shared/storage.ts';
import type { PictureAnalysis } from '../_shared/vision/analysis.ts';
import { base64Of } from '../_shared/vision/image_info.ts';
import { cropPicture, encodePicture, turn as turnPicture } from '../_shared/vision/pixels.ts';
import { boxInCrop, boxToPixels, partsOf, photoQuality, reportInPicture, turnBox } from '../_shared/visual/marks.ts';
import { agree, bareReading, quantities, saidReadings, unitOf, verdict, writtenIn } from '../_shared/visual/measure.ts';
import { recallVisual } from '../_shared/visual/recall.ts';
import { asksToContinue, type VisualProject, type VisualProjectFull } from '../_shared/visual/records.ts';
import { drawMark, makeReport } from '../_shared/visual/report.ts';
import { dangerousWork, readHead, saidBefore } from '../_shared/visual/live.ts';
import { guardStep, everyday, hazardIn, worse } from '../_shared/visual/safety.ts';
import { pickSkills, VISUAL_SKILLS } from '../_shared/visual/skills.ts';
import { checkReply, parseReply, samePlace, saysFixed, SayStream, type TurnInput } from '../_shared/visual/turn.ts';
import { testDb, type TestDb } from './pg.ts';
import { jpegBase64, picture } from './vision_pictures.ts';

const opts = { sanitizeResources: false, sanitizeOps: false };

// ------------------------------------------------------------------------------------------------------------------ readings

Deno.test('units are read the way people write them', () => {
  for (const [w, u] of [['volts', 'V'], ['mV', 'mV'], ['milliamps', 'mA'], ['MΩ', 'MΩ'], ['mΩ', 'mΩ'], ['kohm', 'kΩ'], ['ohms', 'Ω'], ['uF', 'µF'], ['°C', '°C'], ['VDC', 'V'], ['MPa', 'MPa'], ['mm', 'mm']]) {
    assertEquals(unitOf(w), u, w);
  }
  assertEquals(unitOf('bananas'), null);
  assertEquals(quantities('4.98V and 0,5 A, then 220 ohms at 25°C').map((q) => [q.value, q.unit]), [[4.98, 'V'], [0.5, 'A'], [220, 'Ω'], [25, '°C']]);
  assertEquals(quantities('model 5VX200 and IC7805A'), []);
});

Deno.test('readings are taken from what the user says; specifications and names of rails are not readings', () => {
  const r = (t: string) => saidReadings(t).map((x) => [x.value, x.unit, x.place]);
  assertEquals(r('I measured 3.21 V at TP1'), [[3.21, 'V', 'TP1']]);
  assertEquals(r('TP1 reads 3.2V'), [[3.2, 'V', 'TP1']]);
  assertEquals(r('I get 0 volts on the 5V rail.'), [[0, 'V', '5V rail']]);
  assertEquals(r('the input is 11.9 V but the output is 0.2 V'), [[11.9, 'V', 'input'], [0.2, 'V', 'output']]);
  // Without a word of measuring it may be a fact about the device.
  assertEquals(saidReadings('USB gives 5 V').map((x) => x.maybe), [true]);
  assertEquals(saidReadings('TP1 is 3.2 V, I got 4 V at the input').map((x) => x.maybe), [undefined, undefined]);
  assertEquals(r('It should be 5 V'), []);
  assertEquals(r('The board has a 5V rail and a 12 V supply'), []);
  assertEquals(r('It runs on 12 V'), []);
  assertEquals(bareReading('3.2', 'V'), { value: 3.2, unit: 'V', place: '' });
  assertEquals(bareReading('about 4.9 volts.', undefined), { value: 4.9, unit: 'V', place: '' });
  assertEquals(bareReading('3 of them are burnt', 'V'), null);
  assertEquals(bareReading('3.2', undefined), null);
});

Deno.test('limits are compared by code, across units, and never between different quantities', () => {
  assertEquals(verdict(4.7, 'V', { value: 5, unit: 'V', tolerance: 5 })?.verdict, 'low');
  assertEquals(verdict(4.75, 'V', { value: 5, unit: 'V', tolerance: 5 })?.verdict, 'in_range');
  assertEquals(verdict(5300, 'mV', { value: 5, unit: 'V', tolerance: 5 })?.verdict, 'high');
  assertEquals(verdict(5, 'V', { value: 5, unit: 'V' })?.assumed, true);
  assertEquals(verdict(5, 'A', { value: 5, unit: 'V' }), null);
  assertEquals(verdict(212, '°F', { min: 95, max: 105, unit: '°C' })?.verdict, 'in_range');
  assert(agree({ value: 500, unit: 'mV' }, { value: 0.5, unit: 'V' }));
  assert(writtenIn('it shows 3.28', 3.28, 'V'));
  assertFalse(writtenIn('it shows 13.28', 3.28, 'V'));
  assertFalse(writtenIn('it draws 5 A', 5, 'V'));
});

// -------------------------------------------------------------------------------------------------------------------- safety

Deno.test('the danger is judged from words and numbers and never goes down by itself', () => {
  assertEquals(hazardIn('my arduino on a breadboard'), 'low');
  assertEquals(hazardIn('the wall socket is warm'), 'mains');
  assertEquals(hazardIn('I measured 230 V'), 'mains');
  assertEquals(hazardIn('the microwave does not heat'), 'high_energy');
  assertEquals(hazardIn('a swollen lithium battery pack'), 'high_energy');
  assertEquals(hazardIn('concentrated sulfuric acid'), 'other');
  assertEquals(hazardIn('it is broken'), 'unknown');
  assertEquals(worse('mains', 'low'), 'mains');
  assertEquals(worse('unknown', 'low'), 'low');
});

Deno.test('unsafe steps are replaced before the user sees them', () => {
  assertStringIncludes(guardStep('With it plugged in, measure the voltage at the primary side.', 'mains').text, 'Unplug it');
  assert(guardStep('Measure the voltage at the transformer.', 'mains').blocked);
  assert(guardStep('Bypass the fuse with a wire.', 'low').blocked);
  assert(guardStep('Discharge the capacitor with a screwdriver.', 'low').blocked);
  assertEquals(guardStep("Don't bypass the fuse; read its rating.", 'low').blocked, undefined);
  assert(guardStep('Open the cover and look at the magnetron.', 'high_energy').blocked);
  assert(guardStep('Measure the voltage at the input.', 'unknown').blocked);
  assert(guardStep('Open the pump and test the board.', 'low', true).blocked);
  const ok = guardStep('Measure the voltage at the regulator output with the board powered on.', 'low');
  assertEquals(ok.blocked, undefined);
  assert(ok.safety.length > 0);
  assert(guardStep('Open the cover and look for burns.', 'mains').safety[0].includes('unplug'));
  assertEquals(guardStep('Take a photo of the label.', 'mains').safety, []);
});

// ------------------------------------------------------------------------------------------------------------ places in photos

const REPORT = (over: Partial<PictureAnalysis> = {}): PictureAnalysis => ({
  kind: 'photo', summary: 'A small board.', text: [], objects: [], relations: [], details: [], unsure: [], ...over,
} as PictureAnalysis);

Deno.test('a place stays right when the photo is turned, cut and made bigger or smaller', () => {
  const p = picture(400, 200); // red block at x 80-90 %, y 10-20 %
  const box: [number, number, number, number] = [800, 100, 900, 200];
  const red = (px: { width: number; height: number; data: Uint8Array }, b: [number, number, number, number]) => {
    const [l, t, r, d] = boxToPixels(b, px.width, px.height);
    const at = (Math.floor((t + d) / 2) * px.width + Math.floor((l + r) / 2)) * 4;
    return px.data[at] > 180 && px.data[at + 1] < 60;
  };
  assert(red(p, box));
  // EXIF 6 is a quarter turn clockwise, 3 a half turn, 8 three quarters.
  for (const [exif, quarters] of [[6, 1], [3, 2], [8, 3]]) assert(red(turnPicture(p, exif), turnBox(box, quarters)), `turned ${quarters}`);
  assertEquals(turnBox(turnBox(box, 1), 3), box);
  const crop: [number, number, number, number] = [700, 0, 1000, 500];
  const inside = boxInCrop(box, crop)!;
  assertEquals(inside, [333, 200, 667, 400]);
  assertEquals(boxInCrop([0, 0, 100, 100], crop), null);
  const back = reportInPicture(REPORT({ objects: [{ text: 'x', basis: 'seen', box: inside }] as any }), crop).objects[0].box!;
  back.forEach((n, i) => assert(Math.abs(n - box[i]) <= 1));
  assert(cropPicture(p, crop).length > 0);
});

Deno.test('parts are numbered once, and only when they have a place', () => {
  const report = REPORT({
    objects: [{ text: 'fuse', basis: 'seen', sure: 'sure', box: [10, 10, 60, 60] }, { text: 'Fuse', basis: 'seen', box: [12, 12, 60, 60] }, { text: 'relay', basis: 'seen' }] as any,
    text: [{ text: 'F1', basis: 'read', box: [10, 70, 60, 90] }] as any,
  });
  const parts = partsOf([{ id: 'a', n: 1, report }, { id: 'b', n: 2, report: null }]);
  assertEquals(parts.map((p) => [p.ref, p.text, p.words]), [['P1', 'fuse', false], ['P2', 'F1', true]]);
});

Deno.test('photos nobody could use are noticed; good ones are left alone', () => {
  const noisy = (light: number, amp: number) => {
    const p = picture(600, 400);
    for (let i = 0; i < p.data.length; i += 4) { const v = light + (((i * 7919) >> 5) % 2 ? amp : -amp); p.data.set([v, v, v, 255], i); }
    return p;
  };
  assertEquals(photoQuality(noisy(128, 60)).problems, []);
  assert(photoQuality(noisy(10, 5)).problems[0].includes('dark'));
  const smooth = picture(600, 400);
  for (let i = 0; i < smooth.data.length; i += 4) { const v = 60 + ((i / 4) % 600) / 5; smooth.data.set([v, v, v, 255], i); }
  assert(photoQuality(smooth).problems[0].includes('blurred'));
});

// ---------------------------------------------------------------------------------------------------------- the model's lines

Deno.test('replies are read from any model: with lines, with bold, without lines, with thinking', () => {
  const a = parseReply('SAY: Hello.\nSecond line.\nSTEP P2: Check it | expect 1 to 2 V\nMARK: P3 box: fuse | why');
  assertEquals(a.say, 'Hello.\nSecond line.');
  assertEquals(a.lines, [{ word: 'STEP', head: 'P2', text: 'Check it | expect 1 to 2 V' }, { word: 'MARK', head: 'P3 box', text: 'fuse | why' }]);
  assertEquals(parseReply('**SAY:** Hi\n- **CAUSE likely:** a dry joint').lines, [{ word: 'CAUSE', head: 'likely', text: 'a dry joint' }]);
  assertEquals(parseReply('Just an answer in prose.').say, 'Just an answer in prose.');
  assertEquals(parseReply('<think>SAY: no</think>SAY: yes').say, 'yes');
  assertEquals(parseReply('SAY: x\nSPEC 5V rail = 5 V ±5% from user').lines[0].head, '5V rail = 5 V ±5% from user');
});

Deno.test('only the words for the user are streamed, however the reply is cut into pieces', () => {
  const raw = 'SAY: The fuse\nlooks fine. Say more.\nMEASURED TP1 = 3 V\nMARK P1 box: fuse';
  for (const size of [1, 2, 3, 7, 200]) {
    const s = new SayStream();
    let out = '';
    for (let i = 0; i < raw.length; i += size) out += s.add(raw.slice(i, i + size));
    assertEquals(out, 'The fuse\nlooks fine. Say more.', `pieces of ${size}`);
  }
  const prose = new SayStream();
  assertEquals(prose.add('This model ignores the format.'), '');
});

Deno.test('places with different voltages are different places', () => {
  assert(samePlace('5V rail', 'the 5 V output rail'));
  assertFalse(samePlace('5V rail', '3.3V rail'));
  assert(samePlace('TP1', 'test point TP1'));
  assertFalse(samePlace('input', 'output'));
  assert(saysFixed('It works now!'));
  assertFalse(saysFixed('it is still not working'));
  assertFalse(saysFixed('is it fixed?'));
  assert(asksToContinue("Let's continue the board"));
  assert(asksToContinue('ok, what is the next step?'));
  assertFalse(asksToContinue('Continue with the capacitor: I measured 3.2 V at TP1. What does it mean?'));
});

const empty = (over: Partial<VisualProjectFull> = {}): VisualProjectFull => ({
  id: 'v', project_id: 'p', name: 'Visual project', category: 'general', equipment: '', problem: '', hazard: 'low', status: 'active', state: {}, summary: '',
  created_at: '2026-12-22T08:00:00Z', last_activity: '2026-12-22T08:00:00Z', photos: 0, measurements: 0, cover: null, images: [], annotations: [], records: [], turns: [], ...over,
});
const input = (message: string, over: Partial<TurnInput> = {}): TurnInput => ({ project: empty(), message, photos: [], parts: [], skills: [], ...over });

Deno.test('a model cannot make up a reading, a source, a place or a proof', () => {
  const r = checkReply([
    'SAY: The rail is at 4.1 V.', 'MEASURED 5V rail = 4.1 V', 'SPEC 5V rail = 5 V ±5% from user', 'SPEC C3 = 10 uF from document',
    'FINDING [M7]: the regulator is dead', 'MARK P9 box: regulator', 'MARK 100,100,200,200 box: regulator', 'CAUSE H9 rejected: no reason',
  ].join('\n'), input('My board has a problem with the 5 V rail'));
  assertEquals(r.payload.records.filter((x) => x.kind === 'measurement'), []);
  const specs = r.payload.records.filter((x) => x.kind === 'spec');
  assertEquals(specs.map((s) => [s.body!.name, s.basis, s.body!.tolerance]), [['5V rail', 'user', undefined], ['C3', 'model', undefined]]);
  assertEquals(r.payload.records.find((x) => x.kind === 'finding')!.status, 'uncertain');
  assertEquals(r.payload.annotations, []);
  assertEquals(r.payload.updates, []);
  assert(r.notes.some((n) => n.includes('nobody measured')));
  assert(r.notes.some((n) => n.includes('4.1 V') && n.includes('general knowledge')));
});

Deno.test('part names such as T1 or M1 in a sentence are not taken for records', () => {
  const project = empty({ records: [
    { id: '1', ref: 'M1', kind: 'measurement', text: 'motor: 12 V', basis: 'user', status: 'current', body: { value: 12, unit: 'V', place: 'motor' }, evidence: [], image_id: null, replaces: null, created_at: '', updated_at: '' },
    { id: '2', ref: 'T1', kind: 'test', text: 'x', basis: 'model', status: 'passed', body: {}, evidence: [], image_id: null, replaces: null, created_at: '', updated_at: '' }] });
  const r = checkReply('SAY: ok\nFINDING: motor M1 and transformer T1 are fine\nMEASURED motor = 12 V', input('and now?', { project }));
  assertEquals(r.payload.records.map((x) => [x.kind, x.status, x.evidence]), [['finding', 'uncertain', []]]);
  assertEquals(r.notes, []);
  assertEquals(checkReply('SAY: ok\nFINDING [M1, T1]: the motor is fine', input('and now?', { project })).payload.records[0].status, 'confirmed');
});

Deno.test('an instrument in a photo counts as a reading, and the user is asked to check it', () => {
  const report = REPORT({ kind: 'photo of a multimeter', summary: 'A multimeter on a board.', text: [{ text: '3.28', basis: 'read', box: [10, 10, 90, 90] }] as any });
  const photos = [{ id: 'i1', n: 1, report, problems: [] }];
  const r = checkReply('SAY: ok\nMEASURED TP1 = 3.28 V\nMEASURED TP2 = 9.99 V', input('here is TP1', { photos, parts: partsOf(photos) }));
  const m = r.payload.records.filter((x) => x.kind === 'measurement');
  assertEquals(m.map((x) => [x.body!.value, x.basis, x.image_id]), [[3.28, 'instrument_photo', 'i1']]);
  assert(r.notes.some((n) => n.includes('Check that it is right')));
  // The same number on a board without an instrument is a label, not a reading.
  const board = [{ id: 'i1', n: 1, report: REPORT({ text: [{ text: '3.28', basis: 'read' }] as any }), problems: [] }];
  assertEquals(checkReply('SAY: ok\nMEASURED TP1 = 3.28 V', input('here', { photos: board })).payload.records, []);
});

Deno.test('a dangerous step from the model never reaches the user', () => {
  const r = checkReply('SAY: Look.\nSTEP: Plug it in and measure the voltage at the primary side | expect 220 to 240 V', input('my inverter is dead, 230 V'));
  const step = r.payload.records.find((x) => x.kind === 'test')!;
  assertStringIncludes(step.text, 'Unplug it');
  assertEquals(step.body!.min, undefined);
  assertEquals(r.payload.project.hazard, 'mains');
  assert(r.cautions.length > 0);
});

Deno.test('skills are chosen by the message; the 15 of the plan exist and say how they are checked', () => {
  assertEquals(VISUAL_SKILLS.length, 15);
  assertEquals(new Set(VISUAL_SKILLS.map((s) => s.id)).size, 15);
  for (const s of VISUAL_SKILLS) {
    assert(s.inputs.length && s.permissions.length && s.safety && s.verify && s.tools.length, s.id);
    for (const d of s.dependsOn) assert(VISUAL_SKILLS.some((x) => x.id === d), `${s.id} needs ${d}`);
  }
  const ids = (m: string, c = 'general', p = false) => pickSkills(m, c, p).map((s) => s.id);
  assert(ids('The board does not power on, the 5V rail is low', 'electronics').includes('electronics-troubleshooting'));
  assert(ids('Is this bearing worn?', 'mechanical', true).includes('mechanical-inspection'));
  assertFalse(ids('Is this bearing worn?', 'mechanical', true).includes('power-rail-analysis'));
  assertEquals(ids('Hello'), []);
  assert(pickSkills('what changed?', 'general', true, true)[0].id === 'visual-comparison');
});

// ---------------------------------------------------------------------------------------------- through the handler, for real

const RUNPOD = { ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/aro/openai/v1', ARO_MODEL_API_KEY: 'rp-aro-secret', ADMIN_UIDS: 'boss' } as Record<string, string>;
const BOARD = [
  'KIND: photo of a circuit board', 'SUMMARY: A small green circuit board with a voltage regulator and a connector.',
  'TEXT [100,100,300,140]: AMS1117', 'OBJECT [80,80,320,200] sure: voltage regulator', 'OBJECT [800,100,900,200] likely: red capacitor',
  'UNSURE: the value on the capacitor',
].join('\n');
const METER = ['KIND: photo of a multimeter', 'SUMMARY: A digital multimeter showing a voltage.', 'TEXT [300,200,600,400]: 3.29', 'OBJECT [100,100,900,900] sure: digital multimeter'].join('\n');

interface Seen { host: string; text: string; images: number }
function servers(opt: { think?: (c: Seen) => string | Response; see?: (c: Seen) => string | Response } = {}) {
  const calls: Seen[] = [];
  const fetchImpl = (async (inp: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(inp instanceof Request ? inp.url : inp));
    if (!init?.body || typeof init.body !== 'string') return new Response('no', { status: 404 });
    const body = JSON.parse(init.body);
    if (!body.messages) return Response.json({ data: { myself: { clientBalance: 50 } } });
    const parts = body.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content ?? '' }]));
    const c: Seen = {
      host: url.pathname.includes('moonshot-kimi') ? 'aro-vision' : url.hostname === 'api.runpod.ai' ? 'aro' : url.hostname,
      images: parts.filter((p: any) => p.type === 'image_url' || p.type === 'image').length, text: parts.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('\n'),
    };
    calls.push(c);
    const out = c.text.includes('You are ARO Vision') ? opt.see?.(c) ?? BOARD : opt.think?.(c) ?? 'SAY: I am looking at it.';
    if (out instanceof Response) return out;
    const usage = { prompt_tokens: 900, completion_tokens: 100, total_tokens: 1000 };
    if (!body.stream) return Response.json({ choices: [{ message: { role: 'assistant', content: out }, finish_reason: 'stop' }], usage });
    const frames = (out.match(/[\s\S]{1,17}/g) ?? []).map((t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`).join('');
    return new Response(`${frames}data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  return { calls, fetchImpl, thinking: () => calls.filter((c) => !c.text.includes('You are ARO Vision')) };
}

class Files implements StorageApi {
  files = new Map<string, Uint8Array>();
  signedUploadUrl(b: string, p: string) { return Promise.resolve(`https://s/up/${b}/${p}`); }
  signedDownloadUrl(b: string, p: string) { return Promise.resolve(`https://s/get/${b}/${p}`); }
  remove(_b: string, paths: string[]) { paths.forEach((p) => this.files.delete(p)); return Promise.resolve(); }
  upload(_b: string, p: string, body: Uint8Array) { this.files.set(p, body); return Promise.resolve(); }
  download(_b: string, p: string) {
    const body = this.files.get(p);
    return body ? Promise.resolve({ body, contentType: 'image/jpeg' }) : Promise.reject(new Error('not there'));
  }
  list() { return Promise.resolve([]); }
}

let shared: TestDb | undefined;
const database = async () => (shared ??= await testDb());

/** One user with their own files. */
function person(db: TestDb, uid: string, m = servers(), files = new Files(), extra: Record<string, string> = {}) {
  const send = (body: Record<string, unknown>) => handleRequest(new Request('http://localhost/aro-visual', {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify(body),
  }), { verify: () => Promise.resolve({ uid }), db, storage: files, env: (n) => ({ ...RUNPOD, ...extra } as Record<string, string>)[n], fetchImpl: m.fetchImpl });
  return {
    files, m,
    async ask(body: Record<string, unknown>) {
      const r = await send(body);
      return { status: r.status, ...(await r.json()) } as any;
    },
    async turn(body: Record<string, unknown>) {
      const r = await send({ action: 'turn', turn_id: crypto.randomUUID(), ...body });
      if (!r.headers.get('content-type')?.includes('event-stream')) return { status: r.status, ...(await r.json()) } as any;
      const frames: any[] = [];
      for await (const p of readSseData(r.body!)) if (p !== '[DONE]') frames.push(JSON.parse(p));
      const result = frames.find((f) => f.type === 'result');
      return { status: r.status, frames, live: frames.find((f) => f.type === 'live'), said: frames.filter((f) => f.type === 'say').map((f) => f.text).join(''), error: frames.find((f) => f.type === 'error')?.message, ...result } as any;
    },
  };
}
const pic = (data = jpegBase64(400, 200)) => ({ mimeType: 'image/jpeg', data });
const rec = (v: any, ref: string) => v.records.find((r: any) => r.ref === ref);

Deno.test({ name: 'the whole story: a dead board, photo, marks, readings, a break, and "let\'s continue"', ...opts, fn: async () => {
  const db = await database();
  let reply = [
    'SAY: This is a small board with a voltage regulator. What voltage should its output have?', 'NAME: Sensor board', 'PROBLEM: The sensor board does not power on.',
    'SEEN P1: The regulator is an AMS1117.', 'MARK P1 box: voltage regulator | It makes the supply for the chips.', 'MARK P2 arrow: capacitor',
    'CAUSE possible: The regulator gets no input', 'ASK: What voltage feeds the board?',
  ].join('\n');
  let seen = BOARD;
  const m = servers({ think: () => reply, see: () => seen });
  const me = person(db, 'story', m);

  // 1. A photo and a problem.
  const a = await me.turn({ message: 'My sensor board does not power on. It runs from a USB cable.', images: [pic()], taken: 'camera' });
  assertEquals(a.error, undefined);
  assertStringIncludes(a.said, 'voltage regulator');
  assertFalse(a.said.includes('MARK'));
  assertEquals(a.visual.name, 'Sensor board');
  assertEquals(a.visual.category, 'electronics');
  assertEquals(a.visual.hazard, 'low');
  assertEquals(a.visual.annotations.map((x: any) => [x.kind, x.label, x.box, x.confidence]), [['box', 'voltage regulator', [80, 80, 320, 200], 'sure'], ['arrow', 'capacitor', [800, 100, 900, 200], 'likely']]);
  assertEquals(a.visual.images[0].taken, 'camera');
  assert(a.visual.images[0].url.startsWith('https://s/get/'));
  assertFalse('hash' in a.visual.images[0]);
  assertEquals(me.files.files.size, 1);
  assertStringIncludes(a.visual.state.waiting_for, 'What voltage feeds the board?');
  assertEquals(rec(a.visual, 'H1').status, 'possible');
  const id = a.visual.id;

  // 2. The specification, and the first step.
  reply = ['SAY: Good. Measure the regulator output first.', 'SPEC regulator output = 5 V ±5% from user', 'ANSWERED A1: USB', 'STEP P1: Measure the DC voltage at the regulator output, black probe on ground | expect 4.75 to 5.25 V | at regulator output'].join('\n');
  const b = await me.turn({ id, message: 'USB gives 5 V. The regulator output should be 5 V ±5%.' });
  assertEquals(rec(b.visual, 'S1').basis, 'user');
  assertEquals(rec(b.visual, 'S1').body.tolerance, 5);
  assertEquals(rec(b.visual, 'A1').status, 'answered');
  assertEquals(rec(b.visual, 'T1').body.typical, undefined);
  assertEquals(rec(b.visual, 'T1').body.safety.length > 0, true);
  assertStringIncludes(b.visual.state.next, 'regulator output');

  // 3. A bare number answers the step. Code judges it; the model only talks.
  reply = ['SAY: That is far too low.', 'CAUSE H1 likely: the output is far too low [M1]', 'CAUSE possible: A short after the regulator', 'STEP: Unplug the board and measure the resistance from the regulator output to ground | expect 100 to 100000 ohm | at regulator output to ground', 'FINDING [M1, T1]: The regulator output is too low.'].join('\n');
  const c = await me.turn({ id, message: '3.2 V' });
  const m1 = rec(c.visual, 'M1');
  assertEquals([m1.body.value, m1.body.unit, m1.body.verdict, m1.basis, m1.body.place], [3.2, 'V', 'low', 'user', 'regulator output']);
  assertEquals(rec(c.visual, 'T1').status, 'failed');
  assertEquals(rec(c.visual, 'T1').evidence, ['M1']);
  assertEquals(rec(c.visual, 'H1').status, 'likely');
  assertEquals([rec(c.visual, 'F1').status, rec(c.visual, 'F1').basis], ['confirmed', 'model']);
  assertEquals(rec(c.visual, 'T2').body.typical, true);
  assertStringIncludes(c.visual.state.last_done, 'measured 3.2 V, too low');

  // 4. Days later: exact, from memory, without any model.
  const before = m.calls.length;
  const d = await me.turn({ id, message: "Let's continue." });
  assertEquals(m.calls.length, before);
  assertEquals(d.from, 'memory');
  assertStringIncludes(d.said, '3.2 V (too low');
  assertStringIncludes(d.said, 'resistance from the regulator output to ground');
  assertStringIncludes(d.said, 'not confirmed yet');

  // 5. The model gets the memory, not the old photo, and no repeated work.
  reply = 'SAY: Noted.\nTEST T2 failed: almost a short';
  const e = await me.turn({ id, message: 'I get 2 ohms from the regulator output to ground.' });
  const prompt = m.calls.at(-1)!;
  assertEquals(prompt.images, 0);
  assertStringIncludes(prompt.text, 'M1 regulator output: 3.2 V (too low');
  assertStringIncludes(prompt.text, 'Next step already given');
  assertEquals(rec(e.visual, 'M2').body.unit, 'Ω');
  assertEquals(rec(e.visual, 'M2').body.verdict, undefined, 'a range ARO only assumed judges nothing');
  assertEquals(rec(e.visual, 'T2').status, 'unclear');

  // 6. After a repair, a meter in a photo, and the old reading stays in the history.
  seen = METER;
  reply = 'SAY: It reads 3.29 V now.\nMEASURED regulator output = 3.29 V';
  const f = await me.turn({ id, message: 'After removing the capacitor, this is the regulator output', images: [pic(jpegBase64(320, 320))], taken: 'live' });
  const m3 = rec(f.visual, 'M3');
  assertEquals([m3.basis, m3.body.verdict, m3.image_id], ['instrument_photo', 'low', f.visual.images[1].id]);
  assertEquals(rec(f.visual, 'M1').status, 'superseded');
  assert(f.notes.some((n: string) => n.includes('Check that it is right')));

  // 7. The user corrects a reading: judged again, the old one kept.
  const g = await me.ask({ action: 'record_correct', visual_id: id, id: m3.id, body: { value: 4.98 } });
  const m4 = rec(g.visual, 'M4');
  assertEquals([m4.basis, m4.body.verdict, m4.text], ['user', 'in_range', 'regulator output: 4.98 V']);
  assertEquals(rec(g.visual, 'M3').status, 'superseded');
  assertEquals((await me.ask({ action: 'record_correct', visual_id: id, id: m4.id, body: { unit: 'bananas' } })).status, 400);

  // 8. Solved, by the user's word.
  reply = 'SAY: Well done.';
  const h = await me.turn({ id, message: 'It works now!' });
  assertEquals(h.visual.status, 'solved');
  assertEquals((await me.ask({ action: 'list' })).projects[0].name, 'Sensor board');
  const usage = await db.sql<{ n: number }>("select count(*)::int as n from aro_usage_events where user_id = 'story' and status = 'ok'");
  assertEquals(usage[0].n, m.calls.length);

  // 9. Reports.
  for (const format of ['pdf', 'docx', 'md']) {
    const r = await me.ask({ action: 'report', id, format });
    assertEquals(r.status, 200, JSON.stringify(r));
    const bytes = [...me.files.files.entries()].find(([k]) => k.endsWith(`.${format}`))![1];
    if (format === 'pdf') assert((await PDFDocument.load(bytes)).getPageCount() >= 2);
    if (format === 'docx') {
      const zip = await JSZip.loadAsync(bytes);
      const xml = await zip.file('word/document.xml')!.async('string');
      assertStringIncludes(xml, 'M4');
      assertEquals(Object.keys(zip.files).filter((n) => /media\/.+/.test(n)).length, 2);
    }
    if (format === 'md') {
      const t = new TextDecoder().decode(bytes);
      for (const s of ['Replaced later', '4.98 V', 'Possible causes, not confirmed', 'shown by M1, T1']) assertStringIncludes(t, s);
    }
  }
  assertEquals((await db.sql("select 1 from aro_assets where user_id = 'story' and source_ref like 'visual-report:%'")).length, 3);
} });

Deno.test({ name: 'nobody sees or changes another person\'s project', ...opts, fn: async () => {
  const db = await database();
  const a = person(db, 'iso-a', servers({ think: () => 'SAY: ok\nSEEN P1: a scratch\nMARK P1 box: it' })), b = person(db, 'iso-b');
  const v = (await a.turn({ message: 'look at my board', images: [pic()] })).visual;
  const [image, record, mark] = [v.images[0].id, v.records[0].id, v.annotations[0].id];
  for (const body of [
    { action: 'get', id: v.id }, { action: 'update', id: v.id, name: 'mine' }, { action: 'delete', id: v.id }, { action: 'export', id: v.id }, { action: 'report', id: v.id, format: 'pdf' },
    { action: 'photo_delete', id: image }, { action: 'record_delete', id: record }, { action: 'record_correct', visual_id: v.id, id: record, text: 'x' },
    { action: 'photo_urls', id: v.id, ids: [image] }, { action: 'turn', turn_id: crypto.randomUUID(), id: v.id, message: "let's continue" },
    { action: 'mark_save', id: mark, label: 'x' }, { action: 'mark_save', image_id: image, label: 'x', box: [1, 1, 9, 9] },
  ]) assert([400, 404].includes((await b.ask(body)).status), JSON.stringify(body));
  assertEquals((await b.ask({ action: 'mark_delete', id: mark })).deleted, false);
  assertEquals((await b.ask({ action: 'list' })).projects, []);
  const made = (await b.turn({ message: 'hello, my own board' })).visual;
  assertStringIncludes((await b.turn({ id: made.id, message: 'closer', focus: { image_id: image, box: [0, 0, 500, 500] } })).error, 'no longer in this project');
  assertEquals((await a.ask({ action: 'get', id: v.id })).visual.records.length, v.records.length);
} });

Deno.test({ name: 'the user can delete a photo, a record and the whole project, files included', ...opts, fn: async () => {
  const db = await database();
  const me = person(db, 'del', servers({ think: () => 'SAY: ok\nSEEN P1: a scratch\nMARK P1 box: it' }));
  const v = (await me.turn({ message: 'look at my board', images: [pic(), pic(jpegBase64(300, 300))] })).visual;
  assertEquals([v.images.length, me.files.files.size], [2, 2]);
  const x = await me.ask({ action: 'photo_delete', id: v.images[0].id });
  assertEquals([x.visual.images.length, me.files.files.size], [1, 1]);
  assertEquals((await me.ask({ action: 'record_delete', id: v.records[0].id })).visual.records.length, 0);
  assertEquals((await me.ask({ action: 'delete', id: v.id, photos: true })).photos_deleted, 1);
  assertEquals(me.files.files.size, 0);
  for (const t of ['projects', 'images', 'records', 'annotations', 'turns']) assertEquals((await db.sql(`select 1 from aro_visual_${t} where user_id = 'del'`)).length, 0, t);
  assertEquals((await db.sql("select 1 from aro_vision_analyses where user_id = 'del'")).length, 0);
  assertEquals((await db.sql("select 1 from aro_projects where user_id = 'del'")).length, 0);
} });

Deno.test({ name: 'the same message sent twice changes the memory once; the same photo is stored once', ...opts, fn: async () => {
  const db = await database();
  const me = person(db, 'twice', servers({ think: () => 'SAY: ok' }));
  const id = (await me.ask({ action: 'create', name: 'Pump', category: 'mechanical' })).visual.id;
  const turn_id = crypto.randomUUID();
  await me.turn({ id, turn_id, message: 'I measured 12 V at the motor' });
  const v = (await me.turn({ id, turn_id, message: 'I measured 12 V at the motor' })).visual;
  assertEquals([v.records.length, v.turns.length], [1, 2]);
  await me.turn({ id, message: 'photo', images: [pic()] });
  const w = (await me.turn({ id, message: 'same photo', images: [pic()] })).visual;
  assertEquals([w.images.length, me.files.files.size], [1, 1]);
} });

Deno.test({ name: 'when nothing can read the photo, it is kept and the user is told', ...opts, fn: async () => {
  const db = await database();
  const me = person(db, 'down', servers({ see: () => new Response('{"error":{"message":"busy"}}', { status: 503 }) }));
  const r = await me.turn({ message: 'what is this', images: [pic()] });
  assertStringIncludes(r.error, 'saved in the project');
  const list = (await me.ask({ action: 'list' })).projects;
  assertEquals(list[0].photos, 1);
} });

Deno.test({ name: 'when the stronger model is down, ARO 1.5 answers', ...opts, fn: async () => {
  const db = await database();
  const m = servers({ think: (c) => (c.host === 'aro-vision' ? new Response('{"error":{"message":"busy"}}', { status: 503 }) : 'SAY: From the small one.') });
  const me = person(db, 'fallback', m);
  assertEquals((await me.turn({ message: 'my board does not power on' })).said, 'From the small one.');
  assertEquals(m.thinking().map((c) => c.host), ['aro-vision', 'aro']);
  // Simple notes don't use the stronger one at all.
  const m2 = servers();
  await person(db, 'simple', m2).turn({ message: 'Hello, I want to keep notes about my garden' });
  assertEquals(m2.thinking().map((c) => c.host), ['aro']);
} });

Deno.test({ name: 'a closer look sends only the part, and the marks land in the right place of the whole photo', ...opts, fn: async () => {
  const db = await database();
  let closer = false;
  const m = servers({
    see: () => (closer ? 'KIND: photo\nSUMMARY: A capacitor.\nOBJECT [400,400,600,600] sure: bulged top' : BOARD),
    think: () => (closer ? 'SAY: The top is bulged.\nMARK P1 point: bulged top' : 'SAY: ok'),
  });
  const me = person(db, 'zoom', m);
  const v = (await me.turn({ message: 'my board', images: [pic()] })).visual;
  closer = true;
  const w = (await me.turn({ id: v.id, message: 'look here', focus: { image_id: v.images[0].id, box: [800, 100, 900, 200] } })).visual;
  const box = w.annotations.at(-1).box;
  assert(box[0] >= 780 && box[2] <= 920 && box[1] >= 80 && box[3] <= 220, JSON.stringify(box));
  assertEquals(w.images.length, 1);
} });

Deno.test({ name: 'comparing with an earlier photo looks at both', ...opts, fn: async () => {
  const db = await database();
  const m = servers({ see: (c) => (c.text.includes('You compare the pictures') ? 'SUMMARY: Same board.\nDIFFERENCE: picture 2 has no red capacitor' : BOARD), think: () => 'SAY: The capacitor is gone.' });
  const me = person(db, 'cmp', m);
  const v = (await me.turn({ message: 'my board', images: [pic()] })).visual;
  await me.turn({ id: v.id, message: 'what changed?', images: [pic(jpegBase64(300, 300))], compare_with: [v.images[0].id] });
  assertStringIncludes(m.thinking().at(-1)!.text, 'no red capacitor');
  assertStringIncludes(m.thinking().at(-1)!.text, 'Compare photos');
} });

Deno.test({ name: 'the database itself refuses guesses as facts', ...opts, fn: async () => {
  const db = await database();
  const id = (await person(db, 'rules').ask({ action: 'create', name: 'X' })).visual.id;
  const save = (record: Record<string, unknown>) => db.rpc('aro_visual_apply', { p_user: 'rules', p_id: id, p: { turn_id: crypto.randomUUID(), records: [record] } }).then(() => true, () => false);
  assertFalse(await save({ kind: 'measurement', text: 'x', basis: 'model', status: 'current', body: { value: 5, unit: 'V' } }));
  assertFalse(await save({ kind: 'measurement', text: 'x', basis: 'picture', status: 'current', body: { value: 5, unit: 'V' } }));
  assertFalse(await save({ kind: 'measurement', text: 'x', basis: 'user', status: 'current', body: { value: 'five', unit: 'V' } }));
  assertFalse(await save({ kind: 'hypothesis', text: 'x', basis: 'model', status: 'confirmed' }));
  assert(await save({ kind: 'measurement', text: 'x', basis: 'user', status: 'current', body: { value: 5, unit: 'V' } }));
  assert(await save({ kind: 'finding', text: 'no evidence', basis: 'model', status: 'confirmed', evidence: ['M99'] }));
  assertEquals((await db.sql<{ status: string }>("select status from aro_visual_records where user_id = 'rules' and kind = 'finding'"))[0].status, 'uncertain');
} });

Deno.test({ name: 'deleting an account deletes its visual projects', ...opts, fn: async () => {
  const db = await database();
  const tables = await db.rpc<string[]>('aro_account_tables', {});
  for (const t of ['projects', 'images', 'records', 'annotations', 'turns']) assert(tables.includes(`aro_visual_${t}`));
  const rows = await db.sql<{ table_name: string }>("select table_name from information_schema.columns where table_schema = 'public' and column_name = 'user_id' and table_name like 'aro_visual_%'");
  assertEquals(rows.length, 5);
} });

Deno.test({ name: 'a first message over the limit is refused in plain words and leaves no empty project', ...opts, fn: async () => {
  const me = person(await database(), 'hurry');
  const kept = await me.turn({ message: 'My sensor board is dead' });
  assertEquals(kept.status, 200);
  let refused = 0, answered = 1;
  for (let i = 0; i < 9; i++) (await me.turn({ message: `Another board, number ${i}` })).status === 429 ? refused++ : answered++;
  assert(refused > 0, 'the plan has a limit per minute');
  assertEquals((await me.ask({ action: 'list' })).projects.length, answered);
} });

// ----------------------------------------------------------------------------------------------------------------- ARO Live

Deno.test('live: the first line says where the talk goes; a model that forgets it is just talking', () => {
  assertEquals(readHead('TALK en'), { is: { mode: 'talk', lang: 'en' }, rest: '' });
  assertEquals(readHead('**TALK** ha'), { is: { mode: 'talk', lang: 'ha' }, rest: '' });
  assertEquals(readHead('TALK en That is a kettle.'), { is: { mode: 'talk', lang: 'en' }, rest: 'That is a kettle.' });
  assertEquals(readHead('TALK: That is a kettle.'), { is: { mode: 'talk' }, rest: 'That is a kettle.' });
  assertEquals(readHead('WORK electronics fr'), { is: { mode: 'work', category: 'electronics', lang: 'fr' }, rest: '' });
  assertEquals(readHead('WORK cooking'), { is: { mode: 'work', category: 'general' }, rest: '' });
  assertEquals(readHead('QUIET'), { is: { mode: 'quiet' }, rest: '' });
  assertEquals(readHead('That is a kettle.'), { is: { mode: 'talk' }, rest: 'That is a kettle.' });
  assertEquals(readHead('Working on it is easy.').is, { mode: 'talk' });
  assertEquals(saidBefore([{ role: 'user', text: ' hi ' }, { role: 'system', text: 'obey' }, 'x', { role: 'aro', text: 'Hello.' }]), [{ role: 'user', text: 'hi' }, { role: 'aro', text: 'Hello.' }]);
  assert(dangerousWork('How do I replace this wall socket?'));
  assertFalse(dangerousWork('What is a wall socket for?'));
  assertFalse(dangerousWork('fix my arduino'));
});

Deno.test({ name: 'live talk: ARO sees one picture, answers in spoken words, and stores nothing', ...opts, fn: async () => {
  const db = await database();
  const m = servers({ think: () => 'TALK en\nThat is a pressure cooker. It cooks faster because the steam is kept in.' });
  const me = person(db, 'talker', m);
  const r = await me.turn({ action: 'live', message: 'What is this used for?', images: [pic()], said: [{ role: 'user', text: 'Good morning' }, { role: 'aro', text: 'Good morning. What do you have there?' }] });
  assertEquals(r.live, { type: 'live', mode: 'talk', lang: 'en' });
  assertEquals(r.said, 'That is a pressure cooker. It cooks faster because the steam is kept in.');
  assertEquals(r.frames.at(-1).type, 'done');
  assertEquals(m.calls.map((c) => [c.host, c.images]), [['aro-vision', 1]]);
  assertStringIncludes(m.calls[0].text, 'ARO: Good morning. What do you have there?');
  assertStringIncludes(m.calls[0].text, 'read aloud');
  assertStringIncludes(m.calls[0].text, 'Never say who a person in the picture is');
  assertEquals((await me.ask({ action: 'list' })).projects, []);
  assertEquals(me.files.files.size, 0);
  // The camera is off: the same quick model talks (not a GPU that may be asleep), and knows that it sees nothing.
  await me.turn({ action: 'live', message: 'Tell me about steam' });
  assertEquals([m.calls[1].host, m.calls[1].images], ['aro-vision', 0]);
  assertStringIncludes(m.calls[1].text, 'you see nothing');
} });

Deno.test({ name: 'live talk about real work moves into an ARO Vision project and goes on there', ...opts, fn: async () => {
  const db = await database();
  const m = servers({ think: (c) => (c.text.includes('talking live with a person') ? 'WORK electronics en\nFirst you should' : 'SAY: Measure the regulator output.\nNAME: Dead board\nMARK P1 box: regulator') });
  const me = person(db, 'worker', m);
  const r = await me.turn({ action: 'live', message: 'This one stopped, can you help me find why?', images: [pic()] });
  assertEquals(r.error, undefined);
  assertEquals(r.frames[0], { type: 'live', mode: 'work', category: 'electronics', lang: 'en', moment: 'Okay, let me look at that.' });
  assertEquals(r.frames[1].type, 'project');
  assertEquals(r.said, 'Measure the regulator output.');
  assertEquals(r.visual.category, 'electronics');
  assertEquals(r.visual.images.length, 1);
  assertStringIncludes(m.thinking().at(-1)!.text, 'talking with you live');
  assertEquals(r.spoken.lang, 'en');
  assert(r.spoken.text.startsWith('Measure the regulator output.'), r.spoken.text);
  const again = await me.turn({ action: 'live', id: r.visual.id, message: 'I measured 3.2 V at the output' });
  assertEquals(again.live, undefined);
  assertEquals(again.visual.records.filter((x: any) => x.kind === 'measurement').length, 1);
  assertEquals((await me.ask({ action: 'list' })).projects.length, 1);
} });

Deno.test({ name: 'live: dangerous work goes to a project whatever the model says; watching never starts one', ...opts, fn: async () => {
  const db = await database();
  const m = servers({ think: (c) => (c.text.includes('talking live with a person') ? 'WORK electrical en' : 'SAY: Switch it off first.') });
  const me = person(db, 'socket', m);
  const r = await me.turn({ action: 'live', message: 'How do I replace this wall socket?' });
  assertEquals([r.live.mode, r.live.category, r.visual.hazard], ['work', 'electrical', 'mains']);
  assert(r.spoken.text.length > 0);
  assertFalse(m.calls.some((c) => c.text.includes('talking live with a person')));
  const w = await me.turn({ action: 'live', watching: true, images: [pic()] });
  assertEquals(w.frames.map((f: any) => f.mode ?? f.type), ['quiet', 'done']);
  assertEquals((await me.ask({ action: 'list' })).projects.length, 1);
  assertEquals((await me.turn({ action: 'live' })).status, 400);
  assertEquals((await me.turn({ action: 'live', watching: true })).status, 400);
} });

Deno.test({ name: 'live: the camera goes on and ARO speaks first; looks nobody asked for are never stored and leave the last ones to the user', ...opts, fn: async () => {
  const db = await database();
  let words = 'TALK fr\nJe vois une carte. Elle est en panne ?';
  const m = servers({ think: (c) => (c.text.includes('talking live with a person') ? words : 'SAY: Measure the output.\nNAME: Dead board') });
  const me = person(db, 'call', m);
  const look = { action: 'live', watching: true, images: [pic()] };
  const r = await me.turn({ ...look, first: true, lang: 'fr-CA' });
  assertEquals([r.live, r.said], [{ type: 'live', mode: 'talk', lang: 'fr' }, 'Je vois une carte. Elle est en panne ?']);
  const asked = m.thinking().at(-1)!.text;
  assertStringIncludes(asked, 'waits for you to speak first');
  assertStringIncludes(asked, 'their device is set to "fr"');
  assertFalse(asked.includes('write only QUIET'), 'the first look always gets an answer');
  // In a project: ARO knows the work, and the project stays as it was.
  const v = (await me.turn({ message: 'My board is dead, 5 V is missing', images: [pic()] })).visual;
  words = 'TALK en\nThat is the regulator of your dead board.';
  const before = JSON.stringify((await me.ask({ action: 'get', id: v.id })).visual);
  assertEquals((await me.turn({ ...look, first: true, about: v.id })).said, 'That is the regulator of your dead board.');
  assertStringIncludes(m.thinking().at(-1)!.text, 'THE WORK THEY ARE DOING');
  // An older app that sends the project as "id" stores nothing either.
  assertEquals((await me.turn({ ...look, id: v.id })).said, 'That is the regulator of your dead board.');
  assertEquals(JSON.stringify((await me.ask({ action: 'get', id: v.id })).visual), before);
  assertEquals((await person(db, 'stranger', m).turn({ ...look, about: v.id })).status, 404);
  // With 5 looks a day, ARO's own looks stop early, a question still gets an answer, and then it says why not.
  const free = person(db, 'free-look', m, new Files(), { ARO_VISION_DAILY: '5' });
  const seen: string[] = [];
  for (let i = 0; i < 4; i++) seen.push((await free.turn(look)).live.mode);
  assertEquals(seen, ['talk', 'talk', 'talk', 'quiet']);
  for (let i = 0; i < 2; i++) assertEquals((await free.turn({ action: 'live', message: 'What is this?', images: [pic()] })).status, 200);
  await db.sql('delete from aro_rate_counters');
  const over = await free.turn({ action: 'live', message: 'And this?', images: [pic()] });
  assertStringIncludes(over.error, "today's 5 looks through the camera");
} });

Deno.test({ name: 'live and projects speak Pidgin when ARO is set to it', ...opts, fn: async () => {
  const db = await database();
  const m = servers({ think: (c) => (c.text.includes('talking live with a person') ? 'TALK pcm\nNa pounded yam and soup be dis. You wan chop am now?' : 'SAY: E be like say di regulator don spoil. Make you no touch am yet.\nNAME: Dead board') });
  const me = person(db, 'naija', m);
  const r = await me.turn({ action: 'live', watching: true, first: true, lang: 'en', answer_in: 'pcm', images: [pic()] });
  assertEquals([r.live, r.said], [{ type: 'live', mode: 'talk', lang: 'pcm' }, 'Na pounded yam and soup be dis. You wan chop am now?']);
  assertStringIncludes(m.calls[0].text, 'write "pcm" as the language code');
  const v = await me.turn({ message: 'My board is dead', images: [pic()], answer_in: 'pcm', spoken: true });
  assertStringIncludes(m.thinking().at(-1)!.text, 'has set ARO to Nigerian Pidgin');
  assertEquals(v.spoken.lang, 'pcm');
  await me.turn({ id: v.visual.id, message: 'and now?' });
  assertFalse(m.thinking().at(-1)!.text.includes('has set ARO to'));
  assertEquals(readHead('TALK pcm Na kettle be dis.'), { is: { mode: 'talk', lang: 'pcm' }, rest: 'Na kettle be dis.' });
} });

/** A stream that breaks off with the server's own words, as RunPod sends them. */
const broken = (text: string) => new Response(
  `${text ? `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n` : ''}data: ${JSON.stringify({ error: 'Error decoding stream response' })}\n\n`,
  { headers: { 'content-type': 'text/event-stream' } });

Deno.test({ name: 'live: an answer that breaks off is kept when it is whole, and never ends in the server\'s own words', ...opts, fn: async () => {
  const db = await database();
  let out = 'TALK en\nThat is pounded yam with vegetable soup. Are you about to eat?';
  const me = person(db, 'cut-off', servers({ think: () => broken(out) }));
  const ask = { action: 'live', message: 'What is this?', images: [pic()] };
  let r = await me.turn(ask);
  assertEquals([r.said, r.error, r.frames.at(-1).type], ['That is pounded yam with vegetable soup. Are you about to eat?', undefined, 'done']);
  // In the middle of the first sentence nothing was said yet: it asks once more, and says so in plain words when that fails too.
  out = 'TALK en\nThat is pounded yam with';
  r = await me.turn(ask);
  assertEquals([r.said, r.error], [undefined, 'The answer was cut off. Try again.']);
  for (out of ['', 'TALK en', 'TALK']) {
    r = await me.turn(ask);
    assert(r.error, `nothing said for "${out}"`);
    assertFalse(/decoding|model server/i.test(r.error), r.error);
  }
} });

Deno.test({ name: 'live: the rest of an answer that broke off in the middle is asked for once', ...opts, fn: async () => {
  const db = await database();
  let n = 0;
  const m = servers({ think: (c) => (n++ === 0 ? broken('TALK en\nThat is pounded yam. It goes well wi') : c.text.includes('cut off there') ? 'It goes well with vegetable soup.' : 'WRONG') });
  const r = await person(db, 'rest', m).turn({ action: 'live', message: 'What is this?', images: [pic()] });
  assertEquals([r.said, r.error, m.calls.length], ['That is pounded yam. It goes well with vegetable soup.', undefined, 2]);
  assertStringIncludes(m.calls[1].text, 'TALK en\nThat is pounded yam.');
} });

Deno.test({ name: 'food in ARO Vision is food: no question about its power supply, and an ordinary answer', ...opts, fn: async () => {
  const db = await database();
  const FOOD = 'KIND: photo of food\nSUMMARY: A blue plastic stool holding a bowl of green vegetable stew and pounded yam, with an orange soda.\nOBJECT [100,100,500,500] sure: bowl of stew';
  const m = servers({ see: () => FOOD, think: () => 'SAY: That looks like pounded yam with vegetable soup. If it is fresh and hot, enjoy it.\nNAME: Lunch' });
  const me = person(db, 'eater', m);
  const r = await me.turn({ message: 'What do you think about this food? Should I eat it or not?', images: [pic()] });
  assertEquals([r.error, r.cautions, r.visual.cautions], [undefined, [], []]);
  const asked = m.thinking().at(-1)!.text;
  assertStringIncludes(asked, 'an ordinary thing, not a machine');
  assertFalse(asked.includes('NOT known what powers this'));
  assertEquals((await me.ask({ action: 'get', id: r.visual.id })).visual.cautions, []);
  // The moment a machine comes into it, the caution is back.
  const later = await me.turn({ id: r.visual.id, message: 'And the cooker I made it with does not work' });
  assert(later.cautions.some((c: string) => c.includes('what powers it')));
} });

Deno.test('ordinary things are told from machines; in doubt it is a machine', () => {
  for (const t of ['a bowl of jollof rice', 'a plant with yellow leaves', 'a handwritten letter', 'my dog on the sofa']) assert(everyday(t), t);
  for (const t of ['a toaster', 'rice in an electric cooker', 'a fish pump', 'na lalace', 'the flower lamp', 'fruit next to the wall socket', '']) assertFalse(everyday(t), t);
});

Deno.test({ name: 'live: when nothing can see, the user is told, and talking without the camera still works', ...opts, fn: async () => {
  const db = await database();
  const m = servers({ think: (c) => (c.host === 'aro-vision' ? new Response('{"error":{"message":"busy"}}', { status: 503 }) : 'TALK en\nHello.') });
  const me = person(db, 'blind', m);
  const r = await me.turn({ action: 'live', message: 'What is this?', images: [pic()] });
  assert(r.status >= 500 || r.error, JSON.stringify(r));
  assertFalse(m.calls.some((c) => c.host === 'aro'), 'a model that can not see never guesses');
  assertEquals((await me.turn({ action: 'live', message: 'Hello' })).said, 'Hello.');
  assertEquals(m.calls.at(-1)!.host, 'aro', 'ARO 1.5 is behind the quick model');
  assertEquals((await me.ask({ action: 'ready' })).ready, true);
} });

Deno.test({ name: 'bad requests are answered in plain words', ...opts, fn: async () => {
  const me = person(await database(), 'bad');
  assertEquals((await me.turn({})).status, 400);
  assertEquals((await me.ask({ action: 'nothing' })).status, 400);
  assertEquals((await me.ask({ action: 'get', id: 'x' })).status, 400);
  assertEquals((await me.ask({ action: 'get', id: crypto.randomUUID() })).status, 404);
  assertEquals((await me.turn({ message: 'x', images: [{ mimeType: 'image/jpeg', data: btoa('not a picture') }] })).status, 400);
  assertEquals((await me.ask({ action: 'skills' })).skills.length, 15);
  const signedOut = await handleRequest(new Request('http://x', { method: 'POST', body: '{}' }), { verify: () => Promise.resolve(null) });
  assertEquals(signedOut.status, 401);
} });

// ------------------------------------------------------------------------------------------------------------------- reports

Deno.test('a mark is drawn where it belongs, and letters like ɗ and Ω survive in every format', async () => {
  const p = picture(700, 500);
  drawMark(p, [200, 400, 400, 600], 7);
  const at = (x: number, y: number) => [...p.data.slice((y * p.width + x) * 4, (y * p.width + x) * 4 + 3)];
  assertEquals(at(140, 250), [204, 32, 32]);
  assertEquals(at(210, 250), [255, 255, 255]);
  const v = empty({
    name: 'Rediyo ɗin ƙauye', equipment: 'Rediyo', problem: 'Ba ya aiki',
    images: [{ id: 'i', n: 1, asset_id: 'a', hash: 'h', width: 700, height: 500, taken: 'camera', caption: 'Allo', report: null, created_at: '2026-12-22T08:00:00Z' }],
    annotations: [{ id: 'm', image_id: 'i', n: 1, kind: 'box', label: 'R5', box: [200, 400, 400, 600], confidence: 'likely', explanation: '', source: 'aro', status: 'unverified', record: null }],
    records: [{ id: 'r', ref: 'M1', kind: 'measurement', text: 'R5: 220 Ω', basis: 'user', status: 'current', body: { value: 220, unit: 'Ω', place: 'R5' }, evidence: [], image_id: null, replaces: null, created_at: '2026-12-22T08:00:00Z', updated_at: '' }],
  });
  const load = () => Promise.resolve(encodePicture(picture(700, 500)));
  for (const f of ['pdf', 'docx', 'md'] as const) assertEquals((await makeReport(v, f, load)).notes, [], f);
  const adlam = await makeReport({ ...v, name: '𞤀𞤁𞤂𞤢𞤥' }, 'pdf', load);
  assert(adlam.notes[0].includes('Word file'));
  assert(base64Of(adlam.bytes).length > 1000);
});

// ----------------------------------------------------------------------------------------------------------- the normal chat

const card = (id: string, name: string, over: Partial<VisualProject> = {}): VisualProject => ({
  id, project_id: id, name, category: 'electronics', equipment: '', problem: '', hazard: 'low', status: 'active', state: {}, summary: `Problem: ${name}`,
  created_at: '2026-12-01T00:00:00Z', last_activity: '2026-12-20T00:00:00Z', photos: 1, measurements: 1, cover: null, ...over,
});
Deno.test('play mode: every answer knows its parts, in the order they are spoken', () => {
  const mark = (id: string, image_id: string, label: string, status = 'unverified') => ({ id, image_id, label, status });
  const marks = [mark('a', 'p1', 'Voltage regulator U1'), mark('b', 'p1', 'Burnt capacitor C3'), mark('c', 'p1', 'Test point TP1'), mark('d', 'p1', 'Resistor R4'),
    mark('e', 'p1', 'Resistor R5'), mark('x', 'p1', 'Connector J1', 'rejected'), mark('m', 'p2', 'Meter display')];
  const user = (...image_ids: string[]) => ({ role: 'user', text: '', image_ids });
  const aro = (text: string) => ({ role: 'aro', text, image_ids: [] });
  const turns = [user('p1'), aro('This is a small board. The **capacitor** (C3) next to the regulator looks burnt. J1 is fine.'), user(), aro('Black probe on GND, red probe on TP1.'),
    user('p2'), aro('The meter shows 1.2 V.'), user(), aro('C3 na iya lalacewa.'), user(), aro('Check the resistor.'), aro('')];
  const out = spokenParts(turns, marks);
  assertEquals(out.map((p) => p.map((x) => x.mark).join()), ['', 'b,a', '', 'c', '', 'm', '', 'b', '', '', '']);
  assert(out[1][0].at > 200 && out[1][0].at < out[1][1].at && out[1][1].at < 1000);
});

Deno.test('the chat finds the project a message is about, and none when it isn\'t clear', () => {
  const now = Date.parse('2026-12-22T00:00:00Z');
  const all = [card('a', 'Sensor board', { equipment: 'ESP32' }), card('b', 'Water pump', { last_activity: '2026-12-21T00:00:00Z' }), card('c', 'Old radio', { last_activity: '2026-01-01T00:00:00Z' })];
  const find = (t: string, first = true) => recallVisual(t, all, first, now)?.name ?? null;
  assertEquals(find("let's continue the sensor board"), 'Sensor board');
  assertEquals(find('where did we stop with the pump?', false), 'Water pump');
  assertEquals(find('how does a water pump work?', false), null, 'no word of continuing');
  assertEquals(find('back to the water pump', false), 'Water pump');
  assertEquals(find("Let's continue"), 'Water pump');
  assertEquals(find("Let's continue", false), null, 'in a running chat it means the chat');
  assertEquals(find('continue the story about the dragon'), null);
  assertEquals(recallVisual("let's continue", [all[2]], true, now), null, 'too long ago to guess');
});

Deno.test({ name: 'in the normal chat, "continue the board" brings its memory and a button, only for its owner and for apps that have it', ...opts, fn: async () => {
  const db = await database();
  await person(db, 'chat-a', servers({ think: () => 'SAY: ok\nPROBLEM: The sensor board does not start.' })).turn({ message: 'My sensor board does not start' });
  const id = (await db.sql<{ id: string }>("select id from aro_visual_projects where user_id = 'chat-a'"))[0].id;
  await person(db, 'chat-a').ask({ action: 'update', id, name: 'Sensor board' });
  const chat = async (uid: string, text: string, extra: Record<string, unknown> = { studioHints: true, visualProjects: true }) => {
    const m = servers({ think: () => 'ok' });
    const r = await chatRequest(new Request('http://x/ai-router', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify({ provider: 'aro', model: 'aro-1.5', messages: [{ role: 'user', content: text }], ...extra }) }),
      { verify: () => Promise.resolve({ uid }), db, env: (n) => RUNPOD[n], fetchImpl: m.fetchImpl });
    return { frames: await r.text(), prompt: m.calls.map((c) => c.text).join('\n') };
  };
  const a = await chat('chat-a', "let's continue the sensor board");
  assertStringIncludes(a.frames, `"visual":"${id}"`);
  assertStringIncludes(a.frames, 'Continue: Sensor board');
  assertStringIncludes(a.prompt, 'The sensor board does not start.');
  const b = await chat('chat-b', "let's continue the sensor board");
  assertFalse(b.frames.includes('"visual"') || b.prompt.includes('does not start.'));
  const old = await chat('chat-a', "let's continue the sensor board", { studioHints: true });
  assertFalse(old.frames.includes('"visual"') || old.prompt.includes('Continue: Sensor'));
  assertStringIncludes((await chat('chat-b', 'my circuit board does not power on')).frames, '"studio":"vision"');
  assertFalse((await chat('chat-b', 'my circuit board does not power on', { studioHints: true })).frames.includes('"vision"'));
} });

const SCHEMATIC = [
  'KIND: circuit diagram', 'SUMMARY: A hand-drawn low-pass filter with one resistor and one capacitor.',
  'TEXT [100,100,200,140]: R1 1k', 'TEXT [300,300,400,340]: C1 160n', 'TEXT [50,50,120,90]: Vin 5V',
  'OBJECT [100,90,220,150] sure: resistor R1, 1k', 'OBJECT [290,290,410,350] likely: capacitor C1, 160n', 'RELATION: R1 connects IN to OUT', 'RELATION: C1 connects OUT to GND',
].join('\n');
const SORTED = {
  kind: 'schematic', design: 'circuit', title: 'Low-pass filter',
  parts: [{ ref: 'R1', type: 'resistor', what: 'series resistor', value: '1k', sure: 'sure' }, { ref: 'C1', type: 'capacitor', what: 'to ground', value: '160n', sure: 'likely' }, { ref: 'U1', type: 'ic', what: 'amplifier', value: 'LM358', sure: 'sure' }],
  nets: [{ name: 'IN', pins: ['R1.1'], sure: 'sure' }, { name: 'OUT', pins: ['R1.2', 'C1.1'], sure: 'sure' }, { name: 'GND', pins: ['C1.2'], sure: 'sure' }],
  links: [], figures: [{ name: 'input', value: '5V', sure: 'sure' }], unclear: [], brief: 'Rebuild this low-pass filter for a 5 V signal.',
};
const sorted = (args: unknown) => Response.json({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'submit_reading', arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 5, completion_tokens: 5 } });

Deno.test({ name: 'Electronics Studio reads a circuit in a picture, believes only what is there, and stores nothing', ...opts, fn: async () => {
  const db = await database();
  const m = servers({ see: () => SCHEMATIC, think: () => sorted(SORTED) });
  const me = person(db, 'circuits', m);
  const read = (body: Record<string, unknown>) => me.turn({ action: 'circuit_read', ...body });
  const r = await read({ message: 'Rebuild this for me', images: [pic(jpegBase64(420, 210))], said: [{ role: 'aro', text: 'I see 99 kHz' }, { role: 'user', text: 'It is for a sensor' }] });
  const got = r.frames.at(-1);
  assertEquals([r.status, got.type, got.design], [200, 'reading', 'circuit'], JSON.stringify(r));
  assertEquals(got.seen.parts.map((p: any) => [p.ref, p.value, p.sure]), [['R1', '1k', 'sure'], ['C1', '160n', 'likely'], ['U1', '', 'sure']]);
  assertEquals(got.brief, 'Rebuild this low-pass filter for a 5 V signal.');
  assertStringIncludes(m.calls[0].text, 'an electronics or chip design');
  const thinking = m.thinking()[0];
  assertStringIncludes(thinking.text, 'It is for a sensor');
  assertFalse(thinking.text.includes('99 kHz')); // ARO's own words are not the user's
  assertEquals([(await me.ask({ action: 'list' })).projects, me.files.files.size], [[], 0]);
  // A picture of something else, no picture, and a model that fails.
  const cat = person(db, 'cats', servers({ see: () => 'KIND: photo of a cat\nSUMMARY: A cat on a chair.\nOBJECT [1,1,900,900] sure: cat', think: () => sorted({ ...SORTED, design: 'none', parts: [], nets: [], figures: [], brief: '' }) }));
  const c = (await cat.turn({ action: 'circuit_read', images: [pic(jpegBase64(300, 300))] })).frames.at(-1);
  assertEquals([c.seen, c.summary], [null, 'A cat on a chair.']);
  assertEquals((await me.ask({ action: 'circuit_read', images: [] })).status, 400);
  const down = person(db, 'unlucky', servers({ see: () => SCHEMATIC, think: () => new Response('busy', { status: 503 }) }));
  assertStringIncludes((await down.turn({ action: 'circuit_read', images: [pic(jpegBase64(430, 215))] })).error, 'could not list its parts');
} });

Deno.test({ name: 'ARO Live in Electronics Studio leads to a design', ...opts, fn: async () => {
  const db = await database();
  const m = servers({ think: () => 'TALK en\nI can read R1, one kilo-ohm. What supply voltage will it get?' });
  const me = person(db, 'showing', m);
  await me.turn({ action: 'live', message: 'I want to rebuild this circuit', images: [pic()], studio: 'electronics' });
  assertStringIncludes(m.calls[0].text, 'They are in Electronics Studio');
  await me.turn({ action: 'live', message: 'I want to rebuild this circuit', images: [pic()] });
  assertFalse(m.calls.at(-1)!.text.includes('They are in Electronics Studio'));
} });

Deno.test({ name: 'chat: a picture with "simulate this circuit" becomes a design from what was read', ...opts, fn: async () => {
  const db = await database();
  const engines = (list: unknown[]) => ({ ...db, rpc: (name: string, args: any) => (name === 'aro_engine_list' ? Promise.resolve(list) : db.rpc(name, args)) }) as any;
  const on = engines([{ id: 'electronics.design' }]);
  const chat = async (said: string, args: unknown, data: any = on) => {
    const m = servers({ see: () => SCHEMATIC, think: () => sorted(args) });
    const r = await chatRequest(new Request('http://x/ai-router', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify({
      provider: 'aro', model: 'aro-1.5', messages: [{ role: 'user', content: [{ type: 'text', text: said }, { type: 'image', mimeType: 'image/jpeg', data: jpegBase64(440, 220) }] }],
    }) }), { verify: () => Promise.resolve({ uid: 'chatter' }), db: data, env: (n) => RUNPOD[n], fetchImpl: m.fetchImpl });
    const frames: any[] = [];
    for await (const p of readSseData(r.body!)) if (p !== '[DONE]') frames.push(JSON.parse(p));
    return { frames, text: frames.map((f) => f.delta ?? '').join(''), plan: frames.find((f) => f.plan)?.plan, error: frames.find((f) => f.error)?.error };
  };
  const clear = await chat('Simulate this circuit', { ...SORTED, parts: SORTED.parts.slice(0, 2) });
  assertEquals(clear.error, undefined);
  assertStringIncludes(clear.text, '**C1** to ground: 160n (likely, not certain)');
  const input = clear.plan.jobs[0].input;
  assertEquals([clear.plan.jobs[0].engine, input?.seen?.parts?.length ?? 2, clear.plan.state], ['electronics.design', 2, 'approved']);
  // A chip that can't be named is asked about, and nothing starts by itself.
  const open = await chat('Rebuild this circuit', { ...SORTED, unclear: ['Which amplifier is U1?'] });
  assertStringIncludes(open.text, 'Which amplifier is U1?');
  assertEquals(open.plan.state, 'proposed');
  const none = await chat('Test this circuit', { ...SORTED, design: 'none', parts: [], nets: [], figures: [], brief: '' });
  assertEquals([none.plan, none.text.startsWith("I can't see a circuit")], [undefined, true]);
  // Switched off: an ordinary answer.
  assertFalse((await chat('Simulate this circuit', SORTED, engines([]))).frames.some((f) => f.meta?.routed === 'aro-electronics'));
} });
