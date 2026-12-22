// ARO Voice 1.0: text to speech with Kokoro-82M (Apache-2.0) on the sandbox's CPUs, every voice watermarked with
// AudioSeal (infra/sandbox/handler.py, modes "speech" and "detect_voice", and `voiceover` on video renders).
//
// This module decides WHAT is said and BY WHICH voice: the voice catalogue, the language of a text (only languages
// with a real ARO voice are spoken; anything else is refused honestly instead of being read with the wrong accent),
// markdown turned into speakable text, and voice-over scripts fitted to a video's length.
//
// Switched on with ARO_VOICE=on (Supabase secrets) once the sandbox endpoint runs an image with the voice models.

import { isPidgin } from './languages.ts';

export type VoiceLang = 'en-us' | 'en-gb' | 'es' | 'fr' | 'hi' | 'it' | 'pt-br' | 'zh';

export interface VoiceInfo {
  id: string;
  lang: VoiceLang;
  gender: 'female' | 'male';
  /** A short name for pickers ("Heart", "George"). */
  name: string;
  /** Kokoro's own quality grade for the voice (A best .. D); pickers show the better ones first. */
  grade: string;
}

export const LANGUAGE_NAMES: Record<VoiceLang, string> = {
  'en-us': 'English (US)', 'en-gb': 'English (UK)', es: 'Spanish', fr: 'French', hi: 'Hindi', it: 'Italian',
  'pt-br': 'Portuguese (Brazil)', zh: 'Mandarin Chinese',
};

const LANG_OF: Record<string, VoiceLang> = { a: 'en-us', b: 'en-gb', e: 'es', f: 'fr', h: 'hi', i: 'it', p: 'pt-br', z: 'zh' };

// Every voice in the sandbox image (infra/sandbox/image/fetch_voice.py), with Kokoro's published grades.
const GRADES: Record<string, string> = {
  af_heart: 'A', af_bella: 'A-', af_nicole: 'B-', af_aoede: 'C+', af_kore: 'C+', af_sarah: 'C+', af_alloy: 'C', af_nova: 'C',
  af_sky: 'C-', af_jessica: 'D', af_river: 'D', am_fenrir: 'C+', am_michael: 'C+', am_puck: 'C+', am_echo: 'D', am_eric: 'D',
  am_liam: 'D', am_onyx: 'D', am_santa: 'D-', am_adam: 'F+', bf_emma: 'B-', bf_isabella: 'C', bf_alice: 'D', bf_lily: 'D',
  bm_george: 'C', bm_fable: 'C', bm_lewis: 'D+', bm_daniel: 'D', ef_dora: 'C', em_alex: 'C', em_santa: 'C', ff_siwis: 'B-',
  hf_alpha: 'C', hf_beta: 'C', hm_omega: 'C', hm_psi: 'C', if_sara: 'C', im_nicola: 'C', pf_dora: 'C', pm_alex: 'C',
  pm_santa: 'C', zf_xiaobei: 'D', zf_xiaoni: 'D', zf_xiaoxiao: 'D', zf_xiaoyi: 'D', zm_yunjian: 'D', zm_yunxi: 'D',
  zm_yunxia: 'D', zm_yunyang: 'D',
};

const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const VOICES: VoiceInfo[] = Object.entries(GRADES).map(([id, grade]) => ({
  id, grade, lang: LANG_OF[id[0]], gender: id[1] === 'f' ? 'female' : 'male', name: titleCase(id.slice(3)),
}));

const VOICE_IDS = new Set(VOICES.map((v) => v.id));

/** The best-sounding voice of each language and gender (Kokoro's grades). */
export const DEFAULT_VOICES: Record<VoiceLang, { female: string; male: string }> = {
  'en-us': { female: 'af_heart', male: 'am_michael' },
  'en-gb': { female: 'bf_emma', male: 'bm_george' },
  es: { female: 'ef_dora', male: 'em_alex' },
  fr: { female: 'ff_siwis', male: 'ff_siwis' }, // Kokoro has one French voice
  hi: { female: 'hf_alpha', male: 'hm_omega' },
  it: { female: 'if_sara', male: 'im_nicola' },
  'pt-br': { female: 'pf_dora', male: 'pm_alex' },
  zh: { female: 'zf_xiaoxiao', male: 'zm_yunxi' },
};

