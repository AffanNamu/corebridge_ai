// Posters (docs/POSTERS.md): what is recognised, that nothing is made up, the job with ARO's model and the sandbox played, the chat.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { ART, contrast, MARKS } from '../_shared/poster/art.ts';
import { formatFrom, posterChange, posterRequest, readChange } from '../_shared/poster/ask.ts';
import { posterProgram, readDrawn } from '../_shared/poster/draw.ts';
import { posterPage } from '../_shared/poster/page.ts';
import { keptPhoto, parseLook } from '../_shared/poster/photo.ts';
import { POSTER_RUNNER } from '../_shared/poster/poster_runner.ts';
import { COLOURS, coloursOf, fitting, FORMATS, honest, ownColours, type PosterSpec, readPoster } from '../_shared/poster/spec.ts';
import { posterMake, posterPaths, relaid, variantOf } from '../aro-jobs/poster_engine.ts';
import { LIVE_ENGINES } from '../aro-jobs/engines.ts';
import { proposePoster, proposePosterChange } from '../_shared/orchestrator.ts';
import { handleRequest as chatRequest } from '../ai-router/handler.ts';
import { runJob } from '../aro-jobs/runner.ts';
import { ARO, type Turn } from './electronics_world.ts';
import { testDb } from './pg.ts';

const FLYER = 'Make a flyer for Mama Nkechi Kitchen: jollof rice, 20% off this Saturday, 12 noon to 9 pm, 14 Hospital Road, Jalingo. Call 0803 555 0142';
const SPEC = {
  title: 'Mama Nkechi Kitchen', over: 'Jollof rice', line: 'Come hungry.', format: 'a4', art: 'cloth', colours: 'dawn', type: 'classic', layout: 'split',
  facts: [{ label: 'Offer', value: '20% off this Saturday' }, { label: 'Open', value: '12 noon to 9 pm' }, { label: 'Where', value: '14 Hospital Road, Jalingo' }], action: 'Call 0803 555 0142',
};
const spec = (more: Record<string, unknown> = {}): PosterSpec => readPoster({ ...SPEC, ...more })!;

Deno.test('a poster, flyer or cover with words goes to the drawing program; a picture of something stays a picture', () => {
  for (const t of [
    FLYER, 'design a poster for our graduation party', 'I need a book cover for "The Salt Road" by A. Danladi', 'create an album cover called Harmattan by Sahel Ensemble', 'poster for hackathon at MAU Yola on Friday 20 March',
    'can you make me an invitation for my wedding on Saturday 5 June', 'generate 3 poster ideas for our school open day', 'pls make flyer for my barbing saloon', 'a birthday invitation for Musa, he is turning 5', 'make a wedding poster with a church', 'a nikah card with a mosque please make it', 'create a wedding invitation with flowers and rings', 'Design an event banner for the tech conference',
  ]) assert(posterRequest(t), t);
  for (const t of [
    'make a poster of a lion', 'create a realistic poster for a film with a dragon', 'draw a lion', 'make me a logo for my bakery', 'how do I make a poster?', 'design a website for my poster shop', 'write a cover letter for a job', 'make a video poster for my song',
    'What is a good poster size?', 'make a cartoon flyer for my shop', 'build a flyer app', 'write a caption for my flyer', 'make a presentation about poster design', 'cover the basics of physics for me',
  ]) assertFalse(posterRequest(t), t);
  assertEquals(['a flyer for WhatsApp status', 'a wide banner for our shop', 'a cover for my book', 'an album cover', 'an Instagram post', 'an A4 poster', 'a poster for my shop'].map(formatFrom), ['story', 'wide', 'book', 'album', 'square', 'a4', undefined]);
});

