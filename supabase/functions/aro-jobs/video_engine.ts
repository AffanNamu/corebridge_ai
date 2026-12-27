// video.motion — ARO Video 1.1: "make a video about …" becomes a finished MP4 in the Library.
//
//   direct  ARO 1.5 writes a storyboard (story, beats, look); code checks taste and timing (storyboard.ts).
//   render  ARO's motion kit turns it into a HyperFrames composition (compose.ts); the sandbox renders it
//           to MP4 and uploads it to the user's private storage through one-time signed links.
//   wait    collects the render (it can outlast one invocation; the job resumes here after a restart).
//
// No AI footage: motion design (kinetic type, numbers, lists, quotes) that is rendered deterministically, so the
// same storyboard always gives the same video. With ARO Voice on, a request for a voice-over or narration gets one:
// the director writes the script with the storyboard, code fits it to the length and removes invented figures, and
// the sandbox speaks it (Kokoro, watermarked) and adds it as the video's sound (_shared/voice.ts).

import { completeText } from '../_shared/llm/complete.ts';
import { isJobId, runSandbox, type SandboxOutcome, sandboxResult } from '../_shared/sandbox.ts';
import { AD_DEFAULTS, adDirection, adFacts, adFallback, guardAd, isAdRequest } from '../_shared/video/ad.ts';
import { composeVideo, musicFor, soundCues } from '../_shared/video/compose.ts';
import {
  type Aspect,
  directorPrompt,
  DIRECTOR_SYSTEM,
  fallbackStoryboard,
  fixStoryboard,
  MAX_SECONDS,
  MIN_SECONDS,
  parseStoryboard,
  type Storyboard,
  totalSeconds,
} from '../_shared/video/storyboard.ts';
import {
  dropInventedFigures,
  fitScript,
  isVoice,
  LANGUAGE_NAMES,
  type VoiceLang,
  voiceLang,
  voiceoverRules,
  voicePlan,
} from '../_shared/voice.ts';
import { isTape, tapeNote, tapeOf } from '../_shared/video/tape.ts';
import type { JobContext, JobEngine, StepResult } from './engines.ts';

export const VIDEO_ENGINE_NAME = 'ARO Video 1.1';
const BUCKET = 'aro-assets';
const MAX_RENDERS = 3;
/** The sandbox may take this long for one render (installs on a cold worker + rendering). */
const RENDER_TIMEOUT_S = 480;

const ASPECTS: Aspect[] = ['16:9', '9:16', '1:1'];

/** The aspect the request asks for, if it says (vertical/TikTok/Reels/Shorts/Status → 9:16, square → 1:1). */
export function aspectFromBrief(brief: string): Aspect | undefined {
  const t = brief.toLowerCase();
  if (/\b9\s*:\s*16\b|\bvertical\b|\bportrait\b|\btik\s?tok\b|\breels?\b|\bshorts\b|\bstatus\b|\bstor(y|ies) (video|post)\b/.test(t)) return '9:16';
  if (/\b1\s*:\s*1\b|\bsquare\b/.test(t)) return '1:1';
  if (/\b16\s*:\s*9\b|\blandscape\b|\bwide(screen)?\b|\byoutube\b/.test(t)) return '16:9';
  return undefined;
}

/** The length the request asks for, in seconds, if it says ("30-second", "1 minute", "45s"). */
export function secondsFromBrief(brief: string): number | undefined {
  const t = brief.toLowerCase();
  const min = t.match(/\b(\d+(?:\.\d+)?|one|a)\s*-?\s*(minute|min)\b/);
  if (min) return Math.round((min[1] === 'one' || min[1] === 'a' ? 1 : Number(min[1])) * 60);
  const sec = t.match(/\b(\d{1,3})\s*-?\s*(seconds?|secs?|s)\b/);
  return sec ? Number(sec[1]) : undefined;
}

const clampSeconds = (n: unknown) => {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, Math.round(v))) : undefined;
};

