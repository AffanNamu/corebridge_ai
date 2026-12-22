import { CLOSED, type MouthPlace } from './mouth.ts';
import type { Pose } from './pack.ts';
import { Track } from './speech.ts';

// What keeps the avatar alive: the mouth follows the voice, and between the words it breathes, blinks, looks and nods like
// somebody in a conversation. It only knows who is talking and what the figure itself says; it never judges the user's face
// or voice. The app has the same (apps/mobile/lib/core/avatar/avatar_life.dart).

export type Doing = 'idle' | 'listening' | 'thinking' | 'speaking';

/** How much a person of this manner smiles, moves and frowns. */
const MANNERS: Record<string, { smile: number; move: number; frown: number }> = {
  friendly: { smile: 0.6, move: 1.1, frown: 0 }, supportive: { smile: 0.5, move: 1, frown: 0 }, conversational: { smile: 0.4, move: 1.15, frown: 0 },
  professional: { smile: 0.24, move: 0.9, frown: 0 }, experienced: { smile: 0.26, move: 0.85, frown: 0 }, technical: { smile: 0.15, move: 0.8, frown: 0.08 },
  formal: { smile: 0.12, move: 0.6, frown: 0 }, challenging: { smile: 0.06, move: 0.95, frown: 0.18 }, strict: { smile: 0, move: 0.6, frown: 0.22 },
};
/** What the figure says shows a little on its face. */
const WARM = /\b(welcome|thank|thanks|great|nice|glad|happy|pleasure|congratulations|excellent|wonderful|perfect|well done|good (morning|afternoon|evening|luck|answer|point))\b/i;
const GRAVE = /\b(unfortunately|sorry|however|concern|concerned|problem|difficult|worried|not enough|disappoint\w*)\b/i;

/** Moves a value towards its goal, quickly or slowly, whatever the number of pictures a second. */
const towards = (from: number, to: number, ms: number, slow: number) => from + (to - from) * (1 - Math.exp(-ms / slow));
/** The mouth goes after its goal so softly that a corrected place in the sentence is never seen; it looks as much ahead. */
const LATE = 18;
const bell = (x: number) => (x <= 0 || x >= 1 ? 0 : Math.sin(Math.PI * x) ** 2);

export class AvatarLife {
  doing: Doing = 'idle';
  private manner: { smile: number; move: number; frown: number };
  private track: Track | null = null;
  private speed: number | undefined;
  private last = 0;
  private mouth: MouthPlace = CLOSED; private talk = 0;
  private smile = 0; private brow = 0; private frown = 0; private energy = 0; private warm = 0; private tilt = 0;
  private eyes: [number, number] = [0, 0];
  private aside: [number, number] = [0, 0];
  /** Where the head is turned (right and down are positive), and the way there, so that it starts and stops softly. */
  private head: [number, number] = [0, 0]; private way: [number, number] = [0, 0]; private aim: [number, number] = [0, 0];
  private nextLook = 0; private nextAim = 0;
  private nextBlink = 1_500; private blinkAt = -1_000; private twice = false;
  private nextNod = 3_000; private nodAt = -10_000; private nodSize = 0; private nods = 1;
  private stressAt = -10_000;

  constructor(style = 'professional', private calm = false, private random: () => number = Math.random) {
    this.manner = MANNERS[style] ?? MANNERS.professional!;
    this.smile = this.manner.smile;
  }

  /** The voice starts this sentence now. */
  speak(sentence: string, now: number, lang = ''): void {
    this.track = new Track(sentence, now, this.speed, lang);
    this.doing = 'speaking';
    this.stressAt = now;
    this.warm = WARM.test(sentence) ? 1 : GRAVE.test(sentence) ? -1 : 0;
  }
  word(char: number, now: number): void {
    this.track?.word(char, now);
    // A small beat of the head and the brows on some of the longer words.
    const long = (/^[^\s.,;:!?]+/.exec(this.track?.text.slice(char) ?? '')?.[0].length ?? 0) > 4;
    if (now - this.stressAt > 900 && this.random() < (long ? 0.6 : 0.2)) this.stressAt = now;
  }
  /** The sentence is over; the next one uses the speed this voice really had. */
  quiet(): void {
    if (this.track) this.speed = this.track.speed;
    this.track = null;
  }
  /** The user is saying something: sometimes that earns a nod, now and then two. */
  heard(now: number): void {
    if (now < this.nextNod) return;
    this.nodAt = now;
    this.nodSize = 0.45 + this.random() * 0.4;
    this.nods = this.random() < 0.4 ? 2 : 1;
    this.nextNod = now + 3_000 + this.random() * 4_500;
  }

