// Phase 3: background jobs (aro_job_* database functions, the runner, aro-jobs, engines).

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../aro-jobs/handler.ts';
import { type JobEngine, researchReport, testEcho, textDocument } from '../aro-jobs/engines.ts';
import { runJob, type RunnerDeps } from '../aro-jobs/runner.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const ENGINES: Record<string, JobEngine> = { 'test.echo': testEcho, 'research.report': researchReport, 'text.document': textDocument };
const ARO: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://aro.example/v1', apiKey: 'k', model: 'aro-1.5', servedBy: 'aro' };

async function freshDb(): Promise<TestDb> {
  const db = await testDb();
  await db.sql(`update aro_engines set status = 'live' where id = 'test.echo'`);
  return db;
}

function runner(db: TestDb, extra: Partial<RunnerDeps> = {}): RunnerDeps {
  return {
    db, engines: ENGINES, deadline: Date.now() + 120_000,
    context: (_job, timeLeft) => ({ endpoints: [ARO], web: { env: () => undefined }, timeLeft }),
    ...extra,
  };
}

const plan = (db: TestDb, uid: string, jobs: unknown[], approve = false, extra: Record<string, unknown> = {}) =>
  db.rpc<any>('aro_job_plan_create', { p_user: uid, p_plan: { title: 'Test plan', jobs, ...extra }, p_approve: approve });

async function states(db: TestDb, planId: string): Promise<string[]> {
  return (await db.rpc<any>('aro_job_plan_get', { p_user: 'u1', p_plan: planId })).jobs.map((j: any) => j.state);
}

Deno.test({ name: 'jobs: a plan waits for approval, then runs step by step and saves its result as an asset', ...pg, fn: async () => {
  const db = await freshDb();
  const created = await plan(db, 'u1', [{ engine: 'test.echo', title: 'Echo', input: { text: 'hello' } }], false, { conversation_id: 'c1' });
  assertEquals(created.plan.state, 'proposed');
  assertEquals(created.plan.jobs[0].state, 'waiting_for_user_approval');
  // Nothing runs before approval, and proposals are not listed as jobs.
  assertEquals(await runJob(runner(db)), 'none');
  assertEquals((await db.rpc<any[]>('aro_job_list', { p_user: 'u1', p_filter: {} })).length, 0);
  const approved = await db.rpc<any>('aro_job_plan_approve', { p_user: 'u1', p_plan: created.plan.id });
  assertEquals(approved.plan.jobs[0].state, 'queued');
  assertEquals(approved.plan.jobs[0].stage, 'Queued');
  const claimed = await db.rpc<any>('aro_job_claim', { p_job: null, p_lease_seconds: 150 });
  assertEquals(claimed.stage, 'Starting');
  await db.sql(`update aro_jobs set lease_until = now() - interval '1 second', attempt = 0 where id = $1`, [claimed.id]);
  assertEquals(await runJob(runner(db)), 'completed');
  const job = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: created.plan.jobs[0].id });
  assertEquals(job.state, 'completed');
  assertEquals(job.progress, 1);
  assertEquals(job.output.steps, 2);
  assertEquals(job.events.map((e: any) => e.to), ['waiting_for_user_approval', 'queued', 'running', 'processing', 'completed']);
  assertEquals(job.stage, 'Done');
  // Without pg_cron (tests) nothing is scheduled, and only an aro-jobs URL is accepted.
  assertStringIncludes(await db.rpc<string>('aro_jobs_schedule', { p_url: 'https://x.supabase.co/functions/v1/aro-jobs' }), 'not installed');
  const asset = await db.rpc<any>('aro_asset_get', { p_user: 'u1', p_id: job.asset_id });
  assertEquals(asset.source, 'job');
  assertEquals(asset.text, 'TEST OUTPUT, NOT AI: hello');
  // Other users see nothing.
  assertEquals(await db.rpc('aro_job_get', { p_user: 'u2', p_job: job.id }), null);
  assertEquals((await db.rpc<any>('aro_job_plan_approve', { p_user: 'u2', p_plan: created.plan.id })).error, 'Plan not found.');
  assertEquals((await db.rpc<any[]>('aro_job_list', { p_user: 'u1', p_filter: { conversation_id: 'c1' } })).length, 1);
} });

