// ARO on GitHub: API keys (aro-keys) and the agent's GitHub mode (@aro on issues and pull requests).

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { generateKey, hashKey, looksLikeKey, verifyApiKey, verifyFirebaseOrKey } from '../_shared/api_keys.ts';
import { handleRequest as keys } from '../aro-keys/handler.ts';
import { handleRequest as agent } from '../aro-agent/handler.ts';
import { base, events, fakeRepo, githubFetch, PLAN, request, scriptedModel, verify } from './agent_harness.ts';
import { testDb } from './pg.ts';

const call = (body: unknown, token = 'firebase') =>
  new Request('http://localhost/aro-keys', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });

Deno.test('API keys: created once, stored only as a hash, verified, listed and revoked', async () => {
  const db = await testDb();
  const deps = { verify, db };
  const made = await (await keys(call({ action: 'create', name: 'acme/app' }), deps)).json();
  assert(looksLikeKey(made.secret), made.secret);
  assertEquals(made.key.name, 'acme/app');
  assertEquals(made.key.prefix, made.secret.slice(0, 12));
  const rows = await db.sql<{ key_hash: string }>('select key_hash from aro_api_keys');
  assertEquals(rows, [{ key_hash: await hashKey(made.secret) }]);
  assert(!JSON.stringify(rows).includes(made.secret.slice(7)), 'the key itself is never stored');

  const req = (token: string) => new Request('http://x', { headers: { Authorization: `Bearer ${token}` } });
  assertEquals(await verifyApiKey(req(made.secret), db), { uid: 'u1' });
  assertEquals(await verifyApiKey(req(generateKey()), db), null, 'unknown key');
  const listed = await (await keys(call({ action: 'list' }), deps)).json();
  assertEquals(listed.keys.length, 1);
  assert(listed.keys[0].last_used_at, 'use is recorded');
  assertEquals(listed.keys[0].secret, undefined);

  // Another user can't revoke it.
  assertEquals((await (await keys(call({ action: 'revoke', id: made.key.id }), { verify: () => Promise.resolve({ uid: 'u2' }), db })).json()).revoked, false);
  assertEquals((await (await keys(call({ action: 'revoke', id: made.key.id }), deps)).json()).revoked, true);
  assertEquals(await verifyApiKey(req(made.secret), db), null, 'revoked');
  assertEquals((await (await keys(call({ action: 'list' }), deps)).json()).keys, []);
});

Deno.test('API keys: at most 10 active; a key cannot sign in to aro-keys', async () => {
  const db = await testDb();
  let last = '';
  for (let i = 0; i < 10; i++) last = (await (await keys(call({ action: 'create', name: `k${i}` }), { verify, db })).json()).secret;
  const res = await keys(call({ action: 'create', name: 'k11' }), { verify, db });
  assertEquals(res.status, 400);
  assertStringIncludes((await res.json()).error, '10 active keys');

  // aro-keys only takes Firebase; the combined verifier sends keys to the database and the rest to Firebase.
  let firebaseCalls = 0;
  const combined = verifyFirebaseOrKey(() => { firebaseCalls++; return Promise.resolve({ uid: 'fb' }); }, () => db);
  assertEquals(await combined(new Request('http://x', { headers: { Authorization: `Bearer ${last}` } })), { uid: 'u1' });
  assertEquals(firebaseCalls, 0);
  assertEquals(await combined(new Request('http://x', { headers: { Authorization: 'Bearer eyJhbGciOi.firebase' } })), { uid: 'fb' });
  assertEquals(firebaseCalls, 1);
});

Deno.test('GitHub mode on an issue: no approval stops, works on a branch, PR closes the issue', async () => {
  const repo = fakeRepo({ 'src/math.js': 'export const add = (a, b) => a - b;\n' });
  const model = scriptedModel([
    { text: 'Found it.', calls: [PLAN, { name: 'edit_file', args: { path: 'src/math.js', old_text: 'a - b', new_text: 'a + b' } }] },
    { calls: [{ name: 'commit_and_push', args: { message: 'Fix add()' } }] },
    { calls: [{ name: 'create_pull_request', args: { title: 'Fix add()', body: 'add() subtracted.' } }] },
    { text: 'Fixed add() and opened PR #7.' },
  ]);
  const out = await events(await agent(request({ ...base, message: 'add() is wrong', pushMode: 'direct', ci: { source: 'issue', number: 12 } }), {
    verify, fetchImpl: githubFetch(repo, model.handler),
  }));
  assertEquals(out.filter((e) => e.type === 'confirm'), [], 'nobody is asked');
  assertEquals(out.at(-1), { type: 'done', status: 'completed' });
  assertEquals(repo.branches.main, 'c0', 'pushMode "direct" is ignored in GitHub mode');
  assertEquals(repo.pulls.length, 1);
  assertStringIncludes(repo.pulls[0].body, 'Closes #12');
  assert(out.some((e) => e.type === 'status' && e.text.startsWith('Approved in GitHub mode: Open a pull request')));
  const prompt = model.seen[0].messages[0].content;
  assertStringIncludes(prompt, 'GITHUB MODE');
  assertStringIncludes(prompt, 'issue #12');
  assertEquals(out.find((e) => e.type === 'state').state.ci, { source: 'issue', number: 12 });
});

