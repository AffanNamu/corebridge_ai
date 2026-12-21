import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { FINAL_REPORT_RULE, manualSteps, mergeSteps, parseSteps, stepsNote, stepsText, untoldSteps } from '../_shared/final_report.ts';

const f = (path: string, after: string | null, before: string | null = null) => ({ path, before, after });
const keys = (files: ReturnType<typeof f>[]) => manualSteps(files).map((s) => s.key);

Deno.test('new keys, migrations, functions, rules and placeholders become steps for the user', () => {
  const steps = manualSteps([
    f('supabase/functions/pay/index.ts', "Deno.env.get('PAYSTACK_SECRET'); Deno.env.get('SUPABASE_URL')"),
    f('supabase/migrations/2027_orders.sql', 'create table orders();'),
    f('web/src/map.ts', 'process.env.MAPS_KEY; process.env.NODE_ENV; const id = "YOUR_API_KEY"'),
    f('lib/main.dart', "const u = String.fromEnvironment('API_BASE');"),
    f('.github/workflows/release.yml', '${{ secrets.STORE_PASSWORD }} ${{ secrets.GITHUB_TOKEN }}'),
    f('firestore.rules', 'allow read;', 'deny;'),
  ]);
  assertEquals(new Set(steps.map((s) => s.key)), new Set(['PAYSTACK_SECRET', 'MAPS_KEY', 'YOUR_API_KEY', 'API_BASE', 'STORE_PASSWORD', 'firestore.rules', 'migration', 'pay']));
  assertStringIncludes(steps.find((s) => s.key === 'PAYSTACK_SECRET')!.text, 'Edge Functions → Secrets');
  assertStringIncludes(steps.find((s) => s.key === 'migration')!.text, '2027_orders.sql');
});

Deno.test('nothing is asked for what was set up before, for tests, docs, or removed files', () => {
  assertEquals(keys([f('a.ts', 'process.env.OLD_KEY; 1', 'process.env.OLD_KEY')]), []);
  assertEquals(keys([f('b.ts', 'process.env.OLD_KEY'), f('a.ts', '', 'process.env.OLD_KEY')]), []);
  assertEquals(keys([f('tests/a_test.ts', 'process.env.X_KEY'), f('docs/a.md', 'YOUR_API_KEY'), f('a.ts', null, 'process.env.X_KEY')]), []);
  assertEquals(keys([f('src/button.tsx', 'export const B = 1', 'x')]), []);
  assertEquals(keys([f('supabase/migrations/1_a.sql', 'x', 'y'), f('supabase/functions/_shared/a.ts', 'x')]), []);
});

Deno.test('only steps the report left out are added after it', () => {
  const steps = manualSteps([f('a.ts', 'process.env.PAY_KEY; process.env.MAPS_KEY')]);
  const left = untoldSteps(steps, 'All done. Set `PAY_KEY` in Vercel.');
  assertEquals(left.map((s) => s.key), ['MAPS_KEY']);
  assertStringIncludes(stepsText(left), '1. Set `MAPS_KEY`');
  assertEquals(untoldSteps(undefined, ''), []);
});

Deno.test('the note for the model also covers a branch that is not merged', () => {
  assertEquals(stepsNote([], { work: 'main', base: 'main', hasPullRequest: false }), '');
  assertStringIncludes(stepsNote([], { work: 'aro/x', base: 'main', hasPullRequest: false }), 'offer to open a pull request');
  assertStringIncludes(stepsNote([], { work: 'aro/x', base: 'main', hasPullRequest: true }), 'Merge the pull request');
});

Deno.test('steps are kept once and survive a saved state', () => {
  const a = manualSteps([f('a.ts', 'process.env.PAY_KEY')]);
  assertEquals(mergeSteps(a, a).length, 1);
  assertEquals(parseSteps(JSON.parse(JSON.stringify(a))), a);
  assertEquals(parseSteps([{ key: 1 }, null]), undefined);
  assertEquals(parseSteps('x'), undefined);
});

Deno.test('the report covers what was done, checked, still to do and recommended', () => {
  for (const part of ['What I did', 'What I checked', 'What you need to do', 'What I recommend next']) assert(FINAL_REPORT_RULE.includes(part));
});
