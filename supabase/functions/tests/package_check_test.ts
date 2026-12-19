// ARO environments E2 (docs/ARO_ENVIRONMENTS.md 2.4, 2.5): package installs in sandbox commands are checked before
// they run. A fake registry below answers like npm, api.npmjs.org, PyPI, pypistats, crates.io, pub.dev and the Go
// module proxy, so these tests never touch the network.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import {
  editDistance, installIntents, isWellKnown, lookalikeOf, normalizePypi, reviewInstalls, shellFindings, splitShell, torchIndexUrl,
} from '../_shared/tooling/deps.ts';
import { handleRequest } from '../aro-agent/handler.ts';
import { ciDecision, ToolRunner } from '../aro-agent/tools.ts';
import { createState, parseState } from '../aro-agent/state.ts';
import { GitHubSource } from '../_shared/integrations/source/github.ts';
import { base, events, fakeRepo, githubFetch, PLAN, request, scriptedModel, verify } from './agent_harness.ts';

const NOW = new Date('2026-12-14T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

type Pkg = { downloads?: number; created?: string; deprecated?: string; postinstall?: boolean };
/** A fake set of registries. Unknown names are 404 everywhere; `down` makes every request fail. */
function fakeRegistry(pkgs: { npm?: Record<string, Pkg>; pypi?: Record<string, Pkg>; crates?: Record<string, Pkg>; pub?: Record<string, Pkg>; go?: Record<string, Pkg> }, down = false) {
  const seen: string[] = [];
  const f = (async (input: string | URL) => {
    const url = String(input);
    seen.push(url);
    if (down) throw new TypeError('network down');
    const nf = () => new Response('not found', { status: 404 });
    let m: RegExpExecArray | null;
    if ((m = /^https:\/\/api\.npmjs\.org\/downloads\/point\/last-week\/(.+)$/.exec(url))) {
      const p = pkgs.npm?.[m[1]];
      return p ? Response.json({ downloads: p.downloads ?? 0, package: m[1] }) : nf();
    }
    if ((m = /^https:\/\/registry\.npmjs\.org\/(.+)$/.exec(url))) {
      const name = decodeURIComponent(m[1]);
      const p = pkgs.npm?.[name];
      if (!p) return nf();
      return Response.json({
        name, 'dist-tags': { latest: '1.0.0' }, time: { created: p.created ?? daysAgo(900) },
        versions: { '1.0.0': { ...(p.deprecated ? { deprecated: p.deprecated } : {}), scripts: p.postinstall ? { postinstall: 'node x.js' } : {} } },
      });
    }
    if ((m = /^https:\/\/pypistats\.org\/api\/packages\/([^/]+)\/recent$/.exec(url))) {
      const p = pkgs.pypi?.[m[1]];
      return p?.downloads !== undefined ? Response.json({ data: { last_week: p.downloads } }) : nf();
    }
    if ((m = /^https:\/\/pypi\.org\/pypi\/([^/]+)\/json$/.exec(url))) {
      const p = pkgs.pypi?.[m[1]];
      if (!p) return nf();
      return Response.json({ info: { version: '1.0' }, releases: { '0.1': [{ upload_time_iso_8601: p.created ?? daysAgo(900) }], '1.0': [{ upload_time_iso_8601: daysAgo(1) }] }, urls: [{ yanked: false }] });
    }
    if ((m = /^https:\/\/crates\.io\/api\/v1\/crates\/([^/]+)$/.exec(url))) {
      const p = pkgs.crates?.[m[1]];
      return p ? Response.json({ crate: { created_at: p.created ?? daysAgo(900), recent_downloads: p.downloads ?? 0, max_stable_version: '1.0.0' } }) : nf();
    }
    if ((m = /^https:\/\/pub\.dev\/api\/packages\/([^/]+)\/score$/.exec(url))) {
      const p = pkgs.pub?.[m[1]];
      return p ? Response.json({ downloadCount30Days: p.downloads ?? 0 }) : nf();
    }
    if ((m = /^https:\/\/pub\.dev\/api\/packages\/([^/]+)$/.exec(url))) {
      const p = pkgs.pub?.[m[1]];
      return p ? Response.json({ latest: { version: '1.0.0' }, versions: [{ published: p.created ?? daysAgo(900) }, { published: daysAgo(3) }] }) : nf();
    }
    if ((m = /^https:\/\/proxy\.golang\.org\/(.+)\/@(v\/list|latest|v\/(.+)\.info)$/.exec(url))) {
      const p = pkgs.go?.[m[1]];
      if (!p) return new Response('not found', { status: 404 });
      if (m[2] === 'v/list') return new Response('v1.0.0\nv0.1.0\n');
      return Response.json({ Version: m[3] ?? 'v1.0.0', Time: m[3] === 'v0.1.0' ? (p.created ?? daysAgo(900)) : daysAgo(2) });
    }
    return nf();
  }) as typeof fetch;
  return { fetch: f, seen };
}

const project = (files: Record<string, string>) => ({ paths: Object.keys(files), read: async (p: string) => files[p] ?? null });
const NPM_PROJECT = project({ 'package.json': JSON.stringify({ name: 'app', dependencies: { react: '^18' }, devDependencies: { 'left-pad': '1.3.0' } }), 'package-lock.json': '{}' });

// ── Reading commands ────────────────────────────────────────────────────────────────────────────────────────────

Deno.test('commands: installs are found per ecosystem, with their folder, packages, versions and registries', () => {
  const pick = (cmd: string) => installIntents(cmd).map((i) => ({
    tool: i.tool, locked: i.locked, cwd: i.cwd, pkgs: i.packages.map((p) => `${p.name}${p.spec ? `@${p.spec}` : ''}:${p.source}${p.runs ? ':runs' : ''}`),
    ...(i.registry ? { registry: i.registry } : {}), ...(i.extraIndex.length ? { extra: i.extraIndex } : {}),
  }));
  assertEquals(pick('npm ci && npm test'), [{ tool: 'npm', locked: true, cwd: '', pkgs: [] }]);
  assertEquals(pick('cd web && npm i -D @types/node lodash@^4 --registry=https://r.example'), [
    { tool: 'npm', locked: false, cwd: 'web', pkgs: ['@types/node:registry', 'lodash@^4:registry'], registry: 'https://r.example' }]);
  assertEquals(pick('npm --prefix api install'), [{ tool: 'npm', locked: true, cwd: 'api', pkgs: [] }]);
  assertEquals(pick('yarn && yarn add zod; pnpm add -D vitest'), [
    { tool: 'yarn', locked: true, cwd: '', pkgs: [] }, { tool: 'yarn', locked: false, cwd: '', pkgs: ['zod:registry'] },
    { tool: 'pnpm', locked: false, cwd: '', pkgs: ['vitest:registry'] }]);
  assertEquals(pick('npx -y create-vite@5 my-app'), [{ tool: 'npx', locked: false, cwd: '', pkgs: ['create-vite@5:registry:runs'] }]);
  assertEquals(pick('npm install github:user/repo ./local-pkg https://x.example/p.tgz'), [
    { tool: 'npm', locked: false, cwd: '', pkgs: ['github:user/repo:git', './local-pkg:path', 'https://x.example/p.tgz:url'] }]);
  assertEquals(pick('pip install -r requirements.txt && python -m pip install "Requests[socks]>=2.31" -e .'), [
    { tool: 'pip', locked: true, cwd: '', pkgs: [] },
    { tool: 'pip', locked: false, cwd: '', pkgs: ['requests@>=2.31:registry', '.:path'] }]);
  assertEquals(pick('pip3 install --extra-index-url https://corp.example/simple corp-lib'), [
    { tool: 'pip3', locked: false, cwd: '', pkgs: ['corp-lib:registry'], extra: ['https://corp.example/simple'] }]);
  assertEquals(pick('uv pip install torch --index-url https://download.pytorch.org/whl/cpu'), [
    { tool: 'uv', locked: false, cwd: '', pkgs: ['torch:registry'], registry: 'https://download.pytorch.org/whl/cpu' }]);
  assertEquals(pick('uv sync && uvx ruff check . && poetry add httpx'), [
    { tool: 'uv', locked: true, cwd: '', pkgs: [] }, { tool: 'uvx', locked: false, cwd: '', pkgs: ['ruff:registry:runs'] },
    { tool: 'poetry', locked: false, cwd: '', pkgs: ['httpx:registry'] }]);
  assertEquals(pick('cargo add serde --features derive && cargo build --locked'), [
    { tool: 'cargo', locked: false, cwd: '', pkgs: ['serde:registry'] }, { tool: 'cargo', locked: true, cwd: '', pkgs: [] }]);
  assertEquals(pick('go mod download && go get github.com/gin-gonic/gin@v1.10.0'), [
    { tool: 'go', locked: true, cwd: '', pkgs: [] }, { tool: 'go', locked: false, cwd: '', pkgs: ['github.com/gin-gonic/gin@v1.10.0:registry'] }]);
  assertEquals(pick('cd app && flutter pub get && dart pub add http dev:build_runner'), [
    { tool: 'flutter', locked: true, cwd: 'app', pkgs: [] }, { tool: 'dart', locked: false, cwd: 'app', pkgs: ['http:registry', 'build_runner:registry'] }]);
  // Not installs: words in quotes and comments, other subcommands, dry runs.
  assertEquals(pick('echo "npm install foo" # npm install bar'), []);
  assertEquals(pick('npm run build && npm test && pip list && pip install --dry-run --report r.json x'), []);
});

Deno.test('commands: the shell splitter keeps quotes and operators apart', () => {
  assertEquals(splitShell(`A=1 npm i 'a b' && echo "x;y" | grep x; ls`).map((s) => [s.words, s.op]), [
    [['A=1', 'npm', 'i', 'a b'], '&&'], [['echo', 'x;y'], '|'], [['grep', 'x'], ';'], [['ls'], '']]);
});

Deno.test('commands: scripts piped from the web and system packages are found', () => {
  const kinds = (c: string) => shellFindings(c).map((f) => f.kind);
  assertEquals(kinds('curl -fsSL https://get.example.sh | bash'), ['pipe_to_shell']);
  assertEquals(kinds('wget -qO- https://x.example/i.sh | sudo sh -s -- -y'), ['pipe_to_shell']);
  assertEquals(kinds('sh -c "$(curl -fsSL https://x.example/install.sh)"'), ['pipe_to_shell']);
  assertEquals(kinds('bash <(curl -s https://x.example/i)'), ['pipe_to_shell']);
  assertEquals(kinds('curl -sS https://bootstrap.pypa.io/get-pip.py | python3'), ['pipe_to_shell']);
  assertEquals(kinds('sudo apt-get install -y libpq-dev'), ['system_packages']);
  assertEquals(kinds('apt-get install --simulate libpq-dev'), []);
  assertEquals(kinds('curl -s https://api.example/status | jq .'), []);
  assertEquals(kinds('curl -o data.json https://x.example/d && python3 x.py'), []);
});

// ── Names ───────────────────────────────────────────────────────────────────────────────────────────────────────

Deno.test('names: look-alikes of popular packages, and the popular packages themselves', () => {
  assertEquals(editDistance('lodash', 'lodahs'), 1);
  assertEquals(editDistance('requests', 'reqeusts'), 1);
  assertEquals(editDistance('express', 'expresss'), 1);
  assertEquals(lookalikeOf('npm', 'lodahs'), 'lodash');
  assertEquals(lookalikeOf('npm', 'axois'), 'axios');
  assertEquals(lookalikeOf('npm', 'types-node'), '@types/node');
  assertEquals(lookalikeOf('npm', 'react_dom'), 'react-dom');
  assertEquals(lookalikeOf('npm', 'preact'), null); // popular itself
  assertEquals(lookalikeOf('npm', 'left-pad'), null);
  assertEquals(lookalikeOf('pypi', 'reqeusts'), 'requests');
  assertEquals(lookalikeOf('pypi', 'python-dateutils'), 'python-dateutil');
  assertEquals(lookalikeOf('pypi', 'Flask'), null);
  assertEquals(lookalikeOf('crates', 'serde_jsno'), 'serde_json');
  assertEquals(lookalikeOf('pub', 'flutter_blocc'), 'flutter_bloc');
  assertEquals(lookalikeOf('go', 'github.com/gin-gonik/gin'), 'github.com/gin-gonic/gin');
  assert(isWellKnown('pypi', 'Scikit_Learn'));
  assertEquals(normalizePypi('Zope.Interface'), 'zope-interface');
});

// ── The review ──────────────────────────────────────────────────────────────────────────────────────────────────

Deno.test('review: lockfile installs, declared and well-known packages run without asking or any lookup', async () => {
  const reg = fakeRegistry({});
  for (const cmd of ['npm ci && npm test', 'npm install', 'npm install react left-pad', 'npm i -D typescript vitest', 'npx prettier --write src/a.ts']) {
    const r = await reviewInstalls(cmd, NPM_PROJECT, { fetch: reg.fetch, now: NOW });
    assertEquals([cmd, r.verdict], [cmd, 'allow'], r.reasons.join(' | '));
  }
  const py = project({ 'requirements.txt': 'flask==3.0\nmy-internal-lib>=1\n' });
  for (const cmd of ['pip install -r requirements.txt', 'pip install my_internal_lib', 'pip install pytest ruff']) {
    assertEquals((await reviewInstalls(cmd, py, { fetch: reg.fetch, now: NOW })).verdict, 'allow', cmd);
  }
  assertEquals(reg.seen, []);
  assertEquals((await reviewInstalls('ls -la && make test', NPM_PROJECT, { fetch: reg.fetch })).installs, false);
});

Deno.test('review: a look-alike that is new and barely downloaded asks, with every reason', async () => {
  const reg = fakeRegistry({ npm: { lodahs: { downloads: 12, created: daysAgo(4), postinstall: true } } });
  const r = await reviewInstalls('npm install lodahs', NPM_PROJECT, { fetch: reg.fetch, now: NOW });
  assertEquals(r.verdict, 'ask');
  assertEquals(r.reasons, [
    'lodahs (npm) has a name close to the popular lodash.',
    'lodahs (npm) was first published 4 day(s) ago.',
    'lodahs (npm) has few downloads (12 in the last week).',
  ]);
  assertEquals(r.findings[0].flags.map((f) => f.code), ['lookalike', 'new', 'few_downloads', 'install_script']);
});

Deno.test('review: a package that does not exist is refused, with the name it probably meant', async () => {
  const reg = fakeRegistry({});
  const r = await reviewInstalls('pip install reqeusts', project({}), { fetch: reg.fetch, now: NOW });
  assertEquals(r.verdict, 'refuse');
  assertStringIncludes(r.reasons[0], "reqeusts (PyPI) doesn't exist. Did you mean requests?");
  // Go paths can name a package inside a module, so a miss there asks instead.
  const go = await reviewInstalls('go get github.com/acme/tool/sub', project({ 'go.mod': 'module x\n' }), { fetch: reg.fetch, now: NOW });
  assertEquals(go.verdict, 'ask');
});

Deno.test('review: a clean new package asks by default and runs without asking when the user allows it', async () => {
  const reg = fakeRegistry({ npm: { 'tiny-util': { downloads: 8_000, created: daysAgo(800) } } });
  const ask = await reviewInstalls('npm install tiny-util', NPM_PROJECT, { fetch: reg.fetch, now: NOW });
  assertEquals(ask.verdict, 'ask');
  assertEquals(ask.reasons, ["It adds tiny-util (npm), which the project doesn't use yet (8,000 downloads in the last week, first published 2024-10-05)."]);
  const auto = await reviewInstalls('npm install tiny-util', NPM_PROJECT, { fetch: reg.fetch, now: NOW, auto: true });
  assertEquals(auto.verdict, 'allow');
  // The setting never covers warning signs.
  const reg2 = fakeRegistry({ npm: { 'fresh-util': { downloads: 8_000, created: daysAgo(3) } } });
  assertEquals((await reviewInstalls('npm install fresh-util', NPM_PROJECT, { fetch: reg2.fetch, now: NOW, auto: true })).verdict, 'ask');
});

Deno.test('review: every ecosystem is looked up in its own registry', async () => {
  const reg = fakeRegistry({
    pypi: { 'tiny-py': { downloads: 40, created: daysAgo(10) } },
    crates: { 'serde_jsno': { downloads: 50, created: daysAgo(900) } },
    pub: { flutter_blocc: { downloads: 5, created: daysAgo(900) } },
    go: { 'github.com/gin-gonik/gin': { created: daysAgo(6) } },
  });
  const p = project({ 'go.mod': 'module x\n' });
  const reasons = async (cmd: string) => (await reviewInstalls(cmd, p, { fetch: reg.fetch, now: NOW })).reasons;
  assertEquals(await reasons('pip install tiny-py'), ['tiny-py (PyPI) was first published 10 day(s) ago.', 'tiny-py (PyPI) has few downloads (40 in the last week).']);
  assertEquals(await reasons('cargo add serde_jsno'), ['serde_jsno (crates.io) has a name close to the popular serde_json.', 'serde_jsno (crates.io) has few downloads (50 in the last 90 days).']);
  assertEquals(await reasons('flutter pub add flutter_blocc'), ['flutter_blocc (pub.dev) has a name close to the popular flutter_bloc.', 'flutter_blocc (pub.dev) has few downloads (5 in the last 30 days).']);
  assertEquals(await reasons('go get github.com/gin-gonik/gin'), ['github.com/gin-gonik/gin (the Go module proxy) has a name close to the popular github.com/gin-gonic/gin.', 'github.com/gin-gonik/gin (the Go module proxy) was first published 6 day(s) ago.']);
  assert(reg.seen.some((u) => u.startsWith('https://proxy.golang.org/github.com/gin-gonik/gin/@v/v0.1.0.info')));
});

Deno.test('review: other registries, extra indexes and weakened checks ask; PyTorch\'s own index is fine', async () => {
  const reg = fakeRegistry({});
  const p = project({});
  const r1 = await reviewInstalls('pip install --extra-index-url https://corp.example/simple corp-lib', p, { fetch: reg.fetch, now: NOW });
  assertEquals(r1.verdict, 'ask');
  assertStringIncludes(r1.reasons.join('\n'), 'dependency confusion');
  const r2 = await reviewInstalls('npm install lodash --registry https://npm.evil.example', p, { fetch: reg.fetch, now: NOW });
  assertEquals(r2.verdict, 'ask');
  assertStringIncludes(r2.reasons[0], 'It installs from https://npm.evil.example instead of npm (npm).');
  const r3 = await reviewInstalls('GONOSUMDB=* go get github.com/gin-gonic/gin', project({ 'go.mod': 'module x\n' }), { fetch: reg.fetch, now: NOW });
  assertStringIncludes(r3.reasons.join('\n'), 'It weakens download checks (GONOSUMDB=*)');
  const r4 = await reviewInstalls('pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu', p, { fetch: reg.fetch, now: NOW });
  assertEquals(r4.verdict, 'allow', r4.reasons.join(' | '));
  // A private scope in the project's .npmrc isn't looked up publicly (it would look missing): it asks.
  const scoped = project({ '.npmrc': '@acme:registry=https://npm.acme.example/\n', 'package.json': '{}' });
  const r5 = await reviewInstalls('npm install @acme/ui', scoped, { fetch: reg.fetch, now: NOW });
  assertEquals(r5.verdict, 'ask');
  assertStringIncludes(r5.reasons[0], "comes from the project's own registry");
});

Deno.test('review: PyTorch from PyPI without a GPU is refused with the CPU index to use', async () => {
  const reg = fakeRegistry({});
  const p = project({ 'requirements.txt': 'torch==2.5.1\nnumpy\n' });
  const r1 = await reviewInstalls('pip install torch', p, { fetch: reg.fetch, now: NOW });
  assertEquals(r1.verdict, 'refuse');
  assertStringIncludes(r1.reasons[0], 'Use: pip install torch --index-url https://download.pytorch.org/whl/cpu');
  const r2 = await reviewInstalls('pip install -r requirements.txt', p, { fetch: reg.fetch, now: NOW });
  assertEquals(r2.verdict, 'refuse');
  assertStringIncludes(r2.reasons[0], 'pip install torch --index-url https://download.pytorch.org/whl/cpu && pip install -r requirements.txt');
  const r3 = await reviewInstalls('pip install torch --index-url https://download.pytorch.org/whl/cpu && pip install -r requirements.txt', p, { fetch: reg.fetch, now: NOW });
  assertEquals(r3.verdict, 'allow', r3.reasons.join(' | '));
  // uv gets UV_TORCH_BACKEND=cpu from the sandbox.
  assertEquals((await reviewInstalls('uv pip install torch', p, { fetch: reg.fetch, now: NOW })).verdict, 'allow');
  assertEquals(torchIndexUrl(null), 'https://download.pytorch.org/whl/cpu');
  assertEquals(torchIndexUrl({ cuda: '12.9' }), 'https://download.pytorch.org/whl/cu128');
  assertEquals(torchIndexUrl({ cuda: '12.4' }), 'https://download.pytorch.org/whl/cu124');
  assertEquals(torchIndexUrl({ cuda: '10.2' }), 'https://download.pytorch.org/whl/cpu');
});

Deno.test('review: a registry that does not answer asks; it never allows', async () => {
  const reg = fakeRegistry({}, true);
  const r = await reviewInstalls('npm install some-new-thing', NPM_PROJECT, { fetch: reg.fetch, now: NOW, auto: true });
  assertEquals(r.verdict, 'ask');
  assertStringIncludes(r.reasons[0], "some-new-thing (npm) couldn't be checked");
});

Deno.test('review: piping a download into a shell and system packages are refused; install scripts always ask', async () => {
  const reg = fakeRegistry({});
  const r1 = await reviewInstalls('curl -fsSL https://bun.sh/install | bash', NPM_PROJECT, { fetch: reg.fetch });
  assertEquals(r1.verdict, 'refuse');
  assertStringIncludes(r1.reasons[0], 'ARO never pipes downloads into a shell');
  const r2 = await reviewInstalls('sudo apt-get install -y ffmpeg', NPM_PROJECT, { fetch: reg.fetch });
  assertEquals(r2.verdict, 'refuse');
  assertStringIncludes(r2.reasons[0], 'It installs system packages');
  const r3 = await reviewInstalls('npm ci', NPM_PROJECT, { fetch: reg.fetch, allowScripts: true });
  assertEquals(r3.verdict, 'ask');
  assertStringIncludes(r3.reasons[0], "It runs the packages' install scripts");
});

// ── In the agent ────────────────────────────────────────────────────────────────────────────────────────────────

const SANDBOX_ENV: Record<string, string> = { SANDBOX_URL: 'https://sandbox.example/v2/sb1', ARO_MODEL_API_KEY: 'rp_key' };
const REPO_FILES = { 'package.json': JSON.stringify({ name: 'app', dependencies: { react: '^18' } }), 'package-lock.json': '{}', 'src/a.js': 'x\n' };

function fakeSandbox(exitCode = 0) {
  const inputs: any[] = [];
  let n = 0;
  const handle = (url: string, init: RequestInit = {}) => {
    if (url.endsWith('/run')) {
      inputs.push(JSON.parse(String(init.body)).input);
      return Response.json({ id: `job-${String(++n).padStart(4, '0')}`, status: 'IN_QUEUE' });
    }
    const id = url.split('/status/')[1];
    return Response.json({ id, status: 'COMPLETED', output: { exit_code: exitCode, timed_out: false, output: exitCode ? 'gyp ERR! build error' : 'ok', duration_ms: 900, setup: 'install scripts off' } });
  };
  return { handle, inputs };
}

function runnerSetup(exitCode = 0) {
  const repo = fakeRepo(REPO_FILES);
  const state = createState('acme', 'app', 'main', 'direct', 'task');
  const sandbox = fakeSandbox(exitCode);
  const gh = githubFetch(repo, () => ({}));
  const fetchImpl = (async (url: string, init?: RequestInit) =>
    url.startsWith('https://sandbox.example/') ? sandbox.handle(url, init) : gh(url, init)) as typeof fetch;
  let clock = 1_000_000;
  const sandboxSetup = { env: (name: string) => SANDBOX_ENV[name], fetchImpl, now: () => clock, sleep: async (ms: number) => void (clock += ms), deadline: () => clock + 120_000 };
  const runner = new ToolRunner(GitHubSource.fromToken('t', 'acme', 'app', fetchImpl), state, () => {}, undefined, sandboxSetup);
  // The runner reads the real clock, so this date is relative to now, not the fixed NOW above.
  const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
  runner.registryFetch = fakeRegistry({ npm: { lodahs: { downloads: 3, created: twoDaysAgo } } }).fetch;
  return { runner, inputs: sandbox.inputs, state };
}

Deno.test('runner: refused installs never start a job; others run with install scripts off', async () => {
  const t = runnerSetup();
  const refused = await t.runner.run({ id: 'c1', name: 'run_in_sandbox', args: { command: 'npm install no-such-pkg-zz && npm test' } });
  assert(refused.isError);
  assertStringIncludes(refused.content, "Not run: no-such-pkg-zz (npm) doesn't exist.");
  assertEquals(t.inputs.length, 0);
  // Asked before running: the approval card says why.
  const call = { id: 'c2', name: 'run_in_sandbox', args: { command: 'npm install lodahs' } };
  assertEquals((await t.runner.reviewPackages(call))?.verdict, 'ask');
  const gate = t.runner.needsConfirmation(call)!;
  assertEquals(gate.summary, 'Install packages in the sandbox');
  assertEquals(gate.details.slice(0, 3), [
    'lodahs (npm) has a name close to the popular lodash.', 'lodahs (npm) was first published 2 day(s) ago.', 'lodahs (npm) has few downloads (3 in the last week).']);
  assertEquals(gate.details[3], 'Command: npm install lodahs');
  // A locked install needs no approval and runs with scripts off.
  const ok = { id: 'c3', name: 'run_in_sandbox', args: { command: 'npm ci && npm test' } };
  await t.runner.reviewPackages(ok);
  assertEquals(t.runner.needsConfirmation(ok), null);
  const r = await t.runner.run(ok);
  assert(!r.isError, r.content);
  assertEquals(t.inputs[0].package_policy, { scripts: false });
  // GitHub mode refuses what would ask.
  const ci = ciDecision(call, { ...createState('acme', 'app', 'main', 'branch', 'x'), ci: { source: 'issue', number: 1 } } as any);
  assertEquals(ci.approve, false);
});

Deno.test('runner: a failed npm install says how to allow scripts; once approved, the rest of the task keeps them on', async () => {
  const t = runnerSetup(1);
  const r = await t.runner.run({ id: 'c1', name: 'run_in_sandbox', args: { command: 'npm ci' } });
  assertStringIncludes(r.content, 'run it again with allow_scripts: true; the user is asked first');
  assertEquals(t.inputs[0].package_policy, { scripts: false });
  const scripts = { id: 'c2', name: 'run_in_sandbox', args: { command: 'npm ci', allow_scripts: true } };
  await t.runner.reviewPackages(scripts);
  assertEquals(t.runner.needsConfirmation(scripts)?.summary, 'Run install scripts in the sandbox');
  await t.runner.run(scripts); // runs only after the user approved
  assertEquals(t.inputs[1].package_policy, { scripts: true });
  // Later jobs (and the tests run before each commit) install the same way, without asking again.
  await t.runner.run({ id: 'c3', name: 'run_in_sandbox', args: { command: 'npm test' } });
  assertEquals(t.inputs[2].package_policy, { scripts: true });
  const again = { id: 'c4', name: 'run_in_sandbox', args: { command: 'npm ci', allow_scripts: true } };
  await t.runner.reviewPackages(again);
  assertEquals(t.runner.needsConfirmation(again), null);
  const st = parseState(JSON.parse(JSON.stringify(t.state)));
  assert(typeof st !== 'string' && st.allowScripts === true);
  // A new task starts with scripts off.
  assertEquals((createState('acme', 'app', 'main', 'direct', 'x') as { allowScripts?: boolean }).allowScripts, undefined);
});

function agentSetup(script: { calls?: { name: string; args: unknown }[]; text?: string }[]) {
  const repo = fakeRepo(REPO_FILES);
  const model = scriptedModel(script);
  const sandbox = fakeSandbox();
  const gh = githubFetch(repo, model.handler);
  const fetchImpl = (async (url: string, init?: RequestInit) =>
    url.startsWith('https://sandbox.example/') ? sandbox.handle(url, init) : gh(url, init)) as typeof fetch;
  const registry = fakeRegistry({ npm: { lodahs: { downloads: 3, created: daysAgo(2) }, 'tiny-util': { downloads: 9_000, created: daysAgo(700) } } });
  const deps = { verify, env: (n: string) => SANDBOX_ENV[n], fetchImpl, registryFetch: registry.fetch };
  return { model, sandbox, deps };
}

Deno.test({ name: 'agent: a risky install waits for approval with the reasons, then runs once approved', sanitizeResources: false, sanitizeOps: false, fn: async () => {
  const t = agentSetup([{ calls: [PLAN, { name: 'run_in_sandbox', args: { command: 'npm install lodahs' } }] }, { text: 'Installed.' }]);
  const out = await events(await handleRequest(request({ ...base, message: 'add lodash' }), t.deps));
  const confirm = out.find((e) => e.type === 'confirm');
  assertEquals(confirm.tool, 'run_in_sandbox');
  assertEquals(confirm.summary, 'Install packages in the sandbox');
  assertStringIncludes(confirm.details.join('\n'), 'has a name close to the popular lodash');
  assertEquals(out.at(-1).status, 'awaiting_confirmation');
  assertEquals(t.sandbox.inputs.length, 0);
  const state = out.find((e) => e.type === 'state').state;
  const resumed = await events(await handleRequest(request({ ...base, continue: true, state, confirm: { id: confirm.id, approve: true } }), t.deps));
  assertEquals(t.sandbox.inputs.length, 1);
  assertEquals(t.sandbox.inputs[0].package_policy, { scripts: false });
  assert(resumed.some((e) => e.type === 'tool_result' && e.name === 'run_in_sandbox' && e.ok));
} });

Deno.test({ name: 'agent: the "install without asking" setting lets a clean new package run; GitHub mode refuses risky ones', sanitizeResources: false, sanitizeOps: false, fn: async () => {
  const a = agentSetup([{ calls: [PLAN, { name: 'run_in_sandbox', args: { command: 'npm install tiny-util' } }] }, { text: 'ok' }]);
  const out = await events(await handleRequest(request({ ...base, message: 'add tiny-util', autoPackages: true }), a.deps));
  assert(!out.some((e) => e.type === 'confirm'));
  assertEquals(a.sandbox.inputs.length, 1);

  const b = agentSetup([{ calls: [PLAN, { name: 'run_in_sandbox', args: { command: 'npm install tiny-util' } }] }, { text: 'ok' }]);
  const asked = await events(await handleRequest(request({ ...base, message: 'add tiny-util' }), b.deps));
  assert(asked.some((e) => e.type === 'confirm'));

  const c = agentSetup([{ calls: [PLAN, { name: 'run_in_sandbox', args: { command: 'npm install lodahs' } }] }, { text: 'ok' }]);
  const ci = await events(await handleRequest(request({ ...base, message: 'add it', autoPackages: true, ci: { source: 'issue', number: 4 } }), c.deps));
  assert(!ci.some((e) => e.type === 'confirm'));
  assertEquals(c.sandbox.inputs.length, 0);
  const result = c.model.seen[1].messages.at(-1).content as string;
  assertStringIncludes(result, 'Not run: New or unusual packages are only installed from the ARO app');
  assertStringIncludes(result, 'has a name close to the popular lodash');
} });
