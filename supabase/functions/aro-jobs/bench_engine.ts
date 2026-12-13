// Model test bench (docs/MODEL_BENCH.md): runs the real ARO Code agent on small made-up projects with each
// candidate model, and reports how many tasks it got right, how long they took and what they cost, plus how
// many tasks a monthly plan can include at a chosen profit. Admin only.
//
// Safe by design: the repository is an in-memory fake (_shared/fake_github.ts), so no real code is read and
// nothing is pushed; the agent gets no sandbox, web search, storage or database; model keys come from Supabase
// secrets named BENCH_*; nothing the model writes is ever run. Each job step runs one agent round and saves
// where it got to, so a long test survives restarts.

import { fakeGitHubFetch, type FakeRepo, fakeRepo, filesAt } from '../_shared/fake_github.ts';
import { readSseData } from '../_shared/http.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import { handleRequest } from '../aro-agent/handler.ts';
import { BENCH_TASK_IDS, BENCH_TASKS, type BenchTask } from './bench_tasks.ts';
import type { JobContext, JobEngine, JobInput, StepResult } from './engines.ts';

export const BENCH_ENGINE_ID = 'bench.models';

type Env = (name: string) => string | undefined;

/** USD per million tokens. */
export interface Price {
  input: number;
  cached_input?: number;
  output: number;
}

export interface Candidate {
  provider: 'openrouter' | 'agentrouter' | 'anthropic' | 'custom' | 'aro';
  model?: string;
  label?: string;
  /** custom only: an OpenAI-compatible https address. */
  base_url?: string;
  /** custom only: the Supabase secret holding its key (BENCH_…). */
  key_env?: string;
  price?: Price;
  /** ARO 1.5 on RunPod is billed by GPU time, not tokens. */
  usd_per_second?: number;
}

interface Preset {
  baseUrl: string;
  keyEnv: string;
  kind: 'openai' | 'anthropic';
  provider: Endpoint['provider'];
  extraBody?: Record<string, unknown>;
}

const PRESETS: Record<'openrouter' | 'agentrouter' | 'anthropic', Preset> = {
  // OpenRouter reports what each call cost when asked (usage.include).
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', keyEnv: 'BENCH_OPENROUTER_KEY', kind: 'openai', provider: 'openai', extraBody: { usage: { include: true } } },
  agentrouter: { baseUrl: 'https://agentrouter.org/v1', keyEnv: 'BENCH_AGENTROUTER_KEY', kind: 'openai', provider: 'openai' },
  anthropic: { baseUrl: 'https://api.anthropic.com/v1', keyEnv: 'BENCH_ANTHROPIC_KEY', kind: 'anthropic', provider: 'claude' },
};

/** Anthropic's list prices (USD per million tokens), used when the test doesn't give one. */
const KNOWN_PRICES: Record<string, Price> = {
  'claude-opus-5-5': { input: 4, cached_input: 0.2, output: 20 },
  'claude-sonnet-5-5': { input: 2, cached_input: 0.1, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
};

const MAX_CANDIDATES = 6;
const MAX_ROUNDS = 8;
const KEY_ENV = /^BENCH_[A-Z0-9_]{1,40}$/;

export interface BenchSettings {
  /** Monthly plan price in USD (default 10). */
  plan_usd: number;
  /** Share lost to app stores and payment fees (default 0.15). */
  fees: number;
  /** Share of the plan kept as profit (default 0.5). */
  margin: number;
}

function settings(input: Record<string, any>): BenchSettings {
  const n = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && v >= lo && v <= hi ? v : d);
  return { plan_usd: n(input.plan_usd, 10, 0.5, 1000), fees: n(input.fees, 0.15, 0, 0.6), margin: n(input.margin, 0.5, 0, 0.95) };
}

const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1000;

