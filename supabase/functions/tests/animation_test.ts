// ARO Animation (video.blender): a 3D animated video from a description, rendered with Blender EEVEE in chunks.

import { assert, assertEquals, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';
import {
  ANIMATION_SYSTEM,
  animationPrompt,
  animationSettings,
  animationSpec,
  estimateMinutes,
  extractScript,
  planChunks,
  secondsPerFrame,
} from '../_shared/animation.ts';
import { animationBlender, animationPaths, emptyFrames } from '../aro-jobs/animation_engine.ts';
import { runJob, type RunnerDeps } from '../aro-jobs/runner.ts';
import { proposePlan } from '../_shared/orchestrator.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { forgetLearned } from '../_shared/vision/capability.ts';
import { encodePicture } from '../_shared/vision/pixels.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const ARO: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://aro.example/v1', apiKey: 'k', model: 'aro-1.5', servedBy: 'aro' };
const SCRIPT = 'import bpy\nbpy.ops.mesh.primitive_cube_add()\ncube = bpy.context.object\ncube.keyframe_insert("location", frame=1)\n';

Deno.test('animation settings: length, rate, shape and quality from the request, then defaults; 1080p always', () => {
  assertEquals(animationSettings({}, 'a 3D animation of a rocket'), { seconds: 8, fps: 24, aspect: '16:9', quality: 'standard', style: 'realistic' });
  assertEquals(animationSettings({}, 'a 12 second vertical 3D clip at 30 fps, high quality'), { seconds: 12, fps: 30, aspect: '9:16', quality: 'high', style: 'realistic' });
  assertEquals(animationSettings({ seconds: 90, aspect: '1:1' }).seconds, 20);
  assertEquals(animationSettings({ seconds: 1 }).seconds, 2);
  assertEquals(animationSpec({ seconds: 10, fps: 30, aspect: '9:16', quality: 'standard', style: 'cartoon' }), { frames: 300, fps: 30, width: 1080, height: 1920, samples: 8, style: 'cartoon' });
  assertEquals(animationSpec({ seconds: 10, fps: 24, aspect: '16:9', quality: 'high', style: 'realistic' }).samples, 16);
});

Deno.test('animation looks: realistic by default, cartoon when the request says so; realistic renders slower', () => {
  for (const t of ['a cartoon rocket launching from a tiny planet', 'cel-shaded 3D clip of a car', 'a cute low poly island', 'a kids 3D animation of a toy train']) {
    assertEquals(animationSettings({}, t).style, 'cartoon', t);
  }
  for (const t of ['a realistic 3D video of a perfume bottle', 'a cinematic flythrough of a modern house', 'a 3D animation of a lighthouse']) {
    assertEquals(animationSettings({}, t).style, 'realistic', t);
  }
  assertEquals(animationSettings({ style: 'cartoon' }, 'photorealistic watch').style, 'cartoon');
  assertEquals(animationSettings({ style: 'oil painting' }, '').style, 'realistic');
  // Measured: a glass bottle on marble with the realistic look took 36 s a frame at 1080p.
  assert(Math.abs(secondsPerFrame(1920, 1080, 8, 'realistic') - 33) < 4);
  const base = { seconds: 8, fps: 24 as const, aspect: '16:9' as const, quality: 'standard' as const };
  assert(estimateMinutes({ ...base, style: 'realistic' }) > 2 * estimateMinutes({ ...base, style: 'cartoon' }));
  // The longest realistic video still fits the 4-hour job deadline with two workers.
  assert(estimateMinutes({ seconds: 20, fps: 30, aspect: '16:9', quality: 'standard', style: 'realistic' }) < 220);
});

