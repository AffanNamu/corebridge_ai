// ARO Code background builds: the sealed GitHub token, waiting for the user, and a build that runs to the end.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { open, seal, secretKey } from '../_shared/secret_box.ts';
import { handleRequest } from '../aro-jobs/handler.ts';
import { codeProject } from '../aro-jobs/code_engine.ts';
import { filesAt } from '../_shared/fake_github.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import { fakeRepo, githubFetch, scriptedModel } from './agent_harness.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 7)));
const TOKEN = 'github_pat_SECRET_do_not_store_123';
const MODEL: Endpoint = { provider: 'openai', kind: 'openai', baseUrl: 'https://model.example/v1', apiKey: 'k', model: 'coder', servedBy: 'test' };

Deno.test('sealed secrets open only with the same key and for the same job', async () => {
  const key = (await secretKey((n) => (n === 'ARO_SECRETS_KEY' ? KEY : undefined)))!;
  const sealed = await seal(key, TOKEN, 'job-1');
  assert(!sealed.includes(TOKEN));
  assertEquals(await open(key, sealed, 'job-1'), TOKEN);
  assertEquals(await open(key, sealed, 'job-2'), null, 'another job cannot open it');
  const other = (await secretKey(() => btoa('x'.repeat(32))))!;
  assertEquals(await open(other, sealed, 'job-1'), null, 'another key cannot open it');
  assertEquals(await open(key, sealed.slice(0, -4) + 'AAAA', 'job-1'), null, 'a damaged value does not open');
  assertEquals(await secretKey(() => undefined), null);
  assertEquals(await secretKey(() => btoa('short')), null);
});

Deno.test('a build input never carries a key', () => {
  const v = codeProject().validate;
  assertEquals(v({ repo: { owner: 'acme', name: 'app' }, message: 'Build a shop', new_project: true }), null);
  assertStringIncludes(String(v({ repo: { owner: 'acme', name: 'app' }, message: 'Build', githubToken: 'x' })), 'github_token');
  assertStringIncludes(String(v({ repo: { owner: 'acme', name: 'app' }, message: 'Build', extra: 1 })), 'Unknown field');
  assertEquals(v({ repo: { owner: '../x', name: 'app' }, message: 'Build' }), 'Pick a repository.');
  assertEquals(v({ repo: { owner: 'acme', name: 'app' }, message: 'Build', base_branch: 'a..b' }), 'That branch name is not valid.');
});

