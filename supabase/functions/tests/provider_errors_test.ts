// Errors from any provider reach the user as a plain sentence, never raw JSON with account ids; a free model
// whose host is down is answered by another free model on the same key.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertFalse, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../ai-router/handler.ts';
import { readSseData } from '../_shared/http.ts';
import { streamChat } from '../_shared/llm/chat_stream.ts';
import { completeText } from '../_shared/llm/complete.ts';
import { freeBackups } from '../_shared/llm/list_models.ts';
import { isHostDown, providerProblem, readableError } from '../_shared/llm/openrouter.ts';
import { resolveEndpoints } from '../_shared/llm/providers.ts';
import { chatWithTools } from '../_shared/llm/tool_chat.ts';
import { type Endpoint, ProviderError } from '../_shared/llm/types.ts';

const KEY = 'sk-or-v1-0123456789abcdefDOWN';

/** The error a user saw from OpenRouter when Nvidia's host for a free model was down. */
const DEGRADED = JSON.stringify({
  error: {
    message: 'Provider returned error',
    code: 400,
    metadata: {
      raw: JSON.stringify({
        error: { detail: "Function id '3f0c6a52-1f5e-4c2b-9d1e-8a7b6c5d4e3f': DEGRADED function cannot be invoked" },
      }),
      provider_name: 'Nvidia',
      is_byok: false,
    },
  },
  user_id: 'user_2abcDEFghiJKLmnoPQRstu',
});

const text = { output_modalities: ['text'], input_modalities: ['text'] };
const free = { prompt: '0', completion: '0', request: '0' };
const paid = { prompt: '0.000003', completion: '0.000015', request: '0' };
const MODELS = {
  data: [
    { id: 'anthropic/claude-model-1', created: 100, architecture: text, pricing: paid },
    { id: 'nvidia/nemotron-3.5-super:free', created: 330, architecture: text, pricing: free },
    { id: 'recursive/flint-v1.1:free', created: 320, architecture: text, pricing: free },
    { id: 'prime-intellect/intellect-4:free', created: 310, architecture: text, pricing: free },
    { id: 'meta/muse-ember-1.1:free', created: 300, architecture: text, pricing: free },
  ],
};

