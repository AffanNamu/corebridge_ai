// Feedback after a practice conversation. The model judges; code makes sure that every judgement belongs to something that
// was really said: the question comes from the transcript, and a quote has to be in the user's own answer.

import { LANGUAGE_FACTS } from '../languages.ts';
import { DIFFICULTIES, type Scenario } from './scenarios.ts';
import { type Answer, type Feedback, type Session, speakingOf, type Turn } from './session.ts';
import { languageName } from './partner.ts';

const ALWAYS = ['clear', 'answers the question', 'complete', 'well structured', 'to the point', 'handles follow-up questions'];

/** Each answer with the question it belongs to. Several pieces of speech after one question are one answer. */
export function exchanges(turns: Turn[]): { n: number; question: string; answer: string }[] {
  const out: { n: number; question: string; answer: string }[] = [];
  let question = '';
  let open = false;
  for (const t of turns) {
    if (t.role === 'partner') {
      if (open && question && /[?？؟]/.test(question) && !out.some((x) => x.question === question)) out.push({ n: out.length + 1, question, answer: '' });
      question = t.text;
      open = true;
    } else if (t.text && t.data.kind !== 'repeat') {
      out.push({ n: out.length + 1, question, answer: t.text });
      open = false;
    } else if (t.data.kind === 'repeat') {
      open = false; // the same question comes again
    }
  }
  return out;
}

export function feedbackPrompt(s: Session, scenario: Scenario): { system: string; user: string } {
  const criteria = [...ALWAYS, ...scenario.criteria];
  return {
    system: [
      `Someone has practised a conversation (${scenario.name}, ${DIFFICULTIES[s.setup.difficulty].name}) with an AI character. Help them do better in the real one. Judge only what they said, honestly and kindly, with concrete advice.`,
      `They were ${s.setup.you ?? scenario.user}; the other side was ${s.setup.role ?? scenario.partner}.${s.setup.goal ? ` They wanted to practise: ${s.setup.goal}` : ''}`,
      '',
      'Write these lines and nothing else:',
      'SUMMARY: 2 to 4 sentences on how it went',
      'ANSWER <number> <good|fair|weak>: "the 3 to 12 most telling words of this answer, copied exactly" | what was good or missing (always say it) | how to answer better   (one line for each numbered answer that had a real question; the last part only for fair and weak)',
      `SCORE <name>: <strong|fair|needs work> | why, in one sentence   (for each of: ${criteria.join('; ')})`,
      'IMPROVE: one thing to change next time (2 to 5 lines, the most important first)',
      'STUDY: a subject or fact to prepare (up to 5 lines, only if they lacked it)',
      'NEXT: what to practise in the next session, in one sentence',
      '',
      'Rules:',
      '- Write to them as "you", as a coach does. Never by name, and never "he", "she" or "the candidate".',
      '- The text comes from speech recognition. Ignore spelling, missing punctuation and words that were clearly misheard.',
      '- Never judge or mention accent, dialect, native language, looks, age, origin, feelings, nervousness, personality, honesty or intelligence.',
      s.setup.scenario === 'language' ? '- Grammar and words matter here: show how to say it correctly.' : '- Do not mark down grammar. Only the meaning counts.',
      '- Do not invent what they did not say, and do not promise a result.',
      '- Example sentences use only facts from the conversation and the preparation. Where a fact is missing, put its kind in brackets, for example "I have done [similar work]". Never write an example job, number, place or result as if it were theirs, also not in IMPROVE.',
      `- Write in ${languageName(s.setup.language)}, but keep the line words (SUMMARY, ANSWER, good, SCORE, ...) in English.`,
      ...(s.setup.language === 'pcm' ? [LANGUAGE_FACTS.pcm] : []),
    ].join('\n'),
    user: [
      s.brief.points.length ? `WHAT THEY HAD PREPARED TO SAY\n${s.brief.points.map((p) => `- ${p}`).join('\n')}` : '',
      s.brief.last_time.length ? `ADVICE FROM LAST TIME (say in the summary whether it got better)\n${s.brief.last_time.map((p) => `- ${p}`).join('\n')}` : '',
      `THE CONVERSATION\n${exchanges(s.turns).map((x) => `${x.n}. Question: ${x.question || '(the start)'}\n   Answer ${x.n}: ${x.answer || '(no answer)'}`).join('\n')}`,
    ].filter(Boolean).join('\n\n'),
  };
}

