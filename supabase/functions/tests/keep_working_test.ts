// Runs that used to stop for no good reason: tool calls written as text with small JSON mistakes, "Would you like me to
// proceed?" after the user said go on, a crash while installing packages shown as failed tests, strict plan arguments.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { extractTextToolCalls, parseArgs } from '../_shared/llm/tool_chat.ts';
import { asksToProceed, FollowThrough, userSaidGoOn } from '../_shared/progress_notes.ts';
import { PLAN_TOOL, planFromArgs, tidyPlanArgs } from '../aro-agent/plan.ts';
import { changesPackages, SETUP_FAILED_EXIT } from '../aro-agent/tools.ts';
import { type JsonSchema, validate } from '../_shared/schema.ts';
import { handleRequest } from '../aro-agent/handler.ts';
import { handleRequest as studio } from '../aro-studio/handler.ts';
import { testDb } from './pg.ts';
import { base, events, fakeRepo, githubFetch, PLAN, request, scriptedModel, verify } from './agent_harness.ts';

const known = new Set(['write_file', 'read_file']);

Deno.test('a file written as a text tool call is recovered when its code has \\\' or \\$, raw new lines, or no closing tag', () => {
  const dart = String.raw`import 'package:flutter/material.dart';\nText('Don\'t have an account? \$name'), [1, 2, ], “hi”`;
  const call = `<tool_call> {"name": "write_file", "arguments": {"content": "${dart}", "path": "lib/login.dart"}} </tool_call>`;
  const want = String.raw`import 'package:flutter/material.dart';` + '\n' + String.raw`Text('Don\'t have an account? \$name'), [1, 2, ], “hi”`;
  for (const text of [call, call.replace(' </tool_call>', '')]) {
    const found = extractTextToolCalls(text, known);
    assertEquals(found.calls.map((c) => [c.name, c.args]), [['write_file', { content: want, path: 'lib/login.dart' }]]);
    assertEquals(found.text, '');
  }
  assertEquals(parseArgs('{"content": "a\n\tb", "path": "x",}'), { content: 'a\n\tb', path: 'x' });
});

Deno.test('a text tool call that was cut off is never run or shown: the model is told to send it again', async () => {
  const cut = 'Writing it.\n<tool_call>{"name": "write_file", "arguments": {"path": "a.txt", "content": "half of';
  const found = extractTextToolCalls(cut, known);
  assertEquals(found.text, 'Writing it.');
  assert('_invalid_json' in found.calls[0].args);

  const seen: any[] = [];
  const handler = (body: any) => {
    seen.push(body);
    return { choices: [{ message: { role: 'assistant', content: seen.length === 1 ? cut : 'All done.' } }] };
  };
  const out = await events(await handleRequest(request({ ...base, message: 'write a.txt' }), { verify, fetchImpl: githubFetch(fakeRepo({ 'b.txt': 'x' }), handler) }));
  assertFalse(out.some((e) => e.type === 'text' && String(e.text).includes('<tool_call>')));
  assertEquals(out.find((e) => e.type === 'tool_result').ok, false);
  assertStringIncludes(JSON.stringify(seen[1].messages.at(-1)), 'not valid JSON');
});

Deno.test('asking for a go-ahead is told apart from asking for a choice', () => {
  for (const t of [
    'I will do these:\n1. Install vitest\n2. Run the tests\nWould you like me to proceed with these steps immediately?',
    'Would you like me to do this for you?', 'Shall I continue?', 'Do you want me to go ahead and start?',
  ]) assert(asksToProceed(t), t);
  for (const t of ['Would you like me to start with Postgres or MySQL?', 'Which branch should I use?', 'Done. The tests pass.', 'Shall I proceed? Tell me the name first.']) {
    assertFalse(asksToProceed(t), t);
  }
});

Deno.test('the user saying go on is remembered, until they ask to be asked', () => {
  assert(userSaidGoOn(['yes do it and take screenshots']));
  assert(userSaidGoOn(['build it', 'I want you to be working non-stop until you are done.', 'push it to github']));
  assert(userSaidGoOn(['What make you stop? Please just continue non-stop and whenever you finish then push it into main']));
  assertFalse(userSaidGoOn(['build me an app']));
  assertFalse(userSaidGoOn(['work non-stop', 'from now on ask me before each step']));
  assertFalse(userSaidGoOn(['ok, but why did it fail?']));
  assertFalse(userSaidGoOn([]));
  const f = new FollowThrough();
  assertEquals(f.check('Would you like me to proceed?', 0), null, 'a first ask without a go-ahead is the user\'s to answer');
  assertStringIncludes(f.check('Would you like me to proceed?', 0, true)!, 'already told you to go ahead');
});

