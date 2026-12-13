// A brand-new GitHub repository has no commits, and GitHub refuses branches, trees and commits until it has one.
// ARO Code adds a one-line README to the default branch first, then builds on a branch as usual.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../aro-agent/handler.ts';
import { emptyRepo, filesAt } from '../_shared/fake_github.ts';
import { base, events, fakeRepo, githubFetch, PLAN, request, scriptedModel, verify } from './agent_harness.ts';

Deno.test('ARO Code builds in an empty repository: a first commit on main, then its work on a branch', async () => {
  const repo = emptyRepo();
  const model = scriptedModel([
    { calls: [{ name: 'list_files', args: {} }] },
    {
      text: 'Empty project, starting from scratch.',
      calls: [PLAN, { name: 'write_file', args: { path: 'index.html', content: '<!doctype html>\n<title>Hello</title>\n<h1>Hello</h1>\n' } }],
    },
    { calls: [{ name: 'commit_and_push', args: { message: 'Add a hello page' } }] },
    { text: 'Built the hello page.' },
  ]);
  const out = await events(await handleRequest(request({ ...base, message: 'Build a hello page' }), { verify, fetchImpl: githubFetch(repo, model.handler) }));

  const notice = out.find((e) => e.type === 'status' && String(e.text).includes('was empty'));
  assert(notice, 'the user is told about the first commit');
  assertEquals(filesAt(repo, 'main'), { 'README.md': '# app\n' });
  const commit = out.find((e) => e.type === 'commit');
  assert(commit, JSON.stringify(out.filter((e) => e.type === 'error' || e.type === 'tool_result')));
  assertStringIncludes(filesAt(repo, commit.branch)['index.html'], '<h1>Hello</h1>');
  assertEquals(filesAt(repo, commit.branch)['README.md'], '# app\n');
  assertEquals(out.at(-1), { type: 'done', status: 'completed' });
  // An empty repository is a new project: README.md and PLAN.md come first.
  assertStringIncludes(model.seen[0].messages[0].content, 'NEW PROJECT');
});

Deno.test('a repository the app just created is a new project; an ordinary task is not', async () => {
  const fresh = fakeRepo({ 'README.md': '# shop\n' });
  const model = scriptedModel([{ text: 'Planning.' }]);
  await events(await handleRequest(request({ ...base, message: 'Build an online shop', newProject: true }), { verify, fetchImpl: githubFetch(fresh, model.handler) }));
  assertStringIncludes(model.seen[0].messages[0].content, 'PLAN.md');

  const other = scriptedModel([{ text: 'Done.' }]);
  await events(await handleRequest(request({ ...base, message: 'Fix the footer' }), { verify, fetchImpl: githubFetch(fakeRepo({ 'a.txt': 'x' }), other.handler) }));
  assert(!String(other.seen[0].messages[0].content).includes('NEW PROJECT'));
});

Deno.test('a repository that already has commits is left alone', async () => {
  const repo = emptyRepo();
  repo.branches.main = 'c0';
  repo.commits.c0 = { tree: { 'a.txt': 'x\n' }, parents: [], message: 'init' };
  const model = scriptedModel([{ text: 'Nothing to do.' }]);
  const out = await events(await handleRequest(request({ ...base, message: 'hi' }), { verify, fetchImpl: githubFetch(repo, model.handler) }));
  assert(!out.some((e) => e.type === 'status' && String(e.text).includes('was empty')));
  assertEquals(Object.keys(repo.commits), ['c0']);
});
