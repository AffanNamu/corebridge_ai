// Explanation films as jobs (docs/DESIGN_VISUALIZATION.md): asking for one, writing and changing it, the video with its kept
// scenes, what a user's plan includes, and the page that plays it.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as chatRequest } from '../ai-router/handler.ts';
import { handleRequest as assetsRequest } from '../aro-assets/handler.ts';
import { LIVE_ENGINES } from '../aro-jobs/engines.ts';
import { explainFilm, explainVideo, MAX_FAILED_RENDERS } from '../aro-jobs/explain_engine.ts';
import { runJob } from '../aro-jobs/runner.ts';
import { filmRequest } from '../_shared/explain/ask.ts';
import { LESSONS } from '../_shared/explain/library.ts';
import { compile, type FilmSpec, sceneMarks } from '../_shared/explain/scene.ts';
import { storedFilm, withScene } from '../_shared/explain/write.ts';
import { proposePlan } from '../_shared/orchestrator.ts';
import { FILTER_BRIEF, FILTER_TURNS, type Kept, runEngine, type Turn, world } from './electronics_world.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const cpu = LESSONS.find((l) => l.id === 'cpu8')!.film;
const ID = '11111111-1111-4111-8111-111111111111';

Deno.test('a film is made for someone who asks to see it, never for a plain question', () => {
  for (const t of [
    'Show me how an 8-bit processor works.', 'show how a buck converter works', 'Can you animate how data moves through a pipeline in a CPU?', 'Visualize the memory hierarchy of a processor',
    'Explain a MOSFET visually', 'Make a short step-by-step video of how an ADC works', 'Create an animation of current flow in a bridge rectifier', 'I want an explainer about logic gates', 'show me what happens inside a transistor when it switches',
  ]) assert(filmRequest(t), t);
  for (const t of [
    'How does an 8-bit processor work?', 'What is an ALU?', 'Design and simulate a 1 kHz low-pass filter', 'Make a video advert for my phone shop with a new processor', 'Show me how to cook jollof rice', 'Show me my projects',
    'make a cinematic video of a robot', 'explain registers to me', 'show me how the human heart works', 'write a song about memory', 'make a video about my electronics shop called Chip City',
  ]) assertFalse(filmRequest(t), t);
  const t = 'Show me how an 8-bit processor works.';
  assertEquals(proposePlan(t, { films: true })!.jobs, [{ engine: 'explain.film', title: 'Draw it step by step', input: { brief: t } }]);
  assertEquals([proposePlan(t), proposePlan('How does an 8-bit processor work?', { films: true })], [null, null]);
});

const PIPE = {
  title: 'A pipelined processor', parts: [
    { id: 'fetch', label: 'Fetch', note: 'reads the instruction', kind: 'memory' }, { id: 'decode', label: 'Decode', kind: 'control' },
    { id: 'execute', label: 'Execute', kind: 'compute' }, { id: 'write', label: 'Write back', kind: 'memory' },
  ],
  links: [{ id: 'a', from: 'fetch', to: 'decode' }, { id: 'b', from: 'decode', to: 'execute' }, { id: 'c', from: 'execute', to: 'write' }],
  scenes: [
    { title: 'Fetch', say: 'The first stage reads an instruction from memory.', show: ['fetch'] },
    { title: 'Decode', say: 'The next stage works out what the instruction asks for.', show: ['decode'], moves: [{ step: 1, link: 'a', value: 'ADD' }] },
    { title: 'Execute', say: 'The sum is worked out while a second instruction is already being decoded.', show: ['execute'], moves: [{ step: 1, link: 'b', value: '2 + 3' }], values: [{ step: 1, part: 'execute', text: '5' }] },
    { title: 'Write back', say: 'The result is stored. Every stage works at the same time.', show: ['write'], moves: [{ step: 1, link: 'c', value: '5' }], whole: true },
  ],
};
const turn = (edit?: (p: any) => void): Turn => { const p = structuredClone(PIPE); edit?.(p); return ['submit_explanation', p]; };
const noTools = () => { throw new Error('no tool runs here'); };

