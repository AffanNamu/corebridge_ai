'use client';

import { AnswerCutOff, askAgain, platformFailed, STREAM_SILENCE_MS } from './ask_again';
import { answerIn } from './speech';
import { parseStudioHint, type StudioHint } from '@/lib/studio_hint';
import { firebase } from './firebase';
import { parseStep, type WorkStep } from './steps';
import type { OpenRepoEvent } from './open_repo';

/** The Supabase Edge Functions base URL (…supabase.co/functions/v1). */
export function functionsUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_SUPABASE_FUNCTIONS_URL;
  if (explicit) return explicit.replace(/\/+$/, '');
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base) throw new Error('This site was built without NEXT_PUBLIC_SUPABASE_URL.');
  return `${base.replace(/\/+$/, '')}/functions/v1`;
}

async function token(): Promise<string> {
  const user = firebase().auth.currentUser;
  if (!user) throw new Error('Sign in first.');
  return user.getIdToken();
}

/** The signed-in user's token, for calls that stream. */
export const idToken = token;

/** Calls an ARO function ({ action, ...payload }) as the signed-in user. Throws the server's message on failure. */
export async function callFn<T = any>(fn: 'aro-assets' | 'aro-jobs' | 'aro-knowledge' | 'ai-router' | 'aro-account' | 'aro-bridge' | 'aro-voice' | 'aro-connect' | 'aro-keys' | 'aro-visual' | 'aro-practice', action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch(`${functionsUrl()}/${fn}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await token()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...payload }),
  });
  const body = await res.json().catch(() => ({}));
  if ((res.status === 428 || res.status === 403) && body.code === 'terms_required') throw new TermsRequiredError(body);
  if (!res.ok) throw new ApiError(res.status, body.error ?? `Request failed (${res.status})`, typeof body.code === 'string' ? body.code : undefined);
  return body as T;
}

let lastWarm = 0;
/** Wakes ARO's model while the user types, so the answer starts sooner. At most once every 25 s; never throws. */
export function warmAro(): void {
  if (Date.now() - lastWarm < 25_000) return;
  lastWarm = Date.now();
  callFn('ai-router', 'warm').catch(() => {});
}

/** A function answered with an error. `code` says what to do next where the server gives one (for example 'sign_in'). */
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/** The server refused a job until the user accepts `doc` (ARO 3D's terms): show them, then try again (lib/terms.ts). */
export class TermsRequiredError extends Error {
  readonly doc: string;
  readonly version: string;
  readonly title: string;
  constructor(body: { error?: string; doc?: string; version?: string; title?: string }) {
    super(body.error ?? 'Please accept the terms first.');
    this.name = 'TermsRequiredError';
    this.doc = body.doc ?? 'aro-3d';
    this.version = body.version ?? '';
    this.title = body.title ?? 'terms';
  }
}

export type ChatEvent =
  | { type: 'delta'; text: string }
  | { type: 'status'; text: string }
  | { type: 'step'; step: WorkStep }
  | { type: 'meta'; model?: string; servedBy?: string; notice?: string; connect?: ConnectHint[]; studio?: StudioHint; openRepo?: OpenRepoEvent };

/** A popular tool server the message named that isn't connected (Chat offers a Connect button). */
export interface ConnectHint { catalog: string; label: string; auth: string }

/** Streams an ARO answer through ai-router. */
export type ChatMode = 'brainstorm' | 'teach' | 'short';
export const CHAT_MODES: { id: ChatMode; label: string; hint: string }[] = [
  { id: 'brainstorm', label: 'Brainstorm', hint: 'Many varied ideas, then the strongest ones' },
  { id: 'teach', label: 'Teach me', hint: 'Step by step, with an example and a quick check' },
  { id: 'short', label: 'Short answers', hint: 'Straight to the point, a few lines' },
];

/** A message's text, or its text and pictures (docs/VISION_GATEWAY.md). */
export type ChatContent = string | ({ type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string })[];

interface ChatRequest {
  messages: { role: string; content: ChatContent }[];
  model?: string;
  conversationId?: string;
  orchestrate?: boolean;
  webSearch?: boolean;
  verify?: boolean;
  /** Chat mode: how ARO answers. */
  mode?: ChatMode;
  /** ARO Discuss: the user's text pinned for this turn (lib/discuss.ts toRequest). */
  discussion?: Record<string, unknown>;
  /** The Studio the user asked from (components/AskAro.tsx). */
  place?: string;
  signal?: AbortSignal;
}

/** ARO's model may be waking up, and connections drop: the message is asked again by itself (lib/ask_again.ts). */
export const streamChat = (params: ChatRequest): AsyncGenerator<ChatEvent> =>
  askAgain<ChatEvent>((attempt) => askOnce(params, attempt), { signal: params.signal, text: (e) => e.type === 'delta', step: (step) => ({ type: 'step', step }), stepOf: (e) => (e.type === 'step' ? e.step : null), words: (text) => ({ type: 'delta', text }) });

async function* askOnce(params: ChatRequest, attempt: number): AsyncGenerator<ChatEvent> {
  const res = await fetch(`${functionsUrl()}/ai-router`, {
    method: 'POST',
    signal: params.signal,
    headers: { Authorization: `Bearer ${await token()}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      action: 'complete', provider: 'aro', model: params.model ?? 'auto', messages: params.messages, apiKey: '',
      ...(params.conversationId ? { conversationId: params.conversationId } : {}),
      ...(params.orchestrate === false ? { orchestrate: false } : {}),
      ...(params.webSearch ? { webSearch: true } : {}),
      ...(params.verify ? { verify: true } : {}),
      ...(params.mode ? { mode: params.mode } : {}),
      ...(params.discussion ? { discussion: params.discussion } : {}),
      ...(params.place ? { place: params.place } : {}),
      ...answerIn(),
      // This page shows the button to the right Studio.
      studioHints: true,
      // And the one that continues a visual project (docs/VISUAL_INTELLIGENCE.md).
      visualProjects: true,
      // And the one that practises a coming conversation (docs/LIVE_CONVERSATIONS.md).
      practice: true,
      // And the one that opens an earlier practice again.
      practiceSessions: true,
      // It asks again by itself when the server says so, and says which try this is (nothing is started twice).
      comesBack: true,
      ...(attempt > 1 ? { attempt } : {}),
    }),
  });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    if (platformFailed(res.status, body)) throw new AnswerCutOff();
    throw new Error(body.error ?? `ARO could not answer (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    // The server writes at least every five seconds, so a long silence is a dead connection.
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const silence = new Promise<never>((_, reject) => { quiet = setTimeout(() => reject(new AnswerCutOff()), STREAM_SILENCE_MS); });
    const { done, value } = await Promise.race([reader.read(), silence]).finally(() => clearTimeout(quiet));
    // Every answer ends with [DONE]: without it the server was cut off.
    if (done) throw new AnswerCutOff();
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const payload = line.slice(6).trim();
      if (payload === '[DONE]') return;
      let event: any;
      try {
        event = JSON.parse(payload);
      } catch {
        continue;
      }
      if (event.again) throw new AnswerCutOff();
      if (event.error) throw new Error(event.error);
      const step = event.step ? parseStep(event.step) : null;
      if (step) yield { type: 'step', step };
      else if (event.meta) {
        yield {
          type: 'meta', model: event.meta.model, servedBy: event.meta.servedBy, notice: event.meta.notice,
          ...(Array.isArray(event.meta.connect) ? { connect: event.meta.connect as ConnectHint[] } : {}),
          ...(event.meta.openRepo && typeof event.meta.openRepo === 'object' ? { openRepo: event.meta.openRepo as OpenRepoEvent } : {}),
          ...(parseStudioHint(event.meta.studio) ? { studio: parseStudioHint(event.meta.studio) } : {}),
        };
      }
      else if (typeof event.delta === 'string') yield { type: 'delta', text: event.delta };
      else if (typeof event.status === 'string') yield { type: 'status', text: event.status };
    }
  }
}

// ------------------------------------------------------------------ types

export interface Asset {
  id: string;
  project_id: string | null;
  kind: string;
  title: string;
  source: string;
  current_version: number;
  mime: string;
  bytes: number;
  has_file: boolean;
  preview: string | null;
  updated_at: string;
  text?: string | null;
  versions?: { version: number; created_at: string }[];
  meta?: Record<string, unknown>;
  links?: { to_asset: string; to_version: number; title: string; kind: string }[];
  used_by?: { id: string; title: string; kind: string; made_from_version: number; stale: boolean }[];
}

/** Lyrics ready for a lyric video: no title, no section labels, single blank lines between verses. */
export function lyricsForVideo(text: string): string {
  const out: string[] = [];
  for (const raw of text.split('\n')) {
    const t = raw.trim();
    if (t.startsWith('#') || /^\[[^\]]{1,40}\]$/.test(t) || /^\((verse|chorus|bridge|intro|outro|hook)[^)]*\)$/i.test(t)) continue;
    if (!t && (!out.length || out[out.length - 1] === '')) continue;
    out.push(t);
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.join('\n');
}

export interface Project {
  id: string;
  name: string;
  description: string;
  legacy_id: string | null;
  asset_count: number;
  updated_at: string;
}

export interface Job {
  id: string;
  plan_id: string | null;
  engine: string;
  title: string;
  state: string;
  /** Where it stands in plain words (lib/jobStates.ts). */
  plain?: string;
  stage: string;
  progress: number;
  error_message: string | null;
  asset_id: string | null;
  created_at: string;
  /** What the job shows while it runs (e.g. a browser task's waiting card), and its result when done. */
  output?: Record<string, any>;
  /** A running browser task's control lock: who is using the page (ARO, the user, or nobody while paused). */
  control?: { owner: 'aro' | 'user' | 'paused'; inputs?: number } | null;
}

export interface Plan {
  id: string;
  title: string;
  summary: string;
  notes: string[];
  state: 'proposed' | 'approved' | 'cancelled';
  total_credits: number;
  jobs: Job[];
}

export const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
export const ACTIVE = new Set(['queued', 'planning', 'running', 'processing', 'reviewing']);

export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/** Uploads a file to the Library: a signed upload link, the bytes, then the asset. */
export async function uploadToLibrary(file: File, projectId?: string): Promise<Asset> {
  const mime = file.type || 'application/octet-stream';
  const link = await callFn<{ path: string; bucket: string; upload_url: string }>('aro-assets', 'upload_url', { filename: file.name, mime, bytes: file.size });
  const put = await fetch(link.upload_url, { method: 'PUT', headers: { 'content-type': mime, 'x-upsert': 'false' }, body: file });
  if (!put.ok) throw new Error(`Upload failed (${put.status}).`);
  const kind = mime.startsWith('image/') ? 'image' : mime.startsWith('audio/') ? 'audio' : mime.startsWith('video/') ? 'video'
    : mime.startsWith('model/') ? 'model3d' : mime.includes('spreadsheetml') || mime === 'text/csv' ? 'dataset' : mime.startsWith('text/') ? 'text' : 'document';
  const out = await callFn<{ asset: Asset }>('aro-assets', 'asset_save', {
    kind, title: file.name, source: 'upload', ...(projectId ? { project_id: projectId } : {}),
    version: { storage_path: link.path, storage_bucket: link.bucket, mime, bytes: file.size },
  });
  return out.asset;
}
