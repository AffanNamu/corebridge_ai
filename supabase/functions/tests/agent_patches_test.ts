// ARO Code precise edits in the agent (docs/ARO_CODE_PATCHES.md, phase P1): patches, stale-file protection with
// three-way merges, show and discard changes, selective commits, undoing a commit, the rewrite guard, the scope check,
// and line endings, against the fake GitHub.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { ToolRunner, type ToolEvent } from '../aro-agent/tools.ts';
import { createState, type PushMode } from '../aro-agent/state.ts';
import { GitHubSource } from '../_shared/integrations/source/github.ts';
import { applyPatch } from '../_shared/patch.ts';
import { type FakeRepo, fakeRepo, githubFetch } from './agent_harness.ts';
import { filesAt } from '../_shared/fake_github.ts';

const lines = (n: number, tag = 'line') => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}\n`).join('');

function setup(files: Record<string, string>, pushMode: PushMode = 'direct') {
  const repo = fakeRepo(files);
  const state = createState('acme', 'app', 'main', pushMode, 'task');
  const events: ToolEvent[] = [];
  const source = GitHubSource.fromToken('t', 'acme', 'app', githubFetch(repo, () => ({})));
  // A new runner is a new request (the app sends the state back each time).
  let runner = new ToolRunner(source, state, (e) => events.push(e));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await runner.run({ id: crypto.randomUUID(), name, args });
    return { text: r.content, error: r.isError === true };
  };
  const nextRequest = () => {
    runner = new ToolRunner(source, state, (e) => events.push(e));
  };
  return { repo, state, call, events, nextRequest, branch: () => state.workBranch };
}

/** Someone else pushes a commit to `branch`. */
function push(repo: FakeRepo, branch: string, changes: Record<string, string | null>) {
  const head = repo.branches[branch];
  const tree = { ...repo.commits[head].tree };
  for (const [p, t] of Object.entries(changes)) t === null ? delete tree[p] : (tree[p] = t);
  const sha = `o${++repo.seq}`;
  repo.commits[sha] = { tree, parents: [head], message: 'someone else' };
  repo.branches[branch] = sha;
}

const at = (repo: FakeRepo, branch: string) => filesAt(repo, branch);

Deno.test('apply_patch: several hunks and several files, committed exactly', async () => {
  const t = setup({ 'src/a.ts': lines(50), 'src/b.ts': 'export const b = 1;\n', 'README.md': 'Hello\n' });
  const patch = [
    '--- a/src/a.ts', '+++ b/src/a.ts',
    '@@ -2,3 +2,3 @@', ' line 2', '-line 3', '+line three', ' line 4',
    '@@ -40,3 +40,4 @@', ' line 40', ' line 41', '+inserted', ' line 42',
    '--- a/src/b.ts', '+++ b/src/b.ts', '@@ -1 +1 @@', '-export const b = 1;', '+export const b = 2;',
    '--- /dev/null', '+++ b/src/c.ts', '@@ -0,0 +1,2 @@', '+// new', '+export const c = 3;',
  ].join('\n');
  const r = await t.call('apply_patch', { patch });
  assert(!r.error, r.text);
  assertStringIncludes(r.text, 'Patched 3 file(s) (+5 −2 lines, staged)');
  const c = await t.call('commit_and_push', { message: 'Patch' });
  assert(!c.error, c.text);
  assertStringIncludes(c.text, '3 file(s), +5 −2 lines');
  const files = at(t.repo, 'main');
  assertEquals(files['src/a.ts'], lines(50).replace('line 3\n', 'line three\n').replace('line 41\n', 'line 41\ninserted\n'));
  assertEquals(files['src/b.ts'], 'export const b = 2;\n');
  assertEquals(files['src/c.ts'], '// new\nexport const c = 3;\n');
  assertEquals(files['README.md'], 'Hello\n');
});

Deno.test('apply_patch: a patch that no longer matches stages nothing and shows the current lines', async () => {
  const t = setup({ 'a.py': 'def f():\n    return 1\n', 'b.py': 'x = 1\n' });
  const patch = '--- a/b.py\n+++ b/b.py\n@@ -1 +1 @@\n-x = 1\n+x = 2\n--- a/a.py\n+++ b/a.py\n@@ -1,2 +1,2 @@\n def f():\n-    return 0\n+    return 2\n';
  const r = await t.call('apply_patch', { patch });
  assert(r.error);
  assertStringIncludes(r.text, 'nothing changed');
  assertStringIncludes(r.text, '"    return 1"');
  assertEquals(t.state.pending, {});
});

Deno.test('apply_patch: a Python file keeps its indentation and unrelated lines', async () => {
  const py = 'class A:\n    def f(self):\n        if True:\n            return 1\n\n    def g(self):\n        return 2\n';
  const t = setup({ 'm.py': py });
  const patch = '--- a/m.py\n+++ b/m.py\n@@ -2,4 +2,5 @@\n     def f(self):\n         if True:\n-            return 1\n+            value = 1\n+            return value\n \n';
  const r = await t.call('apply_patch', { patch });
  assert(!r.error, r.text);
  assertEquals(t.state.pending['m.py'], py.replace('            return 1\n', '            value = 1\n            return value\n'));
});

Deno.test('stale file: a change pushed to other lines meanwhile is merged, not overwritten', async () => {
  const t = setup({ 'app.ts': lines(40) });
  await t.call('read_file', { path: 'app.ts' });
  assert(!(await t.call('edit_file', { path: 'app.ts', old_text: 'line 5\n', new_text: 'line five\n' })).error);
  push(t.repo, 'main', { 'app.ts': lines(40).replace('line 35\n', 'line thirty-five\n') });
  t.nextRequest();
  const c = await t.call('commit_and_push', { message: 'Rename line 5' });
  assert(!c.error, c.text);
  assertStringIncludes(c.text, 'Merged with changes pushed to the branch');
  assertEquals(at(t.repo, 'main')['app.ts'], lines(40).replace('line 5\n', 'line five\n').replace('line 35\n', 'line thirty-five\n'));
});

Deno.test('stale file: overlapping changes are refused, nothing is committed or lost', async () => {
  const t = setup({ 'app.ts': lines(20) });
  await t.call('edit_file', { path: 'app.ts', old_text: 'line 5\n', new_text: 'ours\n' });
  push(t.repo, 'main', { 'app.ts': lines(20).replace('line 5\n', 'theirs\n') });
  const head = t.repo.branches.main;
  const c = await t.call('commit_and_push', { message: 'x' });
  assert(c.error);
  assertStringIncludes(c.text, 'nothing was committed or lost');
  assertStringIncludes(c.text, '+theirs');
  assertEquals(t.repo.branches.main, head);
  assertEquals(at(t.repo, 'main')['app.ts'], lines(20).replace('line 5\n', 'theirs\n'));
  assertEquals(t.state.pending['app.ts'], lines(20).replace('line 5\n', 'ours\n'));
  // Redo on top of the new version, as the message says.
  assert(!(await t.call('discard_changes', { path: 'app.ts' })).error);
  t.nextRequest();
  await t.call('read_file', { path: 'app.ts' });
  await t.call('edit_file', { path: 'app.ts', old_text: 'theirs\n', new_text: 'theirs and ours\n' });
  const again = await t.call('commit_and_push', { message: 'x' });
  assert(!again.error, again.text);
  assertEquals(at(t.repo, 'main')['app.ts'], lines(20).replace('line 5\n', 'theirs and ours\n'));
});

Deno.test('stale file: deleted or created by someone else meanwhile is refused', async () => {
  const t = setup({ 'a.txt': 'a\n', 'keep.txt': 'k\n' });
  await t.call('edit_file', { path: 'a.txt', old_text: 'a\n', new_text: 'A\n' });
  await t.call('write_file', { path: 'new.txt', content: 'mine\n' });
  push(t.repo, 'main', { 'a.txt': null, 'new.txt': 'theirs\n' });
  const c = await t.call('commit_and_push', { message: 'x' });
  assert(c.error);
  assertStringIncludes(c.text, 'a.txt: it was deleted on the branch');
  assertStringIncludes(c.text, 'new.txt: someone else created it');
});

Deno.test('stale file: other files pushed meanwhile are kept, and the same change already made is left out', async () => {
  const t = setup({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' });
  await t.call('edit_file', { path: 'a.txt', old_text: 'a\n', new_text: 'A\n' });
  await t.call('edit_file', { path: 'b.txt', old_text: 'b\n', new_text: 'B\n' });
  push(t.repo, 'main', { 'c.txt': 'C\n', 'b.txt': 'B\n' });
  const c = await t.call('commit_and_push', { message: 'x' });
  assert(!c.error, c.text);
  assertStringIncludes(c.text, 'Already on the branch (left out): b.txt');
  assertEquals(at(t.repo, 'main'), { 'a.txt': 'A\n', 'b.txt': 'B\n', 'c.txt': 'C\n' });
  assertEquals(t.state.pending, {});
});

Deno.test('stale file: on a work branch, a change pushed to the base before the branch exists is merged', async () => {
  const t = setup({ 'a.txt': lines(30) }, 'branch');
  await t.call('edit_file', { path: 'a.txt', old_text: 'line 2\n', new_text: 'two\n' });
  push(t.repo, 'main', { 'a.txt': lines(30).replace('line 29\n', 'twenty-nine\n') });
  const c = await t.call('commit_and_push', { message: 'x' });
  assert(!c.error, c.text);
  assertEquals(at(t.repo, t.branch())['a.txt'], lines(30).replace('line 2\n', 'two\n').replace('line 29\n', 'twenty-nine\n'));
});

Deno.test('the host refuses a commit when the branch moved after the check (no overwrite)', async () => {
  const repo = fakeRepo({ 'a.txt': 'a\n' });
  const source = GitHubSource.fromToken('t', 'acme', 'app', githubFetch(repo, () => ({})));
  const head = repo.branches.main;
  push(repo, 'main', { 'a.txt': 'moved\n' });
  let err: unknown;
  try {
    await source.commit('main', 'x', { 'a.txt': 'mine\n' }, {}, { expectedHead: head });
  } catch (e) {
    err = e;
  }
  assert(err instanceof Error && /moved/.test(err.message));
  assertEquals(at(repo, 'main')['a.txt'], 'moved\n');
});

Deno.test('show_changes: numbered hunks, counts, and a diff that reproduces the staged text', async () => {
  const base = lines(60);
  const t = setup({ 'a.txt': base, 'b.txt': 'b\n' });
  await t.call('edit_file', { path: 'a.txt', old_text: 'line 3\n', new_text: 'three\n' });
  await t.call('edit_file', { path: 'a.txt', old_text: 'line 50\n', new_text: 'fifty\nfifty-one\n' });
  await t.call('delete_file', { path: 'b.txt' });
  await t.call('write_file', { path: 'n.txt', content: 'new\n' });
  const r = await t.call('show_changes');
  assert(!r.error, r.text);
  assertStringIncludes(r.text, '3 staged file(s), +4 −3 lines');
  assertStringIncludes(r.text, 'a.txt (modified, +3 −2, 2 hunks)');
  assertStringIncludes(r.text, 'b.txt (deleted, +0 −1, 1 hunk)');
  assertStringIncludes(r.text, 'n.txt (new, +1 −0, 1 hunk)');
  assertStringIncludes(r.text, '@@ -1,6 +1,6 @@ hunk 1');
  // The diff it shows is exact: applied to the originals it gives the staged files.
  const diff = r.text.slice(r.text.indexOf('diff --git'));
  const out = await applyPatch(diff, (p) => Promise.resolve(({ 'a.txt': base, 'b.txt': 'b\n' } as Record<string, string>)[p] ?? null));
  assertEquals(out.changes, t.state.pending);
});

Deno.test('discard_changes: one hunk, one file, everything; selective commit leaves the rest staged', async () => {
  const base = lines(60);
  const t = setup({ 'a.txt': base, 'b.txt': 'b\n', 'c.txt': 'c\n' });
  await t.call('edit_file', { path: 'a.txt', old_text: 'line 3\n', new_text: 'three\n' });
  await t.call('edit_file', { path: 'a.txt', old_text: 'line 50\n', new_text: 'fifty\n' });
  await t.call('edit_file', { path: 'b.txt', old_text: 'b\n', new_text: 'B\n' });
  await t.call('edit_file', { path: 'c.txt', old_text: 'c\n', new_text: 'C\n' });

  const h = await t.call('discard_changes', { path: 'a.txt', hunk: 2 });
  assertStringIncludes(h.text, 'Put back hunk 2 of a.txt. 1 hunk(s) are still staged');
  assertEquals(t.state.pending['a.txt'], base.replace('line 3\n', 'three\n'));
  assertStringIncludes((await t.call('discard_changes', { path: 'c.txt' })).text, 'Discarded the staged changes to c.txt');

  const c = await t.call('commit_and_push', { message: 'Only a', paths: ['a.txt'] });
  assert(!c.error, c.text);
  assertStringIncludes(c.text, 'Still staged, not in this commit: b.txt');
  assertEquals(at(t.repo, 'main'), { 'a.txt': base.replace('line 3\n', 'three\n'), 'b.txt': 'b\n', 'c.txt': 'c\n' });
  assertEquals(Object.keys(t.state.pending), ['b.txt']);
  assertStringIncludes((await t.call('commit_and_push', { message: 'x', paths: ['zzz.txt'] })).text, 'zzz.txt has no staged changes');

  assertStringIncludes((await t.call('discard_changes')).text, 'Discarded all staged changes (1 file(s))');
  assertEquals(t.state.pending, {});
});

Deno.test('an edit that puts a file back exactly as it was stages nothing', async () => {
  const t = setup({ 'a.txt': 'one\ntwo\n' });
  await t.call('edit_file', { path: 'a.txt', old_text: 'two', new_text: '2' });
  const r = await t.call('edit_file', { path: 'a.txt', old_text: '2', new_text: 'two' });
  assertStringIncludes(r.text, 'nothing is staged');
  assertEquals(t.state.pending, {});
});

Deno.test('revert_commit: undoes ARO\'s own commit as a new commit, keeping later changes by others', async () => {
  const t = setup({ 'a.txt': lines(30), 'b.txt': 'b\n' });
  await t.call('edit_file', { path: 'a.txt', old_text: 'line 4\n', new_text: 'four\n' });
  await t.call('write_file', { path: 'n.txt', content: 'new\n' });
  const first = await t.call('commit_and_push', { message: 'Change a, add n' });
  assert(!first.error, first.text);
  const sha = t.state.commits[0].sha;
  push(t.repo, 'main', { 'a.txt': lines(30).replace('line 4\n', 'four\n').replace('line 25\n', 'twenty-five\n') });
  t.nextRequest();
  const r = await t.call('revert_commit', { sha });
  assert(!r.error, r.text);
  assertStringIncludes(r.text, 'Staged the undo of commit');
  const c = await t.call('commit_and_push', { message: 'Revert' });
  assert(!c.error, c.text);
  assertEquals(at(t.repo, 'main'), { 'a.txt': lines(30).replace('line 25\n', 'twenty-five\n'), 'b.txt': 'b\n' });
  assertEquals(t.state.commits.length, 2);
  assertStringIncludes((await t.call('revert_commit', { sha: 'abcdef1' })).text, 'only undoes commits it made in this session');
});

Deno.test('write_file: replacing a large existing file needs rewrite: true; new and small files are fine', async () => {
  const t = setup({ 'big.ts': lines(250), 'small.ts': 'a\n' });
  const r = await t.call('write_file', { path: 'big.ts', content: 'tiny\n' });
  assert(r.error);
  assertStringIncludes(r.text, 'already exists (250 lines)');
  assertEquals(t.state.pending, {});
  const ok = await t.call('write_file', { path: 'big.ts', content: 'tiny\n', rewrite: true, reason: 'generated file' });
  assert(!ok.error, ok.text);
  assertStringIncludes(ok.text, 'rewrite: generated file');
  assert(!(await t.call('write_file', { path: 'small.ts', content: 'b\n' })).error);
  assert(!(await t.call('write_file', { path: 'new.ts', content: 'n\n' })).error);
});

Deno.test('apply_patch: a "targeted" patch that rewrites most of a large file is refused unless rewrite: true', async () => {
  const t = setup({ 'big.ts': lines(250) });
  const body = lines(150).split('\n').slice(0, 150);
  const patch = ['--- a/big.ts', '+++ b/big.ts', '@@ -1,150 +1,150 @@', ...body.map((l) => `-${l}`), ...body.map((l) => `+${l.replace('line', 'LINE')}`)].join('\n');
  const r = await t.call('apply_patch', { patch });
  assert(r.error);
  assertStringIncludes(r.text, '60% of big.ts');
  assertEquals(t.state.pending, {});
  assert(!(await t.call('apply_patch', { patch, rewrite: true, reason: 'rename everywhere' })).error);
});

Deno.test('CRLF line endings and a byte-order mark survive edit_file and the commit', async () => {
  const raw = '\uFEFFone\r\ntwo\r\nthree\r\n';
  const t = setup({ 'w.cs': raw });
  const read = await t.call('read_file', { path: 'w.cs' });
  assertStringIncludes(read.text, 'CRLF line endings (kept automatically)');
  const e = await t.call('edit_file', { path: 'w.cs', old_text: 'one\ntwo\n', new_text: 'one\n2\n' });
  assert(!e.error, e.text);
  await t.call('commit_and_push', { message: 'x' });
  assertEquals(at(t.repo, 'main')['w.cs'], '\uFEFFone\r\n2\r\nthree\r\n');
});

Deno.test('ambiguous and binary edits are refused clearly', async () => {
  const t = setup({ 'a.txt': 'x\ny\nx\n', 'bin.dat': 'ab\u0000cd' });
  assertStringIncludes((await t.call('edit_file', { path: 'a.txt', old_text: 'x', new_text: 'z' })).text, 'appears 2 times');
  assertStringIncludes((await t.call('edit_file', { path: 'bin.dat', old_text: 'ab', new_text: 'z' })).text, 'binary');
});
