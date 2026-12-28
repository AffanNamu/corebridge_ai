// ARO in every language (docs/LANGUAGES.md): foreign messages are noticed, read into English for ARO's tools, answered
// in the user's language, and jobs keep the user's own words.
//
// fixtures/languages.json: held-out sentences from Amazon MASSIVE (CC BY 4.0) and Masakhane InjongoIntent (Apache-2.0).

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as chat } from '../ai-router/handler.ts';
import { handleRequest as studio } from '../aro-studio/handler.ts';
import { readSseData } from '../_shared/http.ts';
import {
  answerIn, codeOf, faithful, foreignBlock, inOwnWords, LANGUAGE_RULE, localize, looksForeign, parseForeign, readForeign, WEAK_NOTE,
} from '../_shared/message_language.ts';
import { ANSWER_LANGUAGES } from '../_shared/languages.ts';
import { latinToAdlam } from '../_shared/adlam.ts';
import { proposePlan } from '../_shared/orchestrator.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const samples: Record<string, string[]> = JSON.parse(Deno.readTextFileSync(new URL('./fixtures/languages.json', import.meta.url)));

Deno.test('63 languages are noticed in sentences the detector never saw, and English is left alone', () => {
  const { en, ...others } = samples;
  assertEquals(Object.keys(others).length, 65, 'Swahili from both sets, Chinese in both scripts');
  const missed = Object.entries(others).map(([l, v]) => [l, v.filter((t) => !looksForeign(t))] as const).filter(([, v]) => v.length);
  const count = missed.reduce((n, [, v]) => n + v.length, 0);
  assert(count <= 10, `${count} of 650 missed: ${JSON.stringify(missed)}`);
  for (const [l, v] of missed) assert(v.length <= 2, `${l}: ${v}`);
  const wrong = en!.filter(looksForeign);
  assert(wrong.length <= 1, `English taken for another language: ${wrong}`);
});

Deno.test('short requests, mixed messages, code and names', () => {
  for (const t of [
    'crée un logo', "crée une image d'un chat", 'hazme un logo', 'faça um logo', 'mach mir ein Video', 'buat gambar kucing', 'yi mini hoton mota',
    'ka taimake ni in gyara wannan code', 'ṣe logo fún mi', 'mujhe ek logo chahiye', 'naya video banao', 'tengeneza picha ya simba', 'اصنع لي شعارا',
    'сделай логотип', '帮我做一个标志', 'ロゴを作って', '로고 만들어 줘', 'résume ce document', 'corrige le bug dans lib/main.dart',
    'explique ce code:\n```ts\nexport function add(a: number, b: number) { return a + b; }\n```',
  ]) assert(looksForeign(t), t);
  for (const t of [
    'make a logo', 'hi', 'ok', 'yes', 'thanks', 'fix the login bug', 'refactor', 'deploy it', 'abeg help me fix this code', 'fix AuthService in lib/main.dart',
    'what does سلام mean in English?', 'translate "où est la gare" into English', 'https://exemple.fr/une/page', '```\nfonction créer()\n```', '', '42', '👍',
    'write an email to Fatima Ibrahim about the meeting', 'Buy milk', 'add tiny-util', 'Ada Lovelace', 'Open corebridge_ai and fix the login',
  ]) assertEquals(looksForeign(t), false, t);
});

Deno.test('a long paste does not hide the language of the request', () => {
  const report = 'The quarterly report shows revenue growth in every region and lower costs. '.repeat(60);
  assertEquals(looksForeign(`Summarise this:\n${report}`), false);
  assert(looksForeign(`هل يمكنك تلخيص هذا التقرير؟ ${'النتائج المالية للربع الثالث جيدة جدا. '.repeat(100)}`));
});

