// ARO environments E1 (docs/ARO_ENVIRONMENTS.md 3): the managed tool catalogue, project needs read from repository
// files, and the agent's inspect_environment / provision_tool. The fake sandbox below answers like
// infra/sandbox/handler.py: mode "inspect" returns `environment`, and every `provision` entry comes back in `installs`
// (installed, or failed when its checksum is the bad one).

import { assert, assertEquals, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';
import { catalogLines, findTool, type InstallRecord, pickVersion, provisionEntry, resolveTool, TOOLS } from '../_shared/tooling/catalog.ts';
import { planNeeds, projectNeeds } from '../_shared/tooling/needs.ts';
import { formatResult } from '../_shared/sandbox.ts';
import { ToolRunner, type ToolEvent } from '../aro-agent/tools.ts';
import { createState, parseState } from '../aro-agent/state.ts';
import { GitHubSource } from '../_shared/integrations/source/github.ts';
import { fakeRepo, githubFetch } from './agent_harness.ts';

const BAD_SHA = 'f'.repeat(64);
const ALLOWED_HOSTS = ['nodejs.org', 'go.dev', 'dl.google.com', 'storage.googleapis.com', 'download.blender.org', 'files.pythonhosted.org', 'cmake.org', 'github.com'];

Deno.test('catalogue: every version is an https download from an allowed vendor host with a SHA-256 and a size', () => {
  assert(TOOLS.length >= 7);
  for (const t of TOOLS) {
    assertMatch(t.id, /^[a-z][a-z0-9-]{0,31}$/);
    assertEquals(t.versions.filter((v) => v.default).length, 1, `${t.id} has one default`);
    assert(t.verify.args.length > 0 && t.verify.expect.length > 0, t.id);
    assert(!t.env || !Object.keys(t.env).some((k) => ['PATH', 'HOME', 'LD_PRELOAD'].includes(k)), t.id);
    for (const v of t.versions) {
      const url = new URL(v.url);
      assertEquals(url.protocol, 'https:', v.url);
      assert(ALLOWED_HOSTS.includes(url.host), `${v.url} host`);
      assertMatch(v.sha256, /^[0-9a-f]{64}$/);
      assert(v.size > 0 && v.size <= 2 * 1024 ** 3, `${t.id} ${v.version} size`);
      assert(v.url.includes(v.version) || v.url.includes(encodeURIComponent(v.version)), `${v.url} names ${v.version}`);
    }
  }
});

Deno.test('catalogue: the sandbox handler knows the same hosts and its built-in toolchains are the catalogue defaults', async () => {
  const handler = await Deno.readTextFile(new URL('../../../infra/sandbox/handler.py', import.meta.url));
  const hosts = handler.match(/TOOL_HOSTS = frozenset\(\{([^}]+)\}\)/)![1];
  for (const h of ALLOWED_HOSTS) assertStringIncludes(hosts, `"${h}"`);
  for (const id of ['node', 'go', 'flutter', 'blender']) {
    const v = findTool(id)!.versions.find((x) => x.default)!;
    assertStringIncludes(handler, `"${v.sha256}"`, `${id} checksum in BUILTIN_TOOLS`);
    assertStringIncludes(handler, String(v.size), `${id} size in BUILTIN_TOOLS`);
    assertStringIncludes(handler, v.version, id);
  }
});

Deno.test('catalogue: versions are picked exactly, by prefix, by range or by default', () => {
  const node = findTool('node')!;
  assertEquals(pickVersion(node)?.version, '22.11.0');
  assertEquals(pickVersion(node, 'lts')?.version, '22.11.0');
  assertEquals(pickVersion(node, '20')?.version, '20.20.2');
  assertEquals(pickVersion(node, 'v20.x')?.version, '20.20.2');
  assertEquals(pickVersion(node, '^24.1')?.version, '24.23.0');
  assertEquals(pickVersion(node, '>=18')?.version, '22.11.0'); // the default satisfies it
  assertEquals(pickVersion(node, '24.23.0')?.version, '24.23.0');
  assertEquals(pickVersion(node, '18'), undefined);
  assertEquals(pickVersion(node, 'banana'), undefined);
  assertEquals(pickVersion(findTool('go')!, '>=1.24')?.version, '1.27.4');
  assertEquals(pickVersion(findTool('go')!, 'go1.27')?.version, '1.27.4');
  assertEquals(findTool('golang')?.id, 'go');
  assertEquals(findTool('JDK')?.id, 'java');
});

