// check_in_browser: ARO Code opens the web app (branch + staged changes) in a headless browser in the sandbox.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../aro-agent/handler.ts';
import { ToolRunner } from '../aro-agent/tools.ts';
import { createState } from '../aro-agent/state.ts';
import { GitHubSource } from '../_shared/integrations/source/github.ts';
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
    const runner = new ToolRunner(GitHubSource.fromToken('t', 'acme', 'app', githubFetch(fakeRepo(files), () => ({}))), createState('acme', 'app', 'main', 'branch', 'x'), () => {});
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
  assert(out.some((e) => e.type === 'status' && e.text === 'Opening the app in a browser (Vite)…'));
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
  assertStringIncludes(results[0], "Couldn't tell how to run this app");
  assertEquals(sandbox.inputs.length, 1);
  assertEquals([sandbox.inputs[0].setup, sandbox.inputs[0].serve, sandbox.inputs[0].static_dir, sandbox.inputs[0].toolchains], ['pip install -r requirements.txt', 'python3 -m flask run --port $PORT', undefined, []]);

  // Workspace only (no serverless sandbox): explained, nothing sent.
  const m2 = scriptedModel([{ calls: [{ name: 'check_in_browser', args: {} }] }, { text: 'ok' }]);
  await events(await handleRequest(request({ ...base, message: 'x' }), {
    verify, env: env({ WORKSPACE_URL: 'https://ws.example', WORKSPACE_TOKEN: 't' }), fetchImpl: githubFetch(fakeRepo({ 'index.html': 'x' }), m2.handler),
  }));
  assertStringIncludes(m2.seen[1].messages.filter((m: any) => m.role === 'tool').at(-1).content, 'need the serverless sandbox');
});

// ------------------------------------------------------------- screenshots

import { screenshotSaver, SCREENSHOTS_KEPT } from '../_shared/screenshots.ts';
import type { StorageApi } from '../_shared/storage.ts';

// The smallest valid JPEG header bytes are enough for the checks (FF D8 FF ...).
const JPEG = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4));

class MemoryStorage implements StorageApi {
  files = new Map<string, Uint8Array>();
  links: { path: string; expires?: number }[] = [];
  signedUploadUrl() { return Promise.resolve(''); }
  signedDownloadUrl(_b: string, path: string, expires?: number) {
    this.links.push({ path, expires });
    return Promise.resolve(`https://storage.example/sign/${path}?token=t`);
  }
  remove(_b: string, paths: string[]) { for (const p of paths) this.files.delete(p); return Promise.resolve(); }
  upload(_b: string, path: string, body: Uint8Array) { this.files.set(path, body); return Promise.resolve(); }
  download(_b: string, path: string) { return Promise.resolve({ body: this.files.get(path) ?? new Uint8Array(), contentType: 'application/octet-stream' }); }
  list(_b: string, prefix: string) {
    return Promise.resolve([...this.files.keys()].filter((k) => k.startsWith(`${prefix}/`)).map((k) => ({ name: k.slice(prefix.length + 1) })));
  }
}

Deno.test('screenshotSaver: private per-user files, 7-day links, only JPEGs, newest 40 kept', async () => {
  const storage = new MemoryStorage();
  let t = 1_000;
  const save = screenshotSaver(storage, 'u1', () => t++);
  const out = await save([
    { path: '/', view: 'desktop', jpeg: JPEG },
    { path: '/', view: 'phone', jpeg: JPEG },
    { path: '/x', view: 'desktop', jpeg: btoa('<script>not an image</script>') },
  ]);
  assertEquals(out.map((s) => [s.path, s.view]), [['/', 'desktop'], ['/', 'phone']]);
  assert(out.every((s) => s.url.startsWith('https://storage.example/sign/u1/screenshots/')));
  assertEquals(storage.links[0].expires, 7 * 24 * 3600);
  assert([...storage.files.keys()].every((k) => k.startsWith('u1/screenshots/')));
  for (let i = 0; i < 30; i++) await save([{ path: '/', view: 'desktop', jpeg: JPEG }, { path: '/', view: 'phone', jpeg: JPEG }]);
  assertEquals(storage.files.size, SCREENSHOTS_KEPT);
  const newest = [...storage.files.keys()].sort().at(-1)!;
  assertStringIncludes(newest, String(1_000 + 30).padStart(15, '0'));
});

