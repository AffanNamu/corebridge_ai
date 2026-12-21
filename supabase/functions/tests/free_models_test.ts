// Free models on every one-key provider, not only OpenRouter: Felo marks them with ":free", Vercel and Requesty with
// a zero price (shapes copied from their live /models answers on 2026-12-21). They are listed besides the best paid
// models and named as free, routers get an output cap, and "no credit" becomes a plain sentence that points to them.
// Fake providers with the published shapes; no real calls.

import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { handleRequest as keys } from '../aro-keys/handler.ts';
import { streamChat } from '../_shared/llm/chat_stream.ts';
import { completeText } from '../_shared/llm/complete.ts';
import { isFreeListing, isFreeModelId } from '../_shared/llm/free_listing.ts';
import { listModelsWithFree } from '../_shared/llm/list_models.ts';
import { hubMaxTokens, hubProblem } from '../_shared/llm/openrouter.ts';
import { resolveEndpoints } from '../_shared/llm/providers.ts';
import { chatWithTools } from '../_shared/llm/tool_chat.ts';
import { testDb } from './pg.ts';

const KEY = 'felo-key-0123456789abcdefFREE';
const SECRET = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));
const env = (name: string) => ({ ARO_SECRETS_KEY: SECRET } as Record<string, string>)[name];
const opts = { sanitizeResources: false, sanitizeOps: false };

/** Felo's list: {object: "list", data: [...]}, with model_kind; its free models end in ":free" (openapi.felo.ai/pricing). */
const FELO = {
  object: 'list',
  data: [
    { id: 'claude-sonnet-5', object: 'model', created: 300, owned_by: 'anthropic', model_kind: 'chat' },
    { id: 'gpt-6-mini', object: 'model', created: 290, owned_by: 'openai', model_kind: 'chat' },
    { id: 'glm-5.3-flash', object: 'model', created: 280, owned_by: 'zai', model_kind: 'chat' },
    { id: 'raven-1:free', object: 'model', created: 200, owned_by: 'felo', model_kind: 'chat' },
    { id: 'toolcall-fast:free', object: 'model', created: 210, owned_by: 'felo', model_kind: 'chat' },
    // A free decision model is not a chat model, so it is not offered.
    { id: 'nemotron-3.5-decision-8b:free', object: 'model', created: 220, owned_by: 'nvidia', model_kind: 'decisions' },
    { id: 'flux-3', object: 'model', created: 230, owned_by: 'bfl', model_kind: 'image_generation' },
  ],
};

function felo(opt: { chat?: (body: any) => Response } = {}) {
  const sent: { url: string; body?: any }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    sent.push({ url, body });
    if (new Headers(init?.headers).get('authorization') !== `Bearer ${KEY}`) {
      return Response.json({ status: 401, code: 'UNAUTHORIZED', message: 'Invalid API Key' }, { status: 401 });
    }
    if (url === 'https://openapi.felo.ai/api/v1/models') return Response.json(FELO);
    if (url === 'https://openapi.felo.ai/api/v1/chat/completions') {
      if (opt.chat) return opt.chat(body);
      if (body.stream) {
        return new Response('data: {"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
      }
      return Response.json({ choices: [{ message: { content: 'hi' } }] });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, sent };
}

/** Felo's documented "balance does not cover the call" answer (openapi.felo.ai/docs/faq/billing-and-credits). */
const FELO_NO_CREDIT = JSON.stringify({ status: 402, code: 'INSUFFICIENT_CREDITS', message: 'Insufficient credits', request_id: 'r1' });

Deno.test('free listings: each provider\'s own mark (live shapes), and nothing counts as free without one', () => {
  // Felo and OpenRouter: the id.
  assert(isFreeListing({ id: 'raven-1:free', model_kind: 'chat' }));
  assert(isFreeModelId('toolcall-fast:free'));
  // Vercel AI Gateway: pricing strings; some ids also end in "-free".
  assert(isFreeListing({ id: 'recursive/flint-v1.1', type: 'language', pricing: { input: '0', output: '0' } }));
  assert(!isFreeListing({ id: 'alibaba/qwen-3-14b', type: 'language', pricing: { input: '0.00000012', output: '0.00000024' } }));
  assert(isFreeModelId('nvidia/nemotron-3.5-lightning-free'));
  // Requesty: flat prices.
  assert(isFreeListing({ id: 'google/gemma-4-31b-it', api: 'chat', input_price: 0, output_price: 0 }));
  assert(!isFreeListing({ id: 'vertex/gemini-helium', api: 'chat', input_price: 1.5e-6, output_price: 7.5e-6 }));
  // Novita, DeepInfra, Hugging Face.
  assert(isFreeListing({ id: 'n', input_token_price_per_m: 0, output_token_price_per_m: 0 }));
  assert(!isFreeListing({ id: 'n', input_token_price_per_m: 3000, output_token_price_per_m: 12000 }));
  assert(isFreeListing({ id: 'd', metadata: { pricing: { input_tokens: 0, output_tokens: 0 } } }));
  assert(!isFreeListing({ id: 'd', metadata: { pricing: { input_tokens: 0.075, output_tokens: 0.3 } } }));
  assert(isFreeListing({ id: 'h', providers: [{ provider: 'a', is_free: true }] }));
  assert(!isFreeListing({ id: 'h', providers: [{ provider: 'a', is_free: true }, { provider: 'b', is_free: false }] }));
  // No price is not a zero price; "freedom" is not "free".
  assert(!isFreeListing({ id: 'groq/llama-5' }));
  assert(!isFreeListing({ id: 'x/freedom-7b' }));
  assert(!isFreeListing({ id: 'x', pricing: { input: '', output: '' } }));
});

Deno.test('Felo: its free chat models are listed after the best paid ones and named as free', async () => {
  const { fetchImpl } = felo();
  const listed = await listModelsWithFree('felo', KEY, 'chat', fetchImpl);
  assertEquals(listed.models, ['claude-sonnet-5', 'gpt-6-mini', 'glm-5.3-flash', 'toolcall-fast:free', 'raven-1:free']);
  assertEquals(listed.free, ['toolcall-fast:free', 'raven-1:free']);
});

Deno.test('a provider without free models lists as before, with no free names', async () => {
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === 'https://api.groq.com/openai/v1/models') return Response.json({ data: [{ id: 'llama-5-70b', created: 1 }, { id: 'qwen-4-32b', created: 2 }] });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  assertEquals(await listModelsWithFree('groq', 'gsk_0123456789abcdef', 'chat', fetchImpl), { models: ['qwen-4-32b', 'llama-5-70b'], free: [] });
});

