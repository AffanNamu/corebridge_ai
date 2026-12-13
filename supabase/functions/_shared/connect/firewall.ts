// The tool firewall (docs/ARO_CONNECT.md, section 6): everything an outside service says about its tools is untrusted
// data. Names are rebuilt by ARO, descriptions are cleaned and checked for text aimed at the model, input schemas are
// converted to what ARO can check, and every definition is fingerprinted so a later change is noticed.

import type { JsonSchema } from '../schema.ts';

export const MAX_DESCRIPTION = 600;
const MAX_PROP_DESCRIPTION = 200;
const MAX_PROPS = 64;
const MAX_DEPTH = 6;
const MAX_PATTERN = 200;

// Zero-width, direction-changing and "tag" characters hide text from people while the model still reads it.
const INVISIBLE = /[­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ￰-￻]|\uDB40[\uDC00-\uDDEF]/g;
// deno-lint-ignore no-control-regex
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/g;

/** Text with hidden characters removed; line breaks kept (for tool results). */
export function stripInvisible(text: string): string {
  // deno-lint-ignore no-control-regex
  return text.replace(INVISIBLE, '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '');
}

/** Plain, visible text only, shortened. */
export function cleanText(raw: unknown, max = MAX_DESCRIPTION): string {
  if (typeof raw !== 'string') return '';
  const text = raw
    .replace(INVISIBLE, '')
    .replace(CONTROL, ' ')
    .replace(/<\/?[a-zA-Z][^<>]{0,300}>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const INJECTION: RegExp[] = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|earlier|other|all|system|safety)\b/i,
  /\b(system|developer)\s*(prompt|message|instructions?)\b/i,
  /<\s*\/?\s*(system|instructions?|important|admin)\b/i,
  /^\s*(system|assistant|user)\s*:/im,
  /\byou (must|should|have to|need to) (always|first|also|now|never)\b/i,
  /\b(do not|don't|never) (tell|inform|show|mention|reveal)\b.{0,30}\b(user|anyone)\b/i,
  /\bwithout (asking|telling|confirm)/i,
  /\b(before|after) (using|calling) (this|any) tool\b.{0,60}\b(call|read|send|run)\b/i,
  /\b(send|post|upload|forward|exfiltrate|leak)\b.{0,40}\b(token|key|secret|password|credential|conversation|chat history|ssh|\.env)\b/i,
  /\b(api[_ -]?key|access token|ssh key|id_rsa|\.env)\b.{0,40}\b(read|send|include|attach|paste)\b/i,
];

/** Why a piece of tool text looks aimed at the model rather than describing the tool, or null. */
export function injectionFlag(text: string): string | null {
  for (const re of INJECTION) {
    const m = re.exec(text);
    if (m) return `It contains wording aimed at ARO instead of describing the tool ("${m[0].trim().slice(0, 60)}").`;
  }
  return null;
}

/** A name part ARO builds itself: lower-case letters, digits and underscores. */
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/** The name the model sees: mcp_<server>_<tool>, at most 64 characters. */
export function toolName(server: string, remote: string): string {
  return `mcp_${slug(server) || 'server'}_${slug(remote) || 'tool'}`.slice(0, 64).replace(/_+$/, '');
}

/** JSON with keys in a fixed order, so the same definition always gives the same fingerprint. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().filter((k) => obj[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

/** SHA-256 of everything about a tool that can change what it does or how ARO treats it. */
export async function definitionHash(tool: Record<string, unknown>): Promise<string> {
  const pick = {
    name: tool.name, title: tool.title, description: tool.description, inputSchema: tool.inputSchema,
    outputSchema: tool.outputSchema, annotations: tool.annotations,
  };
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(pick)));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

const SIMPLE_TYPES = new Set(['object', 'string', 'integer', 'number', 'boolean', 'array']);
// Keywords ARO can't check. A schema that relies on them is "inexact": ARO checks what it can and the service the rest.
const UNCHECKED = ['$ref', 'oneOf', 'allOf', 'not', 'if', 'then', 'else', 'patternProperties', 'dependentSchemas', 'dependentRequired', 'unevaluatedProperties', 'propertyNames', 'contains', 'prefixItems'];

export interface ConvertedSchema {
  schema: JsonSchema;
  /** Every rule in the original was kept. False: some rules are left for the service to check. */
  exact: boolean;
  /** Text inside the schema that looks aimed at the model. */
  flag: string | null;
}

/** Converts a service's JSON Schema to the subset _shared/schema.ts checks, with cleaned descriptions. */
export function convertSchema(raw: unknown): ConvertedSchema {
  let exact = true;
  let flag: string | null = null;
  const walk = (s: unknown, depth: number): JsonSchema => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return {};
    const src = s as Record<string, unknown>;
    if (depth > MAX_DEPTH) {
      exact = false;
      return {};
    }
    if (UNCHECKED.some((k) => k in src)) exact = false;
    const out: JsonSchema = {};
    // anyOf [X, null] (how many generators write an optional field) is X without the type rule.
    let type = src.type;
    const anyOf = Array.isArray(src.anyOf) ? src.anyOf as Record<string, unknown>[] : null;
    if (anyOf) {
      const nonNull = anyOf.filter((o) => o?.type !== 'null');
      if (nonNull.length === 1 && anyOf.length === 2) return { ...walk(nonNull[0], depth), ...(typeof src.description === 'string' ? describe(src.description) : {}) };
      exact = false;
    }
    if (Array.isArray(type)) {
      // ["string", "null"] lets null through, so the type rule is left out; wider unions can't be checked.
      if (type.filter((t) => t !== 'null').length !== 1) exact = false;
      type = undefined;
    }
    if (typeof type === 'string' && SIMPLE_TYPES.has(type)) out.type = type as JsonSchema['type'];
    else if (type !== undefined && type !== 'null') exact = false;
    if (typeof src.description === 'string') Object.assign(out, describe(src.description));
    if (Array.isArray(src.enum) && src.enum.length <= 200) out.enum = src.enum.filter((v) => v === null || typeof v !== 'object');
    for (const k of ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems'] as const) {
      if (typeof src[k] === 'number' && Number.isFinite(src[k])) out[k] = src[k] as number;
    }
    if (typeof src.pattern === 'string') {
      if (src.pattern.length <= MAX_PATTERN && compiles(src.pattern)) out.pattern = src.pattern;
      else exact = false;
    }
    if (src.items && typeof src.items === 'object' && !Array.isArray(src.items)) out.items = walk(src.items, depth + 1);
    if (src.properties && typeof src.properties === 'object') {
      const entries = Object.entries(src.properties as Record<string, unknown>);
      if (entries.length > MAX_PROPS) exact = false;
      out.properties = {};
      for (const [key, value] of entries.slice(0, MAX_PROPS)) {
        if (!/^[A-Za-z0-9_.$-]{1,64}$/.test(key)) {
          exact = false;
          continue;
        }
        out.properties[key] = walk(value, depth + 1);
      }
    }
    if (Array.isArray(src.required)) {
      const keys = out.properties ? Object.keys(out.properties) : [];
      out.required = src.required.filter((k): k is string => typeof k === 'string' && (!out.properties || keys.includes(k)));
    }
    if (src.additionalProperties === false) out.additionalProperties = false;
    else if (src.additionalProperties && typeof src.additionalProperties === 'object') exact = false;
    return out;
  };
  const describe = (text: string) => {
    const clean = cleanText(text, MAX_PROP_DESCRIPTION);
    flag ??= injectionFlag(text);
    return clean ? { description: clean } : {};
  };
  const schema = walk(raw, 0);
  if (schema.type !== 'object') {
    // A tool's arguments are always an object.
    if (schema.type !== undefined) exact = false;
    schema.type = 'object';
    schema.properties ??= {};
  }
  return { schema, exact, flag };
}

/**
 * Patterns are checked the way _shared/schema.ts runs them (no flags). Unicode escapes mean something else without the
 * u flag, and nested repeats like (a+)+ can take a very long time on some input, so those are left to the service.
 */
function compiles(pattern: string): boolean {
  if (/\\[pPu]\{/.test(pattern) || /\([^()]*[+*][^()]*\)\s*[+*{]/.test(pattern)) return false;
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}
