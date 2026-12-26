// The watch over ARO's own model server (docs/RELIABILITY_AND_SECURITY.md, "When ARO's own model server fails"): a refused key, an empty
// account or a silent server reaches the owner before the users, once, and goes away by itself when it is solved.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../ai-router/handler.ts';
import { KEY_REFUSED } from '../_shared/llm/chat_stream.ts';
import { modelTrouble, watchIsDue, watchModel } from '../_shared/model_watch.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const WEBHOOK = 'https://hooks.example/alert', HOUR = 3_600_000;
const SECRETS: Record<string, string> = { ARO_ALERT_WEBHOOK_URL: WEBHOOK, ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/abc123/openai/v1', ARO_MODEL_API_KEY: 'secret-key' };
const env = (more: Record<string, string> = {}) => (n: string) => ({ ...SECRETS, ...more })[n];
const now = async () => {};

function runpod(health: number[], balance = 25) {
  const told: string[] = [], asked: string[] = [];
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === WEBHOOK) return told.push(JSON.parse(String(init?.body)).text), Promise.resolve(new Response('ok'));
    asked.push(url);
    if (url.endsWith('/v2/billing/balance')) return Promise.resolve(Response.json({ balanceAmount: balance, billingMode: 'PREPAID' }));
    const status = health.length > 1 ? health.shift()! : health[0];
    return status ? Promise.resolve(new Response('{}', { status })) : Promise.reject(new Error('no route'));
  }) as typeof fetch;
  return { fetchImpl, told, asked };
}

Deno.test({ name: 'a refused key: the owner is told once, with what to do; solved, it goes away; back again, it is told again', ...pg, fn: async () => {
  const db = await testDb(), t0 = Date.now(), bad = runpod([401]);
  const text = await watchModel(db, env(), bad.fetchImpl, t0, now);
  assertStringIncludes(text!, "RunPod does not accept ARO's key (401)");
  assertStringIncludes(text!, 'ARO_MODEL_API_KEY');
  assertStringIncludes(text!, 'No backup model is set up');
  assertEquals([bad.told, bad.asked], [[`ARO: ${text}`], ['https://api.runpod.ai/v2/abc123/health']]);
  assertFalse(bad.told[0].includes('secret-key'));
  assertEquals(await modelTrouble(db), text);
  await watchModel(db, env(), bad.fetchImpl, t0 + HOUR, now);
  assertEquals(bad.told.length, 1);
  await watchModel(db, env(), bad.fetchImpl, t0 + 12 * HOUR, now);
  assertEquals(bad.told.length, 2);

  const good = runpod([200]);
  assertEquals([await watchModel(db, env(), good.fetchImpl, t0, now), await modelTrouble(db), good.told], [null, null, []]);
  await watchModel(db, env(), bad.fetchImpl, t0 + 13 * HOUR, now);
  assertEquals(bad.told.length, 3);
} });

Deno.test({ name: 'money: told while it is low, and again when it is gone', ...pg, fn: async () => {
  const db = await testDb(), low = runpod([200], 1.5), gone = runpod([200], -0.1);
  const text = await watchModel(db, env(), low.fetchImpl, Date.now(), now);
  assertStringIncludes(text!, 'The RunPod balance is low: $1.50. ARO still answers.');
  assertStringIncludes((await watchModel(db, env({ ARO_OPENROUTER_API_KEY: 'k' }), gone.fetchImpl, Date.now(), now))!, "can't start. The backup model answers meanwhile.");
  assertEquals([low.told.length, gone.told.length], [1, 1]);
  assertEquals(await watchModel(db, env({ ARO_BALANCE_WARN_USD: '1' }), low.fetchImpl, Date.now(), now), null);
} });

Deno.test({ name: 'one missed answer is not a fault, two are; a busy server is not broken', ...pg, fn: async () => {
  const db = await testDb();
  assertEquals(await watchModel(db, env(), runpod([0, 200]).fetchImpl, Date.now(), now), null);
  assertEquals(await watchModel(db, env(), runpod([429]).fetchImpl, Date.now(), now), null);
  assertStringIncludes((await watchModel(db, env(), runpod([502]).fetchImpl, Date.now(), now))!, 'RunPod does not answer (502)');
  assertStringIncludes((await watchModel(db, env(), runpod([404]).fetchImpl, Date.now(), now))!, 'was not found');
  // Nothing to watch: ARO's models are somewhere else, or nowhere.
  const none = runpod([401]);
  assertEquals([await watchModel(db, env({ ARO_MODEL_BASE_URL: 'https://models.example/v1' }), none.fetchImpl), await watchModel(db, () => undefined, none.fetchImpl), none.asked], [null, null, []]);
} });

Deno.test('the watch looks every ten minutes', () => {
  const at = (m: number) => watchIsDue(Date.UTC(2026, 11, 26, 9, m, 30));
  assert(at(0) && at(10) && at(50));
  assertFalse(at(1) || at(59));
});

Deno.test({ name: 'in the chat: a user reads plain words, the admin reads what to do, and is warned before the next chat fails', ...pg, fn: async () => {
  const db = await testDb();
  const chat = async (uid: string, model: number) => {
    const fetchImpl = ((input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/chat/completions') && model === 200) {
        return Promise.resolve(new Response('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }));
      }
      return Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401 }));
    }) as typeof fetch;
    const res = await handleRequest(
      new Request('http://localhost/fn', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify({ provider: 'aro', model: 'aro-1.5', messages: [{ role: 'user', content: `Good morning from ${uid}` }] }) }),
      { verify: () => Promise.resolve({ uid }), db, env: (n: string) => (n === 'ADMIN_UIDS' ? 'boss' : n === 'ARO_ALERT_WEBHOOK_URL' ? undefined : SECRETS[n]), fetchImpl },
    );
    const text = await res.text();
    const frames = text.split('\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)));
    return { error: frames.find((f) => f.error)?.error as string | undefined, notice: frames.find((f) => f.meta)?.meta.notice as string | undefined };
  };
  assertEquals((await chat('user-1', 401)).error, KEY_REFUSED);
  assertStringIncludes((await chat('boss', 401)).error!, 'save it in Supabase as the secret ARO_MODEL_API_KEY');
  assertStringIncludes((await chat('boss', 200)).notice!, "RunPod does not accept ARO's key");
  assertEquals((await chat('user-2', 200)).notice, undefined);
} });
