// The user's MCP tool servers, kept on the server (docs/ARO_CONNECT.md, phase A). The address and headers are sealed
// in aro_connections (kind 'mcp'); each tool's approved version is pinned in aro_connector_ops.

import { ActivityGuard } from './activity.ts';
import { dynamicAccess } from './dynamic.ts';
import type { Db } from '../db.ts';
import { type Connection, listConnections, openConnection, saveSealedConnection } from '../integrations/connections.ts';
import { ProviderError, redact } from '../integrations/errors.ts';
import {
  type DiscoveredTool, McpAuthError, McpClient, McpError, McpRegistry, type McpServerConfig, type PinFn, type PinnedTool, parseMcpServer, serverSlug,
  serverSecrets, type ServerReport,
} from '../mcp.ts';
import { isOpClass, type OpClass } from './classes.ts';
import type { NetDeps } from './net.ts';
import { serverConfigOf } from './mcp_oauth.ts';
import { apiClientFactoryFor } from './api_client.ts';
import { SpendGuard } from './spend.ts';
import type { ApiOp, ApiWay } from './api_spec.ts';

export const MAX_MCP_CONNECTIONS = 10;

type Env = (name: string) => string | undefined;

/** One tool as stored: what the user sees and decides on. */
export interface StoredOp {
  op: string;
  cls: OpClass;
  aro_cls: OpClass;
  enabled: boolean;
  def_hash: string;
  state: 'new' | 'changed' | 'approved';
  usable: boolean;
  definition: OpDefinition;
}

/** What the review screen shows about a tool. Never secrets. */
export interface OpDefinition {
  name: string;
  title?: string;
  description: string;
  reason: string;
  suggest_read: boolean;
  flag: string | null;
  exact: boolean;
  hints: { readOnly?: boolean; destructive?: boolean };
  params: string[];
  /** Web APIs: what it calls, e.g. "GET /pets/{petId}" or "query issues". */
  call?: string;
}

/** The user's choice for one tool, bound to the version they looked at. */
export interface OpChoice {
  op: string;
  def_hash: string;
  enabled: boolean;
  cls: OpClass;
}

export function opDefinition(t: DiscoveredTool): OpDefinition {
  return {
    name: t.name, ...(t.title ? { title: t.title } : {}), description: t.description, reason: t.classification.reason,
    suggest_read: t.classification.suggestRead, flag: t.flag, exact: t.exact, hints: t.hints,
    params: Object.keys(t.inputSchema.properties ?? {}).slice(0, 30),
  };
}

/** What ARO proposes before the user decides: suggested read tools as read, the rest with ARO's class; flagged ones off. */
export function proposedChoice(t: { remoteName: string; defHash: string; flag: string | null; classification: DiscoveredTool['classification'] }): OpChoice {
  return {
    op: t.remoteName, def_hash: t.defHash, enabled: !t.flag,
    cls: t.classification.suggestRead ? 'read' : t.classification.cls,
  };
}

/** Choices sent by the app, checked. */
export function parseChoices(raw: unknown): OpChoice[] | string {
  if (!Array.isArray(raw) || raw.length > 64) return 'Send the tools as a list (at most 64).';
  const out: OpChoice[] = [];
  for (const c of raw) {
    if (typeof c?.op !== 'string' || !c.op || c.op.length > 128) return 'Each tool needs its name.';
    if (typeof c.def_hash !== 'string' || !/^[0-9a-f]{64}$/.test(c.def_hash)) return 'Each tool needs the version you looked at.';
    if (!isOpClass(c.cls)) return 'Each tool needs a class: read, write, admin, destructive or financial.';
    out.push({ op: c.op, def_hash: c.def_hash, enabled: c.enabled === true, cls: c.cls });
  }
  return out;
}

/** The credential kept for a server: its address and headers. */
function credentialOf(config: McpServerConfig): string {
  return JSON.stringify({ url: config.url, headers: config.headers });
}

