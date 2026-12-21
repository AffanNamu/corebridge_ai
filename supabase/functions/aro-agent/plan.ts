// The agent's plan: written after exploring and before the first change,
// shown to the user, kept up to date as steps finish, and repeated in the
// system prompt every turn so it survives transcript compaction.

import type { ToolDefinition } from '../_shared/llm/tool_chat.ts';

export type StepStatus = 'pending' | 'in_progress' | 'done' | 'skipped';
export type Level = 'low' | 'medium' | 'high';
export type Complexity = 'small' | 'medium' | 'large';

export interface PlanStep {
  title: string;
  status: StepStatus;
  /** Files this step creates or changes. */
  files?: string[];
  /** How the step is checked (a test, a command, what to read). */
  check?: string;
  risk?: Level;
}

// The detailed fields follow ECC's planner (affaan-m/ECC, MIT; see THIRD_PARTY_NOTICES.md): requirements, the
// codebase patterns to mirror, files and risk per step, a testing strategy, risks with mitigations, success criteria.
export interface Plan {
  goal: string;
  steps: PlanStep[];
  complexity?: Complexity;
  requirements?: string[];
  /** Existing code to mirror ("Errors: src/api/client.ts throws ApiError"). */
  patterns?: string[];
  testing?: string;
  risks?: { risk: string; level?: Level; mitigation: string }[];
  successCriteria?: string[];
}

/** Enough for a whole app planned in phases (one step per group of screens). */
export const MAX_PLAN_STEPS = 24;
const LEVELS = ['low', 'medium', 'high'];
const COMPLEXITIES = ['small', 'medium', 'large'];
const strings = (max: number, len: number) => ({ type: 'array', maxItems: max, items: { type: 'string', minLength: 1, maxLength: len } });

export const PLAN_TOOL: ToolDefinition = {
  name: 'set_plan',
  description:
    'Record your plan, or update it. Call it after exploring and BEFORE your first change (write_file, edit_file, apply_patch, ' +
    'delete_file, commit_and_push, create_pull_request). Send the whole plan each time, marking steps done as you go. ' +
    'Concrete steps such as "Fix the null check in src/auth.ts", "Add a test", "Commit and open a PR". For a small fix, goal and ' +
    'steps are enough. For a feature or a change to several files, also give complexity, requirements, patterns (existing code ' +
    'to copy, with file paths), files, check and risk per step, testing, risks with mitigations and success_criteria. A large ' +
    'plan, or one with a high-risk step, is shown to the user for approval before any change.',
  parameters: {
    type: 'object',
    properties: {
      goal: { type: 'string', minLength: 1, maxLength: 300 },
      complexity: { type: 'string', enum: COMPLEXITIES },
      requirements: strings(8, 200),
      patterns: strings(5, 200),
      steps: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_PLAN_STEPS,
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', minLength: 1, maxLength: 200 },
            status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'skipped'] },
            files: strings(6, 200),
            check: { type: 'string', maxLength: 200 },
            risk: { type: 'string', enum: LEVELS },
          },
          required: ['title', 'status'],
          additionalProperties: false,
        },
      },
      testing: { type: 'string', maxLength: 400 },
      risks: {
        type: 'array',
        maxItems: 5,
        items: {
          type: 'object',
          properties: {
            risk: { type: 'string', minLength: 1, maxLength: 200 },
            level: { type: 'string', enum: LEVELS },
            mitigation: { type: 'string', minLength: 1, maxLength: 200 },
          },
          required: ['risk', 'mitigation'],
          additionalProperties: false,
        },
      },
      success_criteria: strings(8, 200),
    },
    required: ['goal', 'steps'],
    additionalProperties: false,
  },
};

export const ASK_TOOL: ToolDefinition = {
  name: 'ask_user',
  description:
    'Ask the user a multiple-choice question and wait for the answer. Use it only when you are blocked on a decision that ' +
    'is genuinely theirs (scope, a trade-off, which of two behaviours they want) — not for things you can find out from the ' +
    'code. Give 2–4 short options, put the one you recommend first and set recommended to 0. The user can also type their own answer.',
  parameters: {
    type: 'object',
    properties: {
      question: { type: 'string', minLength: 5, maxLength: 400 },
      options: {
        type: 'array',
        minItems: 2,
        maxItems: 4,
        items: {
          type: 'object',
          properties: {
            label: { type: 'string', minLength: 1, maxLength: 120 },
            description: { type: 'string', maxLength: 300 },
          },
          required: ['label'],
          additionalProperties: false,
        },
      },
      recommended: { type: 'integer', minimum: 0, maximum: 3 },
    },
    required: ['question', 'options'],
    additionalProperties: false,
  },
};