Deno.test('a checked lesson costs nothing; anything else is written, checked and corrected', async () => {
  const none = world([], noTools), lesson = await runEngine(explainFilm, none.ctx, { brief: 'Show me how an 8-bit processor works.' });
  assertEquals([lesson.end.kind, none.asked.length, lesson.end.output.film.made], ['done', 0, 'lesson']);
  const { look: _look, ...shown } = storedFilm(lesson.end.asset.version.meta)!;
  assertEquals(shown, cpu);
  assertStringIncludes(lesson.end.asset.version.text, '1. **');
  assertStringIncludes(lesson.end.output.summary, 'Nothing in it was measured.');

  const w = world([turn((p) => { p.scenes[1].moves[0].link = 'nowhere'; }), turn()], noTools), made = await runEngine(explainFilm, w.ctx, { brief: 'Show me how a pipelined processor works' });
  assertEquals([made.end.kind, w.asked.length, made.end.output.film.made, made.end.output.film.steps], ['done', 2, 'written', ['Fetch', 'Decode', 'Execute', 'Write back']]);
  assertStringIncludes(w.asked[1].user, '"nowhere", which does not exist');
  // It can't call itself a result, whatever the model writes.
  const boast = world([turn((p) => { p.scenes[0].basis = 'verified'; p.scenes[0].result = [{ label: 'x', value: '1', ok: true }]; })], noTools);
  const film: FilmSpec = (await runEngine(explainFilm, boast.ctx, { brief: 'Show me how a pipelined processor works' })).end.asset.version.meta.film;
  assertEquals([compile(film).scenes.map((s) => s.basis), film.scenes.some((s) => 'result' in s || 'wave' in s || 'plot' in s)], [['concept', 'concept', 'concept', 'concept'], false]);

  const bad = turn((p) => { p.parts = []; }), never = world([bad, bad, bad], noTools), end = (await runEngine(explainFilm, never.ctx, { brief: 'Show me how a pipelined processor works' })).end;
  assertEquals([end.kind, never.asked.length], ['fail', 3]);
});

/** A Library of one asset, and a storage that remembers which files exist. */
function shelf(ctx: any, film: FilmSpec, files = new Set<string>()) {
  const signed: string[] = [];
  ctx.db = { rpc: (fn: string, a: any) => Promise.resolve(fn === 'aro_asset_get' && a.p_user === 'u1' && a.p_id === ID ? { title: film.title, text: 'x', source: 'job', meta: { film, film_made: 'written' } } : null) };
  ctx.storage = {
    signedUploadUrl: (_b: string, path: string) => (signed.push(path), Promise.resolve(`https://store.example/${path}`)),
    signedDownloadUrl: (_b: string, path: string) => (files.has(path) ? Promise.resolve(`https://store.example/get/${path}`) : Promise.reject(new Error('not found'))),
  };
  return { files, signed };
}

Deno.test('one step is changed: the others keep their words and their length', async () => {
  const spec = (await runEngine(explainFilm, world([turn()], noTools).ctx, { brief: 'Show me how a pipelined processor works' })).end.asset.version.meta.film as FilmSpec;
  const w = world([['submit_scene', { ...PIPE.scenes[1], title: 'Decode it', say: 'Now it finds out which numbers to add.' }]], noTools);
  shelf(w.ctx, spec);
  const { end } = await runEngine(explainFilm, w.ctx, { target_asset_id: ID, scene: 1, change: 'say it more simply' });
  assertEquals(end.kind, 'done', JSON.stringify(end));
  const now = end.asset.version.meta.film as FilmSpec;
  assertEquals(now.scenes.map((s) => s.title), ['Fetch', 'Decode it', 'Execute', 'Write back']);
  const [a, b] = [await sceneMarks(compile(spec)), await sceneMarks(compile(now))];
  assertEquals(a.map((x, i) => x === b[i])[0], true);
  assertEquals(a.map((x, i) => x === b[i])[3], true);
  // Somebody else's, a step that isn't there, and results of the tools.
  const other = world([], noTools); other.ctx.db = { rpc: () => Promise.resolve(null) };
  assertEquals((await runEngine(explainFilm, other.ctx, { target_asset_id: ID, scene: 1, change: 'simpler' })).end.kind, 'fail');
  shelf(other.ctx, spec);
  assertEquals((await runEngine(explainFilm, other.ctx, { target_asset_id: ID, scene: 9, change: 'simpler' })).end.kind, 'fail');
  shelf(other.ctx, { ...spec, scenes: spec.scenes.map((s) => ({ ...s, basis: 'verified' as const })) });
  assertStringIncludes((await runEngine(explainFilm, other.ctx, { target_asset_id: ID, scene: 1, change: 'say it runs at 9 GHz' })).end.message, 'can\'t be rewritten');
  assertEquals([explainFilm.validate({ target_asset_id: ID, scene: 1, change: '' }), explainFilm.validate({ brief: 'hi' })].map((x) => typeof x), ['string', 'string']);
});

