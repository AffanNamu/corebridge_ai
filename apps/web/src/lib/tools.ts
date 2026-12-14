// The user's tool servers (MCP), through aro-connect, like the app (docs/ARO_CONNECT.md). Addresses, keys and sign-ins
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

const serverOf = (m: Raw): ToolServer => ({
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

export async function listToolServers(): Promise<ToolServer[]> {
  return ((await callFn<{ connections: Raw[] }>('aro-connect', 'list', { kind: 'mcp' })).connections ?? []).map(serverOf);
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
