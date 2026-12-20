// ARO AI is for people 18 and older. The terms say so, accepting them needs the "I am 18 or older" box, and the functions
// refuse to work for a user who has not accepted the current version (when the entry point turns the check on).

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as router } from '../ai-router/handler.ts';
import { handleRequest as agent } from '../aro-agent/handler.ts';
import { handleRequest as studio } from '../aro-studio/handler.ts';
import { handleRequest as jobs } from '../aro-jobs/handler.ts';
import { LEGAL_TEXTS } from '../_shared/legal_texts.ts';
import { serviceTermsNeeded } from '../_shared/terms.ts';
import type { Db } from '../_shared/db.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const VERSION = LEGAL_TEXTS['aro-ai-terms'].version;
const post = (url: string, body: unknown) =>
  new Request(url, { method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify(body) });
const as = (uid: string) => () => Promise.resolve({ uid } as any);
const noNet = (() => Promise.resolve(new Response('{}', { status: 500 }))) as typeof fetch;

Deno.test('adult terms: the published terms and privacy policy say 18 and older', () => {
  const terms = LEGAL_TEXTS['aro-ai-terms'].body;
  assertStringIncludes(terms, 'at least 18 years old');
  assert(!/at least 13/.test(terms), 'the old age of 13 is gone');
  assert(!/parent or guardian must agree/.test(terms));
  assertStringIncludes(LEGAL_TEXTS['aro-privacy'].body, 'you must be 18 or older');
});

Deno.test({ name: 'adult terms: every function refuses work until the current terms are accepted', ...pg, fn: async () => {
  const db = await testDb();
  const env = () => undefined;
  const chat = { provider: 'openai', apiKey: 'sk-test', model: 'gpt-x', messages: [{ role: 'user', content: 'hi' }] };

  const r1 = await router(post('http://x/ai-router', chat), { verify: as('kid'), db, env, fetchImpl: noNet, requireTerms: true });
  assertEquals(r1.status, 403);
  const b1 = await r1.json();
  assertEquals(b1.code, 'terms_required');
  assertEquals(b1.doc, 'aro-ai-terms');
  assertEquals(b1.version, VERSION);
  assertStringIncludes(b1.error, '18 and older');

  const r2 = await agent(post('http://x/aro-agent', { provider: 'openai', apiKey: 'sk-test', githubToken: 'gh', repo: { owner: 'a', name: 'b' }, message: 'fix it' }), {
    verify: as('kid'), db, env, fetchImpl: noNet, requireTerms: true,
  } as any);
  assertEquals(r2.status, 403);
  assertEquals((await r2.json()).code, 'terms_required');

  const r3 = await studio(post('http://x/aro-studio', { provider: 'openai', apiKey: 'sk-test', message: 'make a logo' }), {
    verify: as('kid'), db, env, fetchImpl: noNet, requireTerms: true,
  });
  assertEquals(r3.status, 403);

  const jobDeps = { verify: as('kid'), db, env, engines: {}, endpointsFor: () => [], requireTerms: true } as any;
  const r4 = await jobs(post('http://x/aro-jobs', { action: 'job_submit', engine: 'research.report', input: {} }), jobDeps);
  assertEquals(r4.status, 403);
  // Reading things and accepting the terms still work before accepting.
  assertEquals((await jobs(post('http://x/aro-jobs', { action: 'job_list' }), jobDeps)).status, 200);
  assertEquals((await jobs(post('http://x/aro-jobs', { action: 'terms_accept', doc: 'aro-ai-terms', version: VERSION }), jobDeps)).status, 400);
  assertEquals((await jobs(post('http://x/aro-jobs', { action: 'terms_accept', doc: 'aro-ai-terms', version: VERSION, adult: true }), jobDeps)).status, 200);

  // After accepting, the same chat goes past the check (it fails later, at the fake provider, not with 403).
  const after = await router(post('http://x/ai-router', chat), { verify: as('kid'), db, env, fetchImpl: noNet, requireTerms: true });
  assert(after.status !== 403, `status ${after.status}`);
  await after.body?.cancel();
  // Without requireTerms (tests, internal calls) nothing is asked.
  const off = await studio(post('http://x/aro-studio', { provider: 'openai', apiKey: 'sk-test', message: 'make a logo' }), {
    verify: as('other'), db, env, fetchImpl: noNet,
  });
  assert(off.status !== 403);
  await off.body?.cancel();
} });

Deno.test({ name: 'adult terms: an old acceptance must be renewed; a database error lets the request through', ...pg, fn: async () => {
  const db = await testDb();
  await db.rpc('aro_terms_accept', { p_user: 'u-old', p_doc: 'aro-ai-terms', p_version: '2026-12-07' });
  assertEquals((await serviceTermsNeeded(db, 'u-old'))?.version, VERSION);
  await db.rpc('aro_terms_accept', { p_user: 'u-old', p_doc: 'aro-ai-terms', p_version: VERSION });
  assertEquals(await serviceTermsNeeded(db, 'u-old'), null);
  const broken = { rpc: () => Promise.reject(new Error('db down')) } as unknown as Db;
  assertEquals(await serviceTermsNeeded(broken, 'u-new'), null);
} });
