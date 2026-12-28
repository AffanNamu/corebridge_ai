'use client';

import type { ImageAttachment } from './attachments';
import { DictationBuffer } from './dictation';
import { ACCENTS, accentsFor, speechChoice, listensFor } from './speech';
import { afterwards, onlyNods, onlyStop, talkedOver, wordsFrom } from './talk-over';
import { askLive, liveReady, type Visual } from './visual';

// ARO Live: talking with ARO, with or without the camera. Same rules as the app (apps/mobile/lib/core/services/live_talk.dart):
// it listens until the user stops talking, asks ARO, says the answer, and listens again. The microphone stays on meanwhile:
// when the user talks, ARO is quiet at once, hears them out, and answers what they said. Its own voice in the microphone is
// told apart by the words (talk-over.ts).

/* eslint-disable @typescript-eslint/no-explicit-any */
export type LiveState = 'quiet' | 'listening' | 'thinking' | 'speaking';
export interface LiveView {
  state: LiveState; heard: string; answer: string; notice: string; mic: boolean; projectId: string | null; category: string; visual: Visual | null;
  /** The camera has just gone on, and ARO is about to say what it sees. */
  firstLook: boolean;
  /** The user can just talk while ARO thinks or speaks. */
  hearsYou: boolean;
}

/** The browser's speech recognition (Chrome, Edge, Safari); it starts again by itself after its own pauses. */
export class Ears {
  private rec: any = null;
  private wanted = false;
  private words = new DictationBuffer();

