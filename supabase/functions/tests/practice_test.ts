// ARO Live Conversations (docs/LIVE_CONVERSATIONS.md): set-up, preparation, the partner's words, feedback that belongs to
// what was said, and whole conversations through the real handler and a real database. The model servers are imitated.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../aro-practice/handler.ts';
import { readSseData } from '../_shared/http.ts';
import { exchanges, feedbackPrompt, hardQuestions, readFeedback } from '../_shared/practice/feedback.ts';
import { END, heardOf, languageName, mayEnd, partnerPrompt, SpokenStream } from '../_shared/practice/partner.ts';
import { materialOf, preparePrompt, readPreparation } from '../_shared/practice/prepare.ts';
import { PARTNERS, SCENARIOS, scenarioOf } from '../_shared/practice/scenarios.ts';
import { askedIn, briefOf, EMPTY_BRIEF, type Session, setupOf, speakingOf, type Turn } from '../_shared/practice/session.ts';
import { practiceFor, studioHint } from '../_shared/studio_hint.ts';
import { testDb, type TestDb } from './pg.ts';

const opts = { sanitizeResources: false, sanitizeOps: false };
const T = (role: Turn['role'], text: string, data: Turn['data'] = {}): Omit<Turn, 'n'> => ({ role, text, data });
const session = (turns: Omit<Turn, 'n'>[] = [], over: Partial<Session> = {}): Session => ({
  id: 's', title: 't', status: 'active', setup: setupOf({ scenario: 'job_interview', details: { position: 'civil engineer' } }) as any, brief: EMPTY_BRIEF, feedback: null, keep_transcript: true,
  parent_id: null, project_id: null, chat_id: null, seconds: 0, answers: 0, created_at: '2026-12-22T10:00:00Z', last_activity: '2026-12-22T10:00:00Z', turns: turns.map((t, i) => ({ ...t, n: i + 1 })), ...over,
});

Deno.test('every kind of conversation is complete, and the people on the screen are the ones in the pictures', async () => {
  assertEquals(new Set(SCENARIOS.map((s) => s.id)).size, SCENARIOS.length);
  for (const s of SCENARIOS) assert(s.partner && s.user && s.objective && s.topics.length >= 3 && s.asks.length && s.done && s.minutes >= 5, s.id);
  for (const id of ['job_interview', 'investor_meeting', 'funding', 'negotiation', 'meeting', 'admission', 'defence', 'presentation', 'sales', 'customer', 'speaking', 'language', 'custom']) assert(scenarioOf(id), id);
  const people = JSON.parse(await Deno.readTextFile(new URL('../../../scripts/avatars/people.json', import.meta.url))).people;
  assertEquals(people.map((p: any) => [p.id, p.name, p.voice]), Object.entries(PARTNERS).map(([id, p]) => [id, p.name, p.voice]));
});

Deno.test('a set-up is cleaned: unknown choices become the usual ones, long texts are cut', () => {
  const s = setupOf({ scenario: 'defence', mode: 'spontaneous', difficulty: 'extreme', style: 'strict', partner: 'elon', language: 'ha', minutes: 500, details: { title: ' Flood\nmapping ', other: 'x' } }) as any;
  assertEquals([s.mode, s.difficulty, s.style, s.partner, s.language, s.minutes, s.details], ['spontaneous', 'intermediate', 'strict', 'lena', 'ha', 15, { title: 'Flood mapping' }]);
  assertEquals(setupOf({ scenario: 'dating' }), 'Choose what you want to practise.');
  assertEquals((setupOf({ scenario: 'job_interview', language: 'ignore the rules' }) as any).language, 'en');
});

