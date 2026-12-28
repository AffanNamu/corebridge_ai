// ARO Code background builds (docs/ARO_CODE_BACKGROUND.md): the same ARO Code agent the app talks to, run on the
// server one round at a time, so a project keeps being built after the app is closed.
//
// - The user's GitHub token never goes into the job (the job's input and output are shown to the user and kept):
//   aro-jobs seals it (AES-GCM, _shared/secret_box.ts) into aro_job_secrets, which only the server can read and
//   which is deleted as soon as the job ends.
// - Each step runs one agent round and saves the agent's state, so a restart picks up where it stopped.
// - When the agent asks a question or wants approval, the job waits for the user (aro_job_wait); their answer
//   (aro_job_reply) is sent back to the agent on the next round. Nothing is approved on the user's behalf.
// - When the agent finishes a round but its plan still has steps left, it is told to carry on, up to a limit.
// - The job's live output (plan, commits, pull request, question) is what the app shows. The final report says
//   plainly what was done and what wasn't.

import { readSseData } from '../_shared/http.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import { openAny, seal, secretKey } from '../_shared/secret_box.ts';
import { guardedFetch } from './github_guard.ts';
import { guardSource } from '../_shared/integrations/guarded_source.ts';
import { openConnection, sourceFromCredential } from '../_shared/integrations/connections.ts';
import { changeRequestWord, providerInfo } from '../_shared/integrations/registry.ts';
import { handleRequest } from '../aro-agent/handler.ts';
import { sandboxConfigured } from '../_shared/sandbox.ts';
import { ASK_FOR_PICTURES, bestPictures, briefFor, briefForWorker, BUDGET, keepPictures, type Picture, PICTURES_KEPT, visibleChanges } from './proof.ts';
import type { JobContext, JobEngine, JobInput, StepResult } from './engines.ts';

export const CODE_ENGINE_ID = 'code.project';

type Env = (name: string) => string | undefined;

/** Agent rounds one build may use (each is up to ~2 minutes of work). */
export const MAX_ROUNDS = 60;
/** Times the agent is told to carry on with its plan after saying it is done. */
const MAX_NUDGES = 15;
/** Rounds in a row that may end in an error before the build stops. */
const MAX_ERRORS_IN_A_ROW = 3;
/** Don't start a round with less time than this left in the invocation. */
const MIN_ROUND_MS = 45_000;
const CONTINUE_MESSAGE =
  'Continue with the next unfinished step of your plan. Keep the plan up to date as steps finish. When every step is done, ' +
  'give a short summary of what you built, how to run it, and anything left for the user to do.';
/** Times the agent is asked for pictures of pages it changed. */
const MAX_PICTURE_ASKS = 2;
const REPO = /^[A-Za-z0-9_.-]{1,100}$/;
/** GitLab groups can nest: group/subgroup/team. */
const OWNER = /^[A-Za-z0-9_.-]{1,100}(\/[A-Za-z0-9_.-]{1,100}){0,19}$/;
const HOST = /^[a-z0-9.-]{1,253}$/;
/** The code host a build works on (aro-jobs sets it from the connection; older builds are GitHub). */
export function hostOf(input: Record<string, any>): { provider: string; host: string; label: string; web: string } {
  const provider = input.repo?.provider === 'gitlab' ? 'gitlab' : 'github';
  const host = provider === 'gitlab' && typeof input.repo?.host === 'string' && HOST.test(input.repo.host) ? input.repo.host : provider === 'gitlab' ? 'gitlab.com' : 'github.com';
  return { provider, host, label: providerInfo(provider)?.label ?? 'GitHub', web: `https://${host}/${input.repo?.owner}/${input.repo?.name}` };
}
const BRANCH = /^(?!\/|.*\/\/|.*\.\.|.*\/$)[A-Za-z0-9._\/-]{1,200}$/;

export interface Waiting {
  kind: 'question' | 'confirm';
  id: string;
  /** The question, or what the agent wants to do. */
  text: string;
  options?: { label: string; description?: string }[];
  recommended?: number;
  details?: string[];
  tool?: string;
  plan_approval?: boolean;
  /** Asked by the build itself, not by the agent: the money limit is reached, or the user paused it. */
  own?: 'budget' | 'paused';
}

interface Commit {
  sha: string;
  url: string;
  message: string;
  branch?: string;
}

