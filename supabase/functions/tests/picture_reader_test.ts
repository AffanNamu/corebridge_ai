// A model that can't see pictures still answers about one: another model on the same key reads it first (a free one
// for a free model), and the answer says so. A model that sees gets the picture itself.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertFalse, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../ai-router/handler.ts';
import { readSseData } from '../_shared/http.ts';
import { pictureSight } from '../_shared/llm/list_models.ts';
import { hasPictures, readPictures } from '../_shared/llm/picture_reader.ts';
import { resolveEndpoints } from '../_shared/llm/providers.ts';
import type { ChatMessage } from '../_shared/llm/types.ts';

const KEY = 'sk-or-v1-0123456789abcdefPICS';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const text = { output_modalities: ['text'], input_modalities: ['text'] };
const sees = { output_modalities: ['text'], input_modalities: ['text', 'image'] };
const free = { prompt: '0', completion: '0', request: '0' };
const paid = { prompt: '0.000003', completion: '0.000015', request: '0' };
const MODELS = {
  data: [
    { id: 'anthropic/claude-fable-5.2', created: 400, architecture: sees, pricing: paid },
    { id: 'recursive/flint-v1.1:free', created: 320, architecture: text, pricing: free },
    { id: 'prime-intellect/intellect-4:free', created: 310, architecture: text, pricing: free },
    { id: 'nvidia/nemotron-3.5-super-vl:free', created: 300, architecture: sees, pricing: free },
    { id: 'meta/muse-ember-1.1:free', created: 290, architecture: sees, pricing: free },
    { id: 'deepseek/deepseek-v4', created: 280, architecture: text, pricing: paid },
  ],
};

