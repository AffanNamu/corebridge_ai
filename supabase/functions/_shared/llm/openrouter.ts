// OpenRouter specifics: its free models, whether a key has ever bought credit, and plain messages for the
// two errors people meet on a free account (no credit for a paid model; the free models' daily limit).
//
// openrouter.ai/docs: free variants end in ":free" and cost nothing; an account that never bought credit gets a
// small daily number of free requests. GET /api/v1/key tells whether the key is on that free tier.

import { shortError } from '../http.ts';

type FetchLike = typeof fetch;

/** True when OpenRouter lists the model at no cost: its ":free" variants, or a zero price on every part. */
export function isFreeListing(m: unknown): boolean {
  const r = m as any;
  if (typeof r?.id === 'string' && r.id.endsWith(':free')) return true;
  const p = r?.pricing;
  if (!p || typeof p !== 'object') return false;
  const zero = (v: unknown) => v !== undefined && v !== null && v !== '' && Number(v) === 0;
  return zero(p.prompt) && zero(p.completion) && (p.request === undefined || zero(p.request));
}

/** True when the id is one of OpenRouter's free variants (what the app marks "Free"). */
export function isFreeModelId(id: string): boolean {
  return id.endsWith(':free');
}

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

/** Output cap for OpenRouter when the caller sets none: without one, OpenRouter reserves the model's maximum. */
export function openRouterMaxTokens(thinking: boolean): number {
  return thinking ? 16000 : 8192;
}

/** A plain message for OpenRouter's "no credit" (402) and "too many requests" (429) answers; null for others. */
export function openRouterProblem(status: number, body: string, model: string | undefined): string | null {
  const name = model ? `"${model}"` : 'this model';
  if (status === 402) {
    const afford = /can only afford (\d+)/.exec(body)?.[1];
    return `Your OpenRouter account doesn't have enough credit for ${name}` +
      (afford ? ` (it can pay for about ${afford} tokens).` : '.') +
      ' Choose a free model (marked Free) in Settings, AI Providers, OpenRouter,' +
      ' or add credit at openrouter.ai/settings/credits.';
  }
  if (status === 429 && model && isFreeModelId(model)) {
    return `OpenRouter's free models allow only a limited number of messages a minute and a day, and ${name} has reached it` +
      ` (${shortError(body, 120)}). Wait a little, choose another free model, or add credit on OpenRouter for a higher limit.`;
  }
  return null;
}
