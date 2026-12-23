// How a film looks (_shared/explain/look.ts): what people ask for in their own words, colours that stay readable, a finished film
// changed as a whole, and the chat after a film.
import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as chatRequest } from '../ai-router/handler.ts';
import { LIVE_ENGINES } from '../aro-jobs/engines.ts';
import { explainFilm } from '../aro-jobs/explain_engine.ts';
import { runJob } from '../aro-jobs/runner.ts';
import { filmChange, filmRequest } from '../_shared/explain/ask.ts';
import { filmOfBoard } from '../_shared/explain/from_board.ts';
import { LESSONS, lessonFor } from '../_shared/explain/library.ts';
import { cleanLook, contrast, FINISHES, type FilmLook, inkOn, paint, readColour, readLook, shapeOf, subjectOf, withLook } from '../_shared/explain/look.ts';
import { filmPage, filmVideo } from '../_shared/explain/page.ts';
import { compile, type FilmSpec, problems, sceneMarks } from '../_shared/explain/scene.ts';
import { proposeFilmChange, proposePlan } from '../_shared/orchestrator.ts';
import { runEngine, world } from './electronics_world.ts';
import { testDb } from './pg.ts';

const cpu = LESSONS.find((l) => l.id === 'cpu8')!.film, ID = '11111111-1111-4111-8111-111111111111';
const board = () => { const { design, result } = JSON.parse(Deno.readTextFileSync(new URL('./fixtures/board.json', import.meta.url))); return filmOfBoard(design, result)!; };
const noTools = () => { throw new Error('no tool runs here'); };

Deno.test('a look in ordinary words is understood without a model', () => {
  const same = (text: string, want: FilmLook, parts = cpu.parts) => { const r = readLook(text, parts); assertEquals([r.look, r.clear], [want, true], `${text}: ${JSON.stringify(r)}`); };
  same('make the background white', { background: '#FFFFFF' });
  same('I want a blue board and a white background please', { background: '#FFFFFF', board: '#1F66D0' });
  same('Change the background to dark blue and make it slower', { background: readColour('dark blue')!, pace: 'slow' });
  same('black chips with pins on a red circuit board', { parts: '#0A0A0C', board: '#D3302F', finish: 'real' });
  same('background color should be #ff8800', { background: '#FF8800' });
  same('make the ALU red and the wires yellow', { colors: { alu: '#D3302F' }, wires: '#F2C51B' });
  same('make it look like a real board', { finish: 'real' });
  same('blueprint style', { background: '#0F3B7A', pattern: 'grid', finish: 'lines', board: '#0F3B7A', wires: '#BFD9FF', fresh: true });
  same('neon with a green board', { background: '#07060F', pattern: 'grid', finish: 'neon', board: '#1E8E4A', fresh: true });
  same('a gradient from purple to orange', { background: '#7A3FC0', background2: '#EB7A1C', pattern: 'gradient' });
  same('the text is too small and the video is too fast', { text: 'large', pace: 'slow' });
  same('make it pink', { board: '#EC6FA6' });
  same('space background, view from above', { background: '#070A18', pattern: 'stars', view: 'flat' });
  same('the motor should be a gear', { shapes: { m: 'gear' } }, [{ id: 'm', label: 'Motor' }]);
  // What isn't about the look is left over, so that nothing is quietly dropped.
  for (const t of ['white background and add a battery', 'say it in Hausa', 'explain step 2 better', 'make it about a 16-bit processor']) assertFalse(readLook(t, cpu.parts).clear, t);
  // The subject stays the subject.
  for (const t of ['Show me how a blue LED works', 'Show me how a black box recorder works', 'show me how copper is made', 'Show me how an 8-bit processor works.', 'Show me how chips on a board get hot']) assertEquals(readLook(t).look, {}, t);
  assertEquals(lessonFor(subjectOf('Show me how RAM works, with a blue circuit board'))?.id, 'memory');
});

