// ARO 3D photo preparation: the photo check, the automatic clean-up (people and busy backgrounds removed),
// the check of the cleaned photo, and the review of the finished model (one more run if it is poor).

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { CATEGORIES, model3dFromImage, type Model3dDeps, sha256Hex } from '../aro-jobs/model3d_engine.ts';
import {
  CLEAN_CHECK_PROMPT, cleanPrompt, decide, decideClean, editSizeFor, firstJson, imageSize, parseCleanCheck, parseReport, parseReview, PEOPLE_REFUSAL,
  type PhotoAiDeps, photoAiFromEnv, REVIEW_PROMPT, verdictOf,
} from '../aro-jobs/model3d_photo.ts';
import { runJob, type RunnerDeps } from '../aro-jobs/runner.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { type TestDb, testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const CATS = Object.keys(CATEGORIES);

/** A PNG header with a size (enough for sniffing, sizing and hashing). */
function png(width: number, height: number, fill = 1): Uint8Array {
  const b = new Uint8Array(40).fill(fill);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, width);
  new DataView(b.buffer).setUint32(20, height);
  return b;
}
function jpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 0, 0, 0, 0]);
}

const KEKE = { subject: 'yellow auto-rickshaw (keke)', subject_kind: 'object', category: 'special_vehicle', category_confident: true, people_count: 2,
  people_on_or_in_subject: true, whole_subject_visible: true, subject_occluded: false, multiple_main_objects: false, background: 'busy',
  sharp: true, well_lit: true, subject_tone: 'light', problems: [] };
const report = (over: Record<string, unknown> = {}) => parseReport({ ...KEKE, ...over }, CATS);
const GOOD_CLEAN = { same_object: true, shape_and_colours_kept: true, complete: true, people_visible: false, background_plain: true, problems: [] };
const review = (over: Record<string, unknown> = {}) => parseReview({ score: 8, same_object: true, missing_major_parts: false, extra_fragments: false, people_in_model: false, problems: [], ...over });

// ----------------------------------------------------------- pure decisions

Deno.test('photo check: people and characters are refused; people on an object and busy backgrounds are cleaned', () => {
  assertEquals(decide(report({ subject_kind: 'person' })), { action: 'refuse', reason: PEOPLE_REFUSAL });
  assertEquals(decide(report({ subject_kind: 'character' })), { action: 'refuse', reason: PEOPLE_REFUSAL });
  assertEquals(decide(report()), { action: 'clean', why: ['2 people', 'the background'] });
  assertEquals(decide(report({ people_count: 1, background: 'plain' })), { action: 'clean', why: ['a person'] });
  assertEquals(decide(report({ people_count: 0, background: 'plain', subject_occluded: true })), { action: 'clean', why: ['things in front of it'] });
  assertEquals(decide(report({ people_count: 0, background: 'plain' })), { action: 'use' });
  for (const [over, words] of [
    [{ subject_kind: 'scene' }, 'one clear object'], [{ subject_kind: 'none' }, 'one clear object'], [{ multiple_main_objects: true }, 'several objects'],
    [{ whole_subject_visible: false }, 'cut off'], [{ sharp: false }, 'blurry'], [{ well_lit: false }, 'too dark'],
  ] as const) {
    const d = decide(report(over));
    assert(d.action === 'refuse', JSON.stringify(over));
    assertStringIncludes(d.reason, words);
  }
});

Deno.test('photo check: a missing or odd answer reads safely (nothing found, busy, cut off)', () => {
  const r = parseReport({}, CATS);
  assertEquals([r.subject_kind, r.category, r.category_confident, r.background, r.whole_subject_visible, r.people_count], ['none', 'other', false, 'busy', false, 0]);
  assertEquals(decide(r).action, 'refuse');
  assertEquals(parseReport({ category: 'spaceship', people_count: '3.4', subject_kind: 'robot' }, CATS).category, 'other');
  assertEquals(parseReport({ people_count: '3.4' }, CATS).people_count, 3);
  assertEquals(parseCleanCheck({}).people_visible, true, 'unknown → assume people are still there');
  assertEquals(parseReview({}).missing_major_parts, true);
  assertEquals(parseReview({ score: 42 }).score, 10);
});