  pose(now: number): Pose {
    const ms = Math.min(100, Math.max(0, now - this.last));
    this.last = now;
    const { doing, manner, random, track } = this;
    const t = now / 1000, talking = doing === 'speaking', thinking = doing === 'thinking', listening = doing === 'listening';

    // The mouth.
    const says = !!track && !track.still(now), want = says ? track.mouth(now + LATE) : CLOSED, slow = says ? LATE : 70, was = this.mouth;
    const m = (this.mouth = { jaw: towards(was.jaw, want.jaw, ms, slow), shape: towards(was.shape, want.shape, ms, slow), third: towards(was.third, want.third, ms, slow) });
    this.talk = towards(this.talk, says ? 1 : 0, ms, says ? 35 : 90);

    // The face.
    const question = !!track && /[?？؟]\s*$/.test(track.text) && track.part(now) > 0.45;
    const beat = talking ? bell((now - this.stressAt) / 460) : 0;
    const nodding = (now - this.nodAt) / 620, nod = nodding < this.nods ? bell(nodding % 1) * this.nodSize * (nodding >= 1 ? 0.6 : 1) : 0;
    const warm = talking ? this.warm : 0;
    this.smile = towards(this.smile, Math.min(1, Math.max(0, manner.smile * (talking ? 0.65 : thinking ? 0.45 : 1) + (warm > 0 ? 0.35 : warm < 0 ? -0.2 : 0) + (listening && nod > 0 ? 0.12 : 0))), ms, 420);
    this.brow = towards(this.brow, question ? 0.8 : talking ? 0.1 + beat * 0.35 : listening ? 0.12 : 0, ms, 130);
    this.frown = towards(this.frown, Math.min(0.7, manner.frown + (thinking ? 0.25 : warm < 0 ? 0.25 : 0)) * (question ? 0.4 : 1), ms, 350);
    this.energy = towards(this.energy, talking ? 1 : 0.6, ms, 400);

    // The eyes: mostly at the user; to the side while thinking or looking for a word. They jump, and the head follows.
    if (now >= this.nextLook) {
      const far = random() < (thinking ? 0.75 : talking ? 0.2 : 0.06);
      this.aside = far ? [(random() < 0.5 ? -1 : 1) * (0.35 + random() * 0.35), thinking ? -0.45 : 0.15] : [(random() - 0.5) * 0.12, (random() - 0.5) * 0.08];
      this.nextLook = now + (far ? 500 + random() * 900 : 700 + random() * 1_800);
      // With a big jump of the eyes people often blink.
      if (far && random() < 0.4) this.nextBlink = Math.min(this.nextBlink, now + 20);
    }

    // Blinking: every few seconds, now and then twice. The lids fall faster than they rise.
    if (now >= this.nextBlink) {
      this.blinkAt = now;
      this.twice = !this.twice && random() < 0.14;
      this.nextBlink = now + (this.twice ? 280 : (talking ? 1_900 : 2_300) + random() * 3_400);
    }
    const b = (now - this.blinkAt) / 230;
    const shut = b < 0 || b > 1 ? 0 : b < 0.3 ? b / 0.3 : b < 0.45 ? 1 : ((1 - b) / 0.55) ** 1.4;

    // The head: it takes a new place every few seconds, drifts a little and is never quite still.
    const move = manner.move * this.energy * (this.calm ? 0.25 : 1);
    if (now >= this.nextAim) {
      this.aim = [(random() - 0.5) * (talking ? 0.85 : 0.5), (random() - 0.5) * (talking ? 0.4 : 0.25)];
      this.tilt = (random() - 0.5) * (listening ? 1.1 : 0.7);
      this.nextAim = now + (talking ? 1_300 : 2_600) + random() * 2_600;
    }
    const to = [
      (this.aim[0] + Math.sin(t * 0.53) * 0.1 + Math.sin(t * 1.31 + 1) * 0.05) * move + this.aside[0] * 0.45,
      (this.aim[1] + Math.sin(t * 0.71 + 2) * 0.08) * move + this.aside[1] * 0.4,
    ];
    for (const k of [0, 1] as const) {
      this.way[k] = towards(this.way[k], to[k]!, ms, 130);
      this.head[k] = towards(this.head[k], this.way[k], ms, 170);
    }
    // The eyes stay where they look while the head turns.
    const [x, y] = this.head;
    this.eyes = [towards(this.eyes[0], this.aside[0] - x * 0.3, ms, 26), towards(this.eyes[1], this.aside[1] - y * 0.3, ms, 26)];
    const down = Math.min(1, Math.max(-1, y + nod * (this.calm ? 0.3 : 0.75) + beat * 0.28 * move));
    const side = Math.min(1, Math.max(-1, x));
    return {
      ...m, talk: this.talk, smile: this.smile * (1 - this.talk * (0.15 + 0.25 * Math.min(1, Math.max(0, m.shape / 1.75)))), shut, brow: this.brow, frown: this.frown,
      left: Math.max(0, side), right: Math.max(0, -side), down: Math.max(0, down), up: Math.max(0, -down),
      gazeX: this.eyes[0], gazeY: this.eyes[1],
      roll: Math.min(1, Math.max(-1, this.roll(ms) * move + Math.sin(t * 0.43 + 4) * 0.12 * move)),
      sway: Math.sin(t * 0.37 + 1) * 0.4 * move + side * 0.25, breath: this.calm ? 0.3 : (Math.sin(t * 1.55) + 1) * 0.5,
    };
  }

  private leaning: [number, number] = [0, 0];
  private roll(ms: number): number {
    this.leaning = [towards(this.leaning[0], this.tilt, ms, 220), towards(this.leaning[1], this.leaning[0], ms, 260)];
    return this.leaning[1];
  }
}
