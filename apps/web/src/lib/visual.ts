'use client';

import { answerIn } from './speech';
import { ApiError, callFn, functionsUrl, idToken, TermsRequiredError } from './api';
import type { ImageAttachment } from './attachments';

// ARO Vision's projects (supabase/functions/aro-visual, docs/VISUAL_INTELLIGENCE.md), as the apps see them.

/** Left, top, right, bottom in thousandths of the photo, so a mark stays right at any size. */
export type Box = [number, number, number, number];

export interface VisualBody {
  name?: string; value?: number; unit?: string; tolerance?: number; min?: number; max?: number; place?: string; instrument?: string;
  verdict?: 'in_range' | 'low' | 'high' | null; result?: string | null; typical?: boolean; assumed?: boolean | null; safety?: string[]; reason?: string;
}
export type VisualKind = 'spec' | 'observation' | 'measurement' | 'hypothesis' | 'test' | 'finding' | 'question' | 'decision';
export interface VisualRecord {
  id: string; ref: string; kind: VisualKind; text: string; basis: 'user' | 'instrument_photo' | 'document' | 'picture' | 'model'; status: string;
  body: VisualBody; evidence: string[]; image_id: string | null; replaces: string | null; created_at: string;
}
export interface VisualMark {
  id: string; image_id: string; n: number; kind: 'box' | 'arrow' | 'point' | 'highlight'; label: string; box: Box; confidence: 'sure' | 'likely' | 'guess';
  explanation: string; source: 'aro' | 'user'; status: 'unverified' | 'confirmed' | 'rejected'; record: string | null;
}
export interface VisualPhoto {
  id: string; n: number; asset_id: string; width: number; height: number; taken: string; caption: string; created_at: string; url?: string;
  report: { kind: string; summary: string; text: string[]; unsure: string[] } | null;
}
export interface VisualTurn {
  role: 'user' | 'aro'; text: string; image_ids: string[]; data: { notes?: string[]; from?: string }; created_at: string;
  /** The marks this answer names, and where in the spoken text (thousandths). */
  parts?: { mark: string; at: number }[];
}
export interface VisualCard {
  id: string; project_id: string; name: string; category: string; equipment: string; problem: string; hazard: string; status: 'active' | 'solved' | 'archived';
  state: { task?: string; last_done?: string; next?: string; next_ref?: string; waiting_for?: string; cause?: string }; summary: string; created_at: string; last_activity: string; photos: number; measurements: number;
}
export interface Visual extends VisualCard { images: VisualPhoto[]; annotations: VisualMark[]; records: VisualRecord[]; turns: VisualTurn[]; resume: string; cautions: string[] }

/**
 * The part of a photo to show for a close-up of `box`: with some room around it, in the shape of the window it is shown in, and
 * inside the photo where it fits. Left, top, width and height as parts (0 to 1) of the photo.
 */
export function closeUp(box: Box, photoAspect: number, windowAspect: number): { x: number; y: number; w: number; h: number } {
  // In units of the photo's height, where both directions have the same scale.
  const [l, t, r, b] = [box[0] / 1000 * photoAspect, box[1] / 1000, box[2] / 1000 * photoAspect, box[3] / 1000];
  let w = Math.max((r - l) * 1.6, 0.22), h = Math.max((b - t) * 1.6, 0.22);
  if (w / h < windowAspect) w = h * windowAspect; else h = w / windowAspect;
  const place = (middle: number, size: number, whole: number) => (size >= whole ? (whole - size) / 2 : Math.min(Math.max(middle - size / 2, 0), whole - size));
  return { x: place((l + r) / 2, w, photoAspect) / photoAspect, y: place((t + b) / 2, h, 1), w: w / photoAspect, h };
}