Deno.test('animation chunks: cover every frame once, sized to fit a sandbox job; estimates match the measurements', () => {
  // Measured on the sandbox's 4 vCPUs: 6.0 s a frame at 1080p with 8 samples, 10.2 s with 16.
  assert(Math.abs(secondsPerFrame(1920, 1080, 8) - 6.0) < 0.3);
  assert(Math.abs(secondsPerFrame(1920, 1080, 16) - 10.2) < 0.3);
  const chunks = planChunks(300, 6);
  assertEquals(chunks[0], [1, 66]);
  assertEquals(chunks.at(-1)![1], 300);
  for (let i = 1; i < chunks.length; i++) assertEquals(chunks[i][0], chunks[i - 1][1] + 1);
  assertEquals(planChunks(30, 0.1), [[1, 30]]);
  assert(planChunks(600, 100).every(([a, b]) => b - a + 1 === 12), 'never fewer than 12 frames a chunk');
  const ten = estimateMinutes({ seconds: 10, fps: 30, aspect: '16:9', quality: 'standard', style: 'cartoon' });
  assert(ten >= 20 && ten <= 35, `a 10 s cartoon at 30 fps takes about 20-35 minutes on two workers (got ${ten})`);
});

Deno.test('animation script: found in the answer; the writer is told the rules and the frame count; fixes carry the error', () => {
  assertEquals(extractScript(`Here it is:\n\`\`\`python\n${SCRIPT}\`\`\`\nEnjoy!`), SCRIPT.trim());
  assertEquals(extractScript(SCRIPT), SCRIPT.trim());
  assertEquals(extractScript('I cannot do that.'), null);
  for (const rule of ['EMPTY scene', 'ARO_FRAMES', 'TRACK_TO', 'aro_cloth(', 'aro_rigid(', 'aro_wind(', 'No fluid, smoke, fire', 'Never model people', 'Do not change the render engine',
    'aro_look(', 'aro_hdri(', 'aro_pbr(', 'marble_black', 'aro_toon(', 'aro_outline(', 'aro_glass(', 'aro_tree(', 'aro_trees(', 'aro_grass(']) {
    assertStringIncludes(ANIMATION_SYSTEM, rule);
  }
  const s = animationSettings({ seconds: 4 }, '');
  assertStringIncludes(animationPrompt('a lighthouse', s), 'ARO_FRAMES = 96');
  assertStringIncludes(animationPrompt('a lighthouse', s), 'aro_look("realistic")');
  assertStringIncludes(animationPrompt('a cartoon lighthouse', animationSettings({}, 'a cartoon lighthouse')), 'squash');
  const fix = animationPrompt('a lighthouse', s, { script: SCRIPT, problem: 'NameError: name foo is not defined' });
  assertStringIncludes(fix, 'NameError');
  assertStringIncludes(fix, 'primitive_cube_add');
});

Deno.test('animation engine: validates the request', () => {
  assertEquals(animationBlender.validate({ brief: 'a lighthouse at dusk' }), null);
  assertEquals(animationBlender.validate({ script: SCRIPT }), null);
  assertMatch(animationBlender.validate({ brief: 'hi' })!, /Say what/);
  assertMatch(animationBlender.validate({ brief: 'a lighthouse at dusk', seconds: 45 })!, /between 2 and 20/);
  assertMatch(animationBlender.validate({ brief: 'a lighthouse at dusk', fps: 60 })!, /24 or 30/);
  assertMatch(animationBlender.validate({ brief: 'a lighthouse at dusk', aspect: '4:3' })!, /16:9/);
  assertMatch(animationBlender.validate({ brief: 'a lighthouse at dusk', style: 'anime' })!, /realistic or cartoon/);
});

function fakeStorage(log: string[]): StorageApi {
  return {
    signedUploadUrl: (bucket, path) => (log.push(`sign ${bucket}/${path}`), Promise.resolve(`https://store.example/upload/${path}?token=t`)),
    signedDownloadUrl: (_b, path) => Promise.resolve(`https://store.example/dl/${path}`),
    remove: (_b, paths) => (log.push(`remove ${paths.join(',')}`), Promise.resolve()),
    upload: (_b, path, _body, type) => (log.push(`upload ${path} ${type}`), Promise.resolve()),
    download: () => Promise.resolve({ body: new Uint8Array(), contentType: 'application/octet-stream' }),
    list: () => Promise.resolve([]),
  };
}

interface Scenario {
  /** Answers of the writer, in turn. */
  scripts?: string[];
  /** What a preview returns, in turn (the last repeats). */
  previews?: Record<string, unknown>[];
  /** The last frame a chunk reaches (default: its end); 'fail' fails the job. */
  chunk?: (start: number, end: number, n: number) => number | 'fail';
}

