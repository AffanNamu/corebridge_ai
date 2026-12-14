// Agent session state. The app stores it (Firestore agentSessions doc) and
// sends it back with every request, so the Edge Function stays stateless
// and a long task can continue across several requests.

import type { AgentMessage, ToolResult } from '../_shared/llm/tool_chat.ts';
import { type Plan, parsePlan } from './plan.ts';

export type PushMode = 'branch' | 'direct';

export interface AgentState {
  version: 1;
  repo: { owner: string; name: string };
  baseBranch: string;
  workBranch: string;
  pushMode: PushMode;
  branchCreated: boolean;
  transcript: AgentMessage[];
  /** Staged, not yet committed edits: path → new content, or null to delete. */
  pending: Record<string, string | null>;
  /**
   * The version of each file the agent last saw before staging it (frozen once staged): checked at commit so changes
   * other people pushed meanwhile are merged or refused, never overwritten (docs/ARO_CODE_PATCHES.md, 2.1).
   */
  fileBases?: Record<string, FileBase>;
  /** `parent`: the branch head the commit was made on (lets revert_commit undo it). */
  commits: { sha: string; url: string; message: string; files: string[]; parent?: string }[];
  pullRequest?: { number: number; url: string };
  /** Server-side checkpoints (aro_agent_checkpoints) are keyed by this id. */
  sessionId?: string;
  /** Increases with every saved checkpoint; the newer of app/server state wins. */
  checkpoint?: number;
  /** Set while the run waits for the user to approve or decline a high-stakes action. */
  run?: PendingConfirmation | PendingQuestion;
  /** The plan for the current instruction (set_plan). */
  plan?: Plan;
  /** Spec mode: write and agree a spec before planning, then check the result against it. */
  specMode?: boolean;
  /** A project built from scratch (a repository ARO just created, or an empty one): plan in README.md and PLAN.md first. */
  newProject?: boolean;
  /** GitHub mode: started from an @aro comment on an issue or pull request (no one approves live). */
  ci?: CiContext;
  /** True after a new user message: the next change needs a new or updated plan. */
  planStale?: boolean;
  /** The scope (plan.ts planScope) of the plan the user approved; a large or high-risk plan waits for this. */
  approvedScope?: string;
  /** Commits held back by the reviewer since the last successful commit. */
  reviewRejections?: number;
  /** Sandbox jobs this session started (sandbox_result only collects these). */
  sandboxJobs?: string[];
  /** run_in_sandbox jobs with keep_changes still running: their file changes are staged when collected. */
  keepJobs?: KeepJob[];
  /** Commits held back because the tests failed, since the last successful commit. */
  testFailures?: number;
  /** The staged changes whose tests passed (hash), or a test job still running for them. */
  verified?: { hash: string; jobId?: string; passed: boolean };
  /** Tools chosen with provision_tool (catalogue id and version, at most 4): installed in every sandbox job after. */
  envTools?: EnvTool[];
  /** The user approved install scripts (run_in_sandbox allow_scripts) in this task: later sandbox jobs keep them on. */
  allowScripts?: boolean;
}

export interface EnvTool {
  id: string;
  version: string;
}

export const MAX_ENV_TOOLS = 4;

/** Only ids and versions are kept; the download, checksum and checks always come from the catalogue. */
function parseEnvTools(v: unknown): EnvTool[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((t): t is EnvTool => !!t && typeof t.id === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(t.id) &&
      typeof t.version === 'string' && /^[0-9A-Za-z.+_-]{1,40}$/.test(t.version))
    .map((t) => ({ id: t.id, version: t.version }))
    .slice(0, MAX_ENV_TOOLS);
}

export interface KeepJob {
  jobId: string;
  /** The commit the sandbox's copy was made from (bases of the files it changes). */
  ref: string;
  /** Hash of the staged changes sent with the job: the result is staged only if they are still the same. */
  pendingHash: string;
  /** keep_paths, or null for every changed file. */
  paths: string[] | null;
  rewrite: boolean;
  reason?: string;
}

export const MAX_KEEP_JOBS = 5;

function parseKeepJobs(v: unknown): KeepJob[] {
  if (!Array.isArray(v)) return [];
  const str = (x: unknown, max: number) => typeof x === 'string' && x.length > 0 && x.length <= max;
  return v.filter((j): j is KeepJob =>
    !!j && typeof j === 'object' && str(j.jobId, 200) && str(j.ref, 300) && str(j.pendingHash, 64) &&
    (j.paths === null || (Array.isArray(j.paths) && j.paths.length <= 20 && j.paths.every((p: unknown) => str(p, 200)))) &&
    typeof j.rewrite === 'boolean' && (j.reason === undefined || typeof j.reason === 'string')
  ).slice(-MAX_KEEP_JOBS).map((j) => ({
    jobId: j.jobId, ref: j.ref, pendingHash: j.pendingHash, paths: j.paths, rewrite: j.rewrite,
    ...(j.reason !== undefined ? { reason: j.reason.slice(0, 500) } : {}),
  }));
}

