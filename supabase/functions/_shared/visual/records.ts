// What ARO remembers about a visual project (docs/VISUAL_INTELLIGENCE.md): structured records, never a pile of old chat.
// Where the work stands, the summary, and the words for "let's continue" are all worked out here, by code, from the
// records, so they can't say something that isn't in the memory.

import type { PictureAnalysis } from '../vision/analysis.ts';
import type { Box } from '../vision/pixels.ts';
import type { MarkKind } from './marks.ts';
import { shown, shownRange, type Verdict } from './measure.ts';
import type { Hazard } from './safety.ts';

export type RecordKind = 'spec' | 'observation' | 'measurement' | 'hypothesis' | 'test' | 'finding' | 'question' | 'decision';
export type RecordBasis = 'user' | 'instrument_photo' | 'document' | 'picture' | 'model';

export interface RecordBody {
  name?: string;
  value?: number;
  unit?: string;
  tolerance?: number;
  min?: number;
  max?: number;
  place?: string;
  instrument?: string;
  verdict?: Verdict;
  /** Which spec or test the verdict comes from. */
  against?: string;
  /** The tolerance used was ARO's, not from a document. */
  assumed?: boolean;
  /** The expected range isn't from the user or a document. */
  typical?: boolean;
  safety?: string[];
  result?: string;
  reason?: string;
}

export interface VisualRecord {
  id: string;
  ref: string;
  kind: RecordKind;
  text: string;
  basis: RecordBasis;
  status: string;
  body: RecordBody;
  evidence: string[];
  image_id: string | null;
  replaces: string | null;
  created_at: string;
  updated_at: string;
}

export interface VisualState {
  task?: string;
  last_done?: string;
  next?: string;
  next_ref?: string;
  waiting_for?: string;
  cause?: string;
  cause_ref?: string;
}

export interface VisualImage {
  id: string;
  n: number;
  asset_id: string;
  hash: string;
  width: number;
  height: number;
  taken: 'camera' | 'live' | 'upload';
  caption: string;
  report: PictureAnalysis | null;
  created_at: string;
}

export interface VisualAnnotation {
  id: string;
  image_id: string;
  n: number;
  kind: MarkKind;
  label: string;
  box: Box;
  confidence: 'sure' | 'likely' | 'guess';
  explanation: string;
  source: 'aro' | 'user';
  status: 'unverified' | 'confirmed' | 'rejected';
  record: string | null;
}

export interface VisualTurn {
  role: 'user' | 'aro';
  text: string;
  image_ids: string[];
  data: Record<string, unknown>;
  created_at: string;
}

export interface VisualProject {
  id: string;
  project_id: string;
  name: string;
  category: string;
  equipment: string;
  problem: string;
  hazard: Hazard;
  status: 'active' | 'solved' | 'archived';
  state: VisualState;
  summary: string;
  created_at: string;
  last_activity: string;
  photos: number;
  measurements: number;
  cover: string | null;
}

export interface VisualProjectFull extends VisualProject {
  images: VisualImage[];
  annotations: VisualAnnotation[];
  records: VisualRecord[];
  turns: VisualTurn[];
}

export const CATEGORIES = ['electronics', 'electrical', 'mechanical', 'laboratory', 'education', 'research', 'industrial', 'medical_equipment', 'general'] as const;
export type Category = typeof CATEGORIES[number];
export const CATEGORY_NAMES: Record<Category, string> = {
  electronics: 'Electronics', electrical: 'Electrical', mechanical: 'Mechanical', laboratory: 'Laboratory', education: 'School or course lab',
  research: 'Research', industrial: 'Industrial equipment', medical_equipment: 'Medical equipment', general: 'General',
};

export const BASIS_NAMES: Record<RecordBasis, string> = {
  user: 'you said', instrument_photo: 'read from an instrument in a photo', document: 'from a document', picture: 'seen in a photo',
  model: 'worked out by ARO, not confirmed',
};

const live = (r: VisualRecord) => r.status !== 'superseded';
export const current = (records: VisualRecord[], kind: RecordKind) => records.filter((r) => r.kind === kind && live(r));

/** The value of a spec or measurement in words: "TP1: 3.2 V (too low, expected 4.75 to 5.25 V)". */
export function valueText(r: VisualRecord): string {
  const b = r.body;
  if (typeof b.value !== 'number' || !b.unit) return r.text;
  const name = r.kind === 'measurement' ? b.place : b.name;
  const range = typeof b.min === 'number' && typeof b.max === 'number' ? shownRange(b.min, b.max, b.unit) : '';
  const said = r.kind === 'measurement' && b.verdict
    ? ` (${b.verdict === 'in_range' ? 'in range' : b.verdict === 'low' ? 'too low' : 'too high'}${b.result ? `, expected ${b.result}` : ''})`
    : typeof b.tolerance === 'number' ? ` ± ${b.tolerance}%` : range ? ` (${range})` : '';
  return `${name ? `${name}: ` : ''}${shown(b.value, b.unit)}${said}`;
}

