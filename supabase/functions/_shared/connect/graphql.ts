// Reads a GraphQL schema into operations ARO can offer as tools (docs/ARO_CONNECT.md, phase D): from the endpoint's
// introspection, or from a schema file the user uploads (SDL, or a saved introspection result).
//
// No free-form queries: each query or mutation field becomes one operation with a document ARO writes itself, and the
// model only fills in its variables. Names from the schema are checked against GraphQL's name rules before they are
// written into a document. Queries are `read`; mutations start at `write` and ARO's word rules raise them.

import { buildSchema, introspectionFromSchema } from 'npm:graphql@16.9.0';
import { type ApiImport, type ApiOp, ApiSpecError, MAX_INPUT_CHARS, MAX_LISTED_OPS, opHash, opSlug, readLimited } from './api_spec.ts';
import { classifyApi, isSecretName, nameWords } from './classes.ts';
import { cleanText, convertSchema, injectionFlag } from './firewall.ts';
import { guardedFetch, type NetDeps, NetError } from './net.ts';

const NAME = /^[_A-Za-z][_0-9A-Za-z]{0,63}$/;
const MAX_INTROSPECTION_BYTES = 6_000_000;
const MAX_SDL_BYTES = 2_000_000;
/** How deep ARO's documents select into the result, and how many fields per level. */
const SELECT_DEPTH = 2;
const SCALARS_PER_LEVEL = 20;
const OBJECTS_PER_LEVEL = 6;
const INPUT_DEPTH = 4;

export const INTROSPECTION_QUERY = `query AroIntrospection {
  __schema {
    queryType { name }
    mutationType { name }
    types {
      kind name description
      fields(includeDeprecated: false) { name description args { name description type { ...T } defaultValue } type { ...T } }
      inputFields { name description type { ...T } defaultValue }
      enumValues(includeDeprecated: false) { name }
      possibleTypes { name }
    }
  }
}
fragment T on __Type { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } } } } }`;

interface TypeRef {
  kind: string;
  name?: string | null;
  ofType?: TypeRef | null;
}
interface Field {
  name: string;
  description?: string | null;
  args?: { name: string; description?: string | null; type: TypeRef }[];
  type: TypeRef;
}
interface FullType {
  kind: string;
  name: string;
  description?: string | null;
  fields?: Field[] | null;
  inputFields?: { name: string; description?: string | null; type: TypeRef }[] | null;
  enumValues?: { name: string }[] | null;
}
interface IntrospectionSchema {
  queryType?: { name: string } | null;
  mutationType?: { name: string } | null;
  types: FullType[];
}

/** Asks the endpoint for its schema. `headers`: the sign-in, when the endpoint wants one even for this. */
export async function introspect(endpoint: string, headers: Record<string, string>, net: NetDeps): Promise<IntrospectionSchema> {
  let res: Response;
  try {
    res = await guardedFetch(endpoint, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'ARO-AI-Connect/1.0' },
      body: JSON.stringify({ query: INTROSPECTION_QUERY, operationName: 'AroIntrospection' }),
      signal: AbortSignal.timeout(20_000),
    }, net);
  } catch (err) {
    throw new ApiSpecError(err instanceof NetError ? err.message : "Couldn't reach the GraphQL endpoint.");
  }
  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel().catch(() => {});
    throw new ApiSpecError('The endpoint wants a sign-in before it shows its schema. Add your key or token, or upload the schema file.');
  }
  const text = await readLimited(res, MAX_INTROSPECTION_BYTES, 'The schema');
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ApiSpecError("That address didn't answer like a GraphQL endpoint.");
  }
  const schema = json?.data?.__schema;
  if (!schema || !Array.isArray(schema.types)) {
    const why = Array.isArray(json?.errors) && typeof json.errors[0]?.message === 'string' ? ` (${cleanText(json.errors[0].message, 160)})` : '';
    throw new ApiSpecError(`The endpoint doesn't share its schema${why}. Upload the schema file instead.`);
  }
  return schema;
}

