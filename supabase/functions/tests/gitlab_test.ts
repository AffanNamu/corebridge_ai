// GitLab (Phase 1): the adapter meets the same contract as GitHub, plus what is GitLab's own (nested groups, scopes,
// protected branches, pipelines and job logs, snapshots through private storage), self-managed addresses, the
// aro-connect actions, and merging a merge request only after the user approves and the checks pass.

import { assert, assertEquals, assertFalse, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';
import { emptyProject, fakeGitLabFetch, fakeProject, type FakeProject, gitlabFilesAt } from '../_shared/fake_gitlab.ts';
import { GitLabAccount, GitLabSource } from '../_shared/integrations/source/gitlab.ts';
import { hostProblem, resolvesPublic } from '../_shared/integrations/connections.ts';
import { ProviderError } from '../_shared/integrations/errors.ts';
import { guardSource } from '../_shared/integrations/guarded_source.ts';
import { PROVIDERS } from '../_shared/integrations/registry.ts';
import { handleRequest as connect } from '../aro-connect/handler.ts';
import { handleRequest as agent, toolsAllowed } from '../aro-agent/handler.ts';
import { toolDefinitions } from '../aro-agent/tools.ts';
import { events, PLAN, scriptedModel } from './agent_harness.ts';
import { sourceContract } from './source_contract.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const TOKEN = 'glpat-CONTRACT_secret_456';
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 11)));
const env = (n: string) => (n === 'ARO_SECRETS_KEY' ? KEY : undefined);
const noNetwork = (() => Promise.reject(new Error('no network in tests'))) as unknown as typeof fetch;

/** Private storage for snapshots: what was stored, and what was removed. */
function fakeStash() {
  const stored = new Map<string, Uint8Array>();
  const removed: string[] = [];
  const stash = (bytes: Uint8Array, _name: string) => {
    const id = crypto.randomUUID();
    stored.set(id, bytes);
    return Promise.resolve({ url: `https://storage.example/signed/${id}?token=short-lived`, remove: () => Promise.resolve(void removed.push(id)) });
  };
  return { stash, stored, removed };
}

const project = (files: Record<string, string>, opts: Partial<FakeProject> = {}) => fakeProject(files, { token: TOKEN, ...opts });
const on = (p: FakeProject, scopes: string[] = ['api'], stash = fakeStash().stash) => {
  const [name, ...ns] = p.path.split('/').reverse();
  return new GitLabSource(p.host, TOKEN, ns.reverse().join('/'), name, fakeGitLabFetch(p, noNetwork), scopes, stash);
};

// ------------------------------------------------------------------ the GitLab adapter meets the contract

sourceContract('GitLab', {
  credential: TOKEN,
  repo: (files) => on(project(files)),
  empty: () => on(emptyProject({ token: TOKEN })),
  readOnly: (files) => on(project(files, { accessLevel: 20 })),
  missing: () => new GitLabSource('gitlab.com', TOKEN, 'acme', 'gone', fakeGitLabFetch(project({}), noNetwork), ['api']),
});

Deno.test('GitLab: nested groups, a paged tree, search and the registry', async () => {
  const files = Object.fromEntries(Array.from({ length: 230 }, (_, i) => [`src/f${String(i).padStart(3, '0')}.ts`, `export const n = ${i};\n`]));
  const p = project({ ...files, 'README.md': '# Deep\n' }, { path: 'acme/web/team/app' });
  const source = on(p);
  assertEquals(source.fullName, 'acme/web/team/app');
  assertEquals(source.webUrl, 'https://gitlab.com/acme/web/team/app');
  assertEquals(source.repo.namespace, ['acme', 'web', 'team']);
  const { entries, truncated } = await source.listTree('main');
  assertEquals(entries.length, 231);
  assertFalse(truncated);
  assert(p.calls.some((c) => c.includes('/projects/acme%2Fweb%2Fteam%2Fapp/')), 'the project id is the encoded path');
  assertEquals((await source.searchCode('n = 7;')).map((h) => h.path), ['src/f007.ts']);

  const gitlab = PROVIDERS.find((x) => x.id === 'gitlab')!;
  assertEquals(gitlab.status, 'available');
  assertEquals(gitlab.changeRequest, 'merge request');
  assert(gitlab.selfHosted);
});

