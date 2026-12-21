import { sseFrame } from './http.ts';

/**
 * Live work steps: what ARO is doing while it answers ("Searching the web", "Read 2 pages", "Checked your documents"),
 * streamed as `{ step: {...} }` SSE frames. A step is sent when it starts (state "running") and again with the same id
 * when it ends ("done" or "error"), so the app can show a spinner, then an icon and how long it took.
 */
export type StepKind =
  | 'search' // searched the web
  | 'read' // read web pages
  | 'docs' // searched the user's Knowledge Base documents
  | 'memory' // recalled or saved memories
  | 'help' // ARO's own help articles
  | 'compute' // exact arithmetic or dates
  | 'verify' // fact check against sources
  | 'review' // second check of code in the answer
  | 'continue' // a long answer continued past the length cap
  | 'plan' // made a plan of background jobs
  | 'think' // worked out what a long spoken message means
  | 'vision' // looked at the user's pictures
  | 'tools' // read from the user's connected tools
  | 'connect'; // a service the user named isn't connected

export type StepState = 'running' | 'done' | 'error';

export interface StepItem {
  title: string;
  url?: string;
}

export interface Step {
  id: string;
  kind: StepKind;
  title: string;
  detail?: string;
  state: StepState;
  /** How long it took, on the "done" or "error" frame. */
  ms?: number;
  /** Pages, sources or documents the step used. At most 8. */
  items?: StepItem[];
}

export interface StepEnd {
  title?: string;
  detail?: string;
  items?: StepItem[];
}

const MAX_ITEMS = 8;
const MAX_TEXT = 200;

const clip = (s: string | undefined) => (s && s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT - 1)}…` : s);

function clean(step: Step): Step {
  const out: Step = { id: step.id, kind: step.kind, title: clip(step.title)!, state: step.state };
  if (step.detail) out.detail = clip(step.detail);
  if (step.ms !== undefined) out.ms = Math.max(0, Math.round(step.ms));
  if (step.items?.length) {
    out.items = step.items.slice(0, MAX_ITEMS).map((i) => (i.url ? { title: clip(i.title) || i.url, url: i.url } : { title: clip(i.title)! }));
  }
  return out;
}

/** Sends step frames through `emit`. Ids are s1, s2, … in the order steps start. */
export class StepTracker {
  private n = 0;
  private readonly open = new Map<string, { step: Step; started: number }>();

  constructor(private readonly emit: (frame: Uint8Array) => void, private readonly now: () => number = Date.now) {}

  start(kind: StepKind, title: string, detail?: string): string {
    const id = `s${++this.n}`;
    const step: Step = { id, kind, title, state: 'running', ...(detail ? { detail } : {}) };
    this.open.set(id, { step, started: this.now() });
    this.emit(sseFrame({ step: clean(step) }));
    return id;
  }

  done(id: string, end: StepEnd = {}): void {
    this.finish(id, 'done', end);
  }

  fail(id: string, end: StepEnd = {}): void {
    this.finish(id, 'error', end);
  }

  /** A step that already happened (before the stream opened, or instantly): sent once, as done. */
  record(kind: StepKind, title: string, end: StepEnd & { ms?: number } = {}): void {
    const id = `s${++this.n}`;
    this.emit(sseFrame({ step: clean({ id, kind, title, state: 'done', ms: end.ms ?? 0, detail: end.detail, items: end.items }) }));
  }

  /** Ends every step still running (the answer failed or the stream closed). */
  failOpen(): void {
    for (const id of [...this.open.keys()]) this.fail(id);
  }

  private finish(id: string, state: StepState, end: StepEnd): void {
    const open = this.open.get(id);
    if (!open) return;
    this.open.delete(id);
    const step: Step = {
      ...open.step,
      state,
      ms: this.now() - open.started,
      ...(end.title ? { title: end.title } : {}),
      ...(end.detail !== undefined ? { detail: end.detail } : {}),
      ...(end.items ? { items: end.items } : {}),
    };
    this.emit(sseFrame({ step: clean(step) }));
  }
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The site a URL is on, for short step lines ("bbc.com"). */
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}