Deno.test('photo check: the cleaned photo is used only if it is the same, whole object with nobody in it', () => {
  const people = report();
  const noPeople = report({ people_count: 0 });
  assertEquals(decideClean(parseCleanCheck(GOOD_CLEAN), people), { use: 'clean' });
  assert('refuse' in decideClean(parseCleanCheck({ ...GOOD_CLEAN, people_visible: true }), people));
  assert('refuse' in decideClean(parseCleanCheck({ ...GOOD_CLEAN, same_object: false }), people), 'people may not go to the engine');
  assertEquals(decideClean(parseCleanCheck({ ...GOOD_CLEAN, complete: false }), noPeople), { use: 'original' });
  assert('refuse' in decideClean(parseCleanCheck({ ...GOOD_CLEAN, people_visible: true }), noPeople), 'people added by the edit');
});

Deno.test('model review: verdicts', () => {
  assertEquals(verdictOf(review()), 'great');
  assertEquals(verdictOf(review({ score: 6.5 })), 'good');
  assertEquals(verdictOf(review({ score: 3.9 })), 'poor');
  assertEquals(verdictOf(review({ score: 9, same_object: false })), 'poor');
  assertEquals(verdictOf(review({ score: 9, people_in_model: true })), 'poor');
  assertEquals(verdictOf(review({ score: 5, missing_major_parts: true })), 'poor');
  assertEquals(verdictOf(review({ score: 7, missing_major_parts: true })), 'good');
});

Deno.test('helpers: JSON in prose, image sizes, edit sizes, settings from the environment', () => {
  assertEquals(firstJson('Sure! ```json\n{"a": {"b": "}"}, "c": 1}\n``` done'), { a: { b: '}' }, c: 1 });
  assertEquals(firstJson('no json here'), null);
  assertEquals(firstJson('[1,2] then {broken'), null);
  assertEquals(imageSize(png(1672, 941)), { width: 1672, height: 941 });
  assertEquals(imageSize(jpeg(1672, 941)), { width: 1672, height: 941 });
  assertEquals(imageSize(new Uint8Array([1, 2, 3])), null);
  assertEquals(editSizeFor({ width: 1672, height: 941 }), '1536*1080');
  assertEquals(editSizeFor({ width: 1000, height: 1000 }), '1280*1280', 'the larger of the square sizes');
  assertEquals(editSizeFor({ width: 900, height: 1200 }), '1024*1280');
  assertEquals(editSizeFor({ width: 1000, height: 1250 }), '1024*1280');
  assertEquals(editSizeFor({ width: 1280, height: 1100 }), '1280*1024');
  assertEquals(editSizeFor(null), '1280*1280');
  // No ground or shadow: the 3D engine would turn a ground shadow into a floor slab under the model.
  assertStringIncludes(cleanPrompt('keke', 'light'), 'no contact shadow');
  assertStringIncludes(cleanPrompt('keke', 'light'), 'dark charcoal grey');
  assertStringIncludes(cleanPrompt('black car', 'dark'), 'pure white');
  const d = photoAiFromEnv(() => undefined, 'k');
  assertEquals([d.base, d.visionModel, d.editEndpoint], ['https://api.runpod.ai/v2', 'kimi-k2.6', 'qwen-image-edit-2511']);
});

// ----------------------------------------------------------- the engine, end to end against fakes

const PHOTO = png(1672, 941, 1);
const CLEANED = png(1536, 1080, 2);
const GLB = new TextEncoder().encode('glTF\u0002\u0000\u0000\u0000 a tiny model for tests');
const THUMB = png(512, 512, 3);
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

