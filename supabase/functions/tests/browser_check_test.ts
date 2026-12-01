// check_in_browser: ARO Code opens the web app (branch + staged changes) in a headless browser in the sandbox.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../aro-agent/handler.ts';
import { ToolRunner } from '../aro-agent/tools.ts';
import { createState } from '../aro-agent/state.ts';
import { GitHubClient } from '../_shared/github.ts';
import { base, events, fakeRepo, githubFetch, PLAN, request, scriptedModel, verify } from './agent_harness.ts';

const env = (vars: Record<string, string> = { SANDBOX_URL: 'https://sandbox.example/v2/sb1', ARO_MODEL_API_KEY: 'rp_key' }) => (n: string) => vars[n];

function fakeSandbox(run: (input: any) => any) {
  const inputs: any[] = [];
  const handle = (url: string, init: RequestInit = {}) => {
    if (url.endsWith('/run')) {
      inputs.push(JSON.parse(String(init.body)).input);
      return Response.json({ id: `job-000${inputs.length}`, status: 'IN_QUEUE' });
    }
    return Response.json({ id: 'x', status: 'COMPLETED', output: { timed_out: false, duration_ms: 9000, setup: 'node 22, chromium', ...run(inputs.at(-1)) } });
  };
  return { handle, inputs };
}

Deno.test('webPlan: Next.js, static export, Vite, start script, static files, plain HTML', async () => {
  const plan = async (files: Record<string, string>) => {
    const runner = new ToolRunner(new GitHubClient('t', 'acme', 'app', githubFetch(fakeRepo(files), () => ({}))), createState('acme', 'app', 'main', 'branch', 'x'), () => {});
    return await runner.webPlan();
  };
  const pkg = (o: object) => JSON.stringify(o);
  const next = await plan({ 'package.json': pkg({ scripts: { build: 'next build' }, dependencies: { next: '14' } }), 'package-lock.json': '{}' });
  assertEquals(next, { setup: 'npm ci --no-audit --no-fund && npm run build', serve: 'npx next start -p "$PORT" -H 127.0.0.1', node: true, label: 'Next.js' });
  const exported = await plan({ 'package.json': pkg({ scripts: { build: 'next build' }, dependencies: { next: '14' } }), 'next.config.js': "module.exports = { output: 'export' }" });
  assertEquals([exported?.static_dir, exported?.serve], ['out', undefined]);
  const vite = await plan({ 'package.json': pkg({ scripts: { build: 'vite build' }, devDependencies: { vite: '5' } }), 'pnpm-lock.yaml': '' });
  assertStringIncludes(vite!.setup!, 'pnpm install --frozen-lockfile && pnpm run build');
  assertStringIncludes(vite!.serve!, 'vite preview --port "$PORT"');
  assertEquals((await plan({ 'package.json': pkg({ scripts: { start: 'node server.js' } }) }))?.serve, 'npm run start');
  assertEquals((await plan({ 'package.json': pkg({ scripts: { build: 'webpack' } }), 'build/.keep': '' }))?.static_dir, 'build');
  assertEquals(await plan({ 'index.html': '<h1>Hi</h1>' }), { static_dir: '.', node: false, label: 'static files' });
  assertEquals((await plan({ 'docs/index.html': 'x' }))?.static_dir, 'docs');
  assertEquals(await plan({ 'main.py': '' }), null);
});

