// The avatars of Live Conversations: every pack is whole, the mouth follows the words in many languages, and the figure is
// never still. The website's code is tested here (it has no tests of its own); the app tests the same words from shapes.json.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { type AvatarPack, frame, MOUTHS, passes, type Pose, pointsAt } from '../../../apps/web/src/lib/conversation/pack.ts';
import { AvatarLife } from '../../../apps/web/src/lib/conversation/life.ts';
import { beatsOf, Track } from '../../../apps/web/src/lib/conversation/speech.ts';
import { PARTNERS } from '../_shared/practice/scenarios.ts';

const root = new URL('../../../', import.meta.url);
const read = (p: string) => Deno.readTextFile(new URL(p, root));

Deno.test('every partner has a whole avatar, the same on the website and in the app', async () => {
  for (const id of Object.keys(PARTNERS)) {
    const text = await read(`apps/web/public/avatars/${id}.json`);
    assertEquals(text, await read(`apps/mobile/assets/avatars/${id}.json`), id);
    for (const f of [`${id}.jpg`, `${id}_small.jpg`]) assertEquals(await Deno.readFile(new URL(`apps/web/public/avatars/${f}`, root)), await Deno.readFile(new URL(`apps/mobile/assets/avatars/${f}`, root)), f);
    const p = JSON.parse(text) as AvatarPack;
    const n = p.points.length / 2;
    assert([...p.triangles, ...p.hole.v].every((i) => i >= 0 && i < n) && n < 65_536, id);
    assert(p.hole.t.every((i) => i < p.hole.v.length));
    assertEquals(new Set(p.layers.map((l) => l.name)), new Set<string>([...MOUTHS, 'smile', 'shut', 'brow', 'frown']));
    for (const l of p.layers) {
      assert(l.v.every((i) => i < n) && l.t.every((i) => i < l.v.length) && l.a.length === l.v.length && l.uv.length === l.v.length * 2 && l.a.every((a) => a >= 0 && a <= 255), `${id} ${l.name}`);
      assert(l.uv.every((v, i) => v >= 0 && v * p.unit <= p.picture[i % 2]!), `${id} ${l.name}: outside the picture`);
      if (l.hole) assertEquals(l.hole.length, p.hole.v.length * 2);
    }
    for (const m of Object.keys(new AvatarLife('formal', false).pose(0)) as (keyof AvatarPack['moves'])[]) {
      assert(p.moves[m]?.i.length && p.moves[m].d.length === p.moves[m].i.length * 2 && p.moves[m].i.every((i) => i < n), `${id} ${m}`);
    }
    // The picture's edges stay where they are, so no gap opens at the border of the screen.
    const full = pointsAt(p, Object.fromEntries(Object.keys(p.moves).map((m) => [m, 1])) as Pose), rest = pointsAt(p, {});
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
  const sentences = JSON.parse(await read('scripts/avatars/shapes.json')) as [string, string, unknown[][]][];
  assert(sentences.length > 10);
  for (const [lang, text, want] of sentences) assertEquals<unknown>(beatsOf(text, lang).map((b) => [b.at, b.mouth, b.size, b.long]), want, text);
  // The lips close for m, b and p in every writing we know.
  for (const w of ['mama', 'мама', 'ماما', '𞤥𞤢𞤥𞤢', 'ɓaɓa', 'mámà']) assertEquals(beatsOf(w).map((b) => b.mouth), ['mm', 'aa', 'mm', 'aa'], w);
  for (const w of ['你好', 'नमस्ते', 'ሰላም', '1984']) assert(beatsOf(w).some((b) => b.mouth !== 'rest' && b.size > 0.5), w);
  // English is read by its sounds: "through" ends with round lips, "enough" with the lip at the teeth, "knife" begins without k.
  const last = (w: string) => beatsOf(w, 'en').at(-1)!.mouth;
  assertEquals([last('through'), last('enough'), last('make')], ['oo', 'ff', 'ih']);
});

Deno.test('the track follows the voice: word marks correct the place and the speed', () => {
  const t = new Track('Good morning, please sit down.', 0, undefined, 'en'), before = t.position(1_100);
  t.word(5, 1_100); // slower than expected
  assert(t.position(1_100) < before && t.speed < 12.5);
  assert(!t.done(1_300) && t.done(9_000));
  assertEquals(t.mouths(9_000), {});
  for (let now = 1_100; now < 5_000; now += 16) assert(Object.values(t.mouths(now)).reduce((a, b) => a + b, 0) < 1.05);
});

Deno.test('the pieces over the face: the resting mouth keeps its share, and half-closed eyes stay eyes', async () => {
  const p = JSON.parse(await read('apps/web/public/avatars/lena.json')) as AvatarPack;
  assertEquals(passes(p, {}), { holes: [], over: [] });
  const half = passes(p, { aa: 0.5 });
  assertEquals([half.holes.length, half.over.map((o) => o.alpha)], [1, [0.5]]);
  assertEquals(passes(p, { shut: 0.3 }).over.length, 0);
  assertEquals(passes(p, { shut: 1 }).over[0]!.alpha, 1);
});

const open_ = (p: Pose) => p.aa! + p.ih! + p.eh! + p.oh!;

Deno.test('the figure blinks, breathes, moves its head and nods, closes its mouth when silent, and never jumps', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const life = new AvatarLife('friendly', false, random);
  const run = (from: number, to: number, each?: (now: number, p: Pose) => void) => {
    let before: Pose | null = null;
    for (let now = from; now < to; now += 16) {
      const p = life.pose(now);
      for (const [k, v] of Object.entries(p)) {
        assert(Number.isFinite(v) && Math.abs(v) <= 1.01, `${k} = ${v}`);
        if (before && k !== 'shut') assert(Math.abs(v - before[k as keyof Pose]!) < 0.4, `${k} jumps at ${now}`);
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
  assert(jaw > 0.4 && brow > 0.5, `jaw ${jaw}, brow ${brow}`);
  life.quiet();
  life.doing = 'listening';
  run(32_300, 32_800);
  assert(open_(life.pose(32_801)) < 0.02);
});
