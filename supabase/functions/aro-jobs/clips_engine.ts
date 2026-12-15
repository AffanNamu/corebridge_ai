// ARO Clips 1.0 (docs/ARO_CLIPS.md): a long video the user uploaded becomes vertical shorts. Two engines in one plan:
//
//   video.clips  finds the moments. The sandbox scans the video in windows of 4 minutes, a few at a time (words with
//                times, shot changes, faces, loudness; each window saved to storage), then ARO reads the transcript and
//                picks the parts that stand on their own as shorts (rules pick them when no model answers). What it found
//                is saved next to the scans (analysis.json) and the transcript with the picks goes to the Library.
//   video.clip   makes one short (input.index), after video.clips: the sandbox reframes that part to 1080x1920 around
//                the faces, burns in word-by-word captions and masters the sound, and the short goes to the Library.
//
// Both read the same video (input.from_assets, one video of the user's) and share input.key, which names the folder
// the scans and the picks live in.

import { completeText } from '../_shared/llm/complete.ts';
import { isJobId, runSandbox, SandboxError, type SandboxOutcome, sandboxResult } from '../_shared/sandbox.ts';
import {
  type ClipPick,
  CLIP_ENGINE,
  clipsPaths,
  clipsSettings,
  CLIPS_ENGINE,
  CLIPS_LABEL,
  CUT_TIMEOUT_S,
  MAX_SOURCE_MINUTES,
  mergeScans,
  type MergedScan,
  PICK_SYSTEM,
  pickPrompt,
  readPicks,
  rulePicks,
  SCAN_CONCURRENCY,
  SCAN_TIMEOUT_S,
  scanWindows,
  SCAN_WINDOW_S,
  SCAN_OVERLAP_S,
  sentences,
  slice,
  transcriptMarkdown,
  validateClips,
} from '../_shared/clips.ts';
import type { JobContext, JobEngine, JobInput, StepResult } from './engines.ts';

const BUCKET = 'aro-assets';
const MAX_TRIES = 2;
const NOT_SET_UP = "ARO Clips isn't set up on this server yet.";
const VIDEO_MIME = /^video\/(mp4|quicktime|webm|x-matroska|x-m4v|3gpp)$/;

interface Window { start: number; seconds: number; tries: number }
interface RunningWindow extends Window { job: string }
interface Scanning { pending: Window[]; running: RunningWindow[]; done: { start: number; path: string }[]; seconds: number | null }

const wait = (ctx: JobContext, max: number) => Math.max(0, Math.min(max, ctx.timeLeft() - 12_000));

/** The video to cut: the job's one source that is a video file in the user's own folder. */
export function clipsSource(job: Pick<JobInput, 'userId' | 'sources'>): { path: string; title: string; assetId: string } | null {
  for (const s of job.sources ?? []) {
    const path = String(s.storage_path ?? '');
    if (s.kind === 'video' && path.startsWith(`${job.userId}/`) && !path.includes('..') && (VIDEO_MIME.test(String(s.mime ?? '')) || /\.(mp4|mov|webm|mkv|m4v)$/i.test(path))) {
      return { path, title: s.title, assetId: s.asset_id };
    }
  }
  return null;
}

const scanPath = (job: JobInput, start: number) => `${job.userId}/clips/${job.input.key}/scan-${String(Math.round(start)).padStart(5, '0')}.json`;

export const clipsFind: JobEngine = {
  id: CLIPS_ENGINE,
  firstStep: 'scan',
  validate: (input) => validateClips(input),
  async step(job, ctx): Promise<StepResult> {
    if (!ctx.sandbox || !ctx.storage) return { kind: 'fail', message: NOT_SET_UP };
    const source = clipsSource(job);
    if (!source) return { kind: 'fail', message: 'There is no video to cut. Choose a video you uploaded to your Library.' };
    switch (job.step || 'scan') {
      case 'scan':
        return await scan(job, source, ctx);
      case 'pick':
        return await pick(job, source, ctx);
      default:
        return { kind: 'fail', message: `Unknown step "${job.step}".` };
    }
  },
};