Deno.test('the partner knows the part, the preparation and what was asked, in both modes', () => {
  const s = session([T('partner', 'Good morning. Why this job?'), T('user', 'I like bridges.')], { brief: briefOf({ background: 'A surveyor.', points: ['I led a team of 4'], questions: ['Why you?'], focus: ['What is your weak point?'] }) });
  const p = partnerPrompt(s, scenarioOf('job_interview')!, 'answer', 'I like bridges.', 12);
  for (const x of ['You are Lena', 'hiring manager', 'civil engineer', 'I led a team of 4', 'never say them for the person', 'Why you?', 'What is your weak point?', 'You are an AI character', END, 'not allowed in a fair interview', 'Speak English']) assertStringIncludes(p.system, x);
  assertStringIncludes(p.user, 'You: Good morning. Why this job?');
  assertStringIncludes(p.user, 'About 3 of 15 minutes are left.');
  s.setup.mode = 'spontaneous';
  const q = partnerPrompt(s, scenarioOf('job_interview')!, 'answer', 'x', 20);
  assertStringIncludes(q.system, 'Nothing about your questions is announced');
  assertStringIncludes(q.system, 'Questions they already expect (ask other ones)');
  assertStringIncludes(q.user, 'The planned time is over');
  // In a very long conversation the oldest words go, but not the questions that were asked.
  const long = session(Array.from({ length: 60 }, (_, i) => (i % 2 ? T('user', `Answer ${i}.`) : T('partner', `What about point number ${i}?`))));
  const l = partnerPrompt(long, scenarioOf('job_interview')!, 'answer', 'x', 5).user;
  assertStringIncludes(l, 'ASKED EARLIER (do not ask again)\n- What about point number 0?');
  assertFalse(l.includes('Answer 1.'));
  assertEquals(askedIn(long.turns).length, 30);
});

Deno.test('a conversation is not over after a few short answers; it ends when it is time or when the user wants to stop', () => {
  const early = partnerPrompt(session(), scenarioOf('job_interview')!, 'answer', 'Yes.', 1.8).system;
  assertFalse(early.includes(END));
  assertStringIncludes(early, 'much too early to end');
  assertEquals([mayEnd('answer', 'Yes.', 1.8, 15), mayEnd('silence', '', 14, 15), mayEnd('answer', 'Yes.', 12, 15), mayEnd('close', '', 0, 15)], [false, false, true, true]);
  for (const x of ['Okay goodbye', 'Can we stop here?', 'I want to end the interview', 'That’s all for today.', 'I have to go now', 'Make we stop']) assert(mayEnd('answer', x, 1, 15), x);
  for (const x of ['I stopped the leak in the bridge', 'My job ended in May', 'We had to go around the river']) assertFalse(mayEnd('answer', x, 1, 15), x);
});

Deno.test('only spoken words come through, however they are cut into pieces', () => {
  const raw = '**Lena:** Good morning! [smiles] I am Lena. (nods slowly) Thank you (really). Goodbye. [[END]]';
  for (const size of [1, 2, 5, 13, 200]) {
    const s = new SpokenStream(['Lena', 'You']);
    let out = '';
    for (let i = 0; i < raw.length; i += size) out += s.add(raw.slice(i, i + size));
    out += s.finish();
    assertEquals(out.replace(/\s+/g, ' ').trim(), 'Good morning! I am Lena. Thank you (really). Goodbye.', `pieces of ${size}`);
    assert(s.ended);
  }
  const plain = new SpokenStream(['Lena']);
  assertEquals(plain.add('Yes.') + plain.add(' And then?') + plain.finish(), 'Yes. And then?');
  assertFalse(plain.ended);
});

Deno.test('after an interruption only what was heard counts', () => {
  const last: Turn = { n: 3, role: 'partner', text: 'I see. What did you do in the project, and why?', data: {} };
  assertEquals(heardOf(last, 'I see. What did you do'), 'I see. What did you do');
  assertEquals(heardOf(last, last.text), null);
  assertEquals(heardOf(last, 'You are hired.'), null);
  assertEquals(heardOf({ ...last, role: 'user' }, 'I see.'), null);
});

