// Ads for the user's own business from a short, messy request: spotting the request, the facts it must show exactly,
// keeping invented contacts and figures off the screen, the fallback built from the user's own words, the plan, and
// the engine end to end (vertical, 15 seconds, the director told how an ad is built).

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { adDirection, adFacts, adFallback, adSubject, guardAd, isAdRequest } from '../_shared/video/ad.ts';
import { fixStoryboard } from '../_shared/video/storyboard.ts';
import { aspectFromBrief, videoMotion, videoOptions } from '../aro-jobs/video_engine.ts';
import { proposePlan } from '../_shared/orchestrator.ts';
import { runJob, type RunnerDeps } from '../aro-jobs/runner.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { testDb } from './pg.ts';

const SHOP = 'pls i need advert for my shop, we sell shoes and bags cheap price, Kano, call 08031234567 make it fine';
const KITCHEN = 'I want an ad for my business. Mama Ngozi Kitchen, jollof rice 2500 naira, delivery in Lekki, whatsapp 0812 345 6789';
const PHARMACY = 'Ina son talla, I need advert for my pharmacy called HealWell in Kaduna, 0703-555-1234, open since 2010, ₦1,500 delivery';

Deno.test('ads: a request for an ad video is spotted however it is written; questions and written ads are not', () => {
  for (const t of [SHOP, KITCHEN, PHARMACY, 'ad for my car wash', 'Make a promo video for my bakery',
    'can you do advertisement for my company GreenFix, we repair phones fast', 'help me create commercial for my salon',
    'we are hiring drivers, make a short ad video, apply at jobs@swiftmove.ng', 'write a 15 second ad video script for my shop'.replace('write ', 'make ')]) {
    assert(isAdRequest(t), t);
  }
  for (const t of ['how do I run facebook ads?', 'Write an ad for my shop', 'make a poster ad for my bakery',
    'draft ad copy for my salon', 'what is a good ad budget?', 'I added a new page to my site', 'the shop is doing badly']) {
    assertFalse(isAdRequest(t), t);
  }
});

Deno.test('ads: contacts, prices and offers are read exactly as written; a year or a price is not a phone number', () => {
  assertEquals(adFacts(SHOP), { contacts: ['Call 08031234567'], offers: [], hiring: false });
  assertEquals(adFacts(KITCHEN), { contacts: ['WhatsApp 0812 345 6789'], offers: ['2500 naira'], name: 'Mama Ngozi Kitchen', place: 'Lekki', hiring: false });
  assertEquals(adFacts(PHARMACY), { contacts: ['Call 0703-555-1234'], offers: ['₦1,500'], name: 'HealWell', place: 'Kaduna', hiring: false });
  const salon = adFacts('help me create commercial for my salon, 20% off this weekend, IG @glowbyamina, www.glow.ng, buy 2 get 1 free');
  assertEquals(salon.contacts, ['www.glow.ng', 'Instagram @glowbyamina']);
  assertEquals(salon.offers, ['20% off', 'buy 2 get 1 free']);
  const jobs = adFacts('we are hiring drivers, make a short ad video, apply at jobs@swiftmove.ng');
  assertEquals([jobs.contacts, jobs.hiring], [['jobs@swiftmove.ng'], true]);
  assertEquals(adFacts('ad for my shop, open since 2015, 1 year warranty, price 45000').contacts, []);
  assertEquals(adFacts('ad for my shop, open since 2015, 1 year warranty').offers, ['1 year warranty']);
});

Deno.test('ads: the plan title names the business, keeping the user\'s capitals', () => {
  assertEquals(adSubject(KITCHEN), 'Mama Ngozi Kitchen');
  assertEquals(adSubject(SHOP), 'your shop');
  assertEquals(adSubject('make an advert for my Toyota dealership'), 'your Toyota dealership');
  assertEquals(adSubject('ad for MY SHOP'), 'your shop');
  assertEquals(adSubject('make an ad video, we are hiring cooks'), 'hiring');
});

Deno.test('ads: the director is told how an ad is built and which facts it may use, and never to invent one', () => {
  const d = adDirection(adFacts(KITCHEN));
  assertStringIncludes(d, 'messy');
  assertStringIncludes(d, 'Business name: Mama Ngozi Kitchen');
  assertStringIncludes(d, 'exactly as written: 2500 naira');
  assertStringIncludes(d, 'WhatsApp 0812 345 6789');
  assertStringIncludes(adDirection(adFacts('ad for my car wash')), 'do not make one up');
  assertStringIncludes(adDirection(adFacts('we are hiring drivers, make an ad video')), 'job advert');
});