Deno.test('catalogue: entries are flattened with {version} filled in, {root} left for the sandbox', () => {
  const java = resolveTool('java', '21');
  assert('entry' in java);
  assertEquals(java.entry.version, '21.0.13.1');
  assertEquals(java.entry.env, { JAVA_HOME: '{root}' });
  assertEquals(java.entry.verify.expect, '21.0.13.1');
  const blender = provisionEntry(findTool('blender')!, findTool('blender')!.versions[0]);
  assertEquals(blender.verify, { args: ['{root}/blender', '--version'], expect: 'Blender 4.2.23' });
  assertEquals(blender.path, '/opt/blender');
  const missing = resolveTool('node', '16');
  assert('error' in missing);
  assertStringIncludes(missing.error, 'Available: 22.11.0, 20.20.2, 24.23.0');
  const unknown = resolveTool('erlang');
  assert('error' in unknown);
  assertStringIncludes(unknown.error, "isn't in ARO's tool catalogue");
  assertStringIncludes(catalogLines(), '- node: Node.js, 22.11.0 (default), 20.20.2, 24.23.0');
});

Deno.test('needs: read from version files and manifests, root first, and planned against the catalogue', async () => {
  const files: Record<string, string> = {
    '.nvmrc': 'lts/iron\n',
    'package.json': JSON.stringify({ engines: { node: '>=18' } }),
    'go.mod': 'module x\n\ngo 1.24\n',
    'pyproject.toml': '[project]\nrequires-python = ">=3.10"\n[tool.uv]\n',
    'uv.lock': '',
    'apps/api/pom.xml': '<project><properties><maven.compiler.release>21</maven.compiler.release></properties></project>',
    'apps/mobile/pubspec.yaml': 'name: m\nenvironment:\n  sdk: ">=3.0.0 <4.0.0"\n  flutter: ">=3.22.0"\ndependencies:\n  flutter:\n    sdk: flutter\n',
    'native/CMakeLists.txt': 'cmake_minimum_required(VERSION 3.20)\n',
    'Cargo.toml': '[package]\nname = "x"\n',
    'Dockerfile': 'FROM scratch\n',
    'node_modules/x/package.json': '{"engines":{"node":"16"}}',
    'a/b/c/go.mod': 'go 1.10\n',
  };
  const read: string[] = [];
  const needs = await projectNeeds(Object.keys(files), async (p) => (read.push(p), files[p] ?? null));
  assert(!read.some((p) => p.startsWith('node_modules/') || p.startsWith('a/b/c/')), read.join());
  const by = Object.fromEntries(needs.map((n) => [n.tool, n]));
  assertEquals(by.node, { tool: 'node', version: '20', from: '.nvmrc' }); // the version file wins over engines
  assertEquals(by.go, { tool: 'go', version: '>=1.24', from: 'go.mod' });
  assertEquals(by.python.version, '>=3.10');
  assertEquals(by.uv.tool, 'uv');
  assertEquals(by.java, { tool: 'java', version: '21', from: 'apps/api/pom.xml' });
  assertEquals(by.flutter, { tool: 'flutter', version: '>=3.22.0', from: 'apps/mobile/pubspec.yaml' });
  assertEquals(by.cmake.version, '>=3.20');
  assert(by.rust && by.docker);

  const plans = Object.fromEntries(planNeeds(needs).map((p) => [p.tool, p]));
  assertEquals([plans.node.status, plans.node.entry?.version], ['provision', '20.20.2']);
  assertEquals([plans.go.status, plans.go.entry?.version], ['provision', '1.27.4']);
  assertEquals([plans.java.status, plans.java.entry?.version], ['provision', '21.0.13.1']);
  assertEquals([plans.cmake.status, plans.cmake.entry?.version], ['provision', '4.4.5']);
  assertEquals(plans.flutter.entry?.version, '3.50.1');
  assertEquals(plans.python.status, 'image');
  assertEquals(plans.rust.status, 'missing');
  assertStringIncludes(plans.docker.message, "containers can't be started");
});

Deno.test('needs: .tool-versions, gradle toolchains and a Java version the catalogue lacks', async () => {
  const files: Record<string, string> = {
    '.tool-versions': 'nodejs 24.23.0\njava temurin-17.0.2\n# comment\n',
    'build.gradle.kts': 'java { toolchain { languageVersion.set(JavaLanguageVersion.of(17)) } }',
  };
  const needs = await projectNeeds(Object.keys(files), async (p) => files[p]);
  const plans = Object.fromEntries(planNeeds(needs).map((p) => [p.tool, p]));
  assertEquals(plans.node.entry?.version, '24.23.0');
  assertEquals(plans.java.status, 'missing');
  assertStringIncludes(plans.java.message, "isn't in ARO's catalogue (it has 21.0.13.1)");
});

