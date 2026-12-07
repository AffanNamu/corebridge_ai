// Video compressor for the web version (same levels as the app, mobile/lib/compress.dart): re-encodes on this
// device with WebCodecs (Mediabunny), scales the shorter side down (never up), caps the bitrate and frame rate.
// The original is kept when the result would not be smaller.
import * as MB from '../vendor/mediabunny.min.mjs';
import { exportFormats } from './exporter.js';

export const COMPRESS_LEVELS = [
  { id: 'high', name: 'High quality', note: 'Full HD · looks like the original', shortSide: 1080, maxKbps: 5000, audioKbps: 160 },
  { id: 'balanced', name: 'Balanced', note: '720p · best for most videos', shortSide: 720, maxKbps: 2500, audioKbps: 128 },
  { id: 'small', name: 'Small', note: '720p · WhatsApp, Telegram', shortSide: 720, maxKbps: 1400, audioKbps: 96 },
  { id: 'smallest', name: 'Smallest', note: '480p · status, slow internet', shortSide: 480, maxKbps: 700, audioKbps: 64 },
];

/** Output size: shorter side at most `short`, even numbers, never upscaled. */
export function fitShortSide(w, h, short) {
  const even = n => Math.max(2, Math.round(n / 2) * 2);
  const s = Math.min(w, h); if (s <= short) return { width: even(w), height: even(h) };
  const k = short / s; return { width: even(w * k), height: even(h * k) };
}

/** Upper estimate of the result size (bitrate ceiling × length), never above the original. */
export function estimateBytes(level, durationSec, originalBytes = 0) {
  const est = Math.round((level.maxKbps + level.audioKbps) * 1000 / 8 * durationSec * 1.03);
  return originalBytes > 0 ? Math.min(est, originalBytes) : est;
}

/** Reads duration (s) and size of a video blob. */
export async function probeVideo(blob) {
  const input = new MB.Input({ source: new MB.BlobSource(blob), formats: MB.ALL_FORMATS });
  try {
    const v = await input.getPrimaryVideoTrack(); if (!v) throw new Error('This file has no video.');
    return { duration: await input.computeDuration(), width: v.displayWidth, height: v.displayHeight };
  } finally { input.dispose?.(); }
}

/**
 * @returns {Promise<{blob: Blob, ext: string, width: number, height: number} | null>} null when not smaller.
 */
export async function compressVideo(blob, level, { onProgress, signal } = {}) {
  const input = new MB.Input({ source: new MB.BlobSource(blob), formats: MB.ALL_FORMATS });
  const v = await input.getPrimaryVideoTrack(); if (!v) throw new Error('This file has no video.');
  const size = fitShortSide(v.displayWidth, v.displayHeight, level.shortSide);
  // Cap at 30 fps, but never add frames to a 24/25 fps video.
  let fps = null; try { const st = await v.computePacketStats(120); if (st.averagePacketRate > 31) fps = 30; } catch { /* keep the source rate */ }
  const fmt = (await exportFormats(size.width, size.height))[0];
  if (!fmt) throw new Error('This browser cannot encode video on-device. Use the LYRICS Studio app or a current Chrome/Edge.');
  const output = new MB.Output({
    format: fmt.id === 'mp4' ? new MB.Mp4OutputFormat({ fastStart: 'in-memory' }) : new MB.WebMOutputFormat(),
    target: new MB.BufferTarget(),
  });
  const conversion = await MB.Conversion.init({
    input, output,
    video: { width: size.width, height: size.height, fit: 'contain', codec: fmt.video, bitrate: level.maxKbps * 1000, ...(fps ? { frameRate: fps } : {}), forceTranscode: true },
    audio: fmt.audio ? { codec: fmt.audio, bitrate: level.audioKbps * 1000, numberOfChannels: 2, forceTranscode: true } : { discard: true },
  });
  if (!conversion.isValid) throw new Error('This video cannot be compressed in this browser.');
  conversion.onProgress = p => onProgress?.(p);
  const stop = () => conversion.cancel(); signal?.addEventListener('abort', stop);
  try { await conversion.execute(); } finally { signal?.removeEventListener('abort', stop); }
  const out = new Blob([output.target.buffer], { type: fmt.mime });
  if (out.size >= blob.size) return null;
  return { blob: out, ext: fmt.ext, width: size.width, height: size.height };
}