Deno.test('words stay readable on every colour, and nothing but a colour gets through', () => {
  const some = ['#FFFFFF', '#000000', '#808080', '#777777', '#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#FF00FF', '#00FFFF', '#7A3FC0', '#EB7A1C', '#0F3B7A', '#EADFC8'];
  for (const background of some) for (const other of some) for (const finish of FINISHES) {
    const { paint: p } = paint({ background, background2: other, board: other, finish }, 'dark'), at = `${background} ${other} ${finish}`;
    for (const back of [p!.bg, p!.bg2]) { assert(contrast(p!.ink, back) >= 4.5, `${at}: words ${contrast(p!.ink, back)}`); assert(contrast(p!.soft, back) >= 4.4, `${at}: small words`); assert(contrast(p!.on, back) >= 2.1, `${at}: progress`); }
    assert(contrast(p!.line, p!.plate) >= 1.9, `${at}: wires ${contrast(p!.line, p!.plate)}`);
    assert(contrast(inkOn(other), other) >= 4.5, at);
  }
  assertEquals(paint(undefined, 'dark'), { theme: 'dark' });
  const bad = cleanLook({ background: 'red;}</style><script>alert(1)</script>', board: '#12', finish: 'x', pattern: 7, colors: { a: 'javascript:1', b: 'blue' }, shapes: [{ part: 'a', shape: 'bomb' }, { part: 'b', shape: 'gear' }], evil: 1, tint: 99 });
  assertEquals(bad, { colors: { b: '#1F66D0' }, shapes: { b: 'gear' } });
  assertEquals([cleanLook({}), cleanLook('x'), cleanLook({ evil: 1 })], [undefined, undefined, undefined]);
  const page = filmPage(compile({ ...cpu, look: { background: '"></style><script>' } as any }));
  assertFalse(page.includes('"></style><script>'));
});

Deno.test('a change goes on top of the look there is', () => {
  // A whole style replaces the colours, but not the speed; and there is a way back.
  const blue = withLook({ pace: 'slow', wires: '#FF0000' }, readLook('blueprint style').look), paper = withLook(blue, readLook('white paper').look);
  assertEquals([blue.wires, blue.pace, paper], ['#BFD9FF', 'slow', { background: '#FAF9F5', pattern: 'dots', finish: 'blocks', pace: 'slow' }]);
  assertEquals(withLook(paper, readLook('back to the original look').look), { finish: 'blocks', pace: 'slow' });
  assertEquals(withLook({ background: '#0F3B7A', background2: '#000000', pattern: 'gradient', board: '#111111', pace: 'slow' }, { background: '#FFFFFF' }), { background: '#FFFFFF', board: '#111111', pace: 'slow' });
  assertEquals(withLook({ colors: { a: '#111111' }, shapes: { a: 'gear' } }, { colors: { b: '#222222' } }), { colors: { a: '#111111', b: '#222222' }, shapes: { a: 'gear' } });
  assertEquals(withLook({ colors: { a: '#111111' } }, { parts: '#333333' }), { parts: '#333333' });
});

Deno.test('the look reaches the picture: colours, shapes, speed, and other scene marks', async () => {
  const plain = compile(cpu), seen = compile({ ...cpu, look: { background: '#FFFFFF', finish: 'real', pace: 'slow', view: 'flat', text: 'large', colors: { alu: '#D3302F' } } });
  assertEquals([plain.paint, plain.style, seen.theme, seen.paint!.bg, seen.style], [undefined, undefined, 'light', '#FFFFFF', { pattern: 'plain', finish: 'real', big: true }]);
  assertEquals([seen.parts.find((p) => p.id === 'alu')!.color, seen.parts.find((p) => p.id === 'alu')!.shape], ['#D3302F', 'chip']);
  assert(seen.scenes.every((s, i) => s.view === 'plan' && s.seconds > plain.scenes[i].seconds * 1.3));
  assertStringIncludes(filmPage(seen), 'body.light{--bg:#FFFFFF');
  assertStringIncludes(filmVideo(seen, { width: 640, height: 360 }), 'background:#FFFFFF');
  const [a, b] = [await sceneMarks(plain), await sceneMarks(compile({ ...cpu, look: { board: '#1F66D0' } }))];
  assert(a.every((x, i) => x !== b[i]), 'every scene is rendered again in another colour');
  const shapes: [string, string][] = [['Gearbox', 'gear'], ['Water pump', 'round'], ['Solar panel', 'panel'], ['LED', 'diode'], ['Output capacitor', 'round'], ['USB socket', 'connector'], ['Shunt resistor', 'passive'], ['Coil', 'coil']];
  for (const [label, want] of shapes) assertEquals(shapeOf({ label }), want, label);
  assertEquals([shapeOf({ label: 'Control unit', kind: 'control' }), shapeOf({ label: 'Chassis' })], ['chip', 'block']);
  const real = board();
  assertEquals([problems(real, true), compile(real).parts.slice(1).map((p) => p.shape)], [[], ['connector', 'chip', 'coil', 'connector', 'diode']]);
});

