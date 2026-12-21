// Web APIs the user connects from an OpenAPI description or a GraphQL schema (docs/ARO_CONNECT.md, phase D).
//
// Import: ARO reads the description (from its address through the network guard, or an uploaded file) and lists every
// operation with its class; nothing is saved. Save: the user picks the base address (one the description lists), the
// sign-in and up to 64 operations; ARO reads the description again, keeps only the picked operations whose fingerprint
// is the one the user saw, seals the key, stores the compiled operations and pins them like tool-server tools.
// Refresh: the description is read again; an operation that changed waits for the user's review, one that disappeared
// is dropped.
//
// Custom connectors (phase E, custom.ts) take the same path with calls the user wrote instead of a description. They
// run from ARO's cloud (a public https address) or through ARO Bridge on the user's computer (any address it can reach;
// the computer keeps the address and the key, and ARO stores only the service's name).

import type { Db } from '../db.ts';
import { type Connection, openConnection, saveSealedConnection } from '../integrations/connections.ts';
import { ProviderError } from '../integrations/errors.ts';
import { McpError, parseMcpServer } from '../mcp.ts';
import {
  type ApiImport, type ApiOp, ApiSpecError, type ApiWay, type AuthOption, fetchDescription, MAX_KEPT_OPS,
} from './api_spec.ts';
import { bridgeForService } from '../bridge.ts';
import { isOpClass, type OpClass, stricter } from './classes.ts';
import { officialById } from './official/index.ts';
import { AWS_REGION, awsExternalId, checkRole, ROLE_ARN } from './official/aws.ts';
import { compileOfficial, scopesFor } from './official/provider.ts';
import { compileCustom, type CustomCall, type CustomSpec, type CustomVia, parseCustomCalls, SERVICE_NAME, templateById } from './custom.ts';
import { cleanText } from './firewall.ts';
import { compileGraphql, introspect, schemaFromFile } from './graphql.ts';
import { type AppClient, redirectUri, serverConfigOf, startApiSignIn } from './mcp_oauth.ts';
import { accountIdOf, checkCanAdd, listOps, type OpChoice, type OpDefinition, type StoredOp } from './mcp_store.ts';
import { type NetDeps, urlProblem } from './net.ts';
import { compileOpenApi, parseDescription } from './openapi.ts';

type Env = (name: string) => string | undefined;

const invalid = (message: string, status = 400) => new ProviderError(message, { provider: 'api', kind: 'invalid', status });

/** Where the description comes from. */
export interface ApiSource {
  kind: ApiWay;
  /** OpenAPI: the description's address. */
  url?: string;
  /** An uploaded file: OpenAPI (JSON or YAML), or a GraphQL schema (SDL or an introspection result). */
  text?: string;
  /** GraphQL: the endpoint ARO calls (and asks for its schema when no file is given). */
  endpoint?: string;
  /** Official connectors (phase F): the provider, e.g. runpod. */
  official?: string;
  /** Custom: the calls the user wrote, and where they run. */
  custom?: { calls: CustomCall[]; via: CustomVia; base?: string; service?: string; template?: string };
}

/** The sign-in the user picked, with the secret they typed (only ever sent to aro-connect, then sealed). */
export interface ApiAuthInput {
  type: 'none' | 'api_key' | 'bearer' | 'basic' | 'oauth2';
  /** The description's scheme this follows, if any. */
  scheme?: string;
  in?: 'header' | 'query';
  name?: string;
  value?: string;
  username?: string;
  password?: string;
  /** api_key: a word before the key in its header (e.g. "token "), as some services want. */
  prefix?: string;
  /** OAuth: the user's own app, for sign-in servers that don't accept ARO's. */
  client_id?: string;
  client_secret?: string;
}

/** AWS: the role ARO assumes (no AWS key of the user's is kept). */
interface StoredAws {
  role_arn: string;
  region: string;
  external_id: string;
}

/** What the connector row keeps about the sign-in: never a secret. */
type StoredAuth = Omit<AuthOption, 'description' | 'unsupported'>;

/** Private and local addresses are reached only through ARO Bridge. */
const PRIVATE_HINT = 'ARO can only reach it through ARO Bridge on a computer on the same network: choose "On my computer".';

