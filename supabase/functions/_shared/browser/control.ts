// Live browser take-over (platform stage 8, docs/ARO_SKILLS_PLATFORM.md; migration 20270114000000).
//
// The control lock: a browser task's browser belongs to ARO, to the user, or to nobody (paused). The job engine takes
// no page action unless ARO has it; the user's taps and typing reach the page only while they have it and the task is
// waiting (aro_browser_control_input checks both).
//
// The user's input goes to the bridge's own take-over tool (aro_user_input, ARO Bridge 1.7.0+), which taps, types,
// presses keys and scrolls on the page and answers with a fresh picture. That picture goes straight back to the user;
// nothing they typed is kept: the call is wiped from the bridge queue as soon as its answer is read, and a model never
// sees it.

import { BridgeCallExpired, BridgeRegistry, BridgeStillRunning } from '../bridge.ts';
import type { Db } from '../db.ts';
import { McpError } from '../mcp.ts';
import { USER_INPUT_TOOL } from './policy.ts';

export type ControlOwner = 'aro' | 'user' | 'paused';

export interface ControlState {
  owner: ControlOwner;
  since: string | null;
  inputs: number;
  changes: number;
}

/** Who has the task's browser. A database error throws: ARO never acts on a guess. */
export async function controlOwner(db: Db, user: string, job: string): Promise<ControlOwner> {
  return (await controlState(db, user, job)).owner;
}

export async function controlState(db: Db, user: string, job: string): Promise<ControlState> {
  const c = await db.rpc<Partial<ControlState> | null>('aro_browser_control_get', { p_user: user, p_job: job });
  const owner = c?.owner === 'user' || c?.owner === 'paused' ? c.owner : 'aro';
  return { owner, since: typeof c?.since === 'string' ? c.since : null, inputs: Number(c?.inputs) || 0, changes: Number(c?.changes) || 0 };
}

// ------------------------------------------------------------------ the user's input

export type UserAction =
  | { type: 'tap'; x: number; y: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: string }
  | { type: 'scroll'; dx: number; dy: number }
  | { type: 'back' };

export const MAX_ACTIONS_PER_INPUT = 20;
export const MAX_TEXT_PER_INPUT = 500;
/** Keys the take-over keyboard row sends (typing goes as text). */
export const KEYS = new Set(['Enter', 'Tab', 'Shift+Tab', 'Backspace', 'Delete', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft',
  'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Space']);

const num = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v) : null);

/** Checks the app's input. An empty list is fine: it only asks for a fresh picture. */
export function parseUserActions(raw: unknown): UserAction[] | string {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return 'Send the input as a list of actions.';
  if (raw.length > MAX_ACTIONS_PER_INPUT) return `At most ${MAX_ACTIONS_PER_INPUT} actions at a time.`;
  const out: UserAction[] = [];
  let chars = 0;
  for (const a of raw) {
    const t = a && typeof a === 'object' ? (a as Record<string, unknown>).type : undefined;
    const r = a as Record<string, unknown>;
    if (t === 'tap') {
      const x = num(r.x, 0, 10_000), y = num(r.y, 0, 10_000);
      if (x === null || y === null) return 'A tap needs a place on the page.';
      out.push({ type: 'tap', x, y });
    } else if (t === 'text') {
      if (typeof r.text !== 'string' || !r.text) return 'Type some text first.';
      chars += [...r.text].length;
      if (chars > MAX_TEXT_PER_INPUT) return `Send at most ${MAX_TEXT_PER_INPUT} characters at a time.`;
      if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(r.text)) return 'That text has characters the page can\'t take.';
      out.push({ type: 'text', text: r.text });
    } else if (t === 'key') {
      if (typeof r.key !== 'string' || !KEYS.has(r.key)) return 'That key isn\'t available.';
      out.push({ type: 'key', key: r.key });
    } else if (t === 'scroll') {
      const dx = num(r.dx ?? 0, -5_000, 5_000), dy = num(r.dy ?? 0, -5_000, 5_000);
      if (dx === null || dy === null) return 'Scroll by at most 5,000 pixels.';
      out.push({ type: 'scroll', dx, dy });
    } else if (t === 'back') {
      out.push({ type: 'back' });
    } else {
      return 'Use tap, text, key, scroll or back.';
    }
  }
  return out;
}

