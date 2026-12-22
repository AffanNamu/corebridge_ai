// ARO in every language (docs/LANGUAGES.md).
//
// ARO's tools are found by reading English wording ("make a logo", "search the web", "compact this chat"), and a
// model left alone may answer a French question in English. So a message that isn't English is handled like this:
//
//   looksForeign   is this message in another language? Instant and free: the script, or a very small model
//                  (message_language_model.ts) trained on openly licensed sentences in about 60 languages
//   readForeign    one short model call: which language, and the message in English. ARO's tools look at the English;
//                  the model that answers always gets the user's own words
//   LANGUAGE_RULE  every ARO agent answers in the user's language
//   localize       ARO's own fixed replies and plan texts, in the user's language; the English stays when the
//                  translation is late, or changes a number, a link or a name
//
// Everything falls back to how ARO works without it: no reading means the message goes on as it is.

import { type AgentMessage, type AssistantTurn, chatWithTools, parseArgs } from './llm/tool_chat.ts';
import type { Endpoint } from './llm/types.ts';
import { isPidgin, type LanguageCode, LANGUAGE_NAMES } from './languages.ts';
import { BIAS, SCALE, WEIGHTS } from './message_language_model.ts';

export const LANGUAGE_RULE =
  'Language: understand messages in any language, also mixed ones, pidgins, and languages typed in Latin letters. Answer in the ' +
  "language of the user's latest message, unless they ask for another one or the task needs another (a translation, a text for " +
  'someone else). When a message mixes languages, use the one most of it is written in. A message that is only "ok", a name, a link ' +
  "or code keeps the conversation's language. Keep code, commands, file names, links and product names as they are. Never make " +
  'up words: where you are not sure, use a simpler word you know, or the English term. Do not comment on the language.';

// ------------------------------------------------------------------------------------------------------ is it English?

let weights: Int8Array | null = null;
function model(): Int8Array {
  if (!weights) {
    const bin = atob(WEIGHTS);
    weights = new Int8Array(bin.length);
    for (let i = 0; i < bin.length; i++) weights[i] = (bin.charCodeAt(i) << 24) >> 24;
  }
  return weights;
}