function parseCustomSource(raw: any): ApiSource | string {
  const calls = parseCustomCalls(raw.calls);
  if (typeof calls === 'string') return calls;
  const template = typeof raw.template === 'string' && templateById(raw.template) ? raw.template : undefined;
  if (raw.via === 'bridge') {
    const service = typeof raw.service === 'string' ? raw.service.trim() : '';
    if (!SERVICE_NAME.test(service)) return 'Give the service a short name, as you add it in ARO Bridge (lowercase letters, digits, - or _).';
    return { kind: 'custom', custom: { calls, via: 'bridge', service, ...(template ? { template } : {}) } };
  }
  const base = typeof raw.base_url === 'string' ? raw.base_url.trim().replace(/\/+$/, '') : '';
  if (!base) return "Give the API's address.";
  const problem = base.length > 500 ? 'too long' : urlProblem(base);
  if (problem) {
    return problem === 'The address must start with https://' && !/^http:\/\//i.test(base)
      ? `The address isn't usable: ${problem}`
      : `ARO's cloud can't call ${base}: ${problem.replace(/\.$/, '')}. ${PRIVATE_HINT}`;
  }
  return { kind: 'custom', custom: { calls, via: 'cloud', base: new URL(base).toString().replace(/\/+$/, ''), ...(template ? { template } : {}) } };
}

export function parseSource(raw: any): ApiSource | string {
  const kind = raw?.kind;
  if (kind === 'custom') return parseCustomSource(raw);
  if (kind === 'official') {
    const p = officialById(raw.provider);
    return p ? { kind, official: p.id } : 'ARO has no official connector for that service.';
  }
  if (kind !== 'openapi' && kind !== 'graphql') return 'Say whether it is an OpenAPI description or a GraphQL API.';
  const url = typeof raw.url === 'string' && raw.url.trim() ? raw.url.trim() : undefined;
  const text = typeof raw.text === 'string' && raw.text.trim() ? raw.text : undefined;
  const endpoint = typeof raw.endpoint === 'string' && raw.endpoint.trim() ? raw.endpoint.trim() : undefined;
  if (text && text.length > 8_000_000) return 'That file is too large.';
  if (kind === 'openapi') {
    if (!url && !text) return "Give the description's address, or upload the file.";
    if (url && (url.length > 1000 || urlProblem(url))) return `The description's address isn't usable: ${urlProblem(url) ?? 'too long'}`;
    return { kind, ...(url && !text ? { url } : {}), ...(text ? { text } : {}) };
  }
  if (!endpoint) return 'Give the GraphQL endpoint ARO should call.';
  if (endpoint.length > 1000 || urlProblem(endpoint)) return `The endpoint isn't usable: ${urlProblem(endpoint) ?? 'too long'}`;
  return { kind, endpoint: new URL(endpoint).toString(), ...(text ? { text } : {}) };
}

/** The headers and query values a sign-in puts on every request. */
function keysOf(auth: ApiAuthInput): { headers: Record<string, string>; query?: Record<string, string> } {
  const value = (v: unknown, what: string) => {
    if (typeof v !== 'string' || !v.trim()) throw invalid(`Enter the ${what}.`);
    if (v.length > 4_000 || /[\r\n\0]/.test(v)) throw invalid(`The ${what} isn't valid.`);
    return v.trim();
  };
  switch (auth.type) {
    case 'none':
    case 'oauth2':
      return { headers: {} };
    case 'bearer':
      return { headers: { Authorization: `Bearer ${value(auth.value, 'token')}` } };
    case 'basic': {
      const user = value(auth.username, 'user name');
      if (user.includes(':')) throw invalid("The user name can't contain a colon.");
      const bytes = new TextEncoder().encode(`${user}:${value(auth.password, 'password')}`);
      return { headers: { Authorization: `Basic ${btoa(String.fromCharCode(...bytes))}` } };
    }
    case 'api_key': {
      const name = typeof auth.name === 'string' ? auth.name.trim() : '';
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name)) throw invalid("Enter the key's name (for example X-Api-Key).");
      let key = value(auth.value, 'key');
      if (auth.in === 'query') return { headers: {}, query: { [name]: key } };
      if (typeof auth.prefix === 'string' && auth.prefix) {
        if (!/^[A-Za-z-]{1,16} $/.test(auth.prefix)) throw invalid("The key's prefix isn't valid.");
        if (!key.toLowerCase().startsWith(auth.prefix.toLowerCase())) key = `${auth.prefix}${key}`;
      }
      if (/^(host|cookie|content-type|content-length|accept|connection|transfer-encoding|user-agent|origin)$/i.test(name)) {
        throw invalid(`"${name}" can't carry a key.`);
      }
      return { headers: { [name]: key } };
    }
  }
}