/** Reads an uploaded schema: SDL text, or a saved introspection result (JSON). */
export function schemaFromFile(text: string): IntrospectionSchema {
  if (text.length > MAX_SDL_BYTES) throw new ApiSpecError('The schema file is larger than ARO reads (2 MB).');
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{')) {
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      throw new ApiSpecError("The schema file isn't valid JSON.");
    }
    const schema = json?.data?.__schema ?? json?.__schema;
    if (!schema || !Array.isArray(schema.types)) throw new ApiSpecError("That JSON isn't a GraphQL introspection result.");
    return schema;
  }
  try {
    return introspectionFromSchema(buildSchema(text, { assumeValidSDL: false })).__schema as unknown as IntrospectionSchema;
  } catch (err) {
    throw new ApiSpecError(`The schema file isn't valid GraphQL${err instanceof Error ? ` (${cleanText(err.message.split('\n')[0], 160)})` : ''}.`);
  }
}

const unwrap = (t: TypeRef): TypeRef => (t.kind === 'NON_NULL' || t.kind === 'LIST') && t.ofType ? unwrap(t.ofType) : t;

/** The type as written in a document, e.g. [String!]!. Null when a name isn't valid. */
function typeString(t: TypeRef): string | null {
  if (t.kind === 'NON_NULL') {
    const inner = t.ofType ? typeString(t.ofType) : null;
    return inner ? `${inner}!` : null;
  }
  if (t.kind === 'LIST') {
    const inner = t.ofType ? typeString(t.ofType) : null;
    return inner ? `[${inner}]` : null;
  }
  return t.name && NAME.test(t.name) ? t.name : null;
}

class Compiler {
  readonly types = new Map<string, FullType>();
  exact = true;
  constructor(schema: IntrospectionSchema) {
    for (const t of schema.types) if (t && typeof t.name === 'string') this.types.set(t.name, t);
  }

  /** A GraphQL input type as JSON Schema. */
  input(t: TypeRef, depth: number, description?: string | null): Record<string, unknown> {
    const desc = description ? { description } : {};
    if (t.kind === 'NON_NULL' && t.ofType) return this.input(t.ofType, depth, description);
    if (t.kind === 'LIST' && t.ofType) return { type: 'array', items: this.input(t.ofType, depth + 1), ...desc };
    const named = t.name ? this.types.get(t.name) : undefined;
    switch (t.name) {
      case 'Int': return { type: 'integer', ...desc };
      case 'Float': return { type: 'number', ...desc };
      case 'String': case 'ID': return { type: 'string', ...desc };
      case 'Boolean': return { type: 'boolean', ...desc };
    }
    if (named?.kind === 'ENUM') return { type: 'string', enum: (named.enumValues ?? []).map((v) => v.name).filter((n) => NAME.test(n)).slice(0, 200), ...desc };
    if (named?.kind === 'INPUT_OBJECT') {
      if (depth >= INPUT_DEPTH) {
        this.exact = false;
        return { type: 'object', ...desc };
      }
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const f of (named.inputFields ?? []).slice(0, 60)) {
        if (!NAME.test(f.name)) continue;
        properties[f.name] = this.input(f.type, depth + 1, f.description);
        if (f.type.kind === 'NON_NULL') required.push(f.name);
      }
      return { type: 'object', properties, ...(required.length ? { required } : {}), ...desc };
    }
    // Custom scalars (DateTime, JSON, …): the service checks them.
    this.exact = false;
    return { ...desc };
  }

  /** The fields ARO asks for in the result: plain values, and a little of the objects inside. */
  selection(t: TypeRef, depth: number): string {
    const named = unwrap(t);
    const type = named.name ? this.types.get(named.name) : undefined;
    if (!type || (type.kind !== 'OBJECT' && type.kind !== 'INTERFACE' && type.kind !== 'UNION')) return '';
    if (type.kind === 'UNION') return '{ __typename }';
    const parts: string[] = [];
    let objects = 0;
    for (const f of type.fields ?? []) {
      // Fields that look like secrets are never asked for; neither are fields that need arguments.
      if (!NAME.test(f.name) || isSecretName(f.name) || (f.args ?? []).some((a) => a.type.kind === 'NON_NULL')) continue;
      const inner = unwrap(f.type);
      const innerType = inner.name ? this.types.get(inner.name) : undefined;
      const plain = inner.kind === 'SCALAR' || inner.kind === 'ENUM' || innerType?.kind === 'SCALAR' || innerType?.kind === 'ENUM';
      if (plain) {
        if (parts.length - objects < SCALARS_PER_LEVEL) parts.push(f.name);
      } else if (depth < SELECT_DEPTH && objects < OBJECTS_PER_LEVEL) {
        const sub = this.selection(f.type, depth + 1);
        if (sub) {
          parts.push(`${f.name} ${sub}`);
          objects++;
        }
      }
    }
    return parts.length ? `{ ${parts.join(' ')} }` : '{ __typename }';
  }
}

