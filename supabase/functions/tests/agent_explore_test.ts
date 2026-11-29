// B: smarter repository work — whole-repo grep/find_files (no sandbox),
// git history, batched sandbox commands, repaired tool calls, diagnose-first.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../aro-agent/handler.ts';
import { extractTextToolCalls, parseArgs, repairJson } from '../_shared/llm/tool_chat.ts';
import { grep, unsafePattern } from '../_shared/repo_snapshot.ts';
import { base, events, fakeRepo, githubFetch, PLAN, request, scriptedModel, served, verify } from './agent_harness.ts';

const lastTool = (model: ReturnType<typeof scriptedModel>, turn: number) =>
  model.seen[turn].messages.filter((m: any) => m.role === 'tool').at(-1).content as string;

const FILES = {
  'lib/main.dart': 'void main() {\n  runApp(const App());\n}\n',
  'lib/live/live_view_screen.dart': "import 'package:flutter/material.dart';\n// TODO: remove screen share on iOS\nclass LiveViewScreen {}\n",
  'lib/live/local_webrtc_host.dart': 'final share = getDisplayMedia();\nfinal cam = getUserMedia();\n',
  'test/live_test.dart': 'void main() {}\n',
  'README.md': '# App\n',
};

Deno.test('grep searches every file (with staged edits) and the repo is downloaded once per request', async () => {
  const repo = fakeRepo(FILES);
  const before = served.tarballs;
  const model = scriptedModel([
    { text: 'Looking for the screen-share code.', calls: [{ name: 'grep', args: { pattern: 'getDisplayMedia|getUserMedia' } }] },
    { calls: [{ name: 'grep', args: { pattern: 'todo', ignore_case: true, path: 'lib/**/*.dart', context: 1 } }] },
    { calls: [PLAN, { name: 'write_file', args: { path: 'lib/live/new_file.dart', content: 'final x = getDisplayMedia();\n' } }, { name: 'grep', args: { pattern: 'getDisplayMedia(', regex: false } }] },
    { calls: [{ name: 'find_files', args: { glob: '**/*_test.dart' } }] },
    { text: 'Found it.' },
  ]);
  await events(await handleRequest(request({ ...base, message: 'where is screen share?' }), { verify, fetchImpl: githubFetch(repo, model.handler) }));

  const first = lastTool(model, 1);
  assertStringIncludes(first, 'lib/live/local_webrtc_host.dart:1: final share = getDisplayMedia();');
  assertStringIncludes(first, 'lib/live/local_webrtc_host.dart:2: final cam = getUserMedia();');
  assertStringIncludes(first, '2 match(es) in 1 file(s).');
  const ctx = lastTool(model, 2);
  assertStringIncludes(ctx, 'lib/live/live_view_screen.dart:2: // TODO: remove screen share on iOS');
  assertStringIncludes(ctx, 'lib/live/live_view_screen.dart:1- import');
  const staged = lastTool(model, 3);
  assertStringIncludes(staged, 'lib/live/new_file.dart:1: final x = getDisplayMedia();', 'staged edits are searched too');
  assertEquals(lastTool(model, 4), 'test/live_test.dart\n1 file(s).');
  assertEquals(served.tarballs - before, 1, 'one download for all searches in the request');
});

Deno.test('after a commit the next search downloads the branch again', async () => {
  const repo = fakeRepo(FILES);
  const before = served.tarballs;
  const model = scriptedModel([
    { calls: [PLAN, { name: 'grep', args: { pattern: 'runApp' } }, { name: 'write_file', args: { path: 'lib/main.dart', content: 'void main() => startApp();\n' } }] },
    { calls: [{ name: 'commit_and_push', args: { message: 'Rename' } }] },
    { calls: [{ name: 'grep', args: { pattern: 'startApp' } }] },
    { text: 'ok' },
  ]);
  await events(await handleRequest(request({ ...base, message: 'rename' }), { verify, fetchImpl: githubFetch(repo, model.handler) }));
  assertStringIncludes(lastTool(model, 3), 'lib/main.dart:1: void main() => startApp();');
  assertEquals(served.tarballs - before, 2);
});