/** The inputs the engine works from: what the user asked for, then what the request says, then defaults. */
export function videoOptions(input: Record<string, any>) {
  const brief = String(input.brief ?? '').trim();
  // An ad for the user's business: vertical and 15 seconds unless the request says otherwise (it will mostly be posted
  // to WhatsApp Status, Instagram and TikTok).
  const ad = typeof input.ad === 'boolean' ? input.ad : isAdRequest(brief);
  const aspect: Aspect | undefined = ASPECTS.includes(input.aspect) ? input.aspect : aspectFromBrief(brief) ?? (ad ? AD_DEFAULTS.aspect : undefined);
  const seconds = clampSeconds(input.seconds) ?? clampSeconds(secondsFromBrief(brief)) ?? (ad ? AD_DEFAULTS.seconds : 20);
  return { brief, aspect, seconds, ad };
}

/** The words spoken over the video: the user's own script, else the director's (without invented figures), else the
 *  storyboard's on-screen words; always fitted to the video's length. */
export function voiceScript(storyboard: Storyboard, input: Record<string, any>, brief: string, lang: VoiceLang): string {
  const own = typeof input.voiceover === 'string' ? input.voiceover.trim() : '';
  let script = own || dropInventedFigures(storyboard.voiceover ?? '', brief);
  if (!script) {
    script = storyboard.beats.filter((b) => b.kind !== 'chart').map((b) => {
      const line = b.kind === 'list' ? (b.items ?? []).join(', ') : [b.text, b.sub].filter(Boolean).join(', ');
      return /[.!?。！？]$/.test(line) ? line : `${line}.`;
    }).join(' ');
  }
  return fitScript(script.slice(0, 4_000), totalSeconds(storyboard), lang);
}

/**
 * ARO Sound for a video: a music bed, sound effects on the motion, and captions under a voice-over, unless the request
 * or the input says otherwise ("no music", "without sound effects", "no captions", "silent"). Null: no sound at all
 * (the video keeps only its voice-over, if it has one).
 */
export function soundPlan(input: Record<string, any>, brief: string, storyboard: Storyboard, voice: boolean, seed = 0) {
  const t = brief.toLowerCase();
  const no = (what: string) => new RegExp(`\\b(no|without|skip|drop|zero)\\s+(the\\s+|any\\s+)?(${what})\\b`).test(t);
  if (input.sound === false || /\b(silent|mute|muted)\b/.test(t) || no('sounds?(?!\\s+effects)|audio')) return null;
  const music = input.music === false || no('music|soundtrack|background music') ? '' : musicFor(storyboard);
  const cues = input.sfx === false || no('sound effects|sfx|effects') ? [] : soundCues(storyboard, { voice });
  const captions = voice && (typeof input.captions === 'boolean' ? input.captions : !no('captions|subtitles|subs'));
  if (!music && !cues.length && !captions && !voice) return null;
  return { music, cues, captions, seed };
}

/** A stable number from a job id, so a re-render makes the same sound. */
const seedOf = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 1_000_000;

/** How many times the director is asked before the storyboard is built from the request itself. */
const DIRECT_TRIES = 5;

/** The storyboard, or 'wait' when ARO did not answer in time (a cold GPU wakes up in a minute or two; try again). */
async function direct(brief: string, opts: { seconds: number; aspect?: Aspect; voiceover?: string; ad?: boolean }, ctx: JobContext, lastTry: boolean): Promise<{ storyboard: Storyboard; notes: string[] } | 'wait'> {
  const made = await directOnce(brief, opts, ctx, lastTry);
  if (made === 'wait' || !opts.ad) return made;
  // An ad: contacts and figures exactly as the user gave them, and the contact on the last scene.
  const guarded = guardAd(made.storyboard, adFacts(brief), brief);
  return { storyboard: guarded.storyboard, notes: [...made.notes, ...guarded.notes] };
}