function candidateProblem(c: any): string | null {
  if (!c || typeof c !== 'object') return 'Each model to test must be an object.';
  if (!['openrouter', 'agentrouter', 'anthropic', 'custom', 'aro'].includes(c.provider)) {
    return 'provider must be openrouter, agentrouter, anthropic, custom or aro.';
  }
  if (c.provider !== 'aro' && (typeof c.model !== 'string' || !/^[\w.:/@-]{1,120}$/.test(c.model))) return 'Give each model its name, e.g. anthropic/claude-haiku-5-5.';
  if (c.label !== undefined && (typeof c.label !== 'string' || c.label.length > 60)) return 'A label is at most 60 characters.';
  if (c.provider === 'custom') {
    let url: URL;
    try {
      url = new URL(String(c.base_url));
    } catch {
      return 'A custom model needs base_url (https).';
    }
    if (url.protocol !== 'https:' || /^(localhost|127\.|10\.|192\.168\.|169\.254\.|\[)/.test(url.hostname) || /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)) {
      return 'base_url must be a public https address.';
    }
    if (typeof c.key_env !== 'string' || !KEY_ENV.test(c.key_env)) return 'key_env must name a Supabase secret that starts with BENCH_.';
  }
  if (c.price !== undefined && (!isNum(c.price?.input) || !isNum(c.price?.output) || (c.price.cached_input !== undefined && !isNum(c.price.cached_input)))) {
    return 'price needs input and output in USD per million tokens (cached_input optional).';
  }
  if (c.usd_per_second !== undefined && !isNum(c.usd_per_second)) return 'usd_per_second must be a number.';
  return null;
}

export function labelOf(c: Candidate): string {
  return c.label?.trim() || (c.provider === 'aro' ? 'ARO 1.5' : `${c.model} (${c.provider})`);
}

/** The endpoint for a candidate, or why it can't run here. */
export function endpointFor(c: Candidate, env: Env, aro: Endpoint[]): Endpoint[] | string {
  if (c.provider === 'aro') return aro.length ? aro : 'ARO 1.5 is not set up on the server.';
  const preset = c.provider === 'custom'
    ? { baseUrl: String(c.base_url).replace(/\/+$/, ''), keyEnv: String(c.key_env), kind: 'openai' as const, provider: 'openai' as const }
    : PRESETS[c.provider];
  const key = env(preset.keyEnv)?.trim();
  if (!key) return `Add the Supabase secret ${preset.keyEnv} first.`;
  return [{
    provider: preset.provider,
    kind: preset.kind,
    baseUrl: preset.baseUrl,
    apiKey: key,
    model: String(c.model),
    servedBy: c.provider,
    ...('extraBody' in preset && preset.extraBody ? { extraBody: preset.extraBody } : {}),
  }];
}

export interface Usage {
  calls: number;
  input: number;
  cached: number;
  output: number;
  /** Cost reported by the provider (OpenRouter), when every call reported one. */
  reported: number;
  reportedCalls: number;
  modelMs: number;
  httpErrors: number;
}

const emptyUsage = (): Usage => ({ calls: 0, input: 0, cached: 0, output: 0, reported: 0, reportedCalls: 0, modelMs: 0, httpErrors: 0 });

/** Wraps the network so every model call's time and tokens are counted. */
export function metered(passThrough: typeof fetch, usage: Usage, now: () => number): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const started = now();
    const res = await passThrough(input as string, init);
    usage.calls++;
    usage.modelMs += now() - started;
    if (!res.ok) usage.httpErrors++;
    const data = await res.clone().json().catch(() => null);
    const u = data?.usage;
    if (u) {
      if (typeof u.prompt_tokens === 'number') {
        usage.input += u.prompt_tokens;
        usage.cached += u.prompt_tokens_details?.cached_tokens ?? 0;
        usage.output += u.completion_tokens ?? 0;
      } else {
        const cached = u.cache_read_input_tokens ?? 0;
        usage.input += (u.input_tokens ?? 0) + cached + (u.cache_creation_input_tokens ?? 0);
        usage.cached += cached;
        usage.output += u.output_tokens ?? 0;
      }
      if (typeof u.cost === 'number') {
        usage.reported += u.cost;
        usage.reportedCalls++;
      }
    }
    return res;
  }) as typeof fetch;
}

