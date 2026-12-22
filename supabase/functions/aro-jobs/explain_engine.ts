// Explanation films (docs/DESIGN_VISUALIZATION.md).
//
//   explain.film    "show me how a processor works": a checked lesson when there is one, else the model writes parts, links and
//                   scenes and the code refuses what can't be drawn. Nothing is rendered: the page draws it. With target_asset_id,
//                   scene and change, only that scene is written again, as a new version of the same item.
//   explain.video   the same film as an MP4, only when asked for. Each scene is rendered by itself and kept under its mark, so
//                   after a change only what changed is rendered. The number of renders is limited for the whole job.

import { lessonFor } from '../_shared/explain/library.ts';
import { MAX_FILM_BRIEF } from '../_shared/explain/ask.ts';
import { filmVideo } from '../_shared/explain/page.ts';
import { compile, type FilmSpec, problems, sceneMarks, type SceneSpec } from '../_shared/explain/scene.ts';
import { FILM_SYSTEM, FILM_TOOL, filmText, readFilm, readScene, SCENE_SYSTEM, SCENE_TOOL, storedFilm, withScene } from '../_shared/explain/write.ts';
import { isJobId, runSandbox, SandboxError, type SandboxOutcome, sandboxResult } from '../_shared/sandbox.ts';
import type { JobContext, JobEngine, JobInput, StepResult } from './engines.ts';
import { ask, materialBlock, validateBrief } from './office_engine.ts';

const BUCKET = 'aro-assets', UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_WRITES = 3;
/** Failed renders a whole job may have, however many scenes there are. */
export const MAX_FAILED_RENDERS = 2;
const SIZES = { '16:9': { width: 1920, height: 1080 }, '9:16': { width: 1080, height: 1920 }, '1:1': { width: 1080, height: 1080 } };
type Aspect = keyof typeof SIZES;
const CONCEPT = 'A concept drawing: it shows the idea, not a real product. Nothing in it was measured.';

/** The one item in `from_assets`. (An updated video has both: the film it is made from, and itself as target_asset_id.) */
const madeFrom = (input: Record<string, any>): string | null => (Array.isArray(input.from_assets) && input.from_assets.length === 1 && UUID.test(String(input.from_assets[0])) ? input.from_assets[0] : null);
const changed = (input: Record<string, any>): string | null => (UUID.test(String(input.target_asset_id)) ? input.target_asset_id : null);

/** The film this job works on: read again from the user's own Library, never taken from the request. */
async function source(job: JobInput, ctx: JobContext, id: string | null): Promise<{ film: FilmSpec; title: string; text: string | null; lesson?: string } | null> {
  if (!ctx.db || !id) return null;
  const a = await ctx.db.rpc<{ title: string; text: string | null; meta: Record<string, unknown> | null } | null>('aro_asset_get', { p_user: job.userId, p_id: id });
  const film = storedFilm(a?.meta);
  return a && film ? { film, title: a.title, text: a.text } : null;
}

function finished(film: FilmSpec, made: 'lesson' | 'written' | 'revised', brief: string): StepResult {
  const f = compile(film), seconds = Math.round(f.scenes.reduce((n, s) => n + s.seconds, 0));
  const summary = `${film.title}: ${film.scenes.length} steps, about ${seconds} seconds. ${made === 'lesson' ? 'One of ARO\'s checked explanations. ' : ''}${CONCEPT}`;
  const steps = film.scenes.map((s) => s.title);
  return { kind: 'done', output: { summary, excerpt: summary, film: { made, steps, seconds } }, asset: { kind: 'text', title: film.title, version: { text: filmText(film, CONCEPT), mime: 'text/markdown', meta: { film, film_made: made }, prompt: brief.slice(0, 2_000) } } };
}

