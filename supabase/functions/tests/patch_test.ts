// Precise edits (docs/ARO_CODE_PATCHES.md, phase P1): the patch engine, Git-style diffs, hunk undo, three-way merges
// and line endings. Every fixture that Git can handle is also run through real `git apply` and `git diff`, so ARO's
// behaviour matches Git's.

import { assert, assertEquals, assertRejects, assertStringIncludes, assertThrows } from 'jsr:@std/assert@1';
import {
  applyPatch, fromLogical, gitDiff, lineCounts, merge3, parsePatch, PatchError, revertHunk, scopeProblem, textFormat, toLogical,
} from '../_shared/patch.ts';

const dec = new TextDecoder();

async function run(cwd: string, args: string[], stdin?: string): Promise<{ code: number; out: string; err: string }> {
  const cmd = new Deno.Command('git', {
    args: ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    cwd, stdin: stdin === undefined ? 'null' : 'piped', stdout: 'piped', stderr: 'piped',
    env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  const child = cmd.spawn();
  if (stdin !== undefined) {
    const w = child.stdin.getWriter();
    await w.write(new TextEncoder().encode(stdin));
    await w.close();
  }
  const out = await child.output();
  return { code: out.code, out: dec.decode(out.stdout), err: dec.decode(out.stderr) };
}

const HAS_GIT = await (async () => {
  try {
    return (await new Deno.Command('git', { args: ['--version'], stdout: 'null', stderr: 'null' }).output()).code === 0;
  } catch {
    return false;
  }
})();

type Files = Record<string, string>;

async function repoWith(files: Files): Promise<string> {
  const dir = await Deno.makeTempDir({ prefix: 'aro-patch-' });
  await run(dir, ['init', '-q']);
  await writeFiles(dir, files);
  await run(dir, ['add', '-A']);
  await run(dir, ['commit', '-q', '--allow-empty', '-m', 'base']);
  return dir;
}

async function writeFiles(dir: string, files: Record<string, string | null>) {
  for (const [path, text] of Object.entries(files)) {
    const full = `${dir}/${path}`;
    if (text === null) {
      await Deno.remove(full).catch(() => {});
      continue;
    }
    await Deno.mkdir(full.slice(0, full.lastIndexOf('/')), { recursive: true });
    await Deno.writeFile(full, new TextEncoder().encode(text));
  }
}

async function readAll(dir: string, paths: string[]): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  for (const p of paths) {
    try {
      out[p] = dec.decode(await Deno.readFile(`${dir}/${p}`));
    } catch {
      out[p] = null;
    }
  }
  return out;
}

/** Real `git diff` between two versions of a set of files. */
async function realGitDiff(before: Files, after: Record<string, string | null>): Promise<string> {
  const dir = await repoWith(before);
  await writeFiles(dir, after);
  await run(dir, ['add', '-N', '--ignore-removal', '.']);
  const { out } = await run(dir, ['diff', '--no-color', '--no-ext-diff', '--no-renames']);
  await Deno.remove(dir, { recursive: true });
  return out;
}

/** Real `git apply` of a patch to a set of files: the result, or null when Git refuses. */
async function realGitApply(before: Files, patch: string, paths: string[]): Promise<Record<string, string | null> | null> {
  const dir = await repoWith(before);
  const { code } = await run(dir, ['apply', '--whitespace=nowarn', '-'], patch.endsWith('\n') ? patch : patch + '\n');
  const out = code === 0 ? await readAll(dir, paths) : null;
  await Deno.remove(dir, { recursive: true });
  return out;
}

const reader = (files: Record<string, string | null>) => (path: string) => Promise.resolve(path in files ? files[path] : null);

const lines = (n: number, tag = 'line') => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}\n`).join('');

// Fixtures: before and after for a set of files.
const FIXTURES: { name: string; before: Files; after: Record<string, string | null> }[] = [
  {
    name: 'several hunks in one file',
    before: { 'src/a.ts': lines(200) },
    after: { 'src/a.ts': lines(200).replace('line 10\n', 'line ten\n').replace('line 100\n', 'line 100\nnew after 100\n').replace('line 190\n', '') },
  },
  {
    name: 'several files, one created, one deleted',
    before: { 'a.txt': 'one\ntwo\nthree\n', 'b.txt': 'gone\nsoon\n', 'c/d.txt': 'x\ny\nz\n' },
    after: { 'a.txt': 'one\n2\nthree\n', 'b.txt': null, 'c/d.txt': 'x\ny\nz\nw\n', 'new/file.md': '# Title\n\nBody\n' },
  },
  {
    name: 'adding and removing the last newline',
    before: { 'a.txt': 'alpha\nbeta', 'b.txt': 'alpha\nbeta\n', 'c.txt': 'one\ntwo' },
    after: { 'a.txt': 'alpha\nbeta\n', 'b.txt': 'alpha\nbeta', 'c.txt': 'one\nTWO' },
  },
  {
    name: 'repeated blocks (the line number decides)',
    before: { 'r.py': 'def f():\n    return 1\n\n'.repeat(6) },
    after: { 'r.py': 'def f():\n    return 1\n\n'.repeat(3) + 'def f():\n    return 2\n\n' + 'def f():\n    return 1\n\n'.repeat(2) },
  },
  {
    name: 'changes at the very start and end, blank context lines',
    before: { 'm.md': 'first\n\n\nmiddle\n\n\nlast\n' },
    after: { 'm.md': 'zero\nfirst\n\n\nmiddle\n\n\nlast\nafter\n' },
  },
  {
    name: 'an empty file gets content',
    before: { 'e.txt': '' },
    after: { 'e.txt': 'now\nfilled\n' },
  },
];

for (const fx of FIXTURES) {
  Deno.test({
    name: `patch: real git diff applies the same with ARO (${fx.name})`,
    ignore: !HAS_GIT,
    fn: async () => {
      const patch = await realGitDiff(fx.before, fx.after);
      const result = await applyPatch(patch, reader(fx.before));
      for (const [path, text] of Object.entries(fx.after)) {
        if ((fx.before[path] ?? null) === text) continue;
        assertEquals(result.changes[path], text, path);
      }
    },
  });
  Deno.test({
    name: `patch: ARO's diff applies with real git apply (${fx.name})`,
    ignore: !HAS_GIT,
    fn: async () => {
      const paths = [...new Set([...Object.keys(fx.before), ...Object.keys(fx.after)])];
      const patch = paths
        .map((p) => gitDiff(p, fx.before[p] ?? null, p in fx.after ? fx.after[p] : fx.before[p] ?? null).text)
        .filter(Boolean).join('\n') + '\n';
      const applied = await realGitApply(fx.before, patch, paths);
      assert(applied, `git apply refused ARO's diff:\n${patch}`);
      for (const p of paths) assertEquals(applied[p], p in fx.after ? fx.after[p] : fx.before[p], p);
      // And ARO applies its own diff to the same result.
      const ours = await applyPatch(patch, reader(fx.before));
      for (const p of paths) {
        const want = p in fx.after ? fx.after[p] : fx.before[p];
        if ((fx.before[p] ?? null) !== want) assertEquals(ours.changes[p], want, p);
      }
    },
  });
}

