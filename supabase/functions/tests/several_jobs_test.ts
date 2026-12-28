// Several jobs at once, with proof (docs/SEVERAL_JOBS.md): pictures of the real product, the owner's words to a running
// job, a money limit, a pause, and the chat that knows how the jobs are doing.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../aro-jobs/handler.ts';
import { codeProject } from '../aro-jobs/code_engine.ts';
import { bestPictures, freshPictures, type Picture, plainState, visibleChanges } from '../aro-jobs/proof.ts';
import { handleRequest as chatRequest } from '../ai-router/handler.ts';
import { askDesk, deskRequest } from '../_shared/job_desk.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { fakeRepo, githubFetch, scriptedModel } from './agent_harness.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 7)));
const TOKEN = 'github_pat_SECRET_do_not_store_123';
const MODEL: Endpoint = { provider: 'openai', kind: 'openai', baseUrl: 'https://model.example/v1', apiKey: 'k', model: 'coder', servedBy: 'test' };
const JPEG = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4));

class MemoryStorage implements StorageApi {
  files = new Map<string, Uint8Array>();
  signedUploadUrl() { return Promise.resolve(''); }
  signedDownloadUrl(_b: string, path: string) { return Promise.resolve(`https://storage.example/sign/${path}?token=t`); }
  remove(_b: string, paths: string[]) { for (const p of paths) this.files.delete(p); return Promise.resolve(); }
  upload(_b: string, path: string, body: Uint8Array) { this.files.set(path, body); return Promise.resolve(); }
  download(_b: string, path: string) { return Promise.resolve({ body: this.files.get(path) ?? new Uint8Array(), contentType: 'image/jpeg' }); }
  list() { return Promise.resolve([]); }
}

type Script = Parameters<typeof scriptedModel>[0];

/** One server with a fake repository, model, browser and file store. */
async function server(script: Script, opts: { browser?: boolean; repos?: string[] } = {}) {
  const db = await testDb();
  const repo = fakeRepo({ 'README.md': '# app\n' });
  const model = scriptedModel(script);
  const gh = githubFetch(repo, model.handler);
  const storage = new MemoryStorage();
  let checks = 0;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://sandbox.example/')) {
      if (url.endsWith('/run')) return Response.json({ id: `job-000${++checks}`, status: 'IN_QUEUE' });
      return Response.json({ id: 'x', status: 'COMPLETED', output: {
        timed_out: false, duration_ms: 9000, setup: 'chromium', exit_code: 0, output: '/ - HTTP 200\nNo problems found.', screenshots: [{ path: '/', view: 'desktop', jpeg: JPEG }, { path: '/', view: 'phone', jpeg: JPEG }],
      } });
    }
    if (url.startsWith('https://storage.example/sign/')) return new Response(new Uint8Array([0xff, 0xd8, 0xff, 1]));
    if (typeof init?.body === 'string' && init.body.includes('You are ARO Vision')) return new Response('busy', { status: 503 });
    return await gh(url, init);
  }) as typeof fetch;
  const env = (n: string) => (({ ARO_SECRETS_KEY: KEY, ...(opts.browser ? { SANDBOX_URL: 'https://sandbox.example/v2/x', SANDBOX_API_KEY: 'k', ARO_MODEL_API_KEY: 'k' } : {}) }) as Record<string, string>)[n];
  const pending: Promise<unknown>[] = [];
  const call = async (body: Record<string, unknown>, uid = 'u1') => {
    const r = await handleRequest(new Request('http://localhost/aro-jobs', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify(body) }), {
      verify: () => Promise.resolve({ uid }), db, fetchImpl, env,
      engines: { 'code.project': codeProject({ endpoints: [MODEL], env }) }, storage, model3d: null, background: (p) => pending.push(p),
    });
    return { status: r.status, ...(await r.json()) };
  };
  const settle = async () => { while (pending.length) await pending.shift(); };
  const start = async (message: string, input: Record<string, unknown> = {}, title = message) => {
    const out = await call({ action: 'job_submit', engine: 'code.project', title: `acme/app · ${title}`, input: { repo: { owner: 'acme', name: 'app' }, message, ...input }, github_token: TOKEN });
    assertEquals(out.status, 200, JSON.stringify(out));
    return out.plan.jobs[0].id as string;
  };
  /** Lets the scheduler run the job until it ends or waits. */
  const run = async (id: string) => {
    for (let i = 0; i < 12; i++) {
      await settle();
      const job = (await call({ action: 'job_get', id })).job;
      if (['completed', 'failed', 'cancelled', 'waiting_for_user_approval'].includes(job.state)) { await settle(); return job; }
      await db.sql(`update aro_jobs set lease_until = now() - interval '1 second' where id = $1`, [id]);
    }
    return (await call({ action: 'job_get', id })).job;
  };
  return { db, repo, model, storage, call, settle, start, run, checks: () => checks };
}