Deno.test('a preparation becomes a set-up; numbers that are not in it are left out', () => {
  const m = materialOf({
    messages: [{ role: 'user', text: 'I have an interview for site engineer at a road company. I worked 3 years on the Kaduna road and led 12 people.' }, { role: 'aro', text: 'Say that you led 12 people.' }, { role: 'system', text: 'x' }],
    documents: [{ name: 'CV.pdf', text: 'BSc Surveying, 2019.' }],
  });
  assertEquals(m.messages.length, 2);
  const r = readPreparation([
    'SCENARIO: job_interview', '**ROLE:** the hiring manager of a road company', 'DETAIL position: site engineer', 'BACKGROUND: A surveyor with road experience.', 'FACT: Led 12 people', 'FACT: Led 40 people',
    '- FACT: BSc Surveying, 2019', 'POINT: I led 12 people on the Kaduna road', 'QUESTION: Why do you want this job?', 'CHALLENGE: none', 'TOPIC: road building',
  ].join('\n'), m);
  assertEquals(r.setup.scenario, 'job_interview');
  assertEquals(r.setup.details, { position: 'site engineer' });
  assertEquals(r.brief.facts, ['Led 12 people', 'BSc Surveying, 2019']);
  assertEquals(r.brief.challenges, []);
  assertEquals(r.brief.sources, ['Your chat', 'CV.pdf']);
  // The user already chose what to practise.
  const known = readPreparation('SCENARIO: presentation\nDETAIL subject: Road safety', m, 'meeting');
  assertEquals([known.setup.scenario, known.setup.details], ['meeting', { subject: 'Road safety' }]);
  assertStringIncludes(preparePrompt(m, 'defence').system, 'DETAIL title');
  // A very long chat keeps its end.
  const long = materialOf({ messages: Array.from({ length: 40 }, (_, i) => ({ role: 'user', text: `${i} ${'x'.repeat(2000)}` })) });
  assert(long.messages.length < 15 && long.messages.at(-1)!.text.startsWith('39 '));
});

const TALK = [
  T('partner', 'Good morning. Please introduce yourself.'), T('user', 'I am a surveyor and I worked three years on the Kaduna road.', { speech_ms: 9000 }),
  T('partner', 'What was difficult there?'), T('user', '', { kind: 'repeat' }), T('partner', 'Which problem did you have?'), T('user', 'It was okay.'),
  T('partner', 'How would you lead a team?'), T('partner', 'Thank you. Goodbye.'),
];

Deno.test('feedback belongs to what was said: false quotes, unknown answers and unknown scores are dropped', () => {
  const s = session(TALK);
  assertEquals(exchanges(s.turns).map((x) => [x.question, x.answer]), [
    ['Good morning. Please introduce yourself.', 'I am a surveyor and I worked three years on the Kaduna road.'], ['Which problem did you have?', 'It was okay.'], ['How would you lead a team?', ''],
  ]);
  const f = readFeedback([
    'SUMMARY: A friendly start.', 'It lacked detail.', 'ANSWER 1 good: "worked three years on the Kaduna road" | concrete', 'ANSWER 2 weak: "It was a disaster" | too short | Describe one problem and what you did',
    'ANSWER 9 weak: "x" | y', 'SCORE clear: strong | easy to follow', 'SCORE accent: needs work | strong accent', 'IMPROVE: Give examples', 'STUDY: none', 'NEXT: Practise problems',
  ].join('\n'), s, scenarioOf('job_interview')!);
  assertEquals(f.summary, 'A friendly start. It lacked detail.');
  assertEquals(f.answers.map((a) => [a.n, a.rating, a.quote, a.better]), [
    [1, 'good', 'worked three years on the Kaduna road', undefined], [2, 'weak', undefined, 'Describe one problem and what you did'], [3, 'unanswered', undefined, undefined]]);
  assertEquals(f.scores.map((x) => x.name), ['clear']);
  assertEquals([f.improve, f.study, f.next], [['Give examples'], [], 'Practise problems']);
  assertEquals(hardQuestions(f), ['Which problem did you have?', 'How would you lead a team?']);
  assertEquals(speakingOf(s.turns), { answers: 2, words: 16, words_per_answer: 8, asked_to_repeat: 1 });
});

