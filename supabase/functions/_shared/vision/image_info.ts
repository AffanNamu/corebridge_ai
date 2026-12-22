// What a picture is, read from its own bytes (docs/VISION_GATEWAY.md): type, size and how a phone turned it. Nothing is
// decoded here, so a broken or hostile file is refused before any image library or model sees it.

export type PictureType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

export interface PictureInfo {
  type: PictureType;
  /** Pixels, as stored (before the EXIF turn). 0 when the file doesn't say. */
  width: number;
  height: number;
  /** EXIF orientation 1 to 8 (JPEG). 1: upright. */
  orientation: number;
  bytes: number;
}

/** Largest picture taken, decoded from base64. The apps shrink pictures far below this. */
export const MAX_PICTURE_BYTES = 12 * 1024 * 1024;
/** Most pixels taken: a small file can claim a huge canvas (a "decompression bomb"). */
export const MAX_PICTURE_PIXELS = 50_000_000;

export function bytesOf(base64: string): Uint8Array | null {
  try {
    const bin = atob(base64.replace(/^data:[^;,]{1,100};base64,/, '').replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function base64Of(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

function typeOf(b: Uint8Array): PictureType | null {
  if (b.length > 24 && b[0] === 0x89 && ascii(b, 1, 4) === 'PNG') return 'image/png';
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 16 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp';
  if (b.length > 10 && /^GIF8[79]a$/.test(ascii(b, 0, 6))) return 'image/gif';
  return null;
}

/** EXIF orientation inside a JPEG's APP1 block, else 1. */
function exifOrientation(b: Uint8Array, start: number, end: number): number {
  if (ascii(b, start, start + 4) !== 'Exif') return 1;
  const tiff = start + 6;
  if (tiff + 8 > end) return 1;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const little = ascii(b, tiff, tiff + 2) === 'II';
  const ifd = tiff + v.getUint32(tiff + 4, little);
  if (ifd + 2 > end) return 1;
  const count = Math.min(v.getUint16(ifd, little), 64);
  for (let i = 0; i < count; i++) {
    const at = ifd + 2 + i * 12;
    if (at + 12 > end) break;
    if (v.getUint16(at, little) === 0x0112) {
      const o = v.getUint16(at + 8, little);
      return o >= 1 && o <= 8 ? o : 1;
    }
  }
  return 1;
}

function jpegInfo(b: Uint8Array): { width: number; height: number; orientation: number } {
  let at = 2;
  let orientation = 1;
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) { at++; continue; }
    const marker = b[at + 1];
    if (marker === 0xff) { at++; continue; }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { at += 2; continue; }
    if (marker === 0xda || marker === 0xd9) break;
    const size = (b[at + 2] << 8) | b[at + 3];
    if (size < 2) break;
    // Phones often write a second such block (XMP) after the EXIF one: it says nothing about the turn.
    if (marker === 0xe1 && orientation === 1) orientation = exifOrientation(b, at + 4, Math.min(b.length, at + 2 + size));
    // SOF0 to SOF15 (not DHT, JPG, DAC): the frame's size.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (b[at + 5] << 8) | b[at + 6], width: (b[at + 7] << 8) | b[at + 8], orientation };
    }
    at += 2 + size;
  }
  return { width: 0, height: 0, orientation };
}

/**
 * A JPEG without what the camera wrote about the place, the time and the phone (EXIF, XMP, IPTC). Which way up it is
 * stays, in the smallest EXIF block there is. Other bytes are returned as they are. The app does the same before
 * sending (apps/mobile/lib/core/utils/photo_privacy.dart).
 */
export function withoutCameraData(b: Uint8Array): Uint8Array {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return b;
  const keep: Uint8Array[] = [];
  let at = 2, orientation = 1, removed = false;
  while (at + 4 <= b.length && b[at] === 0xff) {
    const marker = b[at + 1];
    if (marker === 0xda) break; // the picture itself
    const next = at + 2 + ((b[at + 2] << 8) | b[at + 3]);
    if (next <= at + 3 || next > b.length) return b;
    if (marker === 0xe1 || marker === 0xed) {
      if (marker === 0xe1 && orientation === 1) orientation = exifOrientation(b, at + 4, next);
      removed = true;
    } else keep.push(b.subarray(at, next));
    at = next;
  }
  if (!removed) return b;
  const turn = orientation === 1 ? new Uint8Array() : new Uint8Array([
    0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0,
  ]);
  const parts = [b.subarray(0, 2), turn, ...keep, b.subarray(at)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let to = 0;
  for (const p of parts) { out.set(p, to); to += p.length; }
  return out;
}

function sizeOf(b: Uint8Array, type: PictureType): { width: number; height: number; orientation: number } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (type === 'image/jpeg') return jpegInfo(b);
  if (type === 'image/png') return { width: v.getUint32(16), height: v.getUint32(20), orientation: 1 };
  if (type === 'image/gif') return { width: v.getUint16(6, true), height: v.getUint16(8, true), orientation: 1 };
  const kind = ascii(b, 12, 16);
  const u24 = (at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
  if (kind === 'VP8X' && b.length >= 30) return { width: u24(24) + 1, height: u24(27) + 1, orientation: 1 };
  if (kind === 'VP8 ' && b.length >= 30) return { width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff, orientation: 1 };
  if (kind === 'VP8L' && b.length >= 25) {
    const n = v.getUint32(21, true);
    return { width: (n & 0x3fff) + 1, height: ((n >> 14) & 0x3fff) + 1, orientation: 1 };
  }
  return { width: 0, height: 0, orientation: 1 };
}

/** The picture's facts, or why it can't be used (a sentence for the user). */
export function inspectPicture(bytes: Uint8Array | null): PictureInfo | string {
  if (!bytes || !bytes.length) return 'A picture could not be read. Attach it again.';
  const type = typeOf(bytes);
  if (!type) return 'That file is not a picture ARO can read. Send it as a PNG, JPEG, WebP or GIF.';
  if (bytes.length > MAX_PICTURE_BYTES) return 'That picture is too large (12 MB at most). Send a smaller copy.';
  const size = sizeOf(bytes, type);
  if (size.width * size.height > MAX_PICTURE_PIXELS) return 'That picture has too many pixels. Send a smaller copy.';
  return { type, ...size, bytes: bytes.length };
}
