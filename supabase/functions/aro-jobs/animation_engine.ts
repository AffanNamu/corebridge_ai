// video.blender — ARO Animation 1.0: "make a 3D animation of …" becomes a finished MP4 in the Library, made with
// Blender 4.2 and EEVEE in ARO's CPU sandbox (docs/ARO_ANIMATION.md).
//
//   write    ARO writes the Blender script that builds and animates the scene (or takes the one ARO Code's Workspace
//            already checked). Errors from the preview come back here to be fixed (at most 3 fixes).
//   preview  the sandbox builds the scene and renders four small frames (start, a third, two thirds, end): the script
//            runs, something moves, and there is a picture of it.
//   look     ARO looks at those four frames before the long render: a black or empty frame is measured, and ARO Vision says
//            whether the film shows what was asked for. What is broken goes back to the writer once; if the new script fails,
//            the first working one is used.
//   render   frames are rendered in chunks, two at a time; each chunk renders until its time runs short and is encoded
//            to an MP4 segment; frames a chunk did not reach are queued again.
//   join     the segments are joined without re-encoding, with a poster, and saved as a video in the Library. A request
//            for a voice-over or narration (ARO Voice on) gets a script written here, fitted to the length, spoken in the
//            sandbox (Kokoro, watermarked) and added as the video's sound before it is compressed.
//
// Every step keeps what it needs in stepState, so the job resumes where it stopped after a restart.

import { completeText } from '../_shared/llm/complete.ts';
import { isJobId, runSandbox, SandboxError, type SandboxOutcome, sandboxResult } from '../_shared/sandbox.ts';
import {
  ANIMATION_ASPECTS,
  ANIMATION_ENGINE_NAME,
  ANIMATION_LABEL,
  ANIMATION_SYSTEM,
  animationPrompt,
  animationSettings,
  type AnimationSettings,
  animationSpec,
  CHUNK_CONCURRENCY,
  CHUNK_TIMEOUT_S,
  estimateMinutes,
  extractScript,
  MAX_ANIMATION_SECONDS,
  MIN_ANIMATION_SECONDS,
  planChunks,
  secondsPerFrame,
} from '../_shared/animation.ts';
import {
  cleanScript,
  dropInventedFigures,
  fitScript,
  isVoice,
  LANGUAGE_NAMES,
  voiceLang,
  voiceoverRules,
  VOICEOVER_SYSTEM,
  voicePlan,
} from '../_shared/voice.ts';
import { tapeNote, tapeOf } from '../_shared/video/tape.ts';
import { base64Of, inspectPicture } from '../_shared/vision/image_info.ts';
import { FILM_PROMPT, OwnWork } from '../_shared/vision/own_work.ts';
import { canDecode, decodePicture } from '../_shared/vision/pixels.ts';
import { logUsage } from '../_shared/cost.ts';
import type { JobContext, JobEngine, StepResult } from './engines.ts';

const BUCKET = 'aro-assets';
/** The first script and up to three fixes. */
const MAX_WRITES = 4;
/** Times ARO is asked while it may be waking up, before giving up. */
const WAKE_TRIES = 5;
const MAX_PREVIEWS = 8;
const MAX_CHUNK_TRIES = 2;
const MAX_JOINS = 3;
const MAX_SCRIPT_CHARS = 200_000;

interface Chunk { start: number; end: number; tries: number }
interface Running extends Chunk { job: string; path: string }
interface Done { start: number; last: number; path: string }
interface Chunks { pending: Chunk[]; running: Running[]; done: Done[]; started: number }

export function animationPaths(job: { id: string; userId: string }) {
  const base = `${job.userId}/videos/${job.id}`;
  return {
    video: `${base}.mp4`, poster: `${base}.jpg`, preview: `${base}-preview.png`, script: `${base}.py`,
    sim: `${base}-sim.blend`, // a scene with physics, baked by the preview, rendered by every chunk
    segment: (c: Chunk) => `${base}/seg-${String(c.start).padStart(5, '0')}-${c.tries}.mp4`,
  };
}

const topic = (brief: string) => {
  const t = brief.replace(/\s+/g, ' ').trim();
  return t.length > 80 ? `${t.slice(0, 79)}…` : t;
};

