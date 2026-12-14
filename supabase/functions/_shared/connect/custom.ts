// Custom connectors (docs/ARO_CONNECT.md, phase E): calls the user describes in a form (method, path, parameters, body
// fields) for an API that has no description ARO can read, and ready-made templates for common self-hosted tools.
//
// A custom connector is a web API connection (kind 'api', way 'custom'): the calls compile to the same operations as
// an OpenAPI description, so storing, pinning, approvals and every Studio work as in phase D. Two differences:
//   - The user picks the class of every call. ARO's own rating is shown next to it, and the user's pick is what the
//     approval rules use (as with tool-server tools).
//   - It runs either from ARO's cloud (a public https address; keys sealed on ARO's server) or through ARO Bridge on
//     the user's computer ("via bridge"). Private and local addresses are only reachable through the bridge: ARO's
//     cloud never calls them, and the bridge keeps the address and the key on the computer.

import type { JsonSchema } from '../schema.ts';
import { type ApiOp, type ApiParam, type HttpMethod, MAX_KEPT_OPS, opHash } from './api_spec.ts';
import { classifyApi, isOpClass, nameWords, type OpClass } from './classes.ts';
import { stripInvisible } from './firewall.ts';

export type FieldType = 'string' | 'number' | 'integer' | 'boolean';
const FIELD_TYPES: FieldType[] = ['string', 'number', 'integer', 'boolean'];
const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** A query parameter or a body field of a custom call. */
export interface CustomField {
  name: string;
  type: FieldType;
  required: boolean;
  description?: string;
}

export interface CustomCall {
  /** Letters, digits and _ (the tool name is built from it). */
  name: string;
  description: string;
  method: HttpMethod;
  /** Starts with /; {name} marks a value in the path, e.g. /api/states/{entity_id}. */
  path: string;
  query: CustomField[];
  /** POST, PUT and PATCH: the JSON body's fields, or any JSON object (`bodyAny`). */
  body: CustomField[];
  bodyAny: boolean;
  /** The user's pick: what ARO's approval rules treat the call as. */
  cls: OpClass;
}

/** Where a custom connector runs. */
export type CustomVia = 'cloud' | 'bridge';

/** What the store keeps about a custom connector (no secrets). */
export interface CustomSpec {
  via: CustomVia;
  /** via bridge: the service's name in ARO Bridge on the user's computer. */
  service?: string;
  /** The template it started from, if any. */
  template?: string;
  calls: CustomCall[];
}

export const CALL_NAME = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
const FIELD_NAME = /^[A-Za-z0-9_.\-\[\]]{1,64}$/;
const PATH_PARAM = /\{([A-Za-z_][A-Za-z0-9_]{0,47})\}/g;
/** A bridge service's name, as `add-http <name>` takes it. */
export const SERVICE_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

