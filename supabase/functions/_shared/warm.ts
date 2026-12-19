// Waking ARO's model while the user types.
//
// ARO 1.5 runs on RunPod Serverless, which stops its worker after a short idle time. The first message after that
// waits for a new worker to start. When the app sees the user open a chat or start typing, it calls ai-router
// { action: 'warm' }: if no worker is up, a one-token job is queued so the worker starts while the user is still
// typing, and the real message finds it ready. Nothing happens when a worker is already up or starting, when the
// endpoint is not on RunPod, or when the account has no credit.

import { aroEndpoints } from './aro.ts';
import { withoutUnfundedRunpod } from './gpu_status.ts';

type Env = (name: string) => string | undefined;

/** "https://api.runpod.ai/v2/<id>/openai/v1" → "https://api.runpod.ai/v2/<id>". */
export function runpodEndpointBase(baseUrl: string): string | null {
  const m = baseUrl.match(/^(https:\/\/api\.runpod\.ai\/v2\/[A-Za-z0-9_-]+)\/openai\/v1\/?$/);
  return m ? m[1] : null;
}

/** A worker is up or on its way, per RunPod's /health. */
export function workerUp(health: unknown): boolean {
  const w = (health as { workers?: Record<string, number> } | null)?.workers ?? {};
  return ['idle', 'ready', 'running', 'initializing'].some((k) => Number(w[k] ?? 0) > 0);
}

/** One wake per endpoint per this long, however many users type at once. */
export const WARM_EVERY_MS = 20_000;
let lastWarm: { base: string; at: number } | null = null;

export type WarmResult = 'woken' | 'already_up' | 'recent' | 'not_runpod' | 'no_credit' | 'off' | 'failed';

export async function warmAro(env: Env, fetchImpl: typeof fetch = fetch, now: () => number = Date.now): Promise<WarmResult> {
  let endpoint;
  try {
    endpoint = aroEndpoints('text', 'aro-1.5', env).find((e) => e.servedBy === 'aro');
  } catch {
    return 'off';
  }
  if (!endpoint) return 'off';
  const base = runpodEndpointBase(endpoint.baseUrl);
  if (!base) return 'not_runpod';
  if (lastWarm && lastWarm.base === base && now() - lastWarm.at < WARM_EVERY_MS) return 'recent';
  lastWarm = { base, at: now() };

  const funded = await withoutUnfundedRunpod([endpoint], env, fetchImpl, now).catch(() => null);
  if (funded && !funded.endpoints.length) return 'no_credit';

  const headers = { Authorization: `Bearer ${endpoint.apiKey}`, 'Content-Type': 'application/json' };
  try {
    const health = await fetchImpl(`${base}/health`, { headers, signal: AbortSignal.timeout(4_000) });
    if (health.ok && workerUp(await health.json().catch(() => null))) return 'already_up';
    // A one-token job: queuing it is what makes RunPod start a worker. /run returns at once.
    const run = await fetchImpl(`${base}/run`, {
      method: 'POST', headers, signal: AbortSignal.timeout(6_000),
      body: JSON.stringify({ input: { messages: [{ role: 'user', content: 'hi' }], sampling_params: { max_tokens: 1 } } }),
    });
    await run.body?.cancel().catch(() => {});
    return run.ok ? 'woken' : 'failed';
  } catch {
    return 'failed';
  }
}

/** Tests only. */
export function resetWarm() {
  lastWarm = null;
}
