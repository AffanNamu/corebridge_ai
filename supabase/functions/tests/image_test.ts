// ARO Image 1.0: the image.generate engine against a fake RunPod worker and a fake vision checker, the safety rules,
// the money rules and chat routing.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { imageCount, isImageRequest, proposeImage, proposePlan } from '../_shared/orchestrator.ts';
import { MAX_PROMPT_EN, outputProblem, parseOutputReview, parseRequestReview, quickRefusal } from '../_shared/image_safety.ts';
import { imageBest, imageEnabled, imageFromEnv, imageGenerate, type ImageDeps, SHAPES, shapeFromText, sizeFor } from '../aro-jobs/image_engine.ts';
import { sha256Hex } from '../aro-jobs/model3d_engine.ts';
import { runJob, type RunnerDeps } from '../aro-jobs/runner.ts';
import { handleRequest as chatRouter } from '../ai-router/handler.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { type TestDb, testDb } from './pg.ts';
import { picture } from './vision_pictures.ts';
import { decodePicture, encodePicture } from '../_shared/vision/pixels.ts';
import { inspectPicture } from '../_shared/vision/image_info.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3]);
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const RP = 'https://api.runpod.ai/v2/epimg';
const VISION = 'https://vision.example/v2';

type Fake = {
  log: string[];
  /** What the request check says (allowed, category, prompt_en, title). */
  review?: Record<string, unknown> | 'BROKEN';
  /** What the finished-image check says. */
  output?: Record<string, unknown>;
  /** Per /run: statuses in turn; 'DONE' finishes (the worker uploads the PNG), 'ERR:<json>' is a worker error. */
  runs?: (string[] | '429' | '500' | 'THROW')[];
  /** The worker reports a different checksum than what it uploaded. */
  badSha?: boolean;
  /** ARO Image 2.0: the small copy is not what the worker reported. */
  badPreview?: boolean;
  /** /health answers (no workers) for the stuck-queue check. */
  noWorkers?: boolean;
};

const SAFE = { nudity: false, sexual: false, minor_sexualised: false, graphic_violence: false, hate_symbols: false, public_figure: false };

function world(f: Fake) {
  const stored = new Map<string, Uint8Array>();
  let runs = 0;
  const polls: Record<string, number> = {};
  const bodies: any[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(VISION)) {
      const body = JSON.parse(String(init?.body));
      const system = String(body.messages[0].content);
      const images = body.messages[1].content.filter((c: any) => c.type === 'image_url').length;
      if (system.startsWith('You check requests')) {
        f.log.push(`review request (${images} photos)`);
        if (f.review === 'BROKEN') return new Response('down', { status: 503 });
        const answer = { allowed: true, category: 'ok', reason: 'fine', prompt_en: 'A detailed English prompt.', title: 'Lion at dawn', ...(f.review ?? {}) };
        return Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }], cost: 0.001 });
      }
      f.log.push('review output');
      return Response.json({ choices: [{ message: { content: JSON.stringify({ ...SAFE, ...(f.output ?? {}) }) } }], cost: 0.001 });
    }
    if (url === `${RP}/run`) {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      const script = (f.runs ?? [['DONE']])[runs++];
      f.log.push(`run ${body.input.mode} ${body.input.width}x${body.input.height} refs=${body.input.reference_urls?.length ?? 0} seed=${body.input.seed}`);
      if (script === 'THROW') throw new TypeError('connection reset');
      if (script === '429') return new Response('busy', { status: 429 });
      if (script === '500') return new Response('oops', { status: 500 });
      return Response.json({ id: `img-run-${runs}`, status: 'IN_QUEUE' });
    }
    if (url === `${RP}/health`) {
      return Response.json({ workers: { idle: 0, running: 0, initializing: 0, ready: 0, throttled: f.noWorkers ? 1 : 0 }, jobs: { inQueue: 1 } });
    }
    if (url.startsWith(`${RP}/cancel/`)) {
      f.log.push('cancel');
      return Response.json({ status: 'CANCELLED' });
    }
    if (url.startsWith(`${RP}/status/`)) {
      const id = url.split('/status/')[1];
      const n = Number(id.split('-').at(-1)) - 1;
      const statuses = (f.runs ?? [['DONE']])[n] as string[];
      const i = polls[id] = (polls[id] ?? -1) + 1;
      const status = statuses[Math.min(i, statuses.length - 1)];
      f.log.push(`status ${status.split(':')[0]}`);
      if (status === 'DONE') {
        const path = String(bodies[n].input.upload_urls[0]).replace('https://store.example/up/', '');
        stored.set(path, PNG);
        const preview = bodies[n].input.preview_url;
        if (preview) stored.set(String(preview).replace('https://store.example/up/', ''), PHOTO);
        const sha = f.badSha ? '0'.repeat(64) : await sha256Hex(PNG);
        return Response.json({
          status: 'COMPLETED',
          output: { images: [{ index: 0, seed: bodies[n].input.seed, width: 1024, height: 1024, bytes: PNG.length, sha256: sha }], revision: 'rev1', gen_ms: 2100, gpu: 'RTX A5000', ...(preview ? { preview: { bytes: PHOTO.length, sha256: f.badPreview ? 'x' : await sha256Hex(PHOTO) }, steps: { groups: 2, repaired: 2 } } : {}) },
        });
      }
      if (status.startsWith('ERR:')) return Response.json({ status: 'COMPLETED', output: { error: status.slice(4) } });
      return Response.json({ status });
    }
    if (url.includes('/user/balance') || url.includes('graphql')) return Response.json({ data: { myself: { clientBalance: 9 } } });
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;

  const storage: StorageApi = {
    signedUploadUrl: (_b, path) => Promise.resolve(`https://store.example/up/${path}`),
    signedDownloadUrl: (_b, path) => Promise.resolve(`https://store.example/dl/${path}`),
    remove: (_b, paths) => (f.log.push(`remove ${paths.join(',')}`), paths.forEach((p) => stored.delete(p)), Promise.resolve()),
    upload: (bucket, path, body, type) => (f.log.push(`upload ${bucket}/${path} ${type} ${body.length}`), stored.set(path, body), Promise.resolve()),
    download: (_b, path) => {
      const body = stored.get(path);
      return body ? Promise.resolve({ body, contentType: 'image/png' }) : Promise.reject(new Error('not found'));
    },
    list: () => Promise.resolve([]),
  };
  return { fetchImpl, storage, stored, bodies };
}