Deno.test('ads: invented contacts and figures never reach the screen; the real contact ends the ad', () => {
  const f = adFacts(KITCHEN);
  const { storyboard: draft } = fixStoryboard({
    title: 'Mama Ngozi Kitchen', aspect: '9:16',
    beats: [
      { kind: 'title', text: 'Hungry?', seconds: 2 },
      { kind: 'number', text: '5000+', sub: 'happy customers', seconds: 2 },
      { kind: 'statement', text: 'Jollof rice, delivered in Lekki', sub: 'Order on mamangozi.com', seconds: 2 },
      { kind: 'number', text: '2500 naira', sub: 'Jollof rice', seconds: 2 },
      { kind: 'end', text: 'Order today', sub: 'Call 0901 000 0000', seconds: 2 },
    ],
  }, { seconds: 15 });
  const { storyboard, notes } = guardAd(draft, f, KITCHEN);
  const shown = JSON.stringify(storyboard.beats);
  assertFalse(shown.includes('5000'), 'a customer count the user did not give');
  assertFalse(shown.includes('mamangozi.com'), 'a website the user did not give');
  assertFalse(shown.includes('0901'), 'a phone number the user did not give');
  assertStringIncludes(shown, '2500 naira');
  assertEquals(storyboard.beats.at(-1)!.sub, 'WhatsApp 0812 345 6789');
  assertEquals(notes.length, 3);
  // A clean ad is left as it is.
  const clean = guardAd({ ...draft, beats: [draft.beats[0], { ...draft.beats[4], sub: 'WhatsApp 0812 345 6789' }] }, f, KITCHEN);
  assertEquals(clean.notes, []);
});

Deno.test('ads: without the director, the ad is built from the user\'s own words, without the asking', () => {
  const beats = (t: string) => adFallback(t, adFacts(t), { seconds: 15, aspect: '9:16' }).storyboard.beats.map((b) => [b.kind, b.text, b.sub ?? null]);
  assertEquals(beats(SHOP), [['title', 'We sell shoes and bags cheap price', null], ['statement', 'In Kano', null], ['end', 'Call now', 'Call 08031234567']]);
  assertEquals(beats(KITCHEN), [
    ['title', 'Mama Ngozi Kitchen', 'Lekki'], ['statement', 'Delivery in Lekki', null], ['number', '2500 naira', 'Jollof rice'],
    ['end', 'Call now', 'WhatsApp 0812 345 6789'],
  ]);
  const hiring = beats('we are hiring drivers, make a short ad video, apply at jobs@swiftmove.ng');
  assertEquals(hiring, [['title', 'We are hiring drivers', null], ['end', 'Apply today', 'jobs@swiftmove.ng']]);
});

Deno.test('ads: the plan starts at once, vertical and 15 seconds unless the request says otherwise', () => {
  const plan = proposePlan(KITCHEN)!;
  assertEquals(plan.title, 'Ad: Mama Ngozi Kitchen');
  assert(plan.autoStart);
  assertEquals(plan.jobs, [{ engine: 'video.motion', title: 'Direct and render the ad', input: { brief: KITCHEN, ad: true } }]);
  assertStringIncludes(plan.summary, '15-second 9:16 ad');
  assertStringIncludes(plan.notes.join('\n'), 'exactly as you wrote it: WhatsApp 0812 345 6789');
  assertStringIncludes(plan.notes.join('\n'), 'Vertical (9:16)');
  assertStringIncludes(proposePlan('ad for my car wash')!.notes.join('\n'), 'It never makes one up');
  const wide = proposePlan('make a 30 second wide ad for my hotel in Abuja')!;
  assertStringIncludes(wide.summary, '30-second 16:9 ad');
  assertFalse(wide.notes.join('\n').includes('Vertical'));
  assertEquals(proposePlan('Job ad: we are hiring drivers, make a short ad video, apply at jobs@swiftmove.ng')!.title, 'Job ad: hiring');
  assertEquals(proposePlan('how do I run facebook ads for my shop?'), null);

  assertEquals(aspectFromBrief('a widescreen ad'), '16:9');
  assertEquals(videoOptions({ brief: SHOP }), { brief: SHOP, aspect: '9:16', seconds: 15, ad: true });
  assertEquals(videoOptions({ brief: 'a video about rice' }).ad, false);
  assertEquals(videoOptions({ brief: 'a video about rice', ad: true }).seconds, 15);
  assertEquals(videoOptions({ brief: SHOP, ad: false }).aspect, undefined);
  assertEquals(videoMotion.validate({ brief: SHOP, ad: 'yes' }), 'ad must be true or false.');
});

