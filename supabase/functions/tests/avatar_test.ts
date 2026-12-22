// The avatars of Live Conversations: every pack is whole, the mouth follows the words in many languages, and the figure is
// never still. The website's code is tested here (it has no tests of its own); the app tests the same words from shapes.json.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { type AvatarPack, frame, type Pose, pointsAt } from '../../../apps/web/src/lib/conversation/pack.ts';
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
    assertEquals(p.texture.length, p.points.length);
    assert(p.triangles.every((i) => i >= 0 && i < n) && n < 65_536, id);
    for (const m of ['jaw', 'wide', 'round', 'press', 'bite', 'smile', 'brow', 'frown', 'blinkR', 'blinkL', 'gazeX', 'gazeY', 'yaw', 'pitch', 'roll', 'sway', 'breath']) {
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

Deno.test('the mouth shapes of words, as in the app', async () => {
  const words = JSON.parse(await read('scripts/avatars/shapes.json')) as Record<string, [number, number, number, number, number, number][]>;
  for (const [w, want] of Object.entries(words)) assertEquals(beatsOf(w).map(({ at, shape: s }) => [at, s.jaw, s.wide, s.round, s.press, s.bite]), want, w);
  // The lips close for m, b and p in every writing we know.
  for (const w of ['mama', 'мама', 'ماما', '𞤥𞤢𞤥𞤢', 'ɓaɓa']) assertEquals(beatsOf(w).map((b) => b.shape.press), [1, 0, 1, 0], w);
  for (const w of ['你好', 'नमस्ते', 'ሰላም', '1984']) assert(beatsOf(w).some((b) => b.shape.jaw > 0.15), w);
});

Deno.test('the track follows the voice: word marks correct the place and the speed', () => {
  const t = new Track('Good morning, please sit down.', 0);
  assert(t.shape(0).jaw >= 0);
  t.word(5, 700); // slower than expected
  assertEquals(t.position(700), 5);
  assert(t.speed < 14.5);
  assert(!t.done(900));
  assert(t.done(9_000));
  assertEquals(t.shape(9_000).jaw, 0);
});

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
        if (before && k !== 'blinkL' && k !== 'blinkR') assert(Math.abs(v - before[k as keyof Pose]!) < 0.4, `${k} jumps at ${now}`);
      }
      before = p;
      each?.(now, p);
    }
  };
  let blinks = 0, open = 0, yaw: number[] = [], nod = 0;
  life.doing = 'listening';
  run(0, 30_000, (now, p) => { if (p.blinkL! > 0.95 && !open) blinks++; open = p.blinkL! > 0.95 ? 1 : 0; yaw.push(p.yaw!); assert(p.jaw! < 0.01); if (now % 800 < 16) life.heard(now); nod = Math.max(nod, p.pitch!); });
  assert(blinks >= 4 && blinks <= 16, `${blinks} blinks in half a minute`);
  assert(Math.max(...yaw) - Math.min(...yaw) > 0.08 && nod > 0.2);
  life.speak('Can you tell me about yourself?', 30_000);
  let jaw = 0, brow = 0;
  run(30_000, 32_300, (_, p) => { jaw = Math.max(jaw, p.jaw!); brow = Math.max(brow, p.brow!); });
  assert(jaw > 0.4 && brow > 0.5, `jaw ${jaw}, brow ${brow}`);
  life.quiet();
  life.doing = 'listening';
  run(32_300, 32_800);
  assert(life.pose(32_801).jaw! < 0.02);
});
