// Connected accounts, on the server only (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md, 3.5): the credential is sealed
// with the connection id bound into the encryption, opened only inside a server function for its owner, and never
// returned to a client.

import { hostPinnedFetch, pinnedEgressAvailable } from '../connect/egress.ts';
import { isPrivateAddress } from '../connect/net.ts';
import type { Db } from '../db.ts';
import { openAny, seal, secretKey } from '../secret_box.ts';
import { ProviderError } from './errors.ts';
import { type AppCredential, githubAppConfig, needsRefresh, parseAppCredential, refreshCredential } from './github_app.ts';
import { providerInfo } from './registry.ts';
import { GitHubAccount, GitHubSource } from './source/github.ts';
import { GitLabAccount, GitLabSource, type SnapshotStash } from './source/gitlab.ts';
import { BitbucketAccount, BitbucketSource } from './source/bitbucket.ts';
import type { SourceAccount, SourceProvider } from './source/provider.ts';
import type { CapabilityReport, ProviderId } from './types.ts';
import { FirebaseService, parseServiceAccount } from './service/firebase.ts';
import { type ServiceViewer, SupabaseService } from './service/supabase.ts';

export interface Connection {
  id: string;
  /** A platform from the registry, 'mcp' for a tool server the user connected by address, or 'api' for a web API
   * connected from its description (ARO Connect). */
  provider: ProviderId | 'mcp' | 'api';
  kind: 'source' | 'deploy' | 'service' | 'mcp' | 'api';
  host: string;
  auth: 'token' | 'oauth' | 'header' | 'none';
  login: string;
  scopes: string[];
  status: 'ok' | 'needs_reauth';
  created_at?: string;
  last_used_at?: string | null;
  last_checked_at?: string | null;
  last_error?: string | null;
}

