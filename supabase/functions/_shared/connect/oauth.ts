// Signing in to tool servers (MCP authorization, 2025-11-25; docs/ARO_CONNECT.md, phase B), for any sign-in server:
// discovery of the protected resource (RFC 9728) and its sign-in server (RFC 8414 or OpenID discovery), PKCE with S256
// only, resource indicators (RFC 8707) on every request, ARO's client by Client ID Metadata Document or else dynamic
// registration (RFC 7591), the `iss` check on the way back (RFC 9207), refresh and revocation (RFC 7009).
// Every request goes through the network guard; nothing here stores anything.

import { cleanText } from './firewall.ts';
import { guardedFetch, type NetDeps, NetError, urlProblem } from './net.ts';

export type OAuthErrorKind = 'discovery' | 'unsupported' | 'denied' | 'invalid_grant' | 'invalid_client' | 'server';

export class OAuthError extends Error {
  constructor(message: string, readonly kind: OAuthErrorKind = 'server') {
    super(message);
  }
}

/** What a server's 401 said about signing in (the Bearer challenge). */
export interface Challenge {
  resourceMetadata?: string;
  scope?: string;
  error?: string;
}

export interface ProtectedResource {
  /** The resource indicator ARO sends with every sign-in and token request. */
  resource: string;
  authorizationServers: string[];
  scopes: string[];
}

export interface AuthServer {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  revocationEndpoint?: string;
  /** Accepts a Client ID Metadata Document URL as client_id. */
  cimd: boolean;
  /** Sends `iss` back with the code (RFC 9207). */
  issParameter: boolean;
  authMethods: string[];
}

export type ClientAuth = 'none' | 'client_secret_basic' | 'client_secret_post';

export interface OAuthClient {
  clientId: string;
  secret?: string;
  authMethod: ClientAuth;
  method: 'cimd' | 'dcr' | 'preregistered';
  /** When a registered secret stops working (ms), if the server said. */
  secretExpiresAt?: number;
}

export interface Tokens {
  access: string;
  refresh?: string;
  /** ms since the epoch. */
  expiresAt?: number;
  scope?: string;
}

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 64 * 1024;
const SCOPE_TOKEN = /^[\x21\x23-\x5B\x5D-\x7E]{1,200}$/;
const TOKEN = /^[\x21-\x7E]{1,8192}$/;

// ------------------------------------------------------------------ helpers

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A PKCE pair: the verifier ARO keeps, and its S256 challenge sent with the sign-in. */
export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomToken(32);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  return { verifier, challenge };
}

const noSlash = (s: string) => s.replace(/\/+$/, '');

/** An https URL that the network guard would accept, or null. */
function httpsUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 1000) return null;
  if (urlProblem(raw)) return null;
  const u = new URL(raw);
  return u.hash ? null : u.toString();
}

async function readJson(res: Response): Promise<unknown> {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new OAuthError('The sign-in server sent too much data.');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  try {
    return JSON.parse(new TextDecoder().decode(all));
  } catch {
    return null;
  }
}

// deno-lint-ignore no-explicit-any
async function call(url: string, init: RequestInit, net: NetDeps): Promise<{ status: number; json: any }> {
  try {
    const res = await guardedFetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }, net);
    return { status: res.status, json: await readJson(res) };
  } catch (err) {
    if (err instanceof OAuthError) throw err;
    if (err instanceof NetError) throw new OAuthError(err.message, 'discovery');
    throw new OAuthError((err as Error).name === 'TimeoutError' ? 'The sign-in server took too long to answer.' : "Couldn't reach the sign-in server.");
  }
}

const getJson = (url: string, net: NetDeps) => call(url, { method: 'GET', headers: { Accept: 'application/json', 'User-Agent': 'ARO-AI-MCP/1.1' } }, net);

// ------------------------------------------------------------------ discovery

