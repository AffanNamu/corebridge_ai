// ARO 3D 1.0 on the web: the same rules and words as the app (apps/mobile/lib/presentation/screens/three_d_studio_screen.dart).

import { callFn } from './api';

/** The company that provides ARO 3D (the Tencent licence asks for the provider's legal name). */
export const ARO3D_PROVIDER = 'Nassara CoreTech Ventures';

/** What ARO does to the photo before the 3D engine sees it (supabase/functions/aro-jobs/model3d_photo.ts). */
export const ARO3D_PHOTO_PREP = 'ARO checks your photo first. People in or around the object and busy backgrounds are removed ' +
  'automatically; ARO 3D never models people. If a photo cannot make a good model, you are told why and not charged.';

/** How ARO prepared the photo (meta.photo_check), e.g. "Cleaned by ARO: 2 people and the background removed". */
export function photoPrepSummary(meta: Record<string, any> | undefined): string | null {
  const p = meta?.photo_check;
  if (!p || typeof p !== 'object') return null;
  const people = Number(p.people_removed) || 0;
  const removed = [...(people > 0 ? [people === 1 ? '1 person' : `${people} people`] : []), ...(p.background_removed === true ? ['the background'] : [])];
  return removed.length ? `Cleaned by ARO: ${removed.join(' and ')} removed` : 'Used as taken (checked by ARO)';
}

/** ARO's look at the finished model next to the photo (meta.review), e.g. "8/10, great". */
export function reviewSummary(meta: Record<string, any> | undefined): string | null {
  const r = meta?.review;
  if (!r || typeof r.score !== 'number') return null;
  return `${r.score}/10, ${r.verdict ?? 'checked'}${Number(meta?.runs) > 1 ? ' (made twice; the better one kept)' : ''}`;
}

export const ARO3D_DISCLOSURE = `ARO 3D 1.0 is provided by ${ARO3D_PROVIDER}. It is built on open models: ARO's game-ready pipeline runs TripoSG ` +
  '(by VAST-AI), parts of which are under Tencent community licences. Tencent is not affiliated with, and does not sponsor or ' +
  'endorse, ARO or this service. Not available in the European Union, the United Kingdom or South Korea.';

export const ARO3D_LABEL = 'Made with ARO 3D · ARO 3D 1.0 is built on open models (TripoSG by VAST-AI)';

/** The label a model carries: ARO 3D's (photo models) or ARO Code's (Cloud Blender builds). */
export function modelLabel(meta: Record<string, any> | undefined): string {
  return meta?.engine === 'cloud-blender' ? String(meta.label ?? 'Made with ARO Code (Blender)') : ARO3D_LABEL;
}

/** A 3D model's other formats (aro-assets model_files / model_convert). */
export interface ModelFile { format: 'fbx' | 'obj' | 'stl'; label: string; use: string; bytes: number; url: string }
export interface ModelConversion { status: 'done' | 'converting' | 'failed'; files?: ModelFile[]; error?: string }

/** What each format is for, for the buttons that make one. */
export const MODEL_FORMAT_USES: [ModelFile['format'], string, string][] = [
  ['fbx', 'FBX', 'Unity, Unreal and games'],
  ['obj', 'OBJ', 'other 3D apps'],
  ['stl', 'STL', '3D printing'],
];

export const MODEL3D_CATEGORIES: [string, string][] = [
  ['car', 'Car'], ['suv', 'SUV'], ['pickup', 'Pickup'], ['bus', 'Bus'], ['light_truck', 'Light truck'], ['medium_truck', 'Medium truck'],
  ['heavy_truck', 'Heavy truck'], ['special_vehicle', 'Special vehicle (tractor, tricycle…)'], ['emergency_vehicle', 'Emergency vehicle'],
  ['service_vehicle', 'Service vehicle'], ['building', 'Building'], ['bridge', 'Bridge'], ['road', 'Road piece'], ['sign', 'Sign'],
  ['street_furniture', 'Street furniture'], ['prop', 'Prop'], ['furniture', 'Furniture'], ['household_object', 'Household object'],
  ['equipment', 'Equipment'], ['other', 'Something else'],
];

/** The browser's region (ISO code), so engines with territory limits (ARO 3D) can say so up front. */
export function browserCountry(): string | undefined {
  if (typeof navigator === 'undefined') return undefined;
  for (const tag of navigator.languages ?? [navigator.language]) {
    const region = tag?.split(/[-_]/)[1]?.toUpperCase();
    if (region && /^[A-Z]{2}$/.test(region)) return region;
  }
  return undefined;
}

/** Uploads a photo for a job to the user's private storage (not the Library); returns its storage path. */
export async function uploadForJob(file: File): Promise<string> {
  const mime = file.type || 'image/jpeg';
  const link = await callFn<{ path: string; upload_url: string }>('aro-assets', 'upload_url', { filename: file.name, mime, bytes: file.size });
  const put = await fetch(link.upload_url, { method: 'PUT', headers: { 'content-type': mime, 'x-upsert': 'false' }, body: file });
  if (!put.ok) throw new Error(`Upload failed (${put.status}).`);
  return link.path;
}

const MODEL_VIEWER = 'https://cdn.jsdelivr.net/npm/@google/model-viewer@3.5.0/dist/model-viewer.min.js';

/** Loads Google's <model-viewer> (Apache-2.0) once. */
/**
 * Shows only what a person should see of an ARO 3D GLB: the full-detail mesh. The file also holds lower detail levels and a
 * collision hull for game engines; a plain glTF viewer draws them all, and the untextured hull hides the model. The scene list
 * is filtered (nothing else changes) and the result shown from memory. Same code as the app's `viewableGlbJs`.
 */
export async function viewableGlb(url: string): Promise<string> {
  const buf = await (await fetch(url)).arrayBuffer();
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546C67 || dv.getUint32(16, true) !== 0x4E4F534A) return url;
  const len = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, len)));
  const shown = (i: number) => { const e: any = (json.nodes[i] || {}).extras || {}; return !e.aro_collision_group && !e.aro_collider && !((e.aro_lod || {}).level > 0); };
  for (const n of (json.nodes || []) as any[]) if (n.children) n.children = n.children.filter(shown);
  for (const s of (json.scenes || []) as any[]) if (s.nodes) s.nodes = s.nodes.filter(shown);
  const text = new TextEncoder().encode(JSON.stringify(json));
  const pad = (4 - (text.length % 4)) % 4;
  const rest = new Uint8Array(buf, 20 + len);
  const out = new Uint8Array(20 + text.length + pad + rest.length);
  const o = new DataView(out.buffer);
  out.set(new Uint8Array(buf, 0, 8));
  o.setUint32(8, out.length, true); o.setUint32(12, text.length + pad, true); o.setUint32(16, 0x4E4F534A, true);
  out.set(text, 20); out.fill(0x20, 20 + text.length, 20 + text.length + pad); out.set(rest, 20 + text.length + pad);
  return URL.createObjectURL(new Blob([out], { type: 'model/gltf-binary' }));
}

export function loadModelViewer(): void {
  if (typeof document === 'undefined' || document.querySelector(`script[src="${MODEL_VIEWER}"]`)) return;
  const s = document.createElement('script');
  s.type = 'module';
  s.src = MODEL_VIEWER;
  document.head.appendChild(s);
}
