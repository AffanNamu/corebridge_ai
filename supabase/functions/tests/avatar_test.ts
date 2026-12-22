// The avatars of Live Conversations: every pack is whole, the mouth follows the words in many languages, and the figure is
// never still. The website's code is tested here (it has no tests of its own); the app tests the same words from shapes.json.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { frame, lightIn, mouths, passes, type Pose, pointsAt, whole } from '../../../apps/web/src/lib/conversation/pack.ts';
import { AvatarLife } from '../../../apps/web/src/lib/conversation/life.ts';
import { MouthCurve } from '../../../apps/web/src/lib/conversation/mouth.ts';
import { KINDS } from '../../../apps/web/src/lib/conversation/mouth-data.ts';
import { beatsOf, Track } from '../../../apps/web/src/lib/conversation/speech.ts';
import { PARTNERS } from '../_shared/practice/scenarios.ts';

const root = new URL('../../../', import.meta.url);
const read = (p: string) => Deno.readTextFile(new URL(p, root));

Deno.test('every partner has a whole avatar, the same on the website and in the app', async () => {
  for (const id of Object.keys(PARTNERS)) {
    const text = await read(`apps/web/public/avatars/${id}.json`);
    assertEquals(text, await read(`apps/mobile/assets/avatars/${id}.json`), id);
    for (const f of [`${id}.jpg`, `${id}_small.jpg`]) assertEquals(await Deno.readFile(new URL(`apps/web/public/avatars/${f}`, root)), await Deno.readFile(new URL(`apps/mobile/assets/avatars/${f}`, root)), f);
    const p = whole(JSON.parse(text)), grid = p.mouth.jaw.flatMap((_, j) => p.mouth.shape.map((_, s) => `m${j}${s}`));
    const n = p.points.length / 2;
    assert([...p.triangles, ...p.hole.v].every((i) => i >= 0 && i < n) && n < 65_536, id);
    assert(p.hole.t.every((i) => i < p.hole.v.length));
    // Between nearly closed lips lies a deeper shade of the lips (red strongest, a little purple), never black.
    assertEquals(p.hole.c.length, p.hole.v.length * 3);
    for (let k = 0; k < p.hole.c.length; k += 3) {
      const [r, g, b] = p.hole.c.slice(k, k + 3) as [number, number, number], middle = Math.abs(k / 3 % 11 - 5) < 2;
      assert(r > g && r > b && r < 200 && (!middle || r > 60), `${id}: ${r} ${g} ${b}`);
    }
    assertEquals(new Set(p.layers.map((l) => l.name)), new Set<string>([...grid, 'smile', 'shut', 'brow', 'frown']));
    for (const l of p.layers) {
      assert(l.v.every((i) => i < n) && l.t.every((i) => i < l.v.length) && l.a.length === l.v.length && l.uv.length === l.v.length * 2 && l.a.every((a) => a >= 0 && a <= 255), `${id} ${l.name}`);
      assert(l.uv.every((v, i) => v >= 0 && v * p.unit <= p.picture[i % 2]!), `${id} ${l.name}: outside the picture`);
      if (l.hole) assertEquals(l.hole.length, p.hole.v.length * 2);
    }
    // The place of the mouth chooses among the grid's pictures; everything else is a movement of its own.
    for (const m of [...grid, ...Object.keys(new AvatarLife('formal', false).pose(0)).filter((m) => !['jaw', 'shape', 'talk'].includes(m))]) {
      assert(p.moves[m]?.i.length && p.moves[m].d.length === p.moves[m].i.length * 2 && p.moves[m].i.every((i) => i < n), `${id} ${m}`);
    }
    // The picture's edges stay where they are, so no gap opens at the border of the screen.
    const full = pointsAt(p, Object.fromEntries([...Object.keys(p.moves), 'talk', 'jaw'].map((m) => [m, 1])) as Pose), rest = pointsAt(p, {});
    for (let k = 0; k < n; k++) {
      const [x, y] = [rest[k * 2]!, rest[k * 2 + 1]!];
      if (x < 1 || x > p.size[0] - 1) assert(Math.abs(full[k * 2]! - x) < 0.6, `${id}: point ${k} leaves the side by ${full[k * 2]! - x}`);
      if (y < 1 || Math.abs(y - p.size[1]) < 1) assert(Math.abs(full[k * 2 + 1]! - y) < 0.6, `${id}: point ${k} leaves the edge by ${full[k * 2 + 1]! - y}`);
    }
    for (const [w, h] of [[390, 700], [1200, 700], [500, 500]] as const) {
      const [x, y, fw, fh] = frame(p, w, h);
      assert(x >= 0 && y >= 0 && x + fw <= p.size[0] + 0.01 && y + fh <= p.size[1] + 0.01);
      assert(x < p.face[0] && x + fw > p.face[2] && y < p.face[1] && y + fh > p.face[3], `${id}: the face is cut off at ${w}x${h}`);
    }
  }
});