Deno.test('a short change is understood without a model, a longer one is not guessed at', () => {
  const same = (t: string, change: Record<string, unknown>) => assertEquals(readChange(t), { change, clear: true }, t);
  same('make it square', { format: 'square' });
  same('make it black and gold please', { colours: 'gold' });
  same('change the picture to a city', { art: 'city' });
  same('now for WhatsApp status', { format: 'story' });
  same('add a cross', { mark: 'cross' });
  same('make the picture a mosque', { art: 'mosque' });
  same('use a green background', { colours: 'forest' });
  same('put leaves behind the title and make it dark blue', { art: 'leaves', colours: 'night' });
  for (const t of ['make the time 7 pm', 'the title should be Night Market', 'make it gold and add my phone number 0803', 'translate it to Hausa', 'remove the cross', 'without the church']) assertFalse(readChange(t).clear, t);
  for (const t of ['make it square', 'the date is wrong, change it to 5 June', 'add my phone number 0803 555 0142', 'I want a different picture', 'make the title bigger', 'remove the price', 'black and gold']) assert(posterChange(t), t);
  for (const t of ['thanks!', 'how much does printing cost?', 'write a caption for it', 'make a video about it', 'what is the capital of Ghana', FLYER, 'make a new poster for my school']) assertFalse(posterChange(t), t);
});

Deno.test('what the user did not say is taken off, and what they said stays', () => {
  const made = honest(spec({ facts: [...SPEC.facts, { label: 'When', value: 'Friday 13 March' }, { label: 'Web', value: 'www.mamankechi.com' }], action: 'Call 0800 111 2222' }), FLYER);
  assertEquals(made.spec.facts.map((f) => f.value), SPEC.facts.map((f) => f.value));
  assertEquals(made.spec.action, undefined);
  assert(made.removed.some((r) => r.includes('mamankechi')), made.removed.join());
  assertEquals(honest(spec(), FLYER).removed, []);
});

Deno.test('a cross or a mosque only for people who name it, and never twice', () => {
  const wedding = 'make a wedding invitation for Aisha and Yusuf in Kano', on = (art: string, mark: string | undefined, said: string) => { const s = honest(spec({ art, mark, facts: [], action: '', layout: 'full' }), said).spec; return [s.art, s.mark]; };
  assertEquals(on('mosque', 'crescent', wedding), ['flowers', undefined]);
  assertEquals(on('church', 'cross', 'a poster for our school open day'), ['horizon', undefined]);
  assertEquals(on('mosque', 'crescent', `${wedding}, Walimatul Nikah`), ['mosque', undefined]);
  assertEquals(on('leaves', 'cross', `${wedding} at St Mary's Church`), ['leaves', 'cross']);
  assertEquals(on('mosque', undefined, 'دعوة في مسجد المدينة'), ['mosque', undefined]);
  assertEquals(on('flowers', 'heart', wedding), ['flowers', 'heart']);
  for (const m of Object.keys(MARKS)) assertStringIncludes(posterPage(spec({ mark: m }), 's'), 'class="mark"');
});

Deno.test('every colour set can be read, and the user\'s own colours are made readable', () => {
  for (const [name, c] of Object.entries(COLOURS)) assert(contrast(c.ink, c.ground) >= 7, name);
  for (const raw of [{ ground: '#ffff00', accent: '#ffee00' }, { ground: '#808080', ink: '#888888', accent: '#777777' }, { ground: '#0000ff', ink: '#000000', accent: '#0000ee' }]) {
    const c = ownColours(raw)!;
    assert(contrast(c.ink, c.ground) >= 4.5, JSON.stringify(c));
  }
  assertEquals(ownColours({ ground: 'red;}</style>' }), null);
});