Deno.test({ name: 'saving a Felo key keeps its free models and names them in the profile', ...opts, fn: async () => {
  const db = await testDb();
  const { fetchImpl } = felo();
  const req = new Request('http://localhost/aro-keys', {
    method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ action: 'provider_save', provider: 'felo', key: KEY }),
  });
  const saved = await (await keys(req, { verify: () => Promise.resolve({ uid: 'u1' }), db, env, fetchImpl })).json();
  assertEquals(saved.key.profile.models.slice(-2), ['toolcall-fast:free', 'raven-1:free']);
  assertEquals(saved.key.profile.free, ['toolcall-fast:free', 'raven-1:free']);
}});

Deno.test('routers get an output cap when none is set; other providers keep their own default', async () => {
  assertEquals(['openrouter', 'felo', 'requesty', 'vercel', 'groq', 'deepseek', 'aro'].map((p) => hubMaxTokens(p, false)), [8192, 8192, 8192, 8192, null, null, null]);
  assertEquals(hubMaxTokens('felo', true), 16000);
  const { fetchImpl, sent } = felo();
  const [endpoint] = resolveEndpoints('felo', 'raven-1:free', KEY);
  for await (const _ of streamChat(endpoint!, [{ role: 'user', content: 'hi' }], { fetchImpl })) { /* drain */ }
  await chatWithTools(endpoint!, 'system', [{ role: 'user', text: 'hi' }], [], { fetchImpl });
  await completeText([endpoint!], 'system', 'hi', { fetchImpl, maxTokens: 300 });
  assertEquals(sent.filter((s) => s.body).map((s) => s.body.max_tokens), [8192, 8192, 300]);
});

Deno.test('Felo with no credit (402): a plain sentence that points to its free models, in chat, tools and short calls', async () => {
  const { fetchImpl } = felo({ chat: () => new Response(FELO_NO_CREDIT, { status: 402 }) });
  const [endpoint] = resolveEndpoints('felo', 'claude-sonnet-5', KEY);
  const expected = 'Your Felo API account doesn\'t have enough credit for "claude-sonnet-5".' +
    ' Choose a free model (marked Free) in Settings, AI Providers, Felo API, or add credit at Billing in the Felo API console.';
  const chat = await assertRejects(async () => {
    for await (const _ of streamChat(endpoint!, [{ role: 'user', content: 'hi' }], { fetchImpl })) { /* drain */ }
  }) as Error;
  assertEquals(chat.message, expected);
  const tools = await assertRejects(() => chatWithTools(endpoint!, 's', [{ role: 'user', text: 'hi' }], [], { fetchImpl })) as Error;
  assertEquals(tools.message, expected);
  const short = await assertRejects(() => completeText([endpoint!], 's', 'hi', { fetchImpl })) as Error;
  assertEquals(short.message, expected);
});

Deno.test('no credit from other providers, a free model\'s limit, and answers that are not about credit', () => {
  assertEquals(
    hubProblem('requesty', 402, '{"error":"payment required"}', 'gpt-6'),
    'Your Requesty account doesn\'t have enough credit for "gpt-6". Choose a free model (marked Free) in Settings, AI Providers, Requesty, or add credit to your Requesty account.',
  );
  assert(hubProblem('vercel', 403, '{"error":{"message":"Insufficient funds in your AI Gateway balance"}}', 'x')!.startsWith('Your Vercel AI Gateway account doesn\'t have enough credit'));
  assert(hubProblem('felo', 429, 'slow down', 'raven-1:free')!.startsWith('Felo API\'s free models allow only a limited number of messages'));
  assertEquals(hubProblem('felo', 429, 'slow down', 'claude-sonnet-5'), null);
  assertEquals(hubProblem('felo', 403, 'forbidden', 'x'), null);
  assertEquals(hubProblem('felo', 500, 'oops', 'x'), null);
  // Not a one-key provider: its own error text stays.
  assertEquals(hubProblem('claude', 402, 'no credit', 'x'), null);
});
