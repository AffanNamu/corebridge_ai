// Big jobs that finish by themselves: rounds that follow each other, a plan that is worked to the end, no unfinished
// code, no needless questions, several tasks at the same time, and long spoken messages read for what they mean.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { activity, thinking } from '../aro-agent/activity.ts';
import { ASK_BACK_NOTE, carriesOn, isBigJob, MAX_AUTO_ROUNDS, PlanFinish, staysBig } from '../aro-agent/big_jobs.ts';
import { helperTasks, ownsPath } from '../aro-agent/helpers.ts';
import { needsApproval, type Plan } from '../aro-agent/plan.ts';
import { findStubs } from '../aro-agent/stubs.ts';
import { handleRequest } from '../aro-agent/handler.ts';
import { looksSpoken, parseReading, READING_PROMPT } from '../_shared/understand.ts';
import { nonStopSays } from '../_shared/progress_notes.ts';
import { base, events, fakeRepo, githubFetch, PLAN, request, scriptedModel, verify } from './agent_harness.ts';

// How people really talk to ARO: one message, several requests, restarts, misheard words.
const SPOKEN = 'Let me not hide this thing to you. You see, the way we are working here, you are running your command, I don\'t know what you are ' +
  'running. And also, now, if I tell arrow I want you to start writing, don\'t stop until when you need me to do some manual work, and I give website ' +
  'for it, which is written in Net.js, then I tell it that I want you to convert this or to write an entire app for this website, but it refused, or it ' +
  'keep asking me some questions, and also not writing the complete code. Do you understand? So we have to work on this thing, please.';

const ask = async (body: Record<string, unknown>, model: { handler: (b: any) => any }, files: Record<string, string> = { 'a.txt': 'hello' }, env?: Record<string, string>) =>
  await events(await handleRequest(request({ ...base, ...body }), {
    verify, fetchImpl: githubFetch(fakeRepo(files), model.handler), ...(env ? { env: (n: string) => env[n] } : {}),
  }));
const results = (out: any[], name: string) => out.filter((e) => e.type === 'tool_result' && e.name === name);
const done = (out: any[]) => out.find((e) => e.type === 'done');
const state = (out: any[]) => out.find((e) => e.type === 'state').state;

Deno.test('a whole app or a port is recognised, a small change is not', () => {
  for (const t of [
    SPOKEN, 'Build me a complete e-commerce app', 'convert my Next.js website into a Flutter app', 'turn this into a mobile app',
    'rewrite the website in React Native', 'write an app for my website', 'create all the screens, the entire app for this design',
  ]) assert(isBigJob([t]), t);
  for (const t of [
    'fix the login button', 'make the app faster for my users', 'change the button to a React component', 'convert this function to TypeScript',
    'add a full stop at the end of the title', 'why does the app crash?', 'update the website title',
  ]) assertFalse(isBigJob([t]), t);
  assert(staysBig(true, 'continue please'));
  assertFalse(staysBig(true, 'fix the typo in the footer'));
  assertEquals([nonStopSays(SPOKEN), nonStopSays('ask me first before you push'), nonStopSays('fix it')], [true, false, null]);
});

Deno.test('unfinished code is found; finished code, tests and old lines are not', () => {
  const bad = [
    '// ... rest of the code', '/* existing code here */', '// TODO: implement login', '# FIXME add the API call', '// Implement the logic here',
    'onPressed: () {},', '<button onClick={() => {}}>Pay</button>', 'throw UnimplementedError();', "throw new Error('Not implemented');",
    'raise NotImplementedError', '// In a real app, this would call the server', '// Placeholder for the map', '// your API key goes here', '// ... other routes',
  ];
  for (const b of bad) assertEquals(findStubs('lib/a.dart', `final x = 1;\n${b}\n`).length, 1, b);
  assertEquals(findStubs('lib/signup.dart', 'TextButton(\n  onPressed: () {\n    // Navigate to signup screen\n  },\n)').length, 1);
  const good = [
    '// Opens the login screen.', 'onPressed: () => context.go("/login"),', 'onPressed: () {\n  // Navigate to signup\n  context.go("/signup");\n},',
    'hintText: "Search...",', '// The rest is computed by the server.', 'const placeholder = "Your name here";', 'onPressed: _saving ? null : _save,', 'TextField(placeholder: "Email")',
  ];
  for (const g of good) assertEquals(findStubs('lib/a.dart', g), [], g);
  assertEquals(findStubs('README.md', 'TODO: implement'), []);
  assertEquals(findStubs('test/a_test.dart', '// TODO: implement'), []);
  assertEquals(findStubs('a.ts', '// TODO: implement x\nconst a = 1;', '// TODO: implement x\n'), [], 'it was there before');
});