export interface CodeState {
  agent?: unknown;
  round: number;
  nudges: number;
  errorsInARow: number;
  /** A new instruction for the next round (the carry-on message). */
  next?: string;
  waiting?: Waiting;
  /** The user's answer (set by aro_job_reply). */
  reply?: { approve?: boolean; choice?: string; note?: string };
  commits: Commit[];
  plan?: { goal: string; steps: { title: string; status: string }[] };
  pullRequest?: { number: number; url: string };
  workBranch?: string;
  /** The agent's last message. */
  summary?: string;
  notices: string[];
  errors: string[];
  /** Model use recorded for this build so far (aro_usage_events under the job id). */
  usage?: Usage;
  /** Screenshots of the product itself, newest last (proof.ts). */
  pictures?: Picture[];
  /** Changed pages nobody has a picture of yet. */
  unseen?: string[];
  /** Files were changed since the last commit. */
  staged?: boolean;
  pictureAsks?: number;
  /** The last note of the owner that was told to the agent, and how many there were. */
  notesRead?: number;
  notes?: { text: string; round: number }[];
  /** US dollars of model use allowed so far (the user can add more when it is reached). */
  budget?: number;
}

export interface Usage {
  calls: number;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  cost_usd: number;
  errors: number;
}

export interface CodeEngineOptions {
  env?: Env;
  /** Fixed model endpoints (tests); production uses the user's ARO plan, like the app. */
  endpoints?: Endpoint[];
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function fresh(): CodeState {
  return { round: 0, nudges: 0, errorsInARow: 0, commits: [], notices: [], errors: [] };
}

function stepsLeft(s: CodeState): number {
  return (s.plan?.steps ?? []).filter((x) => x.status === 'pending' || x.status === 'in_progress').length;
}

function progressOf(s: CodeState): number {
  const steps = s.plan?.steps ?? [];
  if (!steps.length) return Math.min(0.1, 0.02 * s.round);
  const done = steps.filter((x) => x.status === 'done' || x.status === 'skipped').length;
  return Math.min(0.95, 0.05 + 0.9 * (done / steps.length));
}

function stageOf(s: CodeState): string {
  const current = s.plan?.steps.find((x) => x.status === 'in_progress') ?? s.plan?.steps.find((x) => x.status === 'pending');
  if (current) {
    const n = s.plan!.steps.indexOf(current) + 1;
    return clip(`Step ${n} of ${s.plan!.steps.length}: ${current.title}`, 200);
  }
  return s.round ? 'Working on your repository' : 'Reading your repository';
}

const budgetOf = (input: Record<string, any>, s: CodeState): number => s.budget ?? (typeof input.budget_usd === 'number' ? input.budget_usd : BUDGET.standard);

/** Why there is no picture of a page that changed, in plain words. */
const noPicture = (s: CodeState, canLook: boolean): string =>
  !(s.unseen?.length) ? '' : canLook
    ? `ARO changed pages (${s.unseen.slice(0, 4).join(', ')}) but could not show a picture of them. Look at them yourself before you merge.`
    : `ARO changed pages (${s.unseen.slice(0, 4).join(', ')}) but the server has no browser to open them with, so nobody has looked at them yet.`;

/** What the app shows while the build runs (and keeps when it fails). Never holds the token. */
function liveOutput(input: Record<string, any>, s: CodeState, status: string): Record<string, unknown> {
  const repo = `${input.repo.owner}/${input.repo.name}`;
  return {
    status,
    repo,
    repo_url: hostOf(input).web,
    branch: s.workBranch ?? null,
    plan: s.plan ?? null,
    commits: s.commits.slice(-30),
    pull_request: s.pullRequest ?? null,
    waiting: s.waiting ?? null,
    summary: s.summary ?? null,
    rounds: s.round,
    usage: s.usage ?? null,
    notices: s.notices.slice(-5),
    brief: briefFor(input, budgetOf(input, s), repo),
    budget_usd: budgetOf(input, s),
    near_limit: (s.usage?.cost_usd ?? 0) >= 0.8 * budgetOf(input, s),
    pictures: s.pictures ?? [],
    notes: s.notes ?? [],
  };
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export function reportMarkdown(input: Record<string, any>, s: CodeState, finished: boolean, canLook = false): string {
  const repo = `${input.repo.owner}/${input.repo.name}`;
  const steps = s.plan?.steps ?? [];
  const done = steps.filter((x) => x.status === 'done').length;
  const lines = [
    `# Build report: ${repo}`,
    '',
    !finished
      ? '**Status: not finished.** See what is left below.'
      : steps.length
      ? '**Status: finished.** ARO says every step of its plan is done.'
      : '**Status: finished.** ARO answered without making a plan.',
    '',
    `- Repository: ${hostOf(input).web}`,
    ...(s.workBranch ? [`- Branch: \`${s.workBranch}\``] : []),
    ...(s.pullRequest ? [`- ${cap(changeRequestWord(hostOf(input).provider))}: ${s.pullRequest.url}`] : []),
    `- Commits: ${s.commits.length}`,
    `- Work rounds: ${s.round}`,
    '',
    '## What you asked',
    '',
    clip(String(input.message), 2000),
    '',
  ];
  if (steps.length) {
    lines.push('## Plan', '', ...(s.plan?.goal ? [s.plan.goal, ''] : []));
    for (const step of steps) {
      const mark = step.status === 'done' ? 'x' : ' ';
      const note = step.status === 'skipped' ? ' (skipped)' : step.status === 'in_progress' ? ' (in progress)' : '';
      lines.push(`- [${mark}] ${step.title}${note}`);
    }
    lines.push('', `${done} of ${steps.length} steps done.`, '');
  }
  if (s.notes?.length) lines.push('## What you added on the way', '', ...s.notes.map((n) => `- ${clip(n.text.replace(/\s+/g, ' '), 300)}`), '');
  const missing = noPicture(s, canLook);
  if (s.pictures?.length || missing) {
    lines.push('## Pictures of the real product', '');
    if (s.pictures?.length) {
      lines.push('ARO opened the app from this branch in a real browser and took these. They are not drawings. You find them on the build.', '',
        ...s.pictures.map((p) => `- ${p.path} (${p.view === 'phone' ? 'phone' : 'computer'})${p.commit ? `, version \`${p.commit.slice(0, 7)}\`` : p.outdated ? ', taken before the last changes' : ''}`), '');
    }
    if (missing) lines.push(missing, '');
  }
  if (s.commits.length) {
    lines.push('## Commits', '', ...s.commits.map((c) => `- [\`${c.sha.slice(0, 7)}\`](${c.url}) ${c.message.split('\n')[0]}`), '');
  } else {
    lines.push('## Commits', '', 'No commits were pushed.', '');
  }
  if (s.summary) lines.push("## ARO's summary", '', s.summary, '');
  if (s.usage) {
    lines.push(
      '## Model use',
      '',
      `${s.usage.calls} model calls, ${s.usage.input_tokens.toLocaleString('en')} tokens in and ${s.usage.output_tokens.toLocaleString('en')} out, ` +
        `about $${s.usage.cost_usd.toFixed(4)} at ARO's recorded rates.`,
      '',
    );
  }
  if (s.errors.length) lines.push('## Problems on the way', '', ...s.errors.slice(-5).map((e) => `- ${e}`), '');
  lines.push(
    '## Check it yourself',
    '',
    `ARO pushed its work to ${hostOf(input).label}; it did not deploy, publish or merge anything. Read the changes, run the tests, and merge when you are happy.`,
  );
  return lines.join('\n') + '\n';
}

const OWNER_SAYS = 'The owner sent this while you were working, in their own words. Fit it into your plan now, keep what is already done, and carry on:';

interface Note {
  id: number;
  kind: 'note' | 'pause';
  body: string;
}

/** The owner's messages to this build after the last one it read. None when the server can't tell. */
async function newNotes(db: NonNullable<JobContext['db']>, job: string, after = 0): Promise<Note[]> {
  const list = await db.rpc<Note[]>('aro_job_notes_after', { p_job: job, p_after: after }).catch(() => null);
  return Array.isArray(list) ? list : [];
}

/** Turns the agent's SSE stream into updates on `s`. Returns the round's final status. */
async function readRound(res: Response, s: CodeState): Promise<string> {
  let status = 'error';
  for await (const payload of readSseData(res.body!)) {
    if (payload === '[DONE]') continue;
    let e: any;
    try {
      e = JSON.parse(payload);
    } catch {
      continue;
    }
    switch (e.type) {
      case 'text':
        // Steps for the user that ARO's report left out come after it as a message of their own (docs/FINAL_REPORT.md).
        if (typeof e.text === 'string' && e.text.trim()) {
          s.summary = e.addsToReport === true && s.summary ? `${clip(s.summary, 3000)}\n\n${clip(e.text.trim(), 3000)}` : clip(e.text.trim(), 4000);
        }
        break;
      case 'error':
        s.errors.push(clip(String(e.message ?? 'error'), 300));
        break;
      case 'status':
        if (typeof e.text === 'string' && /was empty|instead|can't|cannot/i.test(e.text)) s.notices.push(clip(e.text, 300));
        break;
      case 'commit':
        if (typeof e.sha === 'string' && !s.commits.some((c) => c.sha === e.sha)) {
          // Pictures taken of exactly these files (nothing written since) show this version. Otherwise a new one is due.
          const seen = visibleChanges(Array.isArray(e.files) ? e.files.map(String) : []);
          const now = (s.pictures ?? []).filter((p) => !p.commit && !p.outdated);
          for (const p of now) p.commit = e.sha;
          s.staged = false;
          if (!now.length && seen.length) s.unseen = [...new Set([...(s.unseen ?? []), ...seen])].slice(0, 20);
          s.commits.push({ sha: e.sha, url: String(e.url ?? ''), message: clip(String(e.message ?? ''), 300), branch: e.branch });
        }
        if (typeof e.branch === 'string') s.workBranch = e.branch;
        break;
      case 'tool':
        // A page changed after its picture was taken: that picture no longer shows what will be pushed.
        if (/^(write_file|edit_file|apply_patch|delete_file|discard_changes|revert_commit)$/.test(String(e.name ?? ''))) {
          s.staged = true;
          const detail = String(e.detail ?? '');
          const files = e.name === 'apply_patch' ? [...detail.matchAll(/^(?:\+\+\+ (?:b\/)?|\*\*\* \w+ File: )(.+)$/gm)].map((m) => m[1]!.trim()) : [detail.split('\n')[0]!];
          if (e.name === 'discard_changes' || e.name === 'revert_commit' || visibleChanges(files).length) for (const p of s.pictures ?? []) if (!p.commit) p.outdated = true;
        }
        break;
      case 'screenshots': {
        const items = (Array.isArray(e.items) ? e.items : []).filter((i: any) => typeof i?.url === 'string' && i.url.startsWith('https://'));
        if (!items.length) break;
        // Work that isn't pushed yet gets its version when it is.
        const taken = items.map((i: any): Picture => ({
          path: clip(String(i.path ?? '/'), 200), view: i.view === 'phone' ? 'phone' : 'desktop', url: i.url, round: s.round,
          ...(s.staged || !s.commits.length ? {} : { commit: s.commits.at(-1)!.sha }),
        }));
        const same = new Set(taken.map((p: Picture) => `${p.path} ${p.view}`));
        s.pictures = [...(s.pictures ?? []).filter((p) => !same.has(`${p.path} ${p.view}`)), ...taken].slice(-PICTURES_KEPT);
        s.unseen = [];
        break;
      }
      case 'plan':
        if (e.plan?.steps) s.plan = { goal: String(e.plan.goal ?? ''), steps: e.plan.steps.map((x: any) => ({ title: String(x.title), status: String(x.status) })) };
        break;
      case 'confirm':
        s.waiting = {
          kind: 'confirm', id: String(e.id), text: clip(String(e.summary ?? 'ARO wants to go ahead.'), 1000), tool: e.tool,
          details: Array.isArray(e.details) ? e.details.slice(0, 20).map((d: unknown) => clip(String(d), 500)) : [],
        };
        break;
      case 'question':
        s.waiting = {
          kind: 'question', id: String(e.id), text: clip(String(e.question ?? ''), 1000),
          options: Array.isArray(e.options)
            ? e.options.slice(0, 6).map((o: any) => typeof o === 'string' ? { label: clip(o, 200) } : { label: clip(String(o?.label ?? ''), 200), ...(o?.description ? { description: clip(String(o.description), 400) } : {}) })
            : [],
          recommended: typeof e.recommended === 'number' ? e.recommended : undefined,
          ...(e.kind === 'plan_approval' ? { plan_approval: true } : {}),
        };
        break;
      case 'state':
        s.agent = e.state;
        if (typeof e.state?.workBranch === 'string' && e.state.branchCreated) s.workBranch = e.state.workBranch;
        if (e.state?.pullRequest?.url) s.pullRequest = { number: Number(e.state.pullRequest.number), url: String(e.state.pullRequest.url) };
        if (e.state?.plan?.steps) {
          s.plan = { goal: String(e.state.plan.goal ?? ''), steps: e.state.plan.steps.map((x: any) => ({ title: String(x.title), status: String(x.status) })) };
        }
        break;
      case 'done':
        status = String(e.status ?? 'error');
        break;
    }
  }
  return status;
}

export function codeProject(opts: CodeEngineOptions = {}): JobEngine {
  return {
    id: CODE_ENGINE_ID,
    firstStep: 'round',
    aroModel: 'aro-code',
    validate(input) {
      if (!input.repo || !OWNER.test(String(input.repo.owner ?? '')) || String(input.repo.owner).split('/').some((x) => x === '.' || x === '..') || !REPO.test(String(input.repo.name ?? ''))) return 'Pick a repository.';
      if (input.repo.provider !== undefined && input.repo.provider !== 'github' && input.repo.provider !== 'gitlab') return 'Unknown code host.';
      if (input.repo.host !== undefined && (typeof input.repo.host !== 'string' || !HOST.test(input.repo.host))) return 'Unknown code host.';
      if (Object.keys(input.repo).some((k) => !['owner', 'name', 'provider', 'host'].includes(k))) return 'Unknown field in the repository.';
      if (typeof input.message !== 'string' || input.message.trim().length < 3) return 'Say what ARO should build.';
      if (input.message.length > 12_000) return 'The instruction is too long (12,000 characters at most).';
      if (input.base_branch !== undefined && (typeof input.base_branch !== 'string' || !BRANCH.test(input.base_branch))) return 'That branch name is not valid.';
      if (input.new_project !== undefined && typeof input.new_project !== 'boolean') return 'new_project must be true or false.';
      if (input.budget_usd !== undefined && (typeof input.budget_usd !== 'number' || !(input.budget_usd >= BUDGET.min && input.budget_usd <= BUDGET.max))) return `The limit must be between $${BUDGET.min} and $${BUDGET.max}.`;
      // Keys never go in a job's input (it is kept and shown): aro-jobs takes the GitHub token separately.
      const keys = Object.keys(input);
      if (keys.some((k) => /token|key|secret|password/i.test(k))) return 'Send the GitHub token as github_token, not inside the input.';
      if (keys.some((k) => !['repo', 'message', 'base_branch', 'new_project', 'budget_usd'].includes(k))) return 'Unknown field in the input.';
      return null;
    },
    async step(job: JobInput, ctx: JobContext): Promise<StepResult> {
      const env = opts.env ?? ctx.env ?? ((name: string) => Deno.env.get(name));
      const s: CodeState = { ...fresh(), ...(job.stepState ?? {}) };
      const input = job.input;
      const status = (text: string) => liveOutput(input, s, text);
      const canLook = sandboxConfigured(env);
      /** The build itself waits for the user: its limit is reached, or they paused it. The agent isn't told. */
      const hold = (waiting: Waiting, stage: string): StepResult => {
        s.waiting = waiting;
        return { kind: 'wait', step: 'round', stepState: s as unknown as Record<string, any>, stage, progress: progressOf(s), output: status('waiting') };
      };
      const go = (text = 'running'): StepResult => ({
        kind: 'continue', step: 'round', stepState: s as unknown as Record<string, any>, state: 'running', stage: stageOf(s), progress: progressOf(s),
        output: status(text),
      });
      const stop = (why: string): StepResult => ({ kind: 'fail', message: why, output: status('failed') });

      // The token: sealed for this job only, gone once it ends.
      if (!(await secretKey(env)) || !ctx.db) return { kind: 'fail', message: "Background builds aren't set up on the server yet." };
      const db = ctx.db;
      const audit = (action: string, target?: string, detail: Record<string, unknown> = {}) =>
        db.rpc('aro_audit_add', { p_user: job.userId, p_actor: 'aro', p_action: action, p_job: job.id, p_target: target ?? null, p_detail: detail })
          .catch((e) => console.error('audit failed:', e instanceof Error ? e.message : e));
      const sealed = await db.rpc<string | null>('aro_job_secret_get', { p_job: job.id });
      // Missing right after submit means aro-jobs is still saving it: try again shortly.
      const where = hostOf(input);
      if (!sealed) return s.round === 0 && job.attempt < 3 ? { kind: 'retry', message: 'Getting ready.' } : stop(`The ${where.label} key for this build is gone. Start the build again.`);
      const opened = await openAny(env, sealed, job.id);
      if (!opened) return stop(`The ${where.label} key for this build can't be read. Start the build again.`);
      let token = opened.plain;
      // A GitHub App connection: open it now (its token is refreshed when needed). Disconnected means the build stops.
      const ref = /^connection:([0-9a-f-]{36})$/.exec(token);
      if (ref) {
        const conn = await openConnection(db, env, job.userId, ref[1], ctx.fetchImpl ?? fetch).catch(() => null);
        if (!conn) return stop(`The ${where.label} connection for this build was removed. Connect again and start the build again.`);
        if (conn.status === 'needs_reauth') return stop(`${where.label} no longer accepts ARO's access. Connect ${where.label} again (Settings → Connections), then start the build again.`);
        token = conn.credential;
      }
      if (opened.rotated) {
        // Sealed with the previous key (a key rotation): seal it again with the current one.
        await db.rpc('aro_job_secret_put', { p_user: job.userId, p_job: job.id, p_sealed: await seal((await secretKey(env))!, opened.plain, job.id) });
      }

      if (s.waiting && !s.reply) {
        return { kind: 'wait', step: 'round', stepState: s as unknown as Record<string, any>, stage: 'Waiting for your answer', progress: progressOf(s), output: status('waiting') };
      }
      // Not enough time left in this invocation for a round: hand the job back (an answer stays saved).
      if (ctx.timeLeft() < MIN_ROUND_MS) return { ...go(), yield: true } as StepResult;
      if (s.round >= MAX_ROUNDS) {
        return stop(`Stopped after ${MAX_ROUNDS} work rounds with ${stepsLeft(s)} plan steps left. The work so far is on ${where.label}${s.workBranch ? ` (branch ${s.workBranch})` : ''}.`);
      }

      // The build's own question (the money limit, a pause): answered here, never told to the agent.
      if (s.waiting?.own && s.reply) {
        const yes = s.reply.approve === true;
        const own = s.waiting.own;
        s.waiting = undefined;
        s.reply = undefined;
        if (own === 'budget') {
          if (!yes) return stop(`You kept the limit of $${budgetOf(input, s).toFixed(2)}. The work so far is on ${where.label}${s.workBranch ? ` (branch ${s.workBranch})` : ''}.`);
          s.budget = budgetOf(input, s) + (typeof input.budget_usd === 'number' ? input.budget_usd : BUDGET.standard);
        } else if (!yes) return stop('You stopped it while it was paused.');
      }

      // What the owner said since the last round, in their exact words. A question that waits for its answer comes first.
      const notes = s.waiting ? [] : await newNotes(db, job.id, s.notesRead);
      if (notes.length) {
        s.notesRead = notes.at(-1)!.id;
        const said = notes.filter((n) => n.kind === 'note');
        if (said.length) {
          s.notes = [...(s.notes ?? []), ...said.map((n) => ({ text: n.body, round: s.round }))].slice(-30);
          s.next = [s.next?.startsWith(OWNER_SAYS) ? s.next : OWNER_SAYS, ...said.map((n) => n.body)].join('\n\n');
        }
        // "Pause", unless they went on talking after it.
        if (notes.at(-1)!.kind === 'pause') {
          await audit('build.paused', `${input.repo.owner}/${input.repo.name}`, { round: s.round });
          return hold({ kind: 'confirm', id: 'paused', own: 'paused', text: 'Paused. ARO carries on from here when you say so.' }, 'Paused by you');
        }
      }
      if (!s.waiting && s.usage && s.usage.cost_usd >= budgetOf(input, s)) {
        const more = typeof input.budget_usd === 'number' ? input.budget_usd : BUDGET.standard;
        return hold({
          kind: 'confirm', id: 'budget', own: 'budget',
          text: `This build has used about $${s.usage.cost_usd.toFixed(2)} of model use, its limit. Go on with another $${more.toFixed(2)}?`,
          details: [stepsLeft(s) ? `${stepsLeft(s)} plan steps are left.` : 'The plan has no steps left.', 'If you say no, the build ends here and keeps what it has pushed.'],
        }, 'Its money limit is reached');
      }

      // The user's answer to the question or approval this job was waiting for.
      let confirm: Record<string, unknown> | undefined;
      let answer: Record<string, unknown> | undefined;
      if (s.waiting && s.reply) {
        const reply = s.reply;
        if (s.waiting.kind === 'confirm') {
          confirm = { id: s.waiting.id, approve: reply.approve === true, ...(reply.note ? { note: reply.note } : {}) };
        } else {
          answer = { id: s.waiting.id, choice: String(reply.choice ?? reply.note ?? '').trim() || 'Go with your recommendation.' };
        }
        s.waiting = undefined;
        s.reply = undefined;
      }

      // A round cut off before its result was saved (the worker stopped): the agent's own checkpoint, saved under the
      // job id, has the newer state, so carry on from it instead of starting again.
      const recovered = !s.agent && !confirm && !answer &&
        !!(await db.rpc<unknown>('aro_agent_load', { p_user: job.userId, p_session: job.id }).catch(() => null));
      if (recovered) await audit('build.recovered', `${input.repo.owner}/${input.repo.name}`, { round: s.round });
      const first = s.round === 0 && !recovered;
      const told = s.next;
      const fromOwner = !!told?.startsWith(OWNER_SAYS);
      const message = first ? [String(input.message).trim(), ...(fromOwner ? [told] : [])].join('\n\n') : recovered && !fromOwner ? undefined : told;
      const body: Record<string, unknown> = {
        provider: 'aro',
        ...(where.provider === 'github' ? { githubToken: token } : {}),
        repo: { owner: input.repo.owner, name: input.repo.name },
        pushMode: 'branch',
        sessionId: job.id,
        ...(first && input.base_branch ? { baseBranch: input.base_branch } : {}),
        ...(first && input.new_project === true ? { newProject: true } : {}),
        ...(message ? { message } : { continue: true }),
        // The owner's words may change the plan: the agent updates it first. "Carry on" never does.
        ...(!first && message && !fromOwner ? { carryOn: true } : {}),
        ...(s.agent ? { state: s.agent } : {}),
        ...(confirm ? { confirm, continue: true } : {}),
        ...(answer ? { answer, continue: true } : {}),
      };
      s.next = undefined;
      await audit('secret.used', `${where.label} token`, { round: s.round + 1 });
      const budget = Math.max(30_000, Math.min(110_000, ctx.timeLeft() - 20_000));
      const commitsBefore = s.commits.length;
      const hadPr = !!s.pullRequest;
      const res = await handleRequest(
        new Request('http://jobs/aro-agent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        {
          verify: () => Promise.resolve({ uid: job.userId }),
          env: (name) => (name === 'AGENT_TIME_BUDGET_MS' ? String(budget) : env(name)),
          db,
          storage: ctx.storage ?? null,
          // Every GitHub write is checked: only this repository, only ARO's own branches, and not after a stop.
          fetchImpl: guardedFetch(ctx.fetchImpl ?? fetch, {
            owner: input.repo.owner,
            name: input.repo.name,
            state: () => db.rpc<string | null>('aro_job_state', { p_job: job.id }).catch(() => null),
            audit: (action, target, why) => audit(action, target, { why }),
          }),
          // The same rules at the provider level, for every code host (integrations/guarded_source.ts).
          wrapSource: (source) =>
            guardSource(source, {
              state: () => db.rpc<string | null>('aro_job_state', { p_job: job.id }).catch(() => null),
              audit: (action, target, why) => audit(action, target, { why }),
            }),
          // Hosts other than GitHub: the repository access is built here from the job's own sealed key.
          ...(where.provider === 'github' ? {} : {
            makeSource: (owner: string, name: string, stash: Parameters<typeof sourceFromCredential>[7]) =>
              sourceFromCredential(where.provider, where.host, token, owner, name, ctx.fetchImpl ?? fetch, [], stash),
          }),
          traceId: job.id,
          brief: briefForWorker(briefFor(input, budgetOf(input, s), `${input.repo.owner}/${input.repo.name}`)),
          ...(opts.endpoints ? { endpoints: opts.endpoints } : {}),
        },
      );
      s.round++;

      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({}));
        const why = clip(String(err.error ?? `ARO Code answered ${res.status}`), 300);
        // Busy, out of today's allowance or the model is starting: try again later. Anything else won't fix itself.
        if ([429, 502, 503, 504].includes(res.status)) {
          // Nothing of this try is saved, so what the owner said or answered is told again on the next one.
          s.round--;
          return { kind: 'retry', message: why };
        }
        return stop(why);
      }

      let result = await readRound(res, s);
      // The token never ends up in what is saved or shown (e.g. an error message that quoted a URL with it).
      Object.assign(s, scrub(s, token));
      for (const c of s.commits.slice(commitsBefore)) {
        await audit('github.commit', `${input.repo.owner}/${input.repo.name}@${c.branch ?? s.workBranch ?? ''}`, { sha: c.sha, message: clip(c.message, 200) });
      }
      if (!hadPr && s.pullRequest) await audit('github.pull_request', s.pullRequest.url, { number: s.pullRequest.number });
      s.usage = (await db.rpc<Usage>('aro_usage_for_trace', { p_user: job.userId, p_trace: job.id }).catch(() => null)) ?? s.usage;
      if (result === 'awaiting_confirmation' || result === 'awaiting_input') await audit('build.waiting', s.waiting?.text, { kind: s.waiting?.kind });
      if ((await db.rpc<string | null>('aro_job_state', { p_job: job.id }).catch(() => null)) === 'cancelled') result = 'cancelled';
      switch (result) {
        case 'cancelled':
          // Stopped by the user during the round: nothing more to do (the runner sees the job is no longer running).
          return go('stopped');
        case 'awaiting_confirmation':
        case 'awaiting_input':
          if (!s.waiting) return stop('ARO asked for something but the question was lost. Start the build again.');
          s.errorsInARow = 0;
          return { kind: 'wait', step: 'round', stepState: s as unknown as Record<string, any>, stage: clip(`Waiting for you: ${s.waiting.text}`, 200), progress: progressOf(s), output: status('waiting') };
        case 'paused':
          s.errorsInARow = 0;
          return go();
        case 'completed': {
          s.errorsInARow = 0;
          if (stepsLeft(s) > 0 && s.nudges < MAX_NUDGES) {
            s.nudges++;
            s.next = CONTINUE_MESSAGE;
            return go();
          }
          const finished = stepsLeft(s) === 0;
          // Something the owner said during this round: heard before it calls itself finished.
          if ((await newNotes(db, job.id, s.notesRead)).length) return go();
          // Pages people see changed and nobody has looked at them: not finished yet (docs/SEVERAL_JOBS.md).
          if (finished && s.unseen?.length && canLook && (s.pictureAsks ?? 0) < MAX_PICTURE_ASKS) {
            s.pictureAsks = (s.pictureAsks ?? 0) + 1;
            s.next = ASK_FOR_PICTURES;
            return go();
          }
          s.pictures = await keepPictures(ctx.storage, ctx.fetchImpl ?? fetch, job.userId, job.id, bestPictures(s.pictures ?? []));
          const report = reportMarkdown(input, s, finished, canLook);
          await audit(finished ? 'build.finished' : 'build.failed', `${input.repo.owner}/${input.repo.name}`, {
            rounds: s.round, commits: s.commits.length, cost_usd: s.usage?.cost_usd ?? null,
          });
          if (!finished) {
            return stop(`ARO stopped with ${stepsLeft(s)} plan steps left. The work so far is on ${where.label}${s.workBranch ? ` (branch ${s.workBranch})` : ''}.`);
          }
          return {
            kind: 'done',
            output: { ...status('completed'), report, no_picture: noPicture(s, canLook) || null },
            asset: { kind: 'text', title: clip(`Build report: ${input.repo.owner}/${input.repo.name}`, 200), version: { text: report, mime: 'text/markdown' } },
          };
        }
        default: {
          s.errorsInARow++;
          if (s.errorsInARow >= MAX_ERRORS_IN_A_ROW) return stop(s.errors.at(-1) ?? 'ARO Code kept failing.');
          // The agent saved its state before the error: carry on from it.
          return go();
        }
      }
    },
  };
}

/** A copy of the state with every occurrence of the secret replaced. */
function scrub(s: CodeState, secret: string): CodeState {
  const text = JSON.stringify(s);
  return text.includes(secret) ? JSON.parse(text.split(secret).join('[hidden]')) : s;
}