/** The writer answers with scripts; the sandbox runs previews, chunks and the join (each job: queued, then done). */
function world(log: string[], sc: Scenario = {}) {
  let ids = 0, writes = 0, previews = 0, chunks = 0;
  const jobs: Record<string, { input: any; polls: number; n: number }> = {};
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://aro.example')) {
      const body = JSON.parse(String(init?.body));
      const user = body.messages.at(-1).content as string;
      log.push(`write${user.includes('did not work') ? ' fix' : ''}${user.includes('nothing moves') ? ' motion' : ''}`);
      const text = (sc.scripts ?? [`\`\`\`python\n${SCRIPT}\`\`\``])[Math.min(writes++, (sc.scripts?.length ?? 1) - 1)];
      return Response.json({ choices: [{ message: { role: 'assistant', content: text } }], usage: { prompt_tokens: 50, completion_tokens: 80 } });
    }
    if (url.endsWith('/run')) {
      const inp = JSON.parse(String(init?.body)).input;
      const id = `job-${++ids}-xyzw`;
      const a = inp.animation;
      const kind = inp.mode === 'join_video' ? 'join' : a?.preview ? 'preview' : 'chunk';
      jobs[id] = { input: inp, polls: 0, n: kind === 'preview' ? previews++ : kind === 'chunk' ? chunks++ : 0 };
      log.push(kind === 'chunk' ? `chunk ${a.start}-${a.end} ${a.width}x${a.height} s${a.samples}` : kind === 'join' ? `join ${inp.segment_urls.length}` : `preview ${a.frames}`);
      return Response.json({ id });
    }
    const id = url.split('/status/')[1];
    const job = jobs[id];
    if (job.polls++ === 0) return Response.json({ status: 'IN_QUEUE' });
    const ok = { exit_code: 0, timed_out: false, output: 'ok', duration_ms: 1 };
    if (job.input.mode === 'join_video') {
      return Response.json({ status: 'COMPLETED', output: { ...ok, video: { seconds: job.input.segment_urls.length ? 2 : 0, width: 1920, height: 1080, bytes: 3_000_000, poster: true } } });
    }
    const a = job.input.animation;
    if (a.preview) {
      const list = sc.previews ?? [{}];
      const p = list[Math.min(job.n, list.length - 1)];
      if (p.exit_code) return Response.json({ status: 'COMPLETED', output: { ...ok, ...p } });
      return Response.json({ status: 'COMPLETED', output: { ...ok, animation: { frames: a.frames, fps: a.fps, width: a.width, height: a.height, moving: true, camera: true, preview: true, preview_frames: [1, 16, 32, 48], ...p } } });
    }
    const last = sc.chunk ? sc.chunk(a.start, a.end, job.n) : a.end;
    if (last === 'fail') return Response.json({ status: 'FAILED', error: 'worker lost' });
    return Response.json({ status: 'COMPLETED', output: { ...ok, animation: { first: a.start, last, frames: a.frames, fps: a.fps, width: a.width, height: a.height, bytes: 100_000 } } });
  }) as typeof fetch;
}

function deps(db: Awaited<ReturnType<typeof testDb>>, fetchImpl: typeof fetch, log: string[], env: Record<string, string> = {}): RunnerDeps {
  let t = 1_000_000;
  return {
    db, engines: { 'video.blender': animationBlender }, deadline: t + 3_600_000, now: () => (t += 1_000),
    context: (_job, timeLeft) => ({
      endpoints: [ARO], web: { env: () => undefined }, fetchImpl, timeLeft,
      sandbox: {
        env: (n: string) => ({ SANDBOX_URL: 'https://sandbox.example/v2/sb1', SANDBOX_API_KEY: 'k', ...env } as Record<string, string>)[n],
        fetchImpl, now: () => (t += 1_000), sleep: () => Promise.resolve(),
      },
      storage: fakeStorage(log),
    }),
  };
}

async function setup() {
  const db = await testDb();
  await db.sql(`update aro_engines set status = 'live' where id = 'video.blender'`);
  return db;
}
const submit = (db: Awaited<ReturnType<typeof testDb>>, input: Record<string, unknown>) =>
  db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: 'Animation', jobs: [{ engine: 'video.blender', input }] }, p_approve: true });