Deno.test('which pauses go on by themselves', () => {
  const p = { rounds: 1, progressed: true, ci: false, goOn: false, bigJob: false };
  assert(carriesOn({ ...p, reason: 'steps' }) && carriesOn({ ...p, reason: 'time' }));
  assertFalse(carriesOn({ ...p, reason: 'tokens' }), 'the allowance protects the user\'s money');
  assert(carriesOn({ ...p, reason: 'tokens', bigJob: true }));
  assertFalse(carriesOn({ ...p, reason: 'loop', goOn: true }));
  assertFalse(carriesOn({ ...p, reason: 'time', progressed: false }), 'a round that did nothing doesn\'t start another');
  assertFalse(carriesOn({ ...p, reason: 'time', rounds: MAX_AUTO_ROUNDS }));
  assertFalse(carriesOn({ ...p, reason: 'time', ci: true }));
});

Deno.test('a run does not end while plan steps are open, unless it needs the user', () => {
  const plan = (open: number, complexity?: Plan['complexity']): Plan => ({
    goal: 'g', complexity, steps: [{ title: 'one', status: 'done' }, ...Array.from({ length: open }, (_, i) => ({ title: `step ${i + 2}`, status: 'pending' as const }))],
  });
  const no = { goOn: false, bigJob: false };
  assertStringIncludes(new PlanFinish().check(plan(3), 'The theme is ready.', 0, no)!, '3 open steps');
  assertEquals(new PlanFinish().check(plan(0), 'Done.', 0, no), null);
  assertEquals(new PlanFinish().check(plan(1), 'Done.', 0, no), null, 'a small task with one unmarked step');
  assert(new PlanFinish().check(plan(1), 'Done.', 0, { ...no, bigJob: true }));
  assertEquals(new PlanFinish().check(plan(3), 'Should the shop take cards or cash?', 0, no), null);
  assertEquals(new PlanFinish().check(plan(3), 'I need you to add the Stripe key in Settings.', 0, no), null);
  assertEquals(new PlanFinish().check(undefined, 'Hello.', 0, no), null);
  const f = new PlanFinish();
  assert(f.check(plan(3), 'a', 0, no) && f.check(plan(3), 'a', 0, no));
  assertEquals(f.check(plan(3), 'a', 0, no), null, 'at most twice in a row');
  // A large plan asks first, unless the user said go on, or asked for a whole app (then only high risk asks).
  assert(needsApproval(plan(3, 'large')));
  assertFalse(needsApproval(plan(3, 'large'), { goOn: true }));
  assertFalse(needsApproval(plan(3, 'large'), { bigJob: true }));
  assert(needsApproval({ goal: 'g', steps: [{ title: 'x', status: 'pending', risk: 'high' }] }, { bigJob: true }));
});

Deno.test('a round that reaches its limit tells the app to go on by itself, and rounds are counted', async () => {
  const script = Array.from({ length: 40 }, (_, i) => ({ calls: [{ name: 'read_file', args: { path: 'a.txt', start_line: i + 1 } }] }));
  const out = await ask({ message: 'read it all', autoContinue: true }, scriptedModel(script));
  assertEquals([done(out).status, done(out).reason, done(out).auto], ['paused', 'steps', true]);
  assert(out.some((e) => e.type === 'status' && e.text === 'Carrying on…'));
  assertFalse(out.some((e) => String(e.text).includes('tap Continue')));
  const next = await ask({ continue: true, autoContinue: true, state: state(out) }, scriptedModel(script.slice(0, 1)));
  assertEquals(state(next).autoRounds, 1);
  assertEquals(done(next).status, 'completed');
  // Too many rounds, or an app that can't go on by itself: the user is told what to tap.
  const last = await ask({ continue: true, autoContinue: true, state: { ...state(out), autoRounds: MAX_AUTO_ROUNDS } }, scriptedModel(script));
  assertEquals(done(last).auto, false);
  const old = await ask({ message: 'read it all' }, scriptedModel(script));
  assert(old.some((e) => String(e.text).includes('tap Continue')));
});