function sseOk(content: string): Response {
  return new Response(
    `data: {"choices":[{"delta":{"content":${JSON.stringify(content)}},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

/** OpenRouter where the listed models in `down` answer with the DEGRADED error. */
function openRouter(down: string[]) {
  const asked: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (url.endsWith('/models/user')) return Response.json(MODELS);
    if (url.endsWith('/key')) return Response.json({ data: { is_free_tier: true } });
    if (url.endsWith('/chat/completions')) {
      asked.push(body.model);
      if (down.includes(body.model)) return new Response(DEGRADED, { status: 400 });
      return body.stream ? sseOk(`answer from ${body.model}`) : Response.json({ choices: [{ message: { content: 'ok' } }] });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, asked };
}

function post(body: unknown): Request {
  return new Request('http://localhost/ai-router', {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer t' },
    body: JSON.stringify(body),
  });
}

async function frames(response: Response): Promise<any[]> {
  const out: any[] = [];
  for await (const payload of readSseData(response.body!)) out.push(payload === '[DONE]' ? '[DONE]' : JSON.parse(payload));
  return out;
}

const verify = () => Promise.resolve({ uid: 'user-1' });
const noEnv = (_: string) => undefined;

Deno.test('OpenRouter DEGRADED host: a plain sentence naming the host, without raw JSON or the user id', async () => {
  const problem = providerProblem('openrouter', 400, DEGRADED, 'nvidia/nemotron-3.5-super:free');
  assert(problem.hostDown && problem.retryable);
  assertStringIncludes(problem.message, '"nvidia/nemotron-3.5-super:free" isn\'t answering on OpenRouter right now');
  assertStringIncludes(problem.message, 'Nvidia, which runs it for OpenRouter, reported a problem');
  assertStringIncludes(problem.message, 'DEGRADED function cannot be invoked');
  assertStringIncludes(problem.message, 'choose another model in Settings, AI Providers, OpenRouter');
  for (const hidden of ['user_', '{', '3f0c6a52', 'is_byok']) assertFalse(problem.message.includes(hidden), hidden);

  // The same message in chat, tool calls and short calls.
  const { fetchImpl } = openRouter(['nvidia/nemotron-3.5-super:free']);
  const [endpoint] = resolveEndpoints('openrouter', 'nvidia/nemotron-3.5-super:free', KEY);
  const chat = await assertRejects(async () => {
    for await (const _ of streamChat(endpoint!, [{ role: 'user', content: 'hi' }], { fetchImpl })) { /* drain */ }
  }) as ProviderError;
  assertEquals(chat.message, problem.message);
  assert(chat.hostDown);
  const tools = await assertRejects(() => chatWithTools(endpoint!, 's', [{ role: 'user', text: 'hi' }], [], { fetchImpl })) as ProviderError;
  assertEquals(tools.message, problem.message);
  const short = await assertRejects(() => completeText([endpoint!], 's', 'hi', { fetchImpl })) as Error;
  assertEquals(short.message, problem.message);
});

Deno.test('host-down and other errors from every kind of provider read plainly', () => {
  const cases: [string, number, string, string][] = [
    ['claude', 529, '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', 'Anthropic reported a problem (Overloaded)'],
    ['gemini', 503, '{"error":{"code":503,"message":"The model is overloaded. Please try again later.","status":"UNAVAILABLE"}}', "isn't answering on Google Gemini right now"],
    ['openai', 500, '{"error":{"message":"The server had an error while processing your request.","type":"server_error"}}', "isn't answering on OpenAI right now"],
    ['felo', 503, '{"status":503,"code":"SERVICE_UNAVAILABLE","message":"Service temporarily unavailable"}', 'Felo API reported a problem (Service temporarily unavailable)'],
    ['requesty', 502, '<html>Bad Gateway</html>', "isn't answering on Requesty right now"],
  ];
  for (const [provider, status, body, expected] of cases) {
    const p = providerProblem(provider, status, body, 'some-model');
    assert(p.hostDown, provider);
    assertStringIncludes(p.message, expected);
    assertFalse(p.message.includes('{"'), provider);
  }

  const key = providerProblem('openai', 401, '{"error":{"message":"Incorrect API key provided: sk-abc***"}}', 'gpt-x');
  assertFalse(key.hostDown || key.retryable);
  assertStringIncludes(key.message, "OpenAI didn't accept your API key (401: Incorrect API key provided");
  assertStringIncludes(key.message, 'Settings, AI Providers, OpenAI');

  const missing = providerProblem('openrouter', 404, '{"error":{"message":"No endpoints found that support image input","code":404}}', 'x/y:free');
  assertFalse(missing.hostDown);
  assertStringIncludes(missing.message, 'OpenRouter doesn\'t offer "x/y:free" to your key (No endpoints found that support image input)');

  const busy = providerProblem('groq', 429, '{"error":{"message":"Rate limit reached"}}', 'llama');
  assert(busy.retryable);
  assertFalse(busy.hostDown);
  assertStringIncludes(busy.message, 'Groq couldn\'t answer (429): Rate limit reached.');

  // A bad request that isn't about the host keeps its own reason and isn't retried.
  assertFalse(isHostDown(400, '{"error":{"message":"max_tokens is too large"}}'));
  assert(isHostDown(400, DEGRADED));
  assertEquals(readableError('plain text from user_2abcDEFghiJKLmnoPQRstu'), 'plain text from');
});

Deno.test('a free model whose host is down: another free model answers, and the answer says so', async () => {
  const { fetchImpl, asked } = openRouter(['nvidia/nemotron-3.5-super:free']);
  const res = await handleRequest(
    post({ provider: 'openrouter', model: 'nvidia/nemotron-3.5-super:free', apiKey: KEY, messages: [{ role: 'user', content: 'hi' }] }),
    { verify, fetchImpl, env: noEnv },
  );
  const out = await frames(res);
  assertFalse(out.some((f) => f?.error), JSON.stringify(out));
  const said = out.filter((f) => typeof f?.delta === 'string').map((f) => f.delta).join('');
  const backup = out.find((f) => f?.meta)?.meta.model as string;
  assert(backup.endsWith(':free') && backup !== 'nvidia/nemotron-3.5-super:free', backup);
  assertStringIncludes(said, `answer from ${backup}`);
  assertStringIncludes(said, `nvidia/nemotron-3.5-super:free isn't answering right now, so ${backup}, also free, answered instead.`);
  assertEquals(asked, ['nvidia/nemotron-3.5-super:free', backup]);
});

