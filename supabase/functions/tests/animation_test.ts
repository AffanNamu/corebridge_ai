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
import { animationBlender, animationPaths } from '../aro-jobs/animation_engine.ts';
import { runJob, type RunnerDeps } from '../aro-jobs/runner.ts';
import { proposePlan } from '../_shared/orchestrator.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const ARO: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://aro.example/v1', apiKey: 'k', model: 'aro-1.5', servedBy: 'aro' };
const SCRIPT = 'import bpy\nbpy.ops.mesh.primitive_cube_add()\ncube = bpy.context.object\ncube.keyframe_insert("location", frame=1)\n';

Deno.test('animation settings: length, rate, shape and quality from the request, then defaults; 1080p always', () => {
  assertEquals(animationSettings({}, 'a 3D animation of a rocket'), { seconds: 8, fps: 24, aspect: '16:9', quality: 'standard' });
  assertEquals(animationSettings({}, 'a 12 second vertical 3D clip at 30 fps, high quality'), { seconds: 12, fps: 30, aspect: '9:16', quality: 'high' });
  assertEquals(animationSettings({ seconds: 90, aspect: '1:1' }).seconds, 20);
  assertEquals(animationSettings({ seconds: 1 }).seconds, 2);
  assertEquals(animationSpec({ seconds: 10, fps: 30, aspect: '9:16', quality: 'standard' }), { frames: 300, fps: 30, width: 1080, height: 1920, samples: 8 });
  assertEquals(animationSpec({ seconds: 10, fps: 24, aspect: '16:9', quality: 'high' }).samples, 16);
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
  const ten = estimateMinutes({ seconds: 10, fps: 30, aspect: '16:9', quality: 'standard' });
  assert(ten >= 15 && ten <= 25, `10 s at 30 fps takes about 15-25 minutes on two workers (got ${ten})`);
});

Deno.test('animation script: found in the answer; the writer is told the rules and the frame count; fixes carry the error', () => {
  assertEquals(extractScript(`Here it is:\n\`\`\`python\n${SCRIPT}\`\`\`\nEnjoy!`), SCRIPT.trim());
  assertEquals(extractScript(SCRIPT), SCRIPT.trim());
  assertEquals(extractScript('I cannot do that.'), null);
  for (const rule of ['EMPTY scene', 'ARO_FRAMES', 'TRACK_TO', 'No physics', 'Never model people', 'Do not change the render engine']) {
    assertStringIncludes(ANIMATION_SYSTEM, rule);
  }
  const s = animationSettings({ seconds: 4 }, '');
  assertStringIncludes(animationPrompt('a lighthouse', s), 'ARO_FRAMES = 96');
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

function deps(db: Awaited<ReturnType<typeof testDb>>, fetchImpl: typeof fetch, log: string[]): RunnerDeps {
  let t = 1_000_000;
  return {
    db, engines: { 'video.blender': animationBlender }, deadline: t + 3_600_000, now: () => (t += 1_000),
    context: (_job, timeLeft) => ({
      endpoints: [ARO], web: { env: () => undefined }, fetchImpl, timeLeft,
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
  // 2 s at 24 fps = 48 frames, one planned chunk; the first chunk only reaches frame 20, so 21-48 is queued again.
  const job = (await submit(db, { brief: 'A 3D animation of a lighthouse on a rocky coast at dusk', seconds: 2 })).plan.jobs[0];
  const fetchImpl = world(log, { chunk: (start, end, n) => (n === 0 ? start + 19 : end) });
  assertEquals(await runJob(deps(db, fetchImpl, log)), 'completed');
  const steps = log.filter((l) => /^(write|preview|chunk|join)/.test(l));
  assertEquals(steps, ['write', 'preview 48', 'chunk 1-48 1920x1080 s8', 'chunk 21-48 1920x1080 s8', 'join 2']);
  const paths = animationPaths({ id: job.id, userId: 'u1' });
  assertStringIncludes(log.join('\n'), `sign aro-assets/${paths.video}`);
  assertStringIncludes(log.join('\n'), `sign aro-assets/${paths.poster}`);
  assertStringIncludes(log.join('\n'), `upload ${paths.script} text/x-python`);
  const removed = log.find((l) => l.startsWith('remove'))!;
  assertStringIncludes(removed, `${paths.preview}`);
  assertEquals(removed.split(',').filter((p) => p.includes('/seg-')).length, 2);

  const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  assertEquals(done.output.engine, 'ARO Animation 1.0');
  const asset = await db.rpc<any>('aro_asset_get', { p_user: 'u1', p_id: done.asset_id });
  assertEquals(asset.kind, 'video');
  const [row] = await db.sql<any>(`select storage_path, mime, meta from aro_asset_versions where asset_id = '${done.asset_id}'`);
  assertEquals([row.storage_path, row.mime], [paths.video, 'video/mp4']);
  assertEquals([row.meta.renderer, row.meta.frames, row.meta.fps, row.meta.chunks], ['Blender 4.2 EEVEE', 48, 24, 2]);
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
  await submit(db, { script: SCRIPT, brief: 'Spinning cube', seconds: 2 });
  assertEquals(await runJob(deps(db, world(log, { chunk: (_s, e, n) => (n === 0 ? 'fail' : e) }), log)), 'completed');
  assertEquals(log.filter((l) => l.startsWith('chunk')), ['chunk 1-48 1920x1080 s8', 'chunk 1-48 1920x1080 s8']);

  const log2: string[] = [];
  const job2 = (await submit(db, { script: SCRIPT, brief: 'Spinning cube', seconds: 2 })).plan.jobs[0];
  assertEquals(await runJob(deps(db, world(log2, { chunk: () => 'fail' }), log2), job2.id), 'failed');
  assertEquals(log2.filter((l) => l.startsWith('chunk')).length, 3);
  assertStringIncludes((await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job2.id })).error_message, 'Frames 1-48');
} });

Deno.test({ name: 'video.blender: two chunks render at once; segments are joined in frame order', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  // 20 s at 30 fps high quality: 600 frames of ~10 s, 39-frame chunks.
  await submit(db, { script: SCRIPT, brief: 'Spinning cube', seconds: 20, fps: 30, quality: 'high' });
  assertEquals(await runJob(deps(db, world(log), log)), 'completed');
  const chunks = log.filter((l) => l.startsWith('chunk'));
  assertEquals(chunks.length, 16);
  assertEquals(chunks.slice(0, 2), ['chunk 1-39 1920x1080 s16', 'chunk 40-78 1920x1080 s16']);
  assertEquals(chunks.at(-1), 'chunk 586-600 1920x1080 s16');
  assertEquals(log.find((l) => l.startsWith('join')), 'join 16');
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
});
