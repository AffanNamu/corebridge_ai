// Reads an OpenAPI description (3.0, 3.1 or 3.2; JSON or YAML) into operations ARO can offer as tools
// (docs/ARO_CONNECT.md, phase D). Everything in the description is untrusted:
// - `$ref`s are followed only inside the same file; a reference to another file or address is never fetched;
// - descriptions are cleaned and checked for text aimed at the model;
// - the class comes from the HTTP method and ARO's word rules, never from the description;
// - only https servers are kept, and the user approves the one ARO calls.

import { parse as parseYaml } from 'jsr:@std/yaml@1.3.0';
import type { JsonSchema } from '../schema.ts';
import {
  type ApiImport, type ApiOp, type ApiParam, ApiSpecError, type AuthOption, type HttpMethod, IDENT, MAX_INPUT_CHARS, MAX_JSON_BYTES,
  MAX_LISTED_OPS, MAX_YAML_BYTES, opHash, opSlug,
} from './api_spec.ts';
import { classifyApi, nameWords } from './classes.ts';
import { cleanText, convertSchema, injectionFlag } from './firewall.ts';
import { urlProblem } from './net.ts';

const METHODS: HttpMethod[] = ['GET', 'PUT', 'POST', 'DELETE', 'PATCH', 'HEAD'];
/** Headers an operation may not set itself: ARO sets them, or they carry the sign-in. */
const RESERVED_HEADERS = /^(authorization|cookie|host|content-type|content-length|accept|connection|transfer-encoding|user-agent|origin|proxy-.*|x-forwarded-.*)$/i;
const MAX_PATHS = 3_000;
const MAX_REF_DEPTH = 12;
/** Nodes visited while inlining one operation's schemas (stops reference bombs). */
const MAX_NODES = 20_000;

