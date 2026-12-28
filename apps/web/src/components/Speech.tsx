'use client';

import { doc, getDoc, setDoc } from 'firebase/firestore';
import { Check, ChevronDown, Search, Square, Volume2 } from 'lucide-react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/lib/auth';
import { firebase } from '@/lib/firebase';
import { chosenVoice, countryOf, englishAccents, kindOf, Mouth } from '@/lib/live';
import { translatePage } from '@/lib/pidgin';
import { ACCENTS, accentsFor, ANSWERS, APP_LANGUAGES, NO_CHOICE, parseSpeech, savedSpeech, setSpeechChoice, type SpeechChoice } from '@/lib/speech';

const KEY = 'aro-speech';
const SpeechContext = createContext<{ choice: SpeechChoice; choose: (c: SpeechChoice) => void }>({ choice: NO_CHOICE, choose: () => {} });
export const useSpeech = () => useContext(SpeechContext);

/** Holds the choice: saved in this browser and on the account (users/{uid}.speech, shared with the app). */
export function SpeechProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [choice, setChoice] = useState<SpeechChoice>(NO_CHOICE);

  const take = useCallback((c: SpeechChoice) => {
    setSpeechChoice(c);
    setChoice(c);
    try { localStorage.setItem(KEY, JSON.stringify(savedSpeech(c))); } catch { /* Private mode: the account remembers it. */ }
  }, []);

  useEffect(() => {
    try { const c = parseSpeech(JSON.parse(localStorage.getItem(KEY) ?? 'null')); setSpeechChoice(c); setChoice(c); } catch { /* nothing saved */ }
  }, []);

  useEffect(() => {
    if (!user) return;
    let live = true;
    getDoc(doc(firebase().db, 'users', user.uid)).then((snap) => { const remote = snap.data()?.speech; if (live && remote) take(parseSpeech(remote)); }).catch(() => {});
    return () => { live = false; };
  }, [user, take]);

  const pidgin = choice.app === 'pcm';
  useEffect(() => {
    if (!pidgin) return;
    let back: (() => void) | null = null, live = true;
    void import('@/lib/pcm.json').then((m) => { if (live) back = translatePage(m.default as Record<string, string>); });
    return () => { live = false; back?.(); };
  }, [pidgin]);

  const choose = useCallback((c: SpeechChoice) => {
    take(c);
    if (user) setDoc(doc(firebase().db, 'users', user.uid), { speech: savedSpeech(c) }, { merge: true }).catch(() => {});
  }, [user, take]);

  return <SpeechContext.Provider value={{ choice, choose }}>{children}</SpeechContext.Provider>;
}

function Choice<T extends string>({ label, value, options, onPick }: { label: string; value: T; options: [T, string][]; onPick: (v: T) => void }) {
  return (
    <div className="mt-4">
      <p className="text-sm font-semibold text-text-primary">{label}</p>
      <div role="radiogroup" aria-label={label} className="mt-2 flex flex-wrap gap-2">
        {options.map(([id, name]) => (
          <button key={id} type="button" role="radio" aria-checked={value === id} onClick={() => onPick(id)}
            className={`min-h-[40px] rounded-full border px-4 py-1.5 text-sm transition ${value === id ? 'border-accent bg-accent/15 font-semibold text-accent-text' : 'border-border text-text-secondary hover:text-text-primary'}`}>{name}</button>
        ))}
      </div>
    </div>
  );
}

/** The same greeting in every language ARO can be set to. */
const HELLO: Record<string, string> = {
  en: 'Hello! I am ARO. What would you like to do today?', pcm: 'How far! I be ARO. Wetin you want make we do today?',
  fr: 'Bonjour ! Je suis ARO. Que voulez-vous faire aujourd’hui ?', es: '¡Hola! Soy ARO. ¿Qué quieres hacer hoy?',
  pt: 'Olá! Eu sou o ARO. O que você quer fazer hoje?', de: 'Hallo! Ich bin ARO. Was möchtest du heute machen?',
  ar: 'مرحبًا! أنا ARO. ماذا تريد أن تفعل اليوم؟', hi: 'नमस्ते! मैं ARO हूँ। आज आप क्या करना चाहेंगे?', zh: '你好！我是 ARO。今天你想做什么？',
};
/** Their names in English, to find them by. */
const IN_ENGLISH: Record<string, string> = { fr: 'French', es: 'Spanish', pt: 'Portuguese', de: 'German', ar: 'Arabic', hi: 'Hindi', zh: 'Chinese' };

