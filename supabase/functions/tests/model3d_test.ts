// ARO 3D 1.0: the 3d.from_image engine against a fake RunPod, its checks, the money rules, territory and chat routing.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { categoryFromText, propose3d, proposePlan } from '../_shared/orchestrator.ts';
import { lengthFromText, model3dFromEnv, model3dFromImage, type Model3dDeps, settingsFor, sha256Hex, sniffImage, workerError } from '../aro-jobs/model3d_engine.ts';
import { runJob, type RunnerDeps } from '../aro-jobs/runner.ts';
import { handleRequest } from '../aro-jobs/handler.ts';
import { handleRequest as chatRouter } from '../ai-router/handler.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { requestCountry, territoryProblem } from '../_shared/territory.ts';
import { type TestDb, testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);
const GLB = new TextEncoder().encode('glTF\u0002\u0000\u0000\u0000 a tiny model for tests');
const THUMB = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9, 9]);
const VIEWS = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7, 7, 7]);
const REPORT = new TextEncoder().encode(JSON.stringify({ final_extents_m: [6.9, 2.5, 3.4], needs_human: ['check the wheels'], validation: { status: 'NEEDS_REVIEW' } }));
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

async function result(opts: { testDouble?: boolean; badSha?: boolean; notGlb?: boolean } = {}) {
  const glb = opts.notGlb ? new TextEncoder().encode('nope, not a model') : GLB;
  const file = async (role: string, b: Uint8Array) => ({ role, bytes: b.length, sha256: opts.badSha && role === 'glb' ? '0'.repeat(64) : await sha256Hex(b) });
  return {
    schema_version: 1, ok: true, engine: { id: 'triposg', version: 'VAST-AI/TripoSG@test', test_double: opts.testDouble === true },
    files: [await file('glb', glb), await file('thumbnail', THUMB), await file('report', REPORT), await file('views', VIEWS)],
    inline_files: { glb: b64(glb), thumbnail: b64(THUMB), report: b64(REPORT), views: b64(VIEWS) },
    not_returned: ['raw_mesh'], stats: { total_s: 167.1 },
    validation: { status: 'NEEDS_REVIEW', overall: 75.6, critical_failures: 3, major_failures: 7 },
  };
}

/**
 * A fake RunPod endpoint. Each /run gets the next script: statuses in turn, where 'DONE' is a completed result
 * (with `result` options), 'ERR:<json>' a worker error, and a /run script of 'THROW' / '429' / '500' answers the send itself.
 */
function runpod(log: string[], scripts: (string[] | 'THROW' | '429' | '500')[], opts: Parameters<typeof result>[0] = {}) {
  let runs = 0;
  const polls: Record<string, number> = {};
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/run')) {
      const body = JSON.parse(String(init?.body));
      const script = scripts[runs++];
      log.push(`run ${body.input.kind} ${body.input.engine} ${body.input.settings.category} ${body.input.image.content_type} ${body.input.image.bytes} ${body.input.outputs}`);
      log.push(`settings ${Object.keys(body.input.settings).sort().join(',')}`);
      if (script === 'THROW') throw new TypeError('connection reset');
      if (script === '429') return new Response('busy', { status: 429 });
      if (script === '500') return new Response('oops', { status: 500 });
      return Response.json({ id: `rp-run-${runs}`, status: 'IN_QUEUE' });
    }
    const id = url.split('/status/')[1];
    const n = Number(id.split('-').at(-1)) - 1;
    const statuses = scripts[n] as string[];
    const i = polls[id] = (polls[id] ?? -1) + 1;
    const status = statuses[Math.min(i, statuses.length - 1)];
    log.push(`status ${id} ${status.split(':')[0]}`);
    if (status === 'DONE') return Response.json({ status: 'COMPLETED', output: await result(opts) });
    if (status.startsWith('ERR:')) return Response.json({ status: 'COMPLETED', output: { error: status.slice(4) } });
    if (status === 'IN_PROGRESS') return Response.json({ status, output: 'GPU: sampling (40%)' }); // progress is a string
    return Response.json({ status });
  }) as typeof fetch;
}

