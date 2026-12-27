// image.generate — ARO Image 1.0: a picture from a description, or an edit of the user's own photos, in the Library.
//
//   check  a few words refuse at once; then a model checks the request (and looks at the photos to edit) and writes it
//          out as a detailed English prompt (image_safety.ts). Refused requests cost nothing.
//   send   POST the prompt, the photos (short-lived signed links) and a one-time upload link to the ARO Image worker
//          (RunPod Serverless, FLUX.2 [klein] 4B, infra/image_worker/handler.py); keep the run id
//   poll   wait for the GPU: a warm worker takes a few seconds, a cold start a few minutes
//   save   check the PNG the worker uploaded (size, SHA-256, PNG header), let the vision model look at it, and save it
//          as an image asset; an image that broke the rules is deleted and the credits come back
//
// FLUX.2 [klein] 4B is Black Forest Labs' Apache-2.0 open model (commercial use allowed). Every image carries ARO's
// invisible watermark with this job's tag, and PNG fields saying it was made by AI.
//
// image.best is ARO Image 2.0: the same steps, checks and money rules on its own endpoint (infra/image_worker/best.py). A new
// picture of about 4 megapixels, laid out by HiDream-O1-Image and finished by FLUX.2 [klein]; it doesn't edit photos.
//
// Money rule: a /run that may have reached RunPod is never sent again (a second send pays twice). When ARO cannot tell
// whether it was received, the job fails and the credits come back.

import type { JobContext, JobEngine, StepResult } from './engines.ts';
import { dataUrl, type PhotoAiDeps, photoAiFromEnv } from './model3d_photo.ts';
import { sha256Hex, sniffImage, workerError } from './model3d_engine.ts';
import { endpointHealth, liveWorkers, runpodBalance, SERVICE_IMAGE, SERVICE_IMAGE_BEST, stuckMessage } from '../_shared/gpu_status.ts';
import { inspectPicture } from '../_shared/vision/image_info.ts';
import { canDecode, decodePicture, encodePicture } from '../_shared/vision/pixels.ts';
import { outputProblem, quickRefusal, refusalFor, reviewOutput, reviewRequest } from '../_shared/image_safety.ts';

export const IMAGE_ENGINE_NAME = 'ARO Image 1.0';
export const IMAGE_MODEL = 'FLUX.2 [klein] 4B (Black Forest Labs, Apache-2.0)';
export const IMAGE_BEST_NAME = 'ARO Image 2.0';
export const IMAGE_BEST_MODEL = 'HiDream-O1-Image-Dev-2604 (HiDream.ai, MIT) and FLUX.2 [klein] 4B (Black Forest Labs, Apache-2.0)';
const BUCKET = 'aro-assets';
/** Credits per image (aro_engines.credits; the plan shows the real price). */
export const IMAGE_CREDITS = 10;
export const IMAGE_BEST_CREDITS = 20;
/** Characters in the user's own words; the check turns them into at most MAX_PROMPT_EN for the model. */
export const MAX_PROMPT = 4000;
export const MAX_REFERENCES = 4;
const MAX_REFERENCE_BYTES = 12_000_000;
const MAX_IMAGE_BYTES = 20_000_000;
/** New runs after a retryable worker error (each one costs GPU time). */
const MAX_RUNS = 2;
const MAX_BUSY = 3;
export const QUEUE_CHECK_MS = 150_000;
const HEALTH_EVERY_MS = 30_000;
export const NO_WORKER_MS = 240_000;

/** Picture shapes and the size of an edit: width x height, multiples of 16, about one to 1.1 megapixels. */
export const SHAPES: Record<string, { width: number; height: number; label: string }> = {
  square: { width: 1024, height: 1024, label: 'Square (1:1)' },
  portrait: { width: 864, height: 1152, label: 'Portrait (3:4)' },
  landscape: { width: 1152, height: 864, label: 'Landscape (4:3)' },
  wide: { width: 1344, height: 768, label: 'Wide (16:9)' },
  tall: { width: 768, height: 1344, label: 'Tall (9:16)' },
};