export const isVoice = (id: unknown): id is string => typeof id === 'string' && VOICE_IDS.has(id);
export const voiceLang = (id: string): VoiceLang => LANG_OF[id[0]];

/** ARO Voice is on: the sandbox endpoint runs an image with the voice models (ARO_VOICE=on). */
export function voiceEnabled(env: (name: string) => string | undefined): boolean {
  return /^(on|true|1|yes)$/i.test(env('ARO_VOICE')?.trim() ?? '') && !!env('SANDBOX_URL')?.trim();
}

/** The request asks for spoken words: a voice-over, narration, a narrator, a voiced video. */
export const WANTS_VOICE =
  /\b(voice[- ]?over|voiced|narrat\w*|spoken|speaking|with (a |an )?(voice|narrator|vo)\b|(male|female|man'?s|woman'?s|deep|calm|warm) voice\b|talking|read (it |this )?(out|aloud)|audio description)/i;

export function wantsVoiceover(text: string): boolean {
  return WANTS_VOICE.test(text) && !/\b(no|without)\s+(a\s+)?(voice|narration|voice[- ]?over)\b/i.test(text);
}

/** "a male voice", "female narrator", "British voice", "in French": the voice asked for, if any. */
export function voiceHints(text: string): { gender?: 'female' | 'male'; lang?: VoiceLang } {
  const t = text.toLowerCase();
  const gender = /\b(male|man'?s?|deep|masculine)\s+(voice|narrat\w*|vo|voice[- ]?over)\b|\bnarrated by a man\b/.test(t)
    ? 'male'
    : /\b(female|woman'?s?|feminine)\s+(voice|narrat\w*|vo|voice[- ]?over)\b|\bnarrated by a woman\b/.test(t) ? 'female' : undefined;
  const lang: VoiceLang | undefined = /\b(british|uk|english accent)\b/.test(t) ? 'en-gb'
    : /\b(american|us) (voice|accent|english)\b/.test(t) ? 'en-us'
    : /\bin (french|français)\b/.test(t) ? 'fr'
    : /\bin (spanish|español)\b/.test(t) ? 'es'
    : /\bin (italian|italiano)\b/.test(t) ? 'it'
    : /\bin (portuguese|português)\b/.test(t) ? 'pt-br'
    : /\bin (hindi)\b/.test(t) ? 'hi'
    : /\bin (chinese|mandarin)\b/.test(t) ? 'zh'
    : undefined;
  return { ...(gender ? { gender } : {}), ...(lang ? { lang } : {}) };
}

// Common words that tell Latin-script languages apart. Hausa, Yoruba, Igbo, Fulfulde and Swahili are recognised so
// they are NOT read with a European voice (there is no ARO voice for them yet; phase 2 adds them).
const STOPWORDS: Record<string, string[]> = {
  en: ['the', 'and', 'is', 'of', 'to', 'you', 'that', 'it', 'for', 'with', 'this', 'are', 'was', 'have', 'on', 'what', 'your'],
  fr: ['le', 'la', 'les', 'et', 'est', 'des', 'une', 'pour', 'vous', 'que', 'dans', 'avec', 'pas', 'sur', 'nous', 'du', 'au'],
  es: ['el', 'los', 'las', 'y', 'es', 'una', 'para', 'que', 'con', 'por', 'del', 'como', 'pero', 'muy', 'está', 'esta', 'son'],
  it: ['il', 'che', 'di', 'è', 'per', 'una', 'con', 'sono', 'gli', 'della', 'non', 'questo', 'anche', 'come', 'nel', 'alla'],
  pt: ['o', 'os', 'é', 'uma', 'para', 'que', 'com', 'não', 'do', 'da', 'você', 'em', 'um', 'mais', 'como', 'muito', 'isso'],
  ha: ['da', 'na', 'ta', 'ya', 'ba', 'ne', 'ce', 'kuma', 'wannan', 'ina', 'sannu', 'shi', 'ita', 'mai', 'zuwa', 'yadda', 'gode'],
  yo: ['ni', 'ti', 'si', 'won', 'mo', 'kan', 'fun', 'ati', 'pe', 'naa', 'yii', 'bawo', 'ẹ', 'ọ'],
  ig: ['na', 'ka', 'nke', 'ndị', 'gị', 'm', 'bụ', 'ya', 'ha', 'anyị', 'kedu', 'maka', 'dị'],
  sw: ['na', 'ya', 'wa', 'kwa', 'ni', 'za', 'katika', 'hii', 'kuwa', 'sana', 'habari', 'asante', 'yako'],
};
const UNSUPPORTED_LETTERS = /[ɓɗƙƴẹọṣịụṅ]/i;

/** The ARO voice language of `text`, or null when it is in a language ARO can't speak yet (or has no words). */
export function speechLanguage(text: string): VoiceLang | null {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length < 2) return null;
  const count = (re: RegExp) => (text.match(re) ?? []).length;
  const han = count(/\p{Script=Han}/gu);
  const deva = count(/\p{Script=Devanagari}/gu);
  const latin = count(/\p{Script=Latin}/gu);
  if (han / letters.length > 0.3) return 'zh';
  if (deva / letters.length > 0.3) return 'hi';
  if (latin / letters.length < 0.6) return null; // Arabic, Cyrillic, Ethiopic, Japanese kana, ... : no voice yet
  if (UNSUPPORTED_LETTERS.test(text)) return null;
  // Pidgin's "di", "e" and "na" look like Italian or Hausa; an English voice says it best until ARO has its own.
  if (isPidgin(text)) return 'en-us';
  const words = text.toLowerCase().match(/[\p{L}']+/gu) ?? [];
  const scores: Record<string, number> = {};
  for (const [lang, list] of Object.entries(STOPWORDS)) {
    const set = new Set(list);
    scores[lang] = words.reduce((n, w) => n + (set.has(w) ? 1 : 0), 0);
  }
  const best = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
  if (!best || best[1] === 0) return words.length ? 'en-us' : null; // names, single words: English reads them best
  const map: Record<string, VoiceLang | null> = { en: 'en-us', fr: 'fr', es: 'es', it: 'it', pt: 'pt-br', ha: null, yo: null, ig: null, sw: null };
  // English wins ties: short texts share words like "a", "o", "e".
  if (best[0] !== 'en' && scores.en >= best[1]) return 'en-us';
  return map[best[0]] ?? null;
}

/** The voice to use: the one asked for if it exists, else the best voice for the language (and gender) of the text. */
export function pickVoice(text: string, opts: { voice?: unknown; gender?: unknown; lang?: VoiceLang; accent?: unknown } = {}): string | null {
  if (isVoice(opts.voice)) return opts.voice;
  const lang = opts.lang ?? speechLanguage(text);
  if (!lang) return null;
  const gender = opts.gender === 'male' ? 'male' : 'female';
  // The accent chosen in Settings, where ARO Voice has it.
  return DEFAULT_VOICES[lang === 'en-us' && opts.accent === 'GB' ? 'en-gb' : lang][gender];
}

export const SUPPORTED_LANGUAGES_TEXT =
  'English, Spanish, French, Hindi, Italian, Brazilian Portuguese and Mandarin Chinese';

/** Markdown (a chat answer, a document) as text that sounds right when read aloud. */
export function speechText(markdown: string): string {
  let t = markdown.replace(/\r\n?/g, '\n');
  t = t.replace(/<think>[\s\S]*?<\/think>/g, '');
  t = t.replace(/```[\s\S]*?```/g, '\n(Code block skipped.)\n');
  t = t.replace(/`([^`\n]+)`/g, '$1');
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  t = t.replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1');
  t = t.replace(/https?:\/\/\S+/g, 'a link');
  t = t.replace(/^[ \t]{0,3}#{1,6}[ \t]+(.+)$/gm, '$1.');
  t = t.replace(/^[ \t]*\|?[ \t]*:?-{3,}.*$/gm, ''); // table rules
  t = t.replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_, row: string) => row.split('|').map((c) => c.trim()).filter(Boolean).join(', ') + '.');
  t = t.replace(/^[ \t]*>[ \t]?/gm, '');
  t = t.replace(/^[ \t]*[-*+•][ \t]+/gm, '');
  t = t.replace(/^[ \t]*(\d+)[.)][ \t]+/gm, '$1. ');
  t = t.replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/(\*|_)([^*_\n]+)\1/g, '$2').replace(/~~(.+?)~~/g, '$1');
  t = t.replace(/^[ \t]*(-{3,}|\*{3,}|_{3,})[ \t]*$/gm, '');
  t = t.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '');
  // Each line ends as a sentence, so lists and headings get a pause instead of running together.
  t = t.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => (/[.!?:;。！？,][)"”’]*$/.test(l) ? l : `${l}.`)).join(' ');
  return t.replace(/\s+/g, ' ').replace(/\.\s*\./g, '.').trim();
}

const UNITS_ALOUD: Record<string, string> = {
  V: 'volts', kV: 'kilovolts', mV: 'millivolts', A: 'amps', mA: 'milliamps', 'µA': 'microamps', 'Ω': 'ohms', 'kΩ': 'kilo-ohms', 'MΩ': 'mega-ohms', W: 'watts', kW: 'kilowatts',
  mW: 'milliwatts', Hz: 'hertz', kHz: 'kilohertz', MHz: 'megahertz', GHz: 'gigahertz', 'µF': 'microfarads', nF: 'nanofarads', pF: 'picofarads', '°C': 'degrees Celsius', '°F': 'degrees Fahrenheit',
  mm: 'millimetres', cm: 'centimetres', kg: 'kilograms', Nm: 'newton metres', psi: 'P S I', bar: 'bar',
};
const UNIT_AFTER_NUMBER = new RegExp(`(\\d)\\s?(${Object.keys(UNITS_ALOUD).sort((a, b) => b.length - a.length).join('|')})(?![\\p{L}\\p{N}])`, 'gu');

/** English: "1.2 V" as "1.2 volts" and "±5%" as "plus or minus 5 percent". Kokoro spells the signs or skips them. */
export function unitsAloud(text: string): string {
  return text.replace(/\u2126/g, 'Ω').replace(/\u03bc/g, 'µ')
    .replace(UNIT_AFTER_NUMBER, (_, n: string, u: string) => `${n} ${UNITS_ALOUD[u]}`)
    .replace(/\s?±\s?/g, ' plus or minus ').replace(/(\d)\s?%/g, '$1 percent').replace(/(^|[\s(])[-−](?=\d)/g, '$1minus ');
}

/** How many words (characters for Chinese) a voice-over can have to fit `seconds` of video at a natural pace. */
export function wordBudget(seconds: number, lang: VoiceLang): number {
  const usable = Math.max(1, seconds - 0.9); // it starts 0.3 s in and stops before the end
  return lang === 'zh' ? Math.floor(usable * 3.8) : Math.floor(usable * (lang === 'hi' ? 2.0 : 2.3));
}

/** The script cut to the budget at a sentence boundary (or a word boundary if one sentence is already too long). */
export function fitScript(text: string, seconds: number, lang: VoiceLang): string {
  const budget = wordBudget(seconds, lang);
  const clean = text.replace(/\s+/g, ' ').trim();
  const size = (s: string) => (lang === 'zh' ? (s.match(/\p{Script=Han}/gu) ?? []).length : s.split(' ').filter(Boolean).length);
  if (size(clean) <= budget) return clean;
  const sentences = clean.match(/[^.!?。！？]+[.!?。！？]+["”’)]*|[^.!?。！？]+$/gu) ?? [clean];
  let out = '';
  for (const s of sentences) {
    const next = `${out} ${s.trim()}`.trim();
    if (size(next) > budget) break;
    out = next;
  }
  if (out) return out;
  if (lang === 'zh') return [...clean].slice(0, budget).join('');
  return `${clean.split(' ').slice(0, budget).join(' ').replace(/[,;:]$/, '')}.`;
}

/** Instructions for writing a voice-over script: in the video's language, within the time, no invented facts. */
export function voiceoverRules(seconds: number, lang: VoiceLang): string {
  const unit = lang === 'zh' ? 'Chinese characters' : 'words';
  return [
    `Voice-over: write the words a narrator says over the video, in ${LANGUAGE_NAMES[lang]}, at most ${wordBudget(seconds, lang)} ${unit}`,
    `(the video is ${seconds} seconds long). Short spoken sentences; it should complement what is on screen, not read it out.`,
    'No stage directions, no speaker names, no quotation marks, no emoji. Never invent facts, figures, prices, dates or names',
    'that are not in the request.',
  ].join(' ');
}

/** Figures in the script that are not in the request (the voice-over must not invent facts). */
export function inventedFigures(script: string, request: string): string[] {
  const norm = (s: string) => s.replace(/[,\s]/g, '');
  const have = new Set((request.match(/\d+(?:[.,]\d+)*/g) ?? []).map(norm));
  return (script.match(/\d+(?:[.,]\d+)*/g) ?? []).filter((f) => !have.has(norm(f)));
}

/** The script with every sentence that states a figure not in the request removed. */
export function dropInventedFigures(script: string, request: string): string {
  const sentences = script.match(/[^.!?。！？]+[.!?。！？]*/gu) ?? [];
  return sentences.filter((s) => !inventedFigures(s, request).length).join(' ').replace(/\s+/g, ' ').trim();
}

export type VoicePlan = { voice: string; lang: VoiceLang } | { none: string };

/** The voice-over a video gets: a voice (and its language), or why it gets none (said in the notes). Null when the
 *  request did not ask for one. `input.voiceover` true or a script, `input.voice` a voice id, both optional. */
export function voicePlan(input: Record<string, any>, brief: string, env?: (name: string) => string | undefined): VoicePlan | null {
  const asked = input.voiceover === true || (typeof input.voiceover === 'string' && input.voiceover.trim() !== '') ||
    (input.voiceover !== false && wantsVoiceover(brief));
  if (!asked) return null;
  if (!env || !voiceEnabled(env)) return { none: 'Voice-over is not switched on yet, so this video has no sound.' };
  const hints = voiceHints(brief);
  const script = typeof input.voiceover === 'string' ? input.voiceover : '';
  const voice = pickVoice(script || brief, { voice: input.voice, gender: input.voice_gender ?? hints.gender, lang: hints.lang });
  if (!voice) return { none: `ARO has no voice for this language yet (it speaks ${SUPPORTED_LANGUAGES_TEXT}), so this video has no voice-over.` };
  return { voice, lang: voiceLang(voice) };
}

/** Cleans a model's voice-over answer: no reasoning, labels, quotes, markdown or stage directions. */
export function cleanScript(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/^\s*(voice[- ]?over|narrator|script|vo)\s*:\s*/gim, '')
    .replace(/[\[(][^\])]{0,60}(music|pause|sfx|sound|beat|scene|cut)[^\])]{0,60}[\])]/gi, '')
    .replace(/[*_#>`]/g, '')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
    .replace(/\s+/g, ' ').trim().replace(/^["“'‘]+|["”'’]+$/g, '').trim();
}

export const VOICEOVER_SYSTEM = 'You write voice-over scripts for short videos made by ARO. Answer with the spoken words only: ' +
  'plain sentences, nothing else.';
