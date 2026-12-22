// ARO Voice 1.0: languages, speakable text, scripts fitted to a video, plans, Read aloud (aro-voice), and voice-overs
// in ARO Video and ARO Animation.

import { assert, assertEquals, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';
import {
  cleanScript,
  dropInventedFigures,
  fitScript,
  pickVoice,
  speechLanguage,
  speechText,
  unitsAloud,
  VOICES,
  voiceHints,
  voicePlan,
  wantsVoiceover,
  wordBudget,
} from '../_shared/voice.ts';
import { proposePlan, voiceNotes } from '../_shared/orchestrator.ts';
import { voiceScript } from '../aro-jobs/video_engine.ts';
import { fixStoryboard } from '../_shared/video/storyboard.ts';
import { cutText, handleRequest } from '../aro-voice/handler.ts';
import type { StorageApi } from '../_shared/storage.ts';

const ON = (n: string) => ({ ARO_VOICE: 'on', SANDBOX_URL: 'https://sandbox.example/v2/sb1', SANDBOX_API_KEY: 'k' } as Record<string, string>)[n];
const OFF = (n: string) => ({ SANDBOX_URL: 'https://sandbox.example/v2/sb1' } as Record<string, string>)[n];

Deno.test('voice: every catalogued voice has a language, gender and grade; defaults exist', () => {
  assertEquals(VOICES.length, 49);
  for (const v of VOICES) assert(v.lang && v.gender && v.grade && v.name, v.id);
  assertEquals(VOICES.find((v) => v.id === 'af_heart')?.grade, 'A');
});

Deno.test('voice: the language of a text picks the voice; languages without a voice are refused, not mispronounced', () => {
  assertEquals(speechLanguage('The quick brown fox jumps over the lazy dog, and that is all.'), 'en-us');
  assertEquals(speechLanguage("Bonjour, je voudrais savoir comment préparer une tarte pour le dîner avec vous."), 'fr');
  assertEquals(speechLanguage('Hola, ¿cómo está? Esta es una prueba para el sistema de voz con los amigos.'), 'es');
  assertEquals(speechLanguage('Ciao, questo è un test per il sistema della voce, anche per gli amici che non sono qui.'), 'it');
  assertEquals(speechLanguage('Olá, você está bem? Isso é muito bom para o nosso projeto com uma ideia.'), 'pt-br');
  assertEquals(speechLanguage('大家好，欢迎来到我们的频道。今天我们来聊一聊太阳能。'), 'zh');
  assertEquals(speechLanguage('नमस्ते! आज हम सीखेंगे कि बादल कैसे बनते हैं।'), 'hi');
  assertEquals(speechLanguage('Sannu da zuwa. Ina kwana? Na gode sosai, wannan shi ne gidan mu.'), null, 'Hausa: no voice yet');
  assertEquals(speechLanguage('Ẹ káàárọ̀, báwo ni?'), null, 'Yoruba: no voice yet');
  assertEquals(speechLanguage('مرحبا بكم في القناة'), null, 'Arabic: no voice yet');
  assertEquals(speechLanguage('ARO'), 'en-us', 'a name is read in English');
  assertEquals(pickVoice('Hello there, how are you doing today?'), 'af_heart');
  assertEquals(pickVoice('Hello there', { gender: 'male' }), 'am_michael');
  assertEquals(pickVoice('Hola a todos, esto es una prueba para el día'), 'ef_dora');
  assertEquals(pickVoice('anything', { voice: 'bm_george' }), 'bm_george');
  assertEquals(pickVoice('Sannu da zuwa, ina kwana? Na gode.'), null);
});

Deno.test('voice: Pidgin is read by an English voice, never by an Italian one; the accent and the speaker are the user\'s choice', () => {
  const t = 'Di phone dey hot because e dey charge. Make you no use am now.';
  assertEquals(speechLanguage(t), 'en-us');
  assertEquals(pickVoice(t, { gender: 'male' }), 'am_michael');
  assertEquals(pickVoice('The phone is hot.', { gender: 'male', accent: 'GB' }), 'bm_george');
  assertEquals(pickVoice('The phone is hot.', { gender: 'female', accent: 'NG' }), 'af_heart');
  assertEquals(pickVoice('Le téléphone est chaud et il est dans la maison.', { accent: 'GB' }), 'ff_siwis');
});

Deno.test('voice: requests that ask for a voice-over, and the voice they describe', () => {
  for (const t of ['Make a 15-second video about solar power with a voice-over', 'an explainer, narrated', 'add narration to it',
    'a promo with a male voice', 'make a video with a narrator']) {
    assert(wantsVoiceover(t), t);
  }
  for (const t of ['make a video about solar power', 'a video without voice-over please', 'a video with no narration']) {
    assert(!wantsVoiceover(t), t);
  }
  assertEquals(voiceHints('a video with a male voice-over'), { gender: 'male' });
  assertEquals(voiceHints('narrated by a woman, British accent'), { gender: 'female', lang: 'en-gb' });
  assertEquals(voiceHints('a voice-over in French'), { lang: 'fr' });
});

Deno.test('voice: chat answers become speakable text (no markdown, code or raw links)', () => {
  const md = '# Solar power\n\nIt is **cheap** and _clean_.\n\n- Panels\n- Batteries\n\n```js\nconsole.log(1)\n```\n' +
    'See [the guide](https://example.com/guide) or https://example.com.\n\n| Item | Price |\n|---|---|\n| Panel | 100 |\n\n> Quote here';
  const t = speechText(md);
  assertEquals(t, 'Solar power. It is cheap and clean. Panels. Batteries. (Code block skipped.) See the guide or a link. ' +
    'Item, Price. Panel, 100. Quote here.');
  assertEquals(speechText('<think>hidden</think>Hi 👋 there'), 'Hi there.');
});

Deno.test('voice: English says units and signs in words', () => {
  assertEquals(unitsAloud('The rail reads 1.2 V, not 5 V ±5%. You should read 1 kΩ to 1 MΩ, at -5 °C and 20mA.'),
    'The rail reads 1.2 volts, not 5 volts plus or minus 5 percent. You should read 1 kilo-ohms to 1 mega-ohms, at minus 5 degrees Celsius and 20 milliamps.');
  // Not units: names, codes and ranges.
  assertEquals(unitsAloud('5 Volts, 3 Apples, V2 rocket, pages 3-5, USB 3 bars'), '5 Volts, 3 Apples, V2 rocket, pages 3-5, USB 3 bars');
});

Deno.test('voice: scripts fit the video length at a sentence boundary; invented figures are removed', () => {
  assertEquals(wordBudget(10, 'en-us'), 20);
  const long = 'Solar power is cheap. It is clean and quiet. Panels last for decades with little care. Batteries store the sun for the night.';
  const fit = fitScript(long, 6, 'en-us');
  assertEquals(fit, 'Solar power is cheap. It is clean and quiet.');
  assertEquals(fitScript('One very long sentence that keeps going on and on without any stop at all for many words', 4, 'en-us'),
    'One very long sentence that keeps going.');
  assertEquals(fitScript('短句。', 5, 'zh'), '短句。');
  assertEquals(dropInventedFigures('Prices start at 49 dollars. Over 10,000 happy users. Order today.', 'a perfume ad, price 49 dollars'),
    'Prices start at 49 dollars. Order today.');
  assertEquals(cleanScript('<think>x</think>Voice-over: "Ready for liftoff? [music swells] Next stop: the **stars**!"'),
    'Ready for liftoff? Next stop: the stars!');
});

Deno.test('voice: the plan for a video says which voice, or why there is none', () => {
  assertEquals(voicePlan({}, 'make a video about solar power', ON), null, 'not asked');
  assertEquals(voicePlan({}, 'make a video about solar power with a voice-over', ON), { voice: 'af_heart', lang: 'en-us' });
  assertEquals(voicePlan({ voice: 'bm_george' }, 'make a video with narration', ON), { voice: 'bm_george', lang: 'en-gb' });
  assertEquals(voicePlan({ voiceover: false }, 'make a video with a voice-over', ON), null, 'turned off explicitly');
  assertMatch((voicePlan({}, 'make a video with a voice-over', OFF) as { none: string }).none, /not switched on/);
  assertMatch((voicePlan({}, 'Yi bidiyo game da hasken rana da murya, voice-over na Hausa, ina so sosai da kuma kyau', ON) as { none: string }).none,
    /no voice for this language/);

  assertEquals(voiceNotes('make a video about bread', true), []);
  assertStringIncludes(voiceNotes('make a video about bread with a voice-over', true)[0], 'Heart, a female English (US) voice');
  assertStringIncludes(voiceNotes('make a video about bread with a voice-over', false)[0], 'not available yet');
  const plan = proposePlan('Make a 20 second video about our bakery with a male voice-over', { voice: true })!;
  assertEquals(plan.jobs[0].engine, 'video.motion');
  assertStringIncludes(plan.notes.join(' '), 'Michael, a male English (US) voice');
  const anim = proposePlan('Make a cartoon 3D animation of a rocket launch with narration', { animation3d: true, voice: true })!;
  assertStringIncludes(anim.notes.join(' '), 'With a voice-over');
  assertStringIncludes(anim.notes.join(' '), 'No music or sound effects yet');
});

Deno.test('voice: ARO Video speaks the director\'s script, else the on-screen words, fitted to the length', () => {
  const { storyboard } = fixStoryboard({
    title: 'Bakery', beats: [{ kind: 'title', text: 'Fresh bread daily', seconds: 3 }, { kind: 'list', text: 'What we bake', items: ['Loaves', 'Buns'], seconds: 3 },
      { kind: 'end', text: 'Visit us today', seconds: 3 }],
    voiceover: 'Every morning, our ovens wake before the city. Come taste the difference. We sold 5000 loaves last year.',
  }, { seconds: 9, brief: 'a video about our bakery' });
  assertEquals(voiceScript(storyboard, {}, 'a video about our bakery', 'en-us'), 'Every morning, our ovens wake before the city. Come taste the difference.');
  assertEquals(voiceScript({ ...storyboard, voiceover: undefined }, {}, 'a video about our bakery', 'en-us'), 'Fresh bread daily. Loaves, Buns. Visit us today.');
  assertEquals(voiceScript(storyboard, { voiceover: 'My own words.' }, '', 'en-us'), 'My own words.');
});

// ── Read aloud (aro-voice) ────────────────────────────────────────────────────────────────────────────────────────

function store(have: Set<string>, log: string[]): StorageApi {
  return {
    signedUploadUrl: (_b, path) => (log.push(`upload-link ${path}`), Promise.resolve(`https://store.example/up/${path}`)),
    signedDownloadUrl: (_b, path) => have.has(path) ? Promise.resolve(`https://store.example/dl/${path}`) : Promise.reject(new Error('Object not found')),
    remove: () => Promise.resolve(), upload: () => Promise.resolve(),
    download: () => Promise.resolve({ body: new Uint8Array(), contentType: 'audio/mp4' }), list: () => Promise.resolve([]),
  };
}

function sandbox(have: Set<string>, jobs: any[], opts: { slow?: boolean } = {}) {
  return (async (u: string, init: RequestInit = {}) => {
    if (String(u).endsWith('/run')) {
      const input = JSON.parse(String(init.body)).input;
      jobs.push(input);
      return Response.json({ id: `speech-${String(jobs.length).padStart(4, '0')}` });
    }
    if (opts.slow) return Response.json({ status: 'IN_PROGRESS', output: { stage: 'speaking' } });
    const input = jobs.at(-1);
    have.add(new URL(input.upload_url).pathname.replace('/up/', ''));
    return Response.json({ status: 'COMPLETED', output: {
      exit_code: 0, timed_out: false, output: 'ok', duration_ms: 3_000,
      speech: { voice: input.voice, seconds: 2.4, bytes: 20_000, watermark: { score: 0.999, bits_matched: 16, aro: true, seconds: 2.4 } },
    } });
  }) as typeof fetch;
}

async function voiceCall(body: Record<string, unknown>, o: { env?: (n: string) => string | undefined; have?: Set<string>; jobs?: any[]; slow?: boolean; uid?: string } = {}) {
  const have = o.have ?? new Set<string>();
  const jobs = o.jobs ?? [];
  let clock = 1_800_000_000_000;
  const res = await handleRequest(new Request('http://localhost/aro-voice', { method: 'POST', body: JSON.stringify(body) }), {
    verify: () => Promise.resolve({ uid: o.uid ?? 'u1' }), env: o.env ?? ON, db: null, storage: store(have, []),
    fetchImpl: sandbox(have, jobs, { slow: o.slow }), now: () => clock, sleep: (ms) => { clock += ms; return Promise.resolve(); }, waitMs: 5_000,
  });
  return { status: res.status, ...(await res.json()) };
}

Deno.test('aro-voice: lists voices; off until ARO_VOICE=on', async () => {
  const list = await voiceCall({ action: 'voices' }, { env: OFF });
  assertEquals(list.enabled, false);
  assertEquals(list.voices.length, 49);
  assertEquals(list.languages.length, 8);
  assertEquals((await voiceCall({ action: 'speak', text: 'Hello' }, { env: OFF })).status, 503);
});

Deno.test('aro-voice: Read aloud makes a watermarked clip once, then plays it from the cache', async () => {
  const have = new Set<string>(), jobs: any[] = [];
  const first = await voiceCall({ action: 'speak', text: '## Hello\n\nThis is **ARO**.' }, { have, jobs });
  assertEquals(first.state, 'ready');
  assertEquals(first.cached, false);
  assertEquals(first.voice, 'af_heart');
  assertEquals(jobs.length, 1);
  assertEquals(jobs[0].mode, 'speech');
  assertEquals(jobs[0].text, 'Hello. This is ARO.');
  assertMatch(jobs[0].upload_url, /\/up\/u1\/voice\/[0-9a-f]{64}\.m4a$/);
  const again = await voiceCall({ action: 'speak', text: '## Hello\n\nThis is **ARO**.' }, { have, jobs });
  assertEquals(again.state, 'ready');
  assertEquals(again.cached, true);
  assertEquals(jobs.length, 1, 'no second render');
  // Another user's cache is their own.
  await voiceCall({ action: 'speak', text: '## Hello\n\nThis is **ARO**.' }, { have, jobs, uid: 'u2' });
  assertEquals(jobs.length, 2);
  assertMatch(jobs[1].upload_url, /\/up\/u2\/voice\//);
});

Deno.test('aro-voice: a slow worker answers "running", then status returns the clip', async () => {
  const have = new Set<string>(), jobs: any[] = [];
  const run = await voiceCall({ action: 'speak', text: 'Bonjour à tous, voici la voix de ARO pour vous.' }, { have, jobs, slow: true });
  assertEquals(run.state, 'running');
  assertEquals(run.voice, 'ff_siwis');
  const done = await voiceCall({ action: 'status', job: run.job, key: run.key }, { have, jobs });
  assertEquals(done.state, 'ready');
  assertMatch(done.url, new RegExp(`u1/voice/${run.key}\\.m4a$`));
  assertEquals((await voiceCall({ action: 'status', job: 'x', key: run.key })).status, 400);
});

Deno.test('aro-voice: unsupported languages, unknown voices and empty text are refused; long text is cut', async () => {
  const ha = await voiceCall({ action: 'speak', text: 'Sannu da zuwa. Ina kwana? Na gode sosai, wannan shi ne gidan mu.' });
  assertEquals(ha.status, 422);
  assertStringIncludes(ha.error, "can't read this language yet");
  assertEquals((await voiceCall({ action: 'speak', text: 'Hi', voice: 'xx_nobody' })).status, 400);
  assertEquals((await voiceCall({ action: 'speak', text: '   ' })).status, 400);
  const cut = cutText('A sentence here. '.repeat(500), 6_000);
  assert(cut.truncated && cut.text.length <= 6_000 && cut.text.endsWith('.'));
  assertEquals((await voiceCall({ action: 'check', storage_path: 'u1/voice/x.m4a' })).status, 403, 'admins only');
});