/** Tools that change the repository or notify people: they need a plan first. */
export const CHANGING_TOOLS = new Set([
  'write_file', 'edit_file', 'apply_patch', 'delete_file', 'revert_commit', 'commit_and_push', 'create_pull_request', 'merge_pull_request',
  // The user's services (database, auth settings, security rules).
  'supabase_apply_sql', 'supabase_update_auth_settings', 'firebase_deploy_rules',
]);

/** Whether this call changes the repository (run_in_sandbox stages what its command changed with keep_changes; helpers stage the files they were given). */
export function changesRepo(call: { name: string; args: Record<string, unknown> }): boolean {
  return CHANGING_TOOLS.has(call.name) ||
    (call.name === 'work_in_parallel' && Array.isArray(call.args.tasks) &&
      (call.args.tasks as { files?: unknown[] }[]).some((t) => Array.isArray(t?.files) && t.files.length > 0)) ||
    (call.name === 'run_in_sandbox' && (call.args.keep_changes === true || (Array.isArray(call.args.keep_paths) && call.args.keep_paths.length > 0)));
}

/** After this many refusals for a missing plan, a minimal plan is made from the task so the run never stalls. */
export const MAX_PLAN_REFUSALS = 2;

const cleanList = (v: unknown, max: number, len: number) =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).slice(0, max).map((x) => (x as string).trim().slice(0, len)) : [];
const pick = <T extends string>(v: unknown, allowed: string[]) => (typeof v === 'string' && allowed.includes(v) ? v as T : undefined);

const STATUS_WORDS: Record<string, StepStatus> = {
  todo: 'pending', not_started: 'pending', planned: 'pending', open: 'pending', active: 'in_progress', doing: 'in_progress', started: 'in_progress',
  current: 'in_progress', complete: 'done', completed: 'done', finished: 'done', skip: 'skipped', cancelled: 'skipped',
};

/**
 * set_plan's arguments with harmless mistakes put right, so a good plan isn't refused over its form: a list sent as
 * text, a step sent as a plain title, "completed" for done, a missing status, text or lists that are too long, extra
 * fields. What can't be fixed safely (no goal, no steps, too many steps) is left for the schema check to refuse.
 */
export function tidyPlanArgs(args: Record<string, unknown>): Record<string, unknown> {
  const parsed = (v: unknown): unknown => {
    if (typeof v !== 'string' || !/^\s*\[/.test(v)) return v;
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  };
  const text = (v: unknown, len: number) => {
    const t = (Array.isArray(v) ? v.filter((x) => typeof x === 'string').join('; ') : typeof v === 'string' ? v : '').trim();
    return t ? t.slice(0, len) : undefined;
  };
  const word = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase().replace(/[\s-]+/g, '_') : '');
  const list = (v: unknown, max: number, len: number) => {
    const l = parsed(v);
    const out = cleanList(typeof l === 'string' ? [l] : l, max, len);
    return out.length ? out : undefined;
  };
  const steps = parsed(args.steps);
  const risks = parsed(args.risks);
  const out: Record<string, unknown> = {
    goal: text(args.goal, 300) ?? args.goal,
    complexity: pick(word(args.complexity), COMPLEXITIES),
    requirements: list(args.requirements, 8, 200),
    patterns: list(args.patterns, 5, 200),
    steps: Array.isArray(steps)
      ? steps.map((raw) => {
        const s = typeof raw === 'string' ? { title: raw } : raw;
        if (typeof s !== 'object' || s === null) return raw;
        const status = word(s.status);
        const step: Record<string, unknown> = {
          title: text(s.title, 200) ?? s.title,
          status: ['pending', 'in_progress', 'done', 'skipped'].includes(status) ? status : STATUS_WORDS[status] ?? (status ? s.status : 'pending'),
          files: list(s.files, 6, 200), check: text(s.check, 200), risk: pick(word(s.risk), LEVELS),
        };
        return defined(step);
      })
      : args.steps,
    testing: text(args.testing, 400),
    risks: Array.isArray(risks)
      ? risks.filter((r) => r && text(r.risk, 200) && text(r.mitigation, 200)).slice(0, 5)
        .map((r) => defined({ risk: text(r.risk, 200), level: pick(word(r.level), LEVELS), mitigation: text(r.mitigation, 200) }))
      : undefined,
    success_criteria: list(args.success_criteria ?? args.successCriteria, 8, 200),
  };
  return defined(out);
}