Deno.test('GitLab capabilities: scopes, role, archived, protected default branch', async () => {
  const files = { 'a.txt': 'a' };
  const full = await on(project(files)).capabilities();
  assertEquals(full['commit.push']?.status, 'yes');
  assertEquals(full['commit.push_default']?.status, 'yes');
  assertEquals(full['change_request.merge']?.status, 'unknown', 'approval rules are only known when GitLab is asked');
  assertEquals(full['ci.logs']?.status, 'yes');

  const readApi = await on(project(files), ['read_api']).capabilities();
  assertEquals(readApi['commit.push']?.status, 'no');
  assertStringIncludes(String(readApi['commit.push']?.fix), 'api scope');
  assertEquals(readApi['change_request.merge']?.status, 'no');

  const reporter = await on(project(files, { accessLevel: 20 })).capabilities();
  assertStringIncludes(String(reporter['commit.push']?.reason), 'below Developer');

  const archived = await on(project(files, { archived: true })).capabilities();
  assertStringIncludes(String(archived['commit.push']?.reason), 'archived');

  const unknownScopes = await on(project(files), []).capabilities();
  assertEquals(unknownScopes['commit.push']?.status, 'unknown');

  // main is protected for Maintainers: ARO (Developer) works on a branch and opens a merge request.
  const p = project(files, { protectedBranches: { main: [40] } });
  const caps = await on(p).capabilities();
  assertEquals(caps['commit.push']?.status, 'yes');
  assertEquals(caps['commit.push_default']?.status, 'no');
  assertStringIncludes(String(caps['commit.push_default']?.reason), '"main" is protected');
  const err = await on(p).commit('main', 'x', { 'a.txt': 'b' }).catch((e) => e);
  assert(err instanceof ProviderError);
  assertEquals(err.kind, 'forbidden');
  assertFalse(err.message.includes(TOKEN));
});

Deno.test('GitLab: commits choose create, update or delete; history and diffs', async () => {
  const p = project({ 'a.txt': 'a\n', 'old.txt': 'old\n' });
  const source = on(p);
  await source.createBranch('aro/x', (await source.branchHead('main'))!);
  await source.commit('aro/x', 'Change things', { 'a.txt': 'b\n', 'new.txt': 'new\n', 'old.txt': null, 'never.txt': null });
  assertEquals(gitlabFilesAt(p, 'aro/x'), { 'a.txt': 'b\n', 'new.txt': 'new\n' });
  const [last] = await source.history('aro/x');
  const detail = await source.getCommit(last.sha);
  assertEquals(detail.files.map((f) => `${f.filename}:${f.status}`).sort(), ['a.txt:modified', 'new.txt:added', 'old.txt:removed']);
  await assertRejects(() => source.commit('aro/x', 'Nothing', { 'never.txt': null }), ProviderError, 'Nothing to commit');
});

Deno.test('GitLab snapshots: a stored copy with a short link, reused, removed at the end', async () => {
  const p = project({ 'a.txt': 'a' });
  const { stash, stored, removed } = fakeStash();
  const source = on(p, ['api'], stash);
  const first = await source.snapshotUrl('main');
  assertEquals(await source.snapshotUrl('main'), first, 'reused within a few minutes');
  assertEquals(stored.size, 1);
  assertFalse(first.includes(TOKEN));
  assertStringIncludes(new TextDecoder().decode([...stored.values()][0]), '"a.txt"');
  await source.dispose();
  assertEquals(removed.length, 1);

  const noStorage = new GitLabSource('gitlab.com', TOKEN, 'acme', 'app', fakeGitLabFetch(p, noNetwork), ['api']);
  const err = await noStorage.snapshotUrl('main').catch((e) => e);
  assertEquals(err.kind, 'unsupported');
});

Deno.test('GitLab pipelines: jobs with stages, and the end of a failed job log', async () => {
  const p = project({ 'a.txt': 'a' });
  const sha = p.branches.get('main')!;
  p.pipelines.push({
    id: 9, sha, status: 'failed', jobs: [
      { id: 101, name: 'lint', stage: 'test', status: 'success' },
      { id: 102, name: 'unit', stage: 'test', status: 'failed', trace: '\x1b[31mFAIL\x1b[0m src/a.test.ts\nsection_end:1700000000:step_script\r\nexpected 2, got 3\n' },
    ],
  });
  const source = on(p);
  const runs = await source.ciRuns(sha);
  assertEquals(runs.map((r) => `${r.name}=${r.conclusion}`), ['test: lint=success', 'test: unit=failure']);
  const log = await source.ciLog!(runs[1].id!);
  assertStringIncludes(log, 'FAIL src/a.test.ts');
  assertStringIncludes(log, 'expected 2, got 3');
  assertFalse(log.includes('\x1b['));
  await assertRejects(() => source.ciLog!('../etc'), ProviderError);
});

