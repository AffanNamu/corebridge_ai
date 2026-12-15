// aro-preview: one-time live-test tickets (migration 20270105000000) and the redirect handler.

import { assert, assertEquals } from 'jsr:@std/assert@1';
import { handleRequest } from '../aro-preview/handler.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { testDb } from './pg.ts';

const signed: string[] = [];
const storage = { signedDownloadUrl: (b: string, p: string, s?: number) => (signed.push(`${b}/${p}/${s}`), Promise.resolve(`https://files.example/${p}?sig=1`)) } as unknown as StorageApi;
const get = (t: string, method = 'GET') => new Request(`https://x.example/aro-preview?t=${t}`, { method });

Deno.test('aro-preview: a ticket gives one short link to a live-test file, once', async () => {
  const db = await testDb();
  const ticket = async (path: string, age = '0 minutes') =>
    (await db.pg.query<{ id: string }>(`insert into aro_preview_tickets (path, created_at) values ($1, now() - $2::interval) returning id`, [path, age])).rows[0].id;
  const id = await ticket('aro-live-test/videos/clips-1.mp4');
  const res = await handleRequest(get(id), { db, storage });
  assertEquals(res.status, 302);
  assertEquals(res.headers.get('location'), 'https://files.example/aro-live-test/videos/clips-1.mp4?sig=1');
  assertEquals(signed.pop(), 'aro-assets/aro-live-test/videos/clips-1.mp4/120');
  assertEquals((await handleRequest(get(id), { db, storage })).status, 404, 'used once');
  assertEquals((await handleRequest(get(await ticket('aro-live-test/a.jpg', '11 minutes')), { db, storage })).status, 404, 'too old');
  assertEquals((await handleRequest(get(crypto.randomUUID()), { db, storage })).status, 404);
  assertEquals((await handleRequest(get('nope'), { db, storage })).status, 404);
  assertEquals((await handleRequest(get(id, 'POST'), { db, storage })).status, 405);
  assertEquals((await handleRequest(get(id), { db: null, storage })).status, 503);
  assertEquals(signed.length, 0);
});

Deno.test('aro-preview: only live-test files can be ticketed', async () => {
  const db = await testDb();
  for (const path of ['someone/videos/a.mp4', 'aro-live-test/../someone/a.mp4', 'aro-live-test/', 'xaro-live-test/a.mp4']) {
    let refused = false;
    try {
      await db.pg.query(`insert into aro_preview_tickets (path) values ($1)`, [path]);
    } catch {
      refused = true;
    }
    assert(refused, path);
  }
});
