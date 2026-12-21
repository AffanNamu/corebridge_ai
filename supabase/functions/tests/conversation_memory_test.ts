// Conversation memory: a long chat is compacted into notes kept per conversation, so ARO remembers its start
// even when the app sends only the newest messages.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as chat } from '../ai-router/handler.ts';
import { applyMemory, asksToCompact, KEEP, messageHash, TRIGGER } from '../_shared/conversation_memory.ts';
import { verify } from './agent_harness.ts';
import { testDb, type TestDb } from './pg.ts';
import { compactedNote, compactSession, compactTranscript, SESSION_LOG_HEADING, withSessionLog } from '../aro-agent/state.ts';
import type { AgentMessage } from '../_shared/llm/tool_chat.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const env = (_n: string) => undefined;
const CONV = 'convAbc123';

/** The answer model: summary requests (their system prompt keeps "the memory") get notes; answers get "ok". */
function model() {
  const answers: any[] = [];
  const summaries: any[] = [];
  const fetchImpl = ((_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init!.body));
    const isSummary = String(body.messages[0]?.content ?? '').startsWith('You keep the memory of a long conversation');
    (isSummary ? summaries : answers).push(body);
    const text = isSummary ? `NOTES v${summaries.length}: the user's cat is called Biscuit; budget is 4,000 dollars.` : 'ok';
    return Promise.resolve(new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } }));
  }) as typeof fetch;
  return { fetchImpl, answers, summaries };
}

function talk(n: number, from = 0): { role: string; content: string }[] {
  const out: { role: string; content: string }[] = [];
  for (let i = from; i < from + n; i++) out.push(i % 2 === 0 ? { role: 'user', content: `question ${i}${i === 0 ? ': my cat is called Biscuit' : ''}` } : { role: 'assistant', content: `answer ${i}` });
  return out;
}

function send(db: TestDb, m: ReturnType<typeof model>, messages: unknown[], conversationId: string | null = CONV) {
  return chat(new Request('http://localhost/ai-router', {
    method: 'POST',
    body: JSON.stringify({ provider: 'openai', model: 'gpt-x', apiKey: 'sk-test', messages, ...(conversationId ? { conversationId } : {}) }),
  }), { verify, db, env, fetchImpl: m.fetchImpl, resolveDns: () => Promise.resolve(['93.184.216.34']) }).then((r) => r.text());
}

Deno.test({ name: 'memory: a long chat is compacted after the answer; later requests send the notes instead of the old messages', ...pg, fn: async () => {
  const db = await testDb();
  const m = model();
  // Short: nothing compacted.
  await send(db, m, talk(9));
  assertEquals(m.summaries.length, 0);

  // Past TRIGGER: the oldest messages (all but the newest KEEP, ending on an answer) go into the notes.
  const long = [...talk(TRIGGER + 2), { role: 'user', content: 'and now?' }];
  const text = await send(db, m, long);
  assertEquals(m.summaries.length, 1);
  assertStringIncludes(m.summaries[0].messages[1].content, 'my cat is called Biscuit');
  assertStringIncludes(text, "into this chat's memory");
  const row = (await db.sql<{ covered: number; summary: string }>(`select covered, summary from aro_conversation_memory where user_id = 'u1' and conversation_id = $1`, [CONV]))[0];
  assert(row.covered >= long.length + 1 - KEEP - 1 && row.covered <= long.length + 1 - KEEP);
  assertStringIncludes(row.summary, 'Biscuit');

  // Next request, the full history again (the app): the covered part is replaced by the notes.
  const next = [...long, { role: 'assistant', content: 'ok' }, { role: 'user', content: "what's my cat called?" }];
  await send(db, m, next);
  const sent = m.answers.at(-1);
  assertStringIncludes(sent.messages[0].content, 'Memory of the earlier part of this conversation');
  assertStringIncludes(sent.messages[0].content, 'NOTES v1');
  assertFalse(sent.messages.some((x: any) => x.content === 'question 0: my cat is called Biscuit'), 'old messages are not sent again');
  assertEquals(sent.messages.at(-1).content, "what's my cat called?");

  // The web sends only its newest 30: the notes still come along, nothing is lost.
  await send(db, m, next.slice(-8));
  assertStringIncludes(m.answers.at(-1).messages[0].content, 'NOTES v1');
  assertEquals(m.answers.at(-1).messages.length, 1 + 7, 'a window that starts with an answer drops it');
  assertEquals(m.answers.at(-1).messages[1].role, 'user');

  // Another conversation, or none: no notes.
  await send(db, m, talk(3), 'otherConv99');
  assertFalse(String(m.answers.at(-1).messages[0].content).includes('NOTES'));
  await send(db, m, talk(3), null);
  assertFalse(String(m.answers.at(-1).messages[0].content).includes('NOTES'));
  await db.pg.close();
} });

