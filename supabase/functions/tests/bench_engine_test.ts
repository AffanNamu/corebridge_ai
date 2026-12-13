import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { benchModels, type Candidate, costOf, reportMarkdown, summarize, type TaskResult } from '../aro-jobs/bench_engine.ts';
import { BENCH_TASKS } from '../aro-jobs/bench_tasks.ts';
import type { JobContext, JobInput, StepResult } from '../aro-jobs/engines.ts';
import { fakeRepo } from '../_shared/fake_github.ts';
import { PLAN, scriptedModel } from './agent_harness.ts';

const env = (name: string) => ({ BENCH_TEST_KEY: 'sk-test' } as Record<string, string>)[name];
const custom: Candidate = {
  provider: 'custom', model: 'tiny-coder', label: 'Tiny', base_url: 'https://models.example/v1', key_env: 'BENCH_TEST_KEY',
  price: { input: 1, cached_input: 0.1, output: 5 },
};

/** A model that answers from a script and reports usage like an OpenAI-compatible API. */
function model(script: Parameters<typeof scriptedModel>[0]) {
  const m = scriptedModel(script);
  const urls: string[] = [];
  const keys: string[] = [];
  const fetchImpl = (async (input: string, init: RequestInit = {}) => {
    urls.push(String(input));
    keys.push(new Headers(init.headers).get('authorization') ?? '');
    const reply: any = m.handler(JSON.parse(String(init.body)));
    reply.usage = { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 400 } };
    return Response.json(reply);
  }) as typeof fetch;
  return { fetchImpl, urls, keys, seen: m.seen };
}

async function runJob(input: Record<string, unknown>, fetchImpl: typeof fetch): Promise<StepResult & { kind: 'done' }> {
  const engine = benchModels(env);
  assertEquals(engine.validate(input), null);
  let job: JobInput = { id: 'j1', userId: 'admin', input, step: engine.firstStep, stepState: {}, attempt: 1, maxAttempts: 3 };
  const ctx = { endpoints: [], web: {} as JobContext['web'], timeLeft: () => 140_000, fetchImpl } as JobContext;
  for (let i = 0; i < 30; i++) {
    const r = await engine.step(job, ctx);
    if (r.kind === 'done') return r;
    assertEquals(r.kind, 'continue');
    if (r.kind !== 'continue') throw new Error('unexpected');
    job = { ...job, step: r.step, stepState: JSON.parse(JSON.stringify(r.stepState)) }; // saved between steps
  }
  throw new Error('the bench never finished');
}

Deno.test('model tests are admin input: bad models, addresses and secrets are refused', () => {
  const v = (input: unknown) => benchModels(env).validate(input as Record<string, unknown>);
  assertStringIncludes(String(v({})), 'at least one model');
  assertStringIncludes(String(v({ candidates: [{ provider: 'nope' }] })), 'provider must be');
  assertStringIncludes(String(v({ candidates: [{ ...custom, key_env: 'SUPABASE_SERVICE_ROLE_KEY' }] })), 'BENCH_');
  assertStringIncludes(String(v({ candidates: [{ ...custom, base_url: 'http://models.example/v1' }] })), 'public https');
  assertStringIncludes(String(v({ candidates: [{ ...custom, base_url: 'https://169.254.169.254/v1' }] })), 'public https');
  assertStringIncludes(String(v({ candidates: Array(7).fill(custom) })), 'at most 6');
  assertStringIncludes(String(v({ candidates: [custom], tasks: ['hack'] })), 'tasks must be');
  assertEquals(v({ candidates: [{ provider: 'openrouter', model: 'anthropic/claude-haiku-5-5' }, { provider: 'aro', usd_per_second: 0.0004 }] }), null);
});

Deno.test('every task check passes on a correct answer and fails on the untouched project', () => {
  const solved: Record<string, Record<string, string>> = {
    'fix-bug': { 'src/cart.js': 'export function cartTotal(items) {\n  let total = 0;\n  for (let i = 0; i < items.length; i++) total += items[i].price * items[i].qty;\n  return total;\n}\n' },
    readme: { 'README.md': '# tidy-notes\n\nA small notes app.\n\n## Install\n\n```\nnpm install\n```\n\n## Run\n\n```\nnpm run dev\n```\n\n## Test\n\n```\nnpm test\n```\n\nBuild for production with npm run build. The app shows your notes in the page.\n' },
    rename: {
      'src/api.ts': 'export async function fetchUser(id: string) {}\n',
      'src/profile.ts': "import { fetchUser } from './api';\nfetchUser('a');\n",
      'src/admin.ts': "import { fetchUser } from './api';\nfetchUser('a'); fetchUser('b');\n",
    },
    'add-function': {
      'utils/text.py': 'import re\n\ndef word_count(text):\n    return len(text.split())\n\ndef slugify(text):\n    return re.sub(r"[^a-z0-9-]", "", text.lower().replace(" ", "-"))\n',
      'tests/test_text.py': 'from utils.text import slugify\n\ndef test_slugify():\n    assert slugify("Hello World!") == "hello-world"\n',
    },
    config: { 'config/app.json': '{"port": 8080, "host": "0.0.0.0"}', 'docs/DEPLOY.md': '# Deploy\n\nThe server listens on port 8080.\n' },
  };
  for (const task of BENCH_TASKS) {
    const untouched = task.check({ files: task.files, base: task.files, text: '', commits: 0 });
    assert(!untouched.pass, `${task.id} passes without any work`);
    if (task.id === 'explain') {
      assert(task.check({ files: task.files, base: task.files, text: 'This is a small Express to-do API: GET /todos lists them, POST /todos adds one.', commits: 0 }).pass);
      assert(!task.check({ files: task.files, base: task.files, text: 'A to-do API built with Express that stores todos.', commits: 1 }).pass, 'changing code fails');
      continue;
    }
    const files = { ...task.files, ...solved[task.id] };
    const verdict = task.check({ files, base: task.files, text: 'Done.', commits: 1 });
    assert(verdict.pass, `${task.id}: ${verdict.why}`);
  }
});