function call(db: TestDb, uid: string, body: Record<string, unknown>, fetchImpl: typeof fetch, pending: Promise<unknown>[], key: string | undefined = KEY) {
  const req = new Request('http://localhost/aro-jobs', {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify(body),
  });
  return handleRequest(req, {
    verify: () => Promise.resolve({ uid }), db, fetchImpl,
    env: (n) => (n === 'ARO_SECRETS_KEY' ? key : undefined),
    engines: { 'code.project': codeProject({ endpoints: [MODEL], env: (n) => (n === 'ARO_SECRETS_KEY' ? key : undefined) }) },
    storage: null, model3d: null, background: (p) => pending.push(p),
  }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

async function settle(pending: Promise<unknown>[]) {
  while (pending.length) await pending.shift();
}

const STEPS = (a: string, b: string) => ({
  name: 'set_plan',
  args: { goal: 'A hello page', steps: [{ title: 'Write the page', status: a }, { title: 'Commit it', status: b }] },
});

Deno.test({ name: 'a background build asks, waits for the answer, finishes, and forgets the GitHub key', ...pg, fn: async () => {
  const db = await testDb();
  const repo = fakeRepo({ 'README.md': '# app\n' });
  const model = scriptedModel([
    { text: 'Planning the page.', calls: [STEPS('in_progress', 'pending')] },
    { calls: [{ name: 'ask_user', args: { question: 'Which colour should the page use?', options: [{ label: 'Blue' }, { label: 'Green' }], recommended: 0 } }] },
    { calls: [{ name: 'write_file', args: { path: 'index.html', content: '<!doctype html>\n<h1 style="color:green">Hello</h1>\n' } }] },
    { calls: [{ name: 'commit_and_push', args: { message: 'Add the hello page' } }] },
    { calls: [STEPS('done', 'done')] },
    { text: 'Built a green hello page in index.html.' },
  ]);
  const seenTokens: string[] = [];
  const fetchImpl = githubFetch(repo, model.handler);
  const watched = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).startsWith('https://api.github.com')) seenTokens.push(new Headers(init?.headers).get('authorization') ?? '');
    return fetchImpl(input as string, init);
  }) as typeof fetch;
  const pending: Promise<unknown>[] = [];

  // No key on the server: refused before anything is made.
  const off = await call(db, 'u1', { action: 'job_submit', engine: 'code.project', input: { repo: { owner: 'acme', name: 'app' }, message: 'Build a hello page' }, github_token: TOKEN }, watched, pending, '');
  assertEquals(off.status, 503);
  assertEquals((await call(db, 'u1', { action: 'job_submit', engine: 'code.project', input: { repo: { owner: 'acme', name: 'app' }, message: 'Build a hello page' } }, watched, pending)).status, 400);

  const out = await call(db, 'u1', {
    action: 'job_submit', engine: 'code.project', title: 'Hello page', input: { repo: { owner: 'acme', name: 'app' }, message: 'Build a hello page' }, github_token: TOKEN,
  }, watched, pending);
  assertEquals(out.status, 200, JSON.stringify(out));
  const jobId = out.plan.jobs[0].id;
  // The token is stored sealed, and nowhere in the job.
  const rows = await db.sql<{ sealed: string }>('select sealed from aro_job_secrets where job_id = $1', [jobId]);
  assertEquals(rows.length, 1);
  assert(!rows[0].sealed.includes(TOKEN));
  const raw = await db.sql<{ j: string }>('select row_to_json(x)::text as j from aro_jobs x where id = $1', [jobId]);
  assert(!raw[0].j.includes(TOKEN), 'the token is not in the job row');

  // Round 1: a plan, then a question. The job waits for the user and says so.
  await settle(pending);
  let job = (await call(db, 'u1', { action: 'job_get', id: jobId }, watched, pending)).job;
  assertEquals(job.state, 'waiting_for_user_approval', JSON.stringify(job));
  assertEquals(job.output.status, 'waiting');
  assertEquals(job.output.waiting.kind, 'question');
  assertEquals(job.output.waiting.text, 'Which colour should the page use?');
  assertEquals(job.output.plan.steps.length, 2);
  assert(!JSON.stringify(job).includes(TOKEN));
  assert(seenTokens.length > 0 && seenTokens.every((t) => t.includes(TOKEN)), 'GitHub got the real token');
  // A waiting build is listed (a plan waiting for approval is not).
  const listed = await call(db, 'u1', { action: 'job_list', engine: 'code.project' }, watched, pending);
  assertEquals(listed.jobs.map((j: any) => j.id), [jobId]);
  // Others can't answer it; an empty answer is refused.
  assertEquals((await call(db, 'u2', { action: 'job_reply', id: jobId, reply: { choice: 'Blue' } }, watched, pending)).status, 404);
  assertEquals((await call(db, 'u1', { action: 'job_reply', id: jobId, reply: {} }, watched, pending)).status, 400);

  // The answer goes to ARO, which builds, commits and finishes.
  const replied = await call(db, 'u1', { action: 'job_reply', id: jobId, reply: { choice: 'Green' } }, watched, pending);
  assertEquals(replied.job.state, 'queued');
  assertEquals((await call(db, 'u1', { action: 'job_reply', id: jobId, reply: { choice: 'Blue' } }, watched, pending)).error, 'This job is not waiting for an answer.');
  await settle(pending);
  job = (await call(db, 'u1', { action: 'job_get', id: jobId }, watched, pending)).job;
  // The agent was told the answer.
  assert(JSON.stringify(model.seen.at(-1).messages).includes('Green'));
  assertEquals(job.state, 'completed', JSON.stringify(job.output));
  assertEquals(job.output.commits.length, 1);
  assertStringIncludes(filesAt(repo, job.output.branch)['index.html'], 'green');
  assertStringIncludes(job.output.report, '**Status: finished.**');
  assertStringIncludes(job.output.report, '2 of 2 steps done.');
  assert(job.asset_id, 'the report is saved');
  assertEquals(job.output.waiting, null);
  // The key is gone once the build ends.
  assertEquals((await db.sql('select 1 from aro_job_secrets where job_id = $1', [jobId])).length, 0);
} });

