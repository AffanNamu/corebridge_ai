// Free access: the admin and the testers the admin lists by email use paid features (images, …) without credits.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as jobs } from '../aro-jobs/handler.ts';
import { handleRequest as admin } from '../aro-admin/handler.ts';
import { testEcho } from '../aro-jobs/engines.ts';
import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { forgetFreeAccess, hasFreeAccess } from '../_shared/free_access.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const env = (n: string) => (n === 'ADMIN_UIDS' ? 'boss' : undefined);

async function freshDb(): Promise<TestDb> {
  forgetFreeAccess();
  const db = await testDb();
  await db.sql(`update aro_engines set status = 'live', credits_per_job = 10 where id = 'test.echo'`);
  return db;
}

function submit(db: TestDb, user: VerifiedUser) {
  const req = new Request('http://localhost/aro-jobs', {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' },
    body: JSON.stringify({ action: 'job_submit', engine: 'test.echo', input: { text: 'a red kite' } }),
  });
  return jobs(req, {
    verify: () => Promise.resolve(user), db, env, engines: { 'test.echo': testEcho }, endpointsFor: () => [], background: () => {},
  }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

function adminCall(db: TestDb, uid: string, body: Record<string, unknown>) {
  const req = new Request('http://localhost/aro-admin', {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify(body),
  });
  return admin(req, { verify: () => Promise.resolve({ uid }), db, env } as never).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

const balance = async (db: TestDb, uid: string) =>
  (await db.sql<{ balance: number }>(`select balance from aro_credit_balances where user_id = $1`, [uid]))[0]?.balance ?? 0;

Deno.test({ name: 'free access: the admin makes a paid job with no credits; others still need credits', ...pg, fn: async () => {
  const db = await freshDb();
  const out = await submit(db, { uid: 'boss', email: 'Boss@Example.com', emailVerified: true });
  assertEquals(out.status, 200);
  assertEquals(out.plan.state, 'approved');
  assertEquals(out.plan.jobs[0].quote_credits ?? out.plan.total_credits ?? 0, 0);
  assertEquals(await balance(db, 'boss'), 0);
  const row = (await db.sql<{ kind: string; email: string }>(`select kind, email from aro_free_access where user_id = 'boss'`))[0];
  assertEquals(row, { kind: 'admin', email: 'boss@example.com' });

  const someone = await submit(db, { uid: 'u1', email: 'u1@example.com', emailVerified: true });
  assertEquals(someone.status, 400);
  assertStringIncludes(someone.error, 'needs 10 credits');
} });

Deno.test({ name: 'free access: the admin adds a tester by email; their verified account uses paid jobs free until removed', ...pg, fn: async () => {
  const db = await freshDb();
  assertEquals((await adminCall(db, 'u1', { action: 'freeAccessList' })).status, 403);
  assertEquals((await adminCall(db, 'boss', { action: 'freeAccessSet', email: 'not-an-email' })).status, 400);
  const added = await adminCall(db, 'boss', { action: 'freeAccessSet', email: ' Tester@Example.com ', note: 'QA', days: 30 });
  assertEquals(added.status, 200);
  const listed = added.people.find((p: any) => p.email === 'tester@example.com');
  assertEquals([listed.kind, listed.note, listed.linked, listed.active], ['tester', 'QA', false, true]);
  assert(listed.expires_at);

  // An unverified email proves nothing: no free access.
  const unverified = await submit(db, { uid: 'fake', email: 'tester@example.com', emailVerified: false });
  assertEquals(unverified.status, 400);
  forgetFreeAccess();

  const tester = await submit(db, { uid: 't1', email: 'TESTER@example.com', emailVerified: true });
  assertEquals(tester.status, 200);
  assertEquals(tester.plan.state, 'approved');
  assertEquals(await balance(db, 't1'), 0);
  assertEquals((await adminCall(db, 'boss', { action: 'freeAccessList' })).people.find((p: any) => p.email === 'tester@example.com').linked, true);

  // Removed: back to normal at once in the database (the server forgets its one-minute note).
  const removed = await adminCall(db, 'boss', { action: 'freeAccessSet', email: 'tester@example.com', on: false });
  assertEquals(removed.people.some((p: any) => p.email === 'tester@example.com'), false);
  forgetFreeAccess();
  assertEquals((await submit(db, { uid: 't1', email: 'tester@example.com', emailVerified: true })).status, 400);

  // The admin's own row can't be removed from here; an ended date stops access.
  await submit(db, { uid: 'boss', email: 'boss@example.com', emailVerified: true });
  assertStringIncludes((await adminCall(db, 'boss', { action: 'freeAccessSet', email: 'boss@example.com', on: false })).error, 'admin');
  await adminCall(db, 'boss', { action: 'freeAccessSet', email: 'late@example.com', days: 1 });
  await db.sql(`update aro_free_access set expires_at = now() - interval '1 minute' where email = 'late@example.com'`);
  forgetFreeAccess();
  assertEquals(await hasFreeAccess(db, { uid: 'l1', email: 'late@example.com', emailVerified: true }, env), false);
  const audit = await db.sql<{ action: string }>(`select action from aro_admin_audit where action like 'free_access%' order by id`);
  assertEquals(audit.map((a) => a.action), ['free_access_add', 'free_access_remove', 'free_access_add']);
} });
