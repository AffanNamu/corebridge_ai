// The user's tool servers (MCP) and web APIs (OpenAPI or GraphQL), through aro-connect, like the app (docs/ARO_CONNECT.md). Addresses, keys and sign-ins
// are kept encrypted on ARO's server; nothing secret comes back to the browser.
import { callFn } from './api';

export interface ToolServer {
  id: string;
  name: string;
  host: string;
  /** 'header' (a key is saved), 'oauth' (signed in) or 'none'. */
  auth: string;
  status: string;
  lastError: string | null;
  /** 'mcp' (a tool server) or 'api' (a web API connected from its description). */
  kind: string;
  /** Web APIs: 'openapi' or 'graphql', and how many operations ARO may use. */
  apiWay?: string;
  apiOps?: number;
}

export interface ToolOp {
  op: string;
  defHash: string;
  /** The class in use, and the one ARO's rules gave. */
  cls: string;
  aroCls: string;
  enabled: boolean;
  /** 'new', 'changed' (the server changed it since you approved it) or 'approved'. */
  state: string;
  usable: boolean;
  description: string;
  title?: string;
  reason: string;
  /** Why its text looks aimed at ARO instead of describing the tool, if it does. */
  flag?: string;
  suggestRead: boolean;
  /** Web APIs: what it calls, e.g. "GET /pets/{petId}" or "query issues". */
  call?: string;
}

export interface CatalogEntry {
  id: string;
  label: string;
  name: string;
  url: string;
  auth: 'oauth' | 'none' | string;
  what: string;
  category: string;
  hasReadOnly: boolean;
  note?: string;
}

export interface NewServer {
  name: string;
  url: string;
  /** Usually "Authorization" (the key becomes "Bearer <key>"). */
  headerName?: string;
  token?: string;
}

/** Risk classes, decided by ARO (never by what a server says about itself). */
export const OP_CLASSES = ['read', 'write', 'admin', 'destructive', 'financial'] as const;

export const opClassLabel = (c: string) =>
  ({ read: 'Only reads', write: 'Changes things', admin: 'Access, keys or settings', destructive: 'Can delete', financial: 'Can cost money' })[c] ?? c;

/** What ARO does before using a tool of this class. */
export const opClassRule = (c: string) => (c === 'read' ? 'Runs without asking' : c === 'write' ? 'Asks first; you can allow it for a chat' : 'Asks every time');

export const signedIn = (s: ToolServer) => s.auth === 'oauth';
/** The sign-in ended (or was withdrawn): ARO doesn't use the server until the user signs in again. */
export const needsSignIn = (s: ToolServer) => s.status === 'needs_reauth';
export const needsReview = (t: ToolOp) => t.state !== 'approved';
export const hostOf = (url: string) => { try { return new URL(url).host; } catch { return ''; } };

type Raw = Record<string, unknown>;
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);

const serverOf = (m: Raw, api?: Raw): ToolServer => ({
  kind: str(m.kind, 'mcp'),
  ...(api ? { apiWay: str(api.way, 'openapi'), apiOps: typeof api.ops === 'number' ? api.ops : undefined } : {}),
  id: str(m.id),
  name: str(m.login),
  host: str(m.host),
  auth: str(m.auth, 'none'),
  status: str(m.status, 'ok'),
  lastError: str(m.last_error).trim() ? str(m.last_error) : null,
});

const base = (m: Raw, d: Raw) => ({
  op: str(m.op),
  defHash: str(m.def_hash),
  description: str(d.description),
  title: typeof d.title === 'string' ? d.title : undefined,
  reason: str(d.reason),
  flag: typeof d.flag === 'string' ? d.flag : undefined,
  suggestRead: d.suggest_read === true,
  call: typeof d.call === 'string' ? d.call : undefined,
});

/** A tool as stored. A new tool the user hasn't decided on yet shows ARO's proposal; it is used only once the user saves. */
export function storedOp(m: Raw): ToolOp {
  const d = (m.definition ?? {}) as Raw;
  const state = str(m.state, 'new');
  const aroCls = str(m.aro_cls, 'write');
  const fresh = state === 'new' && m.enabled !== true;
  return {
    ...base(m, d),
    cls: fresh ? (d.suggest_read === true ? 'read' : aroCls) : str(m.cls, 'write'),
    aroCls,
    enabled: fresh ? d.flag == null : m.enabled === true,
    state,
    usable: m.usable === true,
  };
}

/** A tool found when checking a server, with what ARO proposes. */
export function proposedOp(m: Raw): ToolOp {
  const p = (m.proposed ?? {}) as Raw;
  return { ...base(m, (m.definition ?? {}) as Raw), cls: str(p.cls, 'write'), aroCls: str(m.cls, 'write'), enabled: p.enabled === true, state: 'new', usable: false };
}

/** The user's decision, bound to the version they looked at. */
export const choiceOf = (t: ToolOp) => ({ op: t.op, def_hash: t.defHash, enabled: t.enabled, cls: t.cls });