Deno.test('the mouths of whole sentences, as in the app', async () => {
  const sentences = JSON.parse(await read('scripts/avatars/shapes.json')) as [string, string, unknown[][], number[][]][];
  assert(sentences.length > 10);
  for (const [lang, text, want, places] of sentences) {
    const beats = beatsOf(text, lang), curve = new MouthCurve(beats);
    assertEquals<unknown>(beats.map((b) => [b.at, b.sound, b.size, b.long]), want, text);
    assert(beats.every((b) => KINDS.includes(b.sound)));
    places.forEach(([jaw, shape, third], k) => {
      const p = curve.at(k * 3.3);
      assert(Math.max(Math.abs(p.jaw - jaw!), Math.abs(p.shape - shape!), Math.abs(p.third - third!)) < 0.02, `${text} ${k}`);
    });
  }
  // The lips close for m, b and p in every writing we know.
  for (const w of ['mama', 'мама', 'ماما', '𞤥𞤢𞤥𞤢', 'ɓaɓa', 'mámà']) assertEquals(beatsOf(w).map((b) => b.sound), ['m', 'æ', 'm', 'æ'], w);
  for (const w of ['你好', 'नमस्ते', 'ሰላም', '1984']) assert(beatsOf(w).some((b) => b.sound !== ' '), w);
  // English is read by its sounds: "through" ends with round lips, "enough" with the lip at the teeth, "knife" begins without k.
  const last = (w: string) => beatsOf(w, 'en').at(-1)!.sound;
  assertEquals([last('through'), last('enough'), last('make')], ['O', 'f', 'k']);
});

Deno.test('the mouth of a sentence moves like a person’s: no shaking, open for the vowels, closed for m, b and p', () => {
  for (const text of ['Maybe my boss will help me on Monday.', 'Tell me about a problem that you solved together with other people.', 'So, what brings you here today?']) {
    const beats = beatsOf(text, 'en'), curve = new MouthCurve(beats), jaw: number[] = [];
    let at = 0;
    for (const b of beats) {
      const p = curve.at(at + b.long / 2);
      if (b.sound === 'm') assert(p.jaw - 0.6 * p.shape < 0.35, `${text}: the lips are open at ${b.at}`);
      at += b.long;
    }
    for (let p = 0; p < at; p += 0.2) jaw.push(curve.at(p).jaw); // 60 pictures a second
    assert(Math.max(...jaw) > 2 && Math.max(...jaw) < 6, text);
    const steps = jaw.slice(1).map((v, k) => v - jaw[k]!);
    // The fastest jaw of the people-like movement it learned from: 2.9 in 40 ms.
    assert(Math.max(...steps.map(Math.abs)) < 1.15, `${text}: the jaw jumps by ${Math.max(...steps.map(Math.abs))}`);
    // Shaking would be a jaw that turns round many times a second; people do it with the syllables.
    let turns = 0;
    for (let k = 1, way = 0; k < steps.length; k++) if (Math.abs(steps[k]!) > 0.03) { const now = Math.sign(steps[k]!); if (way && now !== way) turns++; way = now; }
    assert(turns / (at / 12.5) < 11, `${text}: ${turns / (at / 12.5)} turns a second`);
  }
});