Deno.test('the reading is checked before it is used', () => {
  assertEquals(parseForeign('```json\n{"language":"French","english":"Make a logo for my bakery"}\n```', 'fais un logo pour ma boulangerie'), { language: 'French', english: 'Make a logo for my bakery' });
  assertEquals(parseForeign('{"language":"English","english":"Make a logo"}', 'make a logo'), null, 'it was English after all');
  assertEquals(parseForeign('{"language":"French","english":"fais un logo pour ma boulangerie du quartier"}', 'fais un logo'), null, 'not translated');
  assertEquals(parseForeign(`{"language":"French","english":"${'go on and on '.repeat(80)}"}`, 'fais un logo'), null, 'ran on');
  for (const raw of ['', 'I cannot', '{"language":"French"}', '{"english":"Make a logo"}']) assertEquals(parseForeign(raw, 'fais un logo'), null, raw);
  assertEquals(codeOf('Hausa'), 'ha');
  assertEquals(codeOf('Fula'), 'ff');
  assertEquals(codeOf('Nigerian Pidgin'), 'pcm');
  assertEquals(codeOf('French'), null);
});

Deno.test('a translated text must keep every number, link, file name and ARO', () => {
  assert(faithful('It costs 5 credits. See https://aro.example/x', 'Cela coûte 5 crédits. Voir https://aro.example/x'));
  assert(faithful('ARO makes 3 pictures', 'ARO तीन नहीं, ३ चित्र बनाता है'), 'digits of another script count');
  assertEquals(faithful('It costs 5 credits', 'Cela coûte 50 crédits'), false);
  assertEquals(faithful('It costs 5 credits', 'Cela coûte des crédits'), false);
  assertEquals(faithful('See plan.pdf', 'Voir le plan'), false);
  assertEquals(faithful('ARO asks first', 'Il demande avant'), false);
  assertEquals(faithful('Hello', ' '), false);
});

const endpoint: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://aro.example/v1', apiKey: 'k', model: 'aro-1.5', servedBy: 'aro' };
const completion = (content: string) => Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } });

Deno.test('English never costs a call; a slow or broken model leaves the message as it is', async () => {
  let calls = 0;
  const count = (async () => (calls++, completion('{}'))) as unknown as typeof fetch;
  assertEquals(await readForeign([endpoint], 'make a logo for my shop', { fetchImpl: count }), null);
  assertEquals(calls, 0);
  assertEquals(await readForeign([endpoint], 'fais un logo pour ma boutique', { fetchImpl: count }), null);
  const slow = (() => new Promise<Response>((r) => setTimeout(() => r(completion('{}')), 3_000))) as unknown as typeof fetch;
  const started = Date.now();
  assertEquals(await readForeign([endpoint], 'fais un logo pour ma boutique', { fetchImpl: slow, timeoutMs: 1_100 }), null);
  assert(Date.now() - started < 2_500);
  const broken = (async () => new Response('no', { status: 500 })) as unknown as typeof fetch;
  assertEquals(await localize([endpoint], ['Hello'], 'French', { fetchImpl: broken }), ['Hello']);
  const half = (async () => completion('{"t1":"Bonjour","t2":"9 crédits"}')) as unknown as typeof fetch;
  assertEquals(await localize([endpoint], ['Hello', '5 credits'], 'French', { fetchImpl: half }), ['Bonjour', '5 credits'], 'the wrong price stays English');
});

Deno.test("ARO's own model reads a message without thinking first; other models get no such field", async () => {
  const sent: any[] = [];
  const fetchImpl = (async (_u: string, init: RequestInit) => (sent.push(JSON.parse(String(init.body))), completion('{"language":"French","english":"Make a logo"}'))) as unknown as typeof fetch;
  for (const e of [endpoint, { ...endpoint, provider: 'openai', servedBy: undefined }] as Endpoint[]) assert(await readForeign([e], 'fais un logo pour ma boutique', { fetchImpl }));
  assertEquals(sent.map((b) => b.chat_template_kwargs), [{ enable_thinking: false }, undefined]);
});

Deno.test('a plan made from the English carries the user\'s own words to the job', () => {
  const said = 'Research the electric car market in Morocco and write a report';
  const own = 'Fais une recherche sur le marché des voitures électriques au Maroc et écris un rapport';
  const plan = inOwnWords(proposePlan(said)!, own, { language: 'French', english: said });
  assertStringIncludes(plan.title, 'Fais une recherche');
  const q = String(plan.jobs[0]!.input.question);
  assert(q.startsWith(own));
  assertStringIncludes(q, `[In English: ${said}]`);
  assertStringIncludes(q, 'in French');
  assertStringIncludes(foreignBlock({ language: 'French', english: said }), 'Talk to the user in French');
});

