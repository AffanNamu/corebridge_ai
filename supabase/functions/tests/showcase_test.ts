// ARO Showcase (video.showcase): a 3D model filmed like a car advert, with the wheels found and rigged in the sandbox.

import { assert, assertEquals, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';
import {
  blurFor,
  estimateShowcaseMinutes,
  planShowcaseChunks,
  secondsPerPass,
  showcaseEnabled,
  showcaseSettings,
  showcaseSize,
} from '../_shared/showcase.ts';
import { pickModel, propose3d, proposePlan, proposeShowcase } from '../_shared/orchestrator.ts';
import { clock, showcaseFilm, showcaseModel, showcasePaths, showcaseSong } from '../aro-jobs/showcase_engine.ts';
import { runJob, type RunnerDeps } from '../aro-jobs/runner.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };

Deno.test('showcase settings: look, motion, camera, length, shape, paint and speed come from the words', () => {
  const s = showcaseSettings({}, 'make a video of a red sports car driving fast at sunset, vertical for TikTok, 12 seconds');
  assertEquals([s.style, s.motion, s.camera, s.seconds, s.aspect, s.paint, s.speed], ['sunset', 'drive', 'track', 12, '9:16', '#b3120f', 24]);
  assertEquals(showcaseSize(s), { width: 720, height: 1280 });
  const t = showcaseSettings({}, 'a 360 turntable video of my 3D model in a white studio');
  assertEquals([t.style, t.motion], ['studio', 'turntable']);
  assertEquals(showcaseSettings({}, 'a car cruising at night, side view').style, 'night');
  assertEquals(showcaseSettings({}, 'a car cruising at night, side view').camera, 'side');
  assertEquals(showcaseSettings({}, 'follow the car from behind on a sunny highway').camera, 'chase');
  assertEquals(showcaseSettings({}, 'follow the car from behind on a sunny highway').style, 'day');
  assertEquals(showcaseSettings({}, 'a turntable video of my truck').style, 'studio', 'a turntable defaults to the studio');
  assertEquals(showcaseSettings({}, 'a car driving').style, 'sunset', 'a drive defaults to sunset');
  // a colour is paint only when it names the car's colour
  assertEquals(showcaseSettings({}, 'a car driving under a blue sky').paint, '');
  assertEquals(showcaseSettings({}, 'my white pickup truck on the road').paint, '#ecece8');
  // limits and the input's own settings win
  assertEquals(showcaseSettings({}, 'a 2 minute film of a car').seconds, 30);
  assertEquals(showcaseSettings({ seconds: 2 }).seconds, 4);
  assertEquals(showcaseSettings({ style: 'night', motion: 'drive', paint: '#123456', seconds: 6 }, 'sunset turntable red car').style, 'night');
  assertEquals(showcaseSettings({}, 'a car film called "Kano Nights"').title, 'Kano Nights');
  assertEquals(showcaseSize(showcaseSettings({}, 'a 1080p video of a car driving')), { width: 1920, height: 1080 });
});

Deno.test('showcase settings: a music video cuts between angles in a city at night; streets and towers are the city', () => {
  const mv = showcaseSettings({}, 'make a music video for my new single with a Lamborghini');
  assertEquals([mv.musicVideo, mv.camera, mv.scene, mv.style, mv.seconds], [true, 'cuts', 'city', 'night', 15]);
  assertEquals(showcaseSettings({}, 'a music video for my song with a car, at sunset').style, 'sunset', 'the look asked for wins');
  assertEquals(showcaseSettings({}, 'a car cruising downtown between skyscrapers').scene, 'city');
  assertEquals(showcaseSettings({}, 'a luxury car on the streets of Dubai').scene, 'city');
  assertEquals(showcaseSettings({}, 'a car driving on a coast road').scene, 'road');
  assertEquals(showcaseSettings({}, 'a car driving, shot from multiple angles').camera, 'cuts');
  assertEquals(showcaseSettings({}, 'a car driving at sunset').musicVideo, false);
  assertEquals(clock(107.6), '1:48');
  assertEquals(clock(59.6), '1:00');
});

Deno.test('showcase timing: measured on the sandbox, chunks cover every frame once and fit the time limit', () => {
  // Measured: a 6-second 720p film with motion blur 2 (288 passes) took 392 s on the sandbox's 4 vCPUs.
  assert(Math.abs(secondsPerPass(1280, 720) * 288 - 392) < 30);
  assertEquals(blurFor('drive'), 2);
  assertEquals(blurFor('turntable'), 1);
  const chunks = planShowcaseChunks(192, secondsPerPass(1280, 720) * 2);
  assertEquals(chunks[0][0], 0);
  assertEquals(chunks.at(-1)![1], 192);
  for (let i = 1; i < chunks.length; i++) assertEquals(chunks[i][0], chunks[i - 1][1]);
  for (const [a, b] of chunks) assert((b - a) * secondsPerPass(1280, 720) * 2 < 420, 'a chunk renders well inside 540 s');
  assertEquals(planShowcaseChunks(96, 0.5), [[0, 96]], 'a short render stays in one chunk');
  assertEquals(planShowcaseChunks(192, 2.6), [[0, 96], [96, 192]], 'a long one is shared by both workers');
  assert(planShowcaseChunks(480, 100).every(([a, b]) => b - a === 12), 'never fewer than 12 frames a chunk');
  // an 8-second 720p drive is in the Library in a few minutes; the longest 1080p film still well inside the hour
  const drive = showcaseSettings({}, 'a car driving at sunset');
  assert(estimateShowcaseMinutes(drive) <= 8, String(estimateShowcaseMinutes(drive)));
  assert(estimateShowcaseMinutes(showcaseSettings({ seconds: 20, quality: 'high', fps: 30 }, 'car driving')) < 50);
  assert(estimateShowcaseMinutes(showcaseSettings({}, 'turntable of my model')) < estimateShowcaseMinutes(drive));
});

const MODELS = [{ id: '11111111-1111-4111-8111-111111111111', title: 'Toyota Hilux from photo' }, { id: '22222222-2222-4222-8222-222222222222', title: 'Keke tricycle' }];

Deno.test('ARO picks the pipeline: a car film or the user\'s own model is filmed; the rest goes to Blender or motion design', () => {
  const on = { showcase: true, animation3d: true, models: MODELS };
  const car = proposePlan('Make a video of a red sports car driving at sunset', on)!;
  assertEquals(car.jobs[0].engine, 'video.showcase');
  assertEquals(car.jobs[0].input.library, 'concept_car');
  assert(car.autoStart);
  assertStringIncludes(car.notes.join(' '), 'CC BY 4.0');
  assertStringIncludes(car.notes.join(' '), 'not a particular make');

  const mine = proposePlan('Create a turntable video of my keke model', on)!;
  assertEquals(mine.jobs[0].engine, 'video.showcase');
  assertEquals(mine.jobs[0].input.from_assets, [MODELS[1].id], 'the model the request names');
  assertStringIncludes(mine.notes.join(' '), 'turntable instead of driving');
  assertEquals(proposePlan('make a video of my 3D model driving on a road', on)!.jobs[0].input.from_assets, [MODELS[0].id], 'else the newest');

  // a business about cars is a story to tell: motion design
  assertEquals(proposePlan('Make a promo video for my car wash business', on)!.jobs[0].engine, 'video.motion');
  // a bus and no model of it: ARO has no bus to film, so Blender builds the scene
  assertEquals(proposePlan('Make a 3D animation of a bus driving through Lagos', on)!.jobs[0].engine, 'video.blender');
  // people are never filmed by the 3D tools
  assertEquals(proposePlan('Make a video of a man driving a car at sunset', on)!.jobs[0].engine, 'video.motion');
  // "my model" without any model in the Library: not a showcase
  assert(proposePlan('Make a video of my 3D model spinning', { ...on, models: [] })?.jobs[0].engine !== 'video.showcase');
  // the flag off: as before
  assertEquals(proposePlan('Make a video of a red sports car driving at sunset', { animation3d: true })!.jobs[0].engine, 'video.motion');
  assertEquals(proposePlan('Make a realistic 3D animation of a sports car driving', { animation3d: true })!.jobs[0].engine, 'video.blender');
  assertEquals(proposePlan('Make a video of a red sports car driving at sunset')!.jobs[0].engine, 'video.motion');
  // scripts and questions are not films
  assertEquals(proposeShowcase('Write a script for a video of a car driving at sunset', MODELS), null);
  assertEquals(proposeShowcase('How do I make a video of a car driving?', MODELS), null);
  assertEquals(proposeShowcase('What car should I drive to work?', MODELS), null);
});

const SONGS = [{ id: '33333333-3333-4333-8333-333333333333', title: 'Gold Rush (final mix)' }, { id: '44444444-4444-4444-8444-444444444444', title: 'Lagos Nights' }];

Deno.test('ARO directs a music video: the car in the city, cuts, and the user\'s own song under it', () => {
  const on = { showcase: true, animation3d: true, models: MODELS, songs: SONGS };
  const mv = proposePlan('Make a music video for my song Lagos Nights with a Lamborghini driving through the city', on)!;
  assertEquals(mv.jobs[0].engine, 'video.showcase');
  assertEquals(mv.jobs[0].input.library, 'concept_car');
  assertEquals(mv.jobs[0].input.from_assets, [SONGS[1].id], 'the song the request names');
  const notes = mv.notes.join(' ');
  assertStringIncludes(notes, 'not the make you named', 'a brand is never shown, and ARO says so');
  assertStringIncludes(notes, 'six camera angles');
  assertStringIncludes(notes, 'through the city at night');
  assertStringIncludes(notes, 'not people');
  assertStringIncludes(notes, 'Soundtrack: your song "Lagos Nights"');
  assertStringIncludes(mv.title, 'Music video');
  // no song named: the newest; the user's own model with their song
  assertEquals(proposePlan('create a music video for my new single with a luxury car among skyscrapers', on)!.jobs[0].input.from_assets, [SONGS[0].id]);
  assertEquals(proposePlan('make a music video with my keke model', on)!.jobs[0].input.from_assets, [MODELS[1].id, SONGS[0].id]);
  // no song in the Library: the film is made and ARO says how to add one
  const silent = proposePlan('make a music video of a car for my song', { ...on, songs: [] })!;
  assertEquals(silent.jobs[0].input.from_assets, undefined);
  assertStringIncludes(silent.notes.join(' '), 'Add your song to your Library');
  // a car in the city without music: no song is looked up
  const city = proposePlan('make a video of a sports car driving downtown at night', on)!;
  assertEquals(city.jobs[0].input.from_assets, undefined);
  assertStringIncludes(city.summary, 'glass towers');
});

Deno.test('ARO builds buildings and places in Blender; property sales and people stay motion design', () => {
  const on = { showcase: true, animation3d: true, models: MODELS, songs: SONGS };
  const villa = proposePlan('Make a video tour of a luxury villa at sunset', on)!;
  assertEquals(villa.jobs[0].engine, 'video.blender');
  assertStringIncludes(villa.notes.join(' '), 'not a real address');
  assertStringIncludes(villa.notes.join(' '), 'Look: realistic');
  assertEquals(proposePlan('create a video of a modern skyscraper at night', on)!.jobs[0].engine, 'video.blender');
  assertEquals(proposePlan('make a promo video for my real estate agency with our prices', on)!.jobs[0].engine, 'video.motion');
  assertEquals(proposePlan('make a video of a woman walking into a hotel lobby', on)!.jobs[0].engine, 'video.motion');
  // Blender off: motion design, as before
  assertEquals(proposePlan('Make a video tour of a luxury villa at sunset', { showcase: true })!.jobs[0].engine, 'video.motion');
});

Deno.test('a turntable or film of "my 3D model" is not a request for a new model', () => {
  assertEquals(propose3d('a turntable of my 3D model', false), null);
  assertEquals(propose3d('showcase film of my 3D model please', true), null);
  assert(propose3d('make a 3D model of this truck', true));
  assertEquals(pickModel('my hilux', MODELS)?.id, MODELS[0].id);
  assertEquals(pickModel('my model', []), null);
});

Deno.test('showcase flag: needs ARO_SHOWCASE=on and the sandbox', () => {
  assertEquals(showcaseEnabled((n) => ({ ARO_SHOWCASE: 'on', SANDBOX_URL: 'https://s' } as Record<string, string>)[n]), true);
  assertEquals(showcaseEnabled((n) => ({ ARO_SHOWCASE: 'on' } as Record<string, string>)[n]), false);
  assertEquals(showcaseEnabled((n) => ({ SANDBOX_URL: 'https://s' } as Record<string, string>)[n]), false);
});

Deno.test('video.showcase input checks', () => {
  assertEquals(showcaseFilm.validate({ library: 'concept_car', brief: 'a car at sunset' }), null);
  assertEquals(showcaseFilm.validate({ from_assets: [MODELS[0].id] }), null);
  assertMatch(showcaseFilm.validate({ brief: 'a car' })!, /Choose a 3D model/);
  assertMatch(showcaseFilm.validate({ library: 'lambo' })!, /Unknown vehicle/);
  assertMatch(showcaseFilm.validate({ library: 'concept_car', seconds: 45 })!, /between 4 and 30/);
  assertMatch(showcaseFilm.validate({ library: 'concept_car', style: 'noir' })!, /sunset, day, night or studio/);
  assertMatch(showcaseFilm.validate({ library: 'concept_car', paint: 'red' })!, /#b3120f/);
  assertMatch(showcaseFilm.validate({ library: 'concept_car', title: 'x'.repeat(61) })!, /title/);
  // only a GLB in the user's own folder can be filmed
  const src = (path: string, kind = 'model3d') => ({ asset_id: 'a', version: 1, title: 'T', kind, text: null, storage_path: path, mime: 'model/gltf-binary' });
  assertEquals(showcaseModel({ userId: 'u1', input: {}, sources: [src('u1/3d/x/model.glb')] }), { path: 'u1/3d/x/model.glb', title: 'T', assetId: 'a' });
  assertEquals(showcaseModel({ userId: 'u1', input: {}, sources: [src('u2/3d/x/model.glb')] }), null);
  assertEquals(showcaseModel({ userId: 'u1', input: {}, sources: [src('u1/../u2/model.glb')] }), null);
  assertEquals(showcaseModel({ userId: 'u1', input: {}, sources: [src('u1/a.mp4', 'video')] }), null);
});

function fakeStorage(log: string[]): StorageApi {
  return {
    signedUploadUrl: (bucket, path) => (log.push(`sign ${bucket}/${path}`), Promise.resolve(`https://store.example/upload/${path}?token=t`)),
    signedDownloadUrl: (_b, path) => (log.push(`read ${path}`), Promise.resolve(`https://store.example/dl/${path}`)),
    remove: (_b, paths) => (log.push(`remove ${paths.join(',')}`), Promise.resolve()),
    upload: (_b, path, _body, type) => (log.push(`upload ${path} ${type}`), Promise.resolve()),
    download: () => Promise.resolve({ body: new Uint8Array(), contentType: 'application/octet-stream' }),
    list: () => Promise.resolve([]),
  };
}

interface Scenario {
  /** What the probe finds. */
  probe?: Record<string, unknown>;
  /** The frame a chunk reaches (default: its end). */
  chunk?: (start: number, end: number, n: number) => number;
}

const WHEELS = ['F_L', 'F_R', 'R_L', 'R_R'].map((n) => ({ name: `Wheel_${n}`, radius: 0.38 }));

/** The sandbox: the probe, the chunks and the join (each job: queued, then done). */
function world(log: string[], sc: Scenario = {}) {
  let ids = 0, chunks = 0;
  const jobs: Record<string, { input: any; polls: number; n: number }> = {};
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/run')) {
      const inp = JSON.parse(String(init?.body)).input;
      const id = `job-${++ids}-xyzw`;
      jobs[id] = { input: inp, polls: 0, n: inp.mode === 'showcase' && !inp.probe ? chunks++ : 0 };
      const model = inp.library ? `library ${inp.library}` : inp.glb_url ? `glb ${new URL(inp.glb_url).pathname.split('/dl/')[1]}` : '';
      if (inp.mode === 'showcase' && !inp.probe) log.push(`film ${inp.scene ?? 'road'} ${inp.camera}`);
      if (inp.mode === 'join_video' && inp.music_url) log.push(`music ${new URL(inp.music_url).pathname.split('/dl/')[1]} ${inp.music_start}`);
      log.push(inp.mode === 'join_video' ? `join ${inp.segment_urls.length}`
        : inp.probe ? `probe ${model} ${inp.motion}` : `chunk ${inp.frame_start}-${inp.frame_end} ${inp.width}x${inp.height} ${inp.motion} blur${inp.motion_blur}`);
      return Response.json({ id });
    }
    const job = jobs[url.split('/status/')[1]];
    if (job.polls++ === 0) return Response.json({ status: 'IN_QUEUE' });
    const ok = { exit_code: 0, timed_out: false, output: 'ok', duration_ms: 1 };
    const inp = job.input;
    if (inp.mode === 'join_video') {
      return Response.json({ status: 'COMPLETED', output: { ...ok, video: { seconds: 4, width: 1280, height: 720, bytes: 2_000_000, poster: true,
        ...(inp.music_url ? { music: { start: 107.6, seconds: 15 } } : {}) } } });
    }
    if (inp.probe) {
      return Response.json({ status: 'COMPLETED', output: { ...ok, showcase: {
        rigged: true, wheels: WHEELS, assumptions: ['the front axle steers'], notes: ['wheel F_L was turned 30 degrees in the model: straightened'],
        size_m: [1.9, 1.4, 4.4], poster: true, rig: true, motion: 'drive',
        ...(inp.library ? { credit: 'Car Concept by Eric Chadwick, CC BY 4.0' } : {}), ...sc.probe,
      } } });
    }
    const end = sc.chunk ? sc.chunk(inp.frame_start, inp.frame_end, job.n) : inp.frame_end;
    return Response.json({ status: 'COMPLETED', output: { ...ok, showcase: { frames: [inp.frame_start, end], bytes: 100_000 } } });
  }) as typeof fetch;
}

