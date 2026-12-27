// Design visualization (docs/DESIGN_VISUALIZATION.md): the checks of an explanation, its layout, the checked lessons, and films
// that are made from the recorded results of the real chip tools.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { corrected, failed } from '../_shared/electronics/corrections.ts';
import { type EdaResult, type LogicDesign, readBlock, readPlan } from '../_shared/electronics/design.ts';
import { filmOfBoard } from '../_shared/explain/from_board.ts';
import { filmOfDesign } from '../_shared/explain/from_design.ts';
import { lessonFor, LESSONS } from '../_shared/explain/library.ts';
import { filmPage, filmVideo } from '../_shared/explain/page.ts';
import { PLAYER } from '../_shared/explain/player_text.ts';
import { compile, type Film, type FilmSpec, LENGTH, problems, sceneMarks } from '../_shared/explain/scene.ts';
import { CHIP_BRIEF, CHIP_TURNS, type Kept, PLAN } from './electronics_world.ts';

const RECORDED = JSON.parse(Deno.readTextFileSync(new URL('./fixtures/electronics.json', import.meta.url))) as { chip: Kept[]; filter: Kept[] };
const result = (k: Kept) => JSON.parse(k['aro-result.json']) as EdaResult;
const cpu = LESSONS.find((l) => l.id === 'cpu8')!.film;

/** Every wire starts and ends on its own part's side, runs straight, and goes through no other part. */
function tidy(f: Film) {
  const parts = f.parts.filter((p) => !p.plate);
  for (const [i, a] of parts.entries()) for (const b of parts.slice(i + 1)) assert(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.d <= b.y || b.y + b.d <= a.y, `${a.id} and ${b.id} overlap`);
  for (const l of f.links) {
    const on = (id: string, [x, y]: [number, number]) => { const p = parts.find((q) => q.id === id)!; const e = 0.01; return x >= p.x - e && x <= p.x + p.w + e && y >= p.y - e && y <= p.y + p.d + e && (Math.abs(x - p.x) < e || Math.abs(x - p.x - p.w) < e || Math.abs(y - p.y) < e || Math.abs(y - p.y - p.d) < e); };
    assert(on(l.from, l.path[0]) && on(l.to, l.path.at(-1)!), `${l.id} doesn't touch its parts`);
    for (let i = 1; i < l.path.length; i++) {
      const [a, b] = [l.path[i - 1], l.path[i]];
      assert(a[0] === b[0] || a[1] === b[1], `${l.id} runs askew`);
      for (const p of parts) assert(!(Math.max(a[0], b[0]) > p.x + 0.01 && Math.min(a[0], b[0]) < p.x + p.w - 0.01 && Math.max(a[1], b[1]) > p.y + 0.01 && Math.min(a[1], b[1]) < p.y + p.d - 0.01), `${l.id} runs through ${p.id}`);
    }
  }
}

Deno.test('the player in the functions is the checked-in one', () => {
  const own = (f: string) => Deno.readTextFileSync(new URL(`../_shared/explain/${f}`, import.meta.url));
  assertEquals(PLAYER, `${own('stage.js')}\n${own('player.js')}`, 'run scripts/build_explain_player.ts');
  // Both parts must be readable together, and the player must still work where the stage can't.
  new Function(PLAYER);
  assert(PLAYER.includes('function aroStage(') && PLAYER.includes("typeof aroStage === 'function'") && PLAYER.includes("film.stage !== 'flat'"));
});