export interface InputResult {
  /** The page after the input (JPEG or PNG, base64), straight from the browser; not stored anywhere. */
  frame?: { mime: string; data: string };
  url?: string;
  title?: string;
}

export const OLD_BRIDGE_TAKEOVER = 'Taking control from the app needs ARO Bridge 1.7.0 or newer: download it again from the app and restart it.';

export interface TaskBrowser {
  where: 'computer' | 'cloud';
  cloudBridge?: string;
}

/** Where the task's browser is (from aro_browser_control_input). */
export function taskBrowser(r: { where?: unknown; cloud_bridge?: unknown }): TaskBrowser {
  const where = r.where === 'cloud' ? 'cloud' : 'computer';
  return { where, ...(where === 'cloud' && typeof r.cloud_bridge === 'string' ? { cloudBridge: r.cloud_bridge } : {}) };
}

/**
 * Sends the user's input to the task's browser and returns the page after it. The caller has already checked the
 * lock (aro_browser_control_input). The call is wiped from the queue as soon as it is answered (or given up on).
 */
export async function sendUserInput(
  db: Db, user: string, jobId: string, browser: TaskBrowser, actions: UserAction[], wait: { maxMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<InputResult | { error: string; status: number }> {
  if (browser.where === 'cloud' && !browser.cloudBridge) return { error: 'The cloud browser has switched off. Tap Hand back to ARO to open the page again.', status: 409 };
  const reg = await BridgeRegistry.load(db, user, undefined, undefined, browser.cloudBridge).catch(() => null);
  const navigate = reg?.tools.find((t) => t.remoteName === 'browser_navigate');
  if (!reg || !navigate) {
    return browser.where === 'cloud'
      ? { error: 'The cloud browser has switched off. Tap Hand back to ARO to open the page again.', status: 409 }
      : { error: 'The browser on your computer isn\'t connected. Start aro-bridge, then try again.', status: 409 };
  }
  // The take-over tool of the same browser server as the task's pages.
  const tool = reg.tools.find((t) => t.remoteName === USER_INPUT_TOOL && t.server === navigate.server);
  if (!tool) return { error: OLD_BRIDGE_TAKEOVER, status: 409 };
  const { id } = await reg.enqueueOnce(tool.name, { actions }, `takeover:${jobId}:${crypto.randomUUID()}`);
  try {
    const out = await reg.result(id, { maxMs: wait.maxMs ?? 25_000, ...(wait.sleep ? { sleep: wait.sleep } : {}), ...(wait.now ? { now: wait.now } : {}) }, 'The browser');
    const img = out.images[0];
    return {
      ...(img ? { frame: { mime: img.mimeType, data: img.data } } : {}),
      ...pageOf(out.text),
    };
  } catch (err) {
    if (err instanceof BridgeStillRunning) return { error: 'The browser is slow to answer. Try again in a moment.', status: 504 };
    if (err instanceof BridgeCallExpired) return { error: 'The browser stopped answering. Try again, or tap Hand back to ARO.', status: 409 };
    if (err instanceof McpError) return { error: err.message.replace(/^[^:]{1,60}: /, '').slice(0, 300), status: 422 };
    throw err;
  } finally {
    await db.rpc('aro_bridge_call_forget', { p_user: user, p_id: id }).catch(() => {});
  }
}

function pageOf(text: string): { url?: string; title?: string } {
  const url = text.match(/^- Page URL: (.+)$/m)?.[1]?.trim();
  const title = text.match(/^- Page Title: (.*)$/m)?.[1]?.trim();
  return { ...(url ? { url: url.slice(0, 2000) } : {}), ...(title ? { title: title.slice(0, 200) } : {}) };
}