Deno.test({ name: 'memory: "/compact" compacts now and ARO says what it kept; another user never sees the notes', ...pg, fn: async () => {
  const db = await testDb();
  const m = model();
  assert(asksToCompact('/compact'));
  assert(asksToCompact('Please compact this conversation'));
  assertFalse(asksToCompact('how do I compact a json file?'));
  const text = await send(db, m, [...talk(10), { role: 'user', content: '/compact' }]);
  assertEquals(m.summaries.length, 1);
  assertStringIncludes(m.answers[0].messages[0].content, 'older messages were just folded into its memory');
  assertStringIncludes(text, "into this chat's memory");
  // Someone else with the same conversation id gets nothing.
  const other = await applyMemory([{ role: 'user', content: 'hi' }], db, 'u2', CONV);
  assertEquals(other.memory, null);
  const mine = await applyMemory([{ role: 'system', content: 'S' }, { role: 'user', content: 'hi' }], db, 'u1', CONV);
  assertStringIncludes(String(mine.messages[0].content), 'S\n\nMemory of the earlier part');
  assertEquals(mine.messages.length, 2);
  assertEquals((await messageHash({ role: 'user', content: 'a' })).length, 64);
  await db.pg.close();
} });

// ------------------------------------------------------------------ agents (ARO Code, Workspace)

function longSession(steps: number, size = 20_000): AgentMessage[] {
  return [
    { role: 'user', text: 'Fix the login bug in app.ts' },
    ...Array.from({ length: steps }, (_, i) => [
      { role: 'assistant' as const, text: i === 0 ? 'The bug is in the token check.' : '', toolCalls: [{ id: `${i}`, name: 'read_file', args: { path: `src/file${i}.ts` } }] },
      { role: 'tool' as const, results: [{ id: `${i}`, name: 'read_file', content: `export const f${i} = 1;\n${'y'.repeat(size)}` }] },
    ]).flat(),
  ];
}

Deno.test('agent memory: steps dropped to fit the model are kept as a short session log in the task message', () => {
  const out = compactTranscript(longSession(30), 60_000);
  assert(out.length < 61);
  const task = (out[0] as Extract<AgentMessage, { role: 'user' }>).text;
  assert(task.startsWith('Fix the login bug in app.ts'));
  assertStringIncludes(task, SESSION_LOG_HEADING);
  assertStringIncludes(task, '- ARO: The bug is in the token check.');
  assertStringIncludes(task, '- ARO ran read_file(path: src/file0.ts)');
  assertStringIncludes(task, '✓ read_file: export const f0 = 1;');
  assert(out[1].role === 'assistant', 'the kept part starts with a call, never orphan results');
  assert(JSON.stringify(out).length <= 62_000);
  // Compacting again keeps one log (not two) and adds to it.
  const again = compactTranscript([...out, ...longSession(10).slice(1)], 60_000);
  const text = (again[0] as Extract<AgentMessage, { role: 'user' }>).text;
  assertEquals(text.split(SESSION_LOG_HEADING).length, 2);
  assertStringIncludes(text, 'The bug is in the token check.');
  // Short sessions are untouched.
  const short = longSession(2, 10);
  assertEquals(JSON.stringify(compactTranscript(short)), JSON.stringify(short));
});

Deno.test('agent memory: the log keeps the user\'s words over old steps when it must shrink', () => {
  const steps: AgentMessage[] = Array.from({ length: 200 }, (_, i) => (i % 20 === 0
    ? { role: 'user' as const, text: `instruction ${i}` }
    : { role: 'assistant' as const, text: '', toolCalls: [{ id: `${i}`, name: 'run_command', args: { command: `npm test -- ${i}` } }] }));
  const log = withSessionLog('task', steps, 2_000);
  assert(log.length < 2_400);
  assertStringIncludes(log, '… (the earliest steps were left out)');
  for (let i = 0; i < 200; i += 20) assertStringIncludes(log, `- User: instruction ${i}`);
  assertStringIncludes(log, 'npm test -- 199');
  assertFalse(log.includes('npm test -- 1)'));
});

Deno.test('agent memory: "/compact" folds all but the newest steps now', () => {
  const t = longSession(8, 10);
  const { transcript, folded } = compactSession(t);
  assertEquals(folded, t.length - 1 - 6);
  assertEquals(transcript.length, 7);
  assertStringIncludes((transcript[0] as Extract<AgentMessage, { role: 'user' }>).text, 'src/file0.ts');
  assertEquals(transcript[1].role, 'assistant');
  assertEquals(compactSession(longSession(1, 10)).folded, 0);
  assertStringIncludes(compactedNote(5), '5 earlier messages');
  assertStringIncludes(compactedNote(0), 'nothing was compacted');
});