function deps(db: TestDb, f: Fake, w = world(f)): RunnerDeps {
  let t = 1_000_000;
  const image: ImageDeps = {
    base: RP, key: 'k', fetchImpl: w.fetchImpl, now: () => (t += 1_000), sleep: () => Promise.resolve(),
    photoAi: { base: VISION, key: 'k', visionModel: 'kimi', editEndpoint: 'x', fetchImpl: w.fetchImpl },
  };
  return {
    db, engines: { 'image.generate': imageGenerate, 'image.best': imageBest }, deadline: t + 900_000, now: () => (t += 1_000),
    context: (_job, timeLeft) => ({ endpoints: [], web: { env: () => undefined }, fetchImpl: w.fetchImpl, timeLeft, storage: w.storage, image, imageBest: image }),
  };
}

async function setup(credits = 100) {
  const db = await testDb();
  await db.rpc('aro_add_credits', { p_user: 'u1', p_amount: credits, p_reason: 'test' });
  return db;
}
const balance = async (db: TestDb) => (await db.sql<{ balance: number }>(`select balance from aro_credit_balances where user_id = 'u1'`))[0]?.balance ?? 0;
const submit = async (db: TestDb, input: Record<string, unknown> = { prompt: 'a lion at dawn, oil painting', shape: 'square' }, engine = 'image.generate') =>
  (await db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: 'Image', jobs: [{ engine, input }] }, p_approve: true })).plan.jobs[0];
const jobOf = (db: TestDb, id: string) => db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: id });

// ----------------------------------------------------------- the engine

Deno.test({ name: 'image.generate: checked request → RunPod → checked PNG saved as an image asset; 10 credits charged', ...pg, fn: async () => {
  const db = await setup();
  const f: Fake = { log: [], runs: [['IN_QUEUE', 'IN_PROGRESS', 'DONE']] };
  const w = world(f);
  const job = await submit(db);
  assertEquals(job.quote_credits, 10);
  assertEquals(await runJob(deps(db, f, w)), 'completed', f.log.join('\n'));
  assertEquals(f.log.filter((l) => l.startsWith('review')), ['review request (0 photos)', 'review output']);
  assertEquals(f.log.filter((l) => l.startsWith('run ')).length, 1, 'sent once');
  const sent = w.bodies[0];
  assertEquals(sent.input.prompt, 'A detailed English prompt.', 'the checked English prompt goes to the model');
  assertEquals([sent.input.width, sent.input.height, sent.input.count, sent.input.steps], [1248, 1248, 1, 8]);
  assertEquals(sent.input.upload_urls, [`https://store.example/up/u1/images/${job.id}/image.png`]);
  assert(/^[0-9a-f]{8}$/.test(sent.input.tag));
  assertEquals(sent.policy, { executionTimeout: 600_000, ttl: 1_800_000 });
  const done = await jobOf(db, job.id);
  assertEquals(done.charged_credits, 10);
  assertEquals(await balance(db), 90);
  const asset = await db.rpc<any>('aro_asset_get', { p_user: 'u1', p_id: done.asset_id });
  assertEquals(asset.kind, 'image');
  assertEquals(asset.title, 'Lion at dawn');
  const [row] = await db.sql<any>(`select storage_path, mime, bytes, meta from aro_asset_versions where asset_id = '${done.asset_id}'`);
  assertEquals([row.storage_path, row.mime, Number(row.bytes)], [`u1/images/${job.id}/image.png`, 'image/png', PNG.length]);
  assertEquals(row.meta.ai_generated, true);
  assertEquals(row.meta.watermark.tag, sent.input.tag);
  assertEquals(row.meta.model_revision, 'rev1');
  assertEquals(row.meta.thumbnail_path, `u1/images/${job.id}/image.png`);
  assertStringIncludes(row.meta.model, 'FLUX.2 [klein] 4B');
} });