function deps(db: Awaited<ReturnType<typeof testDb>>, fetchImpl: typeof fetch, log: string[]): RunnerDeps {
  let t = 1_000_000;
  return {
    db, engines: { 'video.showcase': showcaseFilm }, deadline: t + 3_600_000, now: () => (t += 1_000),
    context: (_job, timeLeft) => ({
      endpoints: [], web: { env: () => undefined }, fetchImpl, timeLeft,
      sandbox: {
        env: (n: string) => ({ SANDBOX_URL: 'https://sandbox.example/v2/sb1', SANDBOX_API_KEY: 'k' } as Record<string, string>)[n],
        fetchImpl, now: () => (t += 1_000), sleep: () => Promise.resolve(),
      },
      storage: fakeStorage(log),
    }),
  };
}

async function setup() {
  const db = await testDb();
  await db.sql(`update aro_engines set status = 'live' where id = 'video.showcase'`);
  return db;
}
const submit = (db: Awaited<ReturnType<typeof testDb>>, input: Record<string, unknown>) =>
  db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: 'Film', jobs: [{ engine: 'video.showcase', input }] }, p_approve: true });

Deno.test({ name: 'video.showcase: shipped off until the new sandbox image is live', ...pg, fn: async () => {
  const db = await testDb();
  const out = await submit(db, { library: 'concept_car', brief: 'a car driving at sunset' });
  assert(!out?.plan, 'no plan while the engine is off');
} });

