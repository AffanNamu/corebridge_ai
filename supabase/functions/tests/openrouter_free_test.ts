// OpenRouter with no credit: its free models are listed (first, when the account has never bought credit),
// requests carry an output cap instead of OpenRouter's "the model's maximum", and the "no credit" and
// "free limit reached" answers become plain sentences. A fake OpenRouter with the published shapes; no real calls.

import { assert, assertEquals, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as keys } from '../aro-keys/handler.ts';
import { chatModelsFrom } from '../_shared/llm/catalog.ts';
import { streamChat } from '../_shared/llm/chat_stream.ts';
import { completeText } from '../_shared/llm/complete.ts';
import { listModels } from '../_shared/llm/list_models.ts';
import { isFreeListing, openRouterProblem } from '../_shared/llm/openrouter.ts';
import { resolveEndpoints } from '../_shared/llm/providers.ts';
import { chatWithTools } from '../_shared/llm/tool_chat.ts';
import { testDb } from './pg.ts';

const KEY = 'sk-or-v1-0123456789abcdefFREE';
const SECRET = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));
const env = (name: string) => ({ ARO_SECRETS_KEY: SECRET } as Record<string, string>)[name];
const opts = { sanitizeResources: false, sanitizeOps: false };

const text = { output_modalities: ['text'], input_modalities: ['text'] };
const sees = { output_modalities: ['text'], input_modalities: ['text', 'image'] };
const paid = { prompt: '0.000003', completion: '0.000015', request: '0' };
const free = { prompt: '0', completion: '0', request: '0' };

/** 45 paid models (more than the 40 kept) and free ones like those on openrouter.ai today. */
const MODELS = {
  data: [
    { id: 'openrouter/auto', created: 1, architecture: text, pricing: { prompt: '-1', completion: '-1' } },
    ...Array.from({ length: 45 }, (_, i) => ({ id: `anthropic/claude-model-${i}`, created: 100 + i, architecture: text, pricing: paid })),
    { id: 'nvidia/nemotron-3.5-super-vl:free', created: 300, architecture: sees, pricing: free },
    { id: 'meta/muse-ember-1.1:free', created: 310, architecture: sees, pricing: free },
    { id: 'recursive/flint-v1.1:free', created: 305, architecture: text, pricing: free },
    { id: 'prime-intellect/intellect-4:free', created: 320, architecture: text, pricing: free },
    // Free without the suffix still counts as free.
    { id: 'someone/zero-price-model', created: 290, architecture: text, pricing: free },
  ],
};

function openRouter(opt: { freeTier?: boolean; chat?: (body: any) => Response } = {}) {
  const sent: { url: string; body?: any }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    sent.push({ url, body });
    if (new Headers(init?.headers).get('authorization') !== `Bearer ${KEY}`) return new Response('{"error":"bad key"}', { status: 401 });
    if (url === 'https://openrouter.ai/api/v1/models/user') return Response.json(MODELS);
    if (url === 'https://openrouter.ai/api/v1/key') {
      if (opt.freeTier === undefined) return new Response('nope', { status: 500 });
      return Response.json({ data: { label: 'k', usage: 0, limit: null, is_free_tier: opt.freeTier } });
    }
    if (url === 'https://openrouter.ai/api/v1/chat/completions') {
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

const NO_CREDIT = JSON.stringify({
  error: {
    message: 'This request requires more credits, or fewer max_tokens. You requested up to 65536 tokens, but can only afford 1000.',
    code: 402,
  },
});

Deno.test('free listings: the :free suffix or a zero price; the listing says which models read pictures', () => {
  assert(isFreeListing({ id: 'x/y:free' }));
  assert(isFreeListing({ id: 'x/y', pricing: free }));
  assert(!isFreeListing({ id: 'x/y', pricing: paid }));
  assert(!isFreeListing({ id: 'openrouter/auto', pricing: { prompt: '-1', completion: '-1' } }));
  assert(!isFreeListing({ id: 'x/y' }));
  const listed = chatModelsFrom(MODELS);
  assertEquals(listed.find((m) => m.id === 'meta/muse-ember-1.1:free'), { id: 'meta/muse-ember-1.1:free', created: 310, free: true, image: true });
  assertEquals(listed.find((m) => m.id === 'recursive/flint-v1.1:free')!.image, false);
});

Deno.test('an account that never bought credit: free models first, so the first one works', async () => {
  const { fetchImpl } = openRouter({ freeTier: true });
  const models = await listModels('openrouter', KEY, 'chat', fetchImpl);
  // Known families first (the same order as the paid list), then the newest.
  assertEquals(models.slice(0, 5), [
    'meta/muse-ember-1.1:free', 'prime-intellect/intellect-4:free', 'recursive/flint-v1.1:free',
    'nvidia/nemotron-3.5-super-vl:free', 'someone/zero-price-model',
  ]);
  assertEquals(models[5], 'openrouter/auto');
  assertEquals(models.length, 5 + 40, 'all free models plus the 40 best paid ones');
  // Pictures: the listing's input modalities decide, so a free model without "vl" in its id counts too.
  assertEquals(await listModels('openrouter', KEY, 'vision', fetchImpl), ['meta/muse-ember-1.1:free', 'nvidia/nemotron-3.5-super-vl:free']);
});

Deno.test('an account with credit, or an unknown one: best paid models first, free ones still listed after', async () => {
  for (const freeTier of [false, undefined]) {
    const { fetchImpl } = openRouter({ freeTier });
    const models = await listModels('openrouter', KEY, 'chat', fetchImpl);
    assertEquals(models[0], 'openrouter/auto');
    assertEquals(models.slice(-5)[0], 'meta/muse-ember-1.1:free');
    assert(models.includes('someone/zero-price-model'));
  }
});

Deno.test({ name: 'saving a free account\'s key picks a free model; the free models survive the profile cut', ...opts, fn: async () => {
  const db = await testDb();
  const { fetchImpl } = openRouter({ freeTier: true });
  const req = new Request('http://localhost/aro-keys', {
    method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ action: 'provider_save', provider: 'openrouter', key: KEY }),
  });
  const saved = await (await keys(req, { verify: () => Promise.resolve({ uid: 'u1' }), db, env, fetchImpl })).json();
  assertEquals(saved.key.profile.models[0], 'meta/muse-ember-1.1:free');
  assertEquals(saved.key.profile.models.length, 45);
  assertEquals(saved.key.profile.visionModels, ['meta/muse-ember-1.1:free', 'nvidia/nemotron-3.5-super-vl:free']);
}});