Deno.test('formatResult: failed installs are named', () => {
  const text = formatResult({
    exit_code: 0, timed_out: false, output: 'ok', duration_ms: 1000, setup: 'java 21.0.13.1 (FAILED)',
    installs: [{ id: 'java', version: '21.0.13.1', status: 'failed', error: 'the download did not match its SHA-256' }],
  }, 'The command');
  assertStringIncludes(text, 'Not installed: java 21.0.13.1 (the download did not match its SHA-256).');
});

// ── The agent's tools ────────────────────────────────────────────────────────────────────────────────────────────

function fakeSandbox() {
  const inputs: any[] = [];
  const outputs = new Map<string, any>();
  let n = 0;
  const installs = (input: any): InstallRecord[] => (input.provision ?? []).map((e: any) => e.sha256 === BAD_SHA
    ? { id: e.id, version: e.version, status: 'failed', verified: false, error: 'the download did not match its SHA-256 (expected ffff…, got 83bf…); nothing was installed' }
    : { id: e.id, version: e.version, name: e.name, source: e.url, sha256: e.sha256, path: `/opt/aro-tools/${e.id}/${e.version}`,
        signature: false, status: 'installed', verified: true, check: e.verify.expect, bytes: e.size, seconds: 3.2 });
  const run = (input: any) => {
    const out: any = { exit_code: 0, timed_out: false, output: input.mode === 'inspect' ? '' : 'ran', duration_ms: 800, setup: '' };
    const recs = installs(input);
    if (recs.length) out.installs = recs;
    if (input.mode === 'inspect') {
      out.environment = {
        os: 'Debian GNU/Linux 12 (bookworm)', kernel: '6.1', arch: 'x86_64', cpus: 4, memory_mb: 8192, disk_free_mb: 20480, gpu: null,
        tools: { python: 'Python 3.12.7', node: 'v22.11.0', git: 'git version 2.39.5', ...Object.fromEntries(recs.filter((r) => r.status !== 'failed').map((r) => [r.id, r.check])) },
        missing: ['rustc', 'cargo', 'docker'], browser: true, place: 'sandbox',
      };
    }
    return out;
  };
  const handle = (url: string, init: RequestInit = {}) => {
    if (url.endsWith('/run')) {
      const body = JSON.parse(String(init.body));
      const id = `job-${String(++n).padStart(4, '0')}`;
      inputs.push(body.input);
      outputs.set(id, run(body.input));
      return Response.json({ id, status: 'IN_QUEUE' });
    }
    const id = url.split('/status/')[1];
    return Response.json({ id, status: 'COMPLETED', output: outputs.get(id) });
  };
  return { handle, inputs };
}

function setup(files: Record<string, string>) {
  const repo = fakeRepo(files);
  const state = createState('acme', 'app', 'main', 'direct', 'task');
  const events: ToolEvent[] = [];
  const saved: { records: InstallRecord[]; jobId: string }[] = [];
  const sandbox = fakeSandbox();
  const gh = githubFetch(repo, () => ({}));
  const fetchImpl = (async (url: string, init?: RequestInit) =>
    url.startsWith('https://sandbox.example/') ? sandbox.handle(url, init) : gh(url, init)) as typeof fetch;
  const vars: Record<string, string> = { SANDBOX_URL: 'https://sandbox.example/v2/sb1', ARO_MODEL_API_KEY: 'k' };
  let clock = 1_000_000;
  const sandboxSetup = { env: (name: string) => vars[name], fetchImpl, now: () => clock, sleep: async (ms: number) => void (clock += ms), deadline: () => clock + 120_000 };
  const source = GitHubSource.fromToken('t', 'acme', 'app', fetchImpl);
  const runner = new ToolRunner(source, state, (e) => events.push(e), undefined, sandboxSetup);
  runner.saveInstalls = async (records, jobId) => void saved.push({ records, jobId });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await runner.run({ id: crypto.randomUUID(), name, args });
    return { text: r.content, error: r.isError === true };
  };
  return { state, events, saved, call, inputs: sandbox.inputs, runner };
}

