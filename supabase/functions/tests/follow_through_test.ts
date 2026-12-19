import { assert, assertEquals } from 'jsr:@std/assert@1';
import { FollowThrough, isAroNote, promisesMoreWork } from '../_shared/progress_notes.ts';

Deno.test('a reply that announces the next step without doing it is caught', () => {
  for (const t of [
    'Fixed the null check. Now let me run the tests to make sure nothing else breaks.',
    "Let me check the config file.",
    "I'll look at the login flow first, since the crash happens after sign-in.",
    'Everything is committed. Next, I will put together the screenshots.',
    'Checking the build output now…',
    'Here is what I found so far:',
  ]) assert(promisesMoreWork(t), t);
});

Deno.test('a real ending is left alone', () => {
  for (const t of [
    'Done: the login crash is fixed and pushed to aro/fix-login. Let me know if you want a pull request.',
    'Which branch should I push to?',
    'I fixed it. The tests pass and the branch is aro/fix-login.',
    'Let me check the logs first. Found it: the token was read too early. I fixed it in auth.ts and the tests pass.',
    "Hope this helps!",
    '',
  ]) assert(!promisesMoreWork(t), t);
});

Deno.test('follow-through sends the agent back at most twice in a row, and resets after a tool call', () => {
  const f = new FollowThrough();
  const note = f.check('Now let me run the tests.', 0);
  assert(note && isAroNote(note) && note.includes('Now let me run the tests.'));
  assert(f.check('Let me run them.', 0));
  assertEquals(f.check('Let me run them now.', 0), null); // third time: the run ends instead of looping
  assertEquals(f.check('', 2), null); // a tool call resets the count
  assert(f.check('Let me check the result.', 0));
  assertEquals(f.check('All done, the tests pass.', 0), null);
});
