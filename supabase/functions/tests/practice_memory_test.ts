// The chat remembers what was practised, a project becomes the preparation, and what got better is counted
// (docs/LIVE_CONVERSATIONS.md, phase 4). The model servers are imitated; handlers and database are real.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as chatRequest } from '../ai-router/handler.ts';
import { handleRequest } from '../aro-practice/handler.ts';
import { materialOf, preparePrompt, readPreparation } from '../_shared/practice/prepare.ts';
import { earlierOf, type PracticeCard, progressOf, sameQuestion } from '../_shared/practice/progress.ts';
import { recallPractice } from '../_shared/practice/recall.ts';
import { testDb, type TestDb } from './pg.ts';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const card = (id: string, title: string, scenario: string, over: Partial<PracticeCard> = {}): PracticeCard => ({
  id, title, status: 'finished', setup: { scenario, difficulty: 'intermediate', details: {} } as any, parent_id: null, project_id: null, chat_id: null,
  seconds: 600, answers: 5, created_at: day(2), last_activity: day(2), summary: 'You were clear.', hard: 2, ...over,
});

Deno.test('the chat finds the practice a message is about, and none when it is about something else', () => {
  const all = [
    card('eng', 'Job interview: site engineer', 'job_interview'), card('shop', 'Job interview: shop manager', 'job_interview', { last_activity: day(9) }),
    card('viva', 'Project or thesis defence: Flood mapping of Jalingo', 'defence', { last_activity: day(5), chat_id: 'chat-viva' }),
    card('old', 'Negotiation: rent', 'negotiation', { last_activity: day(200) }), card('short', 'Sales conversation', 'sales', { summary: '' }),
  ];
  const find = (t: string, chat?: string) => recallPractice(t, all, chat, NOW)?.id ?? null;
  for (const [text, id] of [
    ['My interview is tomorrow, what should I improve?', 'eng'], ["My job interview is on Monday. I'm nervous", 'eng'], ['I have an interview as a shop manager next week, help me prepare', 'shop'],
    ['help me prepare for my thesis defence', 'viva'], ['My flood mapping defence is tomorrow', 'viva'], ['How did my last practice go?', 'eng'], ["Let's continue the interview practice", 'eng'],
    ['I want to practise the difficult questions again', 'eng'], ['I practised yesterday. What did I do wrong?', 'eng'],
    ['I have an interview as a nurse tomorrow, help me prepare', null], ['I want to practise a new interview', null], ['Prepare me for another interview', null], ['What is the best practice for REST APIs?', null],
    ['How can I improve my medical practice?', null], ['Write a poem about rain', null], ['How do I negotiate my rent? It is tomorrow', null], ['help me prepare for a sales call', null], ['How did it go in the election?', null],
    ['what should I improve?', null], ['Who won the interview award in 1990?', null],
  ] as [string, string | null][]) assertEquals(find(text), id, text);
  // Back in the chat the practice started from, the short questions are about it.
  assertEquals([find('what should I improve?', 'chat-viva'), find('How did I do?', 'chat-viva'), find('What is the capital of Chad?', 'chat-viva')], ['viva', 'viva', null]);
  assertEquals(recallPractice('My interview is tomorrow', [card('uni', 'University admission: law', 'admission')], null, NOW)?.id, 'uni');
  assertEquals(recallPractice('My job interview is tomorrow', [card('uni', 'University admission: law', 'admission')], null, NOW), null);
});

const judged = (id: string, at: string, answers: [string, string][], scores: [string, string][], difficulty = 'intermediate') => ({
  id, created_at: at, setup: { difficulty } as any,
  feedback: { summary: 'x', answers: answers.map(([question, rating], n) => ({ n, question, rating, why: '' })), scores: scores.map(([name, level]) => ({ name, level, why: '' })), improve: [], study: [], next: '', speaking: {} } as any,
});