Deno.test('GitHub mode on a pull request: commits go to its branch; CI and secret files are refused', async () => {
  const repo = fakeRepo({ 'src/a.js': 'a\n', '.github/workflows/ci.yml': 'on: push\n' });
  repo.branches['feature/x'] = 'c0';
  const model = scriptedModel([
    { calls: [PLAN, { name: 'edit_file', args: { path: '.github/workflows/ci.yml', old_text: 'push', new_text: 'pull_request' } }] },
    { calls: [{ name: 'write_file', args: { path: '.env', content: 'X=1\n' } }, { name: 'edit_file', args: { path: 'src/a.js', old_text: 'a', new_text: 'b' } }] },
    { calls: [{ name: 'commit_and_push', args: { message: 'Address review' } }, { name: 'create_pull_request', args: { title: 'Another' } }] },
    { text: 'Pushed the fix to this pull request.' },
  ]);
  const out = await events(await agent(request({
    ...base, message: 'address the review',
    ci: { source: 'pull_request', number: 7, headBranch: 'feature/x', baseBranch: 'main' },
  }), { verify, fetchImpl: githubFetch(repo, model.handler) }));
  assertEquals(out.at(-1), { type: 'done', status: 'completed' });
  const commit = out.find((e) => e.type === 'commit');
  assertEquals(commit.branch, 'feature/x');
  assertEquals(commit.files, ['src/a.js']);
  assertEquals(repo.commits[repo.branches['feature/x']].tree['.github/workflows/ci.yml'], 'on: push\n');
  assertEquals(repo.pulls.length, 0, 'the pull request already exists');
  const refusals = model.seen.slice(1).flatMap((b: any) => b.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content));
  assert(refusals.some((c: string) => c.includes("doesn't change CI or secret files (.github/workflows/ci.yml)")));
  assert(refusals.some((c: string) => c.includes("doesn't change CI or secret files (.env)")));
  assertStringIncludes(model.seen[0].messages[0].content, "don't open another pull request");
});

Deno.test('GitHub mode: a question ends the run; the next comment answers it through the saved session', async () => {
  const db = await testDb();
  const repo = fakeRepo({ 'src/a.js': 'a\n' });
  const model = scriptedModel([
    { calls: [{ name: 'ask_user', args: { question: 'Which colour?', options: [{ label: 'Blue' }, { label: 'Red' }], recommended: 0 } }] },
    { text: 'Using red. Nothing else to change.' },
  ]);
  const deps = { verify, db, fetchImpl: githubFetch(repo, model.handler) };
  const first = await events(await agent(request({ ...base, message: 'change the colour', ci: { source: 'issue', number: 3 } }), deps));
  assertEquals(first.at(-1), { type: 'done', status: 'awaiting_input' });
  const sessionId = first.find((e) => e.type === 'state').state.sessionId;

  // The action only keeps the session id (in a hidden marker in its comment), not the state.
  const second = await events(await agent(request({ ...base, message: 'Red', sessionId, ci: { source: 'issue', number: 3 } }), deps));
  assertEquals(second.at(-1), { type: 'done', status: 'completed' });
  const toolMsg = model.seen[1].messages.find((m: any) => m.role === 'tool');
  assertStringIncludes(toolMsg.content, 'The user answered: "Red"');

  // A session from the app can't be driven from GitHub.
  const app = await events(await agent(request({ ...base, message: 'hi' }), { ...deps, fetchImpl: githubFetch(repo, scriptedModel([{ text: 'Hi.' }]).handler) }));
  const appSession = app.find((e) => e.type === 'state').state.sessionId;
  const res = await agent(request({ ...base, message: 'x', sessionId: appSession, ci: { source: 'issue', number: 3 } }), deps);
  assertEquals(res.status, 400);
});