/** The sandbox for videos: answers each job, or fails it. */
function studio(files: Set<string>, fails: (n: number, input: any) => boolean = () => false) {
  const jobs: any[] = [];
  let last: unknown;
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/status/')) return Promise.resolve(Response.json(last));
    const job = JSON.parse(String(init!.body)).input, bad = fails(jobs.length, job);
    jobs.push(job);
    if (!bad) files.add(decodeURIComponent(new URL(job.upload_url).pathname.slice(1)));
    last = { status: 'COMPLETED', output: bad ? { exit_code: 1, timed_out: false, output: 'the browser stopped', duration_ms: 900 } : { exit_code: 0, timed_out: false, output: '', duration_ms: 14_500, video: { seconds: job.mode === 'join_video' ? 17.9 : 3.6, width: 1920, height: 1080, bytes: 900_000, fps: 30, poster: job.mode === 'join_video' } } };
    return Promise.resolve(Response.json({ id: 'abcdefgh-1', status: 'IN_QUEUE' }));
  }) as typeof fetch;
  const env: Record<string, string> = { SANDBOX_URL: 'https://sandbox.example/v2/sb1', SANDBOX_API_KEY: 'k' };
  const ctx: any = { endpoints: [], fetchImpl, timeLeft: () => 300_000, sandbox: { env: (n: string) => env[n], fetchImpl, sleep: () => Promise.resolve() } };
  return { ctx, jobs };
}

Deno.test('the video: every scene once, joined; after a change only what changed; the cost is kept', async () => {
  const files = new Set<string>(), first = studio(files), store = shelf(first.ctx, cpu, files);
  const { end } = await runEngine(explainVideo, first.ctx, { from_assets: [ID] });
  assertEquals(end.kind, 'done', JSON.stringify(end));
  const n = cpu.scenes.length;
  assertEquals([first.jobs.length, first.jobs.at(-1).mode, first.jobs.at(-1).segment_urls.length], [n + 1, 'join_video', n]);
  assertEquals([end.output.work.scenes, end.output.work.rendered, end.output.work.reused, end.output.work.failed, end.output.work.per_scene.length], [n, n, 0, 0, n]);
  assertEquals(end.output.work.render_seconds, Math.round((n + 1) * 14.5 * 10) / 10);
  assert(store.signed.every((p) => p.startsWith('u1/')), 'only the user\'s own folder');
  assertEquals([end.asset.kind, end.asset.version.meta.film_of, end.asset.version.meta.poster_path?.endsWith('.jpg')], ['video', ID, true]);

  const changed = withScene(cpu, 2, { ...cpu.scenes[2], say: 'The ALU adds the two numbers.' }), second = studio(files);
  shelf(second.ctx, changed, files);
  const again = (await runEngine(explainVideo, second.ctx, { from_assets: [ID] })).end;
  assertEquals([again.output.work.rendered, again.output.work.reused, second.jobs.length], [2, n - 2, 3]);
  // An old tape is played over the finished film: no scene is rendered again, and an older sandbox that can't do it is not hidden.
  const old = studio(files); shelf(old.ctx, { ...cpu, look: { tape: 'tape_worn' } }, files);
  const taped = (await runEngine(explainVideo, old.ctx, { from_assets: [ID] })).end;
  assertEquals([taped.output.work.rendered, old.jobs.length, old.jobs[0].mode, old.jobs[0].tape, first.jobs.at(-1).tape], [0, 1, 'join_video', 'tape_worn', undefined]);
  assertStringIncludes(taped.asset.version.meta.notes[0], 'old-tape look');
  // Another shape is another picture.
  const tall = studio(files); shelf(tall.ctx, cpu, files);
  assertEquals((await runEngine(explainVideo, tall.ctx, { from_assets: [ID], aspect: '9:16' })).end.output.work.rendered, n);
});

Deno.test('failed renders are limited for the whole job, and one bad moment is survived', async () => {
  const never = studio(new Set(), () => true); shelf(never.ctx, cpu);
  const { end } = await runEngine(explainVideo, never.ctx, { from_assets: [ID] });
  assertEquals([end.kind, never.jobs.length, end.output.work.failed], ['fail', MAX_FAILED_RENDERS + 1, MAX_FAILED_RENDERS + 1]);
  assertStringIncludes(end.message, 'still plays');
  const files = new Set<string>(), once = studio(files, (n) => n === 1); shelf(once.ctx, cpu, files);
  const ok = (await runEngine(explainVideo, once.ctx, { from_assets: [ID] })).end;
  assertEquals([ok.kind, ok.output.work.failed, once.jobs.length], ['done', 1, cpu.scenes.length + 2]);
  assertEquals(typeof explainVideo.validate({ from_assets: [ID], aspect: '4:3' }), 'string');
});