/** Reads a description and compiles it. `headers`: a sign-in for GraphQL endpoints that want one before showing the schema. */
export async function importApi(src: ApiSource, net: NetDeps, headers: Record<string, string> = {}): Promise<ApiImport> {
  if (src.kind === 'official') {
    const p = officialById(src.official);
    if (!p) throw invalid('ARO has no official connector for that service.');
    const ops = await compileOfficial(p);
    return {
      way: 'official', title: p.title, version: '', description: p.description, servers: [p.base],
      auth: p.auth === 'bearer'
        ? [{ id: 'bearer', type: 'bearer', description: p.keyHelp }]
        : p.auth === 'oauth2' && p.oauth ? [{ id: 'oauth2', type: 'oauth2', description: p.keyHelp, oauth: { ...p.oauth } }] : [],
      ops, total: ops.length, warnings: [],
    };
  }
  if (src.kind === 'custom') {
    const c = src.custom!;
    return {
      way: 'custom', title: templateById(c.template)?.label ?? 'Custom API', version: '', description: '',
      servers: [c.via === 'bridge' ? `bridge://${c.service}` : c.base!], auth: [], ops: await compileCustom(c.calls), total: c.calls.length, warnings: [],
    };
  }
  try {
    if (src.kind === 'graphql') {
      const schema = src.text ? schemaFromFile(src.text) : await introspect(src.endpoint!, headers, net);
      return await compileGraphql(schema, src.endpoint!);
    }
    const text = src.text ?? await fetchDescription(src.url!, net);
    return await compileOpenApi(parseDescription(text), src.url);
  } catch (err) {
    if (err instanceof ApiSpecError) throw invalid(err.message, 422);
    throw err;
  }
}

const callLabel = (op: ApiOp) => op.graphql ? `${op.graphql.kind} ${op.graphql.field}` : `${op.method} ${op.path}`;

/** What the review screen shows about an operation. */
export function apiOpDefinition(op: ApiOp): OpDefinition {
  return {
    name: op.id, ...(op.summary ? { title: op.summary } : {}), description: op.description, reason: op.reason, suggest_read: false,
    flag: op.flag, exact: op.exact, hints: {}, params: Object.keys(op.input.properties ?? {}).slice(0, 30), call: callLabel(op),
  };
}

/** One operation as the app lists it before saving: ARO's class and what it proposes. */
export function apiProposal(op: ApiOp, proposeOn: boolean) {
  return {
    op: op.id, def_hash: op.hash, cls: op.cls,
    proposed: { op: op.id, def_hash: op.hash, enabled: proposeOn && !op.flag && op.cls === 'read', cls: op.cls },
    definition: apiOpDefinition(op),
  };
}

/** The import as the app shows it: no secrets, every listed operation, the address to register for an own app. */
export function importOut(imp: ApiImport, env: Env, picked?: Set<string>, classes?: Map<string, string>) {
  const proposeOn = imp.ops.length <= MAX_KEPT_OPS;
  return {
    way: imp.way, title: imp.title, version: imp.version, description: imp.description, servers: imp.servers, auth: imp.auth,
    total: imp.total, warnings: imp.warnings, max_ops: MAX_KEPT_OPS, redirect_uri: redirectUri(env),
    ops: imp.ops.map((op) => {
      const p = apiProposal(op, proposeOn);
      // Custom calls: every call is used, with the class the user picked.
      if (classes) return { ...p, proposed: { ...p.proposed, enabled: true, cls: classes.get(op.id) ?? p.proposed.cls } };
      return picked ? { ...p, proposed: { ...p.proposed, enabled: picked.has(op.id) } } : p;
    }),
  };
}

function storedAuth(input: ApiAuthInput, imp: ApiImport): StoredAuth {
  if (input.type === 'oauth2') {
    const scheme = imp.auth.find((a) => a.id === input.scheme && a.type === 'oauth2' && !a.unsupported) ?? imp.auth.find((a) => a.type === 'oauth2' && !a.unsupported);
    if (!scheme?.oauth) throw invalid("The description doesn't offer an OAuth sign-in ARO can use.");
    return { id: scheme.id, type: 'oauth2', oauth: scheme.oauth };
  }
  return { id: input.scheme ?? input.type, type: input.type, ...(input.type === 'api_key' ? { in: input.in === 'query' ? 'query' : 'header', name: input.name } : {}) };
}