Deno.test('"write the entire app, don\'t stop": no plan approval, no needless question, and it works to the last step', async () => {
  const steps = (a: string, b: string) => [{ title: 'Theme', status: a }, { title: 'Screens', status: b }];
  const plan = (a: string, b: string) => ({ name: 'set_plan', args: { goal: 'The app', complexity: 'large', steps: steps(a, b) } });
  const model = scriptedModel([
    { calls: [plan('in_progress', 'pending')] },
    { calls: [{ name: 'ask_user', args: { question: 'Which state package do you want?', options: [{ label: 'Riverpod' }, { label: 'Bloc' }], recommended: 0 } }] },
    { text: 'I use Riverpod.', calls: [{ name: 'write_file', args: { path: 'lib/theme.dart', content: 'final theme = 1;' } }, plan('done', 'pending')] },
    { text: 'The basic structure is ready.' }, // stops too early
    { calls: [{ name: 'write_file', args: { path: 'lib/home.dart', content: 'final home = 1;' } }, plan('done', 'done')] },
    { text: 'The app is complete.' },
  ]);
  const out = await ask({ message: 'Write the entire app for my website and don\'t stop until you need me.' }, model);
  assertFalse(out.some((e) => e.type === 'question'));
  assertEquals(done(out).status, 'completed');
  assertEquals(Object.keys(state(out).pending).sort(), ['lib/home.dart', 'lib/theme.dart']);
  const prompt = model.seen[1].messages[0].content;
  assertStringIncludes(prompt, 'WHOLE-APP JOB');
  assertStringIncludes(prompt, 'NON-STOP');
  assertStringIncludes(JSON.stringify(model.seen[2].messages), ASK_BACK_NOTE.slice(0, 60));
  assertStringIncludes(JSON.stringify(model.seen[4].messages.at(-1)), 'open step');
  // Asked again, the question is a real one and reaches the user.
  const q = { name: 'ask_user', args: { question: 'Which account should be charged?', options: [{ label: 'A' }, { label: 'B' }] } };
  const real = await ask({ message: 'work non-stop' }, scriptedModel([{ calls: [q] }, { calls: [q] }]));
  assertEquals(done(real).status, 'awaiting_input');
  // An ordinary task keeps the approval of a large plan.
  assertEquals(done(await ask({ message: 'tidy up the code' }, scriptedModel([{ calls: [plan('pending', 'pending')] }]))).status, 'awaiting_input');
});

Deno.test('unfinished code is noted when written and holds the commit back, at most twice', async () => {
  const stub = 'Widget build(c) => TextButton(onPressed: () {}, child: Text("Pay"));\n';
  const commit = { name: 'commit_and_push', args: { message: 'Add pay' } };
  const model = scriptedModel([
    { calls: [PLAN, { name: 'write_file', args: { path: 'lib/pay.dart', content: stub } }] },
    { calls: [commit] },
    { calls: [{ name: 'write_file', args: { path: 'lib/pay.dart', content: 'Widget build(c) => TextButton(onPressed: pay, child: Text("Pay"));\n' } }] },
    { calls: [commit] },
    { text: 'Pushed.' },
  ]);
  const out = await ask({ message: 'add a pay button' }, model);
  assertStringIncludes(results(out, 'write_file')[0].output, 'Unfinished code');
  assertFalse(results(out, 'write_file')[1].output.includes('Unfinished code'));
  assertEquals(results(out, 'commit_and_push').map((e) => e.ok), [false, true]);
  assertEquals(state(out).stubRejections, 0);
});

Deno.test('reads in one reply run at the same time and come back in order', async () => {
  const model = scriptedModel([{ calls: ['a.txt', 'b.txt', 'missing.txt'].map((path) => ({ name: 'read_file', args: { path } })) }, { text: 'Read.' }]);
  const out = await ask({ message: 'read them' }, model, { 'a.txt': 'AAA', 'b.txt': 'BBB' });
  const order = out.filter((e) => e.type === 'tool' || e.type === 'tool_result').map((e) => e.type);
  assertEquals(order, ['tool', 'tool', 'tool', 'tool_result', 'tool_result', 'tool_result']);
  assertEquals(results(out, 'read_file').map((e) => e.ok), [true, true, false]);
  assert(out.some((e) => e.type === 'status' && e.text === 'Reading 3 things at the same time'));
  const sent = model.seen[1].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
  assertStringIncludes(sent[0], 'AAA');
  assertStringIncludes(sent[1], 'BBB');
});