const wait = (ctx: JobContext, max: number) => Math.max(0, Math.min(max, ctx.timeLeft() - 12_000));

export const animationBlender: JobEngine = {
  id: 'video.blender',
  firstStep: 'write',
  validate(input) {
    const brief = typeof input.brief === 'string' ? input.brief.trim() : '';
    const script = typeof input.script === 'string' ? input.script : '';
    if (!script.trim() && brief.length < 5) return 'Say what the animation should show.';
    if (brief.length > 2000) return 'Keep the request under 2,000 characters.';
    if (script.length > MAX_SCRIPT_CHARS) return 'The Blender script is too long (200,000 characters at most).';
    if (input.seconds !== undefined && !(Number(input.seconds) >= MIN_ANIMATION_SECONDS && Number(input.seconds) <= MAX_ANIMATION_SECONDS)) {
      return `The length must be between ${MIN_ANIMATION_SECONDS} and ${MAX_ANIMATION_SECONDS} seconds.`;
    }
    if (input.fps !== undefined && ![24, 30].includes(Number(input.fps))) return 'The frame rate must be 24 or 30.';
    if (input.aspect !== undefined && !ANIMATION_ASPECTS.includes(input.aspect)) return 'The shape must be 16:9, 9:16 or 1:1.';
    if (input.quality !== undefined && !['standard', 'high'].includes(input.quality)) return 'The quality must be standard or high.';
    if (input.style !== undefined && !['realistic', 'cartoon'].includes(input.style)) return 'The look must be realistic or cartoon.';
    if (input.voiceover !== undefined && typeof input.voiceover !== 'boolean' && typeof input.voiceover !== 'string') return 'voiceover must be true, false or the script.';
    if (typeof input.voiceover === 'string' && input.voiceover.length > 4000) return 'Keep the voice-over script under 4,000 characters.';
    if (input.voice !== undefined && !isVoice(input.voice)) return 'Unknown voice.';
    return null;
  },
  async step(job, ctx): Promise<StepResult> {
    const brief = String(job.input.brief ?? '').trim();
    const settings = animationSettings(job.input, brief);
    const s = job.stepState;
    switch (job.step || 'write') {
      case 'write':
        return await write(brief, settings, s, job.input, ctx);
      case 'preview':
      case 'preview_wait': {
        if (!ctx.sandbox || !ctx.storage) return { kind: 'fail', message: "3D animation isn't set up on this server yet." };
        let outcome: SandboxOutcome;
        try {
          if (job.step === 'preview_wait' && isJobId(s.preview_job)) {
            outcome = await sandboxResult(s.preview_job, ctx.sandbox, wait(ctx, 90_000));
          } else {
            const previews = Number(s.previews ?? 0) + 1;
            if (previews > MAX_PREVIEWS) return { kind: 'fail', message: 'The scene could not be checked. Try again later.' };
            s.previews = previews;
            outcome = await runSandbox({
              mode: 'blender', code: s.script, timeout_seconds: 300,
              animation: { ...animationSpec(settings), preview: true },
              poster_upload_url: await ctx.storage.signedUploadUrl(BUCKET, animationPaths(job).preview),
              // Used only when the scene has physics: the baked simulation, shared by every render chunk.
              sim_upload_url: await ctx.storage.signedUploadUrl(BUCKET, animationPaths(job).sim),
            }, ctx.sandbox, wait(ctx, 90_000));
          }
        } catch (err) {
          if (!(err instanceof SandboxError)) throw err;
          const { preview_job: _, ...rest } = s;
          return { kind: 'continue', step: 'preview', stepState: rest, state: 'processing', stage: 'The check stopped; trying again', progress: 0.12 };
        }
        return previewed(outcome, s, settings);
      }
      case 'look':
        return await look(job, brief, settings, s, ctx);
      case 'render':
        return await render(job, settings, s, ctx);
      case 'join':
      case 'join_wait':
        return await join(job, brief, settings, s, ctx);
      default:
        return { kind: 'fail', message: `Unknown step "${job.step}".` };
    }
  },
};

