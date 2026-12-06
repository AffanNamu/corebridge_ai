// ARO 3D terms: published from docs/legal/, read without signing in, accepted per version, and required before a 3D job
// (job_submit and approving a chat plan).

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../aro-jobs/handler.ts';
import { model3dFromImage } from '../aro-jobs/model3d_engine.ts';
import { LEGAL_TEXTS } from '../_shared/legal_texts.ts';
import { termsNeeded } from '../_shared/terms.ts';
import { build, publishedPart } from '../../../scripts/build_legal_texts.ts';
import { type TestDb, testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const VERSION = LEGAL_TEXTS['aro-3d'].version;
const INPUT = { image_storage_path: 'u1/3d/photos/truck.png', category: 'heavy_truck', length_m: 6.9 };

function call(db: TestDb, body: Record<string, unknown>, opts: { signedIn?: boolean; headers?: Record<string, string> } = {}) {
  const signedIn = opts.signedIn ?? true;
  return handleRequest(
    new Request('http://localhost/aro-jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(signedIn ? { authorization: 'Bearer t' } : {}), ...opts.headers },
      body: JSON.stringify(body),
    }),
    {
      verify: () => Promise.resolve(signedIn ? { uid: 'u1' } as any : null), db, env: () => undefined,
      engines: { '3d.from_image': model3dFromImage }, endpointsFor: () => [],
    },
  ).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

async function setup() {
  const db = await testDb();
  await db.rpc('aro_add_credits', { p_user: 'u1', p_amount: 500, p_reason: 'test' });
  return db;
}

Deno.test('legal texts: the generated file matches docs/legal/ and carries what the licence requires', () => {
  assertEquals(Deno.readTextFileSync(new URL('../_shared/legal_texts.ts', import.meta.url)), build(), 'run: deno run -A scripts/build_legal_texts.ts');
  const terms = LEGAL_TEXTS['aro-3d'].body;
  assert(/^\d{4}-\d{2}-\d{2}$/.test(VERSION));
  for (const must of [
    'Nassara CoreTech Ventures', 'Tencent is not affiliated', 'European Union', 'United Kingdom', 'South Korea',
    'improve any other AI model', 'Acceptable Use Policy', 'For military purposes', 'machine-generated',
  ]) assertStringIncludes(terms, must);
  for (const teamOnly of ['for the team', 'territory.ts', 'published:', 'Version:']) assert(!terms.includes(teamOnly), teamOnly);
  assertStringIncludes(LEGAL_TEXTS['tencent-flashvdm-license'].body, 'TENCENT HUNYUAN FLASHVDM');
  // the published block must have its markers and a version line
  let threw = false;
  try {
    publishedPart('no markers');
  } catch {
    threw = true;
  }
  assert(threw);
});

Deno.test({ name: 'terms_get: anyone can read the terms; a signed-in user also learns whether they accepted them', ...pg, fn: async () => {
  const db = await setup();
  const anon = await call(db, { action: 'terms_get', doc: 'aro-3d' }, { signedIn: false });
  assertEquals(anon.status, 200);
  assertEquals(anon.doc.version, VERSION);
  assertEquals(anon.doc.format, 'markdown');
  assertEquals(anon.doc.accepted, undefined);
  assertEquals((await call(db, { action: 'terms_get', doc: 'aro-3d' })).doc.accepted, false);
  const lic = await call(db, { action: 'terms_get', doc: 'tencent-flashvdm-license' }, { signedIn: false });
  assertEquals(lic.doc.format, 'text');
  assertEquals((await call(db, { action: 'terms_get', doc: '../etc/passwd' })).status, 404);
} });

Deno.test({ name: 'terms: a 3D job waits for the terms (428), then runs; an old version is refused; acceptance is recorded once', ...pg, fn: async () => {
  const db = await setup();
  const submit = { action: 'job_submit', engine: '3d.from_image', input: INPUT };
  const before = await call(db, submit, { headers: { 'cf-ipcountry': 'NG' } });
  assertEquals(before.status, 428);
  assertEquals(before.code, 'terms_required');
  assertEquals(before.doc, 'aro-3d');
  assertEquals(before.version, VERSION);
  assertEquals((await db.sql(`select count(*)::int as n from aro_job_plans`))[0].n, 0, 'nothing is created or charged');

  const stale = await call(db, { action: 'terms_accept', doc: 'aro-3d', version: '2020-01-01' });
  assertEquals(stale.status, 409);
  assertEquals(stale.code, 'terms_changed');
  assertEquals((await call(db, { action: 'terms_accept', doc: 'tencent-flashvdm-license', version: '2025-03-19' })).status, 400);
  assertEquals((await call(db, { action: 'terms_accept', doc: 'aro-3d', version: VERSION }, { signedIn: false })).status, 401);

  const ok = await call(db, { action: 'terms_accept', doc: 'aro-3d', version: VERSION, country: 'ng' });
  assertEquals(ok.status, 200);
  assertEquals(ok.accepted.version, VERSION);
  const again = await call(db, { action: 'terms_accept', doc: 'aro-3d', version: VERSION });
  assertEquals(again.accepted.accepted_at, ok.accepted.accepted_at, 'the first acceptance is the record');
  const rows = await db.sql<{ country: string }>(`select country from aro_terms_acceptances where user_id = 'u1'`);
  assertEquals(rows, [{ country: 'NG' }]);
  assertEquals((await call(db, { action: 'terms_get', doc: 'aro-3d' })).doc.accepted, true);

  const after = await call(db, submit, { headers: { 'cf-ipcountry': 'NG' } });
  assertEquals(after.status, 200);
  assertEquals(after.plan.jobs[0].engine, '3d.from_image');
  // other engines never ask
  assertEquals(await termsNeeded(db, 'someone-else', ['research.report', 'video.motion']), null);
  // a new version of the terms is asked for again
  assert(await termsNeeded(db, 'u1', ['3d.from_image']) === null);
  await db.sql(`update aro_terms_acceptances set version = '2020-01-01'`);
  assertEquals((await termsNeeded(db, 'u1', ['3d.from_image']))?.version, VERSION);
} });

Deno.test({ name: 'terms: approving a 3D plan from chat also waits for the terms; territory is checked first', ...pg, fn: async () => {
  const db = await setup();
  const created = await db.rpc<any>('aro_job_plan_create', {
    p_user: 'u1', p_plan: { title: '3D', jobs: [{ engine: '3d.from_image', input: INPUT }] }, p_approve: false,
  });
  const planId = created.plan.id;
  assertEquals((await call(db, { action: 'plan_approve', plan_id: planId }, { headers: { 'cf-ipcountry': 'DE' } })).status, 451);
  const wait = await call(db, { action: 'plan_approve', plan_id: planId });
  assertEquals(wait.status, 428);
  assertEquals(wait.code, 'terms_required');
  await call(db, { action: 'terms_accept', doc: 'aro-3d', version: VERSION });
  const approved = await call(db, { action: 'plan_approve', plan_id: planId });
  assertEquals(approved.status, 200);
  assertEquals(approved.plan.state, 'approved');
} });