Deno.test('the track follows the voice: word marks correct the place and the speed', () => {
  const t = new Track('Good morning, please sit down.', 0, undefined, 'en'), before = t.position(1_100);
  t.word(5, 1_100); // slower than expected
  assert(t.position(1_100) < before && t.speed < 12.5);
  assert(!t.done(1_300) && t.done(9_000));
  assertEquals([t.still(9_000), t.mouth(9_000)], [true, { jaw: 0, shape: 0, third: 0 }]);
});

Deno.test('the pieces over the face: the resting mouth keeps its share, and half-closed eyes stay eyes', async () => {
  const p = whole(JSON.parse(await read('apps/web/public/avatars/lena.json')));
  assertEquals(passes(p, {}), { holes: [], over: [] });
  const { jaw, shape } = p.mouth;
  const half = passes(p, { talk: 0.5, jaw: jaw[3], shape: shape[1] });
  assertEquals([half.holes.length, half.over.map((o) => o.alpha)], [1, [0.5]]);
  // Between the pictures of the grid four are seen, together exactly as much as the mouth speaks; beyond it the last ones.
  const four = mouths(p, { talk: 1, jaw: (jaw[3]! + jaw[4]!) / 2, shape: (shape[0]! + shape[1]!) / 2 });
  assertEquals([...four.values()], [0.25, 0.25, 0.25, 0.25]);
  // Teeth are seen in an open mouth, not in the line between lips that nearly touch.
  assertEquals([lightIn(p, { talk: 1, jaw: jaw[5], shape: 0 }), lightIn(p, { talk: 1, jaw: jaw[1], shape: 0 })], [1, 0.15]);
  assertEquals([...mouths(p, { talk: 1, jaw: 99, shape: -99 })], [[`m${jaw.length - 1}0`, 1]]);
  assertEquals(passes(p, { shut: 0.3 }).over.length, 0);
  assertEquals(passes(p, { shut: 1 }).over[0]!.alpha, 1);
});

const open_ = (p: Pose) => p.talk! * p.jaw!;

Deno.test('the figure blinks, breathes, moves its head and nods, closes its mouth when silent, and never jumps', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const life = new AvatarLife('friendly', false, random);
  const run = (from: number, to: number, each?: (now: number, p: Pose) => void) => {
    let before: Pose | null = null;
    for (let now = from; now < to; now += 16) {
      const p = life.pose(now);
      for (const [k, v] of Object.entries(p)) {
        assert(Number.isFinite(v) && Math.abs(v) <= (['jaw', 'shape', 'third'].includes(k) ? 6 : 1.01), `${k} = ${v}`);
        if (before && k !== 'shut') assert(Math.abs(v - before[k as keyof Pose]!) < (['jaw', 'shape', 'third'].includes(k) ? 1.15 : 0.5), `${k} jumps at ${now}`);
      }
      before = p;
      each?.(now, p);
    }
  };
  let blinks = 0, open = 0, yaw: number[] = [], nod = 0;
  life.doing = 'listening';
  run(0, 30_000, (now, p) => { if (p.shut! > 0.95 && !open) blinks++; open = p.shut! > 0.95 ? 1 : 0; yaw.push(p.left! - p.right!); assert(open_(p) < 0.01); if (now % 800 < 16) life.heard(now); nod = Math.max(nod, p.down!); });
  assert(blinks >= 4 && blinks <= 16, `${blinks} blinks in half a minute`);
  assert(Math.max(...yaw) - Math.min(...yaw) > 0.08 && nod > 0.2);
  life.speak('Can you tell me about yourself?', 30_000, 'en');
  let jaw = 0, brow = 0;
  run(30_000, 32_300, (_, p) => { jaw = Math.max(jaw, open_(p)); brow = Math.max(brow, p.brow!); });
  assert(jaw > 1.5 && brow > 0.5, `jaw ${jaw}, brow ${brow}`);
  life.quiet();
  life.doing = 'listening';
  run(32_300, 32_800);
  assert(open_(life.pose(32_801)) < 0.02);
});