Deno.test('GitLab merge: merges a merge request, and says why when GitLab refuses', async () => {
  const p = project({ 'a.txt': 'a' });
  const source = on(p);
  await source.createBranch('aro/x', (await source.branchHead('main'))!);
  await source.commit('aro/x', 'Change', { 'a.txt': 'b' });
  const mr = await source.openChangeRequest('aro/x', 'main', 'Change', 'Body');
  p.mergeBlocked = 'Pipeline must succeed';
  const err = await source.mergeChangeRequest!(mr.number).catch((e) => e);
  assertEquals(err.status, 409);
  assertStringIncludes(err.message, "won't merge it yet");
  assertStringIncludes(err.message, 'Pipeline must succeed');
  p.mergeBlocked = undefined;
  const out = await source.mergeChangeRequest!(mr.number);
  assert(out.sha);
  assertEquals(gitlabFilesAt(p, 'main')['a.txt'], 'b');

  // A background build never merges, whatever the model asks.
  const logged: string[] = [];
  const guarded = guardSource(on(p), { state: () => Promise.resolve('running'), audit: (a, t) => Promise.resolve(logged.push(`${a} ${t}`)) });
  const refused = await guarded.mergeChangeRequest!(mr.number).catch((e) => e);
  assertEquals(refused.kind, 'forbidden');
  assertStringIncludes(refused.message, 'never merges');
  assertStringIncludes(logged[0], 'source.blocked acme/app#1');
});

Deno.test('GitLab account: who, scopes, projects you can push to, a new project', async () => {
  const p = project({}, { others: [{ path: 'acme/web/site', accessLevel: 40, visibility: 'public' }, { path: 'other/guest', accessLevel: 10, visibility: 'private' }] });
  const account = new GitLabAccount('gitlab.com', TOKEN, fakeGitLabFetch(p, noNetwork));
  assertEquals(await account.viewer(), { login: 'acme', id: '7', scopes: ['api'] });
  const repos = await account.listRepos();
  assertEquals(repos.map((r) => `${r.ref.namespace.join('/')}/${r.ref.name}`), ['acme/app', 'acme/web/site']);
  const created = await account.createRepo({ name: 'new-app', private: true });
  assertEquals(created.ref.name, 'new-app');
  assertEquals(account.capabilities(['read_api'])['repo.create']?.status, 'no');

  // An older instance doesn't report scopes: they stay unknown, nothing is promised.
  const old = new GitLabAccount('gitlab.com', TOKEN, fakeGitLabFetch(project({}, { scopes: null }), noNetwork));
  assertEquals((await old.viewer()).scopes, []);
  assertEquals(old.capabilities([])['repo.create']?.status, 'unknown');
});

Deno.test('self-managed addresses: public names only', async () => {
  for (const ok of ['gitlab.example.com', 'git.company.co.uk', 'code.my-org.dev']) assertEquals(hostProblem(ok), null, ok);
  for (const bad of ['10.0.0.5', 'localhost', 'gitlab', 'gitlab.internal', 'git.corp', 'https://gitlab.example.com', 'gitlab.example.com:8443', 'gitlab.example.com/path', 'x.supabase.co', 'a..b.com']) {
    assert(hostProblem(bad), bad);
  }
  const dns = (answers: Record<string, string[]>) => (h: string, t: 'A' | 'AAAA') => Promise.resolve(t === 'A' ? answers.A ?? [] : answers.AAAA ?? []);
  assert(await resolvesPublic('h', dns({ A: ['93.184.216.34'] })));
  assert(await resolvesPublic('h', dns({ AAAA: ['2606:2800:220:1::1'] })));
  for (const a of [['10.1.2.3'], ['127.0.0.1'], ['169.254.169.254'], ['172.20.0.1'], ['192.168.1.1'], ['100.64.0.1'], ['93.184.216.34', '10.0.0.1']]) {
    assertFalse(await resolvesPublic('h', dns({ A: a })), a.join(','));
  }
  for (const a of [['::1'], ['fd00::1'], ['fe80::1'], ['::ffff:10.0.0.1']]) assertFalse(await resolvesPublic('h', dns({ AAAA: a })), a[0]);
  assertFalse(await resolvesPublic('h', dns({})), 'no answer');
});