/** USD for one task, or null when the price is unknown. Unknown cached prices count as full price (never under-estimates). */
export function costOf(c: Candidate, u: Usage): number | null {
  if (c.provider === 'aro') return isNum(c.usd_per_second) ? (u.modelMs / 1000) * c.usd_per_second! : null;
  const price = c.price ?? KNOWN_PRICES[String(c.model)];
  if (price) {
    const cachedPrice = price.cached_input ?? price.input;
    return ((u.input - u.cached) * price.input + u.cached * cachedPrice + u.output * price.output) / 1e6;
  }
  if (u.calls > 0 && u.reportedCalls === u.calls) return u.reported;
  return null;
}

export interface TaskResult {
  candidate: string;
  task: string;
  finished: boolean;
  passed: boolean;
  why: string;
  rounds: number;
  model_seconds: number;
  calls: number;
  tokens: { input: number; cached: number; output: number };
  cost_usd: number | null;
  tool_errors: number;
  errors: string[];
}

interface Current {
  repo: FakeRepo;
  state?: unknown;
  confirm?: Record<string, unknown>;
  answer?: Record<string, unknown>;
  round: number;
  usage: Usage;
  text: string;
  toolErrors: number;
  errors: string[];
  workBranch?: string;
}

interface BenchState {
  items: { c: number; t: string }[];
  i: number;
  cur?: Current;
  results: TaskResult[];
}

function plan(input: Record<string, any>): BenchState {
  const tasks: string[] = Array.isArray(input.tasks) && input.tasks.length ? input.tasks : BENCH_TASK_IDS;
  const items: BenchState['items'] = [];
  (input.candidates as Candidate[]).forEach((_, c) => tasks.forEach((t) => items.push({ c, t })));
  return { items, i: 0, results: [] };
}

function choiceOf(option: unknown): string {
  if (typeof option === 'string') return option;
  if (option && typeof option === 'object' && 'label' in option) return String((option as { label: unknown }).label);
  return 'Yes';
}

/** One agent round for the current task; updates `cur`. Returns the round's final status. */
async function round(task: BenchTask, endpoints: Endpoint[], cur: Current, budgetMs: number, passThrough: typeof fetch, now: () => number) {
  const body: Record<string, unknown> = {
    provider: 'openai',
    model: endpoints[0].model,
    apiKey: 'bench',
    githubToken: 'bench',
    repo: { owner: cur.repo.owner, name: cur.repo.name },
    pushMode: 'branch',
    ...(cur.round === 0 ? { message: task.message } : { continue: true, state: cur.state }),
    ...(cur.confirm ? { confirm: cur.confirm } : {}),
    ...(cur.answer ? { answer: cur.answer } : {}),
  };
  cur.confirm = undefined;
  cur.answer = undefined;
  const res = await handleRequest(
    new Request('http://bench/aro-agent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    {
      verify: () => Promise.resolve({ uid: 'bench' }),
      env: (name) => (name === 'AGENT_TIME_BUDGET_MS' ? String(budgetMs) : undefined),
      db: null,
      storage: null,
      endpoints,
      now,
      fetchImpl: fakeGitHubFetch(cur.repo, metered(passThrough, cur.usage, now)),
    },
  );
  cur.round++;
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({}));
    cur.errors.push(String(err.error ?? `agent answered ${res.status}`));
    return 'error';
  }
  let status = 'error';
  for await (const payload of readSseData(res.body)) {
    if (payload === '[DONE]') continue;
    let e: any;
    try {
      e = JSON.parse(payload);
    } catch {
      continue;
    }
    switch (e.type) {
      case 'text':
        if (typeof e.text === 'string' && e.text.trim()) cur.text = e.text.trim();
        break;
      case 'tool_result':
        if (e.ok === false) cur.toolErrors++;
        break;
      case 'error':
        cur.errors.push(String(e.message ?? 'error').slice(0, 300));
        break;
      case 'commit':
        if (typeof e.branch === 'string') cur.workBranch = e.branch;
        break;
      case 'confirm':
        // Everything happens in the fake repository, so the bench approves (as a user would).
        cur.confirm = { id: e.id, approve: true };
        break;
      case 'question': {
        const options = Array.isArray(e.options) ? e.options : [];
        const pick = options[typeof e.recommended === 'number' ? e.recommended : 0] ?? options[0];
        cur.answer = { id: e.id, choice: choiceOf(pick) };
        break;
      }
      case 'state':
        cur.state = e.state;
        if (typeof e.state?.workBranch === 'string') cur.workBranch = e.state.workBranch;
        break;
      case 'done':
        status = String(e.status ?? 'error');
        break;
    }
  }
  return status;
}