/** The Bearer challenge of a WWW-Authenticate header, or null when there is none. */
export function parseChallenge(header: string | null | undefined): Challenge | null {
  if (!header || !/\bbearer\b/i.test(header)) return null;
  const after = header.slice(header.search(/\bbearer\b/i) + 6);
  const out: Challenge = {};
  for (const m of after.matchAll(/([A-Za-z_]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g)) {
    const key = m[1].toLowerCase();
    const value = (m[2] ?? m[3] ?? '').replace(/\\(.)/g, '$1').slice(0, 1000);
    if (key === 'resource_metadata') out.resourceMetadata = value;
    else if (key === 'scope') out.scope = value;
    else if (key === 'error') out.error = value;
  }
  return out;
}

/** Scopes as a clean list (unknown characters dropped). */
export function scopeList(raw: unknown): string[] {
  const parts = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/\s+/) : [];
  return [...new Set(parts.filter((s): s is string => typeof s === 'string' && SCOPE_TOKEN.test(s)))].slice(0, 50);
}

/** True when `resource` names this server: the same origin, and the server's path within the resource's. */
export function resourceCovers(resource: string, serverUrl: string): boolean {
  try {
    const r = new URL(resource);
    const s = new URL(serverUrl);
    if (r.origin !== s.origin || r.search || r.hash) return false;
    const rp = noSlash(r.pathname);
    const sp = noSlash(s.pathname);
    return rp === '' || sp === rp || sp.startsWith(rp + '/');
  } catch {
    return false;
  }
}

/** Finds a tool server's protected resource metadata: from its challenge, then the well-known addresses. */
export async function discoverResource(serverUrl: string, challenge: Challenge | null, net: NetDeps): Promise<ProtectedResource> {
  const server = new URL(serverUrl);
  const path = noSlash(server.pathname);
  const candidates: string[] = [];
  const hinted = httpsUrl(challenge?.resourceMetadata);
  if (hinted) candidates.push(hinted);
  if (path) candidates.push(`${server.origin}/.well-known/oauth-protected-resource${path}`);
  candidates.push(`${server.origin}/.well-known/oauth-protected-resource`);
  let lastProblem = '';
  for (const url of [...new Set(candidates)]) {
    let got;
    try {
      got = await getJson(url, net);
    } catch (err) {
      lastProblem = (err as Error).message;
      continue;
    }
    if (got.status !== 200 || !got.json || typeof got.json !== 'object') continue;
    const m = got.json;
    const resource = typeof m.resource === 'string' ? m.resource : '';
    if (!resource || !resourceCovers(resource, serverUrl)) {
      throw new OAuthError("The tool server's sign-in details name a different address, so ARO won't sign in to it.", 'discovery');
    }
    const servers = (Array.isArray(m.authorization_servers) ? m.authorization_servers : []).map(httpsUrl).filter((s: string | null): s is string => !!s);
    if (!servers.length) throw new OAuthError("The tool server doesn't say where to sign in.", 'discovery');
    return { resource, authorizationServers: servers.slice(0, 5), scopes: scopeList(m.scopes_supported) };
  }
  throw new OAuthError(
    lastProblem || "The tool server asks for a sign-in but doesn't say how (it has no OAuth details ARO can use). Connect it with a key instead.",
    'discovery',
  );
}

/** Finds a sign-in server's metadata (RFC 8414, then OpenID discovery) and checks it. */
export async function discoverAuthServer(issuer: string, net: NetDeps): Promise<AuthServer> {
  const iss = httpsUrl(issuer);
  if (!iss || new URL(iss).search) throw new OAuthError("The tool server's sign-in address isn't usable.", 'discovery');
  const u = new URL(iss);
  const path = noSlash(u.pathname);
  const candidates = path
    ? [`${u.origin}/.well-known/oauth-authorization-server${path}`, `${u.origin}/.well-known/openid-configuration${path}`, `${u.origin}${path}/.well-known/openid-configuration`]
    : [`${u.origin}/.well-known/oauth-authorization-server`, `${u.origin}/.well-known/openid-configuration`];
  for (const url of candidates) {
    let got;
    try {
      got = await getJson(url, net);
    } catch {
      continue;
    }
    if (got.status !== 200 || !got.json || typeof got.json !== 'object') continue;
    const m = got.json;
    // The metadata must be about the server we asked for (prevents one server speaking for another).
    if (typeof m.issuer !== 'string' || noSlash(m.issuer) !== noSlash(issuer)) {
      throw new OAuthError("The sign-in server's details don't match its address, so ARO won't use it.", 'discovery');
    }
    return authServerFrom(m);
  }
  throw new OAuthError("Couldn't find the sign-in server's details.", 'discovery');
}

