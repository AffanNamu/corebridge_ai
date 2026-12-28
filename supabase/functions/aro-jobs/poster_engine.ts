// poster.make — posters, flyers, invitations and covers drawn by ARO's own code (docs/POSTERS.md).
//
//   write  the model chooses the words, the picture, the colours and the layout (never coordinates). What the user did not say
//          (a date, a price, a link) is taken off. A change that is clear by itself ("make it square") needs no model.
//   draw   the page is photographed in the sandbox as PNG (300 dots an inch on A4) and PDF. The page measures itself: what does
//          not fit, lies on top of something or can't be read is not saved, it is laid out differently and drawn again.
//
// The user's own pictures (photo_paths: a photo, a logo, or a design they like) are looked at first, once, by the vision model
// (_shared/poster/photo.ts): what each one is and whether it may be used. They are placed as they are, never changed.
//
// With target_asset_id and change, the same poster is changed, as a new version. variant n of a request for several ideas gets
// another picture, other colours and another layout.

import { quickRefusal } from '../_shared/image_safety.ts';
import { ART } from '../_shared/poster/art.ts';
import { type Change, formatFrom, MAX_POSTER_BRIEF, readChange } from '../_shared/poster/ask.ts';
import { type Drawn, posterProgram, readDrawn } from '../_shared/poster/draw.ts';
import { keptLogo, keptPhoto, lookAtPictures, lookRefusal, MAX_POSTER_PICTURES, ownFile, type PosterLogo, type PosterPhoto } from '../_shared/poster/photo.ts';
import { COLOURS, coloursOf, fitting, type Format, FORMATS, honest, LAYOUTS, type Layout, type PosterSpec, readPoster } from '../_shared/poster/spec.ts';
import { asSent, EDIT_SYSTEM, picturesNote, POSTER_SYSTEM, POSTER_TOOL, posterText } from '../_shared/poster/write.ts';
import { dark } from '../_shared/poster/art.ts';
import { isJobId, runSandbox, SandboxError, type SandboxOutcome, sandboxResult } from '../_shared/sandbox.ts';
import { inspectPicture } from '../_shared/vision/image_info.ts';
import { sniffImage } from './model3d_engine.ts';
import { dataUrl } from './model3d_photo.ts';
import type { JobContext, JobEngine, JobInput, StepResult } from './engines.ts';
import { ask, materialBlock, validateBrief } from './office_engine.ts';

const BUCKET = 'aro-assets', UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const POSTER_ENGINE_NAME = 'ARO Poster 1.0';
export const MAX_DRAWINGS = 4;
const MAX_FAILED = 2, MAX_SAID = 6_000, MAX_LOOKED_AT = 12_000_000, SHARP = 110;

/** The print picture, the PDF, and the small picture for lists (its name is the one `aro_asset_posters` knows). */
export const posterPaths = (job: { id: string; userId: string }) => ({
  png: `${job.userId}/images/${job.id}/poster.png`, pdf: `${job.userId}/images/${job.id}/poster.pdf`, small: `${job.userId}/images/${job.id}/image.png`,
});

/** The poster an earlier job made: from the user's own Library, never from the request. */
async function earlier(job: JobInput, ctx: JobContext): Promise<{ spec: PosterSpec; said: string; seed: string } | null> {
  if (!ctx.db || !UUID.test(String(job.input.target_asset_id))) return null;
  const a = await ctx.db.rpc<{ meta?: Record<string, any> | null } | null>('aro_asset_get', { p_user: job.userId, p_id: job.input.target_asset_id });
  const m = a?.meta?.poster, spec = readPoster(m?.spec);
  if (spec) {
    const photo = keptPhoto(m.spec.photo, job.userId), logo = keptLogo(m.spec.logo, job.userId);
    if (photo) spec.photo = photo;
    if (logo) spec.logo = logo;
    if (photo && m.spec.layout in LAYOUTS) spec.layout = m.spec.layout;
    fitting(spec);
  }
  return spec ? { spec, said: String(m.said ?? ''), seed: String(m.seed ?? job.id) } : null;
}

/** Another picture, other colours of the same brightness and another layout, always the same ones for the same poster. */
export function variantOf(s: PosterSpec, n: number): PosterSpec {
  if (!(n > 0)) return s;
  const near = ART[s.art].near, bright = dark(coloursOf(s).ground), same = Object.keys(COLOURS).filter((k) => k !== s.colours && dark(COLOURS[k].ground) === (n % 2 ? !bright : bright));
  const at = [...s.title].reduce((a, c) => (a * 31 + c.codePointAt(0)!) >>> 0, 7);
  const layouts = (Object.keys(LAYOUTS) as Layout[]).filter((l) => l !== 'giant' && l !== s.layout);
  return fitting({ ...s, facts: [...s.facts], art: near[(n - 1) % near.length], colours: typeof s.colours === 'string' ? same[(at + n) % same.length] : s.colours, layout: layouts[(n - 1) % layouts.length] });
}