export interface FileBase {
  /** Commit the text was read at (or a branch name when the head couldn't be read). */
  ref: string;
  /** SHA-256 of the text (hex, 40 characters), or null when the file didn't exist. */
  hash: string | null;
}

/** At most this many bases are kept; the oldest unstaged ones go first. */
export const MAX_FILE_BASES = 300;

function parseFileBases(raw: unknown): Record<string, FileBase> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, FileBase> = {};
  for (const [path, v] of Object.entries(raw as Record<string, FileBase>).slice(-MAX_FILE_BASES)) {
    if (path.length > 400 || !v || typeof v.ref !== 'string' || v.ref.length > 250) continue;
    if (v.hash !== null && !(typeof v.hash === 'string' && /^[0-9a-f]{40}$/.test(v.hash))) continue;
    out[path] = { ref: v.ref, hash: v.hash };
  }
  return out;
}

export interface CiContext {
  /** Where the @aro comment was written. */
  source: 'issue' | 'pull_request';
  number: number;
}

export function parseCi(raw: unknown): CiContext | undefined {
  const c = raw as CiContext;
  if (!c || (c.source !== 'issue' && c.source !== 'pull_request')) return undefined;
  if (!Number.isInteger(c.number) || c.number < 1 || c.number > 1e9) return undefined;
  return { source: c.source, number: c.number };
}

export interface PendingConfirmation {
  phase: 'awaiting_confirmation';
  /** The tool call waiting for approval. */
  callId: string;
  name: string;
  args: Record<string, unknown>;
  summary: string;
  details: string[];
  /** Results of calls in the same batch that already ran. */
  done: ToolResult[];
  /** Calls in the same batch after the gated one (not run). */
  deferred: { id: string; name: string }[];
}

/** Set while the run waits for the user to answer an ask_user question, or to approve a plan (set_plan). */
export interface PendingQuestion {
  phase: 'awaiting_answer';
  callId: string;
  name: 'ask_user' | 'set_plan';
  question: string;
  options: { label: string; description?: string }[];
  /** Index into options of the recommended answer. */
  recommended?: number;
  done: ToolResult[];
  deferred: { id: string; name: string }[];
}

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const BRANCH = /^(?!\/)(?!.*\/\/)(?!.*\.\.)(?!.*\.lock$)[A-Za-z0-9._\/-]{1,200}(?<!\/)$/;

export function isValidRepoName(value: unknown): value is string {
  return typeof value === 'string' && NAME.test(value) && value !== '.' && value !== '..';
}

/** A repository owner: a user or organisation, or a GitLab group path with subgroups (group/sub/team). */
export function isValidOwner(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 255) return false;
  const parts = value.split('/');
  return parts.length <= 20 && parts.every(isValidRepoName);
}

export function isValidBranch(value: unknown): value is string {
  return typeof value === 'string' && BRANCH.test(value);
}

/** Branch name the agent works on when it may not push to the base branch. */
export function newWorkBranch(task: string, now = Date.now()): string {
  const slug = task
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '') || 'task';
  return `aro/${slug}-${now.toString(36).slice(-5)}`;
}

