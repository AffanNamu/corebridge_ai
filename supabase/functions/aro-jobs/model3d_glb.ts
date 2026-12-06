// ARO 3D: small, exact edits to a finished GLB before it is saved.
//
// The 3D engine (TripoSG) often adds a ground disc under the object, even when the photo has no floor or shadow. When the disc
// is a separate piece, it floats under the wheels and looks wrong in every viewer and game. `removeGroundPieces` finds such
// pieces in each detail level (thin, wide, at the very bottom, not joined to the object) and drops their triangles. Nothing
// else in the file changes: the vertex data, textures, collision hull and node layout stay as the worker made them.

export interface GroundEdit {
  glb: Uint8Array;
  /** Triangles removed, per mesh name. Empty when nothing looked like a ground piece. */
  removed: Record<string, number>;
}

const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

interface Parsed {
  json: any;
  bin: Uint8Array;
}

function parse(glb: Uint8Array): Parsed | null {
  if (glb.length < 20) return null;
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67 || dv.getUint32(16, true) !== JSON_CHUNK) return null;
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLen)));
  const at = 20 + jsonLen;
  if (at + 8 > glb.length || dv.getUint32(at + 4, true) !== BIN_CHUNK) return null;
  const binLen = dv.getUint32(at, true);
  return { json, bin: glb.slice(at + 8, at + 8 + binLen) };
}

function build(json: any, bin: Uint8Array): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (text.length % 4)) % 4;
  const binPad = (4 - (bin.length % 4)) % 4;
  const total = 12 + 8 + text.length + jsonPad + 8 + bin.length + binPad;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, text.length + jsonPad, true);
  dv.setUint32(16, JSON_CHUNK, true);
  out.set(text, 20);
  out.fill(0x20, 20 + text.length, 20 + text.length + jsonPad);
  const at = 20 + text.length + jsonPad;
  dv.setUint32(at, bin.length + binPad, true);
  dv.setUint32(at + 4, BIN_CHUNK, true);
  out.set(bin, at + 8);
  return out;
}

function positions(json: any, bin: Uint8Array, accessorIndex: number): Float32Array | null {
  const acc = json.accessors?.[accessorIndex];
  if (!acc || acc.type !== 'VEC3' || acc.componentType !== 5126 || acc.sparse) return null;
  const view = json.bufferViews?.[acc.bufferView];
  if (!view || (view.buffer ?? 0) !== 0) return null;
  const stride = view.byteStride || 12;
  const start = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out = new Float32Array(acc.count * 3);
  for (let i = 0; i < acc.count; i++) {
    const o = start + i * stride;
    out[i * 3] = dv.getFloat32(o, true);
    out[i * 3 + 1] = dv.getFloat32(o + 4, true);
    out[i * 3 + 2] = dv.getFloat32(o + 8, true);
  }
  return out;
}

interface Indices {
  values: Uint32Array;
  /** Where the index data starts in the BIN chunk, and its component size in bytes (2 or 4). */
  start: number;
  size: 2 | 4;
}

function indices(json: any, bin: Uint8Array, accessorIndex: number): Indices | null {
  const acc = json.accessors?.[accessorIndex];
  if (!acc || acc.type !== 'SCALAR' || acc.sparse || ![5123, 5125].includes(acc.componentType)) return null;
  const view = json.bufferViews?.[acc.bufferView];
  if (!view || (view.buffer ?? 0) !== 0 || (view.byteStride && view.byteStride !== (acc.componentType === 5125 ? 4 : 2))) return null;
  const size = acc.componentType === 5125 ? 4 : 2;
  const start = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const values = new Uint32Array(acc.count);
  for (let i = 0; i < acc.count; i++) values[i] = size === 4 ? dv.getUint32(start + i * 4, true) : dv.getUint16(start + i * 2, true);
  return { values, start, size };
}

/**
 * Pieces of a triangle mesh, joined through shared corners. Corners at the same position count as one, so texture seams
 * (where the worker splits vertices) do not cut a piece in two.
 */
function pieces(pos: Float32Array, idx: Uint32Array): Int32Array {
  const n = pos.length / 3;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (a: number): number => {
    while (parent[a] !== a) a = parent[a] = parent[parent[a]];
    return a;
  };
  const join = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  const seen = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const key = `${Math.round(pos[i * 3] * 1e5)},${Math.round(pos[i * 3 + 1] * 1e5)},${Math.round(pos[i * 3 + 2] * 1e5)}`;
    const first = seen.get(key);
    if (first === undefined) seen.set(key, i);
    else join(i, first);
  }
  for (let t = 0; t + 2 < idx.length; t += 3) {
    join(idx[t], idx[t + 1]);
    join(idx[t], idx[t + 2]);
  }
  const label = new Int32Array(n);
  for (let i = 0; i < n; i++) label[i] = find(i);
  return label;
}

interface Box {
  min: [number, number, number];
  max: [number, number, number];
  tris: number;
}

