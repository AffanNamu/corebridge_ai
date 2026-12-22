// Free models on the one-key providers (OpenRouter, Felo, Requesty, Vercel and others): whether an OpenRouter key has
// ever bought credit, an output cap for routers, and plain messages for the two errors people meet on a free account
// (no credit for a paid model; the free models' limit).
//
// openrouter.ai/docs: free variants end in ":free" and cost nothing; an account that never bought credit gets a
// small daily number of free requests. GET /api/v1/key tells whether the key is on that free tier.

import { shortError } from '../http.ts';
import { HUB_PROVIDERS } from './catalog.ts';
import { isFreeModelId } from './free_listing.ts';
import { isHubProvider } from './types.ts';

type FetchLike = typeof fetch;

export { isFreeListing, isFreeModelId } from './free_listing.ts';

/**
 * Whether this key's account has never bought credit (OpenRouter's free tier). Unknown (null) when the
 * question can't be answered; the caller then keeps the usual order.
 */
export async function onFreeTier(fetchImpl: FetchLike, baseUrl: string, headers: Record<string, string>): Promise<boolean | null> {
  try {
    const res = await fetchImpl(`${baseUrl}/key`, { headers });
    if (!res.ok) return null;
    const data = (await res.json())?.data;
    if (typeof data?.is_free_tier === 'boolean') return data.is_free_tier;
    return null;
  } catch {
    return null;
  }
}

/** Routers that hold back the model's whole output limit from the balance when a request sets none. */
const CAPPED = new Set(['openrouter', 'felo', 'requesty', 'vercel']);

/** Output cap for a router when the caller sets none (else null): without one, it reserves the model's maximum. */
export function hubMaxTokens(provider: string, thinking: boolean): number | null {
  return CAPPED.has(provider) ? (thinking ? 16000 : 8192) : null;
}

export function openRouterMaxTokens(thinking: boolean): number {
  return hubMaxTokens('openrouter', thinking)!;
}

/** Where to add credit, when the provider documents it. */
const TOP_UP: Record<string, string> = {
  openrouter: 'openrouter.ai/settings/credits',
  felo: 'Billing in the Felo API console',
  relace: 'app.relace.ai (Billing)',
};

const NO_CREDIT = /insufficient[_ ]?(credit|balance|fund|quota)s?|not enough (credit|balance|funds)|can only afford/i;

/**
 * A plain message for a connected provider's "no credit" answer (402, or an "insufficient credits" body) and for
 * a free model's limit (429); null for other answers and for providers that aren't one-key hubs.
 */
export function hubProblem(provider: string, status: number, body: string, model: string | undefined): string | null {
  if (!isHubProvider(provider)) return null;
  const who = HUB_PROVIDERS[provider].name;
  const name = model ? `"${model}"` : 'this model';
  if (status === 402 || ((status === 400 || status === 403) && NO_CREDIT.test(body))) {
    const afford = /can only afford (\d+)/.exec(body)?.[1];
    const topUp = TOP_UP[provider] ? `add credit at ${TOP_UP[provider]}` : `add credit to your ${who} account`;
    return `Your ${who} account doesn't have enough credit for ${name}` +
      (afford ? ` (it can pay for about ${afford} tokens).` : '.') +
      ` Choose a free model (marked Free) in Settings, AI Providers, ${who}, or ${topUp}.`;
  }
  if (status === 429 && model && isFreeModelId(model)) {
    return `${who}'s free models allow only a limited number of messages a minute and a day, and ${name} has reached it` +
      ` (${shortError(body, 120)}). Wait a little, choose another free model, or add credit on ${who} for a higher limit.`;
  }
  return null;
}

/** The provider behind an error label such as "felo API". */
export function hubProblemFromLabel(label: string, status: number, body: string, model: string | undefined): string | null {
  return label.endsWith(' API') ? hubProblem(label.slice(0, -4), status, body, model) : null;
}

export function openRouterProblem(status: number, body: string, model: string | undefined): string | null {
  return hubProblem('openrouter', status, body, model);
}

/** Names for messages (one-key providers use their catalogue name). */
const OTHER_NAMES: Record<string, string> = { claude: 'Anthropic', openai: 'OpenAI', gemini: 'Google Gemini', qwen: 'Qwen' };

export function providerDisplayName(provider: string): string {
  return isHubProvider(provider) ? HUB_PROVIDERS[provider].name : OTHER_NAMES[provider] ?? provider;
}