Deno.test('the page holds the words and nothing that could run or load', () => {
  for (const art of Object.keys(ART)) for (const layout of ['full', 'split', 'frame', 'giant']) {
    const html = posterPage(fitting({ ...spec(), facts: [], art, layout } as PosterSpec), 'seed');
    assertStringIncludes(html, 'Mama');
    assertFalse(/NaN|undefined|Infinity/.test(html), `${art} ${layout}`);
    assertFalse(/\b(?:src|href)=["']?(?:https?:|\/\/)/.test(html), art);
    assertEquals(html, posterPage(fitting({ ...spec(), facts: [], art, layout } as PosterSpec), 'seed'), 'the same poster is drawn the same way');
  }
  const bad = posterPage(spec({ title: '<img src=x onerror=alert(1)>', by: '</script><script>alert(2)</script>' }), 's');
  assertFalse(bad.includes('<img src=x') || bad.includes('<script>alert'));
});

Deno.test('the program for the sandbox is the one in the file, and Python reads the job as it is', async () => {
  assertEquals(POSTER_RUNNER, await Deno.readTextFile(new URL('../_shared/poster/poster_runner.py', import.meta.url)));
  const s = spec({ title: 'Ọjọ́ "quoted" \\ 🎂 ₦', over: "it's" });
  const code = posterProgram(s, 'x', { uploads: { png: 'https://u/p', pdf: 'https://u/d', small: 'https://u/j' } });
  assert(/^[\x00-\x7f]*$/.test(code.split('\n')[1]));
  const out = await new Deno.Command('python3', { args: ['-c', `${code.split('\n').slice(0, 2).join('\n')}\nimport sys\nsys.stdout.buffer.write(JOB["html"].encode())`] }).output();
  assertEquals(new TextDecoder().decode(out.stdout), posterPage(s, 'x'));
  assert(new TextEncoder().encode(code).length < 500_000);
  assertEquals(readDrawn('noise\nARO_POSTER {"faults":["a"]}\n')?.faults, ['a']);
  assertEquals(readDrawn('ARO_POSTER nonsense'), null);
});

// ------------------------------------------------------------------ the job

const GOOD = { faults: [], title: { size: 200, lines: 2 }, words: [{ name: 'The title', size: 200, contrast: 12 }], png: { bytes: 9, sha256: 'a'.repeat(64) }, pdf: { bytes: 8, sha256: 'b'.repeat(64) }, small: { bytes: 7, sha256: 'c'.repeat(64) }, pixels: [2480, 3508] };
const JOB = '11111111-1111-4111-8111-111111111111';

const PIXEL = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
/** ARO's model and the sandbox behind one fetch: the model gives `turns`, the machine gives `drawn`, one after the other. */
function world(turns: Turn[], drawn: Record<string, unknown>[], library: Record<string, any> = {}, eyes: unknown = {}) {
  const looked: any[] = [], asked: string[] = [], puts: string[] = [], programs: string[] = [];
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(ARO.baseUrl!)) {
      asked.push(String(init!.body));
      const turn = turns.shift();
      if (!turn) throw new Error('the model was asked once too often');
      return Promise.resolve(Response.json({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: turn[0], arguments: JSON.stringify(turn[1]) } }] } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    }
    if (url.startsWith('https://eyes.example')) {
      looked.push(JSON.parse(String(init!.body)).messages[1].content);
      return Promise.resolve(Response.json({ choices: [{ message: { content: JSON.stringify(eyes) } }], cost: 0.001 }));
    }
    if (url.includes('/status/')) return Promise.resolve(Response.json({ id: 'abcdefgh-1', status: 'COMPLETED', output: { ok: true, exit_code: 0, timed_out: false, output: `ARO_POSTER ${JSON.stringify(drawn.shift())}` } }));
    const job = JSON.parse(String(init!.body)).input;
    assertEquals(job.mode, 'python');
    programs.push(job.code);
    return Promise.resolve(Response.json({ id: 'abcdefgh-1', status: 'IN_QUEUE' }));
  }) as typeof fetch;
  const env: Record<string, string> = { SANDBOX_URL: 'https://sandbox.example/v2/sb1', SANDBOX_API_KEY: 'k' };
  const ctx: any = {
    fetchImpl, endpoints: [ARO], timeLeft: () => 300_000, sandbox: { env: (n: string) => env[n], fetchImpl, sleep: () => Promise.resolve() },
    storage: {
      signedUploadUrl: (_b: string, p: string) => (puts.push(p), Promise.resolve(`https://store.example/${p}`)), signedDownloadUrl: (_b: string, p: string) => Promise.resolve(`https://read.example/${p}`),
      download: (_b: string, p: string) => (p.endsWith('preview.jpg') ? Promise.reject(new Error('none')) : Promise.resolve({ body: PIXEL })),
    },
    image: { photoAi: { base: 'https://eyes.example', key: 'k', visionModel: 'see', fetchImpl } },
    db: { rpc: (_n: string, a: any) => Promise.resolve(library[a.p_id] ?? null) },
  };
  return { ctx, asked, puts, programs, looked };
}

