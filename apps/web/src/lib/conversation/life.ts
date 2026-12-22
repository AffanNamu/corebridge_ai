import type { Pose } from './pack.ts';
import { REST, type Shape, Track } from './speech.ts';

// What keeps the avatar alive: the mouth follows the voice, and between the words it breathes, blinks, looks and nods like
// somebody in a conversation. It only knows who is talking; it never judges the user's face or voice. The app has the same
// (apps/mobile/lib/core/avatar/life.dart).

export type Doing = 'idle' | 'listening' | 'thinking' | 'speaking';

/** How much a person of this manner smiles, moves and frowns. */
const MANNERS: Record<string, { smile: number; move: number; frown: number }> = {
  friendly: { smile: 0.42, move: 1.1, frown: 0 }, supportive: { smile: 0.36, move: 1, frown: 0 }, conversational: { smile: 0.28, move: 1.15, frown: 0 },
  professional: { smile: 0.16, move: 0.9, frown: 0 }, experienced: { smile: 0.18, move: 0.85, frown: 0 }, technical: { smile: 0.1, move: 0.8, frown: 0.08 },
  formal: { smile: 0.08, move: 0.6, frown: 0 }, challenging: { smile: 0.05, move: 0.95, frown: 0.18 }, strict: { smile: 0, move: 0.6, frown: 0.22 },
};

/** Moves a value towards its goal, quickly or slowly, whatever the number of pictures a second. */
const towards = (from: number, to: number, ms: number, slow: number) => from + (to - from) * (1 - Math.exp(-ms / slow));
const bell = (x: number) => (x <= 0 || x >= 1 ? 0 : Math.sin(Math.PI * x) ** 2);

export class AvatarLife {
  doing: Doing = 'idle';
  private manner: { smile: number; move: number; frown: number };
  private track: Track | null = null;
  private speed: number | undefined;
  private last = 0;
  private mouth: Shape = { ...REST };
  private smile = 0; private brow = 0; private frown = 0; private energy = 0;
  private eyes: [number, number] = [0, 0];
  private look: [number, number] = [0, 0];
  private aside: [number, number] = [0, 0];
  private nextLook = 0;
  private nextBlink = 1_500; private blinkAt = -1_000; private twice = false;
  private nextNod = 3_000; private nodAt = -10_000; private nodSize = 0;
  private stressAt = -10_000;

  constructor(style = 'professional', private calm = false, private random: () => number = Math.random) {
    this.manner = MANNERS[style] ?? MANNERS.professional!;
    this.smile = this.manner.smile;
  }

  /** The voice starts this sentence now. */
  speak(sentence: string, now: number): void {
    this.track = new Track(sentence, now, this.speed);
    this.doing = 'speaking';
    this.stressAt = now;
  }
  word(char: number, now: number): void {
    this.track?.word(char, now);
    // A small beat of the head on some words.
    if (now - this.stressAt > 1_100 && this.random() < 0.45) this.stressAt = now;
  }
  /** The sentence is over; the next one uses the speed this voice really had. */
  quiet(): void {
    if (this.track) this.speed = this.track.speed;
    this.track = null;
  }
  /** The user is saying something: sometimes that earns a nod. */
  heard(now: number): void { if (now >= this.nextNod) this.nod(now, 0.5 + this.random() * 0.4); }

  private nod(now: number, size: number): void {
    this.nodAt = now;
    this.nodSize = size;
    this.nextNod = now + 3_500 + this.random() * 5_000;
  }

  pose(now: number): Pose {
    const ms = Math.min(100, Math.max(0, now - this.last));
    this.last = now;
    const { doing, manner, random } = this;
    const t = now / 1000;

    // The mouth.
    const want = this.track?.shape(now) ?? REST;
    const m = this.mouth;
    for (const k of ['jaw', 'wide', 'round', 'press', 'bite'] as const) m[k] = towards(m[k], want[k], ms, k === 'press' || k === 'bite' ? 28 : 48);

    // The face.
    const question = !!this.track && /[?？؟]\s*$/.test(this.track.text) && this.track.position(now) > this.track.text.length * 0.45;
    const talking = doing === 'speaking';
    this.smile = towards(this.smile, manner.smile * (talking ? 0.6 : doing === 'thinking' ? 0.45 : 1), ms, 500);
    this.brow = towards(this.brow, question ? 0.75 : talking ? 0.12 : doing === 'listening' ? 0.1 : 0, ms, 160);
    this.frown = towards(this.frown, manner.frown + (doing === 'thinking' ? 0.22 : 0), ms, 350);
    this.energy = towards(this.energy, talking ? 1 : 0.55, ms, 400);

    // Blinking: every few seconds, now and then twice.
    if (now >= this.nextBlink) {
      this.blinkAt = now;
      this.twice = !this.twice && random() < 0.14;
      this.nextBlink = now + (this.twice ? 260 : 2_300 + random() * 3_600);
    }
    const b = (now - this.blinkAt) / 190;
    const blink = b < 0 || b > 1 ? 0 : b < 0.38 ? b / 0.38 : b < 0.5 ? 1 : (1 - b) / 0.5;

    // The eyes: mostly at the user; to the side while thinking or looking for a word.
    if (now >= this.nextLook) {
      const away = doing === 'thinking' ? 0.75 : talking ? 0.22 : 0.08;
      const far = random() < away;
      this.aside = far ? [(random() < 0.5 ? -1 : 1) * (0.35 + random() * 0.3), doing === 'thinking' ? -0.35 : 0.12] : [(random() - 0.5) * 0.14, (random() - 0.5) * 0.1];
      this.nextLook = now + (far ? 500 + random() * 900 : 900 + random() * 2_200);
    }
    this.look = this.aside;
    this.eyes = [towards(this.eyes[0], this.look[0], ms, 38), towards(this.eyes[1], this.look[1], ms, 38)];

    // The head: never quite still, a little more while speaking, and nodding while listening.
    const move = manner.move * this.energy * (this.calm ? 0.25 : 1);
    const nod = bell((now - this.nodAt) / 620) * this.nodSize * (this.calm ? 0.4 : 1);
    const stress = talking ? bell((now - this.stressAt) / 420) * 0.22 * move : 0;
    return {
      ...m, smile: this.smile * (1 - m.press * 0.4), brow: this.brow, frown: this.frown, blinkR: blink, blinkL: blink, gazeX: this.eyes[0], gazeY: this.eyes[1],
      yaw: (Math.sin(t * 0.53) * 0.16 + Math.sin(t * 1.31 + 1) * 0.09) * move + this.eyes[0] * 0.22,
      pitch: (Math.sin(t * 0.71 + 2) * 0.12 + Math.sin(t * 1.7) * 0.05) * move + nod * 0.5 + stress + this.eyes[1] * 0.12,
      roll: (Math.sin(t * 0.43 + 4) * 0.2 + Math.sin(t * 0.97) * 0.08) * move + (doing === 'listening' ? 0.12 : 0),
      sway: Math.sin(t * 0.37 + 1) * 0.35 * move, breath: this.calm ? 0.3 : (Math.sin(t * 1.55) + 1) * 0.5,
    };
  }
}