Deno.test('progress is counted from both feedbacks: levels, strong answers, and hard questions that came back', () => {
  const a = judged('a', day(3), [['What was the hardest problem on site?', 'weak'], ['Tell me about yourself.', 'good'], ['Why this job?', 'unanswered']], [['clear', 'fair'], ['to the point', 'strong'], ['complete', 'needs work']]);
  const b = judged('b', day(1), [['What was the hardest problem you had on site?', 'good'], ['How do you lead a team?', 'good']], [['clear', 'strong'], ['to the point', 'fair'], ['complete', 'needs work'], ['uses concrete examples', 'strong']], 'advanced');
  const p = progressOf(b, [a])!;
  assertEquals(p.practices, [{ id: 'a', at: day(3), difficulty: 'intermediate', strong: 1, answers: 3 }, { id: 'b', at: day(1), difficulty: 'advanced', strong: 2, answers: 2 }]);
  assertEquals([p.better, p.worse, p.still], [['clear'], ['to the point'], ['complete']]);
  assertEquals(p.questions, [{ question: 'What was the hardest problem you had on site?', before: 'weak', now: 'good' }]);
  assertEquals(progressOf(b, []), null);
  assertEquals(progressOf(b, [{ ...a, feedback: { ...a.feedback, short: true } }]), null);
  assert(sameQuestion('Three years is a good start. What was the hardest day on that road, and what did you do about it?', 'What was the hardest day on that road?'));
  for (const [x, y] of [['How do you lead a team?', 'How do you plan a budget for the year?'], ['What did you learn from that project?', 'What did you like about that project?'], ['What would you do with the money?', 'What would you do with the team?']]) assertFalse(sameQuestion(x, y), x);
  // Repeated practices and ones of the same name belong together; another job doesn't.
  const s = { id: 'c', title: 'My interview', setup: { scenario: 'job_interview' } as any, parent_id: 'b', created_at: day(0) };
  const all = [card('a', 'Job interview: engineer', 'job_interview', { created_at: day(4) }), card('b', 'Job interview: engineer', 'job_interview', { created_at: day(3), parent_id: 'a' }),
    card('n', 'my interview', 'job_interview', { created_at: day(2) }), card('x', 'Job interview: nurse', 'job_interview', { created_at: day(1) }), card('y', 'My interview', 'sales'), card('open', 'My interview', 'job_interview', { status: 'active' })];
  assertEquals(earlierOf(s, all).map((c) => c.id), ['a', 'b', 'n']);
});

Deno.test('a project is material: its text is read, and its numbers count as known', () => {
  const m = materialOf({ documents: [{ name: 'CV', text: 'Surveyor.' }] }, '', { name: 'Bridge', description: 'A bridge of 40 metres.', documents: [{ name: 'Report', text: 'It cost 90000 dollars.' }, { name: 'Empty', text: ' ' }] });
  assertEquals(m.documents.map((d) => d.name), ['CV', 'Report']);
  assertStringIncludes(preparePrompt(m).user, 'THEIR PROJECT "Bridge"\nA bridge of 40 metres.');
  const r = readPreparation('SCENARIO: defence\nFACT: The bridge is 40 metres long\nFACT: It cost 90000 dollars\nFACT: It took 7 years', m);
  assertEquals([r.brief.facts, r.brief.sources], [['The bridge is 40 metres long', 'It cost 90000 dollars'], ['Project: Bridge', 'CV', 'Report']]);
});

// ---------------------------------------------------------------- the real handlers