function finish(task: BenchTask, c: Candidate, cur: Current, finished: boolean): TaskResult {
  const base = filesAt(cur.repo, 'main');
  const branch = cur.workBranch && cur.repo.branches[cur.workBranch] ? cur.workBranch : 'main';
  const files = filesAt(cur.repo, branch);
  const commits = Object.keys(cur.repo.commits).length - 1;
  const verdict = finished ? task.check({ files, base, text: cur.text, commits }) : { pass: false, why: 'did not finish' };
  return {
    candidate: labelOf(c),
    task: task.id,
    finished,
    passed: verdict.pass,
    why: verdict.why,
    rounds: cur.round,
    model_seconds: Math.round(cur.usage.modelMs / 100) / 10,
    calls: cur.usage.calls,
    tokens: { input: cur.usage.input, cached: cur.usage.cached, output: cur.usage.output },
    cost_usd: costOf(c, cur.usage),
    tool_errors: cur.toolErrors,
    errors: cur.errors.slice(0, 5),
  };
}

export interface CandidateSummary {
  candidate: string;
  tasks: number;
  passed: number;
  finished: number;
  avg_seconds: number;
  avg_cost_usd: number | null;
  cost_per_pass_usd: number | null;
  tool_errors: number;
  errors: number;
  /** Tasks a month the plan can include at the chosen profit, from the average cost. */
  tasks_per_month: number | null;
}

export function summarize(results: TaskResult[], s: BenchSettings): CandidateSummary[] {
  const by = new Map<string, TaskResult[]>();
  for (const r of results) by.set(r.candidate, [...(by.get(r.candidate) ?? []), r]);
  const budget = s.plan_usd * (1 - s.fees) * (1 - s.margin);
  return [...by.entries()].map(([candidate, rs]) => {
    const costs = rs.map((r) => r.cost_usd);
    const known = costs.every((x) => x !== null);
    const total = known ? (costs as number[]).reduce((a, b) => a + b, 0) : null;
    const passed = rs.filter((r) => r.passed).length;
    const avg = total === null ? null : total / rs.length;
    return {
      candidate,
      tasks: rs.length,
      passed,
      finished: rs.filter((r) => r.finished).length,
      avg_seconds: Math.round((rs.reduce((a, r) => a + r.model_seconds, 0) / rs.length) * 10) / 10,
      avg_cost_usd: avg,
      cost_per_pass_usd: total === null || !passed ? null : total / passed,
      tool_errors: rs.reduce((a, r) => a + r.tool_errors, 0),
      errors: rs.reduce((a, r) => a + r.errors.length, 0),
      tasks_per_month: avg === null ? null : avg === 0 ? null : Math.floor(budget / avg),
    };
  });
}