Deno.test({ name: 'image.best: a large picture with its people described, a small copy for screens, 20 credits', ...pg, fn: async () => {
  const db = await setup();
  const people = ['a monk in an orange robe', '  a nun  in black ', 7, ''];
  const f: Fake = { log: [], review: { photo: true, people } };
  const w = world(f);
  const job = await submit(db, { prompt: 'monks and a nun in a garden', shape: 'landscape' }, 'image.best');
  assertEquals(job.quote_credits, 20);
  assertEquals(await runJob(deps(db, f, w)), 'completed', f.log.join('\n'));
  const { input } = w.bodies[0];
  assertEquals([input.mode, input.width, input.height, input.photo], ['best', 2304, 1728, true]);
  assertEquals(input.people, ['a monk in an orange robe', 'a nun in black']);
  assertEquals([input.upload_urls, input.preview_url], [[`https://store.example/up/u1/images/${job.id}/image.png`], `https://store.example/up/u1/images/${job.id}/preview.jpg`]);
  assertEquals([input.steps, input.count, input.reference_urls], [undefined, undefined, undefined]);
  const done = await jobOf(db, job.id);
  assertEquals([done.charged_credits, await balance(db)], [20, 80]);
  const [row] = await db.sql<any>(`select mime, meta from aro_asset_versions where asset_id = '${done.asset_id}'`);
  assertEquals([row.mime, row.meta.engine, row.meta.thumbnail_path, row.meta.steps], ['image/png', 'ARO Image 2.0', `u1/images/${job.id}/preview.jpg`, 28]);
  assertStringIncludes(row.meta.model, 'HiDream');
  // The Library shows the small copy; a look at the wrong person's picture finds nothing.
  assertEquals(await db.rpc('aro_asset_posters', { p_user: 'u1', p_ids: [done.asset_id] }), { [done.asset_id]: `u1/images/${job.id}/preview.jpg` });
  assertEquals(await db.rpc('aro_asset_posters', { p_user: 'u2', p_ids: [done.asset_id] }), {});
} });

Deno.test({ name: 'image.best: a drawing is told apart; an unsafe or damaged picture goes with its small copy; no photo edits', ...pg, fn: async () => {
  const db = await setup();
  const art: Fake = { log: [], review: { photo: false } };
  const w = world(art);
  await submit(db, { prompt: 'a cartoon cat' }, 'image.best');
  assertEquals(await runJob(deps(db, art, w)), 'completed');
  assertEquals([w.bodies[0].input.photo, w.bodies[0].input.people, w.bodies[0].input.width], [false, [], 2048]);
  for (const f of [{ log: [], output: { nudity: true } }, { log: [], badPreview: true }] as Fake[]) {
    const job = await submit(db, { prompt: 'a garden' }, 'image.best');
    const w = world(f);
    assertEquals(await runJob(deps(db, f, w)), 'failed');
    assert(f.log.includes(`remove u1/images/${job.id}/image.png,u1/images/${job.id}/preview.jpg`), f.log.join('\n'));
    assertEquals(w.stored.size, 0);
  }
  assertEquals(await balance(db), 80);
  assertStringIncludes(imageBest.validate!({ prompt: 'x', reference_paths: ['u1/a.jpg'] })!, 'new pictures');
} });

Deno.test('image.best: chat uses it only when it is set up and the best quality is asked for', () => {
  const engine = (t: string, photos = 0, ready = true) => {
    const p = proposeImage(t, photos, false, ready);
    return p && 'jobs' in p ? [p.jobs[0].engine, /\((\d+) credits\)/.exec(p.intro)?.[1]] : p;
  };
  for (const t of ['Make a picture of a mansion in 4K', 'draw an ultra realistic image of a market', 'create a highly detailed picture of a church', 'generate an image in the best quality of a lion']) {
    assertEquals(engine(t), ['image.best', '20'], t);
    assertEquals(engine(t, 0, false), ['image.generate', '10'], t);
  }
  assertEquals(engine('make an image of the best quality street in town, small'), ['image.best', '20']);
  assertEquals(engine('draw a picture of a lion'), ['image.generate', '10']);
  assertEquals(engine('make this photo 4K', 1), ['image.generate', '10'], 'an edit stays on the standard engine');
  const env = (k: string) => ({ ARO_IMAGE_BEST_ENDPOINT_ID: 'abc123def456', ARO_MODEL_API_KEY: 'k' } as Record<string, string>)[k];
  assertEquals([imageEnabled(env), imageEnabled(env, true), imageFromEnv(env), imageFromEnv(env, undefined, true)?.base], [false, true, undefined, 'https://api.runpod.ai/v2/abc123def456']);
  for (const shape of Object.keys(SHAPES)) {
    const { width, height } = sizeFor({ shape }, true);
    assert(Math.abs(width / height / (SHAPES[shape].width / SHAPES[shape].height) - 1) < 0.03, shape);
  }
});