/** A sign-in server's metadata, checked: https endpoints, PKCE with S256 and the code flow. */
// deno-lint-ignore no-explicit-any
function authServerFrom(m: any): AuthServer {
  const authorizationEndpoint = httpsUrl(m.authorization_endpoint);
  const tokenEndpoint = httpsUrl(m.token_endpoint);
  if (!authorizationEndpoint || !tokenEndpoint) throw new OAuthError("The sign-in server's details are incomplete.", 'discovery');
  const methods = Array.isArray(m.code_challenge_methods_supported) ? m.code_challenge_methods_supported : [];
  if (!methods.includes('S256')) {
    throw new OAuthError("The sign-in server doesn't support PKCE (S256), which ARO requires to sign in safely.", 'unsupported');
  }
  if (Array.isArray(m.response_types_supported) && !m.response_types_supported.includes('code')) {
    throw new OAuthError("The sign-in server doesn't support the sign-in flow ARO uses.", 'unsupported');
  }
  return {
    issuer: m.issuer,
    authorizationEndpoint,
    tokenEndpoint,
    registrationEndpoint: httpsUrl(m.registration_endpoint) ?? undefined,
    revocationEndpoint: httpsUrl(m.revocation_endpoint) ?? undefined,
    cimd: m.client_id_metadata_document_supported === true,
    issParameter: m.authorization_response_iss_parameter_supported === true,
    // RFC 8414: client_secret_basic when not listed.
    authMethods: Array.isArray(m.token_endpoint_auth_methods_supported) ? m.token_endpoint_auth_methods_supported.filter((x: unknown) => typeof x === 'string') : ['client_secret_basic'],
  };
}

/**
 * The sign-in server of a web API (phase D), from what its description says: a metadata address (OpenAPI 3.2
 * oauth2MetadataUrl, or OpenID Connect discovery), else the sign-in and token addresses it lists. Those are checked
 * against the server's own metadata when it publishes some; otherwise they are used as given (the user approved them).
 */
export async function apiAuthServer(
  o: { metadataUrl?: string; authorizationUrl?: string; tokenUrl?: string }, net: NetDeps,
): Promise<AuthServer> {
  if (o.metadataUrl) {
    const url = httpsUrl(o.metadataUrl);
    if (!url) throw new OAuthError("The API's sign-in details address isn't usable.", 'discovery');
    const got = await getJson(url, net);
    const m = got.json;
    if (got.status !== 200 || !m || typeof m !== 'object' || typeof m.issuer !== 'string') {
      throw new OAuthError("Couldn't read the API's sign-in details.", 'discovery');
    }
    // The details must be about a sign-in server on the address they were published at.
    const iss = httpsUrl(m.issuer);
    if (!iss || new URL(iss).origin !== new URL(url).origin) {
      throw new OAuthError("The API's sign-in details name a different server, so ARO won't use them.", 'discovery');
    }
    return authServerFrom(m);
  }
  const authorizationEndpoint = httpsUrl(o.authorizationUrl);
  const tokenEndpoint = httpsUrl(o.tokenUrl);
  if (!authorizationEndpoint || !tokenEndpoint) throw new OAuthError("The API's description doesn't say where to sign in.", 'discovery');
  const origin = new URL(authorizationEndpoint).origin;
  try {
    const found = await discoverAuthServer(origin, net);
    if (found.authorizationEndpoint === authorizationEndpoint && found.tokenEndpoint === tokenEndpoint) return found;
  } catch { /* no published metadata: use the description's addresses */ }
  return {
    issuer: origin, authorizationEndpoint, tokenEndpoint, cimd: false, issParameter: false,
    authMethods: ['client_secret_basic', 'client_secret_post'],
  };
}