Deno.test({ name: 'video.blender: shipped off until the new sandbox image is live', ...pg, fn: async () => {
  const db = await testDb();
  const out = await submit(db, { brief: 'a 3D animation of a lighthouse' });
  assert(!out?.plan, 'no plan while the engine is off');
} });

Deno.test({ name: 'video.blender: writes, previews, renders chunks (re-queuing unfinished frames), joins, saves the MP4', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  // A 2 s cartoon at 24 fps = 48 frames in chunks of 41 (about 10 s a frame); the first chunk only reaches frame 20, so
  // 21-41 is queued again.
  const job = (await submit(db, { brief: 'A cartoon 3D animation of a lighthouse on a rocky coast at dusk', seconds: 2 })).plan.jobs[0];
  const fetchImpl = world(log, { chunk: (start, end, n) => (n === 0 ? start + 19 : end) });
  assertEquals(await runJob(deps(db, fetchImpl, log)), 'completed');
  const steps = log.filter((l) => /^(write|preview|chunk|join)/.test(l));
  assertEquals(steps, ['write', 'preview 48', 'chunk 1-41 1920x1080 s8', 'chunk 42-48 1920x1080 s8', 'chunk 21-41 1920x1080 s8', 'join 3']);
  const paths = animationPaths({ id: job.id, userId: 'u1' });
  assertStringIncludes(log.join('\n'), `sign aro-assets/${paths.video}`);
  assertStringIncludes(log.join('\n'), `sign aro-assets/${paths.poster}`);
  assertStringIncludes(log.join('\n'), `upload ${paths.script} text/x-python`);
  const removed = log.find((l) => l.startsWith('remove'))!;
  assertStringIncludes(removed, `${paths.preview}`);
  assertEquals(removed.split(',').filter((p) => p.includes('/seg-')).length, 3);

  const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  assertEquals(done.output.engine, 'ARO Animation 1.0');
  const asset = await db.rpc<any>('aro_asset_get', { p_user: 'u1', p_id: done.asset_id });
  assertEquals(asset.kind, 'video');
  const [row] = await db.sql<any>(`select storage_path, mime, meta from aro_asset_versions where asset_id = '${done.asset_id}'`);
  assertEquals([row.storage_path, row.mime], [paths.video, 'video/mp4']);
  assertEquals([row.meta.renderer, row.meta.frames, row.meta.fps, row.meta.chunks, row.meta.style], ['Blender 4.2 EEVEE', 48, 24, 3, 'cartoon']);
  assertEquals(row.meta.poster_path, paths.poster);
  assertEquals(row.meta.script_path, paths.script);
  assertEquals(row.meta.label, 'Made with ARO Animation (Blender EEVEE)');
} });

Deno.test({ name: 'video.blender: a script that fails the preview goes back to the writer with the error', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  await submit(db, { brief: 'A 3D animation of a lighthouse on a rocky coast at dusk', seconds: 2 });
  const fetchImpl = world(log, {
    scripts: ['Sorry, no code here.', `\`\`\`python\n${SCRIPT}\`\`\``, `\`\`\`python\n${SCRIPT}# fixed\n\`\`\``],
    previews: [{ exit_code: 2, output: 'The script stopped with an error.\nNameError: name foo is not defined' }, {}],
  });
  assertEquals(await runJob(deps(db, fetchImpl, log)), 'completed');
  // An answer without code is simply asked again; a preview error goes back with the error and the script.
  assertEquals(log.filter((l) => /^(write|preview)/.test(l)), ['write', 'write', 'preview 48', 'write fix', 'preview 48']);
} });

Deno.test({ name: 'video.blender: a still scene is sent back once to add motion; a given script that fails stops clearly', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  await submit(db, { brief: 'A 3D animation of a lighthouse on a rocky coast at dusk', seconds: 2 });
  assertEquals(await runJob(deps(db, world(log, { previews: [{ moving: false }, {}] }), log)), 'completed');
  assertEquals(log.filter((l) => /^(write|preview)/.test(l)), ['write', 'preview 48', 'write fix motion', 'preview 48']);

  const log2: string[] = [];
  const job2 = (await submit(db, { brief: 'Workspace render', script: SCRIPT, seconds: 2 })).plan.jobs[0];
  assertEquals(await runJob(deps(db, world(log2, { previews: [{ exit_code: 2, output: 'The script stopped with an error.\nNameError: x' }] }), log2), job2.id), 'failed');
  assert(!log2.some((l) => l.startsWith('write')), 'a given script is never rewritten');
  assertStringIncludes((await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job2.id })).error_message, 'NameError');
} });

