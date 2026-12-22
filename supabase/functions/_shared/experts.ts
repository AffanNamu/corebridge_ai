// Specialist experts for ARO Code. Skills say *how to work* (debug, test first, verify); experts
// bring *domain knowledge*: what a Flutter, database or CI specialist checks. ARO picks them from
// the files it is touching and the words of the request, so the expert changes as the work moves:
//   * while working, the best two experts' guidance goes into the agent's instructions;
//   * before each commit, the reviewer also checks the staged files against the matching experts'
//     checklists, with the security reviewer added whenever sensitive code is touched.
// Written for ARO; the idea of task-specific expert roles comes from wshobson/agents and
// VoltAgent/awesome-claude-code-subagents (MIT). See THIRD_PARTY_NOTICES.md.

import type { AgentMessage } from './llm/tool_chat.ts';

export interface Expert {
  name: string;
  title: string;
  /** Files this expert knows (matched against paths the agent reads or changes). */
  files?: RegExp;
  /** Words or phrases in the request that call for this expert. */
  triggers: string[];
  /** How to work, for the agent (short: ARO's context window is small). */
  guide: string[];
  /** What to check in a diff, for the reviewer. */
  review: string[];
  /** Only in review, never in the agent's instructions (the security-check skill covers working). */
  reviewOnly?: boolean;
}

