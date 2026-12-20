// Delete my account and Contact us (docs/legal/ARO_AI_PRIVACY.md), and the ARO AI terms and privacy policy texts.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../aro-account/handler.ts';
import { handleRequest as jobs } from '../aro-jobs/handler.ts';
import { LEGAL_TEXTS } from '../_shared/legal_texts.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { contactText } from '../../../scripts/build_legal_texts.ts';
import { type TestDb, testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };

function call(db: TestDb, body: Record<string, unknown>, opts: { uid?: string; storage?: StorageApi | null; env?: Record<string, string>; fetchImpl?: typeof fetch } = {}) {
  return handleRequest(new Request('http://localhost/aro-account', { method: 'POST', body: JSON.stringify(body) }), {
    verify: () => Promise.resolve({ uid: opts.uid ?? 'u1', email: 'ada@example.com' } as any), db,
    env: (n) => opts.env?.[n], storage: opts.storage === undefined ? null : opts.storage, fetchImpl: opts.fetchImpl,
  }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

/** A fake Storage that remembers what was removed. */
function fakeStorage(removed: string[]): StorageApi {
  const no = () => Promise.reject(new Error('not used'));
  return {
    signedUploadUrl: no, signedDownloadUrl: no, upload: no, download: no, list: () => Promise.resolve([]),
    remove: (bucket, paths) => (removed.push(...paths.map((p) => `${bucket}:${p}`)), Promise.resolve()),
  };
}

async function fill(db: TestDb, uid: string) {
  await db.rpc('aro_add_credits', { p_user: uid, p_amount: 50, p_reason: 'test' });
  await db.rpc('aro_terms_accept', { p_user: uid, p_doc: 'aro-ai-terms', p_version: LEGAL_TEXTS['aro-ai-terms'].version });
  await db.rpc('aro_contact_create', { p_user: uid, p_email: null, p_topic: 'other', p_message: 'hello there' });
  await db.sql(`insert into aro_projects (user_id, name) values ($1, 'P')`, [uid]);
}

const count = async (db: TestDb, uid: string) => {
  let n = 0;
  for (const t of (await db.sql<{ t: string }>(`select unnest(aro_account_tables()) as t`)).map((r) => r.t)) {
    const has = await db.sql(`select 1 from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = 'user_id'`, [t]);
    if (has.length) n += Number((await db.sql<{ n: number }>(`select count(*)::int as n from public.${t} where user_id = $1`, [uid]))[0].n);
  }
  return n;
};

Deno.test({ name: 'every table that stores a user_id is covered by account deletion', ...pg, fn: async () => {
  const db = await testDb();
  const listed = new Set((await db.sql<{ t: string }>(`select unnest(aro_account_tables()) as t`)).map((r) => r.t));
  const withUser = (await db.sql<{ t: string }>(
    `select table_name as t from information_schema.columns where table_schema = 'public' and column_name = 'user_id' order by 1`,
  )).map((r) => r.t);
  const missing = withUser.filter((t) => !listed.has(t));
  assertEquals(missing, [], 'add these to aro_account_tables() (or explain why they stay)');
} });

Deno.test({ name: 'delete my account: removes every row and file of that user only, needs "DELETE", and can be repeated', ...pg, fn: async () => {
  const db = await testDb();
  await fill(db, 'u1');
  await fill(db, 'u2');
  assert(await count(db, 'u1') >= 5);
  const removed: string[] = [];
  const storage = fakeStorage(removed);

  assertEquals((await call(db, { action: 'delete' }, { storage })).status, 400, 'needs the typed confirmation');
  assert(await count(db, 'u1') >= 5, 'nothing deleted without it');

  const out = await call(db, { action: 'delete', confirm: 'DELETE' }, { storage });
  assertEquals(out.status, 200);
  assertEquals(await count(db, 'u1'), 0);
  assert(out.deleted.rows.aro_credit_ledger >= 1 && out.deleted.rows.aro_contact_messages === 1);
  assertEquals(out.deleted.images, 'not_set_up');
  assert(await count(db, 'u2') >= 5, "another user's data is untouched");

  const again = await call(db, { action: 'delete', confirm: 'DELETE' }, { storage });
  assertEquals(again.status, 200);
  assertEquals(again.deleted.rows, {});
} });

Deno.test({ name: 'delete my account: files in Storage and attached images in Cloudinary are deleted too', ...pg, fn: async () => {
  const db = await testDb();
  // PGlite has no Supabase Storage: stand in a storage.objects table like Supabase's.
  await db.pg.exec(`create schema storage; create table storage.objects (bucket_id text, name text)`);
  await db.sql(`insert into storage.objects values ('aro-assets', 'u1/a/x.png'), ('aro-assets', 'u1/3d/j/model.glb'), ('files', 'u1/doc.pdf'),
                ('aro-assets', 'u10/a/y.png'), ('aro-assets', 'u2/b.png')`);
  const removed: string[] = [];
  const calls: string[] = [];
  const fetchImpl = ((url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url} ${(init.headers as Record<string, string>).Authorization}`);
    return Promise.resolve(Response.json({ deleted: {} }));
  }) as unknown as typeof fetch;
  const out = await call(db, { action: 'delete', confirm: 'DELETE' }, {
    storage: fakeStorage(removed), fetchImpl, env: { CLOUDINARY_CLOUD_NAME: 'cn', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's' },
  });
  assertEquals(out.status, 200);
  assertEquals(removed.sort(), ['aro-assets:u1/3d/j/model.glb', 'aro-assets:u1/a/x.png', 'files:u1/doc.pdf'], "u10's files are not u1's");
  assertEquals(out.deleted.files, 3);
  assertEquals(out.deleted.images, 'deleted');
  assertEquals(calls, [`DELETE https://api.cloudinary.com/v1_1/cn/resources/image/upload?prefix=corebridge%2Fu1%2F Basic ${btoa('k:s')}`]);

  // without Storage set up, nothing is reported as deleted that wasn't
  const noStorage = await call(db, { action: 'delete', confirm: 'DELETE' }, { storage: null });
  assertEquals(noStorage.status, 503);
} });

Deno.test({ name: 'contact us: checked, stored with the account email, limited to 5 a day', ...pg, fn: async () => {
  const db = await testDb();
  assertEquals((await call(db, { action: 'contact', topic: 'nope', message: 'hello there' })).status, 400);
  assertEquals((await call(db, { action: 'contact', topic: 'privacy', message: 'hi' })).status, 400);
  assertEquals((await call(db, { action: 'contact', topic: 'privacy', message: 'Please send me my data', email: 'not-an-email' })).status, 400);
  for (let i = 0; i < 5; i++) assertEquals((await call(db, { action: 'contact', topic: 'privacy', message: `Please send me my data ${i}` })).status, 200);
  const sixth = await call(db, { action: 'contact', topic: 'bug', message: 'one more thing' });
  assertEquals(sixth.status, 429);
  const list = await db.rpc<any[]>('aro_contact_list', { p_status: 'open', p_limit: 10 });
  assertEquals(list.length, 5);
  assertEquals(list[0].email, 'ada@example.com');
  assertEquals(await db.rpc('aro_contact_answered', { p_id: list[0].id }), true);
  assertEquals((await db.rpc<any[]>('aro_contact_list', { p_status: 'open', p_limit: 10 })).length, 4);
} });

Deno.test('the ARO AI terms and privacy policy are published, dated and carry a way to reach us', () => {
  for (const id of ['aro-ai-terms', 'aro-privacy'] as const) {
    const d = LEGAL_TEXTS[id];
    assert(/^\d{4}-\d{2}-\d{2}$/.test(d.version));
    assertStringIncludes(d.body, 'Nassara CoreTech Ventures');
    assertStringIncludes(d.body, 'Delete my account');
    assert(!d.body.includes('{{'), 'every placeholder is filled');
  }
  assertStringIncludes(LEGAL_TEXTS['aro-privacy'].body, 'We never sell your personal data');
  assertStringIncludes(LEGAL_TEXTS['aro-ai-terms'].body, 'Help improve ARO');
  assertStringIncludes(contactText(''), 'Settings → Contact us');
  assertStringIncludes(contactText('privacy@aro.example'), '**privacy@aro.example**');
  let threw = false;
  try {
    contactText('not an email');
  } catch {
    threw = true;
  }
  assert(threw);
});

Deno.test({ name: 'the ARO AI terms can be read without signing in and accepted; the privacy policy is read only', ...pg, fn: async () => {
  const db = await testDb();
  const j = (body: Record<string, unknown>, auth = true) =>
    jobs(new Request('http://localhost/aro-jobs', { method: 'POST', headers: auth ? { authorization: 'Bearer t' } : {}, body: JSON.stringify(body) }), {
      verify: () => Promise.resolve({ uid: 'u1' } as any), db, env: () => undefined, engines: {}, endpointsFor: () => [],
    }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  const anon = await j({ action: 'terms_get', doc: 'aro-privacy' }, false);
  assertEquals(anon.status, 200);
  assertEquals(anon.doc.title, 'ARO AI privacy policy');
  assertEquals((await j({ action: 'terms_get', doc: 'aro-ai-terms' })).doc.accepted, false);
  const v = LEGAL_TEXTS['aro-ai-terms'].version;
  // ARO AI is for adults: the "I am 18 or older" box must be ticked.
  const child = await j({ action: 'terms_accept', doc: 'aro-ai-terms', version: v });
  assertEquals(child.status, 400);
  assertEquals(child.code, 'adult_required');
  assertEquals((await j({ action: 'terms_accept', doc: 'aro-ai-terms', version: v, adult: 'yes' })).status, 400);
  assertEquals((await j({ action: 'terms_get', doc: 'aro-ai-terms' })).doc.accepted, false);
  assertEquals((await j({ action: 'terms_accept', doc: 'aro-ai-terms', version: v, adult: true })).status, 200);
  assertEquals((await j({ action: 'terms_get', doc: 'aro-ai-terms' })).doc.accepted, true);
  assertEquals((await j({ action: 'terms_accept', doc: 'aro-privacy', version: LEGAL_TEXTS['aro-privacy'].version })).status, 400);
} });
