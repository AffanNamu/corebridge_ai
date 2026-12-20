// ARO Discuss (docs/ARO_DISCUSS.md), same rules and Firestore layout as the app (lib/domain/entities/discussion.dart):
// the original text is version 1 and never changes; every edit the user accepts makes a new version "edited by you".

export type Approach = 'discuss' | 'challenge' | 'debate' | 'analyse' | 'develop' | 'interpret' | 'verify';

export const APPROACHES: { id: Approach; label: string; hint: string; starter: string }[] = [
  { id: 'discuss', label: 'Discuss', hint: 'Talk through its meaning and ideas', starter: "Let's discuss my text." },
  { id: 'challenge', label: 'Challenge', hint: 'Find weak points, gaps and mistakes', starter: 'Challenge my text: where is it weak or wrong?' },
  { id: 'debate', label: 'Debate', hint: 'ARO argues the other side', starter: 'Take the opposing side and debate my text with me.' },
  { id: 'analyse', label: 'Analyse', hint: 'Structure, reasoning, tone, implications', starter: 'Analyse my text.' },
  { id: 'develop', label: 'Develop', hint: 'Suggested edits you accept one by one', starter: 'Help me develop my text. Keep my voice.' },
  { id: 'interpret', label: 'Interpret', hint: 'How different readers might take it', starter: 'How might different people read my text?' },
  { id: 'verify', label: 'Verify', hint: 'Check the facts against sources', starter: 'Check the facts in my text.' },
];

export const approachInfo = (a: Approach) => APPROACHES.find((x) => x.id === a) ?? APPROACHES[0]!;
export const parseApproach = (v: unknown): Approach => (APPROACHES.some((a) => a.id === v) ? (v as Approach) : 'discuss');

export const MAX_DISCUSS_CHARS = 60_000;
export const MAX_VERSIONS = 8;
export const MAX_NOTES = 6;

export interface DiscussVersion { n: number; text: string; by: 'user' | 'user-approved'; at: number }

export interface Discussion {
  title: string;
  versions: DiscussVersion[];
  approach: Approach;
  /** The user's corrections of how ARO read the text. */
  readingNotes: string[];
  /** ARO has replied about this text at least once. */
  started: boolean;
  /** Verify was just chosen: the next reply checks the text's claims first. */
  checkPending: boolean;
  /** Suggested edits decided on: key → accepted | rejected. */
  decisions: Record<string, 'accepted' | 'rejected'>;
}

export interface Suggestion { original: string; suggested: string; why: string }

export function titleFrom(text: string): string {
  const line = text.split('\n').find((l) => l.trim())?.trim() ?? 'My text';
  return line.length <= 60 ? line : `${line.slice(0, 59).trim()}…`;
}

export function startDiscussion(text: string, approach: Approach = 'discuss', title?: string): Discussion {
  const body = text.replace(/\r\n/g, '\n').trim().slice(0, MAX_DISCUSS_CHARS);
  return {
    title: title?.trim() || titleFrom(body),
    versions: [{ n: 1, text: body, by: 'user', at: Date.now() }],
    approach,
    readingNotes: [],
    started: false,
    checkPending: approach === 'verify',
    decisions: {},
  };
}

export const current = (d: Discussion): DiscussVersion => d.versions[d.versions.length - 1]!;
export const currentText = (d: Discussion) => current(d).text;

export const withApproach = (d: Discussion, a: Approach): Discussion => ({ ...d, approach: a, checkPending: a === 'verify' });

export function withNote(d: Discussion, note: string): Discussion {
  const notes = [...d.readingNotes, note.trim()];
  return { ...d, readingNotes: notes.slice(-MAX_NOTES) };
}

function capped(list: DiscussVersion[]): DiscussVersion[] {
  return list.length > MAX_VERSIONS ? [list[0]!, ...list.slice(list.length - MAX_VERSIONS + 1)] : list;
}

export function accept(d: Discussion, s: Suggestion): Discussion {
  const text = currentText(d);
  const at = text.indexOf(s.original);
  const decisions = { ...d.decisions, [suggestionKey(s)]: 'accepted' as const };
  if (at < 0) return { ...d, decisions };
  const next = text.slice(0, at) + s.suggested + text.slice(at + s.original.length);
  return { ...d, decisions, versions: capped([...d.versions, { n: current(d).n + 1, text: next, by: 'user-approved', at: Date.now() }]) };
}

export const reject = (d: Discussion, s: Suggestion): Discussion => ({ ...d, decisions: { ...d.decisions, [suggestionKey(s)]: 'rejected' } });

/** Back to an earlier version: it becomes the newest one again (nothing is deleted). */
export function restore(d: Discussion, v: DiscussVersion): Discussion {
  if (v.n === current(d).n) return d;
  return { ...d, versions: capped([...d.versions, { n: current(d).n + 1, text: v.text, by: v.by, at: Date.now() }]) };
}

/** The `discussion` object ai-router expects. */
export function toRequest(d: Discussion): Record<string, unknown> {
  return {
    text: currentText(d),
    approach: d.approach,
    ...(d.readingNotes.length ? { readingNotes: d.readingNotes } : {}),
    title: d.title,
    version: current(d).n,
    ...(!d.started ? { firstTurn: true } : {}),
    ...(d.checkPending && d.approach === 'verify' ? { check: true } : {}),
  };
}