Deno.test('ARO Code checks the staged page in a browser and sees the problem it reports', async () => {
  const repo = fakeRepo({ 'package.json': JSON.stringify({ scripts: { build: 'vite build' }, devDependencies: { vite: '5' } }), 'package-lock.json': '{}', 'src/App.tsx': 'export default () => <h1>Hi</h1>;\n' });
  const sandbox = fakeSandbox((input) => String(input.files?.['src/App.tsx'] ?? '').includes('undefinedThing')
    ? { exit_code: 1, output: '/ — HTTP 200, title "App"\n  PROBLEM: JavaScript errors:\n    ReferenceError: undefinedThing is not defined\nProblems found (see PROBLEM lines).' }
    : { exit_code: 0, output: '/ — HTTP 200, title "App"\nNo problems found.' });
  const model = scriptedModel([
    { calls: [PLAN, { name: 'edit_file', args: { path: 'src/App.tsx', old_text: '<h1>Hi</h1>', new_text: '<h1>{undefinedThing}</h1>' } }] },
    { calls: [{ name: 'check_in_browser', args: { paths: ['/', 'settings'] } }] },
    { text: 'The page crashes: undefinedThing is not defined. I will fix it.' },
  ]);
  const gh = githubFetch(repo, model.handler);
  const fetchImpl = (async (url: string, init?: RequestInit) => (url.startsWith('https://sandbox.example/') ? sandbox.handle(url, init) : gh(url, init))) as typeof fetch;
  const out = await events(await handleRequest(request({ ...base, message: 'show the user name in the header' }), { verify, env: env(), fetchImpl }));
  assertEquals(out.at(-1), { type: 'done', status: 'completed' });
  assert(model.seen[0].tools.some((t: any) => t.function.name === 'check_in_browser'));
  const job = sandbox.inputs[0];
  assertEquals(job.mode, 'browser');
  assertEquals(job.setup, 'npm ci --no-audit --no-fund && npm run build');
  assertStringIncludes(job.serve, 'vite preview');
  assertEquals(job.paths, ['/', 'settings']);
  assertEquals(job.toolchains, ['node']);
  assertEquals(job.port, 4173);
  assertStringIncludes(job.files['src/App.tsx'], 'undefinedThing');
  assert(!JSON.stringify(sandbox.inputs).includes('github_pat_test'), 'the GitHub token never reaches the sandbox');
  assert(out.some((e) => e.type === 'status' && e.text === 'Opening the site in a browser (Vite)…'));
  const result = model.seen[2].messages.filter((m: any) => m.role === 'tool').at(-1).content;
  assertStringIncludes(result, 'The browser check finished with exit code 1 in 9.0s (failed)');
  assertStringIncludes(result, 'ReferenceError: undefinedThing is not defined');
});

Deno.test('custom setup and serve override the guess; unknown sites and no sandbox are explained', async () => {
  const repo = fakeRepo({ 'main.py': 'print(1)\n' });
  const sandbox = fakeSandbox(() => ({ exit_code: 0, output: 'No problems found.' }));
  const model = scriptedModel([
    { calls: [{ name: 'check_in_browser', args: {} }] },
    { calls: [{ name: 'check_in_browser', args: { setup: 'pip install -r requirements.txt', serve: 'python3 -m flask run --port $PORT' } }] },
    { text: 'ok' },
  ]);
  const gh = githubFetch(repo, model.handler);
  const fetchImpl = (async (url: string, init?: RequestInit) => (url.startsWith('https://sandbox.example/') ? sandbox.handle(url, init) : gh(url, init))) as typeof fetch;
  await events(await handleRequest(request({ ...base, message: 'check the flask app' }), { verify, env: env(), fetchImpl }));
  const results = model.seen[2].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
  assertStringIncludes(results[0], "Couldn't tell how to run this site");
  assertEquals(sandbox.inputs.length, 1);
  assertEquals([sandbox.inputs[0].setup, sandbox.inputs[0].serve, sandbox.inputs[0].static_dir, sandbox.inputs[0].toolchains], ['pip install -r requirements.txt', 'python3 -m flask run --port $PORT', undefined, []]);

  // Workspace only (no serverless sandbox): explained, nothing sent.
  const m2 = scriptedModel([{ calls: [{ name: 'check_in_browser', args: {} }] }, { text: 'ok' }]);
  await events(await handleRequest(request({ ...base, message: 'x' }), {
    verify, env: env({ WORKSPACE_URL: 'https://ws.example', WORKSPACE_TOKEN: 't' }), fetchImpl: githubFetch(fakeRepo({ 'index.html': 'x' }), m2.handler),
  }));
  assertStringIncludes(m2.seen[1].messages.filter((m: any) => m.role === 'tool').at(-1).content, 'need the serverless sandbox');
});
