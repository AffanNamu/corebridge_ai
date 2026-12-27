// The wait for an answer's first word (docs/RELIABILITY_AND_SECURITY.md, "A chat message is never lost").
//
// ARO's model sleeps when nobody talks to it, and waking it takes a minute or two. Three things went wrong in that
// time: the reader saw nothing and their network closed the silent connection, the platform ended the function at its
// time limit in the middle of the wait, and the message still counted. So a chat stream now has a writer that
// outlives its reader, a clock that ends before the platform's, and a line that says ARO is waking up.

import { runpodEndpointBase, workerUp } from './warm.ts';
import type { Endpoint } from './llm/types.ts';
import type { StepTracker } from './steps.ts';

/** The platform stops a worker this long after it boots, whatever it is serving (Supabase free plan: 150 s). */
export const WORKER_WALL_MS = 150_000;
/** Kept free before that, to give the message back and tell the reader. */
export const WALL_MARGIN_MS = 12_000;
/** A wait longer than this gets a look at whether the model is asleep. */
export const LOOK_AFTER_MS = 4_000;

export const WAKING = 'Waking ARO up. This can take a minute or two';
export const AWAKE = 'ARO is awake';
export const STILL_WAKING = 'ARO is still waking up, so this message was not answered and not counted. Send it again in a minute.';

export interface Writer {
  enqueue(frame: Uint8Array): void;
  close(): void;
}

/** Writes to a stream whose reader may leave at any moment: after that, writing does nothing and `gone` is told once. */
export function patientWriter(controller: ReadableStreamDefaultController<Uint8Array>, gone: AbortController): Writer {
  const attempt = (write: () => void) => {
    if (gone.signal.aborted) return;
    try { write(); } catch { gone.abort(new DOMException('The reader left', 'AbortError')); }
  };
  return { enqueue: (frame) => attempt(() => controller.enqueue(frame)), close: () => attempt(() => controller.close()) };
}

/** How long a request that starts now may take before its worker is ended. */
export function timeInWorker(bootedAt: number | undefined, now: number, wallMs = WORKER_WALL_MS): number {
  return Math.max(1_000, (bootedAt ?? now) + wallMs - WALL_MARGIN_MS - now);
}

/** `fetchImpl` that also stops when one of `signals` does. */
export function fetchUntil(fetchImpl: typeof fetch, ...signals: AbortSignal[]): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) =>
    fetchImpl(input as string, { ...init, signal: AbortSignal.any([...signals, ...(init?.signal ? [init.signal] : [])]) })) as typeof fetch;
}

/**
 * Says that ARO is waking up when the first word takes long and no worker of its model server is ready. Returns what
 * to call when the first word is there, or when nothing more is awaited.
 */
export function watchWaking(endpoint: Endpoint | undefined, steps: StepTracker, fetchImpl: typeof fetch = fetch, afterMs = LOOK_AFTER_MS): (awake: boolean) => void {
  const base = endpoint?.servedBy === 'aro' ? runpodEndpointBase(endpoint.baseUrl) : null;
  let step: string | undefined;
  let over = false;
  const timer = base ? setTimeout(async () => {
    try {
      const res = await fetchImpl(`${base}/health`, { headers: { Authorization: `Bearer ${endpoint!.apiKey}` }, signal: AbortSignal.timeout(4_000) });
      const health = res.ok ? await res.json() : null;
      // One that is still starting is not awake yet.
      const ready = workerUp({ workers: { ...health?.workers, initializing: 0 } });
      if (health && !ready && !over) step = steps.start('think', WAKING);
    } catch { /* only a line of text depends on it */ }
  }, afterMs) : undefined;
  return (awake) => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    if (step) awake ? steps.done(step, { title: AWAKE }) : steps.fail(step);
  };
}
