// A live conversation never waits for a server that is asleep, and hears whole sentences.
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { talkStream, type TalkOptions } from '../_shared/llm/talk_stream.ts';
import type { Endpoint } from '../_shared/llm/types.ts';

const hosted: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://quick/v1', apiKey: 'k', model: 'quick', servedBy: 'runpod' };
const own: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://own/v1', apiKey: 'k', model: 'aro-1.5', servedBy: 'aro' };
const frame = (o: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(o)}\n\n`);
const say = (t: string, finish?: string) => frame({ choices: [{ delta: { content: t }, ...(finish ? { finish_reason: finish } : {}) }] });

/** Each call: pieces to send, 'sleep' for a server that never answers, 'hang' for a stream that stays open, 'break' for one that breaks off. */
function server(...calls: (string | ReturnType<typeof say>)[][]) {
  const asked: { host: string; body: any }[] = [];
  const fetchImpl = ((url: string, init: RequestInit) => {
    asked.push({ host: new URL(url).hostname, body: JSON.parse(String(init.body)) });
    const steps = calls[asked.length - 1] ?? [];
    const gone = new Promise<never>((_, no) => init.signal!.addEventListener('abort', () => no(init.signal!.reason)));
    gone.catch(() => {});
    if (steps[0] === 'sleep') return gone;
    return Promise.resolve(new Response(new ReadableStream({
      async start(c) {
        for (const s of steps) {
          if (s === 'hang') await gone.catch((e) => c.error(e));
          else if (s === 'break') c.enqueue(frame({ error: 'Error decoding stream response' }));
          else c.enqueue(typeof s === 'string' ? say(s) : s);
          if (s === 'hang') return;
        }
        c.close();
      },
    })));
  }) as unknown as typeof fetch;
  return { asked, fetchImpl };
}
const talk = async (endpoints: Endpoint[], fetchImpl: typeof fetch, more: Partial<TalkOptions> = {}) => {
  const out: string[] = [];
  for await (const t of talkStream(endpoints, [{ role: 'user', content: 'hi' }], { fetchImpl, maxTokens: 50, hostedMs: 60, ownMs: 60, ...more })) out.push(t);
  return out;
};

Deno.test('whole sentences are passed on, and the last one as soon as the model has finished', async () => {
  const s = server(['Hello', ' there. It is 3.', '3 volts. ', say('Shall I go on?', 'stop'), 'hang']);
  const it = talkStream([hosted], [], { fetchImpl: s.fetchImpl, maxTokens: 9, hostedMs: 500, totalMs: 120 });
  assertEquals([(await it.next()).value, (await it.next()).value, (await it.next()).value], ['Hello there. ', 'It is 3.3 volts. ', 'Shall I go on?']);
  assertEquals((await it.next()).done, true, 'a stream that stays open afterwards is no problem');
});

Deno.test('a server that does not begin is left: once more, then the next one, then plain words', async () => {
  const s = server(['sleep'], ['sleep'], ['Good morning.']);
  const log: string[] = [];
  assertEquals(await talk([hosted, own], s.fetchImpl, { log: (c) => { log.push(`${c.endpoint.model} ${c.status}`); return Promise.resolve(); } }), ['Good morning.']);
  assertEquals(s.asked.map((a) => a.host), ['quick', 'quick', 'own']);
  assertEquals(log, ['quick error', 'quick error', 'aro-1.5 ok']);
  const started = Date.now();
  await assertRejects(() => talk([hosted, own], server(['sleep'], ['sleep'], ['sleep']).fetchImpl), Error, 'taking too long');
  assert(Date.now() - started < 1_500);
});

Deno.test('a stream that breaks off: whole words are kept, the rest is asked for once, and never from another model', async () => {
  assertEquals(await talk([hosted, own], server(['That is rice.', 'break']).fetchImpl), ['That is rice.']);
  let s = server(['That is rice. It is', 'break'], ['It is ready.']);
  assertEquals((await talk([hosted, own], s.fetchImpl)).join(''), 'That is rice. It is ready.');
  assertEquals(s.asked[1].body.messages.at(-2), { role: 'assistant', content: 'That is rice.' });
  s = server(['That is rice. It is', 'break'], ['It', 'break'], ['no']);
  assertEquals((await talk([hosted, own], s.fetchImpl)).join(''), 'That is rice. ');
  assertEquals(s.asked.length, 2);
});

Deno.test('nobody listens any more: nothing more is asked', async () => {
  const gone = new AbortController();
  const s = server(['Hello there. ', 'hang'], ['no']);
  const out: string[] = [];
  for await (const t of talkStream([hosted, own], [], { fetchImpl: s.fetchImpl, maxTokens: 9, signal: gone.signal })) { out.push(t); gone.abort(); }
  assertEquals([out, s.asked.length], [['Hello there. '], 1]);
});