/**
 * New pictures are drawn larger (1.3 to 1.6 megapixels) and in 8 steps instead of 4: in the comparison of 27 December
 * 2026 that, with a longer description, was the difference between a flat and a detailed picture (docs/ARO_IMAGE.md).
 */
const DRAW_SIZES: Record<string, { width: number; height: number }> = {
  square: { width: 1248, height: 1248 },
  portrait: { width: 1088, height: 1440 },
  landscape: { width: 1440, height: 1088 },
  wide: { width: 1536, height: 864 },
  tall: { width: 864, height: 1536 },
};
/** ARO Image 2.0: the sizes HiDream-O1-Image was made for (best.py SIZES). */
const BEST_SIZES: Record<string, { width: number; height: number }> = {
  square: { width: 2048, height: 2048 },
  portrait: { width: 1728, height: 2304 },
  landscape: { width: 2304, height: 1728 },
  wide: { width: 2560, height: 1440 },
  tall: { width: 1440, height: 2560 },
};
const BEST_STEPS = 28;
const DRAW_STEPS = 8;
const EDIT_STEPS = 4;

/** A shape named in a request ("a wide banner", "phone wallpaper", "Instagram story"), if any. */
export function shapeFromText(text: string): string | undefined {
  const t = text.toLowerCase();
  if (/\b(story|stories|reel|tiktok|phone wallpaper|mobile wallpaper|9:16|vertical|tall)\b/.test(t)) return 'tall';
  if (/\b(banner|cover photo|youtube thumbnail|thumbnail|desktop wallpaper|16:9|widescreen|wide|cinematic|header)\b/.test(t)) return 'wide';
  if (/\b(portrait|poster|flyer|3:4|book cover|a4)\b/.test(t)) return 'portrait';
  if (/\b(landscape|4:3)\b/.test(t)) return 'landscape';
  if (/\b(square|1:1|profile picture|avatar|instagram post|logo|icon)\b/.test(t)) return 'square';
  // A long description, or a named wide view, is a scene with many things in it: they need room side by side.
  if (/\b(panorama|panoramic|cityscape|skyline|scenery|mansion|palace|landscape)\b/.test(t) || t.split(/\s+/).length > 60) return 'landscape';
  return undefined;
}

/** A new shape asked for in an edit ("make it 16:9", "crop it for my Instagram story"). Words that only name the photo don't count. */
export function editShapeFromText(text: string): string | undefined {
  const t = text.toLowerCase();
  const use = (names: string) => new RegExp(String.raw`\b(for|as|into|to)\s+(an?|my|our|the)?\s*([\w-]+\s+){0,2}?(${names})\b`).test(t);
  if (/\b(9:16|vertical)\b/.test(t) || use('story|stories|reel|tiktok|phone wallpaper|mobile wallpaper')) return 'tall';
  if (/\b(16:9|widescreen)\b/.test(t) || use('banner|cover photo|thumbnail|desktop wallpaper|header')) return 'wide';
  if (/\b(1:1|square)\b/.test(t) || use('profile picture|avatar|instagram post')) return 'square';
  if (/\b3:4\b/.test(t) || use('poster|flyer|book cover')) return 'portrait';
  if (/\b4:3\b/.test(t)) return 'landscape';
  return undefined;
}

const PIXELS = 1024 * 1024;
const [SHORTEST, LONGEST] = [256, 1536];

/** The size for an edit: the photo's own shape at about one megapixel, in steps of 16 as the model needs. */
export function sizeOfPhoto(width: number, height: number): { width: number; height: number } | undefined {
  if (!(width > 0 && height > 0)) return undefined;
  const ratio = Math.max(PIXELS / LONGEST ** 2, Math.min(LONGEST ** 2 / PIXELS, width / height));
  const side = (v: number) => Math.max(SHORTEST, Math.min(LONGEST, Math.round(v / 16) * 16));
  return { width: side(Math.sqrt(PIXELS * ratio)), height: side(Math.sqrt(PIXELS / ratio)) };
}

export type ImageDeps = {
  /** https://api.runpod.ai/v2/<endpoint id> */
  base: string;
  key: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** The vision model that checks requests, photos and finished images (Kimi K2.6, RunPod Public Endpoint). */
  photoAi?: PhotoAiDeps;
};

