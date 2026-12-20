// Your own AI provider keys on the server (platform stage 3): aro-keys provider_* actions, sealing, and the
// functions using the saved key when a request carries none.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as keys } from '../aro-keys/handler.ts';
import { handleRequest as router } from '../ai-router/handler.ts';
import { keyForRequest, keyHint, keyTextProblem, savedProviderKey } from '../_shared/provider_keys.ts';
import { testDb } from './pg.ts';

const opts = { sanitizeResources: false, sanitizeOps: false };
const SECRET = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));
const env = (values: Record<string, string> = {}) => (name: string) => ({ ARO_SECRETS_KEY: SECRET, ...values } as Record<string, string>)[name];
const as = (uid: string) => () => Promise.resolve({ uid });
const call = (body: unknown) =>
  new Request('http://localhost/aro-keys', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify(body) });

const KEY = 'sk-test-0123456789abcdefWXYZ';

/** A provider that accepts KEY and lists two models; records what it was sent. */
function provider() {
  const seen: { url: string; auth: string | null }[] = [];
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    const auth = headers.get('authorization') ?? headers.get('x-api-key');
    seen.push({ url, auth });
    if (auth !== `Bearer ${KEY}` && auth !== KEY) return Promise.resolve(new Response('{"error":"bad key"}', { status: 401 }));
    if (url.endsWith('/models')) return Promise.resolve(Response.json({ data: [{ id: 'gpt-4o' }, { id: 'gpt-4o-mini' }] }));
    const body = 'data: {"choices":[{"delta":{"content":"hi there"}}]}\n\ndata: [DONE]\n\n';
    return Promise.resolve(new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
  }) as typeof fetch;
  return { fetchImpl, seen };
}

Deno.test('key text checks and hint', () => {
  assertEquals(keyTextProblem(''), 'Paste a key.');
  assertStringIncludes(keyTextProblem('short')!, 'too short');
  assertStringIncludes(keyTextProblem('sk-abc def-0123456789')!, 'no spaces');
  assertEquals(keyTextProblem(KEY), null);
  assertEquals(keyHint(KEY), 'WXYZ');
});