Deno.test({ name: 'video.blender: a lost chunk is tried again, then the job fails naming the frames', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  await submit(db, { script: SCRIPT, brief: 'Spinning cube', seconds: 2, style: 'cartoon' });
  assertEquals(await runJob(deps(db, world(log, { chunk: (_s, e, n) => (n === 0 ? 'fail' : e) }), log)), 'completed');
  assertEquals(log.filter((l) => l.startsWith('chunk')), ['chunk 1-41 1920x1080 s8', 'chunk 42-48 1920x1080 s8', 'chunk 1-41 1920x1080 s8']);

  const log2: string[] = [];
  const job2 = (await submit(db, { script: SCRIPT, brief: 'Spinning cube', seconds: 2, style: 'cartoon' })).plan.jobs[0];
  assertEquals(await runJob(deps(db, world(log2, { chunk: () => 'fail' }), log2), job2.id), 'failed');
  const tries = log2.filter((l) => l.startsWith('chunk')).length;
  assert(tries >= 3 && tries <= 6, `each chunk is tried at most 3 times (got ${tries})`);
  assertMatch((await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job2.id })).error_message, /Frames (1-41|42-48) could not be rendered/);
} });

Deno.test({ name: 'video.blender: two chunks render at once; segments are joined in frame order', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  // A 20 s cartoon at 30 fps, high quality: 600 frames of ~16 s, 24-frame chunks.
  await submit(db, { script: SCRIPT, brief: 'Spinning cube', seconds: 20, fps: 30, quality: 'high', style: 'cartoon' });
  assertEquals(await runJob(deps(db, world(log), log)), 'completed');
  const chunks = log.filter((l) => l.startsWith('chunk'));
  assertEquals(chunks.length, 25);
  assertEquals(chunks.slice(0, 2), ['chunk 1-24 1920x1080 s16', 'chunk 25-48 1920x1080 s16']);
  assertEquals(chunks.at(-1), 'chunk 577-600 1920x1080 s16');
  assertEquals(log.find((l) => l.startsWith('join')), 'join 25');
  // The realistic look renders about 3 times slower, so its chunks are smaller (12 frames, the minimum).
  const log3: string[] = [];
  await submit(db, { script: SCRIPT, brief: 'Spinning cube', seconds: 2 });
  assertEquals(await runJob(deps(db, world(log3), log3)), 'completed');
  assertEquals(log3.filter((l) => l.startsWith('chunk')).slice(0, 2), ['chunk 1-12 1920x1080 s8', 'chunk 13-24 1920x1080 s8']);
} });

Deno.test('orchestrator: a 3D animation request becomes an ARO Animation job when Cloud Blender is on', () => {
  const p = proposePlan('Make a 3D animation of a rocket launching at sunset', { animation3d: true })!;
  assertEquals(p.jobs[0].engine, 'video.blender');
  assert(p.autoStart);
  assertMatch(p.intro, /about \d+ minutes/);
  assertEquals(proposePlan('Make a 3D animation of a rocket launching at sunset')!.jobs[0].engine, 'video.motion');
  assertEquals(proposePlan('Make a video about our new coffee shop opening', { animation3d: true })!.jobs[0].engine, 'video.motion');
  assertEquals(proposePlan('How do I make a 3D animation in Blender?', { animation3d: true }), null);
  assertStringIncludes(proposePlan('Make a 3D animation of a man dancing on a stage', { animation3d: true })!.notes.join(' '), 'people');
  // A realistic or cartoon look without the word 3D goes to Blender too; the plan says which look it will get.
  const real = proposePlan('Create a highly realistic video of a sports car driving along a coast road', { animation3d: true })!;
  assertEquals(real.jobs[0].engine, 'video.blender');
  assertStringIncludes(real.notes.join(' '), 'Look: realistic');
  const toon = proposePlan('Make a cartoon animation of a rocket launching from a tiny planet', { animation3d: true })!;
  assertEquals(toon.jobs[0].engine, 'video.blender');
  assertStringIncludes(toon.notes.join(' '), 'Look: cartoon');
  assert(real.intro.length > 0 && toon.intro !== real.intro, 'the realistic render takes longer');
  // People can't be made in Blender: a realistic video of people stays with ARO Video.
  assertEquals(proposePlan('Make a realistic video of a woman dancing in the rain', { animation3d: true })!.jobs[0].engine, 'video.motion');
  assertEquals(proposePlan('Create a highly realistic video of a sports car', {})!.jobs[0].engine, 'video.motion');
});

