// Usage page (ai-router action "usage") and chat modes (body.mode).

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../ai-router/handler.ts';
import { parseChatMode } from '../_shared/chat_modes.ts';
import { readSseData } from '../_shared/http.ts';
import { testDb } from './pg.ts';

const verify = () => Promise.resolve({ uid: 'u1' });
const post = (body: unknown) =>
  new Request('http://localhost/ai-router', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify(body) });
const pgOpts = { sanitizeResources: false, sanitizeOps: false };

Deno.test({ name: 'usage: today, this month, day by day, by model and area; only the user\'s own', ...pgOpts, fn: async () => {
  const db = await testDb();
  await db.pg.exec(`
    insert into aro_usage_daily (user_id, model_id, day, requests, credits_spent) values
      ('u1', 'aro-1.5', (now() at time zone 'utc')::date, 4, 0),
      ('u1', 'aro-code', (now() at time zone 'utc')::date, 2, 6),
      ('u1', 'aro-1.5', (now() at time zone 'utc')::date - 40, 9, 0),
      ('u2', 'aro-1.5', (now() at time zone 'utc')::date, 50, 50);
    insert into aro_usage_events (trace_id, user_id, surface, provider, model, served_by, input_tokens, output_tokens, cost_usd) values
      (gen_random_uuid(), 'u1', 'chat', 'aro', 'm', 's', 100, 50, 0.01),
      (gen_random_uuid(), 'u1', 'chat', 'aro', 'm', 's', 10, 5, 0.01),
      ('00000000-0000-0000-0000-000000000001', 'u1', 'agent', 'aro', 'm', 's', 1000, 200, 0.2),
      ('00000000-0000-0000-0000-000000000001', 'u1', 'agent', 'aro', 'm', 's', 500, 100, 0.1),
      (gen_random_uuid(), 'u2', 'chat', 'aro', 'm', 's', 99999, 1, 9);
    insert into aro_credit_ledger (user_id, delta, reason, model_id) values ('u1', 20, 'purchase', null), ('u1', -6, 'usage', 'aro-code'), ('u2', 5, 'gift', null);
    insert into aro_credit_balances (user_id, balance) values ('u1', 14);
  `);
  const res = await handleRequest(post({ action: 'usage' }), { verify, db });
  assertEquals(res.status, 200);
  const { usage } = await res.json();
  assertEquals(usage.credits, 14);
  assertEquals(usage.totals.today, { requests: 6, credits: 6, tokens: 1965, areas: { chat: 2, agent: 1, job: 0 } });
  assert(usage.totals.month.requests >= 6 && usage.totals.month.requests < 15, 'the 40-day-old row is not this month');
  assertEquals(usage.daily.length, 30);
  assertEquals(usage.daily.at(-1).requests, 6);
  assertEquals(usage.daily.at(-1).tokens, 1965);
  assertEquals(usage.by_model.map((m: any) => [m.model_id, m.requests, m.credits]), [['aro-1.5', 4, 0], ['aro-code', 2, 6]]);
  assertEquals(usage.ledger.map((l: any) => l.delta).sort(), [-6, 20]);
  assertEquals(usage.jobs, { completed: 0, credits: 0 });
  assert(!JSON.stringify(usage).includes('cost_usd'), "ARO's own costs are never shown");

  const week = (await (await handleRequest(post({ action: 'usage', days: 7 }), { verify, db })).json()).usage;
  assertEquals(week.daily.length, 7);
  assertEquals((await handleRequest(post({ action: 'usage' }), { verify, db: null })).status, 503);
} });

Deno.test('chat modes: instructions reach the model; "short" caps the answer length', async () => {
  assertEquals(parseChatMode('teach'), 'teach');
  assertEquals(parseChatMode('nonsense'), undefined);
  const bodies: any[] = [];
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response('data: {"choices":[{"delta":{"content":"Yes."}}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  const ask = async (mode?: string) => {
    const res = await handleRequest(post({ provider: 'openai', model: 'gpt-x', apiKey: 'sk-x', mode, messages: [{ role: 'user', content: 'Is water wet?' }] }), {
      verify, db: null, fetchImpl,
    });
    for await (const _ of readSseData(res.body!)) { /* drain */ }
    return bodies.at(-1);
  };
  const short = await ask('short');
  assertStringIncludes(JSON.stringify(short.messages), 'MODE: Short answers');
  assertEquals(short.max_tokens, 350);
  const teach = await ask('teach');
  assertStringIncludes(JSON.stringify(teach.messages), 'MODE: Teach me');
  assertEquals(teach.max_tokens, undefined);
  const brainstorm = await ask('brainstorm');
  assertStringIncludes(JSON.stringify(brainstorm.messages), 'MODE: Brainstorm');
  const plain = await ask();
  assert(!JSON.stringify(plain.messages).includes('MODE:'));
});