export const explainFilm: JobEngine = {
  id: 'explain.film', firstStep: 'write',
  validate(input) {
    if (input.target_asset_id === undefined && input.scene === undefined) return validateBrief(input, MAX_FILM_BRIEF);
    if (!changed(input)) return 'Choose one explanation to change.';
    if (!Number.isInteger(input.scene) || input.scene < 0 || input.scene > 20) return 'Choose the step to change.';
    const change = typeof input.change === 'string' ? input.change.trim() : '';
    return change.length < 3 || change.length > 1_000 ? 'Say what should be different, in up to 1,000 characters.' : null;
  },
  async step(job, ctx): Promise<StepResult> {
    const s = job.stepState, round = Number(s.round ?? 0) + 1, revise = job.input.scene !== undefined;
    const brief = String(revise ? job.input.change : job.input.brief).trim();
    const from = revise ? await source(job, ctx, changed(job.input)) : null;
    if (revise) {
      if (!from) return { kind: 'fail', message: 'That explanation could not be read. Make it again.' };
      const old = from.film.scenes[job.input.scene];
      if (!old) return { kind: 'fail', message: 'That step does not exist.' };
      // Results of the tools are not something to rewrite.
      if (from.film.scenes.some((x) => x.basis === 'design' || x.basis === 'verified')) return { kind: 'fail', message: 'This film shows a tested design and its results, so its steps can\'t be rewritten. Change the design instead.' };
    } else {
      const lesson = job.input.material ? null : lessonFor(brief);
      if (lesson) return finished(lesson.film, 'lesson', brief);
    }
    if (!ctx.endpoints.length) return { kind: 'fail', message: "ARO isn't reachable right now. Try again in a few minutes." };
    if (ctx.timeLeft() < 45_000) return { kind: 'continue', step: 'write', stepState: s, state: 'planning', stage: 'Working out the steps', progress: 0.1, yield: true };
    const fix = Array.isArray(s.fix) && s.fix.length ? `\n\nYour last version could not be drawn:\n${JSON.stringify(s.last)}\nCorrect this and send everything again:\n${s.fix.join('\n')}` : '';
    const got = revise
      ? await ask(ctx, SCENE_SYSTEM, `The film:\n${JSON.stringify(from!.film)}\n\nScene ${job.input.scene + 1} is to be changed. The user says:\n${brief}${fix}`, SCENE_TOOL, 1_500)
      : await ask(ctx, FILM_SYSTEM, `The request:\n${brief}${materialBlock(job.input.material)}${fix}`, FILM_TOOL, 5_000);
    let wrong = [got.why ?? ''], last: unknown;
    if (got.args) {
      const scene: SceneSpec | null = revise ? readScene(got.args) : null, film = scene ? withScene(from!.film, job.input.scene, scene) : readFilm(got.args);
      wrong = problems(film);
      last = scene ?? film;
      if (!wrong.length) {
        const drawn = compile(film);
        // A wire that finds no way would silently be missing from the picture.
        const lost = film.links.filter((l) => !drawn.links.some((x) => x.id === l.id));
        if (!lost.length) return finished(film, revise ? 'revised' : 'written', brief);
        wrong = [`There is no room for the ${lost.length === 1 ? 'link' : 'links'} ${lost.map((l) => l.id).join(', ')}. Use fewer parts or links.`];
      }
    }
    if (round >= MAX_WRITES) return { kind: 'fail', message: `This explanation could not be drawn: ${wrong[0].slice(0, 200)} Ask for a smaller part of it.` };
    return { kind: 'continue', step: 'write', stepState: { round, fix: wrong.slice(0, 12), last }, state: 'planning', stage: 'Correcting the steps', progress: 0.2 + round * 0.2 };
  },
};

const sizeOf = (input: Record<string, any>) => SIZES[(input.aspect ?? '16:9') as Aspect];
const wait = (ctx: JobContext, most: number) => Math.max(0, Math.min(most, ctx.timeLeft() - 12_000));

interface Rendering { marks?: string[]; ready?: number; reused?: number; failed?: number; job?: string; spent?: number; made?: { scene: number; seconds: number }[]; joining?: boolean }

