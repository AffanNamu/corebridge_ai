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
  /** Web APIs: 'openapi', 'graphql' or 'custom', and how many operations ARO may use. */
  apiWay?: string;
  apiOps?: number;
  /** Custom connectors: 'cloud' or 'bridge', and the ARO Bridge service. */
  apiVia?: string;
  apiService?: string;
  /** Official connectors: the service ('runpod', 'aws'). */
  apiOfficial?: string;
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
  /** ARO's daily check: ok, changed (it now sends sign-ins somewhere else; on hold), unreachable or unchecked. */
  check: 'ok' | 'changed' | 'unreachable' | 'unchecked' | string;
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
  ...(api
    ? {
      apiWay: str(api.way, 'openapi'),
      apiOps: typeof api.ops === 'number' ? api.ops : undefined,
      ...(typeof api.via === 'string' ? { apiVia: api.via } : {}),
      ...(typeof api.service === 'string' ? { apiService: api.service } : {}),
      ...(typeof api.official === 'string' ? { apiOfficial: api.official } : {}),
    }
    : {}),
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

/** Tool servers whose addresses ARO has checked, with ARO's latest daily check of each. */
export async function toolCatalog(): Promise<CatalogEntry[]> {
  const out = await callFn<{ catalog: Raw[]; checks?: Record<string, Raw> }>('aro-connect', 'catalog');
  return (out.catalog ?? []).map((e) => ({
    id: str(e.id),
    label: str(e.label) || str(e.id),
    name: str(e.name) || str(e.label),
    url: str(e.url),
    auth: str(e.auth, 'none'),
    what: str(e.what),
    category: str(e.category),
    hasReadOnly: Array.isArray(e.readScopes) && e.readScopes.length > 0,
    note: typeof e.note === 'string' ? e.note : undefined,
    check: str(out.checks?.[str(e.id)]?.state, 'unchecked'),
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
  /** Custom connectors through ARO Bridge: whether a computer offers the service. */
  bridge?: BridgeServiceStatus;
  /** A stored custom connector: its calls, with the classes in use. */
  custom?: CustomConnector;
}

/** What the user gives: an OpenAPI description (address or text), or a GraphQL endpoint (and its schema, optionally). */
export type ApiSource =
  | { kind: 'openapi'; url?: string; text?: string }
  | { kind: 'graphql'; endpoint: string; text?: string }
  | { kind: 'custom'; via: 'cloud' | 'bridge'; base_url?: string; service?: string; template?: string; calls: CustomCall[] }
  | { kind: 'official'; provider: string };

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
  /** api_key: a word before the key, e.g. "token ". */
  prefix?: string;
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
  ...(m.bridge && typeof m.bridge === 'object'
    ? { bridge: { service: str((m.bridge as Raw).service), found: (m.bridge as Raw).found === true, online: (m.bridge as Raw).online === true, computer: typeof (m.bridge as Raw).computer === 'string' ? (m.bridge as Raw).computer as string : undefined } }
    : {}),
  ...(m.custom && typeof m.custom === 'object' ? { custom: customOf(m.custom as Raw) } : {}),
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
export async function addApi(input: {
  id?: string; name?: string; source?: ApiSource; baseUrl?: string; auth?: ApiAuthInput; aws?: { role_arn: string; region: string }; ops: ToolOp[];
}): Promise<{
  server: ToolServer; tools: ToolOp[]; stale: number; signIn?: { url: string; signInHost: string };
}> {
  const out = await callFn<{ connection: Raw; ops: Raw[]; stale?: number; signIn?: { url: string; signInHost?: string } }>('aro-connect', 'api_add', {
    ...(input.id ? { id: input.id } : {}),
    ...(input.name ? { name: input.name } : {}),
    ...(input.source ? { source: input.source } : {}),
    ...(input.baseUrl ? { base_url: input.baseUrl } : {}),
    ...(input.auth ? { auth: input.auth } : {}),
    ...(input.aws ? { aws: input.aws } : {}),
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

// ---- Custom connectors (phase E): calls the user writes, and templates for self-hosted tools ----

export const CUSTOM_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export const FIELD_TYPES = ['string', 'number', 'integer', 'boolean'] as const;
export const CALL_NAME = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
export const SERVICE_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const hasBody = (method: string) => method === 'POST' || method === 'PUT' || method === 'PATCH';

export interface CustomField {
  name: string;
  type: string;
  required: boolean;
  description?: string;
}

/** One call. `cls` is the user's pick (what ARO's approval rules use); empty until they pick. */
export interface CustomCall {
  name: string;
  description: string;
  method: string;
  path: string;
  query: CustomField[];
  body: CustomField[];
  bodyAny: boolean;
  cls: string;
}

export interface TemplateAuth { type: 'none' | 'bearer' | 'api_key' | string; name?: string; prefix?: string; help: string }

export interface ConnectorTemplate {
  id: string;
  label: string;
  what: string;
  address: string;
  auth: TemplateAuth;
  docs: string;
  bridgeCommand: string;
  calls: CustomCall[];
}

export interface BridgeServiceStatus { service: string; found: boolean; online: boolean; computer?: string }

export interface CustomConnector { via: 'cloud' | 'bridge'; service?: string; baseUrl?: string; template?: string; calls: CustomCall[] }

const fieldOf = (m: Raw): CustomField => ({
  name: str(m.name),
  type: (FIELD_TYPES as readonly string[]).includes(str(m.type)) ? str(m.type) : 'string',
  required: m.required === true,
  ...(typeof m.description === 'string' ? { description: m.description } : {}),
});

export const callOf = (m: Raw): CustomCall => ({
  name: str(m.name),
  description: str(m.description),
  method: (CUSTOM_METHODS as readonly string[]).includes(str(m.method)) ? str(m.method) : 'GET',
  path: str(m.path, '/'),
  query: ((m.query ?? []) as Raw[]).map(fieldOf),
  body: ((m.body ?? []) as Raw[]).map(fieldOf),
  bodyAny: m.bodyAny === true,
  cls: str(m.cls),
});

const customOf = (m: Raw): CustomConnector => ({
  via: m.via === 'bridge' ? 'bridge' : 'cloud',
  ...(typeof m.service === 'string' ? { service: m.service } : {}),
  ...(typeof m.base_url === 'string' ? { baseUrl: m.base_url } : {}),
  ...(typeof m.template === 'string' ? { template: m.template } : {}),
  calls: ((m.calls ?? []) as Raw[]).map(callOf),
});

/** A call as aro-connect takes it (a body only for POST, PUT and PATCH). */
export const callRequest = (c: CustomCall): CustomCall => ({
  name: c.name.trim(),
  description: c.description.trim(),
  method: c.method,
  path: c.path.trim(),
  query: c.query.filter((f) => f.name.trim()).map((f) => ({ ...f, name: f.name.trim() })),
  body: hasBody(c.method) && !c.bodyAny ? c.body.filter((f) => f.name.trim()).map((f) => ({ ...f, name: f.name.trim() })) : [],
  bodyAny: hasBody(c.method) && c.bodyAny,
  cls: c.cls,
});

/** What's wrong with a call, for the form (the server checks everything again). */
export function callProblem(c: CustomCall): string | null {
  const label = c.name.trim() || 'A call';
  if (!CALL_NAME.test(c.name.trim())) return `${label}: the name starts with a letter and has only letters, digits and _.`;
  if (!c.path.trim().startsWith('/') || /[\s?#\\]/.test(c.path.trim())) return `${label}: the path starts with / and has no spaces, ? or #.`;
  if (!c.cls) return `${label}: pick what the call does.`;
  return null;
}

export const bridgeStatusLabel = (b: BridgeServiceStatus) =>
  !b.found
    ? `No computer offers "${b.service}" yet. Run the command below on the computer that can reach it.`
    : b.online
    ? `${b.computer ?? 'Your computer'} offers "${b.service}".`
    : `${b.computer ?? 'The computer'} that offers "${b.service}" is offline. Start ARO Bridge there.`;

/** The command that adds a local service to ARO Bridge (the key is typed there, on the computer). */
export function bridgeAddCommand(service: string, address: string, keyType = 'none', keyName?: string, prefix?: string): string {
  const svc = service.trim() || 'myservice';
  const addr = address.trim() || 'http://localhost:8080';
  const key = keyType === 'bearer'
    ? ' --key-header Authorization --key-prefix "Bearer "'
    : keyType === 'api_key'
    ? ` --key-header ${keyName?.trim() || 'X-Api-Key'}${prefix ? ` --key-prefix "${prefix}"` : ''}`
    : '';
  return `node aro-bridge.mjs add-http ${svc} ${addr}${key}`;
}

/** Ready-made calls for common self-hosted tools. */
export async function connectorTemplates(): Promise<ConnectorTemplate[]> {
  const out = await callFn<{ templates?: Raw[] }>('aro-connect', 'templates', {});
  return (out.templates ?? []).map((t) => ({
    id: str(t.id),
    label: str(t.label, str(t.id)),
    what: str(t.what),
    address: str(t.address),
    auth: { type: str((t.auth as Raw | undefined)?.type, 'none'), name: (t.auth as Raw | undefined)?.name as string | undefined, prefix: (t.auth as Raw | undefined)?.prefix as string | undefined, help: str((t.auth as Raw | undefined)?.help) },
    docs: str(t.docs),
    bridgeCommand: str(t.bridge_command),
    calls: ((t.calls ?? []) as Raw[]).map(callOf),
  }));
}

// ---- Official connectors (phase F, stage 9): RunPod, AWS, Gmail and Outlook, with ARO's own operations, and the daily spending limit ----

export interface OfficialConnector {
  id: string; title: string; description: string;
  /** 'bearer' (an API key), 'aws_role' (an IAM role ARO assumes) or 'oauth2' (the user signs in: Gmail, Outlook). */
  auth: string; keyHelp: string;
  /** oauth2: where the user signs in, and whether ARO's own app is set up there (if not, the user brings one). */
  signInHost: string; aroApp: boolean;
  ops: { op: string; summary: string; cls: string; priced: boolean }[];
}

export async function officialConnectors(): Promise<OfficialConnector[]> {
  const { official } = await callFn<{ official: Raw[] }>('aro-connect', 'official');
  return (official ?? []).map((o) => ({
    id: str(o.id), title: str(o.title, str(o.id)), description: str(o.description), auth: str(o.auth, 'bearer'), keyHelp: str(o.key_help),
    signInHost: str(o.sign_in_host), aroApp: o.aro_app === true,
    ops: ((o.ops ?? []) as Raw[]).map((x) => ({ op: str(x.op), summary: str(x.summary), cls: str(x.cls, 'read'), priced: x.priced === true })),
  }));
}

/** What to create in AWS: a role that trusts ARO's principal with the user's own External ID, and policies to attach. */
export interface AwsSetup { externalId: string; principal: string; trustPolicy: string; readPolicy: string; writePolicy: string; steps: string[] }

export async function awsSetup(): Promise<AwsSetup> {
  const m = await callFn<Raw>('aro-connect', 'aws_setup');
  const json = (v: unknown) => JSON.stringify(v ?? {}, null, 2);
  return {
    externalId: str(m.external_id), principal: str(m.principal),
    trustPolicy: json(m.trust_policy), readPolicy: json(m.read_policy), writePolicy: json(m.write_policy),
    steps: ((m.steps ?? []) as unknown[]).filter((x): x is string => typeof x === 'string'),
  };
}

/** Today's spending through ARO on calls that cost money (UTC day), and the daily limit (null: none). */
export interface SpendStatus { cap: number | null; spentToday: number }
const spendOf = (m: Raw): SpendStatus => ({ cap: typeof m.cap === 'number' ? m.cap : null, spentToday: typeof m.spent_today === 'number' ? m.spent_today : 0 });

export async function spendStatus(): Promise<SpendStatus> {
  return spendOf(await callFn<Raw>('aro-connect', 'spend_get'));
}

/** Sets the daily limit in US dollars (null removes it). */
export async function setSpendLimit(dailyUsd: number | null): Promise<SpendStatus> {
  return spendOf(await callFn<Raw>('aro-connect', 'spend_set', { daily_usd: dailyUsd }));
}

/** A kind of action ARO paused after an unusual burst (for example many deleting actions in a few minutes). */
export interface ActivityHold { cls: string; until: string; calls: number; minutes: number }
const holdsOf = (m: Raw): ActivityHold[] =>
  (Array.isArray(m.holds) ? m.holds : []).map((h: Raw) => ({ cls: str(h.cls), until: str(h.until), calls: Number(h.calls) || 0, minutes: Number(h.minutes) || 0 }));

export async function activityHolds(): Promise<ActivityHold[]> {
  return holdsOf(await callFn<Raw>('aro-connect', 'activity_get'));
}

/** Lifts the pause on one kind of action (or all of them with null). */
export async function resumeActivity(cls: string | null): Promise<ActivityHold[]> {
  return holdsOf(await callFn<Raw>('aro-connect', 'activity_resume', { cls }));
}

export const HOLD_WHAT: Record<string, string> = { read: 'Reading', write: 'Changing', admin: 'Settings and access', destructive: 'Deleting', financial: 'Paid' };

export const usd = (v: number) => (v >= 100 ? `$${v.toFixed(0)}` : `$${v.toFixed(2)}`);
