'use client';

import { Ears, Mouth, pauseFor, sentenceEnd } from '../live';
import { askPartner, type Session, type TurnKind } from '../practice';
import { afterwards, countWords, onlyNods, onlyStop, talkedOver, wordsFrom } from '../talk-over';
import type { AvatarLife } from './life';

// A practice conversation: listen until the user has finished, get the partner's words, say them while they arrive, listen
// again. Same rules as the app (apps/mobile/lib/core/services/practice_talk.dart). The microphone stays on meanwhile, as in a
// call: when the user talks, the partner is quiet at once and hears them out. The partner's own voice in the microphone is
// told apart by the words (talk-over.ts).

const WHOLE = /[.?!؟।。？！]$/;

export type TalkState = 'ready' | 'listening' | 'thinking' | 'speaking' | 'paused' | 'quiet' | 'ended';
export interface Line { who: 'user' | 'partner'; text: string; cut?: boolean }
export interface TalkView {
  state: TalkState; mic: boolean; heard: string; caption: string; lines: Line[]; notice: string; seconds: number;
  /** The last thing said didn't get through and can be sent again. */
  retry: boolean;
  /** This device has no voice for the language: the words are shown and must be read. */
  silent: boolean;
  /** The user can just talk while the partner thinks or speaks. */
  hearsYou: boolean;
}

export interface TalkOptions { voice: 'female' | 'male'; life?: AvatarLife | null; ears?: Ears; mouth?: Mouth; run: (request: () => Promise<void>) => Promise<void>; pauseMs?: number; silenceMs?: number; idleMs?: number }

export class PracticeTalk {
  view: TalkView;
  life: AvatarLife | null;
  /** Times from the end of the user's words to the first sound, in milliseconds. */
  readonly delays: number[] = [];
  private ears: Ears;
  private mouth: Mouth;
  private turn = 0;
  private closed = false;
  private inFlight: Promise<void> = Promise.resolve();
  private failed: (() => void) | null = null;
  /** What was heard of the partner's last words, when they were interrupted. */
  private cut = '';
  private before = '';
  private firstWord = 0;
  private lastWord = 0;
  private delay = 0;
  private prompted = false;
  private repeats = 0;
  private ended = false;
  private muted = false;
  /** Answers the user talked over: they are not added when the rest arrives. */
  private dropped = new Set<number>();
  private pauseTimer?: ReturnType<typeof setTimeout>;
  private silenceTimer?: ReturnType<typeof setTimeout>;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private clock?: ReturnType<typeof setInterval>;

  /** This device hears the partner too badly to tell the voices apart: the microphone goes off while the partner speaks. */
  private deaf = false;
  private misheard = 0;
  /** The user's words begin at this one; before it the browser heard the partner. And words that don't count at all. */
  private from: number | null = null;
  private skip = 0;
  private lastHeard = '';
  /** Everything the partner has said or is saying in this turn. */
  private aloud = '';
  /** The partner stopped in the middle of a sentence, because somebody may be talking. */
  private held: { free: Promise<void>; release: () => void; words: number; timer?: ReturnType<typeof setTimeout> } | null = null;

  constructor(private session: Session, private onChange: (v: TalkView) => void, private o: TalkOptions) {
    this.life = o.life ?? null;
    this.ears = o.ears ?? new Ears();
    this.mouth = o.mouth ?? new Mouth();
    this.view = {
      state: 'ready', mic: false, heard: '', caption: '', notice: '', seconds: session.seconds, retry: false, silent: false, hearsYou: false,
      lines: session.turns.filter((t) => t.text).map((t) => ({ who: t.role, text: t.text, ...(t.data.cut ? { cut: true } : {}) })),
    };
  }

  private set(change: Partial<TalkView>): void {
    if (this.closed) return;
    this.view = { ...this.view, ...change };
    this.view.hearsYou = this.hearsYou;
    if (this.life && change.state) this.life.doing = change.state === 'listening' || change.state === 'thinking' || change.state === 'speaking' ? change.state : 'idle';
    this.onChange(this.view);
  }