export const explainVideo: JobEngine = {
  id: 'explain.video', firstStep: 'render',
  validate(input) {
    if (!madeFrom(input)) return 'Choose one explanation to make a video of.';
    return input.aspect !== undefined && !(String(input.aspect) in SIZES) ? 'The shape must be 16:9, 9:16 or 1:1.' : null;
  },
  async step(job, ctx): Promise<StepResult> {
    if (!ctx.sandbox || !ctx.storage) return { kind: 'fail', message: "Making videos isn't set up on this server yet." };
    const from = await source(job, ctx, madeFrom(job.input));
    if (!from) return { kind: 'fail', message: 'That explanation could not be read. Make it again.' };
    const size = sizeOf(job.input), aspect = job.input.aspect ?? '16:9', film = { ...compile(from.film, { theme: job.input.theme === 'light' ? 'light' : 'dark', tall: size.height > size.width }), ...size };
    const s: Rendering = { ...job.stepState as Rendering }, n = film.scenes.length;
    s.marks ??= await sceneMarks(film);
    const path = (i: number) => `${job.userId}/films/${s.marks![i]}.mp4`, video = `${job.userId}/videos/${job.id}.mp4`, poster = `${job.userId}/videos/${job.id}.jpg`;
    let at = s.ready ?? 0;
    const next = (state: Rendering, stage: string): StepResult => ({ kind: 'continue', step: 'render', stepState: state as Record<string, any>, state: 'processing', stage, progress: Math.min(0.95, 0.05 + 0.8 * (state.ready ?? 0) / n + (state.joining ? 0.05 : 0)) });
    // Scenes that were rendered before, for this user, are taken as they are.
    while (!s.job && at < n && await ctx.storage.signedDownloadUrl(BUCKET, path(at), 60).then(() => true, () => false)) { at++; s.reused = (s.reused ?? 0) + 1; }
    s.ready = at;
    s.joining = at >= n;
    const stage = s.joining ? 'Joining the scenes' : `Rendering scene ${at + 1} of ${n}`;
    let outcome: SandboxOutcome;
    try {
      if (isJobId(s.job)) outcome = await sandboxResult(s.job, ctx.sandbox, wait(ctx, 90_000));
      else if (s.joining) {
        outcome = await runSandbox({
          mode: 'join_video', segment_urls: await Promise.all(film.scenes.map((_, i) => ctx.storage!.signedDownloadUrl(BUCKET, path(i), 3600))), fps: 30, style: 'cartoon', timeout_seconds: 300,
          upload_url: await ctx.storage.signedUploadUrl(BUCKET, video), poster_upload_url: await ctx.storage.signedUploadUrl(BUCKET, poster),
        }, ctx.sandbox, wait(ctx, 60_000));
      } else outcome = await runSandbox({ mode: 'video', html: filmVideo(film, size, at), upload_url: await ctx.storage.signedUploadUrl(BUCKET, path(at)), quality: 'standard', fps: 30, timeout_seconds: 300 }, ctx.sandbox, wait(ctx, 60_000));
    } catch (err) {
      if (!(err instanceof SandboxError)) throw err;
      return again(err.message);
    }
    if (outcome.state === 'running') return next({ ...s, job: outcome.jobId }, stage);
    const r = outcome.result;
    if (r.exit_code !== 0 || !r.video) return again(String(r.output || 'no video came back'));
    const spent = Math.round(((s.spent ?? 0) + (Number(r.duration_ms) || 0) / 1000) * 10) / 10;
    if (!s.joining) {
      const made = [...s.made ?? [], { scene: at + 1, seconds: Math.round((Number(r.duration_ms) || 0) / 100) / 10 }];
      return next({ ...s, job: undefined, ready: at + 1, spent, made }, at + 1 < n ? `Rendering scene ${at + 2} of ${n}` : 'Joining the scenes');
    }
    const work = { scenes: n, rendered: s.made?.length ?? 0, reused: s.reused ?? 0, failed: s.failed ?? 0, render_seconds: spent, per_scene: s.made ?? [] };
    const summary = `${film.title}: a ${r.video.seconds}-second video in ${n} steps.${work.reused ? ` ${work.reused} of them ${work.reused === 1 ? 'was' : 'were'} already made.` : ''}`;
    return {
      kind: 'done', output: { summary, seconds: r.video.seconds, aspect, storage_path: video, poster_path: r.video.poster ? poster : null, work },
      asset: { kind: 'video', title: film.title.slice(0, 120), version: { storage_bucket: BUCKET, storage_path: video, mime: 'video/mp4', bytes: r.video.bytes, meta: { seconds: r.video.seconds, width: r.video.width, height: r.video.height, fps: 30, aspect, poster_path: r.video.poster ? poster : null, film_of: job.input.from_assets[0], work } } },
    };

    function again(why: string): StepResult {
      const failed = (s.failed ?? 0) + 1;
      if (failed > MAX_FAILED_RENDERS) return { kind: 'fail', message: `The video could not be made: ${why.slice(0, 160)} The explanation itself still plays.`, output: { work: { scenes: n, rendered: s.made?.length ?? 0, failed, render_seconds: s.spent ?? 0 } } };
      return next({ ...s, job: undefined, failed }, `${stage} again`);
    }
  },
};