export function requestOf(s: NewServer): Raw {
  const t = (s.token ?? '').trim();
  const header = (s.headerName ?? '').trim() || 'Authorization';
  const value = t && header.toLowerCase() === 'authorization' && !t.includes(' ') ? `Bearer ${t}` : t;
  return { name: s.name.trim(), url: s.url.trim(), ...(value ? { headers: { [header]: value } } : {}) };
}

const ops = (raw: unknown) => ((raw ?? []) as Raw[]).map(storedOp);

/** Tool servers and web APIs. */
export async function listToolServers(): Promise<ToolServer[]> {
  const [mcp, api] = await Promise.all([
    callFn<{ connections: Raw[] }>('aro-connect', 'list', { kind: 'mcp' }),
    callFn<{ connections: Raw[]; apis?: Raw[] }>('aro-connect', 'list', { kind: 'api' }),
  ]);
  const info = new Map((api.apis ?? []).map((a) => [str(a.id), a]));
  return [...(mcp.connections ?? []).map((c) => serverOf(c)), ...(api.connections ?? []).map((c) => serverOf(c, info.get(str(c.id))))];
}

/** Connects to a server and lists its tools with ARO's proposals. Nothing is saved. */
export async function probeToolServer(s: NewServer): Promise<{ serverName: string; tools: ToolOp[] }> {
  const out = await callFn<{ server?: Raw; tools?: Raw[] }>('aro-connect', 'mcp_probe', { server: requestOf(s) });
  return { serverName: str(out.server?.name) || s.name, tools: (out.tools ?? []).map(proposedOp) };
}

export async function addToolServer(s: NewServer, tools?: ToolOp[]): Promise<{ server: ToolServer; tools: ToolOp[] }> {
  const out = await callFn<{ connection: Raw; ops: Raw[] }>('aro-connect', 'mcp_add', { server: requestOf(s), ...(tools ? { ops: tools.map(choiceOf) } : {}) });
  return { server: serverOf(out.connection), tools: ops(out.ops) };
}

/** Reads a server's tools again; new and changed ones wait for review. */
export async function toolServerTools(id: string): Promise<{ server: ToolServer; tools: ToolOp[]; error: string | null }> {
  const out = await callFn<{ connection: Raw; ops: Raw[]; error?: string }>('aro-connect', 'mcp_tools', { id });
  return { server: serverOf(out.connection), tools: ops(out.ops), error: out.error ?? null };
}

export async function reviewToolServer(id: string, tools: ToolOp[]): Promise<ToolOp[]> {
  return ops((await callFn<{ ops: Raw[] }>('aro-connect', 'mcp_review', { id, ops: tools.map(choiceOf) })).ops);
}

export async function removeToolServer(id: string): Promise<void> {
  await callFn('aro-connect', 'disconnect', { id });
}

/** Tool servers whose addresses ARO has checked. */
export async function toolCatalog(): Promise<CatalogEntry[]> {
  return ((await callFn<{ catalog: Raw[] }>('aro-connect', 'catalog')).catalog ?? []).map((e) => ({
    id: str(e.id),
    label: str(e.label) || str(e.id),
    name: str(e.name) || str(e.label),
    url: str(e.url),
    auth: str(e.auth, 'none'),
    what: str(e.what),
    category: str(e.category),
    hasReadOnly: Array.isArray(e.readScopes) && e.readScopes.length > 0,
    note: typeof e.note === 'string' ? e.note : undefined,
  }));
}

/**
 * Starts signing in to a tool server (one from the catalogue, one typed in, or a stored one again): open `url` in a new
 * tab. The server is saved when that tab comes back to ARO; its tools then wait for review.
 */
export async function startToolSignIn(start: { server?: NewServer; catalog?: string; id?: string; readOnly?: boolean }): Promise<{ url: string; signInHost: string }> {
  const out = await callFn<{ url: string; signInHost?: string }>('aro-connect', 'mcp_sign_in', {
    ...(start.server ? { server: { name: start.server.name.trim(), url: start.server.url.trim() } } : {}),
    ...(start.catalog ? { catalog: start.catalog } : {}),
    ...(start.id ? { id: start.id } : {}),
    ...(start.readOnly ? { read_only: true } : {}),
  });
  return { url: out.url, signInHost: out.signInHost ?? '' };
}

// ---- Web APIs (OpenAPI descriptions and GraphQL endpoints) ----

/** A way to sign in to a web API: from its description, or one the user picks when it says nothing. */
export interface ApiAuthOption {
  id: string;
  /** 'none', 'api_key', 'bearer', 'basic' or 'oauth2'. */
  type: string;
  /** api_key: 'header' or 'query', and the key's name. */
  place?: string;
  name?: string;
  description?: string;
  /** OAuth: the access it asks for. */
  scopes: string[];
  /** Why ARO can't use it yet, if it can't. */
  unsupported?: string;
}