export interface OpenConnection extends Connection {
  /** The credential itself. Never logged, stored in plain text or sent to a client. */
  credential: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isConnectionId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

const context = (id: string) => `connection:${id}`;

/** Seals and saves a credential. Reconnecting the same account keeps the connection's id. */
export async function saveConnection(
  db: Db,
  env: (name: string) => string | undefined,
  user: string,
  c: { provider: ProviderId; host: string; auth: 'token' | 'oauth'; login: string; accountId: string; scopes: string[]; credential: string },
): Promise<Connection> {
  const info = providerInfo(c.provider);
  if (!info) throw new ProviderError('Unknown platform.', { provider: c.provider, kind: 'invalid', status: 400 });
  return await saveSealedConnection(db, env, user, { ...c, kind: info.kind });
}

/** Seals and saves any kind of connection (also tool servers, which aren't in the platform registry). */
export async function saveSealedConnection(
  db: Db,
  env: (name: string) => string | undefined,
  user: string,
  c: {
    provider: Connection['provider']; kind: Connection['kind']; host: string; auth: Connection['auth']; login: string; accountId: string;
    scopes: string[]; credential: string;
  },
): Promise<Connection> {
  const key = await secretKey(env);
  if (!key) throw new ProviderError("Connections aren't set up on the server yet.", { provider: c.provider, kind: 'unavailable', status: 503 });
  const id = (await db.rpc<string | null>('aro_connection_find', { p_user: user, p_provider: c.provider, p_host: c.host.toLowerCase(), p_account_id: c.accountId })) ??
    crypto.randomUUID();
  const out = await db.rpc<{ connection?: Connection; error?: string }>('aro_connection_save', {
    p_user: user, p_id: id, p_provider: c.provider, p_kind: c.kind, p_host: c.host, p_auth: c.auth,
    p_login: c.login, p_account_id: c.accountId, p_scopes: c.scopes, p_sealed: await seal(key, c.credential, context(id)),
  });
  if (!out?.connection) throw new ProviderError(out?.error ?? "Couldn't save the connection.", { provider: c.provider, kind: 'invalid', status: 400 });
  return out.connection;
}

/** Seals a refreshed credential for a connection and ends its refresh claim (aro_connection_refresh_claim). */
export async function resealConnection(db: Db, env: (name: string) => string | undefined, user: string, id: string, credential: string): Promise<void> {
  const key = await secretKey(env);
  if (!key) throw new ProviderError("Connections aren't set up on the server yet.", { provider: 'mcp', kind: 'unavailable', status: 503 });
  await db.rpc('aro_connection_reseal', { p_user: user, p_id: id, p_sealed: await seal(key, credential, context(id)) });
}

/**
 * The connection with its credential, for its owner only. Null when it doesn't exist or isn't theirs.
 * For a GitHub App connection the credential is the user access token, refreshed first when it is about to expire;
 * when GitHub no longer accepts the refresh, the connection comes back as "needs_reauth".
 */
export async function openConnection(
  db: Db, env: (name: string) => string | undefined, user: string, id: string, fetchImpl: typeof fetch = fetch,
): Promise<OpenConnection | null> {
  if (!isConnectionId(id)) return null;
  const row = await db.rpc<(Connection & { sealed: string }) | null>('aro_connection_secret', { p_user: user, p_id: id });
  if (!row?.sealed) return null;
  const opened = await openAny(env, row.sealed, context(id));
  if (!opened) return null;
  const { sealed: _sealed, ...conn } = row;
  if (opened.rotated) {
    // Sealed with the previous server key: seal it again with the current one.
    const key = await secretKey(env);
    if (key) {
      await db.rpc('aro_connection_save', {
        p_user: user, p_id: id, p_provider: conn.provider, p_kind: conn.kind, p_host: conn.host, p_auth: conn.auth,
        p_login: conn.login, p_account_id: null, p_scopes: conn.scopes, p_sealed: await seal(key, opened.plain, context(id)),
      }).catch(() => {});
    }
  }
  // GitHub App sign-ins are refreshed here; tool servers signed in with OAuth are refreshed by connect/mcp_oauth.ts.
  if (conn.auth !== 'oauth' || conn.provider !== 'github') return { ...conn, credential: opened.plain };
  const app = parseAppCredential(opened.plain);
  if (!app) return { ...conn, status: 'needs_reauth', credential: '' };
  return await withFreshToken(db, env, user, conn, app, fetchImpl);
}

async function withFreshToken(
  db: Db, env: (name: string) => string | undefined, user: string, conn: Connection, c: AppCredential, fetchImpl: typeof fetch,
  now = Date.now(), waited = false,
): Promise<OpenConnection> {
  const ok = (access: string): OpenConnection => ({ ...conn, credential: access });
  const ended = async (): Promise<OpenConnection> => {
    await db.rpc('aro_connection_mark', { p_user: user, p_id: conn.id, p_status: 'needs_reauth' }).catch(() => {});
    return { ...conn, status: 'needs_reauth', credential: c.access };
  };
  if (!needsRefresh(c, now)) return ok(c.access);
  const cfg = githubAppConfig(env);
  if (!cfg) return c.expiresAt! > now ? ok(c.access) : ended();
  const claimed = await db.rpc<boolean | null>('aro_connection_refresh_claim', { p_user: user, p_id: conn.id });
  if (!claimed) {
    // Another request is refreshing it (GitHub rotates the refresh token): use its result.
    if (waited) return c.expiresAt! > now ? ok(c.access) : Promise.reject(new ProviderError('GitHub is busy. Try again in a moment.', { provider: 'github', kind: 'unavailable' }));
    await new Promise((r) => setTimeout(r, 1_500));
    const again = await openConnectionRaw(db, env, user, conn.id);
    const next = again ? parseAppCredential(again) : null;
    return next ? withFreshToken(db, env, user, conn, next, fetchImpl, Date.now(), true) : ended();
  }
  // This request may have read the token before another one refreshed it and let go of the claim. GitHub rotates the
  // refresh token, so refreshing with the old one would fail: use what is saved now.
  const saved = await openConnectionRaw(db, env, user, conn.id).then((raw) => raw ? parseAppCredential(raw) : null).catch(() => null);
  if (saved && saved.refresh !== c.refresh) {
    await db.rpc('aro_connection_refresh_release', { p_user: user, p_id: conn.id }).catch(() => {});
    return withFreshToken(db, env, user, conn, saved, fetchImpl, Date.now(), true);
  }
  try {
    const next = await refreshCredential(cfg, c, fetchImpl, now);
    const key = await secretKey(env);
    if (!key) throw new ProviderError("Connections aren't set up on the server yet.", { provider: 'github', kind: 'unavailable', status: 503 });
    await db.rpc('aro_connection_reseal', { p_user: user, p_id: conn.id, p_sealed: await seal(key, JSON.stringify(next), context(conn.id)) });
    return ok(next.access);
  } catch (err) {
    await db.rpc('aro_connection_refresh_release', { p_user: user, p_id: conn.id }).catch(() => {});
    if (err instanceof ProviderError && err.kind === 'auth') return ended();
    if (c.expiresAt! > now) return ok(c.access);
    throw err;
  }
}

/** The opened credential text only (no refresh). */
async function openConnectionRaw(db: Db, env: (name: string) => string | undefined, user: string, id: string): Promise<string | null> {
  const row = await db.rpc<{ sealed: string } | null>('aro_connection_secret', { p_user: user, p_id: id });
  return row?.sealed ? (await openAny(env, row.sealed, context(id)))?.plain ?? null : null;
}

/** The user's connections of one kind; with no kind, accounts only (tool servers are listed on their own). */
export async function listConnections(db: Db, user: string, kind?: Connection['kind']): Promise<Connection[]> {
  const all = (await db.rpc<Connection[]>('aro_connection_list', { p_user: user, p_kind: kind ?? null })) ?? [];
  return kind ? all : all.filter((c) => c.kind !== 'mcp' && c.kind !== 'api');
}

/** The code host behind a connection, bound to one repository. `stash` stores snapshots for hosts whose archives
 * need the credential (GitLab), so the sandbox never sees it. */
export function sourceFor(
  conn: OpenConnection, owner: string, name: string, fetchImpl: typeof fetch = fetch, opts: { stash?: SnapshotStash } = {},
): SourceProvider {
  return sourceFromCredential(conn.provider, conn.host, conn.credential, owner, name, fetchImpl, conn.scopes, opts.stash);
}

/** The same from a bare credential (a background build's own sealed copy). */
export function sourceFromCredential(
  provider: string, host: string, credential: string, owner: string, name: string, fetchImpl: typeof fetch = fetch, scopes: string[] = [],
  stash?: SnapshotStash,
): SourceProvider {
  switch (provider) {
    case 'github':
      if (owner.includes('/')) throw new ProviderError('GitHub repositories are owner/name.', { provider, kind: 'invalid', status: 400 });
      return GitHubSource.fromToken(credential, owner, name, fetchImpl, scopes);
    case 'gitlab':
      return new GitLabSource(host, credential, owner, name, ownHostFetch(host, fetchImpl), scopes, stash);
    case 'bitbucket':
      if (owner.includes('/')) throw new ProviderError('Bitbucket repositories are workspace/name.', { provider, kind: 'invalid', status: 400 });
      return new BitbucketSource(credential, owner, name, fetchImpl, stash);
    default:
      throw new ProviderError(`ARO can't work with ${providerInfo(provider)?.label ?? provider} repositories yet.`, {
        provider, kind: 'unsupported', status: 501,
      });
  }
}

/** The account side of a connection (who, list and create repositories). */
export function accountFor(provider: string, credential: string, fetchImpl: typeof fetch = fetch, host?: string): SourceAccount {
  switch (provider) {
    case 'github':
      return new GitHubAccount(credential, fetchImpl);
    case 'gitlab':
      return new GitLabAccount(host || 'gitlab.com', credential, ownHostFetch(host || 'gitlab.com', fetchImpl));
    case 'bitbucket':
      return new BitbucketAccount(credential, fetchImpl);
    default:
      throw new ProviderError(`ARO can't connect to ${providerInfo(provider)?.label ?? provider} yet.`, { provider, kind: 'unsupported', status: 501 });
  }
}

/** A connected service (Supabase, Firebase): who the key belongs to and what it can do. */
export interface ServiceAccount {
  viewer(): Promise<ServiceViewer>;
  capabilities(): CapabilityReport;
}

export function serviceAccountFor(provider: string, credential: string, fetchImpl: typeof fetch = fetch): ServiceAccount {
  switch (provider) {
    case 'supabase':
      return new SupabaseService(credential, fetchImpl);
    case 'firebase': {
      const key = parseServiceAccount(credential);
      if (typeof key === 'string') throw new ProviderError(key, { provider, kind: 'invalid', status: 400 });
      return new FirebaseService(key, fetchImpl);
    }
    default:
      throw new ProviderError(`ARO can't connect to ${providerInfo(provider)?.label ?? provider} yet.`, { provider, kind: 'unsupported', status: 501 });
  }
}

/**
 * Why a self-managed instance address can't be used, or null. Only public https hosts by name: no IP addresses,
 * ports, local or internal names, so a connection can't be pointed at ARO's own network.
 */
export function hostProblem(host: string): string | null {
  const h = host.trim().toLowerCase();
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(h) || h.length > 253) {
    return 'Use the address only, like gitlab.example.com (no https://, path or port).';
  }
  if (/^[0-9.]+$/.test(h) || /\.(local|localhost|internal|intranet|lan|home|corp|private|arpa|test|invalid|example)$/.test(h) || h === 'localhost') {
    return "That address isn't reachable from ARO's servers. Use the instance's public address.";
  }
  if (/(^|\.)supabase\.(co|com|in|net)$/.test(h)) return "That isn't a GitLab address.";
  return null;
}

/** True when the name resolves only to public addresses (the same rules as connectors: net.ts). */
export async function resolvesPublic(host: string, resolve: (h: string, t: 'A' | 'AAAA') => Promise<string[]> = Deno.resolveDns as never): Promise<boolean> {
  const addrs = [
    ...await resolve(host, 'A').catch(() => [] as string[]),
    ...await resolve(host, 'AAAA').catch(() => [] as string[]),
  ];
  return addrs.length > 0 && !addrs.some(isPrivateAddress);
}

/**
 * A company's own GitLab is an address the user typed, so in production every request to it is pinned to a checked
 * public address (egress.ts), not only the first check when connecting. gitlab.com and tests keep their fetch.
 */
export function ownHostFetch(host: string, fetchImpl: typeof fetch): typeof fetch {
  if (!host || host === 'gitlab.com' || fetchImpl !== globalThis.fetch || !pinnedEgressAvailable()) return fetchImpl;
  return hostPinnedFetch(host);
}
