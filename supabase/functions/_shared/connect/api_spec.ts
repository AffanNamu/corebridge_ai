// What ARO keeps about a web API the user connected (docs/ARO_CONNECT.md, phase D): the operations the user picked from
// an OpenAPI description or a GraphQL schema, compiled into a small, fixed form. Only this form is stored and called;
// the original description is never consulted again until the user refreshes it.

import type { JsonSchema } from '../schema.ts';
import type { OpClass } from './classes.ts';
import { canonicalJson } from './firewall.ts';
import { guardedFetch, type NetDeps, NetError } from './net.ts';

/** Where the operations came from: a description, a GraphQL schema, or calls the user wrote (phase E). */
export type ApiWay = 'openapi' | 'graphql' | 'custom' | 'official';
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';

/** One parameter of an operation: the key the model uses, and where it goes in the request. */
export interface ApiParam {
  key: string;
  name: string;
  in: 'path' | 'query' | 'header';
  required: boolean;
  /** Arrays in the query: repeated (explode, the default) or comma-separated. */
  explode?: boolean;
}

export interface ApiOp {
  /** Stable within the API: the operationId, or method and path; GraphQL: query_<field> or mutation_<field>. */
  id: string;
  method: HttpMethod;
  /** Path template, e.g. /repos/{owner}/{repo}; empty for GraphQL (the endpoint itself). */
  path: string;
  summary: string;
  description: string;
  params: ApiParam[];
  body?: { type: 'json' | 'form'; required: boolean };
  /** GraphQL: the document ARO built; the model's arguments are its variables. */
  graphql?: { document: string; field: string; kind: 'query' | 'mutation' };
  input: JsonSchema;
  /** ARO can check every rule of the input. */
  exact: boolean;
  cls: OpClass;
  reason: string;
  /** Why its text looks aimed at the model, or null. */
  flag: string | null;
  tags: string[];
  /** SHA-256 of the definition above (what the user approves). */
  hash: string;
}

/** A way to sign in that the description offers (or one the user picks when it says nothing). */
export interface AuthOption {
  id: string;
  type: 'none' | 'api_key' | 'bearer' | 'basic' | 'oauth2';
  /** api_key: where the key goes and under which name. */
  in?: 'header' | 'query';
  name?: string;
  description?: string;
  oauth?: {
    authorizationUrl?: string;
    tokenUrl?: string;
    refreshUrl?: string;
    /** OpenAPI 3.2 oauth2MetadataUrl, or an OpenID Connect discovery address. */
    metadataUrl?: string;
    scopes: { name: string; description: string }[];
    /** Extra sign-in parameters ARO's official connectors need (Google's access_type=offline). */
    params?: Record<string, string>;
  };
  /** Present but not usable by ARO yet, and why. */
  unsupported?: string;
}

export interface ApiImport {
  way: ApiWay;
  title: string;
  version: string;
  description: string;
  /** Base addresses the description lists (https only). GraphQL: the endpoint. */
  servers: string[];
  auth: AuthOption[];
  ops: ApiOp[];
  /** Operations in the description, before any were left out. */
  total: number;
  warnings: string[];
}

export class ApiSpecError extends Error {}

/** Largest description ARO reads: JSON, and YAML (slower to read). */
export const MAX_JSON_BYTES = 8_000_000;
export const MAX_YAML_BYTES = 2_000_000;
/** Operations listed for the user to pick from. */
export const MAX_LISTED_OPS = 400;
/** Operations one API connection may keep (the same limit as a tool server's tools). */
export const MAX_KEPT_OPS = 64;
/** Largest input schema offered to the model for one operation. */
export const MAX_INPUT_CHARS = 8_000;

export const IDENT = /^[A-Za-z0-9_.$-]{1,64}$/;

/** The operation id as a tool-name part: letters, digits and underscores. */
export function opSlug(raw: string): string {
  return raw.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'op';
}

export async function sha256(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The fingerprint of an operation: everything that decides what it sends and how ARO treats it. */
export function opHash(op: Omit<ApiOp, 'hash' | 'cls' | 'reason' | 'flag' | 'exact' | 'tags'>): Promise<string> {
  const { id, method, path, summary, description, params, body, graphql, input } = op;
  return sha256(canonicalJson({ id, method, path, summary, description, params, body, graphql, input }));
}

/** Reads a body up to `max` bytes. */
export async function readLimited(res: Response, max: number, what = 'The description'): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new ApiSpecError(`${what} is larger than ARO reads (${Math.round(max / 1_000_000)} MB).`);
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(all);
}

/** Fetches an API description through the network guard. */
export async function fetchDescription(url: string, net: NetDeps): Promise<string> {
  let res: Response;
  try {
    res = await guardedFetch(url, {
      headers: { Accept: 'application/json, application/yaml, text/yaml, */*;q=0.5', 'User-Agent': 'ARO-AI-Connect/1.0' },
      signal: AbortSignal.timeout(20_000),
    }, net);
  } catch (err) {
    throw new ApiSpecError(err instanceof NetError ? err.message : "Couldn't download the description.");
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new ApiSpecError(`Couldn't download the description (the site answered ${res.status}).`);
  }
  return await readLimited(res, MAX_JSON_BYTES);
}