Deno.test({ name: 'provider key: checked, sealed, listed without the key, used, removed', ...opts, fn: async () => {
  const db = await testDb();
  const { fetchImpl, seen } = provider();
  const deps = { verify: as('u1'), db, env: env(), fetchImpl };

  // A key the provider refuses is not saved.
  const refused = await keys(call({ action: 'provider_save', provider: 'openai', key: 'sk-wrong-0123456789abcd' }), deps);
  assertEquals(refused.status, 400);
  assertStringIncludes((await refused.json()).error, "didn't accept this key");
  assertEquals(await db.sql('select * from aro_provider_keys'), []);

  const saved = await (await keys(call({ action: 'provider_save', provider: 'openai', key: KEY }), deps)).json();
  assertEquals(saved.key.provider, 'openai');
  assertEquals(saved.key.hint, 'WXYZ');
  assertEquals(saved.key.profile.models, ['gpt-4o', 'gpt-4o-mini']);
  assertEquals(saved.key.sealed_key, undefined);

  // Stored sealed, never in plain text.
  const rows = await db.sql<{ sealed_key: string }>('select sealed_key from aro_provider_keys');
  assertEquals(rows.length, 1);
  assert(rows[0]!.sealed_key.startsWith('v1.'));
  assert(!JSON.stringify(rows).includes(KEY.slice(8)), 'the key is never stored in plain text');

  const listed = await (await keys(call({ action: 'provider_list' }), deps)).json();
  assertEquals(listed.keys.map((k: any) => [k.provider, k.hint]), [['openai', 'WXYZ']]);
  assert(!JSON.stringify(listed).includes(KEY.slice(8)), 'never returned');

  // Bound to the user: another user has no key, and a copied row doesn't open for them.
  assertEquals(await savedProviderKey(db, 'u2', 'openai', env()), null);
  await db.sql(`insert into aro_provider_keys (user_id, provider, sealed_key, key_hint) select 'u2', provider, sealed_key, key_hint from aro_provider_keys`);
  assertEquals(await savedProviderKey(db, 'u2', 'openai', env()), null, 'sealed for u1 only');
  assertEquals(await savedProviderKey(db, 'u1', 'openai', env()), KEY);
  assertEquals(await savedProviderKey(db, 'u1', 'openai', env({ ARO_SECRETS_KEY: btoa('x'.repeat(32)) })), null, 'wrong server key');

  // A key sent with the request (older apps) still wins; none sent uses the saved one; ARO needs none.
  assertEquals(await keyForRequest(db, 'u1', 'openai', 'sk-sent', env()), 'sk-sent');
  assertEquals(await keyForRequest(db, 'u1', 'openai', '', env()), KEY);
  assertEquals(await keyForRequest(db, 'u1', 'aro', '', env()), undefined);
  assertEquals(await keyForRequest(db, 'u1', 'claude', undefined, env()), undefined);

  // Chat with no key in the request reaches the provider with the saved key; listing models too.
  seen.length = 0;
  const chat = await router(new Request('http://localhost/ai-router', {
    method: 'POST', headers: { Authorization: 'Bearer t' },
    body: JSON.stringify({ provider: 'openai', model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] }),
  }), { verify: as('u1'), db, env: env(), fetchImpl });
  assertEquals(chat.status, 200);
  assertStringIncludes(await chat.text(), 'hi there');
  assert(seen.some((s) => s.url.includes('api.openai.com') && s.auth === `Bearer ${KEY}`), JSON.stringify(seen.map((s) => s.url)));
  const models = await (await router(new Request('http://localhost/ai-router', {
    method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ action: 'listModels', provider: 'openai' }),
  }), { verify: as('u1'), db, env: env(), fetchImpl })).json();
  assertEquals(models.models[0], 'gpt-4o');
  const used = await (await keys(call({ action: 'provider_list' }), deps)).json();
  assert(used.keys[0].last_used_at, 'use is recorded');

  // Removing it: the next chat asks for a key again.
  assertEquals((await (await keys(call({ action: 'provider_remove', provider: 'openai' }), deps)).json()).removed, true);
  const after = await router(new Request('http://localhost/ai-router', {
    method: 'POST', headers: { Authorization: 'Bearer t' },
    body: JSON.stringify({ provider: 'openai', model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] }),
  }), { verify: as('u1'), db, env: env(), fetchImpl });
  assertEquals(after.status, 400);
  assertStringIncludes((await after.json()).error, 'Settings → AI Providers');
}});

Deno.test({ name: 'provider key: one-time move from Firestore saves without a check; bad input refused', ...opts, fn: async () => {
  const db = await testDb();
  let calls = 0;
  const fetchImpl = (() => { calls++; return Promise.resolve(new Response('', { status: 500 })); }) as typeof fetch;
  const deps = { verify: as('u1'), db, env: env(), fetchImpl };
  const moved = await (await keys(call({
    action: 'provider_move', keys: { claude: 'sk-ant-0123456789abcdefgh', gemini: 'short', qwen: '', aro: 'x', github: 'ghp_0123456789abcdefgh' },
  }), deps)).json();
  assertEquals(moved, { moved: ['claude'], failed: ['gemini'] });
  assertEquals(calls, 0, 'no provider calls for the move');
  assertEquals((await db.sql<{ provider: string }>('select provider from aro_provider_keys')).map((r) => r.provider), ['claude']);
  const profile = (await db.sql<{ profile: any }>('select profile from aro_provider_keys'))[0]!.profile;
  assertEquals(profile.checked, false);

  assertEquals((await keys(call({ action: 'provider_save', provider: 'aro', key: KEY }), deps)).status, 400);
  assertEquals((await keys(call({ action: 'provider_remove', provider: 'nope' }), deps)).status, 400);
  // A provider that can't be reached is not the user's fault.
  const down = await keys(call({ action: 'provider_save', provider: 'openai', key: KEY }), deps);
  assertEquals(down.status, 502);
  assertStringIncludes((await down.json()).error, "Couldn't reach OpenAI");
  // Without the server key nothing is saved.
  const off = await keys(call({ action: 'provider_save', provider: 'openai', key: KEY }), { ...deps, env: () => undefined });
  assertEquals(off.status, 503);

  // Deleting an account deletes its provider keys.
  assert((await db.sql<{ t: string[] }>('select aro_account_tables() as t'))[0]!.t.includes('aro_provider_keys'));
}});