async function scan(job: JobInput, source: { path: string }, ctx: JobContext): Promise<StepResult> {
  const settings = clipsSettings(job.input);
  const s: Scanning = structuredClone(job.stepState.scanning ?? { pending: [{ start: 0, seconds: SCAN_WINDOW_S + SCAN_OVERLAP_S, tries: 0 }], running: [], done: [], seconds: null });
  let failure: string | null = null;
  const requeue = (w: Window, why: string) => {
    if (w.tries + 1 > MAX_TRIES) failure = `The video could not be read at ${Math.round(w.start)} s: ${why.slice(0, 300)}`;
    else s.pending.unshift({ start: w.start, seconds: w.seconds, tries: w.tries + 1 });
  };
  let queued = false;
  for (const [i, r] of [...s.running].entries()) {
    let outcome: SandboxOutcome;
    try {
      outcome = await sandboxResult(r.job, ctx.sandbox!, i === 0 ? wait(ctx, 45_000) : 0);
    } catch (err) {
      if (!(err instanceof SandboxError)) throw err;
      s.running = s.running.filter((x) => x.job !== r.job);
      requeue(r, err.message);
      continue;
    }
    if (outcome.state === 'running') {
      queued ||= !!outcome.queued;
      continue;
    }
    s.running = s.running.filter((x) => x.job !== r.job);
    const result = outcome.result;
    const found = result.scan;
    if (result.exit_code !== 0 || !found) {
      const why = String((result as any).error ?? result.output ?? 'nothing came back');
      // Problems with the file itself don't get better by trying again.
      if (/no picture|could not be read|longer than/i.test(why) && r.start === 0) return { kind: 'fail', message: why.split('\n')[0].slice(0, 300) };
      requeue(r, why);
      continue;
    }
    if (s.seconds === null) {
      s.seconds = found.source.seconds;
      if (s.seconds > MAX_SOURCE_MINUTES * 60) {
        return { kind: 'fail', message: `The video is ${Math.round(s.seconds / 60)} minutes long. ARO Clips takes videos up to ${MAX_SOURCE_MINUTES} minutes; trim it first.` };
      }
      if (s.seconds < 8) return { kind: 'fail', message: 'The video is too short to cut clips from.' };
      for (const [start, seconds] of scanWindows(s.seconds).slice(1)) s.pending.push({ start, seconds, tries: 0 });
    }
    const path = scanPath(job, r.start);
    await ctx.storage!.upload(BUCKET, path, new TextEncoder().encode(JSON.stringify(found)), 'application/json');
    s.done.push({ start: r.start, path });
  }
  if (failure) return { kind: 'fail', message: failure };

  if (ctx.timeLeft() > 30_000) {
    const url = await ctx.storage!.signedDownloadUrl(BUCKET, source.path, 3600);
    // Until the first window says how long the video is, it runs alone.
    while (s.pending.length && s.running.length < (s.seconds === null ? 1 : SCAN_CONCURRENCY)) {
      const next = s.pending.shift()!;
      try {
        const outcome = await runSandbox({
          mode: 'clips_scan', source_url: url, start: next.start, seconds: next.seconds, timeout_seconds: SCAN_TIMEOUT_S,
          ...(settings.language ? { language: settings.language } : {}),
        }, ctx.sandbox!, 0);
        s.running.push({ ...next, job: outcome.jobId });
      } catch (err) {
        if (!(err instanceof SandboxError)) throw err;
        requeue(next, err.message);
        if (failure) return { kind: 'fail', message: failure };
      }
    }
  }
  if (!s.pending.length && !s.running.length && s.seconds !== null) {
    return { kind: 'continue', step: 'pick', stepState: { ...job.stepState, scanning: s }, state: 'processing', stage: 'Choosing the best moments', progress: 0.8 };
  }
  const total = s.seconds === null ? null : scanWindows(s.seconds).length;
  return {
    kind: 'continue', step: 'scan', stepState: { ...job.stepState, scanning: s }, state: 'processing',
    stage: total === null
      ? (queued ? 'Waiting for a free worker' : 'Listening to the video')
      : `Listening and watching: ${s.done.length} of ${total} parts done${queued ? ' (waiting for a free worker)' : ''}`,
    progress: total === null ? 0.05 : Math.min(0.78, 0.05 + 0.73 * (s.done.length / total)),
  };
}

