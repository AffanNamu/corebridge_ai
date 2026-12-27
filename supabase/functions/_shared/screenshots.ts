// Screenshots from browser checks (check_in_browser): stored privately in the "aro-assets" bucket under
// <user>/screenshots/, shown to the user through signed links (7 days). Only the newest 40 per user are kept.
// They never enter the model's transcript: ARO looks at them apart (vision/page_look.ts) and its findings go in as text.

import type { StorageApi } from './storage.ts';

export const SCREENSHOT_BUCKET = 'aro-assets';
export const SCREENSHOT_LINK_SECONDS = 7 * 24 * 3600;
export const SCREENSHOTS_KEPT = 40;
const MAX_PER_CHECK = 10;
const MAX_BASE64 = 1_500_000;

export interface RawScreenshot {
  path: string;
  view: string;
  jpeg: string;
}

export interface Screenshot {
  /** The page, e.g. "/settings". */
  path: string;
  view: 'desktop' | 'phone';
  url: string;
}

export type ScreenshotSaver = (shots: RawScreenshot[]) => Promise<Screenshot[]>;

function decode(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const isJpeg = (b: Uint8Array) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** Saves a check's screenshots for this user and returns links to show them. */
export function screenshotSaver(storage: StorageApi, userId: string, now: () => number = Date.now): ScreenshotSaver {
  const folder = `${userId}/screenshots`;
  return async (shots) => {
    const saved: Screenshot[] = [];
    const stamp = String(now()).padStart(15, '0');
    for (const [i, s] of shots.slice(0, MAX_PER_CHECK).entries()) {
      if (typeof s?.jpeg !== 'string' || s.jpeg.length > MAX_BASE64) continue;
      let bytes: Uint8Array;
      try {
        bytes = decode(s.jpeg);
      } catch {
        continue;
      }
      if (!isJpeg(bytes)) continue;
      const file = `${folder}/${stamp}-${String(i).padStart(2, '0')}-${crypto.randomUUID().slice(0, 8)}.jpg`;
      await storage.upload(SCREENSHOT_BUCKET, file, bytes, 'image/jpeg');
      saved.push({
        path: String(s.path ?? '/').slice(0, 200),
        view: s.view === 'phone' ? 'phone' : 'desktop',
        url: await storage.signedDownloadUrl(SCREENSHOT_BUCKET, file, SCREENSHOT_LINK_SECONDS),
      });
    }
    // Keep the newest few (names start with the time, so name order is age order).
    try {
      const files = await storage.list(SCREENSHOT_BUCKET, folder, 200);
      const old = files.map((f) => f.name).sort().reverse().slice(SCREENSHOTS_KEPT);
      if (old.length) await storage.remove(SCREENSHOT_BUCKET, old.map((n) => `${folder}/${n}`));
    } catch (err) {
      console.warn('screenshot cleanup failed', err instanceof Error ? err.message : err);
    }
    return saved;
  };
}
