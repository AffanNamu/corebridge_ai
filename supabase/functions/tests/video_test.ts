// ARO Video 1.1: storyboard rules, the composer, the video.motion engine and chat routing.

import { assert, assertEquals, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';
import { aspectFromBrief, frameNotes, remakeJob, secondsFromBrief, soundPlan, videoMotion, videoOptions, withWhat } from '../aro-jobs/video_engine.ts';
import { sandboxResult } from '../_shared/sandbox.ts';
import { runJob, type RunnerDeps } from '../aro-jobs/runner.ts';
import { CAPTION_MARK, CAPTIONS, composeVideo, fitFont, fontStack, LOOK_STYLES, musicFor, SIZES, soundCues, TYPE_STYLES } from '../_shared/video/compose.ts';
import { DIRECTOR_SYSTEM, fallbackStoryboard, figureValue, fixStoryboard, LOOKS, parseStoryboard, pickLook, readSeconds, totalSeconds } from '../_shared/video/storyboard.ts';
import { proposePlan } from '../_shared/orchestrator.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const ARO: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://aro.example/v1', apiKey: 'k', model: 'aro-1.5', servedBy: 'aro' };

Deno.test('video storyboard: taste and timing rules make any answer safe to render', () => {
  const { storyboard, notes } = fixStoryboard({
    title: 'Clean water 💧', look: 'neon', type: 'grotesk', aspect: '9:16',
    beats: [
      { kind: 'statement', text: 'Every morning millions of families walk for hours to find water that is safe enough to drink at home', seconds: 1 },
      { kind: 'number', text: 'many', sub: 'people', seconds: 2 },
      { kind: 'list', text: 'Why it matters', items: ['Health'], seconds: 2 },
      { kind: 'bogus' as any, text: 'A new kind of beat', seconds: 2 },
      { kind: 'quote', text: '   ', seconds: 2 },
    ],
  }, { seconds: 20 });
  assertEquals(storyboard.beats[0].kind, 'title');
  assertEquals(storyboard.beats.at(-1)!.kind, 'end');
  assertEquals(storyboard.title, 'Clean water');
  assertEquals(storyboard.aspect, '9:16');
  assertEquals(storyboard.look, 'tide'); // unknown look → picked from the subject (water)
  assertEquals(storyboard.type, 'grotesk');
  assert(storyboard.beats.every((b) => b.kind !== 'number' || /\d/.test(b.text)), 'a number beat needs a figure');
  assert(storyboard.beats.every((b) => b.kind !== 'list' || (b.items ?? []).length >= 2), 'a list needs two items');
  assert(storyboard.beats.every((b) => b.text.split(' ').length <= 10));
  assert(storyboard.beats.every((b) => b.seconds >= readSeconds({ ...b, seconds: 0 }) - 0.05), 'every beat can be read');
  assert(totalSeconds(storyboard) >= 19.5);
  assertStringIncludes(notes.join(' '), 'Split a long line');
});

Deno.test('video storyboard: parses JSON in prose or fences; falls back to the request itself', () => {
  assertEquals(parseStoryboard('<think>hmm {"x":1}</think>Here:\n```json\n{"title":"A","beats":[{"kind":"title","text":"A"}]}\n```')?.title, 'A');
  assertEquals(parseStoryboard('no json here'), null);
  assertEquals(parseStoryboard('{"title":"no beats"}'), null);
  const { storyboard, notes } = fallbackStoryboard('Make a video about Kano markets. Spices, cloth and noise. Come early.', { seconds: 12 });
  assertEquals(storyboard.beats[0], { ...storyboard.beats[0], kind: 'title', text: 'Kano markets' });
  assertEquals(storyboard.beats.at(-1)!.kind, 'end');
  assertStringIncludes(notes[0], 'Built from your words');
});