Deno.test('a tested design brings its film along, and its scenes say where they come from', async () => {
  const kept = (JSON.parse(Deno.readTextFileSync(new URL('./fixtures/electronics.json', import.meta.url))) as { filter: Kept[] }).filter;
  let n = 0;
  const w = world(FILTER_TURNS, () => kept[n++]), { end } = await runEngine(LIVE_ENGINES['electronics.design'], w.ctx, { brief: FILTER_BRIEF, kind: 'circuit' });
  const film = storedFilm(end.asset.version.meta)!;
  assert(film.scenes.every((s) => s.basis === 'verified' || s.basis === 'design'), JSON.stringify(film.scenes.map((s) => s.basis)));
});

const assets = async (db: TestDb, uid: string, body: Record<string, unknown>) => {
  const r = await assetsRequest(new Request('http://x/aro-assets', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify(body) }), { verify: () => Promise.resolve({ uid }), db, storage: null, env: () => undefined });
  return { status: r.status, ...(await r.json()) };
};

Deno.test({ name: 'through the database: made, listed without its weight, played, and never dressed up as a result', ...pg, fn: async () => {
  const db = await testDb();
  const made = await db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: 'CPU', jobs: [{ engine: 'explain.film', title: 'Draw it', input: { brief: 'Show me how an 8-bit processor works.' } }] }, p_approve: true });
  assert(made.plan, JSON.stringify(made));
  await runJob({ db, engines: LIVE_ENGINES, deadline: Date.now() + 120_000, context: (_: unknown, timeLeft: () => number) => ({ ...world([], noTools).ctx, timeLeft }) } as any);
  const job = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: made.plan.jobs[0].id });
  assertEquals(job.state, 'completed', JSON.stringify(job));
  const [row] = (await assets(db, 'u1', { action: 'asset_list' })).assets;
  assertEquals([row.meta.has_film, row.meta.film, row.meta.film_made], [true, undefined, 'lesson']);
  const page = await assets(db, 'u1', { action: 'film_page', id: row.id });
  assertEquals([page.status, page.title, page.steps.length, page.steps[0].basis], [200, cpu.title, cpu.scenes.length, 'concept']);
  assertStringIncludes(page.html, "default-src 'none'");
  assertEquals((await assets(db, 'u2', { action: 'film_page', id: row.id })).status, 404);
  // Saved by hand with a "verified" mark: it plays, and says that it is a concept.
  const fake = await assets(db, 'u1', { action: 'asset_save', kind: 'text', title: 'Fake', source: 'chat', version: { text: 'x', mime: 'text/markdown', meta: { film: { ...cpu, scenes: cpu.scenes.map((s) => ({ ...s, basis: 'verified' })) } } } });
  const shown = await assets(db, 'u1', { action: 'film_page', id: fake.asset.id });
  assertEquals([shown.status, new Set(shown.steps?.map((s: any) => s.basis))], [200, new Set(['concept'])], JSON.stringify(shown).slice(0, 300));
  const note = await assets(db, 'u1', { action: 'asset_save', kind: 'text', title: 'Note', source: 'chat', version: { text: 'x', mime: 'text/plain' } });
  assertEquals((await assets(db, 'u1', { action: 'film_page', id: note.asset.id })).status, 404);
} });

