// 3d.from_image — ARO 3D 1.0: one photo becomes a game-ready 3D model (GLB with detail levels and collision) in the Library.
//
//   submit  read the photo from the user's storage; check its type, size and SHA-256
//   send    POST it to the ARO 3D worker (RunPod Serverless, aro-worker, inline mode); keep the run id
//   poll    wait for the GPU: a cold start takes about 5 minutes, the work about 3
//   save    fetch the result again, check every file (size, SHA-256, glTF header, no test double), store the GLB and
//           its thumbnail under <user>/3d/<job>/, and save the model as an asset
//
// ARO 3D 1.0 is ARO's pipeline running TripoSG, an open model by VAST-AI (parts under Tencent community licences):
// it is not offered in the EU, the UK or South Korea (_shared/territory.ts), and its outputs are never used to train
// other models (training/ excludes model3d assets). Worker protocol: AffanNamu/ARO-3D-STUDIO docs/integration/corebridge.md.
//
// Money rule: a /run that may have reached RunPod is never sent again (a second send pays twice). When ARO cannot tell
// whether it was received, the job fails and the credits come back.

import type { JobContext, JobEngine, StepResult } from './engines.ts';
import {
  checkCleaned, checkPhoto, cleanPrompt, dataUrl, decide, decideClean, editSizeFor, editStatus, fetchImage, imageSize, type ModelReview,
  type PhotoAiDeps, photoAiFromEnv, type PhotoReport, reviewModel, type ReviewVerdict, startEdit,
} from './model3d_photo.ts';
import { removeGroundPieces } from './model3d_glb.ts';
import { endpointHealth, liveWorkers, runpodBalance, SERVICE_3D, STUCK_MESSAGE } from '../_shared/gpu_status.ts';

export const MODEL3D_ENGINE_NAME = 'ARO 3D 1.0';
export const MODEL3D_BUILT_ON = 'TripoSG (VAST-AI), an open model, plus ARO\'s game-ready pipeline';
const BUCKET = 'aro-assets';
/** RunPod's request body limit is about 10 MB; base64 adds a third. */
export const MAX_PHOTO_BYTES = 6_000_000;
/** New runs after a retryable worker error (each one costs GPU time). */
const MAX_RUNS = 2;
/** Times a busy endpoint (429) is asked again before giving up. */
const MAX_BUSY = 3;
/** A queued job starts asking the endpoint's /health after this long... */
export const QUEUE_CHECK_MS = 150_000;
/** ...at most this often... */
const HEALTH_EVERY_MS = 30_000;
/** ...and is stopped when no worker has been starting or running for this long (no money left, or no free GPU). */
export const NO_WORKER_MS = 150_000;

/** ARO 3D's categories (aro_studio/assets/taxonomy.py), all available except characters. */
export const CATEGORIES: Record<string, string> = {
  heavy_truck: 'Heavy truck', medium_truck: 'Medium truck', light_truck: 'Light truck', bus: 'Bus', car: 'Car', suv: 'SUV',
  pickup: 'Pickup', special_vehicle: 'Special vehicle', emergency_vehicle: 'Emergency vehicle', service_vehicle: 'Service vehicle',
  building: 'Building', road: 'Road', bridge: 'Bridge', sign: 'Sign', street_furniture: 'Street furniture', prop: 'Prop',
  furniture: 'Furniture', household_object: 'Household object', equipment: 'Equipment', other: 'Object',
};
const PRESETS = ['DRAFT', 'STANDARD', 'HIGH'];
const TEXTURES = [512, 1024, 2048];

/** How the jobs function reaches the ARO 3D worker (absent when ARO_3D_ENDPOINT_ID is not set). */
export interface Model3dDeps {
  /** https://api.runpod.ai/v2/<endpoint id> */
  base: string;
  key: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** The hosted vision and image-editing models that check and clean the photo and review the model (model3d_photo.ts). */
  photoAi?: PhotoAiDeps;
}

