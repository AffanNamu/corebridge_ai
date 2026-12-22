// aro-voice: ARO Voice 1.0 for the app and web (docs/ARO_VOICE.md). Speech is made by Kokoro-82M on the sandbox's CPUs
// and every clip carries ARO's AudioSeal watermark (infra/sandbox/handler.py, mode "speech").
//
// POST JSON { action, ... }:
//   voices                                   → { enabled, voices, languages }
//   speak  { text, markdown?, voice?, gender?, accent? ('GB'), speed? }
//          → { state: 'ready', url, voice, language, cached, truncated? }
//          | { state: 'running', job, key, voice }      (call status until it is ready; a cold worker takes ~20-40 s)
//   status { job, key }                      → the same answers as speak
//   check  { storage_path }  (admins)        → { watermark: { score, bits_matched, aro, seconds } }
//
// Clips are cached per user by what was said, by whom and how fast (<user>/voice/<sha256>.m4a), so playing an answer
// again is instant and costs nothing. Only new clips count against the user's request limits.

import { dbFromEnv, type Db } from '../_shared/db.ts';
import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { CORS_HEADERS, errorResponse, jsonResponse } from '../_shared/http.ts';
import { type StorageApi, storageFromEnv } from '../_shared/storage.ts';
import { gate, GateError } from '../_shared/cost.ts';
import { isAdmin } from '../_shared/entitlements.ts';
import { hasFreeAccess } from '../_shared/free_access.ts';
import { isJobId, runSandbox, type SandboxDeps, SandboxError, type SandboxOutcome, sandboxResult } from '../_shared/sandbox.ts';
import {
  DEFAULT_VOICES,
  isVoice,
  LANGUAGE_NAMES,
  pickVoice,
  speechText,
  unitsAloud,
  SUPPORTED_LANGUAGES_TEXT,
  voiceEnabled,
  voiceLang,
  VOICES,
} from '../_shared/voice.ts';

export interface VoiceDeps {
  verify: (req: Request) => Promise<VerifiedUser | null>;
  env?: (name: string) => string | undefined;
  fetchImpl?: typeof fetch;
  db?: Db | null;
  storage?: StorageApi | null;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** How long speak waits for the sandbox before answering "running" (ms). */
  waitMs?: number;
}

const BUCKET = 'aro-assets';
export const MAX_SPEAK_CHARS = 6_000;
const KEY = /^[0-9a-f]{64}$/;
const URL_SECONDS = 3_600;

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** At most `max` characters, cut at the end of a sentence when there is one in the last third. */
export function cutText(text: string, max = MAX_SPEAK_CHARS): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  const head = text.slice(0, max);
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '), head.lastIndexOf('。'));
  return { text: end > max * 0.66 ? head.slice(0, end + 1) : head, truncated: true };
}

const clipPath = (uid: string, key: string) => `${uid}/voice/${key}.m4a`;