/** Parses the description text: JSON first, then YAML. */
export function parseDescription(text: string): unknown {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{')) {
    if (text.length > MAX_JSON_BYTES) throw new ApiSpecError('The description is too large.');
    try {
      return JSON.parse(text);
    } catch {
      throw new ApiSpecError("The description isn't valid JSON.");
    }
  }
  if (text.length > MAX_YAML_BYTES) throw new ApiSpecError('The YAML description is larger than ARO reads (2 MB). Use the JSON version.');
  try {
    return parseYaml(text);
  } catch (err) {
    throw new ApiSpecError(`The description isn't valid JSON or YAML${err instanceof Error ? ` (${cleanText(err.message.split('\n')[0], 120)})` : ''}.`);
  }
}

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Follows a reference inside the same document (#/components/...). Null for anything else. */
function pointer(doc: any, ref: string): unknown {
  if (!ref.startsWith('#/')) return null;
  let at: any = doc;
  for (const raw of ref.slice(2).split('/')) {
    const part = decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~');
    if (!isObj(at) && !Array.isArray(at)) return null;
    if (part === '__proto__' || part === 'constructor' || part === 'prototype') return null;
    at = (at as any)[part];
    if (at === undefined) return null;
  }
  return at;
}

class Inliner {
  nodes = 0;
  exact = true;
  external = false;
  constructor(private readonly doc: any) {}

  /** An object that may be a $ref, resolved (not inlined further). */
  resolve(node: unknown, depth = 0): any {
    if (isObj(node) && typeof node.$ref === 'string') {
      if (depth > MAX_REF_DEPTH) return null;
      const target = pointer(this.doc, node.$ref);
      if (target === null) {
        if (!node.$ref.startsWith('#')) this.external = true;
        return null;
      }
      return this.resolve(target, depth + 1);
    }
    return node;
  }

  /** A schema with every local reference written out; cycles and very deep schemas are cut (and marked inexact). */
  schema(node: unknown, stack: string[] = []): JsonSchema | Record<string, unknown> {
    if (++this.nodes > MAX_NODES) {
      this.exact = false;
      return {};
    }
    if (!isObj(node)) return {};
    if (typeof node.$ref === 'string') {
      const ref = node.$ref;
      if (stack.includes(ref) || stack.length > MAX_REF_DEPTH) {
        this.exact = false;
        return {};
      }
      const target = pointer(this.doc, ref);
      if (target === null) {
        if (!ref.startsWith('#')) this.external = true;
        this.exact = false;
        return {};
      }
      return this.schema(target, [...stack, ref]);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === 'properties' && isObj(v)) {
        const props: Record<string, unknown> = {};
        for (const [pk, pv] of Object.entries(v).slice(0, 100)) props[pk] = this.schema(pv, stack);
        out.properties = props;
      } else if ((k === 'items' || k === 'additionalProperties' || k === 'not') && isObj(v)) {
        out[k] = this.schema(v, stack);
      } else if ((k === 'allOf' || k === 'anyOf' || k === 'oneOf') && Array.isArray(v)) {
        out[k] = v.slice(0, 20).map((s) => this.schema(s, stack));
      } else if (k === 'nullable') {
        continue;
      } else if (k === 'example' || k === 'examples' || k === 'xml' || k === 'externalDocs' || k.startsWith('x-')) {
        continue;
      } else {
        out[k] = v;
      }
    }
    // OpenAPI 3.0: nullable: true means "or null"; ARO then leaves the type rule to the service.
    if (node.nullable === true && typeof out.type === 'string') out.type = [out.type, 'null'];
    // allOf of plain objects (how most generators write "this, plus these fields") becomes one object.
    if (Array.isArray(out.allOf)) {
      const parts = out.allOf as Record<string, any>[];
      if (parts.every((p) => isObj(p) && (p.type === undefined || p.type === 'object') && !p.allOf && !p.anyOf && !p.oneOf)) {
        const merged: Record<string, any> = { type: 'object', properties: {}, required: [] as string[] };
        for (const p of parts) {
          Object.assign(merged.properties, p.properties ?? {});
          if (Array.isArray(p.required)) merged.required.push(...p.required);
          if (typeof p.description === 'string' && !merged.description) merged.description = p.description;
        }
        delete out.allOf;
        Object.assign(out, { ...merged, properties: { ...merged.properties, ...(out.properties as object ?? {}) } });
        if (!(out.required as string[]).length) delete out.required;
      }
    }
    return out;
  }
}

/** The server addresses the description lists, with variables filled in from their defaults. */
function serversOf(doc: any, source: string | undefined, warnings: string[]): string[] {
  const out: string[] = [];
  const list = Array.isArray(doc.servers) ? doc.servers.slice(0, 20) : [];
  for (const s of list) {
    if (!isObj(s) || typeof s.url !== 'string') continue;
    let url = s.url.replace(/\{([^}]{1,40})\}/g, (_: string, name: string) => {
      const v = isObj(s.variables) && isObj(s.variables[name]) ? s.variables[name].default : undefined;
      return typeof v === 'string' ? v : `{${name}}`;
    });
    if (url.includes('{')) {
      warnings.push(`A server address needs a value ARO can't fill in (${cleanText(url, 80)}).`);
      continue;
    }
    if (!/^[a-z]+:\/\//i.test(url)) {
      if (!source) {
        warnings.push(`The server address "${cleanText(url, 80)}" is relative; enter the full address.`);
        continue;
      }
      url = new URL(url, source).toString();
    }
    if (urlProblem(url)) {
      warnings.push(`Left out ${cleanText(url, 80)}: ARO only calls public https addresses.`);
      continue;
    }
    const clean = url.replace(/\/+$/, '');
    if (!out.includes(clean)) out.push(clean);
  }
  return out;
}

function scopesOf(raw: unknown): { name: string; description: string }[] {
  if (!isObj(raw)) return [];
  return Object.entries(raw).slice(0, 100).filter(([k]) => /^[\x21\x23-\x5B\x5D-\x7E]{1,200}$/.test(k))
    .map(([k, v]) => ({ name: k, description: cleanText(v, 160) }));
}