Deno.test('when the backups are down too, the user gets the plain message for the model they chose', async () => {
  const { fetchImpl, asked } = openRouter(MODELS.data.map((m) => m.id));
  const res = await handleRequest(
    post({ provider: 'openrouter', model: 'nvidia/nemotron-3.5-super:free', apiKey: KEY, messages: [{ role: 'user', content: 'hi' }] }),
    { verify, fetchImpl, env: noEnv },
  );
  const out = await frames(res);
  const error = out.find((f) => f?.error)?.error as string;
  assertStringIncludes(error, '"nvidia/nemotron-3.5-super:free" isn\'t answering on OpenRouter right now');
  assertFalse(error.includes('user_'));
  // Two backups at most.
  assertEquals(asked.length, 3);
});

Deno.test('a paid model whose host is down never switches to another model', async () => {
  const { fetchImpl, asked } = openRouter(['anthropic/claude-model-1']);
  const res = await handleRequest(
    post({ provider: 'openrouter', model: 'anthropic/claude-model-1', apiKey: KEY, messages: [{ role: 'user', content: 'hi' }] }),
    { verify, fetchImpl, env: noEnv },
  );
  const out = await frames(res);
  assertStringIncludes(out.find((f) => f?.error)?.error, '"anthropic/claude-model-1" isn\'t answering on OpenRouter right now');
  assertEquals(asked, ['anthropic/claude-model-1']);

  const endpoint: Endpoint = resolveEndpoints('openrouter', 'anthropic/claude-model-1', KEY)[0]!;
  assertEquals(await freeBackups(endpoint, 'chat', fetchImpl, noEnv), []);
  // Providers that aren't model hubs have no free list to fall back on.
  assertEquals(await freeBackups({ ...endpoint, provider: 'openai', model: 'gpt-x' }, 'chat', fetchImpl, noEnv), []);
});

Deno.test('an error in the middle of a stream: plain words, and what was written stays', async () => {
  const fetchImpl = (async () =>
    new Response(
      'data: {"choices":[{"delta":{"content":"Half an ans"}}]}\n\n' +
        `data: ${JSON.stringify({ error: { message: 'Provider returned error', code: 502, metadata: { raw: '{"error":"upstream connect error"}', provider_name: 'Chutes' } }, user_id: 'user_2abcDEFghiJKLmnoPQRstu' })}\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    )) as typeof fetch;
  const [endpoint] = resolveEndpoints('openrouter', 'x/y:free', KEY);
  const seen: string[] = [];
  const err = await assertRejects(async () => {
    for await (const e of streamChat(endpoint!, [{ role: 'user', content: 'hi' }], { fetchImpl })) if (e.type === 'content') seen.push(e.text);
  }) as ProviderError;
  assertEquals(seen.join(''), 'Half an ans');
  assertStringIncludes(err.message, 'OpenRouter stopped in the middle of the answer');
  assertStringIncludes(err.message, 'Chutes: upstream connect error');
  assertFalse(err.message.includes('user_'));
  assertFalse(err.retryable);
});

Deno.test("a refused key of ARO's own server is told in plain words, without server details", async () => {
  const endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://api.runpod.ai/v2/x/openai/v1', apiKey: 'k', model: 'aro-1.5' } as any;
  const log = console.error, seen: string[] = [];
  console.error = (...a: unknown[]) => void seen.push(a.join(' '));
  try {
    for (const status of [401, 403]) {
      const fetchImpl = () => Promise.resolve(new Response('{"error":"unauthorized"}', { status }));
      const chat = async () => { for await (const _ of streamChat(endpoint, [{ role: 'user', content: 'hi' }], { fetchImpl })); };
      for (const run of [chat, () => chatWithTools(endpoint, '', [{ role: 'user', text: 'hi' }] as any, [], { fetchImpl })]) {
        const err = await run().then(() => null, (e) => e);
        assertEquals([err?.name, err?.status, err?.retryable], ['ProviderError', 502, true]);
        assertEquals(/KEY|Supabase|RunPod|\d{3}/i.test(err.message.replace('key', '')), false, err.message);
        assertEquals(/ARO_MODEL_API_KEY.*unauthorized/.test(seen.at(-1)!), true);
      }
    }
  } finally {
    console.error = log;
  }
});