Deno.test({ name: 'video.blender: a request for narration gets a voice-over script, fitted and spoken at the join', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  const joins: any[] = [];
  const base = world(log);
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://aro.example') && String(init?.body).includes('Write the voice-over now')) {
      log.push('voice script');
      return Response.json({ choices: [{ message: { role: 'assistant', content: 'Voice-over: "Ready for liftoff? Over 9000 rockets flew. Next stop: the stars!"' } }],
        usage: { prompt_tokens: 40, completion_tokens: 20 } });
    }
    if (url.endsWith('/run')) {
      const inp = JSON.parse(String(init?.body)).input;
      if (inp.mode === 'join_video') joins.push(inp);
    }
    return base(input, init);
  }) as typeof fetch;
  const job = (await submit(db, { brief: 'A cartoon 3D animation of a rocket launch, narrated', seconds: 4 })).plan.jobs[0];
  assertEquals(await runJob(deps(db, fetchImpl, log, { ARO_VOICE: 'on' })), 'completed');
  assert(log.includes('voice script'));
  assertEquals(joins.length, 1);
  // The invented figure ("9000") is removed; the rest fits 4 seconds.
  assertEquals(joins[0].voiceover, { text: 'Ready for liftoff? Next stop: the stars!', voice: 'af_heart' });
  const asset = (await db.sql<any>(`select v.meta from aro_asset_versions v join aro_assets a on a.id = v.asset_id where a.user_id = 'u1' order by v.created_at desc limit 1`))[0];
  assert(asset, `job ${job.id} saved its video`);
} });

Deno.test({ name: 'video.blender: a scene with physics is baked once by the preview and every chunk renders that bake', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  const inputs: any[] = [];
  const base = world(log, { previews: [{ physics: true, simulation_seconds: 12.5, sim_file: true, sim_bytes: 3_000_000 }] });
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('/run')) inputs.push(JSON.parse(String(init?.body)).input);
    return base(input, init);
  }) as typeof fetch;
  const job = (await submit(db, { brief: 'A cartoon 3D animation of a red tablecloth falling onto a table', seconds: 2 })).plan.jobs[0];
  assertEquals(await runJob(deps(db, fetchImpl, log)), 'completed');
  const paths = animationPaths({ id: job.id, userId: 'u1' });
  const preview = inputs.find((i) => i.animation?.preview);
  assertStringIncludes(preview.sim_upload_url, paths.sim);
  const chunks = inputs.filter((i) => i.mode === 'blender' && !i.animation?.preview);
  assert(chunks.length >= 1);
  for (const c of chunks) assertStringIncludes(c.animation.sim_url, paths.sim);
  assertStringIncludes(log.find((l) => l.startsWith('remove'))!, paths.sim);
  const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  const [row] = await db.sql<any>(`select meta from aro_asset_versions where asset_id = '${done.asset_id}'`);
  assertEquals(row.meta.physics, { simulated: true, shared_bake: true, bake_seconds: 12.5 });
} });

Deno.test({ name: 'video.blender: without physics no baked scene is passed to the chunks', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  const inputs: any[] = [];
  const base = world(log);
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('/run')) inputs.push(JSON.parse(String(init?.body)).input);
    return base(input, init);
  }) as typeof fetch;
  await submit(db, { brief: 'A cartoon 3D animation of a lighthouse', seconds: 2 });
  assertEquals(await runJob(deps(db, fetchImpl, log)), 'completed');
  for (const c of inputs.filter((i) => i.mode === 'blender' && !i.animation?.preview)) assertEquals(c.animation.sim_url, undefined);
} });

// ------------------------------------------------------------- ARO looks at the test frames