interface Script {
  check?: Record<string, unknown> | 'ERROR';
  edit?: 'done' | 'failed';
  verify?: Record<string, unknown>;
  reviews?: Record<string, unknown>[];
}

/** One fake for everything ARO 3D calls: the vision model, the editing model, the edited image and the 3D endpoint. */
function fakes(log: string[], sc: Script) {
  let reviews = 0;
  let runs = 0;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/moonshot-kimi/')) {
      const body = JSON.parse(String(init?.body));
      assertEquals(body.thinking, { type: 'disabled' }, 'the engine checks without thinking (fast, cheap)');
      const system = body.messages[0].content;
      for (const part of body.messages[1].content) if (part.type === 'image_url') assert(part.image_url.url.startsWith('data:image/'), 'images go inline');
      const answer = system === CLEAN_CHECK_PROMPT ? (log.push('verify'), sc.verify ?? GOOD_CLEAN)
        : system === REVIEW_PROMPT ? (log.push('review'), sc.reviews?.[reviews++] ?? { score: 8, same_object: true, missing_major_parts: false })
        : (log.push('check'), sc.check ?? KEKE);
      if (answer === 'ERROR') return new Response('upstream', { status: 502 });
      return Response.json({ choices: [{ message: { content: `Here it is: ${JSON.stringify(answer)}` } }], cost: 0.003 });
    }
    if (url.includes('/qwen-image-edit-2511/run')) {
      const body = JSON.parse(String(init?.body));
      log.push(`edit ${body.input.size} ${body.input.images[0]}`);
      assertStringIncludes(body.input.prompt, 'yellow auto-rickshaw');
      return Response.json({ id: 'edit-1', status: 'IN_QUEUE' });
    }
    if (url.includes('/qwen-image-edit-2511/status/')) {
      log.push('edit status');
      return sc.edit === 'failed'
        ? Response.json({ status: 'FAILED', error: 'nsfw filter' })
        : Response.json({ status: 'COMPLETED', output: { result: 'https://img.example/clean.png', cost: 0.02 } });
    }
    if (url === 'https://img.example/clean.png') return new Response(CLEANED.slice().buffer as ArrayBuffer);
    if (url.endsWith('/ep3d/run')) {
      const body = JSON.parse(String(init?.body));
      runs++;
      log.push(`run ${body.input.settings.category} ${body.input.image.bytes} ${body.input.image.sha256 === (sha.cleaned) ? 'cleaned' : 'original'} seed=${body.input.settings.seed ?? '-'}`);
      return Response.json({ id: `rp-run-${runs}`, status: 'IN_QUEUE' });
    }
    if (url.includes('/ep3d/status/')) {
      const file = async (role: string, b: Uint8Array) => ({ role, bytes: b.length, sha256: await sha256Hex(b) });
      return Response.json({
        status: 'COMPLETED',
        output: {
          ok: true, engine: { id: 'triposg', version: 't', test_double: false }, files: [await file('glb', GLB), await file('thumbnail', THUMB)],
          inline_files: { glb: b64(GLB), thumbnail: b64(THUMB) }, stats: { total_s: 150 }, validation: { status: 'PASS' },
        },
      });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return fetchImpl;
}
const sha = { cleaned: '' };

function store(log: string[]): StorageApi {
  const files = new Map<string, Uint8Array>([['aro-assets/u1/3d/photos/keke.png', PHOTO]]);
  return {
    signedUploadUrl: () => Promise.resolve('https://store.example/up'),
    signedDownloadUrl: (_b, path) => Promise.resolve(`https://store.example/dl/${path}`),
    remove: () => Promise.resolve(),
    upload: (bucket, path, body, type) => (log.push(`upload ${path.split('/').at(-1)} ${type}`), files.set(`${bucket}/${path}`, body), Promise.resolve()),
    download: (bucket, path) => {
      const body = files.get(`${bucket}/${path}`);
      return body ? Promise.resolve({ body, contentType: 'image/png' }) : Promise.reject(new Error(`no file ${path}`));
    },
    list: () => Promise.resolve([]),
  };
}

