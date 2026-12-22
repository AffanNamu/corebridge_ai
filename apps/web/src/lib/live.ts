'use client';

import type { ImageAttachment } from './attachments';
import { DictationBuffer } from './dictation';
import { ACCENTS, accentsFor, speechChoice } from './speech';
import { askLive, type Visual } from './visual';

// ARO Live: talking with ARO, with or without the camera. Same rules as the app (apps/mobile/lib/core/services/live_talk.dart):
// it listens until the user stops talking, asks ARO, says the answer, and listens again. It never listens while it speaks.

/* eslint-disable @typescript-eslint/no-explicit-any */
export type LiveState = 'quiet' | 'listening' | 'thinking' | 'speaking';
export interface LiveView {
  state: LiveState; heard: string; answer: string; notice: string; mic: boolean; projectId: string | null; category: string; visual: Visual | null;
  /** The camera has just gone on, and ARO is about to say what it sees. */
  firstLook: boolean;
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
  if (lang === 'pcm' || (!lang && speechChoice().language === 'pcm')) return 'en-NG';
  return !lang || own.toLowerCase().startsWith(lang.toLowerCase()) ? own : { en: 'en-US', ar: 'ar-SA', zh: 'zh-CN', pt: 'pt-BR' }[lang] ?? lang;
}

/** How something is said, and what happens at the first sound and at every word (not every voice tells its words). */
export interface Voicing { voice?: 'female' | 'male'; rate?: number; onStart?: () => void; onWord?: (char: number) => void }

/** The device's own voice: it starts at once. Who speaks is the user's choice, unless `how` names somebody. */
export class Mouth {
  private done: (() => void) | null = null;

  static get supported(): boolean { return typeof window !== 'undefined' && 'speechSynthesis' in window; }