const plain = (t: string) => t.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
/** Models like to copy the whole answer; the beginning is enough to recognise it. */
const shorten = (q: string) => { const w = q.split(/\s+/); return w.length > 16 ? `${w.slice(0, 14).join(' ')} …` : q; };
const LINE = /^[\s*_#>-]*(SUMMARY|ANSWER|SCORE|IMPROVE|STUDY|NEXT)\b[*_]*([^:\n]{0,80}):[*_]*\s*(.+)$/i;

export function readFeedback(raw: string, s: Session, scenario: Scenario): Feedback {
  const said = exchanges(s.turns);
  const f: Feedback = { summary: '', answers: [], scores: [], improve: [], study: [], next: '', speaking: speakingOf(s.turns) };
  const judged = new Map<number, Answer>();
  const names = [...ALWAYS, ...scenario.criteria];
  let summary = false;
  for (const line of raw.replace(/<think>[\s\S]*?<\/think>/g, '').split('\n')) {
    const m = LINE.exec(line);
    if (!m) {
      if (summary && line.trim()) f.summary += ` ${line.trim()}`;
      continue;
    }
    const word = m[1].toUpperCase();
    const head = m[2].replace(/[*_<>[\]()]/g, ' ').trim();
    const text = m[3].replace(/\*+/g, '').trim();
    summary = word === 'SUMMARY';
    if (summary) f.summary = text;
    else if (word === 'IMPROVE') f.improve.push(text);
    else if (word === 'STUDY') { if (!/^(?:none|nothing|n\/a|-)\.?$/i.test(text)) f.study.push(text); }
    else if (word === 'NEXT') f.next = text;
    else if (word === 'SCORE') {
      const name = names.find((n) => n.toLowerCase() === head.toLowerCase());
      const [level, ...why] = text.split('|').map((p) => p.trim());
      const known = (['strong', 'fair', 'needs work'] as const).find((l) => level.toLowerCase().startsWith(l));
      if (name && known && !f.scores.some((x) => x.name === name)) f.scores.push({ name, level: known, why: why.join(' ').slice(0, 300) });
    } else {
      const n = Number(/\d+/.exec(head)?.[0]);
      const rating = (/\b(good|fair|weak)\b/i.exec(head)?.[1] ?? '').toLowerCase() as Answer['rating'];
      const x = said.find((e) => e.n === n);
      if (!x || !x.answer || !rating || judged.has(n)) continue;
      const parts = text.split('|').map((p) => p.trim());
      const quoted = /^["“”«'‘](.+?)["“”»'’]\s*$/.exec(parts[0])?.[1];
      const quote = quoted && quoted.length <= 240 && plain(quoted) && plain(x.answer).includes(plain(quoted)) ? quoted : undefined;
      const rest = quoted !== undefined || parts.length > 2 ? parts.slice(1) : parts;
      judged.set(n, { n, question: x.question, rating, ...(quote ? { quote: shorten(quote) } : {}), why: (rest[0] ?? '').slice(0, 500), ...(rest[1] && rating !== 'good' ? { better: rest[1].slice(0, 700) } : {}) });
    }
  }
  f.answers = said.flatMap((x): Answer[] => (x.answer ? [judged.get(x.n)].filter((a) => a !== undefined) : [{ n: x.n, question: x.question, rating: 'unanswered', why: '' }]));
  f.summary = f.summary.trim().slice(0, 1_500);
  f.improve = f.improve.slice(0, 6).map((t) => t.slice(0, 400));
  f.study = f.study.slice(0, 6).map((t) => t.slice(0, 300));
  f.next = f.next.slice(0, 400);
  return f;
}

/** Without the user's words, for people who don't keep the transcript. */
export const withoutWords = (f: Feedback): Feedback => ({ ...f, answers: f.answers.map(({ quote: _q, ...a }) => a) });

/** The questions to practise again. */
export const hardQuestions = (f: Feedback | null): string[] =>
  (f?.answers ?? []).filter((a) => a.rating === 'weak' || a.rating === 'unanswered').concat((f?.answers ?? []).filter((a) => a.rating === 'fair')).map((a) => a.question).filter(Boolean).slice(0, 8);

/** One answer says too little for a judgement. */
export const tooShort = (s: Session): boolean => exchanges(s.turns).filter((x) => x.answer).length < 2;
