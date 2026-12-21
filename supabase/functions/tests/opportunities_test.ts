// Finding opportunities without a link (stage 9): the chat request is recognised, the job searches with the user's own
// words, the shortlist links only to pages the search returned, a passed deadline closes a call whatever the model
// says, and a listing that asks for a fee is flagged.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { checkOpportunities, type JobEngine, opportunitiesMarkdown, researchReport } from '../aro-jobs/engines.ts';
import { runJob, type RunnerDeps } from '../aro-jobs/runner.ts';
import { browserTaskRequest, opportunityRequest, proposePlan } from '../_shared/orchestrator.ts';
import { detectSkill } from '../_shared/profile/skills.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const ENGINES: Record<string, JobEngine> = { 'research.report': researchReport };
const ARO: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://aro.example/v1', apiKey: 'k', model: 'aro-1.5', servedBy: 'aro' };

Deno.test('chat: "find me grants…" with no link is a search plan; advice questions and links are not', () => {
  assertEquals(opportunityRequest('Find me grants for women-led tech startups in Nigeria'), { kind: 'funding' });
  assertEquals(opportunityRequest('Search for remote junior Flutter developer jobs'), { kind: 'job' });
  assertEquals(opportunityRequest('Apply for scholarships for a master\'s in data science in Germany'), { kind: 'funding' });
  assertEquals(opportunityRequest('What fellowships are open for African journalists right now?'), { kind: 'funding' });
  assertEquals(opportunityRequest('How do I find a job after university?'), null);
  assertEquals(opportunityRequest('Apply for the grant at https://fund.example/call'), null, 'a link is a browser task');
  assertEquals(opportunityRequest('Write a cover letter for a job'), null);
  assertEquals(opportunityRequest('Find the bug in my code'), null);

  const p = proposePlan('Find me grants for women-led tech startups in Nigeria')!;
  assertEquals(p.jobs[0].engine, 'research.report');
  assertEquals(p.jobs[0].input, { question: 'Find me grants for women-led tech startups in Nigeria', mode: 'opportunities', kind: 'funding' });
  assert(p.notes.some((n) => n.includes('not your profile')));
  assert(!p.autoStart, 'the user approves the plan');
  // What the app sends when the user taps Apply on one: a browser task with the funding skill.
  const apply = 'Apply for this funding opportunity using my profile: "Women in Tech Grant 2027" (Tech Fund) at https://fund.example/wit';
  assert(browserTaskRequest(apply));
  assertEquals(detectSkill(apply), 'funding-opportunity-application');
  assertEquals(detectSkill('Apply for this job using my profile: "Flutter Developer" (Kora Labs) at https://jobs.example/1'), 'job-application');
  assertEquals(researchReport.validate({ question: 'grants for farmers', mode: 'opportunities', kind: 'loans' }), 'Unknown kind of opportunity.');
});

const SOURCES = [
  { title: 'Women in Tech Grant 2027', url: 'https://fund.example/wit', text: 'Applications open until 2027-03-31. Women-led startups in Nigeria.' },
  { title: 'Old Grant', url: 'https://old.example/grant', text: 'Deadline 2026-01-15.' },
  { title: 'Fast Cash Grant', url: 'https://scam.example/g', text: 'Pay a processing fee of $50 to apply.' },
];

Deno.test('checkOpportunities: links come from the sources, passed deadlines close, fees are flagged, open first', () => {
  const items = checkOpportunities([
    { title: 'Old Grant', source: 2, status: 'open', deadline: '2026-01-15' },
    { title: 'Women in Tech Grant 2027', organisation: 'Tech Fund', source: 1, status: 'open', deadline: '2027-03-31', eligibility: 'Women-led startups' },
    { title: 'Invented', source: 9, status: 'open' },
    { title: 'Fast Cash Grant', source: 3, status: 'uncertain', deadline: 'soon' },
    { title: 'Women in Tech Grant 2027', source: 1, status: 'open' },
    { title: 'x', source: 1, status: 'maybe' },
  ], SOURCES, '2026-12-21');
  assertEquals(items.map((o) => [o.title, o.status, o.url, o.deadline]), [
    ['Women in Tech Grant 2027', 'open', 'https://fund.example/wit', '2027-03-31'],
    ['Fast Cash Grant', 'uncertain', 'https://scam.example/g', ''],
    ['Old Grant', 'closed', 'https://old.example/grant', '2026-01-15'],
  ]);
  assert(items[1].warning?.includes('fee'));
  assertEquals(items[0].warning, undefined);
  const md = opportunitiesMarkdown('grants for women in tech', items, SOURCES, '2026-12-21');
  assertStringIncludes(md, '## 1. Women in Tech Grant 2027');
  assertStringIncludes(md, '**Status:** Closed');
  assertStringIncludes(md, '[Open the listing](https://fund.example/wit)');
  assertStringIncludes(md, 'nothing here guarantees');
});

Deno.test({ name: 'research.report opportunities: searches, reads pages, saves a checked shortlist', ...pg, fn: async () => {
  const db = await testDb();
  const queries: string[] = [];
  const world = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://api.tavily.com')) {
      queries.push(JSON.parse(String(init?.body)).query);
      return Response.json({ results: SOURCES.map((x) => ({ title: x.title, url: x.url, content: x.text })) });
    }
    if (url.startsWith('https://aro.example')) {
      const body = JSON.parse(String(init?.body));
      const tool = body.tools?.[0]?.function?.name;
      if (tool === 'submit_opportunities') {
        const args = { items: [
          { title: 'Women in Tech Grant 2027', organisation: 'Tech Fund', source: 1, status: 'open', deadline: '2027-03-31', location: 'Nigeria' },
          { title: 'Old Grant', source: 2, status: 'open', deadline: '2026-01-15' },
        ] };
        return Response.json({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: tool, arguments: JSON.stringify(args) } }] } }] });
      }
      return Response.json({ choices: [{ message: { role: 'assistant', content: 'no plan' } }] });
    }
    const page = SOURCES.find((x) => x.url === url);
    return new Response(`<html><body><p>${page?.text ?? 'page'}</p></body></html>`, { headers: { 'content-type': 'text/html' } });
  }) as typeof fetch;
  const question = 'Find me grants for women-led tech startups in Nigeria';
  const p = await db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: 't', jobs: [{ engine: 'research.report', input: { question, mode: 'opportunities', kind: 'funding' } }] }, p_approve: true });
  const deps: RunnerDeps = {
    db, engines: ENGINES, deadline: Date.now() + 120_000,
    context: (_j, timeLeft) => ({
      endpoints: [ARO], web: { env: (n: string) => (n === 'TAVILY_API_KEY' ? 'k' : undefined), fetchImpl: world }, fetchImpl: world, timeLeft,
      now: () => Date.parse('2026-12-21T10:00:00Z'),
    }),
  };
  assertEquals(await runJob(deps), 'completed');
  assert(queries.some((q) => q.includes('apply deadline 2026')), 'a search for open calls this year');
  const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: p.plan.jobs[0].id });
  assertEquals(done.output.mode, 'opportunities');
  assertEquals(done.output.opportunities.map((o: any) => [o.title, o.status]), [['Women in Tech Grant 2027', 'open'], ['Old Grant', 'closed']]);
  assertEquals(done.output.summary, '2 found, 1 not closed.');
  const asset = await db.rpc<any>('aro_asset_get', { p_user: 'u1', p_id: done.asset_id });
  assertEquals(asset.title, `Opportunities: ${question}`);
  assertEquals(asset.meta.report_kind, 'opportunities');
  assertStringIncludes(asset.text, 'Found on 2026-12-21 from 3 web pages.');
} });