Deno.test('every checked lesson can be drawn, in about fifteen seconds, and claims to be no more than a concept', () => {
  for (const l of LESSONS) {
    assertEquals(problems(l.film), [], l.id);
    const f = compile(l.film), seconds = f.scenes.reduce((n, s) => n + s.seconds, 0);
    tidy(f);
    assertEquals([f.links.length, new Set(f.scenes.map((s) => s.basis))], [l.film.links.length, new Set(['concept'])], l.id);
    assert(seconds >= LENGTH.least - 0.5 && seconds <= LENGTH.most + 0.5, `${l.id}: ${seconds} s`);
  }
  const said = (id: string, ...words: string[]) => { const all = JSON.stringify(LESSONS.find((l) => l.id === id)!.film.scenes); for (const w of words) assertStringIncludes(all, w, id); };
  said('gates', `binary ${(1 + 1).toString(2)}`);
  said('alu', `12 - 5 = ${12 - 5}`, `AND = ${12 & 5}`, `5 << 1 = ${5 << 1}`);
  const at = parseInt('2C', 16);
  said('memory', `row ${at >> 4}`, `byte ${at & 15}`, `byte ${at}`, `number ${at} of all ${2 ** 8}`);
  said('supply', `0 to ${(9 * Math.SQRT2 - 2 * 0.7).toFixed(1)} V`);
  said('buck', `${Math.round(5 / 12 * 100)}% on`);
  const step = Math.floor(25 * 0.01 / 3.3 * 1024), degrees = (step * 3.3 / 1024 / 0.01).toFixed(1);
  said('sensor', `step ${step}`, `"${degrees}"`, `about ${(3.3 / 1024 / 0.01).toFixed(1)} degrees`);
  // IPC-2221, outer layer: I = 0.048 dT^0.44 A^0.725, A in square mils; copper 1.72e-5 ohm mm, 35 µm thick.
  const wide = (2 / (0.048 * 10 ** 0.44)) ** (1 / 0.725) / 1550.0031 / 0.035, lost = 2 * 1.72e-5 * 50 / (0.8 * 0.035);
  said('track', `about ${wide.toFixed(1)} millimetres`, `about ${Math.round(lost * 1000)} millivolts`, `${(5 - lost).toFixed(2)} V`);
  said('heat', `25 + 28 = ${25 + 28}`, `the chip ${25 + 30}`, `${25 + 2 * 30} degrees`, `${25 + 2 * 28} °C`);
  // The sum in the processor film.
  const all = JSON.stringify(cpu.scenes);
  assert(23 + 42 === 65 && all.includes('"23 + 42"') && all.includes('R1 = 65') && all.includes('Z=0 C=0'));
});

Deno.test('a question gets the checked lesson only when that lesson answers it', () => {
  const id = (t: string) => lessonFor(t)?.id ?? null;
  assertEquals(['Show me how an 8-bit processor works.', 'animate how a CMOS inverter works', 'show how an ALU works step by step', 'how does a buck converter work?', 'show me how RAM works', 'how an ADC reads a temperature sensor'].map(id), ['cpu8', 'inverter', 'alu', 'buck', 'memory', 'sensor']);
  assertEquals(['Show me how a circuit board is made', 'make a video about how a PCB is designed', 'show me why chips on a board get hot', 'animate how a heat sink works', 'show me how wide a PCB track must be', 'show me how to look up a part in ARO'].map(id), ['board', 'board', 'heat', 'heat', 'track', 'lookup']);
  for (const t of ['show me how to solder a circuit board', 'show me how a breadboard works', 'show me how a laptop fan cools the chip', 'show me how PCB layers work', 'show me how a motherboard works']) assertEquals(id(t), null, t);
  for (const t of ['show me how a pipelined processor works', 'how a 64-bit processor works', 'show how a CMOS camera sensor works', 'how a food processor works', 'how a PC power supply works', 'show how an ALU and RAM work together', 'how the human memory works']) assertEquals(id(t), null, t);
});

Deno.test('a layout without given places: sources left, nothing on top of anything, circles allowed', () => {
  const ids = ['usb', 'buck', 'mcu', 'sensor', 'radio', 'flash', 'led'];
  const spec: FilmSpec = {
    title: 'Sensor board', parts: ids.map((id) => ({ id, label: id })),
    links: [['usb', 'buck'], ['buck', 'mcu'], ['buck', 'sensor'], ['sensor', 'mcu'], ['mcu', 'radio'], ['mcu', 'flash'], ['flash', 'mcu'], ['mcu', 'led']].map(([from, to], i) => ({ id: `l${i}`, from, to })),
    scenes: [{ title: 'Power', say: 'Power comes in.', show: ['usb', 'buck'] }, { title: 'Brain', say: 'The chip reads the sensor.', show: ['mcu', 'sensor'] }, { title: 'Out', say: 'It sends the value.', show: ['radio', 'flash', 'led'] }],
  };
  assertEquals(problems(spec), []);
  const f = compile(spec), x = (id: string) => f.parts.find((p) => p.id === id)!.x;
  tidy(f);
  assertEquals(f.links.length, 8);
  assert(x('usb') < x('buck') && x('buck') < x('mcu') && x('mcu') < x('radio'));
});