export const EXPERTS: Expert[] = [
  {
    name: 'security',
    title: 'Security reviewer',
    reviewOnly: true,
    files: /(^|\/)[^/]*(auth|login|signin|signup|session|token|password|passwd|crypto|secret|permission|policy|polic|rls|oauth|jwt|cookie|payment|billing|webhook|upload|admin|middleware)[^/]*$|\.sql$|(^|\/)migrations?\//i,
    triggers: ['security', 'auth', 'login', 'sign in', 'password', 'token', 'secret', 'permission', 'xss', 'injection', 'csrf', 'vulnerability', 'payment', 'upload', 'admin'],
    guide: [],
    review: [
      'SQL, shell commands or file paths built from user input with string concatenation (injection).',
      'A new or changed route or query that doesn\'t check who is calling and whose data it touches.',
      'Secrets, tokens or passwords in code, tests, logs, error messages or responses.',
      'Weakened protection: row-level security disabled or policies widened, CORS "*", checks or rate limits removed.',
      'eval, unsafe deserialisation, innerHTML or dangerouslySetInnerHTML with user content; uploads without type and size limits.',
    ],
  },
  {
    name: 'flutter',
    title: 'Flutter & Dart expert',
    files: /\.dart$|(^|\/)pubspec\.yaml$/i,
    triggers: ['flutter', 'dart', 'widget', 'riverpod', 'bloc', 'pubspec'],
    guide: [
      'Read pubspec.yaml first; use the APIs of the Flutter and package versions it pins.',
      'After every await, check `mounted` before using context or setState; dispose controllers, streams and timers.',
      'Keep build() fast and side-effect free; prefer small widgets and const constructors.',
      'Use the state management the app already uses (Riverpod, Bloc, Provider…); don\'t add another.',
      'Avoid `!` on values that can really be null; handle the null case.',
      'After changing screens, check them with check_in_browser (if you have it): use steps to tap to the screen and take a screenshot.',
    ],
    review: [
      'BuildContext or setState used after an await without a mounted check.',
      'Controllers, subscriptions or timers that are never disposed.',
      'Heavy work or I/O inside build(); a new state-management package added.',
    ],
  },
  {
    name: 'web-frontend',
    title: 'React / Next.js expert',
    files: /\.(tsx|jsx|vue|svelte)$|(^|\/)(next|vite|nuxt|svelte)\.config\.[cm]?[jt]s$|(^|\/)tailwind\.config/i,
    triggers: ['react', 'next.js', 'nextjs', 'component', 'frontend', 'tailwind', 'vue', 'svelte', 'hook', 'web page'],
    guide: [
      'Follow the rules of hooks; give effects the right dependencies and a cleanup.',
      'In Next.js, know which components are server and which are client ("use client"); keep secrets on the server.',
      'Only NEXT_PUBLIC_ / VITE_ variables reach the browser: never put secrets in them.',
      'Type props (no `any`); reuse the project\'s components and styles.',
      'Accessible markup: real buttons and links, labels for inputs, alt text for images.',
      'Before committing UI changes, open the pages with check_in_browser (if you have it) and fix every PROBLEM it reports.',
    ],
    review: [
      'Effects with missing dependencies or no cleanup (stale data, loops, leaks).',
      'Secret values reachable from client code; user content in dangerouslySetInnerHTML.',
      'Clickable divs, inputs without labels, images without alt.',
    ],
  },
  {
    name: 'database',
    title: 'Database & SQL expert',
    files: /\.sql$|(^|\/)migrations?\/|(^|\/)schema\.prisma$|(^|\/)supabase\/|\.(sqlite|db)$/i,
    triggers: ['sql', 'postgres', 'postgresql', 'mysql', 'database', 'migration', 'query', 'index', 'supabase', 'rls', 'prisma', 'schema'],
    guide: [
      'Add a new migration file; never edit one that has already run.',
      'Make changes backwards-compatible: add nullable, backfill, then constrain; rename or drop only in a later step.',
      'Add an index for every new foreign key and frequent filter; avoid N+1 queries and SELECT *.',
      'Use transactions for multi-step writes and parameters for every value.',
      'New tables get row-level security and explicit policies (Supabase); grant only what is needed.',
    ],
    review: [
      'An applied migration edited, or a destructive change (drop, rename, type change) without a safe path.',
      'A new table without row-level security or policies; grants to anon/authenticated that aren\'t needed.',
      'Missing index for a new foreign key or filter; long locks on big tables.',
    ],
  },
  {
    name: 'backend-api',
    title: 'Backend & API expert',
    files: /\.(go|rs|java|kt|rb|php|cs|ex)$|(^|\/)(server|api|routes?|handlers?|controllers?|functions|services?)\/[^/]+\.(ts|js|mjs|py)$/i,
    triggers: ['api', 'endpoint', 'backend', 'server', 'route', 'webhook', 'rest', 'graphql', 'edge function', 'microservice'],
    guide: [
      'Validate request bodies and parameters at the edge; return clear status codes and one error shape.',
      'Give every outbound call a timeout; retry only idempotent calls, with backoff.',
      'Make webhooks and payment handlers idempotent (the same event may arrive twice).',
      'Keep existing response shapes working for current clients.',
      'Log useful context, never secrets or personal data.',
    ],
    review: [
      'Unvalidated input; a new route without an auth check.',
      'Outbound calls without timeouts; errors that leak stack traces or internals.',
      'A breaking change to an existing response or request shape.',
    ],
  },
  {
    name: 'hardware',
    title: 'Digital hardware expert',
    files: /\.(sv|svh|v|vh|vhdl?|xdc|sdc|lpf|pcf|sby)$/i,
    triggers: ['verilog', 'systemverilog', 'vhdl', 'rtl', 'fpga', 'asic', 'testbench', 'yosys', 'verilator', 'synthesis'],
    guide: [
      'Registers: always_ff with non-blocking assignments and a reset. Logic: always_comb with a value for every output in every case, so no latch appears.',
      'Say how wide every number is and whether it is signed; work out the widest possible sum before choosing a register width.',
      'A signal from another clock goes through a two-flip-flop synchroniser; a bus through an asynchronous FIFO or a handshake.',
      'Ready/valid: valid never waits for ready, and data stays still until it is taken.',
      'Write a self-checking test bench with the limits, random cases and pauses; compare with ===, so an unknown value fails.',
      'Claim a simulation, gate count or clock rate only from a tool that ran in this session, and name the tool.',
    ],
    review: [
      'Blocking assignments in clocked blocks, or a combinational block that leaves an output without a value (latch).',
      'Lost bits: a result put into a narrower signal, or signed and unsigned numbers mixed.',
      'A signal used in another clock domain without a synchroniser; registers that matter without a reset.',
      'A test bench that prints but never compares, or that can wait for ever.',
    ],
  },
  {
    name: 'python',
    title: 'Python expert',
    files: /\.py$|(^|\/)requirements[^/]*\.txt$|(^|\/)pyproject\.toml$|(^|\/)setup\.(py|cfg)$/i,
    triggers: ['python', 'django', 'flask', 'fastapi', 'pandas', 'pytest', 'numpy'],
    guide: [
      'Match the Python version and style in use (type hints, formatter); add new dependencies to requirements/pyproject.',
      'Use context managers for files and connections; pathlib for paths.',
      'No bare except or silenced errors; no mutable default arguments.',
      'In async code, don\'t call blocking functions; write tests next to the existing ones (pytest).',
    ],
    review: [
      'Bare except or swallowed errors; mutable default arguments.',
      'A new import without the dependency added; blocking calls inside async code; SQL built with f-strings.',
    ],
  },
  {
    name: 'devops',
    title: 'CI & deployment expert',
    files: /(^|\/)(Dockerfile[^/]*|docker-compose[^/]*|Procfile|vercel\.json|netlify\.toml|fly\.toml|render\.yaml)$|(^|\/)\.github\/workflows\/|(^|\/)\.gitlab-ci|(^|\/)(k8s|helm|terraform)\/|\.tf$/i,
    triggers: ['ci', 'pipeline', 'docker', 'dockerfile', 'deploy', 'deployment', 'kubernetes', 'github actions', 'workflow', 'terraform'],
    guide: [
      'Pin versions (base images, actions, tools); keep builds reproducible.',
      'Least-privilege permissions for workflows and tokens; secrets only from the secret store.',
      'Cache dependencies; fail fast; never disable tests or checks to make a build pass.',
    ],
    review: [
      'Unpinned ":latest" images or actions; broad permissions.',
      'Secrets in plain text; tests or checks skipped or disabled.',
    ],
  },
  {
    name: 'performance',
    title: 'Performance expert',
    triggers: ['performance', 'slow', 'slower', 'speed up', 'faster', 'optimize', 'optimise', 'latency', 'memory leak', 'lag', 'jank', 'timeout', 'freezes'],
    guide: [
      'Measure first: find the slow path (logs, timings, a test) before changing code.',
      'Fix the algorithm (N+1 queries, nested loops over big lists) before micro-tuning.',
      'Cache only with a clear invalidation rule; paginate and lazy-load large data.',
      'Report before and after numbers, or say that you could not measure.',
    ],
    review: [
      'A speed-up claimed without any measurement; caches without invalidation.',
    ],
  },
];