  static get supported(): boolean { return typeof window !== 'undefined' && !!((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition); }

  start(onText: (all: string) => void, onRefused: () => void, lang = ''): void {
    this.stop();
    this.words.reset();
    this.wanted = true;
    const listen = (session: number) => {
      const r = new ((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition)();
      r.continuous = true;
      r.interimResults = true;
      r.lang = hearIn(lang);
      r.onresult = (ev: any) => {
        if (!this.wanted || this.rec !== r) return;
        let heard = '';
        for (let i = 0; i < ev.results.length; i++) heard += ` ${ev.results[i][0].transcript}`;
        const all = this.words.result(session, heard);
        if (all) onText(all);
      };
      r.onerror = (ev: any) => { if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') { this.stop(); onRefused(); } };
      r.onend = () => { if (this.wanted && this.rec === r) setTimeout(() => { if (this.wanted && this.rec === r) listen(this.words.nextSession()); }, 150); };
      this.rec = r;
      try { r.start(); } catch { /* it is still ending: onend starts it again */ }
    };
    listen(this.words.session);
  }

  stop(): void {
    this.wanted = false;
    const r = this.rec;
    this.rec = null;
    r?.abort?.();
  }
}

/** The language to listen in: the browser's own kind of it when it is the same language. */
export function hearIn(lang: string): string {
  const own = navigator.language || 'en-US';
  // No browser has Pidgin itself; Nigerian English hears it best.
  const want = lang || listensFor();
  if (want === 'pcm') return 'en-NG';
  return !want || own.toLowerCase().startsWith(want.toLowerCase()) ? own : { en: 'en-US', ar: 'ar-SA', zh: 'zh-CN', pt: 'pt-BR', fr: 'fr-FR', es: 'es-ES', de: 'de-DE', hi: 'hi-IN' }[want] ?? want;
}

/** How something is said, and what happens at the first sound and at every word (not every voice tells its words). */
export interface Voicing { voice?: 'female' | 'male'; rate?: number; onStart?: () => void; onWord?: (char: number) => void }

/** The device's own voice: it starts at once. Who speaks is the user's choice, unless `how` names somebody. */
export class Mouth {
  private done: (() => void) | null = null;

  static get supported(): boolean { return typeof window !== 'undefined' && 'speechSynthesis' in window; }

  /** Says it and returns when it has been said or stopped; false when there is no voice for the language. The accent is always
   *  the user's choice, also for somebody else's voice. */
  async say(text: string, lang: string, how: Voicing = {}): Promise<boolean> {
    const words = text.replace(/[*_#`]/g, '').trim();
    if (!words) return true;
    if (!Mouth.supported) return false;
    const who = how.voice ?? chosenKind();
    const voice = await pickVoice(lang, who, accentsFor(lang));
    if (voice === false) return false;
    return new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(words);
      if (voice) { u.voice = voice; u.lang = voice.lang; } else if (lang) u.lang = hearIn(lang);
      if (how.rate) u.rate = how.rate;
      // No voice of the right kind: at least a lower or a higher one.
      if (who && kindOf(voice?.name ?? '') !== who) u.pitch = who === 'male' ? 0.75 : 1.15;
      if (how.onStart) u.onstart = how.onStart;
      if (how.onWord) u.onboundary = (e) => { if (e.name !== 'sentence') how.onWord!(e.charIndex); };
      // An engine that never answers must not hold up the talk.
      const late = setTimeout(() => { speechSynthesis.cancel(); end(); }, 6_000 + words.length * 200);
      const end = () => { clearTimeout(late); this.done = null; resolve(true); };
      this.done = end;
      u.onend = end;
      u.onerror = end;
      speechSynthesis.speak(u);
    });
  }

  stop(): void {
    if (Mouth.supported) speechSynthesis.cancel();
    this.done?.();
  }
}

const WOMEN = /female|samantha|victoria|karen|moira|tessa|fiona|allison|ava|susan|zira|hazel|heera|aria|jenny|michelle|sonia|libby|natasha|clara|emma|google us english|am[eé]lie|audrey|hortense|denise|helena|laura|elvira|m[oó]nica|paulina|anna|katja|hedda|alice|elsa|luciana|joana|francisca|milena|irina|svetlana|kyoko|nanami|yuna|tingting|ting-ting|xiaoxiao|zuri|ezinne|salma|hoda|laila|zariyah|swara|lekha|asilia|imani|leah/i;
const MEN = /\bmale|daniel|alex\b|fred|david|mark\b|george|james|ryan|guy\b|davis|christopher|william|thomas|paul\b|henri|claude|jorge|diego|pablo|[aá]lvaro|stefan|conrad|luca|cosimo|felipe|yuri|pavel|dmitry|maged|naayf|hamed|shakir|abeo|chilemba|rafiki|madhur|keita|yunxi|elimu|luke\b/i;
export const kindOf = (name: string): 'female' | 'male' | null => (WOMEN.test(name) ? 'female' : MEN.test(name) ? 'male' : null);

const chosenKind = (): 'female' | 'male' | undefined => ({ auto: undefined, woman: 'female' as const, man: 'male' as const })[speechChoice().who];
export const countryOf = (v: { lang: string }): string => /[-_]([A-Za-z]{2})$/.exec(v.lang)?.[1]?.toUpperCase() ?? '';

/** The voice the user's choice gives for a language; null when the browser decides or has none. */
export async function chosenVoice(lang: string, kind = chosenKind()): Promise<SpeechSynthesisVoice | null> {
  return Mouth.supported ? (await pickVoice(lang, kind, accentsFor(lang))) || null : null;
}

/** The countries of the English voices here, best known first. */
export async function englishAccents(): Promise<string[]> {
  if (!Mouth.supported) return [];
  const have = new Set((await allVoices()).filter((v) => /^en/i.test(v.lang)).map(countryOf));
  return Object.keys(ACCENTS).filter((c) => have.has(c));
}

async function allVoices(): Promise<SpeechSynthesisVoice[]> {
  let voices = speechSynthesis.getVoices();
  if (!voices.length) {
    // Chrome loads them on first use.
    await new Promise<void>((r) => { const t = setTimeout(r, 1_000); speechSynthesis.addEventListener('voiceschanged', () => { clearTimeout(t); r(); }, { once: true }); });
    voices = speechSynthesis.getVoices();
  }
  return voices;
}

/** null: let the browser choose. false: it has voices, but none for this language. `accents`: countries, best first. */
async function pickVoice(lang: string, kind?: 'female' | 'male', accents: string[] = []): Promise<SpeechSynthesisVoice | null | false> {
  const voices = await allVoices();
  if (!voices.length) return null;
  const own = navigator.language || 'en-US';
  // Pidgin is read by an English voice: devices have none of its own.
  const want = lang === 'pcm' ? 'en' : (lang || own).split('-')[0]!.toLowerCase();
  let same = voices.filter((v) => v.lang.toLowerCase().split(/[-_]/)[0] === want);
  if (!same.length) return false;
  if (want === 'en') {
    // With the wanted accent and of the right kind, else the right accent, else the right kind.
    const near = accents.map((c) => same.filter((v) => countryOf(v) === c)).filter((l) => l.length);
    same = near.find((l) => !kind || l.some((v) => kindOf(v.name) === kind)) ?? near[0] ?? same;
  }
  if (kind) {
    const of = same.filter((v) => kindOf(v.name) === kind);
    const best = of.find((v) => /natural|neural|enhanced|premium/i.test(v.name)) ?? of.find((v) => v.lang.replace('_', '-') === own) ?? of[0];
    if (best) return best;
  }
  return same.find((v) => v.lang.replace('_', '-') === own) ?? same.find((v) => v.default) ?? same[0]!;
}

/** Where the first whole sentence ends, or 0. "3.3" is not an end. */
export function sentenceEnd(s: string): number {
  const m = /[.!?؟।](?=\s)|[。！？]|\n/.exec(s);
  return m ? m.index + m[0].length : 0;
}

/** Somebody who stops at such a word is still thinking. */
const UNFINISHED = /(?:^|\s)(?:and|or|but|so|because|then|also|the|a|an|to|of|with|for|like|um+|uh+|er+|hmm+|well|et|ou|mais|donc|parce que|euh|y|o|pero|porque|und|oder|aber|weil|äh|e|mas|da|ko|amma|saboda|kuma)[,.…]?$/i;
export const pauseFor = (heard: string, normal = 1_500) => (UNFINISHED.test(heard.trim()) ? normal * 2 : normal);

const WHOLE = /[.?!؟।。？！]$/;
const TOO_LATE = 'ARO took too long to answer. Say it again.';

export class LiveTalk {
  view: LiveView;
  /** A still picture from the camera, or null when it is off. */
  picture: (() => ImageAttachment | null) | null = null;
  /** The studio the talk belongs to: ARO then leads it to what that studio makes. */
  studio?: 'electronics';
  private said: { role: 'user' | 'aro'; text: string }[] = [];
  private turn = 0;
  private closed = false;
  private looking = false;
  private pauseTimer?: ReturnType<typeof setTimeout>;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private lateTimer?: ReturnType<typeof setTimeout>;
  private abort: AbortController | null = null;
  private readyAt = -Infinity;

  // The microphone can't stay on while ARO speaks: another language, or a device that hears ARO too badly to tell it apart.
  private deaf = false;
  private otherLanguage = false;
  private misheard = 0;
  /** The user's words begin at this one; before it the browser heard ARO. */
  private from: number | null = null;
  /** The question so far, when the user goes on after a pause. */
  private before = '';
  private asked = '';
  private lastHeard = '';
  /** Everything the voice has said or is saying in this answer, and what was said to the end. */
  private aloud = '';
  private out = '';
  /** ARO stopped in the middle of a sentence, because somebody may be talking. */
  private held: { free: Promise<void>; release: () => void; words: number; timer?: ReturnType<typeof setTimeout> } | null = null;

  constructor(
    private onChange: (v: LiveView) => void,
    /** Runs a request; the page shows the terms first when they have not been accepted. */
    private run: (request: () => Promise<void>) => Promise<void>, projectId: string | null = null,
    private ears = new Ears(), private mouth = new Mouth(), private pauseMs = 950, private idleMs = 120_000,
  ) {
    this.view = { state: 'quiet', heard: '', answer: '', notice: '', mic: false, projectId, category: '', visual: null, firstLook: false, hearsYou: false };
  }

  private set(change: Partial<LiveView>): void {
    if (this.closed) return;
    this.view = { ...this.view, ...change };
    this.view.hearsYou = this.hearsYou;
    this.onChange(this.view);
  }

  get busy(): boolean { return this.view.state === 'thinking' || this.view.state === 'speaking'; }
  private get hearsYou(): boolean { return this.view.mic && !this.deaf && !this.otherLanguage; }
  /** Nobody is talking. */
  get mayLook(): boolean { return !this.busy && !this.looking && !this.view.heard && !this.closed; }

  /** A new listening session. */
  private open(): void {
    this.from = null;
    this.lastHeard = '';
    this.ears.start((text) => this.words(text), () => {
      const talking = this.busy;
      this.set({ ...(talking ? {} : { state: 'quiet' as const }), mic: false, notice: 'ARO can’t hear you. Allow the microphone for this site.' });
    });
  }

  listen(): void {
    if (this.closed) return;
    if (!Ears.supported) return this.set({ state: 'quiet', heard: '', mic: false });
    this.before = '';
    this.set({ mic: true, state: 'listening', heard: '' });
    this.rest();
    if (performance.now() - this.readyAt > 50_000) { this.readyAt = performance.now(); void liveReady(); }
    this.open();
  }

  /** The browser has heard something: `text` is everything since this listening session began. */
  private words(text: string): void {
    this.lastHeard = text;
    if (this.view.state === 'listening') {
      const mine = this.from == null ? text : wordsFrom(text, this.from);
      if (!mine) return;
      this.set({ heard: [this.before, mine].filter(Boolean).join(' '), notice: '' });
      clearTimeout(this.idleTimer);
      return this.waitForEnd();
    }
    if (!this.busy || !this.hearsYou) return;
    if (!this.aloud) {
      // ARO hasn't said anything yet: the user goes on with the question.
      if (!onlyNods(text)) this.giveWay(0, onlyStop(text) ? '' : this.asked);
      return;
    }
    const over = talkedOver(text, this.aloud);
    if (!over) return;
    if (over.sure || (this.held && over.own > this.held.words)) return this.giveWay(over.from, over.stop || this.view.answer ? '' : this.asked);
    if (!this.held) this.hold(over.own);
  }

  /** Two strange words may be the user, or a mistake of the browser: ARO is quiet for a moment and listens. */
  private hold(words: number): void {
    let release = () => {};
    const free = new Promise<void>((r) => { release = r; });
    this.held = { free, release, words };
    this.held.timer = setTimeout(() => {
      const over = talkedOver(this.lastHeard, this.aloud);
      if (over?.last) return this.giveWay(over.from, '');
      // It was ARO's own voice. When that happens again, the microphone goes off while ARO speaks.
      if (++this.misheard >= 2) { this.deaf = true; this.ears.stop(); }
      this.letGo();
    }, 800);
    this.mouth.stop();
  }

  private letGo(): void {
    const held = this.held;
    this.held = null;
    if (held) { clearTimeout(held.timer); held.release(); }
  }

  /** The user talks: ARO stops at once and listens. What it hasn't said is dropped. */
  private giveWay(from: number, before: string): void {
    this.leave(!before);
    this.mouth.stop();
    this.from = from;
    this.before = before;
    this.set({ state: 'listening', notice: '', firstLook: false, heard: [before, wordsFrom(this.lastHeard, from)].filter(Boolean).join(' ') });
    this.waitForEnd();
  }

  /** Ends the answer that is running. ARO remembers what it was asked and how far it came. */
  private leave(keepQuestion = true): void {
    this.turn++;
    this.abort?.abort();
    clearTimeout(this.lateTimer);
    if (keepQuestion && this.asked) this.remember('user', this.asked);
    const spoken = this.aloud.trim();
    if (keepQuestion && spoken) this.remember('aro', this.aloud.length > this.out.length ? `${spoken.replace(/[.!?…]+$/, '')}…` : spoken);
    this.asked = this.aloud = this.out = '';
    this.looking = false;
    this.letGo();
  }

  /** After a finished sentence a shorter pause is enough: when the user goes on after all, their words are added. */
  private waitForEnd(): void {
    clearTimeout(this.pauseTimer);
    const { heard } = this.view;
    this.pauseTimer = setTimeout(() => this.finish(), WHOLE.test(heard) ? this.pauseMs * 0.7 : pauseFor(heard, this.pauseMs));
  }

  private rest(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => { if (this.view.state === 'listening') { this.mute(); this.set({ notice: 'The microphone is off. Click it to go on talking.' }); } }, this.idleMs);
  }

  mute(): void {
    clearTimeout(this.pauseTimer);
    clearTimeout(this.idleTimer);
    this.ears.stop();
    this.set({ mic: false, ...(this.view.state === 'listening' ? { state: 'quiet' as const, heard: '' } : {}) });
  }

  toggleMic(): void {
    if (this.view.mic) return this.mute();
    if (!this.busy) return this.listen();
    this.set({ mic: true });
    if (this.hearsYou) this.open();
  }

  finish(): void {
    clearTimeout(this.pauseTimer);
    const text = this.view.heard.trim();
    if (this.view.state !== 'listening' || !text) return;
    // "Stop", "wait": ARO is quiet, and goes on listening.
    if (this.from != null && onlyStop(text)) return this.listen();
    void this.ask(text);
  }

  /** Stops ARO in the middle of an answer and listens again. */
  interrupt(): void {
    if (!this.busy) return this.finish();
    this.leave();
    this.mouth.stop();
    this.next();
  }

  private next(): void { if (this.view.mic) this.listen(); else this.set({ state: 'quiet', heard: '' }); }
  /** What the user has said so far, for the studio that takes the talk over. */
  get userWords(): string { return this.said.filter((s) => s.role === 'user').map((s) => s.text).join('\n'); }

  private remember(role: 'user' | 'aro', text: string): void { this.said = [...this.said, { role, text }].slice(-12); }

  ask(text: string): Promise<void> { return this.request(text, false); }
  /** `first`: the camera has just gone on, so ARO speaks first, as in a call. The user can talk at any time, and then they go first. */
  look(first = false): Promise<void> { return this.mayLook ? this.request('', true, first) : Promise.resolve(); }

  /** The browser writes down speech in one language. When ARO speaks another one it can't tell their voices apart. */
  private speaksIn(lang: string): void {
    const base = (l: string) => (l === 'pcm' ? 'en' : l.split('-')[0]!.toLowerCase());
    this.otherLanguage = !!lang && base(lang) !== base(listensFor() || navigator.language || 'en');
    if (this.otherLanguage) this.ears.stop();
  }

  private async request(text: string, watching: boolean, first = false): Promise<void> {
    if (this.closed || this.busy || (watching && this.looking)) return;
    const mine = ++this.turn;
    const gone = () => this.closed || mine !== this.turn;
    clearTimeout(this.pauseTimer);
    clearTimeout(this.idleTimer);
    this.asked = text;
    this.aloud = this.out = '';
    this.otherLanguage = false;
    // While it looks it goes on listening: the user may be about to say something.
    if (watching) { this.looking = true; if (first) this.set({ firstLook: true }); }
    else {
      this.set({ heard: text, answer: '', notice: '', state: 'thinking' });
      if (this.hearsYou) this.open(); else this.ears.stop();
    }
    const abort = this.abort = new AbortController();
    let lang = '', written = '', unsaid = '', dumb = false, late = false, work = !!this.view.projectId && !watching;
    let speech: Promise<void> = Promise.resolve();
    const say = (sentence: string) => {
      speech = speech.then(async () => {
        if (gone() || dumb) return;
        this.aloud += `${sentence} `;
        if (this.view.state !== 'speaking') this.set({ state: 'speaking' });
        do {
          await this.held?.free;
          if (gone()) return;
          dumb = !(await this.mouth.say(sentence, lang));
        } while (this.held); // it was quiet for a moment: the same sentence again
        if (!gone()) this.out = this.aloud;
      });
    };
    // Never a long silence: after this the user hears what is wrong.
    const waitAgain = () => {
      clearTimeout(this.lateTimer);
      if (!gone()) this.lateTimer = setTimeout(() => { late = true; abort.abort(); }, work ? 90_000 : 30_000);
    };
    const turnId = crypto.randomUUID();
    const request = async () => {
      const photo = this.picture?.() ?? null;
      if (watching && !photo) return;
      waitAgain();
      const ask = { id: this.view.projectId ?? undefined, turnId, message: text, images: photo ? [photo] : [], taken: 'live' as const, signal: abort.signal, said: this.said, watching, first, lang: navigator.language, studio: this.studio };
      for await (const e of askLive(ask)) {
        if (gone()) return;
        if (e.type === 'live') {
          lang = e.lang ?? '';
          this.speaksIn(lang);
          if (e.mode === 'work') {
            work = true;
            this.set({ category: e.category ?? '' });
            if (e.moment) { say(e.moment); speech = speech.then(() => { if (!gone() && !this.view.answer) this.set({ state: 'thinking' }); }); }
          }
        } else if (e.type === 'project') this.set({ projectId: e.id });
        else if (e.type === 'say') {
          if (watching && !this.busy) {
            if (this.view.heard) return abort.abort(); // the user began to talk: they go first
            this.set({ answer: '', state: 'thinking' });
            if (!this.hearsYou) this.ears.stop();
          }
          written += e.text;
          this.set({ answer: written });
          if (!work) { // in a project the answer is checked first, then said
            unsaid += e.text;
            for (let cut = sentenceEnd(unsaid); cut > 0; cut = sentenceEnd(unsaid)) { say(unsaid.slice(0, cut)); unsaid = unsaid.slice(cut); }
          }
        } else if (e.type === 'result') {
          this.set({ visual: e.visual });
          if (e.spoken?.lang) this.speaksIn(lang = e.spoken.lang);
          say(e.spoken?.text || written);
        }
        waitAgain();
      }
    };
    try {
      await this.run(request);
      clearTimeout(this.lateTimer);
      if (gone()) return;
      if (unsaid.trim()) say(unsaid);
      await speech;
      if (gone()) return;
      if (!watching) this.remember('user', text);
      if (written.trim()) this.remember('aro', written.trim());
      if (dumb) this.set({ notice: 'This device has no voice for this language, so ARO writes.' });
    } catch (e) {
      clearTimeout(this.lateTimer);
      await speech;
      if (!gone() && (!watching || first)) {
        this.set({ notice: late ? TOO_LATE : (e as Error).message });
        // Somebody who isn't looking at the screen must hear it too.
        const { answer } = speechChoice(), pidgin = answer === 'pcm';
        if (!written && !watching && (pidgin || /^en/i.test(answer || navigator.language))) {
          say(pidgin ? 'Abeg no vex, I no fit answer now. Talk am again.' : 'Sorry, I could not answer that. Please say it again.');
          await speech;
        }
      }
    } finally {
      if (watching && !gone()) { this.looking = false; if (first) this.set({ firstLook: false }); }
      if (!gone()) {
        this.asked = '';
        if (this.busy) {
          const { notice } = this.view;
          // "Shall I go on?" - "Yes": the answer may have come before the last word was over.
          const quick = this.hearsYou && this.aloud.trim().endsWith('?') ? afterwards(this.lastHeard, this.aloud) : null;
          this.aloud = this.out = '';
          if (quick?.text) {
            this.from = quick.from;
            this.before = '';
            this.set({ state: 'listening', heard: quick.text });
            this.waitForEnd();
          } else this.next();
          if (notice) this.set({ notice });
        } else if (this.view.state === 'listening' && !this.view.heard) this.rest();
      }
    }
  }

  /** Everything off, for instance when the user goes to another tab. */
  sleep(): void {
    this.leave(this.busy);
    clearTimeout(this.pauseTimer);
    clearTimeout(this.idleTimer);
    this.ears.stop();
    this.mouth.stop();
    this.set({ mic: false, state: 'quiet', heard: '', firstLook: false });
  }

  close(): void { this.sleep(); this.closed = true; }
}
