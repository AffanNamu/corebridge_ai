// ARO Clips (video.clips + video.clip): a long video becomes vertical shorts. The sandbox is faked; the rules and the
// checks on the model's picks run for real, and the full flow runs on the real migrations (PGlite).

import { assert, assertEquals, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';
import {
  clipBounds,
  clipsPaths,
  clipsPlan,
  clipsEnabled,
  clipsFromText,
  clipsSettings,
  mergeScans,
  pickPrompt,
  proposeClips,
  readPicks,
  rulePicks,
  scanWindows,
  sentences,
  slice,
  transcriptMarkdown,
  validateClips,
  wantsClips,
} from '../_shared/clips.ts';
import { handleRequest as chatRouter } from '../ai-router/handler.ts';
import { handleRequest as jobsApi } from '../aro-jobs/handler.ts';
import type { ClipScan, ClipWord } from '../_shared/sandbox.ts';
import { clipCut, clipsFind, clipsSource } from '../aro-jobs/clips_engine.ts';
import { runJob, type RunnerDeps } from '../aro-jobs/runner.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const VIDEO = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';

const LINES = [
  'Why do most small businesses fail in the first year?',
  'It is not the money, it is the habits.',
  'Here is the first habit that changed everything for me.',
  'Write down three numbers every evening: sales, costs and cash.',
  'It takes two minutes and you will never be surprised again.',
  'um',
  'So anyway, thanks for the support last week.',
  'The second habit is simple: talk to one customer every day.',
];

/** A talk: the lines above over and over, one word every 0.4 s, a breath between sentences. */
function talk(seconds: number): ClipWord[] {
  const out: ClipWord[] = [];
  let t = 0.5, n = 0;
  while (t < seconds - 1) {
    const line = LINES[n++ % LINES.length].split(' ');
    for (const w of line) {
      if (t >= seconds - 1) break;
      out.push([w, Math.round(t * 100) / 100, Math.round((t + 0.35) * 100) / 100, 0.9]);
      t += 0.4;
    }
    t += 0.6;
  }
  return out;
}

function scanOf(start: number, seconds: number, total: number, words = talk(total)): ClipScan {
  const end = start + seconds;
  const faces: ClipScan['faces'] = [];
  for (let t = start; t < end; t += 0.5) faces.push([Math.round(t * 100) / 100, [[0.6, 0.4, 0.08, 0.9]]]);
  return {
    start, end, language: 'en', language_probability: 0.97,
    words: words.filter((w) => w[1] >= start && w[1] < end),
    segments: [], cuts: [30, 61.5, 120, 200, 250, 400, 455].filter((c) => c > start && c < end), faces,
    loudness: Array.from({ length: Math.round(seconds) }, (_, k) => (Math.floor((start + k) / 60) % 2 ? -18 : -24)),
    source: { seconds: total, width: 1920, height: 1080, fps: 30, audio: true },
  };
}

Deno.test('clips settings and input checks', () => {
  assertEquals(clipsSettings({}), { count: 3, seconds: 30, captions: true, language: '', brief: '' });
  assertEquals(clipsSettings({ count: 9, seconds: 5, captions: false, language: 'ha', brief: ' money tips ' }),
    { count: 4, seconds: 15, captions: false, language: 'ha', brief: 'money tips' });
  assertEquals(clipsSettings({ language: 'english' }).language, '');
  assertEquals(validateClips({ from_assets: [VIDEO], key: KEY }), null);
  assertMatch(validateClips({ from_assets: [], key: KEY })!, /one video/);
  assertMatch(validateClips({ from_assets: [VIDEO, VIDEO], key: KEY })!, /one video/);
  assertMatch(validateClips({ from_assets: [VIDEO] })!, /key/);
  assertMatch(validateClips({ from_assets: [VIDEO], key: KEY, count: 5 })!, /1 to 4 clips/);
  assertMatch(validateClips({ from_assets: [VIDEO], key: KEY, seconds: 120 })!, /15 to 60 seconds/);
  assertMatch(validateClips({ from_assets: [VIDEO], key: KEY, language: 'en; drop' })!, /code like en/);
  assertMatch(validateClips({ from_assets: [VIDEO], key: KEY }, true)!, /Unknown clip/);
  assertEquals(validateClips({ from_assets: [VIDEO], key: KEY, index: 2 }, true), null);
  assertEquals(clipBounds(30), { min: 15, max: 48 });
  assertEquals(clipBounds(60), { min: 30, max: 90 });
});

Deno.test('scan windows overlap a little and cover the whole video', () => {
  assertEquals(scanWindows(600), [[0, 244], [240, 244], [480, 120]]);
  assertEquals(scanWindows(100), [[0, 100]]);
  assertEquals(scanWindows(240.3), [[0, 240.3]]);
});

Deno.test('merged scans: each word, cut and face once, loudness per second, the language most words were in', () => {
  const words = talk(500);
  const a = scanOf(0, 244, 500, words), b = scanOf(240, 244, 500, words), c = scanOf(480, 20, 500, words);
  c.language = 'fr';
  const m = mergeScans([c, b, a], 500);
  assertEquals(m.words.length, words.length);
  assertEquals(m.words.map((w) => w[1]), words.map((w) => w[1]));
  assertEquals(m.cuts, [30, 61.5, 120, 200, 250, 400, 455]);
  assertEquals(m.faces.length, 1000);
  assertEquals(m.loudness.length, 500);
  assertEquals([m.loudness[10], m.loudness[70], m.loudness[499]], [-24, -18, -24]);
  assertEquals(m.language, 'en');
  assertEquals([m.width, m.height], [1920, 1080]);
});

Deno.test('sentences end at punctuation or a pause, and scripts without spaces are joined without them', () => {
  const s = sentences(talk(30));
  assertEquals(s[0].text, LINES[0]);
  assertEquals(s[1].text, LINES[1]);
  assertEquals(s[0].first, 0);
  assertEquals(s[1].first, s[0].last + 1);
  const zh: ClipWord[] = [['我们', 0, 0.3], ['今天', 0.3, 0.6], ['学习。', 0.6, 0.9], ['好', 3, 3.2]];
  assertEquals(sentences(zh, 'zh').map((x) => x.text), ['我们今天学习。', '好']);
  // a pause ends a sentence even without punctuation
  assertEquals(sentences([['so', 0, 0.2], ['yes', 0.3, 0.5], ['next', 3, 3.3]]).length, 2);
});

Deno.test('rule picks: complete sentences, within the length, no overlaps, hooks first', () => {
  const m = mergeScans([scanOf(0, 244, 240)], 240);
  const sents = sentences(m.words, 'en');
  const picks = rulePicks(m, sents, 3, 30);
  assertEquals(picks.length, 3);
  const { min, max } = clipBounds(30);
  for (const p of picks) {
    assert(p.end - p.start >= min && p.end - p.start <= max, `${p.start}-${p.end}`);
    assert(sents.some((s) => s.start === p.start), 'starts on a sentence');
    assert(sents.some((s) => s.end === p.end), 'ends on a sentence');
    assertEquals(p.by, 'rules');
  }
  for (const p of picks) for (const q of picks) if (p !== q) assert(p.end + 1 <= q.start || p.start >= q.end + 1, 'no overlap');
  assert(picks[0].score >= picks[1].score && picks[1].score >= picks[2].score);
  assertMatch(picks[0].title, /^(Why|Here|It|Write|The)/);
});

Deno.test('rule picks without speech: lively stretches that start on a shot change', () => {
  const s = scanOf(0, 244, 240, []);
  const m = mergeScans([s], 240);
  const picks = rulePicks(m, sentences(m.words), 2, 20);
  assertEquals(picks.length, 2);
  for (const p of picks) {
    assertEquals(Math.round(p.end - p.start), 20);
    assertMatch(p.title, /^Highlight at \d+:\d\d$/);
  }
  const loud = (t: number) => Math.floor(t / 60) % 2 === 1;
  for (const p of picks) {
    const seconds = Array.from({ length: Math.round(p.end - p.start) }, (_, k) => p.start + k);
    assert(seconds.filter(loud).length / seconds.length >= 0.7, `${p.start}-${p.end} is mostly in the louder minutes`);
  }
});

Deno.test("model picks: checked, stretched or trimmed to whole sentences, overlaps dropped, the rest from the rules", () => {
  const m = mergeScans([scanOf(0, 244, 240)], 240);
  const sents = sentences(m.words, 'en');
  const fallback = rulePicks(m, sents, 3, 30);
  const answer = JSON.stringify({ clips: [
    { first: 8, last: 11, title: 'Three numbers every evening #business', why: 'A clear tip with a payoff.', score: 0.9 },
    { first: 9, last: 10, title: 'overlaps the first', score: 0.8 },     // dropped
    { first: 20, last: 20, title: 'too short, stretched', score: 0.7 },
    { first: 999, last: 1000, title: 'not in the transcript' },           // dropped
  ] });
  const picks = readPicks(`Here you go:\n${answer}\nThanks`, sents, 3, 30, fallback);
  assertEquals(picks.length, 3);
  assertEquals(picks[0].start, sents[8].start);
  assertEquals(picks[0].title, 'Three numbers every evening');
  assertEquals(picks[0].by, 'aro');
  assert(picks[1].end - picks[1].start >= 15, 'stretched to the minimum');
  assertEquals(picks[1].start, sents[20].start);
  assertEquals(picks[2].by, 'rules', 'the third comes from the rules');
  assertEquals(readPicks('no json here', sents, 2, 30, fallback).map((p) => p.by), ['rules', 'rules']);
  const long = readPicks(JSON.stringify({ clips: [{ first: 0, last: 60 }] }), sents, 1, 30, fallback)[0];
  assert(long.end - long.start <= 48, 'trimmed to the maximum');
  const prompt = pickPrompt(sents, 3, 30, 'the money tips', 'en');
  assertStringIncludes(prompt, 'Choose 3 parts, each 15 to 48 seconds long');
  assertStringIncludes(prompt, 'The user asked for: the money tips');
  assertStringIncludes(prompt, `[0] 0:00-0:0`);
});

Deno.test('a pick carries only its own words, cuts and faces; the transcript lists the picks', () => {
  const m = mergeScans([scanOf(0, 244, 240)], 240);
  const part = slice(m, { start: 25, end: 64 });
  assert(part.words.every((w) => w[1] >= 24.5 && w[1] <= 64.5 && w.length === 3));
  assertEquals(part.cuts, [30, 61.5]);
  assertEquals(part.faces.length, 81);
  const md = transcriptMarkdown('Clips from Talk', m, sentences(m.words), [{ start: 25, end: 64, title: 'Habits', why: 'Clear.', score: 0.8, by: 'aro' }]);
  assertStringIncludes(md, '1. **Habits** (0:25-1:04, 39 s): Clear.');
  assertStringIncludes(md, '**0:00** Why do most small businesses fail');
});

Deno.test('the plan: one job finds the moments, one job per short after it; only real videos', () => {
  const asset = { id: VIDEO, kind: 'video', has_file: true, mime: 'video/mp4', title: 'My podcast', source: 'upload', meta: {} };
  const plan = clipsPlan(asset, { count: 2, seconds: 45, brief: 'funny bits' }, KEY);
  assert(typeof plan !== 'string');
  assertEquals(plan.jobs.map((j) => [j.engine, (j as any).depends_on ?? null, (j.input as any).index ?? null]),
    [['video.clips', null, null], ['video.clip', [0], 0], ['video.clip', [0], 1]]);
  assertEquals(plan.credits, 30);
  assertEquals(plan.jobs[1].input, { from_assets: [VIDEO], key: KEY, count: 2, seconds: 45, captions: true, brief: 'funny bits', index: 0 });
  assertStringIncludes(plan.notes[0], '30 credits');
  assertEquals(plan.title, 'Clips: My podcast');
  assertEquals(clipsPlan(null, {}, KEY), 'Video not found.');
  assertMatch(clipsPlan({ ...asset, kind: 'image', mime: 'image/png' }, {}, KEY) as string, /video file/);
  assertMatch(clipsPlan({ ...asset, has_file: false }, {}, KEY) as string, /video file/);
  assertMatch(clipsPlan({ ...asset, source: 'job', meta: { engine: 'ARO Clips 1.0' } }, {}, KEY) as string, /already a clip/);
  // only a video file in the user's own folder is cut
  const src = (path: string, kind = 'video', mime = 'video/mp4') => ({ asset_id: 'a', version: 1, title: 'T', kind, text: null, storage_path: path, mime });
  assertEquals(clipsSource({ userId: 'u1', sources: [src('u1/uploads/a.mp4')] }), { path: 'u1/uploads/a.mp4', title: 'T', assetId: 'a' });
  assertEquals(clipsSource({ userId: 'u1', sources: [src('u2/uploads/a.mp4')] }), null);
  assertEquals(clipsSource({ userId: 'u1', sources: [src('u1/../u2/a.mp4')] }), null);
  assertEquals(clipsSource({ userId: 'u1', sources: [src('u1/a.png', 'image', 'image/png')] }), null);
});

// ------------------------------------------------------------------------------------------------- the whole flow

function memoryStorage(log: string[], files: Map<string, Uint8Array>): StorageApi {
  return {
    signedUploadUrl: (bucket, path) => (log.push(`sign ${bucket}/${path}`), Promise.resolve(`https://store.example/upload/${path}?token=t`)),
    signedDownloadUrl: (_b, path) => Promise.resolve(`https://store.example/dl/${path}`),
    remove: (_b, paths) => (paths.forEach((p) => files.delete(p)), log.push(`remove ${paths.length}`), Promise.resolve()),
    upload: (_b, path, body, type) => (files.set(path, body), log.push(`upload ${path} ${type}`), Promise.resolve()),
    download: (_b, path) => {
      const body = files.get(path);
      return body ? Promise.resolve({ body, contentType: 'application/json' }) : Promise.reject(new Error('not found'));
    },
    list: () => Promise.resolve([]),
  };
}

/** The sandbox: scans report what their window holds; cuts report a finished short. Each job is queued once first. */
function world(log: string[], total: number, failCut = -1) {
  let ids = 0;
  const jobs: Record<string, { input: any; polls: number }> = {};
  const words = talk(total);
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/run')) {
      const inp = JSON.parse(String(init?.body)).input;
      const id = `job-${++ids}-xyzw`;
      jobs[id] = { input: inp, polls: 0 };
      log.push(inp.mode === 'clips_scan' ? `scan ${inp.start}+${inp.seconds}` : `cut ${inp.start}-${inp.end} words=${inp.words.length} faces=${inp.faces.length > 0}`);
      return Response.json({ id });
    }
    const job = jobs[url.split('/status/')[1]];
    if (job.polls++ === 0) return Response.json({ status: 'IN_QUEUE' });
    const ok = { exit_code: 0, timed_out: false, output: 'ok', duration_ms: 1 };
    const inp = job.input;
    assertMatch(inp.source_url, /^https:\/\/store\.example\/dl\/u1\/uploads\/talk\.mp4$/);
    if (inp.mode === 'clips_scan') return Response.json({ status: 'COMPLETED', output: { ...ok, scan: scanOf(inp.start, Math.min(inp.seconds, total - inp.start), total, words) } });
    if (failCut >= 0 && inp.upload_url.includes(`-${failCut + 1}.mp4`)) return Response.json({ status: 'COMPLETED', output: { ...ok, exit_code: 1, output: 'encoder broke' } });
    return Response.json({ status: 'COMPLETED', output: { ...ok, clip: {
      seconds: Math.round((inp.end - inp.start) * 10) / 10, width: 1080, height: 1920, bytes: 3_000_000, poster: true, captions: true, caption_lines: 9,
      shots: [{ from: 0, to: 5, mode: 'crop', x: 900 }, { from: 5, to: inp.end - inp.start, mode: 'fit', x: 0 }], sound: { lufs: -14, true_peak: -1.5 },
    } } });
  }) as typeof fetch;
}