  private get busy(): boolean { return this.view.state === 'thinking' || this.view.state === 'speaking'; }
  private get hearsYou(): boolean { return Ears.supported && this.view.mic && !this.muted && !this.deaf && !this.ended; }

  /** A new listening session. */
  private open(): void {
    this.from = null;
    this.skip = 0;
    this.lastHeard = '';
    this.ears.start((text) => this.words(text), () => {
      clearTimeout(this.silenceTimer); clearTimeout(this.idleTimer);
      this.muted = true;
      this.set({ ...(this.busy ? {} : { state: 'quiet' as const }), mic: false, notice: 'The microphone is blocked. Allow it for this site, or type your answers.' });
    }, this.session.setup.language);
  }
  private shut(): void { this.ears.stop(); }

  /** The browser has heard something: `text` is everything since this listening session began. */
  private words(text: string): void {
    this.lastHeard = text;
    if (this.view.state === 'listening') {
      const mine = this.from == null ? text : wordsFrom(text, this.from);
      if (!mine) return;
      const now = performance.now();
      this.firstWord ||= now;
      this.lastWord = now;
      this.set({ heard: [this.before, mine].filter(Boolean).join(' '), notice: '' });
      this.life?.heard(now);
      this.waitForEnd();
      return;
    }
    if (!this.busy || !this.hearsYou) return;
    const fresh = wordsFrom(text, this.skip);
    if (!this.aloud) {
      // Nothing was said yet. After an answer the user goes on with it; before the partner's first words it means nothing.
      if (this.view.lines[this.view.lines.length - 1]?.who === 'user' && !onlyNods(fresh)) this.giveWay(this.skip); else this.skip = countWords(text);
      return;
    }
    const over = talkedOver(fresh, this.aloud);
    if (!over) return;
    if (over.sure || (this.held && over.own > this.held.words)) this.giveWay(this.skip + over.from);
    else if (!this.held) this.hold(over.own);
  }

  /** Two strange words may be the user, or a mistake of the browser: the partner is quiet for a moment and listens. */
  private hold(words: number): void {
    let release = () => {};
    const free = new Promise<void>((r) => { release = r; });
    this.held = { free, release, words };
    this.held.timer = setTimeout(() => {
      const over = talkedOver(wordsFrom(this.lastHeard, this.skip), this.aloud);
      if (over?.last) return this.giveWay(this.skip + over.from);
      // It was the partner's own voice. When that happens again, the microphone goes off while the partner speaks.
      if (++this.misheard >= 2) { this.deaf = true; this.shut(); }
      this.letGo();
    }, 800);
    this.mouth.stop();
    this.life?.quiet();
  }
  private letGo(): void {
    const held = this.held;
    this.held = null;
    if (held) { clearTimeout(held.timer); held.release(); }
  }

  /** The user talks: the partner stops at once and hears them out. */
  private giveWay(from: number): void {
    this.cutOff();
    const mine = wordsFrom(this.lastHeard, from), stop = onlyStop(mine);
    // "Wait a moment" is not an answer.
    this.from = stop ? countWords(this.lastHeard) : from;
    this.firstWord = this.lastWord = stop ? 0 : performance.now();
    this.set({ state: 'listening', notice: '', heard: stop ? '' : mine });
    if (stop) this.wait(); else this.waitForEnd();
  }

  private waitForEnd(): void {
    clearTimeout(this.silenceTimer); clearTimeout(this.idleTimer); clearTimeout(this.pauseTimer);
    const { heard } = this.view, normal = this.o.pauseMs ?? 1_200;
    this.pauseTimer = setTimeout(() => this.finishAnswer(), WHOLE.test(heard) ? normal * 0.75 : pauseFor(heard, normal));
  }

