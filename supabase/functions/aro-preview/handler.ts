// aro-preview: trades a one-time live-test ticket (aro_preview_tickets) for a short signed download link.
// GET ?t=<ticket id> → 302 to the file. Unknown, used or old tickets get 404; nothing else is served.

import type { Db } from '../_shared/db.ts';
import type { StorageApi } from '../_shared/storage.ts';

const BUCKET = 'aro-assets';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIVE_TEST = /^aro-live-test\/[A-Za-z0-9._/-]{1,255}$/;

export async function handleRequest(req: Request, deps: { db: Db | null; storage: StorageApi | null }): Promise<Response> {
  if (req.method !== 'GET') return new Response('Method not allowed', { status: 405 });
  if (!deps.db || !deps.storage) return new Response('Not set up', { status: 503 });
  const id = new URL(req.url).searchParams.get('t') ?? '';
  if (!UUID.test(id)) return new Response('Not found', { status: 404 });
  const path = await deps.db.rpc<string | null>('aro_preview_take', { p_id: id });
  if (typeof path !== 'string' || !LIVE_TEST.test(path) || path.includes('..')) return new Response('Not found', { status: 404 });
  const url = await deps.storage.signedDownloadUrl(BUCKET, path, 120);
  return new Response(null, { status: 302, headers: { location: url, 'cache-control': 'no-store' } });
}
