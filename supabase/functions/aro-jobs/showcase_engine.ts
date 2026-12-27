// video.showcase — ARO Showcase 1.0: a 3D model filmed like a car advert (docs/ARO_SHOWCASE.md).
//
//   probe    the sandbox loads the model, finds and rigs the wheels (ARO 3D Studio's vehicle auto-rig), saves the rigged
//            GLB and a poster, and reports what it found. A model whose wheels can't be found (fused into the body, as
//            in most photo-made models) is filmed on a turntable instead of driving.
//   render   the film's frames are rendered in chunks, two at a time (three.js in headless Chromium, real HDRI light,
//            motion blur); a chunk that runs short of time keeps what it rendered and the rest is queued again.
//   join     the segments are joined and compressed into one MP4 with a poster, saved as a video in the Library.
//
// The model is the user's own GLB (input.from_assets, a 3D model in their Library) or a vehicle from ARO's library
// (input.library, e.g. "concept_car", credited in the video's notes). Every step keeps what it needs in stepState.

import { isJobId, runSandbox, SandboxError, type SandboxOutcome, sandboxResult } from '../_shared/sandbox.ts';
import {
  blurFor,
  estimateShowcaseMinutes,
  MAX_SHOWCASE_SECONDS,
  MIN_SHOWCASE_SECONDS,
  planShowcaseChunks,
  secondsPerPass,
  SHOWCASE_ASPECTS,
  SHOWCASE_CAMERAS,
  SHOWCASE_CHUNK_TIMEOUT_S,
  SHOWCASE_CONCURRENCY,
  SHOWCASE_ENGINE_NAME,
  SHOWCASE_LABEL,
  SHOWCASE_LIBRARY,
  SHOWCASE_STYLES,
  showcaseSettings,
  type ShowcaseSettings,
  showcaseSize,
} from '../_shared/showcase.ts';
import { tapeNote, tapeOf } from '../_shared/video/tape.ts';
import type { JobContext, JobEngine, JobInput, StepResult } from './engines.ts';

const BUCKET = 'aro-assets';
const MAX_PROBES = 3;
const MAX_CHUNK_TRIES = 2;
const MAX_JOINS = 3;
const NOT_SET_UP = "Showcase films aren't set up on this server yet.";

interface Chunk { start: number; end: number; tries: number }
interface Running extends Chunk { job: string; path: string }
interface Done { start: number; end: number; path: string }
interface Chunks { pending: Chunk[]; running: Running[]; done: Done[]; started: number }

export function showcasePaths(job: { id: string; userId: string }) {
  const base = `${job.userId}/videos/${job.id}`;
  return {
    video: `${base}.mp4`, poster: `${base}.jpg`, probe: `${base}-check.jpg`, rig: `${job.userId}/models/${job.id}-rigged.glb`,
    segment: (c: Chunk) => `${base}/seg-${String(c.start).padStart(5, '0')}-${c.tries}.mp4`,
  };
}

const wait = (ctx: JobContext, max: number) => Math.max(0, Math.min(max, ctx.timeLeft() - 12_000));

/** The model to film: a GLB from the user's Library (first source that is a 3D model) or one of ARO's vehicles. */
export function showcaseModel(job: Pick<JobInput, 'userId' | 'input' | 'sources'>):
  { library: string; title: string; credit: string } | { path: string; title: string; assetId: string } | null {
  const lib = String(job.input.library ?? '');
  if (lib && lib in SHOWCASE_LIBRARY) {
    const l = SHOWCASE_LIBRARY[lib as keyof typeof SHOWCASE_LIBRARY];
    return { library: lib, title: l.title, credit: l.credit };
  }
  for (const s of job.sources ?? []) {
    const path = String((s as any).storage_path ?? '');
    const mime = String((s as any).mime ?? '');
    if (s.kind === 'model3d' && path.startsWith(`${job.userId}/`) && !path.includes('..') && (/\.glb$/i.test(path) || mime === 'model/gltf-binary')) {
      return { path, title: s.title, assetId: s.asset_id };
    }
  }
  return null;
}