const httpsOrUndefined = (v: unknown) => typeof v === 'string' && !urlProblem(v) ? v : undefined;

/** The sign-in methods the description offers. */
function authOf(doc: any, inliner: Inliner): AuthOption[] {
  const schemes = isObj(doc.components?.securitySchemes) ? doc.components.securitySchemes : {};
  const out: AuthOption[] = [];
  for (const [id, raw] of Object.entries(schemes).slice(0, 20)) {
    const s = inliner.resolve(raw);
    if (!isObj(s) || !/^[A-Za-z0-9_.-]{1,64}$/.test(id)) continue;
    const description = cleanText(s.description, 300);
    const base = { id, ...(description ? { description } : {}) };
    if (s.type === 'apiKey') {
      const name = typeof s.name === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(s.name) ? s.name : '';
      if (s.in === 'cookie') out.push({ ...base, type: 'api_key', name, unsupported: 'It sends the key in a cookie, which ARO doesn\'t do.' });
      else if ((s.in === 'header' && name && !RESERVED_HEADERS.test(name)) || (s.in === 'header' && /^authorization$/i.test(name))) out.push({ ...base, type: 'api_key', in: 'header', name });
      else if (s.in === 'query' && name) out.push({ ...base, type: 'api_key', in: 'query', name });
      else out.push({ ...base, type: 'api_key', unsupported: "The key's name or place isn't usable." });
    } else if (s.type === 'http') {
      const scheme = String(s.scheme ?? '').toLowerCase();
      if (scheme === 'bearer') out.push({ ...base, type: 'bearer' });
      else if (scheme === 'basic') out.push({ ...base, type: 'basic' });
      else out.push({ ...base, type: 'bearer', unsupported: `ARO doesn't support "${cleanText(scheme, 30)}" sign-in.` });
    } else if (s.type === 'oauth2' || s.type === 'openIdConnect') {
      const flows = isObj(s.flows) ? s.flows : {};
      const code = isObj(flows.authorizationCode) ? flows.authorizationCode : null;
      const metadataUrl = httpsOrUndefined(s.type === 'openIdConnect' ? s.openIdConnectUrl : s.oauth2MetadataUrl);
      const scopes = scopesOf(code?.scopes ?? flows.deviceAuthorization?.scopes ?? flows.clientCredentials?.scopes);
      if (code || metadataUrl) {
        out.push({
          ...base, type: 'oauth2', oauth: {
            authorizationUrl: httpsOrUndefined(code?.authorizationUrl), tokenUrl: httpsOrUndefined(code?.tokenUrl),
            refreshUrl: httpsOrUndefined(code?.refreshUrl), metadataUrl, scopes,
          },
        });
      } else if (isObj(flows.deviceAuthorization)) {
        out.push({ ...base, type: 'oauth2', oauth: { scopes }, unsupported: 'It signs in with a device code, which ARO doesn\'t support yet. Use a key or token if the service offers one.' });
      } else {
        out.push({ ...base, type: 'oauth2', oauth: { scopes }, unsupported: 'It only offers sign-in flows ARO doesn\'t use (implicit, password or client credentials).' });
      }
    } else if (s.type === 'mutualTLS') {
      out.push({ ...base, type: 'none', unsupported: 'It needs a client certificate, which ARO doesn\'t support.' });
    }
  }
  return out;
}

