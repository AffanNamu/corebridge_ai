// Draws an avatar pack (scripts/avatars/build.py): one portrait on a mesh that the graphics chip moves. Every movement
// has an amount; the points are  rest + sum(amount * movement). The app draws the same packs
// (apps/mobile/lib/core/avatar/avatar_pack.dart).

export type Move = 'jaw' | 'wide' | 'round' | 'press' | 'bite' | 'smile' | 'brow' | 'frown' | 'blinkR' | 'blinkL' | 'gazeX' | 'gazeY' | 'yaw' | 'pitch' | 'roll' | 'sway' | 'breath';
export type Pose = Partial<Record<Move, number>>;

export interface AvatarPack {
  version: number;
  /** The portrait's size, and the picture file's (the inside of the mouth is below the portrait). */
  size: [number, number];
  picture: [number, number];
  unit: number;
  /** Left, top, right, bottom of the face. */
  face: [number, number, number, number];
  points: number[];
  texture: number[];
  triangles: number[];
  moves: Record<string, { i: number[]; d: number[] }>;
}

/** The mesh in a pose. */
export function pointsAt(pack: AvatarPack, pose: Pose, out = new Float32Array(pack.points.length)): Float32Array {
  const u = pack.unit;
  for (let k = 0; k < out.length; k++) out[k] = pack.points[k]! * u;
  for (const [name, move] of Object.entries(pack.moves)) {
    const amount = (pose[name as Move] ?? 0) * u;
    if (!amount) continue;
    for (let k = 0; k < move.i.length; k++) {
      const at = move.i[k]! * 2;
      out[at] = out[at]! + move.d[k * 2]! * amount;
      out[at + 1] = out[at + 1]! + move.d[k * 2 + 1]! * amount;
    }
  }
  return out;
}

/** The part of the portrait that fills a width x height screen with the face well placed: left, top, width, height. */
export function frame(pack: AvatarPack, width: number, height: number): [number, number, number, number] {
  const [w, h] = pack.size;
  const ratio = width / height;
  const [fw, fh] = ratio > w / h ? [w, w / ratio] : [h * ratio, h];
  const [left, top, right, bottom] = pack.face;
  const x = Math.min(w - fw, Math.max(0, (left + right) / 2 - fw / 2));
  const y = Math.min(h - fh, Math.max(0, (top + bottom) / 2 - fh * 0.46));
  return [x, y, fw, fh];
}