/** ARO's server: answers the reading, the translations and the chat itself. */
function aroModel(reading: unknown, translate: (t: Record<string, string>) => unknown = () => ({}), pieces: string[] = ['Voilà.']) {
  const kinds: string[] = [];
  let answered: any;
  const fetchImpl = (async (_u: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const system = String(body.messages[0].content);
    if (system.startsWith('You read a message')) return kinds.push('read'), completion(JSON.stringify(reading));
    if (system.startsWith('Translate these texts')) return kinds.push('translate'), completion(JSON.stringify(translate(JSON.parse(body.messages[1].content))));
    kinds.push('answer');
    answered = body;
    return new Response(`${pieces.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join('')}data: [DONE]\n\n`);
  }) as typeof fetch;
  return { fetchImpl, kinds, answered: () => answered };
}

async function send(content: string, model: ReturnType<typeof aroModel>, body: Record<string, unknown> = {}, env: Record<string, string> = {}) {
  const db = await testDb();
  await db.rpc('aro_add_credits', { p_user: 'u1', p_amount: 100, p_reason: 'test' });
  const res = await chat(new Request('http://x/ai-router', {
    method: 'POST', body: JSON.stringify({ provider: 'aro', cache: false, messages: [{ role: 'user', content }], ...body }),
  }), {
    verify: () => Promise.resolve({ uid: 'u1' }), db, fetchImpl: model.fetchImpl,
    storage: { upload: () => Promise.resolve() } as any,
    env: (n) => ({ ARO_MODEL_BASE_URL: 'https://aro.example/v1', ...env } as Record<string, string>)[n],
  });
  const frames: any[] = [];
  for await (const p of readSseData(res.body!)) if (p !== '[DONE]') frames.push(JSON.parse(p));
  const jobs = await db.sql<any>('select engine, input from aro_jobs');
  return { frames, text: frames.map((f) => f.delta ?? '').join(''), meta: frames.find((f) => f.meta)?.meta, jobs };
}

Deno.test({ name: 'chat: a French question is answered in French, and the model gets the user\'s own words', ...pg, fn: async () => {
  const model = aroModel({ language: 'French', english: 'Why is the sky blue in the morning?' });
  const { meta } = await send('Pourquoi le ciel est-il bleu le matin ?', model);
  assertEquals(model.kinds, ['read', 'answer']);
  const { messages } = model.answered();
  assertStringIncludes(messages[0].content, LANGUAGE_RULE);
  assertStringIncludes(messages[0].content, "latest message is in French. Answer in French");
  assertEquals(messages.at(-1).content, 'Pourquoi le ciel est-il bleu le matin ?');
  assertEquals(meta.language, 'French');
} });

Deno.test({ name: 'chat: with ARO set to Pidgin, an English question gets the Pidgin rules, and only then', ...pg, fn: async () => {
  const model = aroModel({});
  await send('Why is the sky blue in the morning?', model, { answer_in: 'pcm' });
  assertEquals(model.kinds, ['answer'], 'an English message needs no reading');
  const system = model.answered().messages[0].content;
  assertStringIncludes(system, 'has set ARO to Nigerian Pidgin');
  assertStringIncludes(system, 'Can = "fit"');
  const wrong = aroModel({});
  await send('Why is the sky blue in the morning?', wrong, { answer_in: 'klingon' });
  assert(!wrong.answered().messages[0].content.includes('has set ARO to'));
} });