const defined = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** A plan from set_plan's arguments (or a saved plan): unknown or empty fields are dropped. */
export function planFromArgs(args: Record<string, unknown>): Plan {
  const steps = (args.steps as Record<string, unknown>[]).slice(0, MAX_PLAN_STEPS).map((s) => {
    const files = cleanList(s.files, 6, 200);
    const check = typeof s.check === 'string' ? s.check.trim().slice(0, 200) : '';
    const risk = pick<Level>(s.risk, LEVELS);
    return {
      title: String(s.title).trim().slice(0, 200), status: s.status as StepStatus,
      ...(files.length ? { files } : {}), ...(check ? { check } : {}), ...(risk ? { risk } : {}),
    };
  });
  const plan: Plan = { goal: String(args.goal).trim().slice(0, 300), steps };
  const complexity = pick<Complexity>(args.complexity, COMPLEXITIES);
  if (complexity) plan.complexity = complexity;
  const requirements = cleanList(args.requirements, 8, 200);
  if (requirements.length) plan.requirements = requirements;
  const patterns = cleanList(args.patterns, 5, 200);
  if (patterns.length) plan.patterns = patterns;
  if (typeof args.testing === 'string' && args.testing.trim()) plan.testing = args.testing.trim().slice(0, 400);
  const risks = Array.isArray(args.risks)
    ? (args.risks as Record<string, unknown>[])
      .filter((r) => r && typeof r.risk === 'string' && typeof r.mitigation === 'string')
      .slice(0, 5)
      .map((r) => {
        const level = pick<Level>(r.level, LEVELS);
        return { risk: String(r.risk).trim().slice(0, 200), ...(level ? { level } : {}), mitigation: String(r.mitigation).trim().slice(0, 200) };
      })
    : [];
  if (risks.length) plan.risks = risks;
  const success = cleanList(args.success_criteria ?? args.successCriteria, 8, 200);
  if (success.length) plan.successCriteria = success;
  return plan;
}

/**
 * A large plan or a high-risk step waits for the user's approval before the first change (ECC's "wait for confirm").
 * Not when the user already said to go on without stopping, and not for size alone when they asked for a whole app:
 * the work stays on ARO's own branch, and pull requests, merges and deletions still ask by themselves.
 */
export function needsApproval(plan: Plan, wants: { goOn?: boolean; bigJob?: boolean } = {}): boolean {
  if (wants.goOn) return false;
  return (plan.complexity === 'large' && !wants.bigJob) || plan.steps.some((s) => s.risk === 'high' && s.status !== 'done' && s.status !== 'skipped') ||
    (plan.risks ?? []).some((r) => r.level === 'high');
}

/** What the plan is about, for comparing an update with the approved plan (status changes don't count). */
export function planScope(plan: Plan): string {
  return JSON.stringify([plan.goal, plan.steps.map((s) => s.title)]);
}

export const APPROVE = 'Approve the plan';
export const CHANGE = 'Change the plan';

/** The approval question shown to the user. */
export function approvalQuestion(plan: Plan): { question: string; options: { label: string; description: string }[] } {
  const why = plan.complexity === 'large' ? 'This is a large change' : 'This plan has a high-risk step';
  return {
    question: `${why}. Start working on this plan?`.slice(0, 400),
    options: [
      { label: APPROVE, description: `${plan.steps.length} step${plan.steps.length === 1 ? '' : 's'}: ARO starts making the changes.` },
      { label: CHANGE, description: 'Tell ARO what to change; it updates the plan and asks again.' },
    ],
  };
}

export function fallbackPlan(task: string): Plan {
  return {
    goal: task.replace(/\s+/g, ' ').trim().slice(0, 300) || 'Complete the requested change',
    steps: [
      { title: 'Make the requested change', status: 'in_progress' },
      { title: 'Review and commit', status: 'pending' },
    ],
  };
}

const MARK: Record<StepStatus, string> = { pending: '[ ]', in_progress: '[~]', done: '[x]', skipped: '[-]' };

export function formatPlan(plan: Plan): string {
  const list = (title: string, items?: string[]) => (items?.length ? [`${title}:`, ...items.map((x) => `- ${x}`)] : []);
  return [
    `Goal: ${plan.goal}${plan.complexity ? ` (${plan.complexity})` : ''}`,
    ...list('Requirements', plan.requirements),
    ...list('Patterns to mirror', plan.patterns),
    ...plan.steps.map((s, i) =>
      `${MARK[s.status]} ${i + 1}. ${s.title}` +
      [s.files?.length ? ` [${s.files.join(', ')}]` : '', s.risk ? ` (risk: ${s.risk})` : '', s.check ? ` — check: ${s.check}` : ''].join('')
    ),
    ...(plan.testing ? [`Testing: ${plan.testing}`] : []),
    ...list('Risks', plan.risks?.map((r) => `${r.level ? `${r.level.toUpperCase()}: ` : ''}${r.risk} → ${r.mitigation}`)),
    ...list('Done when', plan.successCriteria),
  ].join('\n');
}

export function parsePlan(raw: unknown): Plan | undefined {
  const p = raw as Plan;
  if (!p || typeof p.goal !== 'string' || !Array.isArray(p.steps)) return undefined;
  const steps = p.steps.filter((s) => s && typeof s.title === 'string' && ['pending', 'in_progress', 'done', 'skipped'].includes(s.status));
  return steps.length ? planFromArgs({ ...(p as unknown as Record<string, unknown>), steps }) : undefined;
}