function fakeStorage(log: string[], photo: Uint8Array = PNG): StorageApi {
  return {
    signedUploadUrl: () => Promise.resolve('https://store.example/up'),
    signedDownloadUrl: () => Promise.resolve('https://store.example/dl'),
    remove: () => Promise.resolve(),
    upload: (bucket, path, body, type) => (log.push(`upload ${bucket}/${path} ${type} ${body.length}`), Promise.resolve()),
    download: (bucket, path) => (log.push(`download ${bucket}/${path}`), Promise.resolve({ body: photo, contentType: 'image/png' })),
    list: () => Promise.resolve([]),
  };
}

function deps(db: TestDb, fetchImpl: typeof fetch, log: string[], photo?: Uint8Array): RunnerDeps {
  let t = 1_000_000;
  const model3d: Model3dDeps = { base: 'https://api.runpod.ai/v2/ep3d', key: 'k', fetchImpl, now: () => (t += 1_000), sleep: () => Promise.resolve() };
  return {
    db, engines: { '3d.from_image': model3dFromImage }, deadline: t + 900_000, now: () => (t += 1_000),
    context: (_job, timeLeft) => ({ endpoints: [], web: { env: () => undefined }, fetchImpl, timeLeft, storage: fakeStorage(log, photo), model3d }),
  };
}

const INPUT = { image_storage_path: 'u1/3d/photos/truck.png', category: 'heavy_truck', length_m: 6.9 };

async function setup(credits = 200) {
  const db = await testDb();
  await db.rpc('aro_add_credits', { p_user: 'u1', p_amount: credits, p_reason: 'test' });
  return db;
}
const balance = async (db: TestDb) => (await db.sql<{ balance: number }>(`select balance from aro_credit_balances where user_id = 'u1'`))[0]?.balance ?? 0;
const submit = async (db: TestDb, input: Record<string, unknown> = INPUT) =>
  (await db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: '3D', jobs: [{ engine: '3d.from_image', input }] }, p_approve: true })).plan.jobs[0];
const jobOf = (db: TestDb, id: string) => db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: id });

// ----------------------------------------------------------- the engine

Deno.test({ name: '3d.from_image: photo → RunPod (queued, working, done) → checked GLB saved as a model3d asset; 80 credits charged', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  const job = await submit(db);
  assertEquals(job.quote_credits, 80);
  assertEquals(await balance(db), 120, 'reserved on approval');
  assertEquals(await runJob(deps(db, runpod(log, [['IN_QUEUE', 'IN_PROGRESS', 'IN_PROGRESS', 'DONE']]), log)), 'completed');
  assertEquals(log.filter((l) => l.startsWith('run ')), ['run image_to_3d triposg heavy_truck image/png 16 inline']);
  assertEquals(log.find((l) => l.startsWith('settings')), 'settings category,length_m,preset,target_faces,texture_resolution');
  assert(log.includes(`upload aro-assets/u1/3d/${job.id}/model.glb model/gltf-binary ${GLB.length}`));
  assert(log.includes(`upload aro-assets/u1/3d/${job.id}/thumbnail.png image/png ${THUMB.length}`));
  assert(log.includes(`upload aro-assets/u1/3d/${job.id}/views.png image/png ${VIEWS.length}`));
  const done = await jobOf(db, job.id);
  assertEquals(done.state, 'completed');
  assertEquals(done.charged_credits, 80);
  assertEquals(await balance(db), 120);
  const asset = await db.rpc<any>('aro_asset_get', { p_user: 'u1', p_id: done.asset_id });
  assertEquals(asset.kind, 'model3d');
  assertEquals(asset.title, 'Heavy truck 3D model');
  const [row] = await db.sql<any>(`select storage_path, mime, bytes, sha256, meta from aro_asset_versions where asset_id = '${done.asset_id}'`);
  assertEquals([row.storage_path, row.mime, Number(row.bytes), row.sha256], [`u1/3d/${job.id}/model.glb`, 'model/gltf-binary', GLB.length, await sha256Hex(GLB)]);
  assertEquals(row.meta.engine, 'ARO 3D 1.0');
  assertEquals(row.meta.extents_m, [6.9, 2.5, 3.4]);
  assertEquals(row.meta.checks.status, 'NEEDS_REVIEW');
  assertEquals(row.meta.thumbnail_path, `u1/3d/${job.id}/thumbnail.png`);
  assertEquals(row.meta.views_path, `u1/3d/${job.id}/views.png`);
  assertEquals(row.meta.training_allowed, false);
} });