function deps(db: Awaited<ReturnType<typeof testDb>>, fetchImpl: typeof fetch, log: string[], files: Map<string, Uint8Array>): RunnerDeps {
  let t = 1_000_000;
  return {
    db, engines: { 'video.clips': clipsFind, 'video.clip': clipCut }, deadline: t + 3_600_000, now: () => (t += 1_000),
    context: (_job, timeLeft) => ({
      endpoints: [], web: { env: () => undefined }, fetchImpl, timeLeft,
      sandbox: {
        env: (n: string) => ({ SANDBOX_URL: 'https://sandbox.example/v2/sb1', SANDBOX_API_KEY: 'k' } as Record<string, string>)[n],
        fetchImpl, now: () => (t += 1_000), sleep: () => Promise.resolve(),
      },
      storage: memoryStorage(log, files),
    }),
  };
}

async function start(count: number) {
  const db = await testDb();
  await db.rpc('aro_add_credits', { p_user: 'u1', p_amount: 100, p_reason: 'test' });
  const saved = await db.rpc<any>('aro_asset_save', { p_user: 'u1', p: {
    kind: 'video', title: 'Business talk', source: 'upload',
    version: { storage_bucket: 'aro-assets', storage_path: 'u1/uploads/talk.mp4', mime: 'video/mp4', bytes: 40_000_000 },
  } });
  const asset = await db.rpc<any>('aro_asset_get', { p_user: 'u1', p_id: saved.asset.id });
  const plan = clipsPlan(asset, { count, seconds: 30 }, KEY);
  if (typeof plan === 'string') throw new Error(plan);
  const out = await db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: plan.title, jobs: plan.jobs }, p_approve: true });
  assert(out?.plan, JSON.stringify(out));
  return { db, plan: out.plan, assetId: saved.asset.id };
}

