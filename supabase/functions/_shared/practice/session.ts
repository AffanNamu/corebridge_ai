// A practice session: what is practised, what ARO knows about it, what was said, and the feedback.

import { type Difficulty, DIFFICULTIES, PARTNERS, type Scenario, scenarioOf, type Style, STYLES } from './scenarios.ts';
import type { Progress } from './progress.ts';

export type Mode = 'prepared' | 'spontaneous';

export interface Setup {
  scenario: string;
  mode: Mode;
  difficulty: Difficulty;
  style: Style;
  /** The language of the conversation, as the voices know it ("en", "fr", "ha"). */
  language: string;
  partner: string;
  /** Who the avatar is and who the user is, when they said it. */
  role?: string;
  you?: string;
  goal?: string;
  /** Answers to the scenario's own questions (job, company, ...). */
  details: Record<string, string>;
  minutes: number;
}

/** What ARO took from the preparation. The user sees it and can change it before the conversation starts. */
export interface Brief {
  background: string;
  facts: string[];
  /** What the user wants to say. The partner knows of them but never says them for the user. */
  points: string[];
  questions: string[];
  /** Weak points somebody might ask about. */
  challenges: string[];
  topics: string[];
  /** Practising again: these questions first, and what the last feedback advised. */
  focus: string[];
  last_time: string[];
  /** Names of the documents and chats it came from. */
  sources: string[];
}

export interface Turn {
  n: number;
  turn_id?: string;
  role: 'user' | 'partner';
  text: string;
  data: { cut?: boolean; kind?: string; speech_ms?: number; first_ms?: number; total_ms?: number; heard_ms?: number };
  created_at?: string;
}

export interface Answer { n: number; question: string; rating: 'good' | 'fair' | 'weak' | 'unanswered'; quote?: string; why: string; better?: string }
export interface Feedback {
  summary: string;
  answers: Answer[];
  scores: { name: string; level: 'strong' | 'fair' | 'needs work'; why: string }[];
  improve: string[];
  study: string[];
  next: string;
  /** Counted by code from what was said. */
  speaking: { answers: number; words: number; words_per_answer: number; words_per_minute?: number; asked_to_repeat: number };
  /** Too little was said for a judgement. */
  short?: boolean;
}

export interface Session {
  id: string;
  title: string;
  status: 'active' | 'finished';
  setup: Setup;
  brief: Brief;
  feedback: Feedback | null;
  keep_transcript: boolean;
  parent_id: string | null;
  project_id: string | null;
  chat_id: string | null;
  seconds: number;
  answers: number;
  created_at: string;
  last_activity: string;
  turns: Turn[];
  /** Compared with earlier practices of the same conversation; worked out when it is read. */
  progress?: Progress | null;
}

const one = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const many = (v: unknown, count: number, max: number): string[] => [...new Set((Array.isArray(v) ? v : []).map((x) => one(x, max)).filter(Boolean))].slice(0, count);

export const EMPTY_BRIEF: Brief = { background: '', facts: [], points: [], questions: [], challenges: [], topics: [], focus: [], last_time: [], sources: [] };

export function briefOf(raw: unknown): Brief {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    background: one(b.background, 2_000), facts: many(b.facts, 30, 300), points: many(b.points, 20, 300), questions: many(b.questions, 20, 300),
    challenges: many(b.challenges, 12, 300), topics: many(b.topics, 14, 120), focus: many(b.focus, 12, 400), last_time: many(b.last_time, 8, 300), sources: many(b.sources, 12, 160),
  };
}

/** The set-up as it is used, or why it can't be. */
export function setupOf(raw: unknown): Setup | string {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const scenario = scenarioOf(s.scenario);
  if (!scenario) return 'Choose what you want to practise.';
  const details: Record<string, string> = {};
  const given = (s.details && typeof s.details === 'object' ? s.details : {}) as Record<string, unknown>;
  for (const a of scenario.asks) { const v = one(given[a.key], 400); if (v) details[a.key] = v; }
  const pick = <K extends string>(v: unknown, from: Record<K, unknown>, other: K): K => (typeof v === 'string' && Object.hasOwn(from, v) ? v as K : other);
  const language = typeof s.language === 'string' && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(s.language) ? s.language : 'en';
  const minutes = Math.round(Number(s.minutes));
  return {
    scenario: scenario.id, mode: s.mode === 'spontaneous' ? 'spontaneous' : 'prepared',
    difficulty: pick(s.difficulty, DIFFICULTIES, 'intermediate'), style: pick(s.style, STYLES, 'professional'), language, partner: pick(s.partner, PARTNERS, Object.keys(PARTNERS)[0]),
    ...(one(s.role, 200) ? { role: one(s.role, 200) } : {}), ...(one(s.you, 200) ? { you: one(s.you, 200) } : {}), ...(one(s.goal, 400) ? { goal: one(s.goal, 400) } : {}),
    details, minutes: Number.isFinite(minutes) && minutes >= 3 && minutes <= 45 ? minutes : scenario.minutes,
  };
}

/** A name for the list: "Job interview: civil engineer". */
export function titleOf(setup: Setup, scenario: Scenario): string {
  const first = scenario.asks.map((a) => setup.details[a.key]).find(Boolean);
  return first ? `${scenario.id === 'custom' ? '' : `${scenario.name}: `}${first}`.slice(0, 120) : scenario.name;
}

const QUESTION = /[^.!?？。؟।\n]*[?？؟]/gu;
/** The questions the partner has asked, newest last. */
export function askedIn(turns: Pick<Turn, 'role' | 'text'>[]): string[] {
  return turns.filter((t) => t.role === 'partner').flatMap((t) => (t.text.match(QUESTION) ?? []).map((q) => q.trim())).filter((q) => q.length > 8);
}

const words = (s: string) => s.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’-]*/gu) ?? [];

export function speakingOf(turns: Turn[]): Feedback['speaking'] {
  const said = turns.filter((t) => t.role === 'user' && t.data.kind !== 'silence' && t.text);
  const count = said.reduce((n, t) => n + words(t.text).length, 0);
  // Only answers long enough for a speed to mean something.
  const timed = said.filter((t) => (t.data.speech_ms ?? 0) >= 4_000 && words(t.text).length >= 8);
  const ms = timed.reduce((n, t) => n + t.data.speech_ms!, 0);
  return {
    answers: said.length, words: count, words_per_answer: said.length ? Math.round(count / said.length) : 0,
    ...(ms >= 15_000 ? { words_per_minute: Math.round(timed.reduce((n, t) => n + words(t.text).length, 0) / (ms / 60_000)) } : {}),
    asked_to_repeat: turns.filter((t) => t.role === 'user' && t.data.kind === 'repeat').length,
  };
}
