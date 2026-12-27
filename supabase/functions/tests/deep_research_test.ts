// Deep research (_shared/deep_research.ts and research.report, mode "deep"): notes only with words that really stand in the
// source, a second search for what is missing, citations checked by code, fixed limits, and what stays unknown is said.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { checkCitations, checkFindings, DEEP, findingsBlock, stillOpen, wantsDeep } from '../_shared/deep_research.ts';
import { proposePlan as planFor } from '../_shared/orchestrator.ts';
import { type JobInput, researchReport } from '../aro-jobs/engines.ts';

const SOURCES = [
  { title: 'Grid report', url: 'https://grid.example/kano', text: 'In 2025, panels in Kano produced 5,200 kWh per year – more than in Lagos.' },
  { title: 'Prices', url: 'https://www.prices.example/solar/', text: 'Les prix ont baissé de 12 % en 2025.' },
];

Deno.test('notes: the quote must stand in the source, numbers must be there, repeats are dropped', () => {
  const n = checkFindings({
    findings: [
      { finding: 'Panels in Kano made 5200 kWh a year in 2025.', quote: 'panels in Kano produced 5,200 kWh per year - more', source: 1 },
      { finding: 'Prices fell by 21% in 2025.', quote: 'Les prix ont baissé de 12 %', source: 2 },
      { finding: 'Panels last for thirty years.', quote: 'panels last thirty years', source: 1 },
      { finding: 'The same thing said again.', quote: 'Panels in Kano produced 5,200 kWh per year: more', source: 1 },
      { finding: 'A page that is not there.', quote: 'panels in Kano produced', source: 9 },
      { finding: 'no quote', source: 1 },
    ],
    open_questions: ['How long do panels last in the heat of Kano?', 7],
    searches: ['solar panels Kano', 'panel lifetime hot climate'],
  }, SOURCES, [], ['Solar panels, Kano']);
  assertEquals(n.findings.map((f) => [f.source, f.text]), [[1, 'Panels in Kano made 5200 kWh a year in 2025.'], [2, '"Les prix ont baissé de 12 %"']], 'a wrong number is replaced by the words of the source');
  assertEquals(n.dropped, 3);
  assertEquals(n.open, ['How long do panels last in the heat of Kano?']);
  assertEquals(n.searches, ['panel lifetime hot climate'], 'a search already made is not made again');
  assertEquals(checkFindings({}, SOURCES), { findings: [], open: [], searches: [], dropped: 0 });
  const block = findingsBlock(n.findings, SOURCES);
  assertStringIncludes(block, '[1] Grid report\nhttps://grid.example/kano\n- Panels in Kano made 5200 kWh a year in 2025. ("panels in Kano');
  assertStringIncludes(block, '- "Les prix ont baissé de 12 %"');
  assertEquals(stillOpen([]), '');
});

Deno.test('citations: numbers without a source and links ARO never read are taken out and counted', () => {
  const c = checkCitations(
    'Good [1]. Wrong [7]. Mixed [2, 9] and [1–4].\n[Grid](https://grid.example/kano?utm_source=x) and [Invented](https://made-up.example/a_(b)) and [3](https://no.example).\n' +
      'Yours: [site](https://mine.example/).\n```js\nlist[9] = [8]\n```\nA year [2025] stays.',
    SOURCES, 'Compare with https://mine.example please',
  );
  assertEquals(c.text,
    'Good [1]. Wrong. Mixed [2] and [1][2].\n[Grid](https://grid.example/kano?utm_source=x) and Invented and .\n' +
      'Yours: [site](https://mine.example/).\n```js\nlist[9] = [8]\n```\nA year [2025] stays.');
  assertEquals([c.cited, c.removed], [[1, 2], 6]);
  assertEquals(checkCitations('Nothing cited.', SOURCES), { text: 'Nothing cited.', cited: [], removed: 0 });
});

Deno.test('the chat: "deep", "in depth", "thorough" ask for deep research; a plain report stays quick', () => {
  const mode = (t: string) => planFor(t)?.jobs[0].input.mode;
  for (const t of ['Do deep research on solar power in Kano', 'Research malaria vaccines in depth', 'Write a comprehensive report about cassava processing', 'I need thorough research on drone laws in Ghana']) {
    assertEquals([planFor(t)?.jobs[0].engine, mode(t)], ['research.report', 'deep'], t);
  }
  assertEquals([planFor('Write a report about cassava processing')?.jobs[0].engine, mode('Write a report about cassava processing')], ['research.report', undefined]);
  assertEquals(planFor('What is deep research?'), null);
  assert(!wantsDeep('Write a report about deep sea fishing'));
  assertEquals(researchReport.validate({ question: 'solar in Kano', mode: 'deep' }), null);
});

