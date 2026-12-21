// Photo edits in chat: which words start one, which picture is meant, and the size an edit gets.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { followUpEdit, isImageRequest, proposeImage } from '../_shared/orchestrator.ts';
import { type EarlierPicture, earlierPictures, whichPicture } from '../_shared/photo_edits.ts';
import { editShapeFromText, sizeOfPhoto } from '../aro-jobs/image_engine.ts';

const PLAN = '11111111-2222-3333-4444-555555555555';
const planText = (kind = 'image') => `On it.\n\n\`\`\`aro-plan\n{"plan_id":"${PLAN}","kind":"${kind}"}\n\`\`\``;
const photo = (text: string, data = 'AAAA') => ({ role: 'user', content: [{ type: 'text', text }, { type: 'image', data }] });
const user = (content: string) => ({ role: 'user', content });
const aro = (content: string) => ({ role: 'assistant', content });

Deno.test('with a photo attached, everyday ways to ask for an edit start one', () => {
  for (const t of [
    'enhance this image', 'I want you to enhance this image, make it look beautiful, or make it to look like in 1990s', 'make me look like 1990s',
    'improve this photo', 'beautify this picture', 'can you fix this picture', 'sharpen this', 'upscale this photo', 'make it HD', 'give it a 90s style',
    '90s style please', 'old film look', 'black and white', 'put me in a suit', 'change my shirt to red', 'remove the man behind me',
    'make this man look handsome', 'make the background a beach', 'turn me into a cartoon', 'restore this old photo', 'clean up my old photo',
    'please brighten my face', 'remove the text from this photo', 'add the text "Sale" to this', 'make it 1990s', 'vintage please', 'fix the lighting in this picture',
  ]) assert(isImageRequest(t, 1), t);
});

Deno.test('with a photo attached, questions and work on its words stay in chat', () => {
  for (const t of [
    'what is in this image?', 'is this image from the 1990s?', 'what would make this photo look better?', 'describe how to enhance this image',
    'translate the text in this image', 'fix the bug in this code', 'improve this code', 'fix this error', 'fix this', 'make a summary of this',
    'turn this into a table', 'put this in a list', 'can you read this for me', 'add this up', 'solve this equation', 'how do I make it look vintage?', 'how can I make it look better?', 'what should I change to make it look beautiful?',
    'who is the man in this picture?', 'tell me about the background', 'thanks', 'ok', 'make a video of this',
  ]) assertEquals(isImageRequest(t, 1), false, t);
});

Deno.test('earlier pictures: newest first, near only in the exchange just before', () => {
  assertEquals(earlierPictures([photo('enhance this'), aro(planText()), user('now make it 1990s')]), [
    { kind: 'plan', planId: PLAN, near: true }, { kind: 'photo', data: 'AAAA', near: true },
  ]);
  assertEquals(earlierPictures([photo('who is this?'), aro('A man.'), user('thanks'), aro('Sure.'), user('make it 1990s')]), [{ kind: 'photo', data: 'AAAA', near: false }]);
  assertEquals(earlierPictures([photo('look')]), [], 'the photo of the message itself is not an earlier one');
  assertEquals(earlierPictures([user('a video'), aro(planText('video')), user('make it brighter')]), [], 'other plans hold no picture');
});

Deno.test('a follow-up edits the earlier picture only when the words mean it', () => {
  const made: EarlierPicture = { kind: 'plan', planId: PLAN, near: true };
  const sent: EarlierPicture = { kind: 'photo', data: 'AAAA', near: true };
  const old: EarlierPicture = { ...sent, near: false };
  for (const t of ['now make it 1990s', 'make it brighter', 'remove the hat', 'change the background to a beach', 'make this photo look old', 'black and white please']) {
    assertEquals(followUpEdit(t, [made, sent]), [made, sent].filter((p) => p === made || followUpEdit(t, [p]) !== null), t);
    assert(followUpEdit(t, [made]), t);
  }
  assert(followUpEdit('make it look like the 1990s', [sent]));
  assert(followUpEdit('enhance it', [sent]));
  assertEquals(followUpEdit('make it shorter', [sent]), null, 'may mean the answer');
  assertEquals(followUpEdit('make it brighter', [old]), null, 'too long ago to guess');
  assert(followUpEdit('enhance my photo', [old]), 'named, so it is meant');
  for (const t of ['draw a lion', 'make me a logo for my bakery', 'generate an image of a red bicycle', 'write an essay about the sea', 'what year is it?', 'thanks']) {
    assertEquals(followUpEdit(t, [made, sent]), null, t);
  }
});

Deno.test('naming a photo that is not there asks for it, and never draws a made-up one', () => {
  assertEquals(followUpEdit('enhance this photo', []), 'missing');
  assertEquals(followUpEdit('make my photo look old', []), 'missing');
  assertEquals(followUpEdit('make it look beautiful', []), null);
  assertEquals(followUpEdit('make a photo of my dog on the beach', []), null);
});

Deno.test('which of several pictures is meant', () => {
  assertEquals(whichPicture('make the second one brighter', 3), 1);
  assertEquals(whichPicture('make the last one brighter', 3), 2);
  assertEquals(whichPicture('make the fourth one brighter', 3), 0);
  assertEquals(whichPicture('make it brighter', 3), 0);
});

Deno.test('an edit keeps the shape of the photo unless another is asked for', () => {
  const shapeOf = (t: string) => {
    const p = proposeImage(t, 1);
    assert(p && 'jobs' in p, t);
    return p.jobs[0]!.input.shape;
  };
  assertEquals(shapeOf('enhance this portrait photo'), undefined);
  assertEquals(shapeOf('make it look cinematic'), undefined);
  assertEquals(shapeOf('fix the colours on this poster picture'), undefined);
  assertEquals(shapeOf('make this photo square'), 'square');
  assertEquals(shapeOf('make this picture ready for my Instagram story'), 'tall');
  assertEquals(editShapeFromText('turn this into a YouTube thumbnail'), 'wide');
  assertEquals(sizeOfPhoto(3000, 4000), { width: 880, height: 1184 });
  assertEquals(sizeOfPhoto(1080, 1920), { width: 768, height: 1360 });
  assertEquals(sizeOfPhoto(1000, 1000), { width: 1024, height: 1024 });
  assertEquals(sizeOfPhoto(0, 0), undefined);
  for (const [w, h] of [[10_000, 100], [100, 10_000], [1, 1], [4032, 3024]] as const) {
    const s = sizeOfPhoto(w, h)!;
    assert(s.width % 16 === 0 && s.height % 16 === 0 && Math.min(s.width, s.height) >= 256 && Math.max(s.width, s.height) <= 1536 && s.width * s.height <= 2_097_152, `${w}x${h}`);
  }
});
