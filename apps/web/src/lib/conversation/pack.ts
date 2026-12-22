// Draws an avatar pack (scripts/avatars/build.py): a portrait on a mesh that the graphics chip moves, and pieces of other
// pictures of the same person (open mouths, closed eyes, a smile) that are faded in over it. The points are
// rest + sum(amount * movement). The app draws the same packs (apps/mobile/lib/core/avatar/avatar_pack.dart).

/** How far each movement is made. The mouth has a place (mouth.ts); `talk` is how much of it is seen over the resting mouth. */
export type Move = 'jaw' | 'shape' | 'third' | 'talk' | 'smile' | 'shut' | 'brow' | 'frown' | 'right' | 'left' | 'up' | 'down' | 'gazeX' | 'gazeY' | 'roll' | 'sway' | 'breath';
export type Pose = Partial<Record<Move, number>>;

export interface Layer {
  name: string;
  /** The points of the mesh it covers, where each is in the picture file, how strongly it covers there (0–255), and its triangles. */
  v: number[]; uv: number[]; a: number[]; t: number[];
  /** How far this mouth is open, and the inside of it in the picture file. */
  open?: number; hole?: number[];
}
/** The mouths are pictures of a grid: m00, m01 ... (the jaw's place, the shape's). All cover the same points. */
export interface MouthGrid { jaw: number[]; shape: number[]; v: number[]; a: number[]; t: number[] }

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
  /** The inside of the mouth; c: the colour of the line between nearly closed lips at each point, a deeper shade of the lips. */
  hole: { v: number[]; t: number[]; c: number[] };
  mouth: MouthGrid;
  layers: Layer[];
  moves: Record<string, { i: number[]; d: number[] }>;
}

/**
 * The pack as it is stored writes what all mouths share only once, and says of each only where its picture is (`from`: left,
 * top, scale): the places of its points follow from the movement.
 */
export function whole(stored: Omit<AvatarPack, 'layers'> & { layers: (Layer | { name: string; open: number; from: [number, number, number] })[] }): AvatarPack {
  const { v, a, t } = stored.mouth;
  return {
    ...stored,
    layers: stored.layers.map((l) => {
      if (!('from' in l)) return l;
      const [left, top, scale] = l.from, at = [...stored.points], move = stored.moves[l.name]!;
      move.i.forEach((i, k) => { at[i * 2]! += move.d[k * 2]!; at[i * 2 + 1]! += move.d[k * 2 + 1]!; });
      const uv = (points: number[]) => points.flatMap((i) => [at[i * 2]! * scale + left / stored.unit, at[i * 2 + 1]! * scale + top / stored.unit]);
      return { name: l.name, v, a, t, uv: uv(v), open: l.open, ...(l.open > OPEN ? { hole: uv(stored.hole.v) } : {}) };
    }),
  };
}
/** From here on (in pixels of the portrait) something of the inside of a mouth is seen. */
const OPEN = 1.5;

/** Between which two of these numbers it lies, and how near to the second. */
function between(list: number[], x: number): [number, number] {
  let k = 0;
  while (k < list.length - 2 && x > list[k + 1]!) k++;
  return [k, Math.min(1, Math.max(0, (x - list[k]!) / (list[k + 1]! - list[k]!)))];
}
/** How much is seen of the four mouths around this place. */
export function mouths(pack: AvatarPack, pose: Pose): Map<string, number> {
  const out = new Map<string, number>(), talk = pose.talk ?? 0;
  if (talk < 0.004) return out;
  const [j, down] = between(pack.mouth.jaw, pose.jaw ?? 0), [s, round] = between(pack.mouth.shape, pose.shape ?? 0);
  for (const [name, w] of [[`m${j}${s}`, (1 - down) * (1 - round)], [`m${j}${s + 1}`, (1 - down) * round], [`m${j + 1}${s}`, down * (1 - round)], [`m${j + 1}${s + 1}`, down * round]] as const) if (w * talk > 0.002) out.set(name, w * talk);
  return out;
}

/** The mesh in a pose. */
export function pointsAt(pack: AvatarPack, pose: Pose, out = new Float32Array(pack.points.length)): Float32Array {
  const u = pack.unit, mouth = mouths(pack, pose);
  for (let k = 0; k < out.length; k++) out[k] = pack.points[k]! * u;
  for (const [name, move] of Object.entries(pack.moves)) {
    const amount = (mouth.get(name) ?? (pose[name as Move] ?? 0) * (name === 'third' ? pose.talk ?? 0 : 1)) * u;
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
/** How much of the inside of the mouth is seen: between lips that nearly touch no teeth, but a line in a deeper shade of the lips. */
export function lightIn(pack: AvatarPack, pose: Pose): number {
  const seen = mouths(pack, pose), gap = pack.layers.reduce((n, l) => n + (seen.get(l.name) ?? 0) * (l.open ?? 0), 0);
  const t = Math.min(1, Math.max(0, (gap - 2.5) / 4));
  return 0.15 + 0.85 * t * t * (3 - 2 * t);
}

/** Which pieces are drawn, and how strongly: first the insides of the mouth, then (after the skin) the pieces over it. */
export function passes(pack: AvatarPack, pose: Pose): { holes: Pass[]; over: Pass[] } {
  const holes: Pass[] = [], over: Pass[] = [];
  const seen = mouths(pack, pose), all = pack.layers.map((l, layer) => ({ l, layer, w: seen.get(l.name) ?? 0 }));
  let inside = 0;
  for (const { l, layer, w } of all) {
    if (!l.hole || w <= 0) continue;
    const much = (w * l.open!) ** 2;
    inside += much;
    holes.push({ layer, alpha: much / inside });
  }
  for (const { l, layer } of all) {
    if (l.open !== undefined) continue;
    const amount = Math.min(1, Math.max(0, pose[l.name as Move] ?? 0));
    // Half-closed eyes are still eyes: the picture of the closed ones comes at the end of the way.
    const alpha = l.name === 'shut' ? Math.min(1, Math.max(0, (amount - 0.35) / 0.5)) : amount;
    if (alpha > 0.02) over.push({ layer, alpha });
  }
  // What is left belongs to the resting mouth. Each piece takes its share of what is there already.
  let total = Math.max(0, 1 - all.reduce((n, m) => n + m.w, 0));
  for (const { layer, w } of all) {
    if (w <= 0) continue;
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