Deno.test({ name: '3d.from_image: a checksum mismatch, a test double or a non-GLB is never saved; credits come back', ...pg, fn: async () => {
  for (const [opts, words] of [[{ badSha: true }, 'checksum'], [{ testDouble: true }, 'test stand-in'], [{ notGlb: true }, 'valid GLB']] as const) {
    const db = await setup();
    const log: string[] = [];
    const job = await submit(db);
    assertEquals(await runJob(deps(db, runpod(log, [['DONE']], opts), log)), 'failed');
    const out = await jobOf(db, job.id);
    assertStringIncludes(out.error_message, words);
    assertEquals(out.asset_id, null);
    assert(!log.some((l) => l.startsWith('upload')), 'nothing stored');
    assertEquals(await balance(db), 200, 'credits returned');
  }
} });

Deno.test({ name: '3d.from_image: an ambiguous /run is never sent again (the job fails, credits back); 5xx too', ...pg, fn: async () => {
  for (const script of ['THROW', '500'] as const) {
    const db = await setup();
    const log: string[] = [];
    const job = await submit(db);
    assertEquals(await runJob(deps(db, runpod(log, [script, ['DONE']]), log)), 'failed');
    assertEquals(log.filter((l) => l.startsWith('run ')).length, 1);
    assertStringIncludes((await jobOf(db, job.id)).error_message, 'did not send it again');
    assertEquals(await runJob(deps(db, runpod(log, [['DONE']]), log), job.id), 'none');
    assertEquals(log.filter((l) => l.startsWith('run ')).length, 1);
    assertEquals(await balance(db), 200);
  }
} });

Deno.test({ name: '3d.from_image: a job restarted at "send" by another attempt is not sent twice', ...pg, fn: async () => {
  const out = await model3dFromImage.step(
    { id: 'j1', userId: 'u1', input: INPUT, step: 'send', stepState: { image: { sha256: 'x', bytes: 16, content_type: 'image/png' }, send_attempt: 1, runs: 1 }, attempt: 2, maxAttempts: 2 },
    { endpoints: [], web: { env: () => undefined }, timeLeft: () => 100_000, storage: fakeStorage([]), model3d: { base: 'https://rp', key: 'k', fetchImpl: () => Promise.reject(new Error('must not be called')) } },
  );
  assertEquals(out.kind, 'fail');
} });

Deno.test({ name: '3d.from_image: a retryable worker error starts one new run; a second or non-retryable one fails; 429 asks again', ...pg, fn: async () => {
  const retryable = 'ERR:' + JSON.stringify({ code: 'gpu_oom', message: 'Out of GPU memory', retryable: true });
  const fatal = 'ERR:' + JSON.stringify({ code: 'invalid_input', message: 'The photo has no object in it.', retryable: false });

  let db = await setup();
  let log: string[] = [];
  let job = await submit(db);
  assertEquals(await runJob(deps(db, runpod(log, [[retryable], ['IN_QUEUE', 'DONE']]), log)), 'completed');
  assertEquals(log.filter((l) => l.startsWith('run ')).length, 2);

  db = await setup();
  log = [];
  job = await submit(db);
  assertEquals(await runJob(deps(db, runpod(log, [[retryable], [retryable], ['DONE']]), log)), 'failed');
  assertEquals(log.filter((l) => l.startsWith('run ')).length, 2, 'at most two runs');
  assertEquals(await balance(db), 200);

  db = await setup();
  log = [];
  job = await submit(db);
  assertEquals(await runJob(deps(db, runpod(log, [[fatal]]), log)), 'failed');
  assertStringIncludes((await jobOf(db, job.id)).error_message, 'no object in it');
  assertEquals(log.filter((l) => l.startsWith('run ')).length, 1);

  db = await setup();
  log = [];
  job = await submit(db);
  assertEquals(await runJob(deps(db, runpod(log, ['429', ['DONE']]), log)), 'completed');
  assertEquals(log.filter((l) => l.startsWith('run ')).length, 2);
} });

