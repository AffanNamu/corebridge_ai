// Agent experience: multiple-choice questions to the user, full command/output
// on every step, and how full the model's working memory is.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { argsDetail, handleRequest } from '../aro-agent/handler.ts';
import { parseState } from '../aro-agent/state.ts';
import { base, events, fakeRepo, githubFetch, PLAN, request, scriptedModel, verify } from './agent_harness.ts';
import { testDb } from './pg.ts';

const stateOf = (out: any[]) => out.find((e) => e.type === 'state').state;
const ASK = {
  name: 'ask_user',
  args: {
    question: 'Should iPhone users also lose video uploads, or only Go Live?',
    options: [{ label: 'Only Go Live', description: 'Keep Highlights and Feed uploads' }, { label: 'Remove all video' }],
    recommended: 0,
  },
};

Deno.test({ name: 'ask_user stops the run with a question; the chosen option goes back to the model', sanitizeResources: false, sanitizeOps: false, fn: async () => {
  const db = await testDb();
  const repo = fakeRepo({ 'a.txt': 'x\n' });
  const model = scriptedModel([
    { text: 'Calls are voice-only, so the feature you mean is Go Live.', calls: [{ name: 'list_files', args: {} }, ASK, { name: 'read_file', args: { path: 'a.txt' } }] },
    { text: 'Removing only Go Live.' },
  ]);
  const first = await events(await handleRequest(request({ ...base, message: 'remove video on iPhone' }), { verify, db, fetchImpl: githubFetch(repo, model.handler) }));
  const q = first.find((e) => e.type === 'question');
  assertEquals(q.question, ASK.args.question);
  assertEquals(q.options.map((o: any) => o.label), ['Only Go Live', 'Remove all video']);
  assertEquals(q.recommended, 0);
  assertEquals(first.at(-1), { type: 'done', status: 'awaiting_input' });
  const [row] = await db.sql<any>('select status from aro_agent_checkpoints');
  assertEquals(row.status, 'awaiting_input');
  assertEquals(stateOf(first).run.phase, 'awaiting_answer');

  // Continuing without an answer just asks again.
  const again = await events(await handleRequest(request({ ...base, continue: true, state: stateOf(first) }), { verify, db, fetchImpl: githubFetch(repo, model.handler) }));
  assert(again.find((e) => e.type === 'question'));

  const second = await events(await handleRequest(request({ ...base, continue: true, state: stateOf(again), answer: { id: q.id, choice: 'Only Go Live' } }), {
    verify, db, fetchImpl: githubFetch(repo, model.handler),
  }));
  const tools = model.seen[1].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
  assert(tools.some((c: string) => c.includes('The user answered: "Only Go Live"')));
  assert(tools.some((c: string) => c.includes('queued behind a question')), 'calls after the question were not run');
  assertEquals(second.at(-1), { type: 'done', status: 'completed' });
  assertEquals(stateOf(second).run, undefined);
} });

Deno.test('a typed reply answers the question (and is not added again as a new instruction)', async () => {
  const repo = fakeRepo({ 'a.txt': 'x\n' });
  const model = scriptedModel([{ calls: [ASK] }, { text: 'ok' }]);
  const first = await events(await handleRequest(request({ ...base, message: 'go' }), { verify, fetchImpl: githubFetch(repo, model.handler) }));
  await events(await handleRequest(request({ ...base, message: 'Keep uploads, remove Go Live and screen share', state: stateOf(first) }), { verify, fetchImpl: githubFetch(repo, model.handler) }));
  const msgs = model.seen[1].messages;
  assertStringIncludes(msgs.at(-1).content, 'The user answered: "Keep uploads, remove Go Live and screen share"');
  assertEquals(msgs.filter((m: any) => m.role === 'user').length, 1, 'only the original task is a user message');
});