async function directOnce(brief: string, opts: { seconds: number; aspect?: Aspect; voiceover?: string; ad?: boolean }, ctx: JobContext, lastTry: boolean): Promise<{ storyboard: Storyboard; notes: string[] } | 'wait'> {
  try {
    const out = await completeText(ctx.endpoints, DIRECTOR_SYSTEM, directorPrompt(brief, { ...opts, ad: opts.ad ? adDirection(adFacts(brief)) : undefined }), {
      maxTokens: 1_200,
      fetchImpl: ctx.fetchImpl,
      // A cold ARO GPU takes about two minutes to answer its first request: give it as long as this run allows.
      timeoutMs: Math.max(5_000, Math.min(120_000, ctx.timeLeft() - 8_000)),
    });
    ctx.onUsage?.({ model: out.endpoint.model, servedBy: out.endpoint.servedBy, input: out.usage?.input, output: out.usage?.output, latencyMs: out.latencyMs });
    const parsed = parseStoryboard(out.text);
    if (parsed) return fixStoryboard(parsed, { seconds: opts.seconds, aspect: opts.aspect, brief });
    console.warn(`video.motion: the storyboard was not JSON (${out.text.length} chars): ${out.text.slice(0, 160).replace(/\s+/g, ' ')}`);
  } catch (err) {
    // ARO may be starting up: ask again on the next run, then build the storyboard from the request itself.
    console.warn(`video.motion: the director did not answer: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`);
    if (!lastTry) return 'wait';
  }
  return opts.ad ? adFallback(brief, adFacts(brief), { seconds: opts.seconds, aspect: opts.aspect }) : fallbackStoryboard(brief, { seconds: opts.seconds, aspect: opts.aspect });
}

const SHAPE_NAMES: Record<Aspect, string> = { '16:9': 'wide', '9:16': 'vertical', '1:1': 'square' };

/**
 * A remake of a finished ARO video in another shape: the same storyboard (story, words, look, timing) laid out for the
 * new shape, so ARO is not asked again and the facts stay exactly as approved. The new video links back to the original.
 */
export function remakeJob(asset: Record<string, any>, aspect: string): { title: string; input: Record<string, unknown> } | string {
  if (!ASPECTS.includes(aspect as Aspect)) return 'The shape must be 16:9, 9:16 or 1:1.';
  const board = asset?.meta?.storyboard;
  if (asset?.kind !== 'video' || !board || typeof board !== 'object' || !Array.isArray(board.beats)) {
    return 'Only videos made by ARO Video can be remade in another shape.';
  }
  if ((asset.meta.aspect ?? board.aspect) === aspect) return `This video is already ${aspect}.`;
  const storyboard = { ...board, aspect } as Storyboard;
  const title = String(board.title || asset.title || 'Video');
  const prompt = typeof asset.prompt === 'string' ? asset.prompt.trim() : '';
  return {
    title: `${title} (${SHAPE_NAMES[aspect as Aspect]})`.slice(0, 200),
    input: {
      brief: (prompt.length >= 5 ? prompt : `A video: ${title}`).slice(0, 2000),
      aspect,
      ...(isTape(asset.meta.tape) ? { tape: asset.meta.tape } : {}),
      ...(asset.meta.voiceover?.voice ? { voiceover: true, voice: asset.meta.voiceover.voice } : { voiceover: false }),
      seconds: clampSeconds(totalSeconds(storyboard)) ?? 20,
      storyboard,
      from_assets: [asset.id],
    },
  };
}