export type VisualEvent =
  | { type: 'status'; text: string }
  | { type: 'project'; id: string; name: string }
  | { type: 'say'; text: string }
  | { type: 'result'; visual: Visual; say?: string; notes: string[]; cautions: string[]; suggest_solved: boolean; cut?: boolean; spoken?: { text: string; lang?: string; /** Said at once, because the answer needs some seconds. */ moment?: string } }
  /** ARO Live: just talk, real work (it goes on in a project), or nothing new to say. */
  | { type: 'live'; mode: 'talk' | 'work' | 'quiet'; category?: string; lang?: string; /** Said at once, because the answer needs some seconds. */ moment?: string };

/** The fields of work of ARO Vision, as people call them. */
export const FIELDS: Record<string, string> = {
  electronics: 'Electronics', electrical: 'Electrical', mechanical: 'Mechanical', laboratory: 'Laboratory', education: 'Education', research: 'Research',
  industrial: 'Industrial', medical_equipment: 'Medical equipment',
};

export const visual = <T = { visual: Visual }>(action: string, payload: Record<string, unknown> = {}) => callFn<T>('aro-visual', action, payload);

export interface VisualAsk {
  id?: string; turnId: string; message: string; images?: ImageAttachment[]; taken?: 'camera' | 'live' | 'upload'; focus?: { image_id: string; box: Box }; compareWith?: string[]; signal?: AbortSignal;
}

/** One message to ARO Vision, answered in pieces. The same turnId sent again changes the memory only once. */
export const askVisual = (p: VisualAsk): AsyncGenerator<VisualEvent> => events<VisualEvent>(p, { action: 'turn' });

/** Somebody is about to talk: the connection is made, and the server reads what the first answer needs. Only a head start. */
export async function liveReady(): Promise<void> {
  try {
    await fetch(`${functionsUrl()}/aro-visual`, { method: 'POST', headers: { Authorization: `Bearer ${await idToken()}`, 'content-type': 'application/json' }, body: '{"action":"ready"}' });
  } catch { /* the first question makes the connection */ }
}

/** ARO Live: talk, or a turn in a project when there is real work to do. `watching`: nobody asked, the picture changed. */
/** `watching`: nobody asked, so the project only says what the work is about and nothing is stored. */
export const askLive = ({ watching, first, lang, said, studio, ...p }: VisualAsk & { studio?: 'electronics'; said?: { role: 'user' | 'aro'; text: string }[]; watching?: boolean; first?: boolean; lang?: string }): AsyncGenerator<VisualEvent> =>
  events<VisualEvent>(watching ? { ...p, id: undefined } : p, {
    action: 'live', ...(studio ? { studio } : {}), ...(watching ? { watching: true, ...(first ? { first: true } : {}), ...(lang ? { lang } : {}), ...(p.id ? { about: p.id } : {}) } : {}),
    ...((!p.id || watching) && said?.length ? { said } : {}),
  });