Deno.test('requests carry an output cap, so OpenRouter does not reserve the model\'s whole maximum', async () => {
  const { fetchImpl, sent } = openRouter();
  const [endpoint] = resolveEndpoints('openrouter', 'meta/muse-ember-1.1:free', KEY);
  for await (const _ of streamChat(endpoint!, [{ role: 'user', content: 'hi' }], { fetchImpl })) { /* drain */ }
  for await (const _ of streamChat(endpoint!, [{ role: 'user', content: 'hi' }], { fetchImpl, thinking: true })) { /* drain */ }
  for await (const _ of streamChat(endpoint!, [{ role: 'user', content: 'hi' }], { fetchImpl, maxTokens: 500 })) { /* drain */ }
  await chatWithTools(endpoint!, 'system', [{ role: 'user', text: 'hi' }], [], { fetchImpl });
  await completeText([endpoint!], 'system', 'hi', { fetchImpl });
  assertEquals(sent.map((s) => s.body.max_tokens), [8192, 16000, 500, 8192, 8192]);
});

Deno.test('no credit (402): a plain sentence that points to the free models, in chat, tools and short calls', async () => {
  const { fetchImpl } = openRouter({ chat: () => new Response(NO_CREDIT, { status: 402 }) });
  const [endpoint] = resolveEndpoints('openrouter', 'anthropic/claude-model-3', KEY);
  const chat = await assertRejects(async () => {
    for await (const _ of streamChat(endpoint!, [{ role: 'user', content: 'hi' }], { fetchImpl })) { /* drain */ }
  }) as Error;
  assertEquals(
    chat.message,
    'Your OpenRouter account doesn\'t have enough credit for "anthropic/claude-model-3" (it can pay for about 1000 tokens).' +
      ' Choose a free model (marked Free) in Settings, AI Providers, OpenRouter,' +
      ' or add credit at openrouter.ai/settings/credits.',
  );
  const tools = await assertRejects(() => chatWithTools(endpoint!, 's', [{ role: 'user', text: 'hi' }], [], { fetchImpl })) as Error;
  assertEquals(tools.message, chat.message);
  const short = await assertRejects(() => completeText([endpoint!], 's', 'hi', { fetchImpl })) as Error;
  assertEquals(short.message, chat.message);
});

Deno.test('a free model\'s limit (429): says so and what to do; other errors keep their text', () => {
  const limited = openRouterProblem(429, '{"error":{"message":"Rate limit exceeded: free-models-per-day"}}', 'meta/muse-ember-1.1:free')!;
  assertStringIncludes(limited, 'free models allow only a limited number of messages');
  assertStringIncludes(limited, 'free-models-per-day');
  assertEquals(openRouterProblem(429, 'busy', 'anthropic/claude-model-3'), null);
  assertEquals(openRouterProblem(500, 'oops', 'x'), null);
  assertEquals(openRouterProblem(402, '{}', undefined), "Your OpenRouter account doesn't have enough credit for this model. Choose a free model (marked Free) in Settings, AI Providers, OpenRouter, or add credit at openrouter.ai/settings/credits.");
});
