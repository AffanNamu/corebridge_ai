// The website tells ARO's own voice from the user's by the same rules as the app: both pass the same examples.
import { assertEquals } from 'jsr:@std/assert@1';
import { afterwards, onlyNods, onlyStop, talkedOver } from '../../../apps/web/src/lib/talk-over.ts';

const data = JSON.parse(Deno.readTextFileSync(new URL('../../../apps/mobile/test/fixtures/talk_over.json', import.meta.url)));
for (const c of data.cases) {
  Deno.test(`talking over ARO: ${c.name}`, () => {
    const over = talkedOver(c.heard, data.aloud);
    assertEquals(over?.text ?? null, c.text);
    if (over) assertEquals([over.sure, over.stop], [c.sure, c.stop]);
  });
}
Deno.test('talking over ARO: scripts without spaces, sounds of listening, and a quick yes', () => {
  assertEquals(talkedOver('这是一个稳压器', '这是一个稳压器。它给小电脑供电。'), null);
  assertEquals([onlyNods('mm-hmm, okay'), onlyNods('okay go on'), onlyStop('hold on'), onlyStop('hold the lamp')], [true, false, true, false]);
  assertEquals(afterwards('shall I go on yes', 'Shall I go on?'), { text: 'yes', from: 4 });
});