/** Which pieces are ground: thin, at the very bottom, wide under the object, and not the main piece. */
export function groundPieceIds(pos: Float32Array, idx: Uint32Array, upAxis = 1): Set<number> {
  const label = pieces(pos, idx);
  const boxes = new Map<number, Box>();
  const all: Box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], tris: 0 };
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const id = label[idx[t]];
    let b = boxes.get(id);
    if (!b) boxes.set(id, (b = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], tris: 0 }));
    b.tris++;
    all.tris++;
    for (let k = 0; k < 3; k++) {
      const v = idx[t + k] * 3;
      for (let a = 0; a < 3; a++) {
        const x = pos[v + a];
        if (x < b.min[a]) b.min[a] = x;
        if (x > b.max[a]) b.max[a] = x;
        if (x < all.min[a]) all.min[a] = x;
        if (x > all.max[a]) all.max[a] = x;
      }
    }
  }
  if (boxes.size < 2) return new Set();
  const [h1, h2] = [0, 1, 2].filter((a) => a !== upAxis);
  const height = all.max[upAxis] - all.min[upAxis];
  const footprint = (all.max[h1] - all.min[h1]) * (all.max[h2] - all.min[h2]);
  if (!(height > 0) || !(footprint > 0)) return new Set();
  const main = [...boxes.entries()].sort((a, b) => b[1].tris - a[1].tris)[0][0];
  const out = new Set<number>();
  for (const [id, b] of boxes) {
    if (id === main) continue;
    const thin = b.max[upAxis] - b.min[upAxis] <= 0.08 * height;
    const atBottom = b.min[upAxis] <= all.min[upAxis] + 0.03 * height && b.max[upAxis] <= all.min[upAxis] + 0.15 * height;
    const wide = (b.max[h1] - b.min[h1]) * (b.max[h2] - b.min[h2]) >= 0.2 * footprint;
    if (thin && atBottom && wide) out.add(id);
  }
  if (!out.size) return out;
  // The main piece must also lie above what is removed (a ground disc sits under the object, never through it).
  const mb = boxes.get(main)!;
  for (const id of out) if (boxes.get(id)!.max[upAxis] > mb.min[upAxis] + 0.05 * height) out.delete(id);
  return out;
}

/**
 * Removes separate ground pieces from every mesh drawn in the scene except collision meshes. Index lists are shortened in
 * place (their buffer views keep their size), so the BIN layout and every other accessor stay valid.
 */
export function removeGroundPieces(glb: Uint8Array): GroundEdit {
  const p = parse(glb);
  if (!p) return { glb, removed: {} };
  const { json, bin } = p;
  const up = ({ '+Y': 1, '+Z': 2, '+X': 0 } as Record<string, number>)[json.nodes?.[0]?.extras?.aro_studio?.up_axis ?? '+Y'] ?? 1;
  const removed: Record<string, number> = {};
  const done = new Set<number>();
  for (const node of json.nodes ?? []) {
    if (node.mesh === undefined || node.extras?.aro_collider || done.has(node.mesh)) continue;
    done.add(node.mesh);
    const mesh = json.meshes?.[node.mesh];
    for (const prim of mesh?.primitives ?? []) {
      if ((prim.mode ?? 4) !== 4 || prim.indices === undefined || prim.attributes?.POSITION === undefined) continue;
      const pos = positions(json, bin, prim.attributes.POSITION);
      const ix = indices(json, bin, prim.indices);
      if (!pos || !ix) continue;
      const ground = groundPieceIds(pos, ix.values, up);
      if (!ground.size) continue;
      const label = pieces(pos, ix.values);
      const keep: number[] = [];
      for (let t = 0; t + 2 < ix.values.length; t += 3) {
        if (!ground.has(label[ix.values[t]])) keep.push(ix.values[t], ix.values[t + 1], ix.values[t + 2]);
      }
      const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
      keep.forEach((v, i) => (ix.size === 4 ? dv.setUint32(ix.start + i * 4, v, true) : dv.setUint16(ix.start + i * 2, v, true)));
      // The unused tail is zeroed so nothing stale is left behind in the file.
      new Uint8Array(bin.buffer, bin.byteOffset + ix.start + keep.length * ix.size, (ix.values.length - keep.length) * ix.size).fill(0);
      const acc = json.accessors[prim.indices];
      acc.count = keep.length;
      if (Array.isArray(acc.min) || Array.isArray(acc.max)) {
        let lo = Infinity;
        let hi = -Infinity;
        for (const v of keep) (lo = v < lo ? v : lo), (hi = v > hi ? v : hi);
        acc.min = [keep.length ? lo : 0];
        acc.max = [keep.length ? hi : 0];
      }
      const name = String(mesh.name ?? `mesh ${node.mesh}`);
      removed[name] = (removed[name] ?? 0) + (ix.values.length - keep.length) / 3;
    }
  }
  // Detail levels must match: when the full-detail mesh has no separate ground piece (a disc joined to the wheels, say),
  // nothing is changed anywhere, even if decimation split one off in a lower level.
  const full = (json.nodes ?? []).find((n: any) => n.mesh !== undefined && !n.extras?.aro_collider && (n.extras?.aro_lod?.level ?? 0) === 0);
  const fullName = full ? String(json.meshes?.[full.mesh]?.name ?? `mesh ${full.mesh}`) : '';
  if (!removed[fullName]) return { glb, removed: {} };
  return { glb: build(json, bin), removed };
}
