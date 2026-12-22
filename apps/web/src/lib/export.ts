import { type Asset, callFn, functionsUrl } from './api';
import { firebase } from './firebase';

/**
 * Text results have no file of their own: export-artifact makes one and gives a link that works for an hour. A tested electronics
 * design comes as 'zip': its code, tests and rules as files, with the commands that check it again.
 */
export async function exportText(a: Asset, format: 'pdf' | 'docx' | 'zip'): Promise<string> {
  const full = a.text == null ? (await callFn<{ asset: Asset }>('aro-assets', 'asset_get', { id: a.id })).asset : a;
  const token = await firebase().auth.currentUser?.getIdToken();
  const res = await fetch(`${functionsUrl()}/export-artifact`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ artifactId: full.id, title: full.title, content: full.text ?? full.preview ?? '', format }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || typeof body.url !== 'string') throw new Error(body.error ?? `Export failed (${res.status})`);
  return body.url;
}
