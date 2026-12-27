// Phase 3: the orchestrator turns requests that need background work into plans to approve.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as chat } from '../ai-router/handler.ts';
import { proposePlan, stripPlanBlocks } from '../_shared/orchestrator.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };

Deno.test('orchestrator: recognises background work, leaves questions and quick asks to chat', () => {
  const research = proposePlan('Write a detailed report on solar energy adoption in West Africa');
  assertEquals(research?.jobs[0].engine, 'research.report');
  assertEquals(proposePlan('Do deep research on electric buses in Lagos')?.jobs[0].engine, 'research.report');
  const song = proposePlan('Make an afrobeat song about sunrise in Kano');
  assertEquals(song?.jobs[0].input, { brief: 'Make an afrobeat song about sunrise in Kano', kind: 'lyrics' });
  assertStringIncludes(song!.notes[0], 'Music Studio engine is coming soon');
  assertEquals(song?.jobs.length, 3);
  const video = proposePlan('Create a 30-second cinematic video of a futuristic African city');
  assertEquals(video?.jobs[0].engine, 'video.motion');
  assertStringIncludes(video!.intro, 'rendering your video');
  const idea = proposePlan('Should I build a food delivery app for Jalingo?');
  assertEquals(idea?.jobs[0].input, { question: 'Should I build a food delivery app for Jalingo?', mode: 'idea' });
  assertEquals(proposePlan('Is there a market for solar-powered phone chargers in Kenya?')?.jobs[0].engine, 'research.report');
  for (const chatOnly of [
    'How do I make a video for YouTube?', 'What is a research report?', 'write a song about rain', 'hello there',
    'Summarise this paragraph for me please', 'Explain how to create a song', 'Do you know how to make a video?',
  ]) {
    assertEquals(proposePlan(chatOnly), null, chatOnly);
  }
});

Deno.test('orchestrator: earlier plan cards become a short note for the model', () => {
  const text = 'Here is the plan:\n\n```aro-plan\n{"plan_id":"x"}\n```';
  assertEquals(stripPlanBlocks(text), 'Here is the plan:\n\n(ARO proposed a background plan here.)');
});

function post(body: unknown): Request {
  return new Request('http://localhost/ai-router', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify(body) });
}

async function ask(db: TestDb, text: string, extra: Record<string, unknown> = {}, history: unknown[] = []) {
  const calls: any[] = [];
  const fetchImpl = (async (_u: string, init: RequestInit) => {
    calls.push(JSON.parse(String(init.body)));
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'A chat answer.' } }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  const res = await chat(post({ provider: 'aro', model: 'aro-1.5', messages: [...history, { role: 'user', content: text }], ...extra }), {
    verify: () => Promise.resolve({ uid: 'u1' }), db, fetchImpl,
    env: (n: string) => ({ ARO_MODEL_BASE_URL: 'https://aro.example/v1' } as Record<string, string>)[n],
  });
  const frames = (await res.text()).split('\n\n').filter((l) => !l.startsWith(':')).map((l) => l.replace(/^data: /, '')).filter((l) => l && l !== '[DONE]').map((l) => JSON.parse(l));
  return { frames, answer: frames.filter((f) => f.delta).map((f) => f.delta).join(''), calls };
}

Deno.test({ name: 'orchestrator: chat proposes a plan card instead of answering, without using a request', ...pg, fn: async () => {
  const db = await testDb();
  const before = await db.rpc<any>('aro_authorize', { p_user: 'u1', p_model: 'aro-1.5', p_consume: false });
  const out = await ask(db, 'Write a detailed report on solar energy adoption in West Africa', { conversationId: 'conv1' });
  assertEquals(out.calls.length, 0, 'no model call');
  const planId = out.frames.find((f) => f.plan)?.plan.id;
  assert(planId);
  assertStringIncludes(out.answer, '```aro-plan');
  assertStringIncludes(out.answer, planId);
  const plan = await db.rpc<any>('aro_job_plan_get', { p_user: 'u1', p_plan: planId });
  assertEquals(plan.state, 'proposed');
  assertEquals(plan.conversation_id, 'conv1');
  assertEquals(plan.jobs[0].state, 'waiting_for_user_approval');
  const after = await db.rpc<any>('aro_authorize', { p_user: 'u1', p_model: 'aro-1.5', p_consume: false });
  assertEquals(after.remaining, before.remaining, 'the request was given back');

  // "Answer in chat instead" sends orchestrate: false.
  const direct = await ask(db, 'Write a detailed report on solar energy adoption in West Africa', { orchestrate: false });
  assertEquals(direct.answer, 'A chat answer.');
  // Ordinary messages are answered as before; old plan cards are hidden from the model.
  const normal = await ask(db, 'Thanks! And what is the capital of Ghana?', {}, [
    { role: 'user', content: 'Write a report on solar' },
    { role: 'assistant', content: `Here is the plan:\n\n\`\`\`aro-plan\n{"plan_id":"${planId}"}\n\`\`\`` },
  ]);
  assertEquals(normal.answer, 'A chat answer.');
  const sent = normal.calls[0].messages.map((m: any) => (typeof m.content === 'string' ? m.content : '')).join('\n');
  assert(!sent.includes('aro-plan'));
  assertStringIncludes(sent, '(ARO proposed a background plan here.)');
} });

Deno.test({ name: 'orchestrator: other providers and "only my documents" mode are never turned into plans', ...pg, fn: async () => {
  const db = await testDb();
  const strict = await ask(db, 'Write a detailed report on solar energy adoption in West Africa', { knowledge: 'strict' });
  assert(!strict.answer.includes('aro-plan'));
} });

Deno.test('orchestrator: a video request split over lines (a template card) still gets a video plan', () => {
  const plan = proposePlan('Create a\nReel iphone-spatial-reel\nWarm cyclorama 3D smartphone showcase with live Dynamic Island waveforms and swipeable cards.');
  assertEquals(plan?.jobs[0].engine, 'video.motion');
  assertEquals(proposePlan('Create a list of my tasks.\nThe video call is at 3.'), null);
});
