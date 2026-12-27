// The website asks again by itself when an answer's connection drops, with the same words as the app.
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import * as web from '../../../apps/web/src/lib/ask_again.ts';

type Ev = { step?: any; text?: string };
const o = { text: (e: Ev) => e.text !== undefined, stepOf: (e: Ev) => e.step ?? null, step: (step: any): Ev => ({ step }), words: (text: string): Ev => ({ text }) };
const waits: number[] = [];
const wait = (ms: number) => { waits.push(ms); return Promise.resolve(); };
async function run(tries: (() => AsyncIterable<Ev>)[]) {
  const seen: Ev[] = [], attempts: number[] = [];
  for await (const e of web.askAgain<Ev>((n) => { attempts.push(n); return tries[Math.min(n, tries.length) - 1](); }, { ...o, wait })) seen.push(e);
  return { seen, attempts };
}
const lost = async function* () { yield { step: { id: 's1', kind: 'think', title: 'Waking', state: 'running' } }; throw new TypeError('network error'); };
const cut = async function* () { throw new web.AnswerCutOff(); };
const good = async function* () { yield { text: 'Hello' }; };

Deno.test('a dropped connection before the first word: asked again, and the user reads the answer', async () => {
  const { seen, attempts } = await run([lost, cut, good]);
  assertEquals(attempts, [1, 2, 3]);
  assertEquals(seen.filter((e) => e.text).map((e) => e.text), ['Hello']);
  assertEquals(seen.filter((e) => e.step).map((e) => [e.step.id, e.step.title, e.step.state]), [
    ['s1', 'Waking', 'running'], ['s1', 'Waking', 'done'], ['again', web.ASKING_AGAIN, 'running'], ['again', web.STILL_WAITING, 'running'], ['again', web.ASKED_AGAIN, 'done'],
  ]);
  assertEquals(waits.splice(0), [2000]); // no wait after the server's own time ran out
});

Deno.test('half an answer is kept, with how to get the rest', async () => {
  const { seen, attempts } = await run([async function* () { yield { text: 'Half' }; throw new TypeError('x'); }]);
  assertEquals([attempts, seen.map((e) => e.text)], [[1], ['Half', web.CUT_OFF_NOTE]]);
});

Deno.test('no network at all: plain words after a few tries; ARO\'s own errors are shown at once', async () => {
  await assertRejects(() => run([async function* () { throw new TypeError('Failed to fetch'); }]), Error, web.UNREACHABLE);
  assertEquals(waits.splice(0), [2000, 4000, 8000, 16000]);
  await assertRejects(() => run([async function* () { throw new Error('Your plan is used up'); }]), Error, 'Your plan is used up');
  assertEquals([web.platformFailed(546, {}), web.platformFailed(503, { error: 'ARO is not set up' }), web.platformFailed(401, {})], [true, false, false]);
});

Deno.test('the app says the same', () => {
  const dart = Deno.readTextFileSync(new URL('../../../apps/mobile/lib/core/network/ask_again.dart', import.meta.url));
  for (const words of [web.ASKING_AGAIN, web.STILL_WAITING, web.ASKED_AGAIN, web.UNREACHABLE, web.CUT_OFF_NOTE.replace(/\n/g, '\\n')]) assert(dart.includes(`'${words}'`), words);
});