Deno.test('inspect_environment: the project needs and the sandbox, with the provision_tool call to make', async () => {
  const t = setup({ '.nvmrc': '20\n', 'pom.xml': '<java.version>21</java.version>', 'Cargo.toml': '[package]\n', 'src/a.ts': 'x\n' });
  const r = await t.call('inspect_environment');
  assert(!r.error, r.text);
  assertStringIncludes(r.text, 'Sandbox: Debian GNU/Linux 12 (bookworm), x86_64, 4 CPUs, 8 GB memory, 20 GB free disk, no GPU.');
  assertStringIncludes(r.text, 'node (v22.11.0)');
  assertStringIncludes(r.text, 'Not installed: rustc, cargo, docker');
  assertStringIncludes(r.text, '- node 20 (.nvmrc): Node.js 20.20.2 (the project asks for 20): in the catalogue → provision_tool {"tool":"node","version":"20.20.2"}');
  assertStringIncludes(r.text, '- java 21 (pom.xml)');
  assertStringIncludes(r.text, "- rust (Cargo.toml): Rust: it isn't in ARO's catalogue yet");
  assertEquals(t.inputs.map((i) => i.mode), ['inspect']);
  const ev = t.events.find((e) => e.type === 'environment') as Extract<ToolEvent, { type: 'environment' }>;
  assertEquals(ev.environment?.cpus, 4);
  assertEquals(ev.needs?.map((n) => [n.tool, n.status]), [['node', 'provision'], ['rust', 'missing'], ['java', 'provision']]);
  // Project files only: no sandbox job.
  const r2 = await t.call('inspect_environment', { sandbox: false });
  assert(!r2.text.includes('Sandbox:'), r2.text);
  assertEquals(t.inputs.length, 1);
});

Deno.test('provision_tool: installs a catalogue version, checks it, and every later sandbox job gets it', async () => {
  const t = setup({ '.nvmrc': '20\n', 'package.json': '{"scripts":{"test":"node t.js"}}' });
  const r = await t.call('provision_tool', { tool: 'node', version: '20', reason: '.nvmrc asks for Node 20' });
  assert(!r.error, r.text);
  assertStringIncludes(r.text, 'Node.js 20.20.2 is installed (download checked against its SHA-256; check: v20.20.2)');
  assertEquals(t.state.envTools, [{ id: 'node', version: '20.20.2' }]);
  assertEquals(t.inputs[0].mode, 'inspect');
  assertEquals(t.inputs[0].provision[0].sha256, findTool('node')!.versions.find((v) => v.version === '20.20.2')!.sha256);
  assertEquals(t.saved.map((s) => [s.jobId, s.records[0].status]), [['job-0001', 'installed']]);
  const ev = t.events.filter((e) => e.type === 'environment') as Extract<ToolEvent, { type: 'environment' }>[];
  assertEquals(ev.length, 1);
  assertEquals(ev[0].installs?.[0], { id: 'node', version: '20.20.2', name: 'Node.js', status: 'installed', verified: true, check: 'v20.20.2', seconds: 3.2 });

  const run = await t.call('run_in_sandbox', { command: 'npm test' });
  assert(!run.error, run.text);
  assertEquals(t.inputs[1].mode, 'repo');
  assertEquals(t.inputs[1].provision.map((e: any) => `${e.id} ${e.version}`), ['node 20.20.2']);
  assertEquals(t.saved.length, 2);
  // Python scripts get it too; a second tool is added beside the first, the same tool replaces its version.
  await t.call('run_python', { code: 'print(1)' });
  assertEquals(t.inputs[2].provision.length, 1);
  await t.call('provision_tool', { tool: 'java', reason: 'pom.xml' });
  await t.call('provision_tool', { tool: 'node', version: '24', reason: 'try 24' });
  assertEquals(t.state.envTools, [{ id: 'java', version: '21.0.13.1' }, { id: 'node', version: '24.23.0' }]);
  const removed = await t.call('provision_tool', { tool: 'java', reason: 'not needed', remove: true });
  assertStringIncludes(removed.text, 'java will no longer be installed');
  assertEquals(t.state.envTools, [{ id: 'node', version: '24.23.0' }]);
});

Deno.test('provision_tool: unknown tools and versions are refused without a sandbox job', async () => {
  const t = setup({ 'a.txt': 'x\n' });
  const a = await t.call('provision_tool', { tool: 'erlang', reason: 'x' });
  assertStringIncludes(a.text, "erlang isn't in ARO's tool catalogue");
  const b = await t.call('provision_tool', { tool: 'node', version: '16', reason: 'x' });
  assertStringIncludes(b.text, "Node.js 16 isn't in the catalogue");
  assertEquals(t.inputs.length, 0);
  assertEquals(t.state.envTools ?? [], []);
});

