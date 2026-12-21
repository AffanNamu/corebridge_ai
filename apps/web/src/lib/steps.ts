/**
 * Live work steps: what ARO did while answering ("Searched the web · 5 results", "Read 2 pages", "Thought for 8s").
 * ai-router streams each as a `step` frame (supabase/functions/_shared/steps.ts): first running, then with the same id
 * done or error. Saved with the answer in Firestore (`steps`), the same as the app.
 */
export interface WorkStepItem { title: string; url?: string }

export interface WorkStep {
  id: string;
  /** search, read, docs, memory, help, compute, verify, review, continue, plan, think. */
  kind: string;
  title: string;
  detail?: string;
  state: 'running' | 'done' | 'error';
  ms?: number;
  items?: WorkStepItem[];
}

/** A wait shorter than this before the answer starts gets no "Thought for…" step. */
export const THINK_STEP_MIN_MS = 3000;

export function parseStep(raw: unknown): WorkStep | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id || typeof r.title !== 'string') return null;
  const items = Array.isArray(r.items)
    ? r.items.flatMap((i) => {
      if (!i || typeof i !== 'object') return [];
      const it = i as Record<string, unknown>;
      const url = typeof it.url === 'string' ? it.url : undefined;
      const title = typeof it.title === 'string' && it.title.trim() ? it.title : url;
      return title ? [{ title, ...(url ? { url } : {}) }] : [];
    })
    : [];
  return {
    id: r.id,
    kind: typeof r.kind === 'string' ? r.kind : 'step',
    title: r.title,
    ...(typeof r.detail === 'string' && r.detail ? { detail: r.detail } : {}),
    state: r.state === 'running' || r.state === 'error' ? r.state : 'done',
    ...(typeof r.ms === 'number' ? { ms: Math.round(r.ms) } : {}),
    ...(items.length ? { items } : {}),
  };
}

export const parseSteps = (raw: unknown): WorkStep[] => (Array.isArray(raw) ? raw.map(parseStep).filter((s): s is WorkStep => !!s) : []);

/** Adds the step, or replaces the one with the same id (running → done). */
export function upsertStep(steps: WorkStep[], step: WorkStep): WorkStep[] {
  const i = steps.findIndex((s) => s.id === step.id);
  if (i === -1) return [...steps, step];
  const next = [...steps];
  next[i] = step;
  return next;
}

/** When the answer ends, steps still running did not finish. */
export const settleSteps = (steps: WorkStep[]): WorkStep[] => steps.map((s) => (s.state === 'running' ? { ...s, state: 'error' } : s));

