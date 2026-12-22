'use client';

import { doc, getDoc, setDoc } from 'firebase/firestore';
import { Square, Volume2 } from 'lucide-react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/lib/auth';
import { firebase } from '@/lib/firebase';
import { chosenVoice, countryOf, englishAccents, kindOf, Mouth } from '@/lib/live';
import { translatePage } from '@/lib/pidgin';
import { ACCENTS, accentsFor, NO_CHOICE, parseSpeech, setSpeechChoice, type SpeechChoice } from '@/lib/speech';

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
    try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* Private mode: the account remembers it. */ }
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

  const pidgin = choice.language === 'pcm';
  useEffect(() => {
    if (!pidgin) return;
    let back: (() => void) | null = null, live = true;
    void import('@/lib/pcm.json').then((m) => { if (live) back = translatePage(m.default as Record<string, string>); });
    return () => { live = false; back?.(); };
  }, [pidgin]);

  const choose = useCallback((c: SpeechChoice) => {
    take(c);
    if (user) setDoc(doc(firebase().db, 'users', user.uid), { speech: c }, { merge: true }).catch(() => {});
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

/** Which language ARO uses, who speaks, and with which accent: in Settings and in ARO Live. For a partner in Live Practice only
 *  the accent: whether it is a woman's or a man's voice is decided by who is on the screen. */
export function SpeechPanel({ partner }: { partner?: { name: string; voice: 'female' | 'male'; lang: string } }) {
  const { choice, choose } = useSpeech();
  const [accents, setAccents] = useState<string[]>([]);
  const [limits, setLimits] = useState<string[]>([]);
  const [speaking, setSpeaking] = useState(false);
  const [silent, setSilent] = useState(false);
  const mouth = useRef<Mouth | null>(null);
  const pidgin = partner ? partner.lang === 'pcm' : choice.language === 'pcm';
  const who = partner ? (partner.voice === 'female' ? 'woman' : 'man') : choice.who;

  useEffect(() => { mouth.current = new Mouth(); return () => mouth.current?.stop(); }, []);
  useEffect(() => { void englishAccents().then(setAccents); }, []);
  // Said plainly when this device can't do what was chosen.
  useEffect(() => {
    let live = true;
    void chosenVoice(pidgin ? 'pcm' : 'en', partner?.voice).then((v) => {
      if (!live) return;
      const country = v ? countryOf(v) : '', kind = v ? kindOf(v.name) : null;
      setLimits(!v ? [] : [
        ...(pidgin && country !== 'NG' && ACCENTS[country] ? [`This device has no Nigerian voice, so ARO speaks Pidgin with a voice that is ${ACCENTS[country]}.`] : []),
        ...(!pidgin && choice.accent && !accentsFor('en', choice.accent).includes(country)
          ? [`This device has no ${ACCENTS[choice.accent]} voice${ACCENTS[country] ? `, so ARO speaks with one that is ${ACCENTS[country]}` : ''}.`] : []),
        ...(who !== 'auto' && kind && kind !== (who === 'woman' ? 'female' : 'male')
          ? [who === 'woman' ? 'This device has no woman’s voice with this accent, so ARO makes the voice higher.' : 'This device has no man’s voice with this accent, so ARO makes the voice lower.'] : []),
      ]);
    });
    return () => { live = false; };
  }, [choice, pidgin, who, partner?.voice]);

  const pick = (more: Partial<SpeechChoice>) => { mouth.current?.stop(); choose({ ...choice, ...more }); };
  const hear = async () => {
    if (speaking) { mouth.current?.stop(); return; }
    setSpeaking(true);
    if (partner) setSilent(!(await mouth.current!.say(pidgin ? `How far! I be ${partner.name}. Oya, tell me about yourself.` : `Good morning, I am ${partner.name}. Please tell me about yourself.`, partner.lang, { voice: partner.voice })));
    else setSilent(!(await mouth.current!.say(pidgin ? 'How far! I be ARO. Wetin you want make we do today?' : 'Hello! I am ARO. What would you like to do today?', pidgin ? 'pcm' : 'en')));
    setSpeaking(false);
  };
  const small = 'mt-2 text-xs text-text-muted';
  const list = [...new Set(['XF', 'XS', ...accents, ...(choice.accent ? [choice.accent] : [])])];

  return (
    <div data-testid="speech-panel">
      {!partner && <>
      <Choice label="Language" value={choice.language} options={[['auto', 'Automatic'], ['pcm', 'Naijá (Pidgin)']]} onPick={(language) => pick({ language })} />
      <p className={small}>{pidgin
        ? 'ARO answers, speaks and shows this website in Nigerian Pidgin. Letters, CVs and other documents stay in standard English unless you ask for Pidgin. This is new: tell us when a word is wrong.'
        : 'This website is in English, and ARO answers in the language you write or speak.'}</p>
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