Deno.test('video composer: a valid HyperFrames composition, timed beat by beat, text escaped', () => {
  const { storyboard } = fixStoryboard({
    title: 'Test <script>', look: 'paper', type: 'condensed',
    beats: [
      { kind: 'title', text: 'Hello <b>world</b>', seconds: 2 },
      { kind: 'number', text: '42%', sub: 'of "people"', seconds: 2 },
      { kind: 'list', text: 'Three things', items: ['One', 'Two & three'], seconds: 3 },
      { kind: 'quote', text: 'A short quote', sub: 'Someone', seconds: 3 },
      { kind: 'end', text: 'Bye', seconds: 2 },
    ],
  }, { seconds: 12, aspect: '1:1' });
  const html = composeVideo(storyboard);
  assertStringIncludes(html, `data-composition-id="root" data-no-timeline data-start="0" data-duration="${totalSeconds(storyboard)}"`);
  assertStringIncludes(html, `<meta name="viewport" content="width=${SIZES['1:1'].w}, height=${SIZES['1:1'].h}">`);
  assert(!/<script|<b>/i.test(html.replace(/&lt;script&gt;/g, '')), 'no markup from the storyboard');
  assertStringIncludes(html, '&lt;b&gt;world&lt;/b&gt;');
  assertStringIncludes(html, 'Two &amp; three');
  assertStringIncludes(html, "font-family: 'Barlow Condensed'");
  const starts = [...html.matchAll(/class="clip beat k-\w+" data-start="([\d.]+)" data-duration="([\d.]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);
  assertEquals(starts.length, storyboard.beats.length);
  for (let i = 1; i < starts.length; i++) assertEquals(Math.round((starts[i - 1][0] + starts[i - 1][1]) * 100) / 100, starts[i][0]);
  assertMatch(html, /05 \/ 05/);
  assertEquals(composeVideo(storyboard), html, 'deterministic');
});

Deno.test('video options: shape and length from the request, then defaults', () => {
  assertEquals(aspectFromBrief('a TikTok video about rice'), '9:16');
  assertEquals(aspectFromBrief('square promo for Instagram'), '1:1');
  assertEquals(aspectFromBrief('a video about rice'), undefined);
  assertEquals(secondsFromBrief('a 30-second video'), 30);
  assertEquals(secondsFromBrief('one minute explainer'), 60);
  assertEquals(videoOptions({ brief: 'a 90 second vertical reel' }), { brief: 'a 90 second vertical reel', aspect: '9:16', seconds: 60, ad: false });
  assertEquals(videoOptions({ brief: 'video', aspect: '1:1', seconds: 8 }).seconds, 8);
  assertEquals(videoMotion.validate({ brief: 'hi' }), 'Say what the video should be about.');
  assertEquals(videoMotion.validate({ brief: 'a video about rice', aspect: '4:3' }), 'The shape must be 16:9, 9:16 or 1:1.');
  assertEquals(videoMotion.validate({ brief: 'a video about rice', seconds: 300 }), 'The length must be between 6 and 60 seconds.');
  assertEquals(videoMotion.validate({ brief: 'a video about rice' }), null);
});

// ----------------------------------------------------------- the engine

const STORYBOARD = {
  title: 'Rice from Kebbi', aspect: '16:9', look: 'forest', type: 'editorial',
  beats: [
    { kind: 'title', text: 'Rice from Kebbi', seconds: 2.5 },
    { kind: 'statement', text: 'Grown by the river, milled the same week.', seconds: 2.5 },
    { kind: 'end', text: 'Taste the difference.', seconds: 2 },
  ],
};

function fakeStorage(log: string[]): StorageApi {
  return {
    signedUploadUrl: (bucket, path) => (log.push(`sign ${bucket}/${path}`), Promise.resolve(`https://store.example/upload/${path}?token=t`)),
    signedDownloadUrl: () => Promise.resolve('https://store.example/dl'),
    remove: () => Promise.resolve(),
    upload: () => Promise.resolve(),
    download: () => Promise.resolve({ body: new Uint8Array(), contentType: 'application/octet-stream' }),
    list: () => Promise.resolve([]),
  };
}

/** The model answers with a storyboard; the sandbox answers each render with `renders[i]` (statuses in turn). */
function world(log: string[], renders: string[][], video: Record<string, unknown> = {}) {
  let job = 0;
  const polls: Record<string, number> = {};
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://aro.example')) {
      const body = JSON.parse(String(init?.body));
      log.push(`model ${body.messages[0].content.slice(0, 30)}`);
      return Response.json({ choices: [{ message: { role: 'assistant', content: `Sure:\n${JSON.stringify(STORYBOARD)}` } }], usage: { prompt_tokens: 50, completion_tokens: 80 } });
    }
    if (url.endsWith('/run')) {
      const body = JSON.parse(String(init?.body));
      log.push(`run ${body.input.mode} ${body.input.html.includes('Rice from Kebbi')} ${body.input.upload_url.includes('/videos/')}`);
      log.push(`size ${body.input.html.match(/data-width="(\d+)" data-height="(\d+)"/)?.slice(1).join('x')}`);
      const sound = body.input.sound;
      log.push(`sound ${sound ? `${sound.music || '-'} ${sound.cues.length} cues ${sound.captions ? 'captions' : 'no-captions'}` : 'none'}`);
      return Response.json({ id: `render-job-${++job}` });
    }
    const id = url.split('/status/')[1];
    const n = Number(id.split('-').at(-1)) - 1;
    const i = polls[id] = (polls[id] ?? -1) + 1;
    const status = renders[n][Math.min(i, renders[n].length - 1)];
    log.push(`status ${id} ${status}`);
    if (status === 'COMPLETED') {
      return Response.json({ status, output: { exit_code: 0, timed_out: false, output: 'ok', duration_ms: 60_000,
        video: { seconds: 7, width: 1920, height: 1080, bytes: 1_234_567, fps: 30, poster: true, ...video } } });
    }
    if (status.startsWith('IN_PROGRESS:')) return Response.json({ status: 'IN_PROGRESS', output: { stage: status.slice(12) } });
    if (status === 'BROKEN') return Response.json({ status: 'COMPLETED', output: { exit_code: 1, timed_out: false, output: 'The video did not render.', duration_ms: 1 } });
    return Response.json({ status });
  }) as typeof fetch;
}

function deps(db: Awaited<ReturnType<typeof testDb>>, fetchImpl: typeof fetch, log: string[], opts: { sandbox?: boolean } = {}): RunnerDeps {
  let t = 1_000_000;
  return {
    db, engines: { 'video.motion': videoMotion }, deadline: t + 600_000, now: () => (t += 1_000),
    context: (_job, timeLeft) => ({
      endpoints: [ARO], web: { env: () => undefined }, fetchImpl, timeLeft,
      sandbox: opts.sandbox === false ? undefined : {
        env: (n: string) => ({ SANDBOX_URL: 'https://sandbox.example/v2/sb1', SANDBOX_API_KEY: 'k' } as Record<string, string>)[n],
        fetchImpl, now: () => (t += 1_000), sleep: () => Promise.resolve(),
      },
      storage: fakeStorage(log),
    }),
  };
}