Deno.test('an explanation that can\'t be drawn, says too much or claims a measurement is refused', () => {
  const bad = structuredClone(cpu);
  bad.scenes[0].say = 'word '.repeat(30);
  bad.scenes[1].flows = [{ step: 1, link: 'nowhere' }];
  bad.scenes[2].basis = 'verified';
  bad.scenes[3].set = [{ step: 9, part: 'ghost', text: 'x' }];
  bad.parts[0].label = 'A label that is far too long for any box';
  const said = problems(bad).join('\n');
  for (const x of ['more than 22 words', '"nowhere", which does not exist', 'only ARO\'s tools can add measured results', '"ghost", which does not exist', 'steps are whole numbers', 'longer than 22 characters']) assertStringIncludes(said, x);
});

Deno.test('a film of a tested chip shows its own blocks, wires and simulated numbers, and the mistakes with their evidence', () => {
  const plan = (readPlan(PLAN, CHIP_BRIEF) as { plan: NonNullable<Parameters<typeof failed>[4]> }).plan;
  const block = (turn: number, n: number) => (readBlock(CHIP_TURNS[turn][1], plan, plan.blocks[n]) as { design: LogicDesign }).design;
  const r = result(RECORDED.chip[4]), was = corrected([failed(1, 1, block(1, 0), result(RECORDED.chip[0]), plan, [])], 'mac_pe', block(3, 0), result(RECORDED.chip[1]), [], {});
  const spec = filmOfDesign(plan.title, r, true, '24 of 24 checks passed', was)!;
  assertEquals(problems(spec, true), []);
  const f = compile(spec);
  tidy(f);
  assertEquals([spec.parts.length, spec.links.length, f.scenes.map((s) => s.basis)], [16, 24, ['design', 'verified', 'verified', 'verified', 'verified']]);
  // Each number on the screen was in the recorded run.
  const recorded = new Set(r.structure!.run!.cycles.flatMap((c) => Object.values(c.values).flatMap((v) => Object.values(v))));
  const shown = [...f.scenes[1].flows!.map((x) => x.value!), ...f.scenes[1].set!.map((x) => x.text)];
  assert(shown.length > 10 && shown.every((v) => recorded.has(v)), shown.join(' '));
  const words = JSON.stringify(f.scenes);
  for (const x of ['4 of 7 failed', '7 of 7 passed', '24 of 24', '110.4 MHz', 'It was not built or measured.']) assertStringIncludes(words, x);
  // Not finished: it says so, and no green mark on the total.
  const open = filmOfDesign(plan.title, r, false, '20 of 24 checks passed')!.scenes.at(-1)!;
  assertEquals([open.title, open.result![0].ok], ['Not finished yet', false]);
  // A circuit has curves and no blocks.
  const circuit = filmOfDesign('Filter', result(RECORDED.filter[1]), true, '2 of 2 requirements met')!;
  assertEquals([problems(circuit, true), circuit.scenes.map((s) => !!s.plot)], [[], [true, true, false]]);
  assertEquals(compile(circuit).parts, []);
});