Deno.test('git_history lists recent commits for a path and shows one commit\'s changes', async () => {
  const repo = fakeRepo({ 'a.txt': 'one\n' });
  repo.commits.c1 = { tree: { 'a.txt': 'two\n', 'b.txt': 'b\n' }, parents: ['c0'], message: 'Change a, add b' };
  repo.commits.c2 = { tree: { 'a.txt': 'two\n', 'b.txt': 'bb\n' }, parents: ['c1'], message: 'Only b' };
  repo.branches.main = 'c2';
  const model = scriptedModel([
    { calls: [{ name: 'git_history', args: { path: 'a.txt' } }] },
    { calls: [{ name: 'git_history', args: { sha: 'c100000' } }] },
    { text: 'ok' },
  ]);
  await events(await handleRequest(request({ ...base, message: 'what changed in a.txt?' }), { verify, fetchImpl: githubFetch(repo, model.handler) }));
  const log = lastTool(model, 1);
  assertStringIncludes(log, 'Change a, add b');
  assertStringIncludes(log, 'init');
  assert(!log.includes('Only b'), 'commits that did not touch a.txt are left out');
  const diff = lastTool(model, 2);
  assertStringIncludes(diff, 'modified a.txt (+1 −1)');
  assertStringIncludes(diff, 'added b.txt');
});

Deno.test('several sandbox commands run as one job, each labelled with its exit code', async () => {
  const repo = fakeRepo({ 'package.json': '{}' });
  const jobs: any[] = [];
  const gh = githubFetch(repo, scriptedModel([]).handler);
  const model = scriptedModel([{ calls: [{ name: 'run_in_sandbox', args: { commands: ['git log --oneline -3', 'npm test'] } }] }, { text: 'ok' }]);
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (url.startsWith('https://sandbox.example/')) {
      if (url.endsWith('/run')) { jobs.push(JSON.parse(String(init!.body)).input); return Response.json({ id: 'job-00000001' }); }
      return Response.json({ status: 'COMPLETED', output: { exit_code: 0, output: '$ git log\nabc\n[exit 0]', timed_out: false, duration_ms: 900 } });
    }
    return url.includes('api.github.com') || url.includes('codeload') ? gh(url, init) : Response.json(model.handler(JSON.parse(String(init!.body))));
  }) as typeof fetch;
  await events(await handleRequest(request({ ...base, message: 'check' }), {
    verify, fetchImpl, env: (n) => ({ SANDBOX_URL: 'https://sandbox.example/v2/sb', ARO_MODEL_API_KEY: 'k' } as Record<string, string>)[n],
  }));
  assertEquals(jobs.length, 1);
  assertStringIncludes(jobs[0].command, "printf '\\n$ %s\\n' 'git log --oneline -3'; ( git log --oneline -3\n) 2>&1; echo \"[exit $?]\"");
  assertStringIncludes(jobs[0].command, "'npm test'");
  assertEquals(jobs[0].toolchains, ['node']);
  assertStringIncludes(lastTool(model, 1), 'The 2 commands finished with exit code 0');
});

Deno.test('broken tool-call JSON from a small model is repaired', () => {
  assertEquals(parseArgs('```json\n{"path": "a.txt",}\n```'), { path: 'a.txt' });
  assertEquals(parseArgs('Sure: {"query": "auth"} hope that helps'), { query: 'auth' });
  assertEquals(parseArgs('"{\\"path\\": \\"b.txt\\"}"'), { path: 'b.txt' });
  assertEquals(parseArgs('{“path”: “c.txt”}'), { path: 'c.txt' });
  assertEquals(repairJson('{"a": [1, 2,],}'), '{"a": [1, 2]}');
  assert('_invalid_json' in parseArgs('not json at all'));
});

Deno.test('tool calls written into the text are recovered (unknown tools are not)', () => {
  const known = new Set(['read_file', 'grep']);
  const found = extractTextToolCalls(
    'I will read it.\n<tool_call>\n{"name": "read_file", "arguments": {"path": "lib/main.dart"}}\n</tool_call>\n<tool_call>{"name": "rm_rf", "arguments": {}}</tool_call>',
    known,
  );
  assertEquals(found.calls.map((c) => [c.name, c.args]), [['read_file', { path: 'lib/main.dart' }]]);
  assertStringIncludes(found.text, 'I will read it.');
  assertStringIncludes(found.text, 'rm_rf', 'unknown tools stay as text');
});

Deno.test('the agent runs a tool call that ARO wrote into its text', async () => {
  const repo = fakeRepo({ 'a.txt': 'hello\n' });
  let turn = 0;
  const seen: any[] = [];
  const handler = (body: any) => {
    seen.push(body);
    turn++;
    return turn === 1
      ? { choices: [{ message: { role: 'assistant', content: 'Reading.\n<tool_call>{"name": "read_file", "arguments": {"path": "a.txt"}}</tool_call>' } }] }
      : { choices: [{ message: { role: 'assistant', content: 'It says hello.' } }] };
  };
  const out = await events(await handleRequest(request({ ...base, message: 'what is in a.txt?' }), { verify, fetchImpl: githubFetch(repo, handler) }));
  assert(out.some((e) => e.type === 'tool_result' && e.name === 'read_file' && e.ok));
  assertStringIncludes(seen[1].messages.find((m: any) => m.role === 'tool').content, '1  hello');
  assertEquals(out.find((e) => e.type === 'text').text, 'Reading.');
});