function deps(db: TestDb, log: string[], sc: Script): RunnerDeps {
  let t = 1_000_000;
  const fetchImpl = fakes(log, sc);
  const photoAi: PhotoAiDeps = { base: 'https://api.runpod.ai/v2', key: 'k', visionModel: 'kimi-k2.6', editEndpoint: 'qwen-image-edit-2511', fetchImpl };
  const model3d: Model3dDeps = { base: 'https://api.runpod.ai/v2/ep3d', key: 'k', fetchImpl, now: () => (t += 1_000), sleep: () => Promise.resolve(), photoAi };
  const storage = store(log);
  return {
    db, engines: { '3d.from_image': model3dFromImage }, deadline: t + 900_000, now: () => (t += 1_000),
    context: (_job, timeLeft) => ({ endpoints: [], web: { env: () => undefined }, fetchImpl, timeLeft, storage, model3d }),
  };
}

const INPUT = { image_storage_path: 'u1/3d/photos/keke.png', category: 'special_vehicle', length_m: 2.6 };
async function setup() {
  sha.cleaned = await sha256Hex(CLEANED);
  const db = await testDb();
  await db.rpc('aro_add_credits', { p_user: 'u1', p_amount: 200, p_reason: 'test' });
  return db;
}
const balance = async (db: TestDb) => (await db.sql<{ balance: number }>(`select balance from aro_credit_balances where user_id = 'u1'`))[0]?.balance ?? 0;
const submit = async (db: TestDb, input: Record<string, unknown> = INPUT) =>
  (await db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: '3D', jobs: [{ engine: '3d.from_image', input }] }, p_approve: true })).plan.jobs[0];
const jobOf = (db: TestDb, id: string) => db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: id });
const metaOf = async (db: TestDb, assetId: string) => (await db.sql<any>(`select meta from aro_asset_versions where asset_id = '${assetId}'`))[0].meta;

Deno.test({ name: '3d.from_image: people and a busy street are removed first; the 3D engine gets the cleaned photo; the model is reviewed', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  const job = await submit(db);
  assertEquals(await runJob(deps(db, log, {})), 'completed');
  assertEquals(log.filter((l) => !l.startsWith('edit status')), [
    'check',
    `edit 1536*1080 https://store.example/dl/u1/3d/photos/keke.png`,
    'upload photo_clean.png image/png',
    'verify',
    `run special_vehicle ${CLEANED.length} cleaned seed=-`,
    'review',
    'upload model.glb model/gltf-binary',
    'upload thumbnail.png image/png',
  ]);
  const done = await jobOf(db, job.id);
  assertEquals([done.state, done.charged_credits], ['completed', 80]);
  const meta = await metaOf(db, done.asset_id);
  assertEquals(meta.photo_check, { subject: 'yellow auto-rickshaw (keke)', people_removed: 2, background_removed: true, clean_photo_path: `u1/3d/${job.id}/photo_clean.png` });
  assertEquals(meta.review, { score: 8, verdict: 'great', problems: [] });
  assertEquals(meta.runs, 1);
  assertEquals(meta.prep_cost_usd, 0.029, 'check + edit + verify + review');
  assertEquals(meta.photo_path, INPUT.image_storage_path, "the user's own photo is kept as the source");
} });

Deno.test({ name: '3d.from_image: a plain photo of an object goes straight to the 3D engine', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  const job = await submit(db);
  assertEquals(await runJob(deps(db, log, { check: { ...KEKE, people_count: 0, background: 'plain' } })), 'completed');
  assertEquals(log.slice(0, 3), ['check', `run special_vehicle ${PHOTO.length} original seed=-`, 'review']);
  const meta = await metaOf(db, (await jobOf(db, job.id)).asset_id);
  assertEquals(meta.photo_check.background_removed, false);
  assertEquals(meta.photo_check.clean_photo_path, null);
} });

