// Opening a repository by name from a chat (_shared/repo_open.ts).

import { assertEquals } from 'jsr:@std/assert@1';
import { asksToOpen, findRepo, namePattern, type OpenableRepo, openRepoEvent, repoToOpen, taskAfter } from '../_shared/repo_open.ts';

const repo = (full: string, provider = 'github'): OpenableRepo => {
  const [owner, name] = [full.slice(0, full.lastIndexOf('/')), full.slice(full.lastIndexOf('/') + 1)];
  return { provider, host: provider === 'github' ? 'github.com' : 'gitlab.com', owner, name, connectionId: crypto.randomUUID(), defaultBranch: 'main', private: true, canPush: true, description: null };
};
const REPOS = [
  repo('AffanNamu/corebridge_ai'), repo('AffanNamu/bakery-site'), repo('AffanNamu/bakery-site-v2'), repo('AffanNamu/SnakeRescue'),
  repo('acme/shop'), repo('AffanNamu/shop'), repo('team/sub/payments', 'gitlab'),
];
const opened = (text: string) => {
  const a = findRepo(text, REPOS);
  return a?.kind === 'open' ? `${a.repo.owner}/${a.repo.name} | ${a.task}` : a?.kind === 'choose' ? `choose ${a.repos.map((r) => `${r.owner}/${r.name}`).join(',')} | ${a.task}` : null;
};

Deno.test('a repository name however it is written', () => {
  const re = new RegExp(`^${namePattern('corebridge_ai')}$`, 'iu');
  for (const t of ['corebridge_ai', 'corebridge ai', 'CoreBridge-AI', 'corebridgeai', 'corebridge.ai']) assertEquals(re.test(t), true, t);
  const camel = new RegExp(`^${namePattern('SnakeRescue')}$`, 'iu');
  for (const t of ['snake rescue', 'SnakeRescue', 'snake-rescue']) assertEquals(camel.test(t), true, t);
});

Deno.test('open, switch to, work on: the repository and what to do there', () => {
  assertEquals(opened('open corebridge ai and fix the login screen'), 'AffanNamu/corebridge_ai | fix the login screen');
  assertEquals(opened('Please open my snake rescue repo'), 'AffanNamu/SnakeRescue | ');
  assertEquals(opened('switch to the bakery-site repository, then update the prices'), 'AffanNamu/bakery-site | update the prices');
  assertEquals(opened('now work on team/sub/payments: add refunds'), 'team/sub/payments | add refunds');
  assertEquals(opened('In the bakery site repo, change the footer'), 'AffanNamu/bakery-site | change the footer');
  assertEquals(opened('I want you to open corebridge_ai'), 'AffanNamu/corebridge_ai | ');
});

Deno.test('two alike repositories: the longer name when it was written, owner/name when the name is shared', () => {
  assertEquals(opened('open bakery site v2 and copy the header'), 'AffanNamu/bakery-site-v2 | copy the header');
  assertEquals(opened('open bakery-site and copy the header from v2'), 'AffanNamu/bakery-site | copy the header from v2');
  assertEquals(opened('open shop'), 'choose acme/shop,AffanNamu/shop | ');
  assertEquals(opened('open acme/shop and fix checkout'), 'acme/shop | fix checkout');
});

Deno.test('nothing opens without asking to open a repository of the user', () => {
  for (const t of ['in the morning, fix the shop page', 'fix src/main.dart', 'open the settings file', 'open a pull request', 'what does corebridge_ai do?', 'open notepad']) {
    assertEquals(opened(t), null, t);
  }
  assertEquals(asksToOpen('fix src/main.dart'), false, 'paths alone never list repositories');
  assertEquals(asksToOpen('switch to bakery'), true);
});

Deno.test('the task is the message without the opening part', () => {
  const t = 'can you open bakery-site and then add a contact page';
  const i = t.indexOf('bakery-site');
  assertEquals(taskAfter(t, i, i + 'bakery-site'.length), 'add a contact page');
});