/** What did not fit is laid out differently. Words are only left out at the very end, and the user is told. */
export function relaid(s: PosterSpec, faults: string[]): PosterSpec | null {
  const room = faults.some((f) => /too long|too close|more words|on top of|too small/.test(f)), next: PosterSpec = { ...s, facts: [...s.facts] };
  if (s.layout !== 'split') { next.layout = 'split'; return next; }
  if (room && next.line) { delete next.line; return next; }
  if (room && next.facts.length > 3) { next.facts = next.facts.slice(0, next.facts.length - 1); return next; }
  return null;
}

const wait = (ctx: JobContext) => Math.max(0, Math.min(75_000, ctx.timeLeft() - 15_000));

export const posterMake: JobEngine = {
  id: 'poster.make', firstStep: 'write',
  validate(input) {
    if (input.format !== undefined && !(String(input.format) in FORMATS)) return `The size must be one of: ${Object.keys(FORMATS).join(', ')}.`;
    if (input.variant !== undefined && !(Number.isInteger(input.variant) && input.variant >= 0 && input.variant < 8)) return 'The number of the idea must be between 0 and 7.';
    const p = input.photo_paths;
    if (p !== undefined && (!Array.isArray(p) || !p.length || p.length > MAX_POSTER_PICTURES || p.some((x: unknown) => typeof x !== 'string' || x.length > 500 || x.includes('..')))) return `Attach at most ${MAX_POSTER_PICTURES} pictures.`;
    if (input.target_asset_id === undefined && input.change === undefined) return validateBrief(input, MAX_POSTER_BRIEF);
    if (!UUID.test(String(input.target_asset_id))) return 'Choose one poster to change.';
    const change = typeof input.change === 'string' ? input.change.trim() : '';
    return change.length < 3 || change.length > 1_000 ? 'Say what should be different, in up to 1,000 characters.' : null;
  },

  async step(job, ctx): Promise<StepResult> {
    if (!ctx.sandbox || !ctx.storage) return { kind: 'fail', message: "Making posters isn't set up on this server yet." };
    return job.step === 'draw' ? await draw(job, ctx) : await write(job, ctx);
  },
};

async function write(job: JobInput, ctx: JobContext): Promise<StepResult> {
  const change = job.input.change !== undefined ? String(job.input.change).trim() : null, words = change ?? String(job.input.brief).trim();
  const refused = quickRefusal(words);
  if (refused) return { kind: 'fail', message: refused.message, output: { refused: refused.category } };
  const paths: string[] = Array.isArray(job.input.photo_paths) ? job.input.photo_paths : [], seen = job.stepState?.seen as Seen | undefined;
  if (paths.length && !seen) return await look(job, ctx, paths, words);
  const from = change !== null ? await earlier(job, ctx) : null;
  if (change !== null && !from) return { kind: 'fail', message: 'That poster could not be read. Make it again.' };
  const said = [from?.said, words, seen?.words, ...(Array.isArray(job.input.material) ? job.input.material.map((d: any) => String(d?.text ?? '')) : [])].filter(Boolean).join('\n').slice(-MAX_SAID);
  const ready = (spec: PosterSpec, removed: string[] = []): StepResult => ({
    kind: 'continue', step: 'draw', state: 'processing', stage: 'Drawing the poster', progress: 0.5,
    stepState: { spec, removed, said, seed: from?.seed ?? job.id, drawings: 0, ...(seen?.notes?.length ? { told: seen.notes } : {}) },
  });
  const known = change !== null ? readChange(change, paths.length > 0) : null;
  if (from && known?.clear) {
    if ((known.change.photo === null && !from.spec.photo) || (known.change.logo === null && !from.spec.logo)) return { kind: 'fail', message: `There is no ${known.change.photo === null ? 'photo' : 'logo'} on this poster.` };
    return ready(pictured(from.spec, known.change, seen));
  }
  if (!ctx.endpoints.length) return { kind: 'fail', message: "ARO isn't reachable right now. Try again in a few minutes." };
  if (ctx.timeLeft() < 45_000) return { kind: 'continue', step: 'write', stepState: job.stepState ?? {}, state: 'planning', stage: 'Choosing words and colours', progress: 0.1, yield: true };
  const note = picturesNote({ photo: seen?.photo ?? from?.spec.photo, logo: seen?.logo ?? from?.spec.logo, like: seen?.like, words: seen?.words });
  const got = from
    ? await ask(ctx, EDIT_SYSTEM, `The poster now:\n${JSON.stringify(asSent(from.spec))}\n\nThe user says:\n${change}${note}`, POSTER_TOOL, 1_600)
    : await ask(ctx, POSTER_SYSTEM, `The request:\n${words}${materialBlock(job.input.material)}${note}`, POSTER_TOOL, 1_600);
  // The size is what the user said, and for a change what it was; the model's choice comes last.
  const format = (job.input.format ?? formatFrom(words) ?? from?.spec.format) as Format | undefined;
  const made = got.args ? readPoster(got.args, format) : null;
  if (!made) return { kind: 'fail', message: `The poster could not be written${got.why ? ` (${got.why.slice(0, 160)})` : ''}. Try again, or say it in other words.` };
  // Colours of the user's own that were not touched stay as they were.
  if (from && typeof from.spec.colours !== 'string' && !COLOUR.test(change!)) made.colours = from.spec.colours;
  // The pictures that were on it stay, unless the change is about them.
  if (from?.spec.photo) made.photo = from.spec.photo;
  if (from?.spec.logo) made.logo = from.spec.logo;
  const { spec, removed } = honest(pictured(made, known?.change ?? {}, seen), said);
  return ready(variantOf(spec, Number(job.input.variant ?? 0)), removed);
}

