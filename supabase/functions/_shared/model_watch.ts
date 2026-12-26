// Watches ARO's own model server, so that its owner hears about a problem before users do (docs/RELIABILITY_AND_SECURITY.md).
//
// On 26 December 2026 RunPod stopped accepting ARO's only key. Every answer failed, users read a message about server settings, and nobody
// had been told. Since then the scheduler asks the server every ten minutes: does it take the key, does it answer, is there money left?
// The question is free: it starts no GPU. What is wrong is kept as service "model" (aro_service_status) and told
//   * to the alert address (ARO_ALERT_WEBHOOK_URL, Slack or Discord), when it begins and then every 12 hours while it lasts;
//   * to admins in the chat and on the Admin screen. Users only read that ARO can't answer right now.

import { aroEndpoints } from './aro.ts';
import { sendAlert } from './cost.ts';
import type { Db } from './db.ts';
import { aroMinBalance, runpodBalance } from './gpu_status.ts';

type Env = (name: string) => string | undefined;
export const SERVICE_MODEL = 'model';
const EVERY_MINUTES = 10, AGAIN_MS = 12 * 3_600_000, DEFAULT_WARN_USD = 2;

type Kind = 'refused' | 'gone' | 'silent' | 'empty' | 'low';
interface Trouble { kind: Kind; reason: string; todo: string; balance?: number }
interface Row { service: string; paused?: boolean; reason?: string | null; detail?: { kind?: string; told?: number; text?: string } | null }

export const watchIsDue = (now: number) => new Date(now).getUTCMinutes() % EVERY_MINUTES === 0;

/** Balance under which the owner is warned while everything still works (ARO_BALANCE_WARN_USD, default 2). */
function warnBalance(env: Env): number {
  const v = Number(env('ARO_BALANCE_WARN_USD')?.trim() || NaN);
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_WARN_USD;
}

/** What is wrong with the server, or null. Asked twice before "does not answer" is believed. */
async function ask(root: string, key: string, env: Env, fetchImpl: typeof fetch, pause: (ms: number) => Promise<void>): Promise<Trouble | null> {
  let status = 0;
  for (let i = 0; i < 2; i++) {
    if (i) await pause(2_000);
    try {
      const res = await fetchImpl(`${root}/health`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
      await res.body?.cancel();
      status = res.status;
      if (status < 500) break;
    } catch {
      status = 0;
    }
  }
  if (status === 401 || status === 403) {
    return {
      kind: 'refused', reason: `RunPod does not accept ARO's key (${status})`,
      todo: 'Look in RunPod under Settings, API Keys: the key may have expired, or was switched off or deleted. Make a new one without an expiry date and save it in Supabase as the secret ARO_MODEL_API_KEY.',
    };
  }
  if (status === 404) {
    return {
      kind: 'gone', reason: "ARO's model endpoint was not found at RunPod (404)",
      todo: 'Look in RunPod under Serverless whether the endpoint still exists; its address is the Supabase secret ARO_MODEL_BASE_URL.',
    };
  }
  if (status === 429) return null; // busy is not broken
  if (status < 200 || status >= 300) {
    return { kind: 'silent', reason: `RunPod does not answer${status ? ` (${status})` : ''}`, todo: 'This is usually a fault at RunPod that passes. Look at its status page.' };
  }
  const balance = await runpodBalance(key, fetchImpl);
  if (balance === null) return null;
  const money = `$${balance.toFixed(2)}`, todo = 'Top up at RunPod under Billing, and switch on automatic top-up there.';
  if (balance < aroMinBalance(env)) return { kind: 'empty', reason: `The RunPod balance is ${money}, so ARO's models can't start`, todo, balance };
  if (balance < warnBalance(env)) return { kind: 'low', reason: `The RunPod balance is low: ${money}`, todo, balance };
  return null;
}

/** Looks at the server, keeps and tells what is wrong, and gives the owner's text (null when all is well or ARO is not on RunPod). */
export async function watchModel(
  db: Db, env: Env, fetchImpl: typeof fetch = fetch, now = Date.now(), pause: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<string | null> {
  const root = (env('ARO_MODEL_BASE_URL')?.trim() ?? '').match(/^(https:\/\/api\.runpod\.ai\/v2\/[\w-]+)(?:\/|$)/)?.[1];
  if (!root) return null;
  const endpoints = aroEndpoints('text', 'aro-1.5', env), key = endpoints.find((e) => e.servedBy === 'aro')!.apiKey;
  const before = await row(db), t = await ask(root, key, env, fetchImpl, pause);
  if (!t) {
    if (before?.paused) await db.rpc('aro_service_resume', { p_service: SERVICE_MODEL });
    return null;
  }
  const backup = endpoints.some((e) => e.servedBy !== 'aro');
  const effect = t.kind === 'low'
    ? 'ARO still answers.'
    : backup
    ? 'The backup model answers meanwhile.'
    : "ARO can't answer anyone until this is solved. No backup model is set up; the secret ARO_OPENROUTER_API_KEY switches one on.";
  const text = `${t.reason}. ${effect} ${t.todo}`;
  // The same trouble is told again only after 12 hours; one that went away and came back is new.
  const known = before?.paused === true && before.detail?.kind === t.kind && now - Number(before.detail.told ?? 0) < AGAIN_MS;
  await db.rpc('aro_service_pause', {
    p_service: SERVICE_MODEL,
    p_minutes: EVERY_MINUTES + 5,
    p_reason: t.reason,
    p_detail: { kind: t.kind, told: known ? before!.detail!.told : now, text, ...(t.balance === undefined ? {} : { balance_usd: t.balance }) },
  });
  if (!known) await sendAlert(`ARO: ${text}`, env, fetchImpl);
  return text;
}

async function row(db: Db): Promise<Row | undefined> {
  return ((await db.rpc<Row[] | null>('aro_service_list', {})) ?? []).find((r) => r.service === SERVICE_MODEL);
}

/** What the last look found, for admins. Never throws: a chat must not fail because of it. */
export async function modelTrouble(db: Db): Promise<string | null> {
  const r = await row(db).catch(() => undefined);
  return r?.paused ? r.detail?.text ?? r.reason ?? null : null;
}