Deno.test({ name: '3d.from_image: a photo of a person, or people the clean-up could not remove, never reaches the 3D engine; credits back', ...pg, fn: async () => {
  for (const [sc, words] of [
    [{ check: { ...KEKE, subject_kind: 'person', subject: 'a man' } }, 'not people or characters'],
    [{ verify: { ...GOOD_CLEAN, people_visible: true } }, 'could not cleanly remove the people'],
    [{ edit: 'failed' }, 'could not cleanly remove the people'],
    [{ check: { ...KEKE, multiple_main_objects: true } }, 'several objects'],
  ] as [Script, string][]) {
    const db = await setup();
    const log: string[] = [];
    const job = await submit(db);
    assertEquals(await runJob(deps(db, log, sc)), 'failed');
    const out = await jobOf(db, job.id);
    assertStringIncludes(out.error_message, words);
    assert(!log.some((l) => l.startsWith('run ')), 'no GPU time');
    assertEquals(await balance(db), 200, 'credits returned');
  }
} });

Deno.test({ name: '3d.from_image: when only the background needed cleaning and the clean-up failed, the original photo is used', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  await submit(db);
  assertEquals(await runJob(deps(db, log, { check: { ...KEKE, people_count: 0 }, edit: 'failed' })), 'completed');
  assert(log.includes(`run special_vehicle ${PHOTO.length} original seed=-`));
} });

Deno.test({ name: '3d.from_image: a poor model is made once more with a new seed; poor twice is not saved and not charged', ...pg, fn: async () => {
  {
    const db = await setup();
    const log: string[] = [];
    const job = await submit(db);
    assertEquals(await runJob(deps(db, log, { reviews: [{ score: 3, same_object: true, missing_major_parts: true }, { score: 7, same_object: true, missing_major_parts: false }] })), 'completed');
    assertEquals(log.filter((l) => l.startsWith('run ')), [`run special_vehicle ${CLEANED.length} cleaned seed=-`, `run special_vehicle ${CLEANED.length} cleaned seed=7919`]);
    const done = await jobOf(db, job.id);
    assertEquals(done.charged_credits, 80);
    const meta = await metaOf(db, done.asset_id);
    assertEquals([meta.runs, meta.review.verdict], [2, 'good']);
  }
  {
    const db = await setup();
    const log: string[] = [];
    const job = await submit(db);
    const poor = { score: 2, same_object: false };
    assertEquals(await runJob(deps(db, log, { reviews: [poor, poor] })), 'failed');
    assertEquals(log.filter((l) => l.startsWith('run ')).length, 2);
    assert(!log.some((l) => l.includes('model.glb')), 'nothing saved');
    assertStringIncludes((await jobOf(db, job.id)).error_message, 'not charged');
    assertEquals(await balance(db), 200);
  }
} });

Deno.test({ name: '3d.from_image: "Object" becomes what ARO is sure the photo shows; a chosen category is kept', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  const job = await submit(db, { ...INPUT, category: 'other' });
  assertEquals(await runJob(deps(db, log, {})), 'completed');
  assert(log.some((l) => l.startsWith('run special_vehicle')));
  assertEquals((await metaOf(db, (await jobOf(db, job.id)).asset_id)).category, 'special_vehicle');
  const db2 = await setup();
  const log2: string[] = [];
  await submit(db2, { ...INPUT, category: 'car' });
  assertEquals(await runJob(deps(db2, log2, {})), 'completed');
  assert(log2.some((l) => l.startsWith('run car')));
} });

Deno.test({ name: '3d.from_image: an unreachable photo check retries the job later (no GPU time, nothing charged yet)', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  const job = await submit(db);
  assertEquals(await runJob(deps(db, log, { check: 'ERROR' })), 'retry');
  const [row] = await db.sql<any>(`select state, step from aro_jobs where id = '${job.id}'`);
  assertEquals([row.state, row.step], ['queued', 'check']);
  assert(!log.some((l) => l.startsWith('run ')));
} });