/** A Library of one film. */
const shelf = (ctx: any, film: FilmSpec, meta: Record<string, unknown> = { film_made: 'written' }, source = 'job') => { ctx.db = { rpc: (fn: string, a: any) => Promise.resolve(fn === 'aro_asset_get' && a.p_id === ID ? { title: film.title, text: 'x', source, meta: { film, ...meta } } : null) }; };
const change = async (film: FilmSpec, words: string, turns: any[] = [], input: Record<string, unknown> = { target_asset_id: ID }, meta?: Record<string, unknown>, source?: string) => {
  const w = world(turns, noTools); shelf(w.ctx, film, meta, source);
  assertEquals(explainFilm.validate({ ...input, change: words }), null);
  const { end } = await runEngine(explainFilm, w.ctx, { ...input, change: words });
  return { end, asked: w.asked, film: end.asset?.version.meta.film as FilmSpec };
};

Deno.test('a new film: the look that was asked for, and otherwise not always the same one', async () => {
  const none = world([], noTools), made = async (brief: string) => (await runEngine(explainFilm, none.ctx, { brief })).end.asset.version.meta.film as FilmSpec;
  const blue = await made('Show me how an 8-bit processor works with a blue board, a white background and black chips with pins');
  assertEquals([blue.title, blue.look], [cpu.title, { board: '#1F66D0', background: '#FFFFFF', parts: '#0A0A0C', finish: 'real' }]);
  assertEquals((await made('Show me how an 8-bit processor works, make the ALU red')).look, { colors: { alu: '#D3302F' } });
  assertEquals(none.asked.length, 0);
});

Deno.test('a finished film is changed as a whole: its look at once, its content by the model, its results never', async () => {
  const look = await change(cpu, 'make the background white and the board blue');
  assertEquals([look.end.kind, look.asked.length, look.film.look, look.film.scenes], ['done', 0, { background: '#FFFFFF', board: '#1F66D0' }, cpu.scenes]);
  const twice = await change(look.film, 'now slower');
  assertEquals(twice.film.look, { background: '#FFFFFF', board: '#1F66D0', pace: 'slow' });

  const PUMP = { title: 'How a pump works', parts: [{ id: 'm', label: 'Motor', kind: 'power', shape: 'round' }, { id: 'p', label: 'Pump', kind: 'plain' }, { id: 't', label: 'Tank', kind: 'plain' }], links: [{ id: 'a', from: 'm', to: 'p' }, { id: 'b', from: 'p', to: 't' }],
    scenes: [{ title: 'Turn', say: 'The motor turns the pump.', show: ['m', 'p'] }, { title: 'Push', say: 'The pump pushes the water up.', show: ['t'], moves: [{ step: 1, link: 'b', value: 'water' }] }, { title: 'All of it', say: 'The tank fills from below.', whole: true }] };
  const other = await change(cpu, 'make it about a water pump, on a green background', [['submit_explanation', PUMP]]);
  assertEquals([other.film.title, other.film.look, other.film.parts[0].shape, other.asked.length], ['How a pump works', { background: '#1E8E4A' }, 'round', 1]);
  assertStringIncludes(other.asked[0].user, 'about a water pump');
  // What could not be drawn is corrected, and after that at least the look is done.
  const never = ['submit_explanation', { ...PUMP, parts: [] }];
  const partly = await change(cpu, 'add a dragon on a green background', [never, never, never]);
  assertEquals([partly.end.kind, partly.film.look, partly.film.scenes.length, partly.asked.length], ['done', { background: '#1E8E4A' }, cpu.scenes.length, 3]);
  assertEquals((await change(cpu, 'add a dragon', [never, never, never])).end.kind, 'fail');

  // A tested design: its words and numbers stay, whatever is asked.
  const b = board(), seen = await change(b, 'black board, white wires', [], { from_assets: [ID] }, {});
  assertEquals([seen.film.look, seen.film.scenes, seen.asked.length], [{ finish: 'real', board: '#0A0A0C', wires: '#FFFFFF' }, b.scenes, 0]);
  assertStringIncludes(seen.end.output.summary, 'not built or measured');
  const lie = await change(b, 'say that it stays at 20 degrees', [['submit_look', {}]], { from_assets: [ID] }, {});
  assertEquals(lie.end.kind, 'fail');
  assertStringIncludes(lie.end.message, 'stays as the tools found it');
  const own = await change(b, 'fais le fond bleu nuit', [['submit_look', { background: '#101A3C', scenes: [{ title: 'x' }] }]], { from_assets: [ID] }, {});
  assertEquals([own.film.look, own.film.scenes], [{ finish: 'real', background: '#101A3C' }, b.scenes]);
  // Not written over the design's own report; and saved by hand, it is no result.
  assertStringIncludes((await change(b, 'black board', [], { target_asset_id: ID }, {})).end.message, 'as a copy');
  assert((await change(b, 'black board', [], { from_assets: [ID] }, {}, 'chat')).film.scenes.every((s) => s.basis === 'concept'));
  assertEquals([explainFilm.validate({ change: 'blue' }), explainFilm.validate({ target_asset_id: ID, change: 'x' })].map((x) => typeof x), ['string', 'string']);
});