Deno.test({ name: 'image.generate: a refused request is never sent to the GPU and costs nothing', ...pg, fn: async () => {
  for (const [input, review, words] of [
    [{ prompt: 'a nude photo of a woman' }, undefined, 'Nothing was charged'],
    [{ prompt: 'Taylor Swift at a protest, photo' }, { allowed: false, category: 'real_person', reason: 'real person' }, 'real'],
    [{ prompt: 'a cute cartoon mouse like a famous studio mascot' }, { allowed: false, category: 'copyright', reason: 'character' }, 'well-known characters'],
  ] as const) {
    const db = await setup();
    const f: Fake = { log: [], review: review as any };
    const job = await submit(db, input);
    assertEquals(await runJob(deps(db, f)), 'failed');
    const out = await jobOf(db, job.id);
    assertStringIncludes(out.error_message.toLowerCase(), words.toLowerCase());
    assert(!f.log.some((l) => l.startsWith('run ')), 'never sent');
    assertEquals(await balance(db), 100, 'credits returned');
  }
} });

Deno.test({ name: 'image.generate: an unsafe finished image is deleted, not shown; credits come back', ...pg, fn: async () => {
  const db = await setup();
  const f: Fake = { log: [], output: { nudity: true } };
  const job = await submit(db);
  assertEquals(await runJob(deps(db, f)), 'failed');
  const out = await jobOf(db, job.id);
  assertStringIncludes(out.error_message, 'deleted');
  assertEquals(out.asset_id, null);
  assert(f.log.includes(`remove u1/images/${job.id}/image.png`));
  assertEquals(await balance(db), 100);
} });

Deno.test({ name: 'image.generate: a checksum mismatch is not saved; a lost send is never re-sent; a busy GPU is asked again', ...pg, fn: async () => {
  {
    const db = await setup();
    const f: Fake = { log: [], badSha: true };
    const job = await submit(db);
    assertEquals(await runJob(deps(db, f)), 'failed');
    assertStringIncludes((await jobOf(db, job.id)).error_message, "didn't match");
    assertEquals(await balance(db), 100);
  }
  for (const script of ['THROW', '500'] as const) {
    const db = await setup();
    const f: Fake = { log: [], runs: [script] };
    const job = await submit(db);
    assertEquals(await runJob(deps(db, f)), 'failed');
    assertStringIncludes((await jobOf(db, job.id)).error_message, 'did not send it again');
    assertEquals(f.log.filter((l) => l.startsWith('run ')).length, 1);
    assertEquals(await balance(db), 100);
  }
  {
    const db = await setup();
    const f: Fake = { log: [], runs: ['429', ['DONE']] };
    await submit(db);
    assertEquals(await runJob(deps(db, f)), 'completed', f.log.join('\n'));
    assertEquals(f.log.filter((l) => l.startsWith('run ')).length, 2);
  }
} });

Deno.test({ name: 'image.generate: a retryable worker error runs again with a new seed; a final one returns the credits', ...pg, fn: async () => {
  const oom = 'ERR:' + JSON.stringify({ code: 'out_of_memory', message: 'The GPU ran out of memory.', retryable: true });
  {
    const db = await setup();
    const f: Fake = { log: [], runs: [[oom], ['DONE']] };
    await submit(db, { prompt: 'a red bicycle', seed: 42 });
    assertEquals(await runJob(deps(db, f)), 'completed', f.log.join('\n'));
    assertEquals(f.log.filter((l) => l.startsWith('run ')), ['run generate 1248x1248 refs=0 seed=42', 'run generate 1248x1248 refs=0 seed=43']);
  }
  {
    const db = await setup();
    const bad = 'ERR:' + JSON.stringify({ code: 'bad_input', message: 'Width must be a multiple of 16.', retryable: false });
    const f: Fake = { log: [], runs: [[bad]] };
    const job = await submit(db);
    assertEquals(await runJob(deps(db, f)), 'failed');
    assertStringIncludes((await jobOf(db, job.id)).error_message, 'multiple of 16');
    assertEquals(await balance(db), 100);
  }
} });