export function createState(
  owner: string,
  name: string,
  baseBranch: string,
  pushMode: PushMode,
  firstTask: string,
): AgentState {
  return {
    version: 1,
    repo: { owner, name },
    baseBranch,
    workBranch: pushMode === 'direct' ? baseBranch : newWorkBranch(firstTask),
    pushMode,
    branchCreated: pushMode === 'direct',
    transcript: [],
    pending: {},
    fileBases: {},
    commits: [],
    sessionId: crypto.randomUUID(),
    checkpoint: 0,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function parseRun(raw: unknown): PendingConfirmation | PendingQuestion | undefined {
  const q = raw as PendingQuestion;
  if (q && q.phase === 'awaiting_answer') {
    if (typeof q.callId !== 'string' || typeof q.question !== 'string' || !Array.isArray(q.options)) return undefined;
    if (!Array.isArray(q.done) || !Array.isArray(q.deferred)) return undefined;
    return {
      ...q,
      name: q.name === 'set_plan' ? 'set_plan' : 'ask_user',
      options: q.options.filter((o) => o && typeof o.label === 'string').slice(0, 4)
        .map((o) => ({ label: o.label.slice(0, 120), ...(typeof o.description === 'string' ? { description: o.description.slice(0, 300) } : {}) })),
      recommended: Number.isInteger(q.recommended) ? q.recommended : undefined,
    };
  }
  const r = raw as PendingConfirmation;
  if (!r || r.phase !== 'awaiting_confirmation') return undefined;
  if (typeof r.callId !== 'string' || typeof r.name !== 'string' || typeof r.summary !== 'string') return undefined;
  if (!r.args || typeof r.args !== 'object' || !Array.isArray(r.done) || !Array.isArray(r.deferred)) return undefined;
  return { ...r, details: Array.isArray(r.details) ? r.details.map(String) : [] };
}

/** Validates state sent back by the app. Returns an error message or the state. */
export function parseState(raw: unknown): AgentState | string {
  const s = raw as AgentState;
  if (!s || typeof s !== 'object' || s.version !== 1) return 'Invalid agent state';
  if (!isValidOwner(s.repo?.owner) || !isValidRepoName(s.repo?.name)) return 'Invalid repository in state';
  if (!isValidBranch(s.baseBranch) || !isValidBranch(s.workBranch)) return 'Invalid branch in state';
  if (s.pushMode !== 'branch' && s.pushMode !== 'direct') return 'Invalid push mode';
  if (s.pushMode === 'branch' && s.workBranch === s.baseBranch) return 'Invalid working branch';
  if (!Array.isArray(s.transcript) || !Array.isArray(s.commits)) return 'Invalid agent state';
  if (!s.pending || typeof s.pending !== 'object') return 'Invalid agent state';
  return {
    ...s,
    branchCreated: s.branchCreated === true,
    fileBases: parseFileBases(s.fileBases),
    sessionId: isSessionId(s.sessionId) ? s.sessionId : crypto.randomUUID(),
    checkpoint: Number.isInteger(s.checkpoint) && (s.checkpoint as number) >= 0 ? s.checkpoint : 0,
    run: parseRun(s.run),
    plan: parsePlan(s.plan),
    ci: parseCi(s.ci),
    planStale: s.planStale === true,
    approvedScope: typeof s.approvedScope === 'string' ? s.approvedScope.slice(0, 20_000) : undefined,
    reviewRejections: Number.isInteger(s.reviewRejections) && (s.reviewRejections as number) >= 0 ? s.reviewRejections : 0,
    sandboxJobs: Array.isArray(s.sandboxJobs) ? s.sandboxJobs.filter((j) => typeof j === 'string').slice(-20) : [],
    keepJobs: parseKeepJobs(s.keepJobs),
    testFailures: Number.isInteger(s.testFailures) && (s.testFailures as number) >= 0 ? s.testFailures : 0,
    verified: s.verified && typeof s.verified.hash === 'string'
      ? { hash: s.verified.hash, passed: s.verified.passed === true, ...(typeof s.verified.jobId === 'string' ? { jobId: s.verified.jobId } : {}) }
      : undefined,
    envTools: parseEnvTools(s.envTools),
    ...(s.allowScripts === true ? { allowScripts: true } : {}),
  };
}

const KEEP_FULL = 6;
const OLD_RESULT_CHARS = 1_500;
export const MAX_TRANSCRIPT_CHARS = 250_000;

/**
 * Shortens old tool results so long sessions stay within model context and
 * Firestore's 1 MB document limit. Recent messages are kept in full unless
 * `maxChars` (a model with a small context window) still doesn't fit them.
 */
export function compactTranscript(transcript: AgentMessage[], maxChars = MAX_TRANSCRIPT_CHARS): AgentMessage[] {
  const limit = Math.min(maxChars, MAX_TRANSCRIPT_CHARS);
  const compacted = transcript.map((message, index) => {
    if (message.role !== 'tool' || index >= transcript.length - KEEP_FULL) return message;
    return {
      role: 'tool' as const,
      results: message.results.map((r) =>
        r.content.length > OLD_RESULT_CHARS
          ? { ...r, content: `${r.content.slice(0, OLD_RESULT_CHARS)}\n… (older output shortened — re-run the tool if needed)` }
          : r
      ),
    };
  });

  // Still too large: drop the oldest exchanges but keep the first task. Pictures attached to the newest tool results
  // (ToolResult.images) are not counted: they are sent as images, not text, and never stored.
  const textSize = (v: unknown) => JSON.stringify(v, (k, x) => k === 'images' ? undefined : x).length;
  let size = textSize(compacted);
  while (size > limit && compacted.length > KEEP_FULL + 1) {
    const removed = compacted.splice(1, 1);
    size -= textSize(removed);
    // Never leave tool results without the assistant call that produced them.
    while (compacted.length > 1 && compacted[1].role === 'tool') {
      size -= textSize(compacted.splice(1, 1));
    }
  }

  // Recent tool output alone is too big (e.g. several large files): shorten
  // the largest results until it fits.
  while (size > limit) {
    let target: { m: number; r: number; len: number } | undefined;
    compacted.forEach((message, m) => {
      if (message.role !== 'tool') return;
      message.results.forEach((result, r) => {
        if (result.content.length > OLD_RESULT_CHARS + 500 && (!target || result.content.length > target.len)) {
          target = { m, r, len: result.content.length };
        }
      });
    });
    if (!target) break;
    const message = compacted[target.m] as Extract<AgentMessage, { role: 'tool' }>;
    const result = message.results[target.r];
    const keep = Math.max(OLD_RESULT_CHARS, result.content.length - (size - limit) - 200);
    const shortened = `${result.content.slice(0, keep)}\n… (output shortened to fit the model — read a smaller range if needed)`;
    compacted[target.m] = { role: 'tool', results: message.results.map((x, i) => (i === target!.r ? { ...x, content: shortened } : x)) };
    size -= result.content.length - shortened.length;
  }
  return compacted;
}