Deno.test('risky regexes are refused; the diagnose-first rule is in the prompt', async () => {
  assert(unsafePattern('(a+)+b'));
  assert(!unsafePattern('getDisplayMedia|getUserMedia'));
  let threw = false;
  try { grep(new Map([['a', 'aaaa']]), { pattern: '(a+)+b' }); } catch { threw = true; }
  assert(threw);
  const model = scriptedModel([{ text: 'ok' }]);
  await events(await handleRequest(request({ ...base, message: 'hi' }), { verify, fetchImpl: githubFetch(fakeRepo({}), model.handler) }));
  assertStringIncludes(model.seen[0].messages[0].content, 'diagnose first');
  assert(model.seen[0].tools.some((t: any) => t.function.name === 'grep'));
});

Deno.test({ name: 'a configured stronger agent model is tried first, with ARO 1.5 as the fallback', sanitizeResources: false, sanitizeOps: false, fn: async () => {
  const { testDb } = await import('./pg.ts');
  const db = await testDb();
  const repo = fakeRepo({ 'a.txt': 'x\n' });
  const calls: string[] = [];
  const inner = githubFetch(repo, (body: any) => ({ choices: [{ message: { role: 'assistant', content: `answer from ${body.model}` } }] }));
  const run = async (strongDown: boolean, env: Record<string, string>) => {
    calls.length = 0;
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (url.startsWith('https://agent.example/')) {
        calls.push('agent');
        if (strongDown) return new Response('overloaded', { status: 503 });
      } else if (url.startsWith('https://aro.example/')) calls.push('aro');
      return await inner(url, init);
    }) as typeof fetch;
    return await events(await handleRequest(request({ ...base, provider: 'aro', apiKey: undefined, message: 'hi' }), {
      verify, db, fetchImpl, env: (n) => ({ ARO_MODEL_BASE_URL: 'https://aro.example/v1', ...env } as Record<string, string>)[n],
    }));
  };
  const strong = { ARO_AGENT_BASE_URL: 'https://agent.example/v1', ARO_AGENT_MODEL: 'qwen3-coder' };
  const ok = await run(false, strong);
  assertEquals(calls, ['agent']);
  assertEquals(ok.find((e) => e.type === 'text').text, 'answer from qwen3-coder');
  const down = await run(true, strong);
  assertEquals(calls, ['agent', 'aro']);
  assertEquals(down.find((e) => e.type === 'text').text, 'answer from aro-1.5');
  await run(false, {});
  assertEquals(calls, ['aro'], 'unset: nothing changes');
} });

Deno.test('with a persistent workspace, commands run in the session\'s own checkout (no queue, no GitHub token)', async () => {
  const repo = fakeRepo({ 'a.txt': 'x\n' });
  const sent: any[] = [];
  const auth: (string | null)[] = [];
  const model = scriptedModel([
    { calls: [PLAN, { name: 'write_file', args: { path: 'a.txt', content: 'y\n' } }, { name: 'run_in_sandbox', args: { command: 'npm test' } }] },
    { calls: [{ name: 'run_python', args: { code: 'print(6*7)' } }] },
    { text: 'ok' },
  ]);
  const gh = githubFetch(repo, model.handler);
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (url === 'https://ws.example/run') {
      sent.push(JSON.parse(String(init!.body)));
      auth.push(new Headers(init!.headers).get('authorization'));
      return Response.json({ exit_code: 0, timed_out: false, output: 'all good', duration_ms: 40, setup: '' });
    }
    return await gh(url, init);
  }) as typeof fetch;
  const out = await events(await handleRequest(request({ ...base, message: 'test it' }), {
    verify, fetchImpl, env: (n) => ({ WORKSPACE_URL: 'https://ws.example', WORKSPACE_TOKEN: 'ws-secret' } as Record<string, string>)[n],
  }));
  const state = out.find((e) => e.type === 'state').state;
  assertEquals(sent.length, 2);
  assertEquals(sent[0].session, state.sessionId);
  assertEquals(sent[0].ref_key, 'main@c0');
  assertEquals(sent[0].files, { 'a.txt': 'y\n' });
  assertEquals([sent[0].command, sent[0].toolchains], ['npm test', ['node']]);
  assertStringIncludes(sent[0].repo_url, 'token=SHORTLIVED');
  assertStringIncludes(sent[1].command, "python3 -I - <<'ARO_PY_");
  assertStringIncludes(sent[1].command, '\nprint(6*7)\nARO_PY_');
  assertEquals(auth, ['Bearer ws-secret', 'Bearer ws-secret']);
  assert(!JSON.stringify(sent).includes('github_pat_test'));
  assertStringIncludes(lastTool(model, 1), 'finished with exit code 0');
});