async function run(ctx: any, input: Record<string, unknown>) {
  assertEquals(posterMake.validate(input), null);
  let job: any = { id: JOB, userId: 'u1', engine: 'poster.make', input, step: 'write', stepState: {}, attempt: 1 };
  const stages: string[] = [];
  for (let i = 0; i < 20; i++) {
    const r: any = await posterMake.step(job, ctx);
    if (r.kind !== 'continue') return { r, stages };
    stages.push(r.stage);
    job = { ...job, step: r.step, stepState: JSON.parse(JSON.stringify(r.stepState)) };
  }
  throw new Error('the job never ended');
}

Deno.test('a flyer: written once, drawn, and saved with a PDF, a preview and what is on it', async () => {
  const w = world([['submit_poster', { ...SPEC, facts: [...SPEC.facts, { label: 'Free', value: 'Drinks until 31 December' }] }]], [GOOD]);
  const { r } = await run(w.ctx, { brief: FLYER });
  assertEquals(r.kind, 'done', JSON.stringify(r));
  const v = r.asset.version, to = posterPaths({ id: JOB, userId: 'u1' });
  assertEquals([r.asset.kind, r.asset.title, v.storage_path, v.meta.pdf_path, v.meta.thumbnail_path, v.meta.width], ['image', 'Mama Nkechi Kitchen', to.png, to.pdf, to.small, 2480]);
  assertEquals(w.puts.sort(), [to.pdf, to.png, to.small].sort());
  assertStringIncludes(v.meta.words, 'Where: 14 Hospital Road, Jalingo');
  assertFalse(v.meta.words.includes('31 December'));
  assertStringIncludes(r.output.summary, 'Left out because you did not say it');
  assertStringIncludes(w.asked[0], 'Never invent');
  assertStringIncludes(w.programs[0], 'https://store.example/u1/images/');
  assertEquals(LIVE_ENGINES['poster.make'], posterMake);
});

Deno.test('what does not fit is laid out again, words are left out last, and it says so; it never saves a bad one', async () => {
  const bad = { faults: ['The title is too long for its place'] };
  const full = { ...SPEC, layout: 'full', art: 'orbit' };
  const one = await run(world([['submit_poster', full]], [bad, GOOD]).ctx, { brief: FLYER });
  assertEquals([one.r.kind, one.r.asset.version.meta.poster.spec.layout, one.r.asset.version.meta.poster.spec.facts.length], ['done', 'split', 3]);
  const two = await run(world([['submit_poster', full]], [bad, bad, GOOD]).ctx, { brief: FLYER });
  assertEquals(two.r.kind, 'done');
  assertStringIncludes(two.r.output.summary, 'no room: "Come hungry."');
  const never = await run(world([['submit_poster', full]], [bad, bad, bad, bad, bad]).ctx, { brief: FLYER });
  assertEquals(never.r.kind, 'fail');
  assertStringIncludes(never.r.message, 'more words than its size has room for');
  const broken = await run(world([['submit_poster', full]], [{ error: 'x' }, { error: 'x' }, { error: 'no browser' }]).ctx, { brief: FLYER });
  assertStringIncludes(broken.r.message, 'no browser');
  assertEquals(relaid({ ...spec({ layout: 'split' }), line: undefined, facts: [] }, ['The title is hard to read on the picture']), null);
});

const SAVED = '22222222-2222-4222-8222-222222222222';
const library = { [SAVED]: { meta: { poster: { spec: SPEC, seed: 'first', said: FLYER } } } };

