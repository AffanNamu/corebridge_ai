// Connected accounts, on the server only (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md, 3.5): the credential is sealed
// with the connection id bound into the encryption, opened only inside a server function for its owner, and never
// returned to a client.

import type { Db } from '../db.ts';
import { openAny, seal, secretKey } from '../secret_box.ts';
import { ProviderError } from './errors.ts';
import { providerInfo } from './registry.ts';
import { GitHubAccount, GitHubSource } from './source/github.ts';
import type { SourceAccount, SourceProvider } from './source/provider.ts';
import type { ProviderId } from './types.ts';

export interface Connection {
  id: string;
  provider: ProviderId;
  kind: 'source' | 'deploy';
  host: string;
  auth: 'token' | 'oauth';
  login: string;
  scopes: string[];
  status: 'ok' | 'needs_reauth';
  created_at?: string;
  last_used_at?: string | null;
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
  const key = await secretKey(env);
  if (!key) throw new ProviderError("Connections aren't set up on the server yet.", { provider: c.provider, kind: 'unavailable', status: 503 });
  const info = providerInfo(c.provider);
  if (!info) throw new ProviderError('Unknown platform.', { provider: c.provider, kind: 'invalid', status: 400 });
  const id = (await db.rpc<string | null>('aro_connection_find', { p_user: user, p_provider: c.provider, p_host: c.host.toLowerCase(), p_account_id: c.accountId })) ??
    crypto.randomUUID();
  const out = await db.rpc<{ connection?: Connection; error?: string }>('aro_connection_save', {
    p_user: user, p_id: id, p_provider: c.provider, p_kind: info.kind, p_host: c.host, p_auth: c.auth,
    p_login: c.login, p_account_id: c.accountId, p_scopes: c.scopes, p_sealed: await seal(key, c.credential, context(id)),
  });
  if (!out?.connection) throw new ProviderError(out?.error ?? "Couldn't save the connection.", { provider: c.provider, kind: 'invalid', status: 400 });
  return out.connection;
}

/** The connection with its credential, for its owner only. Null when it doesn't exist or isn't theirs. */
export async function openConnection(db: Db, env: (name: string) => string | undefined, user: string, id: string): Promise<OpenConnection | null> {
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
  return { ...conn, credential: opened.plain };
}

export async function listConnections(db: Db, user: string, kind?: 'source' | 'deploy'): Promise<Connection[]> {
  return (await db.rpc<Connection[]>('aro_connection_list', { p_user: user, p_kind: kind ?? null })) ?? [];
}

/** The code host behind a connection, bound to one repository. */
export function sourceFor(conn: OpenConnection, owner: string, name: string, fetchImpl: typeof fetch = fetch): SourceProvider {
  switch (conn.provider) {
    case 'github':
      return GitHubSource.fromToken(conn.credential, owner, name, fetchImpl, conn.scopes);
    default:
      throw new ProviderError(`ARO can't work with ${providerInfo(conn.provider)?.label ?? conn.provider} repositories yet.`, {
        provider: conn.provider, kind: 'unsupported', status: 501,
      });
  }
}

/** The account side of a connection (who, list and create repositories). */
export function accountFor(provider: string, credential: string, fetchImpl: typeof fetch = fetch): SourceAccount {
  switch (provider) {
    case 'github':
      return new GitHubAccount(credential, fetchImpl);
    default:
      throw new ProviderError(`ARO can't connect to ${providerInfo(provider)?.label ?? provider} yet.`, { provider, kind: 'unsupported', status: 501 });
  }
}