const WORD = /\p{L}+(?:['’]\p{L}+)*/gu;

/** How the training script counts pieces of words; the two must stay the same (training/language_id/train.py). */
function hash(s: string, size: number): number {
  let x = 2166136261;
  for (const c of s) x = Math.imul(x ^ c.codePointAt(0)!, 16777619) >>> 0;
  return x % size;
}

/** Above 0: English; below 0: another language. For text in Latin letters. */
export function englishScore(text: string): number {
  const w = model();
  let sum = 0;
  let n = 0;
  const add = (s: string) => {
    sum += w[hash(s, w.length)];
    n++;
  };
  for (const word of (text.toLowerCase().replaceAll('’', "'").match(WORD) ?? []).slice(0, 60)) {
    add(`w${word}`);
    const c = [...`^${word}$`];
    for (const len of [2, 3, 4]) for (let i = 0; i + len <= c.length; i++) add(c.slice(i, i + len).join(''));
  }
  return n ? (sum / n) * SCALE + BIAS : 0;
}

/** The user's own words: without code, attached files, links and file names (English in every language) and quotes. */
function ownWords(text: string): string {
  const said = text.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ').replace(/\bhttps?:\/\/\S+/gi, ' ')
    .replace(/\S+@\S+\.\S+/g, ' ').replace(/(?:[\w.-]*\/)+[\w.-]*|\b[\w-]+\.[a-z]{1,5}\b/gi, ' ').trim();
  // 'translate "où est la gare"' is an English request; a message that is all one quote is judged by the quote.
  const unquoted = said.replace(/["“«„「][^"”»“」\n]{1,400}["”»“」]/g, ' ').trim();
  return (unquoted.match(/\p{L}/gu)?.length ?? 0) >= 5 ? unquoted : said;
}

/** True for a message that is not in English, so that it is read into English for ARO's tools. */
export function looksForeign(text: string): boolean {
  // The request is at the start or the end; a long paste in between says nothing about it.
  const own = ownWords(text);
  const t = own.length > 1_600 ? `${own.slice(0, 800)} ${own.slice(-800)}` : own;
  const letters = t.match(/\p{L}/gu)?.length ?? 0;
  if (letters < 2) return false;
  const latin = t.match(/\p{Script=Latin}/gu)?.length ?? 0;
  // A name or a quoted word in another script inside an English message is not a foreign message.
  if (letters - latin > letters * 0.4) return true;
  if (letters < 5) return false;
  const words = t.replaceAll('-', '').match(WORD) ?? [];
  // One word starts none of ARO's tools, and two say little about the language: only a clear case counts.
  if (words.length < 2) return false;
  // Letters English doesn't have ("crée", "ñ", "ọ") count against it: the short pieces of such words are rare in training.
  const marked = words.filter((w) => /[^\x00-\x7f’]/.test(w)).length / Math.max(1, words.length);
  return englishScore(t) - Math.min(3, marked * 12) < (words.length === 2 ? -6 : 0);
}

// ------------------------------------------------------------------------------------------------------ reading it

export interface ForeignReading {
  /** The language's English name ("French", "Hausa"). */
  language: string;
  /** What the user said, in English. For a `weak` language: the user's own words, unread. */
  english: string;
  /** ARO's own small model can't read this language: nothing may be started or claimed from a guess. */
  weak?: boolean;
}

/**
 * Languages ARO 1.5 can't read or write well enough. In the live test of 22 December 2026 it copied Swahili and Hausa back
 * untranslated and made up a meaning for a Yoruba message; the other African languages have less training data still.
 */
const WEAK = /\b(hausa|yoruba|igbo|ibo|fula|fulani|fulfulde|fulah|pulaar|pular|peul|(ki)?swahili|amharic|tigrinya|(isi)?zulu|(isi)?xhosa|(chi)?shona|somali|oromo|(kinya)?rwanda|kinyarwanda|(ki)?rundi|lingala|(lu)?ganda|ewe|twi|akan|wolof|(se)?sotho|(se)?tswana|bambara|chichewa|nyanja|malagasy|kikuyu|luo|bemba|tsonga|venda|kanuri|tiv|edo|ibibio|efik)\b/i;
/** Read and answered correctly in that test: a copied-back text is a slip there, not a language ARO can't read. */
const STRONG = /^(french|spanish|german|portuguese|arabic|hindi|chinese|mandarin)\b/i;

const HEAD = 1_500;
const TAIL = 700;

const PROMPT = [
  'You read a message for an assistant called ARO and put it into plain English, so that its tools understand it.',
  'Translate what the user says and asks completely and faithfully: every request, number, name and condition. Say it the way an ' +
  'English speaker would ask for it ("make a logo for…", "search the web for…", "remove the background"). Never answer the ' +
  'message, never add anything, and never soften or leave out a part of it.',
  'Keep names, links, file names and code as they are. Keep text that must appear word for word (in quotes, on a poster, in a song) in its own language, in quotes.',
  'If the message holds long pasted material, translate only what the user asks about it and describe the material in a few words.',
  'Reply with only this JSON: {"language": "the English name of the language it is mostly written in", "english": "the message in English"}',
].join('\n');

/** The JSON in the model's reply, checked; null when it is missing, empty or says the message was English. */
export function parseForeign(raw: string, text: string): ForeignReading | null {
  const from = raw.indexOf('{');
  const to = raw.lastIndexOf('}');
  if (from < 0 || to <= from) return null;
  const data = parseArgs(raw.slice(from, to + 1));
  const english = typeof data.english === 'string' ? data.english.trim().slice(0, 4_000) : '';
  const language = typeof data.language === 'string' ? data.language.replace(/[^\p{L}\s()'-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40) : '';
  if (!english || !language || /^english\b/i.test(language)) return null;
  // Copied back untranslated, or ran on far past the message: no help.
  if (looksForeign(english) || english.length > Math.max(400, text.length * 5)) return null;
  return { language, english };
}

export interface LanguageCallOptions {
  /** The server says its model writes every language well (ARO_SENTENCE_TRANSLATION_LIMITED is empty). */
  allLanguages?: boolean;
  /** The language, when the script already says it (Adlam is Fulfulde). */
  known?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  onUsage?: (turn: AssistantTurn, endpoint: Endpoint, ms: number) => void;
}

/** One short call with a time limit; the next endpoint is tried when the first fails early. Null when none answered. */
async function ask<T>(endpoints: Endpoint[], system: string, content: string, maxTokens: number, options: LanguageCallOptions, parse: (raw: string, endpoint: Endpoint) => T | null): Promise<T | null> {
  const deadline = Date.now() + (options.timeoutMs ?? 12_000);
  const transcript: AgentMessage[] = [{ role: 'user', text: content }];
  for (const endpoint of endpoints.filter((e) => e.kind === 'openai' || e.kind === 'anthropic').slice(0, 2)) {
    const left = deadline - Date.now();
    if (left < 1_000) return null;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const turn = await Promise.race([
        chatWithTools(endpoint, system, transcript, [], { fetchImpl: options.fetchImpl, maxTokens, quick: true }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('it took too long')), left); }),
      ]);
      options.onUsage?.(turn, endpoint, Date.now() - started);
      const out = parse(turn.text ?? '', endpoint);
      if (out) return out;
    } catch (err) {
      console.warn('message_language: skipped:', err instanceof Error ? err.message.slice(0, 200) : err);
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

/** Reads a message in another language; null when it is English or no model answered in time. */
export async function readForeign(endpoints: Endpoint[], text: string, options: LanguageCallOptions = {}): Promise<ForeignReading | null> {
  const known = options.known;
  if (!known && !looksForeign(text)) return null;
  // No need to ask ARO's small model to read a language it can't.
  if (known && WEAK.test(known) && endpoints[0]?.servedBy === 'aro' && !options.allLanguages) return { language: known, english: text, weak: true };
  const t = text.trim();
  const shown = t.length > HEAD + TAIL + 200 ? `${t.slice(0, HEAD)}\n[… ${t.length - HEAD - TAIL} more characters of pasted material …]\n${t.slice(-TAIL)}` : t;
  return await ask(endpoints, PROMPT, `${known ? `The message is in ${known}.\n\n` : ''}The message:\n${shown}`, 900, options, (raw, endpoint) => {
    const read = parseForeign(raw, shown);
    const reading = read && known ? { ...read, language: known } : read;
    if (endpoint.servedBy !== 'aro' || options.allLanguages) return reading;
    // Pidgin copied back as it is: close enough to English for ARO's tools, and a language ARO writes.
    if (!reading && isPidgin(text)) return { language: LANGUAGE_NAMES.pcm, english: text };
    const said = raw.match(/"language"\s*:\s*"([^"]{2,40})"/)?.[1]?.trim() ?? '';
    const weak = WEAK.test(said) || (!reading && !!said && !STRONG.test(said) && !/^english\b/i.test(said));
    return weak ? { language: said, english: text, weak: true } : reading;
  });
}

/** ARO's code for a language it has verified facts about ("Hausa" → ha), from the reading. */
export function codeOf(language: string): LanguageCode | null {
  const l = language.toLowerCase();
  if (/\b(fula|fulani|fulfulde|pulaar|pular|peul)\b/.test(l)) return 'ff';
  return (Object.keys(LANGUAGE_NAMES) as LanguageCode[]).find((c) => l === LANGUAGE_NAMES[c].toLowerCase()) ?? (l.includes('pidgin') ? 'pcm' : null);
}

/** Told to the model that answers. */
export function answerIn(r: ForeignReading): string {
  if (r.weak) {
    return "The user's latest message is in a language you don't know well enough. Reply in short, simple English, and never write in that " +
      'language beyond words from the verified facts, if you were given any. Do not guess: answer only what you are sure they ask, and otherwise ' +
      'say that you did not understand and ask them to write it in English, French, Arabic or another language you know well.';
  }
  return `The user's latest message is in ${r.language}. Answer in ${r.language}, unless they asked for another language.`;
}

/** Under an answer to a language ARO's small model doesn't know well. */
export const WEAK_NOTE = "\n\n_ARO's own model doesn't know this language well yet, so this answer is in English and may miss what you meant. " +
  'For a better answer, write in English, French or Arabic, or pick a larger model with your own key._';

/** For the agents: the English next to the user's own words, in the message itself. */
export function foreignBlock(r: ForeignReading): string {
  if (r.weak) {
    return "[This message is in a language you don't know well enough. Do not guess and do not change anything on a guess: say in simple English " +
      'what you are sure of, and ask the user to write the request in English, French, Arabic or another language you know well.]';
  }
  return `[ARO read this ${r.language} message in English, to help. The user's own words win where they differ. Talk to the user in ` +
    `${r.language}, unless they ask for another language; code, commits and file names stay in the project's language.\n${r.english}]`;
}

// ------------------------------------------------------------------------------------------------------ plans and replies

interface PlanTexts {
  title: string;
  summary: string;
  notes: string[];
  intro: string;
  jobs: { title: string; input: Record<string, unknown> }[];
  autoStart?: boolean;
}

const short = (s: string) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > 90 ? `${t.slice(0, 89)}…` : t;
};

const REQUEST_KEYS = new Set(['brief', 'question', 'idea', 'goal', 'prompt']);

/** A plan made from the English reading, with the user's own words put back: in its title, and as each job's request. */
export function inOwnWords<P extends PlanTexts>(plan: P, original: string, r: ForeignReading): P {
  const english = r.english.trim();
  const words = `${original.trim().slice(0, 6_000)}\n\n[In English: ${english}]`;
  // A picture has no reader: a note about languages could end up drawn in it.
  const request = `${words}\n[The user writes in ${r.language}. Write everything they will read in ${r.language}, unless they asked for another language.]`;
  // The request alone (cut to a length), or the request with the attached files after it.
  const asOwn = (v: string, own: string) => (english.startsWith(v) ? own : v.startsWith(english) ? own + v.slice(english.length) : v);
  const swap = (input: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(input).map(([k, v]) =>
      [k, typeof v === 'string' && REQUEST_KEYS.has(k) && v.trim() ? asOwn(v.trim(), k === 'prompt' ? words : request) : v]));
  return { ...plan, title: plan.title.replace(short(english), () => short(original)), jobs: plan.jobs.map((j) => ({ ...j, input: swap(j.input) })) };
}

const DIGITS: [number, number][] = [[0x660, 10], [0x6f0, 10], [0x966, 10], [0x9e6, 10], [0xae6, 10], [0xbe6, 10], [0xc66, 10], [0xe50, 10], [0x1040, 10], [0x17e0, 10]];
/** Every number in a text, sorted; digits of other scripts count as ours. */
function numbers(text: string): string {
  const plain = [...text].map((c) => {
    const p = c.codePointAt(0)!;
    const base = DIGITS.find(([from, n]) => p >= from && p < from + n);
    return base ? String(p - base[0]) : c;
  }).join('');
  return (plain.match(/\d+/g) ?? []).sort().join(' ');
}
const FIXED = /\bhttps?:\/\/[^\s)]+|\b[\w-]+\.(?:pdf|docx?|pptx?|xlsx?|glb|mp4|png|jpe?g|webp|csv|txt)\b|\bARO\b/g;

/** A translation that kept every number, link, file name and "ARO". */
export function faithful(from: string, to: string): boolean {
  if (!to.trim() || to.length > from.length * 4 + 80) return false;
  if (numbers(from) !== numbers(to)) return false;
  return [...new Set(from.match(FIXED) ?? [])].every((x) => to.includes(x));
}

const TRANSLATE = (language: string) =>
  `Translate these texts of an app called ARO into ${language}, for its user. Simple, friendly, exact: keep the meaning, and every number, ` +
  'price, condition and "not". Keep "ARO", product and model names, links, file names and quoted names as they are. ' +
  'Reply with only a JSON object with the same keys and the translated texts.';

/** ARO's own texts in the user's language, in the same order; a text stays English when its translation isn't sure. */
export async function localize(endpoints: Endpoint[], texts: string[], language: string, options: LanguageCallOptions = {}): Promise<string[]> {
  const wanted = Object.fromEntries(texts.map((t, i) => [`t${i + 1}`, t] as const).filter(([, t]) => t.trim()));
  if (!Object.keys(wanted).length) return texts;
  const max = Math.min(3_000, 200 + texts.join('').length);
  const got = await ask(endpoints, TRANSLATE(language), JSON.stringify(wanted), max, { ...options, timeoutMs: options.timeoutMs ?? 10_000 }, (raw) => {
    const from = raw.indexOf('{');
    const to = raw.lastIndexOf('}');
    const data = from >= 0 && to > from ? parseArgs(raw.slice(from, to + 1)) : {};
    return Object.keys(data).length ? data : null;
  });
  if (!got) return texts;
  return texts.map((t, i) => {
    const v = got[`t${i + 1}`];
    return typeof v === 'string' && faithful(t, v) ? v.trim() : t;
  });
}

/** A plan's texts in the user's language: all of them when the user has to approve it, only the reply when it starts at once. */
export async function localizePlan<P extends PlanTexts>(endpoints: Endpoint[], plan: P, language: string, options: LanguageCallOptions = {}): Promise<P> {
  const [talk, card] = await Promise.all([
    localize(endpoints, [plan.intro, ...plan.jobs.map((j) => j.title)], language, options),
    plan.autoStart ? null : localize(endpoints, [plan.summary, ...plan.notes], language, options),
  ]);
  return {
    ...plan,
    intro: talk[0]!,
    jobs: plan.jobs.map((j, i) => ({ ...j, title: talk[i + 1]! })),
    ...(card ? { summary: card[0]!, notes: card.slice(1) } : {}),
  };
}