Deno.test('a film of a board shows its own parts, currents and temperatures, and says when it does not pass', () => {
  const { design, result: r } = JSON.parse(Deno.readTextFileSync(new URL('./fixtures/board.json', import.meta.url)));
  const spec = filmOfBoard(design, r)!, f = compile(spec), all = JSON.stringify(spec.scenes);
  assertEquals(problems(spec, true), []);
  tidy(f);
  assertEquals(spec.scenes.map((x) => x.title), ['The board', 'The way of the current', 'How warm it gets', 'What the tools say']);
  assertEquals(spec.links.map((l) => l.id), ['J1>U1', 'U1>L1', 'L1>J2']);
  assertEquals(spec.scenes[1].flows!.map((x) => [x.step, x.value]), [[1, '900 mA'], [2, '3 A'], [3, '3 A']]);
  for (const x of r.heat.parts) assertStringIncludes(all, `${Math.round(x.pads)} °C`);
  assertStringIncludes(all, '25 of 25');
  assertStringIncludes(all, 'It was not built or measured.');
  assert(spec.scenes.at(-1)!.result!.every((x) => x.ok));
  const bad = filmOfBoard(design, { ...r, passed: false, drc: { ...r.drc, open: ['x'] }, heat: { ...r.heat, hottest: 131 } })!.scenes.at(-1)!;
  assertEquals([bad.title, bad.result!.map((x) => x.ok)], ['Not finished yet', [true, false, true, false]]);
  assertEquals(filmOfBoard(design, { passed: false, stage: 'design', problems: ['x'] }), null);
});

Deno.test('a page can\'t be broken out of, asks for nothing from the network, and the video has the length of its scenes', () => {
  const evil = structuredClone(cpu);
  evil.title = '</script><img src=x>';
  const f = compile(evil), page = filmPage(f);
  assertEquals([page.includes('</script><img'), page.match(/<script/g)!.length], [false, 2]);
  assertStringIncludes(page, "default-src 'none'");
  assert(!/https?:\/\//.test(page), 'no address');
  assertStringIncludes(filmVideo(f, { width: 1920, height: 1080 }), `data-duration="${f.scenes.reduce((n, s) => n + s.seconds, 0).toFixed(3)}"`);
  assertStringIncludes(filmVideo(f, { width: 1080, height: 1920 }, 1), `data-duration="${f.scenes[1].seconds.toFixed(3)}"`);
});

Deno.test('a changed scene is rendered again, with the one after it that starts from its last picture; the others stay', async () => {
  const before = await sceneMarks(compile(cpu)), next = structuredClone(cpu);
  next.scenes = next.scenes.map((s, i) => ({ ...s, seconds: compile(cpu).scenes[i].seconds }));
  const same = await sceneMarks(compile(next));
  assertEquals(same, before);
  const turned = (x: unknown): unknown => (Array.isArray(x) ? x.map(turned) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).reverse().map(([k, v]) => [k, turned(v)])) : x);
  assertEquals(await sceneMarks(turned(compile(cpu)) as Film), before, 'the order of the fields does not matter');
  next.scenes[2].say = 'The ALU adds the two numbers.';
  const after = await sceneMarks(compile(next));
  assertEquals(after.map((x, i) => x === before[i]), [true, true, false, false, true]);
});

Deno.test('a tall picture stands wide drawings upright, with the same parts and every wire; another shape is another picture', async () => {
  for (const l of LESSONS) {
    const wide = compile(l.film), tall = compile(l.film, { tall: true });
    const size = (f: typeof wide) => { const p = f.parts.filter((x) => !x.plate); return [Math.max(...p.map((x) => x.x + x.w)) - Math.min(...p.map((x) => x.x)), Math.max(...p.map((x) => x.y + x.d)) - Math.min(...p.map((x) => x.y))]; };
    const [w, h] = size(tall), [w0, h0] = size(wide);
    assert(w <= Math.max(h, w0), `${l.id}: ${w} by ${h}`);
    if (w0 > h0) assert(h > h0, l.id);
    assertEquals(tall.links.map((x) => x.id).sort(), wide.links.map((x) => x.id).sort());
    assertEquals(tall.scenes, wide.scenes);
  }
  const f = compile(LESSONS[0].film), one = await sceneMarks({ ...f, width: 1920, height: 1080 }), two = await sceneMarks({ ...f, width: 1080, height: 1080 });
  assertEquals(one.some((m) => two.includes(m)), false);
});