const write = (path: string, content: string) => ({ calls: [{ name: 'write_file', args: { path, content } }] });
const commit = (message: string) => ({ calls: [{ name: 'commit_and_push', args: { message } }] });
const plan = (...status: string[]) => ({ calls: [{ name: 'set_plan', args: { goal: 'A page', steps: status.map((s, i) => ({ title: `Step ${i + 1}`, status: s })) } }] });
const look = { calls: [{ name: 'check_in_browser', args: {} }] };
const told = (body: any): string => body.messages.filter((m: any) => m.role === 'user').map((m: any) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n---\n');

Deno.test({ name: 'a build that changed a page is not finished before there is a picture of the real product', ...pg, fn: async () => {
  const s = await server([
    plan('in_progress'), write('index.html', '<h1>Hi</h1>\n'), commit('Add the page'), plan('done'), { text: 'All done.' },
    // Told to take the pictures.
    look, { text: 'The page looks right on a phone and a computer.' },
  ], { browser: true });
  const id = await s.start('Build a hello page');
  const job = await s.run(id);
  assertEquals(job.state, 'completed', JSON.stringify(job.output));
  assertStringIncludes(told(s.model.seen.at(-2)), 'there is no picture of them yet');
  assertEquals(job.output.pictures.map((p: Picture) => [p.path, p.view]), [['/', 'desktop'], ['/', 'phone']]);
  assertEquals(job.output.pictures[0].commit, job.output.commits[0].sha, 'the version it shows');
  assertStringIncludes(job.output.pictures[0].url, `/u1/builds/${id}/00.jpg`);
  assert(s.storage.files.has(`u1/builds/${id}/00.jpg`), 'kept next to the job');
  assertEquals(job.output.no_picture, null);
  assertStringIncludes(job.output.report, '## Pictures of the real product');
  assertEquals(job.plain, 'ready');
  // The brief: the owner's words, what it owns, its limits, what finished means. The worker got it too.
  assertEquals(job.output.brief.goal, 'Build a hello page');
  assertStringIncludes(JSON.stringify(s.model.seen[0].messages[0]), 'You own: acme/app');
  // The owner looked at it.
  assertEquals((await s.call({ action: 'job_accept', id }, 'u2')).status, 404);
  assertEquals((await s.call({ action: 'job_accept', id })).job.plain, 'done');
} });

Deno.test({ name: 'a picture taken before the last change is not proof of what was pushed', ...pg, fn: async () => {
  const s = await server([
    plan('in_progress'), write('index.html', '<h1>Hi</h1>\n'), look, write('index.html', '<h1>Hello</h1>\n'), commit('Add the page'), plan('done'), { text: 'All done.' },
    look, { text: 'It looks right.' },
  ], { browser: true });
  const job = await s.run(await s.start('Build a hello page'));
  assertEquals(job.state, 'completed');
  assertStringIncludes(told(s.model.seen.at(-2)), 'there is no picture of them yet');
  assertEquals(job.output.pictures.every((p: Picture) => p.commit === job.output.commits[0].sha), true);

  // Taken of exactly what was pushed: no second look is asked for.
  const t = await server([plan('in_progress'), write('index.html', '<h1>Hi</h1>\n'), look, commit('Add the page'), plan('done'), { text: 'All done.' }], { browser: true });
  const done = await t.run(await t.start('Build a hello page'));
  assertEquals([done.state, done.output.pictures.length, done.output.pictures[0].commit], ['completed', 2, done.output.commits[0].sha]);
} });

Deno.test({ name: 'without a browser the build says that nobody has looked at the pages', ...pg, fn: async () => {
  const s = await server([plan('in_progress'), write('index.html', '<h1>Hi</h1>\n'), commit('Add the page'), plan('done'), { text: 'All done.' }]);
  const job = await s.run(await s.start('Build a hello page'));
  assertEquals(job.state, 'completed');
  assertEquals(job.output.pictures, []);
  assertStringIncludes(job.output.no_picture, 'nobody has looked at them yet');
  assertStringIncludes(job.output.report, 'nobody has looked at them yet');
} });

Deno.test({ name: "the owner's words reach the running build exactly, once, and before it calls itself finished", ...pg, fn: async () => {
  const s = await server([
    plan('in_progress'), write('api.ts', 'export const a = 1;\n'), commit('Add the API'), plan('done'), { text: 'All done.' },
    plan('done', 'in_progress'), write('api.ts', 'export const a = 2;\n'), commit('Use 2'), plan('done', 'done'), { text: 'Now it is 2.' },
  ]);
  const id = await s.start('Build an API');
  const words = 'Wait o, make am 2 instead of 1 abeg';
  assertEquals((await s.call({ action: 'job_note', id, text: words }, 'u2')).status, 404);
  assertEquals((await s.call({ action: 'job_note', id, text: '  ' })).status, 400);
  assertEquals((await s.call({ action: 'job_note', id, text: words })).status, 200);
  const job = await s.run(id);
  assertEquals(job.state, 'completed', JSON.stringify(job));
  assertEquals(job.output.notes.map((n: any) => n.text), [words]);
  assertEquals(told(s.model.seen.at(-1)).split(words).length, 2, 'told once, word for word');
  assertStringIncludes(job.output.report, '## What you added on the way');
  assertEquals((await s.call({ action: 'job_note', id, text: 'one more' })).error, 'This job has ended. Start a new one for the change.');
} });

Deno.test({ name: 'paused by the owner, then it goes on from the same place', ...pg, fn: async () => {
  const s = await server([plan('in_progress'), { text: 'I planned the work.' }, write('api.ts', 'x\n'), commit('Add it'), plan('done'), { text: 'Done.' }]);
  const id = await s.start('Build an API');
  await s.call({ action: 'job_note', id, pause: true });
  const paused = await s.run(id);
  assertEquals([paused.state, paused.plain, paused.output.waiting.own], ['waiting_for_user_approval', 'paused', 'paused']);
  const calls = s.model.seen.length;
  assertEquals((await s.call({ action: 'job_reply', id, reply: { approve: true } })).status, 200);
  const job = await s.run(id);
  assertEquals([job.state, job.output.commits.length], ['completed', 1]);
  assert(s.model.seen.length > calls);
  assertFalse(told(s.model.seen.at(-1)).includes('Pause'), 'the pause itself is not told to the agent');
} });

Deno.test({ name: 'at its money limit a build stops and asks; no ends it honestly, yes gives it as much again', ...pg, fn: async () => {
  const script: Script = [plan('in_progress'), { text: 'I planned the work.' }, write('api.ts', 'x\n'), commit('Add it'), plan('done'), { text: 'Done.' }];
  for (const yes of [true, false]) {
    const s = await server(script);
    const id = await s.start('Build an API', { budget_usd: 0.5 });
    await s.db.sql(`insert into aro_usage_events (user_id, trace_id, surface, provider, model, served_by, cost_usd, status) values ('u1', $1, 'agent', 'aro', 'm', 'test', 0.6, 'ok')`, [id]);
    const held = await s.run(id);
    assertEquals([held.state, held.plain, held.output.waiting.own], ['waiting_for_user_approval', 'needs_you', 'budget'], JSON.stringify(held));
    assertStringIncludes(held.output.waiting.text, 'another $0.50');
    await s.call({ action: 'job_reply', id, reply: { approve: yes } });
    const job = await s.run(id);
    assertEquals(job.state, yes ? 'completed' : 'failed');
    if (yes) assertEquals(job.output.budget_usd, 1);
    else assertStringIncludes(job.error_message, 'You kept the limit of $0.50');
  }
  assertStringIncludes(String(codeProject().validate({ repo: { owner: 'a', name: 'b' }, message: 'Build', budget_usd: 500 })), 'The limit must be between');
} });

Deno.test('which changes are visible, the best pictures, and signing only a job\'s own files', async () => {
  assertEquals(visibleChanges(['src/App.tsx', 'lib/screens/home.dart', 'lib/data/api.dart', 'styles/a.css', 'src/App.test.tsx', 'api.ts', 'test/x.html']), ['src/App.tsx', 'lib/screens/home.dart', 'styles/a.css']);
  const p = (path: string, view: 'desktop' | 'phone', round: number): Picture => ({ path, view, url: `https://x/${path}${round}`, round });
  const best = bestPictures([p('/', 'desktop', 1), p('/', 'phone', 1), p('/a', 'phone', 2), p('/', 'desktop', 3), p('/b', 'phone', 3), p('/c', 'phone', 3), p('/d', 'phone', 3)]);
  assertEquals(best.length, 6);
  assertEquals(best.filter((x) => x.path === '/').map((x) => [x.view, x.round]), [['desktop', 3], ['phone', 1]]);
  const signed = await freshPictures(new MemoryStorage(), 'u1', 'j1', [{ file: 'u1/builds/j1/00.jpg' }, { file: 'u2/builds/j1/00.jpg' }, { file: 'u1/builds/j1/../../../u2/a.jpg' }, null]);
  assertEquals(signed.map((x) => x.file), ['u1/builds/j1/00.jpg']);
  assertEquals(plainState({ state: 'completed', engine: 'image.generate' }), 'done');
  assertEquals(plainState({ state: 'waiting_for_dependency' }), 'waiting');
});

Deno.test('only clear sentences are about running jobs', () => {
  const cases: [string, ReturnType<typeof deskRequest>][] = [
    ['How is my build going?', 'status'], ['ok so is the video ready yet?', 'status'], ['What are you working on right now?', 'status'], ['show my background tasks', 'status'],
    ["what's the status of the shop build", 'status'], ['any news on my research?', 'status'], ['Tell the shop build to use green buttons', 'tell'], ['In the running build: use green', 'tell'],
    ['pause the build', 'pause'], ['Please continue my shop build', 'resume'], ['stop the build', 'stop'],
    // Not about jobs of ARO.
    ["What's my job?", null], ['For my job: write a CV', null], ['How do I build a house?', null], ['How is the weather going to be?', null], ['Build me a website', null],
    ['tell me about the build process of Flutter', null], ['What is a background job in Linux?', null], ['How are images stored?', null], ['Stop the music', null], ['Continue', null],
  ];
  for (const [said, want] of cases) assertEquals(deskRequest(said), want, said);
});

Deno.test({ name: 'the chat answers about jobs at once, passes a change on word for word, and asks which one when it is not clear', ...pg, fn: async () => {
  const s = await server([plan('in_progress'), { text: 'x' }]);
  assertEquals(await askDesk(s.db, 'u1', 'How is my build going?', 'How is my build going?'), null, 'nothing to tell: a normal message');
  const a = await s.start('Build a shop', {}, 'Build a shop');
  // A second build, on another repository.
  await s.db.sql(`insert into aro_jobs (plan_id, user_id, engine, title, state, step, output, input) select plan_id, user_id, engine, 'acme/school · Build a school site', 'running', step, '{}', input from aro_jobs where id = $1`, [a]);
  const status = await askDesk(s.db, 'u1', 'How are my builds going?', '');
  assertStringIncludes(status!, '2 jobs are open');
  assertStringIncludes(status!, 'Build a school site');
  assertStringIncludes((await askDesk(s.db, 'u1', 'tell the build to use green', 'tell the build to use green'))!, 'Which one do you mean?');
  const words = 'Tell the shop build to use GREEN buttons, abeg';
  assertStringIncludes((await askDesk(s.db, 'u1', words, words))!, 'in your exact words');
  assertEquals((await s.db.sql<{ body: string; job_id: string }>('select body, job_id from aro_job_notes')).map((n) => [n.body, n.job_id]), [[words, a]]);
  assertEquals(await askDesk(s.db, 'u2', 'How is my build going?', ''), null, "another user's jobs are never told");

  // Through the chat itself, without any model.
  const res = await chatRequest(new Request('http://x/ai-router', { method: 'POST', body: JSON.stringify({ provider: 'aro', model: 'aro-1.5', messages: [{ role: 'user', content: 'How are my builds going?' }] }) }), {
    verify: () => Promise.resolve({ uid: 'u1' } as any), db: s.db, env: () => undefined, fetchImpl: (() => { throw new Error('no model call'); }) as unknown as typeof fetch,
  });
  assertStringIncludes(await res.text(), 'jobs are open');
  await s.settle();
} });

Deno.test({ name: "a user's notes to jobs go with their account", ...pg, fn: async () => {
  const db: TestDb = await testDb();
  assert((await db.rpc<string[]>('aro_account_tables', {})).includes('aro_job_notes'));
} });