Deno.test({ name: 'video.showcase: checks and rigs the car, films chunks (re-queuing unfinished frames), joins, saves the MP4', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  // 8 s at 24 fps = 192 frames of 720p drive, shared by the two workers; the first chunk only reaches frame 60.
  const job = (await submit(db, { library: 'concept_car', brief: 'Make a video of a red sports car driving at sunset' })).plan.jobs[0];
  const fetchImpl = world(log, { chunk: (start, end, n) => (n === 0 ? 60 : end) });
  assertEquals(await runJob(deps(db, fetchImpl, log)), 'completed');
  const steps = log.filter((l) => /^(probe|chunk|join)/.test(l));
  assertEquals(steps, ['probe library concept_car drive', 'chunk 0-96 1280x720 drive blur2', 'chunk 96-192 1280x720 drive blur2', 'chunk 60-96 1280x720 drive blur2', 'join 3']);
  const paths = showcasePaths({ id: job.id, userId: 'u1' });
  const all = log.join('\n');
  for (const p of [paths.video, paths.poster, paths.rig, paths.probe]) assertStringIncludes(all, `sign aro-assets/${p}`);
  const removed = log.find((l) => l.startsWith('remove'))!;
  assertEquals(removed.split(',').filter((p) => p.includes('/seg-')).length, 3);
  assertStringIncludes(removed, paths.probe);

  const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  assertEquals(done.output.engine, 'ARO Showcase 1.0');
  assertStringIncludes(done.output.summary, '4 wheels rigged');
  const [row] = await db.sql<any>(`select storage_path, mime, meta from aro_asset_versions where asset_id = '${done.asset_id}'`);
  assertEquals([row.storage_path, row.mime], [paths.video, 'video/mp4']);
  assertEquals([row.meta.motion, row.meta.style, row.meta.frames, row.meta.chunks, row.meta.library_model], ['drive', 'sunset', 192, 3, 'concept_car']);
  assertEquals(row.meta.rig, { rigged: true, wheels: 4, rigged_model_path: paths.rig });
  assertStringIncludes(row.meta.credit, 'CC BY 4.0');
  assert(row.meta.notes.some((n: string) => n.includes('Keep this credit')));
  assertEquals(row.meta.label, 'Made with ARO 3D');
} });

