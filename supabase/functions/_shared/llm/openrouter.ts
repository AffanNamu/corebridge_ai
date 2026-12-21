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