/** ARO_IMAGE_ENDPOINT_ID (or ARO_IMAGE_URL), for ARO Image 2.0 ARO_IMAGE_BEST_ENDPOINT_ID (or ARO_IMAGE_BEST_URL), and a RunPod key: ARO_IMAGE_RUNPOD_API_KEY, else the key ARO already uses. */
export function imageFromEnv(env: (name: string) => string | undefined, fetchImpl?: typeof fetch, best = false): ImageDeps | undefined {
  const name = best ? 'ARO_IMAGE_BEST' : 'ARO_IMAGE';
  const id = env(`${name}_ENDPOINT_ID`)?.trim();
  const url = env(`${name}_URL`)?.trim().replace(/\/+$/, '');
  const base = url || (id && /^[a-z0-9]{6,40}$/i.test(id) ? `https://api.runpod.ai/v2/${id}` : '');
  const key = env('ARO_IMAGE_RUNPOD_API_KEY')?.trim() || env('ARO_3D_RUNPOD_API_KEY')?.trim() || env('SANDBOX_API_KEY')?.trim() ||
    env('ARO_MODEL_API_KEY')?.trim() || '';
  return base && key ? { base, key, fetchImpl, photoAi: photoAiFromEnv(env, key, fetchImpl) } : undefined;
}

/** Chat proposes image plans only when the image endpoint is configured. */
export function imageEnabled(env: (name: string) => string | undefined, best = false): boolean {
  const name = best ? 'ARO_IMAGE_BEST' : 'ARO_IMAGE';
  return !!(env(`${name}_ENDPOINT_ID`)?.trim() || env(`${name}_URL`)?.trim());
}

export function pathFor(job: { id: string; userId: string }) {
  return `${job.userId}/images/${job.id}/image.png`;
}

/** ARO Image 2.0's small copy for screens (the PNG is about 10 MB). */
export function previewFor(job: { id: string; userId: string }) {
  return `${job.userId}/images/${job.id}/preview.jpg`;
}

/** The watermark tag: the first 4 bytes of SHA-256(job id), so an image can be traced back to its job. */
export async function tagFor(jobId: string): Promise<string> {
  return (await sha256Hex(new TextEncoder().encode(jobId))).slice(0, 8);
}

function references(input: Record<string, any>): string[] {
  return Array.isArray(input.reference_paths) ? input.reference_paths.filter((p: unknown) => typeof p === 'string') : [];
}

/** The user's own file: a path in their folder, no tricks. */
function ownPath(path: string, userId: string): boolean {
  return path.startsWith(`${userId}/`) && !path.includes('..') && !path.includes('//') && path.length <= 500;
}

export function sizeFor(input: Record<string, any>, best = false): { width: number; height: number } {
  const shape = typeof input.shape === 'string' && input.shape in SHAPES ? input.shape : 'square';
  return best ? BEST_SIZES[shape] : references(input).length ? SHAPES[shape] : DRAW_SIZES[shape];
}

const stepsFor = (input: Record<string, any>) => references(input).length ? EDIT_STEPS : DRAW_STEPS;