Deno.test('a clear change needs no model; another one keeps everything else and the user\'s facts', async () => {
  const w = world([], [GOOD], library), { r } = await run(w.ctx, { target_asset_id: SAVED, change: 'make it square and gold' });
  const p = r.asset.version.meta.poster;
  assertEquals([w.asked.length, p.spec.format, p.spec.colours, p.spec.title, p.seed], [0, 'square', 'gold', 'Mama Nkechi Kitchen', 'first']);

  const w2 = world([['submit_poster', { ...SPEC, format: 'wide', facts: [SPEC.facts[0], { label: 'Open', value: '1 pm to 10 pm' }, SPEC.facts[2]] }]], [GOOD], library);
  const q = (await run(w2.ctx, { target_asset_id: SAVED, change: 'the time is 1 pm to 10 pm' })).r.asset.version.meta.poster;
  assertEquals([q.spec.format, q.spec.facts.map((f: any) => f.value)], ['a4', ['20% off this Saturday', '1 pm to 10 pm', '14 Hospital Road, Jalingo']]);
  assertStringIncludes(w2.asked[0], '14 Hospital Road');
  assertStringIncludes((await run(world([], [], {}).ctx, { target_asset_id: SAVED, change: 'make it square' })).r.message, 'could not be read');
});

Deno.test('several ideas differ in picture, brightness and layout; refused requests never start', async () => {
  const s = spec(), all = [0, 1, 2, 3].map((n) => variantOf(s, n));
  assertEquals(new Set(all.map((x) => `${x.art} ${x.colours}`)).size, 4);
  for (const x of all) assertEquals([x.title, x.facts], [s.title, s.facts]);
  assert(all.every((x) => coloursOf(x)));
  assertEquals((await run(world([], []).ctx, { brief: 'make a poster for a fake passport service' })).r.kind, 'fail');
  assertEquals((proposePoster('make a poster for a fake passport service') as any).reply !== undefined, true);
  for (const bad of [{ brief: 'x' }, { brief: FLYER, format: 'huge' }, { brief: FLYER, variant: 99 }, { target_asset_id: 'no', change: 'make it red' }, { target_asset_id: SAVED, change: '' }]) assert(posterMake.validate(bad as any), JSON.stringify(bad));
});

Deno.test('the plan: one job, or one for each idea; a change goes to the poster that is meant', () => {
  const plan = proposePoster('Generate 3 poster ideas for our school open day on 9 May, for WhatsApp status') as any;
  assertEquals(plan.jobs.map((j: any) => [j.engine, j.input.format, j.input.variant]), [['poster.make', 'story', undefined], ['poster.make', 'story', 1], ['poster.make', 'story', 2]]);
  const done = (n: number, more = {}) => ({ engine: 'poster.make', state: 'completed', plan_id: 'p', asset_id: `a${n}`, input: { variant: n }, ...more });
  const last = [done(2), done(1), done(0)];
  assertEquals((proposePosterChange('make the second one gold', last) as any).jobs[0].input, { target_asset_id: 'a1', change: 'make the second one gold' });
  assertEquals((proposePosterChange('make it gold', last) as any).jobs[0].input.target_asset_id, 'a0');
  assertStringIncludes((proposePosterChange('make it gold', [done(0, { state: 'running' })]) as any).reply, 'still being drawn');
  assertEquals(proposePosterChange('make it gold', [{ engine: 'image.generate', state: 'completed' }, ...last] as any), null);
  assertEquals(proposePosterChange('make it gold', undefined), null);
  for (const f of Object.values(FORMATS)) assert(Math.abs(f.width / f.height - f.mm[0] / f.mm[1]) < 0.002, f.label);
});