async function write(brief: string, settings: AnimationSettings, s: Record<string, any>, input: Record<string, any>, ctx: JobContext): Promise<StepResult> {
  // A job can't move back from processing to planning: fixes after a preview stay in processing.
  const state = s.previews ? 'processing' as const : 'planning' as const;
  if (typeof input.script === 'string' && input.script.trim() && !s.script) {
    return { kind: 'continue', step: 'preview', stepState: { script: input.script, given: true }, state: 'processing', stage: 'Checking the scene', progress: 0.1 };
  }
  if (s.given) return { kind: 'fail', message: `The animation script did not work: ${String(s.problem ?? '').slice(-400)}` };
  const writes = Number(s.writes ?? 0) + 1;
  if (writes > MAX_WRITES) {
    if (s.good) return usable(s);
    return { kind: 'fail', message: `ARO could not make a working animation for this request. Last problem: ${String(s.problem ?? '').slice(-300)}` };
  }
  let text: string;
  try {
    const out = await completeText(ctx.endpoints, ANIMATION_SYSTEM, animationPrompt(brief, settings, s.problem && s.script ? { script: s.script, problem: s.problem } : undefined), {
      maxTokens: 8_000,
      fetchImpl: ctx.fetchImpl,
      timeoutMs: Math.max(5_000, Math.min(150_000, ctx.timeLeft() - 8_000)),
    });
    ctx.onUsage?.({ model: out.endpoint.model, servedBy: out.endpoint.servedBy, input: out.usage?.input, output: out.usage?.output, latencyMs: out.latencyMs });
    text = out.text;
  } catch (err) {
    // ARO may be waking up (a cold GPU answers its first request after a minute or two): ask again on the next run.
    const tries = Number(s.wake_tries ?? 0) + 1;
    console.warn(`video.blender: the writer did not answer: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`);
    if (tries >= WAKE_TRIES && s.good) return usable(s);
    if (tries >= WAKE_TRIES) return { kind: 'fail', message: 'ARO did not answer in time. Try again in a few minutes.' };
    return { kind: 'continue', step: 'write', stepState: { ...s, wake_tries: tries }, state, stage: 'Waking up ARO to design the scene', progress: 0.04 };
  }
  const script = extractScript(text);
  if (!script) {
    return { kind: 'continue', step: 'write', stepState: { ...s, writes, problem: 'The answer had no Blender script (it must be one ```python block that imports bpy).' }, state, stage: 'Designing the scene again', progress: 0.06 };
  }
  const { problem: _, preview_job: __, ...rest } = s;
  return { kind: 'continue', step: 'preview', stepState: { ...rest, script, writes }, state: 'processing', stage: 'Checking the scene (four preview frames)', progress: 0.1 };
}

function previewed(outcome: SandboxOutcome, s: Record<string, any>, settings: AnimationSettings): StepResult {
  if (outcome.state === 'running') {
    return {
      kind: 'continue', step: 'preview_wait', stepState: { ...s, preview_job: outcome.jobId }, state: 'processing',
      stage: outcome.queued ? 'Waiting for a free renderer' : 'Building the scene and rendering a preview', progress: 0.12,
    };
  }
  const r = outcome.result;
  const { preview_job: _, ...rest } = s;
  if (r.exit_code !== 0 || !r.animation) {
    return { kind: 'continue', step: 'write', stepState: { ...rest, problem: String(r.output ?? 'Blender did not finish.').slice(-3_000) }, state: 'processing', stage: 'Fixing the scene', progress: 0.08 };
  }
  if (r.animation.moving === false && !s.given && !s.asked_motion) {
    return {
      kind: 'continue', step: 'write', state: 'processing', stage: 'Adding motion to the scene', progress: 0.08,
      stepState: { ...rest, asked_motion: true, problem: 'The scene builds, but nothing moves between the first and the last frame. Animate the camera and/or objects across frames 1 to ARO_FRAMES.' },
    };
  }
  // A script the user checked in the Workspace is rendered as it is; so is the second try, whatever it looks like.
  if (!s.given && !s.looked) return { kind: 'continue', step: 'look', state: 'processing', stage: 'Looking at the four test frames', progress: 0.14, stepState: { ...rest, animation: r.animation } };
  return startRender(rest, r.animation, settings);
}

