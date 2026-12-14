// ARO Connect risk classes (docs/ARO_CONNECT.md, section 5).
//
// Every operation a connected service offers gets one class. ARO decides it; what a service says about its own tools
// (MCP annotations, descriptions) can only make a class stricter, never looser. The class decides whether a call runs,
// asks the user first, or is refused.

export type OpClass = 'read' | 'write' | 'admin' | 'destructive' | 'financial';
export const OP_CLASSES: OpClass[] = ['read', 'write', 'admin', 'destructive', 'financial'];

/** Higher is stricter. admin, destructive and financial all ask every time, so their order only picks the wording. */
const RANK: Record<OpClass, number> = { read: 0, write: 1, admin: 2, financial: 3, destructive: 4 };

export const isOpClass = (v: unknown): v is OpClass => typeof v === 'string' && (OP_CLASSES as string[]).includes(v);

/** The stricter of two classes. */
export function stricter(a: OpClass, b: OpClass): OpClass {
  return RANK[a] >= RANK[b] ? a : b;
}

/** Words of a tool name: "getUserKeys" and "get-user_keys" both give get, user, keys. */
export function nameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const READ_VERBS = new Set([
  'list', 'get', 'search', 'read', 'describe', 'fetch', 'find', 'show', 'view', 'lookup', 'count', 'retrieve', 'status',
  'inspect', 'browse', 'preview', 'explain', 'summarize', 'summarise', 'diff', 'download', 'export', 'whoami', 'info',
  'ping', 'check', 'peek', 'stat', 'stats', 'resolve', 'translate', 'analyze', 'analyse', 'compare', 'estimate', 'quote',
]);
const DESTRUCTIVE = new Set([
  'delete', 'remove', 'rm', 'del', 'drop', 'destroy', 'purge', 'truncate', 'terminate', 'wipe', 'erase', 'reset',
  'uninstall', 'overwrite', 'kill', 'nuke', 'clear', 'unpublish', 'teardown',
]);
/** Running arbitrary code, commands or SQL can do anything, deleting included. */
const EXECUTE = new Set(['execute', 'exec', 'eval', 'shell', 'bash', 'sql', 'command', 'cmd', 'script', 'run_code']);
const ADMIN = new Set([
  'key', 'keys', 'apikey', 'apikeys', 'token', 'tokens', 'secret', 'secrets', 'credential', 'credentials', 'password',
  'passwords', 'member', 'members', 'membership', 'role', 'roles', 'permission', 'permissions', 'policy', 'policies',
  'acl', 'acls', 'auth', 'oauth', 'sso', 'saml', 'invite', 'invites', 'invitation', 'collaborator', 'collaborators',
  'access', 'grant', 'grants', 'revoke', 'firewall', 'owner', 'owners', 'admin', 'admins', 'sharing', 'share', 'visibility',
]);
/** Reading these is admin too: a secret that is read is out. */
const SECRET = new Set(['key', 'keys', 'apikey', 'apikeys', 'token', 'tokens', 'secret', 'secrets', 'credential', 'credentials', 'password', 'passwords']);
const FINANCIAL = new Set([
  'billing', 'bill', 'payment', 'payments', 'pay', 'payout', 'invoice', 'charge', 'charges', 'subscription', 'subscribe',
  'purchase', 'buy', 'checkout', 'refund', 'transfer', 'plan', 'upgrade', 'credit', 'credits', 'budget', 'spend', 'topup',
]);
/** Starting or growing these usually costs money on cloud and hosting services. */
const COMPUTE = new Set([
  'pod', 'pods', 'gpu', 'gpus', 'instance', 'instances', 'cluster', 'clusters', 'vm', 'vms', 'machine', 'machines',
  'droplet', 'droplets', 'server', 'servers', 'node', 'nodes', 'replica', 'replicas', 'worker', 'workers', 'volume',
  'volumes', 'domain', 'domains', 'database', 'databases', 'project', 'projects', 'branch_db',
]);
const COST_VERBS = new Set(['create', 'start', 'launch', 'run', 'scale', 'provision', 'resume', 'restart', 'deploy', 'register', 'add', 'new', 'spawn', 'boot']);

export interface Classification {
  cls: OpClass;
  /** Why, in plain words, shown with the approval. */
  reason: string;
  /** ARO's name rules say it only reads. Offered to the user as "read" on the review screen; never applied alone. */
  suggestRead: boolean;
}

/**
 * The class of a dynamic tool from its name and the service's hints. Starts at write; read only ever comes from the user
 * confirming `suggestRead`. Hints from the service can make it stricter (destructiveHint), never looser.
 */
