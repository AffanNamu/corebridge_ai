// Money controls for connected tools (docs/ARO_CONNECT.md, phase F).
//
// Every call of a financial operation is priced before it is sent: official connectors (RunPod, AWS) quote it from the
// provider's own price list; anything else is "ARO can't tell". The approval card shows the price and how today's cap
// stands. When the call runs, the estimate is reserved against the user's daily cap (UTC day) in one database step, so
// two calls can't both slip under it; a call that fails releases its reservation. With a cap set, a call ARO can't
// price is refused. ARO never retries a billable call on its own.

import type { Db } from '../db.ts';

/** What a call is expected to cost. usd null: ARO can't tell. */
export interface Quote {
  usd: number | null;
  /** How the figure was worked out, for the approval card, e.g. "RTX 4090 × 1 at $0.69/h for 4 h". */
  label: string;
}

export interface SpendStatus {
  cap: number | null;
  spent_today: number;
  day?: string;
  entries?: unknown[];
}

/** Dollars as people read them: cents, or more places for amounts under a cent. */
export function usd(n: number): string {
  if (n > 0 && n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

export class SpendRefused extends Error {}

export class SpendGuard {
  constructor(private readonly db: Db, private readonly user: string) {}

  async status(): Promise<SpendStatus> {
    const s = await this.db.rpc<SpendStatus>('aro_spend_status', { p_user: this.user });
    return { cap: s?.cap === null || s?.cap === undefined ? null : Number(s.cap), spent_today: Number(s?.spent_today ?? 0), day: s?.day, entries: s?.entries ?? [] };
  }

  /** The approval card's lines about money. */
  async lines(quote: Quote | null): Promise<string[]> {
    const q = quote ?? { usd: null, label: '' };
    const out = [q.usd === null ? `Cost: ARO can't tell what this costs.${q.label ? ` ${q.label}` : ''}` : `Cost: about ${usd(q.usd)}${q.label ? ` (${q.label})` : ''}.`];
    const s = await this.status().catch(() => null);
    if (!s) return out;
    if (s.cap === null) out.push(`Spent today through ARO: ${usd(s.spent_today)}. No daily limit is set.`);
    else if (q.usd === null) out.push(`Your daily limit is ${usd(s.cap)}, so ARO won't run a call it can't price. Remove the limit to allow it.`);
    else {
      const after = s.spent_today + q.usd;
      out.push(after > s.cap
        ? `This would pass your daily limit: ${usd(s.spent_today)} spent of ${usd(s.cap)} today. ARO won't run it.`
        : `Today: ${usd(after)} of your ${usd(s.cap)} daily limit after this.`);
    }
    return out;
  }

  /** Reserves the estimate against today's cap. Throws SpendRefused when the cap doesn't allow it. Returns the entry's id. */
  async reserve(connectionId: string | undefined, op: string, quote: Quote | null): Promise<string> {
    const q = quote ?? { usd: null, label: '' };
    const out = await this.db.rpc<{ ok: boolean; id?: string; reason?: string; cap?: number; spent?: number }>('aro_spend_reserve', {
      p_user: this.user, p_connection: connectionId ?? null, p_op: op, p_amount: q.usd === null ? null : Math.round(q.usd * 10_000) / 10_000, p_label: q.label,
    });
    if (out?.ok && out.id) return out.id;
    const cap = Number(out?.cap ?? 0);
    const spent = Number(out?.spent ?? 0);
    if (out?.reason === 'unknown') throw new SpendRefused(`Not run: ARO can't tell what this costs, and your daily spending limit (${usd(cap)}) only allows calls with a price.`);
    if (out?.reason === 'cap') throw new SpendRefused(`Not run: about ${usd(q.usd ?? 0)} would pass your daily spending limit (${usd(spent)} of ${usd(cap)} spent today).`);
    throw new SpendRefused("Not run: ARO couldn't check your spending limit.");
  }

  /** After the call: kept when it went through, released when it failed. */
  async finish(id: string, ok: boolean): Promise<void> {
    await this.db.rpc('aro_spend_finish', { p_user: this.user, p_id: id, p_ok: ok }).catch(() => {});
  }
}

/** A daily cap from the app: a number of dollars, or null to remove it. */
export function parseCap(v: unknown): number | null | string {
  if (v === null) return null;
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1_000_000) return 'Give the daily limit in US dollars (0 to 1,000,000), or nothing to remove it.';
  return Math.round(n * 100) / 100;
}