const submit = (db: Awaited<ReturnType<typeof testDb>>, input: Record<string, unknown>) =>
  db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: 'Video', jobs: [{ engine: 'video.motion', input }] }, p_approve: true });

Deno.test({ name: 'video.motion: directs, renders in the sandbox, waits, saves the MP4 as a video asset', ...pg, fn: async () => {
  const db = await testDb();
  const log: string[] = [];
  const job = (await submit(db, { brief: 'Make a video about rice from Kebbi' })).plan.jobs[0];
  assertEquals(await runJob(deps(db, world(log, [['IN_QUEUE', 'IN_PROGRESS', 'COMPLETED']]), log)), 'completed');
  assertEquals(log.filter((l) => l.startsWith('run')), ['run video true true']);
  assertStringIncludes(log.join('\n'), `sign aro-assets/u1/videos/${job.id}.mp4`);
  assertStringIncludes(log.join('\n'), `sign aro-assets/u1/videos/${job.id}.jpg`);
  const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  assertEquals(done.state, 'completed');
  assertEquals(done.output.seconds, 7);
  assertEquals(done.output.engine, 'ARO Video 1.1');
  const asset = await db.rpc<any>('aro_asset_get', { p_user: 'u1', p_id: done.asset_id });
  assertEquals(asset.kind, 'video');
  assertEquals(asset.title, 'Rice from Kebbi');
  const [row] = await db.sql<any>(`select storage_bucket, storage_path, mime, bytes, meta from aro_asset_versions where asset_id = '${done.asset_id}'`);
  assertEquals([row.storage_bucket, row.storage_path, row.mime, Number(row.bytes)], ['aro-assets', `u1/videos/${job.id}.mp4`, 'video/mp4', 1_234_567]);
  assertEquals(row.meta.aspect, '16:9');
  assertEquals(row.meta.poster_path, `u1/videos/${job.id}.jpg`);
  assertEquals(row.meta.storyboard.beats.length, 3);
} });

Deno.test({ name: 'video.motion: the look of an old tape goes to the sandbox, stays with a remake, and is never quietly missing', ...pg, fn: async () => {
  for (const [brief, can, want] of [['Make a video about rice from Kebbi in VHS style', true, 'tape'], ['Make a video about rice from Kebbi in VHS style', false, 'tape'], ['Make a video about rice from Kebbi', true, undefined]] as const) {
    const db = await testDb(), log: string[] = [], seen: any[] = [];
    const inner = world(log, [['COMPLETED']], can && want ? { tape: { look: want, frames: 210, seconds: 9 } } : {});
    const fetchImpl = ((url: string | URL | Request, init?: RequestInit) => { if (String(url).endsWith('/run')) seen.push(JSON.parse(String(init?.body)).input); return inner(url, init); }) as typeof fetch;
    const job = (await submit(db, { brief })).plan.jobs[0];
    assertEquals(await runJob(deps(db, fetchImpl, log)), 'completed');
    assertEquals(seen.map((x) => x.tape), [want]);
    const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
    const [{ meta }] = await db.sql<any>(`select meta from aro_asset_versions where asset_id = '${done.asset_id}'`);
    assertEquals([meta.tape, meta.notes.some((n: string) => n.includes('old-tape look'))], [can ? want : undefined, !can]);
    if (can) assertEquals((remakeJob({ id: done.asset_id, kind: 'video', title: 'x', prompt: brief, meta }, '9:16') as any).input.tape, want);
  }
  assertEquals(videoMotion.validate!({ brief: 'my shop', tape: 'rm -rf' }), 'Unknown tape look.');
} });

Deno.test({ name: 'video.motion: a broken render is tried again, then fails clearly; no sandbox fails at once', ...pg, fn: async () => {
  const db = await testDb();
  const log: string[] = [];
  await submit(db, { brief: 'Make a video about rice from Kebbi' });
  assertEquals(await runJob(deps(db, world(log, [['BROKEN'], ['FAILED'], ['COMPLETED']]), log)), 'completed');
  assertEquals(log.filter((l) => l.startsWith('run')).length, 3);

  const log2: string[] = [];
  const job2 = (await submit(db, { brief: 'Another video about rice' })).plan.jobs[0];
  assertEquals(await runJob(deps(db, world(log2, [['BROKEN'], ['BROKEN'], ['BROKEN'], ['BROKEN']]), log2), job2.id), 'failed');
  assertEquals(log2.filter((l) => l.startsWith('run')).length, 3);
  assertStringIncludes((await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job2.id })).error_message, 'could not be rendered');

  const job3 = (await submit(db, { brief: 'A third video about rice' })).plan.jobs[0];
  assertEquals(await runJob(deps(db, world([], [['COMPLETED']]), [], { sandbox: false }), job3.id), 'failed');
  assertStringIncludes((await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job3.id })).error_message, "isn't set up");
} });