Deno.test({ name: 'a cancelled build forgets its key; a waiting build is cancelled after 14 days', ...pg, fn: async () => {
  const db = await testDb();
  const repo = fakeRepo({ 'a.txt': 'x' });
  const model = () =>
    scriptedModel([
      { calls: [{ name: 'ask_user', args: { question: 'Should the site have a blog?', options: [{ label: 'Yes' }, { label: 'No' }], recommended: 0 } }] },
    ]);
  const pending: Promise<unknown>[] = [];
  const submit = () => call(db, 'u1', { action: 'job_submit', engine: 'code.project', input: { repo: { owner: 'acme', name: 'app' }, message: 'Build a site' }, github_token: TOKEN }, githubFetch(repo, model().handler), pending);
  const a = (await submit()).plan.jobs[0].id;
  await settle(pending);
  assertEquals((await call(db, 'u1', { action: 'job_cancel', id: a }, githubFetch(repo, model().handler), pending)).job.state, 'cancelled');
  assertEquals((await db.sql('select 1 from aro_job_secrets where job_id = $1', [a])).length, 0);

  const b = (await submit()).plan.jobs[0].id;
  await settle(pending);
  assertEquals((await db.sql<{ state: string }>('select state from aro_jobs where id = $1', [b]))[0].state, 'waiting_for_user_approval');
  assertEquals(await db.rpc('aro_jobs_expire_waiting', {}), 0);
  await db.sql(`update aro_jobs set updated_at = now() - interval '15 days' where id = $1`, [b]);
  assertEquals(await db.rpc('aro_jobs_expire_waiting', {}), 1);
  assertEquals((await db.sql<{ state: string }>('select state from aro_jobs where id = $1', [b]))[0].state, 'cancelled');
  assertEquals((await db.sql('select 1 from aro_job_secrets where job_id = $1', [b])).length, 0);
} });

Deno.test({ name: 'a build that stops with plan steps left is told to carry on, then reports honestly', ...pg, fn: async () => {
  const db = await testDb();
  const repo = fakeRepo({ 'a.txt': 'x' });
  const model = scriptedModel([
    { calls: [STEPS('in_progress', 'pending')] },
    { text: 'I planned the work.' },
    { calls: [{ name: 'write_file', args: { path: 'index.html', content: '<h1>Hi</h1>\n' } }] },
    { calls: [{ name: 'commit_and_push', args: { message: 'Add the page' } }] },
    { calls: [STEPS('done', 'done')] },
    { text: 'All done.' },
  ]);
  const pending: Promise<unknown>[] = [];
  const out = await call(db, 'u1', { action: 'job_submit', engine: 'code.project', input: { repo: { owner: 'acme', name: 'app' }, message: 'Build a page' }, github_token: TOKEN }, githubFetch(repo, model.handler), pending);
  await settle(pending);
  // Rounds after the first are picked up again by watching the job (or the scheduler's tick).
  for (let i = 0; i < 5; i++) {
    const job = (await call(db, 'u1', { action: 'job_get', id: out.plan.jobs[0].id }, githubFetch(repo, model.handler), pending)).job;
    if (job.state === 'completed' || job.state === 'failed') break;
    await db.sql(`update aro_jobs set lease_until = now() - interval '1 second' where id = $1`, [job.id]);
    await settle(pending);
  }
  const job = (await call(db, 'u1', { action: 'job_get', id: out.plan.jobs[0].id }, githubFetch(repo, model.handler), pending)).job;
  assert(model.seen.some((b) => JSON.stringify(b.messages).includes('Continue with the next unfinished step')), 'told to carry on');
  assertEquals(job.state, 'completed', JSON.stringify(job.output));
  assertEquals(job.output.commits.length, 1);
  assertStringIncludes(job.output.report, '2 of 2 steps done.');
} });

Deno.test({ name: 'a build report keeps the summary and adds the step it left out', ...pg, fn: async () => {
  const db = await testDb();
  const model = scriptedModel([
    { calls: [STEPS('in_progress', 'pending')] },
    { calls: [{ name: 'write_file', args: { path: 'src/pay.ts', content: 'export const key = process.env.PAYSTACK_SECRET;\n' } }] },
    { calls: [{ name: 'commit_and_push', args: { message: 'Add payments' } }] },
    { calls: [STEPS('done', 'done')] },
    { text: 'Customers can now pay on the page.' },
  ]);
  const fetchImpl = githubFetch(fakeRepo({ 'README.md': '# shop\n' }), model.handler);
  const pending: Promise<unknown>[] = [];
  const out = await call(db, 'u1', { action: 'job_submit', engine: 'code.project', input: { repo: { owner: 'acme', name: 'app' }, message: 'Add payments' }, github_token: TOKEN }, fetchImpl, pending);
  await settle(pending);
  const job = (await call(db, 'u1', { action: 'job_get', id: out.plan.jobs[0].id }, fetchImpl, pending)).job;
  assertEquals(job.state, 'completed', JSON.stringify(job.output));
  assertStringIncludes(job.output.report, 'Customers can now pay on the page.');
  assertStringIncludes(job.output.report, 'What you still need to do');
  assertStringIncludes(job.output.report, 'PAYSTACK_SECRET');
} });