/** The song under a music video: the first source that is audio in the user's own folder. */
/** 107.6 → "1:48". */
export const clock = (seconds: number) => {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export function showcaseSong(job: Pick<JobInput, 'userId' | 'sources'>): { path: string; title: string; assetId: string } | null {
  for (const s of job.sources ?? []) {
    const path = String(s.storage_path ?? '');
    if (s.kind === 'audio' && path.startsWith(`${job.userId}/`) && !path.includes('..')) return { path, title: s.title, assetId: s.asset_id };
  }
  return null;
}

export const showcaseFilm: JobEngine = {
  id: 'video.showcase',
  firstStep: 'probe',
  validate(input) {
    const lib = input.library;
    const from = Array.isArray(input.from_assets) ? input.from_assets : [];
    if (lib !== undefined && !(String(lib) in SHOWCASE_LIBRARY)) return 'Unknown vehicle in ARO\'s library.';
    if (lib === undefined && !from.length) return 'Choose a 3D model from your Library to film.';
    if (typeof input.brief === 'string' && input.brief.length > 2000) return 'Keep the request under 2,000 characters.';
    if (input.seconds !== undefined && !(Number(input.seconds) >= MIN_SHOWCASE_SECONDS && Number(input.seconds) <= MAX_SHOWCASE_SECONDS)) {
      return `The length must be between ${MIN_SHOWCASE_SECONDS} and ${MAX_SHOWCASE_SECONDS} seconds.`;
    }
    if (input.fps !== undefined && ![24, 30].includes(Number(input.fps))) return 'The frame rate must be 24 or 30.';
    if (input.aspect !== undefined && !SHOWCASE_ASPECTS.includes(input.aspect)) return 'The shape must be 16:9, 9:16 or 1:1.';
    if (input.quality !== undefined && !['standard', 'high'].includes(input.quality)) return 'The quality must be standard or high.';
    if (input.style !== undefined && !SHOWCASE_STYLES.includes(input.style)) return 'The look must be sunset, day, night or studio.';
    if (input.motion !== undefined && !['auto', 'drive', 'turntable'].includes(input.motion)) return 'The motion must be auto, drive or turntable.';
    if (input.camera !== undefined && !SHOWCASE_CAMERAS.includes(input.camera)) return 'The camera must be track, side, chase or cuts.';
    if (input.scene !== undefined && !['road', 'city'].includes(input.scene)) return 'The scene must be road or city.';
    if (input.music_start !== undefined && input.music_start !== 'auto' && !(Number(input.music_start) >= 0)) return 'music_start must be "auto" or seconds into the song.';
    if (input.paint !== undefined && !(typeof input.paint === 'string' && /^#[0-9a-f]{6}$/i.test(input.paint))) return 'The paint must be a colour like #b3120f.';
    for (const k of ['title', 'subtitle']) {
      if (input[k] !== undefined && (typeof input[k] !== 'string' || input[k].length > 60)) return `Keep the ${k} under 60 characters.`;
    }
    return null;
  },
  async step(job, ctx): Promise<StepResult> {
    if (!ctx.sandbox || !ctx.storage) return { kind: 'fail', message: NOT_SET_UP };
    const settings = showcaseSettings(job.input, String(job.input.brief ?? ''));
    switch (job.step || 'probe') {
      case 'probe':
      case 'probe_wait':
        return await probe(job, settings, ctx);
      case 'render':
        return await render(job, settings, ctx);
      case 'join':
      case 'join_wait':
        return await join(job, settings, ctx);
      default:
        return { kind: 'fail', message: `Unknown step "${job.step}".` };
    }
  },
};

/** What every sandbox call for this film shares: the model, the look and the film's size and length. */
async function filmInput(job: JobInput, settings: ShowcaseSettings, ctx: JobContext, motion = settings.motion) {
  const model = showcaseModel(job)!;
  const { width, height } = showcaseSize(settings);
  return {
    mode: 'showcase' as const,
    ...('library' in model ? { library: model.library } : { glb_url: await ctx.storage!.signedDownloadUrl(BUCKET, model.path, 3600) }),
    ai_generated: !('library' in model),
    style: settings.style, motion, camera: settings.camera, scene: settings.scene, width, height, seconds: settings.seconds, fps: settings.fps,
    motion_blur: blurFor(motion), speed_mps: settings.speed,
    ...(settings.paint ? { paint: settings.paint } : {}),
    ...(settings.title ? { title: settings.title } : {}), ...(settings.subtitle ? { subtitle: settings.subtitle } : {}),
  };
}

async function probe(job: JobInput, settings: ShowcaseSettings, ctx: JobContext): Promise<StepResult> {
  const s = job.stepState;
  const model = showcaseModel(job);
  if (!model) return { kind: 'fail', message: 'There is no 3D model (GLB) to film. Choose one from your Library.' };
  const paths = showcasePaths(job);
  let outcome: SandboxOutcome;
  try {
    if (job.step === 'probe_wait' && isJobId(s.probe_job)) {
      outcome = await sandboxResult(s.probe_job, ctx.sandbox!, wait(ctx, 90_000));
    } else {
      const probes = Number(s.probes ?? 0) + 1;
      if (probes > MAX_PROBES) return { kind: 'fail', message: `The model could not be checked: ${String(s.problem ?? 'try again later').slice(0, 300)}` };
      s.probes = probes;
      outcome = await runSandbox({
        ...(await filmInput(job, settings, ctx)), probe: true, timeout_seconds: 300,
        poster_upload_url: await ctx.storage!.signedUploadUrl(BUCKET, paths.probe),
        rig_upload_url: await ctx.storage!.signedUploadUrl(BUCKET, paths.rig),
      }, ctx.sandbox!, wait(ctx, 90_000));
    }
  } catch (err) {
    if (!(err instanceof SandboxError)) throw err;
    const { probe_job: _, ...rest } = s;
    if (Number(s.probes ?? 0) >= MAX_PROBES) return { kind: 'fail', message: `The model could not be checked: ${err.message.slice(0, 300)}` };
    return { kind: 'continue', step: 'probe', stepState: { ...rest, problem: err.message }, state: 'processing', stage: 'The check stopped; trying again', progress: 0.06 };
  }
  if (outcome.state === 'running') {
    return {
      kind: 'continue', step: 'probe_wait', stepState: { ...s, probe_job: outcome.jobId }, state: 'processing',
      stage: outcome.queued ? 'Waiting for a free renderer' : 'Finding the wheels and setting the scene', progress: 0.08,
    };
  }
  const r = outcome.result.showcase;
  const { probe_job: _, problem: __, ...rest } = s;
  if (outcome.result.exit_code !== 0 || !r) {
    return { kind: 'continue', step: 'probe', stepState: { ...rest, problem: String(outcome.result.output ?? '').slice(-500) }, state: 'processing', stage: 'Checking the model again', progress: 0.06 };
  }
  // ARO picks the motion the model can do: driving needs at least two wheels it could rig.
  const motion = settings.motion === 'drive' && !r.rigged ? 'turntable' : settings.motion === 'auto' ? (r.rigged ? 'drive' : 'turntable') : settings.motion;
  const notes = [...(r.notes ?? [])];
  if (settings.motion === 'drive' && motion === 'turntable') {
    notes.push('The wheels could not be told apart from the body (they are part of one surface), so the model is shown on a turntable instead of driving.');
  }
  const { width, height } = showcaseSize(settings);
  const frames = Math.round(settings.seconds * settings.fps);
  const pending = planShowcaseChunks(frames, secondsPerPass(width, height) * blurFor(motion)).map(([start, end]) => ({ start, end, tries: 0 }));
  const chunks: Chunks = { pending, running: [], done: [], started: 0 };
  return {
    kind: 'continue', step: 'render', state: 'processing', progress: 0.15,
    stepState: {
      ...rest, motion, chunks,
      found: { rigged: r.rigged, wheels: (r.wheels ?? []).length, size_m: r.size_m ?? null, rig: r.rig === true, assumptions: r.assumptions ?? [], notes, credit: r.credit ?? null },
    },
    stage: `Filming ${frames} frames (about ${estimateShowcaseMinutes({ ...settings, motion })} minutes)`,
  };
}

async function render(job: JobInput, settings: ShowcaseSettings, ctx: JobContext): Promise<StepResult> {
  const s = job.stepState;
  const paths = showcasePaths(job);
  const motion = s.motion ?? settings.motion;
  const frames = Math.round(settings.seconds * settings.fps);
  const c: Chunks = structuredClone(s.chunks);
  const maxStarts = c.pending.length * (MAX_CHUNK_TRIES + 1) + Math.ceil(frames / 6);
  let failure: string | null = null;
  const requeue = (r: Chunk, why: string) => {
    if (r.tries + 1 > MAX_CHUNK_TRIES) failure = `Frames ${r.start}-${r.end - 1} could not be rendered: ${why.slice(0, 300)}`;
    else c.pending.unshift({ start: r.start, end: r.end, tries: r.tries + 1 });
  };

  let stage = '';
  for (const [i, r] of [...c.running].entries()) {
    let outcome: SandboxOutcome;
    try {
      const waitMs = i === 0 && (c.pending.length === 0 || c.running.length >= SHOWCASE_CONCURRENCY) ? wait(ctx, 45_000) : 0;
      outcome = await sandboxResult(r.job, ctx.sandbox!, waitMs);
    } catch (err) {
      if (!(err instanceof SandboxError)) throw err;
      c.running = c.running.filter((x) => x.job !== r.job);
      requeue(r, err.message);
      continue;
    }
    if (outcome.state === 'running') {
      if (outcome.queued) stage ||= 'waiting for a free renderer';
      continue;
    }
    c.running = c.running.filter((x) => x.job !== r.job);
    const got = outcome.result.showcase?.frames;
    const end = Array.isArray(got) ? Math.min(r.end, Number(got[1])) : NaN;
    if (outcome.result.exit_code === 0 && end > r.start) {
      c.done.push({ start: r.start, end, path: r.path });
      if (end < r.end) c.pending.unshift({ start: end, end: r.end, tries: 0 });
    } else {
      requeue(r, String(outcome.result.output ?? 'no frames came back'));
    }
  }
  if (failure) return { kind: 'fail', message: failure };

  while (c.running.length < SHOWCASE_CONCURRENCY && c.pending.length && c.started < maxStarts) {
    const next = c.pending.shift()!;
    const path = paths.segment(next);
    c.started++;
    try {
      const outcome = await runSandbox({
        ...(await filmInput(job, settings, ctx, motion)), timeout_seconds: SHOWCASE_CHUNK_TIMEOUT_S,
        frame_start: next.start, frame_end: next.end, chunked: true,
        upload_url: await ctx.storage!.signedUploadUrl(BUCKET, path),
      }, ctx.sandbox!, 0);
      c.running.push({ ...next, job: outcome.jobId, path });
    } catch (err) {
      if (!(err instanceof SandboxError)) throw err;
      requeue(next, err.message);
      if (failure) return { kind: 'fail', message: failure };
    }
  }
  if (c.pending.length && !c.running.length) return { kind: 'fail', message: 'The film could not be rendered. Try again later.' };

  const framesDone = c.done.reduce((n, d) => n + d.end - d.start, 0);
  if (!c.pending.length && !c.running.length) {
    return { kind: 'continue', step: 'join', stepState: { ...s, chunks: c }, state: 'processing', stage: 'Joining the film', progress: 0.93 };
  }
  return {
    kind: 'continue', step: 'render', stepState: { ...s, chunks: c }, state: 'processing',
    stage: `Filming: ${framesDone} of ${frames} frames done${stage ? ` (${stage})` : ''}`,
    progress: Math.min(0.92, 0.15 + 0.77 * (framesDone / frames)),
  };
}

async function join(job: JobInput, settings: ShowcaseSettings, ctx: JobContext): Promise<StepResult> {
  let s = job.stepState;
  const paths = showcasePaths(job);
  const frames = Math.round(settings.seconds * settings.fps);
  const done: Done[] = [...(s.chunks as Chunks).done].sort((a, b) => a.start - b.start);
  const tape = tapeOf(job.input, String(job.input.brief ?? ''));
  let next = 0;
  for (const d of done) {
    if (d.start !== next) return { kind: 'fail', message: `Frames ${next}-${d.start - 1} are missing. Try again.` };
    next = d.end;
  }
  if (next !== frames) return { kind: 'fail', message: 'Some frames are missing. Try again.' };

  let outcome: SandboxOutcome;
  try {
    if (job.step === 'join_wait' && isJobId(s.join_job)) {
      outcome = await sandboxResult(s.join_job, ctx.sandbox!, wait(ctx, 90_000));
    } else {
      const joins = Number(s.joins ?? 0) + 1;
      if (joins > MAX_JOINS) return { kind: 'fail', message: 'The film could not be put together. Try again later.' };
      s = { ...s, joins };
      const segment_urls = await Promise.all(done.map((d) => ctx.storage!.signedDownloadUrl(BUCKET, d.path, 3600)));
      const song = showcaseSong(job);
      outcome = await runSandbox({
        mode: 'join_video', segment_urls, fps: settings.fps, style: 'realistic', timeout_seconds: SHOWCASE_CHUNK_TIMEOUT_S,
        ...(tape ? { tape } : {}),
        ...(song ? { music_url: await ctx.storage!.signedDownloadUrl(BUCKET, song.path, 3600), music_start: job.input.music_start === undefined || job.input.music_start === 'auto' ? 'auto' as const : Number(job.input.music_start) } : {}),
        upload_url: await ctx.storage!.signedUploadUrl(BUCKET, paths.video),
        poster_upload_url: await ctx.storage!.signedUploadUrl(BUCKET, paths.poster),
      }, ctx.sandbox!, wait(ctx, 90_000));
    }
  } catch (err) {
    if (!(err instanceof SandboxError)) throw err;
    const { join_job: _, ...rest } = s;
    if (Number(s.joins ?? 0) >= MAX_JOINS) return { kind: 'fail', message: `The film could not be put together: ${err.message.slice(0, 200)}` };
    return { kind: 'continue', step: 'join', stepState: rest, state: 'processing', stage: 'Joining the film again', progress: 0.93 };
  }
  if (outcome.state === 'running') {
    return { kind: 'continue', step: 'join_wait', stepState: { ...s, join_job: outcome.jobId }, state: 'processing', stage: 'Joining and compressing the film', progress: 0.95 };
  }
  const r = outcome.result;
  if (r.exit_code !== 0 || !r.video) {
    const { join_job: _, ...rest } = s;
    if (Number(s.joins ?? 0) >= MAX_JOINS) return { kind: 'fail', message: `The film could not be put together: ${String(r.output ?? '').slice(0, 200)}` };
    return { kind: 'continue', step: 'join', stepState: rest, state: 'processing', stage: 'Joining the film again', progress: 0.93 };
  }
  await ctx.storage!.remove(BUCKET, [...done.map((d) => d.path), paths.probe]).catch((e) => console.warn('video.showcase: tidy-up failed', e));

  const model = showcaseModel(job);
  const found = s.found ?? {};
  const motion = s.motion ?? settings.motion;
  const title = String(job.input.title ?? '').trim().slice(0, 120) ||
    `${model?.title || '3D model'} ${motion === 'turntable' ? 'on a turntable' : `driving ${settings.scene === 'city' ? 'through the city ' : ''}${settings.style === 'day' ? 'by day' : `at ${settings.style}`}`}${settings.musicVideo ? ' (music video)' : ''}`;
  const song = showcaseSong(job);
  const music = r.video.music;
  const notes: string[] = [
    ...(found.notes ?? []), ...(found.credit ? [`Vehicle: ${found.credit}. Keep this credit when you share the video.`] : []),
    ...(song && music && !music.error ? [`Soundtrack: "${song.title}" from ${clock(music.start ?? 0)} (its most energetic part, unless you chose the start).`] : []),
    ...(song && music?.error ? [`No soundtrack: ${music.error}`] : []), ...tapeNote(tape, r.video.tape),
  ];
  const meta = {
    engine: SHOWCASE_ENGINE_NAME, renderer: 'three.js (WebGL, CPU)', label: SHOWCASE_LABEL,
    seconds: r.video.seconds, width: r.video.width, height: r.video.height, fps: settings.fps, aspect: settings.aspect,
    quality: settings.quality, style: settings.style, motion, camera: settings.camera, scene: settings.scene, frames, chunks: done.length,
    ...(song && music && !music.error ? { music: { asset: song.assetId, title: song.title, start: music.start ?? 0 } } : {}),
    poster_path: r.video.poster ? paths.poster : null,
    rig: { rigged: !!found.rigged, wheels: found.wheels ?? 0, ...(found.rig ? { rigged_model_path: paths.rig } : {}) },
    ...(model && 'assetId' in model ? { model_asset: model.assetId } : {}),
    ...(model && 'library' in model ? { library_model: model.library } : {}),
    ...(found.credit ? { credit: found.credit } : {}),
    ...(r.video.compression ? { compression: r.video.compression } : {}),
    ...(notes.length ? { notes } : {}),
  };
  return {
    kind: 'done',
    output: {
      summary: `${title}: a ${r.video.seconds}-second ${settings.aspect} film (${frames} frames${found.rigged ? `, ${found.wheels} wheels rigged` : ''}).`,
      seconds: r.video.seconds, aspect: settings.aspect, storage_path: paths.video, poster_path: meta.poster_path, engine: SHOWCASE_ENGINE_NAME,
      ...(found.credit ? { credit: found.credit } : {}),
    },
    asset: {
      kind: 'video',
      title,
      version: { storage_bucket: BUCKET, storage_path: paths.video, mime: 'video/mp4', bytes: r.video.bytes, meta, prompt: String(job.input.brief ?? title).slice(0, 8000) },
    },
  };
}