async function pick(job: JobInput, source: { title: string; assetId: string }, ctx: JobContext): Promise<StepResult> {
  const settings = clipsSettings(job.input);
  const s: Scanning = job.stepState.scanning;
  const scans = await Promise.all(s.done.map(async (d) => JSON.parse(new TextDecoder().decode((await ctx.storage!.download(BUCKET, d.path, 20_000_000)).body))));
  const merged = mergeScans(scans, s.seconds ?? 0);
  const sents = sentences(merged.words, merged.language);
  const fallback = rulePicks(merged, sents, settings.count, settings.seconds);
  let picks: ClipPick[] = fallback;
  let picker: 'aro' | 'rules' = 'rules';
  if (sents.length >= 3 && ctx.endpoints.length && ctx.timeLeft() > 25_000) {
    try {
      const out = await completeText(ctx.endpoints, PICK_SYSTEM, pickPrompt(sents, settings.count, settings.seconds, settings.brief, merged.language), {
        maxTokens: 900, fetchImpl: ctx.fetchImpl, timeoutMs: Math.max(10_000, Math.min(90_000, ctx.timeLeft() - 12_000)),
      });
      ctx.onUsage?.({ model: out.endpoint.model, servedBy: out.endpoint.servedBy, input: out.usage?.input, output: out.usage?.output, latencyMs: out.latencyMs });
      picks = readPicks(out.text, sents, settings.count, settings.seconds, fallback);
      if (picks.some((p) => p.by === 'aro')) picker = 'aro';
    } catch (err) {
      console.warn('video.clips: the picker model did not answer; using the rules', err instanceof Error ? err.message : err);
    }
  }
  if (!picks.length) {
    return { kind: 'fail', message: `No part of this ${Math.round(merged.seconds)}-second video is long enough for a ${settings.seconds}-second clip. Try shorter clips.` };
  }
  const paths = clipsPaths(job.userId, job.input.key);
  const analysis = {
    version: 1, seconds: merged.seconds, width: merged.width, height: merged.height, language: merged.language, picker,
    picks: picks.map((p) => ({ ...p, ...slice(merged, p) })),
  };
  await ctx.storage!.upload(BUCKET, paths.analysis, new TextEncoder().encode(JSON.stringify(analysis)), 'application/json');
  await ctx.storage!.remove(BUCKET, s.done.map((d) => d.path)).catch((e) => console.warn('video.clips: tidy-up failed', e));
  const title = `Clips from ${source.title || 'your video'}`.slice(0, 120);
  const short = picks.length < settings.count ? ` Only ${picks.length} part${picks.length === 1 ? '' : 's'} of the video fit${picks.length === 1 ? 's' : ''}.` : '';
  return {
    kind: 'done',
    output: {
      summary: `Found ${picks.length} moment${picks.length === 1 ? '' : 's'} for shorts in a ${merged.seconds < 90 ? `${Math.round(merged.seconds)}-second` : `${Math.round(merged.seconds / 60)}-minute`} video.${short}`,
      picks: picks.map(({ start, end, title, why, score, by }) => ({ start, end, title, why, score, by })),
      language: merged.language, words: merged.words.length, analysis_path: paths.analysis, engine: CLIPS_LABEL,
    },
    asset: {
      kind: 'text',
      title: `${title}: transcript and picks`,
      version: {
        text: transcriptMarkdown(title, merged, sents, picks), mime: 'text/markdown',
        meta: { engine: CLIPS_LABEL, source_asset: source.assetId, language: merged.language, picker, seconds: merged.seconds },
      },
    },
  };
}

// ------------------------------------------------------------------------------------------------- video.clip