Deno.test('ARO Code shows browser-check screenshots to the user; the conversation gets only a note, also when nobody can look at them', async () => {
  const repo = fakeRepo({ 'index.html': '<h1>Hi</h1>' });
  const sandbox = fakeSandbox(() => ({
    exit_code: 0, output: '/ — HTTP 200, title "Hi"\nNo problems found.',
    screenshots: [{ path: '/', view: 'desktop', jpeg: JPEG }, { path: '/', view: 'phone', jpeg: JPEG }],
  }));
  const model = scriptedModel([{ calls: [{ name: 'check_in_browser', args: {} }] }, { text: 'The page looks right.' }]);
  const gh = githubFetch(repo, model.handler);
  // ARO's own look at the pictures is a question apart (tests/page_look_test.ts); here nobody can look.
  const looks = (init?: RequestInit) => typeof init?.body === 'string' && init.body.includes('You are ARO Vision');
  const fetchImpl = (async (url: string, init?: RequestInit) =>
    (url.startsWith('https://sandbox.example/') ? sandbox.handle(url, init) : looks(init) ? new Response('busy', { status: 503 }) : gh(url, init))) as typeof fetch;
  const storage = new MemoryStorage();
  const out = await events(await handleRequest(request({ ...base, message: 'check the home page' }), { verify, env: env(), fetchImpl, storage }));
  const shots = out.find((e) => e.type === 'screenshots');
  assertEquals(shots.items.map((s: any) => s.view), ['desktop', 'phone']);
  assertStringIncludes(shots.items[0].url, 'https://storage.example/sign/u1/screenshots/');
  const result = model.seen[1].messages.filter((m: any) => m.role === 'tool').at(-1).content;
  assertStringIncludes(result, '2 screenshot(s) of these pages were shown to the user');
  assert(!JSON.stringify(model.seen).includes(JPEG), 'image data never enters the conversation');
  assert(!JSON.stringify(out.find((e) => e.type === 'state')).includes(JPEG), 'or the saved session');

  // No storage configured: the check still works, nothing is shown.
  const m2 = scriptedModel([{ calls: [{ name: 'check_in_browser', args: {} }] }, { text: 'ok' }]);
  const gh2 = githubFetch(repo, m2.handler);
  const out2 = await events(await handleRequest(request({ ...base, message: 'check' }), {
    verify, env: env(), storage: null,
    fetchImpl: (async (url: string, init?: RequestInit) => (url.startsWith('https://sandbox.example/') ? sandbox.handle(url, init) : looks(init) ? new Response('busy', { status: 503 }) : gh2(url, init))) as typeof fetch,
  }));
  assertEquals(out2.filter((e) => e.type === 'screenshots'), []);
  assert(!JSON.stringify(m2.seen).includes(JPEG));
});

// ------------------------------------------------------------- Flutter apps and steps

const PUBSPEC = 'name: shop\nenvironment:\n  sdk: ^3.5.0\ndependencies:\n  flutter:\n    sdk: flutter\n';

Deno.test('webPlan: Flutter apps at the root, in a subfolder (found or named), and not confused with Dart packages', async () => {
  const plan = async (files: Record<string, string>, appDir = '') => {
    const runner = new ToolRunner(GitHubSource.fromToken('t', 'acme', 'app', githubFetch(fakeRepo(files), () => ({}))), createState('acme', 'app', 'main', 'branch', 'x'), () => {});
    return await runner.webPlan(appDir);
  };
  const root = await plan({ 'pubspec.yaml': PUBSPEC, 'lib/main.dart': '' });
  assertEquals([root?.static_dir, root?.flutter, root?.spa, root?.label], ['build/web', true, true, 'Flutter (web build)']);
  assertStringIncludes(root!.setup!, 'flutter create --platforms=web .');
  assertStringIncludes(root!.setup!, 'flutter build web --release');
  const nested = await plan({ 'README.md': '', 'apps/mobile/pubspec.yaml': PUBSPEC, 'apps/mobile/lib/main.dart': '' });
  assertEquals(nested?.static_dir, 'apps/mobile/build/web');
  assertEquals(nested?.label, 'Flutter (web build) in apps/mobile');
  assert(nested!.setup!.startsWith("cd 'apps/mobile' && "));
  const named = await plan({ 'apps/web/package.json': JSON.stringify({ devDependencies: { vite: '5' } }), 'apps/mobile/pubspec.yaml': PUBSPEC }, 'apps/web');
  assertStringIncludes(named!.serve!, "cd 'apps/web' && npx vite preview");
  assertEquals(await plan({ 'pubspec.yaml': 'name: utils\ndependencies:\n  http: ^1.0.0\n' }), null, 'a plain Dart package is not an app');
});

Deno.test('Flutter check: steps, the Flutter toolchain, single-page serving and a longer time limit reach the sandbox', async () => {
  const repo = fakeRepo({ 'pubspec.yaml': PUBSPEC, 'lib/main.dart': 'void main() {}' });
  const sandbox = fakeSandbox(() => ({
    exit_code: 0, output: 'Steps (phone size, 390x844):\n  1. tap "Settings" — ok\nNo problems found.',
    screenshots: [{ path: 'settings', view: 'phone', jpeg: JPEG }],
  }));
  const steps = [{ tap: 'Settings' }, { screenshot: 'settings' }];
  const model = scriptedModel([{ calls: [{ name: 'check_in_browser', args: { steps } }] }, { text: 'Settings opens.' }]);
  const gh = githubFetch(repo, model.handler);
  const fetchImpl = (async (url: string, init?: RequestInit) => (url.startsWith('https://sandbox.example/') ? sandbox.handle(url, init) : gh(url, init))) as typeof fetch;
  const out = await events(await handleRequest(request({ ...base, message: 'check the settings screen' }), { verify, env: env(), fetchImpl, storage: new MemoryStorage() }));
  const job = sandbox.inputs[0];
  assertEquals(job.toolchains, ['flutter']);
  assertEquals(job.steps, steps);
  assertEquals([job.spa, job.timeout_seconds, job.static_dir], [true, 540, 'build/web']);
  assert(out.some((e) => e.type === 'status' && e.text.includes('building a Flutter app takes a few minutes')));
  assertEquals(out.find((e) => e.type === 'screenshots').items[0].path, 'settings');
});