export function toMap(d: Discussion): Record<string, unknown> {
  return {
    title: d.title,
    versions: d.versions,
    approach: d.approach,
    readingNotes: d.readingNotes,
    started: d.started,
    ...(d.checkPending ? { checkPending: true } : {}),
    ...(Object.keys(d.decisions).length ? { decisions: d.decisions } : {}),
  };
}

export function fromMap(m: unknown): Discussion | null {
  if (!m || typeof m !== 'object') return null;
  const o = m as Record<string, any>;
  const versions: DiscussVersion[] = (Array.isArray(o.versions) ? o.versions : [])
    .filter((v: any) => v && typeof v.text === 'string')
    .map((v: any) => ({ n: typeof v.n === 'number' ? v.n : 1, text: v.text, by: v.by === 'user-approved' ? 'user-approved' : 'user', at: typeof v.at === 'number' ? v.at : 0 }));
  if (!versions.length) return null;
  const decisions: Discussion['decisions'] = {};
  for (const [k, v] of Object.entries(o.decisions ?? {})) if (v === 'accepted' || v === 'rejected') decisions[k] = v;
  return {
    title: typeof o.title === 'string' ? o.title : titleFrom(versions[0]!.text),
    versions,
    approach: parseApproach(o.approach),
    readingNotes: Array.isArray(o.readingNotes) ? o.readingNotes.filter((n: unknown) => typeof n === 'string') : [],
    started: o.started === true,
    checkPending: o.checkPending === true,
    decisions,
  };
}

/** FNV-1a over UTF-8, the same key the app uses, so decisions made on one show on the other. */
export function suggestionKey(s: Pick<Suggestion, 'original' | 'suggested'>): string {
  let h = 0x811c9dc5;
  for (const c of new TextEncoder().encode(`${s.original}\u0000${s.suggested}`)) {
    h ^= c;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

const BLOCK = /```aro-suggestions\s*\n([\s\S]*?)```/;

/** The edits in an answer. With [texts]: only those whose original is word for word in one of them. */
export function parseSuggestions(answer: string, texts?: string[]): Suggestion[] {
  const m = BLOCK.exec(answer);
  if (!m) return [];
  let raw: unknown;
  try { raw = JSON.parse(m[1]!); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Suggestion[] = [];
  for (const s of raw) {
    if (!s || typeof s.original !== 'string' || typeof s.suggested !== 'string') continue;
    const original = s.original.trim(), suggested = s.suggested.trim();
    if (!original || original === suggested || seen.has(original)) continue;
    seen.add(original);
    if (texts && !texts.some((t) => t.includes(original))) continue;
    out.push({ original, suggested, why: typeof s.why === 'string' ? s.why.trim() : '' });
    if (out.length >= 8) break;
  }
  return out;
}

/** The answer without its suggestions block, including one still streaming in (the cards show it instead). */
export function stripSuggestions(answer: string): string {
  return answer.replace(/```aro-suggestions\s*\n[\s\S]*?```/g, '').replace(/```aro-suggestions[\s\S]*$/, '').trimEnd();
}

/** (text, kind) pieces: 0 unchanged, -1 removed, 1 added. A changed phrase reads as a whole: removed, then new. */
export function wordDiff(a: string, b: string): [string, number][] {
  const tok = (s: string) => s.match(/\s+|[^\s]+/g) ?? [];
  const x = tok(a), y = tok(b);
  let start = 0;
  while (start < x.length && start < y.length && x[start]! === y[start]!) start++;
  let endX = x.length, endY = y.length;
  while (endX > start && endY > start && x[endX - 1]! === y[endY - 1]!) { endX--; endY--; }
  const ops: [string, number][] = [];
  const add = (t: string, k: number) => {
    const last = ops[ops.length - 1];
    if (last && last[1] === k) last[0] += t; else ops.push([t, k]);
  };
  for (let i = 0; i < start; i++) add(x[i]!, 0);
  const mx = x.slice(start, endX), my = y.slice(start, endY);
  if (mx.length * my.length > 400_000) {
    mx.forEach((t) => add(t, -1));
    my.forEach((t) => add(t, 1));
  } else {
    const n = mx.length, m = my.length;
    const lcs = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = mx[i]! === my[j]! ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (mx[i]! === my[j]!) { add(mx[i]!, 0); i++; j++; } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) add(mx[i++]!, -1); else add(my[j++]!, 1);
    }
    while (i < n) add(mx[i++]!, -1);
    while (j < m) add(my[j++]!, 1);
  }
  for (let i = endX; i < x.length; i++) add(x[i]!, 0);
  // Group changes separated only by spaces.
  const out: [string, number][] = [];
  for (let i = 0; i < ops.length;) {
    if (ops[i]![1] === 0) { out.push(ops[i++]!); continue; }
    let end = i;
    for (let j = i; j < ops.length && (ops[j]![1] !== 0 || !ops[j]![0].trim()); j++) if (ops[j]![1] !== 0) end = j;
    let removed = '', added = '';
    for (let k = i; k <= end; k++) {
      if (ops[k]![1] <= 0) removed += ops[k]![0];
      if (ops[k]![1] >= 0) added += ops[k]![0];
    }
    const r = removed.trim(), ad = added.trim();
    if (r) out.push([r, -1]);
    if (r && ad) out.push([' ', 0]);
    if (ad) out.push([ad, 1]);
    i = end + 1;
  }
  return out;
}
