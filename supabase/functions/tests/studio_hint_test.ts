import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { studioBlock, studioFor, studioHint } from '../_shared/studio_hint.ts';

const cases: [string, string | null, string?][] = [
  // Someone who wants a program, in plain or messy words.
  ['I want to build a delivery app for my town', 'code', 'make'],
  ['build an app that makes videos', 'code', 'make'],
  ['can you create a website for my shop', 'code', 'make'],
  ['please i need a mobile app where people can order food', 'code', 'make'],
  ['write a python script to rename my files', 'code', 'make'],
  ['help me make a game like snake', 'code', 'make'],
  ['so what I want now is you should make for me one app like Uber but for bikes, you understand?', 'code', 'make'],
  ['fix the login page of my app', 'code', 'make'],
  ['I want to do banking app like Opay', 'code', 'make'],
  ['kindly help me and do a website of my school please', 'code', 'make'],
  ['make for my shop a website', 'code', 'make'],
  ['how to code', 'code', 'talk'],
  ['develop a school management system', 'code', 'make'],
  ['build an application for my business', 'code', 'make'],
  ['add captions? make captions for my video', 'video', 'make'],
  // Talking about programming.
  ['How do I use useState in React Native?', 'code', 'talk'],
  ['my app crashes when I open the database', 'code', 'talk'],
  ['what is the difference between java and python code', 'code', 'talk'],
  ['TypeError: Cannot read properties of undefined', 'code', 'talk'],
  // The other studios.
  ['create a video for my app', 'video', 'make'],
  ['make a logo for my website', 'image', 'make'],
  ['write a song about my mother', 'music', 'make'],
  ['write lyrics for a wedding', 'music', 'make'],
  ['make a 3d model of my chair', '3d', 'make'],
  ['write a literature review on flooding in Yola', 'research', 'make'],
  ['help me with my thesis', 'research', 'talk'],
  ['turn my long video into shorts', 'video', 'make'],
  ['can you do research about malaria', 'research', 'make'],
  // Real things in the user's hands.
  ['my circuit board does not power on', 'vision', 'make'],
  ['the generator is making a strange noise', 'vision', 'make'],
  ['I measured 3.2V on the voltage regulator, is it ok', 'vision', 'make'],
  ['help me repair my radio', 'vision', 'make'],
  ['my arduino code has a bug and the app crashes', 'code'],
  ['fix the website of my generator shop', 'code', 'make'],
  ['how much is a car battery in Lagos', null],
  ['my phone is new', null],
  ['the engine of growth is trade', null],
  // About none of them.
  ['make me a list of websites for jobs', null],
  ['do you have an app', null],
  ['write an application for a job', null],
  ['please make me an application letter for a teaching job', null],
  ['fix my phone app store problem', null],
  ['write a caption for my instagram post', null],
  ['create a business plan for a website', null],
  ['write a program for our church event', null],
  ['write an email about my app', null],
  ['I need a database of customers in excel', null],
  ['get me a picture of what happened at the game', null],
  ['what games can I play with kids', null],
  ['I want to start a delivery business', null],
  ['hello how are you', null],
  ['what is the capital of Nigeria', null],
  ['recommend the best app for learning English', null],
  ['which app can I download to edit PDF', null],
  ['is a python dangerous to people', null],
  ['tell me about Taylor Swift', null],
  ['write an email to my boss that I am sick', null],
  ['make me a plan to lose weight', null],
  ['I want to eat rice', null],
  ['translate this to Hausa: good morning', null],
  ['what should I do about my headache', null],
  ['how can I get a visa to Canada', null],
  ['write a letter to my landlord about the water', null],
  ['I need advice, my friend is angry with me', null],
  ['what is the best way to start a business', null],
  ['help me get a job', null],
  ['the reaction of the crowd was good and I want to go home', null],
];

Deno.test('the right studio is found for what people write, and none for everyday talk', () => {
  const wrong = cases.filter(([t, studio, want]) => {
    const f = studioFor(t);
    return (f?.studio ?? null) !== studio || (want && f?.want !== want);
  }).map(([t, s, w]) => `${t} → ${JSON.stringify(studioFor(t))}, expected ${s} ${w ?? ''}`);
  assertEquals(wrong, []);
});

Deno.test('the button carries the request, and a short go-ahead means the message before it', () => {
  const h = studioHint(['I want to build a delivery app', 'yes please start'])!;
  assertEquals([h.studio, h.label, h.task], ['code', 'Build it in ARO Code', 'I want to build a delivery app']);
  assertEquals(studioHint(['how do I center a div in CSS'])!.label, 'Open ARO Code');
  assertEquals(studioHint(['how do I center a div in CSS'])!.task, undefined);
  assertEquals(studioHint(['I want to build a delivery app', 'what is the weather in Lagos today']), null);
  assertEquals(studioHint([]), null);
  assert(h.task!.length <= 8000);
});

Deno.test('the model is told what the button does and not to claim it started', () => {
  const block = studioBlock(studioHint(['build me an app'])!);
  assertStringIncludes(block, '"Build it in ARO Code"');
  assertStringIncludes(block, 'Never say you already opened it');
});
