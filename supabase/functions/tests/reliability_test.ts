// Reliability and security of background work (docs/RELIABILITY_AND_SECURITY.md): the GitHub guard, repeat-safe
// requests, per-user and per-repository limits, the permission check before a build, the audit log, fair claiming,
// recovery after a cut-off round, and key rotation.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { openAny, seal, secretKey } from '../_shared/secret_box.ts';
import { guardedFetch, writeProblem } from '../aro-jobs/github_guard.ts';
import { handleRequest } from '../aro-jobs/handler.ts';
import { codeProject } from '../aro-jobs/code_engine.ts';
import { createState } from '../aro-agent/state.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import { fakeRepo, githubFetch, scriptedModel } from './agent_harness.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 7)));
const OLD_KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 99)));
const TOKEN = 'github_pat_SECRET_do_not_store_456';
const MODEL: Endpoint = { provider: 'openai', kind: 'openai', baseUrl: 'https://model.example/v1', apiKey: 'k', model: 'coder', servedBy: 'test' };
const env = (n: string) => (n === 'ARO_SECRETS_KEY' ? KEY : undefined);

function call(db: TestDb, uid: string, body: Record<string, unknown>, fetchImpl: typeof fetch, pending: Promise<unknown>[]) {
  const req = new Request('http://localhost/aro-jobs', {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify(body),
  });
  return handleRequest(req, {
    verify: () => Promise.resolve({ uid }), db, fetchImpl, env,
    engines: { 'code.project': codeProject({ endpoints: [MODEL], env }) },
    storage: null, model3d: null, background: (p) => pending.push(p),
  }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

async function settle(pending: Promise<unknown>[]) {
  while (pending.length) await pending.shift();
}

const build = (extra: Record<string, unknown> = {}, repo = 'app') => ({
  action: 'job_submit', engine: 'code.project', input: { repo: { owner: 'acme', name: repo }, message: 'Build a hello page' }, github_token: TOKEN, ...extra,
});

const STEPS = (a: string, b: string) => ({
  name: 'set_plan',
  args: { goal: 'A hello page', steps: [{ title: 'Write the page', status: a }, { title: 'Commit it', status: b }] },
});

const url = (path: string) => new URL(`https://api.github.com/repos/acme/app/${path}`);

Deno.test('the GitHub guard allows only what a background build needs', () => {
  const ok = (m: string, p: string, body?: unknown) => writeProblem(m, url(p), body === undefined ? undefined : JSON.stringify(body), 'acme', 'app');
  assertEquals(ok('POST', 'git/blobs', {}), null);
  assertEquals(ok('POST', 'git/trees', {}), null);
  assertEquals(ok('POST', 'git/commits', {}), null);
  assertEquals(ok('POST', 'git/refs', { ref: 'refs/heads/aro/hello-page-abc' }), null);
  assertEquals(ok('PATCH', 'git/refs/heads/aro/hello-page-abc', { sha: 'x', force: false }), null);
  assertEquals(ok('POST', 'pulls', { title: 'x' }), null);
  assertEquals(ok('PUT', 'contents/README.md', {}), null, 'the first commit of an empty repository');

  assertStringIncludes(String(ok('PATCH', 'git/refs/heads/main', { sha: 'x' })), 'main branch');
  assertStringIncludes(String(ok('PATCH', 'git/refs/heads/aro/x', { sha: 'x', force: true })), 'force');
  assertStringIncludes(String(ok('POST', 'git/refs', { ref: 'refs/heads/main' })), 'aro/');
  assertStringIncludes(String(ok('POST', 'git/refs', { ref: 'refs/tags/v1' })), 'aro/');
  assert(ok('DELETE', 'git/refs/heads/aro/x'));
  assert(ok('PUT', 'pulls/1/merge', {}), 'never merges');
  assert(ok('PUT', 'contents/.github/workflows/ci.yml', {}));
  assert(ok('PATCH', '', { private: false }), 'never changes settings');
  assert(ok('PUT', 'collaborators/someone', {}));
  assert(ok('POST', 'hooks', {}));
  assert(ok('PUT', 'actions/secrets/X', {}));
  assertStringIncludes(String(writeProblem('POST', new URL('https://api.github.com/repos/other/repo/git/blobs'), '{}', 'acme', 'app')), 'repository of this build');
  assert(writeProblem('POST', new URL('https://api.github.com/user/repos'), '{}', 'acme', 'app'), 'never makes repositories');
});

Deno.test('the guarded fetch passes reads, refuses and records blocked writes, and stops after a cancel', async () => {
  const sent: string[] = [];
  const inner = ((input: string, init?: RequestInit) => {
    sent.push(`${init?.method ?? 'GET'} ${input}`);
    return Promise.resolve(Response.json({ ok: true }));
  }) as typeof fetch;
  const audits: string[] = [];
  let state = 'running';
  let t = 0;
  const f = guardedFetch(inner, {
    owner: 'acme', name: 'app', state: () => Promise.resolve(state), now: () => t,
    audit: (action, target) => Promise.resolve(audits.push(`${action} ${target}`)),
  });
  assertEquals((await f('https://api.github.com/repos/acme/app/contents/a.txt')).status, 200);
  assertEquals((await f('https://model.example/v1/chat', { method: 'POST', body: '{}' })).status, 200, 'not GitHub');
  const blocked = await f('https://api.github.com/repos/acme/app/git/refs/heads/main', { method: 'PATCH', body: JSON.stringify({ sha: 'x' }) });
  assertEquals(blocked.status, 403);
  assertStringIncludes((await blocked.json()).message, 'ARO blocked this GitHub action');
  assertEquals(audits, ['github.blocked PATCH /repos/acme/app/git/refs/heads/main']);
  assertEquals((await f('https://api.github.com/repos/acme/app/git/blobs', { method: 'POST', body: '{}' })).status, 200);

  // Cancelled: the state is read again within a few seconds and no more writes go out.
  state = 'cancelled';
  t += 6_000;
  const stopped = await f('https://api.github.com/repos/acme/app/git/commits', { method: 'POST', body: '{}' });
  assertEquals(stopped.status, 409);
  assertEquals(audits.at(-1), 'github.stopped POST /repos/acme/app/git/commits');
  assertEquals(sent.filter((s) => s.includes('git/commits')).length, 0);
  assertEquals(sent.filter((s) => s.includes('refs/heads/main')).length, 0, 'the blocked write never reached GitHub');
});

Deno.test('a key sealed with the previous server key still opens, and says it should be sealed again', async () => {
  const oldKey = (await secretKey((n) => (n === 'ARO_SECRETS_KEY' ? OLD_KEY : undefined)))!;
  const sealed = await seal(oldKey, TOKEN, 'job-1');
  const both = (n: string) => (n === 'ARO_SECRETS_KEY' ? KEY : n === 'ARO_SECRETS_KEY_PREVIOUS' ? OLD_KEY : undefined);
  assertEquals(await openAny(both, sealed, 'job-1'), { plain: TOKEN, rotated: true });
  assertEquals(await openAny(env, sealed, 'job-1'), null, 'without the previous key it does not open');
  const current = await seal((await secretKey(env))!, TOKEN, 'job-1');
  assertEquals(await openAny(both, current, 'job-1'), { plain: TOKEN, rotated: false });
  assertEquals(await openAny(both, current, 'job-2'), null);
});

Deno.test({ name: 'a repeated request starts one build; one build per repository; GitHub access is checked first', ...pg, fn: async () => {
  const db = await testDb();
  const repo = fakeRepo({ 'README.md': '# app\n' });
  const model = scriptedModel([
    { calls: [{ name: 'ask_user', args: { question: 'Blue or green?', options: [{ label: 'Blue' }, { label: 'Green' }], recommended: 0 } }] },
  ]);
  const fetchImpl = githubFetch(repo, model.handler);
  const pending: Promise<unknown>[] = [];

  assertEquals((await call(db, 'u1', build({ request_id: 'short' }), fetchImpl, pending)).status, 400);

  // The token can't push: refused before anything is stored.
  repo.canPush = false;
  const denied = await call(db, 'u1', build({ request_id: 'req-0000000001' }), fetchImpl, pending);
  assertEquals(denied.status, 403);
  assertStringIncludes(denied.error, "can't push");
  assertEquals((await db.sql('select 1 from aro_jobs')).length, 0);
  assertEquals((await db.sql('select 1 from aro_job_secrets')).length, 0);
  assertEquals((await db.sql('select 1 from aro_job_requests')).length, 0, 'a refused request can be sent again with the same id');
  // A repository the token can't see.
  repo.canPush = true;
  const missing = await call(db, 'u1', build({ request_id: 'req-0000000002' }, 'nope'), fetchImpl, pending);
  assertEquals(missing.status, 404);
  assertStringIncludes(missing.error, "wasn't found");

  // A double tap: two copies at once, then a retry. One plan, one job, one key.
  const [a, b] = await Promise.all([
    call(db, 'u1', build({ request_id: 'req-0000000001' }), fetchImpl, pending),
    call(db, 'u1', build({ request_id: 'req-0000000001' }), fetchImpl, pending),
  ]);
  assertEquals([a.status, b.status], [200, 200], JSON.stringify([a, b]));
  assertEquals(a.plan.id, b.plan.id);
  assertEquals([a.replayed === true, b.replayed === true].filter(Boolean).length, 1, 'exactly one is a replay');
  await settle(pending);
  const again = await call(db, 'u1', build({ request_id: 'req-0000000001' }), fetchImpl, pending);
  assertEquals(again.status, 200);
  assertEquals(again.replayed, true);
  assertEquals(again.plan.id, a.plan.id);
  assertEquals((await db.sql('select 1 from aro_jobs')).length, 1);
  assertEquals((await db.sql('select 1 from aro_job_secrets')).length, 1);
  const started = await db.sql(`select 1 from aro_audit_log where action = 'build.started'`);
  assertEquals(started.length, 1, 'started once');
  // Another user's request with the same id is their own.
  const other = await call(db, 'u2', build({ request_id: 'req-0000000001' }), fetchImpl, pending);
  assertEquals(other.status, 200);
  assert(other.plan.id !== a.plan.id);
  assert(!other.replayed);

  // One build per repository at a time (the first is waiting for an answer).
  const second = await call(db, 'u1', build({ request_id: 'req-0000000003' }), fetchImpl, pending);
  assertEquals(second.status, 409);
  assertStringIncludes(second.error, 'already working on acme/app');
  // Five at a time in all.
  for (let i = 0; i < 4; i++) {
    await db.rpc('aro_job_plan_create', {
      p_user: 'u1', p_approve: false,
      p_plan: { title: 'x', jobs: [{ engine: 'code.project', input: { repo: { owner: 'acme', name: `r${i}` }, message: 'Build it' } }] },
    });
  }
  const sixth = await call(db, 'u1', build({ request_id: 'req-0000000004' }, 'r9'), fetchImpl, pending);
  assertEquals(sixth.status, 429);
  await settle(pending);
} });

Deno.test({ name: 'the audit log records a build from start to end, never holds the key, and is private', ...pg, fn: async () => {
  const db = await testDb();
  const repo = fakeRepo({ 'README.md': '# app\n' });
  const model = scriptedModel([
    { calls: [STEPS('in_progress', 'pending')] },
    { calls: [{ name: 'ask_user', args: { question: 'Which colour?', options: [{ label: 'Blue' }, { label: 'Green' }], recommended: 0 } }] },
    { calls: [{ name: 'write_file', args: { path: 'index.html', content: '<h1>Hello</h1>\n' } }] },
    { calls: [{ name: 'commit_and_push', args: { message: 'Add the hello page' } }] },
    { calls: [{ name: 'create_pull_request', args: { title: 'Hello page', body: 'Adds the page.' } }] },
    { calls: [STEPS('done', 'done')] },
    { text: 'Built the page and opened a pull request.' },
  ]);
  const fetchImpl = githubFetch(repo, model.handler);
  const pending: Promise<unknown>[] = [];
  const out = await call(db, 'u1', build({ request_id: 'audit-test-0001' }), fetchImpl, pending);
  assertEquals(out.status, 200, JSON.stringify(out));
  const jobId = out.plan.jobs[0].id;
  await settle(pending);
  assertEquals((await call(db, 'u1', { action: 'job_reply', id: jobId, reply: { choice: 'Green' } }, fetchImpl, pending)).status, 200);
  await settle(pending);
  for (let i = 0; i < 6; i++) {
    const job = (await call(db, 'u1', { action: 'job_get', id: jobId }, fetchImpl, pending)).job;
    if (job.state === 'completed' || job.state === 'failed') break;
    if (job.state === 'waiting_for_user_approval') {
      // Opening the pull request needs the user's approval, even in the background.
      assertEquals(job.output.waiting.tool, 'create_pull_request');
      assertEquals((await call(db, 'u1', { action: 'job_reply', id: jobId, reply: { approve: true } }, fetchImpl, pending)).status, 200);
    } else {
      await db.sql(`update aro_jobs set lease_until = now() - interval '1 second' where id = $1`, [jobId]);
    }
    await settle(pending);
  }
  const job = (await call(db, 'u1', { action: 'job_get', id: jobId }, fetchImpl, pending)).job;
  assertEquals(job.state, 'completed', JSON.stringify(job.output));
  assert(job.output.pull_request, 'the pull request was opened');

  const log = (await call(db, 'u1', { action: 'audit_list', job_id: jobId }, fetchImpl, pending)).entries as any[];
  const actions = log.map((e) => e.action).reverse();
  for (const a of ['build.started', 'secret.stored', 'secret.used', 'build.waiting', 'build.answered', 'github.commit', 'build.approved', 'github.pull_request', 'build.finished', 'secret.deleted']) {
    assert(actions.includes(a), `${a} in ${actions.join(', ')}`);
  }
  assert(actions.indexOf('secret.stored') < actions.indexOf('secret.used'));
  assert(actions.indexOf('build.finished') < actions.lastIndexOf('secret.deleted'));
  const answered = log.find((e) => e.action === 'build.answered');
  assertEquals(answered.actor, 'user');
  assertEquals(answered.target, 'Which colour?');
  assertEquals(answered.detail.answer, 'Green');
  assertStringIncludes(log.find((e) => e.action === 'build.approved').target, 'Open a pull request');
  assertEquals(log.find((e) => e.action === 'github.commit').actor, 'aro');
  assertEquals(log.find((e) => e.action === 'secret.stored').actor, 'system');
  // Never the key, anywhere in the log or the job.
  const everything = await db.sql<{ j: string }>(`select coalesce(jsonb_agg(row_to_json(a)), '[]')::text as j from aro_audit_log a`);
  assert(!everything[0].j.includes(TOKEN));
  assert(!JSON.stringify(job).includes(TOKEN));
  // Usage so far is in the build's output and its report.
  assert(job.output.usage, 'usage is shown');
  assert(job.output.usage.calls >= 1, JSON.stringify(job.output.usage));
  assertStringIncludes(job.output.report, '## Model use');
  // Private: another user sees nothing; the list without a job id holds this build too.
  assertEquals((await call(db, 'u2', { action: 'audit_list', job_id: jobId }, fetchImpl, pending)).entries, []);
  assert(((await call(db, 'u1', { action: 'audit_list' }, fetchImpl, pending)).entries as any[]).some((e) => e.job_id === jobId));
  assertEquals((await call(db, 'u1', { action: 'audit_list', job_id: 'nope' }, fetchImpl, pending)).status, 400);
} });

Deno.test({ name: 'a cancelled build is recorded; one user never holds more than 3 running jobs', ...pg, fn: async () => {
  const db = await testDb();
  await db.sql(`update aro_engines set status = 'live' where id = 'test.echo'`);
  const repo = fakeRepo({ 'a.txt': 'x' });
  const model = scriptedModel([{ calls: [{ name: 'ask_user', args: { question: 'Blog?', options: [{ label: 'Yes' }, { label: 'No' }], recommended: 0 } }] }]);
  const fetchImpl = githubFetch(repo, model.handler);
  const pending: Promise<unknown>[] = [];
  const jobId = (await call(db, 'u1', build(), fetchImpl, pending)).plan.jobs[0].id;
  await settle(pending);
  assertEquals((await call(db, 'u1', { action: 'job_cancel', id: jobId }, fetchImpl, pending)).job.state, 'cancelled');
  const actions = ((await call(db, 'u1', { action: 'audit_list', job_id: jobId }, fetchImpl, pending)).entries as any[]).map((e) => e.action);
  assert(actions.includes('job.cancelled'), actions.join(', '));
  assert(actions.includes('secret.deleted'), actions.join(', '));

  // Fair claiming: u1 has 5 queued jobs, u2 has 1. u1 gets 3 at a time; u2's job is not stuck behind the rest.
  const echo = (uid: string, n: number) =>
    db.rpc<any>('aro_job_plan_create', { p_user: uid, p_approve: true, p_plan: { title: 'x', jobs: Array.from({ length: n }, () => ({ engine: 'test.echo', input: { text: 'hi' } })) } });
  await echo('u1', 5);
  await echo('u2', 1);
  const owners: string[] = [];
  for (let i = 0; i < 5; i++) {
    const claimed = await db.rpc<any>('aro_job_claim', { p_job: null, p_lease_seconds: 150 });
    if (!claimed) break;
    owners.push(claimed.user_id);
  }
  assertEquals(owners, ['u1', 'u1', 'u1', 'u2']);
  // When a lease ends (the job finished or its runner died), the next of u1's jobs can run.
  await db.sql(`update aro_jobs set lease_until = now() - interval '1 second' where id = (select id from aro_jobs where user_id = 'u1' and lease_until is not null and engine = 'test.echo' order by seq limit 1)`);
  const next = await db.rpc<any>('aro_job_claim', { p_job: null, p_lease_seconds: 150 });
  assertEquals(next?.user_id, 'u1');
} });

Deno.test({ name: 'a round cut off before its result was saved is picked up from the agent checkpoint', ...pg, fn: async () => {
  const db = await testDb();
  const repo = fakeRepo({ 'README.md': '# app\n' });
  const model = scriptedModel([
    { calls: [STEPS('in_progress', 'pending')] },
    { calls: [{ name: 'write_file', args: { path: 'index.html', content: '<h1>Hello</h1>\n' } }] },
    { calls: [{ name: 'commit_and_push', args: { message: 'Add the hello page' } }] },
    { calls: [STEPS('done', 'done')] },
    { text: 'Built the hello page.' },
  ]);
  const fetchImpl = githubFetch(repo, model.handler);
  const pending: Promise<unknown>[] = [];
  // The job exists but has not run; the agent had already saved a checkpoint under the job id (its first round
  // was cut off after that, so the job itself never saw it).
  const created = await db.rpc<any>('aro_job_plan_create', {
    p_user: 'u1', p_approve: false,
    p_plan: { title: 'x', jobs: [{ engine: 'code.project', input: { repo: { owner: 'acme', name: 'app' }, message: 'Build a hello page' } }] },
  });
  const jobId = created.plan.jobs[0].id;
  assertEquals(await db.rpc('aro_job_secret_put', { p_user: 'u1', p_job: jobId, p_sealed: await seal((await secretKey(env))!, TOKEN, jobId) }), true);
  const st = createState('acme', 'app', 'main', 'branch', 'Build a hello page');
  st.sessionId = jobId;
  st.checkpoint = 2;
  st.transcript = [{ role: 'user', text: 'Build a hello page' }, { role: 'assistant', text: 'I will write index.html.', toolCalls: [] }];
  await db.rpc('aro_agent_checkpoint', { p_user: 'u1', p_session: jobId, p_checkpoint: 2, p_status: 'running', p_repo: 'acme/app', p_state: st });
  await db.rpc('aro_job_plan_approve', { p_user: 'u1', p_plan: created.plan.id });

  await call(db, 'u1', { action: 'job_get', id: jobId }, fetchImpl, pending);
  await settle(pending);
  for (let i = 0; i < 4; i++) {
    const job = (await call(db, 'u1', { action: 'job_get', id: jobId }, fetchImpl, pending)).job;
    if (job.state === 'completed' || job.state === 'failed') break;
    await db.sql(`update aro_jobs set lease_until = now() - interval '1 second' where id = $1`, [jobId]);
    await settle(pending);
  }
  const job = (await call(db, 'u1', { action: 'job_get', id: jobId }, fetchImpl, pending)).job;
  assertEquals(job.state, 'completed', JSON.stringify(job.output));
  // The model saw the earlier conversation, and the task was not sent a second time.
  const first = JSON.stringify(model.seen[0].messages);
  assertStringIncludes(first, 'I will write index.html.');
  // (The goal also stands in the build's brief, in the system message.)
  const said = JSON.stringify(model.seen[0].messages.filter((m: any) => m.role !== 'system'));
  assertEquals(said.split('Build a hello page').length - 1, 1, said);
  assertEquals(job.output.branch, st.workBranch, 'kept the branch it had started');
  const actions = ((await call(db, 'u1', { action: 'audit_list', job_id: jobId }, fetchImpl, pending)).entries as any[]).map((e) => e.action);
  assert(actions.includes('build.recovered'), actions.join(', '));
} });