Deno.test('after "yes do it", "Would you like me to proceed?" does not end the run', async () => {
  const model = scriptedModel([
    { text: '1. Read a.txt\nWould you like me to proceed with these steps immediately?' },
    { calls: [{ name: 'read_file', args: { path: 'a.txt' } }] },
    { text: 'It says hello.' },
  ]);
  const out = await events(await handleRequest(request({ ...base, message: 'yes do it' }), { verify, fetchImpl: githubFetch(fakeRepo({ 'a.txt': 'hello' }), model.handler) }));
  assert(out.some((e) => e.type === 'tool_result' && e.name === 'read_file' && e.ok));
  assert(out.some((e) => e.type === 'text' && e.text === 'It says hello.'));
});

Deno.test('a pull request with nothing committed is refused without asking the user to approve it', async () => {
  const model = scriptedModel([{ calls: [PLAN, { name: 'create_pull_request', args: { title: 'Add it', body: 'b' } }] }, { text: 'I will commit first.' }]);
  const out = await events(await handleRequest(request({ ...base, message: 'open a PR' }), { verify, fetchImpl: githubFetch(fakeRepo({ 'a.txt': 'x' }), model.handler) }));
  assertFalse(out.some((e) => e.type === 'confirm'));
  assertStringIncludes(JSON.stringify(out.filter((e) => e.type === 'tool_result')), 'Commit and push changes before');
});

Deno.test('a good plan with small mistakes in its form is accepted; one without steps is still refused', () => {
  const schema = PLAN_TOOL.parameters as JsonSchema;
  const sloppy = {
    goal: 'g'.repeat(400), complexity: 'Large', notes: 'x', requirements: 'Works offline', successCriteria: ['It runs', ''],
    steps: ['Read the web app', { title: 'Build the login', status: 'In Progress', risk: 'HIGH', files: 'lib/login.dart', owner: 'me' }, { title: 'Test', status: 'completed', check: 'c'.repeat(300) }],
    risks: ['no mitigation', { risk: 'API', level: 'severe', mitigation: 'Mock it' }],
  };
  assert(validate(schema, sloppy).length > 0);
  const tidy = tidyPlanArgs(sloppy);
  assertEquals(validate(schema, tidy), []);
  const plan = planFromArgs(tidy);
  assertEquals(plan.steps.map((s) => s.status), ['pending', 'in_progress', 'done']);
  assertEquals([plan.complexity, plan.steps[1].risk, plan.requirements, plan.risks?.length], ['large', 'high', ['Works offline'], 1]);
  assertEquals(validate(schema, tidyPlanArgs({ goal: 'x', steps: '["One", "Two"]' })), []);
  for (const bad of [{}, { goal: 'x' }, { goal: 'x', steps: [] }, { goal: 'x', steps: [{ status: 'done' }] }, { goal: 'x', steps: Array(25).fill('s') }, { goal: 'x', steps: [{ title: 'a', status: 'banana' }] }]) {
    assert(validate(schema, tidyPlanArgs(bad)).length > 0, JSON.stringify(bad));
  }
});

Deno.test('test commands: setup failing gives its own exit code, a failing test keeps its own', async () => {
  const run = async (setup: string, test: string) => (await new Deno.Command('sh', { args: ['-c', `{ ${setup}; } || exit ${SETUP_FAILED_EXIT}; ${test}`] }).output()).code;
  assertEquals([await run('true && false', 'exit 3'), await run('true', 'exit 3'), await run('true', 'true')], [97, 3, 0]);
  assert(changesPackages(['apps/web/package.json']));
  assertFalse(changesPackages(['lib/main.dart', 'docs/my-package.json.md']));
});

Deno.test({ name: 'Workspace: a cut-off call is not run or sent for approval; the model sends it again', sanitizeResources: false, sanitizeOps: false, fn: async () => {
  const db = await testDb();
  const seen: any[] = [];
  const fetchImpl = ((_i: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init!.body));
    seen.push(body);
    const name = body.tools[0].function.name;
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: seen.length === 1 ? `<tool_call>{"name": "${name}", "arguments": {"x": "cut` : 'Done.' } }] }));
  }) as typeof fetch;
  const out = await events(await studio(new Request('http://localhost/aro-studio', {
    method: 'POST', body: JSON.stringify({ provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', message: 'make it' }),
  }), { verify, env: () => undefined, db, storage: null, fetchImpl } as any));
  assertFalse(out.some((e) => e.type === 'confirm' || String(e.text ?? '').includes('<tool_call>')));
  assertStringIncludes(JSON.stringify(seen[1].messages.at(-1)), 'not valid JSON');
  assert(out.some((e) => e.type === 'text' && e.text === 'Done.'));
  await db.pg.close();
} });