/** What the look at the user's pictures found, kept until the poster is written. */
interface Seen { photo?: PosterPhoto; logo?: PosterLogo; like?: string; words?: string; notes?: string[] }

/** The poster with a change and the user's new pictures on it. Another drawn picture takes the place of the photo. */
function pictured(spec: PosterSpec, { photo, logo, ...change }: Change, seen?: Seen): PosterSpec {
  const out: PosterSpec = { ...spec, facts: [...spec.facts], ...change };
  if (photo === null || change.art) delete out.photo;
  if (logo === null) delete out.logo;
  if (seen?.photo) out.photo = seen.photo;
  if (seen?.logo) out.logo = seen.logo;
  return fitting(out);
}

/** The user's pictures, looked at once: refused, or a photo, a logo and a design they like. */
async function look(job: JobInput, ctx: JobContext, paths: string[], words: string): Promise<StepResult> {
  const ai = ctx.image?.photoAi;
  if (!ai) return { kind: 'fail', message: "Checking photos isn't set up on this server yet, so ARO can't put one on a poster." };
  if (paths.some((p) => !ownFile(p, job.userId))) return { kind: 'fail', message: 'A picture for the poster is not in your files.' };
  if (ctx.timeLeft() < 60_000) return { kind: 'continue', step: 'write', stepState: job.stepState ?? {}, state: 'planning', stage: 'Looking at your picture', progress: 0.05, yield: true };
  const urls: string[] = [];
  for (const path of paths) {
    let body: Uint8Array;
    try {
      // A large picture of ARO's own has a small copy beside it, which is enough to look at.
      const small = path.endsWith('/image.png') ? await ctx.storage!.download(BUCKET, path.replace(/image\.png$/, 'preview.jpg'), MAX_LOOKED_AT).catch(() => null) : null;
      body = (small ?? await ctx.storage!.download(BUCKET, path, MAX_LOOKED_AT)).body;
    } catch (err) {
      return { kind: 'fail', message: `A picture for the poster could not be read: ${err instanceof Error ? err.message : err}` };
    }
    const type = sniffImage(body), info = inspectPicture(body);
    if (!type) return { kind: 'fail', message: 'Pictures for a poster must be PNG, JPEG or WebP.' };
    if (typeof info === 'string') return { kind: 'fail', message: info };
    urls.push(dataUrl(body, type));
  }
  let r: Awaited<ReturnType<typeof lookAtPictures>>;
  try {
    r = await lookAtPictures(ai, urls, words, Math.max(20_000, Math.min(90_000, ctx.timeLeft() - 20_000)));
  } catch (err) {
    return { kind: 'retry', message: `ARO could not look at the picture: ${err instanceof Error ? err.message : err}` };
  }
  if (!r.allowed) return { kind: 'fail', message: lookRefusal(r.category), output: { refused: r.category } };
  const seen: Seen = { notes: [] };
  r.pictures.forEach((p, i) => {
    if (p.kind === 'design' && !seen.like) Object.assign(seen, { like: p.about || 'no description', words: p.words });
    else if (p.kind === 'logo' && !seen.logo) seen.logo = { path: paths[i] };
    else if (p.kind !== 'design' && p.kind !== 'logo' && !seen.photo) seen.photo = { path: paths[i], about: p.about, middle: p.middle, people: p.kind === 'people', calm: p.calm };
    else seen.notes = ['A poster holds one photo and one logo, so not every picture you sent is on it.'];
  });
  return { kind: 'continue', step: 'write', stepState: { ...job.stepState, seen }, state: 'planning', stage: 'Choosing words and colours', progress: 0.25 };
}

