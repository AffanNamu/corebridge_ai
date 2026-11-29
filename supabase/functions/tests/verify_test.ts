// ARO Verified answers: key claims are checked against fresh web evidence by a
// separate check; confidence comes from the verdicts by fixed rules.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { confidenceOf, verificationMarkdown, verifyAnswer, worthVerifying } from '../_shared/verify.ts';
import { handleRequest as chat } from '../ai-router/handler.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import { testDb } from './pg.ts';

const endpoint: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://aro.example/v1', apiKey: 'k', model: 'aro-1.5', servedBy: 'aro' };
const ANSWER = 'The Eiffel Tower is in Paris. It was completed in 1889. It is 500 metres tall and was designed by Gustave Eiffel\'s company for the World\'s Fair.';
const toolReply = (name: string, args: unknown) =>
  Response.json({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 't', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });

/** Fake model (claims + verdicts), fake search engine (DuckDuckGo HTML) and fake pages. */
function world(verdicts: unknown, claims = ['The Eiffel Tower is in Paris.', 'The Eiffel Tower was completed in 1889.', 'The Eiffel Tower is 500 metres tall.']) {
  const calls: any[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://aro.example/')) {
      const body = JSON.parse(String(init!.body));
      calls.push(body);
      const tool = body.tools?.[0]?.function?.name;
      if (tool === 'submit_claims') return toolReply('submit_claims', { claims });
      if (tool === 'submit_verdicts') return toolReply('submit_verdicts', verdicts);
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: ANSWER } }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    }
    if (url.includes('duckduckgo.com')) {
      return new Response(`<div class="result"><a class="result__a" href="https://en.wikipedia.org/wiki/Eiffel_Tower">Eiffel Tower - Wikipedia</a><a class="result__snippet">The Eiffel Tower in Paris was completed in 1889 and is 330 metres tall.</a></div>`, { headers: { 'content-type': 'text/html' } });
    }
    if (url.includes('wikipedia.org')) {
      return new Response('<html><title>Eiffel Tower</title><body><p>The tower is 330 metres (1,083 ft) tall. Completed 1889.</p></body></html>', { headers: { 'content-type': 'text/html' } });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

Deno.test('confidence comes from the verdicts, not from the model', () => {
  const c = (verdict: any) => ({ claim: 'x is y', verdict });
  assertEquals(confidenceOf([c('supported'), c('supported')]), 'high');
  assertEquals(confidenceOf([c('supported'), c('unclear')]), 'medium');
  assertEquals(confidenceOf([c('supported'), c('contradicted')]), 'low');
  assertEquals(confidenceOf([c('unclear'), c('unclear')]), 'low');
  assert(worthVerifying(ANSWER));
  assert(!worthVerifying('Hi!'));
  assert(!worthVerifying("I can't help with that request, sorry about it, really, I'm unable to provide this information at all here today."));
});

Deno.test('claims are checked against real sources; a wrong number is caught', async () => {
  const w = world({ verdicts: [
    { claim: 1, verdict: 'supported', source: 1 },
    { claim: 2, verdict: 'supported', source: 1 },
    { claim: 3, verdict: 'contradicted', source: 1, note: 'Sources give 330 metres.' },
  ] });
  const v = (await verifyAnswer('Tell me about the Eiffel Tower', ANSWER, { endpoints: [endpoint], web: { env: () => undefined, fetchImpl: w.fetchImpl }, fetchImpl: w.fetchImpl }))!;
  assertEquals(v.confidence, 'low');
  assertEquals(v.claims.map((c) => c.verdict), ['supported', 'supported', 'contradicted']);
  assertEquals(v.claims[2].note, 'Sources give 330 metres.');
  assertEquals(v.sources[0].url, 'https://en.wikipedia.org/wiki/Eiffel_Tower');
  const judge = w.calls.find((b) => b.tools?.[0]?.function?.name === 'submit_verdicts');
  const prompt = judge.messages.at(-1).content as string;
  assertStringIncludes(prompt, '[1] Eiffel Tower - Wikipedia');
  assertStringIncludes(prompt, '330 metres (1,083 ft) tall', 'the top page is read, not just the snippet');
  assertStringIncludes(judge.messages[0].content, 'Use ONLY the sources');

  const md = verificationMarkdown(v);
  assertStringIncludes(md, '**ARO Verified — confidence: Low** (✓ 2 supported · ✗ 1 contradicted)');
  assertStringIncludes(md, '- ✗ The Eiffel Tower is 500 metres tall. [1] — Sources give 330 metres.');
  assertStringIncludes(md, '1. [Eiffel Tower - Wikipedia](https://en.wikipedia.org/wiki/Eiffel_Tower)');
});

Deno.test('a verdict that cites no valid source counts as unclear', async () => {
  const w = world({ verdicts: [{ claim: 1, verdict: 'supported' }, { claim: 2, verdict: 'contradicted', source: 99 }, { claim: 3, verdict: 'supported', source: 1 }] });
  const v = (await verifyAnswer('q', ANSWER, { endpoints: [endpoint], web: { env: () => undefined, fetchImpl: w.fetchImpl }, fetchImpl: w.fetchImpl }))!;
  assertEquals(v.claims.map((c) => c.verdict), ['unclear', 'unclear', 'supported']);
  assertEquals(v.confidence, 'medium');
});

Deno.test('nothing factual to check, no sources, or a broken checker: the user is told honestly', async () => {
  const none = world({ verdicts: [] }, []);
  const v1 = (await verifyAnswer('Write me a poem', ANSWER, { endpoints: [endpoint], web: { env: () => undefined, fetchImpl: none.fetchImpl }, fetchImpl: none.fetchImpl }))!;
  assertStringIncludes(verificationMarkdown(v1), 'There were no factual claims to check.');

  const offline = world({ verdicts: [] });
  const noWeb = (async (input: string | URL, init?: RequestInit) => (String(input).startsWith('https://aro.example/') ? offline.fetchImpl(input as string, init) : new Response('down', { status: 503 }))) as typeof fetch;
  const v2 = (await verifyAnswer('q', ANSWER, { endpoints: [endpoint], web: { env: () => undefined, fetchImpl: noWeb }, fetchImpl: noWeb }))!;
  assertEquals(v2.confidence, 'low');
  assertStringIncludes(verificationMarkdown(v2), 'No sources could be found to check against.');

  const broken = (async () => new Response('boom', { status: 500 })) as typeof fetch;
  assertEquals(await verifyAnswer('q', ANSWER, { endpoints: [endpoint], web: { env: () => undefined, fetchImpl: broken }, fetchImpl: broken }), null);
  assertStringIncludes(verificationMarkdown(null), "couldn't be checked right now");
});

Deno.test({ name: 'chat: with Verify on, the answer streams first and the verification is added under it (never cached)', sanitizeResources: false, sanitizeOps: false, fn: async () => {
  const w = world({ verdicts: [
    { claim: 1, verdict: 'supported', source: 1 }, { claim: 2, verdict: 'supported', source: 1 }, { claim: 3, verdict: 'contradicted', source: 1, note: '330 m' },
  ] });
  const db = await testDb();
  const req = (verify: boolean) => new Request('http://localhost/ai-router', {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' },
    body: JSON.stringify({ provider: 'aro', model: 'aro-1.5', verify, messages: [{ role: 'user', content: 'Tell me about the Eiffel Tower' }] }),
  });
  const deps = { verify: () => Promise.resolve({ uid: 'u1' }), db, fetchImpl: w.fetchImpl, env: (n: string) => ({ ARO_MODEL_BASE_URL: 'https://aro.example/v1' } as Record<string, string>)[n] };
  const text = await (await chat(req(true), deps)).text();
  const answerAt = text.indexOf('It was completed in 1889');
  const verifiedAt = text.indexOf('ARO Verified — confidence: Low');
  assert(answerAt > 0 && verifiedAt > answerAt, 'answer first, then the verification');
  assertStringIncludes(text, '"verification":{"confidence":"low"');
  assertStringIncludes(text, 'Checking the answer against sources');
  assertStringIncludes(text, '"verify":true');

  w.calls.length = 0;
  await (await chat(req(false), deps)).text();
  assertEquals(w.calls.filter((b) => b.tools).length, 0, 'no verification unless asked');
} });