Deno.test({ name: 'video.motion: a storyboard given in the input skips the director', ...pg, fn: async () => {
  const db = await testDb();
  const log: string[] = [];
  await submit(db, { brief: 'Rice video', storyboard: { ...STORYBOARD, title: 'Given board' } });
  assertEquals(await runJob(deps(db, world(log, [['COMPLETED']]), log)), 'completed');
  assert(!log.some((l) => l.startsWith('model')), 'no model call');
} });

Deno.test('orchestrator: "make a video" renders a video at once; script requests stay scripts', () => {
  const video = proposePlan('Generate a video about clean water in Kano for TikTok');
  assertEquals(video?.jobs[0].engine, 'video.motion');
  assertEquals(video?.autoStart, true);
  assertEquals(video?.notes, []);
  const film = proposePlan('Create a 30-second cinematic video of a futuristic African city');
  assertEquals(film?.jobs[0].engine, 'video.motion');
  assertStringIncludes(film!.notes[0], 'Real footage');
  const script = proposePlan('Write and create a script for a video about my bakery');
  assertEquals(script?.jobs[0].engine, 'text.document');
  assertEquals(script?.autoStart, undefined);
  assertEquals(proposePlan('How do I make a video for YouTube?'), null);
});

Deno.test({ name: 'video.motion: a cold ARO is asked again on the next run before falling back', ...pg, fn: async () => {
  const db = await testDb();
  const log: string[] = [];
  const base = world(log, [['COMPLETED']]);
  let modelCalls = 0;
  const flaky = ((input: string | URL | Request, init?: RequestInit) => {
    if (String(input).startsWith('https://aro.example') && ++modelCalls <= 2) return Promise.resolve(new Response('starting', { status: 503 }));
    return base(input, init);
  }) as typeof fetch;
  const job = (await submit(db, { brief: 'Make a video about rice from Kebbi' })).plan.jobs[0];
  assertEquals(await runJob(deps(db, flaky, log)), 'completed');
  assertEquals(modelCalls, 3);
  const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  assertEquals((await db.rpc<any>('aro_asset_get', { p_user: 'u1', p_id: done.asset_id })).title, 'Rice from Kebbi', 'the director answered on the third try');

  // Never answers: the storyboard is built from the request after the last try.
  let calls = 0;
  const dead = ((input: string | URL | Request, init?: RequestInit) =>
    String(input).startsWith('https://aro.example') ? (calls++, Promise.reject(new TypeError('connection refused'))) : world([], [['COMPLETED']])(input, init)) as typeof fetch;
  const job2 = (await submit(db, { brief: 'Make a video about Kano markets. Spices and cloth.' })).plan.jobs[0];
  assertEquals(await runJob(deps(db, dead, []), job2.id), 'completed');
  assertEquals(calls, 5);
  const done2 = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job2.id });
  assertEquals((await db.rpc<any>('aro_asset_get', { p_user: 'u1', p_id: done2.asset_id })).title, 'Kano markets');
} });

Deno.test('video fallback: the request becomes clean beats, without the asking', async () => {
  const { requestSubject } = await import('../_shared/video/storyboard.ts');
  assertEquals(requestSubject('Make a 15-second vertical video about why Kano groundnut oil is the best'), 'Kano groundnut oil is the best');
  assertEquals(requestSubject('Please generate a short promo video for my bakery'), 'my bakery');
  assertEquals(requestSubject('I want you to generate a video of a sunrise over Zuma Rock'), 'a sunrise over Zuma Rock');
  assertEquals(requestSubject('Sunrise over Zuma Rock'), 'Sunrise over Zuma Rock');
  const { storyboard } = fallbackStoryboard(
    'Make a 15-second vertical video about why Kano groundnut oil is the best: cold pressed, made fresh every week, sold at Kurmi market.', { seconds: 15 });
  assertEquals(storyboard.beats.map((b) => b.text), ['Kano groundnut oil is the best', 'Cold pressed', 'Made fresh every week', 'Sold at Kurmi market', 'Kano groundnut oil is the best']);
  assertEquals(storyboard.title, 'Kano groundnut oil is the best');
});

Deno.test('video storyboard: figures and quotes must come from the request (invented ones are not shown as facts)', () => {
  const brief = 'Solar for shops in Kaduna: installed in one day, pay monthly, 30% cheaper than diesel. Customers say "we never close early now".';
  const { storyboard, notes } = fixStoryboard({
    title: 'Solar for shops',
    beats: [
      { kind: 'title', text: 'Solar for shops', seconds: 2 },
      { kind: 'number', text: '1 day', sub: 'to install', seconds: 2 },
      { kind: 'number', text: '30%', sub: 'cheaper than diesel', seconds: 2 },
      { kind: 'number', text: '5,000', sub: 'happy shops', seconds: 2 },
      { kind: 'quote', text: 'No more darkness for my bakery.', sub: 'Shop Owner', seconds: 3 },
      { kind: 'quote', text: 'We never close early now', sub: 'A customer', seconds: 3 },
      { kind: 'end', text: 'Keep the lights on', seconds: 2 },
    ],
  }, { seconds: 20, brief });
  const kinds = storyboard.beats.map((b) => `${b.kind}:${b.text}`);
  assert(kinds.includes('number:1 day'), 'one ↔ 1');
  assert(kinds.includes('number:30%'));
  assert(!kinds.some((k) => k.includes('5,000')), 'an invented figure is left out');
  assert(kinds.includes('statement:happy shops'));
  assert(kinds.includes('statement:No more darkness for my bakery.'), 'an invented quote becomes a plain line');
  assert(kinds.includes('quote:We never close early now'), "the user's own quote stays a quote");
  assertStringIncludes(notes.join(' '), 'Turned a quote');
  assertStringIncludes(notes.join(' '), 'Left out a figure');
});