Deno.test({ name: '3d.from_image: refuses a file that is not an image, a photo outside the user folder, and no 3D setup', ...pg, fn: async () => {
  let db = await setup();
  let job = await submit(db);
  assertEquals(await runJob(deps(db, runpod([], [['DONE']]), [], new TextEncoder().encode('%PDF-1.7 not a photo'))), 'failed');
  assertStringIncludes((await jobOf(db, job.id)).error_message, 'PNG, JPEG or WebP');

  db = await setup();
  job = await submit(db, { ...INPUT, image_storage_path: 'someone-else/photo.png' });
  const log: string[] = [];
  assertEquals(await runJob(deps(db, runpod(log, [['DONE']]), log)), 'failed');
  assertStringIncludes((await jobOf(db, job.id)).error_message, 'not in your files');
  assertEquals(log.length, 0);

  assertEquals(model3dFromEnv(() => undefined), undefined);
  const env = (n: string) => ({ ARO_3D_ENDPOINT_ID: '1qb5fomdnuwz58', ARO_MODEL_API_KEY: 'k' } as Record<string, string>)[n];
  assertEquals(model3dFromEnv(env)?.base, 'https://api.runpod.ai/v2/1qb5fomdnuwz58');
} });

// ----------------------------------------------------------- input rules

Deno.test('3d.from_image: validation, settings and helpers', async () => {
  assertEquals(model3dFromImage.validate({ category: 'car' }), 'Add a photo of the object.');
  assertStringIncludes(model3dFromImage.validate({ image_storage_path: 'u/p.png', category: 'character' })!, 'not available');
  assertStringIncludes(model3dFromImage.validate({ image_storage_path: 'u/p.png', category: 'spaceship' })!, 'Choose what the photo shows');
  assertEquals(model3dFromImage.validate({ image_storage_path: 'u/p.png', category: 'car', length_m: 80 }), 'Sizes must be between 0 and 60 metres.');
  assertEquals(model3dFromImage.validate({ image_storage_path: 'u/p.png', category: 'car', texture_resolution: 4096 }), 'The texture must be 512, 1024 or 2048 pixels.');
  assertEquals(model3dFromImage.validate({ image_storage_path: 'u/p.png', category: 'car', length_m: 4.5 }), null);
  assertEquals(settingsFor({ category: 'car', length_m: '4.5', extra: 'dropped' }), { preset: 'STANDARD', category: 'car', target_faces: 24_000, texture_resolution: 1024, length_m: 4.5 });
  assertEquals(sniffImage(PNG), 'image/png');
  assertEquals(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0])), 'image/jpeg');
  assertEquals(sniffImage(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assertEquals(sniffImage(new TextEncoder().encode('GIF89a......')), null);
  assertEquals(workerError('{"code":"x","message":"m","retryable":true}'), { code: 'x', message: 'm', retryable: true });
  assertEquals(workerError('plain words').retryable, false);
  assertEquals(lengthFromText('this truck is 6.9 m long'), 6.9);
  assertEquals(lengthFromText('length 4,5 metres'), 4.5);
  assertEquals(lengthFromText('I have 3 m of cloth'), undefined);
  assertEquals(await sha256Hex(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

// ----------------------------------------------------------- territory

Deno.test('territory: the 3D engine is not offered in the EU, the UK or South Korea', () => {
  const req = (h: Record<string, string>) => new Request('http://x', { headers: h });
  assertEquals(requestCountry(req({ 'cf-ipcountry': 'de' })), 'DE');
  assertEquals(requestCountry(req({ 'cf-ipcountry': 'XX' }), 'ng'), 'NG');
  assertEquals(requestCountry(req({}), 'Nigeria'), undefined);
  for (const c of ['DE', 'FR', 'GB', 'KR', 'IE']) assertStringIncludes(territoryProblem('3d.from_image', c)!, 'not available');
  for (const c of ['NG', 'US', 'GH', 'KE', 'CH', 'NO', undefined]) assertEquals(territoryProblem('3d.from_image', c), null);
  assertEquals(territoryProblem('video.motion', 'DE'), null);
});

Deno.test({ name: 'aro-jobs: job_submit refuses 3D from a blocked country (451) and accepts it elsewhere', ...pg, fn: async () => {
  const db = await setup();
  const call = (headers: Record<string, string>, body: Record<string, unknown>) =>
    handleRequest(new Request('http://localhost/aro-jobs', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }), {
      verify: () => Promise.resolve({ uid: 'u1' } as any), db, env: () => undefined, engines: { '3d.from_image': model3dFromImage }, endpointsFor: () => [],
    }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  const body = { action: 'job_submit', engine: '3d.from_image', input: INPUT };
  const blocked = await call({ 'cf-ipcountry': 'GB' }, body);
  assertEquals(blocked.status, 451);
  assertStringIncludes(blocked.error, 'United Kingdom');
  assertEquals((await call({}, { ...body, country: 'KR' })).status, 451);
  assertEquals((await call({ 'cf-ipcountry': 'NG' }, body)).status, 428, 'the ARO 3D terms come first (terms_test.ts)');
  const { LEGAL_TEXTS } = await import('../_shared/legal_texts.ts');
  await db.rpc('aro_terms_accept', { p_user: 'u1', p_doc: 'aro-3d', p_version: LEGAL_TEXTS['aro-3d'].version });
  const ok = await call({ 'cf-ipcountry': 'NG' }, body);
  assertEquals(ok.status, 200);
  assertEquals(ok.plan.total_credits, 80);
} });

// ----------------------------------------------------------- chat

Deno.test('orchestrator: a 3D request with a photo becomes a priced plan; without one ARO asks for a photo', () => {
  const plan = propose3d('Turn my truck photo into a 3D model, it is 6.9 m long', true);
  assert(plan && 'jobs' in plan);
  assertEquals(plan.jobs[0].engine, '3d.from_image');
  assertEquals(plan.jobs[0].input.category, 'medium_truck');
  assertEquals(plan.jobs[0].input.length_m, 6.9);
  assertEquals(plan.needsPhoto, true);
  assert(!plan.autoStart, 'it costs credits: the user approves the plan');
  assertStringIncludes(plan.summary, 'about 8');
  const ask = propose3d('make a 3D model of my chair', false);
  assert(ask && 'reply' in ask);
  assertStringIncludes(ask.reply, 'Send one clear photo');
  assertEquals(propose3d('how do I make a 3D model in Blender?', true), null);
  assertEquals(propose3d('make a video about rice', true), null);
  assertEquals(proposePlan('Make a 3D model of my house'), null, 'chat videos/research rules are unchanged');
  assertEquals(categoryFromText('a 3D model of this tipper'), 'heavy_truck');
  assertEquals(categoryFromText('3D model of my danfo'), 'bus');
  assertEquals(categoryFromText('3D model of this sofa'), 'furniture');
  assertEquals(categoryFromText('3D model of this thing'), 'other');
});

Deno.test({ name: 'chat: a photo + "make it 3D" stores the photo and proposes a 3D plan (not started); blocked countries are told why', ...pg, fn: async () => {
  const db = await testDb();
  const log: string[] = [];
  const send = (text: string, image: boolean, headers: Record<string, string> = {}) =>
    chatRouter(new Request('http://localhost/ai-router', {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({
        provider: 'aro', model: 'auto', conversationId: 'c3',
        messages: [{ role: 'user', content: image ? [{ type: 'text', text }, { type: 'image', mimeType: 'image/png', data: b64(PNG) }] : text }],
      }),
    }), {
      verify: () => Promise.resolve({ uid: 'u1' }), db, storage: fakeStorage(log),
      fetchImpl: (() => Promise.reject(new Error('no model call'))) as typeof fetch, env: () => undefined,
    }).then(async (r) => {
      const frames = (await r.text()).split('\n\n').map((l) => l.replace(/^data: /, '')).filter((l) => l && l !== '[DONE]').map((l) => JSON.parse(l));
      return { frames, answer: frames.filter((f) => f.delta).map((f) => f.delta).join('') };
    });

  const out = await send('Turn this truck into a 3D model please', true);
  const planId = out.frames.find((f) => f.plan)?.plan.id;
  assert(planId, out.answer);
  assertStringIncludes(out.answer, '```aro-plan');
  const upload = log.find((l) => l.startsWith('upload aro-assets/u1/3d/photos/'));
  assert(upload && upload.endsWith(`image/png ${PNG.length}`), log.join('\n'));
  const plan = await db.rpc<any>('aro_job_plan_get', { p_user: 'u1', p_plan: planId });
  assertEquals(plan.state, 'proposed');
  assertEquals(plan.total_credits, 80);
  assertEquals(plan.jobs[0].engine, '3d.from_image');

  const noPhoto = await send('Make a 3D model of my car', false);
  assertStringIncludes(noPhoto.answer, 'Send one clear photo');
  const blocked = await send('Turn this truck into a 3D model please', true, { 'cf-ipcountry': 'FR' });
  assertStringIncludes(blocked.answer, 'not available in the European Union');
  assertEquals(log.filter((l) => l.startsWith('upload')).length, 1, 'no photo stored for a blocked country');
} });
