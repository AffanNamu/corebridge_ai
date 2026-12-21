// Tool servers that the user signs in to (OAuth) instead of pasting a key (docs/ARO_CONNECT.md, phase B).
//
// Start: ARO asks the server without a key, follows its challenge to its sign-in server, gets ARO's client there
// (shared by all users), and keeps the PKCE verifier sealed with a single-use state for 15 minutes. The user signs in
// in their browser, which comes back to /aro-connect/mcp/callback. Finish: the state is used up, `iss` is checked, the
// code is exchanged (with the verifier and the resource), the server is checked with the new token, and the tokens are
// sealed in the connection. Its tools are recorded but none is used until the user reviews them.
// Use: the access token is refreshed shortly before it expires, by one request at a time; when the sign-in server no
// longer accepts the refresh, the connection is marked "needs sign-in".

import type { Db } from '../db.ts';
import { functionsBase } from '../integrations/github_app.ts';
import {
  type Connection, openConnection, resealConnection, saveSealedConnection,
} from '../integrations/connections.ts';
import { ProviderError } from '../integrations/errors.ts';
import { McpAuthError, McpClient, McpError, type McpServerConfig, parseMcpServer } from '../mcp.ts';
import { open as openBox, seal, secretKey } from '../secret_box.ts';
import { cleanText } from './firewall.ts';
import { accountIdOf, checkCanAdd, pinWith } from './mcp_store.ts';
import type { NetDeps } from './net.ts';
import {
  apiAuthServer, type AuthServer, authorizeUrl, discoverAuthServer, discoverResource, exchangeCode, type OAuthClient, OAuthError, pkce,
  randomToken, refreshTokens, registerClient, revokeToken, scopeList, sha256Hex, type Tokens,
} from './oauth.ts';
import type { AuthOption } from './api_spec.ts';
import { ARO_APPS, aroAppClient } from './official/oauth_apps.ts';

type Env = (name: string) => string | undefined;

export const SIGN_IN_PROVIDER = 'mcp';
const CALLBACK = '/aro-connect/mcp/callback';
const CLIENT_DOCUMENT = '/aro-connect/oauth/client';
/** Refresh this long before the access token expires. */
const EARLY_MS = 60_000;

export const redirectUri = (env: Env) => `${functionsBase(env)}${CALLBACK}`;
export const clientDocumentUrl = (env: Env) => `${functionsBase(env)}${CLIENT_DOCUMENT}`;