export function classifyTool(name: string, hints: { readOnlyHint?: unknown; destructiveHint?: unknown } = {}): Classification {
  const words = nameWords(name);
  const joined = words.join('_');
  const verb = words[0] ?? '';
  const reads = READ_VERBS.has(verb);
  let cls: OpClass = 'write';
  let reason = 'It may change things in the service.';
  const raise = (to: OpClass, why: string) => {
    if (stricter(cls, to) !== cls || (cls === 'write' && to === 'write')) {
      cls = to;
      reason = why;
    }
  };
  if (words.some((w) => SECRET.has(w))) raise('admin', 'It handles keys, tokens or other secrets.');
  if (!reads && words.some((w) => ADMIN.has(w))) raise('admin', 'It may change who or what can access something.');
  if (!reads && (words.some((w) => FINANCIAL.has(w)))) raise('financial', 'It may spend money or change billing.');
  if (!reads && words.some((w) => COST_VERBS.has(w)) && words.some((w) => COMPUTE.has(w))) {
    raise('financial', 'Starting or growing resources can cost money.');
  }
  if (words.some((w) => EXECUTE.has(w)) || /run_code|run_command|run_query|execute_/.test(joined)) {
    raise('destructive', 'It runs code, commands or queries, which can change or delete anything.');
  }
  if (words.some((w) => DESTRUCTIVE.has(w))) raise('destructive', 'It may delete data, and that may not be undoable.');
  if (hints.destructiveHint === true) raise('destructive', 'The service says it may delete or overwrite data.');
  const suggestRead = cls === 'write' && reads && hints.readOnlyHint !== false && hints.destructiveHint !== true;
  return { cls, reason, suggestRead };
}

/** Where a call is being made from. */
export type Surface = 'live' | 'background' | 'research';

export type Verdict = 'allow' | 'confirm' | 'refuse';

/**
 * Whether a call may run (section 5.2). `allowedForChat`: the user said "allow for this chat" for this service (write only).
 * `tainted`: this request already read from a different outside service, so a write might be driven by what it read.
 */
export function decide(cls: OpClass, surface: Surface, opts: { allowedForChat?: boolean; tainted?: boolean } = {}): Verdict {
  if (cls === 'read') return 'allow';
  if (surface !== 'live') return 'refuse';
  if (cls === 'write' && opts.allowedForChat && !opts.tainted) return 'allow';
  return 'confirm';
}

/** One line for the approval card. */
export function classLine(cls: OpClass, service: string): string {
  switch (cls) {
    case 'read': return `This only reads from ${service}.`;
    case 'write': return `This may change things in ${service}.`;
    case 'admin': return `This changes access, keys or settings in ${service}.`;
    case 'financial': return `This may cost money in ${service}.`;
    case 'destructive': return `This may delete data in ${service}, and that may not be undoable.`;
  }
}

/** Only write may be allowed for the rest of a chat; the others ask every time. */
export const mayAllowForChat = (cls: OpClass) => cls === 'write';

/** Extra admin words for web APIs: reading or changing user accounts is about access. */
const API_ADMIN = new Set(['user', 'users', 'account', 'accounts', 'org_members', 'teams', 'team', 'webhook', 'webhooks', 'hook', 'hooks', 'deploy_keys', 'ssh']);

/**
 * The class of a web API operation (docs/ARO_CONNECT.md, section 5.3): the HTTP method (or GraphQL query/mutation)
 * gives the start, and the words of its path, operation id and tags can only raise it. `base`: 'read' for GET, HEAD
 * and GraphQL queries; 'write' for POST, PUT, PATCH and mutations; 'delete' for DELETE.
 */
export function classifyApi(base: 'read' | 'write' | 'delete', words: string[], opts: { creates?: boolean } = {}): Classification {
  let cls: OpClass = base === 'read' ? 'read' : base === 'delete' ? 'destructive' : 'write';
  let reason = base === 'read' ? 'It only reads (by its method).' : base === 'delete' ? 'It deletes, and that may not be undoable.' : 'It may change things in the service.';
  const raise = (to: OpClass, why: string) => {
    if (RANK[to] > RANK[cls]) {
      cls = to;
      reason = why;
    }
  };
  const has = (set: Set<string>) => words.some((w) => set.has(w));
  if (has(SECRET)) raise('admin', 'It handles keys, tokens or other secrets.');
  if (has(ADMIN) || has(API_ADMIN)) raise('admin', base === 'read' ? 'It reads who or what can access something.' : 'It may change who or what can access something.');
  if (has(FINANCIAL)) raise('financial', base === 'read' ? 'It is about billing or payments.' : 'It may spend money or change billing.');
  if (base !== 'read') {
    if ((opts.creates || has(COST_VERBS)) && has(COMPUTE)) raise('financial', 'Starting or growing resources can cost money.');
    if (has(EXECUTE)) raise('destructive', 'It runs code, commands or queries, which can change or delete anything.');
    if (has(DESTRUCTIVE)) raise('destructive', 'It may delete data, and that may not be undoable.');
  }
  return { cls, reason, suggestRead: false };
}

/** A field or property name that looks like it holds a secret (apiKey, access_token, password, …). */
export const isSecretName = (name: string) => nameWords(name).some((w) => SECRET.has(w));