function appOf(input: ApiAuthInput): AppClient | undefined {
  if (input.type !== 'oauth2' || typeof input.client_id !== 'string' || !input.client_id.trim()) return undefined;
  const id = input.client_id.trim();
  if (id.length > 500 || /[\s\0]/.test(id)) throw invalid("The client ID isn't valid.");
  const secret = typeof input.client_secret === 'string' && input.client_secret.trim() ? input.client_secret.trim() : undefined;
  if (secret && (secret.length > 2_000 || /[\r\n\0]/.test(secret))) throw invalid("The client secret isn't valid.");
  return { client_id: id, ...(secret ? { client_secret: secret } : {}), auth_method: secret ? 'client_secret_basic' : 'none' };
}

async function syncAndReview(db: Db, user: string, id: string, ops: ApiOp[], choices: OpChoice[]): Promise<{ ops: StoredOp[]; stale: number }> {
  const synced = await db.rpc<{ ops?: StoredOp[]; error?: string }>('aro_connector_ops_sync', {
    p_user: user, p_connection: id, p_ops: ops.map((o) => ({ op: o.id, cls: o.cls, def_hash: o.hash, definition: apiOpDefinition(o) })),
  });
  if (!synced?.ops) throw invalid(synced?.error ?? "Couldn't save the operations.");
  if (!choices.length) return { ops: synced.ops, stale: 0 };
  const out = await db.rpc<{ ops?: StoredOp[]; stale?: number; error?: string }>('aro_connector_ops_review', { p_user: user, p_connection: id, p_ops: choices });
  if (!out?.ops) throw invalid(out?.error ?? "Couldn't save the operations.");
  return { ops: out.ops, stale: out.stale ?? 0 };
}

/** The stored source of an API connection, and its row. */
async function storedRow(db: Db, user: string, id: string) {
  return await db.rpc<{ way: ApiWay; source_url: string | null; title: string; spec: { ops: ApiOp[]; auth: StoredAuth; custom?: CustomSpec; official?: { provider: string } } } | null>('aro_connector_get', { p_user: user, p_connection: id });
}

/** Official connectors: ARO fixes each operation's class, and the user may only make it stricter. */
export function clampChoices(choices: OpChoice[], ops: { id: string; cls: OpClass }[]): OpChoice[] {
  return choices.map((c) => {
    const op = ops.find((o) => o.id === c.op);
    return op ? { ...c, cls: stricter(c.cls as OpClass, op.cls) } : c;
  });
}

/** The same for a stored connection: unchanged unless it is an official connector. */
export async function clampStored(db: Db, user: string, id: string, choices: OpChoice[]): Promise<OpChoice[]> {
  const row = await storedRow(db, user, id).catch(() => null);
  if (row?.way !== 'official') return choices;
  const p = officialById(row.spec.official?.provider);
  return clampChoices(choices, p ? p.ops : row.spec.ops);
}

/** The import again for a stored API (to change its operations): its picked operations are marked. */
export async function reimportApi(db: Db, env: Env, user: string, id: string, text: string | undefined, net: NetDeps) {
  const conn = await openConnection(db, env, user, id).catch(() => null);
  const row = conn?.kind === 'api' ? await storedRow(db, user, id) : null;
  if (!conn || !row) throw new ProviderError('API not found.', { provider: 'api', kind: 'not_found', status: 404 });
  const base = JSON.parse(conn.credential).url as string;
  if (row.way === 'custom') return await customOut(db, env, user, id, row);
  if (row.way === 'official') {
    const imp = await importApi({ kind: 'official', official: row.spec.official?.provider }, net);
    return { ...importOut(imp, env, new Set(row.spec.ops.map((o) => o.id))), official: row.spec.official?.provider };
  }
  const src: ApiSource = row.way === 'graphql' ? { kind: 'graphql', endpoint: base, ...(text ? { text } : {}) } : { kind: 'openapi', ...(text ? { text } : { url: row.source_url ?? undefined }) };
  if (src.kind === 'openapi' && !src.url && !src.text) throw invalid('This API was added from a file. Upload the file again to change its operations.');
  const config = await serverConfigOf(db, env, user, conn, net).catch(() => null);
  const imp = await importApi(src, net, config?.headers ?? {});
  return importOut(imp, env, new Set(row.spec.ops.map((o) => o.id)));
}

/**
 * Saves an API connection, or changes a stored one (`id`: its operations, and the sign-in when a new one is given).
 * Returns the connection, its operations, and for OAuth the sign-in to open.
 */