  /** Says it and returns when it has been said or stopped; false when there is no voice for the language. */
  async say(text: string, lang: string, how: Voicing = {}): Promise<boolean> {
    const words = text.replace(/[*_#`]/g, '').trim();
    if (!words) return true;
    if (!Mouth.supported) return false;
    const who = how.voice ?? chosenKind();
    const voice = await pickVoice(lang, who, how.voice ? [] : accentsFor(lang));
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
export async function chosenVoice(lang: string): Promise<SpeechSynthesisVoice | null> {
  return Mouth.supported ? (await pickVoice(lang, chosenKind(), accentsFor(lang))) || null : null;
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

export class LiveTalk {
  view: LiveView;
  /** A still picture from the camera, or null when it is off. */
  picture: (() => ImageAttachment | null) | null = null;
  private said: { role: 'user' | 'aro'; text: string }[] = [];
  private turn = 0;
  private closed = false;
  private looking = false;
  private pauseTimer?: ReturnType<typeof setTimeout>;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private abort: AbortController | null = null;

  constructor(
    private onChange: (v: LiveView) => void,
    /** Runs a request; the page shows the terms first when they have not been accepted. */
    private run: (request: () => Promise<void>) => Promise<void>, projectId: string | null = null,
    private ears = new Ears(), private mouth = new Mouth(), private pauseMs = 1_200, private idleMs = 120_000,
  ) {
    this.view = { state: 'quiet', heard: '', answer: '', notice: '', mic: false, projectId, category: '', visual: null, firstLook: false };
  }

  private set(change: Partial<LiveView>): void {
    if (this.closed) return;
    this.view = { ...this.view, ...change };
    this.onChange(this.view);
  }

  get busy(): boolean { return this.view.state === 'thinking' || this.view.state === 'speaking'; }
  /** Nobody is talking. */
  get mayLook(): boolean { return !this.busy && !this.looking && !this.view.heard && !this.closed; }

  listen(): void {
    if (this.closed) return;
    if (!Ears.supported) return this.set({ state: 'quiet', heard: '', mic: false });
    this.set({ mic: true, state: 'listening', heard: '' });
    this.rest();
    this.ears.start((text) => {
      if (this.view.state !== 'listening') return;
      this.set({ heard: text, notice: '' });
      clearTimeout(this.idleTimer);
      clearTimeout(this.pauseTimer);
      this.pauseTimer = setTimeout(() => this.finish(), pauseFor(text, this.pauseMs));
    }, () => this.set({ state: 'quiet', mic: false, notice: 'ARO can’t hear you. Allow the microphone for this site.' }));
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
    if (this.view.mic) this.mute(); else if (this.busy) this.set({ mic: true }); else this.listen();
  }

  finish(): void {
    clearTimeout(this.pauseTimer);
    const text = this.view.heard.trim();
    if (this.view.state === 'listening' && text) void this.ask(text);
  }

  /** Stops ARO in the middle of an answer and listens again. */
  interrupt(): void {
    if (!this.busy) return this.finish();
    this.turn++;
    this.abort?.abort();
    if (this.view.answer) this.remember('aro', this.view.answer);
    this.mouth.stop();
    this.next();
  }

  private next(): void { if (this.view.mic) this.listen(); else this.set({ state: 'quiet', heard: '' }); }
  private remember(role: 'user' | 'aro', text: string): void { this.said = [...this.said, { role, text }].slice(-12); }

  ask(text: string): Promise<void> { return this.request(text, false); }
  /** `first`: the camera has just gone on, so ARO speaks first, as in a call. The user can talk at any time, and then they go first. */
  look(first = false): Promise<void> { return this.mayLook ? this.request('', true, first) : Promise.resolve(); }

  private async request(text: string, watching: boolean, first = false): Promise<void> {
    if (this.closed || this.busy || (watching && this.looking)) return;
    const mine = ++this.turn;
    const gone = () => this.closed || mine !== this.turn;
    clearTimeout(this.pauseTimer);
    clearTimeout(this.idleTimer);
    // While it looks it goes on listening: the user may be about to say something.
    if (watching) { this.looking = true; if (first) this.set({ firstLook: true }); }
    else { this.set({ heard: text, answer: '', notice: '', state: 'thinking' }); this.ears.stop(); }
    const abort = this.abort = new AbortController();
    let lang = '', written = '', unsaid = '', dumb = false, work = !!this.view.projectId && !watching;
    let speech: Promise<void> = Promise.resolve();
    const say = (sentence: string) => {
      speech = speech.then(async () => {
        if (gone() || dumb) return;
        if (this.view.state !== 'speaking') this.set({ state: 'speaking' });
        dumb = !(await this.mouth.say(sentence, lang));
      });
    };
    const turnId = crypto.randomUUID();
    const request = async () => {
      const photo = this.picture?.() ?? null;
      if (watching && !photo) return;
      const ask = { id: this.view.projectId ?? undefined, turnId, message: text, images: photo ? [photo] : [], taken: 'live' as const, signal: abort.signal, said: this.said, watching, first, lang: navigator.language };
      for await (const e of askLive(ask)) {
        if (gone()) return;
        if (e.type === 'live') {
          lang = e.lang ?? '';
          if (e.mode === 'work') { work = true; this.set({ category: e.category ?? '' }); }
        } else if (e.type === 'project') this.set({ projectId: e.id });
        else if (e.type === 'say') {
          if (watching && !this.busy) {
            if (this.view.heard) return abort.abort(); // the user began to talk: they go first
            this.set({ answer: '', state: 'thinking' });
            this.ears.stop();
          }
          written += e.text;
          this.set({ answer: written });
          if (work) continue; // in a project the answer is checked first, then said
          unsaid += e.text;
          for (let cut = sentenceEnd(unsaid); cut > 0; cut = sentenceEnd(unsaid)) { say(unsaid.slice(0, cut)); unsaid = unsaid.slice(cut); }
        } else if (e.type === 'result') {
          this.set({ visual: e.visual });
          lang = e.spoken?.lang ?? lang;
          say(e.spoken?.text || written);
        }
      }
    };
    try {
      await this.run(request);
      if (gone()) return;
      if (unsaid.trim()) say(unsaid);
      await speech;
      if (gone()) return;
      if (!watching) this.remember('user', text);
      if (written.trim()) this.remember('aro', written.trim());
      if (dumb) this.set({ notice: 'This device has no voice for this language, so ARO writes.' });
    } catch (e) {
      await speech;
      if (!gone() && (!watching || first)) this.set({ notice: (e as Error).message });
    } finally {
      if (watching) { this.looking = false; if (first) this.set({ firstLook: false }); }
      if (!gone()) {
        if (this.busy) {
          const { notice } = this.view;
          this.next();
          if (notice) this.set({ notice });
        } else if (this.view.state === 'listening') this.rest();
      }
    }
  }

  /** Everything off, for instance when the user goes to another tab. */
  sleep(): void {
    this.turn++;
    this.abort?.abort();
    this.looking = false;
    clearTimeout(this.pauseTimer);
    clearTimeout(this.idleTimer);
    this.ears.stop();
    this.mouth.stop();
    this.set({ mic: false, state: 'quiet', heard: '', firstLook: false });
  }

  close(): void { this.sleep(); this.closed = true; }
}
