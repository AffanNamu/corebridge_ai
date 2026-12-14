// ARO Code P2 (docs/ARO_CODE_PATCHES.md): run_in_sandbox keep_changes / keep_paths. A formatter or a script run in the
// sandbox comes back as staged edits, all or nothing, with the same guards as the agent's own edits. The fake sandbox
// below does what infra/sandbox/handler.py does: copy the branch at the requested commit, apply the staged files, run
// the "command" (a function here), and return the text files it changed.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { keptBy, MAX_KEEP_UNNAMED, ToolRunner, type ToolEvent } from '../aro-agent/tools.ts';
import { createState, parseState } from '../aro-agent/state.ts';
import { changesRepo } from '../aro-agent/plan.ts';
import { GitHubSource } from '../_shared/integrations/source/github.ts';
import { type FakeRepo, fakeRepo, githubFetch } from './agent_harness.ts';
import { filesAt } from '../_shared/fake_github.ts';

type Files = Record<string, string>;
type Command = (files: Files) => void;

const lines = (n: number, tag = 'line') => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}\n`).join('');

/** A fake RunPod sandbox running `commands[input.command]` on the repository copy, like handler.py's keep_changes. */
function fakeSandbox(repo: FakeRepo, commands: Record<string, Command>, opts: { pollsUntilDone?: number; noKept?: boolean } = {}) {
  const jobs = new Map<string, { input: any; polls: number }>();
  const inputs: any[] = [];
  let n = 0;
  const run = (input: any) => {
    const ref = decodeURIComponent(String(input.repo_url).split('/tar.gz/')[1].split('?')[0]);
    const commit = repo.commits[repo.branches[ref] ?? ref];
    const files: Files = { ...commit.tree };
    for (const [p, t] of Object.entries(input.files ?? {})) t === null ? delete files[p] : (files[p] = t as string);
    const before = { ...files };
    commands[input.command](files);
    const out: any = { exit_code: 0, timed_out: false, output: 'done', duration_ms: 900, setup: '' };
    if (input.keep_changes !== undefined && !opts.noKept) {
      const patterns = input.keep_changes === true ? null : input.keep_changes as string[];
      const changes: Record<string, string | null> = {};
      const outside: string[] = [];
      for (const p of [...new Set([...Object.keys(before), ...Object.keys(files)])].sort()) {
        if (before[p] === files[p]) continue;
        if (patterns && !keptBy(p, patterns)) outside.push(p);
        else changes[p] = p in files ? files[p] : null;
      }
      out.kept = { changes, skipped: [], outside, outside_count: outside.length };
    }
    return out;
  };
  const handle = (url: string, init: RequestInit = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (url.endsWith('/run')) {
      const id = `job-${String(++n).padStart(4, '0')}`;
      jobs.set(id, { input: body.input, polls: 0 });
      inputs.push(body.input);
      return Response.json({ id, status: 'IN_QUEUE' });
    }
    const id = url.split('/status/')[1];
    const job = jobs.get(id)!;
    if (job.polls++ < (opts.pollsUntilDone ?? 0)) return Response.json({ id, status: 'IN_PROGRESS' });
    return Response.json({ id, status: 'COMPLETED', output: run(job.input) });
  };
  return { handle, inputs };
}

function setup(files: Files, commands: Record<string, Command>, opts: { pollsUntilDone?: number; noKept?: boolean; env?: Record<string, string> } = {}) {
  const repo = fakeRepo(files);
  const state = createState('acme', 'app', 'main', 'direct', 'task');
  const events: ToolEvent[] = [];
  const sandbox = fakeSandbox(repo, commands, opts);
  const gh = githubFetch(repo, () => ({}));
  const fetchImpl = (async (url: string, init?: RequestInit) =>
    url.startsWith('https://sandbox.example/') ? sandbox.handle(url, init) : gh(url, init)) as typeof fetch;
  const vars = opts.env ?? { SANDBOX_URL: 'https://sandbox.example/v2/sb1', ARO_MODEL_API_KEY: 'k' };
  let clock = 1_000_000;
  const sandboxSetup = {
    env: (name: string) => vars[name], fetchImpl, now: () => clock, sleep: async (ms: number) => void (clock += ms),
    // A slow job: the wait runs out after the first poll.
    deadline: () => clock + (opts.pollsUntilDone ? 15_500 : 120_000),
  };
  const source = GitHubSource.fromToken('t', 'acme', 'app', fetchImpl);
  let runner = new ToolRunner(source, state, (e) => events.push(e), undefined, sandboxSetup);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await runner.run({ id: crypto.randomUUID(), name, args });
    return { text: r.content, error: r.isError === true };
  };
  const nextRequest = () => {
    runner = new ToolRunner(source, state, (e) => events.push(e), undefined, sandboxSetup);
  };
  return { repo, state, call, nextRequest, inputs: sandbox.inputs };
}

/** "Formats" a file: one statement per line, spaces around "=". */
const format = (path: string): Command => (f) => {
  f[path] = f[path].replace(/\s*=\s*/g, ' = ').replace(/;\s*/g, ';\n');
};

Deno.test('keep_paths: a formatter run on the staged file is staged; other files it touched are reported, not staged', async () => {
  const t = setup({ 'src/a.ts': 'export const a=1;\n', 'src/b.ts': 'export const b=2;\n', 'README.md': 'hi\n' }, {
    'npx prettier --write src': (f) => (format('src/a.ts')(f), format('src/b.ts')(f)),
  });
  assert(!(await t.call('edit_file', { path: 'src/a.ts', old_text: 'a=1;', new_text: 'a=1;let x=2;' })).error);
  const r = await t.call('run_in_sandbox', { command: 'npx prettier --write src', keep_paths: ['src/a.ts'] });
  assert(!r.error, r.text);
  assertStringIncludes(r.text, 'Staged 1 file(s) changed by the command');
  assertStringIncludes(r.text, 'src/b.ts');
  assertStringIncludes(r.text, 'not named in keep_paths');
  assertEquals(t.state.pending, { 'src/a.ts': 'export const a = 1;\nlet x = 2;\n' });
  // The sandbox got the staged edit, at the commit the agent read, and the keep list.
  assertEquals(t.inputs[0].files, { 'src/a.ts': 'export const a=1;let x=2;\n' });
  assertEquals(t.inputs[0].keep_changes, ['src/a.ts']);
  assert(/\/tar\.gz\/c\d+\?/.test(t.inputs[0].repo_url), t.inputs[0].repo_url);
  const c = await t.call('commit_and_push', { message: 'Add x' });
  assert(!c.error, c.text);
  assertEquals(filesAt(t.repo, 'main'), { 'src/a.ts': 'export const a = 1;\nlet x = 2;\n', 'src/b.ts': 'export const b=2;\n', 'README.md': 'hi\n' });
});

Deno.test('keep_changes: a Python script edits, creates and deletes files that were never read; they commit as staged', async () => {
  const t = setup({ 'pkg/old_name.py': 'from pkg import util\nutil.run()\n', 'pkg/util.py': 'def run():\n    pass\n', 'gone.txt': 'x\n' }, {
    'python3 rename.py': (f) => {
      f['pkg/new_name.py'] = f['pkg/old_name.py'];
      delete f['pkg/old_name.py'];
      f['pkg/util.py'] = f['pkg/util.py'].replace('def run', 'def start');
      delete f['gone.txt'];
    },
  });
  const r = await t.call('run_in_sandbox', { command: 'python3 rename.py', keep_changes: true });
  assert(!r.error, r.text);
  assertStringIncludes(r.text, 'Staged 4 file(s)');
  assertStringIncludes(r.text, 'pkg/new_name.py (new');
  assertStringIncludes(r.text, 'gone.txt (deleted');
  // Each file's base is the commit the sandbox copied, so a later push is merged or refused like any edit.
  for (const p of ['pkg/old_name.py', 'pkg/util.py', 'gone.txt', 'pkg/new_name.py']) assert(t.state.fileBases?.[p], p);
  const c = await t.call('commit_and_push', { message: 'Rename' });
  assert(!c.error, c.text);
  assertEquals(filesAt(t.repo, 'main'), { 'pkg/new_name.py': 'from pkg import util\nutil.run()\n', 'pkg/util.py': 'def start():\n    pass\n' });
});

Deno.test('keep_changes: a push to the branch meanwhile is merged at commit time, like any staged edit', async () => {
  const t = setup({ 'app.py': lines(30) }, { 'ruff format app.py': (f) => (f['app.py'] = f['app.py'].replace('line 3\n', 'line three\n')) });
  assert(!(await t.call('run_in_sandbox', { command: 'ruff format app.py', keep_paths: ['app.py'] })).error);
  const head = t.repo.branches.main;
  const tree = { ...t.repo.commits[head].tree, 'app.py': lines(30).replace('line 25\n', 'line twenty-five\n') };
  t.repo.commits.o99 = { tree, parents: [head], message: 'someone else' };
  t.repo.branches.main = 'o99';
  t.nextRequest();
  const c = await t.call('commit_and_push', { message: 'Format' });
  assert(!c.error, c.text);
  assertStringIncludes(c.text, 'Merged with changes pushed to the branch');
  assertEquals(filesAt(t.repo, 'main')['app.py'], lines(30).replace('line 3\n', 'line three\n').replace('line 25\n', 'line twenty-five\n'));
});

Deno.test('keep_changes: too many unnamed files, or a rewrite of most of a big file, stages nothing', async () => {
  const many: Files = {};
  for (let i = 0; i <= MAX_KEEP_UNNAMED; i++) many[`f${i}.txt`] = 'a\n';
  const t = setup({ ...many, 'big.ts': lines(300) }, {
    'touch all': (f) => { for (let i = 0; i <= MAX_KEEP_UNNAMED; i++) f[`f${i}.txt`] = 'b\n'; },
    'fmt big.ts': (f) => (f['big.ts'] = lines(300, 'LINE')),
  });
  const a = await t.call('run_in_sandbox', { command: 'touch all', keep_changes: true });
  assertStringIncludes(a.text, `Nothing staged: the command changed ${MAX_KEEP_UNNAMED + 1} files`);
  assertEquals(t.state.pending, {});
  // Named files are fine, however many.
  assertStringIncludes((await t.call('run_in_sandbox', { command: 'touch all', keep_paths: ['*.txt'] })).text, `Staged ${MAX_KEEP_UNNAMED + 1} file(s)`);
  assert(!(await t.call('discard_changes', {})).error);

  const b = await t.call('run_in_sandbox', { command: 'fmt big.ts', keep_paths: ['big.ts'] });
  assertStringIncludes(b.text, 'Nothing staged (all or nothing)');
  assertStringIncludes(b.text, 'rewrite: true');
  assertEquals(t.state.pending, {});
  const c = await t.call('run_in_sandbox', { command: 'fmt big.ts', keep_paths: ['big.ts'], rewrite: true, reason: 'apply the project formatter' });
  assertStringIncludes(c.text, 'Staged 1 file(s)');
  assertStringIncludes(c.text, 'rewrite: apply the project formatter');
  assertEquals(t.state.pending['big.ts'], lines(300, 'LINE'));
});

Deno.test('keep_changes: a slow job is staged when collected, unless the staged changes moved on meanwhile', async () => {
  const t = setup({ 'a.dart': 'void main( ){}\n', 'b.dart': 'x\n' }, { 'dart format a.dart': (f) => (f['a.dart'] = 'void main() {}\n') }, { pollsUntilDone: 2 });
  const r = await t.call('run_in_sandbox', { command: 'dart format a.dart', keep_paths: ['a.dart'] });
  assertStringIncludes(r.text, 'still running');
  assertStringIncludes(r.text, 'staged when you collect it');
  assertEquals(t.state.keepJobs?.length, 1);
  // The job id survives a round trip through the app (state is saved and sent back).
  const jobId = t.state.keepJobs![0].jobId;
  const parsed = parseState(JSON.parse(JSON.stringify(t.state)));
  assert(typeof parsed !== 'string', String(parsed));
  assertEquals(parsed.keepJobs, t.state.keepJobs);
  const got = await t.call('sandbox_result', { job_id: jobId });
  assert(!got.error, got.text);
  assertStringIncludes(got.text, 'Staged 1 file(s)');
  assertEquals(t.state.pending, { 'a.dart': 'void main() {}\n' });
  assertEquals(t.state.keepJobs, []);

  // Second time: the agent edits another file while the job runs, so the result is not staged.
  assert(!(await t.call('discard_changes', {})).error);
  const r2 = await t.call('run_in_sandbox', { command: 'dart format a.dart', keep_paths: ['a.dart'] });
  assertStringIncludes(r2.text, 'still running');
  assert(!(await t.call('edit_file', { path: 'b.dart', old_text: 'x', new_text: 'y' })).error);
  const got2 = await t.call('sandbox_result', { job_id: t.state.keepJobs![0].jobId });
  assertStringIncludes(got2.text, 'your staged changes changed while the job ran');
  assertEquals(t.state.pending, { 'b.dart': 'y\n' });
});

Deno.test('keep_changes: refused without the serverless sandbox, and an older sandbox says it cannot return changes', async () => {
  const ws = setup({ 'a.txt': 'a\n' }, { x: () => {} }, { env: { WORKSPACE_URL: 'https://ws.example', WORKSPACE_TOKEN: 't' } });
  const r = await ws.call('run_in_sandbox', { command: 'x', keep_changes: true });
  assert(r.error);
  assertStringIncludes(r.text, 'needs the sandbox');
  const old = setup({ 'a.txt': 'a\n' }, { x: (f) => (f['a.txt'] = 'b\n') }, { noKept: true });
  const o = await old.call('run_in_sandbox', { command: 'x', keep_changes: true });
  assertStringIncludes(o.text, "can't return them yet");
  assertEquals(old.state.pending, {});
});

Deno.test('keep_paths: paths outside the repository are refused before anything runs', async () => {
  const t = setup({ 'a.txt': 'a\n' }, { x: () => {} });
  for (const bad of ['../etc/passwd', '/etc/passwd', '.git/config', 'a/../../b']) {
    const r = await t.call('run_in_sandbox', { command: 'x', keep_paths: [bad] });
    assert(r.error, bad);
    assertStringIncludes(r.text, 'inside the repository');
  }
  assertEquals(t.inputs.length, 0);
});

Deno.test('keptBy and changesRepo', () => {
  assert(keptBy('lib/a.dart', ['lib']));
  assert(keptBy('lib/a.dart', ['lib/']));
  assert(!keptBy('library/a.dart', ['lib']));
  assert(keptBy('src/x.ts', ['src/*.ts']));
  assert(!keptBy('src/deep/x.ts', ['src/*.ts']));
  assert(keptBy('src/deep/x.ts', ['src/**/*.ts']));
  assert(keptBy('x.ts', ['**/*.ts']));
  assert(!keptBy('a+b.ts', ['a.b.ts']));
  assert(keptBy('a.py', ['?.py']));
  // Keeping a command's changes changes the repository: it needs a plan first, like an edit.
  assert(changesRepo({ name: 'run_in_sandbox', args: { command: 'x', keep_changes: true } }));
  assert(changesRepo({ name: 'run_in_sandbox', args: { command: 'x', keep_paths: ['a'] } }));
  assert(!changesRepo({ name: 'run_in_sandbox', args: { command: 'x' } }));
  assert(changesRepo({ name: 'edit_file', args: {} }));
});
