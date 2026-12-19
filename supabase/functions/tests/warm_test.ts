import { assertEquals } from 'jsr:@std/assert@1';
import { resetWarm, runpodEndpointBase, warmAro, workerUp } from '../_shared/warm.ts';
import { resetAroBalanceCache } from '../_shared/gpu_status.ts';

const BASE = 'https://api.runpod.ai/v2/abc123';
const env = (vars: Record<string, string>) => (name: string) => vars[name];
const runpodEnv = env({ ARO_MODEL_BASE_URL: `${BASE}/openai/v1`, ARO_MODEL_API_KEY: 'rk-test' });

function fakeFetch(opts: { balance?: number; workers?: Record<string, number> }) {
  const calls: { url: string; method: string; body?: string }[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body as string | undefined });
    if (!url.startsWith(BASE)) return Response.json({ balanceAmount: opts.balance ?? 50, billingMode: 'PREPAID' });
    if (url.endsWith('/health')) return Response.json({ workers: opts.workers ?? {} });
    if (url.endsWith('/run')) return Response.json({ id: 'job-1', status: 'IN_QUEUE' });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { impl, calls };
}

function fresh() {
  resetWarm();
  resetAroBalanceCache();
}

Deno.test('runpodEndpointBase: only RunPod serverless OpenAI URLs', () => {
  assertEquals(runpodEndpointBase(`${BASE}/openai/v1`), BASE);
  assertEquals(runpodEndpointBase(`${BASE}/openai/v1/`), BASE);
  assertEquals(runpodEndpointBase('https://api.openai.com/v1'), null);
  assertEquals(runpodEndpointBase('https://abc-8000.proxy.runpod.net/v1'), null);
});

Deno.test('workerUp: any idle, ready, running or starting worker counts', () => {
  assertEquals(workerUp({ workers: { idle: 0, ready: 0, running: 0, initializing: 0, throttled: 1 } }), false);
  assertEquals(workerUp({ workers: { initializing: 1 } }), true);
  assertEquals(workerUp({ workers: { idle: 1 } }), true);
  assertEquals(workerUp(null), false);
});

Deno.test('warmAro: queues a one-token job when no worker is up', async () => {
  fresh();
  const f = fakeFetch({});
  assertEquals(await warmAro(runpodEnv, f.impl), 'woken');
  const run = f.calls.find((c) => c.url === `${BASE}/run`);
  assertEquals(run?.method, 'POST');
  assertEquals(JSON.parse(run!.body!).input.sampling_params.max_tokens, 1);
});

Deno.test('warmAro: does nothing when a worker is already up', async () => {
  fresh();
  const f = fakeFetch({ workers: { idle: 1 } });
  assertEquals(await warmAro(runpodEnv, f.impl), 'already_up');
  assertEquals(f.calls.some((c) => c.url.endsWith('/run')), false);
});

Deno.test('warmAro: one wake per 20 seconds per endpoint', async () => {
  fresh();
  const f = fakeFetch({});
  let t = 1_000_000;
  const now = () => t;
  assertEquals(await warmAro(runpodEnv, f.impl, now), 'woken');
  t += 5_000;
  assertEquals(await warmAro(runpodEnv, f.impl, now), 'recent');
  t += 20_000;
  assertEquals(await warmAro(runpodEnv, f.impl, now), 'woken');
  assertEquals(f.calls.filter((c) => c.url.endsWith('/run')).length, 2);
});

Deno.test('warmAro: no job when the RunPod balance is too low', async () => {
  fresh();
  const f = fakeFetch({ balance: 0.1 });
  const lowEnv = env({ ARO_MODEL_BASE_URL: `${BASE}/openai/v1`, ARO_MODEL_API_KEY: 'rk-test', ARO_MODEL_MIN_BALANCE_USD: '1' });
  assertEquals(await warmAro(lowEnv, f.impl), 'no_credit');
  assertEquals(f.calls.some((c) => c.url.startsWith(BASE)), false);
});

Deno.test('warmAro: skips endpoints that are not RunPod serverless, and no endpoint at all', async () => {
  fresh();
  const f = fakeFetch({});
  assertEquals(await warmAro(env({ ARO_MODEL_BASE_URL: 'https://models.example.com/v1' }), f.impl), 'not_runpod');
  assertEquals(await warmAro(env({}), f.impl), 'off');
  assertEquals(f.calls.length, 0);
});