// ----------------------------------------------------------- the engine, end to end

const ARO: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://aro.example/v1', apiKey: 'k', model: 'aro-1.5', servedBy: 'aro' };
const DIRECTED = {
  title: 'Mama Ngozi Kitchen', look: 'sunrise', aspect: '9:16',
  beats: [
    { kind: 'title', text: 'Hungry in Lekki?', seconds: 2.5 },
    { kind: 'statement', text: 'Hot jollof rice, delivered', seconds: 3 },
    { kind: 'number', text: '2500 naira', sub: 'a plate', seconds: 3 },
    { kind: 'number', text: '4.9', sub: 'stars from 800 reviews', seconds: 3 },
    { kind: 'end', text: 'Order today', sub: 'Call 0800 999 9999', seconds: 3 },
  ],
};

Deno.test({ name: 'ads: video.motion directs an ad as an ad and renders it vertical', sanitizeResources: false, sanitizeOps: false, fn: async () => {
  const db = await testDb();
  const log: string[] = [];
  const prompts: string[] = [];
  let html = '';
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://aro.example')) {
      prompts.push(JSON.parse(String(init?.body)).messages.map((m: { content: string }) => m.content).join('\n'));
      return Response.json({ choices: [{ message: { role: 'assistant', content: JSON.stringify(DIRECTED) } }], usage: { prompt_tokens: 50, completion_tokens: 80 } });
    }
    if (url.endsWith('/run')) {
      html = JSON.parse(String(init?.body)).input.html;
      return Response.json({ id: 'render-job-1' });
    }
    return Response.json({ status: 'COMPLETED', output: { exit_code: 0, timed_out: false, output: 'ok', duration_ms: 1,
      video: { seconds: 14.5, width: 1080, height: 1920, bytes: 900_000, fps: 30, poster: true } } });
  }) as typeof fetch;
  const storage: StorageApi = {
    signedUploadUrl: (_b, path) => Promise.resolve(`https://store.example/upload/${path}?token=t`),
    signedDownloadUrl: () => Promise.resolve('https://store.example/dl'),
    remove: () => Promise.resolve(), upload: () => Promise.resolve(),
    download: () => Promise.resolve({ body: new Uint8Array(), contentType: 'application/octet-stream' }),
    list: () => Promise.resolve([]),
  };
  let t = 1_000_000;
  const deps: RunnerDeps = {
    db, engines: { 'video.motion': videoMotion }, deadline: t + 600_000, now: () => (t += 1_000),
    context: (_job, timeLeft) => ({
      endpoints: [ARO], web: { env: () => undefined }, fetchImpl, timeLeft, storage,
      sandbox: { env: (n: string) => ({ SANDBOX_URL: 'https://sandbox.example/v2/sb1', SANDBOX_API_KEY: 'k' } as Record<string, string>)[n],
        fetchImpl, now: () => (t += 1_000), sleep: () => Promise.resolve() },
    }),
  };
  const plan = proposePlan(KITCHEN)!;
  const job = (await db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: plan.title, jobs: plan.jobs }, p_approve: true })).plan.jobs[0];
  assertEquals(await runJob(deps), 'completed', log.join('\n'));
  assertStringIncludes(prompts[0], 'This is an ad for the user\'s own business');
  assertStringIncludes(prompts[0], 'WhatsApp 0812 345 6789');
  assertStringIncludes(html, 'data-width="1080" data-height="1920"');
  assertStringIncludes(html, 'WhatsApp 0812 345 6789');
  assertFalse(html.includes('0800 999 9999'), 'the invented phone number is not shown');
  assertFalse(html.includes('800 reviews'), 'the invented rating is not shown');
  const done = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  assertEquals(done.state, 'completed');
  const [row] = await db.sql<any>(`select meta from aro_asset_versions where asset_id = '${done.asset_id}'`);
  assertEquals(row.meta.aspect, '9:16');
  assertStringIncludes(row.meta.notes.join('\n'), 'Put your contact on the last scene: WhatsApp 0812 345 6789.');
  assertStringIncludes(row.meta.notes.join('\n'), 'Left out a figure that was not in your request.');
} });