/** One language setting: what it is for and what is chosen; opened, the list with a search. */
function LanguagePick({ id, label, about, names, automatic, value, onPick }: { id: string; label: string; about: string; names: Record<string, string>; automatic?: string; value: string; onPick: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState('');
  const want = find.trim().toLowerCase();
  const found = Object.entries(names).filter(([code, name]) => !want || [name, IN_ENGLISH[code] ?? '', code].some((n) => n.toLowerCase().includes(want)));
  const take = (v: string) => { setOpen(false); setFind(''); if (v !== value) onPick(v); };
  const row = (code: string, name: ReactNode, under: string) => (
    <button key={code || 'auto'} type="button" role="option" aria-selected={value === code} data-testid={`language-${id}-${code || 'auto'}`} onClick={() => take(code)}
      className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm text-text-primary hover:bg-soft">
      <span>{name}{under && <span className="block text-xs text-text-muted">{under}</span>}</span>
      {value === code && <Check size={18} className="text-accent-text" aria-hidden />}
    </button>
  );
  return (
    <div className="border-b border-border py-3 last:border-0">
      <button type="button" aria-expanded={open} data-testid={`language-${id}`} onClick={() => setOpen(!open)} className="flex min-h-[44px] w-full items-center justify-between gap-4 text-left">
        <span><span className="block text-sm font-semibold text-text-primary">{label}</span><span className="block text-xs text-text-muted">{about}</span></span>
        <span className="flex shrink-0 items-center gap-1 text-sm">
          {value ? <span translate="no" className="font-semibold text-accent-text">{names[value]}</span> : <span className="text-text-secondary">Automatic</span>}
          <ChevronDown size={18} className={`text-text-muted transition ${open ? 'rotate-180' : ''}`} aria-hidden />
        </span>
      </button>
      {open && (
        <div className="mt-2">
          {Object.keys(names).length > 5 && (
            <label className="relative block">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" aria-hidden />
              <input autoFocus type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search languages" aria-label="Search languages" className="input !py-2 !pl-9" />
            </label>
          )}
          <div role="listbox" aria-label={label} className="mt-1 max-h-72 overflow-y-auto">
            {automatic && !want && row('', 'Automatic', automatic)}
            {found.map(([code, name]) => row(code, <span translate="no">{name}</span>, IN_ENGLISH[code] ?? ''))}
            {!found.length && <p className="px-3 py-2 text-sm text-text-muted">ARO can’t be set to that language yet.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

/** The website's language, the language ARO answers in, the one it listens for, who speaks and with which accent, each on its own: in Settings and in ARO Live. For a partner in Live Practice only
 *  the accent: whether it is a woman's or a man's voice is decided by who is on the screen. */
export function SpeechPanel({ partner }: { partner?: { name: string; voice: 'female' | 'male'; lang: string } }) {
  const { choice, choose } = useSpeech();
  const [accents, setAccents] = useState<string[]>([]);
  const [limits, setLimits] = useState<string[]>([]);
  const [speaking, setSpeaking] = useState(false);
  const [silent, setSilent] = useState(false);
  const mouth = useRef<Mouth | null>(null);
  const pidgin = partner ? partner.lang === 'pcm' : choice.answer === 'pcm';
  // The accents are those of English voices.
  const english = !!partner || ['', 'en', 'pcm'].includes(choice.answer);
  const who = partner ? (partner.voice === 'female' ? 'woman' : 'man') : choice.who;

  useEffect(() => { mouth.current = new Mouth(); return () => mouth.current?.stop(); }, []);
  useEffect(() => { void englishAccents().then(setAccents); }, []);
  // Said plainly when this device can't do what was chosen.
  useEffect(() => {
    let live = true;
    void chosenVoice(pidgin ? 'pcm' : 'en', partner?.voice).then((v) => {
      if (!live) return;
      const country = v ? countryOf(v) : '', kind = v ? kindOf(v.name) : null;
      setLimits(!v || !english ? [] : [
        ...(pidgin && country !== 'NG' && ACCENTS[country] ? [`This device has no Nigerian voice, so ARO speaks Pidgin with a voice that is ${ACCENTS[country]}.`] : []),
        ...(!pidgin && choice.accent && !accentsFor('en', choice.accent).includes(country)
          ? [`This device has no ${ACCENTS[choice.accent]} voice${ACCENTS[country] ? `, so ARO speaks with one that is ${ACCENTS[country]}` : ''}.`] : []),
        ...(who !== 'auto' && kind && kind !== (who === 'woman' ? 'female' : 'male')
          ? [who === 'woman' ? 'This device has no woman’s voice with this accent, so ARO makes the voice higher.' : 'This device has no man’s voice with this accent, so ARO makes the voice lower.'] : []),
      ]);
    });
    return () => { live = false; };
  }, [choice, pidgin, english, who, partner?.voice]);

  const pick = (more: Partial<SpeechChoice>) => { mouth.current?.stop(); choose({ ...choice, ...more }); };
  const hear = async () => {
    if (speaking) { mouth.current?.stop(); return; }
    setSpeaking(true);
    if (partner) setSilent(!(await mouth.current!.say(pidgin ? `How far! I be ${partner.name}. Oya, tell me about yourself.` : `Good morning, I am ${partner.name}. Please tell me about yourself.`, partner.lang, { voice: partner.voice })));
    else setSilent(!(await mouth.current!.say(HELLO[choice.answer] ?? HELLO.en!, choice.answer || 'en')));
    setSpeaking(false);
  };
  const small = 'mt-2 text-xs text-text-muted';
  const list = [...new Set(['XF', 'XS', ...accents, ...(choice.accent ? [choice.accent] : [])])];

  return (
    <div data-testid="speech-panel">
      {!partner && <>
      <LanguagePick id="app" label="App language" about="Menus, buttons and messages." names={APP_LANGUAGES} value={choice.app} onPick={(app) => pick({ app })} />
      <LanguagePick id="answer" label="ARO answers in" about="What ARO writes and says." names={ANSWERS} automatic="The language of your message" value={choice.answer} onPick={(answer) => pick({ answer })} />
      <LanguagePick id="hear" label="ARO listens for" about="The language you speak to ARO." names={ANSWERS} automatic={choice.answer ? 'The language ARO answers in' : 'The language of your browser'} value={choice.hear} onPick={(hear) => pick({ hear })} />
      <p className={small}>Each choice stands on its own: a voice or an accent never changes a language.</p>
      {pidgin && <p className={small}>Letters, CVs and other documents stay in standard English unless you ask for Pidgin. ARO’s Pidgin is new: tell us when a word is wrong.</p>}
      <Choice label="Who speaks" value={choice.who} options={[['auto', 'Automatic'], ['woman', 'Woman'], ['man', 'Man']]} onPick={(v) => pick({ who: v })} />
      </>}
      {accents.length > 0 && <>
        <Choice label="Accent in English" value={choice.accent} options={[['', 'Automatic'], ...list.map((c): [string, string] => [c, ACCENTS[c] ?? c])]} onPick={(accent) => pick({ accent })} />
        <p className={small}>These are the voices this browser has. Microsoft Edge has the most: Nigerian, Kenyan, Tanzanian, South African, Indian, Singaporean, Filipino, Hong Kong and more.</p>
      </>}
      {limits.map((l) => <p key={l} className={small}>{l}</p>)}
      <button type="button" className="btn-ghost mt-4 inline-flex items-center gap-2" onClick={() => void hear()}>
        {speaking ? <Square size={16} aria-hidden /> : <Volume2 size={16} aria-hidden />}{speaking ? 'Stop' : 'Hear it'}
      </button>
      {silent && <p role="alert" className={small}>This browser could not speak.</p>}
    </div>
  );
}