const usd = (v: number | null) => (v === null ? 'unknown' : v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(3)}`);

export function reportMarkdown(results: TaskResult[], s: BenchSettings): string {
  const rows = summarize(results, s);
  const budget = s.plan_usd * (1 - s.fees) * (1 - s.margin);
  const lines = [
    '# ARO Code model test',
    '',
    `Each model did the same ${rows[0]?.tasks ?? 0} tasks on made-up projects. "Right" means the automatic check passed.`,
    '',
    '| Model | Right | Finished | Avg time | Avg cost per task | Cost per right task | Tasks a month on the plan |',
    '|---|---|---|---|---|---|---|',
    ...rows.map((r) =>
      `| ${r.candidate} | ${r.passed}/${r.tasks} | ${r.finished}/${r.tasks} | ${r.avg_seconds}s | ${usd(r.avg_cost_usd)} | ${usd(r.cost_per_pass_usd)} | ${r.tasks_per_month ?? 'unknown'} |`
    ),
    '',
    `**Plan maths:** a $${s.plan_usd} plan, minus ${Math.round(s.fees * 100)}% store and payment fees, keeping ${Math.round(s.margin * 100)}% as profit, ` +
    `leaves $${budget.toFixed(2)} a month for the model. "Tasks a month" is that divided by the average cost per task.`,
    '',
    '## Task by task',
    '',
    '| Model | Task | Result | Time | Cost | Tool errors |',
    '|---|---|---|---|---|---|',
    ...results.map((r) =>
      `| ${r.candidate} | ${r.task} | ${r.passed ? 'right' : 'wrong'}: ${r.why} | ${r.model_seconds}s | ${usd(r.cost_usd)} | ${r.tool_errors} |`
    ),
  ];
  const errs = results.filter((r) => r.errors.length);
  if (errs.length) {
    lines.push('', '## Errors', '', ...errs.map((r) => `- ${r.candidate}, ${r.task}: ${r.errors.join(' / ')}`));
  }
  return lines.join('\n') + '\n';
}

export function benchModels(env: Env = (name) => Deno.env.get(name)): JobEngine {
  return {
    id: BENCH_ENGINE_ID,
    firstStep: 'run',
    validate(input) {
      const cs = input.candidates;
      if (!Array.isArray(cs) || !cs.length) return 'Add at least one model to test.';
      if (cs.length > MAX_CANDIDATES) return `Test at most ${MAX_CANDIDATES} models at a time.`;
      for (const c of cs) {
        const problem = candidateProblem(c);
        if (problem) return problem;
      }
      if (input.tasks !== undefined) {
        if (!Array.isArray(input.tasks) || input.tasks.some((t: unknown) => !BENCH_TASK_IDS.includes(String(t)))) {
          return `tasks must be some of: ${BENCH_TASK_IDS.join(', ')}.`;
        }
      }
      return null;
    },
    async step(job: JobInput, ctx: JobContext): Promise<StepResult> {
      const s: BenchState = job.stepState?.items ? (job.stepState as BenchState) : plan(job.input);
      const candidates = job.input.candidates as Candidate[];
      const opts = settings(job.input);
      const now = Date.now;

      if (s.i >= s.items.length) {
        const report = reportMarkdown(s.results, opts);
        return {
          kind: 'done',
          output: { results: s.results, summary: summarize(s.results, opts), settings: opts, report },
          asset: { kind: 'text', title: 'ARO Code model test', version: { text: report, mime: 'text/markdown' } },
        };
      }

      const progress = (i: number) => ({ progress: Math.min(0.99, i / s.items.length), stage: `Task ${Math.min(i + 1, s.items.length)} of ${s.items.length}` });
      const left = ctx.timeLeft();
      if (left < 40_000) return { kind: 'continue', step: 'run', stepState: s, state: 'running', ...progress(s.i), yield: true };

      const item = s.items[s.i];
      const c = candidates[item.c];
      const task = BENCH_TASKS.find((t) => t.id === item.t)!;
      const endpoints = endpointFor(c, env, ctx.endpoints);
      if (typeof endpoints === 'string') {
        const cur: Current = { repo: fakeRepo(task.files), round: 0, usage: emptyUsage(), text: '', toolErrors: 0, errors: [endpoints] };
        s.results.push(finish(task, c, cur, false));
        s.i++;
        s.cur = undefined;
        return { kind: 'continue', step: 'run', stepState: s, state: 'running', ...progress(s.i) };
      }

      const cur: Current = s.cur ?? { repo: fakeRepo(task.files), round: 0, usage: emptyUsage(), text: '', toolErrors: 0, errors: [] };
      const budget = Math.max(20_000, Math.min(100_000, left - 25_000));
      let status: string;
      try {
        status = await round(task, endpoints, cur, budget, ctx.fetchImpl ?? fetch, now);
      } catch (err) {
        cur.errors.push(err instanceof Error ? err.message.slice(0, 300) : 'the run failed');
        status = 'error';
      }
      const waiting = ['paused', 'awaiting_confirmation', 'awaiting_input'].includes(status);
      if (waiting && cur.round < MAX_ROUNDS) {
        s.cur = cur;
      } else {
        s.results.push(finish(task, c, cur, status === 'completed' || status === 'idle'));
        s.i++;
        s.cur = undefined;
      }
      return { kind: 'continue', step: 'run', stepState: s, state: 'running', ...progress(s.i) };
    },
  };
}
