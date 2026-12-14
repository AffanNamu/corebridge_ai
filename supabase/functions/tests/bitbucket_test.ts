// Bitbucket Cloud (Phase 3): the adapter meets the same contract as GitHub and GitLab, plus what is Bitbucket's own
// (email:API token vs access tokens, branch names with slashes, paged /src listings, commits that refuse a moved
// branch, commit statuses), and the aro-connect actions.

import { assert, assertEquals, assertFalse, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';
import { bbFilesAt, emptyBbRepo, fakeBbRepo, fakeBitbucketFetch, type FakeBbRepo } from '../_shared/fake_bitbucket.ts';
import { BitbucketAccount, bitbucketAuth, BitbucketSource } from '../_shared/integrations/source/bitbucket.ts';
import { ProviderError } from '../_shared/integrations/errors.ts';
import { PROVIDERS } from '../_shared/integrations/registry.ts';
import { CONNECTABLE } from '../_shared/integrations/connect_check.ts';
import { handleRequest as connect } from '../aro-connect/handler.ts';
import { sourceContract } from './source_contract.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const CRED = 'ada@example.com:ATATT3xCONTRACTsecret0123456789';
const ACCESS = 'ATCTT3xREPOaccessTOKEN0123456789abcdef';
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 11)));
const env = (n: string) => (n === 'ARO_SECRETS_KEY' ? KEY : undefined);
const noNetwork = (() => Promise.reject(new Error('no network in tests'))) as unknown as typeof fetch;

function fakeStash() {
  const stored = new Map<string, Uint8Array>();
  const stash = (bytes: Uint8Array, _name: string) => {
    const id = crypto.randomUUID();
    stored.set(id, bytes);
    return Promise.resolve({ url: `https://storage.example/signed/${id}?token=short-lived`, remove: () => Promise.resolve() });
  };
  return { stash, stored };
}

const repo = (files: Record<string, string>, opts: Partial<FakeBbRepo> = {}) => fakeBbRepo(files, { credential: CRED, ...opts });
const on = (r: FakeBbRepo, stash = fakeStash().stash) => new BitbucketSource(r.credential, r.workspace, r.slug, fakeBitbucketFetch(r, noNetwork), stash);

sourceContract('Bitbucket', {
  credential: CRED,
  repo: (files) => on(repo(files)),
  empty: () => on(emptyBbRepo({ credential: CRED })),
  readOnly: (files) => on(repo(files, { permission: 'read' })),
  missing: () => new BitbucketSource(CRED, 'acme', 'gone', fakeBitbucketFetch(repo({}), noNetwork)),
});

Deno.test('Bitbucket: email:token is Basic, anything else Bearer; the token never shows in errors', async () => {
  assertEquals(bitbucketAuth('ada@example.com:tok'), `Basic ${btoa('ada@example.com:tok')}`);
  assertEquals(bitbucketAuth(ACCESS), `Bearer ${ACCESS}`);
  assertEquals(bitbucketAuth('not-an-email:x'), 'Bearer not-an-email:x');
  const r = repo({ 'a.txt': 'a' });
  const wrong = new BitbucketSource('ada@example.com:ATATT3xWRONGsecret0000000000', 'acme', 'app', fakeBitbucketFetch(r, noNetwork));
  const err = await assertRejects(() => wrong.getRepo(), ProviderError);
  assertEquals(err.kind, 'auth');
  assertStringIncludes(err.fix ?? '', 'email:token');
  assertFalse(err.message.includes('WRONGsecret'));
});

Deno.test('Bitbucket: branches with slashes, a paged tree, history by commit, statuses, merge', async () => {
  const files = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`src/lib/f${i}.ts`, `export const n = ${i};\n`]));
  const r = repo({ ...files, 'README.md': '# App\n' });
  r.statuses.push({ sha: r.branches.get('main')!, key: 'build-1', name: 'Pipeline #1', state: 'FAILED', url: 'https://bitbucket.org/acme/app/pipelines/1' });
  const source = on(r);
  assertEquals(source.fullName, 'acme/app');
  assertEquals(source.repo, { provider: 'bitbucket', host: 'bitbucket.org', namespace: ['acme'], name: 'app' });
  const { entries, truncated } = await source.listTree('main');
  assertEquals(entries.length, 8, 'every page is read; directories are left out');
  assertFalse(truncated);
  const head = (await source.branchHead('main'))!;
  assertEquals(await source.ciRuns(head), [{ id: 'build-1', name: 'Pipeline #1', status: 'completed', conclusion: 'failure', url: 'https://bitbucket.org/acme/app/pipelines/1' }]);
  assertEquals(await source.readFile('src/lib', 'main'), null, 'a directory is not a file');

  await source.createBranch('aro/fix-1', head);
  const c = await source.commit('aro/fix-1', 'Fix it', { 'src/lib/f0.ts': 'export const n = 100;\n' });
  assertEquals(await source.readFile('src/lib/f0.ts', 'aro/fix-1'), 'export const n = 100;\n');
  assertEquals((await source.history('aro/fix-1', undefined, 5)).map((h) => h.message), ['Fix it', 'Initial commit']);
  assert(c.url.endsWith(`/commits/${c.sha}`));
  assert(r.calls.every((call) => !call.includes('aro/fix-1/') || call.includes('/refs/branches/')), 'branches become commit ids in /src and /commits');

  const pr = await source.openChangeRequest('aro/fix-1', 'main', 'Fix', 'Fixes it');
  assertEquals(pr.url, 'https://bitbucket.org/acme/app/pull-requests/1');
  const merged = await source.mergeChangeRequest!(pr.number);
  assert(merged.sha);
  assertEquals(bbFilesAt(r, 'main')['src/lib/f0.ts'], 'export const n = 100;\n');
  await assertRejects(() => source.mergeChangeRequest!(pr.number), ProviderError, "won't merge it yet");
});

