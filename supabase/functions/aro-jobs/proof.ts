// Pictures as proof, a written brief and a money limit for background builds (docs/SEVERAL_JOBS.md). The rules are code:
// a build that changed pages people see can't call itself finished without a picture of the real product.

import type { StorageApi } from '../_shared/storage.ts';
import { SCREENSHOT_BUCKET, SCREENSHOT_LINK_SECONDS } from '../_shared/screenshots.ts';

/** One screenshot of the product itself, opened in a browser from the build's own branch. */
export interface Picture {
  /** The page, e.g. "/settings". */
  path: string;
  view: 'desktop' | 'phone';
  url: string;
  /** The newest commit when it was taken: the version it shows. */
  commit?: string;
  round: number;
  /** A page was changed after this was taken and before it was pushed. */
  outdated?: boolean;
  /** Where the copy that stays is kept (final pictures only). */
  file?: string;
}

export const PICTURES_KEPT = 12;
export const PICTURES_SHOWN = 6;

const UI_FILE = /\.(tsx|jsx|vue|svelte|astro|html?|css|scss|sass|less)$|(^|\/)(screens?|pages?|widgets?|views?|ui|theme)\/[^?]*\.dart$/i;
const NOT_SHOWN = /(^|\/)(tests?|__tests__|spec|stories|node_modules|emails?)\/|\.(test|spec|stories)\.[a-z]+$/i;

/** Files of a commit that change what people see. */
export const visibleChanges = (files: string[]): string[] => files.filter((f) => UI_FILE.test(f) && !NOT_SHOWN.test(f));

/** The final pictures: the newest of every page and view, the phone and the desktop of the same page together, at most six. */
export function bestPictures(all: Picture[]): Picture[] {
  const newest = new Map<string, Picture>();
  for (const p of all) {
    newest.delete(`${p.path} ${p.view}`);
    newest.set(`${p.path} ${p.view}`, p);
  }
  const pages = [...new Set([...newest.values()].reverse().map((p) => p.path))];
  return pages.flatMap((path) => (['desktop', 'phone'] as const).flatMap((view) => newest.get(`${path} ${view}`) ?? [])).slice(0, PICTURES_SHOWN);
}

/** Copies the final pictures next to the job, so they don't go when newer screenshots push old ones out. */
export async function keepPictures(storage: StorageApi | null | undefined, fetchImpl: typeof fetch, user: string, job: string, pictures: Picture[]): Promise<Picture[]> {
  if (!storage) return pictures;
  return await Promise.all(pictures.map(async (p, i) => {
    try {
      const res = await fetchImpl(p.url, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) return p;
      const file = `${user}/builds/${job}/${String(i).padStart(2, '0')}.jpg`;
      await storage.upload(SCREENSHOT_BUCKET, file, new Uint8Array(await res.arrayBuffer()), 'image/jpeg');
      return { ...p, file, url: await storage.signedDownloadUrl(SCREENSHOT_BUCKET, file, SCREENSHOT_LINK_SECONDS) };
    } catch (err) {
      console.warn('keeping a build picture failed', err instanceof Error ? err.message : err);
      return p;
    }
  }));
}

/** New links for a finished build's pictures (links live 7 days). Only files of this user's own job are signed. */
export async function freshPictures(storage: StorageApi, user: string, job: string, pictures: unknown): Promise<Picture[]> {
  const own = `${user}/builds/${job}/`;
  const list = (Array.isArray(pictures) ? pictures : []).filter((p): p is Picture => !!p && typeof p.file === 'string' && p.file.startsWith(own) && !p.file.includes('..'));
  return await Promise.all(list.map(async (p) => ({ ...p, url: await storage.signedDownloadUrl(SCREENSHOT_BUCKET, p.file!, SCREENSHOT_LINK_SECONDS) })));
}

export interface Brief {
  /** The owner's own words. */
  goal: string;
  owns: string;
  limits: string[];
  done: string[];
}

/** US dollars of model use one build may spend before it asks. */
export const BUDGET = { min: 0.05, max: 20, standard: 1 };

export function briefFor(input: Record<string, any>, budget: number, repo: string): Brief {
  return {
    goal: String(input.message ?? '').trim(),
    owns: `${repo}, on ARO's own branch only${input.base_branch ? ` (made from ${input.base_branch})` : ''}`,
    limits: [
      'Nothing goes into the main branch until you merge it.',
      `It stops and asks at about $${budget.toFixed(2)} of model use.`,
      'It asks before anything risky, such as deleting files or changing build settings.',
    ],
    done: [
      'Every step of the plan is finished, and what is not finished is said.',
      'Checks were run, or the report says why not.',
      'Changed pages come with pictures of the real product.',
    ],
  };
}

/** The brief as the worker gets it, after ARO Code's own rules. */
export const briefForWorker = (b: Brief): string => `

## This job
You work alone in the background; the owner is not watching.
Goal, in the owner's words (their exact text is in the conversation): ${b.goal.slice(0, 600)}
You own: ${b.owns}. Other jobs may be running: touch nothing else.
Decisions: choose small things yourself and say what you chose. Ask only when the answer changes the result or something can't be undone.
Finished means: every plan step is done, the checks ran, and every page people see that you changed was opened with check_in_browser (desktop and phone), looked at, and its faults fixed.
Report: the result first, then what is not finished or not tested, in short everyday words. Never write that something works without having run it.`;

export const ASK_FOR_PICTURES =
  'You changed pages that people see, but there is no picture of them yet. Open each changed page with check_in_browser (desktop and phone), look at what it reports, ' +
  "fix the faults, commit, and then finish. If the project can't run there, say exactly why.";

/** Where a job stands, in the six words people use (and how it ended). The database's own states are finer. */
export type PlainState = 'working' | 'needs_you' | 'waiting' | 'paused' | 'ready' | 'done' | 'failed' | 'stopped';

export function plainState(job: { state: string; engine?: string; output?: Record<string, any> | null }): PlainState {
  const o = job.output ?? {};
  switch (job.state) {
    case 'waiting_for_user_approval': return o.waiting?.own === 'paused' ? 'paused' : 'needs_you';
    case 'queued': case 'waiting_for_dependency': return 'waiting';
    case 'failed': return 'failed';
    case 'cancelled': return 'stopped';
    // A build's work isn't in the main branch yet: the owner looks at it first.
    case 'completed': return job.engine === 'code.project' && !o.accepted_at ? 'ready' : 'done';
    default: return 'working';
  }
}