Deno.test('sandbox poll: reports the queue and the stage the worker is at', async () => {
  const reply = (body: unknown) => (() => Promise.resolve(Response.json(body))) as unknown as typeof fetch;
  const sb = (body: unknown) => ({ env: (n: string) => ({ SANDBOX_URL: 'https://sandbox.example/v2/sb1', SANDBOX_API_KEY: 'k' } as Record<string, string>)[n], fetchImpl: reply(body) });
  assertEquals(await sandboxResult('job-1', sb({ status: 'IN_QUEUE' }), 0), { state: 'running', jobId: 'job-1', queued: true });
  assertEquals(await sandboxResult('job-1', sb({ status: 'IN_PROGRESS', output: { stage: 'rendering' } }), 0), { state: 'running', jobId: 'job-1', queued: false, stage: 'rendering' });
  assertEquals(await sandboxResult('job-1', sb({ status: 'IN_PROGRESS', output: { stage: 42 } }), 0), { state: 'running', jobId: 'job-1', queued: false });
});

Deno.test({ name: 'video.motion: the job shows what the render is doing, in words', ...pg, fn: async () => {
  const db = await testDb();
  const log: string[] = [];
  const job = (await submit(db, { brief: 'Make a video about rice from Kebbi' })).plan.jobs[0];
  let now = 'IN_QUEUE';
  const model = world(log, []);
  const live = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://aro.example')) return model(input, init);
    if (url.endsWith('/run')) return Response.json({ id: 'render-job-1' });
    if (now === 'COMPLETED') {
      return Response.json({ status: now, output: { exit_code: 0, timed_out: false, output: 'ok', duration_ms: 1, video: { seconds: 7, width: 1920, height: 1080, bytes: 9, fps: 30, poster: true } } });
    }
    return Response.json(now.startsWith('IN_PROGRESS:') ? { status: 'IN_PROGRESS', output: { stage: now.slice(12) } } : { status: now });
  }) as typeof fetch;
  for (const [status, words] of [
    ['IN_QUEUE', 'Waiting for a free renderer'], ['IN_PROGRESS:setting up', 'Getting the renderer ready'],
    ['IN_PROGRESS:rendering', 'Rendering the video'], ['IN_PROGRESS:uploading', 'Saving the video to your Library'],
  ]) {
    now = status;
    assertEquals(await runJob(deps(db, live, log), job.id), 'yielded'); // one slice, as one tick
    const got = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
    assertEquals([status, got.stage], [status, words]);
  }
  now = 'COMPLETED';
  assertEquals(await runJob(deps(db, live, log), job.id), 'completed');
} });

Deno.test({ name: 'video remake: the same storyboard in another shape, linked to the original, without asking ARO again', ...pg, fn: async () => {
  const db = await testDb();
  const log: string[] = [];
  await submit(db, { brief: 'Make a video about rice from Kebbi' });
  assertEquals(await runJob(deps(db, world(log, [['COMPLETED']]), log)), 'completed');
  const [first] = await db.rpc<any[]>('aro_asset_list', { p_user: 'u1', p_filter: { kind: 'video' } });
  const original = await db.rpc<any>('aro_asset_get', { p_user: 'u1', p_id: first.id });

  assertEquals(remakeJob(original, '16:9'), 'This video is already 16:9.');
  assertEquals(remakeJob(original, '4:3'), 'The shape must be 16:9, 9:16 or 1:1.');
  assertEquals(remakeJob({ kind: 'document', meta: {} }, '9:16'), 'Only videos made by ARO Video can be remade in another shape.');
  const job = remakeJob(original, '9:16');
  if (typeof job === 'string') throw new Error(job);
  assertEquals(job.title, 'Rice from Kebbi (vertical)');
  assertEquals(job.input.from_assets, [original.id]);
  assertEquals(videoMotion.validate(job.input), null);

  const log2: string[] = [];
  await db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: job.title, jobs: [{ engine: 'video.motion', title: job.title, input: job.input }] }, p_approve: true });
  assertEquals(await runJob(deps(db, world(log2, [['COMPLETED']]), log2)), 'completed');
  assert(!log2.some((l) => l.startsWith('model')), 'no model call');
  assertEquals(log2.filter((l) => l.startsWith('size')), ['size 1080x1920']);
  const vertical = (await db.rpc<any[]>('aro_asset_list', { p_user: 'u1', p_filter: { kind: 'video' } }))[0];
  assert(vertical.id !== original.id);
  assertEquals(vertical.meta.aspect, '9:16');
  assertEquals(vertical.meta.remade_from, original.id);
  assertEquals(vertical.meta.storyboard.beats.map((b: any) => b.text), original.meta.storyboard.beats.map((b: any) => b.text));
  const full = await db.rpc<any>('aro_asset_get', { p_user: 'u1', p_id: vertical.id });
  assertEquals(full.links.map((l: any) => [l.to_asset, l.relation]), [[original.id, 'derived_from']]);
} });