const wordRe = (phrase: string) => new RegExp(`(^|[^a-z0-9])${phrase.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`);
const TRIGGERS = new Map(EXPERTS.map((e) => [e.name, e.triggers.map(wordRe)]));

/** How strongly each expert fits: 3 per matching file (up to 3 files), 2 per trigger in the text. */
export function expertScores(text: string, paths: string[]): Map<Expert, number> {
  const lower = text.toLowerCase();
  const scores = new Map<Expert, number>();
  for (const e of EXPERTS) {
    const files = e.files ? Math.min(paths.filter((p) => e.files!.test(p)).length, 3) : 0;
    const words = TRIGGERS.get(e.name)!.filter((re) => re.test(lower)).length;
    const score = files * 3 + words * 2;
    if (score > 0) scores.set(e, score);
  }
  return scores;
}

/** Position of the most recent path this expert knows (-1: none); breaks ties toward the current work. */
const recency = (e: Expert, paths: string[]) => (e.files ? paths.findLastIndex((p) => e.files!.test(p)) : -1);

/** The experts to work with (at most `max`, best first; on a tie, the one for the most recent file). */
export function expertsFor(text: string, paths: string[], max = 2): Expert[] {
  return [...expertScores(text, paths)].filter(([e]) => !e.reviewOnly)
    .sort((a, b) => b[1] - a[1] || recency(b[0], paths) - recency(a[0], paths))
    .slice(0, max).map(([e]) => e);
}

/** The experts whose checklists the reviewer uses for these staged files (security when anything sensitive is touched). */
export function reviewExperts(request: string, paths: string[], max = 3): Expert[] {
  const byFile = EXPERTS.filter((e) => e.files && paths.some((p) => e.files!.test(p)));
  const security = EXPERTS.find((e) => e.name === 'security')!;
  const needSecurity = byFile.includes(security) || TRIGGERS.get('security')!.some((re) => re.test(request.toLowerCase()));
  const others = byFile.filter((e) => e !== security);
  const fromText = expertsFor(request, [], 1).filter((e) => !e.files && !others.includes(e));
  return [...(needSecurity ? [security] : []), ...others, ...fromText].slice(0, max);
}

const PATH_TOOLS = new Set(['read_file', 'write_file', 'edit_file', 'delete_file']);

/** The paths this session has read or changed (most recent last), plus staged files and paths named in the request. */
export function sessionPaths(transcript: AgentMessage[], pending: Record<string, unknown>, request = ''): string[] {
  const seen: string[] = [];
  const add = (p: unknown) => {
    if (typeof p !== 'string' || !p.trim()) return;
    const path = p.trim().replace(/^\.\//, '');
    const at = seen.indexOf(path);
    if (at >= 0) seen.splice(at, 1);
    seen.push(path);
  };
  for (const m of request.match(/[\w./-]+\.[a-z]{1,6}\b/gi) ?? []) if (m.includes('/') || /\.\w+$/.test(m)) add(m);
  for (const msg of transcript) {
    if (msg.role !== 'assistant') continue;
    for (const c of msg.toolCalls ?? []) if (PATH_TOOLS.has(c.name)) add((c.args as Record<string, unknown>)?.path);
  }
  for (const p of Object.keys(pending)) add(p);
  return seen.slice(-30);
}

/** The agent's instructions for the active experts. */
export function expertsBlock(experts: Expert[]): string {
  if (!experts.length) return '';
  return [
    'EXPERT FOCUS (from the files you are working on):',
    ...experts.map((e) => `${e.title}:\n${e.guide.map((g) => `- ${g}`).join('\n')}`),
  ].join('\n');
}

/** The reviewer's extra checklists. */
export function reviewBlock(experts: Expert[]): string {
  if (!experts.length) return '';
  return [
    'Also check the diff as these specialists would (report only problems you can point to):',
    ...experts.map((e) => `${e.title}:\n${e.review.map((r) => `- ${r}`).join('\n')}`),
  ].join('\n');
}
