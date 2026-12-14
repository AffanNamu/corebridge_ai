// Scheduled review of the curated catalogue (docs/ARO_CONNECT.md, phase G). Once a day the scheduler asks aro-connect
// to look at every catalogue entry the way a sign-in would: the server must still answer MCP at its address, and for
// sign-in entries, the sign-in server it names must be the one ARO saw before (its issuer and where the browser and
// the token requests go). The first good look sets that baseline. A different sign-in server marks the entry
// "changed": ARO stops offering it and refuses catalogue sign-ins to it until someone at ARO has looked and accepted
// the new one (aro_catalog_check_accept). An entry that doesn't answer twice in a row is shown as not answering.

import type { Db } from '../db.ts';
import { McpAuthError, McpClient, McpError, parseMcpServer } from '../mcp.ts';
import { CATALOG, type CatalogEntry } from './catalog.ts';
import type { NetDeps } from './net.ts';
import { discoverAuthServer, discoverResource, OAuthError } from './oauth.ts';

/** What a look found: for sign-in entries, the sign-in server; for open ones, just that MCP answered. */
export interface Seen {
  issuer?: string;
  authorize?: string;
  token?: string;
}

export interface Looked {
  id: string;
  ok: boolean;
  seen: Seen | null;
  detail: string;
}

export type CheckState = 'ok' | 'changed' | 'unreachable' | 'unchecked';

export interface CatalogCheck {
  state: CheckState;
  checked_at: string | null;
  detail: string;
}

const host = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return '';
  }
};

/** Looks at one entry. Never throws: a problem is a failed look with the reason. */
export async function lookAt(entry: CatalogEntry, net: NetDeps): Promise<Looked> {
  const config = parseMcpServer({ name: entry.name, url: entry.url });
  if (typeof config === 'string') return { id: entry.id, ok: false, seen: null, detail: config };
  let challenge = null;
  try {
    await new McpClient(config, net).initialize();
  } catch (err) {
    if (err instanceof McpAuthError) challenge = err.challenge;
    else return { id: entry.id, ok: false, seen: null, detail: err instanceof McpError ? err.message : "Didn't answer." };
  }
  if (entry.auth === 'none') {
    return challenge
      ? { id: entry.id, ok: true, seen: { issuer: 'sign-in now required' }, detail: 'Now asks for a sign-in.' }
      : { id: entry.id, ok: true, seen: {}, detail: 'Answers MCP.' };
  }
  if (!challenge) return { id: entry.id, ok: true, seen: { issuer: 'no sign-in' }, detail: 'Answers without a sign-in now.' };
  try {
    const resource = await discoverResource(entry.url, challenge, net);
    const as = await discoverAuthServer(resource.authorizationServers[0], net);
    return {
      id: entry.id, ok: true, seen: { issuer: as.issuer, authorize: host(as.authorizationEndpoint), token: host(as.tokenEndpoint) },
      detail: `Signs in at ${host(as.authorizationEndpoint)}.`,
    };
  } catch (err) {
    return { id: entry.id, ok: false, seen: null, detail: err instanceof OAuthError ? err.message : "Its sign-in details couldn't be read." };
  }
}

/** Looks at every entry, a few at a time, and records what was found. */
export async function reviewCatalog(db: Db, net: NetDeps, entries: CatalogEntry[] = CATALOG, width = 4): Promise<Record<string, CheckState>> {
  const out: Record<string, CheckState> = {};
  let next = 0;
  const worker = async () => {
    while (next < entries.length) {
      const entry = entries[next++];
      const looked = await lookAt(entry, net);
      try {
        out[entry.id] = await db.rpc<CheckState>('aro_catalog_check_put', {
          p_id: entry.id, p_ok: looked.ok, p_seen: looked.seen ?? {}, p_detail: looked.detail.slice(0, 300),
        }) ?? 'unchecked';
      } catch (err) {
        console.error('catalogue check not saved:', entry.id, err instanceof Error ? err.message : err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, entries.length) }, worker));
  return out;
}

/** The latest result for every entry (entries never looked at are 'unchecked'). */
export async function catalogChecks(db: Db): Promise<Record<string, CatalogCheck>> {
  let rows: { id: string; state: CheckState; checked_at: string; detail: string; baseline?: Seen | null }[] = [];
  try {
    rows = await db.rpc('aro_catalog_checks_get', {}) ?? [];
  } catch (err) {
    console.error('catalogue checks not read:', err instanceof Error ? err.message : err);
  }
  const by = new Map(rows.map((r) => [r.id, r]));
  return Object.fromEntries(CATALOG.map((e) => {
    const r = by.get(e.id);
    return [e.id, r ? { state: r.state, checked_at: r.checked_at, detail: r.detail } : { state: 'unchecked' as const, checked_at: null, detail: '' }];
  }));
}

/** The sign-in server a catalogue sign-in must use, when the review has seen one; refuses entries marked changed. */
export async function catalogBaseline(db: Db, id: string): Promise<{ held: boolean; issuer: string | null }> {
  try {
    const rows = await db.rpc<{ id: string; state: CheckState; baseline?: Seen | null }[]>('aro_catalog_checks_get', {}) ?? [];
    const r = rows.find((x) => x.id === id);
    return { held: r?.state === 'changed', issuer: r?.baseline?.issuer ?? null };
  } catch {
    return { held: false, issuer: null };
  }
}