Deno.test({ name: 'video posters: only the user\'s own poster paths are handed out for signing', ...pg, fn: async () => {
  const db = await testDb();
  await submit(db, { brief: 'Make a video about rice from Kebbi' });
  assertEquals(await runJob(deps(db, world([], [['COMPLETED']]), [])), 'completed');
  const [video] = await db.rpc<any[]>('aro_asset_list', { p_user: 'u1', p_filter: { kind: 'video' } });
  const posters = await db.rpc<any>('aro_asset_posters', { p_user: 'u1', p_ids: [video.id] });
  assertEquals(posters, { [video.id]: video.meta.poster_path });
  assertEquals(await db.rpc<any>('aro_asset_posters', { p_user: 'u2', p_ids: [video.id] }), {});
  // A poster path pointing outside the user's folder is never returned.
  await db.sql(`update aro_asset_versions set meta = jsonb_set(meta, '{poster_path}', '"u2/videos/x.jpg"') where asset_id = '${video.id}'`);
  assertEquals(await db.rpc<any>('aro_asset_posters', { p_user: 'u1', p_ids: [video.id] }), {});
} });

Deno.test('video fonts: every stack falls back to Noto of the same kind, so no letter is dropped', () => {
  assertEquals(fontStack('IBM Plex Sans'), "'IBM Plex Sans', 'Noto Sans', sans-serif");
  assertEquals(fontStack('Fraunces'), "'Fraunces', 'Noto Serif', serif");
  assertEquals(fontStack('IBM Plex Mono'), "'IBM Plex Mono', 'Noto Sans Mono', monospace");
  const html = composeVideo({ ...STORYBOARD, type: 'classic' } as any);
  assertStringIncludes(html, "'EB Garamond', 'Noto Serif', serif");
  assert(!/font-family: '[^']+', (serif|sans-serif);/.test(html), 'no stack without a Noto fallback');
});

Deno.test('video chart: bars only from figures in the request; otherwise the heading becomes a plain line', () => {
  const brief = 'Kano has 420 MW of solar, Kaduna 300 MW and Lagos 75 MW';
  const chart = (bars: unknown) => fixStoryboard({ beats: [{ kind: 'chart', text: 'Solar by state', bars, seconds: 3 }] } as any, { brief, seconds: 10 });
  const ok = chart([{ label: 'Kano', value: '420 MW' }, { label: 'Kaduna', value: '300 MW' }, { label: 'Lagos', value: '75 MW' }]);
  const beat = ok.storyboard.beats.find((b) => b.kind === 'chart')!;
  assertEquals(beat.bars, [{ label: 'Kano', value: 420, display: '420 MW' }, { label: 'Kaduna', value: 300, display: '300 MW' }, { label: 'Lagos', value: 75, display: '75 MW' }]);
  assertEquals(ok.notes, []);

  const invented = chart([{ label: 'Kano', value: '420 MW' }, { label: 'Abuja', value: '999 MW' }, { label: 'Lagos', value: '75 MW' }]);
  assertEquals(invented.storyboard.beats.find((b) => b.kind === 'chart')!.bars!.map((b) => b.label), ['Kano', 'Lagos']);
  assertStringIncludes(invented.notes.join(' '), 'chart figures that were not in your request');

  const tooFew = chart([{ label: 'Kano', value: '420 MW' }, { label: 'Abuja', value: '999 MW' }]);
  assert(!tooFew.storyboard.beats.some((b) => b.kind === 'chart'));
  assert(tooFew.storyboard.beats.some((b) => b.kind === 'statement' && b.text === 'Solar by state'));

  assertEquals([figureValue('1,200'), figureValue('3,5'), figureValue('42%'), figureValue('₦2.5m'), figureValue('none')].map(String), ['1200', '3.5', '42', '2.5', 'NaN']);
  const html = composeVideo(ok.storyboard);
  assertStringIncludes(html, 'width:100%'); // the largest bar is full length
  assertStringIncludes(html, 'width:17.9%'); // 75 / 420
  assertStringIncludes(html, '420 MW');
});

Deno.test('video word scene: one or two words, kept whole, as large as the frame allows', () => {
  const { storyboard, notes } = fixStoryboard({ beats: [{ kind: 'word', text: 'Right now, today', seconds: 2 }] } as any, { seconds: 8 });
  const word = storyboard.beats.find((b) => b.kind === 'word')!;
  assertEquals(word.text, 'Right now,');
  assertStringIncludes(notes.join(' '), 'Shortened a word beat');
  const html = composeVideo(storyboard);
  assertEquals(html.match(/<span class="nb">/g)?.length, 2);
  assert(DIRECTOR_SYSTEM.includes('word (one or two words') && DIRECTOR_SYSTEM.includes('chart (2-5 bars'));
});