const credits = async (db: Awaited<ReturnType<typeof testDb>>) => (await db.sql<{ balance: number }>(`select balance from aro_credit_balances where user_id = 'u1'`))[0]?.balance ?? 0;

Deno.test({ name: 'video.clips + video.clip: scans in windows, picks the moments, makes each short into the Library', ...pg, fn: async () => {
  const { db, plan, assetId } = await start(3);
  const log: string[] = [];
  const files = new Map<string, Uint8Array>();
  const fetchImpl = world(log, 600);
  const d = deps(db, fetchImpl, log, files);
  assertEquals(await runJob(d), 'completed');
  // The first window alone (it says how long the video is), then the other two together.
  assertEquals(log.filter((l) => l.startsWith('scan')), ["scan 0+244", "scan 240+244", "scan 480+120"]);
  const paths = clipsPaths('u1', KEY);
  assert(files.has(paths.analysis), 'the picks are saved');
  assertEquals([...files.keys()].filter((k) => k.includes('/scan-')).length, 0, 'the window scans are tidied up');
  const find = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: plan.jobs[0].id });
  assertEquals(find.state, 'completed');
  assertEquals(find.output.picks.length, 3);
  assertStringIncludes(find.output.summary, 'Found 3 moments');
  const [transcript] = await db.sql<any>(`select a.kind, a.title, v.inline_text from aro_assets a join aro_asset_versions v on v.asset_id = a.id where a.id = '${find.asset_id}'`);
  assertEquals(transcript.kind, 'text');
  assertStringIncludes(transcript.inline_text, '## Transcript');

  for (let i = 0; i < 3; i++) assertEquals(await runJob(d), 'completed');
  assertEquals(log.filter((l) => l.startsWith('cut')).length, 3);
  assert(log.filter((l) => l.startsWith('cut')).every((l) => /words=\d{2,}/.test(l) && l.endsWith('faces=true')), 'each cut gets its words and faces');
  for (let i = 0; i < 3; i++) {
    const job = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: plan.jobs[i + 1].id });
    assertEquals(job.state, 'completed');
    assertEquals(job.output.storage_path, paths.clip(i));
    const [row] = await db.sql<any>(`select a.kind, a.title, v.storage_path, v.mime, v.meta from aro_assets a join aro_asset_versions v on v.asset_id = a.id where a.id = '${job.asset_id}'`);
    assertEquals([row.kind, row.storage_path, row.mime], ['video', paths.clip(i), 'video/mp4']);
    assertEquals([row.meta.engine, row.meta.aspect, row.meta.width, row.meta.height, row.meta.poster_path, row.meta.source_asset],
      ['ARO Clips 1.0', '9:16', 1080, 1920, paths.poster(i), assetId]);
    assertEquals(row.meta.framed_on_faces, 1);
    assertEquals(row.title, find.output.picks[i].title);
  }
  assertEquals(await credits(db), 65, '20 + 3 × 5 credits were used');
} });

