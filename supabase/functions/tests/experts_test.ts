// Specialist experts for ARO Code: picked from the files and the request; used while working and in review.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { EXPERTS, expertsBlock, expertsFor, reviewBlock, reviewExperts, sessionPaths } from '../_shared/experts.ts';
import { handleRequest } from '../aro-agent/handler.ts';
import { base, events, fakeRepo, githubFetch, PLAN, request, scriptedModel, verify } from './agent_harness.ts';

const names = (xs: { name: string }[]) => xs.map((x) => x.name);

Deno.test('experts are picked from the files and the words of the request', () => {
  assertEquals(names(expertsFor('fix the cart badge', ['lib/cart.dart', 'pubspec.yaml'])), ['flutter']);
  assertEquals(names(expertsFor('the dashboard is slow', [])), ['performance']);
  assertEquals(names(expertsFor('add a column', ['supabase/migrations/2026_add.sql', 'web/src/App.tsx'])), ['web-frontend', 'database'], 'tie: the most recent file wins');
  assertEquals(names(expertsFor('update the docker deploy', ['Dockerfile', '.github/workflows/ci.yml'])), ['devops']);
  assertEquals(expertsFor('rename a variable', ['README.md']), []);
  assert(!names(expertsFor('fix the login password bug', ['src/auth/login.ts'])).includes('security'), 'security works through its skill, not the prompt');
  assertEquals(expertsFor('slow flutter python sql docker', ['a.dart', 'b.py', 'c.sql', 'Dockerfile']).length, 2, 'at most two at once');
  assert(!names(expertsFor('the latest release', [])).includes('devops'), 'whole words only ("ci" is not in "latest")');
  for (const e of EXPERTS) assert(e.reviewOnly || e.guide.length > 0, `${e.name} has guidance`);
});

Deno.test('the reviewer adds the security reviewer whenever sensitive code is touched', () => {
  assertEquals(names(reviewExperts('add an orders table', ['supabase/migrations/2026_orders.sql'])), ['security', 'database']);
  assertEquals(names(reviewExperts('fix padding', ['lib/home.dart'])), ['flutter']);
  assertEquals(names(reviewExperts('fix the login screen', ['lib/home.dart'])), ['security', 'flutter']);
  assertEquals(names(reviewExperts('fix it', ['src/auth/session.ts'])), ['security']);
  assertEquals(names(reviewExperts('make the list faster', ['README.md'])), ['performance']);
  assertEquals(reviewExperts('fix a typo', ['README.md']), []);
  assertStringIncludes(reviewBlock(reviewExperts('x', ['a.sql'])), 'Security reviewer:\n- SQL, shell commands');
  assertStringIncludes(expertsBlock(expertsFor('x', ['a.dart'])), 'EXPERT FOCUS');
});

Deno.test('sessionPaths: files read or changed, staged files and paths named in the request', () => {
  const paths = sessionPaths([
    { role: 'user', text: 'x' },
    { role: 'assistant', text: '', toolCalls: [{ id: '1', name: 'read_file', args: { path: 'lib/a.dart' } }, { id: '2', name: 'list_files', args: { path: 'lib' } }] },
    { role: 'assistant', text: '', toolCalls: [{ id: '3', name: 'edit_file', args: { path: './lib/b.dart' } }] },
  ], { 'db/init.sql': 'x' }, 'look at src/server/api.ts please');
  assertEquals(paths, ['src/server/api.ts', 'lib/a.dart', 'lib/b.dart', 'db/init.sql']);
});

Deno.test('ARO Code: the expert follows the files, and the reviewer uses the matching checklists', async () => {
  const repo = fakeRepo({ 'lib/cart.dart': 'int count = 0;\n', 'supabase/migrations/001.sql': 'create table a();\n' });
  const model = scriptedModel([
    { calls: [{ name: 'read_file', args: { path: 'lib/cart.dart' } }] },
    { calls: [PLAN, { name: 'write_file', args: { path: 'supabase/migrations/002_orders.sql', content: 'create table orders(id int);\n' } }] },
    { calls: [{ name: 'commit_and_push', args: { message: 'Add orders table' } }] },
  ]);
  const out = await events(await handleRequest(request({ ...base, message: 'add an orders table for the cart' }), {
    verify, fetchImpl: githubFetch(repo, model.handler),
  }));
  // Migrations always ask before committing; the review runs first.
  assertEquals(out.at(-1), { type: 'done', status: 'awaiting_confirmation' });

  assert(!model.seen[0].messages[0].content.includes('EXPERT FOCUS'), 'no expert before any file is touched');
  assertStringIncludes(model.seen[1].messages[0].content, 'Flutter & Dart expert');
  assertStringIncludes(model.seen[2].messages[0].content, 'Database & SQL expert');
  const shown = out.filter((e) => e.type === 'experts').map((e) => e.experts.map((x: any) => x.name).join(','));
  assertEquals(shown, ['flutter', 'database,flutter']);

  const reviewer = model.reviewsSeen[0].messages[0].content;
  assertStringIncludes(reviewer, 'Security reviewer:');
  assertStringIncludes(reviewer, 'Database & SQL expert:');
  assertEquals(out.find((e) => e.type === 'review').experts, ['Security reviewer', 'Database & SQL expert']);
});