Deno.test({ name: 'jobs: dependencies run in order; a failure stops what depends on it', ...pg, fn: async () => {
  const db = await freshDb();
  const p = (await plan(db, 'u1', [
    { engine: 'test.echo', title: 'A', input: { text: 'a' } },
    { engine: 'test.echo', title: 'B', input: { text: 'b' }, depends_on: [0] },
    { engine: 'test.echo', title: 'C', input: { text: 'c' }, depends_on: [0, 1, 7] },
  ], true)).plan;
  assertEquals(p.jobs.map((j: any) => j.state), ['queued', 'waiting_for_dependency', 'waiting_for_dependency']);
  assertEquals(p.jobs[2].depends_on.length, 2);
  await runJob(runner(db));
  assertEquals(await states(db, p.id), ['completed', 'queued', 'waiting_for_dependency']);
  await runJob(runner(db));
  await runJob(runner(db));
  assertEquals(await states(db, p.id), ['completed', 'completed', 'completed']);

  const q = (await plan(db, 'u1', [
    { engine: 'test.echo', title: 'Bad', input: { text: 'x', fatal: true } },
    { engine: 'test.echo', title: 'After', input: { text: 'y' }, depends_on: [0] },
  ], true)).plan;
  assertEquals(await runJob(runner(db)), 'failed');
  const after = (await db.rpc<any>('aro_job_plan_get', { p_user: 'u1', p_plan: q.id })).jobs;
  assertEquals(after.map((j: any) => j.state), ['failed', 'failed']);
  assertEquals(after[0].error_message, 'Planned fatal failure.');
  assertStringIncludes(after[1].error_message, '"Bad" did not finish');
} });

Deno.test({ name: 'jobs: failed steps are retried, then the job fails for good', ...pg, fn: async () => {
  const db = await freshDb();
  const ok = (await plan(db, 'u1', [{ engine: 'test.echo', input: { text: 'r', fail_times: 2 } }], true)).plan.jobs[0];
  assertEquals(await runJob(runner(db)), 'retry');
  assertEquals(await runJob(runner(db)), 'retry');
  assertEquals(await runJob(runner(db)), 'completed');
  assertEquals((await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: ok.id })).attempt, 3);

  const bad = (await plan(db, 'u1', [{ engine: 'test.echo', input: { text: 'r', fail_times: 9 } }], true)).plan.jobs[0];
  for (let i = 0; i < 3; i++) await runJob(runner(db));
  const job = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: bad.id });
  assertEquals(job.state, 'failed');
  assertEquals(job.error_message, 'Planned failure 3.');
} });

Deno.test({ name: 'jobs: credits are reserved on approval, kept on success, returned on cancel or failure', ...pg, fn: async () => {
  const db = await freshDb();
  await db.sql(`update aro_engines set credits_per_job = 5 where id = 'test.echo'`);
  const balance = async () => (await db.sql<{ balance: number }>(`select balance from aro_credit_balances where user_id = 'u1'`))[0]?.balance ?? 0;
  const poor = (await plan(db, 'u1', [{ engine: 'test.echo', input: { text: 'x' } }])).plan;
  assertEquals(poor.total_credits, 5);
  assertStringIncludes((await db.rpc<any>('aro_job_plan_approve', { p_user: 'u1', p_plan: poor.id })).error, 'needs 5 credits');
  await db.rpc('aro_add_credits', { p_user: 'u1', p_amount: 12, p_reason: 'test' });

  const cancelMe = (await plan(db, 'u1', [{ engine: 'test.echo', input: { text: 'x' } }, { engine: 'test.echo', input: { text: 'y' }, depends_on: [0] }], true)).plan;
  assertEquals(await balance(), 2);
  const cancelled = await db.rpc<any>('aro_job_plan_cancel', { p_user: 'u1', p_plan: cancelMe.id });
  assertEquals(cancelled.plan.jobs.map((j: any) => j.state), ['cancelled', 'cancelled']);
  assertEquals(await balance(), 12);

  const keep = (await plan(db, 'u1', [{ engine: 'test.echo', input: { text: 'x' } }], true)).plan.jobs[0];
  await runJob(runner(db));
  assertEquals(await balance(), 7);
  assertEquals((await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: keep.id })).charged_credits, 5);

  await plan(db, 'u1', [{ engine: 'test.echo', input: { text: 'x', fatal: true } }], true);
  assertEquals(await balance(), 2);
  await runJob(runner(db));
  assertEquals(await balance(), 7);
  // A finished job can't be cancelled.
  assertEquals((await db.rpc<any>('aro_job_cancel', { p_user: 'u1', p_job: keep.id })).error, 'This job has already finished.');
} });