const clean = (v: unknown, max: number) => stripInvisible(typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim().slice(0, max);

function parseFields(raw: unknown, what: string, call: string): CustomField[] | string {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return `${call}: the ${what} must be a list.`;
  if (raw.length > 30) return `${call}: at most 30 ${what}.`;
  const out: CustomField[] = [];
  for (const f of raw) {
    const name = typeof f?.name === 'string' ? f.name.trim() : '';
    if (!FIELD_NAME.test(name)) return `${call}: "${name}" isn't a usable ${what.replace(/s$/, '')} name (letters, digits, _ . - [ ]).`;
    if (out.some((o) => o.name === name)) return `${call}: "${name}" is listed twice.`;
    const type = FIELD_TYPES.includes(f?.type) ? f.type as FieldType : 'string';
    out.push({ name, type, required: f?.required === true, ...(clean(f?.description, 200) ? { description: clean(f?.description, 200) } : {}) });
  }
  return out;
}

/** Checks the calls the user wrote. Returns them cleaned, or a message for the user. */
export function parseCustomCalls(raw: unknown): CustomCall[] | string {
  if (!Array.isArray(raw) || !raw.length) return 'Add at least one call.';
  if (raw.length > MAX_KEPT_OPS) return `Add at most ${MAX_KEPT_OPS} calls.`;
  const out: CustomCall[] = [];
  for (const c of raw) {
    const name = typeof c?.name === 'string' ? c.name.trim() : '';
    if (!CALL_NAME.test(name)) return `"${name || '(no name)'}": a call's name starts with a letter and has only letters, digits and _ (at most 48).`;
    if (out.some((o) => o.name.toLowerCase() === name.toLowerCase())) return `Two calls are called "${name}".`;
    const method = typeof c?.method === 'string' ? c.method.toUpperCase() as HttpMethod : 'GET';
    if (!METHODS.includes(method)) return `${name}: pick GET, POST, PUT, PATCH or DELETE.`;
    const path = typeof c?.path === 'string' ? c.path.trim() : '';
    if (!path.startsWith('/') || path.length > 300 || /[\s?#\\]/.test(path) || /(^|\/)\.\.?(\/|$)/.test(path) || /[{}]/.test(path.replace(PATH_PARAM, ''))) {
      return `${name}: the path starts with / and has no spaces, ?, #, . or .. parts; write a value as {name}.`;
    }
    const pathParams = [...path.matchAll(PATH_PARAM)].map((m) => m[1]!);
    if (new Set(pathParams).size !== pathParams.length) return `${name}: {${pathParams.find((p, i) => pathParams.indexOf(p) !== i)}} is in the path twice.`;
    const query = parseFields(c?.query, 'query parameters', name);
    if (typeof query === 'string') return query;
    const hasBody = method === 'POST' || method === 'PUT' || method === 'PATCH';
    const body = hasBody ? parseFields(c?.body, 'body fields', name) : [];
    if (typeof body === 'string') return body;
    const clash = query.find((q) => pathParams.includes(q.name) || q.name === 'body');
    if (clash) return `${name}: "${clash.name}" is both in the path and the query, or is called "body".`;
    if (!isOpClass(c?.cls)) return `${name}: pick what the call does (only reads, changes things, …).`;
    out.push({
      name, method, path, query, body, bodyAny: hasBody && c?.bodyAny === true && !body.length,
      description: clean(c?.description, 500), cls: c.cls,
    });
  }
  return out;
}

const fieldSchema = (f: CustomField): JsonSchema => ({ type: f.type, ...(f.description ? { description: f.description } : {}) } as JsonSchema);

/** Compiles the calls to operations. Each one's class is ARO's own rating; the user's pick is sent as their choice. */
export async function compileCustom(calls: CustomCall[]): Promise<ApiOp[]> {
  const out: ApiOp[] = [];
  for (const c of calls) {
    const pathParams = [...c.path.matchAll(PATH_PARAM)].map((m) => m[1]!);
    const params: ApiParam[] = [
      ...pathParams.map((p): ApiParam => ({ key: p, name: p, in: 'path', required: true })),
      ...c.query.map((q): ApiParam => ({ key: q.name, name: q.name, in: 'query', required: q.required })),
    ];
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const p of pathParams) {
      properties[p] = { type: 'string', description: 'A value in the path.' } as JsonSchema;
      required.push(p);
    }
    for (const q of c.query) {
      properties[q.name] = fieldSchema(q);
      if (q.required) required.push(q.name);
    }
    const hasBody = c.body.length > 0 || c.bodyAny;
    if (hasBody) {
      properties.body = c.bodyAny
        ? { type: 'object', description: 'The JSON body.' } as JsonSchema
        : {
          type: 'object', additionalProperties: false,
          properties: Object.fromEntries(c.body.map((f) => [f.name, fieldSchema(f)])),
          ...(c.body.some((f) => f.required) ? { required: c.body.filter((f) => f.required).map((f) => f.name) } : {}),
        } as JsonSchema;
      if (c.bodyAny || c.body.some((f) => f.required)) required.push('body');
    }
    const input = { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false } as JsonSchema;
    const base = c.method === 'GET' ? 'read' : c.method === 'DELETE' ? 'delete' : 'write';
    const words = [...nameWords(c.name), ...c.path.split('/').filter((s) => s && !s.startsWith('{')).flatMap(nameWords)];
    const rated = classifyApi(base, words, { creates: c.method === 'POST' });
    const draft = {
      id: c.name, method: c.method, path: c.path, summary: c.name, description: c.description || `${c.method} ${c.path}`, params,
      ...(hasBody ? { body: { type: 'json' as const, required: required.includes('body') } } : {}), input,
    };
    out.push({ ...draft, exact: !c.bodyAny, cls: rated.cls, reason: rated.reason, flag: null, tags: ['custom'], hash: await opHash(draft) });
  }
  return out;
}

/** A sign-in a template asks for (via cloud: entered in ARO; via bridge: entered in ARO Bridge on the computer). */
export interface TemplateAuth {
  type: 'none' | 'bearer' | 'api_key';
  /** api_key: the header's name, and a word before the key (e.g. "token "). */
  name?: string;
  prefix?: string;
  /** Where the user makes the key. */
  help: string;
}

export interface Template {
  id: string;
  label: string;
  what: string;
  /** The usual address on a home network or the computer itself. */
  address: string;
  auth: TemplateAuth;
  docs: string;
  calls: CustomCall[];
}

const q = (name: string, type: FieldType = 'string', required = false, description?: string): CustomField => ({ name, type, required, ...(description ? { description } : {}) });
const call = (name: string, cls: OpClass, method: HttpMethod, path: string, description: string, extra: Partial<CustomCall> = {}): CustomCall => ({
  name, cls, method, path, description, query: [], body: [], bodyAny: false, ...extra,
});

/** Self-hosted tools with stable, documented REST APIs. The user can change every call before connecting. */
export const TEMPLATES: Template[] = [
  {
    id: 'homeassistant',
    label: 'Home Assistant',
    what: 'Read the state of your devices and sensors, and switch things on or off.',
    address: 'http://homeassistant.local:8123',
    auth: { type: 'bearer', help: 'In Home Assistant: your profile → Security → Long-lived access tokens → Create token.' },
    docs: 'https://developers.home-assistant.io/docs/api/rest/',
    calls: [
      call('get_states', 'read', 'GET', '/api/states', 'Every entity (lights, sensors, switches…) with its state and attributes.'),
      call('get_state', 'read', 'GET', '/api/states/{entity_id}', 'One entity, e.g. light.kitchen or sensor.outdoor_temperature.'),
      call('get_history', 'read', 'GET', '/api/history/period', 'State changes of an entity over the last day.', {
        query: [q('filter_entity_id', 'string', true, 'The entity, e.g. sensor.outdoor_temperature.')],
      }),
      call('call_service', 'write', 'POST', '/api/services/{domain}/{service}',
        'Runs a service, e.g. domain light, service turn_on, with body {"entity_id": "light.kitchen"}.', { bodyAny: true }),
    ],
  },
  {
    id: 'gitea',
    label: 'Gitea or Forgejo',
    what: 'Search repositories, read issues, open issues and comment.',
    address: 'http://localhost:3000',
    auth: { type: 'api_key', name: 'Authorization', prefix: 'token ', help: 'In Gitea or Forgejo: Settings → Applications → Generate new token.' },
    docs: 'https://docs.gitea.com/development/api-usage',
    calls: [
      call('search_repos', 'read', 'GET', '/api/v1/repos/search', 'Finds repositories.', { query: [q('q', 'string', false, 'Words to search for.'), q('limit', 'integer')] }),
      call('list_issues', 'read', 'GET', '/api/v1/repos/{owner}/{repo}/issues', 'Issues and pull requests of a repository.', {
        query: [q('state', 'string', false, 'open, closed or all.'), q('type', 'string', false, 'issues or pulls.'), q('limit', 'integer')],
      }),
      call('get_issue', 'read', 'GET', '/api/v1/repos/{owner}/{repo}/issues/{index}', 'One issue or pull request, by its number.'),
      call('create_issue', 'write', 'POST', '/api/v1/repos/{owner}/{repo}/issues', 'Opens an issue.', {
        body: [q('title', 'string', true), q('body', 'string', false, 'The text, in Markdown.')],
      }),
      call('comment_issue', 'write', 'POST', '/api/v1/repos/{owner}/{repo}/issues/{index}/comments', 'Comments on an issue or pull request.', {
        body: [q('body', 'string', true, 'The comment, in Markdown.')],
      }),
    ],
  },
  {
    id: 'grafana',
    label: 'Grafana',
    what: 'Find dashboards, read their panels and alert rules, and check health.',
    address: 'http://localhost:3000',
    auth: { type: 'bearer', help: 'In Grafana: Administration → Service accounts → add one with the Viewer role → Add token.' },
    docs: 'https://grafana.com/docs/grafana/latest/developers/http_api/',
    calls: [
      call('search_dashboards', 'read', 'GET', '/api/search', 'Finds dashboards and folders.', {
        query: [q('query', 'string', false, 'Words in the title.'), q('type', 'string', false, 'dash-db or dash-folder.')],
      }),
      call('get_dashboard', 'read', 'GET', '/api/dashboards/uid/{uid}', 'A dashboard with its panels and queries.'),
      call('list_alert_rules', 'read', 'GET', '/api/v1/provisioning/alert-rules', 'The alert rules.'),
      call('get_health', 'read', 'GET', '/api/health', "Whether Grafana and its database are working."),
    ],
  },
  {
    id: 'prometheus',
    label: 'Prometheus',
    what: 'Run PromQL queries, and see alerts and scrape targets.',
    address: 'http://localhost:9090',
    auth: { type: 'none', help: 'Prometheus usually needs no key on your own network.' },
    docs: 'https://prometheus.io/docs/prometheus/latest/querying/api/',
    calls: [
      call('query', 'read', 'GET', '/api/v1/query', 'The value of a PromQL query now (or at time).', {
        query: [q('query', 'string', true, 'PromQL, e.g. up or rate(http_requests_total[5m]).'), q('time', 'string', false, 'RFC 3339 or Unix seconds.')],
      }),
      call('query_range', 'read', 'GET', '/api/v1/query_range', 'A PromQL query over a time range.', {
        query: [q('query', 'string', true), q('start', 'string', true, 'RFC 3339 or Unix seconds.'), q('end', 'string', true), q('step', 'string', true, 'e.g. 60s or 5m.')],
      }),
      call('alerts', 'read', 'GET', '/api/v1/alerts', 'Alerts that are firing or pending.'),
      call('targets', 'read', 'GET', '/api/v1/targets', 'What Prometheus scrapes, and whether each is up.', { query: [q('state', 'string', false, 'active, dropped or any.')] }),
    ],
  },
  {
    id: 'n8n',
    label: 'n8n',
    what: 'List workflows and their runs, and switch workflows on or off.',
    address: 'http://localhost:5678',
    auth: { type: 'api_key', name: 'X-N8N-API-KEY', help: 'In n8n: Settings → n8n API → Create an API key.' },
    docs: 'https://docs.n8n.io/api/',
    calls: [
      call('list_workflows', 'read', 'GET', '/api/v1/workflows', 'The workflows.', { query: [q('active', 'boolean'), q('limit', 'integer')] }),
      call('get_workflow', 'read', 'GET', '/api/v1/workflows/{id}', 'One workflow with its nodes.'),
      call('list_executions', 'read', 'GET', '/api/v1/executions', 'Recent runs.', {
        query: [q('workflowId', 'string'), q('status', 'string', false, 'success, error or waiting.'), q('limit', 'integer')],
      }),
      call('activate_workflow', 'write', 'POST', '/api/v1/workflows/{id}/activate', 'Switches a workflow on.'),
      call('deactivate_workflow', 'write', 'POST', '/api/v1/workflows/{id}/deactivate', 'Switches a workflow off.'),
    ],
  },
  {
    id: 'paperless',
    label: 'Paperless-ngx',
    what: 'Search your scanned documents and read their text.',
    address: 'http://localhost:8000',
    auth: { type: 'api_key', name: 'Authorization', prefix: 'Token ', help: 'In Paperless-ngx: your profile (top right) → API Auth Token.' },
    docs: 'https://docs.paperless-ngx.com/api/',
    calls: [
      call('search_documents', 'read', 'GET', '/api/documents/', 'Finds documents by their text.', { query: [q('query', 'string', true), q('page_size', 'integer')] }),
      call('get_document', 'read', 'GET', '/api/documents/{id}/', 'One document with its text, tags and dates.'),
      call('list_tags', 'read', 'GET', '/api/tags/', 'The tags.'),
    ],
  },
];

export const templateById = (id: unknown) => TEMPLATES.find((t) => t.id === id);

/** The command the user runs on their computer to let ARO Bridge reach a local service. */
export function bridgeCommand(service: string, address: string, auth?: TemplateAuth): string {
  const key = !auth || auth.type === 'none' ? '' : auth.type === 'bearer'
    ? ' --key-header Authorization --key-prefix "Bearer "'
    : ` --key-header ${auth.name}${auth.prefix ? ` --key-prefix "${auth.prefix}"` : ''}`;
  return `node aro-bridge.mjs add-http ${service} ${address}${key}`;
}