// ------------------------------------------------------------------ ARO's client

/** ARO's client at a sign-in server: its hosted metadata document where accepted, else a registration (RFC 7591). */
export async function registerClient(
  as: AuthServer, opts: { redirectUri: string; cimdUrl?: string; clientName: string }, net: NetDeps,
): Promise<OAuthClient> {
  if (as.cimd && opts.cimdUrl) return { clientId: opts.cimdUrl, authMethod: 'none', method: 'cimd' };
  if (!as.registrationEndpoint) {
    throw new OAuthError(
      "This sign-in server only works with apps registered by hand, which ARO doesn't support yet. Connect it with a key instead.",
      'unsupported',
    );
  }
  // ARO runs on a server and can keep a secret, so it asks for one where the sign-in server allows it.
  const want: ClientAuth = as.authMethods.includes('client_secret_basic')
    ? 'client_secret_basic'
    : as.authMethods.includes('client_secret_post') ? 'client_secret_post' : 'none';
  const got = await call(as.registrationEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'ARO-AI-MCP/1.1' },
    body: JSON.stringify({
      client_name: opts.clientName, redirect_uris: [opts.redirectUri], grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'], token_endpoint_auth_method: want,
    }),
  }, net);
  const m = got.json;
  if (got.status < 200 || got.status >= 300 || !m || typeof m.client_id !== 'string' || !m.client_id || m.client_id.length > 500) {
    const why = m && typeof m.error_description === 'string' ? `: ${cleanText(m.error_description, 200)}` : '';
    throw new OAuthError(`The sign-in server didn't register ARO${why}.`, 'unsupported');
  }
  if (Array.isArray(m.redirect_uris) && !m.redirect_uris.includes(opts.redirectUri)) {
    throw new OAuthError("The sign-in server changed ARO's return address, so ARO won't use that registration.", 'unsupported');
  }
  const said = m.token_endpoint_auth_method;
  const authMethod: ClientAuth = said === 'none' || said === 'client_secret_basic' || said === 'client_secret_post' ? said : (m.client_secret ? want : 'none');
  const secret = typeof m.client_secret === 'string' && m.client_secret ? m.client_secret : undefined;
  if (authMethod !== 'none' && !secret) throw new OAuthError("The sign-in server registered ARO without the secret it requires.", 'unsupported');
  const expires = typeof m.client_secret_expires_at === 'number' && m.client_secret_expires_at > 0 ? m.client_secret_expires_at * 1000 : undefined;
  return { clientId: m.client_id, secret, authMethod: secret ? authMethod : 'none', method: 'dcr', ...(expires ? { secretExpiresAt: expires } : {}) };
}

