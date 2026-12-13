// Runs jobs: claims one (with a lease), runs its steps until it finishes or
// this invocation's time is nearly up, and reports every step to the database.
// Any number of runners can work at once; the lease makes sure only one works
// on a job, and a runner that dies just lets its lease expire.

import type { Db } from '../_shared/db.ts';
import type { JobContext, JobEngine, JobSource, StepResult } from './engines.ts';

export const LEASE_SECONDS = 150;
/** Keep this much time free at the end of an invocation (saving, responding). */
const MARGIN_MS = 8_000;
/** Don't start a step with less time than this left. */
const MIN_STEP_MS = 25_000;

export interface RunnerDeps {
  db: Db;
  engines: Record<string, JobEngine>;
  /** Builds the context for one job (model endpoints, web access, usage logging). */
  context: (job: { id: string; userId: string; engine: string }, timeLeft: () => number) => JobContext;
  /** When this invocation must stop, in ms since the epoch. */
  deadline: number;
  now?: () => number;
}

export type RunOutcome = 'none' | 'completed' | 'failed' | 'retry' | 'yielded' | 'waiting' | 'lost';

interface Claimed {
  id: string;
  user_id: string;
  engine: string;
  input: Record<string, any>;
  step: string;
  step_state: Record<string, any>;
  attempt: number;
  max_attempts: number;
  lease_token: string;
  sources?: JobSource[];
}

function friendly(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.length > 300 ? `${msg.slice(0, 299)}…` : msg;
}

/** Claims and runs one job (jobId, or the oldest runnable one). */
export async function runJob(deps: RunnerDeps, jobId: string | null = null): Promise<RunOutcome> {
  const now = deps.now ?? Date.now;
  const timeLeft = () => deps.deadline - MARGIN_MS - now();
  if (timeLeft() < MIN_STEP_MS) return 'none';
  const job = await deps.db.rpc<Claimed | null>('aro_job_claim', { p_job: jobId, p_lease_seconds: LEASE_SECONDS });
  if (!job) return 'none';
  const token = job.lease_token;
  const engine = deps.engines[job.engine];
  if (!engine) {
    await deps.db.rpc('aro_job_fail', { p_job: job.id, p_token: token, p_message: 'This kind of job is not available right now.', p_retry: false });
    return 'failed';
  }
  let ctx: JobContext;
  try {
    ctx = deps.context({ id: job.id, userId: job.user_id, engine: job.engine }, timeLeft);
  } catch (err) {
    const out = await deps.db.rpc<{ job?: { state: string } }>('aro_job_fail', { p_job: job.id, p_token: token, p_message: friendly(err), p_retry: true });
    return out?.job?.state === 'queued' ? 'retry' : 'failed';
  }
  let step = job.step || engine.firstStep;
  let stepState = job.step_state ?? {};

  for (;;) {
    if (timeLeft() < MIN_STEP_MS) {
      await deps.db.rpc('aro_job_yield', { p_job: job.id, p_token: token });
      return 'yielded';
    }
    let result: StepResult;
    try {
      result = await engine.step(
        { id: job.id, userId: job.user_id, input: job.input ?? {}, sources: job.sources ?? [], step, stepState, attempt: job.attempt, maxAttempts: job.max_attempts },
        ctx,
      );
    } catch (err) {
      result = { kind: 'retry', message: friendly(err) };
    }
    switch (result.kind) {
      case 'continue': {
        const ok = await deps.db.rpc<boolean>('aro_job_progress', {
          p_job: job.id, p_token: token, p_lease_seconds: LEASE_SECONDS,
          p_patch: {
            step: result.step, step_state: result.stepState, stage: result.stage, progress: result.progress,
            ...(result.state ? { state: result.state } : {}), ...(result.output ? { output: result.output } : {}),
          },
        });
        if (!ok) return 'lost'; // cancelled, or another runner took over
        if (result.yield) {
          await deps.db.rpc('aro_job_yield', { p_job: job.id, p_token: token });
          return 'yielded';
        }
        step = result.step;
        stepState = result.stepState;
        continue;
      }
      case 'wait': {
        const ok = await deps.db.rpc<boolean>('aro_job_wait', {
          p_job: job.id, p_token: token,
          p_patch: { step: result.step, step_state: result.stepState, stage: result.stage, progress: result.progress, ...(result.output ? { output: result.output } : {}) },
        });
        return ok ? 'waiting' : 'lost';
      }
      case 'done': {
        const out = await deps.db.rpc<{ error?: string }>('aro_job_complete', {
          p_job: job.id, p_token: token, p_output: result.output, p_asset: result.asset ?? null,
        });
        return out?.error ? 'lost' : 'completed';
      }
      case 'retry':
      case 'fail': {
        // What the job got done before it stopped stays visible.
        if (result.output) {
          await deps.db.rpc('aro_job_progress', { p_job: job.id, p_token: token, p_lease_seconds: LEASE_SECONDS, p_patch: { output: result.output } });
        }
        const out = await deps.db.rpc<{ job?: { state: string } }>('aro_job_fail', {
          p_job: job.id, p_token: token, p_message: result.message, p_retry: result.kind === 'retry',
        });
        return out?.job?.state === 'queued' ? 'retry' : 'failed';
      }
    }
  }
}

/** Runs the given jobs (then anything they unblocked) while time allows. */
export async function runJobs(deps: RunnerDeps, ids: string[], opts: { thenAny?: boolean; max?: number } = {}): Promise<Record<string, RunOutcome>> {
  const outcomes: Record<string, RunOutcome> = {};
  const max = opts.max ?? 5;
  let runs = 0;
  for (const id of ids) {
    if (runs >= max) break;
    outcomes[id] = await runJob(deps, id);
    if (outcomes[id] !== 'none') runs++;
  }
  while (opts.thenAny && runs < max) {
    const outcome = await runJob(deps, null);
    if (outcome === 'none') break;
    runs++;
  }
  return outcomes;
}
