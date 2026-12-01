// Long answers: when the length cap cuts an answer, the same model continues it into the same message.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { CONTINUE_PROMPT, CONTINUE_ROUNDS, handleRequest, MORE_NOTICE } from '../ai-router/handler.ts';
import { streamChat } from '../_shared/llm/chat_stream.ts';
import { readSseData } from '../_shared/http.ts';

const verify = () => Promise.resolve({ uid: 'u1' });
const post = (body: unknown) => new Request('http://localhost/ai-router', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify(body) });
const sse = (chunks: { text?: string; finish?: string }[]) =>
  new Response(chunks.map((c) => `data: ${JSON.stringify({ choices: [{ delta: c.text ? { content: c.text } : {}, finish_reason: c.finish ?? null }] })}\n\n`).join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } });

/** A fake OpenAI-compatible model that writes `parts` one request at a time, cut by the cap until the last. */
function cutModel(parts: string[]) {
  const bodies: any[] = [];
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    bodies.push(body);
    const i = bodies.length - 1;
    const text = parts[Math.min(i, parts.length - 1)];
    return sse([{ text }, { finish: i < parts.length - 1 ? 'length' : 'stop' }]);
  }) as typeof fetch;
  return { bodies, fetchImpl };
}

async function run(body: Record<string, unknown>, fetchImpl: typeof fetch) {
  const res = await handleRequest(post({ provider: 'openai', model: 'gpt-x', apiKey: 'sk-x', messages: [{ role: 'user', content: 'Write a long essay.' }], ...body }), { verify, db: null, fetchImpl });
  const frames: any[] = [];
  for await (const p of readSseData(res.body!)) if (p !== '[DONE]') frames.push(JSON.parse(p));
  return { frames, text: frames.filter((f) => typeof f.delta === 'string').map((f) => f.delta).join('') };
}

Deno.test('a cut answer continues from its last word into the same message', async () => {
  const model = cutModel(['Part one of the essay, ', 'part two, ', 'and the end.']);
  const { frames, text } = await run({}, model.fetchImpl);
  assertEquals(text, 'Part one of the essay, part two, and the end.');
  assertEquals(model.bodies.length, 3);
  const second = model.bodies[1].messages;
  assertEquals(second.at(-2), { role: 'assistant', content: 'Part one of the essay, ' });
  assertEquals(second.at(-1), { role: 'user', content: CONTINUE_PROMPT });
  assertEquals(model.bodies[2].messages.at(-2).content, 'Part one of the essay, part two, ');
  assertEquals(frames.filter((f) => f.status === 'Continuing the answer…').length, 2);
  assert(!text.includes('continue**'), 'no "say continue" when it finished');
});

Deno.test('after the last round, the answer says how to get the rest; Short answers never continue', async () => {
  const endless = cutModel(Array.from({ length: 20 }, (_, i) => `chunk ${i} `));
  const { text } = await run({}, endless.fetchImpl);
  assertEquals(endless.bodies.length, CONTINUE_ROUNDS + 1);
  assert(text.endsWith(MORE_NOTICE), text);
  assertStringIncludes(text, `chunk ${CONTINUE_ROUNDS} `);

  const short = cutModel(['A short ', 'never sent']);
  const out = await run({ mode: 'short' }, short.fetchImpl);
  assertEquals(short.bodies.length, 1);
  assertEquals(out.text, 'A short ');
});

Deno.test('stop reasons from every provider: OpenAI, Claude and Gemini', async () => {
  const collect = async (provider: string, body: string) => {
    const events: any[] = [];
    const endpoint = { provider, kind: provider === 'claude' ? 'anthropic' : provider, baseUrl: 'https://x.example', apiKey: 'k', model: 'm', servedBy: provider } as any;
    const fetchImpl = (() => Promise.resolve(new Response(body, { headers: { 'content-type': 'text/event-stream' } }))) as unknown as typeof fetch;
    for await (const e of streamChat(endpoint, [{ role: 'user', content: 'hi' }], { fetchImpl })) events.push(e);
    return events.find((e) => e.type === 'stop')?.reason;
  };
  assertEquals(await collect('openai', 'data: {"choices":[{"delta":{"content":"a"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n'), 'length');
  assertEquals(await collect('claude', 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"a"}}\n\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":5}}\n\n'), 'length');
  assertEquals(await collect('claude', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n'), 'end_turn');
  assertEquals(await collect('gemini', 'data: {"candidates":[{"content":{"parts":[{"text":"a"}]},"finishReason":"MAX_TOKENS"}]}\n\n'), 'length');
});
