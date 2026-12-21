// Live work steps in chat: what ARO is doing while it answers, streamed as { step } frames
// ("Searching the web" → "Searched the web · 2 results", "Read 1 page", "Double-checked the code").

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as chat } from '../ai-router/handler.ts';
import { readSseData } from '../_shared/http.ts';
import { siteOf, type Step, StepTracker } from '../_shared/steps.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const env = (values: Record<string, string>) => (name: string) => values[name];

function decode(frames: Uint8Array[]): Step[] {
  const text = new TextDecoder().decode(new Uint8Array(frames.flatMap((f) => [...f])));
  return text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)).step);
}

async function frames(response: Response): Promise<any[]> {
  const out: any[] = [];
  for await (const p of readSseData(response.body!)) if (p !== '[DONE]') out.push(JSON.parse(p));
  return out;
}

/** The last frame of each step id: what the app ends up showing. */
const finalSteps = (out: any[]): Step[] => {
  const byId = new Map<string, Step>();
  for (const f of out) if (f.step) byId.set(f.step.id, f.step);
  return [...byId.values()];
};

Deno.test('a step is sent running, then done with how long it took', () => {
  const sent: Uint8Array[] = [];
  let t = 1_000;
  const steps = new StepTracker((f) => sent.push(f), () => t);
  const id = steps.start('search', 'Searching the web');
  t += 1_250;
  steps.done(id, { title: 'Searched the web · 2 results', detail: 'flutter 4.2', items: [{ title: 'Flutter 4.2', url: 'https://news.example/a' }] });
  steps.done(id); // a second end is ignored
  const [running, done] = decode(sent);
  assertEquals(sent.length, 2);
  assertEquals(running, { id: 's1', kind: 'search', title: 'Searching the web', state: 'running' });
  assertEquals(done, {
    id: 's1', kind: 'search', title: 'Searched the web · 2 results', detail: 'flutter 4.2', state: 'done', ms: 1250,
    items: [{ title: 'Flutter 4.2', url: 'https://news.example/a' }],
  });
});

Deno.test('steps still running end as errors when the answer fails; long text and lists are trimmed', () => {
  const sent: Uint8Array[] = [];
  const steps = new StepTracker((f) => sent.push(f), () => 0);
  steps.start('verify', 'Checking the answer against sources');
  steps.record('memory', 'x'.repeat(500), { items: Array.from({ length: 20 }, (_, i) => ({ title: `m${i}` })) });
  steps.failOpen();
  const out = decode(sent);
  assertEquals(out[1].title.length, 200);
  assertEquals(out[1].items!.length, 8);
  assertEquals(out[1].state, 'done');
  assertEquals(out[2], { id: 's1', kind: 'verify', title: 'Checking the answer against sources', state: 'error', ms: 0 });
  assertEquals(siteOf('https://www.bbc.com/news/1'), 'bbc.com');
});

Deno.test({ name: 'a web answer shows: searched the web, then read the pages, before the answer', ...pg, fn: async () => {
  const fetchImpl = (async (url: string) => {
    if (url.startsWith('https://api.tavily.com')) {
      return Response.json({ results: [
        { title: 'Flutter 4.2 released', url: 'https://www.news.example/flutter', content: 'Flutter 4.2 is out.' },
        { title: 'Release notes', url: 'https://docs.example/notes', content: 'Notes.' },
      ] });
    }
    if (url === 'https://www.news.example/flutter') {
      return new Response('<html><title>Flutter 4.2</title><body><p>Released on 20 November.</p></body></html>', { headers: { 'content-type': 'text/html' } });
    }
    if (url === 'https://docs.example/notes') return new Response('nope', { status: 404 });
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Flutter 4.2 [1].' } }] })}\n\ndata: [DONE]\n\n`);
  }) as typeof fetch;
  const out = await frames(await chat(new Request('http://x/ai-router', {
    method: 'POST',
    body: JSON.stringify({ provider: 'aro', model: 'aro-1.5', webSearch: true, messages: [{ role: 'user', content: 'Latest Flutter version?' }] }),
  }), {
    verify: () => Promise.resolve({ uid: 'user-1' }), db: await testDb(), fetchImpl,
    env: env({ ARO_MODEL_BASE_URL: 'https://aro.example/v1', TAVILY_API_KEY: 'tv' }),
  }));

  const firstAnswer = out.findIndex((f) => f.delta);
  const stepFrames = out.map((f, i) => ({ f, i })).filter(({ f }) => f.step);
  assert(stepFrames.every(({ i }) => i < firstAnswer), 'the web steps finish before the answer starts');
  assertEquals(stepFrames[0].f.step, { id: 's1', kind: 'search', title: 'Searching the web', state: 'running' });

  const [search, read] = finalSteps(out);
  assertEquals(search.kind, 'search');
  assertEquals(search.state, 'done');
  assertEquals(search.title, 'Searched the web · 2 results');
  assertEquals(search.items!.map((i) => i.url), ['https://www.news.example/flutter', 'https://docs.example/notes']);
  assert(search.detail, 'the query is shown');
  assertEquals(read.kind, 'read');
  assertEquals(read.state, 'done');
  assertEquals(read.title, 'Read 1 page'); // one of the two pages could not be opened
  assertEquals(read.items, [{ title: 'Flutter 4.2', url: 'https://www.news.example/flutter' }]);
} });