const COLOUR = /\b(?:colou?rs?|black|white|red|green|blue|yellow|orange|purple|violet|pink|brown|gold|silver|gr[ae]y|dark(?:er)?|light(?:er)?|bright(?:er)?|#[0-9a-f]{6})\b/i;

interface Drawing { spec: PosterSpec; removed: string[]; said: string; seed: string; drawings: number; failed?: number; job?: string; left?: string[]; told?: string[] }

async function draw(job: JobInput, ctx: JobContext): Promise<StepResult> {
  const s = job.stepState as Drawing, to = posterPaths(job), store = ctx.storage!;
  const next = (state: Drawing, stage = 'Drawing the poster'): StepResult => ({ kind: 'continue', step: 'draw', stepState: state as Record<string, any>, state: 'processing', stage, progress: Math.min(0.9, 0.55 + state.drawings * 0.1) });
  const again = (why: string): StepResult => {
    const failed = (s.failed ?? 0) + 1;
    return failed > MAX_FAILED ? { kind: 'fail', message: `The poster could not be drawn: ${why.slice(0, 160)}` } : next({ ...s, job: undefined, failed }, 'Drawing the poster again');
  };
  let outcome: SandboxOutcome;
  try {
    outcome = isJobId(s.job) ? await sandboxResult(s.job, ctx.sandbox!, wait(ctx)) : await runSandbox({
      mode: 'python', timeout_seconds: 150,
      code: posterProgram(s.spec, s.seed, { uploads: { png: await store.signedUploadUrl(BUCKET, to.png), pdf: await store.signedUploadUrl(BUCKET, to.pdf), small: await store.signedUploadUrl(BUCKET, to.small) },
        ...(s.spec.photo ? { photo: await store.signedDownloadUrl(BUCKET, s.spec.photo.path, 900) } : {}), ...(s.spec.logo ? { logo: await store.signedDownloadUrl(BUCKET, s.spec.logo.path, 900) } : {}) }),
    }, ctx.sandbox!, wait(ctx));
  } catch (err) {
    if (!(err instanceof SandboxError)) throw err;
    return again(err.message);
  }
  if (outcome.state === 'running') return next({ ...s, job: outcome.jobId });
  const d: Drawn | null = readDrawn(outcome.result.output);
  if (!d || d.error) return again(d?.error ?? String(outcome.result.output || 'nothing came back').slice(-300));
  if (d.faults.length) {
    const drawings = s.drawings + 1, other = drawings < MAX_DRAWINGS ? relaid(s.spec, d.faults) : null;
    if (!other) return { kind: 'fail', message: `The poster has more words than its size has room for (${d.faults[0]}). Say which of them matter most, or choose a larger page.` };
    const gone = [...s.spec.facts.filter((x) => !other.facts.some((y) => y.value === x.value)).map((x) => x.value), ...(s.spec.line && !other.line ? [s.spec.line] : [])];
    return next({ ...s, spec: other, job: undefined, drawings, left: [...s.left ?? [], ...gone] }, 'Making room for the words');
  }
  if (!d.png || !d.pdf || !d.small || !d.pixels) return again('the picture did not come back');
  const f = FORMATS[s.spec.format], notes = [
    ...(s.told ?? []),
    ...(d.photo && d.photo.dpi < SHARP ? [`On paper the photo is a little soft (${d.photo.dpi} dots an inch): a larger copy of it would be sharper. On a screen it is fine.`] : []),
    ...(s.removed.length ? [`Left out because you did not say it: ${s.removed.map((x) => `"${x}"`).join(', ')}.`] : []),
    ...(s.left?.length ? [`Left out because there was no room: ${s.left.map((x) => `"${x}"`).join(', ')}.`] : []),
  ];
  const summary = [`${s.spec.title}: ${f.label}, ready to print (${f.mm.map((x) => Math.round(x)).join(' × ')} mm).`, ...notes].join(' ');
  return {
    kind: 'done',
    output: { summary, excerpt: summary, storage_path: to.png, thumbnail_path: to.small, notes },
    asset: {
      kind: 'image', title: s.spec.title.slice(0, 120),
      version: {
        storage_bucket: BUCKET, storage_path: to.png, mime: 'image/png', bytes: d.png.bytes, sha256: d.png.sha256, prompt: String(job.input.change ?? job.input.brief).slice(0, 2_000),
        meta: {
          engine: POSTER_ENGINE_NAME, width: d.pixels[0], height: d.pixels[1], thumbnail_path: to.small, pdf_path: to.pdf, pdf_bytes: d.pdf.bytes, words: posterText(s.spec),
          poster: { spec: s.spec, seed: s.seed, said: s.said }, checks: { title: d.title, words: d.words, drawings: s.drawings + 1 }, ...(notes.length ? { notes } : {}), ai_generated: true, label: 'Made with ARO Poster (words chosen with AI, drawn by code)',
        },
      },
    },
  };
}