export const clipCut: JobEngine = {
  id: CLIP_ENGINE,
  firstStep: 'cut',
  validate: (input) => validateClips(input, true),
  async step(job, ctx): Promise<StepResult> {
    if (!ctx.sandbox || !ctx.storage) return { kind: 'fail', message: NOT_SET_UP };
    const source = clipsSource(job);
    if (!source) return { kind: 'fail', message: 'There is no video to cut. Choose a video you uploaded to your Library.' };
    const settings = clipsSettings(job.input);
    const paths = clipsPaths(job.userId, job.input.key);
    const index = Number(job.input.index);
    let analysis: { seconds: number; language: string | null; picker: string; picks: (ClipPick & ReturnType<typeof slice>)[] };
    try {
      analysis = JSON.parse(new TextDecoder().decode((await ctx.storage.download(BUCKET, paths.analysis, 5_000_000)).body));
    } catch {
      return { kind: 'fail', message: 'The moments for this clip were not found. Make the clips again.' };
    }
    const p = analysis.picks?.[index];
    if (!p) return { kind: 'fail', message: `The video only had room for ${analysis.picks?.length ?? 0} clip${analysis.picks?.length === 1 ? '' : 's'}, so this one was not made (no credits used).` };
    const s = job.stepState;
    let outcome: SandboxOutcome;
    try {
      if (job.step === 'cut_wait' && isJobId(s.cut_job)) {
        outcome = await sandboxResult(s.cut_job, ctx.sandbox, wait(ctx, 90_000));
      } else {
        const tries = Number(s.tries ?? 0) + 1;
        if (tries > MAX_TRIES + 1) return { kind: 'fail', message: `The clip could not be made: ${String(s.problem ?? 'try again later').slice(0, 300)}` };
        s.tries = tries;
        outcome = await runSandbox({
          mode: 'clips_cut', source_url: await ctx.storage.signedDownloadUrl(BUCKET, source.path, 3600), timeout_seconds: CUT_TIMEOUT_S,
          start: p.start, end: p.end, words: p.words, cuts: p.cuts, faces: p.faces, captions: settings.captions,
          ...(analysis.language ? { language: analysis.language } : {}),
          upload_url: await ctx.storage.signedUploadUrl(BUCKET, paths.clip(index)),
          poster_upload_url: await ctx.storage.signedUploadUrl(BUCKET, paths.poster(index)),
        }, ctx.sandbox, wait(ctx, 90_000));
      }
    } catch (err) {
      if (!(err instanceof SandboxError)) throw err;
      const { cut_job: _, ...rest } = s;
      return { kind: 'continue', step: 'cut', stepState: { ...rest, problem: err.message }, state: 'processing', stage: 'Trying the clip again', progress: 0.1 };
    }
    if (outcome.state === 'running') {
      return {
        kind: 'continue', step: 'cut_wait', stepState: { ...s, cut_job: outcome.jobId }, state: 'processing',
        stage: outcome.queued ? 'Waiting for a free worker' : outcome.stage === 'mastering the sound' ? 'Mastering the sound' : 'Framing, captioning and encoding',
        progress: outcome.queued ? 0.1 : 0.5,
      };
    }
    const r = outcome.result;
    const { cut_job: _, ...rest } = s;
    if (r.exit_code !== 0 || !r.clip) {
      return { kind: 'continue', step: 'cut', stepState: { ...rest, problem: String((r as any).error ?? r.output ?? '').slice(-500) }, state: 'processing', stage: 'Trying the clip again', progress: 0.1 };
    }
    const c = r.clip;
    const framed = c.shots.filter((x) => x.mode === 'crop').length;
    const meta = {
      engine: CLIPS_LABEL, label: CLIPS_LABEL, seconds: c.seconds, width: c.width, height: c.height, aspect: '9:16',
      poster_path: c.poster ? paths.poster(index) : null, source_asset: source.assetId, from: p.start, to: p.end,
      captions: c.captions, language: analysis.language, picked_by: p.by, why: p.why || null, shots: c.shots.length, framed_on_faces: framed,
      ...(c.sound ? { sound: c.sound } : {}),
    };
    return {
      kind: 'done',
      output: {
        summary: `${p.title} (${Math.round(c.seconds)} s, 9:16${c.captions ? ', captioned' : ''}).`,
        seconds: c.seconds, aspect: '9:16', storage_path: paths.clip(index), poster_path: meta.poster_path, engine: CLIPS_LABEL,
        from: p.start, to: p.end,
      },
      asset: {
        kind: 'video',
        title: p.title,
        version: { storage_bucket: BUCKET, storage_path: paths.clip(index), mime: 'video/mp4', bytes: c.bytes, meta, prompt: `Clip ${index + 1} of ${source.title}`.slice(0, 8000) },
      },
    };
  },
};

/** Exposed for tests: the merged scan of a finished clips job is in analysis.json. */
export type { MergedScan };