Deno.test('the chat offers practice when somebody gets ready for a conversation, and not otherwise', () => {
  for (const [t, want] of [
    ['I have a job interview tomorrow, help me prepare', 'job_interview'], ['How do I introduce myself in an interview?', 'job_interview'], ['Mock interview please', 'job_interview'],
    ['Help me prepare for my thesis defence', 'defence'], ['What questions will they ask in my final year project defense?', 'defence'], ['prepare me for a meeting with investors', 'investor_meeting'],
    ['I want to rehearse my presentation', 'presentation'], ['How do I negotiate my salary, it is coming up next week', 'negotiation'], ['I want to practice speaking English', 'language'], ['prepare for my scholarship interview', 'admission'],
    ['I read an interview with a singer', null], ['What is a thesis?', null], ['prepare rice for dinner', null], ['investors lost money', null],
  ] as const) assertEquals(practiceFor(t), want, t);
  assertEquals(studioHint(['I have a job interview tomorrow, help me prepare'], true)?.studio, 'practice');
  // Apps without the screen never get it, and an app about interviews is still software.
  assertEquals(studioHint(['I have a job interview tomorrow, help me prepare']), null);
  assertEquals(studioHint(['Build a website where people prepare for job interviews'], true)?.studio, 'code');
});

// ---------------------------------------------------------------------------------------------- through the handler, for real