/** Back to the first script that worked, because a better one didn't come. */
function usable(s: Record<string, any>): StepResult {
  const { good, problem: _, preview_job: __, ...rest } = s;
  return { kind: 'continue', step: 'preview', stepState: { ...rest, script: good }, state: 'processing', stage: 'Going back to the scene that worked', progress: 0.1 };
}

/** Which of the four test frames show nothing, measured: nearly black, burnt out, or one flat colour. */
export function emptyFrames(sheet: { width: number; height: number; data: Uint8Array | Uint8ClampedArray }): string[] {
  const out: string[] = [];
  const w = Math.floor(sheet.width / 2), h = Math.floor(sheet.height / 2);
  for (const [i, name] of ['start', 'after a third', 'after two thirds', 'end'].entries()) {
    let n = 0, sum = 0, squares = 0;
    for (let y = Math.floor(i / 2) * h; y < (Math.floor(i / 2) + 1) * h; y += 3) {
      for (let x = (i % 2) * w; x < ((i % 2) + 1) * w; x += 3) {
        const k = (y * sheet.width + x) * 4;
        const light = 0.2126 * sheet.data[k] + 0.7152 * sheet.data[k + 1] + 0.0722 * sheet.data[k + 2];
        n++, sum += light, squares += light * light;
      }
    }
    const mean = sum / n, spread = Math.sqrt(Math.max(0, squares / n - mean * mean));
    if (mean < 8 && spread < 8) out.push(`PROBLEM: ${name}: the frame is black. Light the scene, and check that the camera is not inside an object.`);
    else if (mean > 247) out.push(`PROBLEM: ${name}: the frame is burnt out (all white). Use weaker lights or a darker background.`);
    else if (spread < 1.5) out.push(`PROBLEM: ${name}: the frame is empty, one flat colour. The camera does not see the subject: aim it there and check its distance.`);
  }
  return out;
}

async function look(job: { id: string; userId: string }, brief: string, settings: AnimationSettings, s: Record<string, any>, ctx: JobContext): Promise<StepResult> {
  const { animation, ...rest } = s;
  let problems: string[] = [];
  try {
    const { body } = await ctx.storage!.download(BUCKET, animationPaths(job).preview, 6_000_000);
    const info = inspectPicture(body);
    if (typeof info !== 'string') {
      if (canDecode(info)) problems = emptyFrames(decodePicture(body, info));
      const env = ctx.env;
      if (!problems.length && env && ctx.db && ctx.endpoints.length) {
        const db = ctx.db;
        const eyes = new OwnWork(ctx.endpoints[0], {
          db, user: job.userId, env, fetchImpl: ctx.fetchImpl, surface: 'studio', traceId: job.id,
          log: (c) => logUsage(db, {
            traceId: job.id, userId: job.userId, surface: 'job', provider: c.endpoint.provider, aroModel: 'aro-vision',
            model: c.endpoint.model, servedBy: c.endpoint.servedBy, usage: c.usage, latencyMs: c.latencyMs, status: c.status,
          }, env, ctx.fetchImpl),
        });
        const seen = await eyes.look(FILM_PROMPT, brief, [{ name: 'the four test frames', data: base64Of(body) }], ctx.timeLeft());
        // Only what is broken is worth another script; what is weak goes with it.
        if (seen?.problems.length) problems = seen.lines;
      }
    }
  } catch (err) {
    console.warn('video.blender: the test frames could not be looked at:', err instanceof Error ? err.message.slice(0, 200) : err);
  }
  if (!problems.length) return startRender({ ...rest, looked: 'fine' }, animation, settings);
  return {
    kind: 'continue', step: 'write', state: 'processing', stage: 'Improving the scene', progress: 0.08,
    stepState: {
      ...rest, looked: 'improved', good: rest.script,
      problem: `The script runs, but four test frames of the film were looked at, and this is what they show:\n${problems.join('\n')}\nKeep what is GOOD, and change the script so that the rest is right.`,
    },
  };
}

