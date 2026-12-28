// How ARO speaks and which languages it uses, the same choices the app has (docs/LANGUAGES.md). Four of them, and none ever changes
// another: the language of the website's own texts, the one ARO answers in, the one it listens for, and the voice with its accent.
// The value here is for code outside the components.

/** The languages ARO can be set to answer in, by their own names: the server's list (ANSWER_LANGUAGES in _shared/languages.ts). */
export const ANSWERS: Record<string, string> = {
  en: 'English',
  pcm: 'Naijá (Pidgin)',
  fr: 'Français',
  es: 'Español',
  pt: 'Português',
  de: 'Deutsch',
  ar: 'العربية',
  hi: 'हिन्दी',
  zh: '中文',
};
/** The languages of the menus. */
export const APP_LANGUAGES: Record<string, string> = { en: 'English', pcm: 'Naijá (Pidgin)' };

export interface SpeechChoice {
  who: 'auto' | 'woman' | 'man';
  /** A country whose English the voice has ("NG"), or XF (African) or XS (Asian); empty for the device's own. */
  accent: string;
  /** The texts of the website: one of APP_LANGUAGES. */
  app: string;
  /** What ARO writes and says: one of ANSWERS, or empty for the language of the message. */
  answer: string;
  /** What ARO listens for: one of ANSWERS, or empty for the language it answers in, else the browser's. */
  hear: string;
}
export const NO_CHOICE: SpeechChoice = { who: 'auto', accent: '', app: 'en', answer: '', hear: '' };

export function parseSpeech(v: unknown): SpeechChoice {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  // Earlier versions had one switch for everything.
  const before = !('app' in o) && o.language === 'pcm';
  const known = (x: unknown, names: Record<string, string>, other: string) => (typeof x === 'string' && Object.hasOwn(names, x) ? x : other);
  return {
    who: o.who === 'woman' || o.who === 'man' ? o.who : 'auto',
    accent: typeof o.accent === 'string' && /^[A-Z]{2}$/.test(o.accent) ? o.accent : '',
    app: known(o.app, APP_LANGUAGES, before ? 'pcm' : 'en'), answer: known(o.answer, ANSWERS, before ? 'pcm' : ''), hear: known(o.hear, ANSWERS, ''),
  };
}
/** To keep; `language` is what earlier versions read. */
export const savedSpeech = (c: SpeechChoice): Record<string, string> => ({ ...c, language: c.app === 'pcm' && c.answer === 'pcm' ? 'pcm' : 'auto' });

let current = NO_CHOICE;
export const speechChoice = (): SpeechChoice => current;
export const setSpeechChoice = (c: SpeechChoice): void => { current = c; };
/** The language to listen for; empty for the browser's own. */
export const listensFor = (): string => current.hear || current.answer;

/** What a request needs so that ARO answers in the chosen language. */
export const answerIn = (): { answer_in?: string } => (current.answer ? { answer_in: current.answer } : {});

/** What ARO Voice (read aloud) needs. It has American and British voices. */
export const toVoice = (): Record<string, string> => ({
  ...(current.who === 'auto' ? {} : { gender: current.who === 'woman' ? 'female' : 'male' }), ...(current.accent ? { accent: current.accent } : {}), ...answerIn(),
});

/** "African" and "Asian" mean the nearest one the device has. The codes are free for own use in ISO 3166. */
export const GROUPS: Record<string, string[]> = { XF: ['NG', 'GH', 'KE', 'TZ', 'ZA'], XS: ['IN', 'SG', 'PH', 'HK', 'MY', 'PK', 'BD', 'LK'] };
export const ACCENTS: Record<string, string> = {
  XF: 'African', XS: 'Asian',
  NG: 'Nigerian', GH: 'Ghanaian', KE: 'Kenyan', TZ: 'Tanzanian', ZA: 'South African',
  IN: 'Indian', SG: 'Singaporean', PH: 'Filipino', HK: 'Hong Kong', MY: 'Malaysian', PK: 'Pakistani', BD: 'Bangladeshi', LK: 'Sri Lankan',
  GB: 'British', US: 'American', IE: 'Irish', AU: 'Australian', NZ: 'New Zealand', CA: 'Canadian',
};
/** The countries whose English comes closest, best first. Few devices have a Pidgin voice; an African one says it best. */
export const accentsFor = (lang: string, accent = current.accent): string[] => [...new Set([...(accent ? GROUPS[accent] ?? [accent] : []), ...(lang === 'pcm' ? GROUPS.XF! : [])])];