Deno.test('video type fitting: long words and long lines shrink to fit; short text keeps its size', () => {
  const m = TYPE_STYLES.editorial.em;
  assertEquals(fitFont('Rice from Kebbi', 156, 1500, 3, m), 156);
  const long = fitFont('Donaudampfschifffahrtsgesellschaft', 156, 1500, 3, m);
  assert(long < 156 && long * 34 * m.lower * 1.07 <= 1500, `the longest word fits: ${long}`);
  assertEquals(fitFont('Donaudampfschifffahrtsgesellschaft', 156, 850, 3, m), Math.round(156 * 0.38), 'never below the floor (CSS breaks the word then)');
  const lines = fitFont('Pharmaceutical manufacturers distribute vaccines internationally through refrigerated warehouses nationwide', 124, 850, 4, m);
  assert(lines < 124);
  assert(fitFont('太阳能让诊所整夜保持开放，每一个社区都能得到照顾和希望', 124, 850, 4, m) >= 124 * 0.38, 'CJK may break between characters');
  // Uppercase (condensed type) is wider than the same text in lowercase.
  const c = TYPE_STYLES.condensed.em;
  assert(fitFont('Extraordinary infrastructure', 300, 1800, 1, c, true) < fitFont('Extraordinary infrastructure', 300, 1800, 1, c, false));
  // Vertical frames allow more lines before shrinking.
  const board = (aspect: '16:9' | '9:16') => composeVideo({ title: 't', aspect, look: 'ink', type: 'editorial', beats: [
    { kind: 'statement', text: 'Pharmaceutical manufacturers distribute vaccines internationally through refrigerated warehouses nationwide', seconds: 3 }] } as any);
  const size = (html: string) => Number(html.match(/class="display statement" style="font-size:(\d+)px/)![1]);
  assert(size(board('9:16')) > SIZES['9:16'].title * 0.8 * 0.6, 'vertical keeps the statement large');
});

Deno.test('video looks: every look is readable (WCAG contrast) and the director can pick it', () => {
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  assertEquals(Object.keys(LOOK_STYLES).sort(), [...LOOKS].sort());
  for (const [name, l] of Object.entries(LOOK_STYLES)) {
    assert(ratio(l.fg, l.bg) >= 7, `${name}: text`);
    assert(ratio(l.muted, l.bg) >= 4.5, `${name}: secondary text`);
    assert(ratio(l.accent, l.bg) >= 3, `${name}: accent`);
  }
  assertEquals([pickLook('A football match promo'), pickLook('Our wedding day'), pickLook('School budget report'), pickLook('Concert tonight')], ['ember', 'linen', 'slate', 'dusk']);
});

// ---------------------------------------------------------------------------------------------------- ARO Sound

const SOUND_BOARD = fixStoryboard({
  title: 'Why do 3 clinics never close?', look: 'ember', type: 'grotesk', music: 'calm',
  beats: [
    { kind: 'title', text: 'Why do 3 clinics never close?', seconds: 2.5 },
    { kind: 'number', text: '3', sub: 'clinics open all night', seconds: 2.5 },
    { kind: 'list', text: 'What changed', items: ['Solar panels', 'Batteries', 'Night shifts'], seconds: 3 },
    { kind: 'word', text: 'Always', seconds: 2 },
    { kind: 'end', text: 'Power that stays on', seconds: 2.5 },
  ],
}, { seconds: 12, brief: 'Why do 3 clinics never close? Solar panels, batteries, night shifts' }).storyboard;

Deno.test('video sound: the cue sheet follows the motion of each beat', () => {
  const cues = soundCues(SOUND_BOARD);
  const starts: number[] = [];
  SOUND_BOARD.beats.reduce((t, b) => (starts.push(t), t + b.seconds), 0);
  assertEquals(cues[0], { kind: 'hit', at: 0.05, gain: 0.8 });
  assertEquals(cues.filter((c) => c.kind === 'whoosh').length, SOUND_BOARD.beats.length - 2, 'a whoosh on every cut but the end');
  assertEquals(cues.find((c) => c.kind === 'pop')!.at, Math.round((starts[1] + 0.12) * 100) / 100);
  assertEquals(cues.filter((c) => c.kind === 'tick').length, 3, 'one tick per list item');
  assertEquals(cues.find((c) => c.kind === 'stamp')!.at, Math.round((starts[3] + 0.06) * 100) / 100);
  const riser = cues.find((c) => c.kind === 'riser')!;
  assertEquals(riser.at, Math.round(starts[4] * 100) / 100, 'a riser ends on the payoff');
  assert(riser.seconds! > 0 && riser.seconds! <= 1.4);
  assert(cues.some((c) => c.kind === 'chime' && c.at > starts[4]));
  assert(cues.every((c) => c.at >= 0 && c.gain > 0 && c.gain <= 1));
  const underVoice = soundCues(SOUND_BOARD, { voice: true });
  assert(underVoice.every((c, i) => c.gain < cues[i].gain), 'quieter under a voice-over');
});

Deno.test('video sound: the music is the director\'s choice, else one that suits the look', () => {
  assertEquals(musicFor(SOUND_BOARD), 'calm');
  assertEquals(musicFor({ ...SOUND_BOARD, music: 'none' }), '');
  assertEquals(musicFor({ ...SOUND_BOARD, music: undefined }), 'drive', 'ember is bold');
  assertEquals(musicFor({ ...SOUND_BOARD, music: 'polka', look: 'paper' }), 'warm');
  const fixed = fixStoryboard({ ...SOUND_BOARD, music: 'DEEP' }, { seconds: 12 }).storyboard;
  assertEquals(fixed.music, 'deep');
  assertEquals(fixStoryboard({ ...SOUND_BOARD, music: 'jazz' }, { seconds: 12 }).storyboard.music, undefined);
  assertStringIncludes(DIRECTOR_SYSTEM, '"music": "calm|warm|pulse|bright|drive|deep|none"');
  assertStringIncludes(DIRECTOR_SYSTEM, 'hook');
  assertStringIncludes(DIRECTOR_SYSTEM, 'never put three beats');
});

Deno.test('video sound: what the request says about sound wins', () => {
  const plan = (brief: string, input: Record<string, unknown> = {}, voice = false) => soundPlan(input, brief, SOUND_BOARD, voice, 9);
  const full = plan('A video about solar clinics', {}, true)!;
  assertEquals([full.music, full.captions, full.seed], ['calm', true, 9]);
  assert(full.cues.length > 5);
  assertEquals(plan('A video about solar clinics')!.captions, false, 'no captions without a voice-over (the words are on screen)');
  assertEquals(plan('A silent video about solar clinics', {}, true), null);
  assertEquals(plan('Solar clinics, no sound please'), null);
  assertEquals(plan('A video, no music')!.music, '');
  const noFx = plan('A video without sound effects')!;
  assertEquals([noFx.music, noFx.cues.length], ['calm', 0], '"no sound effects" keeps the music');
  assertEquals(plan('Solar clinics, no captions', {}, true)!.captions, false);
  assertEquals(plan('Solar clinics', { captions: false }, true)!.captions, false);
  assertEquals(plan('Solar clinics', { music: false, sfx: false })!, null, 'nothing left to add');
  assertEquals(plan('Solar clinics', { sound: false }, true), null);
});

Deno.test('video sound: the composition leaves room for captions in each shape', () => {
  for (const aspect of ['16:9', '9:16', '1:1'] as const) {
    const html = composeVideo({ ...SOUND_BOARD, aspect });
    assertEquals(html.split(CAPTION_MARK).length, 2, 'one place for the captions');
    assert(html.indexOf(CAPTION_MARK) > html.lastIndexOf('</section>'), 'after the scenes, inside the root');
    assertStringIncludes(html, `#root.has-cap > section.beat { padding-bottom: ${CAPTIONS[aspect].zone}px; }`);
    assertStringIncludes(html, `bottom: ${CAPTIONS[aspect].bottom}px`);
    assert(CAPTIONS[aspect].zone > CAPTIONS[aspect].bottom + CAPTIONS[aspect].size * 1.3, 'the zone clears the caption');
    assert(CAPTIONS[aspect].width <= SIZES[aspect].w - 120);
  }
  assert(CAPTIONS['9:16'].bottom >= 1920 * 0.2, 'above the phone apps\' own buttons');
});

Deno.test('video sound: notes and summary say what the video got', () => {
  assertEquals(withWhat(true, { music: 'calm', effects: 6 }, 7), ', with a voice-over, music, sound effects and captions');
  assertEquals(withWhat(false, { music: 'calm' }), ', with music');
  assertEquals(withWhat(false, null), '');
  assertEquals(frameNotes({ found: 2, fixes: 3, left: [], blank: [] }), ['Fixed the layout before rendering: 2 problems with text that ran off the frame or overlapped.']);
  assertEquals(frameNotes({ found: 1, fixes: 1, left: [{ beat: 2, kind: 'overlap' }, { beat: 2, kind: 'caption' }], blank: [4] }), [
    'Fixed the layout before rendering: one scene had text that ran off the frame or overlapped.',
    'Scene 3 may still look crowded; a shorter line there would help.',
    'Scene 5 looked empty when checked.',
  ]);
  assertEquals(frameNotes({ error: 'x' }), []);
  assertEquals(frameNotes(undefined), []);
});

Deno.test({ name: 'video.motion: sends the sound plan and keeps what the sandbox made', ...pg, fn: async () => {
  const db = await testDb();
  const log: string[] = [];
  const extra = {
    sound: { music: 'pulse', effects: 5, voice: false, lufs: -14, true_peak: -1.5, seconds: 7 },
    frames: { scenes: 3, captions: 0, found: 1, fixes: 1, passes: 1, left: [], blank: [] },
  };
  const job = (await submit(db, { brief: 'Make a video about rice from Kebbi' })).plan.jobs[0];
  assertEquals(await runJob(deps(db, world(log, [['IN_PROGRESS:checking the frames', 'IN_PROGRESS:mixing the sound', 'COMPLETED']], extra), log)), 'completed');
  assertEquals(log.filter((l) => l.startsWith('sound')), ['sound calm 4 cues no-captions'], 'forest look → calm bed; title hit, 1 cut, riser, chime');
  const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  assertStringIncludes(done.output.summary, 'with music and sound effects');
  const [row] = await db.sql<any>(`select meta from aro_asset_versions where asset_id = '${done.asset_id}'`);
  assertEquals(row.meta.sound.lufs, -14);
  assertEquals(row.meta.frames.fixes, 1);
  assertStringIncludes(row.meta.notes.join(' '), 'Fixed the layout before rendering');

  const quiet: string[] = [];
  await submit(db, { brief: 'A silent video about rice from Kebbi' });
  assertEquals(await runJob(deps(db, world(quiet, [['COMPLETED']]), quiet)), 'completed');
  assertEquals(quiet.filter((l) => l.startsWith('sound')), ['sound none']);
} });
