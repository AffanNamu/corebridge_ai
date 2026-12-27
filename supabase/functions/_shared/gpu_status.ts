// Is the GPU behind a service able to run? (docs/ARO_3D.md, "When RunPod cannot run a job")
//
// RunPod Serverless keeps accepting jobs when the account has no money left or no GPU is free: they sit IN_QUEUE until
// their time-to-live runs out, and the user waits 45 minutes for nothing. ARO checks instead:
//   * before a job:  is the service paused? is the RunPod balance under the floor (ARO_3D_MIN_BALANCE_USD, default 0.30)?
//   * while queued:  does the endpoint have any worker starting or running (its /health)? If none starts for a few
//                    minutes, the job is cancelled at RunPod (credits back) and the service is paused.
// A pause refuses new requests at once, with nothing charged, and alerts the owner (ARO_ALERT_WEBHOOK_URL, once an hour).

import type { Db } from './db.ts';
import { sendAlert } from './cost.ts';

type Env = (name: string) => string | undefined;

export const SERVICE_3D = '3d';
export const SERVICE_IMAGE = 'image';
export const SERVICE_IMAGE_BEST = 'image_best';
/** Engines that run on a RunPod GPU service, and which one. */
export const ENGINE_SERVICE: Record<string, string> = { '3d.from_image': SERVICE_3D, 'image.generate': SERVICE_IMAGE, 'image.best': SERVICE_IMAGE_BEST };
/** What each service is called in messages, and what it makes. */
const SERVICE_NAMES: Record<string, { name: string; thing: string; things: string }> = {
  [SERVICE_3D]: { name: 'ARO 3D', thing: 'model', things: 'models' },
  [SERVICE_IMAGE]: { name: 'ARO Image', thing: 'image', things: 'images' },
  [SERVICE_IMAGE_BEST]: { name: 'ARO Image 2.0', thing: 'image', things: 'images' },
};
const named = (service: string) => SERVICE_NAMES[service] ?? SERVICE_NAMES[SERVICE_3D];
/** How long a service stays paused after it could not run. */
export const PAUSE_MINUTES = 15;
const DEFAULT_MIN_BALANCE_USD = 0.3;
const BALANCE_URL = 'https://api.runpod.io/v2/billing/balance';

export const PAUSED_MESSAGE = (minutes: number, service = SERVICE_3D) =>
  `${named(service).name} can't get a GPU right now, so it isn't taking new ${named(service).things}. Nothing was charged. Try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`;
export const stuckMessage = (service: string) =>
  `${named(service).name} couldn't get a GPU to start, so this ${named(service).thing} was stopped before any work began. Your credits were returned; try again later.`;
export const STUCK_MESSAGE = stuckMessage(SERVICE_3D);

export interface EndpointHealth {
  workers: { idle: number; initializing: number; ready: number; running: number; throttled: number; unhealthy: number };
  jobs: { inQueue: number; inProgress: number };
}

