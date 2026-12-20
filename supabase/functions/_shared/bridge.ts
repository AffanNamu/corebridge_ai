// ARO Bridge (supabase/migrations/20261214000000_aro_bridge.sql): tools that run on the user's own computer.
//
// The user runs the aro-bridge program (tools/aro-bridge), which starts their local MCP servers (Blender through
// blender-mcp, and any other stdio server they add) and asks ARO for work. Agents see those tools like any other MCP
// tool (named mcp_<server>_<tool>, so the same approval rules apply); a call is queued in Postgres, the bridge claims
// it, runs it and sends the result back, and the agent waits for it here.
//
// A bridge can also offer local HTTP services (`add-http`, docs/ARO_CONNECT.md phase E): a service on the user's network
// that ARO's cloud may not reach (Home Assistant, Gitea, …). Those are never offered to agents as tools: only a custom
// connector the user set up "via bridge" calls them, with its fixed calls, and the bridge keeps the address and the key.

import type { Db } from './db.ts';
import type { ToolDefinition } from './llm/tool_chat.ts';
import { McpError, type McpTool, resultText } from './mcp.ts';
import { cleanText } from './connect/firewall.ts';

export const BRIDGE_TOKEN = /^arob_[a-z2-7]{40}$/;
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const MAX_BRIDGE_TOOLS = 40;
const MAX_SCHEMA_CHARS = 6_000;
/** Images a tool call may send back (base64 characters, all images together). */
export const MAX_IMAGE_CHARS = 3_000_000;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

function randomFrom(alphabet: string, n: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
}