function startRender(rest: Record<string, any>, animation: Record<string, any>, settings: AnimationSettings): StepResult {
  const spec = animationSpec(settings);
  const pending = planChunks(spec.frames, secondsPerFrame(spec.width, spec.height, spec.samples, spec.style)).map(([start, end]) => ({ start, end, tries: 0 }));
  const chunks: Chunks = { pending, running: [], done: [], started: 0 };
  return {
    kind: 'continue', step: 'render', state: 'processing', progress: 0.15,
    stepState: {
      ...rest, chunks,
      preview: { moving: animation.moving, camera: animation.camera },
      ...(animation.physics ? { physics: { sim: animation.sim_file === true, seconds: animation.simulation_seconds ?? 0 } } : {}),
    },
    stage: `Rendering ${spec.frames} frames (about ${estimateMinutes(settings)} minutes)`,
  };
}

async function render(job: { id: string; userId: string }, settings: AnimationSettings, s: Record<string, any>, ctx: JobContext): Promise<StepResult> {
  if (!ctx.sandbox || !ctx.storage) return { kind: 'fail', message: "3D animation isn't set up on this server yet." };
  const spec = animationSpec(settings);
  const paths = animationPaths(job);
  const c: Chunks = structuredClone(s.chunks);
  const maxStarts = c.pending.length * (MAX_CHUNK_TRIES + 1) + Math.ceil(spec.frames / 6);
  let failure: string | null = null;
  const requeue = (r: Chunk, why: string) => {
    if (r.tries + 1 > MAX_CHUNK_TRIES) failure = `Frames ${r.start}-${r.end} could not be rendered: ${why.slice(0, 300)}`;
    else c.pending.unshift({ start: r.start, end: r.end, tries: r.tries + 1 });
  };

  // Collect finished chunks (waiting longest on the first while nothing else can start).
  let stage = '';
  for (const [i, r] of [...c.running].entries()) {
    let outcome: SandboxOutcome;
    try {
      const waitMs = i === 0 && (c.pending.length === 0 || c.running.length >= CHUNK_CONCURRENCY) ? wait(ctx, 45_000) : 0;
      outcome = await sandboxResult(r.job, ctx.sandbox, waitMs);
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
    const a = outcome.result.animation;
    if (outcome.result.exit_code === 0 && a && Number(a.last) >= r.start) {
      const last = Math.min(r.end, Number(a.last));
      c.done.push({ start: r.start, last, path: r.path });
      if (last < r.end) c.pending.unshift({ start: last + 1, end: r.end, tries: 0 });
    } else if (outcome.result.exit_code === 2 || outcome.result.exit_code === 3) {
      return { kind: 'fail', message: `The scene stopped with an error while rendering: ${String(outcome.result.output ?? '').slice(-400)}` };
    } else {
      requeue(r, String(outcome.result.output ?? 'no frames came back'));
    }
  }
  if (failure) return { kind: 'fail', message: failure };

  // Start chunks while there is room.
  while (c.running.length < CHUNK_CONCURRENCY && c.pending.length && c.started < maxStarts) {
    const next = c.pending.shift()!;
    const path = paths.segment(next);
    c.started++;
    try {
      const outcome = await runSandbox({
        mode: 'blender', code: s.script, timeout_seconds: CHUNK_TIMEOUT_S,
        animation: {
          ...spec, start: next.start, end: next.end,
          ...(s.physics?.sim ? { sim_url: await ctx.storage.signedDownloadUrl(BUCKET, paths.sim, 3600) } : {}),
        },
        upload_url: await ctx.storage.signedUploadUrl(BUCKET, path),
      }, ctx.sandbox, 0);
      c.running.push({ ...next, job: outcome.jobId, path });
    } catch (err) {
      if (!(err instanceof SandboxError)) throw err;
      requeue(next, err.message);
      if (failure) return { kind: 'fail', message: failure };
    }
  }
  if (c.pending.length && !c.running.length) return { kind: 'fail', message: 'The animation could not be rendered. Try again later.' };

  const framesDone = c.done.reduce((n, d) => n + d.last - d.start + 1, 0);
  if (!c.pending.length && !c.running.length) {
    return { kind: 'continue', step: 'join', stepState: { ...s, chunks: c }, state: 'processing', stage: 'Joining the video', progress: 0.93 };
  }
  return {
    kind: 'continue', step: 'render', stepState: { ...s, chunks: c }, state: 'processing',
    stage: `Rendering frames: ${framesDone} of ${spec.frames} done${stage ? ` (${stage})` : ''}`,
    progress: Math.min(0.92, 0.15 + 0.77 * (framesDone / spec.frames)),
  };
}

async function join(job: { id: string; userId: string; input: Record<string, any> }, brief: string, settings: AnimationSettings, s: Record<string, any>, ctx: JobContext): Promise<StepResult> {
  if (!ctx.sandbox || !ctx.storage) return { kind: 'fail', message: "3D animation isn't set up on this server yet." };
  const spec = animationSpec(settings);
  const paths = animationPaths(job);
  const done: Done[] = [...(s.chunks as Chunks).done].sort((a, b) => a.start - b.start);
  // The segments must cover every frame once, in order.
  let next = 1;
  for (const d of done) {
    if (d.start !== next) return { kind: 'fail', message: `Frames ${next}-${d.start - 1} are missing. Try again.` };
    next = d.last + 1;
  }
  if (next !== spec.frames + 1) return { kind: 'fail', message: 'Some frames are missing. Try again.' };

  let outcome: SandboxOutcome;
  try {
    if (s.join_job && isJobId(s.join_job)) {
      outcome = await sandboxResult(s.join_job, ctx.sandbox, wait(ctx, 90_000));
    } else {
      const joins = Number(s.joins ?? 0) + 1;
      if (joins > MAX_JOINS) return { kind: 'fail', message: 'The video could not be put together. Try again later.' };
      if (s.voice === undefined) s = await settleVoice(job.input, brief, settings.seconds, s, ctx);
      s = { ...s, joins };
      const segment_urls = await Promise.all(done.map((d) => ctx.storage!.signedDownloadUrl(BUCKET, d.path, 3600)));
      outcome = await runSandbox({
        // The sandbox joins the near-lossless segments, then compresses the video (smallest file that still looks
        // the same, checked with SSIM) before it is uploaded: the Library only ever holds the compressed file.
        mode: 'join_video', segment_urls, fps: settings.fps, style: settings.style, timeout_seconds: CHUNK_TIMEOUT_S,
        ...(tapeOf(job.input, brief) ? { tape: tapeOf(job.input, brief) } : {}),
        ...(s.voice ? { voiceover: { text: s.voice.text, voice: s.voice.voice } } : {}),
        upload_url: await ctx.storage.signedUploadUrl(BUCKET, paths.video),
        poster_upload_url: await ctx.storage.signedUploadUrl(BUCKET, paths.poster),
      }, ctx.sandbox, wait(ctx, 90_000));
    }
  } catch (err) {
    if (!(err instanceof SandboxError)) throw err;
    const { join_job: _, ...rest } = s;
    return { kind: 'continue', step: 'join', stepState: rest, state: 'processing', stage: 'Joining the video again', progress: 0.93 };
  }
  if (outcome.state === 'running') {
    return { kind: 'continue', step: 'join_wait', stepState: { ...s, join_job: outcome.jobId }, state: 'processing', stage: s.voice ? 'Adding the voice-over and compressing the video' : 'Joining and compressing the video', progress: 0.95 };
  }
  const r = outcome.result;
  if (r.exit_code !== 0 || !r.video) {
    const { join_job: _, ...rest } = s;
    if (Number(s.joins ?? 0) >= MAX_JOINS) return { kind: 'fail', message: `The video could not be put together: ${String(r.output ?? '').slice(0, 200)}` };
    return { kind: 'continue', step: 'join', stepState: rest, state: 'processing', stage: 'Joining the video again', progress: 0.93 };
  }

  // Keep the script (to change the video later); tidy the segments and the preview away.
  let scriptPath: string | null = null;
  try {
    await ctx.storage.upload(BUCKET, paths.script, new TextEncoder().encode(String(s.script)), 'text/x-python');
    scriptPath = paths.script;
  } catch (err) {
    console.warn('video.blender: the script was not kept', err instanceof Error ? err.message : err);
  }
  await ctx.storage.remove(BUCKET, [...done.map((d) => d.path), paths.preview, ...(s.physics?.sim ? [paths.sim] : [])]).catch((e) => console.warn('video.blender: tidy-up failed', e));

  const title = String(job.input?.title ?? '').trim().slice(0, 120) || topic(brief) || '3D animation';
  const spoken = s.voice && r.video.voiceover && !r.video.voiceover.error;
  const notes = [...(s.voice_note ? [s.voice_note] : []), ...(r.video.voiceover?.error ? [`No voice-over: ${r.video.voiceover.error}`] : []), ...tapeNote(tapeOf(job.input, brief), r.video.tape)];
  const meta = {
    engine: ANIMATION_ENGINE_NAME, renderer: 'Blender 4.2 EEVEE', label: ANIMATION_LABEL,
    seconds: r.video.seconds, width: r.video.width, height: r.video.height, fps: settings.fps, aspect: settings.aspect,
    quality: settings.quality, style: settings.style, samples: spec.samples, frames: spec.frames, chunks: done.length,
    poster_path: r.video.poster ? paths.poster : null, script_path: scriptPath,
    ...(r.video.compression ? { compression: r.video.compression } : {}),
    ...(s.physics ? { physics: { simulated: true, shared_bake: s.physics.sim, bake_seconds: s.physics.seconds } } : {}),
    ...(spoken ? { voiceover: { ...r.video.voiceover, voice: s.voice.voice, language: LANGUAGE_NAMES[voiceLang(s.voice.voice)], text: s.voice.text } } : {}),
    ...(notes.length ? { notes } : {}),
    ...(job.input?.workspace_session ? { workspace_session: String(job.input.workspace_session).slice(0, 80) } : {}),
  };
  return {
    kind: 'done',
    output: {
      summary: `${title}: a ${r.video.seconds}-second ${settings.aspect} 3D animation (${spec.frames} frames, Blender EEVEE)${spoken ? ', with a voice-over' : ''}.`,
      seconds: r.video.seconds, aspect: settings.aspect, storage_path: paths.video, poster_path: meta.poster_path, engine: ANIMATION_ENGINE_NAME,
    },
    asset: {
      kind: 'video',
      title,
      version: { storage_bucket: BUCKET, storage_path: paths.video, mime: 'video/mp4', bytes: r.video.bytes, meta, prompt: (brief || title).slice(0, 8000) },
    },
  };
}

/** Decides the voice-over once, before the first join: the user's script or one ARO writes now (fitted to the length,
 *  without invented figures), or a note saying why there is none. Never blocks the video: it is saved either way. */
async function settleVoice(input: Record<string, any>, brief: string, seconds: number, s: Record<string, any>, ctx: JobContext): Promise<Record<string, any>> {
  const plan = voicePlan(input, brief, ctx.sandbox?.env);
  if (!plan) return { ...s, voice: null };
  if ('none' in plan) return { ...s, voice: null, voice_note: plan.none };
  let text = typeof input.voiceover === 'string' ? input.voiceover.trim() : '';
  if (!text) {
    try {
      const out = await completeText(ctx.endpoints, VOICEOVER_SYSTEM,
        `${voiceoverRules(seconds, plan.lang)}\nThe video (a 3D animation, no people): ${brief.slice(0, 1_500)}\nWrite the voice-over now.`,
        { maxTokens: 400, fetchImpl: ctx.fetchImpl, timeoutMs: Math.max(5_000, Math.min(60_000, ctx.timeLeft() - 40_000)) });
      ctx.onUsage?.({ model: out.endpoint.model, servedBy: out.endpoint.servedBy, input: out.usage?.input, output: out.usage?.output, latencyMs: out.latencyMs });
      text = dropInventedFigures(cleanScript(out.text), brief);
    } catch (err) {
      console.warn('video.blender: the voice-over was not written', err instanceof Error ? err.message : err);
    }
  }
  text = text ? fitScript(text, seconds, plan.lang) : '';
  return text
    ? { ...s, voice: { voice: plan.voice, text } }
    : { ...s, voice: null, voice_note: 'ARO could not write the voice-over in time, so this video has no voice-over.' };
}