Deno.test({ name: 'in the chat: a flyer is made, changed as a new version, and the chat goes on; switched off, it is a picture as before', sanitizeResources: false, sanitizeOps: false, fn: async () => {
  const db = await testDb(), env: Record<string, string> = { ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/aro/openai/v1', ARO_MODEL_API_KEY: 'k' };
  const fetchImpl = (() => Promise.resolve(new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'A plain answer.' } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } }))) as typeof fetch;
  const history: { role: string; content: string }[] = [];
  const say = async (content: string, conversationId = 'c1') => {
    history.push({ role: 'user', content });
    const r = await chatRequest(new Request('http://x/ai-router', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify({ provider: 'aro', model: 'aro-1.5', orchestrate: true, conversationId, messages: history }) }), { verify: () => Promise.resolve({ uid: 'u1' }), db, env: (n: string) => env[n], fetchImpl } as any);
    const words = [...(await r.text()).matchAll(/"delta":"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`)).join('');
    history.push({ role: 'assistant', content: words });
    return words;
  };
  const w = world([['submit_poster', SPEC]], [GOOD, { ...GOOD, png: { bytes: 9, sha256: 'd'.repeat(64) } }]);
  const work = async () => { for (let i = 0; i < 6; i++) await runJob({ db, engines: LIVE_ENGINES, deadline: Date.now() + 120_000, context: (_: unknown, timeLeft: () => number) => ({ ...w.ctx, db, timeLeft }) } as any); };
  assertStringIncludes(await say(FLYER), "I'm designing it now");
  assertStringIncludes(await say('make it square'), 'still being drawn');
  await work();
  assertStringIncludes(await say('make it square and gold'), "I'm changing it now");
  await work();
  assertEquals(await db.sql<any>("select a.kind, a.current_version as v, v.meta->'poster'->'spec'->>'format' as format, v.meta->'poster'->'spec'->>'title' as title from aro_assets a join aro_asset_versions v on v.asset_id = a.id and v.version = a.current_version"), [{ kind: 'image', v: 2, format: 'square', title: 'Mama Nkechi Kitchen' }]);
  assertStringIncludes(await say('thanks, that is great'), 'A plain answer.');
  assertStringIncludes(await say('make it gold', 'c2'), 'A plain answer.');
  await db.sql("update aro_engines set status = 'off' where id = 'poster.make'");
  assertStringIncludes(await say(FLYER), 'A plain answer.');
} });

// ------------------------------------------------------------------ the user's own pictures

const PHOTO = 'u1/images/inputs/a.jpg', LOGO = 'u1/images/inputs/b.png';
const COUPLE = { kind: 'people', about: 'A smiling couple in white and gold under green trees.', middle: [0.4, 0.3], calm: true, words: '' };
const jobOf = (code: string) => { const m = code.match(/^JOB = _json\.loads\((".*")\)$/m)!; return JSON.parse(JSON.parse(m[1])); };

Deno.test('with a photo or a logo at hand more is a poster, and changing the photo itself is not', () => {
  for (const t of ['put this photo on a flyer for my shop, 20% off', 'make a wedding invitation with this photo of us, Saturday 5 June', 'use this logo and make a poster for my barbing saloon', 'turn this into a birthday card for Musa', FLYER]) assert(posterRequest(t, true), t);
  for (const t of ['make this photo look like a movie poster from the 1990s', 'turn this into a cartoon poster for my son', 'remove the background', 'make it brighter', 'what is this?']) assertFalse(posterRequest(t, true), t);
  assertFalse(posterRequest('make a flyer with a photo of my shop'), 'no photo at hand: the picture model');
  for (const t of ['use this photo', 'put my logo on it', 'add this picture', 'my logo', 'use this one instead', 'change the poster to blue and put this in the background', 'replace the photo with this one']) assert(posterChange(t, true), t);
  for (const t of ['make it black and white', 'remove the background', 'what is on this photo?', 'make her smile']) assertFalse(posterChange(t, true), t);
  for (const [t, change] of [['use this photo', {}], ['put my logo on it please', {}], ['use this photo and make it square', { format: 'square' }]] as const) assertEquals(readChange(t, true), { change, clear: true }, t);
  assertEquals(readChange('use this photo').clear, false);
  assertEquals(readChange('use this photo, the time is 7 pm', true).clear, false);
  assertEquals([readChange('remove the photo'), readChange('take off the logo')], [{ change: { photo: null }, clear: true }, { change: { logo: null }, clear: true }]);
});