Deno.test({ name: 'chat: the language ARO answers in is the user\'s choice, not the message\'s', ...pg, fn: async () => {
  const french = aroModel({});
  await send('Why is the sky blue in the morning?', french, { answer_in: 'fr' });
  assertStringIncludes(french.answered().messages[0].content, 'has set ARO to French');
  assert(!french.answered().messages[0].content.includes('Can = "fit"'));
  const same = aroModel({});
  await send('Pourquoi le ciel est-il bleu le matin, et rouge le soir ?', same, { answer_in: 'en' });
  const system = same.answered().messages[0].content;
  assertStringIncludes(system, 'has set ARO to English');
  assert(!/latest message is in/.test(system), 'nothing tells it to answer in French');
  assertEquals(same.answered().messages.at(-1)!.content, 'Pourquoi le ciel est-il bleu le matin, et rouge le soir ?', 'their own words go to the model');
  const picture = aroModel({}, () => { throw new Error('an English reply needs no translation'); });
  const { text } = await send('Draw a picture of a lion wearing a crown', picture, { answer_in: 'en' }, { ARO_IMAGE_ENDPOINT_ID: 'epimg123' });
  assert(text.length > 0);
} });

Deno.test('the app and the website offer exactly the languages the server answers in', async () => {
  const codes = Object.keys(ANSWER_LANGUAGES).sort(), root = new URL('../../../', import.meta.url);
  const read = async (path: string, from: RegExp) => [...(await Deno.readTextFile(new URL(path, root))).match(from)![1].matchAll(/^\s*'?([a-z]{2,3})'?:/gm)].map((m) => m[1]).sort();
  assertEquals(await read('apps/web/src/lib/speech.ts', /ANSWERS[^=]*= \{([\s\S]*?)\n\}/), codes);
  assertEquals(await read('apps/mobile/lib/core/l10n/speech_choice.dart', /answerNames = \{([\s\S]*?)\n\}/), codes);
});

Deno.test({ name: 'chat: with ARO set to Pidgin, its own reply is in Pidgin and the picture request stays as it was written', ...pg, fn: async () => {
  const model = aroModel({}, (t) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, `PCM ${v}`])));
  const { text, jobs } = await send('Draw a picture of a lion wearing a crown', model, { answer_in: 'pcm' }, { ARO_IMAGE_ENDPOINT_ID: 'epimg123' });
  assert(text.startsWith('PCM '), text);
  assertEquals(jobs[0]?.engine, 'image.generate');
  assert(!/Pidgin|In English/.test(String(jobs[0].input.prompt)), String(jobs[0].input.prompt));
} });

Deno.test('Pidgin copied back unread is Pidgin, not a language ARO can\'t read', async () => {
  const said = 'Abeg help me check wetin dey do my phone, e no dey charge';
  const read = await readForeign([endpoint], said, { known: 'Nigerian Pidgin', fetchImpl: (async () => completion('{"language": "Nigerian Pidgin", "english": ""}')) as unknown as typeof fetch });
  assertEquals(read, { language: 'Nigerian Pidgin', english: said });
});

Deno.test({ name: 'chat: English messages keep one call and gain only the rule', ...pg, fn: async () => {
  const model = aroModel({});
  await send('Why is the sky blue in the morning?', model);
  assertEquals(model.kinds, ['answer']);
  assertStringIncludes(model.answered().messages[0].content, LANGUAGE_RULE);
  assert(!model.answered().messages[0].content.includes('latest message is in'));
} });

Deno.test({ name: 'chat: "dessine un lion" starts ARO Image, and the reply is in French', ...pg, fn: async () => {
  const model = aroModel({ language: 'French', english: 'Draw a picture of a lion wearing a crown' }, (t) =>
    Object.fromEntries(Object.entries(t).map(([k, v]) => [k, `FR ${v}`])));
  const { text, meta, jobs } = await send('Dessine-moi un lion qui porte une couronne', model, {}, { ARO_IMAGE_ENDPOINT_ID: 'epimg123' });
  assertEquals(meta.routed, 'aro-image', text);
  assert(text.startsWith('FR '), text);
  assertStringIncludes(text, '```aro-plan');
  assertEquals(jobs[0]?.engine, 'image.generate');
  assert(String(jobs[0].input.prompt).startsWith('Dessine-moi un lion'));
  assertStringIncludes(String(jobs[0].input.prompt), 'Draw a picture of a lion');
  assert(!String(jobs[0].input.prompt).includes('French'), 'nothing about languages can end up in the picture');
} });

