// Progress notes: the short sentences the agents write between steps ("Found it… Now let me check…"),
// and the reminder the model gets when it runs several steps without one.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../aro-agent/handler.ts';
import { systemPrompt as studioPrompt } from '../aro-studio/handler.ts';
import { PROGRESS_NOTE_NUDGE, PROGRESS_NOTES_RULE, SilenceCounter, withNudge } from '../_shared/progress_notes.ts';
import { base, events, fakeRepo, githubFetch, PLAN, request, scriptedModel, verify } from './agent_harness.ts';

Deno.test('the reminder comes after two silent tool-call replies, and a note resets the count', () => {
  const s = new SilenceCounter();
  assertEquals(s.observe('', 1), false);
  assertEquals(s.observe('', 2), true);
  assertEquals(s.observe('', 1), false, 'counting starts again after a reminder');
  assertEquals(s.observe('Found it: auth.ts reads the token too early.', 1), false);
  assertEquals(s.observe('', 1), false);
  assertEquals(s.observe('ok', 1), true, 'a word or two is not a note');
  assertEquals(s.observe('', 0), false, 'the final answer is not a step');
});

Deno.test('the reminder is added once, to the last result only', () => {
  const results = [{ id: '1', name: 'grep', content: 'a' }, { id: '2', name: 'read_file', content: 'b' }];
  const nudged = withNudge(results);
  assertEquals(nudged[0].content, 'a');
  assertEquals(nudged[1].content, 'b' + PROGRESS_NOTE_NUDGE);
  assertEquals(withNudge(nudged)[1].content, 'b' + PROGRESS_NOTE_NUDGE);
  assertEquals(results[1].content, 'b', 'the original is not changed');
});

Deno.test('both agents are told when to write a note', () => {
  assertStringIncludes(PROGRESS_NOTES_RULE, 'when you find something');
  assertStringIncludes(PROGRESS_NOTES_RULE, 'after a change');
  assertStringIncludes(studioPrompt([], []), 'Talk the user through your work');
});

Deno.test('ARO Code: notes stream between the steps; a silent model is reminded', async () => {
  const repo = fakeRepo({ 'src/auth.ts': 'export const user = token();\n', 'src/a.ts': 'export const a = 1;\n' });
  const model = scriptedModel([
    { text: 'Let me look at the auth code first, since the crash happens after sign-in.', calls: [{ name: 'read_file', args: { path: 'src/auth.ts' } }] },
    { calls: [{ name: 'grep', args: { pattern: 'token' } }] },
    { calls: [{ name: 'read_file', args: { path: 'src/a.ts' } }] },
    { text: 'Found it: a is set to 1 in src/a.ts. Fixing it now.', calls: [PLAN, { name: 'edit_file', args: { path: 'src/a.ts', old_text: 'a = 1', new_text: 'a = 2' } }] },
    { text: 'Fixed. Nothing else uses it.' },
  ]);
  const out = await events(await handleRequest(request({ ...base, message: 'fix the crash' }), { verify, fetchImpl: githubFetch(repo, model.handler) }));

  // What the user sees, in order: note → step → step → step → note → steps → summary.
  const flow = out.filter((e) => e.type === 'text' || e.type === 'tool').map((e) => e.type === 'text' ? `note: ${e.text.slice(0, 12)}` : e.name);
  assertEquals(flow, ['note: Let me look ', 'read_file', 'grep', 'read_file', 'note: Found it: a ', 'set_plan', 'edit_file', 'note: Fixed. Nothi']);

  // The reminder went into the results the model read after its second silent reply, and only there.
  const toolText = (body: any) => JSON.stringify(body.messages.filter((m: any) => m.role === 'tool' || m.role === 'user').slice(-2));
  assert(!toolText(model.seen[2]).includes('several steps without a note'), 'one silent reply: no reminder yet');
  assertStringIncludes(toolText(model.seen[3]), 'several steps without a note');
  assert(!toolText(model.seen[4]).includes('several steps without a note'));
  // It is never shown to the user as tool output.
  assert(!out.some((e) => e.type === 'tool_result' && String(e.output).includes('several steps without a note')));
});