// Patches both Git and ARO must refuse.
const REFUSED: { name: string; before: Files; patch: string }[] = [
  {
    name: 'context that no longer matches (conflict)',
    before: { 'a.txt': 'one\ntwo\nTHREE\nfour\n' },
    patch: '--- a/a.txt\n+++ b/a.txt\n@@ -1,4 +1,4 @@\n one\n two\n-three\n+3\n four\n',
  },
  {
    name: 'removing a line that is not there',
    before: { 'a.txt': 'one\ntwo\n' },
    patch: '--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,1 @@\n one\n-zwei\n',
  },
  {
    name: 'creating a file that exists',
    before: { 'a.txt': 'here\n' },
    patch: 'diff --git a/a.txt b/a.txt\nnew file mode 100644\n--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1 @@\n+again\n',
  },
  {
    name: 'patching a file that does not exist',
    before: { 'a.txt': 'here\n' },
    patch: '--- a/missing.txt\n+++ b/missing.txt\n@@ -1 +1 @@\n-x\n+y\n',
  },
];

for (const fx of REFUSED) {
  Deno.test(`patch: refused like git apply (${fx.name})`, async () => {
    await assertRejects(() => applyPatch(fx.patch, reader(fx.before)), PatchError);
    if (HAS_GIT) assertEquals(await realGitApply(fx.before, fx.patch, Object.keys(fx.before)), null, 'git apply should refuse it too');
  });
}

