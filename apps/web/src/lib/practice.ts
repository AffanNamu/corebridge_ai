'use client';

import { ApiError, callFn, functionsUrl, idToken, TermsRequiredError } from './api';

// Practising a real conversation by voice (supabase/functions/aro-practice, docs/LIVE_CONVERSATIONS.md).

export interface Scenario { id: string; name: string; about: string; asks: { key: string; label: string; hint: string }[]; minutes: number; partner: string; user: string }
export interface Choice { id: string; name: string }
export interface Options { scenarios: Scenario[]; difficulties: Choice[]; styles: Choice[] }
export interface Setup {
  scenario: string; mode: 'prepared' | 'spontaneous'; difficulty: string; style: string; language: string; partner: string; role?: string; you?: string; goal?: string;
  details: Record<string, string>; minutes: number;
}
export interface Brief {
  background: string; facts: string[]; points: string[]; questions: string[]; challenges: string[]; topics: string[]; focus: string[]; last_time: string[]; sources: string[];
}
export interface Turn { n: number; role: 'user' | 'partner'; text: string; data: { cut?: boolean; kind?: string } }
export interface Answer { n: number; question: string; rating: 'good' | 'fair' | 'weak' | 'unanswered'; quote?: string; why: string; better?: string }
export interface Feedback {
  summary: string; answers: Answer[]; scores: { name: string; level: 'strong' | 'fair' | 'needs work'; why: string }[]; improve: string[]; study: string[]; next: string; short?: boolean;
  speaking: { answers: number; words: number; words_per_answer: number; words_per_minute?: number; asked_to_repeat: number };
}
export interface Session {
  id: string; title: string; status: 'active' | 'finished'; setup: Setup; brief: Brief; feedback: Feedback | null; keep_transcript: boolean; parent_id: string | null; chat_id: string | null;
  seconds: number; answers: number; created_at: string; last_activity: string; turns: Turn[]; progress?: Progress | null;
}
/** Compared with the practice of the same conversation before this one; counted on the server. */
export interface Progress {
  practices: { id: string; at: string; difficulty: string; strong: number; answers: number }[]; better: string[]; worse: string[]; still: string[];
  questions: { question: string; before: Answer['rating']; now: Answer['rating'] }[];
}
export interface SessionCard { id: string; title: string; status: 'active' | 'finished'; setup: Setup; summary: string | null; hard: number; seconds: number; answers: number; last_activity: string }

/** The people on the screen; made by AI (scripts/avatars). */
export const PARTNERS: { id: string; name: string; voice: 'female' | 'male'; look: string }[] = [
  { id: 'lena', name: 'Lena', voice: 'female', look: 'Dark suit, blue tie' },
  { id: 'daniel', name: 'Daniel', voice: 'male', look: 'Grey cardigan, short beard' },
  { id: 'grace', name: 'Grace', voice: 'female', look: 'Grey suit, long grey hair' },
  { id: 'victor', name: 'Victor', voice: 'male', look: 'Dark cardigan, moustache' },
  { id: 'clara', name: 'Clara', voice: 'female', look: 'Grey cardigan, dark hair' },
  { id: 'ruth', name: 'Ruth', voice: 'female', look: 'Grey suit, glasses' },
  { id: 'auwal', name: 'Auwal', voice: 'male', look: 'Grey suit, blue tie, short beard' },
];
export const partnerOf = (id: string) => PARTNERS.find((p) => p.id === id) ?? PARTNERS[0]!;

export const LANGUAGES: [string, string][] = [
  ['en', 'English'], ['ar', 'العربية'], ['de', 'Deutsch'], ['es', 'Español'], ['fr', 'Français'], ['ff', 'Fulfulde'], ['ha', 'Hausa'], ['hi', 'हिन्दी'], ['ig', 'Igbo'], ['id', 'Indonesia'],
  ['it', 'Italiano'], ['ja', '日本語'], ['ko', '한국어'], ['nl', 'Nederlands'], ['pcm', 'Naijá (Pidgin)'], ['pt', 'Português'], ['ru', 'Русский'], ['sw', 'Kiswahili'], ['tr', 'Türkçe'], ['yo', 'Yorùbá'], ['zh', '中文'],
];

export const practice = <T = { session: Session }>(action: string, payload: Record<string, unknown> = {}) => callFn<T>('aro-practice', action, payload);

export type TurnKind = 'start' | 'answer' | 'silence' | 'repeat' | 'resume' | 'close';
export type TurnEvent = { type: 'say'; text: string } | { type: 'done'; text: string; ended: boolean };
export interface TurnAsk { id: string; turnId: string; kind: TurnKind; text?: string; cut?: string; speechMs?: number; heardMs?: number; seconds: number }

/** One thing the user said, answered in pieces. The same turnId sent again brings the same answer. */
export async function* askPartner(p: TurnAsk): AsyncGenerator<TurnEvent> {
  const res = await fetch(`${functionsUrl()}/aro-practice`, {
    method: 'POST', headers: { Authorization: `Bearer ${await idToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      action: 'turn', id: p.id, turn_id: p.turnId, kind: p.kind, text: p.text ?? '', seconds: p.seconds,
      ...(p.cut ? { cut: p.cut } : {}), ...(p.speechMs ? { speech_ms: p.speechMs } : {}), ...(p.heardMs ? { heard_ms: p.heardMs } : {}),
    }),
  });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    if (body.code === 'terms_required') throw new TermsRequiredError(body);
    throw new ApiError(res.status, body.error ?? `The conversation could not go on (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', done = false;
  for (;;) {
    const got = await reader.read();
    if (got.done) break;
    buffer += decoder.decode(got.value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data: {')) continue;
      const event = JSON.parse(line.slice(6)) as TurnEvent | { type: 'error'; message: string };
      if (event.type === 'error') throw new Error(event.message);
      if (event.type === 'done') done = true;
      yield event;
    }
  }
  if (!done) throw new Error('The connection broke.');
}

const KEY = 'aro-practice-from-chat';
export interface FromChat { chatId?: string; scenario?: string; messages: { role: 'user' | 'aro'; text: string }[] }
/** Keeps a chat as the preparation for the page that opens next. */
export function setPreparation(p: FromChat): void { try { sessionStorage.setItem(KEY, JSON.stringify(p)); } catch { /* too long for this browser: the page opens without it */ } }
export function takePreparation(): FromChat | null {
  try {
    const p = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as FromChat | null;
    sessionStorage.removeItem(KEY);
    return p && Array.isArray(p.messages) ? p : null;
  } catch { return null; }
}

const AGAIN = 'aro-practice-again';
export interface OpenAgain { id: string; again?: 'difficult'; chatId?: string }
/** Which practice the page that opens next repeats at once. Not in the address, so a reload or a link never starts one. */
export function setAgain(p: OpenAgain): void { try { sessionStorage.setItem(AGAIN, JSON.stringify(p)); } catch { /* the feedback opens, with its own buttons */ } }
export function takeAgain(id: string): OpenAgain | null {
  try {
    const p = JSON.parse(sessionStorage.getItem(AGAIN) ?? 'null') as OpenAgain | null;
    sessionStorage.removeItem(AGAIN);
    return p?.id === id ? p : null;
  } catch { return null; }
}

export const minutesOf = (seconds: number) => (seconds < 60 ? 'under a minute' : `${Math.round(seconds / 60)} min`);
