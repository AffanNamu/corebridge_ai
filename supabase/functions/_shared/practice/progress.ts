// What got better from one practice to the next. Counted by code from the feedback of both conversations, never guessed:
// the levels ARO gave, the answers it called strong, and questions that came back.

import type { Answer, Feedback, Session } from './session.ts';

/** A practice conversation as the list has it: without the preparation and with only the start of the feedback. */
export interface PracticeCard extends Pick<Session, 'id' | 'title' | 'status' | 'setup' | 'parent_id' | 'project_id' | 'chat_id' | 'seconds' | 'answers' | 'created_at' | 'last_activity'> {
  summary: string | null;
  hard: number;
}

export interface Progress {
  /** The practices of the same conversation, the oldest first and this one last. */
  practices: { id: string; at: string; difficulty: string; strong: number; answers: number }[];
  /** Compared with the practice before this one. */
  better: string[];
  worse: string[];
  still: string[];
  /** Questions that were hard then and came back now. */
  questions: { question: string; before: Answer['rating']; now: Answer['rating'] }[];
}

const SHOWN = 5;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The practices before this one that were about the same conversation: repeated from each other, or with the same name. */
export function earlierOf(s: Pick<Session, 'id' | 'title' | 'setup' | 'parent_id' | 'created_at'>, all: PracticeCard[]): PracticeCard[] {
  const byId = new Map(all.map((c) => [c.id, c]));
  const line = new Set<string>();
  for (let at = s.parent_id; at && byId.has(at) && !line.has(at); at = byId.get(at)!.parent_id) line.add(at);
  return all.filter((c) => c.id !== s.id && c.status === 'finished' && c.summary && c.setup.scenario === s.setup.scenario && Date.parse(c.created_at) < Date.parse(s.created_at) && (line.has(c.id) || same(c.title, s.title)))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).slice(-(SHOWN - 1));
}

const EMPTY = new Set('what that this with from have your about when where which would could should there were does tell they them then than more some into'.split(' '));
const words = (t: string) => new Set((t.toLowerCase().match(/[\p{L}\p{N}\p{M}]{4,}/gu) ?? []).filter((w) => !EMPTY.has(w)));
/** The question itself, without the partner's reaction before it ("Three years is a good start. What was ...?"). */
const asked = (t: string) => t.match(/[^.!?？。؟।\n]*[?？؟]/gu)?.join(' ') ?? t;
/** The partner asks in new words each time; only a question that is clearly the same counts. */
export function sameQuestion(a: string, b: string): boolean {
  const x = words(asked(a)), y = words(asked(b)), both = [...x].filter((w) => y.has(w)).length;
  if (Math.min(x.size, y.size) < 2) return same(asked(a), asked(b));
  return both / Math.min(x.size, y.size) >= 0.75 && both / Math.max(x.size, y.size) >= 0.4;
}

const LEVELS = ['needs work', 'fair', 'strong'];
const HARD = ['weak', 'unanswered'];
type Judged = Pick<Session, 'id' | 'setup' | 'created_at'> & { feedback: Feedback | null };

/** Null when there is nothing to compare with. [earlier] is the oldest first. */
export function progressOf(s: Judged, earlier: Judged[]): Progress | null {
  const told = earlier.filter((e) => e.feedback && !e.feedback.short), now = s.feedback, before = told.at(-1)?.feedback;
  if (!now || now.short || !before) return null;
  const p: Progress = { practices: [], better: [], worse: [], still: [], questions: [] };
  for (const e of [...told, s]) {
    const judged = e.feedback!.answers;
    p.practices.push({ id: e.id, at: e.created_at, difficulty: e.setup.difficulty, strong: judged.filter((a) => a.rating === 'good').length, answers: judged.length });
  }
  for (const x of now.scores) {
    const old = before.scores.find((y) => y.name === x.name);
    if (!old) continue;
    const step = LEVELS.indexOf(x.level) - LEVELS.indexOf(old.level);
    if (step > 0) p.better.push(x.name);
    else if (step < 0) p.worse.push(x.name);
    else if (x.level === 'needs work') p.still.push(x.name);
  }
  for (const old of before.answers.filter((a) => HARD.includes(a.rating))) {
    const again = now.answers.find((a) => sameQuestion(a.question, old.question));
    if (again) p.questions.push({ question: again.question, before: old.rating, now: again.rating });
  }
  return p;
}
