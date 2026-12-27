/**
 * Asks again by itself when an answer's connection drops, the same as the app (core/network/ask_again.dart). The words
 * and rules are the same in both; supabase/functions/tests/ask_again_test.ts compares them.
 */

/** A step as in lib/steps.ts; named here so that the server's tests can load this file by itself. */
interface WorkStep { id: string; kind: string; title: string; detail?: string; state: 'running' | 'done' | 'error'; ms?: number; items?: { title: string; url?: string }[] }

/** The answer stopped before its end: the server ran out of time (usually while ARO's model was waking up) or was cut off. */
export class AnswerCutOff extends Error {
  constructor() { super('The answer was cut off'); }
}

/** The stream carries something at least every five seconds; this long without anything means nobody is there any more. */
export const STREAM_SILENCE_MS = 45_000;
/** How often one message is sent, in all. */
export const MAX_ATTEMPTS = 5;

export const ASKING_AGAIN = 'The connection dropped. Asking ARO again';
export const STILL_WAITING = 'Still waiting for ARO';
export const ASKED_AGAIN = 'Asked ARO again';
export const UNREACHABLE = 'ARO could not be reached. Check your internet connection and send your message again.';
export const CUT_OFF_NOTE = '\n\n_[The connection dropped here. Say **continue** to get the rest.]_';

/** Whether an error answer comes from the platform (the function was stopped, or didn't start in time) and not from ARO. */
export const platformFailed = (status: number, body: { error?: unknown }): boolean =>
  [502, 503, 504, 546].includes(status) && typeof body.error !== 'string';

/** Browsers say a lost connection in many ways, but always as a TypeError from fetch or its reader. */
const dropped = (e: unknown) => e instanceof AnswerCutOff || e instanceof TypeError || (e instanceof DOMException && e.name === 'NetworkError');

export async function* askAgain<E>(open: (attempt: number) => AsyncIterable<E>, o: {
  signal?: AbortSignal;
  /** Whether an event carries words of the answer. */
  text: (event: E) => boolean;
  stepOf: (event: E) => WorkStep | null;
  step: (step: WorkStep) => E;
  words: (text: string) => E;
  wait?: (ms: number) => Promise<void>;
}): AsyncGenerator<E> {
  const wait = o.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const running = new Map<string, WorkStep>();
  for (let attempt = 1; ; attempt++) {
    let wrote = false;
    let asking = attempt > 1;
    try {
      for await (const event of open(attempt)) {
        if (asking) {
          asking = false;
          yield o.step({ id: 'again', kind: 'think', title: ASKED_AGAIN, state: 'done' });
        }
        if (o.text(event)) wrote = true;
        const step = o.stepOf(event);
        if (step) { if (step.state === 'running') running.set(step.id, step); else running.delete(step.id); }
        yield event;
      }
      return;
    } catch (e) {
      if (o.signal?.aborted || !dropped(e)) throw e;
      if (wrote) {
        yield o.words(CUT_OFF_NOTE);
        return;
      }
      if (attempt >= MAX_ATTEMPTS) throw new Error(UNREACHABLE);
      // What the lost try was doing is over; the next one starts its own steps.
      for (const step of running.values()) yield o.step({ ...step, state: 'done' });
      running.clear();
      const cutOff = e instanceof AnswerCutOff;
      yield o.step({ id: 'again', kind: 'think', title: cutOff ? STILL_WAITING : ASKING_AGAIN, state: 'running' });
      // Not when the server only ran out of time: it is there, and ARO is nearly awake.
      if (!cutOff) await wait(1000 * 2 ** attempt);
      o.signal?.throwIfAborted();
    }
  }
}
