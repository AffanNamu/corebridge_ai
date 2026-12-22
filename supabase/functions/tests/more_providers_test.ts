// More AI providers: the many-model catalogue (OpenRouter, Amazon Bedrock, Hugging Face, Groq, …) with the user's own
// key, and ARO's own OpenRouter account serving ARO's models. Every provider here is a fake server with the
// provider's published URL and answer shape; nothing calls the real services.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as keys } from '../aro-keys/handler.ts';
import { handleRequest as router } from '../ai-router/handler.ts';
import { ARO_CLOUD_DEFAULTS, aroCloud, aroEndpoints, aroOpenRouter, ARO_OPENROUTER_DEFAULT_MODEL, aroProviderOrder } from '../_shared/aro.ts';
import { logUsage } from '../_shared/cost.ts';
import { bedrockCredential, chatModelsFrom, HUB_PROVIDERS, hubCatalogue, isBedrockRegion, rankHub } from '../_shared/llm/catalog.ts';
import { streamChat } from '../_shared/llm/chat_stream.ts';
import { listModels } from '../_shared/llm/list_models.ts';
import { resolveEndpoints } from '../_shared/llm/providers.ts';
import { seesImages } from '../_shared/llm/tool_chat.ts';
import { HUB_PROVIDER_IDS, isProviderId } from '../_shared/llm/types.ts';
import { KEY_PROVIDERS, keyForRequest } from '../_shared/provider_keys.ts';
import { testDb } from './pg.ts';

const opts = { sanitizeResources: false, sanitizeOps: false };
const SECRET = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));
const env = (values: Record<string, string> = {}) => (name: string) => ({ ARO_SECRETS_KEY: SECRET, ...values } as Record<string, string>)[name];
const as = (uid: string) => () => Promise.resolve({ uid });
const call = (body: unknown) =>
  new Request('http://localhost/aro-keys', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify(body) });
const chat = (body: unknown) =>
  new Request('http://localhost/ai-router', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify(body) });

const KEY = 'sk-or-v1-0123456789abcdefWXYZ';
const BEDROCK_KEY = 'ABSKQmVkcm9ja0FQSUtleS0xMjM0NTY3ODkw';

/** OpenRouter's /models record shape (openrouter.ai/docs/api/reference/list-available-models). */
const OR_MODELS = {
  data: [
    { id: 'openrouter/auto', created: 1, architecture: { output_modalities: ['text'] } },
    { id: 'meta-llama/llama-4-maverick', created: 50, architecture: { output_modalities: ['text'] } },
    { id: 'anthropic/claude-sonnet-5.5', created: 90, architecture: { output_modalities: ['text'] } },
    { id: 'anthropic/claude-opus-5.5', created: 95, architecture: { output_modalities: ['text'] } },
    { id: 'anthropic/claude-opus-5.5:batch', created: 95, architecture: { output_modalities: ['text'] } },
    { id: 'google/gemini-nano-banana-3', created: 99, architecture: { output_modalities: ['image', 'text'] } },
    { id: 'openai/text-embedding-4', created: 99, architecture: { output_modalities: ['embeddings'] } },
    { id: 'qwen/qwen3.8-flash', created: 80, architecture: { output_modalities: ['text'] } },
  ],
};

interface Seen {
  url: string;
  auth: string | null;
  title: string | null;
  body?: any;
}