/** What the render is doing, in words for the app, and how far along it is. */
function renderStage(outcome: { queued?: boolean; stage?: string }, waits: number): { stage: string; progress: number } {
  if (outcome.stage === 'uploading') return { stage: 'Saving the video to your Library', progress: 0.95 };
  if (outcome.stage === 'old tape') return { stage: 'Giving it the look of an old tape', progress: 0.92 };
  if (outcome.stage === 'compressing') return { stage: 'Compressing the video', progress: 0.92 };
  if (outcome.stage === 'mixing the sound') return { stage: 'Mixing the music, sound effects and voice', progress: 0.9 };
  if (outcome.stage === 'voice-over') return { stage: 'Recording the voice-over', progress: 0.4 };
  if (outcome.stage === 'checking the frames') return { stage: 'Checking every scene fits the frame', progress: 0.42 };
  if (outcome.stage === 'rendering') return { stage: 'Rendering the video', progress: Math.min(0.9, 0.45 + waits * 0.08) };
  if (outcome.stage === 'setting up') return { stage: 'Getting the renderer ready', progress: 0.38 };
  if (outcome.queued) return { stage: 'Waiting for a free renderer', progress: 0.3 };
  return { stage: 'Rendering the video', progress: Math.min(0.9, 0.35 + waits * 0.1) };
}

function pathsFor(job: { id: string; userId: string }) {
  return { video: `${job.userId}/videos/${job.id}.mp4`, poster: `${job.userId}/videos/${job.id}.jpg` };
}

export const videoMotion: JobEngine = {
  id: 'video.motion',
  firstStep: 'direct',
  validate(input) {
    const brief = typeof input.brief === 'string' ? input.brief.trim() : '';
    if (brief.length < 5) return 'Say what the video should be about.';
    if (brief.length > 2000) return 'Keep the request under 2,000 characters.';
    if (input.aspect !== undefined && !ASPECTS.includes(input.aspect)) return 'The shape must be 16:9, 9:16 or 1:1.';
    if (input.voiceover !== undefined && typeof input.voiceover !== 'boolean' && typeof input.voiceover !== 'string') return 'voiceover must be true, false or the script.';
    if (typeof input.voiceover === 'string' && input.voiceover.length > 4000) return 'Keep the voice-over script under 4,000 characters.';
    if (input.voice !== undefined && !isVoice(input.voice)) return 'Unknown voice.';
    if (input.tape !== undefined && input.tape !== 'none' && !isTape(input.tape)) return 'Unknown tape look.';
    for (const key of ['sound', 'music', 'sfx', 'captions', 'ad']) {
      if (input[key] !== undefined && typeof input[key] !== 'boolean') return `${key} must be true or false.`;
    }
    if (input.seconds !== undefined && !(Number(input.seconds) >= MIN_SECONDS && Number(input.seconds) <= MAX_SECONDS)) {
      return `The length must be between ${MIN_SECONDS} and ${MAX_SECONDS} seconds.`;
    }
    return null;
  },
  async step(job, ctx): Promise<StepResult> {
    const { brief, aspect, seconds, ad } = videoOptions(job.input);
    const s = job.stepState;
    switch (job.step || 'direct') {
      case 'direct': {
        const given = job.input.storyboard && typeof job.input.storyboard === 'object' ? job.input.storyboard : null;
        const tries = Number(s.direct_tries ?? 0) + 1;
        const plan = voicePlan(job.input, brief, ctx.sandbox?.env);
        const rules = plan && 'voice' in plan && typeof job.input.voiceover !== 'string' ? voiceoverRules(seconds, plan.lang) : undefined;
        const made = given ? fixStoryboard(given, { seconds, aspect, brief }) : await direct(brief, { seconds, aspect, voiceover: rules, ad }, ctx, tries >= DIRECT_TRIES);
        if (made === 'wait') {
          return { kind: 'continue', step: 'direct', stepState: { direct_tries: tries }, state: 'planning', stage: 'Waking up ARO to write the storyboard', progress: 0.05 };
        }
        const { storyboard } = made;
        const notes = [...made.notes];
        let voice: { voice: string; text: string } | undefined;
        if (plan && 'none' in plan) notes.push(plan.none);
        if (plan && 'voice' in plan) {
          const text = voiceScript(storyboard, job.input, brief, plan.lang);
          if (text) voice = { voice: plan.voice, text };
          else notes.push('The voice-over script came out empty, so this video has no voice-over.');
        }
        const sound = soundPlan(job.input, brief, storyboard, !!voice, seedOf(job.id));
        return {
          kind: 'continue', step: 'render', stepState: { storyboard, notes, renders: 0, ...(voice ? { voice } : {}), ...(sound ? { sound } : {}) },
          state: 'processing',
          stage: `Rendering ${storyboard.beats.length} scenes (${totalSeconds(storyboard)}s, ${storyboard.aspect})${voice ? ' with a voice-over' : ''}`, progress: 0.2,
        };
      }
      case 'render': {
        if (!ctx.sandbox || !ctx.storage) return { kind: 'fail', message: "Video rendering isn't set up on this server yet." };
        const storyboard = s.storyboard as Storyboard;
        const renders = Number(s.renders ?? 0) + 1;
        if (renders > MAX_RENDERS) return { kind: 'fail', message: 'The video could not be rendered. Try again later.' };
        const paths = pathsFor(job);
        const [uploadUrl, posterUrl] = await Promise.all([
          ctx.storage.signedUploadUrl(BUCKET, paths.video),
          ctx.storage.signedUploadUrl(BUCKET, paths.poster),
        ]);
        let outcome: SandboxOutcome;
        try {
          outcome = await runSandbox({
            mode: 'video', html: composeVideo(storyboard), upload_url: uploadUrl, poster_upload_url: posterUrl,
            quality: 'standard', fps: 30, timeout_seconds: RENDER_TIMEOUT_S,
            ...(tapeOf(job.input, brief) ? { tape: tapeOf(job.input, brief) } : {}),
            ...(s.voice ? { voiceover: { text: s.voice.text, voice: s.voice.voice } } : {}),
            ...(s.sound ? { sound: s.sound } : {}),
          }, ctx.sandbox, Math.max(0, Math.min(20_000, ctx.timeLeft() - 10_000)));
        } catch (err) {
          return renderAgain({ ...s, renders }, err instanceof Error ? err.message : String(err));
        }
        return finishOrWait(outcome, { ...s, renders }, job, brief);
      }
      case 'wait': {
        if (!ctx.sandbox) return { kind: 'fail', message: "Video rendering isn't set up on this server yet." };
        if (!isJobId(s.render_job)) return { kind: 'continue', step: 'render', stepState: s, stage: 'Starting the render again', progress: 0.3 };
        let outcome: SandboxOutcome;
        try {
          outcome = await sandboxResult(s.render_job, ctx.sandbox, Math.max(2_000, Math.min(100_000, ctx.timeLeft() - 10_000)));
        } catch (err) {
          return renderAgain(s, err instanceof Error ? err.message : String(err));
        }
        return finishOrWait(outcome, s, job, brief);
      }
      default:
        return { kind: 'fail', message: `Unknown step "${job.step}".` };
    }
  },
};