/** ARO's Client ID Metadata Document: its client_id is the address it is served from. */
export function clientDocument(env: Env) {
  return {
    client_id: clientDocumentUrl(env),
    client_name: 'ARO AI',
    redirect_uris: [redirectUri(env)],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

/** The sign-in kept in a tool server's sealed credential, next to its address. */
interface StoredSignIn {
  issuer: string;
  token_endpoint: string;
  revocation_endpoint?: string;
  resource: string;
  scope?: string;
  access: string;
  refresh?: string;
  expires_at?: number;
}

/** The user's own app at an API's sign-in server (phase D), kept sealed with the connection. */
export interface AppClient {
  client_id: string;
  client_secret?: string;
  auth_method: 'none' | 'client_secret_basic' | 'client_secret_post';
}

const appOAuthClient = (a: AppClient): OAuthClient => ({ clientId: a.client_id, secret: a.client_secret, authMethod: a.auth_method, method: 'preregistered' });

/** What a sign-in in progress keeps, sealed with its state. */
interface Pending {
  name: string;
  url: string;
  issuer: string;
  token_endpoint: string;
  revocation_endpoint?: string;
  iss_param: boolean;
  resource: string;
  scope?: string;
  verifier: string;
  redirect: string;
  /** Signing in to a web API (phase D): the stored connection, and the user's own app if they gave one. */
  api_id?: string;
  app?: AppClient;
}

const clientContext = (issuer: string, redirect: string) => `oauth-client:${issuer} ${redirect}`;
const stateContext = (hash: string) => `oauth-state:${hash}`;

// ------------------------------------------------------------------ ARO's client at each sign-in server

interface ClientRow {
  client_id: string;
  method: OAuthClient['method'];
  auth_method: OAuthClient['authMethod'];
  sealed_secret: string | null;
  secret_expires_at: string | null;
}

/** ARO's stored client at a sign-in server, with its secret opened; null when there is none (or it expired). */
async function storedClient(db: Db, env: Env, issuer: string): Promise<OAuthClient | null> {
  // Google and Microsoft: ARO's own app, from the server's secrets (never stored).
  const own = aroAppClient(env, issuer);
  if (own) return own;
  const redirect = redirectUri(env);
  const row = await db.rpc<ClientRow | null>('aro_oauth_client_get', { p_issuer: issuer, p_redirect: redirect });
  if (!row) return null;
  const expires = row.secret_expires_at ? Date.parse(row.secret_expires_at) : undefined;
  if (expires && expires < Date.now() + EARLY_MS) return null;
  let secret: string | undefined;
  if (row.sealed_secret) {
    const key = await secretKey(env);
    secret = key ? (await openBox(key, row.sealed_secret, clientContext(issuer, redirect))) ?? undefined : undefined;
    if (!secret) return null;
  }
  return { clientId: row.client_id, secret, authMethod: row.auth_method, method: row.method, ...(expires ? { secretExpiresAt: expires } : {}) };
}

/** ARO's client at this sign-in server, registering it the first time. */
async function clientFor(db: Db, env: Env, as: AuthServer, net: NetDeps): Promise<OAuthClient> {
  const have = await storedClient(db, env, as.issuer);
  // Kept while it still fits the server: a metadata document only where accepted; a server that now accepts ARO's
  // metadata document is moved to it (nothing to keep secret).
  if (have && (have.method === 'preregistered' || (have.method === 'cimd') === as.cimd)) return have;
  const redirect = redirectUri(env);
  const client = await registerClient(as, { redirectUri: redirect, cimdUrl: clientDocumentUrl(env), clientName: 'ARO AI' }, net);
  const key = await secretKey(env);
  if (!key) throw new ProviderError("Connections aren't set up on the server yet.", { provider: 'mcp', kind: 'unavailable', status: 503 });
  await db.rpc('aro_oauth_client_put', {
    p_issuer: as.issuer, p_redirect: redirect, p_client_id: client.clientId, p_method: client.method, p_auth_method: client.authMethod,
    p_sealed_secret: client.secret ? await seal(key, client.secret, clientContext(as.issuer, redirect)) : null,
    p_secret_expires_at: client.secretExpiresAt ? new Date(client.secretExpiresAt).toISOString() : null,
  });
  return client;
}

// ------------------------------------------------------------------ start

/** Asks the server without a key: its Bearer challenge, or an error when it doesn't want a sign-in. */
async function challengeOf(config: McpServerConfig, net: NetDeps) {
  try {
    await new McpClient(config, net).initialize();
  } catch (err) {
    if (err instanceof McpAuthError) return err.challenge;
    throw new ProviderError(err instanceof McpError ? err.message : "Couldn't connect to that tool server.", { provider: 'mcp', kind: 'unavailable', status: 502 });
  }
  throw new ProviderError("This tool server works without signing in. Use Check to connect it.", { provider: 'mcp', kind: 'invalid', status: 400 });
}

/**
 * Starts signing in to a tool server. `scopes`: the access to ask for (a catalogue entry's read-only set); otherwise
 * what the server asks for.
 */
export async function startSignIn(
  db: Db, env: Env, user: string, input: { name: unknown; url: unknown; scopes?: string[]; issuer?: string | null }, net: NetDeps,
): Promise<{ url: string; expiresInSeconds: number; signInHost: string }> {
  const config = parseMcpServer({ name: input.name, url: input.url });
  if (typeof config === 'string') throw new ProviderError(config, { provider: 'mcp', kind: 'invalid', status: 400 });
  await checkCanAdd(db, user, config);
  try {
    const challenge = await challengeOf(config, net);
    const resource = await discoverResource(config.url, challenge, net);
    const as = await discoverAuthServer(resource.authorizationServers[0], net);
    // A catalogue entry must still use the sign-in server ARO's review saw.
    if (input.issuer && as.issuer.replace(/\/+$/, '') !== input.issuer.replace(/\/+$/, '')) {
      throw new ProviderError(
        "This tool server now sends sign-ins somewhere ARO hasn't checked, so ARO won't sign in there for now.",
        { provider: 'mcp', kind: 'invalid', status: 400 },
      );
    }
    const client = await clientFor(db, env, as, net);
    const wanted = input.scopes?.length ? scopeList(input.scopes) : scopeList(challenge?.scope ?? resource.scopes);
    const scope = wanted.join(' ') || undefined;
    const { verifier, challenge: codeChallenge } = await pkce();
    const state = randomToken(32);
    const pending: Pending = {
      name: config.name, url: config.url, issuer: as.issuer, token_endpoint: as.tokenEndpoint, iss_param: as.issParameter,
      resource: resource.resource, verifier, redirect: redirectUri(env),
      ...(as.revocationEndpoint ? { revocation_endpoint: as.revocationEndpoint } : {}), ...(scope ? { scope } : {}),
    };
    const key = await secretKey(env);
    if (!key) throw new ProviderError("Connections aren't set up on the server yet.", { provider: 'mcp', kind: 'unavailable', status: 503 });
    const sealed = await seal(key, JSON.stringify(pending), stateContext(await sha256Hex(state)));
    const ok = await db.rpc<boolean>('aro_oauth_state_put', { p_user: user, p_provider: SIGN_IN_PROVIDER, p_state: state, p_detail: sealed });
    if (!ok) throw new ProviderError("Couldn't start the sign-in. Try again.", { provider: 'mcp', kind: 'unavailable', status: 503 });
    const url = authorizeUrl(as, client, { redirectUri: pending.redirect, state, challenge: codeChallenge, resource: resource.resource, scope });
    return { url, expiresInSeconds: 900, signInHost: new URL(as.authorizationEndpoint).host };
  } catch (err) {
    if (err instanceof OAuthError) {
      throw new ProviderError(err.message, { provider: 'mcp', kind: err.kind === 'unsupported' ? 'unsupported' : 'unavailable', status: err.kind === 'unsupported' ? 501 : 502 });
    }
    throw err;
  }
}

// ------------------------------------------------------------------ finish (the browser comes back)

export class SignInEnded extends Error {}

/** Finishes a sign-in from the callback's query. Throws SignInEnded with a message for the page. */
export async function finishSignIn(
  db: Db, env: Env, params: URLSearchParams, net: NetDeps,
): Promise<{ user: string; name: string; connection: Connection; tools: number; api?: boolean }> {
  const state = params.get('state') ?? '';
  const taken = state ? await db.rpc<{ user_id: string; detail: string | null } | null>('aro_oauth_state_take_detail', { p_state: state, p_provider: SIGN_IN_PROVIDER }) : null;
  if (!taken?.detail) throw new SignInEnded('This sign-in link has expired or was already used. In ARO, start the sign-in again.');
  const key = await secretKey(env);
  const plain = key ? await openBox(key, taken.detail, stateContext(await sha256Hex(state))) : null;
  if (!plain) throw new SignInEnded('This sign-in link has expired. In ARO, start the sign-in again.');
  const p = JSON.parse(plain) as Pending;
  const user = taken.user_id;

  const error = params.get('error');
  if (error) {
    throw new SignInEnded(error === 'access_denied'
      ? `You didn't allow ARO to use ${p.name}. Nothing was connected.`
      : `The sign-in for ${p.name} didn't work: ${cleanText(params.get('error_description') || error, 200)}. Nothing was connected.`);
  }
  // RFC 9207: the answer must come from the sign-in server this sign-in was started with.
  const iss = params.get('iss');
  if ((iss !== null && iss.replace(/\/+$/, '') !== p.issuer.replace(/\/+$/, '')) || (iss === null && p.iss_param)) {
    throw new SignInEnded("The sign-in came back from a different sign-in server than expected, so ARO didn't use it. Nothing was connected.");
  }
  const code = params.get('code') ?? '';
  if (!/^[\x21-\x7e]{1,2000}$/.test(code)) throw new SignInEnded('The sign-in server sent no sign-in code. In ARO, start the sign-in again.');

  const client = p.app ? appOAuthClient(p.app) : await storedClient(db, env, p.issuer);
  if (!client) throw new SignInEnded('ARO lost its registration with the sign-in server. In ARO, start the sign-in again.');
  let tokens: Tokens;
  try {
    tokens = await exchangeCode(p.token_endpoint, client, { code, verifier: p.verifier, redirectUri: p.redirect, resource: p.resource }, net);
  } catch (err) {
    if (err instanceof OAuthError && err.kind === 'invalid_client' && !p.app) await db.rpc('aro_oauth_client_forget', { p_issuer: p.issuer, p_redirect: p.redirect }).catch(() => {});
    throw new SignInEnded(`Signing in to ${p.name} didn't work: ${err instanceof OAuthError ? err.message : 'the sign-in server didn\'t answer'}. In ARO, try again.`);
  }

  if (p.api_id) return await finishApiSignIn(db, env, user, p, tokens);
  const config: McpServerConfig = { name: p.name, url: p.url, headers: { Authorization: `Bearer ${tokens.access}` } };
  try {
    await checkCanAdd(db, user, config);
  } catch (err) {
    throw new SignInEnded(err instanceof Error ? err.message : String(err));
  }
  let found;
  try {
    const client = new McpClient(config, net);
    await client.initialize();
    found = await client.listTools();
  } catch (err) {
    throw new SignInEnded(`Signed in, but ${p.name} didn't work with that sign-in: ${err instanceof McpError ? err.message : "it couldn't be reached"}`);
  }
  const stored: StoredSignIn = {
    issuer: p.issuer, token_endpoint: p.token_endpoint, resource: p.resource, access: tokens.access,
    ...(p.revocation_endpoint ? { revocation_endpoint: p.revocation_endpoint } : {}),
    ...(tokens.scope ?? p.scope ? { scope: tokens.scope ?? p.scope } : {}),
    ...(tokens.refresh ? { refresh: tokens.refresh } : {}), ...(tokens.expiresAt ? { expires_at: tokens.expiresAt } : {}),
  };
  const connection = await saveSealedConnection(db, env, user, {
    provider: 'mcp', kind: 'mcp', host: new URL(p.url).hostname, auth: 'oauth', login: p.name, accountId: await accountIdOf(p.url),
    scopes: scopeList(stored.scope).slice(0, 20), credential: JSON.stringify({ url: p.url, headers: {}, oauth: stored }),
  });
  // Recorded, not approved: the user reviews the tools in ARO before any is used.
  await pinWith(db, user)({ ...config, id: connection.id }, found);
  await db.rpc('aro_connection_checked', { p_user: user, p_id: connection.id, p_error: null }).catch(() => {});
  return { user, name: p.name, connection, tools: found.length };
}

// ------------------------------------------------------------------ use

interface StoredCredential {
  url: string;
  headers: Record<string, string>;
  /** Web APIs: a key in the query string. */
  query?: Record<string, string>;
  oauth?: StoredSignIn;
  app?: AppClient;
  /** Custom connectors via ARO Bridge: the local service's name (the computer keeps its address and key). */
  bridge?: string;
  /** AWS (phase F): the role ARO assumes. No AWS key of the user's is kept. */
  aws?: { role_arn?: unknown; region?: unknown; external_id?: unknown };
}

function parseStored(credential: string): StoredCredential | null {
  try {
    const c = JSON.parse(credential);
    return c && typeof c.url === 'string' ? c : null;
  } catch {
    return null;
  }
}

async function markSignInEnded(db: Db, user: string, id: string, why: string): Promise<null> {
  await db.rpc('aro_connection_mark', { p_user: user, p_id: id, p_status: 'needs_reauth' }).catch(() => {});
  await db.rpc('aro_connection_checked', { p_user: user, p_id: id, p_error: why }).catch(() => {});
  return null;
}

/**
 * A stored tool server ready to call: its address and headers, with a fresh access token for one signed in with OAuth.
 * Null when it can't be used (the sign-in ended: the connection is then marked "needs sign-in").
 */
export async function serverConfigOf(
  db: Db, env: Env, user: string, conn: Connection & { credential: string }, net: NetDeps, now = Date.now(), waited = false,
): Promise<McpServerConfig | null> {
  const c = parseStored(conn.credential);
  if (!c) return null;
  const query = c.query && typeof c.query === 'object' ? Object.fromEntries(Object.entries(c.query).filter(([k, v]) => /^[A-Za-z0-9_.-]{1,64}$/.test(k) && typeof v === 'string')) : {};
  const extras = Object.keys(query).length ? { query } : {};
  // A custom connector that runs through ARO Bridge: nothing secret here (the computer keeps the address and key).
  if (conn.kind === 'api' && typeof c.bridge === 'string' && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(c.bridge)) {
    return { name: conn.login, url: `bridge://${c.bridge}`, headers: {}, id: conn.id, bridge: c.bridge };
  }
  if (!c.oauth) {
    if (conn.kind === 'api' && conn.auth === 'oauth') return null; // not signed in yet
    const parsed = parseMcpServer({ name: conn.login, url: c.url, headers: c.headers });
    if (typeof parsed === 'string') return null;
    // AWS (phase F): no key, only the role ARO assumes for each request.
    const a = c.aws;
    const aws = conn.kind === 'api' && a && typeof a.role_arn === 'string' && typeof a.region === 'string' && typeof a.external_id === 'string'
      ? { aws: { roleArn: a.role_arn, region: a.region, externalId: a.external_id } } : {};
    return { ...parsed, ...extras, ...aws, id: conn.id };
  }
  const s = c.oauth;
  const ready = (access: string): McpServerConfig | null => {
    const parsed = parseMcpServer({ name: conn.login, url: c.url, headers: { Authorization: `Bearer ${access}` } });
    return typeof parsed === 'string' ? null : { ...parsed, ...extras, id: conn.id, oauth: true };
  };
  if (!s.expires_at || s.expires_at - EARLY_MS > now) return ready(s.access);
  if (!s.refresh) return s.expires_at > now ? ready(s.access) : markSignInEnded(db, user, conn.id, 'The sign-in has ended. Sign in again.');
  const claimed = await db.rpc<boolean | null>('aro_connection_refresh_claim', { p_user: user, p_id: conn.id });
  if (!claimed) {
    // Another request is refreshing it (servers often rotate the refresh token): use its result.
    if (waited) return s.expires_at > now ? ready(s.access) : null;
    await new Promise((r) => setTimeout(r, 1_500));
    const again = await openConnection(db, env, user, conn.id).catch(() => null);
    return again ? serverConfigOf(db, env, user, again, net, Date.now(), true) : null;
  }
  try {
    const client = c.app ? appOAuthClient(c.app) : await storedClient(db, env, s.issuer);
    if (!client) throw new OAuthError("ARO's registration with the sign-in server ended.", 'invalid_client');
    const t = await refreshTokens(s.token_endpoint, client, { refresh: s.refresh, resource: s.resource, scope: s.scope }, net);
    const next: StoredSignIn = { ...s, access: t.access, refresh: t.refresh, ...(t.expiresAt ? { expires_at: t.expiresAt } : { expires_at: undefined }) };
    await resealConnection(db, env, user, conn.id, JSON.stringify({ ...c, oauth: next }));
    return ready(t.access);
  } catch (err) {
    await db.rpc('aro_connection_refresh_release', { p_user: user, p_id: conn.id }).catch(() => {});
    if (err instanceof OAuthError && (err.kind === 'invalid_grant' || err.kind === 'invalid_client')) {
      return markSignInEnded(db, user, conn.id, 'The sign-in has ended. Sign in again.');
    }
    return s.expires_at > now ? ready(s.access) : null;
  }
}

/** Before a signed-in server is removed: asks its sign-in server to forget ARO's tokens. Best effort. */
export async function revokeSignIn(db: Db, env: Env, user: string, id: string, net: NetDeps): Promise<boolean> {
  const conn = await openConnection(db, env, user, id).catch(() => null);
  if (!conn || (conn.provider !== 'mcp' && conn.provider !== 'api') || conn.auth !== 'oauth') return false;
  const stored = parseStored(conn.credential);
  const s = stored?.oauth;
  if (!s?.revocation_endpoint) return false;
  const client = stored?.app ? appOAuthClient(stored.app) : await storedClient(db, env, s.issuer);
  if (!client) return false;
  return s.refresh
    ? await revokeToken(s.revocation_endpoint, client, s.refresh, 'refresh_token', net)
    : await revokeToken(s.revocation_endpoint, client, s.access, 'access_token', net);
}

// ------------------------------------------------------------------ web APIs (phase D)

/**
 * Starts signing in to a stored web API whose description offers OAuth. ARO's own client is used where the sign-in
 * server accepts it (metadata document or registration); otherwise the user's own app (client ID, and secret if it has
 * one) that they entered when connecting the API. No resource indicator: web APIs don't use one.
 */
export async function startApiSignIn(
  db: Db, env: Env, user: string, conn: Connection & { credential: string }, auth: AuthOption, net: NetDeps,
): Promise<{ url: string; expiresInSeconds: number; signInHost: string }> {
  const c = parseStored(conn.credential);
  if (!c || auth.type !== 'oauth2' || !auth.oauth) throw new ProviderError("This API doesn't sign in with OAuth.", { provider: 'api', kind: 'invalid', status: 400 });
  try {
    const as = await apiAuthServer(auth.oauth, net);
    let app = c.app;
    if (app && app.client_secret && app.auth_method === 'client_secret_basic' && !as.authMethods.includes('client_secret_basic') && as.authMethods.includes('client_secret_post')) {
      app = { ...app, auth_method: 'client_secret_post' };
    }
    let client: OAuthClient;
    if (app) client = appOAuthClient(app);
    else {
      try {
        client = await clientFor(db, env, as, net);
      } catch (err) {
        if (err instanceof OAuthError && err.kind === 'unsupported') {
          const known = ARO_APPS[new URL(as.authorizationEndpoint).origin];
          if (known) {
            throw new OAuthError(`ARO's ${known.label} sign-in isn't set up yet. You can connect with an app of your own: register one with ${known.label}, then connect again with its client ID and secret, using ARO's return address ${redirectUri(env)}.`, 'unsupported');
          }
          throw new OAuthError(`${new URL(as.authorizationEndpoint).host} needs an app registered with them. Register one, then connect the API again with its client ID (and secret), using ARO's return address ${redirectUri(env)}.`, 'unsupported');
        }
        throw err;
      }
    }
    const scope = scopeList(auth.oauth.scopes.map((x) => x.name)).join(' ') || undefined;
    const { verifier, challenge } = await pkce();
    const state = randomToken(32);
    const pending: Pending = {
      name: conn.login, url: c.url, issuer: as.issuer, token_endpoint: as.tokenEndpoint, iss_param: as.issParameter, resource: '', verifier,
      redirect: redirectUri(env), api_id: conn.id, ...(app ? { app } : {}),
      ...(as.revocationEndpoint ? { revocation_endpoint: as.revocationEndpoint } : {}), ...(scope ? { scope } : {}),
    };
    const key = await secretKey(env);
    if (!key) throw new ProviderError("Connections aren't set up on the server yet.", { provider: 'api', kind: 'unavailable', status: 503 });
    const sealed = await seal(key, JSON.stringify(pending), stateContext(await sha256Hex(state)));
    const ok = await db.rpc<boolean>('aro_oauth_state_put', { p_user: user, p_provider: SIGN_IN_PROVIDER, p_state: state, p_detail: sealed });
    if (!ok) throw new ProviderError("Couldn't start the sign-in. Try again.", { provider: 'api', kind: 'unavailable', status: 503 });
    const url = authorizeUrl(as, client, { redirectUri: pending.redirect, state, challenge, resource: '', scope, extra: auth.oauth.params });
    return { url, expiresInSeconds: 900, signInHost: new URL(as.authorizationEndpoint).host };
  } catch (err) {
    if (err instanceof OAuthError) {
      throw new ProviderError(err.message, { provider: 'api', kind: err.kind === 'unsupported' ? 'unsupported' : 'unavailable', status: err.kind === 'unsupported' ? 501 : 502 });
    }
    throw err;
  }
}

/** The browser came back for a web API: the tokens are sealed into the stored connection, which is ready again. */
async function finishApiSignIn(db: Db, env: Env, user: string, p: Pending, tokens: Tokens) {
  const conn = await openConnection(db, env, user, p.api_id!).catch(() => null);
  const c = conn ? parseStored(conn.credential) : null;
  if (!conn || conn.kind !== 'api' || !c || c.url !== p.url) throw new SignInEnded('That API is no longer connected in ARO. Connect it again.');
  const stored: StoredSignIn = {
    issuer: p.issuer, token_endpoint: p.token_endpoint, resource: '', access: tokens.access,
    ...(p.revocation_endpoint ? { revocation_endpoint: p.revocation_endpoint } : {}),
    ...(tokens.scope ?? p.scope ? { scope: tokens.scope ?? p.scope } : {}),
    ...(tokens.refresh ? { refresh: tokens.refresh } : {}), ...(tokens.expiresAt ? { expires_at: tokens.expiresAt } : {}),
  };
  const next: StoredCredential = { url: c.url, headers: {}, oauth: stored, ...(p.app ? { app: p.app } : {}) };
  await resealConnection(db, env, user, conn.id, JSON.stringify(next));
  await db.rpc('aro_connection_checked', { p_user: user, p_id: conn.id, p_error: null }).catch(() => {});
  const ops = await db.rpc<unknown[]>('aro_connector_ops_list', { p_user: user, p_connection: conn.id }).catch(() => []);
  const { credential: _secret, ...plain } = conn;
  return { user, name: p.name, connection: { ...plain, status: 'ok' as const }, tools: Array.isArray(ops) ? ops.length : 0, api: true };
}