/** One fake for every provider: answers only the right key at the published URLs. */
function providers(right = KEY) {
  const seen: Seen[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    const auth = headers.get('authorization');
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    seen.push({ url, auth, title: headers.get('x-openrouter-title'), body });
    const ok = auth === `Bearer ${right}`;
    // xAI says 400 to a wrong key (checked against the live API, 2026-12-20).
    // Requesty and Novita say 403 (checked against the live APIs, 2026-12-20).
    const refused = url.startsWith('https://api.x.ai/') ? 400 : /^https:\/\/(router\.requesty\.ai|api\.novita\.ai)\//.test(url) ? 403 : 401;
    if (!ok) return new Response('{"error":"Incorrect API key"}', { status: refused });
    if (url === 'https://openrouter.ai/api/v1/models/user') return Response.json(OR_MODELS);
    if (url === 'https://huggingface.co/api/whoami-v2') return Response.json({ name: 'someone' });
    if (url === 'https://openapi.felo.ai/api/v1/models') {
      return Response.json({ data: [
        { id: 'claude-opus-5-5', model_kind: 'chat' }, { id: 'deepseek-v4.1-flash', model_kind: 'chat' },
        { id: 'wan-3.0', model_kind: 'video_generation' }, { id: 'gemini-decision-2', model_kind: 'decisions' },
        { id: 'kokoro-82m', model_kind: 'audio_speech' }, { id: 'claude-fable-5.2:batch', model_kind: 'chat' },
      ] });
    }
    // Relace's record shape (docs.relace.ai, List Models).
    if (url === 'https://models.relace.ai/v1/models') {
      const text = [{ type: 'text', max_length: { value: 1048576, unit: 'token' } }];
      return Response.json({ object: 'list', data: [
        { id: 'z-ai/glm-5.3', object: 'model', created: 1789006000, input_modalities: [{ type: 'text' }], output_modalities: text },
        { id: 'deepseek-ai/DeepSeek-V4.1-Flash', object: 'model', created: 1789006620, input_modalities: [{ type: 'text' }], output_modalities: text },
        { id: 'moonshotai/kimi-k3.1-pro', object: 'model', created: 1789006500, input_modalities: [{ type: 'text' }, { type: 'image' }], output_modalities: text },
      ] });
    }
    if (url === 'https://api.novita.ai/v3/user') return Response.json({ user_id: 'someone' });
    if (url === 'https://router.huggingface.co/v1/models') return Response.json({ data: [{ id: 'deepseek-ai/DeepSeek-V4.1-Flash' }, { id: 'Qwen/Qwen4-35B-A3B' }] });
    if (url === 'https://api.together.xyz/v1/models') {
      return Response.json([{ id: 'meta-llama/Llama-4-Scout', type: 'chat' }, { id: 'BAAI/bge-large', type: 'embedding' }, { id: 'black-forest-labs/FLUX.2', type: 'image' }]);
    }
    if (url === 'https://api.mistral.ai/v1/models') {
      return Response.json({ data: [{ id: 'mistral-large-4-0', capabilities: { completion_chat: true } }, { id: 'mistral-embed', capabilities: { completion_chat: false } }] });
    }
    if (/^https:\/\/bedrock-mantle\.[a-z0-9-]+\.api\.aws\/v1\/models$/.test(url)) return Response.json({ data: [{ id: 'openai.gpt-oss-120b' }, { id: 'openai.gpt-oss-20b' }] });
    if (url.endsWith('/models')) return Response.json({ data: [{ id: 'some-model-large' }, { id: 'whisper-large-v3' }] });
    if (url.endsWith('/chat/completions')) {
      const sse = 'data: {"choices":[{"delta":{"content":"hello from the hub"}}]}\n\n' +
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":5,"cost":0.0021}}\n\ndata: [DONE]\n\n';
      return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, seen };
}

Deno.test('catalogue: every provider is a known id, has a key page and an https base URL', () => {
  assertEquals(HUB_PROVIDER_IDS.length, 20);
  for (const id of HUB_PROVIDER_IDS) {
    assert(isProviderId(id), id);
    assert(KEY_PROVIDERS.includes(id), id);
    const p = HUB_PROVIDERS[id];
    assertEquals(p.id, id);
    assert(p.keysUrl.startsWith('https://'), id);
    assert(p.baseUrl('eu-west-1').startsWith('https://') && !p.baseUrl().endsWith('/'), id);
  }
  const listed = hubCatalogue();
  assertEquals(listed.map((p) => p.id), [...HUB_PROVIDER_IDS].sort((a, b) => listed.findIndex((p) => p.id === a) - listed.findIndex((p) => p.id === b)));
  const bedrock = listed.find((p) => p.id === 'bedrock') as any;
  assertEquals(bedrock.needsRegion, true);
  assert(bedrock.regions.includes('us-east-1'));
  assert(!JSON.stringify(listed).includes('function'), 'plain data for the app');
});

Deno.test('catalogue: chat models only, best families and newest first, OpenRouter auto on top', () => {
  const ranked = rankHub(chatModelsFrom(OR_MODELS));
  assertEquals(ranked, ['openrouter/auto', 'anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5', 'qwen/qwen3.8-flash', 'meta-llama/llama-4-maverick']);
  // Together answers a bare array with a type; Mistral marks chat models.
  assertEquals(chatModelsFrom([{ id: 'a', type: 'chat' }, { id: 'b', type: 'embedding' }]).map((m) => m.id), ['a']);
  assertEquals(chatModelsFrom({ data: [{ id: 'm', capabilities: { completion_chat: false } }, { id: 'n' }] }).map((m) => m.id), ['n']);
  assertEquals(rankHub(chatModelsFrom({ data: [{ id: 'x-1' }, { id: 'x-2' }, { id: 'x-10' }] }), 2), ['x-10', 'x-2']);
});

Deno.test('Amazon Bedrock: region and key travel together; regions are checked', () => {
  assertEquals(bedrockCredential(`eu-west-1|${BEDROCK_KEY}`), { region: 'eu-west-1', key: BEDROCK_KEY });
  assertEquals(bedrockCredential(BEDROCK_KEY), { region: 'us-east-1', key: BEDROCK_KEY });
  assert(isBedrockRegion('us-gov-west-1') && isBedrockRegion('ap-southeast-2'));
  assert(!isBedrockRegion('mars-1') && !isBedrockRegion('us-east-1.evil.com') && !isBedrockRegion('US-EAST-1'));
  const [e] = resolveEndpoints('bedrock', 'openai.gpt-oss-120b', `eu-west-1|${BEDROCK_KEY}`);
  assertEquals(e!.baseUrl, 'https://bedrock-mantle.eu-west-1.api.aws/v1');
  assertEquals(e!.apiKey, BEDROCK_KEY, 'only the key is sent');
  assertEquals(e!.kind, 'openai');
});

Deno.test('endpoints: OpenAI API for every hub provider; OpenRouter gets its app headers', () => {
  const [or] = resolveEndpoints('openrouter', 'anthropic/claude-opus-5.5', KEY, 'chat', env({ ARO_SITE_URL: 'https://example.org' }));
  assertEquals(or!.baseUrl, 'https://openrouter.ai/api/v1');
  assertEquals(or!.headers, { 'X-OpenRouter-Title': 'ARO AI', 'HTTP-Referer': 'https://example.org' });
  const [groq] = resolveEndpoints('groq', 'llama-4', KEY, 'agent');
  assertEquals([groq!.baseUrl, groq!.kind, groq!.servedBy, groq!.headers], ['https://api.groq.com/openai/v1', 'openai', 'groq', undefined]);
  assertEquals(resolveEndpoints('deepseek', 'deepseek-chat', KEY)[0]!.baseUrl, 'https://api.deepseek.com');
  // Pictures only for models that read them.
  assert(seesImages({ provider: 'openrouter', kind: 'openai', model: 'anthropic/claude-opus-5.5' }));
  assert(!seesImages({ provider: 'openrouter', kind: 'openai', model: 'meta-llama/llama-3.3-70b-instruct' }));
  assert(seesImages({ provider: 'groq', kind: 'openai', model: 'meta-llama/llama-4-scout-17b' }));
});

Deno.test('model lists: the published URLs, the key checked where the list is public', async () => {
  const { fetchImpl, seen } = providers();
  assertEquals(await listModels('openrouter', KEY, 'chat', fetchImpl), rankHub(chatModelsFrom(OR_MODELS)));
  assertEquals(await listModels('together', KEY, 'chat', fetchImpl), ['meta-llama/Llama-4-Scout']);
  assertEquals(await listModels('mistral', KEY, 'chat', fetchImpl), ['mistral-large-4-0']);
  assertEquals(await listModels('groq', KEY, 'chat', fetchImpl), ['some-model-large']);
  seen.length = 0;
  assertEquals((await listModels('huggingface', KEY, 'chat', fetchImpl)).length, 2);
  assertEquals(seen.map((s) => s.url), ['https://huggingface.co/api/whoami-v2', 'https://router.huggingface.co/v1/models']);
  // Felo: chat models only (it also lists image, video, speech and decision models).
  assertEquals(await listModels('felo', KEY, 'chat', fetchImpl), ['claude-opus-5-5', 'deepseek-v4.1-flash']);
  // Novita's model list is public, so the key is checked first.
  seen.length = 0;
  assertEquals(await listModels('novita', KEY, 'chat', fetchImpl), ['some-model-large']);
  assertEquals(seen.map((s) => s.url), ['https://api.novita.ai/v3/user', 'https://api.novita.ai/openai/v1/models']);
  for (const [id, url] of [['requesty', 'https://router.requesty.ai/v1'], ['vercel', 'https://ai-gateway.vercel.sh/v1'],
    ['deepinfra', 'https://api.deepinfra.com/v1/openai'], ['nebius', 'https://api.tokenfactory.nebius.com/v1'],
    ['hyperbolic', 'https://api.hyperbolic.xyz/v1'], ['zai', 'https://api.z.ai/api/paas/v4'], ['felo', 'https://openapi.felo.ai/api/v1']] as const) {
    assertEquals(resolveEndpoints(id, 'm', KEY)[0]!.baseUrl, url);
  }
  assertEquals(await listModels('openrouter', KEY, 'vision', fetchImpl), ['anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5', 'qwen/qwen3.8-flash', 'meta-llama/llama-4-maverick']);
});

Deno.test({ name: 'your OpenRouter key: refused when wrong, saved sealed, used for chat with no key sent', ...opts, fn: async () => {
  const db = await testDb();
  const { fetchImpl, seen } = providers();
  const deps = { verify: as('u1'), db, env: env(), fetchImpl };

  const refused = await keys(call({ action: 'provider_save', provider: 'openrouter', key: 'sk-or-v1-wrong-0123456789' }), deps);
  assertEquals(refused.status, 400);
  assertStringIncludes((await refused.json()).error, "OpenRouter didn't accept this key");

  const saved = await (await keys(call({ action: 'provider_save', provider: 'openrouter', key: KEY }), deps)).json();
  assertEquals(saved.key.provider, 'openrouter');
  assertEquals(saved.key.hint, 'WXYZ');
  assertEquals(saved.key.profile.models[0], 'openrouter/auto');
  assertEquals(saved.key.profile.visionModels[0], 'anthropic/claude-opus-5.5');
  assert(!JSON.stringify(await db.sql('select * from aro_provider_keys')).includes(KEY.slice(10)), 'sealed');

  seen.length = 0;
  const res = await router(chat({ provider: 'openrouter', model: 'anthropic/claude-opus-5.5', messages: [{ role: 'user', content: 'hi' }] }), deps);
  assertEquals(res.status, 200);
  assertStringIncludes(await res.text(), 'hello from the hub');
  const sent = seen.find((s) => s.url === 'https://openrouter.ai/api/v1/chat/completions')!;
  assertEquals(sent.auth, `Bearer ${KEY}`);
  assertEquals(sent.title, 'ARO AI');
  assertEquals(sent.body.model, 'anthropic/claude-opus-5.5');
  assertEquals(sent.body.chat_template_kwargs, undefined);

  // The user's own key: it costs ARO nothing, whatever OpenRouter reported.
  const rows = await db.sql<{ provider: string; served_by: string; cost_usd: string }>('select provider, served_by, cost_usd from aro_usage_events');
  assertEquals(rows.map((r) => [r.provider, r.served_by, Number(r.cost_usd)]), [['openrouter', 'openrouter', 0]]);

  // The models action lists with the saved key too.
  const listed = await (await router(chat({ action: 'listModels', provider: 'openrouter' }), deps)).json();
  assertEquals(listed.models[0], 'openrouter/auto');
}});

Deno.test({ name: 'your Amazon Bedrock key: region kept with it, used at that region; wrong region refused', ...opts, fn: async () => {
  const db = await testDb();
  const { fetchImpl, seen } = providers(BEDROCK_KEY);
  const deps = { verify: as('u1'), db, env: env(), fetchImpl };

  const badRegion = await keys(call({ action: 'provider_save', provider: 'bedrock', key: BEDROCK_KEY, region: 'moon-base-1x' }), deps);
  assertEquals(badRegion.status, 400);
  assertStringIncludes((await badRegion.json()).error, "isn't an AWS region");
  assertEquals((await keys(call({ action: 'provider_save', provider: 'bedrock', key: BEDROCK_KEY, region: 7 }), deps)).status, 400);

  const saved = await (await keys(call({ action: 'provider_save', provider: 'bedrock', key: BEDROCK_KEY, region: 'eu-central-1' }), deps)).json();
  assertEquals(saved.key.hint, BEDROCK_KEY.slice(-4));
  assertEquals(saved.key.profile.region, 'eu-central-1');
  assertEquals(saved.key.profile.models, ['openai.gpt-oss-120b', 'openai.gpt-oss-20b']);
  assert(seen.some((s) => s.url === 'https://bedrock-mantle.eu-central-1.api.aws/v1/models'));
  assertEquals(await keyForRequest(db, 'u1', 'bedrock', '', env()), `eu-central-1|${BEDROCK_KEY}`);

  seen.length = 0;
  const res = await router(chat({ provider: 'bedrock', model: 'openai.gpt-oss-120b', messages: [{ role: 'user', content: 'hi' }] }), deps);
  assertEquals(res.status, 200);
  assertStringIncludes(await res.text(), 'hello from the hub');
  const sent = seen.find((s) => s.url.endsWith('/chat/completions'))!;
  assertEquals(sent.url, 'https://bedrock-mantle.eu-central-1.api.aws/v1/chat/completions');
  assertEquals(sent.auth, `Bearer ${BEDROCK_KEY}`);
}});

Deno.test({ name: 'other providers: xAI 400 means a wrong key; catalogue action; unknown provider refused', ...opts, fn: async () => {
  const db = await testDb();
  const { fetchImpl } = providers();
  const deps = { verify: as('u1'), db, env: env(), fetchImpl };
  const xai = await keys(call({ action: 'provider_save', provider: 'xai', key: 'xai-wrong-0123456789abcdef' }), deps);
  assertEquals(xai.status, 400);
  assertStringIncludes((await xai.json()).error, "xAI (Grok) didn't accept this key");
  const requesty = await keys(call({ action: 'provider_save', provider: 'requesty', key: 'rq-wrong-0123456789abcdef' }), deps);
  assertEquals(requesty.status, 400, '403 is a refused key too');
  const felo = await (await keys(call({ action: 'provider_save', provider: 'felo', key: KEY }), deps)).json();
  assertEquals(felo.key.profile.models, ['claude-opus-5-5', 'deepseek-v4.1-flash']);
  assertEquals(felo.key.profile.visionModels, ['claude-opus-5-5']);
  const groq = await (await keys(call({ action: 'provider_save', provider: 'groq', key: KEY }), deps)).json();
  assertEquals(groq.key.profile.models, ['some-model-large'], 'speech models left out');

  const catalogue = await (await keys(call({ action: 'provider_catalog' }), deps)).json();
  assertEquals(catalogue.providers.length, 20);
  assertEquals(catalogue.providers[0].name, 'OpenRouter');
  assertEquals((await keys(call({ action: 'provider_save', provider: 'perplexity', key: KEY }), deps)).status, 400);
  const bad = await router(chat({ provider: 'nope', messages: [] }), deps);
  assertEquals(bad.status, 400);
  assertStringIncludes((await bad.json()).error, 'openrouter, felo, relace, bedrock');
}});

Deno.test('ARO on its own OpenRouter: first by default, after ARO\'s server as a backup, per-model choice, pictures', () => {
  const base = { ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/aro/openai/v1', ARO_MODEL_API_KEY: 'rk' };
  assertEquals(aroEndpoints('text', 'aro-1.5', env(base)).map((e) => e.servedBy), ['aro'], 'nothing changes without the key');

  const on = { ...base, ARO_OPENROUTER_API_KEY: ' Bearer or-secret-key ' };
  const first = aroEndpoints('text', 'aro-code', env(on));
  assertEquals(first.map((e) => [e.servedBy, e.model]), [['openrouter', ARO_OPENROUTER_DEFAULT_MODEL], ['aro', 'aro-code'], ['aro', 'aro-1.5']]);
  assertEquals(first[0]!.apiKey, 'or-secret-key');
  assertEquals(first[0]!.provider, 'aro', 'still an ARO model: plan, allowance and budget apply');
  assertEquals(first[0]!.headers!['X-OpenRouter-Title'], 'ARO AI');

  const backup = aroEndpoints('text', 'aro-1.5', env({ ...on, ARO_OPENROUTER_ORDER: 'backup', ARO_FALLBACK_BASE_URL: 'https://f.example/v1', ARO_FALLBACK_MODEL: 'f' }));
  assertEquals(backup.map((e) => e.servedBy), ['aro', 'openrouter', 'fallback']);

  const mapped = aroEndpoints('text', 'aro-code', env({ ...on, ARO_OPENROUTER_MODELS: '{"aro-code":"qwen/qwen4-coder"}' }));
  assertEquals(mapped[0]!.model, 'qwen/qwen4-coder');
  assertEquals(aroEndpoints('text', 'aro-code', env({ ...on, ARO_OPENROUTER_MODELS: 'not json' }))[0]!.model, ARO_OPENROUTER_DEFAULT_MODEL);

  // Only OpenRouter serves when ARO's own server isn't set: the service still works.
  assertEquals(aroEndpoints('text', 'aro-1.5', env({ ARO_OPENROUTER_API_KEY: 'k' })).map((e) => e.servedBy), ['openrouter']);
  const vision = aroEndpoints('vision', 'aro-vision', env({ ARO_OPENROUTER_API_KEY: 'k' }));
  assertEquals(vision.map((e) => e.model), [ARO_OPENROUTER_DEFAULT_MODEL]);
  assert(seesImages(vision[0]!));
  assert(!seesImages({ provider: 'aro', kind: 'openai', model: 'aro-1.5', servedBy: 'aro' }));
});

Deno.test('ARO on OpenRouter: no vLLM template fields, the reported cost is read from the stream', async () => {
  const { fetchImpl, seen } = providers('or-key');
  const [endpoint] = aroEndpoints('text', 'aro-1.5', env({ ARO_OPENROUTER_API_KEY: 'or-key' }));
  const events = [];
  for await (const e of streamChat(endpoint!, [{ role: 'user', content: 'hi' }], { thinking: true, fetchImpl })) events.push(e);
  assertEquals(events.find((e) => e.type === 'usage'), { type: 'usage', input: 12, output: 5, cached: 0, costUsd: 0.0021 });
  assertEquals(seen[0]!.body.chat_template_kwargs, undefined);
  assertEquals(seen[0]!.title, 'ARO AI');
  // Privacy policy: ARO's own account asks OpenRouter for hosts that don't store or train on prompts.
  assertEquals(seen[0]!.body.provider, { data_collection: 'deny' });
  assertEquals(aroOpenRouter('text', 'aro-1.5', env({ ARO_OPENROUTER_API_KEY: 'k', ARO_OPENROUTER_ZDR: 'true' }))!.extraBody,
    { provider: { data_collection: 'deny', zdr: true } });
  // A user's own OpenRouter key keeps that user's own OpenRouter privacy settings.
  assertEquals(resolveEndpoints('openrouter', 'openrouter/auto', KEY)[0]!.extraBody, undefined);
});

Deno.test({ name: 'ARO on OpenRouter counts towards the daily budget; your own OpenRouter key does not', ...opts, fn: async () => {
  const db = await testDb();
  const base = { traceId: crypto.randomUUID(), userId: 'u1', surface: 'chat' as const, model: 'qwen/qwen3.8-flash', servedBy: 'openrouter', latencyMs: 900 };
  const aro = await logUsage(db, { ...base, provider: 'aro', aroModel: 'aro-1.5', usage: { input: 1000, output: 500, costUsd: 0.0123 } }, env());
  assertEquals(aro!.cost_usd, 0.0123);
  const own = await logUsage(db, { ...base, traceId: crypto.randomUUID(), provider: 'openrouter', usage: { input: 1000, output: 500, costUsd: 0.5 } }, env());
  assertEquals(own!.cost_usd, 0);
  // No reported cost: the backup model's token prices from the cost settings.
  await db.sql('update aro_cost_settings set fallback_usd_per_mtok_in = 1, fallback_usd_per_mtok_out = 2');
  const estimated = await logUsage(db, { ...base, traceId: crypto.randomUUID(), provider: 'aro', usage: { input: 1_000_000, output: 500_000 } }, env());
  assertEquals(estimated!.cost_usd, 2);
  assertEquals(Number(estimated!.spent_today_usd), 2.0123);
}});

Deno.test('ARO on its own Felo and Amazon Bedrock accounts: order, region, models, pictures, prices', () => {
  const own = { ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/aro/openai/v1', ARO_MODEL_API_KEY: 'rk' };
  const all = { ...own, ARO_OPENROUTER_API_KEY: 'or', ARO_FELO_API_KEY: ' Bearer felo-key ', ARO_BEDROCK_API_KEY: 'br-key' };
  // Default: the three clouds in this order, then ARO's own server.
  assertEquals(aroEndpoints('text', 'aro-1.5', env(all)).map((e) => e.servedBy), ['openrouter', 'felo', 'bedrock', 'aro']);
  assertEquals(aroProviderOrder(env({})), ['openrouter', 'felo', 'relace', 'bedrock', 'own']);
  // The owner chooses: Felo first, then Bedrock, ARO's server, OpenRouter last; unknown names are skipped.
  const chosen = env({ ...all, ARO_PROVIDER_ORDER: 'felo, bedrock, own, nope', ARO_FALLBACK_BASE_URL: 'https://f.example/v1', ARO_FALLBACK_MODEL: 'f' });
  assertEquals(aroEndpoints('text', 'aro-1.5', chosen).map((e) => e.servedBy), ['felo', 'bedrock', 'aro', 'openrouter', 'fallback']);
  // Only clouds with a key take part.
  assertEquals(aroEndpoints('text', 'aro-1.5', env({ ARO_FELO_API_KEY: 'k' })).map((e) => e.servedBy), ['felo']);

  const felo = aroCloud('felo', 'text', 'aro-1.5', env(all))!;
  assertEquals([felo.provider, felo.baseUrl, felo.apiKey, felo.model], ['aro', 'https://openapi.felo.ai/api/v1', 'felo-key', 'qwen3.8-flash']);
  assertEquals(felo.priceUsdPerMTok, ARO_CLOUD_DEFAULTS.felo.price);
  assertEquals(felo.headers, undefined, 'OpenRouter headers only for OpenRouter');
  assertEquals(felo.extraBody, undefined);

  const bedrock = aroCloud('bedrock', 'text', 'aro-code', env({ ...all, ARO_BEDROCK_REGION: 'eu-central-1' }))!;
  assertEquals([bedrock.baseUrl, bedrock.model], ['https://bedrock-mantle.eu-central-1.api.aws/v1', 'openai.gpt-oss-120b']);
  assertEquals(aroCloud('bedrock', 'text', 'aro-1.5', env({ ARO_BEDROCK_API_KEY: 'k', ARO_BEDROCK_REGION: 'evil.com/x' })), null);
  assertEquals(aroCloud('bedrock', 'text', 'aro-1.5', env({ ARO_BEDROCK_API_KEY: 'k' }))!.baseUrl, 'https://bedrock-mantle.us-east-1.api.aws/v1');

  // Per-model choice; the default model's price is known, another model needs its price set.
  const mapped = aroCloud('felo', 'text', 'aro-code', env({ ...all, ARO_FELO_MODELS: '{"aro-code":"deepseek-v4.1-flash"}' }))!;
  assertEquals([mapped.model, mapped.priceUsdPerMTok], ['deepseek-v4.1-flash', undefined]);
  const priced = aroCloud('felo', 'text', 'aro-code', env({ ...all, ARO_FELO_MODEL: 'glm-5.3-flash', ARO_FELO_USD_PER_MTOK_IN: '0.15', ARO_FELO_USD_PER_MTOK_OUT: '0.5' }))!;
  assertEquals(priced.priceUsdPerMTok, { input: 0.15, output: 0.5 });

  // Pictures: Felo's default reads them; Bedrock's default doesn't, so it sits out unless a vision model is set.
  const vision = aroEndpoints('vision', 'aro-vision', env(all));
  assertEquals(vision.map((e) => e.servedBy), ['openrouter', 'felo', 'runpod']); // the hosted model on ARO's RunPod key comes last
  assert(seesImages(vision[1]!));
  const bedrockVision = aroEndpoints('vision', 'aro-vision', env({ ARO_BEDROCK_API_KEY: 'k', ARO_BEDROCK_VISION_MODEL: 'qwen.qwen4-vl' }));
  assertEquals(bedrockVision.map((e) => [e.servedBy, e.model]), [['bedrock', 'qwen.qwen4-vl']]);
  assert(!seesImages(aroCloud('bedrock', 'text', 'aro-1.5', env({ ARO_BEDROCK_API_KEY: 'k' }))!));
});

Deno.test('ARO on Felo: no vLLM template fields; the cost is priced from tokens when Felo reports none', async () => {
  const seen: any[] = [];
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    seen.push(JSON.parse(String(init?.body)));
    const sse = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n' +
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1000000,"completion_tokens":1000000}}\n\ndata: [DONE]\n\n';
    return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  const felo = aroCloud('felo', 'text', 'aro-1.5', env({ ARO_FELO_API_KEY: 'k' }))!;
  const events = [];
  for await (const e of streamChat(felo, [{ role: 'user', content: 'hi' }], { thinking: true, fetchImpl })) events.push(e);
  const usage = events.find((e) => e.type === 'usage') as any;
  assertEquals(Math.round(usage.costUsd * 100) / 100, 0.62, '$0.15 in + $0.47 out per million');
  assertEquals(seen[0].chat_template_kwargs, undefined);
  assertEquals(seen[0].provider, undefined);
});

Deno.test({ name: 'ARO on Felo or Bedrock counts towards the daily budget', ...opts, fn: async () => {
  const db = await testDb();
  const base = { userId: 'u1', surface: 'chat' as const, provider: 'aro' as const, aroModel: 'aro-1.5', latencyMs: 900 };
  const felo = await logUsage(db, { ...base, traceId: crypto.randomUUID(), model: 'qwen3.8-flash', servedBy: 'felo', usage: { input: 1000, output: 500, costUsd: 0.25 } }, env());
  assertEquals(felo!.cost_usd, 0.25);
  await db.sql('update aro_cost_settings set fallback_usd_per_mtok_in = 1, fallback_usd_per_mtok_out = 2');
  const bedrock = await logUsage(db, { ...base, traceId: crypto.randomUUID(), model: 'other', servedBy: 'bedrock', usage: { input: 1_000_000, output: 500_000 } }, env());
  assertEquals(bedrock!.cost_usd, 2, 'no price known: the backup prices');
  assertEquals(Number(bedrock!.spent_today_usd), 2.25);
}});

Deno.test({ name: 'Relace: your own key is checked, saved and used; its list says which models read pictures', ...opts, fn: async () => {
  const db = await testDb();
  const { fetchImpl, seen } = providers();
  const deps = { verify: as('u1'), db, env: env(), fetchImpl };
  const wrong = await keys(call({ action: 'provider_save', provider: 'relace', key: 'rlc-wrong-0123456789abcdef' }), deps);
  assertEquals(wrong.status, 400);
  assertStringIncludes((await wrong.json()).error, "Relace didn't accept this key");
  const saved = await (await keys(call({ action: 'provider_save', provider: 'relace', key: KEY }), deps)).json();
  assertEquals(saved.key.profile.models, ['deepseek-ai/DeepSeek-V4.1-Flash', 'moonshotai/kimi-k3.1-pro', 'z-ai/glm-5.3']);
  assertEquals(saved.key.profile.visionModels, ['moonshotai/kimi-k3.1-pro'], 'from input_modalities');
  seen.length = 0;
  const answer = await router(chat({ provider: 'relace', model: 'z-ai/glm-5.3', messages: [{ role: 'user', content: 'hi' }] }), deps);
  assertStringIncludes(await answer.text(), 'hello from the hub');
  const sent = seen.find((x) => x.url.endsWith('/chat/completions'))!;
  assertEquals([sent.url, sent.auth, sent.body.model], ['https://models.relace.ai/v1/chat/completions', `Bearer ${KEY}`, 'z-ai/glm-5.3']);
  const rows = await db.sql<{ cost_usd: string }>("select cost_usd from aro_usage_events where provider = 'relace'");
  assertEquals(rows.map((r) => Number(r.cost_usd)), [0], 'your key pays, not ARO');
}});

Deno.test({ name: 'ARO on its own Relace account: order, model, price, pictures, daily budget', ...opts, fn: async () => {
  const on = { ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/aro/openai/v1', ARO_MODEL_API_KEY: 'rk', ARO_RELACE_API_KEY: ' Bearer rlc-key ' };
  assertEquals(aroEndpoints('text', 'aro-1.5', env(on)).map((e) => e.servedBy), ['relace', 'aro']);
  assertEquals(aroEndpoints('text', 'aro-1.5', env({ ...on, ARO_OPENROUTER_API_KEY: 'or', ARO_PROVIDER_ORDER: 'relace,own' })).map((e) => e.servedBy), ['relace', 'aro', 'openrouter']);
  const relace = aroCloud('relace', 'text', 'aro-1.5', env(on))!;
  assertEquals([relace.provider, relace.baseUrl, relace.apiKey, relace.model], ['aro', 'https://models.relace.ai/v1', 'rlc-key', 'deepseek-ai/DeepSeek-V4.1-Flash']);
  assertEquals(relace.priceUsdPerMTok, { input: 0.075, output: 0.3 });
  // The default model only reads text, so Relace sits out for pictures unless a model is set.
  assertEquals(aroCloud('relace', 'vision', 'aro-vision', env(on)), null);
  assertEquals(aroCloud('relace', 'vision', 'aro-vision', env({ ...on, ARO_RELACE_VISION_MODEL: 'moonshotai/kimi-k3.1-pro' }))!.model, 'moonshotai/kimi-k3.1-pro');

  const { fetchImpl, seen } = providers('rlc-key');
  for await (const _ of streamChat(relace, [{ role: 'user', content: 'hi' }], { thinking: false, fetchImpl })) { /* read to the end */ }
  assertEquals([seen[0]!.url, seen[0]!.body.chat_template_kwargs, seen[0]!.body.provider], ['https://models.relace.ai/v1/chat/completions', undefined, undefined]);

  const db = await testDb();
  const log = (provider: 'aro' | 'relace') => logUsage(db, {
    traceId: crypto.randomUUID(), userId: 'u1', surface: 'chat', provider, aroModel: provider === 'aro' ? 'aro-1.5' : undefined, latencyMs: 900,
    model: 'deepseek-ai/DeepSeek-V4.1-Flash', servedBy: 'relace', usage: { input: 1_000_000, output: 1_000_000, costUsd: 0.375 },
  }, env());
  assertEquals((await log('aro'))!.cost_usd, 0.375);
  assertEquals((await log('relace'))!.cost_usd, 0, "a user's own key");
}});