Deno.test('patch: all or nothing — one bad file leaves every file unchanged, and every problem is reported', async () => {
  const before = { 'a.txt': 'one\ntwo\n', 'b.txt': 'x\ny\n' };
  const patch = '--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+2\n--- a/b.txt\n+++ b/b.txt\n@@ -1,2 +1,2 @@\n x\n-WRONG\n+z\n';
  const err = await assertRejects(() => applyPatch(patch, reader(before)), PatchError);
  assertStringIncludes(err.message, 'nothing changed');
  assertStringIncludes(err.message, 'b.txt');
  assertStringIncludes(err.message, 'Line 2 is:');
});

Deno.test('patch: context that matches in several places and not at the named line is refused as ambiguous', async () => {
  const before = { 'r.txt': 'a\nb\nc\n'.repeat(3) };
  const patch = '--- a/r.txt\n+++ b/r.txt\n@@ -40,3 +40,3 @@\n a\n-b\n+B\n c\n';
  const err = await assertRejects(() => applyPatch(patch, reader(before)), PatchError);
  assertStringIncludes(err.message, 'matches 3 places');
  // With the right line number it applies there, as git does.
  const ok = await applyPatch(patch.replace(/@@ -40,3 \+40,3 @@/, '@@ -4,3 +4,3 @@'), reader(before));
  assertEquals(ok.changes['r.txt'], 'a\nb\nc\na\nB\nc\na\nb\nc\n');
});

Deno.test('patch: a hunk whose line moved is found by its context; wrong @@ counts are corrected', async () => {
  const before = { 'a.txt': lines(30) };
  const patch = '--- a/a.txt\n+++ b/a.txt\n@@ -3,9 +3,1 @@\n line 20\n-line 21\n+line twenty-one\n line 22\n';
  const out = await applyPatch(patch, reader(before));
  assertEquals(out.changes['a.txt'], lines(30).replace('line 21\n', 'line twenty-one\n'));
  assertStringIncludes(out.notes.join(' '), "didn't match");
  assertEquals(out.files, [{ path: 'a.txt', status: 'modified', added: 1, removed: 1 }]);
});

Deno.test('patch: unrelated lines are kept byte for byte (tabs, trailing spaces, unicode)', async () => {
  const text = 'keep\tthis  \nchange me\nnaïve — 日本語 ✓\n\ttail\n';
  const patch = '--- a/u.txt\n+++ b/u.txt\n@@ -1,4 +1,4 @@\n keep\tthis  \n-change me\n+changed\n naïve — 日本語 ✓\n \ttail\n';
  const out = await applyPatch(patch, reader({ 'u.txt': text }));
  assertEquals(out.changes['u.txt'], 'keep\tthis  \nchanged\nnaïve — 日本語 ✓\n\ttail\n');
});

Deno.test('patch: CRLF line endings and a byte-order mark are kept', async () => {
  const raw = '﻿one\r\ntwo\r\nthree\r\n';
  const patch = '--- a/w.txt\n+++ b/w.txt\n@@ -1,3 +1,4 @@\n one\n-two\n+2\n+2.5\n three\n';
  const out = await applyPatch(patch, reader({ 'w.txt': raw }));
  assertEquals(out.changes['w.txt'], '﻿one\r\n2\r\n2.5\r\nthree\r\n');
  assertEquals(textFormat(out.changes['w.txt']!), { bom: true, eol: 'crlf' });
});

Deno.test('patch: binary patches, renames and mode changes are refused with a reason', () => {
  assertThrows(() => parsePatch('diff --git a/i.png b/i.png\nBinary files a/i.png and b/i.png differ\n'), PatchError, 'Binary');
  assertThrows(() => parsePatch('diff --git a/a b/b\nsimilarity index 90%\nrename from a\nrename to b\n'), PatchError, 'Renames');
  assertThrows(() => parsePatch('diff --git a/a b/a\nold mode 100644\nnew mode 100755\n'), PatchError, 'mode');
  assertThrows(() => parsePatch('just some text'), PatchError, 'No file changes');
});

Deno.test('patch: paths are checked (no .git, no escaping the repository)', async () => {
  const safe = (p: string) => {
    if (p.startsWith('.git/') || p.split('/').includes('..')) throw new Error(`Invalid path: ${p}`);
    return p;
  };
  const patch = '--- /dev/null\n+++ b/.git/hooks/pre-commit\n@@ -0,0 +1 @@\n+echo hi\n';
  const err = await assertRejects(() => applyPatch(patch, reader({}), safe), PatchError);
  assertStringIncludes(err.message, 'Invalid path');
});

