// ARO Code skills: SKILL.md files, bundled, matched to requests, shown to the agent, opened with read_skill.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { renderBundle } from '../_shared/skills/build.ts';
import { matchSkills, parseSkill, skillByName, SKILLS, skillsBlock, skillScore } from '../_shared/skills/index.ts';
import { handleRequest, skillsForRun, systemPrompt } from '../aro-agent/handler.ts';
import { createState } from '../aro-agent/state.ts';
import { base, events, fakeRepo, githubFetch, PLAN, request, scriptedModel, verify } from './agent_harness.ts';

const DIR = new URL('../_shared/skills/', import.meta.url);

Deno.test('the skills bundle matches the SKILL.md files (run build.ts after editing a skill)', () => {
  assertEquals(Deno.readTextFileSync(new URL('bundle.ts', DIR)), renderBundle(DIR));
});

Deno.test('every skill is well-formed, short enough for ARO, and credited when adapted', () => {
  const notices = Deno.readTextFileSync(new URL('../../../THIRD_PARTY_NOTICES.md', import.meta.url));
  assert(SKILLS.length >= 8);
  assertEquals(new Set(SKILLS.map((s) => s.name)).size, SKILLS.length);
  for (const s of SKILLS) {
    assert(s.triggers.length > 0, `${s.name} has triggers`);
    assert(s.body.length < 2_600, `${s.name} is short (${s.body.length} chars)`);
    assert(s.license, `${s.name} has a licence line`);
    if (/superpowers|ECC|taste-skill/.test(s.license)) assertStringIncludes(notices, `\`${s.name}\``);
  }
  assertEquals(SKILLS.filter((s) => s.always).map((s) => s.name), ['verification-before-completion']);
  assertStringIncludes(notices, 'github/spec-kit');
});

Deno.test('SKILL.md parsing rejects broken files', () => {
  const ok = parseSkill('---\nname: my-skill\ndescription: Use when testing.\nmetadata:\n  title: Mine\n  triggers: a, b c\n---\n# Body');
  assertEquals([ok.title, ok.triggers, ok.body], ['Mine', ['a', 'b c'], '# Body']);
  for (const bad of ['no front matter', '---\nname: Bad Name\ndescription: x\n---\nbody', '---\nname: ok\n---\nbody']) {
    let threw = false;
    try {
      parseSkill(bad);
    } catch {
      threw = true;
    }
    assert(threw, bad);
  }
});

Deno.test('requests get the right skills (whole words, best two, verification always)', () => {
  const names = (text: string) => matchSkills(text).map((s) => s.name);
  assertEquals(names('The app crashes when I open the settings screen'), ['systematic-debugging', 'verification-before-completion']);
  assertEquals(names('Rename UserService to AccountService everywhere'), ['safe-refactoring', 'verification-before-completion']);
  assertEquals(names('Add a password reset endpoint with tests')[0], 'security-check');
  assert(names('Upgrade the http package to the latest version').includes('library-docs'));
  assertEquals(names('hello'), ['verification-before-completion']);
  // Skills adapted from ECC.
  assertEquals(names('The build fails after the last merge: tsc type errors')[0], 'fixing-build-errors');
  assert(names('Review my code for security problems').includes('reviewing-code'));
  assertEquals(names('Fix the overflow in this Flutter widget')[0], 'flutter-dart');
  assert(names('Add a column and an index to the orders table').includes('database-migrations'));
  assert(names('Add retries and a timeout to the payment client').includes('error-handling'));
  assert(names('Write a helper to format currency').includes('search-first'));
  assert(names('Add pagination to the orders endpoint').includes('api-design'));
  assert(names('Resolve the merge conflict on my branch').includes('git-workflow'));
  // Making something people look at.
  for (const t of ['Build a landing page for my tea shop', 'My dashboard looks ugly, make it modern', 'Redesign the settings screen', 'Create a portfolio website for a photographer']) {
    assert(names(t).includes('ui-design'), t);
  }
  assert(!names('Fix the wrong total in the invoice export').includes('ui-design'));
  // "prefix" must not match "fix", "authority" must not match "auth".
  assertEquals(skillScore(skillByName('systematic-debugging')!, 'add a prefix'), 0);
  assertEquals(skillScore(skillByName('security-check')!, 'the authority field'), 0);
});