Deno.test('any kind of engineering can be shown, and other requests still go their own way', () => {
  for (const t of ['Show me how a gearbox works', 'show me how a jet engine works', 'Show me how steel is made', 'show me how a suspension bridge is built', 'Show how water is cleaned in a treatment plant', 'Make a video about how a wind turbine works', 'animate how a refrigerator works',
    'show me how a 3D printer works with a white background', 'Show me how a blockchain works', 'Create an animation of how an elevator works', 'show me how data is sent over fibre']) assert(filmRequest(t), t);
  for (const t of ['Show me how to use Excel', 'show me how this app works', 'Show me how async works in Python', 'show me how income tax works', 'How does a gearbox work?', 'show me how to cook rice', 'Show me my projects', 'show me how the human heart works', 'show me how to tie a tie']) assertFalse(filmRequest(t), t);
  assertEquals(proposePlan('Show me how a gearbox works', { films: true })!.jobs[0].engine, 'explain.film');
});

Deno.test('after a film, the chat changes it; other messages are answered', () => {
  for (const t of ['make the background white', 'now a blue board', 'Can you change the colour of the chips to red?', 'make the video slower', 'I want a different background', 'use bigger text', 'the second step should show the diode', 'translate the video to Hausa', 'blueprint style please', 'make it look real']) assert(filmChange(t), t);
  for (const t of ['thanks', 'What is a register?', 'how fast is it?', 'make me a sandwich recipe', 'Write an email to my boss', 'Show me how a gearbox works', 'why is the board green?', 'Can you explain that again in words I can copy?']) assertFalse(filmChange(t), t);
  const last = { engine: 'explain.film', state: 'completed', asset_id: ID, input: {} };
  assertEquals(proposeFilmChange('make the background white', last)!.jobs, [{ engine: 'explain.film', title: 'Change the film', input: { target_asset_id: ID, change: 'make the background white' } }]);
  const both = proposeFilmChange('slower', { engine: 'explain.video', state: 'completed', asset_id: 'v', input: { from_assets: [ID], aspect: '9:16' } })!;
  assertEquals([both.jobs.map((j) => j.engine), both.jobs[1].input, both.jobs[1].depends_on], [['explain.film', 'explain.video'], { from_assets: [ID], aspect: '9:16' }, [0]]);
  assertEquals([proposeFilmChange('slower', undefined), proposeFilmChange('slower', { ...last, state: 'failed' }), proposeFilmChange('slower', { ...last, engine: 'image.generate' })], [null, null, null]);
});

Deno.test({ name: 'in the chat: a film, then "make the background white" gives the same film as a new version', sanitizeResources: false, sanitizeOps: false, fn: async () => {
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
  const work = async () => { for (let i = 0; i < 3; i++) await runJob({ db, engines: LIVE_ENGINES, deadline: Date.now() + 120_000, context: (_: unknown, timeLeft: () => number) => ({ ...world([], noTools).ctx, db, timeLeft }) } as any); };
  assertStringIncludes(await say('Show me how an 8-bit processor works with a red board'), 'I have this one ready');
  await work();
  assertStringIncludes(await say('make the background white and make it look real'), "I'm changing it now");
  await work();
  const rows = await db.sql<any>("select a.current_version, v.meta->'film'->'look' as look from aro_assets a join aro_asset_versions v on v.asset_id = a.id and v.version = a.current_version");
  assertEquals(rows, [{ current_version: 2, look: { board: '#D3302F', background: '#FFFFFF', finish: 'real' } }]);
  // Anything else is answered, and another conversation has no film to change.
  assertStringIncludes(await say('thanks, that is great'), 'A plain answer.');
  assertStringIncludes(await say('make the background white', 'c2'), 'A plain answer.');
} });
