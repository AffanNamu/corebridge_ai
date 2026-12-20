// ARO Cloud Browser (docs/ARO_SKILLS_PLATFORM.md, stage 7): a browser on a computer in ARO's cloud, for browser tasks
// when the user's own computer isn't connected. Nothing runs until a task asks for it.
//
// startCloudComputer makes a one-session bridge token (stored only as its hash), records the session
// (aro_cloud_start: one per user at a time, 12 a day), and asks the RunPod endpoint (infra/cloud_browser) for one
// worker with that token. The worker runs ARO Bridge's cloud mode with one headless Chromium and switches itself off
// after a few idle minutes or at its time limit. stopCloudComputer ends the session: its token stops working at once,
// so the worker sees 401 and switches off, and its RunPod job is cancelled too.
//
// The endpoint keeps no worker waiting (0 minimum workers): ARO pays only while a session runs (2 vCPU, 8 GB, about
// $0.10 an hour, so at most about $0.05 for a 30-minute session).

import type { Db } from './db.ts';
import { newBridgeToken, sha256Hex } from './bridge.ts';

export interface CloudDeps {
  /** The RunPod endpoint, e.g. https://api.runpod.ai/v2/<id>. */
  base: string;
  key: string;
  /** The aro-bridge function the worker talks to. */
  bridgeUrl: string;
  fetchImpl?: typeof fetch;
}

/** Minutes one session may run at most, and the idle time after which the worker switches itself off. */
export const CLOUD_MINUTES = 30;
export const CLOUD_IDLE_SECONDS = 180;
/** How long a worker may take to come online before ARO gives up on it. */
export const CLOUD_START_MS = 6 * 60_000;

export type CloudStart =
  | { id: string; existing: boolean; online: boolean }
  | { error: string };

/** ARO's RunPod endpoint for the cloud browser (aro-cloud-browser: cpu3g, 2 vCPU, 8 GB, 0 to 3 workers). */
export const DEFAULT_CLOUD_ENDPOINT = 'ibq00z7ixx763v';

/**
 * The cloud browser, when the server has a RunPod key. ARO_CLOUD_BROWSER_ENDPOINT_ID (or ARO_CLOUD_BROWSER_URL)
 * overrides the endpoint; ARO_CLOUD_BROWSER=off switches it off.
 */
export function cloudFromEnv(env: ((name: string) => string | undefined) | undefined, fetchImpl?: typeof fetch): CloudDeps | null {
  if (!env) return null;
  if (/^(off|0|false|no)$/i.test(env('ARO_CLOUD_BROWSER')?.trim() ?? '')) return null;
  const id = env('ARO_CLOUD_BROWSER_ENDPOINT_ID')?.trim() || DEFAULT_CLOUD_ENDPOINT;
  const url = env('ARO_CLOUD_BROWSER_URL')?.trim().replace(/\/+$/, '');
  const base = url || (/^[a-z0-9]{6,40}$/i.test(id) ? `https://api.runpod.ai/v2/${id}` : '');
  const key = env('ARO_CLOUD_BROWSER_RUNPOD_API_KEY')?.trim() || env('SANDBOX_API_KEY')?.trim() || env('ARO_IMAGE_RUNPOD_API_KEY')?.trim() ||
    env('ARO_3D_RUNPOD_API_KEY')?.trim() || env('ARO_MODEL_API_KEY')?.trim() || '';
  const supabase = env('SUPABASE_URL')?.trim().replace(/\/+$/, '');
  if (!base || !key || !supabase || !/^https:\/\//.test(supabase)) return null;
  return { base, key, bridgeUrl: `${supabase}/functions/v1/aro-bridge`, fetchImpl };
}

const START_FAILED = "The cloud browser couldn't start right now. Try again in a few minutes, or connect your own computer.";

/** Starts a cloud session for the user, or gives back the one already running. */
export async function startCloudComputer(db: Db, user: string, deps: CloudDeps, minutes = CLOUD_MINUTES): Promise<CloudStart> {
  const token = newBridgeToken();
  const r = await db.rpc<Record<string, any> | null>('aro_cloud_start', { p_user: user, p_token_hash: await sha256Hex(token), p_minutes: minutes });
  if (!r) return { error: START_FAILED };
  if (typeof r.error === 'string') return { error: r.error };
  const id = String(r.id ?? '');
  if (r.existing) return { id, existing: true, online: r.online === true };
  let job = '';
  try {
    const res = await (deps.fetchImpl ?? fetch)(`${deps.base}/run`, {
      method: 'POST',
      headers: { authorization: `Bearer ${deps.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ input: { url: deps.bridgeUrl, token, idle_seconds: CLOUD_IDLE_SECONDS, max_minutes: minutes } }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && typeof body?.id === 'string') job = body.id;
  } catch { /* handled below */ }
  if (!job) {
    await db.rpc('aro_cloud_stop', { p_user: user, p_bridge: id }).catch(() => {});
    return { error: START_FAILED };
  }
  await db.rpc('aro_cloud_attach', { p_user: user, p_bridge: id, p_job: job }).catch(() => {});
  return { id, existing: false, online: false };
}

/** Ends a cloud session (never throws: the worker also switches itself off when idle). */
export async function stopCloudComputer(db: Db, user: string, bridge: string, deps: CloudDeps | null): Promise<void> {
  const r = await db.rpc<{ stopped?: boolean; runpod_job?: string | null } | null>('aro_cloud_stop', { p_user: user, p_bridge: bridge }).catch(() => null);
  const job = r?.runpod_job;
  if (!deps || !job || !/^[\w-]{1,200}$/.test(job)) return;
  await (deps.fetchImpl ?? fetch)(`${deps.base}/cancel/${job}`, {
    method: 'POST', headers: { authorization: `Bearer ${deps.key}` }, signal: AbortSignal.timeout(10_000),
  }).then((r) => r.body?.cancel()).catch(() => {});
}