Deno.test({ name: 'video.clip: a short past the number of moments found, or one that keeps failing, costs nothing', ...pg, fn: async () => {
  const { db, plan } = await start(4);
  const log: string[] = [];
  const files = new Map<string, Uint8Array>();
  // 70 seconds of talk only has room for two 30-second shorts; the second short's encoder keeps failing.
  const d = deps(db, world(log, 70, 1), log, files);
  assertEquals(await runJob(d), 'completed');
  const find = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: plan.jobs[0].id });
  assertEquals(find.output.picks.length, 2);
  assertStringIncludes(find.output.summary, 'Only 2 parts of the video fit');
  const outcomes: string[] = [];
  for (let i = 0; i < 12; i++) {
    const r = await runJob(d);
    if (r === 'none') break;
    outcomes.push(r);
  }
  const states = await Promise.all(plan.jobs.slice(1).map((j: any) => db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: j.id })));
  assertEquals(states.map((s) => s.state), ['completed', 'failed', 'failed', 'failed']);
  assertStringIncludes(states[1].error_message, 'encoder broke');
  assertStringIncludes(states[2].error_message, 'only had room for 2 clips');
  assertEquals(await credits(db), 75, 'only the scan and the one short were paid for');
} });

Deno.test('chat: clips requests are recognised; questions and other videos are not', () => {
  for (const t of [
    'Make 3 shorts from my podcast',
    'cut my livestream into tiktoks',
    'Turn my interview video into reels with captions',
    'Can you make a few clips from my latest video?',
    'give me one short from this lecture',
    'Please pull two highlights out of our webinar recording',
  ]) assert(wantsClips(t), t);
  for (const t of [
    'How do I make shorts from my video?',
    'Make a short video about the ocean',
    'Make a video of my car model',
    'What are reels?',
    'make 3 shorts',
    'Make a short intro for my video',
    'Make a short video of my car model',
  ]) assert(!wantsClips(t), t);
});

