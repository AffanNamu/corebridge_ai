// ARO 3D 1.0 on the web: the same rules and words as the app (apps/mobile/lib/presentation/screens/three_d_studio_screen.dart).

import { callFn } from './api';

/** The company that provides ARO 3D (the Tencent licence asks for the provider's legal name). */
export const ARO3D_PROVIDER = 'Nassara CoreTech Ventures';

export const ARO3D_DISCLOSURE = `ARO 3D 1.0 is provided by ${ARO3D_PROVIDER}. It is built on open models: ARO's game-ready pipeline runs TripoSG ` +
  '(by VAST-AI), parts of which are under Tencent community licences. Tencent is not affiliated with, and does not sponsor or ' +
  'endorse, ARO or this service. Not available in the European Union, the United Kingdom or South Korea.';

export const ARO3D_LABEL = 'Made with ARO 3D · ARO 3D 1.0 is built on open models (TripoSG by VAST-AI)';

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
export function loadModelViewer(): void {
  if (typeof document === 'undefined' || document.querySelector(`script[src="${MODEL_VIEWER}"]`)) return;
  const s = document.createElement('script');
  s.type = 'module';
  s.src = MODEL_VIEWER;
  document.head.appendChild(s);
}