Deno.test('a full test run: the real agent works in a fake repository, and tokens, time and cost are counted', async () => {
  const m = model([
    { calls: [{ name: 'read_file', args: { path: 'src/cart.js' } }] },
    { text: 'The loop skips index 0.', calls: [PLAN, { name: 'edit_file', args: { path: 'src/cart.js', old_text: 'let i = 1', new_text: 'let i = 0' } }] },
    { calls: [{ name: 'commit_and_push', args: { message: 'Count the first cart item' } }] },
    { text: 'Fixed: the cart total now counts the first item.' },
  ]);
  const done = await runJob({ candidates: [custom], tasks: ['fix-bug'] }, m.fetchImpl);
  const [r] = done.output.results as TaskResult[];
  assertEquals(r.candidate, 'Tiny');
  assertEquals(r.passed, true, r.why + ' ' + r.errors.join(' / '));
  assertEquals(r.finished, true);
  assert(r.calls >= 4, `model calls counted (${r.calls})`);
  assertEquals(r.tokens.input, r.calls * 1000);
  assertEquals(r.tokens.cached, r.calls * 400);
  // 600 fresh input at $1/M + 400 cached at $0.10/M + 100 output at $5/M, per call.
  assert(Math.abs(r.cost_usd! - r.calls * (600 * 1 + 400 * 0.1 + 100 * 5) / 1e6) < 1e-12);

  // Calls went to the candidate's address with the key from its Supabase secret, never anywhere else.
  assert(m.urls.every((u) => u === 'https://models.example/v1/chat/completions'), m.urls.join(', '));
  assert(m.keys.every((k) => k === 'Bearer sk-test'));
  assertStringIncludes(String(done.output.report), '| Tiny | 1/1 | 1/1 |');
  assertEquals(done.asset?.version.mime, 'text/markdown');
});

Deno.test('a question with no code change passes; a missing secret is reported, not crashed', async () => {
  const m = model([{ text: 'This project is a small Express to-do API: GET /todos lists to-dos and POST /todos adds one.' }]);
  const missing: Candidate = { provider: 'openrouter', model: 'some/model' };
  const done = await runJob({ candidates: [custom, missing], tasks: ['explain'] }, m.fetchImpl);
  const results = done.output.results as TaskResult[];
  assertEquals(results[0].passed, true, results[0].why);
  assertEquals(results[1].passed, false);
  assertStringIncludes(results[1].errors[0], 'BENCH_OPENROUTER_KEY');
});

Deno.test('costs: known prices, provider-reported costs, GPU time for ARO, and plan maths', () => {
  const u = { calls: 2, input: 2_000_000, cached: 1_000_000, output: 100_000, reported: 0.5, reportedCalls: 2, modelMs: 30_000, httpErrors: 0 };
  // Opus 5.5 list price: 1M fresh at $4 + 1M cached at $0.20 + 0.1M out at $20.
  assertEquals(costOf({ provider: 'anthropic', model: 'claude-opus-5-5' }, u), 4 + 0.2 + 2);
  // An unknown cached price counts as full input price.
  assertEquals(costOf({ provider: 'anthropic', model: 'claude-haiku-5-5' }, u), 0.2 + 0.05);
  assertEquals(costOf({ provider: 'openrouter', model: 'x/y' }, u), 0.5);
  assertEquals(costOf({ provider: 'openrouter', model: 'x/y' }, { ...u, reportedCalls: 1 }), null, 'partly reported is unknown');
  assertEquals(costOf({ provider: 'aro', usd_per_second: 0.001 }, u), 0.03);
  assertEquals(costOf({ provider: 'aro' }, u), null);

  const r = (cost: number | null, passed: boolean): TaskResult => ({
    candidate: 'M', task: 't', finished: true, passed, why: '', rounds: 1, model_seconds: 10, calls: 1,
    tokens: { input: 0, cached: 0, output: 0 }, cost_usd: cost, tool_errors: 0, errors: [],
  });
  const settings = { plan_usd: 10, fees: 0.15, margin: 0.5 };
  const [s] = summarize([r(0.02, true), r(0.04, false)], settings);
  assertEquals(s.passed, 1);
  assertEquals(s.avg_cost_usd, 0.03);
  assertEquals(s.cost_per_pass_usd, 0.06);
  assertEquals(s.tasks_per_month, Math.floor((10 * 0.85 * 0.5) / 0.03)); // $4.25 for the model → 141 tasks
  assertEquals(summarize([r(null, true)], settings)[0].tasks_per_month, null);
  assertStringIncludes(reportMarkdown([r(0.02, true)], settings), 'leaves $4.25 a month');
});

Deno.test('the fake repository keeps working after being saved and loaded (job steps)', () => {
  const repo = JSON.parse(JSON.stringify(fakeRepo({ 'a.txt': 'x' })));
  assertEquals(repo.branches.main, 'c0');
  assertEquals(repo.commits.c0.tree['a.txt'], 'x');
});
