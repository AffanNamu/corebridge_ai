import type { Job } from './api';

/** Where a job stands, in plain words (supabase/functions/aro-jobs/proof.ts decides which; docs/SEVERAL_JOBS.md). */
export const JOB_WORDS: Record<string, string> = {
  working: 'Working', needs_you: 'Needs you', waiting: 'Waiting its turn', paused: 'Paused', ready: 'Ready to check', done: 'Done', failed: 'Not finished', stopped: 'Stopped',
};

const FROM_STATE: Record<string, string> = {
  waiting_for_user_approval: 'needs_you', queued: 'waiting', waiting_for_dependency: 'waiting', completed: 'done', failed: 'failed', cancelled: 'stopped',
};

export const plainOf = (j: Pick<Job, 'state' | 'plain'>): string => (j.plain && j.plain in JOB_WORDS ? j.plain : FROM_STATE[j.state] ?? 'working');
export const jobWord = (j: Pick<Job, 'state' | 'plain'>): string => JOB_WORDS[plainOf(j)] ?? 'Working';