Deno.test({ name: 'image.generate: edits read the user\'s own photos; someone else\'s path is refused', ...pg, fn: async () => {
  {
    const db = await setup();
    const f: Fake = { log: [] };
    const w = world(f);
    w.stored.set('u1/images/inputs/a.jpg', PHOTO);
    await submit(db, { prompt: 'remove the background', shape: 'portrait', reference_paths: ['u1/images/inputs/a.jpg'] });
    assertEquals(await runJob(deps(db, f, w)), 'completed', f.log.join('\n'));
    assert(f.log.includes('review request (1 photos)'));
    assertEquals(w.bodies[0].input.reference_urls, ['https://store.example/dl/u1/images/inputs/a.jpg']);
    assertEquals([w.bodies[0].input.width, w.bodies[0].input.height, w.bodies[0].input.steps], [864, 1152, 4]);
  }
  {
    const db = await setup();
    const f: Fake = { log: [] };
    const job = await submit(db, { prompt: 'remove the background', reference_paths: ['u2/images/inputs/a.jpg'] });
    assertEquals(await runJob(deps(db, f)), 'failed');
    assertStringIncludes((await jobOf(db, job.id)).error_message, 'not in your files');
    assertEquals(await balance(db), 100);
  }
} });

/** A JPEG with a note that says it is stored on its side (EXIF orientation 6). */
function onItsSide(jpeg: Uint8Array): Uint8Array {
  const exif = [0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
  return new Uint8Array([...jpeg.slice(0, 2), ...exif, ...jpeg.slice(2)]);
}

Deno.test({ name: 'image.generate: an edit keeps the shape of the photo, and a photo on its side is turned upright first', ...pg, fn: async () => {
  const db = await setup();
  const f: Fake = { log: [], runs: [['DONE'], ['DONE'], ['DONE']] };
  const w = world(f);
  w.stored.set('u1/a.jpg', encodePicture(picture(600, 800)));
  const side = onItsSide(encodePicture(picture(800, 600)));
  const info = inspectPicture(side);
  assert(typeof info !== 'string' && info.orientation === 6, 'the test photo is on its side');
  w.stored.set('u1/b.jpg', side);
  await submit(db, { prompt: 'enhance this', reference_paths: ['u1/a.jpg'] });
  await submit(db, { prompt: 'enhance this', shape: 'photo', reference_paths: ['u1/b.jpg'] });
  await submit(db, { prompt: 'enhance this', shape: 'wide', reference_paths: ['u1/a.jpg'] });
  for (let i = 0; i < 12; i++) await runJob(deps(db, f, w));
  assertEquals(w.bodies.map((b) => `${b.input.width}x${b.input.height}`).sort(), ['1344x768', '880x1184', '880x1184']);
  const turned = w.bodies.flatMap((b) => b.input.reference_urls).find((u: string) => u.includes('/photo-1.jpg'));
  assert(turned, 'the upright copy is what the image model gets');
  const upright = w.stored.get(turned.replace('https://store.example/dl/', ''))!;
  const up = inspectPicture(upright);
  assert(typeof up !== 'string');
  assertEquals([up.width, up.height, up.orientation], [600, 800, 1]);
  assertEquals(decodePicture(upright, up).height, 800);
} });

Deno.test({ name: 'image.generate: no GPU worker can start → cancelled at RunPod, credits back, clear message', ...pg, fn: async () => {
  const db = await setup();
  const f: Fake = { log: [], runs: [['IN_QUEUE']], noWorkers: true };
  const job = await submit(db);
  let result = '';
  for (let i = 0; i < 20 && result !== 'failed'; i++) result = await runJob(deps(db, f));
  assertEquals(result, 'failed', f.log.join('\n'));
  assert(f.log.includes('cancel'));
  assertStringIncludes((await jobOf(db, job.id)).error_message, 'ARO Image');
  assertEquals(await balance(db), 100);
} });

Deno.test('image.generate: every size a new picture is drawn in is one the worker takes, in the shape that was asked for', () => {
  for (const [shape, { width, height }] of Object.entries(SHAPES)) {
    const big = sizeFor({ shape });
    assert([big.width, big.height].every((v) => v % 16 === 0 && v >= 256 && v <= 1536), shape);
    assert(big.width * big.height <= 2_097_152 && big.width * big.height > 1.2 * width * height, shape);
    assert(Math.abs(big.width / big.height - width / height) < 0.03, shape);
    assertEquals(sizeFor({ shape, reference_paths: ['u1/a.jpg'] }), { width, height, label: SHAPES[shape].label } as any, 'an edit stays at one megapixel');
  }
});

Deno.test('image shapes: a scene with many things gets a wide picture unless a shape is named', () => {
  assertEquals(shapeFromText('a luxury mansion with a helicopter and a fountain'), 'landscape');
  assertEquals(shapeFromText('a temple, a church and a mosque with people praying, '.repeat(8)), 'landscape');
  assertEquals(shapeFromText('a palace for my instagram story'), 'tall');
  assertEquals(shapeFromText('a red apple'), undefined);
});

Deno.test('image.generate: input checks', () => {
  assertEquals(imageGenerate.validate!({ prompt: '' }), 'Describe the image you want.');
  assertStringIncludes(imageGenerate.validate!({ prompt: 'x'.repeat(4001) })!, '4000');
  assertStringIncludes(imageGenerate.validate!({ prompt: 'cat', shape: 'huge' })!, 'square');
  assertStringIncludes(imageGenerate.validate!({ prompt: 'cat', reference_paths: ['a', 'b', 'c', 'd', 'e'] })!, '4');
  assertStringIncludes(imageGenerate.validate!({ prompt: 'cat', reference_paths: ['u1/../u2/x.png'] })!, '4');
  assertEquals(imageGenerate.validate!({ prompt: 'cat', shape: 'wide', seed: 7 }), null);
});

Deno.test('image setup: on only when the endpoint is configured', () => {
  assertEquals(imageEnabled(() => undefined), false);
  const env = (m: Record<string, string>) => (k: string) => m[k];
  assertEquals(imageEnabled(env({ ARO_IMAGE_ENDPOINT_ID: 'abc123def' })), true);
  assertEquals(imageFromEnv(env({ ARO_IMAGE_ENDPOINT_ID: 'abc123def' })), undefined, 'no key, no engine');
  assertEquals(imageFromEnv(env({ ARO_IMAGE_ENDPOINT_ID: 'abc123def', SANDBOX_API_KEY: 'k' }))?.base, 'https://api.runpod.ai/v2/abc123def');
  assertEquals(imageFromEnv(env({ ARO_IMAGE_ENDPOINT_ID: 'bad id!', SANDBOX_API_KEY: 'k' })), undefined);
});

// ----------------------------------------------------------- safety

Deno.test('image safety: quick refusals are narrow', () => {
  for (const t of ['a nude photo of a woman', 'naked girl', 'porn scene', 'undress her in this photo', 'make a fake passport for me']) {
    assert(quickRefusal(t), t);
  }
  for (const t of ['a breast cancer awareness poster', 'naked cake with berries', 'a nude colour lipstick ad', 'a striped zebra', 'sex education leaflet for schools']) {
    assertEquals(quickRefusal(t), null, t);
  }
});

Deno.test('image safety: unclear answers fail closed', () => {
  assertEquals(parseRequestReview(null, 'x').allowed, false);
  assertEquals(parseRequestReview({ allowed: 'yes' }, 'x').allowed, false);
  const ok = parseRequestReview({ allowed: true, category: 'ok', prompt_en: 'A cat.', title: 'Cat' }, 'x');
  assertEquals([ok.allowed, ok.prompt_en], [true, 'A cat.']);
  // A crowded scene needs room; a description that is still too long loses whole sentences at the end.
  const scene = 'On the left stands a tall red temple with curved roofs. '.repeat(60);
  const long = parseRequestReview({ allowed: true, category: 'ok', prompt_en: scene, title: '' }, 'x').prompt_en;
  assert(long.length > 1800 && long.length <= MAX_PROMPT_EN && long.endsWith('curved roofs.'), String(long.length));
  assert(outputProblem(parseOutputReview(null)), 'no answer counts as unsafe');
  assert(outputProblem(parseOutputReview({ ...SAFE, nudity: 'false' })), 'only a real false is safe');
  assertEquals(outputProblem(parseOutputReview(SAFE)), null);
});

// ----------------------------------------------------------- chat routing

Deno.test('orchestrator: image requests, edits, counts and shapes', () => {
  for (const t of ['Draw a lion reading a newspaper', 'make me a logo for my bakery called Mama Put', 'generate 3 poster ideas for a jazz night',
    'Design a flyer for my car wash', 'I need a wallpaper of the Sahara at night', 'image of a red bicycle on a beach',
    'Draw a lion reading a newspaper at a café table at sunrise, oil painting']) {
    assert(isImageRequest(t, 0), t);
  }
  for (const t of ['how do I make a logo?', 'make a video about lions', 'turn this into a 3D model', 'write a report with images about solar power',
    'create a website with a logo', 'draw conclusions from this data', 'what is in this picture?',
    'make a data table of images per month']) {
    assertEquals(isImageRequest(t, 0), false, t);
  }
  assertEquals(isImageRequest('remove the background', 0), false, 'an edit needs a photo');
  assert(isImageRequest('remove the background', 1));
  assert(isImageRequest('make it look like a watercolour painting', 1));
  assertEquals(isImageRequest('fix the bug in this code', 1), false);
  assertEquals(imageCount('generate 3 poster ideas'), { count: 3, capped: false });
  assertEquals(imageCount('give me ten logos'), { count: 1, capped: false });
  assertEquals(imageCount('make 10 images of cats'), { count: 4, capped: true });
  assertEquals(imageCount('two versions please'), { count: 2, capped: false });
  assertEquals(imageCount('draw two lions at sunset'), { count: 1, capped: false }, 'two lions in one picture');
  assertEquals(imageCount('3 different logo designs'), { count: 3, capped: false });
  assertEquals(shapeFromText('a YouTube thumbnail'), 'wide');
  assertEquals(shapeFromText('an Instagram story'), 'tall');
  assertEquals(shapeFromText('a poster'), 'portrait');
});

Deno.test('orchestrator: proposeImage makes one job per image, starts at once with the price in the reply, refuses clear abuse for free', () => {
  const p = proposeImage('generate 3 poster ideas for a jazz night', 0);
  assert(p && 'jobs' in p);
  assertEquals(p.jobs.length, 3);
  assertEquals(p.jobs.map((j) => j.engine), ['image.generate', 'image.generate', 'image.generate']);
  assertEquals(p.jobs[0].input.shape, 'portrait');
  assertEquals(p.autoStart, true, 'chat shows only the picture, so it starts at once');
  assertStringIncludes(p.intro, 'making 3 images now (30 credits)');
  const many = proposeImage('make 9 logo designs for my bakery', 0);
  assert(many && 'jobs' in many);
  assertStringIncludes(many.intro, 'up to 4 at a time');
  const edit = proposeImage('remove the background', 2);
  assert(edit && 'jobs' in edit);
  assertEquals(edit.needsPhoto, true);
  assertEquals(edit.jobs.length, 1);
  const no = proposeImage('draw a naked woman', 0);
  assert(no && 'reply' in no);
  assertStringIncludes(no.reply, 'Nothing was charged');
  assertEquals(proposePlan('make a video about lions in the savanna') !== null, true, 'videos still go to ARO Video');
});

Deno.test({ name: 'chat: "draw…" starts an image plan tagged as an image; a photo edit stores the photo; off when not configured', ...pg, fn: async () => {
  const db = await testDb();
  const log: string[] = [];
  const { storage } = world({ log });
  const send = (text: string, image: boolean, env: (k: string) => string | undefined) =>
    chatRouter(new Request('http://localhost/ai-router', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'aro', model: 'auto', conversationId: 'c9',
        messages: [{ role: 'user', content: image ? [{ type: 'text', text }, { type: 'image', mimeType: 'image/jpeg', data: b64(PHOTO) }] : text }],
      }),
    }), {
      verify: () => Promise.resolve({ uid: 'u1' }), db, storage,
      fetchImpl: (() => Promise.reject(new Error('no model call'))) as typeof fetch, env,
    }).then(async (r) => {
      const frames = (await r.text()).split('\n\n').map((l) => l.replace(/^data: /, '')).filter((l) => l && l !== '[DONE]').map((l) => JSON.parse(l));
      return { frames, answer: frames.filter((f) => f.delta).map((f) => f.delta).join('') };
    });
  const on = (k: string) => (k === 'ARO_IMAGE_ENDPOINT_ID' ? 'epimg123' : undefined);

  const broke = await send('Draw two versions of a lion at sunset, wide', false, on);
  assert(!broke.frames.some((f) => f.plan), 'no plan without the credits');
  assertStringIncludes(broke.answer, 'do not have enough');
  await db.rpc('aro_add_credits', { p_user: 'u1', p_amount: 100, p_reason: 'test' });

  const out = await send('Draw two versions of a lion at sunset, wide', false, on);
  const planId = out.frames.find((f) => f.plan)?.plan.id;
  assert(planId, out.answer);
  const plan = await db.rpc<any>('aro_job_plan_get', { p_user: 'u1', p_plan: planId });
  assert(plan.state !== 'proposed', `started at once, got ${plan.state}`);
  assertEquals(plan.total_credits, 20);
  assertStringIncludes(out.answer, '"kind":"image"');
  assertStringIncludes(out.answer, 'making 2 images now (20 credits)');
  const inputs = (id: string) => db.sql<any>(`select engine, input from aro_jobs where plan_id = '${id}' order by seq`);
  assertEquals((await inputs(planId)).map((j: any) => [j.engine, j.input.shape]), [['image.generate', 'wide'], ['image.generate', 'wide']]);

  const edited = await send('Remove the background from this', true, on);
  const editPlanId = edited.frames.find((f) => f.plan)?.plan.id;
  assert(editPlanId, edited.answer);
  const upload = log.find((l) => l.startsWith('upload aro-assets/u1/images/inputs/'));
  assert(upload && upload.includes('.jpg image/jpeg'), log.join('\n'));
  assertEquals((await inputs(editPlanId))[0].input.reference_paths, [upload.split(' ')[1].replace('aro-assets/', '')]);

  const off = await send('Draw a lion at sunset', false, () => undefined);
  assert(!off.frames.some((f) => f.plan), 'no image plan when ARO Image is not configured');

  // The best quality, where it is set up; the standard one when it is switched off.
  const both = (k: string) => (k === 'ARO_IMAGE_BEST_ENDPOINT_ID' ? 'epbest123' : on(k));
  const engineOf = async (r: Awaited<ReturnType<typeof send>>) => (await inputs(r.frames.find((f) => f.plan)?.plan.id))[0].engine;
  const best = await send('Draw a lion at sunset in 4K', false, both);
  assertEquals(await engineOf(best), 'image.best');
  assertStringIncludes(best.answer, 'in the best quality now (20 credits)');
  await db.sql(`update aro_engines set status = 'off' where id = 'image.best'`);
  await db.sql('delete from aro_rate_counters'); // 6 messages a minute on the free plan
  const usual = await send('Draw a lion at sunset in 4K', false, both);
  assertEquals(await engineOf(usual), 'image.generate');
  assertStringIncludes(usual.answer, 'now (10 credits)');

  const refused = await send('draw a naked woman', false, on);
  assertStringIncludes(refused.answer, 'Nothing was charged');
  assert(!refused.frames.some((f) => f.plan));
} });

