// Draws an avatar pack (scripts/avatars/build.py): a portrait on a mesh that the graphics chip moves, and pieces of other
// pictures of the same person (open mouths, closed eyes, a smile) that are faded in over it. The points are
// rest + sum(amount * movement). The app draws the same packs (apps/mobile/lib/core/avatar/avatar_pack.dart).

/** The mouths: open, half open, "e", "i", "o", "u", teeth together, lips together, lip at the teeth. */
export const MOUTHS = ['aa', 'ih', 'eh', 'ee', 'oh', 'oo', 'ss', 'mm', 'ff'] as const;
export type Mouth = (typeof MOUTHS)[number];
export type Move = Mouth | 'smile' | 'shut' | 'brow' | 'frown' | 'right' | 'left' | 'up' | 'down' | 'gazeX' | 'gazeY' | 'roll' | 'sway' | 'breath';
export type Pose = Partial<Record<Move, number>>;

export interface Layer {
  name: string;
  /** The points of the mesh it covers, where each is in the picture file, how strongly it covers there (0–255), and its triangles. */
  v: number[]; uv: number[]; a: number[]; t: number[];
  /** How far this mouth is open, and the inside of it in the picture file. */
  open?: number; hole?: number[];
}

export interface AvatarPack {
  version: number;
  /** The portrait's size, and the picture file's. */
  size: [number, number];
  picture: [number, number];
  unit: number;
  /** Left, top, right, bottom of the face. */
  face: [number, number, number, number];
  points: number[];
  /** The eyes first, then the skin over them. */
  triangles: number[];
  /** The opening between the lips; drawn before the skin. */
  hole: { v: number[]; t: number[] };
  layers: Layer[];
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

export interface Pass { layer: number; alpha: number }
/** Which pieces are drawn, and how strongly: first the insides of the mouth, then (after the skin) the pieces over it. */
export function passes(pack: AvatarPack, pose: Pose): { holes: Pass[]; over: Pass[] } {
  const holes: Pass[] = [], over: Pass[] = [];
  const mouths = pack.layers.map((l, layer) => ({ l, layer, w: l.open === undefined ? 0 : Math.max(0, pose[l.name as Move] ?? 0) }));
  let inside = 0;
  for (const { l, layer, w } of mouths) {
    if (!l.hole || w * l.open! < 0.05) continue;
    const much = (w * l.open!) ** 2;
    inside += much;
    holes.push({ layer, alpha: much / inside });
  }
  for (const { l, layer } of mouths) {
    if (l.open !== undefined) continue;
    const amount = Math.min(1, Math.max(0, pose[l.name as Move] ?? 0));
    // Half-closed eyes are still eyes: the picture of the closed ones comes at the end of the way.
    const alpha = l.name === 'shut' ? Math.min(1, Math.max(0, (amount - 0.35) / 0.5)) : amount;
    if (alpha > 0.02) over.push({ layer, alpha });
  }
  // What is left belongs to the resting mouth. Each piece takes its share of what is there already.
  let total = Math.max(0, 1 - mouths.reduce((n, m) => n + m.w, 0));
  for (const { layer, w } of mouths) {
    if (w <= 0.01) continue;
    total += w;
    over.push({ layer, alpha: w / total });
  }
  return { holes, over };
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