Deno.test('chat: settings read from the message', () => {
  assertEquals(clipsFromText('make 2 shorts of 45 seconds from my podcast').count, 2);
  assertEquals(clipsFromText('make 2 shorts of 45 seconds from my podcast').seconds, 45);
  assertEquals(clipsFromText('three 1-minute clips from my video').count, 3);
  assertEquals(clipsFromText('three 1-minute clips from my video').seconds, 60);
  assertEquals(clipsFromText('ten clips from my video, 5 sec').count, 4);
  assertEquals(clipsFromText('ten clips from my video, 5 sec').seconds, 15);
  assertEquals(clipsFromText('a short from my stream without captions').captions, false);
  assertEquals(clipsFromText('a short from my stream').count, 1);
  assertEquals(clipsFromText('clips from my stream').count, undefined);
  assert(clipsEnabled((k) => ({ ARO_CLIPS: 'on', SANDBOX_URL: 'https://s' } as Record<string, string>)[k]));
  assert(!clipsEnabled((k) => ({ SANDBOX_URL: 'https://s' } as Record<string, string>)[k]));
});

Deno.test('chat: proposeClips uses the newest uploaded video, never ARO\'s own', () => {
  const up = (id: string, title: string, source = 'upload') => ({ id, title, kind: 'video', has_file: true, mime: 'video/mp4', source, meta: {} });
  const none = proposeClips('make shorts from my video', [up(VIDEO, 'Film', 'job')], KEY);
  assert('reply' in none);
  assertStringIncludes(none.reply, 'Make shorts');
  const two = proposeClips('make 2 shorts from my podcast', [up(VIDEO, 'Episode 12'), up('33333333-3333-4333-8333-333333333333', 'Old')], KEY);
  assert(!('reply' in two));
  assertEquals(two.jobs.length, 3);
  assertEquals(two.jobs[0].input.from_assets, [VIDEO]);
  assertEquals(two.credits, 30);
  assertStringIncludes(two.intro, '2 shorts from "Episode 12"');
  assert(two.notes.some((n) => n.includes('newest uploaded video')));
});