Deno.test({ name: 'jobs: one runner per job; an expired lease is taken over; a stale runner cannot finish', ...pg, fn: async () => {
  const db = await freshDb();
  const job = (await plan(db, 'u1', [{ engine: 'test.echo', input: { text: 'x' } }], true)).plan.jobs[0];
  const first = await db.rpc<any>('aro_job_claim', { p_job: null, p_lease_seconds: 150 });
  assertEquals(first.id, job.id);
  assertEquals(await db.rpc('aro_job_claim', { p_job: null, p_lease_seconds: 150 }), null);
  await db.sql(`update aro_jobs set lease_until = now() - interval '1 second' where id = $1`, [job.id]);
  const second = await db.rpc<any>('aro_job_claim', { p_job: job.id, p_lease_seconds: 150 });
  assertEquals(second.attempt, 2);
  assert(second.lease_token !== first.lease_token);
  assertEquals(await db.rpc('aro_job_progress', { p_job: job.id, p_token: first.lease_token, p_patch: { stage: 'x' }, p_lease_seconds: 150 }), false);
  assertEquals((await db.rpc<any>('aro_job_complete', { p_job: job.id, p_token: first.lease_token, p_output: {}, p_asset: null })).error, 'The job is no longer running.');
  // Cancelling while it runs: the runner's next report is refused.
  await db.rpc('aro_job_cancel', { p_user: 'u1', p_job: job.id });
  assertEquals(await db.rpc('aro_job_progress', { p_job: job.id, p_token: second.lease_token, p_patch: {}, p_lease_seconds: 150 }), false);
} });

Deno.test({ name: 'jobs: a runner out of time hands the job back without using an attempt; deadlines fail stuck jobs', ...pg, fn: async () => {
  const db = await freshDb();
  const job = (await plan(db, 'u1', [{ engine: 'test.echo', input: { text: 'x' } }], true)).plan.jobs[0];
  let t = Date.now();
  // The first step uses up the time: the runner yields before the next step.
  const slow: RunnerDeps = runner(db, { now: () => t, deadline: t + 40_000, engines: { 'test.echo': { ...testEcho, step: async (j, c) => { t += 20_000; return testEcho.step(j, c); } } } });
  assertEquals(await runJob(slow), 'yielded');
  const after = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  assertEquals(after.attempt, 0);
  assertEquals(after.state, 'processing');
  assertEquals(await runJob(runner(db)), 'completed');

  const stuck = (await plan(db, 'u1', [{ engine: 'test.echo', input: { text: 'x' } }], true)).plan.jobs[0];
  await db.sql(`update aro_jobs set deadline_at = now() - interval '1 minute' where id = $1`, [stuck.id]);
  assertEquals(await db.rpc('aro_jobs_expire', {}), 1);
  assertStringIncludes((await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: stuck.id })).error_message, 'took too long');
} });

Deno.test({ name: 'jobs: plans are validated', ...pg, fn: async () => {
  const db = await freshDb();
  assertEquals((await plan(db, 'u1', [])).error, 'A plan has 1 to 5 steps.');
  assertEquals((await plan(db, 'u1', Array(6).fill({ engine: 'test.echo', input: { text: 'x' } }))).error, 'A plan has 1 to 5 steps.');
  assertEquals((await plan(db, 'u1', [{ engine: 'video.wan', input: {} }])).error, 'That kind of job is not available yet.');
  await db.sql(`update aro_engines set status = 'off' where id = 'test.echo'`);
  assertEquals((await plan(db, 'u1', [{ engine: 'test.echo', input: {} }])).error, 'That kind of job is not available yet.');
  assertEquals((await plan(db, 'u1', [{ engine: 'text.document', input: {} }], false, { project_id: crypto.randomUUID() })).error, 'Project not found.');
} });

// ------------------------------------------------------------ the function

