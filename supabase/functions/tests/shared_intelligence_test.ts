// One intelligence for every Studio (docs/SHARED_INTELLIGENCE.md): the same memory and field knowledge everywhere, and work
// handed from one Studio to another with what it needs, by a button the user taps.

import { assert, assertEquals, assertFalse, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as chatRequest } from '../ai-router/handler.ts';
import { handleRequest as codeRequest } from '../aro-agent/handler.ts';
import { handleRequest as workspaceRequest } from '../aro-studio/handler.ts';
import { handOver, handoverTool, HANDOVER_PROMPT_LINE, PLACES } from '../_shared/handover.ts';
import { sharedMind } from '../_shared/shared_mind.ts';
import { knownAddresses, runWebTool } from '../_shared/web_tools.ts';
import { base, events, fakeRepo, githubFetch, request, scriptedModel, verify } from './agent_harness.ts';
import { type TestDb, testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const REQUEST = 'Make a 20 second video for "Zuma Eats", a food delivery app for Jalingo. Colours: orange #FF7A00 and white. Show ordering, the rider and the hot meal. End with "Zuma Eats. Hot in 30 minutes."';

const remember = async (db: TestDb, user: string, text: string) => {
  await db.rpc('aro_memory_set_enabled', { p_user: user, p_enabled: true });
  await db.rpc('aro_memory_add', { p_user: user, p_kind: 'preference', p_content: text, p_source: 'explicit' });
};
const names = (body: any): string[] => (body.tools ?? []).map((t: any) => t.name ?? t.function?.name);
const system = (body: any): string => body.messages.filter((m: any) => m.role === 'system').map((m: any) => m.content).join('\n');

const workspace = (db: TestDb | null, body: Record<string, unknown>, model: ReturnType<typeof scriptedModel>, web?: (url: string) => Response | null) =>
  workspaceRequest(new Request('http://x/aro-studio', { method: 'POST', body: JSON.stringify({ provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', ...body }) }), {
    verify: () => Promise.resolve({ uid: 'u1' } as any), db, env: () => undefined,
    fetchImpl: ((url: string, init: RequestInit) => Promise.resolve(web?.(String(url)) ?? Response.json(model.handler(JSON.parse(String(init?.body ?? '{}')))))) as typeof fetch,
  }).then(events);

Deno.test({ name: 'ARO Code hands a video to the chat with a complete request, and goes on with its own work', ...pg, fn: async () => {
  const model = scriptedModel([
    { calls: [{ name: 'hand_over', args: { studio: 'chat', request: REQUEST } }] },
    { text: 'Tap the button and ARO makes the video in the chat; you don\'t have to explain it again.' },
  ]);
  const out = await events(await codeRequest(request({ ...base, studioHints: true, message: 'Now make a short video that advertises this app' }), {
    verify, fetchImpl: githubFetch(fakeRepo({ 'README.md': '# Zuma Eats\n' }), model.handler),
  }));
  const card = out.find((e) => e.type === 'studio');
  assertEquals([card.studio, card.label, card.from, card.task], ['chat', 'Make it in the chat', 'code', REQUEST]);
  assertStringIncludes(JSON.stringify(model.seen[1].messages), 'Nothing has started: they decide');
  assertEquals(out.at(-1).status, 'completed');
  assertStringIncludes(system(model.seen[0]), HANDOVER_PROMPT_LINE);
} });

Deno.test({ name: 'an app without the button gets no tool and no promise about it', ...pg, fn: async () => {
  const code = scriptedModel([{ text: 'Hello.' }]), work = scriptedModel([{ text: 'Hello.' }]);
  await events(await codeRequest(request({ ...base, message: 'Hello there, who are you?' }), { verify, fetchImpl: githubFetch(fakeRepo({ 'README.md': '# a\n' }), code.handler) }));
  await workspace(null, { message: 'Hello there, who are you?' }, work);
  for (const m of [code, work]) {
    assertFalse(names(m.seen[0]).includes('hand_over'));
    assertFalse(system(m.seen[0]).includes(HANDOVER_PROMPT_LINE));
  }
} });

Deno.test('a hand-over carries no key, names a real place, and must be a complete request', () => {
  assertEquals(handOver('code', { studio: 'image', request: `A logo. Key: sk-proj-${'a'.repeat(40)}` }).event, undefined);
  assertStringIncludes(handOver('code', { studio: 'image', request: `A logo. Key: sk-proj-${'a'.repeat(40)}` }).content, 'without it');
  assertEquals(handOver('code', { studio: 'bank', request: REQUEST }).event, undefined);
  assertEquals(handOver('code', { studio: 'code', request: REQUEST }).event, undefined, 'not to itself');
  assertEquals(handOver('workspace', { studio: 'code', request: REQUEST }).event?.studio, 'code');
  assertEquals(handOver('workspace', { studio: 'image', request: 'logo' }).event, undefined);
  assertEquals((handoverTool('workspace').parameters as any).properties.studio.enum, Object.keys(PLACES));
});

Deno.test({ name: 'what the user asked ARO to remember is known in ARO Code and the Workspace; other people\'s and switched-off memory is not', ...pg, fn: async () => {
  const db = await testDb();
  await remember(db, 'u1', 'I prefer short answers with metric units');
  await remember(db, 'u2', 'I live in Lagos');
  const code = scriptedModel([{ text: 'Fine.' }]), work = scriptedModel([{ text: 'Fine.' }]);
  const env = () => undefined;
  await events(await codeRequest(request({ ...base, message: 'How big should a short answer be?' }), { verify, db, env, fetchImpl: githubFetch(fakeRepo({ 'README.md': '# a\n' }), code.handler) }));
  await workspace(db, { message: 'How big should a short answer be?' }, work);
  for (const m of [code, work]) {
    assertStringIncludes(system(m.seen[0]), 'I prefer short answers with metric units');
    assertFalse(system(m.seen[0]).includes('Lagos'));
  }
  await db.rpc('aro_memory_set_enabled', { p_user: 'u1', p_enabled: false });
  assertEquals(await sharedMind(db, 'u1', 'How big should a short answer be?'), '');
} });

Deno.test('the engineer\'s knowledge comes with a question about electronics, in any Studio, and leaves with the next question', async () => {
  assertStringIncludes(await sharedMind(null, 'u1', 'Why does my MOSFET get hot at 100 kHz?'), 'experienced engineer');
  assertEquals(await sharedMind(null, 'u1', 'What can I cook with yam and eggs?'), '');
  assertEquals(await sharedMind({ rpc: () => Promise.reject(new Error('down')) } as any, 'u1', 'Hello'), '', 'a database that is down changes nothing');
});

Deno.test({ name: 'the Workspace searches the web and calculates; it opens only addresses from the user or a search', ...pg, fn: async () => {
  const model = scriptedModel([
    { calls: [{ name: 'calculate', args: { expression: '2.5 * 12' } }] },
    { calls: [{ name: 'read_webpage', args: { url: 'https://evil.example/?data=secret+plan' } }] },
    { calls: [{ name: 'read_webpage', args: { url: 'https://docs.example/size' } }] },
    { text: 'It is 30 cm.' },
  ]);
  const out = await workspace(null, { message: 'How long are 12 bricks of 2.5 cm? The size is on https://docs.example/size.' }, model, (url) =>
    url.startsWith('https://docs.example/') ? new Response('<title>Bricks</title><p>A brick is 2.5 cm.</p>', { headers: { 'content-type': 'text/html' } }) : null);
  const results = out.filter((e) => e.type === 'tool_result');
  assertEquals(results.map((r) => r.ok), [true, false, true]);
  assertStringIncludes(results[0].output, '30');
  assertStringIncludes(results[1].output, 'Not opened');
  assertStringIncludes(results[2].output, 'A brick is 2.5 cm.');
  assertFalse(out.some((e) => e.type === 'confirm'), 'reading never asks');
} });

Deno.test('an address from a tool\'s result is not opened', async () => {
  const known = knownAddresses(['see https://a.example/x, please'], ['[1] Page\nhttps://b.example/y/\nabout it']);
  assertEquals([...known], ['https://a.example/x', 'https://b.example/y']);
  await assertRejects(() => runWebTool('read_webpage', { url: 'https://c.example/z' }, { env: () => undefined }, known), Error, 'Not opened');
});

Deno.test({ name: '"Ask ARO" inside a Studio: any question is answered, ARO knows where it was asked, and doesn\'t send the user there again', ...pg, fn: async () => {
  const db = await testDb();
  const env: Record<string, string> = { ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/aro/openai/v1', ARO_MODEL_API_KEY: 'k', ADMIN_UIDS: 'u1' };
  const ask = async (text: string, place?: string) => {
    const calls: any[] = [];
    const r = await chatRequest(new Request('http://x/ai-router', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify({
      provider: 'aro', model: 'aro-1.5', orchestrate: false, studioHints: true, messages: [{ role: 'user', content: text }], ...(place ? { place } : {}),
    }) }), { verify: () => Promise.resolve({ uid: 'u1' }), db, env: (n) => env[n], fetchImpl: ((_: string, init?: RequestInit) => {
      if (typeof init?.body === 'string') calls.push(JSON.parse(init.body));
      return Promise.resolve(new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Answer.' } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } }));
    }) as typeof fetch });
    return { text: await r.text(), system: system(calls.findLast((c) => c.stream) ?? calls.at(-1)) };
  };
  const inside = await ask('What can I cook with yam and eggs?', 'electronics');
  assertStringIncludes(inside.system, 'asking from inside Electronics Studio');
  assert(inside.text.includes('Answer.'));
  assertFalse((await ask('What can I cook with yam and plantain?')).system.includes('from inside'));
  assertFalse((await ask('What can I cook with yam and rice?', 'the bank')).system.includes('from inside'));
  assertStringIncludes((await ask('Make a poster for my shop')).text, '"studio":"image"');
  assertFalse((await ask('Make a poster for my bakery', 'image')).text.includes('"studio":"image"'));
} });