/** Words providers use when the model's host is down, overloaded or withdrawn (not the request's fault). */
const HOST_DOWN = /degraded|cannot be invoked|temporarily unavailable|service unavailable|currently unavailable|is unavailable|overloaded|no available (provider|endpoint|model)|at capacity|out of capacity|model is (loading|warming)|upstream (error|connect|timeout)|bad gateway|gateway time-?out|try again later/i;

/** Statuses that mean the provider (or the host behind it) couldn't answer now. */
const DOWN_STATUS = new Set([500, 502, 503, 504, 520, 521, 522, 523, 524, 529]);

/**
 * The provider's own words, readably: the error message, and for a router the host's detail ("Nvidia: DEGRADED
 * function cannot be invoked"). Ids and account fields (user_id, request ids) are left out.
 */
export function readableError(body: string): string {
  let data: any;
  try {
    data = JSON.parse(body);
  } catch {
    return shortError(body.replace(/\buser_[A-Za-z0-9]{10,}\b/g, ''), 200);
  }
  const err = data?.error ?? data;
  const message = typeof err === 'string' ? err : typeof err?.message === 'string' ? err.message : typeof data?.message === 'string' ? data.message : typeof data?.detail === 'string' ? data.detail : '';
  const meta = typeof err === 'object' ? err?.metadata : undefined;
  let detail = '';
  if (typeof meta?.raw === 'string') {
    try {
      const raw = JSON.parse(meta.raw);
      const r = raw?.error ?? raw;
      detail = typeof r === 'string' ? r : String(r?.detail ?? r?.message ?? raw?.detail ?? raw?.message ?? '');
    } catch {
      detail = meta.raw;
    }
  }
  // Long ids in the host's detail mean nothing to the user.
  detail = detail.replace(/\b(function )?id '?[0-9a-f-]{20,}'?:?\s*/gi, '').trim();
  const host = typeof meta?.provider_name === 'string' ? meta.provider_name : '';
  const parts = [message, detail && (host ? `${host}: ${detail}` : detail)].filter(Boolean);
  return shortError(parts.join(' — ') || body.replace(/\buser_[A-Za-z0-9]{10,}\b/g, ''), 240);
}

/** True when the answer says the model's host is down or busy, so another model (or a minute's wait) may help. */
export function isHostDown(status: number, body: string): boolean {
  if (DOWN_STATUS.has(status)) return true;
  if (status === 400 || status === 404 || status === 409 || status === 422) return HOST_DOWN.test(body);
  return false;
}

export interface ProviderProblem {
  message: string;
  retryable: boolean;
  hostDown: boolean;
}

/** A plain message for any provider's error answer (never the raw JSON), and whether another model may help. */
export function providerProblem(provider: string, status: number, body: string, model: string | undefined): ProviderProblem {
  const credit = hubProblem(provider, status, body, model);
  if (credit) return { message: credit, retryable: false, hostDown: false };
  const who = providerDisplayName(provider);
  const name = model ? `"${model}"` : 'The model';
  const detail = readableError(body);
  if (isHostDown(status, body)) {
    let host = '';
    try {
      const p = JSON.parse(body)?.error?.metadata?.provider_name;
      if (typeof p === 'string' && p.toLowerCase() !== who.toLowerCase()) host = p;
    } catch { /* not JSON */ }
    // "Provider returned error — Nvidia: DEGRADED…" says the same thing twice once the host is named.
    const shown = detail.replace(/^provider returned error(\s—\s)?/i, '').replace(host ? `${host}: ` : '\u0000', '').trim() || detail;
    return {
      message: `${name} isn't answering on ${who} right now: ${host ? `${host}, which runs it for ${who},` : who} reported a problem` +
        `${shown ? ` (${shown})` : ''}. Try again in a minute, or choose another model in Settings, AI Providers, ${who}.`,
      retryable: true,
      hostDown: true,
    };
  }
  if (status === 401 || status === 403) {
    return { message: `${who} didn't accept your API key (${status}${detail ? `: ${detail}` : ''}). Check it in Settings, AI Providers, ${who}.`, retryable: false, hostDown: false };
  }
  if (status === 404) {
    return { message: `${who} doesn't offer ${name === 'The model' ? 'this model' : name} to your key${detail ? ` (${detail})` : ''}. Choose another model in Settings, AI Providers, ${who}.`, retryable: false, hostDown: false };
  }
  return { message: `${who} couldn't answer (${status})${detail ? `: ${detail}` : ''}.`, retryable: status === 408 || status === 429, hostDown: false };
}

/** providerProblem for an error label such as "felo API" (the label chat_stream and tool_chat build). */
export function problemFromLabel(label: string, status: number, body: string, model: string | undefined): ProviderProblem {
  return providerProblem(label.endsWith(' API') ? label.slice(0, -4) : label, status, body, model);
}
