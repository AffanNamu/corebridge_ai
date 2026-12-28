'use client';

import { AudioLines, FileText, Folder, MessageSquare, Paperclip, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { SpeechPanel, useSpeech } from '@/components/Speech';
import { useTermsGate } from '@/components/TermsDialog';
import { callFn, type Project } from '@/lib/api';
import { readAttachment } from '@/lib/attachments';
import { type Brief, type FromChat, LANGUAGES, type Options, PARTNERS, practice, type Session, type Setup } from '@/lib/practice';
import { ACCENTS } from '@/lib/speech';

const EMPTY: Brief = { background: '', facts: [], points: [], questions: [], challenges: [], topics: [], focus: [], last_time: [], sources: [] };
const PARTS: [keyof Brief, string][] = [['facts', 'What is true about you'], ['points', 'What you want to say'], ['questions', 'Questions you expect'], ['challenges', 'Points they may press on'], ['topics', 'Topics']];
const KEEP = 'aro-practice-choices';

/** What to practise, with whom, and what ARO should know. Everything but the first choice may stay empty. */
export function SetUp({ options, from, onStart }: { options: Options; from: FromChat | null; onStart: (s: Session) => void }) {
  const { gate, dialog } = useTermsGate();
  const { choice } = useSpeech();
  const [accent, setAccent] = useState(false);
  const [scenario, setScenario] = useState(from?.scenario ?? '');
  const [details, setDetails] = useState<Record<string, string>>({});
  const [role, setRole] = useState('');
  const [mode, setMode] = useState<Setup['mode']>('prepared');
  const [difficulty, setDifficulty] = useState('intermediate');
  const [style, setStyle] = useState('professional');
  const [partner, setPartner] = useState('lena');
  const [language, setLanguage] = useState('en');
  const [minutes, setMinutes] = useState(0);
  const [keep, setKeep] = useState(true);
  const [chat, setChat] = useState(from);
  const [notes, setNotes] = useState('');
  const [documents, setDocuments] = useState<{ name: string; text: string }[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [busy, setBusy] = useState<'' | 'prepare' | 'start'>('');
  const [error, setError] = useState('');
  const files = useRef<HTMLInputElement>(null);

  // The choices of last time; before the first time, what was chosen for the whole of ARO.
  useEffect(() => {
    if (choice.who !== 'auto') setPartner(PARTNERS.find((p) => (p.voice === 'female') === (choice.who === 'woman'))!.id);
    try {
      const last = JSON.parse(localStorage.getItem(KEEP) ?? '{}') as Record<string, unknown>;
      const own = (navigator.language || 'en').split('-')[0]!;
      setLanguage(typeof last.language === 'string' ? last.language : LANGUAGES.some(([l]) => l === choice.answer) ? choice.answer : LANGUAGES.some(([l]) => l === own) ? own : 'en');
      if (PARTNERS.some((p) => p.id === last.partner)) setPartner(last.partner as string);
      if (options.styles.some((s) => s.id === last.style)) setStyle(last.style as string);
      if (options.difficulties.some((s) => s.id === last.difficulty)) setDifficulty(last.difficulty as string);
      if (typeof last.keep === 'boolean') setKeep(last.keep);
    } catch { /* the usual choices */ }
    // Only when the page opens: a change of the accent below must not undo the choices here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options]);

  // Without projects (or when they can't be read) the choice isn't shown.
  useEffect(() => { callFn<{ projects: Project[] }>('aro-assets', 'project_list').then((r) => setProjects(r.projects), () => {}); }, []);

  const chosen = options.scenarios.find((s) => s.id === scenario);
  const material = !!(chat || project || notes.trim() || documents.length);
  const run = async (what: 'prepare' | 'start', work: () => Promise<void>) => {
    setBusy(what);
    setError('');
    try { await gate(work); } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };
  const read = async (): Promise<Brief> => {
    const r = await practice<{ setup: Partial<Setup>; brief: Brief }>('prepare', { ...(scenario ? { scenario } : {}), ...(chat ? { messages: chat.messages, conversation_id: chat.chatId } : {}), ...(project ? { project_id: project.id } : {}), notes, documents });
    if (r.setup.scenario) setScenario(r.setup.scenario);
    setDetails((d) => ({ ...r.setup.details, ...Object.fromEntries(Object.entries(d).filter(([, v]) => v.trim())) }));
    setRole((v) => v || (r.setup.role ?? ''));
    if (r.setup.language && LANGUAGES.some(([l]) => l === r.setup.language)) setLanguage(r.setup.language);
    setBrief(r.brief);
    return r.brief;
  };
  // A chat that came along is read at once: that is why the user came.
  const started = useRef(false);
  useEffect(() => {
    if (!from || started.current) return;
    started.current = true;
    void run('prepare', async () => { await read(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const attach = async (list: FileList | null) => {
    setError('');
    for (const f of Array.from(list ?? []).slice(0, 5 - documents.length)) {
      const got = await readAttachment(f, 40_000);
      if ('error' in got) setError(got.error);
      else if ('image' in got) setError('Pictures can’t be read here. Attach a document, or write a note.');
      else { setDocuments((d) => [...d, { name: got.file.name, text: got.file.text }]); setBrief(null); }
    }
  };
  const begin = () => run('start', async () => {
    try { localStorage.setItem(KEEP, JSON.stringify({ language, partner, style, difficulty, keep })); } catch { /* not kept */ }
    const known = brief ?? (material ? await read() : EMPTY);
    const { session } = await practice('start', {
      setup: { scenario, mode, difficulty, style, language, partner, details, ...(role.trim() ? { role: role.trim() } : {}), ...(minutes ? { minutes } : {}) }, brief: known, keep_transcript: keep, ...(chat?.chatId ? { chat_id: chat.chatId } : {}), ...(project ? { project_id: project.id } : {}),
    });
    onStart(session);
  });
  const select = (label: string, value: string, set: (v: string) => void, list: [string, string][]) => (
    <label className="block text-sm"><span className="mb-1 block font-medium">{label}</span><select className="input py-2.5" value={value} onChange={(e) => set(e.target.value)}>{list.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
  );

  return (
    <div className="space-y-8">
      {dialog}
      <section>
        <h2 className="mb-3 text-xl font-semibold">What do you want to practise?</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {options.scenarios.map((s) => (
            <button key={s.id} aria-pressed={scenario === s.id} onClick={() => { setScenario(s.id); setDetails({}); }} className={`rounded-2xl border p-3 text-left transition ${scenario === s.id ? 'border-accent bg-accent/15' : 'border-border bg-surface hover:border-accent/60'}`}>
              <span className="block font-semibold">{s.name}</span><span className="mt-0.5 block text-xs text-text-muted">{s.about}</span>
            </button>
          ))}
        </div>
      </section>

      <section>
        <h2 className="text-xl font-semibold">What should ARO know? <span className="text-sm font-normal text-text-muted">Optional</span></h2>
        <p className="mb-3 text-sm text-text-secondary">Your CV, the job advert, your slides or notes. ARO asks about them; it never says your answers for you.</p>
        {(chat || project || documents.length > 0) && <ul className="mb-3 flex flex-wrap gap-2">
          {chat && <li className="chip-on flex items-center gap-2"><MessageSquare size={14} aria-hidden />Your chat<button aria-label="Remove your chat" onClick={() => { setChat(null); setBrief(null); }}><X size={14} aria-hidden /></button></li>}
          {project && <li className="chip-on flex items-center gap-2"><Folder size={14} aria-hidden /><span className="max-w-[14rem] truncate">{project.name}</span><button aria-label={`Remove ${project.name}`} onClick={() => { setProject(null); setBrief(null); }}><X size={14} aria-hidden /></button></li>}
          {documents.map((d, i) => <li key={i} className="chip-on flex items-center gap-2"><FileText size={14} aria-hidden /><span className="max-w-[14rem] truncate">{d.name}</span><button aria-label={`Remove ${d.name}`} onClick={() => { setDocuments(documents.filter((_, k) => k !== i)); setBrief(null); }}><X size={14} aria-hidden /></button></li>)}
        </ul>}
        <textarea dir="auto" className="input min-h-[5.5rem]" aria-label="Notes" placeholder="Write or paste notes here" value={notes} maxLength={20_000} onChange={(e) => { setNotes(e.target.value); setBrief(null); }} />
        <input ref={files} type="file" multiple hidden accept=".pdf,.doc,.docx,.ppt,.pptx,.xlsx,.odt,.odp,.rtf,.txt,.md,.epub" onChange={(e) => { void attach(e.target.files); e.target.value = ''; }} />
        <div className="mt-2 flex flex-wrap gap-2">
          <button className="btn-ghost" onClick={() => files.current?.click()} disabled={documents.length >= 5}><Paperclip size={16} aria-hidden />Add documents</button>
          {projects.length > 0 && !project && <label className="btn-ghost relative cursor-pointer focus-within:border-accent"><Folder size={16} aria-hidden />Use a project<select aria-label="Use a project" className="absolute inset-0 cursor-pointer opacity-0" value="" onChange={(e) => { setProject(projects.find((p) => p.id === e.target.value) ?? null); setBrief(null); }}><option value="" disabled>Choose a project</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
          {material && !brief && <button className="btn-ghost" disabled={!!busy} onClick={() => void run('prepare', async () => { await read(); })}><Sparkles size={16} aria-hidden />{busy === 'prepare' ? 'Reading…' : 'Show what ARO understands'}</button>}
        </div>
        {busy === 'prepare' && <p role="status" className="mt-3 text-sm text-text-secondary">ARO is reading your preparation. This takes a moment.</p>}
        {brief && (
          <div className="card mt-3 p-4" data-testid="brief">
            <h3 className="font-semibold">ARO understands this</h3>
            <p className="text-xs text-text-muted">Remove what is wrong or should not be used.</p>
            {brief.background && <p dir="auto" className="mt-2 text-sm">{brief.background}</p>}
            {PARTS.map(([key, name]) => { const list = brief[key] as string[]; return list.length > 0 && (
              <div key={key} className="mt-3"><h4 className="text-sm font-semibold text-text-secondary">{name}</h4>
                <ul className="mt-1 space-y-1">{list.map((x) => <li key={x} dir="auto" className="flex items-start gap-2 text-sm"><span className="min-w-0 flex-1">{x}</span><button className="p-0.5 text-text-muted hover:text-text-primary" aria-label={`Remove: ${x}`} onClick={() => setBrief({ ...brief, [key]: list.filter((y) => y !== x) })}><X size={14} aria-hidden /></button></li>)}</ul>
              </div>
            ); })}
          </div>
        )}
      </section>

      {chosen && (
        <section className="grid gap-3 sm:grid-cols-2">
          {chosen.asks.map((a) => <label key={a.key} className="block text-sm"><span className="mb-1 block font-medium">{a.label}</span><input dir="auto" className="input py-2.5" maxLength={400} placeholder={a.hint} value={details[a.key] ?? ''} onChange={(e) => setDetails({ ...details, [a.key]: e.target.value })} /></label>)}
          <label className="block text-sm"><span className="mb-1 block font-medium">Who you talk to</span><input dir="auto" className="input py-2.5" maxLength={200} placeholder={chosen.partner} value={role} onChange={(e) => setRole(e.target.value)} /></label>
        </section>
      )}

      <section>
        <h2 className="text-xl font-semibold">Who is on the screen?</h2>
        <p className="mb-3 text-sm text-text-secondary">These people are made by AI. They don’t exist.</p>
        <div className="grid grid-cols-3 gap-3 sm:grid-cols-7">
          {PARTNERS.map((p) => (
            <button key={p.id} aria-pressed={partner === p.id} onClick={() => setPartner(p.id)} title={p.look} className={`overflow-hidden rounded-2xl border-2 text-center transition ${partner === p.id ? 'border-accent' : 'border-transparent hover:border-accent/50'}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/avatars/${p.id}_small.jpg`} alt={p.look} className="aspect-square w-full object-cover" /><span className="block bg-surface py-1.5 text-sm font-medium">{p.name}</span>
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-text-muted">Pictures: <a className="underline" href="https://huggingface.co/datasets/willalexm/synthetic-identity-faces" target="_blank" rel="noreferrer">Synthetic Identity Faces</a> by willalexm, <a className="underline" href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>, changed by ARO. Auwal: made for ARO with ChatGPT.</p>
      </section>

      <section>
        <h2 className="mb-3 text-xl font-semibold">How should it be?</h2>
        <div className="mb-4 grid gap-2 sm:grid-cols-2">
          {([['prepared', 'With my preparation', 'Questions fit what you prepared, in no fixed order.'], ['spontaneous', 'Surprise me', 'Questions you don’t expect. Nothing is announced.']] as const).map(([id, name, about]) => (
            <button key={id} aria-pressed={mode === id} onClick={() => setMode(id)} className={`rounded-2xl border p-3 text-left ${mode === id ? 'border-accent bg-accent/15' : 'border-border bg-surface'}`}><span className="block font-semibold">{name}</span><span className="text-xs text-text-muted">{about}</span></button>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {select('Level', difficulty, setDifficulty, options.difficulties.map((d) => [d.id, d.name]))}
          {select('Manner', style, setStyle, options.styles.map((d) => [d.id, d.name]))}
          {select('Language', language, setLanguage, LANGUAGES)}
          {select('Length', String(minutes || chosen?.minutes || 10), (v) => setMinutes(Number(v)), [...new Set([5, 10, 15, 20, 30, minutes || chosen?.minutes || 10])].sort((a, b) => a - b).map((m) => [String(m), `About ${m} minutes`]))}
        </div>
        {(language === 'en' || language === 'pcm') && (
          <div className="mt-3">
            <button type="button" className="btn-ghost" aria-expanded={accent} onClick={() => setAccent(!accent)}><AudioLines size={16} aria-hidden /><span>Accent</span><span className="text-text-muted">{ACCENTS[choice.accent] ?? 'Automatic'}</span></button>
            {accent && <div className="card mt-2 p-4"><SpeechPanel key={`${partner}${language}`} partner={{ ...PARTNERS.find((p) => p.id === partner)!, lang: language }} /></div>}
          </div>
        )}
        <label className="mt-4 flex items-start gap-3 text-sm"><input type="checkbox" className="mt-0.5 h-4 w-4" checked={keep} onChange={(e) => setKeep(e.target.checked)} /><span>Keep the words of the conversation<span className="block text-text-muted">So you can read them again. Off: the words are deleted after the feedback. Sound and camera are never recorded.</span></span></label>
      </section>

      <div className="sticky bottom-0 z-10 -mx-4 bg-canvas/95 px-4 py-3 backdrop-blur">
        {error && <p role="alert" className="mb-2 text-sm text-error">{error}</p>}
        <button className="btn-primary w-full py-3.5 text-base" disabled={!scenario || !!busy} onClick={() => void begin()}>{busy === 'start' ? 'One moment…' : !scenario ? 'Choose what to practise' : 'Start the conversation'}</button>
      </div>
    </div>
  );
}
