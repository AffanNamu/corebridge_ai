// ECC-style planner: detailed plans (requirements, patterns, files and risk per step, testing, risks, success criteria)
// and an approval gate for large or high-risk plans before any change.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest, isApproval } from '../aro-agent/handler.ts';
import { formatPlan, needsApproval, parsePlan, planFromArgs } from '../aro-agent/plan.ts';
import { base, events, fakeRepo, githubFetch, PLAN, request, scriptedModel, verify } from './agent_harness.ts';

const stateOf = (out: any[]) => out.find((e) => e.type === 'state').state;
const toolResults = (out: any[], name: string) => out.filter((e) => e.type === 'tool_result' && e.name === name);

const BIG = {
  name: 'set_plan',
  args: {
    goal: 'Add password reset',
    complexity: 'large',
    requirements: ['Email a reset link', 'Link expires after 1 hour'],
    patterns: ['Errors: src/api.ts throws ApiError', 'Tests: tests/*.test.ts with vitest'],
    steps: [
      { title: 'Add the reset table', status: 'in_progress', files: ['db/reset.sql'], check: 'migration runs', risk: 'medium' },
      { title: 'Send the email', status: 'pending', files: ['src/reset.ts'], risk: 'high' },
    ],
    testing: 'Unit tests for token expiry',
    risks: [{ risk: 'Tokens guessed', level: 'high', mitigation: '32 random bytes, hashed' }],
    success_criteria: ['A user can reset their password', 'Old links fail'],
  },
};
const WRITE = { name: 'write_file', args: { path: 'src/reset.ts', content: 'x\n' } };

Deno.test('plans keep the detailed fields, drop junk, and show them in the prompt', () => {
  const plan = planFromArgs({ ...BIG.args, junk: 1, requirements: ['ok', '', 3] } as never);
  assertEquals(plan.requirements, ['ok']);
  assertEquals(plan.successCriteria, ['A user can reset their password', 'Old links fail']);
  assertEquals(plan.steps[1].risk, 'high');
  const text = formatPlan(plan);
  assertStringIncludes(text, 'Goal: Add password reset (large)');
  assertStringIncludes(text, '[~] 1. Add the reset table [db/reset.sql] (risk: medium) — check: migration runs');
  assertStringIncludes(text, 'HIGH: Tokens guessed → 32 random bytes, hashed');
  assertStringIncludes(text, 'Done when:\n- A user can reset their password');
  assertEquals(parsePlan(JSON.parse(JSON.stringify(plan))), plan, 'a saved plan reads back the same');
  assert(needsApproval(plan));
  assert(!needsApproval(planFromArgs(PLAN.args)), 'a small plan does not wait');
  assert(!needsApproval(planFromArgs({ goal: 'g', steps: [{ title: 'risky but done', status: 'done', risk: 'high' }] })));
});

Deno.test('typed approvals count; "yes but…" does not', () => {
  for (const yes of ['Approve the plan', 'yes', 'Go ahead', 'looks good', 'ok']) assert(isApproval(yes), yes);
  for (const no of ['Change the plan', 'yes but skip step 2', 'no', 'use Redis instead']) assert(!isApproval(no), no);
});

Deno.test('a large plan waits for approval; changes are refused until the user approves', async () => {
  const repo = fakeRepo({ 'a.txt': 'x\n' });
  const model = scriptedModel([
    { calls: [BIG, WRITE] },
    { calls: [WRITE] },
    { text: 'Staged.' },
  ]);
  const first = await events(await handleRequest(request({ ...base, message: 'add password reset' }), { verify, fetchImpl: githubFetch(repo, model.handler) }));
  const q = first.find((e) => e.type === 'question');
  assertEquals(q.kind, 'plan_approval');
  assertEquals(q.options.map((o: any) => o.label), ['Approve the plan', 'Change the plan']);
  assertEquals(first.at(-1), { type: 'done', status: 'awaiting_input' });
  assertEquals(toolResults(first, 'write_file').length, 0, 'the write queued behind the plan did not run');
  assertEquals(stateOf(first).plan.complexity, 'large');

  const second = await events(await handleRequest(request({ ...base, continue: true, state: stateOf(first), answer: { id: q.id, choice: 'Approve the plan' } }), {
    verify, fetchImpl: githubFetch(repo, model.handler),
  }));
  const tools = model.seen[1].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
  assert(tools.some((c: string) => c.includes('The user approved it')));
  assertEquals(toolResults(second, 'write_file').map((r) => r.ok), [true]);
  assertEquals(stateOf(second).pending, { 'src/reset.ts': 'x\n' });
});

Deno.test('asking for changes keeps the gate closed until a new plan is approved; status updates do not ask again', async () => {
  const repo = fakeRepo({ 'a.txt': 'x\n' });
  const smaller = { name: 'set_plan', args: { ...BIG.args, goal: 'Add password reset without email' } };
  const model = scriptedModel([
    { calls: [BIG] },
    { calls: [WRITE] },
    { calls: [smaller] },
    { calls: [{ name: 'set_plan', args: { ...smaller.args, steps: smaller.args.steps.map((s) => ({ ...s, status: 'done' })) } }, WRITE] },
    { text: 'ok' },
  ]);
  const first = await events(await handleRequest(request({ ...base, message: 'add password reset' }), { verify, fetchImpl: githubFetch(repo, model.handler) }));
  const q1 = first.find((e) => e.type === 'question');
  const second = await events(await handleRequest(request({ ...base, continue: true, state: stateOf(first), answer: { id: q1.id, choice: 'No email, just an admin reset' } }), {
    verify, fetchImpl: githubFetch(repo, model.handler),
  }));
  assertStringIncludes(toolResults(second, 'write_file')[0].summary, "needs the user's approval");
  const q2 = second.find((e) => e.type === 'question');
  assert(q2, 'the changed plan is shown again');
  const third = await events(await handleRequest(request({ ...base, message: 'go ahead', state: stateOf(second) }), { verify, fetchImpl: githubFetch(repo, model.handler) }));
  assertEquals(third.filter((e) => e.type === 'question').length, 0, 'marking steps done does not ask again');
  assertEquals(toolResults(third, 'write_file').map((r) => r.ok), [true]);
});

Deno.test('GitHub mode never waits for plan approval', async () => {
  const repo = fakeRepo({ 'a.txt': 'x\n' });
  const model = scriptedModel([{ calls: [BIG, WRITE] }, { text: 'ok' }]);
  const out = await events(await handleRequest(request({ ...base, message: 'add password reset', ci: { source: 'issue', number: 3 } }), {
    verify, fetchImpl: githubFetch(repo, model.handler),
  }));
  assertEquals(out.filter((e) => e.type === 'question').length, 0);
  assertEquals(toolResults(out, 'write_file').map((r) => r.ok), [true]);
});