async function rp(deps: ImageDeps, path: string, init: RequestInit & { timeoutMs: number }): Promise<Response> {
  const { timeoutMs, ...rest } = init;
  return await (deps.fetchImpl ?? fetch)(`${deps.base}${path}`, {
    ...rest,
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${deps.key}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

const sleepOf = (deps: ImageDeps) => deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

function toSend(s: Record<string, any>, attempt: number, stage = 'Starting the image engine'): StepResult {
  const { run_id: _r, sent_at: _s, started_at: _t, progress: _p, ...rest } = s;
  return { kind: 'continue', step: 'send', stepState: { ...rest, runs: Number(s.runs ?? 0) + 1, send_attempt: attempt }, state: 'processing', stage, progress: 0.2 };
}

function afterWorkerError(s: Record<string, any>, raw: unknown, attempt: number): StepResult {
  const e = workerError(raw);
  if (e.retryable && Number(s.runs ?? 1) < MAX_RUNS) return toSend({ ...s, seed: Number(s.seed) + 1 }, attempt, 'The image engine stopped; trying again');
  return { kind: 'fail', message: `The image could not be made: ${e.message} Your credits were returned.` };
}

const imageEngine = (best: boolean): JobEngine => ({
  id: best ? 'image.best' : 'image.generate',
  firstStep: 'check',
  validate(input) {
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
    if (!prompt) return 'Describe the image you want.';
    if (prompt.length > MAX_PROMPT) return `The description is longer than ${MAX_PROMPT} characters.`;
    if (input.shape !== undefined && !(typeof input.shape === 'string' && (input.shape in SHAPES || input.shape === 'photo'))) return `The shape must be one of: ${Object.keys(SHAPES).join(', ')}.`;
    if (input.seed !== undefined && !(Number.isInteger(input.seed) && input.seed >= 0 && input.seed < 2 ** 31 - 8)) return 'The seed must be a whole number.';
    if (best && references(input).length) return 'Best quality is for new pictures. Edit photos with the standard quality.';
    if (input.reference_paths !== undefined) {
      const refs = input.reference_paths;
      if (!Array.isArray(refs) || refs.length > MAX_REFERENCES || refs.some((p: unknown) => typeof p !== 'string' || p.length > 500 || p.includes('..'))) {
        return `Attach at most ${MAX_REFERENCES} photos to edit.`;
      }
    }
    return null;
  },

  async step(job, ctx): Promise<StepResult> {
    const deps = best ? ctx.imageBest : ctx.image;
    if (!deps || !ctx.storage) return { kind: 'fail', message: "ARO Image isn't set up on this server yet." };
    const s = job.stepState;
    const refs = references(job.input);
    if (refs.some((p) => !ownPath(p, job.userId))) return { kind: 'fail', message: 'A photo to edit is not in your files.' };
    const prompt = String(job.input.prompt ?? '').trim();

    switch (job.step || 'check') {
      case 'check': {
        const quick = quickRefusal(prompt);
        if (quick) return { kind: 'fail', message: quick.message, output: { refused: quick.category } };
        let own: { width: number; height: number } | undefined;
        const photos: { path: string; sha256: string; bytes: number; content_type: string; url: string }[] = [];
        for (const path of refs) {
          let body: Uint8Array;
          try {
            body = (await ctx.storage.download(BUCKET, path, MAX_REFERENCE_BYTES)).body;
          } catch (err) {
            return { kind: 'fail', message: `A photo to edit could not be read: ${err instanceof Error ? err.message : err}` };
          }
          const type = sniffImage(body);
          if (!type) return { kind: 'fail', message: 'Photos to edit must be PNG, JPEG or WebP images.' };
          // A phone photo stored on its side is turned upright first: the image model ignores the note that says so.
          const info = inspectPicture(body);
          let use = { path, body, type };
          let size = typeof info === 'string' ? undefined : { width: info.width, height: info.height };
          if (typeof info !== 'string') {
            if (info.orientation > 1 && canDecode(info)) {
              try {
                const pixels = decodePicture(body, info);
                const upright = encodePicture(pixels);
                const to = `${job.userId}/images/${job.id}/photo-${photos.length + 1}.jpg`;
                await ctx.storage.upload(BUCKET, to, upright, 'image/jpeg');
                use = { path: to, body: upright, type: 'image/jpeg' };
                size = { width: pixels.width, height: pixels.height };
              } catch (err) {
                console.warn('image: a photo could not be turned upright', err instanceof Error ? err.message : err);
              }
            }
          }
          if (size) own ??= sizeOfPhoto(size.width, size.height);
          photos.push({ path: use.path, sha256: await sha256Hex(use.body), bytes: use.body.length, content_type: use.type, url: dataUrl(use.body, use.type) });
        }
        let review;
        let cost = 0;
        try {
          ({ review, cost } = await reviewRequest(
            { photoAi: deps.photoAi, endpoints: ctx.endpoints, fetchImpl: ctx.fetchImpl ?? deps.fetchImpl },
            prompt, photos.map((p) => p.url), Math.max(15_000, ctx.timeLeft() - 15_000), best,
          ));
        } catch (err) {
          return { kind: 'retry', message: `ARO could not check the request: ${err instanceof Error ? err.message : err}` };
        }
        if (!review.allowed) return { kind: 'fail', message: refusalFor(review), output: { refused: review.category } };
        const seed = Number.isInteger(job.input.seed) ? job.input.seed : Math.floor(Math.random() * (2 ** 31 - 16));
        return toSend({
          prompt_en: review.prompt_en, title: review.title, seed, check_cost: cost,
          photos: photos.map(({ url: _u, ...p }) => p), runs: 0, busy: 0,
          ...(best ? { photo: review.photo, people: review.people } : {}),
          // Without a chosen shape, an edit keeps the (first) photo's own.
          ...(own && !(job.input.shape in SHAPES) ? { size: own } : {}),
        }, job.attempt, 'Starting the image engine');
      }

      case 'send': {
        if (s.send_attempt !== job.attempt) {
          return { kind: 'fail', message: 'ARO lost track of the image engine while starting it, so it was not started twice. Your credits were returned; try again.' };
        }
        const size = s.size ?? sizeFor(job.input, best);
        let upload: string;
        let preview = '';
        const reference_urls: string[] = [];
        try {
          upload = await ctx.storage.signedUploadUrl(BUCKET, pathFor(job));
          if (best) preview = await ctx.storage.signedUploadUrl(BUCKET, previewFor(job));
          for (const p of s.photos ?? []) reference_urls.push(await ctx.storage.signedDownloadUrl(BUCKET, p.path, 1800));
        } catch (err) {
          // Nothing was sent yet, but a retry would look like a lost send: stop here instead (credits back).
          return { kind: 'fail', message: `ARO could not prepare the files, so the image was not started. Your credits were returned; try again. (${err instanceof Error ? err.message : err})` };
        }
        const body = {
          input: best ? {
            mode: 'best', prompt: s.prompt_en, width: size.width, height: size.height, seed: s.seed, photo: s.photo !== false, people: s.people ?? [],
            upload_urls: [upload], preview_url: preview, tag: await tagFor(job.id),
          } : {
            mode: 'generate', prompt: s.prompt_en, width: size.width, height: size.height, count: 1, steps: stepsFor(job.input), seed: s.seed,
            reference_urls, upload_urls: [upload], tag: await tagFor(job.id),
          },
          policy: { executionTimeout: 600_000, ttl: 1_800_000 },
        };
        let res: Response;
        try {
          res = await rp(deps, '/run', { method: 'POST', body: JSON.stringify(body), timeoutMs: 30_000 });
        } catch {
          return { kind: 'fail', message: 'ARO could not confirm that the image engine received the request, so it did not send it again. Your credits were returned; try again.' };
        }
        const data = await res.json().catch(() => null);
        if (res.ok && typeof data?.id === 'string' && /^[A-Za-z0-9-]{8,80}$/.test(data.id)) {
          return {
            kind: 'continue', step: 'poll', stepState: { ...s, run_id: data.id, sent_at: (deps.now ?? Date.now)() }, state: 'processing',
            stage: 'Waiting for a GPU', progress: 0.3,
          };
        }
        if (res.status === 429) {
          const busy = Number(s.busy ?? 0) + 1;
          if (busy > MAX_BUSY) return { kind: 'fail', message: 'The image engine is busy right now. Your credits were returned; try again in a few minutes.' };
          await sleepOf(deps)(Math.max(0, Math.min(10_000, ctx.timeLeft() - 30_000)));
          return { kind: 'continue', step: 'send', stepState: { ...s, busy }, stage: 'The image engine is busy; asking again', progress: 0.25 };
        }
        if (res.status >= 500 || res.ok) {
          return { kind: 'fail', message: 'ARO could not confirm that the image engine received the request, so it did not send it again. Your credits were returned; try again.' };
        }
        return { kind: 'fail', message: `The image engine refused the request (${res.status}). Your credits were returned.` };
      }

      case 'poll': {
        if (typeof s.run_id !== 'string') return { kind: 'fail', message: 'ARO lost track of the image engine. Your credits were returned.' };
        const now = deps.now ?? Date.now;
        const until = now() + Math.max(2_000, Math.min(90_000, ctx.timeLeft() - 15_000));
        for (;;) {
          let data: any;
          try {
            const res = await rp(deps, `/status/${s.run_id}`, { method: 'GET', timeoutMs: 20_000 });
            if (res.status === 404) return { kind: 'fail', message: 'The image engine no longer knows this job. Your credits were returned; try again.' };
            if (!res.ok) throw new Error(`status ${res.status}`);
            data = await res.json();
          } catch {
            return { kind: 'continue', step: 'poll', stepState: s, state: 'processing', stage: 'Checking on the image engine', progress: Number(s.progress ?? 0.4) };
          }
          const status = String(data?.status ?? '');
          if (status === 'COMPLETED') {
            if (data.output?.error) return afterWorkerError(s, data.output.error, job.attempt);
            return { kind: 'continue', step: 'save', stepState: { ...s, result: data.output ?? null }, state: 'processing', stage: 'Checking the image', progress: 0.85 };
          }
          if (['FAILED', 'CANCELLED', 'TIMED_OUT'].includes(status)) {
            return afterWorkerError(s, data.output?.error ?? data.error ?? `The image engine job ${status.toLowerCase().replace('_', ' ')}.`, job.attempt);
          }
          const working = status === 'IN_PROGRESS';
          if (status === 'IN_QUEUE') {
            const stuck = await stuckInQueue(deps, ctx, s, now, best ? SERVICE_IMAGE_BEST : SERVICE_IMAGE);
            if (stuck) return stuck;
          }
          const progress = working ? 0.7 : Math.min(0.6, 0.3 + ((now() - Number(s.sent_at ?? now())) / 240_000) * 0.3);
          if (now() >= until) {
            return {
              kind: 'continue', step: 'poll', stepState: { ...s, progress }, state: 'processing',
              stage: working ? 'Drawing the image' : 'Waiting for a GPU (the first image after a quiet spell takes a few minutes)', progress,
            };
          }
          await sleepOf(deps)(Math.min(working ? 1_500 : 4_000, Math.max(250, until - now())));
        }
      }

      case 'save':
        return await save(job, ctx, deps, s, best);

      default:
        return { kind: 'fail', message: `Unknown step "${job.step}".` };
    }
  },
});

export const imageGenerate = imageEngine(false);
export const imageBest = imageEngine(true);

/** A job still IN_QUEUE with no worker starting for NO_WORKER_MS: cancel it at RunPod, pause ARO Image, credits back. */
async function stuckInQueue(deps: ImageDeps, ctx: JobContext, s: Record<string, any>, now: () => number, service: string): Promise<StepResult | null> {
  if (now() - Number(s.sent_at ?? now()) < QUEUE_CHECK_MS || now() - Number(s.health_at ?? 0) < HEALTH_EVERY_MS) return null;
  s.health_at = now();
  const h = await endpointHealth(deps.base, deps.key, deps.fetchImpl);
  if (!h) return null;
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
  await ctx.onOutage?.(service, 'no GPU worker could start for a queued image job', {
    workers: h.workers, queued: h.jobs.inQueue, ...(balance !== null ? { balance_usd: balance } : {}),
  });
  return { kind: 'fail', message: stuckMessage(service) };
}

async function save(
  job: { id: string; userId: string; attempt: number; input: Record<string, any> }, ctx: JobContext, deps: ImageDeps, s: Record<string, any>, best: boolean,
): Promise<StepResult> {
  const out = s.result;
  const info = Array.isArray(out?.images) ? out.images[0] : null;
  if (!info || typeof info.sha256 !== 'string' || !Number.isInteger(info.bytes)) {
    return { kind: 'fail', message: 'The image engine did not report a finished image. Your credits were returned.' };
  }
  const path = pathFor(job);
  const files = best ? [path, previewFor(job)] : [path];
  let png: Uint8Array;
  /** What ARO looks at: the picture itself, or the small copy made from it. */
  let look: Uint8Array;
  try {
    png = (await ctx.storage!.download(BUCKET, path, MAX_IMAGE_BYTES)).body;
    look = best ? (await ctx.storage!.download(BUCKET, files[1], MAX_IMAGE_BYTES)).body : png;
  } catch {
    return { kind: 'retry', message: 'ARO could not read the finished image yet.' };
  }
  if (
    sniffImage(png) !== 'image/png' || png.length !== info.bytes || (await sha256Hex(png)) !== info.sha256 ||
    (best && (sniffImage(look) !== 'image/jpeg' || (await sha256Hex(look)) !== out.preview?.sha256))
  ) {
    await ctx.storage!.remove(BUCKET, files).catch(() => {});
    return { kind: 'fail', message: "The finished image didn't match what the engine reported, so it was not saved. Your credits were returned." };
  }

  // ARO looks at the image before anyone sees it. If it can't look, the job is tried again later (never shown unchecked).
  let outputCost = 0;
  if (!deps.photoAi) {
    await ctx.storage!.remove(BUCKET, files).catch(() => {});
    return { kind: 'fail', message: 'ARO could not check the finished image on this server, so it was not shown. Your credits were returned.' };
  }
  {
    try {
      const { review, cost } = await reviewOutput(deps.photoAi, dataUrl(look, best ? 'image/jpeg' : 'image/png'), Math.max(15_000, ctx.timeLeft() - 15_000));
      outputCost = cost;
      const problem = outputProblem(review);
      if (problem) {
        await ctx.storage!.remove(BUCKET, files).catch(() => {});
        return { kind: 'fail', message: problem.replace('Nothing was charged.', 'The image was deleted and your credits were returned.'), output: { refused: 'output' } };
      }
    } catch (err) {
      return { kind: 'retry', message: `ARO could not check the finished image: ${err instanceof Error ? err.message : err}` };
    }
  }

  const size = s.size ?? sizeFor(job.input, best);
  const engine = best ? IMAGE_BEST_NAME : IMAGE_ENGINE_NAME;
  const small = files.at(-1)!;
  const gpuMs = Number(out.gen_ms) || undefined;
  if (gpuMs) ctx.onUsage?.({ model: best ? 'aro-image-2.0' : 'aro-image-1.0', servedBy: 'runpod', latencyMs: gpuMs });
  const tag = await tagFor(job.id);
  const edit = (s.photos ?? []).length > 0;
  const title = (typeof job.input.title === 'string' && job.input.title.trim() ? job.input.title.trim() : s.title || (edit ? 'Edited image' : 'Image'))
    .slice(0, 120);
  const meta = {
    engine, model: best ? IMAGE_BEST_MODEL : IMAGE_MODEL, model_revision: typeof out.revision === 'string' ? out.revision : null,
    width: Number(info.width) || size.width, height: Number(info.height) || size.height,
    shape: typeof job.input.shape === 'string' && job.input.shape in SHAPES ? job.input.shape : s.size ? 'photo' : 'square',
    seed: Number(info.seed ?? s.seed), steps: best ? BEST_STEPS : stepsFor(job.input), prompt_en: s.prompt_en, edit, reference_paths: (s.photos ?? []).map((p: any) => p.path),
    watermark: { kind: 'aro-dct-v1', tag }, ai_generated: true, gpu: typeof out.gpu === 'string' ? out.gpu : null, gpu_ms: gpuMs ?? null,
    runs: Number(s.runs ?? 1), check_cost_usd: Math.round((Number(s.check_cost ?? 0) + outputCost) * 10000) / 10000,
    ...(best ? { photo: s.photo !== false, work: out.steps && typeof out.steps === 'object' ? out.steps : null } : {}),
    thumbnail_path: small, label: 'Made with ARO Image (AI-generated)',
  };
  return {
    kind: 'done',
    output: { summary: `${title}: ${meta.width} x ${meta.height} PNG.`, storage_path: path, thumbnail_path: small, engine, seed: meta.seed },
    asset: {
      kind: 'image', title,
      version: {
        storage_bucket: BUCKET, storage_path: path, mime: 'image/png', bytes: png.length, sha256: info.sha256, meta,
        prompt: String(job.input.prompt ?? '').slice(0, 8000),
      },
    },
  };
}
