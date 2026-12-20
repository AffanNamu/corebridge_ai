import type { Job } from './api';

/** What a browser task (engine browser.task) waits for: an approval, the user doing it in the browser, an answer, or the computer. */
export interface BrowserWait {
  kind: 'approval' | 'user' | 'question' | 'computer';
  text: string;
  details: string[];
  key: string;
}

export function browserWaitOf(job: Job): BrowserWait | null {
  if (job.engine !== 'browser.task' || job.state !== 'waiting_for_user_approval') return null;
  const w = job.output?.waiting as Record<string, unknown> | undefined;
  if (!w || typeof w.key !== 'string' || typeof w.text !== 'string') return null;
  const kind = (['approval', 'user', 'question', 'computer'] as const).find((k) => k === w.kind) ?? 'user';
  return { kind, text: w.text, details: Array.isArray(w.details) ? w.details.map(String) : [], key: w.key };
}
