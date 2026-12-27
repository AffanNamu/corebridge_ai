// ARO stays one general assistant with specialised skills (docs/GENERAL_INTELLIGENCE.md). The numbers are those of the
// acceptance tests in the specification, section 12. These check what ARO's code decides and what the model is given; how
// well a model then answers is not something a test with a scripted model can show.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as chatRequest } from '../ai-router/handler.ts';
import { handleRequest as codeRequest } from '../aro-agent/handler.ts';
import { systemPrompt as workspacePrompt } from '../aro-studio/handler.ts';
import { routeAroModel } from '../_shared/aro.ts';
import { aboutElectronics, designRequest } from '../_shared/electronics/ask.ts';
import { ONE_ASSISTANT_RULE, SIDE_QUESTION_RULE } from '../_shared/one_assistant.ts';
import { base, events, fakeRepo, githubFetch, PLAN, request, scriptedModel, verify } from './agent_harness.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };

const route = (text: string, picture = false) => routeAroModel([{ role: 'user', content: text }], picture).model;

Deno.test('1, 2, 9: everyday questions stay general, a food photo goes to vision, hard engineering to the reasoning capability', () => {
  for (const t of ['What should I cook tonight with rice and chicken?', 'Write an email to my boss about being sick', 'My laptop is slow, what can I do?', 'Is it healthy to eat eggs every day?', 'What is the weather in Abuja?']) {
    assertEquals([route(t), aboutElectronics(t), designRequest(t)], ['aro-1.5', null, null], t);
  }
  assertEquals(route('What is in this plate?', true), 'aro-vision');
  assertEquals(route('Which resistor do I need for a blue LED on 5 V?'), 'aro-1.5', 'a simple question needs no larger model');
  for (const t of ['Derive the transfer function of a second order Sallen-Key low-pass filter', 'Calculate the power loss in a buck converter with 12 V in, 3.3 V at 5 A out', 'Compare FinFET and planar transistors at 7 nm', 'Design an NPU with 8x8 int8 MACs']) {
    assertEquals(route(t), 'aro-research', t);
  }
});

Deno.test('3, 4: electronics is recognised, and hardware code goes to the coding capability', () => {
  assertEquals([aboutElectronics('Why does my MOSFET get hot at 100 kHz?'), aboutElectronics('What is a systolic array?')], ['circuit', 'logic']);
  for (const t of ['Write a Verilog module for a round-robin arbiter', 'Explain how to fix hold violations in RTL', 'Write a test bench for my FIFO']) assertEquals(route(t), 'aro-code', t);
  // Software about hardware is software.
  assertEquals(route('write a python script that calculates resistor values'), 'aro-code');
});

Deno.test('chips that run AI are chip designs; chips to eat and kitchen machines are not', () => {
  for (const t of ['design a chip for AI', 'Build me a chip that can run a small neural network', 'Design an NPU with 8x8 int8 MACs', 'I want to design my own processor', 'create a matrix accelerator for int8 numbers']) assertEquals(designRequest(t), 'logic', t);
  for (const t of ['make me a plantain chips recipe', 'Design a poster for my fish and chips shop', 'build a payment processor app', 'I need a food processor for my kitchen', 'make a chocolate chip cookie', 'Create a word processor in Python', 'print my phone case with TPU filament', 'design an app that controls my AI chip', 'Make a flyer about a chip design course']) {
    assertEquals(designRequest(t), null, t);
  }
  assertEquals(designRequest('Calculate the power loss in a buck converter with 12 V in, 3.3 V at 5 A out'), null, 'a calculation is answered in the chat');
});