// ------------------------------------------------------------------ aro-connect with GitLab

const publicDns = () => Promise.resolve(['93.184.216.34']);

function connectCall(db: TestDb, uid: string, body: Record<string, unknown>, fetchImpl: typeof fetch, resolveDns = publicDns as never) {
  const req = new Request('http://localhost/aro-connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return connect(req, { verify: () => Promise.resolve({ uid }), db, env, fetchImpl, resolveDns }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

Deno.test('aro-connect: GitLab on gitlab.com — connect, projects, a new project, capabilities in a group', pg, async () => {
  const db = await testDb();
  const p = project({ 'a.txt': 'a' }, { others: [{ path: 'acme/web/site', accessLevel: 30, visibility: 'private' }] });
  const gl = fakeGitLabFetch(p, noNetwork);
  const added = await connectCall(db, 'u1', { action: 'connect', provider: 'gitlab', token: TOKEN }, gl);
  assertEquals(added.status, 200, JSON.stringify(added));
  assertEquals(added.connection.host, 'gitlab.com');
  assertEquals(added.connection.scopes, ['api']);
  const id = added.connection.id;

  const repos = await connectCall(db, 'u1', { action: 'repos', id }, gl);
  assertEquals(repos.repos.map((r: any) => `${r.provider}:${r.owner}/${r.name}`), ['gitlab:acme/app', 'gitlab:acme/web/site']);
  assertFalse(JSON.stringify(repos).includes(TOKEN));

  const created = await connectCall(db, 'u1', { action: 'create_repo', id, name: 'new-app', private: true }, gl);
  assertEquals(created.repo.owner, 'acme');
  assertEquals((await connectCall(db, 'u1', { action: 'create_repo', id, name: '../x' }, gl)).status, 400);
  const audit = await db.sql<{ target: string }>("select target from aro_audit_log where action = 'repo.created'");
  assertEquals(audit[0].target, 'gitlab:gitlab.com/acme/new-app');

  const caps = await connectCall(db, 'u1', { action: 'capabilities', id, repo: { owner: 'acme', name: 'app' } }, gl);
  assertEquals(caps.capabilities['commit.push'].status, 'yes');
  assertEquals((await connectCall(db, 'u1', { action: 'capabilities', id, repo: { owner: 'acme/../x', name: 'app' } }, gl)).status, 400);

  // The GitHub-only call can't be used with a GitLab connection.
  assertEquals((await connectCall(db, 'u1', { action: 'github_call', id, method: 'GET', path: '/user' }, gl)).status, 404);
  // A key GitLab stops accepting is marked.
  const refusing = (() => Promise.resolve(Response.json({ message: '401 Unauthorized' }, { status: 401 }))) as unknown as typeof fetch;
  assertEquals((await connectCall(db, 'u1', { action: 'repos', id }, refusing)).status, 401);
  assertEquals((await connectCall(db, 'u1', { action: 'list' }, refusing)).connections[0].status, 'needs_reauth');
});

Deno.test('aro-connect: self-managed GitLab — public address only, checked before the token is sent', pg, async () => {
  const db = await testDb();
  const p = project({ 'a.txt': 'a' }, { host: 'gitlab.example.com' });
  const seen: string[] = [];
  const gl = ((input: string, init?: RequestInit) => {
    seen.push(new URL(input).hostname);
    return fakeGitLabFetch(p, noNetwork)(input, init);
  }) as typeof fetch;

  for (const host of ['localhost', '10.0.0.5', 'gitlab.internal', 'gitlab.example.com:8443']) {
    const r = await connectCall(db, 'u1', { action: 'connect', provider: 'gitlab', host, token: TOKEN }, gl);
    assertEquals(r.status, 400, host);
  }
  const privateDns = await connectCall(db, 'u1', { action: 'connect', provider: 'gitlab', host: 'gitlab.example.com', token: TOKEN }, gl, (() => Promise.resolve(['10.0.0.8'])) as never);
  assertEquals(privateDns.status, 400);
  assertStringIncludes(privateDns.error, "can't be reached");
  assertEquals(seen.length, 0, 'the token never went anywhere');

  const ok = await connectCall(db, 'u1', { action: 'connect', provider: 'gitlab', host: 'GitLab.Example.com', token: TOKEN }, gl);
  assertEquals(ok.status, 200, JSON.stringify(ok));
  assertEquals(ok.connection.host, 'gitlab.example.com');
  assertEquals((await connectCall(db, 'u1', { action: 'repos', id: ok.connection.id }, gl)).repos[0].host, 'gitlab.example.com');

  // GitHub stays at github.com.
  assertEquals((await connectCall(db, 'u1', { action: 'connect', provider: 'github', host: 'gitlab.example.com', token: TOKEN }, gl)).status, 400);
});

// ------------------------------------------------------------------ the agent on GitLab

function agentCall(db: TestDb, body: Record<string, unknown>, fetchImpl: typeof fetch, uid = 'u1') {
  const req = new Request('http://localhost/aro-agent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return agent(req, { verify: () => Promise.resolve({ uid }), db, env, fetchImpl, storage: null });
}
const stateOf = (out: any[]) => out.find((e) => e.type === 'state').state;
const modelFetch = (p: FakeProject, onModel: (body: any) => any) =>
  fakeGitLabFetch(p, (async (_input: string, init: RequestInit = {}) => Response.json(onModel(init.body ? JSON.parse(String(init.body)) : undefined))) as typeof fetch);

Deno.test('the agent on GitLab: works in a nested group, opens a merge request, merges only after approval and green checks', pg, async () => {
  const db = await testDb();
  const p = project({ 'README.md': '# App\n' }, { path: 'acme/web/app' });
  const id = (await connectCall(db, 'u1', { action: 'connect', provider: 'gitlab', token: TOKEN }, fakeGitLabFetch(p, noNetwork))).connection.id;
  const model = scriptedModel([
    { calls: [PLAN] },
    { calls: [{ name: 'write_file', args: { path: 'hello.txt', content: 'hi' } }] },
    { calls: [{ name: 'commit_and_push', args: { message: 'Add hello' } }] },
    { calls: [{ name: 'create_pull_request', args: { title: 'Add hello', body: 'Adds hello.txt' } }] },
    { calls: [{ name: 'merge_pull_request', args: {} }] },
    { text: 'The checks are still running, so I did not merge.' },
    { calls: [{ name: 'set_plan', args: { goal: 'Merge it', steps: [{ title: 'Merge the merge request', status: 'in_progress' }] } }] },
    { calls: [{ name: 'merge_pull_request', args: {} }] },
    { text: 'Merged.' },
  ]);
  const gl = modelFetch(p, model.handler);
  const body = { provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', connectionId: id, repo: { owner: 'acme/web', name: 'app' }, review: false, verify: false };

  const first = await events(await agentCall(db, { ...body, message: 'Add hello.txt, open a merge request and merge it when the checks pass' }, gl));
  const prompt = String(model.seen[0].messages[0].content);
  assertStringIncludes(prompt, "user's GitLab repository acme/web/app");
  assertStringIncludes(prompt, 'open a merge request');
  assert(model.seen[0].tools.some((t: any) => (t.function?.name ?? t.name) === 'merge_pull_request'), 'merge is offered on a live run');
  const askMr = first.find((e) => e.type === 'confirm');
  assertStringIncludes(askMr.summary, 'merge request');

  // A pipeline is running on the commit: the merge is refused before anyone is asked.
  const sha = gitlabFilesAt(p, 'main') && [...p.branches.entries()].find(([b]) => b.startsWith('aro/'))![1];
  p.pipelines.push({ id: 1, sha, status: 'running', jobs: [{ id: 11, name: 'unit', stage: 'test', status: 'running' }] });
  const second = await events(await agentCall(db, { ...body, continue: true, state: stateOf(first), confirm: { id: askMr.id, approve: true } }, gl));
  assert(second.some((e) => e.type === 'pull_request'), JSON.stringify(second.filter((e) => e.type === 'error')));
  assertFalse(second.some((e) => e.type === 'confirm'), 'no approval asked for a merge that would be refused');
  assert(second.some((e) => e.type === 'tool_result' && JSON.stringify(e).includes('still running')), JSON.stringify(second.map((e) => e.type)));
  assertEquals(gitlabFilesAt(p, 'main')['hello.txt'], undefined);

  // Green: now the user is asked, and only their yes merges it.
  p.pipelines[0].status = 'success';
  p.pipelines[0].jobs[0].status = 'success';
  const third = await events(await agentCall(db, { ...body, message: 'The checks passed, merge it now', state: stateOf(second) }, gl));
  const askMerge = third.find((e) => e.type === 'confirm');
  assert(askMerge, JSON.stringify(third.filter((e) => e.type === 'tool_result')));
  assertEquals(askMerge.tool, 'merge_pull_request');
  assertStringIncludes(askMerge.summary, 'Merge merge request #1');
  assertEquals(gitlabFilesAt(p, 'main')['hello.txt'], undefined, 'nothing merged before the yes');
  const fourth = await events(await agentCall(db, { ...body, continue: true, state: stateOf(third), confirm: { id: askMerge.id, approve: true } }, gl));
  assert(fourth.some((e) => e.type === 'merged'), JSON.stringify(fourth.map((e) => e.type)));
  assertEquals(gitlabFilesAt(p, 'main')['hello.txt'], 'hi');
  assertFalse(JSON.stringify([first, second, third, fourth]).includes(TOKEN));
});

Deno.test('the agent on GitLab: a protected default branch refuses direct push up front', pg, async () => {
  const db = await testDb();
  const p = project({ 'README.md': '# App\n' }, { protectedBranches: { main: [40] } });
  const id = (await connectCall(db, 'u1', { action: 'connect', provider: 'gitlab', token: TOKEN }, fakeGitLabFetch(p, noNetwork))).connection.id;
  const body = { provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', connectionId: id, repo: { owner: 'acme', name: 'app' }, message: 'Change it', pushMode: 'direct' };
  const res = await agentCall(db, body, fakeGitLabFetch(p, noNetwork));
  assertEquals(res.status, 403);
  assertStringIncludes((await res.json()).error, '"main" is protected');
});

Deno.test('merging is hidden where it can\'t happen', () => {
  const tools = toolDefinitions({ sandbox: false });
  const names = (report: Parameters<typeof toolsAllowed>[1]) => toolsAllowed(tools, report).map((t) => t.name);
  assertFalse(names({ 'change_request.merge': { status: 'no', reason: 'background builds never merge' } }).includes('merge_pull_request'));
  assert(names({ 'change_request.merge': { status: 'unknown' } }).includes('merge_pull_request'));
});

// ------------------------------------------------------------------ background builds on GitLab

Deno.test('a background build on GitLab: access checked first, the host comes from the connection', pg, async () => {
  const { handleRequest: jobs } = await import('../aro-jobs/handler.ts');
  const { codeProject } = await import('../aro-jobs/code_engine.ts');
  const db = await testDb();
  const p = project({ 'README.md': '# App\n' }, { path: 'acme/web/app' });
  const id = (await connectCall(db, 'u1', { action: 'connect', provider: 'gitlab', token: TOKEN }, fakeGitLabFetch(p, noNetwork))).connection.id;
  const MODEL = { provider: 'openai', kind: 'openai', baseUrl: 'https://model.example/v1', apiKey: 'k', model: 'coder', servedBy: 'test' } as const;
  const submit = (repo: Record<string, unknown>, fetchImpl = fakeGitLabFetch(p, noNetwork)) => {
    const req = new Request('http://localhost/aro-jobs', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'job_submit', engine: 'code.project', input: { repo, message: 'Build a page' }, connection_id: id }),
    });
    return jobs(req, {
      verify: () => Promise.resolve({ uid: 'u1' }), db, env, fetchImpl,
      engines: { 'code.project': codeProject({ endpoints: [MODEL as never], env }) }, storage: null, model3d: null, background: () => {},
    }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  };

  assertEquals((await submit({ owner: 'acme/../web', name: 'app' })).status, 400);
  const missing = await submit({ owner: 'acme', name: 'gone' });
  assertEquals(missing.status, 404);
  assertStringIncludes(missing.error, 'GitLab');

  // The request says GitHub; the connection says GitLab, and the connection wins.
  const out = await submit({ owner: 'acme/web', name: 'app', provider: 'github', host: 'github.com' });
  assertEquals(out.status, 200, JSON.stringify(out));
  const job = out.plan.jobs[0].id;
  const [row] = await db.sql<{ input: { repo: Record<string, string> } }>('select input from aro_jobs where id = $1', [job]);
  assertEquals(row.input.repo, { owner: 'acme/web', name: 'app', provider: 'gitlab', host: 'gitlab.com' });
  assertFalse(JSON.stringify(row).includes(TOKEN));

  // Read-only role: refused before anything is stored.
  p.accessLevel = 20;
  const refused = await submit({ owner: 'acme/web', name: 'app2' });
  assert(refused.status === 403 || refused.status === 404, JSON.stringify(refused));
});