Deno.test('a language ARO\'s own model can\'t read is never read by a guess; other models may read it', async () => {
  const answer = (raw: string) => (async () => completion(raw)) as unknown as typeof fetch;
  const yoruba = 'Mo ń ta ẹ̀wù 3, ọ̀kọ̀ọ̀kan jẹ́ 2500 náírà. Èló ni màá rí lápapọ̀?';
  // What ARO 1.5 really answered in the live test: an invented meaning, and two messages copied back.
  const invented = answer('{"language": "Yoruba", "english": "On Monday, March 3, there were 2500 cases. Does God have a plan?"}');
  assertEquals(await readForeign([endpoint], yoruba, { fetchImpl: invented }), { language: 'Yoruba', english: yoruba, weak: true });
  const swahili = 'Ninauza mashati 3 kwa shilingi 2500 kila moja. Nitapata jumla ya kiasi gani?';
  assert((await readForeign([endpoint], swahili, { fetchImpl: answer(`{"language": "Kiswahili", "english": "${swahili}"}`) }))?.weak);
  const unknown = 'Kuv muag 3 lub tsho rau 2500 ib lub. Kuv yuav tau npaum li cas?';
  assert((await readForeign([endpoint], unknown, { fetchImpl: answer(`{"language": "Hmong", "english": "${unknown}"}`) }))?.weak, 'copied back');
  const french = 'Je vends 3 chemises à 2500 francs chacune';
  assertEquals(await readForeign([endpoint], french, { fetchImpl: answer(`{"language": "French", "english": "${french}"}`) }), null, 'a slip, not a weak language');

  const right = answer('{"language": "Yoruba", "english": "I sell 3 shirts at 2500 naira each. How much will I get?"}');
  const large = { ...endpoint, provider: 'openai', servedBy: undefined } as unknown as Endpoint;
  assertEquals((await readForeign([large], yoruba, { fetchImpl: right }))?.english, 'I sell 3 shirts at 2500 naira each. How much will I get?');
  assertEquals((await readForeign([endpoint], yoruba, { fetchImpl: right, allLanguages: true }))?.weak, undefined);
  assertStringIncludes(foreignBlock({ language: 'Yoruba', english: yoruba, weak: true }), 'do not change anything on a guess');
});

Deno.test({ name: 'chat: Hausa on ARO\'s small model starts nothing by a guess, answers in English and says so', ...pg, fn: async () => {
  const model = aroModel({ language: 'Hausa', english: 'Draw a picture of a lion' });
  const { text, jobs } = await send('Menene babban birnin Nijar, kuma mutane nawa ne ke zaune a can?', model, {}, { ARO_IMAGE_ENDPOINT_ID: 'epimg123' });
  const system = model.answered().messages[0].content;
  assertStringIncludes(system, "a language you don't know well enough");
  assertStringIncludes(system, 'HAUSA');
  assert(!system.includes('lion'), 'the guess goes nowhere');
  assertEquals(jobs, []);
  assertEquals(text, 'Voilà.' + WEAK_NOTE);
  assertEquals(model.kinds, ['read', 'answer']);

  // Once a better model or a tested adapter serves it, the limit is lifted by the setting.
  const lifted = aroModel({ language: 'Hausa', english: 'What is the capital of Niger?' });
  const out = await send('Menene babban birnin Nijar?', lifted, {}, { ARO_SENTENCE_TRANSLATION_LIMITED: '' });
  assertStringIncludes(lifted.answered().messages[0].content, 'Answer in Hausa, unless');
  assertEquals(out.text, 'Voilà.');
} });

Deno.test({ name: 'chat: Fulfulde in Adlam reaches the model in Latin letters, and its answer comes back in Adlam', ...pg, fn: async () => {
  const question = 'Mi yiɗi sippude comcol am, noy mi waɗata?';
  const answer = ['Jaraama! Sippu ', 'comcol maa e luumo ', 'walla e https://aro.ai/x.\n', 'ARO wallete e ɗum.'];
  const model = aroModel({ language: 'Fula', english: 'I want to sell my shirt, how do I do it?' }, undefined, answer);
  const { text } = await send(latinToAdlam(question), model, {}, { ARO_SENTENCE_TRANSLATION_LIMITED: '' });
  assertEquals(model.kinds, ['read', 'answer']);
  assertEquals(model.answered().messages.at(-1).content, question);
  assertStringIncludes(model.answered().messages[0].content, 'Answer in Fulfulde, unless');
  assertEquals(text, latinToAdlam(answer.join('')));
  assertStringIncludes(text, 'https://aro.ai/x');

  // ARO's small model can't read Fulfulde yet: no call is spent on a reading, and its English stays English.
  const small = aroModel({}, undefined, ["I'm not sure what you mean. Please write it in English or French."]);
  const out = await send(latinToAdlam(question), small);
  assertEquals(small.kinds, ['answer']);
  assertStringIncludes(small.answered().messages[0].content, "a language you don't know well enough");
  assertEquals(out.text, "I'm not sure what you mean. Please write it in English or French." + WEAK_NOTE);
} });