/** Builds the operations of a schema. `endpoint`: the address ARO will call. */
export async function compileGraphql(schema: IntrospectionSchema, endpoint: string): Promise<ApiImport> {
  const c = new Compiler(schema);
  const ops: ApiOp[] = [];
  const warnings: string[] = [];
  const ids = new Set<string>();
  let total = 0;
  let skipped = 0;
  const roots: ['query' | 'mutation', string | null | undefined][] = [['query', schema.queryType?.name], ['mutation', schema.mutationType?.name]];
  for (const [kind, rootName] of roots) {
    const root = rootName ? c.types.get(rootName) : undefined;
    for (const f of root?.fields ?? []) {
      total++;
      if (ops.length >= MAX_LISTED_OPS) continue;
      if (!NAME.test(f.name) || f.name.startsWith('__')) {
        skipped++;
        continue;
      }
      c.exact = true;
      const vars: string[] = [];
      const args: string[] = [];
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      let bad = false;
      for (const a of (f.args ?? []).slice(0, 40)) {
        const ts = typeString(a.type);
        if (!NAME.test(a.name) || !ts) {
          bad = true;
          break;
        }
        vars.push(`$${a.name}: ${ts}`);
        args.push(`${a.name}: $${a.name}`);
        properties[a.name] = c.input(a.type, 0, a.description);
        if (a.type.kind === 'NON_NULL') required.push(a.name);
      }
      if (bad) {
        skipped++;
        continue;
      }
      const sel = c.selection(f.type, 0);
      const opName = `Aro_${f.name}`.slice(0, 64);
      const document = `${kind} ${opName}${vars.length ? `(${vars.join(', ')})` : ''} { ${f.name}${args.length ? `(${args.join(', ')})` : ''}${sel ? ` ${sel}` : ''} }`;
      const converted = convertSchema({ type: 'object', properties, ...(required.length ? { required } : {}) });
      if (JSON.stringify(converted.schema).length > MAX_INPUT_CHARS) {
        skipped++;
        if (warnings.length < 10) warnings.push(`${kind} ${f.name}: its inputs are too large to offer.`);
        continue;
      }
      let id = opSlug(`${kind}_${f.name}`);
      for (let n = 2; ids.has(id); n++) id = `${id.replace(/_\d+$/, '')}_${n}`;
      ids.add(id);
      const description = cleanText(f.description, 600) || `${kind === 'query' ? 'Reads' : 'Runs'} ${f.name}.`;
      const cls = classifyApi(kind === 'query' ? 'read' : 'write', nameWords(f.name), { creates: kind === 'mutation' && /^(create|add|start|launch|new)/i.test(f.name) });
      const draft = {
        id, method: 'POST' as const, path: '', summary: cleanText(f.description, 160), description, params: [],
        graphql: { document, field: f.name, kind }, input: converted.schema,
      };
      ops.push({
        ...draft, exact: converted.exact && c.exact, cls: cls.cls, reason: cls.reason, tags: [kind],
        flag: injectionFlag(`${f.name} ${f.description ?? ''}`) ?? converted.flag, hash: await opHash(draft),
      });
    }
  }
  if (total > MAX_LISTED_OPS) warnings.unshift(`The schema has ${total} queries and mutations; the first ${MAX_LISTED_OPS} are listed.`);
  if (skipped) warnings.push(`${skipped} field${skipped === 1 ? " isn't" : "s aren't"} usable by ARO.`);
  if (!ops.length) throw new ApiSpecError('The schema has no queries or mutations ARO can use.');
  return { way: 'graphql', title: new URL(endpoint).hostname, version: '', description: '', servers: [endpoint], auth: [], ops, total, warnings };
}