  /** Begins, or goes on where an open conversation stopped. */
  begin(): void {
    this.view = { ...this.view, mic: Ears.supported };
    this.clock = setInterval(() => { if (!['paused', 'ended', 'ready'].includes(this.view.state)) this.set({ seconds: this.view.seconds + 1 }); }, 1_000);
    void this.say(this.view.lines.length ? 'resume' : 'start');
  }

  /** After the partner's words: listen, unless the user turned the microphone off. */
  private next(): void {
    if (this.muted) return this.set({ state: 'quiet', mic: false, heard: this.before });
    // "Shall we begin?" - "Yes": the answer may have come before the last word was over.
    const quick = this.hearsYou && this.aloud.trim().endsWith('?') ? afterwards(wordsFrom(this.lastHeard, this.skip), this.aloud) : null;
    if (!quick?.text) return this.listen();
    this.from = this.skip + quick.from;
    this.firstWord = this.lastWord = performance.now();
    this.set({ state: 'listening', heard: quick.text });
    this.waitForEnd();
  }

  listen(): void {
    if (this.closed || this.ended) return;
    this.muted = false;
    this.set({ state: 'listening', heard: this.before, mic: Ears.supported, caption: this.view.caption });
    if (!Ears.supported) return;
    this.firstWord = 0;
    this.wait();
    this.open();
  }

  /** Nobody says anything: the partner helps once, and after a longer time the conversation pauses. */
  private wait(): void {
    clearTimeout(this.silenceTimer);
    clearTimeout(this.idleTimer);
    if (!this.prompted && !this.before) this.silenceTimer = setTimeout(() => { if (this.view.state === 'listening' && !this.view.heard) { this.prompted = true; void this.say('silence'); } }, this.o.silenceMs ?? 16_000);
    this.idleTimer = setTimeout(() => { if (this.view.state === 'listening') { this.pause(); this.set({ notice: 'Paused, because it was quiet for a while.' }); } }, this.o.idleMs ?? 90_000);
  }

  finishAnswer(): void {
    clearTimeout(this.pauseTimer);
    const text = this.view.heard.trim();
    if (this.view.state === 'listening' && text) void this.say('answer', text);
  }
  type(text: string): void { if (text.trim() && ['listening', 'quiet'].includes(this.view.state)) { this.lastWord = performance.now(); this.firstWord = 0; void this.say('answer', text.trim()); } }

  /** The user takes the word: while the partner speaks, or before it began ("I wasn't finished"). */
  interrupt(): void {
    if (!this.busy) return;
    this.cutOff();
    this.listen();
  }

  /** Ends the partner's turn; only what was heard of it stays. */
  private cutOff(): void {
    const early = this.view.state === 'thinking';
    this.dropped.add(this.turn);
    this.turn++;
    this.mouth.stop();
    this.life?.quiet();
    this.cut = this.spoken() || '…';
    const lines = [...this.view.lines];
    const last = lines[lines.length - 1];
    if (early) {
      // Their words go back into the answer they are still giving; they were sent already, so only the new ones are sent.
      this.set({ caption: '' });
    } else if (last?.who === 'partner') { lines[lines.length - 1] = { ...last, text: this.cut, cut: true }; this.set({ lines }); }
    this.letGo();
  }
  private said = '';
  private now = { text: '', at: 0 };
  private spoken(): string { return `${this.said}${this.now.text.slice(0, this.now.at)}`.trim(); }

  /** The same words again at once; asked a second time, the partner says it in another way. */
  repeat(): void {
    if (!['listening', 'quiet'].includes(this.view.state)) return;
    const last = [...this.view.lines].reverse().find((l) => l.who === 'partner');
    if (!last) return;
    clearTimeout(this.pauseTimer); clearTimeout(this.silenceTimer); clearTimeout(this.idleTimer);
    if (this.repeats++ || last.cut) { void this.say('repeat'); return; }
    const mine = ++this.turn;
    this.aloud = '';
    this.set({ state: 'thinking', heard: '' });
    if (this.hearsYou) this.open(); else this.shut();
    void (async () => {
      let rest = last.text;
      while (rest.trim() && mine === this.turn && !this.closed) {
        const end = sentenceEnd(rest) || rest.length;
        await this.voice(rest.slice(0, end), mine);
        rest = rest.slice(end);
      }
      if (mine === this.turn) this.next();
    })();
  }