/** A 2x2 sheet of test frames; each frame is a grey ground with a bright box, or one flat grey. */
function sheet(frames: (number | 'box')[]) {
  const width = 640, height = 360, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const f = frames[(y >= height / 2 ? 2 : 0) + (x >= width / 2 ? 1 : 0)];
      const v = f === 'box' ? (x % 320 > 100 && x % 320 < 220 && y % 180 > 50 && y % 180 < 130 ? 220 : 60) : f;
      data.set([v, v, v, 255], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

Deno.test('test frames that show nothing are measured: black, burnt out, one flat colour', () => {
  assertEquals(emptyFrames(sheet(['box', 'box', 'box', 'box'])), []);
  const bad = emptyFrames(sheet([0, 'box', 255, 90]));
  assertEquals(bad.map((l) => l.split(':').slice(1, 3).join(':').split('.')[0]), [' start: the frame is black', ' after two thirds: the frame is burnt out (all white)', ' end: the frame is empty, one flat colour']);
});

Deno.test({ name: 'video.blender: ARO Vision looks before the long render; what is broken is improved once, and a worse script is not used', ...pg, fn: async () => {
  const db = await setup();
  const film = async (sees: string, picture: Uint8Array, sc: Scenario = {}) => {
    forgetLearned();
    const log: string[] = [], asked: string[] = [];
    const server = world(log, sc);
    let looks = 0;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const body = typeof init?.body === 'string' && init.body.includes('"messages"') ? JSON.parse(init.body) : null;
      if (body && JSON.stringify(body).includes('You are ARO Vision')) {
        looks++;
        assert(String(input).includes('kimi'));
        asked.push(JSON.stringify(body.messages).replace(/base64,[^"]+/g, ''));
        return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: sees }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
      }
      if (body) asked.push(String(body.messages.at(-1).content));
      if (String(input).includes('runpod.io')) return Response.json({ data: { myself: { clientBalance: 50 } } });
      return await server(input, init);
    }) as typeof fetch;
    await submit(db, { brief: 'A 3D animation of a red car on a coast road', seconds: 2 });
    const d = deps(db, fetchImpl, log);
    const context = d.context;
    const env = (n: string) => ({ ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/aro/openai/v1', ARO_MODEL_API_KEY: 'k' } as Record<string, string>)[n];
    d.context = (job, left) => {
      const c = context(job, left);
      return { ...c, db, env, storage: { ...c.storage!, download: () => Promise.resolve({ body: picture, contentType: 'image/png' }) } };
    };
    assertEquals(await runJob(d), 'completed');
    return { steps: log.filter((l) => /^(write|preview|join)/.test(l)), looks, asked, script: log };
  };
  const good = encodePicture(sheet(['box', 'box', 'box', 'box']));

  const left = await film('PROBLEM: end: the car has left the picture on the right; aim the camera at it to the last frame\nGOOD: the road', good);
  assertEquals(left.steps, ['write', 'preview 48', 'write', 'preview 48', 'join 4'], 'one improvement, not an endless loop');
  assertEquals(left.looks, 1);
  assertStringIncludes(left.asked[1], 'A 3D animation of a red car on a coast road');
  assertStringIncludes(left.asked[2], 'About your last script:');
  assertStringIncludes(left.asked[2], 'the car has left the picture');

  const fine = await film('GOOD: the car is clear from start to end\nWEAK: the sky is plain', good);
  assertEquals([fine.steps, fine.looks], [['write', 'preview 48', 'join 4'], 1], 'a weak point alone is not worth another script');

  const black = await film('GOOD: never asked', encodePicture(sheet([0, 'box', 'box', 'box'])));
  assertEquals([black.steps.length, black.looks], [5, 0], 'a black frame needs no eyes');

  const worse = await film('PROBLEM: start: the car is cut off', good, {
    scripts: [`\`\`\`python\n${SCRIPT}\`\`\``, `\`\`\`python\n${SCRIPT}broken()\n\`\`\``],
    previews: [{}, { exit_code: 2, output: 'NameError: broken' }, { exit_code: 2, output: 'NameError: broken' }, { exit_code: 2, output: 'NameError: broken' }, {}],
  });
  assertEquals(worse.steps, ['write', 'preview 48', 'write', 'preview 48', 'write fix', 'preview 48', 'write fix', 'preview 48', 'preview 48', 'join 4'], 'back to the scene that worked');
} });