/** One request to aro-visual, answered in pieces. */
export async function* events<E extends { type: string }>(p: VisualAsk, more: Record<string, unknown>): AsyncGenerator<E> {
  const res = await fetch(`${functionsUrl()}/aro-visual`, {
    method: 'POST', signal: p.signal, headers: { Authorization: `Bearer ${await idToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      ...more, ...answerIn(), turn_id: p.turnId, message: p.message, ...(p.id ? { id: p.id } : {}), ...(p.taken ? { taken: p.taken } : {}), ...(p.focus ? { focus: p.focus } : {}),
      ...(p.images?.length ? { images: p.images.map((i) => ({ mimeType: i.mimeType, data: i.data })) } : {}), ...(p.compareWith?.length ? { compare_with: p.compareWith } : {}),
    }),
  });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    if (body.code === 'terms_required') throw new TermsRequiredError(body);
    throw new ApiError(res.status, body.error ?? `ARO could not answer (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data: {')) continue;
      const event = JSON.parse(line.slice(6)) as E | { type: 'error'; message: string };
      if (event.type === 'error') throw new Error((event as { message: string }).message);
      yield event as E;
    }
  }
}

export const BASIS: Record<VisualRecord['basis'], string> = {
  user: 'You said', instrument_photo: 'Read from a meter in a photo', document: 'From a document', picture: 'Seen in a photo', model: 'ARO’s idea',
};
export const GROUPS: [VisualKind, string][] = [
  ['finding', 'Findings'], ['measurement', 'Measurements'], ['spec', 'Specifications'], ['test', 'Tests'], ['hypothesis', 'Possible causes'],
  ['observation', 'Seen and reported'], ['question', 'Questions'], ['decision', 'Decisions'],
];
const STATUS: Record<string, string> = {
  passed: 'Passed', failed: 'Failed', unclear: 'Unclear', skipped: 'Skipped', next: 'Next step', likely: 'Likely', possible: 'Possible', unlikely: 'Unlikely',
  rejected: 'Ruled out', confirmed: 'Confirmed', uncertain: 'Not confirmed', open: 'Open', answered: 'Answered', superseded: 'Replaced',
};
/** The word beside a record: how a reading compares, or where it stands. */
export const statusOf = (r: VisualRecord): string =>
  r.status === 'superseded' ? 'Replaced' : r.body.verdict ? { in_range: 'In range', low: 'Too low', high: 'Too high' }[r.body.verdict] : STATUS[r.status] ?? '';
export const toneOf = (r: VisualRecord): 'good' | 'bad' | 'plain' =>
  r.status === 'superseded' ? 'plain' : r.body.verdict === 'in_range' || ['passed', 'confirmed'].includes(r.status) ? 'good' : r.body.verdict || r.status === 'failed' ? 'bad' : 'plain';

const plain = (n: number) => String(Number(n.toPrecision(6)));
/** As on the server (_shared/visual/measure.ts): "1 MΩ" rather than "1000000 Ω". */
const shown = (n: number, unit: string) => {
  const big = unit === 'Ω' || unit === 'Hz' ? (Math.abs(n) >= 1e6 ? 1e6 : Math.abs(n) >= 1e3 ? 1e3 : 1) : 1;
  return `${plain(n / big)} ${big === 1e6 ? 'M' : big === 1e3 ? 'k' : ''}${unit}`;
};
export const expects = (b: VisualBody) => (typeof b.min === 'number' && typeof b.max === 'number' && b.unit ? `${shown(b.min, b.unit)} to ${shown(b.max, b.unit)}` : '');

/** Warnings before the first photo of a kind that often shows private things. */
export const PHOTO_CARE = 'Don’t photograph people, patient names, passwords or confidential papers. At work, ask if photos are allowed.';

// ------------------------------------------------------------------------------------------------ watching for a change

/** Brightness of a small copy of the picture, 32 by 24. */
export const SCENE = { width: 32, height: 24 };

/**
 * Decides on the device when the live picture has really changed and is still again, so ARO looks once at the new
 * picture instead of at every frame. Nothing leaves the device until this says so.
 */
export class SceneWatch {
  private sent: Uint8Array | null = null;
  private last: Uint8Array | null = null;
  private stillSince = 0;
  private lastSentAt = -Infinity;
  looks = 0;
  constructor(readonly limit = 10, readonly gapMs = 12_000, readonly stillMs = 1_200) {}

  /** The picture that was just sent, by whatever way. */
  mark(frame: Uint8Array, now: number): void {
    this.sent = frame;
    this.lastSentAt = now;
  }

  /** True when ARO should look at this frame. */
  look(frame: Uint8Array, now: number): boolean {
    const moving = !this.last || difference(this.last, frame) > 6;
    this.last = frame;
    if (moving) { this.stillSince = now; return false; }
    if (this.looks >= this.limit || now - this.stillSince < this.stillMs || now - this.lastSentAt < this.gapMs) return false;
    if (this.sent && difference(this.sent, frame) < 18) return false;
    this.looks++;
    this.mark(frame, now);
    return true;
  }
}

/** Mean difference in brightness, 0 to 255, with the general brightness taken out so a cloud or the flash isn't a change. */
export function difference(a: Uint8Array, b: Uint8Array): number {
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i]!; mb += b[i]!; }
  ma /= a.length; mb /= b.length;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs((a[i]! - ma) - (b[i]! - mb));
  return d / a.length;
}
