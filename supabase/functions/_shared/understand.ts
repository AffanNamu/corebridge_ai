// Long spoken messages: people talk to ARO the way they talk to a person. They start in the middle, repeat themselves,
// mix three requests together, and the phone's voice typing changes some words. A model that answers such a message
// directly picks one word and runs with it. So a message like that is read once on its own first: what does the user
// want, as a short list. The reading is shown to the user ("Here is what I understood") and given to the model next
// to the user's own words, which always win (docs/UNDERSTANDING_MESSAGES.md).

import { type AgentMessage, type AssistantTurn, chatWithTools, parseArgs } from './llm/tool_chat.ts';
import type { Endpoint } from './llm/types.ts';

export interface Reading {
  /** One or two sentences: what the user wants overall. */
  meaning: string;
  /** Each separate thing they asked for, in a sensible order. */
  requests: string[];
}

const MIN_WORDS = 45;
const LONG_WORDS = 130;
const MAX_TEXT = 12_000;
const MAX_REQUESTS = 8;

const FILLERS =
  /\b(?:you know|you see|i mean|like i said|do you (?:understand|get)|understand me|how (?:can|do) i (?:say|explain|put)|i don'?t (?:even )?know how|or something|or whatever|kind of|sort of|let me say|what i mean|let me not|to be honest|actually|basically|i did not yet finish)\b/gi;
const JOINERS = /\b(?:and also|also|then|and then|now if|so now|another (?:thing|one)|again|plus|after that)\b/gi;

/** True for a long, spoken, unstructured message; false for short ones, code, logs, lists and well-formed text. */
export function looksSpoken(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > MAX_TEXT || /```|^\s*(?:[-*•]|\d+[.)])\s/m.test(t)) return false;
  const lines = t.split('\n').filter((l) => l.trim());
  if (lines.length > 8) return false;
  // Code, logs and data: many symbols that nobody says aloud.
  if ((t.match(/[{}<>=;|\\_]/g)?.length ?? 0) > t.length / 60) return false;
  const words = t.split(/\s+/).length;
  if (words < MIN_WORDS) return false;
  const fillers = t.match(FILLERS)?.length ?? 0;
  const joiners = t.match(JOINERS)?.length ?? 0;
  const sentences = t.split(/[.!?。؟।]+\s/).filter((s) => s.trim()).length || 1;
  const score = Math.min(2, fillers) + (joiners >= 3 ? 1 : 0) + (words / sentences > 32 ? 1 : 0) + (words >= LONG_WORDS ? 1 : 0);
  return score >= 2;
}

export const READING_PROMPT = [
  'You prepare a message for an assistant called ARO. The user spoke it aloud or typed it fast, so it can wander, repeat itself, ' +
  'start sentences again, jump between topics, and contain misheard words ("arrow" is ARO, "Net.js" is Next.js, "report" is often repo, ' +
  '"link" can be limit, "flatter" is Flutter, "bass" can be base).',
  'Read the WHOLE message, then work out what the person really wants. Put scattered pieces about the same thing together. ' +
  'A complaint about how something works now is a request to change it. An example they give explains a request; it is not a separate task. ' +
  'Leave out filler and repetition. Never add anything they did not ask for, and never answer or judge the message.',
  'Reply with only this JSON: {"meaning": "one or two sentences: what they want overall", "requests": ["each separate thing to do, short and concrete, ' +
  'with the details they gave (names, numbers, conditions such as do not stop, only ask when needed)"]}. ' +
  `At most ${MAX_REQUESTS} requests. Write in the language of the message.`,
].join('\n');

/** The JSON in the model's reply, checked; null when it is missing or empty. */
export function parseReading(raw: string): Reading | null {
  const from = raw.indexOf('{');
  const to = raw.lastIndexOf('}');
  if (from < 0 || to <= from) return null;
  const data = parseArgs(raw.slice(from, to + 1));
  const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
  const meaning = clean(data.meaning, 500);
  const requests = (Array.isArray(data.requests) ? data.requests : []).map((r) => clean(r, 300)).filter(Boolean).slice(0, MAX_REQUESTS);
  return meaning && requests.length ? { meaning, requests } : null;
}

export interface UnderstandOptions {
  fetchImpl?: typeof fetch;
  /** Earlier turns that explain words like "it" or "the second one" (short). */
  context?: string;
  timeoutMs?: number;
  onUsage?: (turn: AssistantTurn, endpoint: Endpoint, ms: number) => void;
}

/** Reads a spoken message; null when no model answers in time (the message then goes on as it is). */
export async function understand(endpoints: Endpoint[], text: string, options: UnderstandOptions = {}): Promise<Reading | null> {
  const deadline = Date.now() + (options.timeoutMs ?? 20_000);
  const content = (options.context ? `Earlier in this conversation:\n${options.context.slice(-3_000)}\n\n` : '') + `The message:\n${text.slice(0, MAX_TEXT)}`;
  const transcript: AgentMessage[] = [{ role: 'user', text: content }];
  for (const endpoint of endpoints.slice(0, 2)) {
    const left = deadline - Date.now();
    if (left < 1_500) return null;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const turn = await Promise.race([
        chatWithTools(endpoint, READING_PROMPT, transcript, [], { fetchImpl: options.fetchImpl, maxTokens: 900, quick: true }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('reading the message took too long')), left); }),
      ]);
      options.onUsage?.(turn, endpoint, Date.now() - started);
      const reading = parseReading(turn.text ?? '');
      if (reading) return reading;
    } catch (err) {
      console.warn('understand: skipped:', err instanceof Error ? err.message.slice(0, 200) : err);
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

/** What the model gets next to the user's own words. */
export function readingBlock(r: Reading): string {
  return '[ARO read this spoken message for you, to help. The user\'s own words win where they differ.\n' +
    `What they want: ${r.meaning}\nWhat they asked for:\n${r.requests.map((x, i) => `${i + 1}. ${x}`).join('\n')}\n` +
    'Do all of it, in a sensible order, and do not answer only one part.]';
}

/** What the user sees before the work starts. */
export function readingText(r: Reading): string {
  return `Here is what I understood: ${r.meaning}\n\n${r.requests.map((x, i) => `${i + 1}. ${x}`).join('\n')}`;
}
