// Token allowances (Free: 2M per 3 hours, 8M a day, 60M a month; 2 agents at once; 128K context) and admins without limits.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as routerRequest } from '../ai-router/handler.ts';
import { readSseData } from '../_shared/http.ts';
import { testDb, type TestDb } from './pg.ts';

const opts = { sanitizeResources: false, sanitizeOps: false };
const env = (values: Record<string, string>) => (name: string) => values[name];
const ARO_ENV = env({ ARO_MODEL_BASE_URL: 'https://aro.example/v1', ADMIN_UIDS: 'admin-uid-1' });
const post = (body: unknown) => new Request('http://localhost/fn', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify(body) });
const chat = (text: string) => post({ provider: 'aro', model: 'aro-1.5', messages: [{ role: 'user', content: text }] });
const aroFetch = (async () => new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch;

async function use(db: TestDb, user: string, input: number, output: number, provider = 'aro', status = 'ok') {
  await db.sql(`insert into aro_usage_events (trace_id, user_id, surface, provider, model, served_by, input_tokens, output_tokens, status)
                values (gen_random_uuid(), $1, 'chat', $2, 'm', 'aro', $3, $4, $5)`, [user, provider, input, output, status]);
}
const check = (db: TestDb, user: string) => db.rpc<any>('aro_token_check', { p_user: user });

Deno.test({ name: 'Free plan: tokens are counted per 3-hour window, day and month; own-key and cached answers are free', ...opts, fn: async () => {
  const db = await testDb();
  const [free] = await db.sql<any>(`select window_hours, window_input_tokens, window_output_tokens, window_total_tokens, daily_tokens,
    monthly_tokens, max_concurrent_agents, context_tokens, max_output_tokens from aro_plans where id = 'free'`);
  assertEquals(free, { window_hours: 3, window_input_tokens: 1500000, window_output_tokens: 500000, window_total_tokens: 2000000,
    daily_tokens: 8000000, monthly_tokens: 60000000, max_concurrent_agents: 2, context_tokens: 128000, max_output_tokens: 4096 });
  const limits = await db.sql<any>(`select count(*)::int as n from aro_plan_models where plan_id = 'free' and daily_limit is not null`);
  assertEquals(limits[0].n, 0, 'Free users are limited by tokens, not by a number of requests');

  await use(db, 'u1', 1_000_000, 200_000);
  await use(db, 'u1', 900_000, 0, 'claude');              // their own key: not counted
  await use(db, 'u1', 900_000, 0, 'aro', 'cache_hit');    // cached answer: free
  let c = await check(db, 'u1');
  assertEquals([c.allowed, c.window.input_used, c.window.output_used, c.day.used, c.month.used], [true, 1_000_000, 200_000, 1_200_000, 1_200_000]);
  assert(c.window.resets_at, 'the 3-hour window started with the first request');

  await use(db, 'u1', 600_000, 0);                        // 1.6M input: over the 1.5M input part
  c = await check(db, 'u1');
  assertEquals([c.allowed, c.reason, c.period], [false, 'tokens_exhausted', 'window']);
  assert(c.retry_after_s > 3 * 3600 - 120 && c.retry_after_s <= 3 * 3600, `refreshes about 3 hours after the window began (${c.retry_after_s}s)`);

  // Three hours later the window refreshes; the day still counts everything.
  await db.sql(`update aro_token_counters set period_start = period_start - interval '3 hours 1 minute' where user_id = 'u1' and period = 'window'`);
  c = await check(db, 'u1');
  assertEquals([c.allowed, c.window.input_used, c.day.used], [true, 0, 1_800_000]);
  await use(db, 'u1', 10_000, 1_000);
  c = await check(db, 'u1');
  assertEquals([c.window.input_used, c.window.output_used], [10_000, 1_000], 'a new window starts with the next request');

  // Daily cap: 8M.
  await db.sql(`update aro_token_counters set input_tokens = 8000000 where user_id = 'u1' and period = 'day'`);
  c = await check(db, 'u1');
  assertEquals([c.allowed, c.period], [false, 'day']);
  // Monthly cap wins when both are used up.
  await db.sql(`update aro_token_counters set input_tokens = 60000000 where user_id = 'u1' and period = 'month'`);
  assertEquals((await check(db, 'u1')).period, 'month');

  // Paid plans have no token caps (until set).
  await db.sql(`insert into aro_user_plans (user_id, plan_id) values ('pro1', 'pro')`);
  await use(db, 'pro1', 50_000_000, 10_000_000);
  assertEquals((await check(db, 'pro1')).allowed, true);
} });

Deno.test({ name: 'chat: a Free user out of tokens is told when it refreshes; an admin is never limited', ...opts, fn: async () => {
  const db = await testDb();
  await use(db, 'free-1', 1_400_000, 600_000);
  const res = await routerRequest(chat('hello'), { verify: () => Promise.resolve({ uid: 'free-1' }), env: ARO_ENV, db, fetchImpl: aroFetch });
  assertEquals(res.status, 429);
  const msg = (await res.json()).error;
  assertStringIncludes(msg, "You've used this 3-hour ARO token allowance");
  assertStringIncludes(msg, 'It refreshes in');
  assert(res.headers.get('retry-after'));

  // Admin: tokens far over every cap, the plan's daily request count used up, Code not in the plan: still served.
  await use(db, 'admin-uid-1', 90_000_000, 10_000_000);
  await db.sql(`insert into aro_usage_daily (user_id, model_id, day, requests) values ('admin-uid-1', 'aro-1.5', (now() at time zone 'utc')::date, 100000)`);
  const ok = await routerRequest(post({ provider: 'aro', model: 'aro-code', messages: [{ role: 'user', content: 'fix this' }] }),
    { verify: () => Promise.resolve({ uid: 'admin-uid-1' }), env: ARO_ENV, db, fetchImpl: aroFetch });
  assertEquals(ok.status, 200);
  let text = '';
  for await (const p of readSseData(ok.body!)) if (p !== '[DONE]') text += JSON.parse(p).delta ?? '';
  assertEquals(text, 'hi');
  const counted = await db.sql<any>(`select requests from aro_usage_daily where user_id = 'admin-uid-1' and model_id = 'aro-code'`);
  assertEquals(counted[0].requests, 1, 'admin requests are still counted for the stats');

  // The usage page shows the allowance (and "unlimited" for admins).
  const usage = await (await routerRequest(post({ action: 'usage' }), { verify: () => Promise.resolve({ uid: 'free-1' }), env: ARO_ENV, db })).json();
  assertEquals([usage.is_admin, usage.allowance.window.total_limit, usage.allowance.allowed], [false, 2000000, false]);
  const adminUsage = await (await routerRequest(post({ action: 'usage' }), { verify: () => Promise.resolve({ uid: 'admin-uid-1' }), env: ARO_ENV, db })).json();
  assertEquals([adminUsage.is_admin, adminUsage.allowance], [true, null]);
} });

Deno.test({ name: 'ARO Code: at most 2 tasks at once on Free; slots free up when tasks end or expire', ...opts, fn: async () => {
  const db = await testDb();
  const take = () => db.rpc<any>('aro_agent_lease_acquire', { p_user: 'u2', p_max: 2, p_seconds: 600 });
  const a = await take();
  const b = await take();
  const c = await take();
  assertEquals([a.ok, b.ok, c.ok, c.active, c.max], [true, true, false, 2, 2]);
  await db.rpc('aro_agent_lease_release', { p_lease: a.lease });
  assertEquals((await take()).ok, true);
  await db.sql(`update aro_agent_leases set expires_at = now() - interval '1 second' where user_id = 'u2'`);
  assertEquals((await take()).active, 1, 'expired slots (tasks that were cut off) are cleared');
} });