const CAUSE_ORDER: Record<string, number> = { likely: 0, possible: 1, unlikely: 2 };

/** Where the work stands, from the records alone. */
export function stateOf(p: Pick<VisualProject, 'problem' | 'status'>, records: VisualRecord[]): VisualState {
  const byNewest = [...records].sort((a, b) => b.updated_at.localeCompare(a.updated_at) || Number(b.ref.slice(1)) - Number(a.ref.slice(1)));
  const next = byNewest.find((r) => r.kind === 'test' && r.status === 'next');
  const done = byNewest.find((r) => r.kind === 'test' && ['passed', 'failed', 'unclear'].includes(r.status));
  const cause = current(records, 'hypothesis').filter((r) => r.status !== 'rejected').sort((a, b) => (CAUSE_ORDER[a.status] ?? 9) - (CAUSE_ORDER[b.status] ?? 9))[0];
  const ask = byNewest.find((r) => r.kind === 'question' && r.status === 'open');
  if (p.status === 'solved') {
    const finding = byNewest.find((r) => r.kind === 'finding' && live(r));
    return { ...(p.problem ? { task: p.problem } : {}), ...(finding ? { last_done: finding.text } : {}) };
  }
  return {
    ...(p.problem ? { task: p.problem.slice(0, 300) } : {}),
    ...(done ? { last_done: `${done.text} (${done.status}${done.body.result ? `: ${done.body.result}` : ''})`.slice(0, 400) } : {}),
    ...(next ? { next: next.text.slice(0, 600), next_ref: next.ref } : {}),
    ...(ask ? { waiting_for: ask.text.slice(0, 400) } : next ? { waiting_for: next.body.unit ? `The reading${next.body.place ? ` at ${next.body.place}` : ''} in ${next.body.unit}` : 'What happened when you did the next step' } : {}),
    ...(cause ? { cause: cause.text.slice(0, 300), cause_ref: cause.ref } : {}),
  };
}