Deno.test('the look at the pictures: only a clear yes is a yes, and what is kept is only what is needed', () => {
  assertEquals(parseLook(null, 1).allowed, false);
  assertEquals(parseLook({ allowed: true, category: 'sexual', pictures: [] }, 1).allowed, false);
  assertEquals(parseLook({ allowed: 'true', pictures: [] }, 1).allowed, false);
  const r = parseLook({ allowed: true, category: 'ok', pictures: [{ ...COUPLE, about: '<b>Two</b>\u0000', middle: [7, 'x'], words: 'secret' }] }, 2);
  assertEquals(r.pictures, [{ kind: 'people', about: 'b Two /b', middle: [0.5, 0.5], calm: false, words: '' }, { kind: 'thing', about: '', middle: [0.5, 0.5], calm: false, words: '' }]);
  assertEquals(keptPhoto({ path: 'u2/images/x.jpg' }, 'u1'), undefined);
  assertEquals(keptPhoto({ path: 'u1/../u2/x.jpg' }, 'u1'), undefined);
});

Deno.test('a photo and a logo: looked at once, placed as they are, never told to the model as facts, and kept for changes', async () => {
  const w = world([['submit_poster', { ...SPEC, layout: 'frame', photo: { path: 'u2/stolen.jpg' }, logo: { path: 'u2/stolen.png' } }]], [{ ...GOOD, photo: { faces: 2, dpi: 80 } }], {}, { allowed: true, category: 'ok', pictures: [COUPLE, { kind: 'logo', about: 'A red sign.' }] });
  const { r } = await run(w.ctx, { brief: FLYER, photo_paths: [PHOTO, LOGO] });
  assertEquals(r.kind, 'done', JSON.stringify(r));
  const p = r.asset.version.meta.poster.spec, job = jobOf(w.programs[0]);
  assertEquals([w.looked.length, w.looked[0].length], [1, 3]);
  assertEquals([p.photo.path, p.logo, p.layout], [PHOTO, { path: LOGO }, 'full'], 'no panel over people');
  assertEquals([job.photo, job.logo, job.ground], [`https://read.example/${PHOTO}`, `https://read.example/${LOGO}`, COLOURS.dawn.ground]);
  assertStringIncludes(job.html, 'src="photo.jpg"');
  assertStringIncludes(job.html, 'src="logo.png"');
  assertStringIncludes(w.asked[0], 'A smiling couple in white and gold');
  assertFalse(w.asked[0].includes(PHOTO), 'no path goes to the model');
  assertStringIncludes(r.output.summary, '80 dots an inch');

  const lib = { [SAVED]: { meta: { poster: { spec: p, seed: 'first', said: FLYER } } } };
  const square = (await run(world([], [GOOD], lib).ctx, { target_asset_id: SAVED, change: 'make it square' })).r.asset.version.meta.poster.spec;
  assertEquals([square.photo.path, square.logo.path, square.format], [PHOTO, LOGO, 'square']);
  const bare = (await run(world([], [GOOD], lib).ctx, { target_asset_id: SAVED, change: 'remove the photo' })).r.asset.version.meta.poster.spec;
  assertEquals([bare.photo, bare.logo.path], [undefined, LOGO]);
  const city = (await run(world([], [GOOD], lib).ctx, { target_asset_id: SAVED, change: 'change the picture to a city' })).r.asset.version.meta.poster.spec;
  assertEquals([city.photo, city.art], [undefined, 'city']);
  const e = world([['submit_poster', { ...SPEC, facts: [{ label: 'Open', value: '1 pm to 10 pm' }] }]], [GOOD], lib), edited = (await run(e.ctx, { target_asset_id: SAVED, change: 'only say: open 1 pm to 10 pm' })).r.asset.version.meta.poster.spec;
  assertEquals([edited.photo.path, e.asked[0].includes(PHOTO)], [PHOTO, false]);
  const other = world([], [GOOD], lib, { allowed: true, category: 'ok', pictures: [{ kind: 'place', about: 'A field.', middle: [0.5, 0.5], calm: true }] });
  assertEquals((await run(other.ctx, { target_asset_id: SAVED, change: 'use this photo', photo_paths: ['u1/images/inputs/c.jpg'] })).r.asset.version.meta.poster.spec.photo.path, 'u1/images/inputs/c.jpg');
  assertStringIncludes((await run(world([], [], library).ctx, { target_asset_id: SAVED, change: 'remove the photo' })).r.message, 'no photo');
});