  pause(): void {
    if (this.ended || this.closed) return;
    this.turn++;
    this.stopAll();
    this.set({ state: 'paused', mic: false });
  }
  async resume(): Promise<void> {
    if (this.view.state !== 'paused') return;
    this.set({ notice: '', state: 'thinking' });
    // Words that were on their way when it was paused.
    await this.inFlight;
    this.repeats = 0;
    // They may not remember the question.
    if (this.view.lines[this.view.lines.length - 1]?.who === 'partner' && !this.view.heard) { this.set({ state: 'quiet' }); this.repeat(); } else { this.before = this.view.heard; this.listen(); }
  }

  mute(): void {
    clearTimeout(this.pauseTimer); clearTimeout(this.silenceTimer); clearTimeout(this.idleTimer);
    this.ears.stop();
    this.muted = true;
    if (this.view.state === 'listening') this.before = this.view.heard;
    this.set({ mic: false, ...(this.view.state === 'listening' ? { state: 'quiet' as const } : {}) });
  }
  toggleMic(): void {
    if (this.view.mic) this.mute(); else if (this.view.state === 'quiet' || this.view.state === 'listening') this.listen(); else { this.muted = false; this.set({ mic: true }); if (this.busy && this.hearsYou) this.open(); }
  }

  retry(): void { const f = this.failed; this.failed = null; this.set({ retry: false, notice: '' }); f?.(); }

  private stopAll(): void {
    clearTimeout(this.pauseTimer); clearTimeout(this.silenceTimer); clearTimeout(this.idleTimer);
    this.ears.stop();
    this.mouth.stop();
    this.life?.quiet();
    this.letGo();
  }

  /** Says one sentence with the lips moving. */
  private async voice(sentence: string, mine: number): Promise<void> {
    const text = sentence.replace(/\s+/g, ' ').trim();
    if (!text || mine !== this.turn || this.closed) return;
    this.now = { text, at: 0 };
    this.aloud += `${text} `;
    const start = () => {
      if (mine !== this.turn) return;
      const now = performance.now();
      if (this.lastWord) { this.delay = Math.round(now - this.lastWord); this.delays.push(this.delay); this.lastWord = 0; }
      this.life?.speak(text, now, this.session.setup.language);
      this.set({ state: 'speaking', caption: text });
    };
    let begun = false;
    let spoke = false;
    do {
      await this.held?.free;
      if (mine !== this.turn || this.closed) return;
      this.now.at = 0;
      spoke = this.view.silent ? false : await this.mouth.say(text, this.session.setup.language, {
        voice: this.o.voice, rate: this.session.setup.difficulty === 'beginner' ? 0.92 : 1,
        onStart: () => { begun = true; start(); }, onWord: (char) => { if (this.held || mine !== this.turn) return; this.now.at = char; this.life?.word(char, performance.now()); },
      });
    } while (this.held); // it was quiet for a moment: the same sentence again
    if (mine !== this.turn || this.closed) return;
    if (!spoke) {
      // Read instead of heard: the words stay long enough.
      if (!this.view.silent) this.set({ silent: true });
      if (!begun) start();
      await new Promise((r) => setTimeout(r, 900 + text.length * 55));
    }
    if (mine !== this.turn) return;
    this.life?.quiet();
    this.said += `${text} `;
    this.now = { text: '', at: 0 };
  }