Deno.test('an invalid question (one option) is rejected by the schema and never shown', async () => {
  const repo = fakeRepo({ 'a.txt': 'x\n' });
  const model = scriptedModel([{ calls: [{ name: 'ask_user', args: { question: 'Which one?', options: [{ label: 'Only' }] } }] }, { text: 'ok' }]);
  const out = await events(await handleRequest(request({ ...base, message: 'go' }), { verify, fetchImpl: githubFetch(repo, model.handler) }));
  assertEquals(out.filter((e) => e.type === 'question').length, 0);
  assertEquals(out.at(-1), { type: 'done', status: 'completed' });
});

Deno.test('every step carries its full input and output, and the context reading is sent', async () => {
  const repo = fakeRepo({ 'src/a.ts': 'export const a = 1;\n' });
  const model = scriptedModel([
    { text: 'Reading the file first.', calls: [{ name: 'read_file', args: { path: 'src/a.ts' } }] },
    { calls: [PLAN, { name: 'edit_file', args: { path: 'src/a.ts', old_text: 'a = 1', new_text: 'a = 2' } }] },
    { text: 'Done.' },
  ]);
  const out = await events(await handleRequest(request({ ...base, message: 'set a to 2' }), { verify, fetchImpl: githubFetch(repo, model.handler) }));
  const edit = out.find((e) => e.type === 'tool' && e.name === 'edit_file');
  assertEquals(edit.detail, 'src/a.ts\n--- replace ---\na = 1\n--- with ---\na = 2');
  const read = out.find((e) => e.type === 'tool_result' && e.name === 'read_file');
  assertStringIncludes(read.output, '    1  export const a = 1;');
  const ctx = out.filter((e) => e.type === 'context');
  assertEquals(ctx.length, 3, 'after every model turn');
  assert(ctx[2].used > ctx[0].used && ctx[0].limit === 250_000);
  assertStringIncludes(model.seen[0].messages[0].content, 'Talk the user through your work');
});

Deno.test('long output is shortened in the middle, keeping the start and the end', () => {
  const long = argsDetail({ id: 'x', name: 'run_in_sandbox', args: { command: 'echo ' + 'x'.repeat(5_000) + ' END' } });
  assert(long.length < 2_200);
  assert(long.startsWith('echo xxx') && long.endsWith('x END'));
  assertStringIncludes(long, 'characters not shown');
});

Deno.test('a saved question survives the app round trip', () => {
  const s = parseState({
    version: 1, repo: { owner: 'acme', name: 'app' }, baseBranch: 'main', workBranch: 'aro/x-1', pushMode: 'branch', branchCreated: false,
    transcript: [], pending: {}, commits: [],
    run: { phase: 'awaiting_answer', callId: 'c1', name: 'ask_user', question: 'Which?', options: [{ label: 'A' }, { label: 'B', description: 'b' }], recommended: 0, done: [], deferred: [] },
  });
  assert(typeof s !== 'string');
  assertEquals((s as any).run.options, [{ label: 'A' }, { label: 'B', description: 'b' }]);
});

Deno.test('"let me look…" with no tool call does not end the run: ARO goes back and does it', async () => {
  const db = await testDb();
  const repo = fakeRepo({ 'a.txt': 'x\n' });
  const model = scriptedModel([
    { text: 'Let me look at the files first.' }, // announced, but no tool call: nothing ran
    { text: 'Looking now.', calls: [{ name: 'list_files', args: {} }] },
    { text: 'The repository has one file, a.txt. Nothing to change.' },
  ]);
  const out = await events(await handleRequest(request({ ...base, message: 'what is in this repo?' }), { verify, db, fetchImpl: githubFetch(repo, model.handler) }));
  assert(out.some((e) => e.type === 'status' && e.text === 'Continuing…'));
  assert(out.some((e) => e.type === 'tool' && e.name === 'list_files'), 'the announced step ran');
  assertEquals(out.filter((e) => e.type === 'text').at(-1).text, 'The repository has one file, a.txt. Nothing to change.');
  assertEquals(out.at(-1), { type: 'done', status: 'completed' });
  const note = model.seen[1].messages.filter((m: any) => m.role === 'user').at(-1).content;
  assertStringIncludes(JSON.stringify(note), 'called no tool, so nothing ran');
});