export async function saveApi(
  db: Db, env: Env, user: string,
  input: { id?: string; name?: unknown; source?: unknown; base_url?: unknown; auth?: unknown; ops?: unknown; aws?: unknown },
  choices: OpChoice[], net: NetDeps,
): Promise<{ connection: Connection; ops: StoredOp[]; stale: number; signIn?: { url: string; expiresInSeconds: number; signInHost: string } }> {
  let existing: (Connection & { credential: string }) | null = null;
  let row: Awaited<ReturnType<typeof storedRow>> = null;
  if (input.id !== undefined) {
    existing = typeof input.id === 'string' ? await openConnection(db, env, user, input.id).catch(() => null) : null;
    row = existing?.kind === 'api' ? await storedRow(db, user, existing.id) : null;
    if (!existing || !row) throw new ProviderError('API not found.', { provider: 'api', kind: 'not_found', status: 404 });
  }
  const oldCredential = existing
    ? JSON.parse(existing.credential) as { url: string; headers: Record<string, string>; query?: Record<string, string>; bridge?: string; aws?: StoredAws }
    : null;
  const name = existing ? existing.login : typeof input.name === 'string' ? input.name.trim() : '';
  let baseRaw = existing ? oldCredential!.url : typeof input.base_url === 'string' ? input.base_url.trim().replace(/\/+$/, '') : '';
  const authInput = (input.auth && typeof input.auth === 'object' ? input.auth : (existing ? null : { type: 'none' })) as ApiAuthInput | null;
  if (authInput && !['none', 'api_key', 'bearer', 'basic', 'oauth2'].includes(authInput.type)) throw invalid('Pick how ARO signs in to the API.');

  // The source: what the user gave now, else the stored one.
  let src: ApiSource;
  if (input.source !== undefined) {
    const parsed = parseSource(input.source);
    if (typeof parsed === 'string') throw invalid(parsed);
    src = parsed;
  } else if (row?.way === 'custom') {
    const spec = row.spec.custom;
    if (!spec) throw invalid('This connector has no stored calls. Add it again.');
    src = { kind: 'custom', custom: { calls: spec.calls, via: spec.via, ...(spec.via === 'bridge' ? { service: spec.service } : { base: baseRaw }), template: spec.template } };
  } else if (row?.way === 'official') {
    src = { kind: 'official', official: row.spec.official?.provider };
  } else if (row) {
    src = row.way === 'graphql' ? { kind: 'graphql', endpoint: baseRaw } : { kind: 'openapi', url: row.source_url ?? undefined };
    if (src.kind === 'openapi' && !src.url) throw invalid('This API was added from a file. Upload the file again.');
  } else {
    throw invalid("Give the API's description.");
  }
  if (src.kind === 'graphql' && baseRaw && src.endpoint!.replace(/\/+$/, '') !== baseRaw.replace(/\/+$/, '')) throw invalid('For GraphQL, the address ARO calls is the endpoint.');
  if (existing && row && ((src.kind === 'custom') !== (row.way === 'custom') || (src.kind === 'official') !== (row.way === 'official'))) {
    throw invalid("A connector's kind can't change. Add it again.");
  }
  const official = src.kind === 'official' ? officialById(src.official) : undefined;
  if (src.kind === 'official') {
    if (!official) throw invalid('ARO has no official connector for that service.');
    if (existing && row?.spec.official?.provider !== official.id) throw invalid("A connector's kind can't change. Add it again.");
    // Official connectors always call the provider's own address, with a key.
    baseRaw = official.base;
    if (official.auth === 'bearer' && authInput && authInput.type !== 'bearer') throw invalid(`Enter your ${official.title} API key.`);
    if (official.auth === 'oauth2' && authInput && authInput.type !== 'oauth2') throw invalid(`${official.title} connects by signing in.`);
  }
  // AWS: no key, a role in the user's account that trusts ARO with their External ID. Checked before saving.
  let aws: StoredAws | undefined;
  if (official?.auth === 'aws_role') {
    const a = (input.aws && typeof input.aws === 'object' ? input.aws : {}) as Record<string, unknown>;
    const roleArn = typeof a.role_arn === 'string' ? a.role_arn.trim() : (oldCredential?.aws?.role_arn ?? '');
    const region = typeof a.region === 'string' ? a.region.trim() : (oldCredential?.aws?.region ?? 'us-east-1');
    if (!ROLE_ARN.test(roleArn)) throw invalid("Paste the role's ARN, like arn:aws:iam::123456789012:role/aro-ai.");
    if (!AWS_REGION.test(region)) throw invalid('Pick an AWS region, like eu-west-1.');
    aws = { role_arn: roleArn, region, external_id: await awsExternalId(env, user) };
    try {
      await checkRole(env, { roleArn, region, externalId: aws.external_id }, net);
    } catch (err) {
      if (err instanceof McpError && /isn't set up/.test(err.message)) throw new ProviderError(err.message, { provider: 'api', kind: 'unavailable', status: 503 });
      throw invalid(err instanceof Error ? err.message : "ARO couldn't use the role.");
    }
  }
  const custom = src.kind === 'custom' ? src.custom! : null;
  const viaBridge = custom?.via === 'bridge';
  if (custom) {
    const next = viaBridge ? `bridge://${custom.service}` : custom.base!;
    // A key is never sent to an address the user didn't enter it for.
    if (existing && next !== baseRaw && !authInput && (Object.keys(oldCredential!.headers ?? {}).length || oldCredential!.query)) {
      throw invalid('The address changed: enter the key again.');
    }
    baseRaw = next;
  }
  if (viaBridge && authInput && authInput.type !== 'none') {
    throw invalid('On your computer, ARO Bridge keeps the key: add it with --key-header when you add the service there.');
  }

  const keys = viaBridge || aws ? { headers: {} as Record<string, string>, query: undefined } : authInput ? keysOf(authInput) : { headers: oldCredential!.headers ?? {}, query: oldCredential!.query };
  const config = viaBridge
    ? { name, url: baseRaw, headers: {} }
    : parseMcpServer({ name, url: src.kind === 'graphql' ? src.endpoint : baseRaw, headers: keys.headers });
  if (typeof config === 'string') throw invalid(config.replace('tool server', 'API'));
  if (viaBridge && !/^[\p{L}\p{N} _-]{2,40}$/u.test(name)) throw invalid('Give it a short name (letters, numbers, spaces, - or _).');
  const imp = await importApi(src, net, keys.headers);
  // The address ARO calls must be one the description lists (the user picked it from that list).
  const base = config.url.replace(/\/+$/, '');
  if (imp.servers.length && !imp.servers.map((x) => x.replace(/\/+$/, '')).includes(base)) {
    throw invalid(`${base} isn't one of the addresses the description lists (${imp.servers.slice(0, 3).join(', ')}).`);
  }

  // Only the operations the user ticked, in the version they saw.
  if (official) choices = clampChoices(choices, official.ops);
  const wanted = choices.filter((c) => c.enabled);
  if (!wanted.length) throw invalid('Pick at least one operation.');
  if (wanted.length > MAX_KEPT_OPS) throw invalid(`Pick at most ${MAX_KEPT_OPS} operations.`);
  const kept: ApiOp[] = [];
  let changed = 0;
  for (const c of wanted) {
    const op = imp.ops.find((o) => o.id === c.op);
    if (!op || op.hash !== c.def_hash) changed++;
    else kept.push(op);
  }
  if (!kept.length) throw invalid('The description changed while you were choosing. Load it again.', 409);

  let auth = viaBridge || aws ? { id: aws ? 'aws_role' : 'none', type: 'none' as const } : authInput ? storedAuth(authInput, imp) : row!.spec.auth;
  // An official sign-in asks only for what the picked operations need (Gmail asks to read mail only when a reading
  // operation is picked). Picking one that needs more than the saved sign-in has starts a new sign-in.
  let wantsMore = false;
  if (official?.oauth && auth.type === 'oauth2' && auth.oauth) {
    const scopes = scopesFor(official.oauth.scopes, kept.map((o) => o.id)).map(({ name, description }) => ({ name, description }));
    const had = new Set((auth.oauth.scopes ?? []).map((x: { name: string }) => x.name));
    wantsMore = !authInput && scopes.some((x) => !had.has(x.name));
    auth = { ...auth, oauth: { ...auth.oauth, scopes } };
  }
  const app = authInput ? appOf(authInput) : undefined;
  const provider = 'api' as const;
  const accountId = await accountIdOf(base);
  if (!existing) await checkCanAdd(db, user, { ...config, url: base }, provider);
  const keepCredential = !authInput && existing?.auth === 'oauth';
  const keepOAuth = keepCredential && !wantsMore;
  const credential = keepCredential
    ? existing!.credential
    : JSON.stringify({ url: base, headers: keys.headers, ...(keys.query ? { query: keys.query } : {}), ...(app ? { app } : {}), ...(viaBridge ? { bridge: custom!.service } : {}), ...(aws ? { aws } : {}) });
  const connection = await saveSealedConnection(db, env, user, {
    provider, kind: 'api', host: new URL(base).hostname, auth: auth.type === 'oauth2' ? 'oauth' : auth.type === 'none' ? 'none' : 'header',
    login: name, accountId, scopes: auth.type === 'oauth2' ? (auth.oauth?.scopes ?? []).map((x) => x.name).slice(0, 20) : [], credential,
  });
  const saved = await db.rpc<boolean>('aro_connector_put', {
    p_user: user, p_connection: connection.id, p_way: imp.way,
    p_source: src.kind === 'custom' || src.kind === 'official' ? null : src.kind === 'openapi' ? (src.url ?? null) : (src.text ? null : src.endpoint),
    p_title: imp.title, p_spec: { ops: kept, auth, ...(custom ? { custom: customSpec(custom) } : {}), ...(official ? { official: { provider: official.id } } : {}) },
  });
  if (!saved) throw invalid("Couldn't save the API.");
  const keptChoices = choices.filter((c) => kept.some((o) => o.id === c.op && o.hash === c.def_hash));
  const out = await syncAndReview(db, user, connection.id, kept, keptChoices);
  let signIn;
  if (auth.type === 'oauth2' && !keepOAuth) {
    // A new sign-in replaces the old one; asking for more keeps the old one working for the operations it covers.
    if (!wantsMore) await db.rpc('aro_connection_mark', { p_user: user, p_id: connection.id, p_status: 'needs_reauth' });
    const conn = await openConnection(db, env, user, connection.id);
    signIn = await startApiSignIn(db, env, user, conn!, auth as AuthOption, net);
    return { connection: wantsMore ? connection : { ...connection, status: 'needs_reauth' }, ops: out.ops, stale: out.stale + changed, signIn };
  }
  await db.rpc('aro_connection_checked', { p_user: user, p_id: connection.id, p_error: null }).catch(() => {});
  return { connection, ops: out.ops, stale: out.stale + changed };
}

/** Signing in (again) to a stored API that uses OAuth. */
export async function apiSignIn(db: Db, env: Env, user: string, id: string, net: NetDeps) {
  const conn = await openConnection(db, env, user, id).catch(() => null);
  const row = conn?.kind === 'api' ? await storedRow(db, user, id) : null;
  if (!conn || !row) throw new ProviderError('API not found.', { provider: 'api', kind: 'not_found', status: 404 });
  return await startApiSignIn(db, env, user, conn, row.spec.auth as AuthOption, net);
}

/**
 * Reads a stored API's description again. Operations that changed wait for the user's review; ones that are gone are
 * dropped; nothing new is added (the user picks more with "Change operations").
 */
export async function refreshApi(db: Db, env: Env, user: string, conn: Connection & { credential: string }, net: NetDeps): Promise<{ connection: Connection; ops: StoredOp[]; error?: string }> {
  const row = await storedRow(db, user, conn.id);
  const { credential: _secret, ...plain } = conn;
  if (!row) return { connection: plain, ops: await listOps(db, user, conn.id), error: 'This API has no stored operations. Connect it again.' };
  if (row.way === 'custom' && row.spec.custom?.via === 'bridge') {
    // Nothing to read again: check that a computer offers the service.
    const service = row.spec.custom.service ?? '';
    const b = await bridgeForService(db, user, service).catch(() => null);
    const error = !b ? `No computer offers "${service}" through ARO Bridge. Add it there: node aro-bridge.mjs add-http ${service} <address>`
      : !b.online ? `${b.name} is offline. Start aro-bridge on it.` : undefined;
    await db.rpc('aro_connection_checked', { p_user: user, p_id: conn.id, p_error: error ?? null }).catch(() => {});
    return { connection: plain, ops: await listOps(db, user, conn.id), ...(error ? { error } : {}) };
  }
  if (row.way === 'official') {
    // The operations are ARO's own: take this version of each one the user picked.
    const p = officialById(row.spec.official?.provider);
    const code = p ? await compileOfficial(p) : [];
    const next = row.spec.ops.map((old) => code.find((o) => o.id === old.id)).filter((o): o is ApiOp => !!o);
    await db.rpc('aro_connector_put', { p_user: user, p_connection: conn.id, p_way: 'official', p_source: null, p_title: row.title, p_spec: { ...row.spec, ops: next } });
    const out = await syncAndReview(db, user, conn.id, next, []);
    await db.rpc('aro_connection_checked', { p_user: user, p_id: conn.id, p_error: null }).catch(() => {});
    return { connection: plain, ops: out.ops };
  }
  if (!row.source_url) return { connection: plain, ops: await listOps(db, user, conn.id) };
  const config = await serverConfigOf(db, env, user, conn, net).catch(() => null);
  try {
    const src: ApiSource = row.way === 'graphql' ? { kind: 'graphql', endpoint: row.source_url } : { kind: 'openapi', url: row.source_url };
    const imp = await importApi(src, net, config?.headers ?? {});
    const next = row.spec.ops.map((old) => imp.ops.find((o) => o.id === old.id)).filter((o): o is ApiOp => !!o);
    await db.rpc('aro_connector_put', { p_user: user, p_connection: conn.id, p_way: row.way, p_source: row.source_url, p_title: imp.title, p_spec: { ops: next, auth: row.spec.auth } });
    const out = await syncAndReview(db, user, conn.id, next, []);
    await db.rpc('aro_connection_checked', { p_user: user, p_id: conn.id, p_error: null }).catch(() => {});
    const gone = row.spec.ops.length - next.length;
    return { connection: plain, ops: out.ops, ...(gone ? { error: `${gone} operation${gone === 1 ? ' is' : 's are'} no longer in the description and ${gone === 1 ? 'was' : 'were'} removed.` } : {}) };
  } catch (err) {
    const message = err instanceof ProviderError ? err.message : "Couldn't read the description.";
    await db.rpc('aro_connection_checked', { p_user: user, p_id: conn.id, p_error: cleanText(message, 300) }).catch(() => {});
    return { connection: plain, ops: await listOps(db, user, conn.id), error: message };
  }
}

/** What the app shows next to each API connection. */
export async function listApiInfo(db: Db, user: string) {
  return (await db.rpc<{ id: string; way: ApiWay; source_url: string | null; title: string; ops: number; auth: string; via?: string; service?: string }[]>('aro_connector_list', { p_user: user })) ?? [];
}

/** Custom calls checked before saving: ARO's rating next to the user's pick, and whether a computer offers the service. */
export async function customImport(db: Db | null, user: string, src: ApiSource, env: Env) {
  const c = src.custom!;
  const imp = await importApi(src, {});
  return {
    ...importOut(imp, env, undefined, new Map(c.calls.map((x) => [x.name, x.cls]))),
    ...(c.via === 'bridge' && db ? { bridge: await bridgeStatus(db, user, c.service!) } : {}),
  };
}

/** Whether one of the user's computers offers a local service through ARO Bridge. */
async function bridgeStatus(db: Db, user: string, service: string) {
  const b = await bridgeForService(db, user, service).catch(() => null);
  return { service, found: !!b, online: b?.online ?? false, ...(b ? { computer: b.name } : {}) };
}

/** What is kept about a custom connector's calls (the classes the user picked are kept with the operations). */
function customSpec(c: NonNullable<ApiSource['custom']>): CustomSpec {
  return { via: c.via, ...(c.via === 'bridge' ? { service: c.service } : {}), ...(c.template ? { template: c.template } : {}), calls: c.calls };
}

/** A stored custom connector for its edit form: the calls, with the classes in use now. */
async function customOut(db: Db, env: Env, user: string, id: string, row: NonNullable<Awaited<ReturnType<typeof storedRow>>>) {
  const spec = row.spec.custom;
  if (!spec) throw invalid('This connector has no stored calls. Add it again.');
  const now = new Map((await listOps(db, user, id)).map((o) => [o.op, o.cls]));
  const calls = spec.calls.map((c) => ({ ...c, cls: (now.get(c.name) ?? c.cls) as CustomCall['cls'] }));
  const conn = await openConnection(db, env, user, id);
  const base = spec.via === 'bridge' ? undefined : (JSON.parse(conn!.credential).url as string);
  const ops = await compileCustom(calls);
  return {
    ...importOut({ way: 'custom', title: row.title, version: '', description: '', servers: [base ?? `bridge://${spec.service}`], auth: [], ops, total: ops.length, warnings: [] }, env, undefined, new Map(calls.map((c) => [c.name, c.cls]))),
    ...(spec.via === 'bridge' ? { bridge: await bridgeStatus(db, user, spec.service ?? '') } : {}),
    custom: { via: spec.via, ...(spec.service ? { service: spec.service } : {}), ...(base ? { base_url: base } : {}), ...(spec.template ? { template: spec.template } : {}), calls },
  };
}

/** Choices the app sent, with classes checked. */
export function validChoice(c: any): c is OpChoice {
  return typeof c?.op === 'string' && typeof c?.def_hash === 'string' && isOpClass(c?.cls);
}
