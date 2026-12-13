// Phase 0 of the provider integration layer: the GitHub adapter against the source contract, the policy layer, the
// background guard, connections (aro-connect) and the agent and background builds using a connection.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { emptyRepo, fakeGitHubFetch, fakeRepo, type FakeRepo, filesAt } from '../_shared/fake_github.ts';
import { GitHubSource } from '../_shared/integrations/source/github.ts';
import { kindFromStatus, ProviderError, redact } from '../_shared/integrations/errors.ts';
import { backgroundWriteProblem, decideDeploy, reviewChangeRequest, reviewCommit, SENSITIVE_PATH } from '../_shared/integrations/policy.ts';
import { guardSource } from '../_shared/integrations/guarded_source.ts';
import { capabilityNotes } from '../_shared/integrations/types.ts';
import { PROVIDERS } from '../_shared/integrations/registry.ts';
import { handleRequest as connect } from '../aro-connect/handler.ts';
import { handleRequest as agent, toolsAllowed } from '../aro-agent/handler.ts';
import { handleRequest as jobs } from '../aro-jobs/handler.ts';
import { codeProject } from '../aro-jobs/code_engine.ts';
import { toolDefinitions } from '../aro-agent/tools.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import { events, githubFetch, PLAN, scriptedModel } from './agent_harness.ts';
import { sourceContract } from './source_contract.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const TOKEN = 'github_pat_CONTRACT_secret_789';
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 11)));
const env = (n: string) => (n === 'ARO_SECRETS_KEY' ? KEY : undefined);
const noNetwork = (() => Promise.reject(new Error('no network in tests'))) as unknown as typeof fetch;
const on = (repo: FakeRepo, scopes: string[] = []) => GitHubSource.fromToken(TOKEN, repo.owner, repo.name, fakeGitHubFetch(repo, noNetwork), scopes);

// ------------------------------------------------------------------ the GitHub adapter meets the contract

sourceContract('GitHub', {
  credential: TOKEN,
  repo: (files) => on(fakeRepo(files)),
  empty: () => on(emptyRepo()),
  readOnly: (files) => on({ ...fakeRepo(files), canPush: false }),
  missing: () => GitHubSource.fromToken(TOKEN, 'acme', 'gone', fakeGitHubFetch(fakeRepo({}), noNetwork)),
});

Deno.test('GitHub capabilities: archived repositories, fine-grained and classic tokens', async () => {
  const archived = await on({ ...fakeRepo({ 'a.txt': 'a' }), archived: true }).capabilities();
  assertEquals(archived['commit.push']?.status, 'no');
  assertStringIncludes(String(archived['commit.push']?.reason), 'archived');

  const fine = await on(fakeRepo({ 'a.txt': 'a' })).capabilities();
  assertEquals(fine['change_request.open']?.status, 'unknown', "a fine-grained token doesn't list its permissions");
  assertEquals(fine['ci.logs']?.status, 'no');
  const classic = await on(fakeRepo({ 'a.txt': 'a' }), ['repo']).capabilities();
  assertEquals(classic['change_request.open']?.status, 'yes');
  assertEquals(classic['ci.read']?.status, 'yes');

  const notes = capabilityNotes(fine, 'GitHub');
  assert(notes.some((n) => n.startsWith("You can't read CI logs on GitHub")));
  assert(notes.some((n) => n.startsWith('Not known in advance whether you can open pull requests')));
});

Deno.test('provider errors: kinds, transient, redaction', () => {
  assertEquals(kindFromStatus(401), 'auth');
  assertEquals(kindFromStatus(429), 'rate_limited');
  assertEquals(kindFromStatus(503), 'unavailable');
  assertEquals(kindFromStatus(422), 'conflict');
  assert(new ProviderError('x', { provider: 'github', kind: 'rate_limited', status: 429 }).transient);
  assertFalse(new ProviderError('x', { provider: 'github', kind: 'forbidden', status: 403 }).transient);
  assertEquals(redact(`failed for ${TOKEN}!`, [TOKEN]), 'failed for [hidden]!');
});