/** Runs the engine step by step against a fake web and a fake ARO. */
async function run(learn: (round: number, prompt: string) => unknown, draft: string, results = 6) {
  const searches: string[] = [], prompts: string[] = [], pages: string[] = [], steps: string[] = [];
  let round = 0;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://api.tavily.com')) {
      const q = JSON.parse(String(init?.body)).query as string;
      searches.push(q);
      return Response.json({ results: Array.from({ length: results }, (_, i) => ({ title: `${q} ${i}`, url: `https://${i < 5 ? 'same' : `h${searches.length}`}.example/${encodeURIComponent(q)}/${i}`, content: 'snippet' })) });
    }
    if (url.startsWith('https://aro.example')) {
      const body = JSON.parse(String(init?.body));
      const tool = body.tools?.[0]?.function?.name;
      const reply = (args: unknown) => Response.json({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 't', type: 'function', function: { name: tool, arguments: JSON.stringify(args) } }] } }] });
      if (tool === 'submit_research_plan') return reply({ queries: ['solar output Kano', 'solar price Nigeria'], outline: ['Output', 'Cost'] });
      if (tool === 'submit_findings') return reply(learn(++round, body.messages.at(-1).content));
      if (tool === 'submit_claims') return reply({ claims: [] });
      prompts.push(body.messages.at(-1).content);
      return Response.json({ choices: [{ message: { role: 'assistant', content: draft } }] });
    }
    pages.push(url);
    return new Response('<html><title>P</title><body><p>Panels give 5 kWh per day here and need cleaning after dust storms.</p></body></html>', { headers: { 'content-type': 'text/html' } });
  }) as typeof fetch;
  const job: JobInput = { id: 'j', userId: 'u', input: { question: 'How well do solar panels work in Kano?', mode: 'deep' }, sources: [], step: 'plan', stepState: {}, attempt: 1, maxAttempts: 4 };
  const ctx: any = { endpoints: [{ kind: 'openai', baseUrl: 'https://aro.example/v1', apiKey: 'k', model: 'aro', servedBy: 'aro' }], web: { env: (n: string) => (n === 'TAVILY_API_KEY' ? 'k' : undefined), fetchImpl }, fetchImpl, timeLeft: () => 100_000 };
  for (let i = 0; i < 12; i++) {
    steps.push(job.step);
    const r = await researchReport.step(job, ctx);
    if (r.kind !== 'continue') return { r: r as any, searches, prompts, pages, steps, state: job.stepState };
    job.step = r.step;
    job.stepState = JSON.parse(JSON.stringify(r.stepState));
  }
  throw new Error('never finished');
}

const note = (source: number, text = 'Panels need cleaning after dust storms.') => ({ finding: text, quote: 'need cleaning after dust storms', source });

Deno.test('deep research searches twice, writes from checked notes, and says what is still not known', async () => {
  const seen: string[] = [];
  const out = await run((round, prompt) => {
    seen.push(prompt);
    return round === 1
      ? { findings: [note(1), note(2), { finding: 'Invented.....', quote: 'words nobody wrote', source: 1 }], open_questions: ['Who cleans them?'], searches: ['solar panel cleaning cost Kano'] }
      : { findings: [note(7, 'Panels give 5 kWh a day.')], open_questions: ['What does cleaning cost?'], searches: ['one more search'] };
  }, '# Solar in Kano\n\nPanels work well in Kano but need regular cleaning after dust storms [1][44].\n\n## Output\nMore [7].');
  assertEquals(out.steps, ['plan', 'search', 'learn', 'search', 'learn', 'write', 'review']);
  assertEquals(out.searches, ['How well do solar panels work in Kano?', 'solar output Kano', 'solar price Nigeria', 'solar panel cleaning cost Kano'], 'the third round of searches is never made');
  const sources = out.state.sources as { url: string }[];
  assertEquals(new Set(sources.map((x) => x.url)).size, sources.length);
  assertEquals(sources.filter((x) => x.url.includes('same.example')).length, DEEP.perHost, 'one site cannot fill the report');
  assertStringIncludes(seen[1], 'Already noted:\n- [1] Panels need cleaning');
  assertStringIncludes(seen[1], `[${out.state.noted + 1}] `);
  assert(!seen[1].includes('\n[1] '), 'pages already read are not sent again');
  assertStringIncludes(out.prompts[0], 'Notes, by source:\n[1] ');
  assert(!out.prompts[0].includes('Invented'));
  assertEquals(out.r.kind, 'done');
  assertEquals([out.r.output.mode, out.r.output.rounds, out.r.output.cited], ['deep', 2, sources.length >= 7 ? 2 : 1]);
  const text = out.r.asset.version.text as string;
  assert(!text.includes('[44]'));
  assertStringIncludes(text, 'belonged to no source');
  assertStringIncludes(text, '## What is still not known');
  assertStringIncludes(text, '- What does cleaning cost?');
  assert(!text.includes('Who cleans them?'));
});

Deno.test('deep research still delivers when the notes are empty, and stops early when nothing is missing', async () => {
  const none = await run(() => ({ findings: [], open_questions: [], searches: [] }), '# Solar\n\nA report written from the pages themselves, with one source [1].');
  assertEquals(none.steps, ['plan', 'search', 'learn', 'write', 'review']);
  assertStringIncludes(none.prompts[0], 'Sources:\n[1] ');
  assert(!none.r.asset.version.text.includes('still not known'));
});