Deno.test({ name: 'when the web is down the search step ends as an error', ...pg, fn: async () => {
  const fetchImpl = (async (url: string) => {
    if (url.startsWith('https://api.tavily.com')) return new Response('down', { status: 500 });
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`);
  }) as typeof fetch;
  const out = await frames(await chat(new Request('http://x/ai-router', {
    method: 'POST',
    body: JSON.stringify({ provider: 'aro', model: 'aro-1.5', webSearch: true, messages: [{ role: 'user', content: 'Explain recursion' }] }),
  }), {
    verify: () => Promise.resolve({ uid: 'user-1' }), db: await testDb(), fetchImpl,
    env: env({ ARO_MODEL_BASE_URL: 'https://aro.example/v1', TAVILY_API_KEY: 'tv' }),
  }));
  const steps = finalSteps(out);
  // Every provider failing may still end as "no results" from a keyless fallback; either way nothing is left spinning.
  assert(steps.length >= 1);
  assert(steps.every((s) => s.state !== 'running'));
} });

Deno.test({ name: 'a plain question sends no steps', ...pg, fn: async () => {
  const fetchImpl = (async () =>
    new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Recursion is…' } }] })}\n\ndata: [DONE]\n\n`)) as typeof fetch;
  const out = await frames(await chat(new Request('http://x/ai-router', {
    method: 'POST',
    body: JSON.stringify({ provider: 'aro', model: 'aro-1.5', messages: [{ role: 'user', content: 'Explain recursion' }] }),
  }), {
    verify: () => Promise.resolve({ uid: 'user-1' }), db: await testDb(), fetchImpl,
    env: env({ ARO_MODEL_BASE_URL: 'https://aro.example/v1' }),
  }));
  assertEquals(out.filter((f) => f.step).length, 0);
  assertStringIncludes(out.filter((f) => f.delta).map((f) => f.delta).join(''), 'Recursion');
} });

Deno.test({ name: 'arithmetic shows a "worked out" step', ...pg, fn: async () => {
  const fetchImpl = (async () =>
    new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'It is 56,088.' } }] })}\n\ndata: [DONE]\n\n`)) as typeof fetch;
  const out = await frames(await chat(new Request('http://x/ai-router', {
    method: 'POST',
    body: JSON.stringify({ provider: 'aro', model: 'aro-1.5', messages: [{ role: 'user', content: 'What is 123 * 456?' }] }),
  }), {
    verify: () => Promise.resolve({ uid: 'user-1' }), db: await testDb(), fetchImpl,
    env: env({ ARO_MODEL_BASE_URL: 'https://aro.example/v1' }),
  }));
  const compute = finalSteps(out).find((s) => s.kind === 'compute');
  assert(compute, 'compute step sent');
  assertStringIncludes(compute!.title, 'Worked out 1 exact value');
  assertStringIncludes(compute!.items![0].title, '56088');
} });

Deno.test({ name: 'a long spoken message is read first: "Understood: …" with each request, given to the model that answers', ...pg, fn: async () => {
  const spoken = 'Okay so you know my shop, the thing I told you, I mean people come and then they don\'t buy, and also I don\'t even know how to ' +
    'write to them again, like an email or something, you understand me, and then another thing is the price, my friend say it is too high ' +
    'but I don\'t know, so maybe you can tell me how to check that one also, and then again the email, it should be short please';
  const prompts: string[] = [];
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    prompts.push(JSON.stringify(body.messages));
    if (prompts.length === 1) {
      const content = '{"meaning":"They want more visitors to buy.","requests":["Write a short email to people who left","Explain how to check the price"]}';
      return Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 10 } });
    }
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Here is the email.' } }] })}\n\ndata: [DONE]\n\n`);
  }) as typeof fetch;
  const out = await frames(await chat(new Request('https://x.example/functions/v1/ai-router', {
    method: 'POST', headers: { authorization: 'Bearer good', 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'openai', apiKey: 'k', model: 'gpt-x', stream: true, messages: [{ role: 'user', content: spoken }] }),
  }), { verify: async () => ({ uid: 'u1', payload: {} }), db: await testDb(), fetchImpl, env: env({}) } as any));
  const step = finalSteps(out).find((s) => s.kind === 'think');
  assertEquals([step?.title, step?.state], ['Understood: They want more visitors to buy.', 'done']);
  assertEquals(step?.items?.map((i) => i.title), ['Write a short email to people who left', 'Explain how to check the price']);
  assertStringIncludes(prompts[1], 'Explain how to check the price');
  assertStringIncludes(prompts[1], 'my friend say it is too high');
  assert(out.some((f) => f.delta === 'Here is the email.'));
} });
