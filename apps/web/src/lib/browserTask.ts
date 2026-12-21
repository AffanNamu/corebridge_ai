import type { Job } from './api';

/** What a browser task (engine browser.task) waits for: an approval, the user doing it in the browser, an answer, or the computer. */
export interface BrowserWait {
  kind: 'approval' | 'user' | 'question' | 'computer' | 'control' | 'paused' | 'profile' | 'email';
  text: string;
  details: string[];
  /** kind 'profile': the profile part each line of details stands for. */
  parts: string[];
  /** kind 'email': the whole email, exactly as ARO would send it. */
  email?: BrowserEmail;
  key: string;
}

export interface BrowserEmail {
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  files: string[];
}

function emailOf(v: unknown): BrowserEmail | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const m = v as Record<string, unknown>;
  const list = (x: unknown) => (Array.isArray(x) ? x.map(String) : []);
  return {
    from: typeof m.from === 'string' ? m.from : '', to: list(m.to), cc: list(m.cc),
    subject: typeof m.subject === 'string' ? m.subject : '', text: typeof m.text === 'string' ? m.text : '', files: list(m.files),
  };
}

export function browserWaitOf(job: Job): BrowserWait | null {
  if (job.engine !== 'browser.task' || job.state !== 'waiting_for_user_approval') return null;
  const w = job.output?.waiting as Record<string, unknown> | undefined;
  if (!w || typeof w.key !== 'string' || typeof w.text !== 'string') return null;
  const kind = (['approval', 'user', 'question', 'computer', 'control', 'paused', 'profile', 'email'] as const).find((k) => k === w.kind) ?? 'user';
  return {
    kind, text: w.text, details: Array.isArray(w.details) ? w.details.map(String) : [],
    parts: Array.isArray(w.parts) ? w.parts.map(String) : [], email: kind === 'email' ? emailOf(w.email) : undefined, key: w.key,
  };
}

/** What the live view shows, from a browser task's output. The server takes no picture on sign-in or payment pages. */
export interface BrowserLive {
  url: string;
  title: string;
  step: number;
  fieldsFilled: number;
  frameUrl?: string;
  frameAt?: string;
  hidden: boolean;
  steps: { what: string; result: string }[];
  /** The page can be used from here (Take control): ARO Bridge 1.7.0 or newer, or ARO's cloud browser. */
  takeover: boolean;
}

/** Who is using a browser task's page: 'aro', 'user' (took control) or 'paused'. */
export function controlOwner(job: Job): 'aro' | 'user' | 'paused' {
  const o = job.control?.owner;
  return o === 'user' || o === 'paused' ? o : 'aro';
}

/** A picture of the page after the user's own input; it comes straight back and is never saved. */
export interface BrowserFrame { mime: string; data: string; url?: string; title?: string }

export function browserLiveOf(job: Job): BrowserLive | null {
  if (job.engine !== 'browser.task') return null;
  const o = (job.output ?? {}) as Record<string, unknown>;
  if (o.task_state == null && o.url == null) return null;
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  return {
    url: str(o.url) ?? '',
    title: str(o.title) ?? '',
    step: typeof o.step === 'number' ? o.step : 0,
    fieldsFilled: typeof o.fields_filled === 'number' ? o.fields_filled : 0,
    frameUrl: str(o.frame_url),
    frameAt: str(o.frame_at),
    hidden: o.live === 'hidden',
    steps: Array.isArray(o.steps)
      ? o.steps.filter((s): s is Record<string, unknown> => !!s && typeof (s as Record<string, unknown>).what === 'string')
        .map((s) => ({ what: s.what as string, result: str(s.result) ?? 'done' }))
      : [],
    takeover: o.takeover === true,
  };
}

/** The address bar's parts: secure?, host, the rest (a query is shown as ?…). */
export function addressParts(url: string): { secure: boolean; host: string; rest: string } {
  try {
    const u = new URL(url);
    return { secure: u.protocol === 'https:', host: u.host.replace(/:\d+$/, '') || url, rest: (u.pathname === '/' ? '' : u.pathname) + (u.search ? '?…' : '') };
  } catch {
    return { secure: false, host: url, rest: '' };
  }
}