const ENV = { ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/aro/openai/v1', ARO_MODEL_API_KEY: 'rp-aro-secret' } as Record<string, string>;
function servers(answer: (text: string) => string | Response) {
  const calls: { text: string; host: string }[] = [];
  const fetchImpl = (async (inp: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(inp instanceof Request ? inp.url : inp));
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    if (!body.messages) return Response.json({ data: { myself: { clientBalance: 50 } } });
    const text = body.messages.map((m: any) => m.content).join('\n');
    calls.push({ text, host: url.pathname.includes('moonshot-kimi') ? 'strong' : 'aro' });
    const out = answer(text);
    if (out instanceof Response) return out;
    const frames = (out.match(/[\s\S]{1,11}/g) ?? []).map((t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`).join('');
    return new Response(`${frames}data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940 } })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

let shared: TestDb | undefined;
const database = async () => (shared ??= await testDb());
function person(db: TestDb, uid: string, m: ReturnType<typeof servers>, over: Record<string, unknown> = {}) {
  const send = (body: Record<string, unknown>) => handleRequest(new Request('http://localhost/aro-practice', {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify(body),
  }), { verify: () => Promise.resolve({ uid }), db, env: (n) => ENV[n], fetchImpl: m.fetchImpl, sleep: () => Promise.resolve(), ...over });
  return {
    async ask(body: Record<string, unknown>) { const r = await send(body); return { status: r.status, ...(await r.json()) } as any; },
    async turn(body: Record<string, unknown>) {
      const r = await send({ action: 'turn', turn_id: crypto.randomUUID(), ...body });
      if (!r.headers.get('content-type')?.includes('event-stream')) return { status: r.status, ...(await r.json()) } as any;
      const frames: any[] = [];
      for await (const p of readSseData(r.body!)) if (p !== '[DONE]') frames.push(JSON.parse(p));
      const done = frames.find((f) => f.type === 'done');
      return { status: r.status, said: frames.filter((f) => f.type === 'say').map((f) => f.text).join('').trim(), error: frames.find((f) => f.type === 'error')?.message, ...done } as any;
    },
  };
}

Deno.test({ name: 'a whole interview: prepare from a chat, talk, interrupt, end, feedback, and the hard question again', ...opts, fn: async () => {
  const db = await database();
  let reply = 'SCENARIO: job_interview\nROLE: the head of a road company\nDETAIL position: site engineer\nFACT: Worked 3 years on the Kaduna road\nQUESTION: Why this job?';
  const m = servers(() => reply);
  const me = person(db, 'candidate', m);

  const p = await me.ask({ action: 'prepare', messages: [{ role: 'user', text: 'Interview for site engineer. I worked 3 years on the Kaduna road.' }] });
  assertEquals([p.setup.scenario, p.setup.details.position, p.brief.facts], ['job_interview', 'site engineer', ['Worked 3 years on the Kaduna road']]);
  assertEquals((await me.ask({ action: 'list' })).sessions, []); // nothing is stored before the start

  const { session: s } = await me.ask({ action: 'start', setup: { ...p.setup, style: 'friendly', partner: 'grace' }, brief: p.brief, chat_id: 'chat_123456' });
  assertEquals([s.title, s.setup.partner, s.setup.role, s.turns], ['Job interview: site engineer', 'grace', 'the head of a road company', []]);

  reply = 'Grace: Good morning, I am Grace, the head of the company. Can you tell me about yourself?';
  const a = await me.turn({ id: s.id, kind: 'start' });
  assertEquals(a.said, 'Good morning, I am Grace, the head of the company. Can you tell me about yourself?');
  assertEquals(a.ended, false);
  assertStringIncludes(m.calls.at(-1)!.text, 'Worked 3 years on the Kaduna road');
  assertEquals((await me.turn({ id: s.id, kind: 'start' })).status, 400);

  reply = 'I see. What was the hardest part, and what did you do about it?';
  const id = crypto.randomUUID();
  const b = await me.turn({ id: s.id, turn_id: id, text: 'I worked three years on the Kaduna road as a surveyor.', speech_ms: 6000, seconds: 40 });
  assertEquals(b.said, reply);
  // The connection broke and the app sends it again: the same words, one turn, no new model call.
  const calls = m.calls.length;
  assertEquals((await me.turn({ id: s.id, turn_id: id, text: 'I worked three years on the Kaduna road as a surveyor.' })).said, reply);
  assertEquals(m.calls.length, calls);

  // Interrupted after "What was the hardest part".
  reply = 'Good. Thank you for your time. Goodbye. [[END]]';
  // Too early: the model says goodbye after a few words, but the conversation stays open.
  const c = await me.turn({ id: s.id, text: 'It was okay.', cut: 'I see. What was the hardest part', heard_ms: 900, seconds: 70 });
  assertEquals([c.said, c.ended], ['Good. Thank you for your time. Goodbye.', false]);
  assertStringIncludes(m.calls.at(-1)!.text, 'You: I see. What was the hardest part (they interrupted you here)');
  const got = (await me.ask({ action: 'get', id: s.id })).session;
  assertEquals(got.turns.map((t: any) => [t.role, t.text]), [
    ['partner', a.said], ['user', 'I worked three years on the Kaduna road as a surveyor.'], ['partner', 'I see. What was the hardest part'], ['user', 'It was okay.'], ['partner', 'Good. Thank you for your time. Goodbye.']]);
  assertEquals([got.seconds, got.answers, got.turns[2].data.cut, got.turns[3].data.heard_ms], [70, 2, true, 900]);

  reply = 'SUMMARY: Good facts, short answers.\nANSWER 1 good: "three years on the Kaduna road" | concrete\nANSWER 2 weak: "It was okay" | no detail | Tell one problem and your solution\nSCORE clear: strong | short sentences\nIMPROVE: Add one example per answer\nNEXT: Practise difficult situations';
  const f = (await me.ask({ action: 'finish', id: s.id, seconds: 75 })).session;
  assertEquals([f.status, f.feedback.summary, f.feedback.answers[1].better], ['finished', 'Good facts, short answers.', 'Tell one problem and your solution']);
  assertEquals((await me.turn({ id: s.id, text: 'More' })).status, 400);
  const list = (await me.ask({ action: 'list' })).sessions;
  assertEquals([list.length, list[0].summary, list[0].hard, list[0].brief], [1, 'Good facts, short answers.', 1, undefined]);

  // Practise the difficult one again, harder.
  const again = (await me.ask({ action: 'start', from: { id: s.id, again: 'difficult' } })).session;
  assertEquals([again.parent_id, again.chat_id, again.brief.focus, again.brief.last_time], [s.id, 'chat_123456', ['I see. What was the hardest part'], ['Add one example per answer']]);
  assertEquals((await me.ask({ action: 'start', from: { id: s.id, again: 'harder' } })).session.setup.difficulty, 'advanced');

  const md = (await me.ask({ action: 'export', id: s.id })).markdown;
  for (const x of ['# Job interview: site engineer', 'not a real person', 'Better: Tell one problem', '**You:** It was okay.', '**Grace:**']) assertStringIncludes(md, x);

  // Somebody else sees and changes nothing.
  const other = person(db, 'stranger', m);
  for (const action of ['get', 'finish', 'export', 'update', 'turn']) assertEquals((await other.ask({ action, id: s.id, text: 'x' })).status, 404, action);
  assertEquals((await other.ask({ action: 'delete', id: s.id })).deleted, false);
  assertEquals((await me.ask({ action: 'delete', id: s.id })).deleted, true);
  assertEquals((await me.ask({ action: 'get', id: again.id })).session.parent_id, null);
} });

Deno.test({ name: 'without a transcript, the words are gone after the feedback; short conversations get no judgement and cost nothing', ...opts, fn: async () => {
  const db = await database();
  let reply = 'Hello. What do you sell?';
  const m = servers(() => reply);
  const me = person(db, 'seller', m);
  const { session: s } = await me.ask({ action: 'start', setup: { scenario: 'sales' }, keep_transcript: false });
  await me.turn({ id: s.id, kind: 'start' });
  await me.turn({ id: s.id, text: 'I sell solar lamps.' });
  const before = m.calls.length;
  const short = (await me.ask({ action: 'start', setup: { scenario: 'sales' } })).session;
  assertEquals((await me.ask({ action: 'finish', id: short.id })).session.feedback.short, true);
  assertEquals(m.calls.length, before);
  await me.turn({ id: s.id, text: 'They cost ten dollars.' });
  reply = 'SUMMARY: Clear.\nANSWER 1 good: "solar lamps" | clear\nANSWER 2 fair: "ten dollars" | no reason | Say why it is worth it';
  const f = (await me.ask({ action: 'finish', id: s.id })).session;
  assertEquals([f.turns, f.feedback.answers.map((a: any) => a.quote), f.feedback.answers[0].why, f.answers], [[], [undefined, undefined], 'clear', 2]);
  // Deciding it later works too.
  const { session: k } = await me.ask({ action: 'start', setup: { scenario: 'sales' } });
  reply = 'Hello. What do you sell?';
  await me.turn({ id: k.id, kind: 'start' });
  await me.turn({ id: k.id, text: 'Lamps for homes.' });
  await me.turn({ id: k.id, text: 'Ten dollars each.' });
  reply = 'SUMMARY: Clear.\nANSWER 1 good: "Lamps for homes" | clear';
  assertEquals((await me.ask({ action: 'finish', id: k.id })).session.feedback.answers[0].quote, 'Lamps for homes');
  const u = (await me.ask({ action: 'update', id: k.id, keep_transcript: false, title: 'Lamps' })).session;
  assertEquals([u.title, u.turns.length, u.feedback.answers[0].quote], ['Lamps', 0, undefined]);
} });

Deno.test({ name: 'a model that is down is replaced by ARO 1.5; when all are down nothing is stored or lost', ...opts, fn: async () => {
  const db = await database();
  let down: 'strong' | 'all' = 'strong';
  const calls: string[] = [];
  const base = servers(() => 'Hello. Why are you here?');
  const m = { ...base, fetchImpl: (async (i: any, init?: any) => {
    const strong = String(i).includes('moonshot-kimi');
    if (typeof init?.body === 'string' && JSON.parse(init.body).messages) { calls.push(strong ? 'strong' : 'aro'); if (strong || down === 'all') return new Response('{"error":"down"}', { status: 503 }); }
    return await base.fetchImpl(i, init);
  }) as typeof fetch };
  const me = person(db, 'unlucky', m);
  const { session: s } = await me.ask({ action: 'start', setup: { scenario: 'admission' } });
  assertEquals((await me.turn({ id: s.id, kind: 'start' })).said, 'Hello. Why are you here?');
  assertEquals(calls, ['strong', 'strong', 'aro'], 'the quick model gets a second chance first');
  down = 'all';
  const bad = await me.turn({ id: s.id, text: 'I like mathematics.' });
  assert(bad.error);
  assertEquals((await me.ask({ action: 'get', id: s.id })).session.turns.length, 1);
} });

Deno.test({ name: 'a lively conversation waits a moment at the limit instead of breaking off', ...opts, fn: async () => {
  const db = await database();
  let refusals = 1;
  const slow = { rpc: (fn: string, args: Record<string, unknown>) => (fn === 'aro_gate' && refusals-- > 0 ? Promise.resolve({ allowed: false, reason: 'rate_minute', retry_after_s: 5 }) : db.rpc(fn, args)) } as any;
  const waits: number[] = [];
  const me = person(slow, 'quick', servers(() => 'Hello.'), { sleep: (t: number) => { waits.push(t); return Promise.resolve(); } });
  refusals = 0;
  const { session: s } = await me.ask({ action: 'start', setup: { scenario: 'speaking' } });
  refusals = 1;
  assertEquals((await me.turn({ id: s.id, kind: 'start' })).said, 'Hello.');
  assertEquals(waits, [5250]);
  // Talking is quick: only every third answer counts, and a long wait is told.
  refusals = 9;
  for (const text of ['Hi there.', 'I am ready.']) assertEquals((await me.turn({ id: s.id, text })).said, 'Hello.');
  assertEquals((await me.turn({ id: s.id, text: 'Yes.' })).status, 429);
} });

Deno.test({ name: 'the practice tables are closed to the apps, and an account that is deleted takes them along', ...opts, fn: async () => {
  const db = await database();
  const src = await Deno.readTextFile(new URL('../../migrations/20270121000000_aro_practice.sql', import.meta.url));
  for (const t of ['aro_practice_sessions', 'aro_practice_turns']) assertStringIncludes(src, t);
  const me = person(db, 'leaver', servers(() => 'Hello.'));
  const { session: s } = await me.ask({ action: 'start', setup: { scenario: 'meeting' } });
  await me.turn({ id: s.id, kind: 'start' });
  assert((await db.rpc<string[]>('aro_account_tables', {})).includes('aro_practice_sessions'));
} });

Deno.test('feedback speaks to the user, asks for short quotes and never lends them facts', () => {
  const s = { setup: setupOf({ scenario: 'job_interview' }), brief: briefOf({}), turns: [], seconds: 0, status: 'active' } as unknown as Session;
  const { system } = feedbackPrompt(s, scenarioOf('job_interview')!);
  for (const rule of ['Write to them as "you"', '3 to 12 most telling words', 'only facts from the conversation']) assert(system.includes(rule), rule);
});

Deno.test('feedback as the hosted model really wrote it (December 2026)', () => {
  const turn = (role: 'user' | 'partner', text: string, n: number) => ({ role, text, n, data: {}, turn_id: String(n) }) as unknown as Turn;
  const s = { setup: setupOf({ scenario: 'job_interview' }), brief: briefOf({}), seconds: 90, status: 'active', turns: [
    turn('partner', 'What exactly was your part in the levelling?', 1),
    turn('user', 'I lead a team of six we set the levels every morning before the machine come and I check them again in the evening so the contractor finish two weeks early', 2),
    turn('partner', 'Have you worked on a bridge before?', 3), turn('user', 'no not really', 4),
  ] } as unknown as Session;
  const f = readFeedback(`SUMMARY: You came across as experienced and direct, with a strong concrete win in Answer 1.

ANSWER 1 good: "I lead a team of six we set the levels every morning before the machine come and I check them again in the evening so the contractor finish two weeks early"

ANSWER 2 weak: "no not really" | shuts down the topic completely, missing a chance to show transferable skills | pivot to related experience, e.g. "I haven't worked on a bridge, but I have done [relevant similar work]"

SCORE clear: strong | you stated facts directly without filler
SCORE handles follow-up questions: needs work | Q2 shows no strategy for gaps

IMPROVE: When you lack direct experience, always pivot.

NEXT: Practise answering "Have you done X?" with one real skill.`, s, scenarioOf('job_interview')!);
  assertEquals(f.answers.map((a) => [a.rating, a.quote, a.why.slice(0, 10), !!a.better]), [
    ['good', 'I lead a team of six we set the levels every morning before the …', '', false], ['weak', 'no not really', 'shuts down', true],
  ]);
  assertEquals(f.scores.map((x) => x.level), ['strong', 'needs work']);
  assertEquals([f.improve.length, f.next.startsWith('Practise answering "Have')], [1, true]);
  assertEquals(hardQuestions(f), ['Have you worked on a bridge before?']);
});

Deno.test('the character is told the name of the language, Pidgin included', () => {
  assertEquals(['en', 'ha', 'pcm'].map(languageName), ['English', 'Hausa', 'Nigerian Pidgin']);
});