Deno.test('the registry: GitHub and GitLab available, the rest planned with a phase', () => {
  assertEquals(PROVIDERS.find((p) => p.id === 'github')?.status, 'available');
  assertEquals(PROVIDERS.find((p) => p.id === 'gitlab')?.status, 'available');
  for (const id of ['bitbucket', 'azure_devops', 'render', 'railway', 'vercel']) {
    const p = PROVIDERS.find((x) => x.id === id);
    assert(p, id);
    assertEquals(p.status, 'planned');
    assert(p.phase >= 1);
  }
});

// ------------------------------------------------------------------ policy

Deno.test('policy: what a commit and a change request ask the user', () => {
  const commit = (changes: Record<string, string | null>, pushMode: 'branch' | 'direct' = 'branch') =>
    reviewCommit({ pushMode, baseBranch: 'main', message: 'Change\n\nmore', changes });
  assertEquals(commit({ 'src/a.ts': 'x' }), null, 'a small change on a branch just goes');
  assertStringIncludes(commit({ 'src/a.ts': 'x' }, 'direct')!.details[0], 'pushes straight to "main"');
  assertStringIncludes(commit({ 'old.ts': null })!.details[0], 'deletes 1 file(s)');
  for (const p of ['.github/workflows/ci.yml', '.gitlab-ci.yml', 'azure-pipelines.yml', 'bitbucket-pipelines.yml', 'render.yaml', 'vercel.json', 'railway.toml', 'fly.toml', '.env.local', 'supabase/migrations/1.sql']) {
    assert(SENSITIVE_PATH.test(p), p);
    assertStringIncludes(commit({ [p]: 'x' })!.details.join(' '), 'sensitive', p);
  }
  assertFalse(SENSITIVE_PATH.test('src/render.ts'));
  const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`f${i}.ts`, 'x']));
  assertStringIncludes(commit(many)!.details.join(' '), 'changes 21 files');
  assertEquals(commit({ 'a.ts': 'x', 'b.ts': null })!.summary, 'Commit and push "Change" (2 file(s))');

  assertStringIncludes(reviewChangeRequest({ provider: 'github', head: 'aro/x', base: 'main', title: 'T' }).summary, 'Open a pull request "T"');
  assertStringIncludes(reviewChangeRequest({ provider: 'gitlab', head: 'aro/x', base: 'main', title: 'T' }).summary, 'Open a merge request "T"');
});

Deno.test('policy: background writes and deploy operations', () => {
  assertEquals(backgroundWriteProblem({ op: 'commit', branch: 'aro/page' }), null);
  assertStringIncludes(String(backgroundWriteProblem({ op: 'commit', branch: 'main' })), 'aro/');
  assertStringIncludes(String(backgroundWriteProblem({ op: 'create_branch', branch: 'release' })), 'aro/');
  assertEquals(backgroundWriteProblem({ op: 'initialize', empty: true }), null);
  assert(backgroundWriteProblem({ op: 'initialize', empty: false }));
  assert(backgroundWriteProblem({ op: 'open_change_request', head: 'feature' }));

  assertEquals(decideDeploy({ op: 'deploy', environment: 'preview', target: 'web', previewsAllowed: true }).decision, 'allow');
  assertEquals(decideDeploy({ op: 'deploy', environment: 'preview', target: 'web' }).decision, 'confirm');
  assertEquals(decideDeploy({ op: 'deploy', environment: 'production', target: 'web', previewsAllowed: true }).decision, 'confirm');
  assertEquals(decideDeploy({ op: 'rollback', target: 'web', to: 'v3' }).decision, 'confirm');
  assertEquals(decideDeploy({ op: 'never', what: 'delete_branch' }).decision, 'refuse');
  assertStringIncludes(String(backgroundWriteProblem({ op: 'merge' })), 'never merges');
  assertEquals(decideDeploy({ op: 'never', what: 'delete_repository' }).decision, 'refuse');
});