Deno.test('diff: hunks are numbered, and undoing one keeps the others', () => {
  const before = lines(60);
  const after = before.replace('line 5\n', 'line five\n').replace('line 50\n', 'line fifty\n');
  const d = gitDiff('a.txt', before, after);
  assertEquals(d.hunks, 2);
  assertEquals(revertHunk(before, after, 1), before.replace('line 50\n', 'line fifty\n'));
  assertEquals(revertHunk(before, after, 2), before.replace('line 5\n', 'line five\n'));
  assertThrows(() => revertHunk(before, after, 3), PatchError, 'no hunk 3');
  // CRLF files stay CRLF when a hunk is undone.
  const crlf = (s: string) => s.replace(/\n/g, '\r\n');
  assertEquals(revertHunk(crlf(before), crlf(after), 1), crlf(before.replace('line 50\n', 'line fifty\n')));
});

Deno.test('diff: line counts and the scope check', () => {
  assertEquals(lineCounts('a\nb\n', 'a\nc\nd\n'), { added: 2, removed: 1 });
  assertEquals(lineCounts(null, 'a\nb\n'), { added: 2, removed: 0 });
  const big = lines(300);
  assertEquals(scopeProblem('big.ts', big, big.replace('line 7\n', 'line seven\n')), null);
  const rewritten = lines(300, 'other');
  assertStringIncludes(scopeProblem('big.ts', big, rewritten)!, 'rewrite: true');
  // Small files and new files are not checked.
  assertEquals(scopeProblem('small.ts', lines(20), lines(20, 'x')), null);
  assertEquals(scopeProblem('new.ts', null, big), null);
});

Deno.test('merge3: changes to different lines are combined; overlapping ones conflict; identical ones merge', () => {
  const base = lines(40);
  const ours = base.replace('line 5\n', 'ours 5\n');
  const theirs = base.replace('line 30\n', 'theirs 30\n');
  const merged = merge3(base, ours, theirs);
  assert(merged.ok);
  assertEquals(merged.text, base.replace('line 5\n', 'ours 5\n').replace('line 30\n', 'theirs 30\n'));

  const clash = merge3(base, base.replace('line 5\n', 'ours 5\n'), base.replace('line 5\n', 'theirs 5\n'));
  assert(!clash.ok);
  assertEquals(clash.lines, [5]);

  // Neighbouring lines count as overlapping (as in git).
  assert(!merge3(base, base.replace('line 5\n', 'o\n'), base.replace('line 6\n', 't\n')).ok);
  // Both made the same change.
  const same = merge3(base, base.replace('line 9\n', 'x\n'), base.replace('line 9\n', 'x\n'));
  assert(same.ok && same.text === base.replace('line 9\n', 'x\n'));
  // Insertions in different places.
  const ins = merge3(base, base.replace('line 1\n', 'line 1\nnew a\n'), base.replace('line 40\n', 'line 40\nnew b\n'));
  assert(ins.ok && ins.text === base.replace('line 1\n', 'line 1\nnew a\n').replace('line 40\n', 'line 40\nnew b\n'));
});

Deno.test({
  name: 'merge3: agrees with git merge-file on combinable changes',
  ignore: !HAS_GIT,
  fn: async () => {
    const dir = await Deno.makeTempDir({ prefix: 'aro-merge-' });
    const base = lines(80);
    const cases = [
      [base.replace('line 3\n', 'A\n'), base.replace('line 70\n', 'B\n')],
      [base.replace('line 10\n', ''), base.replace('line 40\n', 'line 40\nextra\n')],
      [base + 'tail\n', base.replace('line 1\n', 'head\nline 1\n')],
    ];
    for (const [ours, theirs] of cases) {
      await writeFiles(dir, { base: base, ours, theirs });
      const res = await run(dir, ['merge-file', '-p', 'ours', 'base', 'theirs']);
      assertEquals(res.code, 0);
      const m = merge3(base, ours, theirs);
      assert(m.ok);
      assertEquals(m.text, res.out);
    }
    await Deno.remove(dir, { recursive: true });
  },
});

Deno.test('text formats: logical text round-trips; mixed files are left alone', () => {
  for (const raw of ['a\nb\n', 'a\r\nb\r\n', '﻿a\r\nb', 'single', '', 'a\r\nb\nc\r\n']) {
    const { text, format } = toLogical(raw);
    assertEquals(fromLogical(text, format), raw, JSON.stringify(raw));
  }
  assertEquals(textFormat('a\r\nb\n').eol, 'mixed');
  // New lines typed with \n go into a CRLF file as \r\n.
  assertEquals(fromLogical('a\nb\n', { bom: false, eol: 'crlf' }), 'a\r\nb\r\n');
});