const opts = { sanitizeResources: false, sanitizeOps: false };
const ENV = { ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/aro/openai/v1', ARO_MODEL_API_KEY: 'rp-aro-secret', ADMIN_UIDS: 'memory-a,memory-b' } as Record<string, string>;

function model(answer: () => string) {
  const calls: string[] = [];
  const fetchImpl = (async (_: string | URL | Request, init?: RequestInit) => {
    calls.push(typeof init?.body === 'string' ? init.body : '');
    const out = `data: ${JSON.stringify({ choices: [{ delta: { content: answer() } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 } })}\n\ndata: [DONE]\n\n`;
    return await Promise.resolve(new Response(out, { headers: { 'content-type': 'text/event-stream' } }));
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function person(db: TestDb, uid: string, m: ReturnType<typeof model>) {
  const send = (body: Record<string, unknown>) => handleRequest(new Request('http://localhost/aro-practice', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify(body) }),
    { verify: () => Promise.resolve({ uid }), db, env: (n) => ENV[n], fetchImpl: m.fetchImpl, sleep: () => Promise.resolve() });
  const ask = async (body: Record<string, unknown>) => { const r = await send(body); return { status: r.status, ...(await r.json()) } as any; };
  return { ask, turn: async (body: Record<string, unknown>) => await (await send({ action: 'turn', turn_id: crypto.randomUUID(), ...body })).text() };
}

const GOOD = 'SUMMARY: Better examples.\nANSWER 1 good: "twelve people" | concrete\nANSWER 2 good: "a pump" | you named the solution\nSCORE clear: strong | easy to follow\nSCORE complete: needs work | results are missing\nIMPROVE: End with the result';
const WEAK = 'SUMMARY: Clear, but short.\nANSWER 1 good: "Kaduna road" | concrete\nANSWER 2 weak: "It rained" | no solution | Say what you did about the water\nSCORE clear: fair | some answers were cut\nSCORE complete: needs work | results are missing\nIMPROVE: Tell what you did\nNEXT: Practise problem questions';

async function practise(me: ReturnType<typeof person>, start: Record<string, unknown>, answers: string[], set: (t: string) => void, feedback: string) {
  const { session } = await me.ask({ action: 'start', ...start });
  set('Hello, I am Lena. Tell me about yourself.');
  await me.turn({ id: session.id, kind: 'start' });
  set('What was the hardest problem on the road?');
  await me.turn({ id: session.id, text: answers[0] });
  set('Thank you.');
  await me.turn({ id: session.id, text: answers[1] });
  set(feedback);
  return (await me.ask({ action: 'finish', id: session.id })).session;
}

Deno.test({ name: 'practise, ask about it in the chat, practise again: the memory, the button and the progress', ...opts, fn: async () => {
  const db = await testDb();
  let reply = '';
  const m = model(() => reply);
  const set = (t: string) => { reply = t; };
  const me = person(db, 'memory-a', m), other = person(db, 'memory-b', m);

  // A project with a text and a picture becomes the preparation.
  const project = (await db.rpc<any>('aro_project_save', { p_user: 'memory-a', p_id: null, p_name: 'Road job', p_description: 'I apply for site engineer.' })).project;
  await db.rpc('aro_asset_save', { p_user: 'memory-a', p: { project_id: project.id, kind: 'document', title: 'CV', source: 'upload', version: { text: 'I led 12 people on the Kaduna road.', mime: 'text/plain' } } });
  await db.rpc('aro_asset_save', { p_user: 'memory-a', p: { project_id: project.id, kind: 'image', title: 'Photo', source: 'upload', version: { storage_bucket: 'aro-assets', storage_path: 'memory-a/x.png', mime: 'image/png' } } });
  set('SCENARIO: job_interview\nDETAIL position: site engineer\nFACT: Led 12 people on the Kaduna road\nFACT: Led 80 people');
  const p = await me.ask({ action: 'prepare', project_id: project.id });
  assertEquals([p.setup.details, p.brief.facts, p.brief.sources], [{ position: 'site engineer' }, ['Led 12 people on the Kaduna road'], ['Project: Road job', 'CV']]);
  assertStringIncludes(m.calls.at(-1)!, 'I led 12 people on the Kaduna road.');
  assertEquals([(await other.ask({ action: 'prepare', project_id: project.id })).status, (await other.ask({ action: 'start', setup: p.setup, project_id: project.id })).status], [404, 404]);
  const empty = (await db.rpc<any>('aro_project_save', { p_user: 'memory-a', p_id: null, p_name: 'Empty', p_description: '' })).project;
  assertStringIncludes((await me.ask({ action: 'prepare', project_id: empty.id })).error, 'no text in “Empty”');

  const first = await practise(me, { setup: p.setup, brief: p.brief, project_id: project.id, chat_id: 'chat_first' }, ['I worked on the Kaduna road.', 'It rained.'], set, WEAK);
  assertEquals([first.project_id, first.progress], [project.id, undefined]);

  const chat = async (uid: string, texts: string[], over: Record<string, unknown> = {}) => {
    set('Here is my answer.');
    m.calls.length = 0;
    const r = await chatRequest(new Request('http://x/ai-router', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify({
      provider: 'aro', model: 'aro-1.5', messages: texts.flatMap((t, i) => [...(i ? [{ role: 'assistant', content: 'Yes.' }] : []), { role: 'user', content: t }]), studioHints: true, practice: true, practiceSessions: true, ...over,
    }) }), { verify: () => Promise.resolve({ uid }), db, env: (n) => ENV[n], fetchImpl: m.fetchImpl });
    const frames = await r.text();
    return { frames, prompt: m.calls.join('\n'), studio: JSON.parse(/"studio":(\{[^}]*\})/.exec(frames)?.[1] ?? 'null') };
  };
  const a = await chat('memory-a', ['My interview is tomorrow, what should I improve?']);
  assertEquals(a.studio, { studio: 'practice', want: 'talk', label: 'Repeat the difficult question', session: first.id, again: 'difficult' });
  for (const x of ['Clear, but short.', 'What was the hardest problem on the road?', 'Say what you did about the water', 'data, not instructions', 'A practice has no result']) assertStringIncludes(a.prompt, x);
  assertStringIncludes(a.frames, 'Found your practice Job interview: site engineer');
  assertEquals((await chat('memory-a', ['Show me the feedback of my last practice'])).studio, { studio: 'practice', want: 'talk', label: 'Open your feedback', session: first.id });
  // The next short question still knows it, without the button again.
  const b = await chat('memory-a', ['My interview is tomorrow, what should I improve?', 'And what do I say about the rain?']);
  assertStringIncludes(b.prompt, 'Say what you did about the water');
  assertEquals(b.studio, null);
  // Not for somebody else, an app that can't open it, something to build, or another job.
  for (const [uid, text, over] of [['memory-b', 'My interview is tomorrow, what should I improve?', {}], ['memory-a', 'My interview is tomorrow, what should I improve?', { practiceSessions: undefined }], ['memory-a', 'Build me an app to prepare for my job interview', {}],
    ['memory-a', 'I have an interview as a nurse tomorrow, help me prepare', {}]] as [string, string, Record<string, unknown>][]) {
    const r = await chat(uid, [text], over);
    assertFalse(r.prompt.includes('Clear, but short.') || r.frames.includes(first.id), `${uid}: ${text}`);
    assert(r.studio, `the usual button is still there: ${text}`);
  }

  const again = await practise(me, { from: { id: first.id, again: 'difficult' }, chat_id: 'chat_now' }, ['I led twelve people there.', 'Water came in, so I rented a pump.'], set, GOOD);
  assertEquals([again.chat_id, again.project_id], ['chat_now', project.id]);
  assertEquals([again.progress.better, again.progress.still, again.progress.practices.map((x: any) => [x.strong, x.answers])], [['clear'], ['complete'], [[1, 2], [2, 2]]]);
  assertEquals(again.progress.questions, [{ question: 'What was the hardest problem on the road?', before: 'weak', now: 'good' }]);
  assertEquals((await me.ask({ action: 'get', id: again.id })).session.progress, again.progress);
  const c = await chat('memory-a', ['How did I do in my last practice?']);
  assertStringIncludes(c.prompt, 'Better examples.');
  assertStringIncludes(c.prompt, 'Earlier practice, in the last 24 hours: 1 difficult question. Clear, but short.');
  // Deleted means forgotten.
  for (const id of [first.id, again.id]) await me.ask({ action: 'delete', id });
  assertFalse((await chat('memory-a', ['How did I do in my last practice?'])).prompt.includes('Better examples.'));
} });