Deno.test({ name: 'chat: "make shorts from my podcast" proposes a plan to approve; off without ARO_CLIPS', ...pg, fn: async () => {
  const db = await testDb();
  const send = (text: string, env: (k: string) => string | undefined) =>
    chatRouter(new Request('http://localhost/ai-router', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'aro', model: 'auto', conversationId: 'c1', messages: [{ role: 'user', content: text }] }),
    }), {
      verify: () => Promise.resolve({ uid: 'u1' }), db, storage: null,
      fetchImpl: (() => Promise.reject(new Error('no model call'))) as typeof fetch, env,
    }).then(async (r) => {
      const frames = (await r.text()).split('\n\n').map((l) => l.replace(/^data: /, '')).filter((l) => l && l !== '[DONE]').map((l) => JSON.parse(l));
      return { frames, answer: frames.filter((f) => f.delta).map((f) => f.delta).join('') };
    });
  const on = (k: string) => ({ ARO_CLIPS: 'on', SANDBOX_URL: 'https://sandbox.example/v2/sb1' } as Record<string, string>)[k];

  const empty = await send('Make 3 shorts from my podcast', on);
  assert(!empty.frames.some((f) => f.plan));
  assertStringIncludes(empty.answer, 'Video Studio');

  await db.rpc('aro_asset_save', { p_user: 'u1', p: {
    kind: 'video', title: 'Episode 12', source: 'upload',
    version: { storage_bucket: 'aro-assets', storage_path: 'u1/uploads/ep12.mp4', mime: 'video/mp4', bytes: 40_000_000 },
  } });
  const out = await send('Make 2 shorts from my podcast', on);
  const planId = out.frames.find((f) => f.plan)?.plan.id;
  assert(planId, out.answer);
  const plan = await db.rpc<any>('aro_job_plan_get', { p_user: 'u1', p_plan: planId });
  assertEquals(plan.state, 'proposed');
  assertEquals(plan.total_credits, 30);
  const jobs = await db.sql<any>(`select engine, input from aro_jobs where plan_id = '${planId}' order by seq`);
  assertEquals(jobs.map((j: any) => j.engine), ['video.clips', 'video.clip', 'video.clip']);
  assertEquals(new Set(jobs.map((j: any) => j.input.key)).size, 1);
  assertStringIncludes(out.answer, 'Episode 12');

  const off = await send('Make 2 shorts from my podcast', (k) => (k === 'SANDBOX_URL' ? 'https://sandbox.example/v2/sb1' : undefined));
  assert(!off.frames.some((f) => f.plan), 'no clips plan when ARO_CLIPS is off');
} });