function call(db: TestDb, uid: string | null, body: Record<string, unknown>, extra: { headers?: Record<string, string>; pending?: Promise<unknown>[]; engines?: Record<string, JobEngine>; bootedAt?: number } = {}) {
  const req = new Request('http://localhost/aro-jobs', {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t', ...extra.headers }, body: JSON.stringify(body),
  });
  return handleRequest(req, {
    verify: () => Promise.resolve(uid ? { uid } : null), db, env: () => undefined,
    engines: extra.engines ?? ENGINES, endpointsFor: () => [ARO],
    background: extra.pending ? (p) => extra.pending!.push(p) : undefined, bootedAt: extra.bootedAt,
  }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

Deno.test({ name: 'aro-jobs: submit runs in the background; watching shows the result; others are kept out', ...pg, fn: async () => {
  const db = await freshDb();
  const pending: Promise<unknown>[] = [];
  const out = await call(db, 'u1', { action: 'job_submit', engine: 'test.echo', title: 'Say hi', input: { text: 'hi' }, conversation_id: 'c9' }, { pending });
  assertEquals(out.status, 200);
  assertEquals(out.plan.state, 'approved');
  await Promise.all(pending);
  const watched = await call(db, 'u1', { action: 'plan_get', plan_id: out.plan.id });
  assertEquals(watched.plan.jobs[0].state, 'completed');
  assert(watched.plan.jobs[0].asset_id);
  assertEquals((await call(db, 'u2', { action: 'plan_get', plan_id: out.plan.id })).status, 404);
  assertEquals((await call(db, 'u1', { action: 'job_list', conversation_id: 'c9' })).jobs.length, 1);
  assertEquals((await call(db, 'u1', { action: 'job_get', id: out.plan.jobs[0].id })).job.events.length, 5);
  assertEquals((await call(db, null, { action: 'job_list' })).status, 401);
  assertEquals((await call(db, 'u1', { action: 'job_submit', engine: 'nope', input: {} })).status, 400);
  assertEquals((await call(db, 'u1', { action: 'job_submit', engine: 'text.document', input: { brief: 'x' } })).error, 'Say what to write.');
  assertEquals((await call(db, 'u1', { action: 'plan_get', plan_id: 'nope' })).status, 400);
  const engines = await call(db, 'u1', { action: 'engines' });
  assert(engines.engines.some((e: any) => e.id === 'research.report'));
} });

Deno.test({ name: 'aro-jobs: approve and cancel plans; the scheduled tick needs its token and runs waiting jobs', ...pg, fn: async () => {
  const db = await freshDb();
  const p = (await plan(db, 'u1', [{ engine: 'test.echo', input: { text: 'x' } }])).plan;
  const approved = await call(db, 'u1', { action: 'plan_approve', plan_id: p.id });
  assertEquals(approved.plan.jobs[0].state, 'queued');
  assertEquals((await call(db, 'u1', { action: 'tick' }, { headers: { 'x-aro-tick-token': 'wrong' } })).status, 401);
  const token = (await db.sql<{ tick_token: string }>('select tick_token from aro_job_settings'))[0].tick_token;
  const tick = await call(db, null, { action: 'tick' }, { headers: { 'x-aro-tick-token': token } });
  assertEquals(tick.status, 200);
  assertEquals(tick.ran[p.jobs[0].id], 'completed');
  const q = (await plan(db, 'u1', [{ engine: 'test.echo', input: { text: 'x' } }])).plan;
  assertEquals((await call(db, 'u1', { action: 'plan_cancel', plan_id: q.id })).plan.state, 'cancelled');
  assertEquals((await call(db, 'u1', { action: 'plan_approve', plan_id: q.id })).error, 'This plan was cancelled.');
} });

// --------------------------------------------------------------- engines

/** A fake ARO server + Tavily search + web pages. */
function fakeWorld(log: string[] = []) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    log.push(url);
    if (url.startsWith('https://api.tavily.com')) {
      const q = JSON.parse(String(init?.body)).query;
      return Response.json({ results: [
        { title: `About ${q}`, url: `https://news.example/${encodeURIComponent(q)}`, content: 'Solar panels in Kano produce 5 kWh per day.' },
        { title: 'Energy facts', url: 'https://facts.example/solar', content: 'Panels cost less every year.' },
      ] });
    }
    if (url.startsWith('https://aro.example')) {
      const body = JSON.parse(String(init?.body));
      const tool = body.tools?.[0]?.function?.name;
      const reply = (args: unknown) => Response.json({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 't', type: 'function', function: { name: tool, arguments: JSON.stringify(args) } }] } }] });
      if (tool === 'submit_research_plan') return reply({ queries: ['solar Kano output', 'solar cost trend'], outline: ['Output', 'Cost'] });
      if (tool === 'submit_claims') return reply({ claims: ['Solar panels in Kano produce 5 kWh per day.'] });
      if (tool === 'submit_verdicts') return reply({ verdicts: [{ claim: 1, verdict: 'supported', source: 1 }] });
      const system = body.messages[0].content as string;
      const text = system.includes('research report')
        ? '# Solar in Kano\n\nSolar panels in Kano produce about 5 kWh per day [1], and prices keep falling [2].\n\n## Output\nDetails [1].'
        : '# Sunrise\n\n[Verse 1]\nThe sun comes up over the hills\n\n[Chorus]\nRise up, rise up';
      return Response.json({ choices: [{ message: { role: 'assistant', content: `<think>plan</think>${text}` } }], usage: { prompt_tokens: 100, completion_tokens: 50 } });
    }
    return new Response('<html><title>Page</title><body><p>Solar panels in Kano produce 5 kWh per day on average.</p></body></html>', { headers: { 'content-type': 'text/html' } });
  }) as typeof fetch;
}