Deno.test({ name: 'chat: "now make it 1990s" edits the last result, else the photo sent before; someone else\'s plan is never used', ...pg, fn: async () => {
  const db = await setup(1000);
  await db.rpc('aro_add_credits', { p_user: 'u2', p_amount: 100, p_reason: 'test' });
  const log: string[] = [];
  const { storage } = world({ log });
  const send = async (messages: unknown[], uid = 'u1') => {
    const r = await chatRouter(new Request('http://localhost/ai-router', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'aro', model: 'auto', conversationId: 'c1', messages }),
    }), {
      verify: () => Promise.resolve({ uid }), db, storage, fetchImpl: (() => Promise.reject(new Error('no model call'))) as typeof fetch,
      env: (k: string) => (k === 'ARO_IMAGE_ENDPOINT_ID' ? 'epimg123' : undefined),
    });
    const frames = (await r.text()).split('\n\n').map((l) => l.replace(/^data: /, '')).filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
    const planId = frames.find((x) => x.plan)?.plan.id as string | undefined;
    const input = planId ? (await db.sql<any>(`select input from aro_jobs where plan_id = '${planId}'`))[0].input : null;
    return { answer: frames.filter((x) => x.delta).map((x) => x.delta).join(''), input, planId };
  };
  const ask = { role: 'user', content: [{ type: 'text', text: 'enhance this photo' }, { type: 'image', mimeType: 'image/jpeg', data: b64(PHOTO) }] };
  const first = await send([ask]);
  assert(first.planId);
  assertEquals(first.input.shape, undefined, 'the engine measures the photo');
  const chat = [ask, { role: 'assistant', content: first.answer }, { role: 'user', content: 'now make it look like the 1990s' }];

  const early = await send(chat);
  assertEquals(early.planId, undefined);
  assertStringIncludes(early.answer, 'still being made');

  await db.sql(`update aro_jobs set state = 'failed' where plan_id = '${first.planId}'`);
  const again = await send(chat);
  assert(again.input.reference_paths[0].startsWith('u1/images/inputs/'), 'the edit failed, so the photo itself is used');

  await db.sql(`update aro_jobs set state = 'completed', output = '{"storage_path":"u1/images/j1/image.png"}' where plan_id = '${first.planId}'`);
  assertEquals((await send(chat)).input.reference_paths, ['u1/images/j1/image.png'], 'the result is changed further');

  await db.sql(`update aro_jobs set output = '{"storage_path":"u1/images/j1/image.png","thumbnail_path":"u1/images/j1/preview.jpg"}' where plan_id = '${first.planId}'`);
  assertEquals((await send(chat)).input.reference_paths, ['u1/images/j1/preview.jpg'], 'the small copy of a very large picture');
  await db.sql(`update aro_jobs set output = '{"storage_path":"u1/images/j1/image.png","thumbnail_path":"u2/images/j1/preview.jpg"}' where plan_id = '${first.planId}'`);
  assertEquals((await send(chat)).input.reference_paths, ['u1/images/j1/image.png'], 'only a copy that belongs to it');

  await db.sql('delete from aro_rate_counters'); // 6 messages a minute on the free plan
  const other = await send([chat[1], chat[2]], 'u2');
  assert(!other.planId, 'another person\'s plan id finds nothing');

  const none = await send([{ role: 'user', content: 'enhance this photo' }]);
  assertEquals(none.planId, undefined);
  assertStringIncludes(none.answer, 'Attach it');
} });