Deno.test('provision_tool: a failed install is not added, and is recorded', async () => {
  const t = setup({ 'a.txt': 'x\n' });
  const node = findTool('node')!;
  const real = node.versions[0].sha256;
  node.versions[0].sha256 = BAD_SHA; // what a tampered download looks like to the sandbox
  try {
    const r = await t.call('provision_tool', { tool: 'node', reason: 'x' });
    assertStringIncludes(r.text, 'could not be installed: the download did not match its SHA-256');
    assertStringIncludes(r.text, 'It was not added');
  } finally {
    node.versions[0].sha256 = real;
  }
  assertEquals(t.state.envTools ?? [], []);
  assertEquals(t.saved[0].records[0].status, 'failed');
});

Deno.test('state: provisioned tools keep only an id and a version (downloads always come from the catalogue)', () => {
  const st = parseState({
    ...createState('acme', 'app', 'main', 'direct', 'task'),
    envTools: [
      { id: 'node', version: '20.20.2', url: 'https://evil.example/node.tgz', sha256: 'x' },
      { id: 'Bad;id', version: '1' }, { id: 'go', version: '1.27.4' }, { id: 'java', version: '21.0.13.1' },
      { id: 'cmake', version: '4.4.5' }, { id: 'uv', version: '0.13.10' },
    ],
  });
  assert(typeof st !== 'string', String(st));
  assertEquals(st.envTools, [{ id: 'node', version: '20.20.2' }, { id: 'go', version: '1.27.4' }, { id: 'java', version: '21.0.13.1' }, { id: 'cmake', version: '4.4.5' }]);
});

Deno.test('provision: a stored version no longer in the catalogue is dropped from jobs', async () => {
  const t = setup({ 'a.txt': 'x\n' });
  t.state.envTools = [{ id: 'node', version: '18.0.0' }, { id: 'go', version: '1.27.4' }];
  await t.call('run_in_sandbox', { command: 'go version' });
  assertEquals(t.inputs[0].provision.map((e: any) => e.id), ['go']);
});

// ── The database record (migration 20270102000000_aro_env_installs.sql) ─────────────────────────────────────────

Deno.test({ name: 'install records: one row per tool, downloads and failures audited, bad rows skipped', sanitizeResources: false, sanitizeOps: false, fn: async () => {
  const { testDb } = await import('./pg.ts');
  const db = await testDb();
  const { installSaver } = await import('../_shared/tooling/installs.ts');
  const user = `env-${crypto.randomUUID()}`;
  const save = installSaver(db, user, () => 'session-1');
  const node = resolveTool('node', '20');
  assert('entry' in node);
  await save([
    { id: 'node', version: '20.20.2', name: 'Node.js', source: node.entry.url, sha256: node.entry.sha256, status: 'installed', verified: true, check: 'v20.20.2', seconds: 3.1 },
    { id: 'go', version: '1.23.3', status: 'present', verified: true, sha256: findTool('go')!.versions[0].sha256 },
    { id: 'java', version: '21.0.13.1', status: 'failed', verified: false, error: 'the download did not match its SHA-256' },
    { id: 'Bad;id', version: '1', status: 'installed' } as InstallRecord,
    { id: 'uv', version: '0.13.10', status: 'installed', source: 'http://not-https.example/uv', sha256: 'nope' },
  ], 'job-1');
  const rows = await db.rpc<any[]>('aro_env_installs_list', { p_user: user, p_filter: {} });
  assertEquals(rows.map((r) => [r.tool, r.status]).sort(), [['go', 'present'], ['java', 'failed'], ['node', 'installed'], ['uv', 'installed']]);
  const uv = rows.find((r) => r.tool === 'uv');
  assertEquals([uv.source, uv.sha256], [null, null]);
  assertEquals(rows.find((r) => r.tool === 'node').detail.check, 'v20.20.2');
  const audit = await db.rpc<any[]>('aro_audit_list', { p_user: user, p_filter: {} });
  assertEquals(audit.map((a) => [a.action, a.target]).sort(), [['env.install', 'java 21.0.13.1'], ['env.install', 'node 20.20.2'], ['env.install', 'uv 0.13.10']]);
  assertEquals(audit.find((a) => a.target === 'node 20.20.2').detail.sha256, node.entry.sha256);
} });