/** Reads an OpenAPI description. `source`: the address it came from (for relative server addresses). */
export async function compileOpenApi(raw: unknown, source?: string): Promise<ApiImport> {
  if (!isObj(raw)) throw new ApiSpecError("That isn't an OpenAPI description.");
  const doc = raw;
  if (typeof doc.swagger === 'string') throw new ApiSpecError('This is a Swagger 2.0 description. ARO reads OpenAPI 3.0 and later; convert it first (for example with the Swagger Editor).');
  if (typeof doc.openapi !== 'string' || !/^3\.[0-2](\.|$)/.test(doc.openapi)) {
    throw new ApiSpecError("That isn't an OpenAPI 3.0, 3.1 or 3.2 description (its \"openapi\" version is missing or unknown).");
  }
  if (!isObj(doc.paths)) throw new ApiSpecError('The description has no operations (paths).');
  const warnings: string[] = [];
  const inliner = new Inliner(doc);
  const servers = serversOf(doc, source, warnings);
  const auth = authOf(doc, inliner);
  const ops: ApiOp[] = [];
  const ids = new Set<string>();
  let total = 0;
  let skipped = 0;
  const paths = Object.entries(doc.paths).slice(0, MAX_PATHS);
  if (Object.keys(doc.paths).length > MAX_PATHS) warnings.push(`Only the first ${MAX_PATHS} paths were read.`);
  for (const [path, rawItem] of paths) {
    if (!path.startsWith('/') || path.length > 300 || /[\s#?]/.test(path) || /(^|\/)\.\.?(\/|$)/.test(path)) continue;
    const item = inliner.resolve(rawItem);
    if (!isObj(item)) continue;
    for (const method of METHODS) {
      const op = item[method.toLowerCase()];
      if (!isObj(op)) continue;
      total++;
      if (ops.length >= MAX_LISTED_OPS) continue;
      const built = await buildOp(doc, inliner, path, method, item, op, ids);
      if (typeof built === 'string') {
        skipped++;
        if (warnings.length < 12) warnings.push(built);
        continue;
      }
      ops.push(built);
    }
  }
  if (total > MAX_LISTED_OPS) warnings.unshift(`The description has ${total} operations; the first ${MAX_LISTED_OPS} are listed.`);
  if (skipped) warnings.push(`${skipped} operation${skipped === 1 ? " isn't" : "s aren't"} usable (see above).`);
  if (inliner.external) warnings.push('Parts of the description point to other files, which ARO doesn\'t download; those parts are left for the service to check.');
  if (!ops.length) throw new ApiSpecError(total ? 'None of the operations can be used by ARO.' : 'The description has no operations.');
  return {
    way: 'openapi',
    title: cleanText(doc.info?.title, 80) || 'API',
    version: cleanText(doc.info?.version, 40),
    description: cleanText(doc.info?.description, 600),
    servers, auth, ops, total, warnings,
  };
}

async function buildOp(
  doc: any, inliner: Inliner, path: string, method: HttpMethod, item: Record<string, any>, op: Record<string, any>, ids: Set<string>,
): Promise<ApiOp | string> {
  const label = `${method} ${cleanText(path, 80)}`;
  inliner.nodes = 0;
  inliner.exact = true;
  // Parameters: the path's, replaced by the operation's own with the same name and place.
  const merged = new Map<string, any>();
  for (const p of [...(Array.isArray(item.parameters) ? item.parameters : []), ...(Array.isArray(op.parameters) ? op.parameters : [])].slice(0, 80)) {
    const r = inliner.resolve(p);
    if (isObj(r) && typeof r.name === 'string' && typeof r.in === 'string') merged.set(`${r.in}:${r.name}`, r);
  }
  const params: ApiParam[] = [];
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  const keys = new Set<string>();
  for (const p of merged.values()) {
    const where = p.in as string;
    const req = where === 'path' || p.required === true;
    if (where === 'cookie') {
      if (req) return `${label}: needs a cookie, which ARO doesn't send.`;
      continue;
    }
    if (where !== 'path' && where !== 'query' && where !== 'header') continue;
    if (where === 'header' && RESERVED_HEADERS.test(p.name)) {
      if (req) return `${label}: needs the "${cleanText(p.name, 40)}" header, which ARO sets itself.`;
      continue;
    }
    if (!/^[A-Za-z0-9_.\-[\]]{1,64}$/.test(p.name)) {
      if (req) return `${label}: has a parameter name ARO can't use.`;
      continue;
    }
    if (where === 'path' && !path.includes(`{${p.name}}`)) continue;
    let key = p.name.replace(/[[\]]/g, '_');
    if (keys.has(key) || key === 'body') key = `${where}_${key}`;
    if (!IDENT.test(key) || keys.has(key)) continue;
    keys.add(key);
    const schema = isObj(p.schema) ? inliner.schema(p.schema) : { type: 'string' };
    if (typeof p.description === 'string' && !(schema as any).description) (schema as any).description = p.description;
    properties[key] = schema;
    if (req) required.push(key);
    params.push({ key, name: p.name, in: where, required: req, ...(where === 'query' && p.explode === false ? { explode: false } : {}) });
  }
  // Every {name} in the path needs a value.
  for (const m of path.matchAll(/\{([^}]+)\}/g)) {
    if (!params.some((p) => p.in === 'path' && p.name === m[1])) {
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(m[1]) || keys.has(m[1])) return `${label}: its path has a part ARO can't fill in.`;
      keys.add(m[1]);
      properties[m[1]] = { type: 'string' };
      required.push(m[1]);
      params.push({ key: m[1], name: m[1], in: 'path', required: true });
    }
  }
  let body: ApiOp['body'];
  const rb = inliner.resolve(op.requestBody);
  if (isObj(rb) && isObj(rb.content)) {
    const types = Object.keys(rb.content);
    const json = types.find((t) => /^application\/(.+\+)?json(;|$)/i.test(t));
    const form = types.find((t) => /^application\/x-www-form-urlencoded(;|$)/i.test(t));
    const pick = json ?? form;
    if (pick) {
      body = { type: json ? 'json' : 'form', required: rb.required === true };
      const schema = isObj(rb.content[pick]?.schema) ? inliner.schema(rb.content[pick].schema) : {};
      if (typeof rb.description === 'string' && !(schema as any).description) (schema as any).description = rb.description;
      properties.body = schema;
      if (body.required) required.push('body');
    } else if (rb.required === true) {
      return `${label}: sends ${cleanText(types[0] ?? 'a file', 40)}, which ARO doesn't support yet.`;
    }
  }
  let converted = convertSchema({ type: 'object', properties, ...(required.length ? { required } : {}) });
  let exact = converted.exact && inliner.exact;
  if (JSON.stringify(converted.schema).length > MAX_INPUT_CHARS && properties.body) {
    // Too large to offer as is: the body is described, not spelled out; the service checks it.
    properties.body = { type: 'object', description: 'The request body, as described in the API\'s documentation.' };
    converted = convertSchema({ type: 'object', properties, ...(required.length ? { required } : {}) });
    exact = false;
  }
  if (JSON.stringify(converted.schema).length > MAX_INPUT_CHARS) return `${label}: its inputs are too large to offer.`;

  let id = opSlug(typeof op.operationId === 'string' && op.operationId.trim() ? op.operationId : `${method}_${path}`);
  for (let n = 2; ids.has(id); n++) id = `${id.replace(/_\d+$/, '')}_${n}`;
  ids.add(id);
  const summary = cleanText(op.summary, 160);
  const description = cleanText([op.summary, op.description].filter((s) => typeof s === 'string').join('. '), 600) || label;
  const tags = (Array.isArray(op.tags) ? op.tags : []).filter((t: unknown) => typeof t === 'string').slice(0, 3).map((t: string) => cleanText(t, 40));
  const pathWords = path.split('/').filter((s) => s && !s.startsWith('{')).flatMap(nameWords);
  const words = [...nameWords(typeof op.operationId === 'string' ? op.operationId : ''), ...pathWords, ...tags.flatMap(nameWords)];
  const base = method === 'GET' || method === 'HEAD' ? 'read' : method === 'DELETE' ? 'delete' : 'write';
  const c = classifyApi(base, words, { creates: method === 'POST' });
  const draft = { id, method, path, summary, description, params, ...(body ? { body } : {}), input: converted.schema };
  return {
    ...draft, exact, cls: c.cls, reason: c.reason, tags,
    flag: injectionFlag(`${op.operationId ?? ''} ${op.summary ?? ''} ${op.description ?? ''}`) ?? converted.flag,
    hash: await opHash(draft),
  };
}
