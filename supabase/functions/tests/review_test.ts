// The fresh-context reviewer: ECC-style checklist, confidence filtering and
// severity, so only real, provable problems block a commit.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { CODE_REVIEW_CHECKLIST, filterIssues, formatIssues, REVIEW_TOOL, runReview } from '../_shared/review.ts';
import type { Endpoint } from '../_shared/llm/types.ts';

const ARO: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://aro.example/v1', apiKey: 'k', model: 'aro-1.5', servedBy: 'aro' };

function reviewer(args: unknown, seen: any[] = []): typeof fetch {
  return (async (_url: string, init: RequestInit) => {
    seen.push(JSON.parse(String(init.body)));
    return Response.json({
      choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'r', type: 'function', function: { name: 'submit_review', arguments: JSON.stringify(args) } }] } }],
    });
  }) as typeof fetch;
}

Deno.test('unsure blockers become notes, noise is dropped, style never blocks', () => {
  const out = filterIssues([
    { severity: 'blocker', category: 'security', confidence: 95, problem: 'API key in source', failure: 'anyone with the repo can use it' },
    { severity: 'blocker', category: 'bug', confidence: 70, problem: 'maybe null' },
    { severity: 'blocker', category: 'quality', confidence: 99, problem: 'bad name' },
    { severity: 'minor', category: 'performance', confidence: 30, problem: 'could be faster' },
    { severity: 'blocker', problem: 'old-style issue without confidence' },
  ]);
  assertEquals(out.map((i) => [i.severity, i.problem]), [
    ['blocker', 'API key in source'],
    ['minor', 'maybe null'],
    ['minor', 'bad name'],
    ['blocker', 'old-style issue without confidence'],
  ]);
});

Deno.test('issues show category and how they fail', () => {
  const text = formatIssues([{ severity: 'blocker', category: 'data_loss', file: 'db/001.sql', problem: 'Drops users.email', failure: 'the app still reads it' }]);
  assertEquals(text, '- [blocker, data loss] db/001.sql: Drops users.email (fails when: the app still reads it)');
});

Deno.test('the review tool accepts the new fields, and old answers still validate', async () => {
  const props = (REVIEW_TOOL.parameters as any).properties.issues.items.properties;
  assert(props.category && props.confidence && props.failure);
  assertStringIncludes(CODE_REVIEW_CHECKLIST, 'security (blocker)');

  const sure = await runReview([ARO], 'sys', 'diff', {
    fetchImpl: reviewer({ verdict: 'revise', issues: [{ severity: 'blocker', category: 'security', confidence: 90, file: 'a.ts', problem: 'SQL built from input', failure: "name = \"' OR 1=1\" returns every row" }] }),
  });
  assertEquals(sure?.verdict, 'revise');
  assertEquals(sure?.blockers[0].failure, "name = \"' OR 1=1\" returns every row");

  const unsure = await runReview([ARO], 'sys', 'diff', {
    fetchImpl: reviewer({ verdict: 'revise', issues: [{ severity: 'blocker', category: 'bug', confidence: 60, problem: 'might be off by one' }] }),
  });
  assertEquals(unsure?.verdict, 'approve', 'a blocker under 80% confidence does not stop the commit');
  assertEquals(unsure?.issues[0].severity, 'minor');

  const old = await runReview([ARO], 'sys', 'diff', { fetchImpl: reviewer({ verdict: 'revise', issues: [{ severity: 'blocker', problem: 'x is never used' }] }) });
  assertEquals(old?.verdict, 'revise');

  const bad = await runReview([ARO], 'sys', 'diff', { fetchImpl: reviewer({ verdict: 'revise', issues: [{ severity: 'blocker', confidence: 150, problem: 'x' }] }) });
  assertEquals(bad, null, 'an out-of-schema answer never blocks the work');
});