Deno.test({ name: '5, 7, 8, 10, 11: chip, dinner, and back to the chip in one chat', ...pg, fn: async () => {
  const db = await testDb();
  const env: Record<string, string> = { ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/aro/openai/v1', ARO_MODEL_API_KEY: 'rp-aro-secret', ADMIN_UIDS: 'u1' };
  const chat = async (texts: string[], extra: Record<string, unknown> = {}) => {
    const calls: any[] = [];
    const fetchImpl = ((_: string | URL | Request, init?: RequestInit) => {
      if (typeof init?.body === 'string') calls.push(JSON.parse(init.body));
      return Promise.resolve(new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'My answer.' } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } }));
    }) as typeof fetch;
    const r = await chatRequest(new Request('http://x/ai-router', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify({
      provider: 'aro', model: 'aro-1.5', messages: texts.map((t, i) => ({ role: i % 2 ? 'assistant' : 'user', content: t })), ...extra,
    }) }), { verify: () => Promise.resolve({ uid: 'u1' }), db, env: (n) => env[n], fetchImpl });
    await r.text();
    const last = calls.findLast((c) => c.stream) ?? calls.at(-1);
    return { system: last.messages.filter((m: any) => m.role === 'system').map((m: any) => m.content).join('\n'), all: JSON.stringify(last.messages) };
  };
  const chip = ['Explain the pipeline of my 4x4 systolic array in Verilog', 'It has a depth of 9 cycles and runs at 110 MHz.'];
  const one = await chat(chip.slice(0, 1));
  assertStringIncludes(one.system, 'This message is about digital or chip design.');
  assertStringIncludes(one.system, 'Nothing was simulated, measured or synthesised for this answer');
  // 10: what no tool here does is said, and it follows what is switched on.
  assertStringIncludes(one.system, 'ARO can also make a circuit board in the background');
  assertStringIncludes(one.system, 'ARO can also draw a finished digital design as silicon');
  assertStringIncludes(one.system, "ARO can't make boards of four or more layers, analogue chip layouts");
  await db.sql("update aro_engines set status = 'off' where id in ('electronics.board', 'electronics.chip')");
  const off = await chat(['Explain hold violations in my Verilog pipeline']); // another question: the same one is answered from the cache
  assertStringIncludes(off.system, "ARO can't make board layouts, Gerber or GDSII files, run VHDL");
  assertFalse(/ARO can also (make a circuit board|draw a finished)/.test(off.system));
  // Dinner: no engineer's instructions, and the rule against "that is off topic".
  const dinner = [...chip, 'What can I cook with yam and eggs?'];
  const two = await chat(dinner);
  assertFalse(two.system.includes('This message is about'));
  assertStringIncludes(two.system, ONE_ASSISTANT_RULE);
  // Back: the instructions return, and the project's figures are still in the conversation.
  const three = await chat([...dinner, 'Fried yam with egg sauce.', 'Back to the systolic array: how many cycles was it?']);
  assertStringIncludes(three.system, 'This message is about digital or chip design.');
  assertStringIncludes(three.all, 'depth of 9 cycles and runs at 110 MHz');
  // Answers from the user's own documents only stay that way.
  assertFalse((await chat(['hello there'], { knowledge: 'strict' }).catch(() => ({ system: '' }))).system.includes(ONE_ASSISTANT_RULE));
} });

Deno.test('7, 11: a question about dinner in the middle of a code job is answered, and the job waits without nagging', async () => {
  const model = scriptedModel([
    { text: 'Starting.', calls: [{ ...PLAN, args: { goal: 'Build the shop', complexity: 'large', steps: ['Pages', 'Cart', 'Payment', 'Tests'].map((title, i) => ({ title, status: i ? 'pending' : 'in_progress' })) } }] },
    { text: 'Which payment company do you want?' },
    { text: 'Fry the yam, then make an egg sauce with tomato and pepper.' },
  ]);
  const deps = { verify, fetchImpl: githubFetch(fakeRepo({ 'README.md': '# shop\n' }), model.handler) };
  let out = await events(await codeRequest(request({ ...base, message: 'Build the shop' }), deps));
  const ask = out.find((e) => e.type === 'question');
  let state = out.findLast((e) => e.type === 'state')!.state;
  if (ask) { // a large plan is approved first
    out = await events(await codeRequest(request({ ...base, continue: true, state, answer: { id: ask.id, choice: ask.options[0].label } }), deps));
    state = out.findLast((e) => e.type === 'state')!.state;
  }
  const before = model.seen.length;
  out = await events(await codeRequest(request({ ...base, state, message: 'What can I cook with yam and eggs?' }), deps));
  assertEquals(out.filter((e) => e.type === 'text').map((e) => e.text), ['Fry the yam, then make an egg sauce with tomato and pepper.']);
  assertEquals(model.seen.length, before + 1, 'not sent back to its plan');
  const kept = out.findLast((e) => e.type === 'state')!.state;
  assertEquals(kept.plan.steps.length, 4, 'the plan is still there to go on with');
  assertStringIncludes(JSON.stringify(model.seen.at(-1)), SIDE_QUESTION_RULE.slice(0, 60));
  assertStringIncludes(workspacePrompt([], []), ONE_ASSISTANT_RULE);
  assert(workspacePrompt([], []).includes(SIDE_QUESTION_RULE));
});
