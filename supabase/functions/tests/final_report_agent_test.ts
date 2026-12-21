// The end of a task (docs/FINAL_REPORT.md): what only the user can do is found in the commit, told to the model, and
// added after its report when the report leaves it out.
import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../aro-agent/handler.ts';
import { base, events, fakeRepo, githubFetch, PLAN, request, scriptedModel, verify } from './agent_harness.ts';

const FILES = [
  { name: 'write_file', args: { path: 'src/pay.ts', content: 'export const key = process.env.PAYSTACK_SECRET;\n' } },
  { name: 'write_file', args: { path: 'supabase/migrations/20270201_orders.sql', content: 'create table orders (id int);\n' } },
];

async function task(finalText: string, extra: Record<string, unknown> = {}) {
  const model = scriptedModel([
    { text: 'Adding payments.', calls: [PLAN, ...FILES] },
    { calls: [{ name: 'commit_and_push', args: { message: 'Add payments' } }] },
    { text: finalText },
  ]);
  const deps = { verify, fetchImpl: githubFetch(fakeRepo({ 'README.md': '# shop\n' }), model.handler) };
  let out = await events(await handleRequest(request({ ...base, message: 'Add payments', ...extra }), deps));
  // A migration is committed only after the user says yes; what they must do is kept through that stop.
  const ask = out.find((e) => e.type === 'confirm');
  if (ask) {
    const state = out.findLast((e) => e.type === 'state')!.state;
    out = await events(await handleRequest(request({ ...base, continue: true, state, confirm: { id: ask.id, approve: true } }), deps));
  }
  return { model, out, texts: out.filter((e) => e.type === 'text').map((e) => String(e.text)) };
}

Deno.test('the commit tells ARO what the user must do, and a report that says it is left as it is', async () => {
  const { model, out, texts } = await task('Payments are in. You need to: 1. Set `PAYSTACK_SECRET`. 2. Run the new migration.');
  assertStringIncludes(model.seen[0].messages[0].content, 'What you need to do');
  const told = JSON.stringify(model.seen.at(-1)!.messages);
  assertStringIncludes(told, 'for your final report');
  assertStringIncludes(told, 'PAYSTACK_SECRET');
  assertStringIncludes(told, 'They reach main once they are merged');
  assertFalse(texts.some((t) => t.includes('What you still need to do')), JSON.stringify(texts));
  assertEquals(out.at(-1), { type: 'done', status: 'completed' });
});

Deno.test('what the report forgets is added after it, once', async () => {
  const { out, texts } = await task('Payments are in. Set PAYSTACK_SECRET first.');
  const added = texts.at(-1)!;
  assertStringIncludes(added, '**What you still need to do**\n1. Run the new database migration');
  assertFalse(added.includes('PAYSTACK_SECRET'));
  assertEquals(texts.filter((t) => t.includes('What you still need to do')).length, 1);
  assertEquals(out.findLast((e) => e.type === 'state')!.state.manual, undefined, 'told once, not again next time');
});

Deno.test('a run for a GitHub comment keeps its one summary', async () => {
  const { model, texts } = await task('Done.', { ci: { source: 'issue', number: 3 } });
  assert(model.seen.length > 0);
  assertFalse(texts.some((t) => t.includes('What you still need to do')));
});