Deno.test({ name: 'kit_submit clips: a plan for the user\'s own video, approved or proposed; off without ARO_CLIPS; others\' videos not found', ...pg, fn: async () => {
  const db = await testDb();
  await db.rpc('aro_add_credits', { p_user: 'u1', p_amount: 100, p_reason: 'test' });
  const mine = await db.rpc<any>('aro_asset_save', { p_user: 'u1', p: {
    kind: 'video', title: 'Business talk', source: 'upload',
    version: { storage_bucket: 'aro-assets', storage_path: 'u1/uploads/talk.mp4', mime: 'video/mp4', bytes: 40_000_000 },
  } });
  const theirs = await db.rpc<any>('aro_asset_save', { p_user: 'u2', p: {
    kind: 'video', title: 'Not yours', source: 'upload',
    version: { storage_bucket: 'aro-assets', storage_path: 'u2/uploads/x.mp4', mime: 'video/mp4', bytes: 1_000 },
  } });
  const on = (k: string) => ({ ARO_CLIPS: 'on', SANDBOX_URL: 'https://sandbox.example/v2/sb1' } as Record<string, string>)[k];
  const call = (body: Record<string, unknown>, env: (k: string) => string | undefined = on) =>
    jobsApi(new Request('http://x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'kit_submit', kit: 'clips', ...body }) }), {
      verify: () => Promise.resolve({ uid: 'u1' }), db, env, engines: { 'video.clips': clipsFind, 'video.clip': clipCut },
      endpointsFor: () => [], fetchImpl: (() => Promise.reject(new Error('no network'))) as typeof fetch, background: () => {},
    }).then(async (r) => ({ status: r.status, ...(await r.json()) }));

  const off = await call({ input: { asset_id: mine.asset.id } }, () => undefined);
  assertEquals(off.status, 400);
  assertStringIncludes(off.error, 'not available');
  const other = await call({ input: { asset_id: theirs.asset.id } });
  assertEquals(other.status, 404);

  const proposed = await call({ input: { asset_id: mine.asset.id, count: 2, seconds: 45 }, approve: false });
  assertEquals(proposed.status, 200, JSON.stringify(proposed));
  assertEquals(proposed.plan.state, 'proposed');
  assertEquals(proposed.plan.jobs.length, 3);
  assertEquals(await credits(db), 100, 'nothing reserved before approval');

  const started = await call({ input: { asset_id: mine.asset.id, count: 1 } });
  assertEquals(started.status, 200, JSON.stringify(started));
  assert(started.plan.state !== 'proposed');
  assertEquals(await credits(db), 75, '20 + 5 reserved');
} });