Deno.test({ name: 'video.showcase: the user\'s own model, wheels joined to the body, is filmed on a turntable', ...pg, fn: async () => {
  const db = await setup();
  const saved = await db.rpc<any>('aro_asset_save', { p_user: 'u1', p: {
    kind: 'model3d', title: 'Hilux from photo', source: 'job',
    version: { storage_bucket: 'aro-assets', storage_path: 'u1/3d/abc/model.glb', mime: 'model/gltf-binary', bytes: 9_000 },
  } });
  const log: string[] = [];
  const job = (await submit(db, { from_assets: [saved.asset.id], brief: 'Make a video of my 3D model driving at night, 4 seconds' })).plan.jobs[0];
  const fetchImpl = world(log, { probe: { rigged: false, wheels: [], notes: ['no separate wheels were found'], rig: false } });
  assertEquals(await runJob(deps(db, fetchImpl, log)), 'completed');
  const steps = log.filter((l) => /^(probe|chunk|join)/.test(l));
  assertEquals(steps, ['probe glb u1/3d/abc/model.glb drive', 'chunk 0-48 1280x720 turntable blur1', 'chunk 48-96 1280x720 turntable blur1', 'join 2']);
  const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  const [row] = await db.sql<any>(`select meta from aro_asset_versions where asset_id = '${done.asset_id}'`);
  assertEquals([row.meta.motion, row.meta.style, row.meta.model_asset], ['turntable', 'night', saved.asset.id]);
  assertEquals(row.meta.rig, { rigged: false, wheels: 0 });
  assert(row.meta.notes.some((n: string) => n.includes('shown on a turntable instead of driving')));
  assertEquals(row.meta.credit, undefined);
} });

