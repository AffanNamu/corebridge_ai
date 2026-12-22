// Words for a live conversation (ARO Live, Live Practice): quick, whole sentences, and never a long silence.
//
// - A model that doesn't begin in a few seconds is left for the next try. ARO 1.5's GPU sleeps when nobody uses it and can
//   need two minutes to wake up, which is no use in a conversation.
// - Whole sentences are passed on at once: the phone speaks sentences, not letters.
// - RunPod's hosted models often break off at the end of a stream ("Error decoding stream response"). When the words are
//   whole nothing is lost; in the middle, the rest is asked for once.

import { type ChatMessage, type Endpoint, ProviderError, type StreamEvent } from './types.ts';
import { streamChat } from './chat_stream.ts';

type Usage = Extract<StreamEvent, { type: 'usage' }>;
export interface TalkOptions {
  fetchImpl?: typeof fetch;
  maxTokens: number;
  /** The listener has gone. */
  signal?: AbortSignal;
  /** Longest wait for the first word of a hosted model, and of ARO's own GPU. */
  hostedMs?: number;
  ownMs?: number;
  totalMs?: number;
  /** Is this only the first line that says what kind of answer follows? It waits for the first sentence, so that a second
   *  try can start over. `atOnce`: a first line after which nothing else matters. */
  head?: RegExp;
  atOnce?: RegExp;
  log?: (call: { endpoint: Endpoint; usage?: Usage; ms: number; status: 'ok' | 'error' }) => Promise<unknown>;
}

const SENTENCE = /[.!?؟।።]["”»')\]]*\s+|[。！？]|\n/g;
/** Ends with a finished sentence, in any script. */
export const WHOLE = /[\p{L}\p{N}"')\]][\s"')\]*]*[.!?…。！？؟።।][\s"')\]*”’»]*$/u;

const wholePart = (s: string): number => {
  let end = 0;
  for (const m of s.matchAll(SENTENCE)) end = m.index + m[0].length;
  return end;
};

export async function* talkStream(endpoints: Endpoint[], messages: ChatMessage[], o: TalkOptions): AsyncGenerator<string> {
  // The quick hosted model gets a second chance before ARO's own GPU.
  const tries = endpoints.flatMap((e) => (e.servedBy === 'aro' ? [e] : [e, e]));
  let given = '', askedForRest = false;
  let last: unknown;
  for (let i = 0; i < tries.length; i++) {
    const e = tries[i];
    const started = Date.now();
    const slow = new AbortController(), total = new AbortController();
    const slowTimer = setTimeout(() => slow.abort(), e.servedBy === 'aro' ? o.ownMs ?? 12_000 : o.hostedMs ?? 7_000);
    const totalTimer = setTimeout(() => total.abort(), o.totalMs ?? 45_000);
    let usage: Usage | undefined, pending = '', ended = false;
    let status: 'ok' | 'error' = 'ok';
    const only = (s: string) => !given && !!o.head?.test(s);
    const rest: ChatMessage[] = given
      ? [
        { role: 'assistant', content: given.trim() },
        { role: 'user', content: '(Your answer was cut off there. Write only what is missing, from the next sentence on. Repeat nothing, and write no first line about the kind of answer.)' },
      ]
      : [];
    try {
      const signal = AbortSignal.any([slow.signal, total.signal, ...(o.signal ? [o.signal] : [])]);
      for await (const ev of streamChat(e, [...messages, ...rest], { fetchImpl: o.fetchImpl, maxTokens: o.maxTokens, signal })) {
        if (ev.type === 'usage') usage = ev;
        if (ev.type === 'stop') ended = true;
        if (ev.type === 'content' && ev.text) {
          if (ev.text.trim()) clearTimeout(slowTimer);
          pending += ev.text;
        }
        const cut = ended || (!given && o.atOnce?.test(pending)) ? pending.length : wholePart(pending);
        const now = pending.slice(0, cut);
        if (now && (ended || o.atOnce?.test(now) || !only(now))) {
          pending = pending.slice(cut);
          given += now;
          yield now;
        }
      }
      if (pending) {
        given += pending;
        yield pending;
      }
      if (!given.trim()) throw new ProviderError(`${e.model} returned nothing.`, 502, true);
      return;
    } catch (err) {
      if (o.signal?.aborted) return;
      // It broke off after the last word, or exactly between two sentences: that is an answer.
      if (given.trim() && (ended || !pending.trim())) return;
      if (WHOLE.test(pending) && !only(pending)) {
        given += pending;
        yield pending;
        return;
      }
      status = 'error';
      last = slow.signal.aborted || total.signal.aborted ? new ProviderError('ARO is taking too long to answer. Say it again.', 504, true) : err;
      console.error(`talk: ${e.model} (${e.servedBy}) ${pending || given ? 'broke off' : 'gave no word'} after ${Date.now() - started} ms:`, err instanceof Error ? err.message : err);
      // A server that refused the request refuses it again.
      if (err instanceof ProviderError && !err.retryable && !pending && !given) while (tries[i + 1] === e) i++;
      if (given && (askedForRest || tries[i + 1] !== e)) break;
      askedForRest = !!given;
    } finally {
      clearTimeout(slowTimer);
      clearTimeout(totalTimer);
      await o.log?.({ endpoint: e, usage, ms: Date.now() - started, status });
    }
  }
  if (given.trim()) return; // whole sentences: they make sense on their own
  throw last ?? new ProviderError("ARO couldn't answer just now. Try again in a moment.", 503, true);
}