Deno.test({ name: 'research.report: plans, searches, writes with citations, checks claims, saves a document', ...pg, fn: async () => {
  const db = await freshDb();
  const log: string[] = [];
  const usage: unknown[] = [];
  const job = (await plan(db, 'u1', [{ engine: 'research.report', input: { question: 'How much power do solar panels make in Kano?' } }], true)).plan.jobs[0];
  const deps = runner(db, {
    context: (_j, timeLeft) => ({
      endpoints: [ARO], web: { env: (n: string) => (n === 'TAVILY_API_KEY' ? 'k' : undefined), fetchImpl: fakeWorld(log) },
      fetchImpl: fakeWorld(log), timeLeft, onUsage: (u) => usage.push(u),
    }),
  });
  assertEquals(await runJob(deps), 'completed');
  const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  assertEquals(done.events.map((e: any) => e.to), ['waiting_for_user_approval', 'queued', 'running', 'processing', 'reviewing', 'completed']);
  assertEquals(done.output.confidence, 'high');
  assertEquals(done.output.sources, 4);
  const asset = await db.rpc<any>('aro_asset_get', { p_user: 'u1', p_id: done.asset_id });
  assertEquals(asset.kind, 'document');
  assertEquals(asset.mime, 'text/markdown');
  assertStringIncludes(asset.text, '# Solar in Kano');
  assertStringIncludes(asset.text, '## Sources');
  assertStringIncludes(asset.text, 'ARO Verified — confidence: High');
  assert(!asset.text.includes('<think>'));
  assert(log.filter((u) => u.startsWith('https://api.tavily.com')).length >= 2);
  assert(usage.length >= 1);
} });

Deno.test({ name: 'research.report: no sources found is a clear failure; an unreachable model is retried', ...pg, fn: async () => {
  const db = await freshDb();
  const job = (await plan(db, 'u1', [{ engine: 'research.report', input: { question: 'something nobody wrote about' } }], true)).plan.jobs[0];
  const empty = (async (input: string | URL | Request) =>
    String(input).startsWith('https://api.tavily.com') ? Response.json({ results: [] }) : new Response('down', { status: 503 })) as typeof fetch;
  const deps = runner(db, { context: (_j, timeLeft) => ({ endpoints: [ARO], web: { env: (n: string) => (n === 'TAVILY_API_KEY' ? 'k' : undefined), fetchImpl: empty }, fetchImpl: empty, timeLeft }) });
  assertEquals(await runJob(deps), 'failed');
  assertStringIncludes((await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id })).error_message, 'No web sources');

  const doc = (await plan(db, 'u1', [{ engine: 'text.document', input: { brief: 'a poem about rain', kind: 'story' } }], true)).plan.jobs[0];
  assertEquals(await runJob(deps), 'retry');
  const after = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: doc.id });
  assertEquals(after.state, 'queued');
  assertStringIncludes(after.error_message, '503');
} });