Deno.test({ name: 'chat: when the reading fails, the question is still answered', ...pg, fn: async () => {
  const model = aroModel({ nothing: true });
  const { text } = await send('¿Cuál es la capital de Perú y qué idioma se habla?', model);
  assertEquals(text, 'Voilà.');
  assertStringIncludes(model.answered().messages[0].content, LANGUAGE_RULE);
} });

Deno.test({ name: 'chat with the user\'s own key: that model reads the message too', ...pg, fn: async () => {
  const model = aroModel({ language: 'Spanish', english: 'Remember that my shop is called La Luna' });
  await send('Recuerda que mi tienda se llama La Luna', model, { provider: 'openai', model: 'gpt-test', apiKey: 'sk-test' });
  assertEquals(model.kinds, ['read', 'answer']);
  assertStringIncludes(JSON.stringify(model.answered().messages), 'Answer in Spanish');
} });

Deno.test({ name: 'Workspace: the agent gets the English next to the user\'s words and talks in their language', ...pg, fn: async () => {
  const seen: any[] = [];
  const res = await studio(new Request('http://x/aro-studio', {
    method: 'POST', body: JSON.stringify({ provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', message: 'اصنع كرسيا خشبيا بسيطا لغرفة الجلوس' }),
  }), {
    verify: () => Promise.resolve({ uid: 'u1' } as any), db: await testDb(), env: (n: string) => ({ SUPABASE_URL: 'https://proj.supabase.co' } as Record<string, string>)[n],
    fetchImpl: (async (_u: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      seen.push(body);
      return completion(seen.length === 1 ? '{"language":"Arabic","english":"Make a simple wooden chair for the living room"}' : 'حسنا');
    }) as typeof fetch,
  });
  for await (const _ of readSseData(res.body!));
  const last = JSON.stringify(seen.at(-1).messages);
  assertStringIncludes(last, 'اصنع كرسيا');
  assertStringIncludes(last, 'Make a simple wooden chair');
  assertStringIncludes(last, 'Talk to the user in Arabic');
} });

Deno.test({ name: 'Workspace: a message in Adlam is worked on in Latin letters and answered in Adlam', ...pg, fn: async () => {
  const seen: any[] = [];
  const res = await studio(new Request('http://x/aro-studio', {
    method: 'POST', body: JSON.stringify({ provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', message: latinToAdlam('Waɗan am joodorgal leggal ngam suudu') }),
  }), {
    verify: () => Promise.resolve({ uid: 'u1' } as any), db: await testDb(), env: (n: string) => ({ SUPABASE_URL: 'https://proj.supabase.co' } as Record<string, string>)[n],
    fetchImpl: (async (_u: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      seen.push(body);
      return completion(seen.length === 1 ? '{"language":"Fula","english":"Make me a wooden chair for the room"}' : 'Awa, mi waɗi joodorgal maa.');
    }) as typeof fetch,
  });
  const texts: string[] = [];
  for await (const p of readSseData(res.body!)) {
    const f = p === '[DONE]' ? {} : JSON.parse(p);
    if (f.type === 'text') texts.push(f.text);
  }
  const last = JSON.stringify(seen.at(-1).messages);
  assertStringIncludes(last, 'Waɗan am joodorgal');
  assertStringIncludes(last, 'Talk to the user in Fulfulde');
  assert(texts.includes(latinToAdlam('Awa, mi waɗi joodorgal maa.')), texts.join('|'));
} });