function renderAgain(s: Record<string, any>, why: string): StepResult {
  if (Number(s.renders ?? 0) >= MAX_RENDERS) return { kind: 'fail', message: `The video could not be rendered: ${why.slice(0, 200)}` };
  const { render_job: _, ...rest } = s;
  return { kind: 'continue', step: 'render', stepState: rest, stage: 'The render stopped; trying again', progress: 0.3 };
}

function finishOrWait(outcome: SandboxOutcome, s: Record<string, any>, job: { id: string; userId: string; input?: Record<string, any> }, brief: string): StepResult {
  const storyboard = s.storyboard as Storyboard;
  if (outcome.state === 'running') {
    const waits = Number(s.waits ?? 0) + 1;
    return { kind: 'continue', step: 'wait', stepState: { ...s, render_job: outcome.jobId, waits }, state: 'processing', ...renderStage(outcome, waits) };
  }
  const r = outcome.result;
  if (r.exit_code !== 0 || !r.video) return renderAgain(s, r.output || 'no video came back');
  const paths = pathsFor(job);
  const spoken = s.voice && r.video.voiceover && !r.video.voiceover.error;
  const sound = r.video.sound && !r.video.sound.error ? r.video.sound : null;
  const notes = [
    ...(s.notes ?? []),
    ...(r.video.voiceover?.error ? [`No voice-over: ${r.video.voiceover.error}`] : []),
    ...(r.video.sound?.error && !r.video.voiceover?.error ? [`No music or sound effects: ${r.video.sound.error}`] : []),
    ...frameNotes(r.video.frames), ...tapeNote(tapeOf(job.input ?? {}, brief), r.video.tape),
  ];
  const meta = {
    engine: VIDEO_ENGINE_NAME, seconds: r.video.seconds, width: r.video.width, height: r.video.height, fps: r.video.fps,
    aspect: storyboard.aspect, look: storyboard.look, type: storyboard.type, beats: storyboard.beats.length,
    poster_path: r.video.poster ? paths.poster : null, storyboard, notes,
    ...(r.video.compression ? { compression: r.video.compression } : {}),
    ...(r.video.tape?.look ? { tape: r.video.tape.look } : {}),
    ...(spoken ? { voiceover: { ...r.video.voiceover, voice: s.voice.voice, language: LANGUAGE_NAMES[voiceLang(s.voice.voice)], text: s.voice.text } } : {}),
    ...(sound ? { sound } : {}),
    ...(r.video.captions?.lines ? { captions: r.video.captions } : {}),
    ...(r.video.frames && !r.video.frames.error ? { frames: r.video.frames } : {}),
    ...(Array.isArray(job.input?.from_assets) && job.input.storyboard ? { remade_from: job.input.from_assets[0] } : {}),
  };
  return {
    kind: 'done',
    output: {
      summary: `${storyboard.title}: a ${r.video.seconds}-second ${storyboard.aspect} video in ${storyboard.beats.length} scenes${withWhat(!!spoken, sound, r.video.captions?.lines)}.`,
      seconds: r.video.seconds, aspect: storyboard.aspect, storage_path: paths.video, poster_path: meta.poster_path, engine: VIDEO_ENGINE_NAME,
    },
    asset: {
      kind: 'video',
      title: storyboard.title.slice(0, 120) || 'Video',
      version: { storage_bucket: BUCKET, storage_path: paths.video, mime: 'video/mp4', bytes: r.video.bytes, meta, prompt: brief.slice(0, 8000) },
    },
  };
}