Deno.test('in a repository chat: naming the same repository opens nothing; a choice that includes it means it', async () => {
  const list = () => Promise.resolve(REPOS);
  const here = { owner: 'AffanNamu', name: 'corebridge_ai' };
  assertEquals(await repoToOpen(null as never, () => undefined, 'u', 'open corebridge ai', here, fetch, list), null);
  assertEquals((await repoToOpen(null as never, () => undefined, 'u', 'open bakery-site', here, fetch, list))?.kind, 'open');
  assertEquals(await repoToOpen(null as never, () => undefined, 'u', 'open shop', { owner: 'acme', name: 'shop' }, fetch, list), null);
  let listed = 0;
  await repoToOpen(null as never, () => undefined, 'u', 'fix the tests', here, fetch, () => (listed++, list()));
  assertEquals(listed, 0, 'repositories are listed only when the message asks to open one');
  const ev = openRepoEvent({ kind: 'open', repo: REPOS[1]!, task: 'x' }, { owner: 'AffanNamu', name: 'corebridge_ai', pending: 2 });
  assertEquals(ev.text, 'Opening AffanNamu/bakery-site. Your 2 unsaved changes in AffanNamu/corebridge_ai stay in its chat.');
});

// ------------------------------------------------------------------ in the agents

import { handleRequest as agent } from '../aro-agent/handler.ts';
import { handleRequest as studio } from '../aro-studio/handler.ts';
import { base, events, fakeRepo, githubFetch, request, scriptedModel, verify } from './agent_harness.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const listRepos = () => Promise.resolve(REPOS);

Deno.test({ name: 'ARO Code: "open bakery-site and …" in another repository answers with that repository, before any model call', ...pg, fn: async () => {
  const db = await testDb();
  const model = scriptedModel([{ text: 'should not run' }]);
  const out = await events(await agent(request({ ...base, message: 'open bakery site and add a contact page' }), {
    verify, db, listRepos, fetchImpl: githubFetch(fakeRepo({ 'a.txt': 'x\n' }), model.handler),
  }));
  const ev = out.find((e) => e.type === 'open_repo');
  assertEquals([ev?.repo?.owner, ev?.repo?.name, ev?.task], ['AffanNamu', 'bakery-site', 'add a contact page']);
  assertEquals(model.seen.length, 0, 'no model call');
  assertEquals(out.at(-1)?.type, 'done');

  // While ARO waits for an answer, the message is the answer.
  const waiting = await events(await agent(request({ ...base, message: 'open bakery site', answer: { id: 'q1', choice: 'open bakery site' } }), {
    verify, db, listRepos, fetchImpl: githubFetch(fakeRepo({ 'a.txt': 'x\n' }), scriptedModel([{ text: 'ok' }]).handler),
  }));
  assertEquals(waiting.some((e) => e.type === 'open_repo'), false);
} });

Deno.test({ name: 'ARO Code: the first message in a repository opened from another chat brings the earlier conversation', ...pg, fn: async () => {
  const db = await testDb();
  const model = scriptedModel([{ text: 'Doing the same here.' }]);
  await events(await agent(request({
    ...base, message: 'do the same here', carried: 'User: rename Login to Sign in\nARO: Renamed it in 3 files.', carriedFrom: 'AffanNamu/bakery-site',
  }), { verify, db, listRepos, fetchImpl: githubFetch(fakeRepo({ 'a.txt': 'x\n' }), model.handler) }));
  const first = model.seen[0].messages.filter((m: any) => m.role === 'user').map((m: any) => String(m.content)).join('\n');
  assertEquals(first.includes('[Earlier in this conversation, in AffanNamu/bakery-site'), true, first);
  assertEquals(first.includes('rename Login to Sign in'), true);
  assertEquals(first.trimEnd().endsWith('do the same here'), true);
} });

Deno.test({ name: 'Workspace: "open corebridge ai and fix the login" opens the repository chat; choices when two share the name', ...pg, fn: async () => {
  const db = await testDb();
  const model = scriptedModel([{ text: 'should not run' }]);
  const call = (message: string) => studio(new Request('http://localhost/aro-studio', { method: 'POST', body: JSON.stringify({ ...base, message }) }), {
    verify: () => Promise.resolve({ uid: 'u1' } as any), db, listRepos, storage: null,
    fetchImpl: (async (_u: string, init: RequestInit) => Response.json(model.handler(JSON.parse(String(init.body))))) as typeof fetch,
  }).then(events);
  const one = (await call('open corebridge ai and fix the login')).find((e) => e.type === 'open_repo');
  assertEquals([one?.repo?.name, one?.task], ['corebridge_ai', 'fix the login']);
  const two = (await call('open shop')).find((e) => e.type === 'open_repo');
  assertEquals(two?.choices?.map((r: any) => `${r.owner}/${r.name}`), ['acme/shop', 'AffanNamu/shop']);
  assertEquals(model.seen.length, 0);
} });