Deno.test('Bitbucket: a commit on a branch that moved is refused, never forced', async () => {
  const r = repo({ 'a.txt': 'a' });
  const source = on(r);
  // Someone pushes between ARO reading the head and committing: the fake moves the branch when ARO asks for it.
  const realFetch = fakeBitbucketFetch(r, noNetwork);
  let moved = false;
  const racing = (async (input: any, init?: RequestInit) => {
    const res = await realFetch(input, init);
    if (!moved && String(input).includes('/refs/branches/main')) {
      moved = true;
      const sha = 'f'.repeat(40);
      r.commits.set(sha, { files: { 'a.txt': 'theirs' }, parent: r.branches.get('main')!, message: 'Theirs', date: '2026-02-01T00:00:00Z' });
      r.branches.set('main', sha);
    }
    return res;
  }) as typeof fetch;
  const racer = new BitbucketSource(CRED, 'acme', 'app', racing);
  const err = await assertRejects(() => racer.commit('main', 'Mine', { 'a.txt': 'mine' }), ProviderError);
  assertEquals(err.kind, 'conflict');
  assertEquals(bbFilesAt(r, 'main')['a.txt'], 'theirs', 'their work is kept');
  assertEquals((await source.history('main', undefined, 1))[0].message, 'Theirs');
});

Deno.test('Bitbucket: an access token can\'t ask what it may do, so pushing is "unknown", never "yes"', async () => {
  const r = repo({ 'a.txt': 'a' }, { credential: ACCESS, permission: null });
  const caps = await on(r).capabilities();
  assertEquals(caps['repo.read']?.status, 'yes');
  assertEquals(caps['commit.push']?.status, 'unknown');
  assertEquals(caps['change_request.merge']?.status, 'unknown');
  assertEquals(caps['code.search']?.status, 'unknown');
});

Deno.test('Bitbucket in the registry and the connect check', () => {
  const info = PROVIDERS.find((p) => p.id === 'bitbucket')!;
  assertEquals([info.status, info.auth, info.defaultHost], ['available', ['token'], 'bitbucket.org']);
  assertStringIncludes(info.tokenHelp!.text, 'email:token');
  assert((CONNECTABLE as readonly string[]).includes('bitbucket'));
});

function connectCall(db: TestDb, body: Record<string, unknown>, fetchImpl: typeof fetch) {
  const req = new Request('http://localhost/aro-connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return connect(req, { verify: () => Promise.resolve({ uid: 'u1' }), db, env, fetchImpl, resolveDns: (() => Promise.resolve(['93.184.216.34'])) as never })
    .then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

Deno.test('aro-connect: Bitbucket — connect, repositories, a new one, capabilities; only bitbucket.org', pg, async () => {
  const db = await testDb();
  const r = repo({ 'a.txt': 'a' }, { others: [{ full_name: 'acme/site', is_private: false }] });
  const bb = fakeBitbucketFetch(r, noNetwork);
  assertEquals((await connectCall(db, { action: 'connect', provider: 'bitbucket', token: CRED, host: 'bitbucket.example.com' }, bb)).status, 400);
  assertEquals((await connectCall(db, { action: 'connect', provider: 'bitbucket', token: 'ada@example.com:wrongwrongwrong' }, bb)).status, 400);
  const added = await connectCall(db, { action: 'connect', provider: 'bitbucket', token: CRED }, bb);
  assertEquals(added.status, 200, JSON.stringify(added));
  assertEquals([added.connection.host, added.connection.login], ['bitbucket.org', 'ada']);
  assertFalse(JSON.stringify(await db.sql('select * from aro_connections')).includes('CONTRACTsecret'), 'the token is sealed');
  const id = added.connection.id;

  const repos = await connectCall(db, { action: 'repos', id }, bb);
  assertEquals(repos.repos.map((x: any) => `${x.provider}:${x.owner}/${x.name}`), ['bitbucket:acme/app', 'bitbucket:acme/site']);
  assertFalse(JSON.stringify(repos).includes('CONTRACTsecret'));
  const created = await connectCall(db, { action: 'create_repo', id, name: 'new-app', private: true }, bb);
  assertEquals([created.repo.owner, created.repo.name], ['ada', 'new-app']);
  const caps = await connectCall(db, { action: 'capabilities', id, repo: { owner: 'acme', name: 'app' } }, bb);
  assertEquals(caps.capabilities['commit.push'].status, 'yes');
  assertEquals((await connectCall(db, { action: 'capabilities', id, repo: { owner: 'acme/x', name: 'app' } }, bb)).status, 400);
  await db.pg.close();
});