/** "0.4s", "8s", "1m 2s". */
export function stepDuration(ms: number): string {
  if (ms < 1000) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export const siteOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/** "8s", "1m 12s", "1h 4m". */
export function workedTime(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  return s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

const NEXT = 'Thinking about the next step: ';

/** The live line's words: a long thought says so instead of showing the same word for a minute (app: agent_story.dart). */
export function liveText(status: string, sinceMs: number): string {
  if (!status.startsWith('Thinking') || sinceMs < 15_000) return status;
  const about = status.startsWith(NEXT) ? `: ${status.slice(NEXT.length)}` : '…';
  return `${sinceMs < 45_000 ? 'Still thinking' : 'This one needs a longer thought'}${about}`;
}

const GROUPS: [string, string, string, string][] = [
  ['read', 'read', 'file', 'files'], ['search', 'searched', 'time', 'times'], ['write', 'wrote', 'file', 'files'], ['edit', 'edited', 'file', 'files'],
  ['delete', 'deleted', 'file', 'files'], ['run', 'ran', 'command', 'commands'], ['web', 'looked online', 'time', 'times'],
];
const GROUP_OF: Record<string, string> = {
  read_file: 'read', other_repo: 'read', grep: 'search', search_code: 'search', find_files: 'search', list_files: 'search', write_file: 'write',
  edit_file: 'edit', apply_patch: 'edit', delete_file: 'delete', run_in_sandbox: 'run', run_python: 'run', web_search: 'web', read_webpage: 'web', lookup_docs: 'web',
};
const WORDS: Record<string, string> = {
  set_plan: 'updated the plan', show_changes: 'checked the changes', commit_and_push: 'committed', create_pull_request: 'opened a pull request',
  work_in_parallel: 'worked on several tasks at once', check_in_browser: 'checked it in a browser', git_history: 'looked at the history', get_ci_status: 'checked CI',
};

/** A group of tool steps in words: "Read 4 files, edited 2 files, ran 1 command". */
export function stepsSummary(items: { text: string; detail?: string; ok?: boolean }[]): string {
  const seen = new Map<string, Set<string>>();
  const words = new Set<string>();
  let other = 0;
  items.forEach((t, i) => {
    const kind = GROUP_OF[t.detail ?? ''];
    if (!kind) {
      const w = WORDS[t.detail ?? ''];
      if (!w) other++; else if (t.ok !== false) words.add(w);
      return;
    }
    const set = seen.get(kind) ?? new Set<string>();
    set.add(['search', 'run', 'web'].includes(kind) ? String(i) : t.text.replace(/:\d+-\d*$/, ''));
    seen.set(kind, set);
  });
  const parts = GROUPS.flatMap(([kind, verb, one, many]) => {
    const n = seen.get(kind)?.size ?? 0;
    if (!n) return [];
    if (n === 1 && kind === 'search') return ['searched the code'];
    if (n === 1 && kind === 'web') return [verb];
    return [`${verb} ${n} ${n === 1 ? one : many}`];
  });
  parts.push(...words);
  if (other) parts.push(`${other} other ${other === 1 ? 'step' : 'steps'}`);
  const text = parts.join(', ') || `${items.length} steps`;
  return text[0]!.toUpperCase() + text.slice(1);
}

/** What an ARO Code tool step did, as the app labels it ("Edited", "Ran", "Searched the web"). */
export const TOOL_LABELS: Record<string, string> = {
  list_files: 'Listed files', read_file: 'Read', search_code: 'Searched', write_file: 'Wrote', edit_file: 'Edited',
  apply_patch: 'Patched', show_changes: 'Reviewed the changes', discard_changes: 'Put back changes', revert_commit: 'Undid a commit',
  delete_file: 'Deleted', commit_and_push: 'Committed & pushed', create_pull_request: 'Opened pull request',
  get_ci_status: 'Checked CI', set_plan: 'Updated plan', web_search: 'Searched the web', lookup_docs: 'Checked the docs',
  check_in_browser: 'Checked in a browser', read_webpage: 'Read', calculate: 'Calculated', date_math: 'Worked out dates',
  run_in_sandbox: 'Ran', run_python: 'Ran Python', sandbox_result: 'Collected output of', grep: 'Searched for',
  find_files: 'Found files', git_history: 'Checked history', read_skill: 'Read the method', ask_user: 'Asked',
  inspect_environment: 'Checked the environment', provision_tool: 'Installed', work_in_parallel: 'Several tasks at once', other_repo: 'Read',
  cloud_blender: 'Built in Cloud Blender', cloud_blender_animation: 'Started a 3D animation', cloud_blender_result: 'Collected the Blender result',
};

/** An icon name (see components/WorkSteps.tsx) for a tool, from its name. */
export function toolIconKind(name: string | undefined): string {
  const n = (name ?? '').toLowerCase();
  if (n === 'web_search') return 'search';
  if (n === 'read_webpage') return 'read';
  if (n === 'work_in_parallel') return 'plan';
  if (n === 'other_repo') return 'docs';
  if (n === 'set_plan') return 'plan';
  if (n === 'calculate' || n === 'date_math') return 'compute';
  if (n === 'commit_and_push' || n === 'create_pull_request' || n === 'revert_commit') return 'git';
  if (n === 'apply_patch' || n === 'discard_changes') return 'edit';
  if (n === 'show_changes') return 'file';
  if (n.includes('blender') || n.includes('model') || n.includes('mesh')) return 'model';
  if (n.includes('search') || n.includes('grep') || n.includes('find')) return 'find';
  if (n.includes('screenshot') || n.includes('render') || n.includes('image') || n.includes('browser')) return 'image';
  if (n.includes('write') || n.includes('edit') || n.includes('create') || n.includes('save') || n.includes('update')) return 'edit';
  if (n.includes('delete') || n.includes('remove')) return 'delete';
  if (n.includes('run') || n.includes('exec') || n.includes('shell') || n.includes('command') || n.includes('python') || n.includes('sandbox')) return 'run';
  if (n.includes('read') || n.includes('get') || n.includes('list') || n.includes('open') || n.includes('history') || n.includes('ci')) return 'file';
  return 'tool';
}