Deno.test({ name: 'text.document: writes lyrics as a text asset titled from the document', ...pg, fn: async () => {
  const db = await freshDb();
  const job = (await plan(db, 'u1', [{ engine: 'text.document', input: { brief: 'Afrobeat song about sunrise', kind: 'lyrics' } }], true)).plan.jobs[0];
  const deps = runner(db, { context: (_j, timeLeft) => ({ endpoints: [ARO], web: { env: () => undefined }, fetchImpl: fakeWorld(), timeLeft }) });
  assertEquals(await runJob(deps), 'completed');
  const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  const asset = await db.rpc<any>('aro_asset_get', { p_user: 'u1', p_id: done.asset_id });
  assertEquals(asset.kind, 'text');
  assertEquals(asset.title, 'Sunrise');
  assertStringIncludes(asset.text, '[Chorus]');
  assertEquals(textDocument.validate({ brief: 'ok then', kind: 'hologram' }), 'Unknown kind of document.');
  assertEquals(researchReport.validate({ question: 'hi' }), 'Say what the report should be about.');
} });

Deno.test({ name: 'research.report idea mode: competitors searched, a verdict given, saved as an idea check', ...pg, fn: async () => {
  const db = await freshDb();
  const queries: string[] = [];
  const world = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://api.tavily.com')) {
      const q = JSON.parse(String(init?.body)).query;
      queries.push(q);
      return Response.json({ results: [{ title: `About ${q}`, url: `https://n.example/${encodeURIComponent(q)}`, content: 'Two delivery apps already serve Jalingo.' }] });
    }
    if (url.startsWith('https://aro.example')) {
      const body = JSON.parse(String(init?.body));
      const tool = body.tools?.[0]?.function?.name;
      if (tool) return Response.json({ choices: [{ message: { role: 'assistant', content: 'no tools today' } }] });
      return Response.json({ choices: [{ message: { role: 'assistant', content: '# Food delivery in Jalingo\n\n**Verdict: CHECK FIRST** Two apps exist [1].\n\n## The problem\nText [1].' } }] });
    }
    return new Response('<p>page</p>', { headers: { 'content-type': 'text/html' } });
  }) as typeof fetch;
  const job = (await plan(db, 'u1', [{ engine: 'research.report', input: { question: 'Should I build a food delivery app for Jalingo?', mode: 'idea' } }], true)).plan.jobs[0];
  const deps = runner(db, { context: (_j, timeLeft) => ({ endpoints: [ARO], web: { env: (n: string) => (n === 'TAVILY_API_KEY' ? 'k' : undefined), fetchImpl: world }, fetchImpl: world, timeLeft }) });
  assertEquals(await runJob(deps), 'completed');
  assert(queries.some((q) => q.includes('competitors')), 'competitors were searched even without a model plan');
  const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  assertEquals(done.output.verdict, 'CHECK FIRST');
  const asset = await db.rpc<any>('aro_asset_get', { p_user: 'u1', p_id: done.asset_id });
  assertEquals(asset.title, 'Idea check: Should I build a food delivery app for Jalingo?');
  assertEquals(asset.meta.report_kind, 'idea');
  assertEquals(researchReport.validate({ question: 'hi', mode: 'idea' }), 'Describe your idea in a few words.');
  assertEquals(researchReport.validate({ question: 'a long enough question', mode: 'poem' }), 'Unknown report mode.');
} });

Deno.test({ name: 'aro-jobs: a worker near the end of its life does not start a job (the runtime would stop it mid-step)', ...pg, fn: async () => {
  const db = await freshDb();
  const p = (await plan(db, 'u1', [{ engine: 'test.echo', input: { text: 'x' } }], true)).plan;
  const token = (await db.sql<{ tick_token: string }>('select tick_token from aro_job_settings'))[0].tick_token;
  const old = await call(db, null, { action: 'tick' }, { headers: { 'x-aro-tick-token': token }, bootedAt: Date.now() - 130_000 });
  assertEquals(old.ran[p.jobs[0].id], 'none');
  assertEquals((await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: p.jobs[0].id })).attempt, 0);
  const fresh = await call(db, null, { action: 'tick' }, { headers: { 'x-aro-tick-token': token }, bootedAt: Date.now() });
  assertEquals(fresh.ran[p.jobs[0].id], 'completed');
} });
