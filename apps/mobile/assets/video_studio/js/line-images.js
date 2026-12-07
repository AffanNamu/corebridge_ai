// Optional picture per lyric line (same rule as the app, mobile/lib/line_images.dart): while a line is on screen its
// picture fills the frame (fade in/out, slow drift, dimmed) under the lyrics; lines without one keep the background.
// A line can instead have a short video (users are told up to 5 s; up to 6 s is used whole, longer videos get a
// 5-second part chosen with a slider). It plays muted, looping while the line is on screen.
export const LINE_IMAGE_FADE_MS = 400, LINE_IMAGE_DIM = 0.3, MAX_LINE_VIDEO_MS = 6000, LINE_VIDEO_PICK_MS = 5000;

export const hasLineVideo = l => !!l.video && l.videoMs > 0;

/** Gives a line a video (replacing its picture). */
export function setLineVideo(l, id, startMs, lengthMs) { l.video = id; l.videoStartMs = startMs; l.videoMs = lengthMs; delete l.image; }
export function clearLineVideo(l) { delete l.video; delete l.videoStartMs; delete l.videoMs; }

/**
 * [{ lineId, image?, video?, clipStartMs, clipMs, startMs, endMs }] in play order (later lines draw on top).
 * Video windows have `video` (a media id) and the clip part; picture windows have `image`.
 */
export function lineImageWindows(lyrics, cues, durMs = null) {
  const byId = new Map(lyrics.filter(l => hasLineVideo(l) || l.image).map(l => [l.id, l]));
  if (!byId.size) return [];
  const out = [];
  for (const c of cues) {
    const l = byId.get(c.id); if (!l) continue;
    let endMs = c.endMs + LINE_IMAGE_FADE_MS; if (durMs != null) endMs = Math.min(endMs, durMs);
    if (endMs - c.startMs < 200) continue;
    out.push(hasLineVideo(l)
      ? { lineId: c.id, video: l.video, clipStartMs: l.videoStartMs || 0, clipMs: l.videoMs, startMs: c.startMs, endMs }
      : { lineId: c.id, image: l.image, clipStartMs: 0, clipMs: 0, startMs: c.startMs, endMs });
  }
  return out;
}

/** Position inside the source video (ms) at song time tMs, looping the chosen part. */
export function clipPositionAt(w, tMs) { return w.clipStartMs + (w.clipMs > 0 ? Math.max(0, tMs - w.startMs) % w.clipMs : 0); }

export function lineImageOpacity(w, tMs) {
  if (tMs < w.startMs || tMs >= w.endMs) return 0;
  return Math.max(0, Math.min(1, (tMs - w.startMs) / LINE_IMAGE_FADE_MS, (w.endMs - tMs) / LINE_IMAGE_FADE_MS));
}

/**
 * Draws the pictures and videos visible at t (seconds). getPhoto(id) → { img, w, h } | null;
 * getLineVideo(window, tMs) → { img, w, h } | null (the frame at clipPositionAt).
 */
export function drawLineImages(ctx, W, H, t, windows, getPhoto, getLineVideo) {
  const tMs = t * 1000;
  for (const w of windows) {
    const a = lineImageOpacity(w, tMs); if (a <= 0) continue;
    const im = w.video ? getLineVideo?.(w, tMs) : getPhoto?.(w.image); if (!im?.img) continue;
    const prog = Math.max(0, Math.min(1, (tMs - w.startMs) / (w.endMs - w.startMs)));
    // Pictures drift slowly; videos already move, so they just fill the frame.
    const s = Math.max(W / im.w, H / im.h) * (w.video ? 1 : 1.05), d = w.video ? 0 : (0.025 - 0.05 * prog);
    ctx.save(); ctx.globalAlpha = a;
    ctx.drawImage(im.img, W / 2 - im.w * s / 2 + d * W, H / 2 - im.h * s / 2 + d * H, im.w * s, im.h * s);
    ctx.fillStyle = `rgba(0,0,0,${LINE_IMAGE_DIM})`; ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
}
