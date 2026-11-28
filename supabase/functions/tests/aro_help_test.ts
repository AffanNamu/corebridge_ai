// Built-in product knowledge: questions about ARO or the app get verified help
// (and live plan data for plan questions); ordinary questions get nothing.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { formatPrice, helpBlock, matchHelp, planFacts } from '../_shared/aro_help.ts';
import { handleRequest as chat } from '../ai-router/handler.ts';
import { testDb } from './pg.ts';

const ids = (text: string) => matchHelp(text).map((a) => a.id);

Deno.test('questions about ARO and the app find the right articles', () => {
  assertEquals(ids('Who made you?'), ['identity']);
  assertEquals(ids('Are you ChatGPT?'), ['identity']);
  assert(ids('How do I upgrade to Pro?').includes('plans'));
  assert(ids('How much is the Premium plan?').includes('plans'));
  assert(ids('How many messages do I have left today?').includes('plans'));
  assertEquals(ids('What is Docs only?'), ['knowledge']);
  assertEquals(ids('How do I add files to my Knowledge Base?'), ['knowledge']);
  assertEquals(ids('How do I turn on memory?'), ['memory']);
  assertEquals(ids('What do you remember about me?'), ['memory']);
  assertEquals(ids('How do I connect GitHub to the coding agent?'), ['agent']);
  assertEquals(ids('Can I use my own Claude key?'), ['providers']);
  assertEquals(ids('Do you train on my chats?'), ['privacy']);
  assertEquals(ids('What does thinking mode do?'), ['chat']);
  assert(ids('Why is ARO so slow today?').includes('errors'));
});

Deno.test('ordinary questions get no product help', () => {
  for (const q of [
    'How much is 15% of 2400?',
    'What is the price of rice in Kano?',
    'How does computer memory work?',
    'I get an error in my app when I click login',
    'How do I hide an API key in my React code?',
    'Write a commit message for this change',
    'How do I upgrade my laptop RAM?',
    'What are the speed limits in Nigeria?',
    'How do you speak Hausa?',
    'My school projects are due Friday',
    'Is a private key safe to share?',
    'Give feedback on my essay',
    '',
  ]) assertEquals(ids(q), [], q);
});

Deno.test('live plan facts use the real prices, limits and usage', () => {
  assertEquals(formatPrice(750000, 'NGN'), '₦7,500');
  const facts = planFacts({
    plan: { id: 'free', name: 'Free', expires_at: null },
    plans: [
      { id: 'free', name: 'Free', price_minor: 0, currency: 'NGN', models: { 'aro-1.5': 50, 'aro-vision': 5 } },
      { id: 'pro', name: 'Pro', price_minor: 750000, currency: 'NGN', models: { 'aro-1.5': 500, 'aro-code': 200 } },
    ],
    models: [
      { id: 'aro-1.5', name: 'ARO 1.5', status: 'live', included: true, used_today: 7, daily_limit: 50 },
      { id: 'aro-code', name: 'ARO 1.5 · Code', status: 'preview', included: false, used_today: 0, daily_limit: null },
      { id: 'aro-vision', name: 'Vision', status: 'planned', included: true, used_today: 0, daily_limit: 5 },
    ],
  });
  assertStringIncludes(facts, "The user's current plan: Free.");
  assertStringIncludes(facts, 'Their usage today: ARO 1.5 7 of 50.');
  assert(!facts.includes('Vision 0 of 5'), 'planned capabilities are not listed as usable');
  assertStringIncludes(facts, 'Free — free: ARO 1.5 50/day, Vision (planned, not available yet) 5/day.');
  assertStringIncludes(facts, 'Pro — ₦7,500 per month: ARO 1.5 500/day, ARO 1.5 · Code 200/day.');
  assertEquals(helpBlock([]), '');
});

function post(body: unknown): Request {
  return new Request('http://localhost/ai-router', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify(body) });
}

Deno.test({ name: 'ARO chat answers app questions from verified facts and live plan data; other providers are untouched', sanitizeResources: false, sanitizeOps: false, fn: async () => {
  const db = await testDb();
  const sent: any[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  const deps = { verify: () => Promise.resolve({ uid: 'u1' }), db, fetchImpl, env: (n: string) => ({ ARO_MODEL_BASE_URL: 'https://aro.example/v1' } as Record<string, string>)[n] };

  const text = await (await chat(post({ provider: 'aro', model: 'aro-1.5', messages: [{ role: 'user', content: 'How much is the Pro plan and how many messages do I have left?' }] }), deps)).text();
  const system = sent[0].messages[0].content;
  assertStringIncludes(system, 'Verified facts about ARO AI');
  assertStringIncludes(system, 'contacts the ARO AI team');
  assertStringIncludes(system, 'Pro — ₦7,500 per month');
  assertStringIncludes(system, "The user's current plan: Free.");
  assertStringIncludes(text, '"help":["plans"]');

  sent.length = 0;
  await (await chat(post({ provider: 'aro', model: 'aro-1.5', messages: [{ role: 'user', content: 'Explain photosynthesis simply' }] }), deps)).text();
  assert(!sent[0].messages[0].content.includes('Verified facts about ARO AI'), 'no help for ordinary questions');

  sent.length = 0;
  await (await chat(post({ provider: 'openai', model: 'gpt-x', apiKey: 'sk-test', messages: [{ role: 'user', content: 'Who made you?' }] }), deps)).text();
  assert(!JSON.stringify(sent[0].messages).includes('ARO Group'), 'a Claude/ChatGPT answer is not told it is ARO');
} });