/** ARO_3D_ENDPOINT_ID (or ARO_3D_URL) and a RunPod key: ARO_3D_RUNPOD_API_KEY, else the key ARO already uses. */
export function model3dFromEnv(env: (name: string) => string | undefined, fetchImpl?: typeof fetch): Model3dDeps | undefined {
  const id = env('ARO_3D_ENDPOINT_ID')?.trim();
  const url = env('ARO_3D_URL')?.trim().replace(/\/+$/, '');
  const base = url || (id && /^[a-z0-9]{6,40}$/i.test(id) ? `https://api.runpod.ai/v2/${id}` : '');
  const key = env('ARO_3D_RUNPOD_API_KEY')?.trim() || env('SANDBOX_API_KEY')?.trim() || env('ARO_MODEL_API_KEY')?.trim() || '';
  return base && key ? { base, key, fetchImpl, photoAi: photoAiFromEnv(env, key, fetchImpl) } : undefined;
}

const num = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v));

/** The worker's settings from the job input (only the keys its schema allows). A later run gets a new seed. */
export function settingsFor(input: Record<string, any>, run = 1, category?: string) {
  const out: Record<string, unknown> = {
    preset: PRESETS.includes(input.preset) ? input.preset : 'STANDARD',
    category: category ?? input.category,
    target_faces: Number.isInteger(input.target_faces) ? input.target_faces : 24_000,
    texture_resolution: TEXTURES.includes(Number(input.texture_resolution)) ? Number(input.texture_resolution) : 1024,
  };
  for (const k of ['length_m', 'width_m', 'height_m']) if (num(input[k]) !== undefined) out[k] = Math.round(Number(input[k]) * 1000) / 1000;
  if (Number.isInteger(input.seed)) out.seed = input.seed;
  if (run > 1) out.seed = (Number.isInteger(input.seed) ? input.seed : 0) + 7919 * (run - 1);
  return out;
}

/** A length in metres said in the request ("it is 4.5 m long", "6.9 metres long"), if any. */
export function lengthFromText(text: string): number | undefined {
  const m = text.toLowerCase().match(/\b(\d{1,2}(?:[.,]\d{1,2})?)\s*(m|metres?|meters?)\b(?:\s*(long|in length|length))?/);
  if (!m || !(m[3] || /\blong|length\b/.test(text.toLowerCase()))) return undefined;
  const v = Number(m[1].replace(',', '.'));
  return v > 0 && v <= 60 ? v : undefined;
}

/** The photo's type from its first bytes (the name or declared type is not trusted). */
export function sniffImage(b: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

export async function sha256Hex(b: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource));
  return Array.from(d, (x) => x.toString(16).padStart(2, '0')).join('');
}

function toBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(s: string): Uint8Array | null {
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** The worker's error ({"code","message","retryable"} as a JSON string, or plain text). */
export function workerError(raw: unknown): { code: string; message: string; retryable: boolean } {
  let v: any = raw;
  if (typeof raw === 'string') {
    try {
      v = JSON.parse(raw);
    } catch {
      return { code: 'worker_error', message: raw.slice(0, 300), retryable: false };
    }
  }
  if (v && typeof v === 'object') {
    return { code: String(v.code ?? 'worker_error'), message: String(v.message ?? 'The 3D engine stopped.').slice(0, 300), retryable: v.retryable === true };
  }
  return { code: 'worker_error', message: 'The 3D engine stopped.', retryable: false };
}

function photoPath(input: Record<string, any>): string {
  return typeof input.image_storage_path === 'string' ? input.image_storage_path.trim() : '';
}

/** The user's own photo: a path in their folder, no tricks. */
function ownPath(path: string, userId: string): boolean {
  return path.startsWith(`${userId}/`) && !path.includes('..') && !path.includes('//') && path.length <= 500;
}

export function pathsFor(job: { id: string; userId: string }) {
  const dir = `${job.userId}/3d/${job.id}`;
  return {
    glb: `${dir}/model.glb`, thumbnail: `${dir}/thumbnail.png`, views: `${dir}/views.png`, report: `${dir}/report.json`,
    cleanPhoto: `${dir}/photo_clean.png`,
  };
}

async function rp(deps: Model3dDeps, path: string, init: RequestInit & { timeoutMs: number }): Promise<Response> {
  const { timeoutMs, ...rest } = init;
  return await (deps.fetchImpl ?? fetch)(`${deps.base}${path}`, {
    ...rest,
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${deps.key}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

const sleepOf = (deps: Model3dDeps) => deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

/** After a worker error: a retryable one starts a new run (up to MAX_RUNS); anything else ends the job (credits back). */
function afterWorkerError(s: Record<string, any>, raw: unknown, attempt: number): StepResult {
  const e = workerError(raw);
  if (e.retryable && Number(s.runs ?? 1) < MAX_RUNS) return newRun(s, attempt, 'The 3D engine stopped; trying again');
  return { kind: 'fail', message: `The 3D model could not be made: ${e.message}` };
}

/** On to `send` with the prepared photo. `send_attempt` is set here, so a re-run after a crash never sends twice. */
function toSend(s: Record<string, any>, attempt: number, stage = 'Starting the 3D engine'): StepResult {
  const { run_id: _r, sent_at: _s, started_at: _t, progress: _p, ...rest } = s;
  return {
    kind: 'continue', step: 'send', stepState: { ...rest, runs: Number(s.runs ?? 0) + 1, send_attempt: attempt }, state: 'processing', stage, progress: 0.2,
  };
}

const newRun = (s: Record<string, any>, attempt: number, stage: string) => toSend(s, attempt, stage);

/** The photo the 3D engine gets: the user's own, or ARO's cleaned copy. */
function chosenPhoto(s: Record<string, any>, path: string): string {
  return typeof s.photo?.path === 'string' ? s.photo.path : path;
}

async function describe(bytes: Uint8Array) {
  const type = sniffImage(bytes);
  return type ? { sha256: await sha256Hex(bytes), bytes: bytes.length, content_type: type } : null;
}

export const model3dFromImage: JobEngine = {
  id: '3d.from_image',
  firstStep: 'submit',
  validate(input) {
    const path = photoPath(input);
    if (!path) return 'Add a photo of the object.';
    if (path.length > 500 || path.includes('..')) return 'That photo path is not valid.';
    if (typeof input.category !== 'string' || !(input.category in CATEGORIES)) {
      return input.category === 'character'
        ? 'People and characters are not available in ARO 3D 1.0 yet.'
        : `Choose what the photo shows: ${Object.keys(CATEGORIES).join(', ')}.`;
    }
    for (const k of ['length_m', 'width_m', 'height_m']) {
      const v = num(input[k]);
      if (v !== undefined && !(Number.isFinite(v) && v > 0 && v <= 60)) return 'Sizes must be between 0 and 60 metres.';
    }
    if (input.preset !== undefined && !PRESETS.includes(input.preset)) return 'The quality must be DRAFT, STANDARD or HIGH.';
    if (input.texture_resolution !== undefined && !TEXTURES.includes(Number(input.texture_resolution))) return 'The texture must be 512, 1024 or 2048 pixels.';
    if (input.target_faces !== undefined && !(Number.isInteger(input.target_faces) && input.target_faces >= 2000 && input.target_faces <= 25000)) {
      return 'The triangle budget must be between 2,000 and 25,000.';
    }
    if (input.seed !== undefined && !Number.isInteger(input.seed)) return 'The seed must be a whole number.';
    return null;
  },

  async step(job, ctx): Promise<StepResult> {
    const deps = ctx.model3d;
    if (!deps || !ctx.storage) return { kind: 'fail', message: "ARO 3D isn't set up on this server yet." };
    const s = job.stepState;
    const path = photoPath(job.input);
    if (!ownPath(path, job.userId)) return { kind: 'fail', message: 'That photo is not in your files.' };

    switch (job.step || 'submit') {
      case 'submit': {
        let photo: Uint8Array;
        try {
          photo = (await ctx.storage.download(BUCKET, path, MAX_PHOTO_BYTES)).body;
        } catch (err) {
          return { kind: 'fail', message: `The photo could not be read: ${err instanceof Error ? err.message : err}` };
        }
        const image = await describe(photo);
        if (!image) return { kind: 'fail', message: 'The photo must be a PNG, JPEG or WebP image.' };
        const next = { image, photo: { path, ...image }, runs: 0, busy: 0 };
        if (!deps.photoAi) return toSend(next, job.attempt);
        return { kind: 'continue', step: 'check', stepState: next, state: 'processing', stage: 'Checking the photo', progress: 0.04 };
      }

      case 'check': {
        // What is in the photo: refuse people as the subject, and anything that cannot make a good model, before any GPU time.
        const photo = (await ctx.storage.download(BUCKET, path, MAX_PHOTO_BYTES)).body;
        let report: PhotoReport;
        let cost = 0;
        try {
          ({ report, cost } = await checkPhoto(deps.photoAi!, dataUrl(photo, s.image.content_type), CATEGORIES, Math.max(20_000, ctx.timeLeft() - 15_000), false));
        } catch (err) {
          return { kind: 'retry', message: `ARO could not check the photo: ${err instanceof Error ? err.message : err}` };
        }
        const decision = decide(report);
        const next: Record<string, any> = { ...s, report, prep_cost: cost };
        // A confident reading of what the object is replaces "Object" (other); the user's own choice is kept otherwise.
        if (job.input.category === 'other' && report.category_confident && report.category !== 'other') next.category = report.category;
        if (decision.action === 'refuse') return { kind: 'fail', message: decision.reason };
        if (decision.action === 'use') return toSend(next, job.attempt, 'The photo looks good; starting the 3D engine');
        return {
          kind: 'continue', step: 'clean', stepState: { ...next, clean_why: decision.why }, state: 'processing',
          stage: `Removing ${decision.why.join(' and ')} from the photo`, progress: 0.07,
        };
      }

      case 'clean': {
        if (typeof s.edit_id !== 'string') {
          const photo = (await ctx.storage.download(BUCKET, path, MAX_PHOTO_BYTES)).body;
          try {
            const link = await ctx.storage.signedDownloadUrl(BUCKET, path, 900);
            const edit_id = await startEdit(deps.photoAi!, link, cleanPrompt(s.report.subject, s.report.subject_tone), editSizeFor(imageSize(photo)));
            return { kind: 'continue', step: 'clean', stepState: { ...s, edit_id, edit_started: (deps.now ?? Date.now)() }, state: 'processing', stage: `Removing ${(s.clean_why ?? ['the background']).join(' and ')} from the photo`, progress: 0.09 };
          } catch (err) {
            return { kind: 'retry', message: `ARO could not clean up the photo: ${err instanceof Error ? err.message : err}` };
          }
        }
        return await cleanWait(job, ctx, deps, s, path);
      }

      case 'send': {
        if (s.send_attempt !== job.attempt) {
          return { kind: 'fail', message: 'ARO lost track of the 3D engine while starting it, so it was not started twice. Your credits were returned; try again.' };
        }
        const use = s.photo ?? { path, ...s.image };
        const photo = (await ctx.storage.download(BUCKET, chosenPhoto(s, path), 12_000_000)).body;
        if (photo.length !== use.bytes || (await sha256Hex(photo)) !== use.sha256) {
          return { kind: 'fail', message: 'The photo changed while the job was starting. Try again.' };
        }
        const body = {
          input: {
            schema_version: 1, job_id: job.id, kind: 'image_to_3d', engine: 'triposg',
            image: { data_b64: toBase64(photo), sha256: use.sha256, bytes: use.bytes, content_type: use.content_type },
            settings: settingsFor(job.input, Number(s.runs ?? 1), s.category), outputs: 'inline', limits: { max_glb_bytes: 150_000_000 },
          },
          policy: { executionTimeout: 900_000, ttl: 2_700_000 },
        };
        let res: Response;
        try {
          res = await rp(deps, '/run', { method: 'POST', body: JSON.stringify(body), timeoutMs: 30_000 });
        } catch {
          // Timed out or the connection dropped: it may have been queued. Never sent again.
          return { kind: 'fail', message: 'ARO could not confirm that the 3D engine received the photo, so it did not send it again. Your credits were returned; try again.' };
        }
        const data = await res.json().catch(() => null);
        if (res.ok && typeof data?.id === 'string' && /^[A-Za-z0-9-]{8,80}$/.test(data.id)) {
          return {
            kind: 'continue', step: 'poll', stepState: { ...s, run_id: data.id, sent_at: (deps.now ?? Date.now)() }, state: 'processing',
            stage: 'Waiting for a GPU (the first run after a quiet spell takes about 5 minutes)', progress: 0.12,
          };
        }
        if (res.status === 429) {
          // Refused, so nothing was queued: safe to ask again after a pause.
          const busy = Number(s.busy ?? 0) + 1;
          if (busy > MAX_BUSY) return { kind: 'fail', message: 'The 3D engine is busy right now. Your credits were returned; try again in a few minutes.' };
          await sleepOf(deps)(Math.max(0, Math.min(15_000, ctx.timeLeft() - 30_000)));
          return { kind: 'continue', step: 'send', stepState: { ...s, busy }, stage: 'The 3D engine is busy; asking again', progress: 0.1 };
        }
        if (res.status >= 500 || res.ok) {
          return { kind: 'fail', message: 'ARO could not confirm that the 3D engine received the photo, so it did not send it again. Your credits were returned; try again.' };
        }
        return { kind: 'fail', message: `The 3D engine refused the request (${res.status}). Your credits were returned.` };
      }

      case 'poll': {
        if (typeof s.run_id !== 'string') return { kind: 'fail', message: 'ARO lost track of the 3D engine. Your credits were returned.' };
        const now = deps.now ?? Date.now;
        const until = now() + Math.max(2_000, Math.min(100_000, ctx.timeLeft() - 10_000));
        for (;;) {
          let data: any;
          try {
            const res = await rp(deps, `/status/${s.run_id}`, { method: 'GET', timeoutMs: 20_000 });
            if (res.status === 404) return { kind: 'fail', message: 'The 3D engine no longer knows this job. Your credits were returned; try again.' };
            if (!res.ok) throw new Error(`status ${res.status}`);
            data = await res.json();
          } catch {
            // A hiccup while asking: the job is still there, so ask again on the next run.
            return { kind: 'continue', step: 'poll', stepState: s, state: 'processing', stage: 'Checking on the 3D engine', progress: Number(s.progress ?? 0.15) };
          }
          const status = String(data?.status ?? '');
          if (status === 'COMPLETED') {
            if (data.output?.error) return afterWorkerError(s, data.output.error, job.attempt);
            return { kind: 'continue', step: 'save', stepState: s, state: 'processing', stage: 'Checking and saving the model', progress: 0.9 };
          }
          if (['FAILED', 'CANCELLED', 'TIMED_OUT'].includes(status)) {
            return afterWorkerError(s, data.output?.error ?? data.error ?? `The 3D engine job ${status.toLowerCase().replace('_', ' ')}.`, job.attempt);
          }
          const working = status === 'IN_PROGRESS';
          if (status === 'IN_QUEUE') {
            const stuck = await stuckInQueue(deps, ctx, s, now);
            if (stuck) return stuck;
          }
          const startedAt = working ? Number(s.started_at ?? now()) : undefined;
          const progress = working ? Math.min(0.85, 0.3 + ((now() - startedAt!) / 200_000) * 0.55) : Math.min(0.28, 0.12 + ((now() - Number(s.sent_at ?? now())) / 360_000) * 0.16);
          if (now() >= until) {
            return {
              kind: 'continue', step: 'poll', stepState: { ...s, ...(working ? { started_at: startedAt } : {}), progress }, state: 'processing',
              stage: working ? 'Building the 3D model (about 3 minutes)' : 'Waiting for a GPU (the first run after a quiet spell takes about 5 minutes)', progress,
            };
          }
          if (working && s.started_at === undefined) s.started_at = startedAt;
          await sleepOf(deps)(Math.min(5_000, Math.max(250, until - now())));
        }
      }

      case 'save':
        return await save(job, ctx, deps, s);

      default:
        return { kind: 'fail', message: `Unknown step "${job.step}".` };
    }
  },
};

/**
 * A job still IN_QUEUE: after QUEUE_CHECK_MS, look at the endpoint's workers. When none has been starting or running for
 * NO_WORKER_MS (RunPod stops starting workers when the account has no money; or no GPU is free), cancel the job at RunPod,
 * pause ARO 3D and fail the job (credits back) instead of waiting out the 45-minute deadline. Notes go into `s`.
 */
async function stuckInQueue(deps: Model3dDeps, ctx: JobContext, s: Record<string, any>, now: () => number): Promise<StepResult | null> {
  if (now() - Number(s.sent_at ?? now()) < QUEUE_CHECK_MS || now() - Number(s.health_at ?? 0) < HEALTH_EVERY_MS) return null;
  s.health_at = now();
  const h = await endpointHealth(deps.base, deps.key, deps.fetchImpl);
  if (!h) return null; // can't tell: keep waiting (the deadline still applies)
  if (liveWorkers(h) > 0) {
    delete s.no_worker_since;
    return null;
  }
  s.no_worker_since = Number(s.no_worker_since ?? now());
  if (now() - s.no_worker_since < NO_WORKER_MS) return null;
  try {
    await rp(deps, `/cancel/${s.run_id}`, { method: 'POST', timeoutMs: 15_000 });
  } catch { /* it expires at RunPod anyway (ttl) */ }
  const balance = await runpodBalance(deps.key, deps.fetchImpl);
  await ctx.onOutage?.(SERVICE_3D, 'no GPU worker could start for a queued 3D job', {
    workers: h.workers, queued: h.jobs.inQueue, ...(balance !== null ? { balance_usd: balance } : {}),
  });
  return { kind: 'fail', message: STUCK_MESSAGE };
}

/** Waits for the clean-up, keeps ARO's copy, and checks it is the same object with nobody left in it. */
async function cleanWait(job: { id: string; userId: string; attempt: number }, ctx: JobContext, deps: Model3dDeps, s: Record<string, any>, path: string): Promise<StepResult> {
  const now = deps.now ?? Date.now;
  const until = now() + Math.max(2_000, Math.min(60_000, ctx.timeLeft() - 45_000));
  const stage = `Removing ${(s.clean_why ?? ['the background']).join(' and ')} from the photo`;
  for (;;) {
    const st = await editStatus(deps.photoAi!, s.edit_id).catch(() => ({ state: 'working' as const }));
    if (st.state === 'failed') return afterClean(s, job.attempt, path, null);
    if (st.state === 'done') {
      let cleaned: Uint8Array;
      try {
        cleaned = await fetchImage(st.url, deps.fetchImpl);
      } catch {
        return { kind: 'continue', step: 'clean', stepState: s, state: 'processing', stage, progress: 0.12 };
      }
      const info = await describe(cleaned);
      if (!info) return afterClean(s, job.attempt, path, null);
      const cleanPath = pathsFor(job).cleanPhoto;
      await ctx.storage!.upload(BUCKET, cleanPath, cleaned, info.content_type);
      const original = (await ctx.storage!.download(BUCKET, path, MAX_PHOTO_BYTES)).body;
      try {
        const { check, cost } = await checkCleaned(deps.photoAi!, dataUrl(original, s.image.content_type), dataUrl(cleaned, info.content_type), Math.max(20_000, ctx.timeLeft() - 15_000), false);
        const next = { ...s, prep_cost: Number(s.prep_cost ?? 0) + st.cost + cost, clean_check: check };
        const out = decideClean(check, s.report);
        if ('refuse' in out) return { kind: 'fail', message: out.refuse };
        if (out.use === 'clean') return toSend({ ...next, photo: { path: cleanPath, ...info }, cleaned: true }, job.attempt, 'Photo cleaned; starting the 3D engine');
        return afterClean(next, job.attempt, path, check.problems);
      } catch (err) {
        return { kind: 'retry', message: `ARO could not check the cleaned photo: ${err instanceof Error ? err.message : err}` };
      }
    }
    if (now() >= until) return { kind: 'continue', step: 'clean', stepState: s, state: 'processing', stage, progress: 0.11 };
    await sleepOf(deps)(Math.min(3_000, Math.max(250, until - now())));
  }
}

/** The clean-up did not work out: people must never reach the 3D engine; a busy background alone is something it can cut out. */
function afterClean(s: Record<string, any>, attempt: number, path: string, problems: string[] | null): StepResult {
  const report = s.report as PhotoReport;
  if (report.people_count > 0) {
    return {
      kind: 'fail',
      message: `ARO could not cleanly remove the people from this photo, and ARO 3D never models people, so you were not charged. Take a photo of the ${report.subject} with nobody in or around it.`,
    };
  }
  return toSend({ ...s, photo: { path, ...s.image }, cleaned: false, clean_problems: problems ?? [] }, attempt, 'Starting the 3D engine with your photo');
}

async function save(job: { id: string; userId: string; attempt: number; input: Record<string, any> }, ctx: JobContext, deps: Model3dDeps, s: Record<string, any>): Promise<StepResult> {
  let data: any;
  try {
    const res = await rp(deps, `/status/${s.run_id}`, { method: 'GET', timeoutMs: 60_000 });
    if (res.status === 404) return { kind: 'fail', message: 'The finished model expired before it was saved. Your credits were returned; try again.' };
    if (!res.ok) throw new Error(`status ${res.status}`);
    data = await res.json();
  } catch {
    return { kind: 'continue', step: 'save', stepState: s, state: 'processing', stage: 'Fetching the finished model', progress: 0.9 };
  }
  const out = data?.output;
  if (data?.status !== 'COMPLETED' || !out || typeof out !== 'object') return { kind: 'fail', message: 'The finished model expired before it was saved. Your credits were returned.' };
  if (out.error) return afterWorkerError(s, out.error, job.attempt);
  // The checks (docs/integration/corebridge.md 3.4): a real model, every file exactly as the worker described it.
  if (out.ok !== true) return { kind: 'fail', message: 'The 3D engine did not report a finished model.' };
  if (out.engine?.test_double !== false) return { kind: 'fail', message: 'The 3D engine returned a test stand-in instead of an AI model; it was not saved.' };
  const files: Record<string, Uint8Array> = {};
  // views: the worker's 2x2 sheet of the textured model from the front, right, back and left (optional, newer workers)
  for (const role of ['glb', 'thumbnail', 'report', 'views']) {
    const b64 = out.inline_files?.[role];
    if (typeof b64 !== 'string') continue;
    const bytes = fromBase64(b64);
    const want = Array.isArray(out.files) ? out.files.find((f: any) => f?.role === role) : null;
    if (!bytes || !want || bytes.length !== want.bytes || (await sha256Hex(bytes)) !== want.sha256) {
      return { kind: 'fail', message: `The model's ${role} did not match its checksum, so it was not saved. Your credits were returned.` };
    }
    files[role] = bytes;
  }
  if (!files.glb || String.fromCharCode(...files.glb.subarray(0, 4)) !== 'glTF') return { kind: 'fail', message: 'The 3D engine did not return a valid GLB model.' };
  // A separate ground disc under the object is removed from every detail level (model3d_glb.ts); nothing else changes.
  let ground: Record<string, number> = {};
  let glb = files.glb;
  try {
    ({ glb, removed: ground } = removeGroundPieces(files.glb));
  } catch { /* an unexpected layout: the worker's file is saved as it is */ }
  const isPng = (b?: Uint8Array) => !!b && b[0] === 0x89 && b[1] === 0x50;
  const thumb = isPng(files.thumbnail) ? files.thumbnail : undefined;
  const views = isPng(files.views) ? files.views : undefined;
  let report: any = {};
  try {
    report = files.report ? JSON.parse(new TextDecoder().decode(files.report)) : {};
  } catch { /* the model is still good */ }

  // ARO looks at the finished model next to the photo. A poor one is made again (once); never charged for if still poor.
  let review: (ModelReview & { verdict: ReviewVerdict }) | null = null;
  if (deps.photoAi && thumb) {
    try {
      const used = (await ctx.storage!.download(BUCKET, chosenPhoto(s, photoPath(job.input)), 12_000_000)).body;
      const r = await reviewModel(deps.photoAi, dataUrl(used, s.photo?.content_type ?? s.image?.content_type ?? 'image/jpeg'), dataUrl(thumb, 'image/png'), Math.max(20_000, ctx.timeLeft() - 25_000), false);
      review = { ...r.review, verdict: r.verdict };
      s = { ...s, prep_cost: Number(s.prep_cost ?? 0) + r.cost, reviews: [...(s.reviews ?? []), review] };
    } catch { /* the review is a bonus: without it the model is saved as checked by the worker */ }
  }
  if (review?.verdict === 'poor') {
    if (Number(s.runs ?? 1) < MAX_RUNS) return newRun(s, job.attempt, "The first model didn't match your photo well enough; making another");
    return {
      kind: 'fail',
      message: 'ARO made the model twice, but neither matched your photo well enough, so it was not saved and you were not charged. ' +
        'A photo from a front corner, with the whole object in view and good light, usually works best.',
    };
  }

  const paths = pathsFor(job);
  await ctx.storage!.upload(BUCKET, paths.glb, glb, 'model/gltf-binary');
  if (thumb) await ctx.storage!.upload(BUCKET, paths.thumbnail, thumb, 'image/png');
  if (views) await ctx.storage!.upload(BUCKET, paths.views, views, 'image/png');
  if (files.report) await ctx.storage!.upload(BUCKET, paths.report, files.report, 'application/json');

  const v = out.validation ?? report.validation ?? {};
  const category = String(s.category ?? job.input.category);
  const settings = settingsFor(job.input, Number(s.runs ?? 1), s.category);
  const gpuSeconds = Number(out.stats?.total_s) || undefined;
  if (gpuSeconds) ctx.onUsage?.({ model: 'aro-3d-1.0', servedBy: 'runpod', latencyMs: Math.round(gpuSeconds * 1000) });
  const meta = {
    engine: MODEL3D_ENGINE_NAME, built_on: MODEL3D_BUILT_ON, engine_version: out.engine?.version ?? null,
    category, preset: settings.preset, texture_resolution: settings.texture_resolution, target_faces: settings.target_faces,
    sizes_given_m: { length: settings.length_m ?? null, width: settings.width_m ?? null, height: settings.height_m ?? null },
    extents_m: report.final_extents_m ?? null,
    checks: { status: v.status ?? null, overall: v.overall ?? null, critical_failures: v.critical_failures ?? null, major_failures: v.major_failures ?? null },
    needs_human: Array.isArray(report.needs_human) ? report.needs_human.slice(0, 20) : [],
    thumbnail_path: thumb ? paths.thumbnail : null, views_path: views ? paths.views : null, report_path: files.report ? paths.report : null, photo_path: photoPath(job.input),
    not_returned: Array.isArray(out.not_returned) ? out.not_returned : [], gpu_seconds: gpuSeconds ?? null,
    photo_check: s.report
      ? { subject: s.report.subject, people_removed: s.cleaned ? Number(s.report.people_count) : 0, background_removed: s.cleaned === true, clean_photo_path: s.cleaned ? s.photo.path : null }
      : null,
    review: review ? { score: review.score, verdict: review.verdict, problems: review.problems } : null,
    ground_removed_triangles: Object.values(ground).reduce((a, b) => a + b, 0),
    runs: Number(s.runs ?? 1), prep_cost_usd: Math.round(Number(s.prep_cost ?? 0) * 10000) / 10000,
    // Tencent community licence: outputs may not be used to improve other AI models.
    training_allowed: false, label: 'Made with ARO 3D',
  };
  const title = (typeof job.input.title === 'string' && job.input.title.trim() ? job.input.title.trim() : `${CATEGORIES[category]} 3D model`).slice(0, 120);
  return {
    kind: 'done',
    output: {
      summary: `${title}: a game-ready 3D model (GLB, ${(glb.length / 1e6).toFixed(1)} MB) with detail levels and collision.`,
      storage_path: paths.glb, thumbnail_path: meta.thumbnail_path, engine: MODEL3D_ENGINE_NAME, checks: meta.checks,
      photo_check: meta.photo_check, review: meta.review,
    },
    asset: {
      kind: 'model3d', title,
      version: {
        storage_bucket: BUCKET, storage_path: paths.glb, mime: 'model/gltf-binary', bytes: glb.length, sha256: await sha256Hex(glb), meta,
        prompt: typeof job.input.prompt === 'string' ? job.input.prompt.slice(0, 8000) : undefined,
      },
    },
  };
}