Deno.test('two helpers write their own files at the same time and can\'t touch other files', async () => {
  const seen: Record<string, any[]> = { login: [], signup: [], main: [] };
  let running = 0, together = 0;
  const say = (content: string | null, calls: { name: string; args: unknown }[] = []) => ({
    choices: [{ message: { role: 'assistant', content, tool_calls: calls.map((c, i) => ({ id: `h${i}_${crypto.randomUUID()}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) } }],
  });
  const handler = async (body: any) => {
    const system = String(body.messages[0].content);
    if (!system.includes('You are a helper of ARO')) {
      seen.main.push(body);
      if (seen.main.length === 1) {
        return say('Writing both screens at the same time.', [PLAN, {
          name: 'work_in_parallel',
          args: { tasks: [
            { title: 'Write the login screen', instructions: 'Port the login page to lib/login.dart.', files: ['lib/login.dart'] },
            { title: 'Write the signup screen', instructions: 'Port the signup page to lib/signup.dart.', files: ['lib/signup.dart'] },
          ] },
        }]);
      }
      return say('Both screens are ready.');
    }
    const who = system.includes('lib/login.dart') ? 'login' : 'signup';
    seen[who].push(body);
    running++;
    await new Promise((r) => setTimeout(r, 30));
    together = Math.max(together, running);
    running--;
    assertFalse(body.tools.some((t: any) => ['commit_and_push', 'ask_user', 'work_in_parallel', 'run_in_sandbox'].includes(t.function.name)));
    if (seen[who].length === 1) {
      return say(null, [
        ...(who === 'login' ? [{ name: 'write_file', args: { path: 'lib/signup.dart', content: 'stolen' } }] : []),
        { name: 'write_file', args: { path: `lib/${who}.dart`, content: `final ${who} = 1;` } },
      ]);
    }
    return say(`Wrote ${who}.`);
  };
  const github = githubFetch(fakeRepo({ 'web/login.tsx': 'x' }), () => ({}));
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit) =>
    String(input).includes('/chat/completions') ? handler(JSON.parse(String(init!.body))).then((r) => Response.json(r)) : github(input as string, init)) as typeof fetch;
  const out = await events(await handleRequest(request({ ...base, message: 'write both screens' }), { verify, fetchImpl }));
  assertEquals(state(out).pending, { 'lib/login.dart': 'final login = 1;', 'lib/signup.dart': 'final signup = 1;' });
  assertEquals(together, 2);
  const tasks = out.filter((e) => e.type === 'task');
  assertEquals([...new Set(tasks.map((t) => t.title))], ['Write the login screen', 'Write the signup screen']);
  assertEquals(tasks.filter((t) => t.state === 'done').length, 2);
  const report = results(out, 'work_in_parallel')[0];
  assert(report.ok);
  assertStringIncludes(report.output, 'Staged: lib/login.dart');
  assertStringIncludes(JSON.stringify(seen.login[1].messages), 'not one of your files');
});

Deno.test('helpers never share a file, and need a plan before they write', async () => {
  const t = (title: string, files: string[]) => ({ title, instructions: 'x'.repeat(30), files });
  assertStringIncludes(helperTasks({ tasks: [t('One', ['lib/a.dart']), t('Two', ['lib/'])] }) as string, 'both have');
  assertStringIncludes(helperTasks({ tasks: [t('One', ['../x']), t('Two', [])] }) as string, 'not a path');
  assertEquals((helperTasks({ tasks: [t('One', ['./lib/a.dart']), t('Two', ['lib/b/'])] }) as { files: string[] }[]).map((x) => x.files), [['lib/a.dart'], ['lib/b/']]);
  assertEquals([ownsPath(['lib/b/'], 'lib/b/c.dart'), ownsPath(['lib/b/'], 'lib/b/../a.dart'), ownsPath(['lib/a.dart'], 'lib/a.dart.bak')], [true, false, false]);
  const out = await ask({ message: 'go' }, scriptedModel([{ calls: [{ name: 'work_in_parallel', args: { tasks: [t('Task one', ['a.dart']), t('Task two', ['b.dart'])] } }] }]));
  assertStringIncludes(results(out, 'work_in_parallel')[0].output, 'write your plan first');
});

Deno.test('another repository is read only when the user named it', async () => {
  const site = fakeRepo({ 'pages/index.tsx': 'export default () => <h1>Bakery</h1>;' }, 'acme', 'bakery-site');
  const app = fakeRepo({ 'a.txt': 'x' });
  const run = async (message: string) => {
    const model = scriptedModel([
      { calls: [{ name: 'other_repo', args: { repo: 'acme/bakery-site' } }] },
      { calls: [{ name: 'other_repo', args: { repo: 'acme/bakery-site', path: 'pages/index.tsx' } }] }, { text: 'ok' },
    ]);
    const a = githubFetch(app, model.handler), b = githubFetch(site, model.handler);
    const fetchImpl = ((i: string, o?: RequestInit) => (String(i).includes('bakery-site') ? b(i, o) : a(i, o))) as typeof fetch;
    return await events(await handleRequest(request({ ...base, message }), { verify, fetchImpl }));
  };
  const named = await run('look at the bakery site and tell me about it');
  assertStringIncludes(results(named, 'other_repo')[0].output, 'pages/index.tsx');
  assertStringIncludes(results(named, 'other_repo')[1].output, 'Bakery');
  const not = await run('describe this project');
  assertEquals(results(not, 'other_repo').map((e) => e.ok), [false, false]);
  assertStringIncludes(results(not, 'other_repo')[0].output, "hasn't mentioned");
});

Deno.test('a long spoken message is told apart from code, lists, logs and short or tidy text', () => {
  assert(looksSpoken(SPOKEN));
  assertFalse(looksSpoken('Fix the login button please, you know, it does nothing.'));
  assertFalse(looksSpoken(`Do these:\n- first ${'word '.repeat(60)}\n- second`));
  assertFalse(looksSpoken('```\n' + 'const a = 1;\n'.repeat(60) + '```'));
  assertFalse(looksSpoken('Error: failed at foo_bar (a.ts:1); x = {b: 1}; '.repeat(20)));
  assertFalse(looksSpoken(('The invoice page shows the wrong total. It adds tax twice. Please correct the sum. ').repeat(4)));
  assertEquals(parseReading('Sure! {"meaning": " a  b ", "requests": ["one", 2, ""]} ok'), { meaning: 'a b', requests: ['one'] });
  for (const bad of ['', 'no json', '{"meaning": "x", "requests": []}', '{"requests": ["a"]}']) assertEquals(parseReading(bad), null);
});

Deno.test('ARO says what it understood, works from it, and goes on without it when the reading fails', async () => {
  const reading = JSON.stringify({ meaning: 'ARO should write the whole app without stopping.', requests: ['Convert the Next.js website into an app', 'Ask only when needed'] });
  const seen: any[] = [];
  const model = (good: boolean) => ({
    handler: (body: any) => {
      if (body.messages[0].content === READING_PROMPT) return { choices: [{ message: { role: 'assistant', content: good ? reading : 'I cannot.' } }] };
      seen.push(body);
      return { choices: [{ message: { role: 'assistant', content: 'All done.' } }] };
    },
  });
  const out = await ask({ message: SPOKEN }, model(true));
  const texts = out.filter((e) => e.type === 'text').map((e) => e.text);
  assertStringIncludes(texts[0], 'Here is what I understood: ARO should write the whole app');
  assertStringIncludes(texts[0], '1. Convert the Next.js website into an app');
  const user = seen[0].messages.at(-1).content;
  assertStringIncludes(user, 'Let me not hide this thing');
  assertStringIncludes(user, 'ARO read this spoken message for you');
  assertEquals([state(out).nonStop, state(out).bigJob], [true, true]);
  assertEquals((await ask({ message: SPOKEN }, model(false))).filter((e) => e.type === 'text').map((e) => e.text), ['All done.']);
});

Deno.test('the live line says what ARO is doing in plain words', () => {
  assertEquals(activity({ id: '1', name: 'read_file', args: { path: 'lib/main.dart' } }), 'Reading lib/main.dart');
  assertEquals(activity({ id: '1', name: 'commit_and_push', args: {} }), 'Committing and pushing');
  assertEquals(activity({ id: '1', name: 'something_new', args: {} }), null);
  assertEquals(thinking(0), 'Thinking…');
  assertEquals(thinking(3, { goal: 'g', steps: [{ title: 'Write the login screen', status: 'in_progress' }] }), 'Thinking about the next step: Write the login screen');
});
