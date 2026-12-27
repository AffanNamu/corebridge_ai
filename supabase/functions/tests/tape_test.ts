// The old-tape look (_shared/video/tape.ts): asked for in ordinary words, never taken from the subject, and passed to the sandbox.
import { assertEquals } from 'jsr:@std/assert@1';
import { readLook, subjectOf, withLook } from '../_shared/explain/look.ts';
import { isTape, readTape, tapeNote, tapeOf } from '../_shared/video/tape.ts';

Deno.test('the old-tape look is understood in ordinary words', () => {
  const asks: Record<string, string> = {
    'Make a video about my bakery in VHS style': 'tape', 'a promo that looks like an old video tape': 'tape', 'make it look like it was recorded in the 90s': 'tape',
    'Create a video of my shop with a 1990s look': 'tape', 'I want a 90s home video vibe': 'tape', 'shot on an old camcorder': 'tape', 'in the style of 1980s television': 'tape',
    "make it like 1990's video": 'tape', 'add a VHS effect': 'tape', 'an animation with a retro CRT effect': 'tape', 'let it feel like nineties TV': 'tape',
    'a light VHS look': 'tape_light', 'add a subtle old tape effect please': 'tape_light', 'slightly 90s tape look': 'tape_light',
    'a worn out VHS look': 'tape_worn', 'make it look like a damaged old tape': 'tape_worn', 'with VHS glitch effects': 'tape_worn',
    'remove the VHS effect': 'none', 'without the old tape look': 'none', "I don't want a 90s look": 'none',
  };
  for (const [text, want] of Object.entries(asks)) assertEquals(readTape(text).tape, want, text);
});

Deno.test('a subject is not a look', () => {
  for (const t of ['Explain how a VHS recorder works', 'Our shop opened in the 1990s, make an ad for it', 'a video about the history of the video cassette', 'show me how a tape recorder works', 'a video about music of the 90s',
    'Make a video about measuring tapes', 'make a video about my cassette shop', 'retro style poster', 'make it look like a real board', 'a film that looks like space', 'red tape in public offices', 'a cartoon of an old TV in a room',
    'A 90 second video of our new look', 'show how CRT screens make a picture', 'make it look like paper']) assertEquals(readTape(t).tape, null, t);
});

Deno.test('films: a change of look like any other, and the way back', () => {
  const r = readLook('make it look like an old VHS tape');
  assertEquals([r.look, r.clear], [{ tape: 'tape' }, true]);
  assertEquals(readLook('blue board and a worn VHS look').look, { board: '#1F66D0', tape: 'tape_worn' });
  assertEquals(withLook({ tape: 'tape', pace: 'slow' }, readLook('remove the VHS effect').look), { pace: 'slow' });
  assertEquals(withLook({ tape: 'tape' }, readLook('blue background').look), { tape: 'tape', background: '#1F66D0' });
  assertEquals(subjectOf('Show me how RAM works in VHS style'), 'show me how ram works');
});

Deno.test('what a job uses: the choice first, then the words; only known looks', () => {
  assertEquals([tapeOf({}, 'my shop, VHS look'), tapeOf({ tape: 'none' }, 'my shop, VHS look'), tapeOf({ tape: 'tape_worn' }, 'my shop'), tapeOf({ tape: 'x; rm' }, 'my shop'), tapeOf({}, 'my shop')], ['tape', undefined, 'tape_worn', undefined, undefined]);
  assertEquals([isTape('tape'), isTape('none'), tapeNote(undefined, undefined), tapeNote('tape', { look: 'tape' }), tapeNote('tape', undefined).length], [true, false, [], [], 1]);
});