/** ", with a voice-over, music and captions" — what the finished video has. */
export function withWhat(spoken: boolean, sound: Record<string, any> | null, captions?: number): string {
  const parts = [
    ...(spoken ? ['a voice-over'] : []),
    ...(sound?.music ? ['music'] : []),
    ...(sound?.effects ? ['sound effects'] : []),
    ...(captions ? ['captions'] : []),
  ];
  if (!parts.length) return '';
  return `, with ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`}`;
}

/** What the frame check (sandbox) found, in words for the user: what it fixed and what may still look wrong. */
export function frameNotes(frames: Record<string, any> | undefined): string[] {
  if (!frames || frames.error) return [];
  const notes: string[] = [];
  const left: { beat: number; kind: string }[] = Array.isArray(frames.left) ? frames.left : [];
  if (frames.found && frames.fixes) notes.push(`Fixed the layout before rendering: ${frames.found === 1 ? 'one scene had text' : `${frames.found} problems with text`} that ran off the frame or overlapped.`);
  const crowded = [...new Set(left.filter((x) => x.kind !== 'blank').map((x) => x.beat + 1))];
  if (crowded.length) notes.push(`Scene ${crowded.join(', ')} may still look crowded; a shorter line there would help.`);
  const blank = [...new Set([...(Array.isArray(frames.blank) ? frames.blank : []), ...left.filter((x) => x.kind === 'blank').map((x) => x.beat)])]
    .map((i: number) => i + 1).sort((a, b) => a - b);
  if (blank.length) notes.push(`Scene ${blank.join(', ')} looked empty when checked.`);
  return notes;
}