Deno.test('the agent sees the chosen skills in full and the others as an index', () => {
  const state = createState('acme', 'app', 'main', 'branch', 'Fix the crash on login');
  const skills = skillsForRun(state, 'Fix the crash on login');
  const prompt = systemPrompt(state, [], true, skills);
  assertStringIncludes(prompt, '=== Skill: Systematic debugging (systematic-debugging) ===');
  assertStringIncludes(prompt, '=== Skill: Verify before saying done');
  assertStringIncludes(prompt, '- safe-refactoring: Use when renaming');
  assert(!prompt.includes('=== Skill: Safe refactoring'));
  assertEquals(skillsBlock([], []), '');
});

Deno.test('the agent can open another skill with read_skill, and the user sees which skills are used', async () => {
  const repo = fakeRepo({ 'src/app.ts': 'export const a = 1;\n' });
  const model = scriptedModel([
    { calls: [{ name: 'read_skill', args: { name: 'safe-refactoring' } }] },
    { calls: [{ name: 'read_skill', args: { name: 'not-a-skill' } }] },
    { text: 'Done.' },
  ]);
  const out = await events(await handleRequest(request({ ...base, message: 'The checkout total is wrong and the app crashes' }), {
    verify, fetchImpl: githubFetch(repo, model.handler),
  }));
  const statuses = out.filter((e) => e.type === 'status').map((e) => e.text);
  assert(statuses.includes('Using skills: Systematic debugging'), statuses.join(' | '));
  assert(statuses.includes('Using skill: Safe refactoring'));
  assertEquals(out.filter((e) => e.type === 'skills').map((e) => e.skills.map((x: any) => x.title)), [['Systematic debugging'], ['Safe refactoring']]);
  const results = out.filter((e) => e.type === 'tool_result');
  assert(results[0].ok);
  assertStringIncludes(results[0].output, 'Find every use');
  assertEquals(results[1].ok, false, 'an unknown skill name is refused by the schema');
  const system = model.seen[0].messages[0].content as string;
  assertStringIncludes(system, '=== Skill: Systematic debugging');
  void PLAN;
});

Deno.test('spec mode: switched on with a message, kept for the task, and the agent follows the Spec first skill', async () => {
  const repo = fakeRepo({ 'src/app.ts': 'export const a = 1;\n' });
  const model = scriptedModel([{ text: 'I will write the spec first.' }]);
  const out = await events(await handleRequest(request({ ...base, message: 'Add CSV export to the reports page', spec: true }), {
    verify, fetchImpl: githubFetch(repo, model.handler),
  }));
  const state = out.find((e) => e.type === 'state').state;
  assertEquals(state.specMode, true);
  const system = model.seen[0].messages[0].content as string;
  assertStringIncludes(system, 'SPEC MODE is on');
  assertStringIncludes(system, '=== Skill: Spec first (spec-driven-development) ===');
  assertStringIncludes(system, 'docs/specs/<short-name>.md');
  assertEquals(out.find((e) => e.type === 'skills').skills[0].name, 'spec-driven-development');
  // Without spec mode the spec skill is only listed.
  const plain = createState('acme', 'app', 'main', 'branch', 'x');
  assert(!skillsForRun(plain, 'Add CSV export to the reports page').some((s) => s.name === 'spec-driven-development'));
  plain.specMode = true;
  assertEquals(skillsForRun(plain, 'continue')[0].name, 'spec-driven-development');
});

Deno.test('the code agent reads dictated or mistyped names for what the user meant and searches for the closest one', () => {
  const prompt = systemPrompt(createState('acme', 'app', 'main', 'branch', 'add dish to the report'));
  assertStringIncludes(prompt, '"report" or "rapport" for "repo"');
  assertStringIncludes(prompt, 'look for the closest real name');
});