/** The endpoint's /health (workers and jobs), or null when it cannot be read. */
export async function endpointHealth(base: string, key: string, fetchImpl: typeof fetch = fetch): Promise<EndpointHealth | null> {
  try {
    const res = await fetchImpl(`${base}/health`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const d = await res.json();
    const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const w = d?.workers ?? {};
    return {
      workers: {
        idle: n(w.idle), initializing: n(w.initializing), ready: n(w.ready), running: n(w.running), throttled: n(w.throttled), unhealthy: n(w.unhealthy),
      },
      jobs: { inQueue: n(d?.jobs?.inQueue), inProgress: n(d?.jobs?.inProgress) },
    };
  } catch {
    return null;
  }
}

/** Workers that are starting, waiting for work or working. */
export function liveWorkers(h: EndpointHealth): number {
  return h.workers.idle + h.workers.initializing + h.workers.ready + h.workers.running;
}

/** The RunPod balance in US$, or null when unknown (no billing:read scope, a post-paid account, or an error). */
export async function runpodBalance(key: string, fetchImpl: typeof fetch = fetch): Promise<number | null> {
  try {
    const res = await fetchImpl(BALANCE_URL, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return null;
    const d = await res.json();
    if (d?.billingMode && d.billingMode !== 'PREPAID') return null;
    const v = Number(d?.balanceAmount);
    return d?.balanceAmount !== undefined && d?.balanceAmount !== null && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

export function minBalance(env: Env): number {
  const raw = env('ARO_3D_MIN_BALANCE_USD');
  const v = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isFinite(v) && v >= 0 ? v : DEFAULT_MIN_BALANCE_USD;
}

/** Pauses a service and alerts the owner (at most once an hour). Never throws. */
export async function pauseService(
  db: Db, env: Env, fetchImpl: typeof fetch, service: string, reason: string, detail: Record<string, unknown>, minutes = PAUSE_MINUTES,
): Promise<void> {
  try {
    const r = await db.rpc<{ alert?: boolean }>('aro_service_pause', { p_service: service, p_minutes: minutes, p_reason: reason, p_detail: detail });
    if (r?.alert) {
      const bal = typeof detail.balance_usd === 'number' ? ` RunPod balance: $${detail.balance_usd.toFixed(2)}.` : '';
      await sendAlert(
        `ARO ${service.toUpperCase()} is paused for ${minutes} minutes: ${reason}.${bal} Top up RunPod or check the endpoint; ` +
          'it resumes by itself, or from the admin dashboard.',
        env, fetchImpl,
      );
    }
  } catch (e) {
    console.error('pausing a service failed:', e instanceof Error ? e.message : e);
  }
}

export interface ServiceProblem {
  error: string;
  code: 'service_paused';
  service: string;
  retry_after_s: number;
}

/** Balance checks are cached briefly per function instance: one RunPod call every two minutes, not one per request. */
let balanceCache: { at: number; value: number | null } | null = null;
export function resetBalanceCache() {
  balanceCache = null;
}

/**
 * Null when these engines may start now, else why not (nothing should be charged). `runpodKey` turns on the balance
 * check; without it only a pause in force is honoured.
 */
export async function serviceProblem(
  db: Db, engines: string[], opts: { env: Env; fetchImpl?: typeof fetch; runpodKey?: string; now?: () => number },
): Promise<ServiceProblem | null> {
  const services = [...new Set(engines.map((e) => ENGINE_SERVICE[e]).filter(Boolean))];
  const now = opts.now ?? Date.now;
  for (const service of services) {
    const paused = await db.rpc<{ retry_after_s: number } | null>('aro_service_paused', { p_service: service }).catch(() => null);
    if (paused) {
      const s = Math.max(1, Number(paused.retry_after_s) || 60);
      return { error: PAUSED_MESSAGE(Math.ceil(s / 60), service), code: 'service_paused', service, retry_after_s: s };
    }
    if ((service === SERVICE_3D || service === SERVICE_IMAGE || service === SERVICE_IMAGE_BEST) && opts.runpodKey) {
      if (!balanceCache || now() - balanceCache.at > 120_000) {
        balanceCache = { at: now(), value: await runpodBalance(opts.runpodKey, opts.fetchImpl) };
      }
      const bal = balanceCache.value;
      const floor = minBalance(opts.env);
      if (bal !== null && bal < floor) {
        await pauseService(db, opts.env, opts.fetchImpl ?? fetch, service, `the RunPod balance ($${bal.toFixed(2)}) is under $${floor.toFixed(2)}`, { balance_usd: bal });
        return { error: PAUSED_MESSAGE(PAUSE_MINUTES, service), code: 'service_paused', service, retry_after_s: PAUSE_MINUTES * 60 };
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------- ARO 1.5 chat and code on RunPod

/** The message when every ARO model endpoint is on a RunPod account without credit. */
export const ARO_OFFLINE_MESSAGE =
  "ARO 1.5 can't run right now: the GPU account it runs on is out of credit, so it would only wait and time out. " +
  'Nothing was charged. Pick another model (with your own key), or try again after the owner tops up.';

const RUNPOD_HOST = /(^|\.)runpod\.(ai|io|net)$/i;
let aroBalanceCache: { at: number; key: string; value: number | null } | null = null;
export function resetAroBalanceCache() {
  aroBalanceCache = null;
}

function onRunpod(baseUrl: string): boolean {
  try {
    return RUNPOD_HOST.test(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

/** Least balance (US$) under which ARO's RunPod endpoints are skipped (ARO_MODEL_MIN_BALANCE_USD, default 0). */
export function aroMinBalance(env: Env): number {
  const raw = env('ARO_MODEL_MIN_BALANCE_USD');
  const v = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isFinite(v) ? v : 0;
}

/**
 * RunPod Serverless accepts requests when the account has no credit, but no worker starts: the request waits until it
 * times out. Endpoints on RunPod are dropped when the balance (read with their own key, cached two minutes) is under
 * the floor. An unknown balance keeps them.
 */
export async function withoutUnfundedRunpod<T extends { baseUrl: string; apiKey: string }>(
  endpoints: T[], env: Env, fetchImpl: typeof fetch = fetch, now: () => number = Date.now,
): Promise<{ endpoints: T[]; dropped: number; balance: number | null }> {
  const runpod = endpoints.filter((e) => onRunpod(e.baseUrl));
  if (!runpod.length) return { endpoints, dropped: 0, balance: null };
  const key = runpod[0].apiKey;
  const read = async () => (aroBalanceCache = { at: now(), key, value: await runpodBalance(key, fetchImpl) });
  const known = aroBalanceCache?.key === key ? aroBalanceCache : null;
  let balance: number | null;
  if (known && now() - known.at <= 120_000) balance = known.value;
  else if (known && known.value !== null && known.value >= aroMinBalance(env) + 0.05 && now() - known.at < 1_800_000) {
    // There was enough a moment ago: nobody waits for the new number.
    known.at = now();
    void read().catch(() => {});
    balance = known.value;
  } else balance = (await read()).value;
  if (balance === null || balance >= aroMinBalance(env)) return { endpoints, dropped: 0, balance };
  const kept = endpoints.filter((e) => !onRunpod(e.baseUrl));
  return { endpoints: kept, dropped: endpoints.length - kept.length, balance };
}