/** The address to open in the user's browser. */
export function authorizeUrl(
  as: AuthServer, client: OAuthClient,
  p: { redirectUri: string; state: string; challenge: string; resource: string; scope?: string; extra?: Record<string, string> },
): string {
  const url = new URL(as.authorizationEndpoint);
  // Extra parameters first, so they can never replace the ones below.
  for (const [k, v] of Object.entries(p.extra ?? {})) if (/^[a-z_]{1,40}$/.test(k) && /^[\x21-\x7e]{1,100}$/.test(v)) url.searchParams.set(k, v);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', client.clientId);
  url.searchParams.set('redirect_uri', p.redirectUri);
  url.searchParams.set('state', p.state);
  url.searchParams.set('code_challenge', p.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  // Web APIs (phase D) have no resource indicator: an empty one is left out.
  if (p.resource) url.searchParams.set('resource', p.resource);
  if (p.scope) url.searchParams.set('scope', p.scope);
  return url.toString();
}

// ------------------------------------------------------------------ tokens

async function tokenRequest(tokenEndpoint: string, client: OAuthClient, params: Record<string, string>, net: NetDeps): Promise<Tokens> {
  const body = new URLSearchParams(params);
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': 'ARO-AI-MCP/1.1',
  };
  if (client.authMethod === 'client_secret_basic' && client.secret) {
    headers.Authorization = `Basic ${btoa(`${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.secret)}`)}`;
  } else {
    body.set('client_id', client.clientId);
    if (client.authMethod === 'client_secret_post' && client.secret) body.set('client_secret', client.secret);
  }
  const got = await call(tokenEndpoint, { method: 'POST', headers, body: body.toString() }, net);
  const m = got.json;
  if (got.status < 200 || got.status >= 300) {
    const code = m && typeof m.error === 'string' ? m.error : '';
    const why = m && typeof m.error_description === 'string' ? cleanText(m.error_description, 200) : '';
    if (code === 'invalid_grant') throw new OAuthError('The sign-in has ended. Sign in again.', 'invalid_grant');
    if (code === 'invalid_client' || got.status === 401) throw new OAuthError("The sign-in server doesn't recognise ARO any more.", 'invalid_client');
    throw new OAuthError(`The sign-in server refused${why ? `: ${why}` : ` (${got.status})`}.`);
  }
  if (!m || typeof m.access_token !== 'string' || !TOKEN.test(m.access_token)) throw new OAuthError('The sign-in server sent no usable token.');
  if (m.token_type !== undefined && String(m.token_type).toLowerCase() !== 'bearer') {
    throw new OAuthError('The sign-in server sent a kind of token ARO can\'t use.', 'unsupported');
  }
  const out: Tokens = { access: m.access_token };
  if (typeof m.refresh_token === 'string' && TOKEN.test(m.refresh_token)) out.refresh = m.refresh_token;
  if (typeof m.expires_in === 'number' && m.expires_in > 0) out.expiresAt = Date.now() + Math.min(m.expires_in, 366 * 86_400) * 1000;
  if (typeof m.scope === 'string') out.scope = scopeList(m.scope).join(' ');
  return out;
}

export function exchangeCode(
  tokenEndpoint: string, client: OAuthClient, p: { code: string; verifier: string; redirectUri: string; resource: string }, net: NetDeps,
): Promise<Tokens> {
  return tokenRequest(tokenEndpoint, client, {
    grant_type: 'authorization_code', code: p.code, code_verifier: p.verifier, redirect_uri: p.redirectUri, ...(p.resource ? { resource: p.resource } : {}),
  }, net);
}

export async function refreshTokens(
  tokenEndpoint: string, client: OAuthClient, p: { refresh: string; resource: string; scope?: string }, net: NetDeps,
): Promise<Tokens> {
  const next = await tokenRequest(tokenEndpoint, client, {
    grant_type: 'refresh_token', refresh_token: p.refresh, ...(p.resource ? { resource: p.resource } : {}), ...(p.scope ? { scope: p.scope } : {}),
  }, net);
  // A server that doesn't rotate refresh tokens keeps the old one valid.
  return next.refresh ? next : { ...next, refresh: p.refresh };
}

/** Tells the sign-in server to forget a token (RFC 7009). Best effort: failures are ignored. */
export async function revokeToken(revocationEndpoint: string, client: OAuthClient, token: string, hint: 'refresh_token' | 'access_token', net: NetDeps): Promise<boolean> {
  try {
    const body = new URLSearchParams({ token, token_type_hint: hint });
    const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'ARO-AI-MCP/1.1' };
    if (client.authMethod === 'client_secret_basic' && client.secret) {
      headers.Authorization = `Basic ${btoa(`${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.secret)}`)}`;
    } else {
      body.set('client_id', client.clientId);
      if (client.authMethod === 'client_secret_post' && client.secret) body.set('client_secret', client.secret);
    }
    const res = await guardedFetch(revocationEndpoint, { method: 'POST', headers, body: body.toString(), signal: AbortSignal.timeout(TIMEOUT_MS) }, net);
    await res.body?.cancel().catch(() => {});
    return res.ok;
  } catch {
    return false;
  }
}
