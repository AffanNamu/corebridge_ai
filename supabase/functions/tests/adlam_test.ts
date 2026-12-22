// Fulfulde in Adlam and in Latin letters. The sentences are from Google SMOL (CC-BY-4.0), Fulfulde side.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { AdlamStream, adlamToLatin, inAdlam, isAdlam, latinToAdlam } from '../_shared/adlam.ts';
import { looksForeign } from '../_shared/message_language.ts';
import sentences from './fixtures/fulfulde.json' with { type: 'json' };

Deno.test('letters, long vowels, doubled consonants, digits and marks', () => {
  assertEquals(latinToAdlam('Adlam'), '𞤀𞤣𞤤𞤢𞤥');
  assertEquals(adlamToLatin('𞤀𞤣𞤤𞤢𞤥'), 'Adlam');
  assertEquals(latinToAdlam('Jam waali?'), '𞤔𞤢𞤥 𞤱𞤢𞥄𞤤𞤭؟');
  assertEquals(latinToAdlam('hello, 25'), '𞤸𞤫𞤤𞥆𞤮⹁ 𞥒𞥕');
  assertEquals(adlamToLatin('𞥟𞤢𞤤𞤢𞥄؟'), 'alaa?');
});

Deno.test('real sentences come back the same', () => {
  for (const s of sentences) assertEquals(adlamToLatin(latinToAdlam(s)), s.replaceAll('ɲ', 'ñ').replaceAll('Ɲ', 'Ñ'));
});

Deno.test('code, links, file names and ARO stay', () => {
  const t = latinToAdlam('ARO: `npm run` https://aro.ai/a report.pdf [jam](https://x.io)\n```js\nlet a = 1;\n```\njam');
  for (const kept of ['ARO', '`npm run`', 'https://aro.ai/a', 'report.pdf', '](https://x.io)', 'let a = 1;']) assert(t.includes(kept), kept);
  assert(t.endsWith('𞤶𞤢𞤥'));
});

Deno.test('an answer in pieces reads like the whole', () => {
  const whole = `${sentences.slice(0, 6).join(' ')}\n\n- ${sentences[7]}\n\n\`\`\`py\nprint("jam")\n\`\`\`\nSee https://aro.ai/x for ARO. ${sentences[8]}`;
  const expected = inAdlam(whole);
  assert(expected.includes('print("jam")') && expected.startsWith(latinToAdlam(sentences[0]!)));
  for (const size of [1, 3, 7, 40]) {
    const s = new AdlamStream();
    let out = '';
    for (let i = 0; i < whole.length; i += size) out += s.push(whole.slice(i, i + size));
    assertEquals(out + s.end(), expected);
  }
});

Deno.test('Adlam is noticed, and is not English', () => {
  assert(isAdlam('𞤔𞤢𞤥 𞤱𞤢𞥄𞤤𞤭؟ ARO'));
  assert(!isAdlam('What does 𞤔𞤢𞤥 mean in English?'));
  assert(!isAdlam('hello') && !isAdlam('مرحبا'));
  assert(looksForeign('𞤔𞤢𞤥 𞤱𞤢𞥄𞤤𞤭؟'));
  assertEquals(adlamToLatin('مرحبا، كيف؟'), 'مرحبا، كيف؟');
});

Deno.test('English inside an answer is not put into Adlam letters', () => {
  const out = inAdlam(`${sentences[1]}\nPlease write the request in English or French.\n${sentences[2]}`).split('\n');
  assertEquals(out[1], 'Please write the request in English or French.');
  assert(isAdlam(out[0]!) && isAdlam(out[2]!));
});
