// ARO 3D: a separate ground disc under the object is removed from every detail level; nothing else in the file changes.

import { assert, assertEquals } from 'jsr:@std/assert@1';
import { groundPieceIds, removeGroundPieces } from '../aro-jobs/model3d_glb.ts';

/** A box from (x0,y0,z0) to (x1,y1,z1): 8 corners, 12 triangles. */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
  const p = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]].flat();
  const t = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2];
  return { p, t };
}

function merge(...parts: { p: number[]; t: number[] }[]) {
  const p: number[] = [];
  const t: number[] = [];
  for (const part of parts) {
    const base = p.length / 3;
    p.push(...part.p);
    t.push(...part.t.map((i) => i + base));
  }
  return { pos: new Float32Array(p), idx: new Uint32Array(t) };
}

const BODY = box(-1, 0.3, -0.6, 1, 1.8, 0.6); // the vehicle, standing 0.3 above the lowest point
const WHEEL = box(-0.9, 0.05, -0.1, -0.7, 0.3, 0.1); // joined below the body? no: a separate small piece
const DISC = box(-1.4, 0, -1, 1.4, 0.04, 1); // thin, wide, at the bottom, separate

/** A GLB like the worker's: LOD0 and LOD1 share one mesh layout each, plus a collision hull that must never be touched. */
function glbOf(meshes: { name: string; pos: Float32Array; idx: Uint32Array; lod?: number; collider?: boolean }[]) {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const bufferViews: any[] = [];
  const accessors: any[] = [];
  const gltfMeshes: any[] = [];
  const nodes: any[] = [{ name: 'generation', children: [] as number[], extras: { aro_studio: { up_axis: '+Y' } } }];
  for (const m of meshes) {
    const pb = new Uint8Array(m.pos.buffer.slice(0));
    const ib = new Uint8Array(m.idx.buffer.slice(0));
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: pb.length }, { buffer: 0, byteOffset: offset + pb.length, byteLength: ib.length });
    chunks.push(pb, ib);
    offset += pb.length + ib.length;
    accessors.push({ bufferView: bufferViews.length - 2, componentType: 5126, count: m.pos.length / 3, type: 'VEC3' });
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5125, count: m.idx.length, type: 'SCALAR' });
    gltfMeshes.push({ name: m.name, primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1 }] });
    nodes.push({ name: m.name, mesh: gltfMeshes.length - 1, extras: m.collider ? { aro_collider: { kind: 'convex_hull' } } : { aro_lod: { level: m.lod ?? 0 } } });
    nodes[0].children.push(nodes.length - 1);
  }
  const bin = new Uint8Array(offset);
  let at = 0;
  for (const c of chunks) (bin.set(c, at), (at += c.length));
  const json = { asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes, meshes: gltfMeshes, accessors, bufferViews, buffers: [{ byteLength: bin.length }] };
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jp = (4 - (text.length % 4)) % 4;
  const out = new Uint8Array(12 + 8 + text.length + jp + 8 + bin.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, text.length + jp, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(text, 20);
  out.fill(0x20, 20 + text.length, 20 + text.length + jp);
  dv.setUint32(20 + text.length + jp, bin.length, true);
  dv.setUint32(24 + text.length + jp, 0x004e4942, true);
  out.set(bin, 28 + text.length + jp);
  return out;
}

function readJson(glb: Uint8Array) {
  const len = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + len)));
}

Deno.test('ground pieces: a thin, wide, separate piece at the bottom is ground; wheels and the body are not', () => {
  const m = merge(BODY, WHEEL, DISC);
  assertEquals(groundPieceIds(m.pos, m.idx).size, 1);
  const noDisc = merge(BODY, WHEEL);
  assertEquals(groundPieceIds(noDisc.pos, noDisc.idx).size, 0, 'a wheel is small, not ground');
  const one = merge(BODY);
  assertEquals(groundPieceIds(one.pos, one.idx).size, 0);
  const high = merge(BODY, box(-1.4, 1.0, -1, 1.4, 1.04, 1));
  assertEquals(groundPieceIds(high.pos, high.idx).size, 0, 'a thin piece in the middle (a roof shelf) stays');
});

Deno.test('removeGroundPieces: drops the disc from every detail level, never touches the collision hull', () => {
  const lod0 = merge(BODY, WHEEL, DISC);
  const lod1 = merge(BODY, DISC);
  const hull = merge(DISC, BODY);
  const glb = glbOf([{ name: 'Raw_Mesh_LOD0', ...lod0 }, { name: 'Raw_Mesh_LOD1', ...lod1, lod: 1 }, { name: 'COL_Hull', ...hull, collider: true }]);
  const out = removeGroundPieces(glb);
  assertEquals(out.removed, { Raw_Mesh_LOD0: 12, Raw_Mesh_LOD1: 12 });
  const json = readJson(out.glb);
  assertEquals(json.accessors[1].count, lod0.idx.length - 36);
  assertEquals(json.accessors[3].count, lod1.idx.length - 36);
  assertEquals(json.accessors[5].count, hull.idx.length, 'collision untouched');
  assertEquals(json.bufferViews, readJson(glb).bufferViews, 'the BIN layout is unchanged');
  assertEquals(new DataView(out.glb.buffer).getUint32(8, true), out.glb.length);
  // Running it again finds nothing more.
  assertEquals(removeGroundPieces(out.glb).removed, {});
});

Deno.test('removeGroundPieces: no ground piece in the full-detail mesh means no change anywhere (detail levels stay matched)', () => {
  const lod0 = merge(BODY, WHEEL); // e.g. a disc joined to the wheels is part of the main piece
  const lod1 = merge(BODY, DISC); // decimation split one off in a lower level
  const glb = glbOf([{ name: 'Raw_Mesh_LOD0', ...lod0 }, { name: 'Raw_Mesh_LOD1', ...lod1, lod: 1 }]);
  const out = removeGroundPieces(glb);
  assertEquals(out.removed, {});
  assert(out.glb === glb, 'the original bytes come back');
});

Deno.test('removeGroundPieces: anything that is not a GLB comes back unchanged', () => {
  const junk = new TextEncoder().encode('glTF\u0002\u0000\u0000\u0000 not really');
  assertEquals(removeGroundPieces(junk), { glb: junk, removed: {} });
});