/** A pairing code the user types into aro-bridge, e.g. "K7QM-29XD" (32^8 ≈ 10^12, valid 10 minutes, works once). */
export function newPairingCode(): string {
  const raw = randomFrom(CODE_ALPHABET, 8);
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/** Codes are typed by people: case, spaces and dashes don't matter (codes never use 0, 1, O or I). */
export function normalizeCode(code: unknown): string | null {
  if (typeof code !== 'string') return null;
  const c = code.toUpperCase().replace(/[\s-]/g, '');
  return /^[2-9A-HJ-NP-Z]{8}$/.test(c) ? `${c.slice(0, 4)}-${c.slice(4)}` : null;
}

/** The bridge's own secret, kept on the user's computer (ARO stores only its hash). */
export function newBridgeToken(): string {
  return `arob_${randomFrom('abcdefghijklmnopqrstuvwxyz234567', 40)}`;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** One tool a bridge reports (stored in aro_bridges.tools). */
export interface BridgeTool {
  server: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  /** A local HTTP service (add-http): used only by custom connectors, never offered as a tool. */
  http?: boolean;
}

/** The tool name a bridge reports for a local HTTP service, and the call ARO sends it. */
export const HTTP_TOOL = '__http__';

const SERVER = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/** Cleans what a bridge says it can do; anything odd is dropped rather than trusted. */
export function parseBridgeTools(raw: unknown): BridgeTool[] {
  if (!Array.isArray(raw)) return [];
  const out: BridgeTool[] = [];
  for (const t of raw) {
    if (out.length >= MAX_BRIDGE_TOOLS) break;
    const server = typeof t?.server === 'string' ? t.server.trim() : '';
    const name = typeof t?.name === 'string' ? t.name.trim() : '';
    if (t?.http === true || name === HTTP_TOOL) {
      // A local HTTP service: only its name is kept.
      if (/^[a-z0-9][a-z0-9_-]{0,39}$/.test(server) && !out.some((o) => o.http && o.server === server)) {
        out.push({ server, name: HTTP_TOOL, description: 'A service on your network, reached through ARO Bridge.', inputSchema: { type: 'object', properties: {} }, readOnly: false, http: true });
      }
      continue;
    }
    if (!SERVER.test(server) || !/^[A-Za-z0-9_.\-\/]{1,128}$/.test(name)) continue;
    if (out.some((o) => o.server === server && o.name === name)) continue;
    let schema: Record<string, unknown> = t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema) ? t.inputSchema : {};
    if (schema.type !== 'object' || JSON.stringify(schema).length > MAX_SCHEMA_CHARS) schema = { type: 'object', properties: {} };
    out.push({
      server, name,
      description: String(t.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 400),
      inputSchema: schema,
      readOnly: t.readOnly === true,
    });
  }
  return out;
}

export interface BridgeInfo {
  id: string;
  name: string;
  online: boolean;
  last_seen: string | null;
  created_at: string;
  tools: BridgeTool[];
  /** 'cloud': an ARO Cloud Browser session (aro_cloud_start), used only by the task that started it. */
  kind?: 'computer' | 'cloud';
}

export interface ToolImage {
  data: string;
  mimeType: string;
}

/** A finished tool call: text for the model, and pictures for the user (never sent to the model). */
export interface ToolOutput {
  text: string;
  images: ToolImage[];
}

/** Pictures in an MCP result (e.g. Blender's viewport screenshot), within the size cap. */
export function resultImages(result: any): ToolImage[] {
  const out: ToolImage[] = [];
  let size = 0;
  for (const c of Array.isArray(result?.content) ? result.content : []) {
    if (c?.type !== 'image' || typeof c.data !== 'string' || !IMAGE_TYPES.has(c.mimeType)) continue;
    if (size + c.data.length > MAX_IMAGE_CHARS) break;
    size += c.data.length;
    out.push({ data: c.data, mimeType: c.mimeType });
  }
  return out;
}

/** The waiting a bridge call does; replaceable in tests. */
export interface BridgeWait {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Give up waiting at this time (the run's deadline); the call keeps going on the computer. */
  deadline?: number;
  /** How long one call may take at most (default 90 s). */
  maxMs?: number;
}

export class BridgeStillRunning extends Error {
  constructor(readonly callId: string, readonly tool: string) {
    super(`${tool} is still running on the user's computer.`);
  }
}

/** The computer didn't finish a call in time. `claimed`: it had picked the call up, so it may have run. */
export class BridgeCallExpired extends McpError {
  constructor(readonly claimed: boolean) {
    super('Your computer did not answer in time (is aro-bridge still running?).');
  }
}

/** The tools of the user's online bridges, for one agent run. */
export class BridgeRegistry {
  readonly tools: McpTool[] = [];
  private readonly where = new Map<string, { bridge: string; server: string; remote: string }>();
  readonly bridges: BridgeInfo[] = [];

  private constructor(private readonly db: Db, private readonly user: string) {}

  /**
   * Online bridges only. Tool names that clash with ones already taken (`taken`) are skipped. The user's own computers
   * unless `only` names one bridge (a browser task's cloud session): cloud sessions are never picked up by accident.
   */
  static async load(db: Db, user: string, taken: Set<string> = new Set(), max = MAX_BRIDGE_TOOLS, only?: string): Promise<BridgeRegistry> {
    const reg = new BridgeRegistry(db, user);
    const list = (await db.rpc<BridgeInfo[] | null>('aro_bridge_list', { p_user: user })) ?? [];
    // Newest first: when two computers offer the same server, the newer one wins.
    for (const b of list) {
      if (!b.online) continue;
      if (only ? b.id !== only : b.kind === 'cloud') continue;
      const tools = parseBridgeTools(b.tools);
      reg.bridges.push({ ...b, tools });
      for (const t of tools) {
        if (t.http) continue; // reached only through a custom connector's own calls
        if (reg.tools.length >= max) break;
        const name = `mcp_${slug(t.server)}_${slug(t.name)}`.slice(0, 64);
        if (taken.has(name) || reg.where.has(name)) continue;
        reg.where.set(name, { bridge: b.id, server: t.server, remote: t.name });
        reg.tools.push({
          name, server: t.server, remoteName: t.name,
          description: `[${t.server}, on ${b.name}] ${cleanText(t.description) || t.name}`,
          // Servers on the user's own computer, set up by them: "read-only" comes from their own bridge settings.
          inputSchema: t.inputSchema, readOnly: t.readOnly, cls: t.readOnly ? 'read' : 'write', exact: true,
        });
      }
    }
    return reg;
  }

  get(name: string): McpTool | undefined {
    return this.tools.find((t) => t.name === name);
  }

  definitions(): ToolDefinition[] {
    return this.tools.map((t) => ({ name: t.name, description: t.description, parameters: t.inputSchema as ToolDefinition['parameters'] }));
  }

  /** Queues the call on the computer and waits for its result. */
  async call(name: string, args: Record<string, unknown>, wait: BridgeWait = {}): Promise<ToolOutput> {
    const at = this.where.get(name);
    if (!at) throw new McpError(`Unknown tool "${name}".`);
    const queued = await this.db.rpc<{ id?: string; error?: string }>('aro_bridge_enqueue', {
      p_user: this.user, p_bridge: at.bridge, p_server: at.server, p_tool: at.remote, p_args: args,
    });
    if (!queued?.id) throw new McpError(queued?.error ?? "Couldn't send the call to your computer.");
    return await this.result(queued.id, wait, name);
  }

  /**
   * Queues the call once for this key: the same key gives back the first call instead of a new one (a step run again
   * after a timeout never repeats what it did). The caller waits for it with result().
   */
  async enqueueOnce(name: string, args: Record<string, unknown>, key: string): Promise<{ id: string; existing: boolean }> {
    const at = this.where.get(name);
    if (!at) throw new McpError(`Unknown tool "${name}".`);
    const queued = await this.db.rpc<{ id?: string; existing?: boolean; error?: string }>('aro_bridge_enqueue_once', {
      p_user: this.user, p_bridge: at.bridge, p_server: at.server, p_tool: at.remote, p_args: args, p_key: key,
    });
    if (!queued?.id) throw new McpError(queued?.error ?? "Couldn't send the call to your computer.");
    return { id: queued.id, existing: queued.existing === true };
  }

  /** Waits for a queued call. Throws BridgeStillRunning when the wait runs out first. */
  async result(callId: string, wait: BridgeWait = {}, label = 'The tool'): Promise<ToolOutput> {
    const row = await waitForCall(this.db, this.user, callId, wait, label);
    const r = row.result ?? {};
    if (row.status === 'failed' && !Array.isArray(r.content)) throw new McpError(`${row.server}: ${String(r.error ?? 'the tool failed').slice(0, 1_500)}`);
    return { text: resultText(row.server, r), images: resultImages(r) };
  }
}

/** Waits until a queued call is done or failed. Throws BridgeStillRunning when the wait runs out first. */
export async function waitForCall(db: Db, user: string, callId: string, wait: BridgeWait = {}, label = 'The tool'): Promise<{ status: string; result: any; server: string }> {
  const now = wait.now ?? Date.now;
  const sleep = wait.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const until = Math.min(now() + (wait.maxMs ?? 90_000), wait.deadline ?? Infinity);
  let delay = 400;
  while (true) {
    const row = await db.rpc<{ status: string; result: any; server: string; claimed?: boolean } | null>('aro_bridge_call_get', { p_user: user, p_call: callId });
    if (!row) throw new McpError('That tool call was not found.');
    if (row.status === 'done' || row.status === 'failed') return row;
    if (row.status === 'expired') throw new BridgeCallExpired(row.claimed !== false);
    if (now() + delay > until) throw new BridgeStillRunning(callId, label);
    await sleep(delay);
    delay = Math.min(delay * 1.5, 2_000);
  }
}

/** A request for a local HTTP service. The bridge adds the service's address and key; ARO never sees either. */
export interface BridgeHttpRequest {
  method: string;
  /** Path and query, relative to the service's address (e.g. /api/states?x=1). */
  path: string;
  headers: Record<string, string>;
  body?: string;
}

export interface BridgeHttpResponse {
  status: number;
  contentType: string;
  text: string;
}

/** Which of the user's online computers offers a local HTTP service, if any (newest first). */
export async function bridgeForService(db: Db, user: string, service: string): Promise<{ id: string; name: string; online: boolean } | null> {
  const list = ((await db.rpc<BridgeInfo[] | null>('aro_bridge_list', { p_user: user })) ?? []).filter((b) => b.kind !== 'cloud');
  const offering = list.filter((b) => parseBridgeTools(b.tools).some((t) => t.http && t.server === service));
  const b = offering.find((x) => x.online) ?? offering[0];
  return b ? { id: b.id, name: b.name, online: b.online } : null;
}

/** Sends one request to a local HTTP service through the user's bridge and waits for the answer. */
export async function bridgeHttp(db: Db, user: string, service: string, req: BridgeHttpRequest, wait: BridgeWait = {}): Promise<BridgeHttpResponse> {
  const b = await bridgeForService(db, user, service);
  if (!b) {
    throw new McpError(`No computer offers "${service}" through ARO Bridge. On the computer that can reach it, run: node aro-bridge.mjs add-http ${service} <address>`);
  }
  if (!b.online) throw new McpError(`${b.name} is offline. Start aro-bridge on it and try again.`);
  const queued = await db.rpc<{ id?: string; error?: string }>('aro_bridge_enqueue', {
    p_user: user, p_bridge: b.id, p_server: service, p_tool: HTTP_TOOL, p_args: req,
  });
  if (!queued?.id) throw new McpError(queued?.error ?? "Couldn't send the request to your computer.");
  const row = await waitForCall(db, user, queued.id, { maxMs: 60_000, ...wait }, service);
  const r = row.result ?? {};
  if (row.status === 'failed' || typeof r.status !== 'number') throw new McpError(`${service}: ${String(r.error ?? 'the request failed').slice(0, 1_500)}`);
  return { status: r.status, contentType: String(r.contentType ?? ''), text: typeof r.text === 'string' ? r.text : '' };
}