const STOP = new Set('the and for with that this from have what your about into them then than when where which will would could should does did done let lets continue please work working'.split(' '));
const words = (t: string) => new Set((t.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((w) => w.length > 2 ? !STOP.has(w) : /\d/.test(w)));

/** The newest ones, plus older ones that share words with the message: what the request needs, not everything. */
export function relevant(records: VisualRecord[], message: string, max: number): VisualRecord[] {
  if (records.length <= max) return records;
  const asked = words(message);
  const scored = records.map((r, i) => {
    let hits = 0;
    for (const w of words(`${r.ref} ${r.text} ${r.body.place ?? ''} ${r.body.name ?? ''}`)) if (asked.has(w)) hits++;
    return { r, i, score: hits * 10 + i / records.length };
  });
  const keep = new Set(scored.sort((a, b) => b.score - a.score).slice(0, max).map((s) => s.r));
  return records.filter((r) => keep.has(r));
}

const list = (title: string, items: string[]) => (items.length ? `${title}\n${items.map((i) => `- ${i}`).join('\n')}` : '');
const from = (r: VisualRecord) => BASIS_NAMES[r.basis].replace('you said', 'the user said');

/** The memory as the model reads it for this message. */
export function briefOf(p: VisualProjectFull, message = '', max = 9_000): string {
  const { records } = p;
  const line = (r: VisualRecord) => `${r.ref} ${valueText(r)}${r.kind === 'spec' || r.kind === 'observation' || r.kind === 'finding' ? ` [${from(r)}]` : ''}`;
  const history = records.filter((r) => r.kind === 'measurement' && r.status === 'superseded');
  const out = [
    `Project: ${p.name}${p.equipment ? ` | Equipment: ${p.equipment}` : ''} | Field: ${CATEGORY_NAMES[p.category as Category] ?? 'General'} | Status: ${p.status}`,
    p.problem ? `Problem: ${p.problem}` : '',
    list('Specifications:', relevant(current(records, 'spec'), message, 20).map(line)),
    list('Measured (by the user or an instrument):', relevant(current(records, 'measurement'), message, 15).map(line)),
    list('Earlier readings that newer ones replaced:', relevant(history, message, 5).map(line)),
    list('Seen so far:', relevant(current(records, 'observation'), message, 14).map(line)),
    list('Tests done:', relevant(current(records, 'test').filter((r) => !['next'].includes(r.status)), message, 12)
      .map((r) => `${r.ref} ${r.text}: ${r.status.toUpperCase()}${r.body.result ? ` (${r.body.result})` : ''}`)),
    list('Next step already given:', current(records, 'test').filter((r) => r.status === 'next')
      .map((r) => `${r.ref} ${r.text}${typeof r.body.min === 'number' && typeof r.body.max === 'number' && r.body.unit ? ` (expect ${shownRange(r.body.min, r.body.max, r.body.unit)})` : ''}`)),
    list('Possible causes:', current(records, 'hypothesis').filter((r) => r.status !== 'rejected').map((r) => `${r.ref} ${r.text}: ${r.status}`)),
    list('Causes already ruled out:', relevant(current(records, 'hypothesis').filter((r) => r.status === 'rejected'), message, 8).map((r) => `${r.ref} ${r.text}${r.body.reason ? ` (because ${r.body.reason})` : ''}`)),
    list('Findings:', current(records, 'finding').map((r) => `${line(r)}: ${r.status}`)),
    list('Decisions:', current(records, 'decision').map((r) => `${r.ref} ${r.text}`)),
    list('Open questions to the user:', current(records, 'question').filter((r) => r.status === 'open').map((r) => `${r.ref} ${r.text}`)),
    list('Photos:', p.images.slice(-8).map((i) => `Photo ${i.n}: ${i.caption || i.report?.summary?.slice(0, 200) || 'no description'}`)),
  ].filter(Boolean).join('\n');
  return out.length <= max ? out : `${out.slice(0, max)}\n[More is in the project's memory.]`;
}

/** The short summary kept with the project, for lists, the chat and reports. */
export function summaryOf(p: VisualProjectFull): string {
  const s = p.state;
  const m = current(p.records, 'measurement').slice(-4).map(valueText);
  const tests = current(p.records, 'test').filter((r) => ['passed', 'failed', 'unclear'].includes(r.status));
  const found = current(p.records, 'finding');
  return [
    p.problem ? `Problem: ${p.problem}` : '',
    m.length ? `Measured: ${m.join('; ')}` : '',
    tests.length ? `Tests done: ${tests.slice(-4).map((t) => `${t.text} (${t.status})`).join('; ')}` : '',
    found.length ? `Found: ${found.map((f) => `${f.text}${f.status === 'confirmed' ? '' : ' (not confirmed)'}`).join('; ')}` : '',
    s.cause && p.status !== 'solved' ? `Most likely cause so far: ${s.cause}` : '',
    s.next ? `Next: ${s.next}` : '',
  ].filter(Boolean).join('\n').slice(0, 3_000);
}

const CONTINUE = /^\s*(?:(?:hi|hello|hey|ok(?:ay)?|so|aro|please|now)[,!. ]+)*(?:let'?s |lets |can we |i want to |we )?(?:please )?(?:continue|resume|carry on|go on|keep going|pick up|back to|where (?:did|were|was) (?:we|i)|what(?:'s| is| was)? (?:the )?next|next step|what now)\b[^?!.\n]{0,80}[?!.\s]*$/i;
/** "Let's continue": answered from memory, exactly and without a model. */
export const asksToContinue = (text: string): boolean => text.length < 160 && CONTINUE.test(text);

/** Where we were, and what is next, in plain words. */
export function resumeText(p: VisualProjectFull): string {
  const s = p.state;
  const lastM = current(p.records, 'measurement').slice(-3).map(valueText);
  const what = p.equipment || p.name;
  if (p.status === 'solved') {
    return `**${what}** is marked as solved.${s.last_done ? ` What we found: ${s.last_done}` : ''} Tell me if the problem came back or if there is something new.`;
  }
  const next = p.records.find((r) => r.ref === s.next_ref);
  const lines = [
    `We are working on **${what}**.${p.problem ? ` The problem: ${p.problem}` : ''}`,
    lastM.length ? `Last readings: ${lastM.join('; ')}.` : '',
    s.last_done ? `Last thing done: ${s.last_done}.` : '',
    s.cause ? `Most likely cause so far: ${s.cause} (not confirmed yet).` : '',
    next ? `**Next:** ${next.text}${typeof next.body.min === 'number' && typeof next.body.max === 'number' && next.body.unit ? ` I expect ${shownRange(next.body.min, next.body.max, next.body.unit)}.` : ''}` : '',
    ...(next?.body.safety?.length ? [`Safety: ${next.body.safety.join(' ')}`] : []),
    s.waiting_for ? (next?.body.unit ? `Send me the reading in ${next.body.unit}, or a photo of the meter.` : p.records.some((r) => r.kind === 'question' && r.status === 'open') ? `I still need to know: ${s.waiting_for}` : 'Tell me what happened, or send a photo.') : '',
    !next && !s.waiting_for ? 'Send a photo or tell me what you want to do next.' : '',
  ];
  return lines.filter(Boolean).join('\n\n');
}