Deno.test({ name: 'plans: open without a rule, then only for the plans in the rule, with a daily limit; the chat says so and answers in words', ...pg, fn: async () => {
  const db = await testDb();
  const start = (user = 'u1') => db.rpc<any>('aro_job_plan_create', { p_user: user, p_plan: { title: 'CPU', jobs: [{ engine: 'explain.film', title: 'Draw it', input: { brief: 'Show me how an 8-bit processor works.' } }] }, p_approve: true });
  assert((await start()).plan);
  await db.sql("insert into aro_plan_engines values ('premium', 'explain.film', 2)");
  const no = await start();
  assertEquals([no.plan, no.reason], [undefined, 'plan']);
  assertStringIncludes(no.error, 'Nothing was started or charged.');
  assertEquals((await db.sql<any>("select count(*)::int as n from aro_jobs where plan_id = $1 and state <> 'waiting_for_user_approval'", [no.plan_id]))[0].n, 0);
  // Approving it by hand is refused the same way.
  assertEquals((await db.rpc<any>('aro_job_plan_approve', { p_user: 'u1', p_plan: no.plan_id })).reason, 'plan');

  const env: Record<string, string> = { ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/aro/openai/v1', ARO_MODEL_API_KEY: 'k' };
  const prompts: string[] = [];
  const fetchImpl = ((_: string | URL | Request, init?: RequestInit) => {
    prompts.push(String(init?.body ?? ''));
    return Promise.resolve(new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'A processor fetches, decodes and executes.' } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } }));
  }) as typeof fetch;
  const chat = async () => (await chatRequest(new Request('http://x/ai-router', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify({ provider: 'aro', model: 'aro-1.5', orchestrate: true, messages: [{ role: 'user', content: 'Show me how an 8-bit processor works.' }] }) }), { verify: () => Promise.resolve({ uid: 'u1' }), db, env: (n) => env[n], fetchImpl })).text();
  const words = await chat();
  assertStringIncludes(words, 'Nothing was started or charged.');
  assertStringIncludes(words, 'fetches, decodes and executes');
  assertFalse(words.includes('"plan":{'));
  await db.sql("delete from aro_plan_engines");
  const drawn = await chat();
  assertStringIncludes(drawn, 'I have this one ready');
  // Switched off: an ordinary answer.
  await db.sql("update aro_engines set status = 'off' where id = 'explain.film'");
  assertFalse((await chat()).includes('I have this one ready'));
} });

Deno.test({ name: 'a changed step is a new version of the same item, and its video knows that it is older', ...pg, fn: async () => {
  const db = await testDb(), files = new Set<string>(), scene = cpu.scenes[2];
  const go = async (engine: string, input: Record<string, unknown>, ctx: any) => {
    const made = await db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: 'x', jobs: [{ engine, title: 'x', input }] }, p_approve: true });
    let job: any;
    for (let i = 0; i < 20 && !['completed', 'failed'].includes(job?.state); i++) {
      await runJob({ db, engines: LIVE_ENGINES, deadline: Date.now() + 120_000, context: (_: unknown, timeLeft: () => number) => ({ ...ctx, db, timeLeft }) } as any);
      job = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: made.plan.jobs[0].id });
    }
    assertEquals(job.state, 'completed', JSON.stringify(job));
    return job;
  };
  const id = (await go('explain.film', { brief: 'Show me how an 8-bit processor works.' }, world([], noTools).ctx)).asset_id;
  const store = { signedUploadUrl: (_: string, p: string) => Promise.resolve(`https://store.example/${p}`), signedDownloadUrl: (_: string, p: string) => (files.has(p) ? Promise.resolve(`https://store.example/get/${p}`) : Promise.reject(new Error('no'))) };
  const first = studio(files), video = await go('explain.video', { from_assets: [id] }, { ...first.ctx, storage: store });
  assertEquals(first.jobs.length, cpu.scenes.length + 1);
  const w = world([['submit_scene', { title: scene.title, say: 'The ALU adds the two numbers.', focus: scene.focus, moves: scene.flows, values: scene.set }]], noTools);
  assertEquals((await go('explain.film', { target_asset_id: id, scene: 2, change: 'shorter' }, w.ctx)).asset_id, id);
  const now = (await assets(db, 'u1', { action: 'asset_get', id })).asset;
  assertEquals([now.current_version, now.meta.film.scenes[2].say, now.links, now.used_by.map((u: any) => [u.id, u.stale])], [2, 'The ALU adds the two numbers.', [], [[video.asset_id, true]]]);
  // "Update": the same video again, from the new version. Only two scenes are rendered.
  const plan = (await db.rpc<any>('aro_job_refresh_derived', { p_user: 'u1', p_asset: id })).plan, second = studio(files);
  assert(plan, 'an update was offered');
  for (let i = 0; i < 6; i++) await runJob({ db, engines: LIVE_ENGINES, deadline: Date.now() + 120_000, context: (_: unknown, timeLeft: () => number) => ({ ...second.ctx, storage: store, db, timeLeft }) } as any);
  const again = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: plan.jobs[0].id });
  assertEquals(again.state, 'completed', JSON.stringify(again));
  assertEquals([again.output.work.reused, again.output.work.rendered, again.asset_id], [cpu.scenes.length - 2, 2, video.asset_id]);
} });