Deno.test('the background guard: only aro/ branches, nothing after a stop, refusals logged', async () => {
  const repo = fakeRepo({ 'a.txt': 'a' });
  const logged: string[] = [];
  let state = 'running';
  const source = guardSource(on(repo), { state: () => Promise.resolve(state), audit: (a, t) => Promise.resolve(logged.push(`${a} ${t}`)), now: () => 0 });
  const base = (await source.branchHead('main'))!;
  // Reads pass through, and the wrapped source still knows what it is.
  assertEquals(source.fullName, 'acme/app');
  assertEquals((await source.getRepo()).defaultBranch, 'main');

  const blocked = await source.commit('main', 'x', { 'a.txt': 'b' }).catch((e) => e);
  assert(blocked instanceof ProviderError);
  assertEquals(blocked.kind, 'forbidden');
  assertEquals(filesAt(repo, 'main')['a.txt'], 'a', 'main untouched');
  assertStringIncludes(logged[0], 'source.blocked acme/app@main');

  await source.createBranch('aro/work', base);
  await source.commit('aro/work', 'x', { 'a.txt': 'b' });
  assertEquals(filesAt(repo, 'aro/work')['a.txt'], 'b');
  const pr = await source.openChangeRequest('aro/work', 'main', 'T', 'B');
  assert(pr.number > 0);

  // Stopped: the cached state is reused for 5 seconds, so a fresh guard sees the stop at once.
  state = 'cancelled';
  const stopped = guardSource(on(repo), { state: () => Promise.resolve(state), audit: (a, t) => Promise.resolve(logged.push(`${a} ${t}`)) });
  const err = await stopped.commit('aro/work', 'y', { 'a.txt': 'c' }).catch((e) => e);
  assertEquals(err.kind, 'conflict');
  assertEquals(filesAt(repo, 'aro/work')['a.txt'], 'b');
  assert(logged.some((l) => l.startsWith('source.stopped')));
});

Deno.test('the agent offers only the tools the connection can use', () => {
  const tools = toolDefinitions({ sandbox: false });
  const names = (report: Parameters<typeof toolsAllowed>[1]) => toolsAllowed(tools, report).map((t) => t.name);
  assertEquals(names(undefined).length, tools.length);
  const readOnly = names({ 'commit.push': { status: 'no' }, 'change_request.open': { status: 'no' }, 'ci.read': { status: 'unknown' }, 'code.search': { status: 'yes' } });
  for (const t of ['write_file', 'edit_file', 'delete_file', 'commit_and_push', 'create_pull_request']) assertFalse(readOnly.includes(t), t);
  for (const t of ['read_file', 'grep', 'get_ci_status', 'search_code']) assert(readOnly.includes(t), t);
});

// ------------------------------------------------------------------ aro-connect

