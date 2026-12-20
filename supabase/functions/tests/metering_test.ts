// Stage 4 metering: tool calls become usage rows (aro_resource_events), a request gets its own summary, and the
// user's usage is available next to their token usage. Metering never breaks a request.

import { assert, assertEquals } from 'jsr:@std/assert@1';
import { MAX_EVENTS, MeterSink, resourceOf } from '../_shared/metering.ts';
import type { ToolMeterEvent } from '../_shared/registry/executor.ts';
import { handleRequest as agent } from '../aro-agent/handler.ts';
import { handleRequest as router } from '../ai-router/handler.ts';
import { base, events, fakeRepo, githubFetch, request, scriptedModel, verify } from './agent_harness.ts';
import { testDb } from './pg.ts';

const opts = { sanitizeResources: false, sanitizeOps: false };
const ev = (over: Partial<ToolMeterEvent>): ToolMeterEvent => ({
  surface: 'code', tool: 'read_file', permission: 'read', environment: 'none', ok: true, ms: 1234, chars: 50, capped: false, ...over,
});

Deno.test('each call is counted in its unit: seconds where a machine ran, otherwise one call', () => {
  assertEquals(resourceOf(ev({})), { kind: 'tool_call', quantity: 1 });
  assertEquals(resourceOf(ev({ tool: 'run_command', environment: 'sandbox', ms: 2345 })), { kind: 'sandbox_seconds', quantity: 2.3 });
  assertEquals(resourceOf(ev({ tool: 'browse', environment: 'browser', ms: 500 })), { kind: 'browser_seconds', quantity: 0.5 });
  assertEquals(resourceOf(ev({ tool: 'cloud_blender', environment: 'gpu', ms: 61_000 })), { kind: 'gpu_seconds', quantity: 61 });
  assertEquals(resourceOf(ev({ tool: 'pc__files__read', environment: 'bridge' })), { kind: 'bridge_call', quantity: 1 });
  assertEquals(resourceOf(ev({ tool: 'supabase_sql', environment: 'service' })), { kind: 'service_call', quantity: 1 });
  assertEquals(resourceOf(ev({ tool: 'web_search' })), { kind: 'search_request', quantity: 1 });
  assertEquals(resourceOf(ev({ tool: 'read_webpage' })), { kind: 'web_fetch', quantity: 1 });
});

Deno.test({ name: 'a sink summarises, caps, writes once and never throws', ...opts, fn: async () => {
  const sink = new MeterSink();
  sink.add(ev({}));
  sink.add(ev({ tool: 'run_command', environment: 'sandbox', ms: 3000, ok: false }));
  sink.add(ev({ tool: 'web_search', chars: 900, capped: true }));
  assertEquals(sink.summary(), {
    calls: 3, failed: 1, seconds: 5.5, chars: 1000, capped: 1,
    byKind: { tool_call: 1, sandbox_seconds: 3, search_request: 1 },
  });

  const db = await testDb();
  assertEquals(await sink.flush(db, 'u1', 'trace-1'), 3);
  assertEquals(sink.events.length, 0, 'emptied');
  assertEquals(await sink.flush(db, 'u1', 'trace-1'), 0, 'nothing left to write');
  const rows = await db.sql<{ tool: string; kind: string; quantity: string; ok: boolean }>(
    'select tool, kind, quantity::text, ok from aro_resource_events order by id',
  );
  assertEquals(rows.map((r) => [r.tool, r.kind, Number(r.quantity), r.ok]), [
    ['read_file', 'tool_call', 1, true], ['run_command', 'sandbox_seconds', 3, false], ['web_search', 'search_request', 1, true],
  ]);

  const trace = await db.rpc<any>('aro_resource_trace', { p_user: 'u1', p_trace: 'trace-1' });
  assertEquals([trace.calls, Number(trace.seconds), trace.capped], [3, 5.5, 1]);
  assertEquals((await db.rpc<any>('aro_resource_trace', { p_user: 'u2', p_trace: 'trace-1' })).calls, 0, "another user's trace is empty");
  const usage = await db.rpc<any>('aro_resource_usage', { p_user: 'u1', p_days: 30 });
  assertEquals([usage.calls, usage.failed, usage.top_tools.length], [3, 1, 3]);
  assertEquals(Number(usage.by_kind.sandbox_seconds), 3);
  assertEquals(await db.rpc('aro_resource_events_prune', {}), 0);

  // Too many events: the rest are counted as dropped, not stored.
  const busy = new MeterSink();
  for (let i = 0; i < MAX_EVENTS + 5; i++) busy.add(ev({}));
  assertEquals([busy.events.length, busy.dropped], [MAX_EVENTS, 5]);

  // A database that fails, or none: no throw, nothing stored.
  const failing = new MeterSink();
  failing.add(ev({}));
  assertEquals(await failing.flush({ rpc: () => Promise.reject(new Error('down')) }, 'u1', 't'), 0);
  assertEquals(await new MeterSink().flush(null, 'u1', 't'), 0);

  assert((await db.sql<{ t: string[] }>('select aro_account_tables() as t'))[0]!.t.includes('aro_resource_events'));
}});

Deno.test({ name: 'an ARO Code request stores its tool calls and reports them in its usage event', ...opts, fn: async () => {
  const db = await testDb();
  const repo = fakeRepo({ 'README.md': '# hello\n' });
  const model = scriptedModel([
    { calls: [{ name: 'read_file', args: { path: 'README.md' } }, { name: 'calculate', args: { expression: '2+2' } }] },
    { text: 'The README says hello.' },
  ]);
  const out = await events(await agent(request({ ...base, message: 'what does the readme say?' }), {
    verify, db, fetchImpl: githubFetch(repo, model.handler),
  }));
  assertEquals(out.at(-1), { type: 'done', status: 'completed' });
  const usage = out.find((e) => e.type === 'usage');
  assertEquals([usage.resources.calls, usage.resources.failed], [2, 0]);
  assertEquals(usage.resources.byKind, { service_call: 1, tool_call: 1 }, 'read_file calls GitHub; calculate runs here');
  const rows = await db.sql<{ tool: string; surface: string; trace_id: string; user_id: string }>(
    'select tool, surface, trace_id, user_id from aro_resource_events order by id',
  );
  assertEquals(rows.map((r) => [r.tool, r.surface, r.user_id]), [['read_file', 'code', 'u1'], ['calculate', 'code', 'u1']]);
  assertEquals(rows[0]!.trace_id, usage.traceId, 'joins the model usage by trace');

  // The usage action returns tool usage next to token usage.
  const shown = await (await router(new Request('http://localhost/ai-router', {
    method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ action: 'usage', days: 7 }),
  }), { verify, db })).json();
  assertEquals(shown.resources.calls, 2);
}});
