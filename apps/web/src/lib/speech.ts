// How ARO speaks and which language it uses: who the voice is, its accent in English, and Nigerian Pidgin everywhere
// (docs/PIDGIN.md). The same choice the app has; the value here is for code outside the components.

export interface SpeechChoice { who: 'auto' | 'woman' | 'man'; /** A country whose English the voice has ("NG"); empty for the device's own. */ accent: string; language: 'auto' | 'pcm' }
export const NO_CHOICE: SpeechChoice = { who: 'auto', accent: '', language: 'auto' };

export function parseSpeech(v: unknown): SpeechChoice {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return {
    who: o.who === 'woman' || o.who === 'man' ? o.who : 'auto',
    accent: typeof o.accent === 'string' && /^[A-Z]{2}$/.test(o.accent) ? o.accent : '',
    language: o.language === 'pcm' ? 'pcm' : 'auto',
  };
}

let current = NO_CHOICE;
export const speechChoice = (): SpeechChoice => current;
export const setSpeechChoice = (c: SpeechChoice): void => { current = c; };

/** What a request needs so that ARO answers in the chosen language. */
export const answerIn = (): { answer_in?: 'pcm' } => (current.language === 'pcm' ? { answer_in: 'pcm' } : {});

/** What ARO Voice (read aloud) needs. It has American and British voices. */
export const toVoice = (): Record<string, string> => ({
  ...(current.who === 'auto' ? {} : { gender: current.who === 'woman' ? 'female' : 'male' }), ...(current.accent ? { accent: current.accent } : {}), ...answerIn(),
});

export const ACCENTS: Record<string, string> = {
  NG: 'Nigerian', GH: 'Ghanaian', KE: 'Kenyan', TZ: 'Tanzanian', ZA: 'South African', GB: 'British', US: 'American', IE: 'Irish',
  AU: 'Australian', NZ: 'New Zealand', CA: 'Canadian', IN: 'Indian', SG: 'Singaporean', PH: 'Filipino', HK: 'Hong Kong',
};
/** The countries whose English comes closest, best first. Few devices have a Pidgin voice; an African one says it best. */
export const accentsFor = (lang: string, accent = current.accent): string[] => [...(accent ? [accent] : []), ...(lang === 'pcm' ? ['NG', 'GH', 'KE', 'TZ', 'ZA'] : [])];