function connectCall(db: TestDb | null, uid: string, body: Record<string, unknown>, fetchImpl: typeof fetch, e = env) {
  const req = new Request('http://localhost/aro-connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return connect(req, { verify: () => Promise.resolve({ uid }), db, env: e, fetchImpl }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

Deno.test('aro-connect: connect, list without the key, reconnect keeps the id, disconnect', pg, async () => {
  const db = await testDb();
  const repo = fakeRepo({ 'a.txt': 'a' });
  const gh = fakeGitHubFetch(repo, noNetwork);

  const providers = await connectCall(db, 'u1', { action: 'providers' }, gh);
  assert(providers.providers.length >= 15);

  const added = await connectCall(db, 'u1', { action: 'connect', provider: 'github', token: TOKEN }, gh);
  assertEquals(added.status, 200);
  assertEquals(added.connection.login, 'acme');
  assertEquals(added.connection.provider, 'github');
  assert(added.capabilities['repo.list']);
  const id = added.connection.id;

  const listed = await connectCall(db, 'u1', { action: 'list' }, gh);
  assertEquals(listed.connections.length, 1);
  assertFalse(JSON.stringify(listed).includes(TOKEN), 'the key is never sent back');
  assertFalse(JSON.stringify(listed).includes('sealed'));
  const stored = await db.sql<{ sealed_credential: string }>('select sealed_credential from aro_connections');
  assertFalse(stored[0].sealed_credential.includes(TOKEN), 'sealed at rest');

  const again = await connectCall(db, 'u1', { action: 'connect', provider: 'github', token: `${TOKEN}_new` }, gh);
  assertEquals(again.connection.id, id, 'the same account keeps its connection');
  assertEquals((await connectCall(db, 'u1', { action: 'list' }, gh)).connections.length, 1);

  const audit = await db.sql<{ action: string }>("select action from aro_audit_log where user_id = 'u1' order by id");
  assertEquals(audit.map((a) => a.action), ['connection.added', 'connection.updated']);

  // Another user can't see or use it.
  assertEquals((await connectCall(db, 'u2', { action: 'list' }, gh)).connections.length, 0);
  assertEquals((await connectCall(db, 'u2', { action: 'test', id }, gh)).status, 404);
  assertEquals((await connectCall(db, 'u2', { action: 'github_call', id, method: 'GET', path: '/user' }, gh)).status, 404);
  assertEquals((await connectCall(db, 'u2', { action: 'disconnect', id }, gh)).removed, false);

  const tested = await connectCall(db, 'u1', { action: 'test', id }, gh);
  assertEquals(tested.ok, true);
  const caps = await connectCall(db, 'u1', { action: 'capabilities', id, repo: { owner: 'acme', name: 'app' } }, gh);
  assertEquals(caps.capabilities['commit.push'].status, 'yes');

  assertEquals((await connectCall(db, 'u1', { action: 'disconnect', id }, gh)).removed, true);
  assertEquals((await connectCall(db, 'u1', { action: 'list' }, gh)).connections.length, 0);
  assertEquals((await db.sql("select 1 from aro_audit_log where action = 'connection.removed'")).length, 1);
});

Deno.test('aro-connect: refused tokens, planned platforms, no server key', pg, async () => {
  const db = await testDb();
  const refusing = (() => Promise.resolve(Response.json({ message: 'Bad credentials' }, { status: 401 }))) as unknown as typeof fetch;
  const bad = await connectCall(db, 'u1', { action: 'connect', provider: 'github', token: TOKEN }, refusing);
  assertEquals(bad.status, 400);
  assertStringIncludes(bad.error, 'refused this token');
  assertFalse(JSON.stringify(bad).includes(TOKEN));

  const planned = await connectCall(db, 'u1', { action: 'connect', provider: 'bitbucket', token: TOKEN }, refusing);
  assertEquals(planned.status, 501);
  assertStringIncludes(planned.error, "can't connect to Bitbucket yet");
  assertEquals((await connectCall(db, 'u1', { action: 'connect', provider: 'github', host: 'evil.example', token: TOKEN }, refusing)).status, 400);

  const noKey = await connectCall(db, 'u1', { action: 'connect', provider: 'github', token: TOKEN }, fakeGitHubFetch(fakeRepo({}), noNetwork), () => undefined);
  assertEquals(noKey.status, 503);
  assertEquals((await connectCall(null, 'u1', { action: 'list' }, refusing)).status, 503);

  // A key GitHub stops accepting is marked, so the app can ask the user to connect again.
  const repo = fakeRepo({});
  const id = (await connectCall(db, 'u1', { action: 'connect', provider: 'github', token: TOKEN }, fakeGitHubFetch(repo, noNetwork))).connection.id;
  const tested = await connectCall(db, 'u1', { action: 'test', id }, refusing);
  assertEquals(tested.ok, false);
  assertEquals((await connectCall(db, 'u1', { action: 'list' }, refusing)).connections[0].status, 'needs_reauth');
});

Deno.test('aro-connect: the app\'s GitHub calls go through a short allowlist', pg, async () => {
  const db = await testDb();
  const repo = fakeRepo({ 'a.txt': 'a' });
  const seen: string[] = [];
  const gh = ((input: string, init?: RequestInit) => {
    seen.push(`${init?.method ?? 'GET'} ${new URL(input).pathname}`);
    return fakeGitHubFetch(repo, noNetwork)(input, init);
  }) as typeof fetch;
  const id = (await connectCall(db, 'u1', { action: 'connect', provider: 'github', token: TOKEN }, gh)).connection.id;
  const ghCall = (method: string, path: string, body?: unknown) => connectCall(db, 'u1', { action: 'github_call', id, method, path, body }, gh);

  assertEquals((await ghCall('GET', '/user')).data.login, 'acme');
  assertEquals((await ghCall('GET', '/user/repos?per_page=100&sort=pushed')).data[0].full_name, 'acme/app');
  const created = await ghCall('POST', '/user/repos', { name: 'new-app', private: true, auto_init: true });
  assertEquals(created.status, 201);
  assertEquals((await ghCall('GET', '/repos/acme/app/branches')).data[0].name, 'main');
  assertEquals((await ghCall('POST', '/repos/acme/app/issues', { title: '@aro add a page', body: 'please' })).status, 201);
  assertEquals((await ghCall('POST', '/repos/acme/app/issues/1/comments', { body: 'thanks' })).status, 201);
  assertEquals((await ghCall('GET', '/repos/acme/app/issues/1/comments')).data[0].body, 'thanks');
  assertEquals((await ghCall('GET', '/repos/acme/app/contents/a.txt?ref=main')).status, 200);
  const workflow = await ghCall('PUT', '/repos/acme/app/contents/.github/workflows/aro.yml', { message: 'Add @aro', content: btoa('on: issues') });
  assertEquals(workflow.status, 201);

  // Everything else is refused before GitHub is called.
  const before = seen.length;
  for (const [m, p] of [
    ['DELETE', '/repos/acme/app'], ['PATCH', '/repos/acme/app'], ['PUT', '/repos/acme/app/contents/src/app.ts'],
    ['PUT', '/repos/acme/app/pulls/1/merge'], ['POST', '/repos/acme/app/hooks'], ['PUT', '/repos/acme/app/collaborators/x'],
    ['GET', '/repos/acme/app/actions/secrets'], ['PUT', '/repos/acme/app/contents/.github/workflows/../../src/a.ts'],
    ['POST', '/user/repos?x=1'], ['GET', 'https://evil.example/user'],
  ]) {
    assertEquals((await ghCall(m, p, {})).status, 403, `${m} ${p}`);
  }
  assertEquals(seen.length, before, 'refused calls never reach GitHub');

  const actions = (await db.sql<{ action: string; target: string }>("select action, target from aro_audit_log where action not like 'connection.%' order by id"));
  assertEquals(actions.map((a) => a.action), ['repo.created', 'github.issue', 'github.comment', 'github.workflow_added']);
  assertEquals(actions[0].target, 'github:acme/new-app');
});

// ------------------------------------------------------------------ the agent and background builds use a connection

async function connected(db: TestDb, repo: FakeRepo, uid = 'u1'): Promise<string> {
  return (await connectCall(db, uid, { action: 'connect', provider: 'github', token: TOKEN }, fakeGitHubFetch(repo, noNetwork))).connection.id;
}

Deno.test('the agent works on a repository through a connection, and says what is limited', pg, async () => {
  const db = await testDb();
  const repo = fakeRepo({ 'README.md': '# App\n' });
  const id = await connected(db, repo);
  const model = scriptedModel([
    { calls: [PLAN] },
    { calls: [{ name: 'write_file', args: { path: 'hello.txt', content: 'hi' } }] },
    { calls: [{ name: 'commit_and_push', args: { message: 'Add hello' } }] },
    { text: 'Done.' },
  ]);
  const body = { provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', connectionId: id, repo: { owner: 'acme', name: 'app' }, message: 'Add hello.txt', review: false, verify: false };
  const req = new Request('http://localhost/aro-agent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const res = await agent(req, { verify: () => Promise.resolve({ uid: 'u1' }), db, env, fetchImpl: githubFetch(repo, model.handler), storage: null });
  assertEquals(res.status, 200);
  const out = await events(res);
  assert(out.some((e) => e.type === 'commit'), JSON.stringify(out.filter((e) => e.type === 'error')));
  assertEquals(filesAt(repo, out.find((e) => e.type === 'commit').branch)['hello.txt'], 'hi');
  const prompt = String(model.seen[0].messages[0].content);
  assertStringIncludes(prompt, "What this connection can and can't do");
  assertStringIncludes(prompt, "You can't read CI logs on GitHub");
  assertFalse(JSON.stringify(out).includes(TOKEN));

  // Someone else's connection id gets nothing.
  const other = new Request('http://localhost/aro-agent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const refused = await agent(other, { verify: () => Promise.resolve({ uid: 'u2' }), db, env, fetchImpl: githubFetch(repo, model.handler), storage: null });
  assertEquals(refused.status, 404);
});

Deno.test('the agent refuses an archived repository with the reason and the fix', pg, async () => {
  const db = await testDb();
  const repo = { ...fakeRepo({ 'README.md': '# App\n' }), archived: true };
  const id = await connected(db, repo);
  const body = { provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', connectionId: id, repo: { owner: 'acme', name: 'app' }, message: 'Change it' };
  const req = new Request('http://localhost/aro-agent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const res = await agent(req, { verify: () => Promise.resolve({ uid: 'u1' }), db, env, fetchImpl: githubFetch(repo, () => ({})), storage: null });
  assertEquals(res.status, 403);
  const { error } = await res.json();
  assertStringIncludes(error, 'archived');
  assertStringIncludes(error, 'Unarchive it on GitHub.');
});

Deno.test('a background build started with a connection: per-job key, removed with the connection', pg, async () => {
  const db = await testDb();
  const repo = fakeRepo({ 'README.md': '# App\n' });
  const id = await connected(db, repo);
  const MODEL: Endpoint = { provider: 'openai', kind: 'openai', baseUrl: 'https://model.example/v1', apiKey: 'k', model: 'coder', servedBy: 'test' };
  const model = scriptedModel([{ text: 'Thinking…' }]);
  const pending: Promise<unknown>[] = [];
  const submit = (connection: unknown, uid = 'u1') => {
    const req = new Request('http://localhost/aro-jobs', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'job_submit', engine: 'code.project', input: { repo: { owner: 'acme', name: 'app' }, message: 'Build a page' }, connection_id: connection }),
    });
    return jobs(req, {
      verify: () => Promise.resolve({ uid }), db, env, fetchImpl: githubFetch(repo, model.handler),
      engines: { 'code.project': codeProject({ endpoints: [MODEL], env }) }, storage: null, model3d: null, background: () => {},
    }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  };

  assertEquals((await submit(id, 'u2')).status, 404, "someone else's connection");
  const out = await submit(id);
  assertEquals(out.status, 200, JSON.stringify(out));
  const job = out.plan.jobs[0].id;
  const secret = await db.sql<{ connection_id: string; sealed: string }>('select connection_id, sealed from aro_job_secrets where job_id = $1', [job]);
  assertEquals(secret[0].connection_id, id);
  assertFalse(secret[0].sealed.includes(TOKEN));
  assertFalse(JSON.stringify(await db.sql('select input from aro_jobs where id = $1', [job])).includes(TOKEN), 'never in the job');
  const started = await db.sql<{ detail: { via: string } }>("select detail from aro_audit_log where action = 'build.started'");
  assertEquals(started[0].detail.via, 'connection');

  // Disconnecting removes the job's copy too: the build can't keep using an account the user took away.
  await connectCall(db, 'u1', { action: 'disconnect', id }, noNetwork);
  assertEquals((await db.sql('select 1 from aro_job_secrets where job_id = $1', [job])).length, 0);
  await Promise.all(pending);
});
