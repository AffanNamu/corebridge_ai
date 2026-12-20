// Which websites ARO's browser may use, and how far (platform stage 7, docs/ARO_SKILLS_PLATFORM.md). Two lists:
//
//   ARO's own   in code (ARO_SITES) and in the database (aro_browser_sites rows with no user), for sites ARO Group
//               has decided not to work for its users, for example ones whose terms forbid automated use.
//   The user's  one rule per site, set in the app or on the web.
//
// Rules, loosest to strictest:
//   allow   opening the site needs no "new site" card (sends, uploads and declarations still ask every time)
//   ask     every step on the site asks first, even filling a field
//   read    ARO may look at the site and follow its links, never type, press a button or send anything
//   block   ARO doesn't open or use the site at all
//
// The strictest rule that matches a site wins (a rule for example.com covers its subdomains), so the user can tighten
// ARO's list but never loosen it. The rules are applied by code (classifyBrowserCall in policy.ts), never by the model.

import type { Db } from '../db.ts';

export type SiteRule = 'allow' | 'ask' | 'read' | 'block';
/** Loosest to strictest. */
export const SITE_RULES: SiteRule[] = ['allow', 'ask', 'read', 'block'];

export interface SiteEntry {
  host: string;
  rule: SiteRule;
  /** Whose list it is on. */
  by: 'aro' | 'you';
  /** Why, for the user (ARO's list only). */
  reason?: string;
}

/** Rules a user may keep. */
export const MAX_USER_SITES = 200;

const SOCIAL = "ARO doesn't post, message, follow or change anything on social networks for you.";

/** ARO's own list, in code. */
export const ARO_SITES: SiteEntry[] = [
  'facebook.com', 'instagram.com', 'threads.net', 'x.com', 'twitter.com', 'linkedin.com', 'tiktok.com', 'snapchat.com',
  'reddit.com', 'pinterest.com', 'tumblr.com', 'vk.com', 'weibo.com', 'bsky.app',
].map((host) => ({ host, rule: 'read' as const, by: 'aro' as const, reason: SOCIAL }));

/** A site as the user typed it ("https://www.Example.com/jobs", "example.com"), as a bare host; null when it isn't one. */
export function normalizeHost(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  if (!t || t.length > 300) return null;
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`).hostname.toLowerCase();
  } catch {
    return null;
  }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  if (host.length > 253 || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return null;
  if (/^\d+(\.\d+){3}$/.test(host)) return null;
  return host;
}

const strictness = (r: SiteRule) => SITE_RULES.indexOf(r);

/** The rule for a host: the strictest entry for it or a parent domain (ARO's first when they tie). */
export function siteRuleFor(entries: SiteEntry[], host: string): SiteEntry | undefined {
  const h = host.toLowerCase().replace(/^www\./, '');
  let best: SiteEntry | undefined;
  for (const e of entries) {
    if (h !== e.host && !h.endsWith(`.${e.host}`)) continue;
    if (!best || strictness(e.rule) > strictness(best.rule) || (strictness(e.rule) === strictness(best.rule) && e.by === 'aro' && best.by === 'you')) best = e;
  }
  return best;
}

/** ARO's list and the user's, from the database (ARO's rules in code come first). Throws when the database fails. */
export async function loadSiteRules(db: Db, user: string): Promise<SiteEntry[]> {
  const rows = (await db.rpc<any[] | null>('aro_browser_sites_get', { p_user: user })) ?? [];
  const stored = rows
    .filter((r) => r && typeof r.host === 'string' && SITE_RULES.includes(r.rule))
    .map((r): SiteEntry => ({ host: r.host, rule: r.rule, by: r.by === 'aro' ? 'aro' : 'you', ...(r.reason ? { reason: String(r.reason) } : {}) }));
  return [...ARO_SITES, ...stored];
}

/** One sentence for the app: what a rule means. */
export function ruleMeaning(rule: SiteRule): string {
  switch (rule) {
    case 'allow': return 'Opens without asking. Sending, uploads and declarations still ask every time.';
    case 'ask': return 'Asks you before every step, even filling in a field.';
    case 'read': return 'Only looks and follows links. Never types, presses buttons or sends.';
    case 'block': return "Never opened or used.";
  }
}