export async function handleRequest(req: Request, deps: VoiceDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  const user = await deps.verify(req);
  if (!user) return errorResponse('Unauthorized', 401);
  let body: any;
  try {
    body = await req.json();
  } catch {
    return errorResponse('Invalid JSON body', 400);
  }
  const env = deps.env ?? ((name: string) => Deno.env.get(name));
  const uid = user.uid;
  const enabled = voiceEnabled(env);
  if (body?.action === 'voices') {
    return jsonResponse({
      enabled,
      voices: VOICES,
      languages: Object.entries(LANGUAGE_NAMES).map(([code, name]) => ({ code, name, default: DEFAULT_VOICES[code as keyof typeof DEFAULT_VOICES] })),
    });
  }
  if (!enabled) return errorResponse("ARO Voice isn't switched on yet.", 503);
  const storage = deps.storage === undefined ? storageFromEnv(env, deps.fetchImpl) : deps.storage;
  if (!storage) return errorResponse('Storage is not set up on this server.', 503);
  const sandbox: SandboxDeps = { env, fetchImpl: deps.fetchImpl, now: deps.now, sleep: deps.sleep };
  const db = deps.db === undefined ? dbFromEnv(env) : deps.db;

  /** A signed link to the cached clip, or null when there is none yet (signing a missing file fails). */
  const cached = async (key: string) => {
    try {
      return await storage.signedDownloadUrl(BUCKET, clipPath(uid, key), URL_SECONDS);
    } catch {
      return null;
    }
  };
  const answer = async (outcome: SandboxOutcome, key: string, voice: string, extra: Record<string, unknown> = {}) => {
    if (outcome.state === 'running') return jsonResponse({ state: 'running', job: outcome.jobId, key, voice, ...extra });
    const r = outcome.result;
    if (r.exit_code !== 0 || !r.speech) return errorResponse(`The voice could not be made: ${String(r.output ?? '').slice(0, 200)}`, 502);
    const url = await cached(key);
    if (!url) return errorResponse('The voice was made but could not be found. Try again.', 502);
    return jsonResponse({ state: 'ready', url, voice, language: LANGUAGE_NAMES[voiceLang(voice)], seconds: r.speech.seconds, cached: false, ...extra });
  };

  try {
    switch (body?.action) {
      case 'speak': {
        const raw = typeof body.text === 'string' ? body.text : '';
        const plain = body.markdown === false ? raw.replace(/\s+/g, ' ').trim() : speechText(raw);
        if (!plain) return errorResponse('There is nothing to read aloud.', 400);
        const { text: written, truncated } = cutText(plain);
        if (body.voice !== undefined && !isVoice(body.voice)) return errorResponse('Unknown voice.', 400);
        const voice = pickVoice(written, { voice: body.voice, gender: body.gender, accent: body.accent })
          // Pidgin chosen in Settings: the English voice reads it, also where the words alone don't tell the language.
          ?? (body.answer_in === 'pcm' ? pickVoice(written, { gender: body.gender, accent: body.accent, lang: 'en-us' }) : null);
        if (!voice) {
          return errorResponse(`ARO Voice can't read this language yet. It speaks ${SUPPORTED_LANGUAGES_TEXT}.`, 422);
        }
        const text = voiceLang(voice).startsWith('en') ? unitsAloud(written) : written;
        const speed = Math.min(1.3, Math.max(0.7, Number(body.speed) || 1));
        const key = await sha256Hex(`${voice}|${speed.toFixed(2)}|${text}`);
        const extra = truncated ? { truncated: true } : {};
        const hit = await cached(key);
        if (hit) return jsonResponse({ state: 'ready', url: hit, voice, language: LANGUAGE_NAMES[voiceLang(voice)], cached: true, ...extra });
        try {
          await gate(db, uid, false, await hasFreeAccess(db, user, env));
        } catch (err) {
          if (err instanceof GateError) return errorResponse(err.message, 429);
          throw err;
        }
        const outcome = await runSandbox({
          mode: 'speech', text, voice, speed, timeout_seconds: 240,
          upload_url: await storage.signedUploadUrl(BUCKET, clipPath(uid, key)),
        }, sandbox, deps.waitMs ?? 25_000);
        return await answer(outcome, key, voice, extra);
      }
      case 'status': {
        if (!isJobId(body.job) || typeof body.key !== 'string' || !KEY.test(body.key)) return errorResponse('Invalid job.', 400);
        const hit = await cached(body.key);
        if (hit) return jsonResponse({ state: 'ready', url: hit, cached: false });
        const outcome = await sandboxResult(body.job, sandbox, deps.waitMs ?? 20_000);
        // The voice id is not needed to answer: the clip's path depends only on the user and the key.
        return await answer(outcome, body.key, isVoice(body.voice) ? body.voice : 'af_heart');
      }
      case 'check': {
        if (!isAdmin(uid, env)) return errorResponse('Only admins can check files for the watermark.', 403);
        const path = typeof body.storage_path === 'string' ? body.storage_path : '';
        if (!path || path.includes('..') || path.startsWith('/')) return errorResponse('Invalid path.', 400);
        const outcome = await runSandbox({
          mode: 'detect_voice', source_url: await storage.signedDownloadUrl(BUCKET, path, 900), timeout_seconds: 120,
        }, sandbox, 90_000);
        if (outcome.state === 'running') return errorResponse('The check is taking long. Try again in a minute.', 504);
        if (!outcome.result.watermark) return errorResponse(outcome.result.output || 'The file could not be checked.', 422);
        return jsonResponse({ watermark: outcome.result.watermark });
      }
      default:
        return errorResponse('Unknown action.', 400);
    }
  } catch (err) {
    if (err instanceof SandboxError) return errorResponse(err.message, 502);
    console.error('aro-voice failed:', err instanceof Error ? err.message : err);
    return errorResponse('Something went wrong. Try again.', 500);
  }
}