/** What ARO read from an API's description: nothing is saved until the user picks operations and connects it. */
export interface ApiImport {
  way: string;
  title: string;
  servers: string[];
  auth: ApiAuthOption[];
  ops: ToolOp[];
  total: number;
  warnings: string[];
  maxOps: number;
  /** The return address to register when the API needs the user's own app for signing in. */
  redirectUri: string;
}

/** What the user gives: an OpenAPI description (address or text), or a GraphQL endpoint (and its schema, optionally). */
export type ApiSource = { kind: 'openapi'; url?: string; text?: string } | { kind: 'graphql'; endpoint: string; text?: string };

/** The sign-in as aro-connect takes it. Secrets are sent once and kept encrypted on ARO's server. */
export interface ApiAuthInput {
  type: string;
  scheme?: string;
  in?: string;
  name?: string;
  value?: string;
  username?: string;
  password?: string;
  client_id?: string;
  client_secret?: string;
}

export const authLabel = (a: ApiAuthOption) =>
  ({
    none: 'No sign-in',
    bearer: 'Token',
    basic: 'User name and password',
    oauth2: 'Sign in with your account (OAuth)',
    api_key: `${a.place === 'query' ? 'Key in the address' : 'Key in a header'}${a.name ? ` (${a.name})` : ''}`,
  })[a.type] ?? a.type;

const authOptionOf = (m: Raw): ApiAuthOption => ({
  id: str(m.id) || str(m.type, 'none'),
  type: str(m.type, 'none'),
  place: typeof m.in === 'string' ? m.in : undefined,
  name: typeof m.name === 'string' ? m.name : undefined,
  description: typeof m.description === 'string' ? m.description : undefined,
  scopes: (((m.oauth as Raw | undefined)?.scopes ?? []) as Raw[]).map((x) => str(x.name)).filter(Boolean),
  unsupported: typeof m.unsupported === 'string' ? m.unsupported : undefined,
});

const importOf = (m: Raw): ApiImport => ({
  way: str(m.way, 'openapi'),
  title: str(m.title, 'API'),
  servers: ((m.servers ?? []) as unknown[]).filter((x): x is string => typeof x === 'string'),
  auth: ((m.auth ?? []) as Raw[]).map(authOptionOf),
  ops: ((m.ops ?? []) as Raw[]).map(proposedOp),
  total: typeof m.total === 'number' ? m.total : 0,
  warnings: ((m.warnings ?? []) as unknown[]).filter((x): x is string => typeof x === 'string'),
  maxOps: typeof m.max_ops === 'number' ? m.max_ops : 64,
  redirectUri: str(m.redirect_uri),
});

/**
 * Reads an API's description. Nothing is saved. `auth`: a token or key for GraphQL endpoints that only show their schema
 * to signed-in callers.
 */
export async function importApi(source: ApiSource, auth?: ApiAuthInput): Promise<ApiImport> {
  return importOf(await callFn<Raw>('aro-connect', 'api_import', { source, ...(auth ? { auth } : {}) }));
}

/** The description again for a connected API, with its operations ticked (to change them). */
export async function importStoredApi(id: string, text?: string): Promise<ApiImport> {
  return importOf(await callFn<Raw>('aro-connect', 'api_import', { id, ...(text ? { text } : {}) }));
}

/** Connects an API (or, with `id`, changes a connected one's operations). For OAuth, `signIn.url` is opened in a tab. */
export async function addApi(input: { id?: string; name?: string; source?: ApiSource; baseUrl?: string; auth?: ApiAuthInput; ops: ToolOp[] }): Promise<{
  server: ToolServer; tools: ToolOp[]; stale: number; signIn?: { url: string; signInHost: string };
}> {
  const out = await callFn<{ connection: Raw; ops: Raw[]; stale?: number; signIn?: { url: string; signInHost?: string } }>('aro-connect', 'api_add', {
    ...(input.id ? { id: input.id } : {}),
    ...(input.name ? { name: input.name } : {}),
    ...(input.source ? { source: input.source } : {}),
    ...(input.baseUrl ? { base_url: input.baseUrl } : {}),
    ...(input.auth ? { auth: input.auth } : {}),
    ops: input.ops.filter((o) => o.enabled).map(choiceOf),
  });
  return {
    server: serverOf(out.connection),
    tools: ops(out.ops),
    stale: out.stale ?? 0,
    ...(out.signIn ? { signIn: { url: out.signIn.url, signInHost: out.signIn.signInHost ?? '' } } : {}),
  };
}

/** Signs in again to an API that uses OAuth: open `url` in a new tab. */
export async function apiSignIn(id: string): Promise<{ url: string; signInHost: string }> {
  const out = await callFn<{ url: string; signInHost?: string }>('aro-connect', 'api_sign_in', { id });
  return { url: out.url, signInHost: out.signInHost ?? '' };
}