export async function accountIdOf(url: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  return `url:${Array.from(new Uint8Array(bytes).slice(0, 20), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export async function listMcpConnections(db: Db, user: string): Promise<Connection[]> {
  return await listConnections(db, user, 'mcp');
}

/** Every connection whose tools the user picks: tool servers and web APIs (phase D). */
export async function listToolConnections(db: Db, user: string): Promise<Connection[]> {
  const [mcp, api] = await Promise.all([listConnections(db, user, 'mcp'), listConnections(db, user, 'api')]);
  return [...mcp, ...api];
}

/** A web API's stored operations. */
export async function apiOpsOf(db: Db, user: string, id: string): Promise<{ way: ApiWay; ops: ApiOp[]; official?: string } | null> {
  const row = await db.rpc<{ way: ApiWay; spec: { ops?: ApiOp[]; official?: { provider?: string } } } | null>('aro_connector_get', { p_user: user, p_connection: id });
  if (!row || !Array.isArray(row.spec?.ops)) return null;
  return { way: row.way, ops: row.spec.ops, ...(row.way === 'official' && row.spec.official?.provider ? { official: row.spec.official.provider } : {}) };
}

/**
 * The stored servers ready to use, with their address and headers opened (server side only). Signed-in servers get a
 * fresh access token; one whose sign-in ended is left out (and marked "needs sign-in").
 */
export async function openMcpServers(db: Db, env: Env, user: string, net: NetDeps = {}, only?: string[]): Promise<McpServerConfig[]> {
  const listed = (await listToolConnections(db, user)).filter((c) => c.status === 'ok' && (!only || only.includes(c.id))).slice(0, MAX_MCP_CONNECTIONS);
  const dyn = dynamicAccess(env, user);
  const opened = await Promise.all(listed.map(async (c) => {
    const conn = await openConnection(db, env, user, c.id).catch(() => null);
    if (!conn?.credential) return null;
    const config = await serverConfigOf(db, env, user, conn, net).catch(() => null);
    if (!config) return null;
    if (conn.kind !== 'api') return dyn.mcp(config.url) ? config : null;
    // A web API: its operations as the user picked them. Official ones (RunPod, AWS) aren't dynamic.
    const api = await apiOpsOf(db, user, conn.id).catch(() => null);
    if (!api || (api.way !== 'official' && !dyn.api())) return null;
    return { ...config, api };
  }));
  return opened.filter((c): c is McpServerConfig & { id: string } => !!c?.id);
}

/**
 * Checks a server can be added: no other server with the same name, at most MAX_MCP_CONNECTIONS. Returns the id of the
 * stored server with the same address, if any (it is updated in place).
 */
export async function checkCanAdd(db: Db, user: string, config: McpServerConfig, provider: 'mcp' | 'api' = 'mcp'): Promise<string | null> {
  const accountId = await accountIdOf(config.url);
  const existing = await listToolConnections(db, user);
  // The same address again keeps its connection; a name used by another server would mix up their tools.
  const sameAddress = await db.rpc<string | null>('aro_connection_find', { p_user: user, p_provider: provider, p_host: new URL(config.url).hostname, p_account_id: accountId });
  if (existing.some((c) => c.id !== sameAddress && serverSlug(c.login) === serverSlug(config.name))) {
    throw new ProviderError(`You already have a connected tool called "${config.name}". Pick another name.`, { provider, kind: 'invalid', status: 400 });
  }
  if (!sameAddress && existing.length >= MAX_MCP_CONNECTIONS) {
    throw new ProviderError(`You have ${MAX_MCP_CONNECTIONS} tool servers and APIs connected. Remove one first.`, { provider, kind: 'invalid', status: 400 });
  }
  return sameAddress;
}

/** Records what each server offers now and returns which tools may be used, as the user approved them. */
export function pinWith(db: Db, user: string): PinFn {
  return async (config, tools) => {
    const out = await db.rpc<{ ops?: StoredOp[]; error?: string }>('aro_connector_ops_sync', {
      p_user: user, p_connection: config.id,
      p_ops: tools.map((t) => ({ op: t.remoteName, cls: t.classification.cls, def_hash: t.defHash, definition: opDefinition(t) })),
    });
    if (!out?.ops) throw new McpError(out?.error ?? "Couldn't check the server's tools.");
    return new Map<string, PinnedTool>(out.ops.map((o) => [o.op, { cls: o.cls, usable: o.usable }]));
  };
}

/**
 * Saves when each stored server was last reached, and the error if it wasn't. A signed-in server that refuses its
 * (fresh) token is marked "needs sign-in": the user revoked ARO's access, or it needs more access.
 */
export async function recordHealth(db: Db, user: string, report: ServerReport[], signedIn: Set<string> = new Set()): Promise<void> {
  await Promise.all(report.filter((r) => r.connectionId).map(async (r) => {
    await db.rpc('aro_connection_checked', { p_user: user, p_id: r.connectionId, p_error: r.ok ? null : r.error ?? 'error' }).catch(() => {});
    if (!r.ok && r.signIn && signedIn.has(r.connectionId!)) {
      await db.rpc('aro_connection_mark', { p_user: user, p_id: r.connectionId, p_status: 'needs_reauth' }).catch(() => {});
    }
  }));
}

/** Connects to a server and lists its tools, without saving anything (for the review before adding it). */
export async function probeServer(config: McpServerConfig, net: NetDeps): Promise<{ client: McpClient; tools: DiscoveredTool[] }> {
  const client = new McpClient(config, net);
  await client.initialize();
  return { client, tools: await client.listTools() };
}

/** What the app shows for a tool before it is saved. */
export function proposalOut(t: DiscoveredTool) {
  return { op: t.remoteName, def_hash: t.defHash, cls: t.classification.cls, proposed: proposedChoice(t), definition: opDefinition(t) };
}

/**
 * Adds a server (or updates the one with the same address): checks it, seals it, records its tools and applies the
 * user's choices. Without choices, ARO's proposals are applied (moving servers saved by older app versions).
 */
export async function saveMcpServer(
  db: Db, env: Env, user: string, raw: unknown, choices: OpChoice[] | 'proposed', net: NetDeps,
): Promise<{ connection: Connection; ops: StoredOp[]; stale: number }> {
  const config = parseMcpServer(raw);
  if (typeof config === 'string') throw new ProviderError(config, { provider: 'mcp', kind: 'invalid', status: 400 });
  const accountId = await accountIdOf(config.url);
  await checkCanAdd(db, user, config);
  let tools: DiscoveredTool[];
  try {
    tools = (await probeServer(config, net)).tools;
  } catch (err) {
    throw new ProviderError(err instanceof McpError ? err.message : "Couldn't connect to that tool server.", { provider: 'mcp', kind: 'unavailable', status: 502 });
  }
  const connection = await saveSealedConnection(db, env, user, {
    provider: 'mcp', kind: 'mcp', host: new URL(config.url).hostname, auth: Object.keys(config.headers).length ? 'header' : 'none',
    login: config.name, accountId, scopes: [], credential: credentialOf(config),
  });
  await pinWith(db, user)({ ...config, id: connection.id }, tools);
  const picks = choices === 'proposed' ? tools.map(proposedChoice) : choices;
  const out = await db.rpc<{ ops?: StoredOp[]; stale?: number; error?: string }>('aro_connector_ops_review', {
    p_user: user, p_connection: connection.id, p_ops: picks,
  });
  if (!out?.ops) throw new ProviderError(out?.error ?? "Couldn't save the tools.", { provider: 'mcp', kind: 'invalid', status: 400 });
  await db.rpc('aro_connection_checked', { p_user: user, p_id: connection.id, p_error: null }).catch(() => {});
  return { connection, ops: out.ops, stale: out.stale ?? 0 };
}

/** Reads a stored server's tools again (records changes) and returns them for review. */
export async function refreshMcpServer(db: Db, env: Env, user: string, id: string, net: NetDeps): Promise<{ connection: Connection; ops: StoredOp[]; error?: string }> {
  const known = (await listMcpConnections(db, user)).find((c) => c.id === id);
  if (!known) throw new ProviderError('Tool server not found.', { provider: 'mcp', kind: 'not_found', status: 404 });
  const conn = known.status === 'ok' ? await openConnection(db, env, user, id).catch(() => null) : null;
  const config = conn ? await serverConfigOf(db, env, user, conn, net).catch(() => null) : null;
  const latest = async () => (await listMcpConnections(db, user)).find((c) => c.id === id) ?? known;
  if (!config) {
    const connection = await latest();
    const error = connection.auth === 'oauth' ? 'The sign-in has ended. Sign in again to use this tool server.' : "This tool server's details couldn't be opened. Connect it again.";
    return { connection, ops: await listOps(db, user, id), error };
  }
  try {
    const { tools } = await probeServer(config, net);
    await pinWith(db, user)(config, tools);
    await db.rpc('aro_connection_checked', { p_user: user, p_id: id, p_error: null }).catch(() => {});
    return { connection: await latest(), ops: await listOps(db, user, id) };
  } catch (err) {
    const message = redact(err instanceof McpError ? err.message : "Couldn't connect to that tool server.", serverSecrets(config));
    await recordHealth(db, user, [{ server: config.name, ok: false, error: message, signIn: err instanceof McpAuthError, connectionId: id }], new Set(config.oauth ? [id] : []));
    return { connection: await latest(), ops: await listOps(db, user, id), error: message };
  }
}

export async function listOps(db: Db, user: string, id: string): Promise<StoredOp[]> {
  return (await db.rpc<StoredOp[]>('aro_connector_ops_list', { p_user: user, p_connection: id })) ?? [];
}

export async function reviewOps(db: Db, user: string, id: string, choices: OpChoice[]): Promise<{ ops: StoredOp[]; stale: number }> {
  const out = await db.rpc<{ ops?: StoredOp[]; stale?: number; error?: string }>('aro_connector_ops_review', { p_user: user, p_connection: id, p_ops: choices });
  if (!out?.ops) throw new ProviderError(out?.error ?? 'Tool server not found.', { provider: 'mcp', kind: 'not_found', status: 404 });
  return { ops: out.ops, stale: out.stale ?? 0 };
}

/**
 * The tool servers for one live request: the user's stored servers. Servers an older app version still sends with the
 * request are first moved to the stored ones (with ARO's proposals, as the app's own move does) and used from there;
 * they are used per request only when there is no database. Undefined when there are none.
 */
export async function loadMcp(opts: {
  db?: Db | null; env: Env; user: string; legacy: McpServerConfig[]; net: NetDeps; stored: boolean;
  /** Only these stored servers (Chat and Research use the ones the user mentioned). */
  only?: string[];
}): Promise<McpRegistry | undefined> {
  const { db, env, user, net } = opts;
  const open = () => db && opts.stored ? openMcpServers(db, env, user, net, opts.only).catch((e) => {
    console.error('tool servers: loading failed', e instanceof Error ? e.message : e);
    return [] as McpServerConfig[];
  }) : Promise.resolve([] as McpServerConfig[]);
  let stored = await open();
  const dyn = dynamicAccess(env, user);
  let legacy = opts.legacy.filter((l) => dyn.mcp(l.url)).filter((l) => !stored.some((s) => serverSlug(s.name) === serverSlug(l.name) || s.url === l.url));
  const moveFailed: ServerReport[] = [];
  if (db && opts.stored && legacy.length) {
    const known = await listMcpConnections(db, user).catch(() => [] as Connection[]);
    for (const l of legacy) {
      if (known.some((c) => serverSlug(c.login) === serverSlug(l.name))) continue; // stored, but signed out or failing
      try {
        await saveMcpServer(db, env, user, { name: l.name, url: l.url, headers: l.headers }, 'proposed', net);
      } catch (e) {
        moveFailed.push({ server: l.name, ok: false, error: `Couldn't move it to your Connected tools: ${e instanceof Error ? e.message : 'error'}` });
      }
    }
    stored = await open();
    legacy = [];
  }
  if (!stored.length && !legacy.length && !moveFailed.length) return undefined;
  const reg = stored.length || legacy.length
    ? await McpRegistry.connect([...stored, ...legacy], net, { pin: db ? pinWith(db, user) : undefined, client: apiClientFactoryFor(db ? { db, user } : undefined, env) })
    : new McpRegistry();
  reg.report.push(...moveFailed);
  // Money controls: financial calls are priced, capped per day and recorded.
  if (db) {
    reg.spend = new SpendGuard(db, user);
    reg.activity = new ActivityGuard(db, user);
  }
  if (db) await recordHealth(db, user, reg.report, new Set(stored.filter((s) => s.oauth && s.id).map((s) => s.id!)));
  return reg;
}

/** One status line per server. */
export function reportLine(r: ServerReport): string {
  if (!r.ok) return `Couldn't connect ${r.server}: ${r.error}`;
  const held = r.held ? `; ${r.held} wait${r.held === 1 ? 's' : ''} for your review in Tool servers` : '';
  return `Connected ${r.server} (${r.tools} tool${r.tools === 1 ? '' : 's'}${held}).`;
}