Deno.test('a finished design that the user likes gives its look and words, not its picture; bad pictures never reach a poster', async () => {
  const w = world([['submit_poster', { ...SPEC, action: 'Call 0999 111 2222' }]], [GOOD], {}, { allowed: true, category: 'ok', pictures: [{ kind: 'design', about: 'Black with gold letters.', words: 'Grand Opening / Call 0999 111 2222' }] });
  const { r } = await run(w.ctx, { brief: 'make a poster like this one for Mama Nkechi Kitchen', photo_paths: [PHOTO] }), p = r.asset.version.meta.poster.spec;
  assertEquals([p.photo, p.action], [undefined, 'Call 0999 111 2222']);
  assertStringIncludes(w.asked[0], 'Black with gold letters');
  const no = await run(world([], [], {}, { allowed: false, category: 'harassment', pictures: [] }).ctx, { brief: 'make a poster for this thief in our street', photo_paths: [PHOTO] });
  assertEquals([no.r.kind, no.r.output.refused], ['fail', 'harassment']);
  assertStringIncludes((await run(world([], []).ctx, { brief: FLYER, photo_paths: ['u2/images/inputs/a.jpg'] })).r.message, 'not in your files');
  for (const bad of [{ brief: FLYER, photo_paths: [] }, { brief: FLYER, photo_paths: ['a', 'b', 'c', 'd'] }, { brief: FLYER, photo_paths: ['u1/../x'] }]) assert(posterMake.validate(bad as any), JSON.stringify(bad));
});

Deno.test({ name: 'in the chat: a photo with a flyer request goes on the flyer, "the picture you made" too, and a missing one is asked for', sanitizeResources: false, sanitizeOps: false, fn: async () => {
  const db = await testDb(), env: Record<string, string> = { ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/aro/openai/v1', ARO_MODEL_API_KEY: 'k' }, stored: [string, string][] = [];
  const storage = { upload: (_b: string, p: string, _d: Uint8Array, t: string) => (stored.push([p, t]), Promise.resolve()) };
  const fetchImpl = (() => Promise.resolve(new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'A plain answer.' } }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } }))) as typeof fetch;
  const say = async (content: unknown, conversationId: string) => {
    const r = await chatRequest(new Request('http://x/ai-router', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify({ provider: 'aro', model: 'aro-1.5', orchestrate: true, conversationId, messages: [{ role: 'user', content }] }) }), { verify: () => Promise.resolve({ uid: 'u1' }), getEnv: (k: string) => env[k], fetchImpl, db, storage } as any);
    return [...(await r.text()).matchAll(/"delta":"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`)).join('');
  };
  const image = { type: 'image', mimeType: 'image/png', data: btoa(String.fromCharCode(...PIXEL)) };
  const inputs = () => db.sql<any>("select input from aro_jobs where engine = 'poster.make' order by created_at desc limit 1").then((r) => r[0]?.input);
  assertStringIncludes(await say([{ type: 'text', text: 'put this photo on a flyer for Mama Nkechi Kitchen, open 12 noon to 10 pm' }, image], 'p1'), "I'm designing it now with your picture");
  assertEquals([stored.length, stored[0][1]], [1, 'image/png']);
  assert(/^u1\/images\/inputs\/[0-9a-f-]+\.png$/.test(stored[0][0]), stored[0][0]);
  assertEquals((await inputs()).photo_paths, [stored[0][0]]);
  assertStringIncludes(await say('make a flyer for my shop with the picture you made, open 12 noon', 'p2'), "don't have that picture");
  assertStringIncludes(await say('make a flyer for my photo studio, open 12 noon to 10 pm', 'p3'), "I'm designing it now");
  assertEquals((await inputs()).photo_paths, undefined);
} });