  private say(kind: TurnKind, text = ''): Promise<void> {
    const mine = ++this.turn;
    const gone = () => this.closed || mine !== this.turn;
    clearTimeout(this.pauseTimer); clearTimeout(this.silenceTimer); clearTimeout(this.idleTimer);
    if (kind === 'answer') { this.prompted = false; this.repeats = 0; }
    this.before = '';
    const speech = this.firstWord && kind === 'answer' ? Math.round(this.lastWord - this.firstWord) : undefined;
    if (kind !== 'answer') this.lastWord = 0;
    this.set({ state: 'thinking', heard: '', notice: '', retry: false, ...(text ? { lines: [...this.view.lines, { who: 'user' as const, text }] } : {}) });
    const ask = { id: this.session.id, turnId: crypto.randomUUID(), kind, text, cut: this.cut || undefined, speechMs: speech, heardMs: this.delay || undefined, seconds: this.view.seconds };
    this.cut = '';
    this.aloud = '';
    if (this.hearsYou) this.open(); else this.shut();
    return this.send(ask, mine, gone, 0);
  }

  private async send(ask: Parameters<typeof askPartner>[0], mine: number, gone: () => boolean, tries: number): Promise<void> {
    // The answer before this one may still be arriving after an interruption; it is saved first.
    await this.inFlight;
    if (gone()) return;
    this.said = '';
    let unsaid = '', all = '', ended = false;
    let speech: Promise<void> = Promise.resolve();
    const say = (s: string) => { speech = speech.then(() => (gone() ? undefined : this.voice(s, mine))); };
    let line = -1;
    const show = () => {
      if (gone()) return;
      const lines = [...this.view.lines];
      if (line < 0) line = lines.push({ who: 'partner', text: all.trim() }) - 1; else lines[line] = { who: 'partner', text: all.trim() };
      this.set({ lines });
    };
    const request = async () => {
      for await (const e of askPartner(ask)) {
        if (e.type === 'done') { ended = e.ended; continue; }
        all += e.text;
        unsaid += e.text;
        if (gone()) continue; // interrupted: let it finish, so it is saved
        show();
        for (let cut = sentenceEnd(unsaid); cut > 0; cut = sentenceEnd(unsaid)) { say(unsaid.slice(0, cut)); unsaid = unsaid.slice(cut); }
      }
    };
    let arrived = () => {};
    this.inFlight = new Promise<void>((r) => { arrived = r; });
    try {
      await this.o.run(request);
    } catch (e) {
      arrived();
      if (gone()) return;
      // Nothing was said yet: once more by itself, then the user decides.
      if (!all && tries < 1 && !/limit|terms|sign|ended/i.test((e as Error).message)) { await new Promise((r) => setTimeout(r, 1_200)); return this.send(ask, mine, gone, tries + 1); }
      this.stopAll();
      this.failed = () => { const again = ++this.turn; this.aloud = ''; this.set({ state: 'thinking', mic: Ears.supported && !this.muted }); if (this.hearsYou) this.open(); void this.send(ask, again, () => this.closed || again !== this.turn, 0); };
      this.set({ state: 'quiet', mic: false, notice: (e as Error).message, retry: true, ...(line >= 0 ? { lines: this.view.lines.slice(0, line) } : {}) });
      return;
    }
    setTimeout(arrived);
    if (gone()) {
      // Paused meanwhile: the words wait to be heard.
      if (this.dropped.has(mine) || !all.trim() || this.closed) return;
      const lines = [...this.view.lines];
      if (line >= 0 && lines[line]?.who === 'partner') lines[line] = { who: 'partner', text: all.trim() };
      else if (line < 0 && lines[lines.length - 1]?.who === 'user') lines.push({ who: 'partner', text: all.trim() });
      this.set({ lines });
      return;
    }
    if (unsaid.trim()) say(unsaid);
    await speech;
    if (gone()) return;
    if (ended) { this.ended = true; this.stopAll(); this.set({ state: 'ended', mic: false }); return; }
    this.next();
  }

  /** The page goes away or the user ends the conversation. */
  close(): void {
    this.turn++;
    this.stopAll();
    clearInterval(this.clock);
    this.closed = true;
  }
}