Deno.test({ name: 'video.showcase: another user\'s model is never filmed', ...pg, fn: async () => {
  const db = await setup();
  const saved = await db.rpc<any>('aro_asset_save', { p_user: 'u2', p: {
    kind: 'model3d', title: 'Not mine', source: 'job',
    version: { storage_bucket: 'aro-assets', storage_path: 'u2/3d/abc/model.glb', mime: 'model/gltf-binary', bytes: 9_000 },
  } });
  const log: string[] = [];
  const job = (await submit(db, { from_assets: [saved.asset.id], brief: 'a turntable video of my model' })).plan.jobs[0];
  assertEquals(await runJob(deps(db, world(log), log)), 'failed');
  assertEquals(log.filter((l) => l.startsWith('probe')), []);
  const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  assertMatch(String(done.error ?? done.last_error ?? JSON.stringify(done)), /no 3D model/);
} });

Deno.test({ name: 'video.showcase: a music video films the city with cuts and lays the user\'s song under it', ...pg, fn: async () => {
  const db = await setup();
  const song = await db.rpc<any>('aro_asset_save', { p_user: 'u1', p: {
    kind: 'audio', title: 'Lagos Nights', source: 'upload',
    version: { storage_bucket: 'aro-assets', storage_path: 'u1/audio/lagos.mp3', mime: 'audio/mpeg', bytes: 4_000_000 },
  } });
  const log: string[] = [];
  const brief = 'Make a music video for my song Lagos Nights with a car driving through the city, 6 seconds';
  const job = (await submit(db, { library: 'concept_car', from_assets: [song.asset.id], brief })).plan.jobs[0];
  assertEquals(await runJob(deps(db, world(log), log)), 'completed');
  const films = [...new Set(log.filter((l) => l.startsWith('film')))];
  assertEquals(films, ['film city cuts']);
  assertEquals(log.filter((l) => l.startsWith('music')), ['music u1/audio/lagos.mp3 auto']);
  const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  const [row] = await db.sql<any>(`select meta from aro_asset_versions where asset_id = '${done.asset_id}'`);
  assertEquals(row.meta.scene, 'city');
  assertEquals(row.meta.music, { asset: song.asset.id, title: 'Lagos Nights', start: 107.6 });
  assert(row.meta.notes.some((n: string) => n.includes('Soundtrack: "Lagos Nights" from 1:48')));
  // another user's song is never used
  assertEquals(showcaseSong({ userId: 'u2', sources: [{ asset_id: 'a', version: 1, title: 'T', kind: 'audio', text: null, storage_path: 'u1/audio/lagos.mp3', mime: 'audio/mpeg' }] }), null);
} });