function sse(content: string): Response {
  return new Response(`data: {"choices":[{"delta":{"content":${JSON.stringify(content)}},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

/** OpenRouter: picture readers describe, the rest answer with what they were sent. */
function openRouter(opt: { down?: string[] } = {}) {
  const calls: { model: string; hasImage: boolean; text: string }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (url.endsWith('/models/user')) return Response.json(MODELS);
    if (url.endsWith('/key')) return Response.json({ data: { is_free_tier: true } });
    if (url.endsWith('/chat/completions')) {
      const parts = body.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }]));
      const hasImage = parts.some((p: any) => p.type === 'image_url');
      const said = parts.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('\n');
      calls.push({ model: body.model, hasImage, text: said });
      if (opt.down?.includes(body.model)) return new Response('{"error":{"message":"Service unavailable"}}', { status: 503 });
      if (hasImage) return sse('A screenshot of a chat app. Text: "Your account doesn\'t have enough credit".');
      return sse(`answer from ${body.model}`);
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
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
const withPicture = (model: string) =>
  post({
    provider: 'openrouter',
    model,
    apiKey: KEY,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'What does this say?' }, { type: 'image', mimeType: 'image/png', data: PNG }] }],
  });
const deltas = (out: any[]) => out.filter((f) => typeof f?.delta === 'string').map((f) => f.delta).join('');

Deno.test('a free model that can\'t see: a free model reads the picture, the chosen one answers, and says so', async () => {
  const { fetchImpl, calls } = openRouter();
  const out = await frames(await handleRequest(withPicture('recursive/flint-v1.1:free'), { verify, fetchImpl, env: noEnv }));
  assertFalse(out.some((f) => f?.error), JSON.stringify(out));
  assertEquals(calls.map((c) => c.model), ['meta/muse-ember-1.1:free', 'recursive/flint-v1.1:free']);
  assert(calls[0]!.hasImage);
  assertStringIncludes(calls[0]!.text, 'What does this say?');
  // The chosen model gets words, not the picture.
  assertFalse(calls[1]!.hasImage);
  assertStringIncludes(calls[1]!.text, '[Picture 1, read for you by meta/muse-ember-1.1:free because recursive/flint-v1.1:free can\'t see pictures]');
  assertStringIncludes(calls[1]!.text, 'enough credit');
  assertEquals(out.find((f) => f?.meta)?.meta.model, 'recursive/flint-v1.1:free');
  assertStringIncludes(deltas(out), 'answer from recursive/flint-v1.1:free');
  assertStringIncludes(deltas(out), "recursive/flint-v1.1:free can't see pictures, so meta/muse-ember-1.1:free, also free, read the picture for it.");
  assert(out.some((f) => typeof f?.status === 'string' && f.status.includes('is reading it')));
  // Never the paid picture model.
  assertFalse(calls.some((c) => c.model === 'anthropic/claude-fable-5.2'));
});

Deno.test('a model that sees pictures gets the picture itself', async () => {
  const { fetchImpl, calls } = openRouter();
  const out = await frames(await handleRequest(withPicture('meta/muse-ember-1.1:free'), { verify, fetchImpl, env: noEnv }));
  assertEquals(calls.map((c) => c.model), ['meta/muse-ember-1.1:free']);
  assert(calls[0]!.hasImage);
  assertFalse(deltas(out).includes("can't see pictures"));
});

Deno.test('the first reader is down: the next free reader reads it', async () => {
  const { fetchImpl, calls } = openRouter({ down: ['meta/muse-ember-1.1:free'] });
  const out = await frames(await handleRequest(withPicture('recursive/flint-v1.1:free'), { verify, fetchImpl, env: noEnv }));
  assertEquals(calls.map((c) => c.model), ['meta/muse-ember-1.1:free', 'nvidia/nemotron-3.5-super-vl:free', 'recursive/flint-v1.1:free']);
  assertStringIncludes(deltas(out), 'so nvidia/nemotron-3.5-super-vl:free, also free, read the picture');
});

Deno.test('readers: free ones only for a free model; a paid model may also use paid ones; none: a plain message', async () => {
  const { fetchImpl } = openRouter();
  const freeSight = await pictureSight(resolveEndpoints('openrouter', 'recursive/flint-v1.1:free', KEY)[0]!, fetchImpl, noEnv);
  assertEquals(freeSight.sees, false);
  assert(freeSight.free);
  assertEquals(freeSight.readers.map((r) => r.model), ['meta/muse-ember-1.1:free', 'nvidia/nemotron-3.5-super-vl:free']);

  const paidSight = await pictureSight(resolveEndpoints('openrouter', 'deepseek/deepseek-v4', KEY)[0]!, fetchImpl, noEnv);
  assertEquals(paidSight.sees, false);
  assertFalse(paidSight.free);
  assertEquals(paidSight.readers.map((r) => r.model), ['meta/muse-ember-1.1:free', 'nvidia/nemotron-3.5-super-vl:free', 'anthropic/claude-fable-5.2']);

  assertEquals((await pictureSight(resolveEndpoints('openrouter', 'anthropic/claude-fable-5.2', KEY)[0]!, fetchImpl, noEnv)).sees, true);
  // Direct providers' chat models read pictures themselves.
  assertEquals(await pictureSight(resolveEndpoints('openai', 'gpt-x', 'k')[0]!, fetchImpl, noEnv), { sees: undefined, readers: [], free: false });

  // No free model on the key reads pictures.
  const blind = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/models/user')) return Response.json({ data: MODELS.data.filter((m) => m.architecture === text || m.pricing === paid) });
    return new Response('not used', { status: 500 });
  }) as typeof fetch;
  const out = await frames(await handleRequest(withPicture('recursive/flint-v1.1:free'), { verify, fetchImpl: blind, env: noEnv }));
  const error = out.find((f) => f?.error)?.error as string;
  assertStringIncludes(error, '"recursive/flint-v1.1:free" can\'t read pictures, and your OpenRouter key has no free model that can read them for it.');
  assertStringIncludes(error, 'choose another model (one that reads pictures) in Settings, AI Providers, OpenRouter');
});

Deno.test('readPictures: only the last message\'s pictures are read; earlier ones become a note; at most four', async () => {
  const { fetchImpl, calls } = openRouter();
  const pic = { type: 'image' as const, mimeType: 'image/png', data: PNG };
  const messages: ChatMessage[] = [
    { role: 'user', content: [{ type: 'text', text: 'old' }, pic] },
    { role: 'assistant', content: 'It was a cat.' },
    { role: 'user', content: [{ type: 'text', text: 'and these?' }, pic, pic, pic, pic, pic] },
  ];
  assert(hasPictures(messages));
  const [reader] = resolveEndpoints('openrouter', 'nvidia/nemotron-3.5-super-vl:free', KEY);
  const read = await readPictures(messages, [reader!], 'x/y:free', { fetchImpl });
  assertEquals(read.read, 4);
  assertEquals(calls.length, 4);
  assertFalse(hasPictures(read.messages));
  assertEquals(read.messages[0]!.content, 'old\n\n[A picture the user sent earlier]');
  const last = read.messages[2]!.content as string;
  assertStringIncludes(last, '[Picture 4, read for you by');
  assertStringIncludes(last, '[Picture 5: not read; only the first 4 pictures of a message are read]');

  const down = openRouter({ down: ['nvidia/nemotron-3.5-super-vl:free'] });
  const err = await assertRejects(() => readPictures(messages, [reader!], 'x/y:free', { fetchImpl: down.fetchImpl })) as Error;
  assertStringIncludes(err.message, 'isn\'t answering on OpenRouter right now');
});
