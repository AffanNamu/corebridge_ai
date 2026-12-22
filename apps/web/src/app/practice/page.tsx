'use client';

import { confirm, prompt } from '@/lib/pidgin';
import { ArrowLeft, Pencil, Play, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StudioGlyph } from '@/components/Icons';
import { MoreMenu } from '@/components/HistoryView';
import { FeedbackView } from '@/components/practice/FeedbackView';
import { Meeting } from '@/components/practice/Meeting';
import { SetUp } from '@/components/practice/SetUp';
import { Shell } from '@/components/Shell';
import { useTermsGate } from '@/components/TermsDialog';
import { RequireAuth } from '@/lib/auth';
import { type FromChat, minutesOf, type OpenAgain, type Options, partnerOf, PARTNERS, practice, type Session, type SessionCard, takeAgain, takePreparation } from '@/lib/practice';

const isId = (v: string | null): v is string => !!v && /^[0-9a-f-]{36}$/i.test(v);
const when = (iso: string) => { const d = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 30 ? `${d} days ago` : new Date(iso).toLocaleDateString(); };

export default function PracticePage() {
  const router = useRouter();
  const { gate, dialog } = useTermsGate();
  const [options, setOptions] = useState<Options | null>(null);
  const [cards, setCards] = useState<SessionCard[] | null>(null);
  const [from, setFrom] = useState<FromChat | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [talking, setTalking] = useState(false);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState('');
  const [problem, setProblem] = useState('');

  /** The chat the user came from to repeat a practice, so they can go back to it. */
  const chat = useRef<string | undefined>(undefined);
  const wish = useRef<OpenAgain | null>(null);
  const repeat = useRef<(s: Session, how: 'difficult') => Promise<void>>(async () => {});

  const load = useCallback(async () => {
    setError('');
    try {
      const [o, l] = await Promise.all([practice<Options>('options'), practice<{ sessions: SessionCard[] }>('list')]);
      setOptions(o);
      setCards(l.sessions);
    } catch (e) { setError((e as Error).message); }
  }, []);
  const show = useCallback(async (id: string) => {
    setProblem('');
    try {
      const s = (await practice('get', { id })).session;
      setSession(s);
      return s;
    } catch (e) { setError((e as Error).message); return null; }
  }, []);
  useEffect(() => {
    const p = takePreparation();
    if (p) { setFrom(p); setPreparing(true); }
    void load();
    // The chat's button "Repeat the difficult questions" opens the practice and starts them.
    const first = new URLSearchParams(location.search).get('id');
    if (isId(first)) wish.current ??= takeAgain(first);
    chat.current ??= wish.current?.chatId;
    const read = () => {
      const id = new URLSearchParams(location.search).get('id');
      if (!isId(id)) { setSession(null); setTalking(false); return; }
      void show(id).then((s) => {
        const how = wish.current?.id === id ? wish.current.again : undefined;
        wish.current = null;
        if (s && how && s.status === 'finished') void repeat.current(s, how);
      });
    };
    read();
    addEventListener('popstate', read);
    return () => removeEventListener('popstate', read);
  }, [load, show]);

  const open = (s: Session, live: boolean) => { history.pushState(null, '', `/practice/?id=${s.id}`); setSession(s); setTalking(live); setPreparing(false); setProblem(''); };
  const home = () => { history.pushState(null, '', '/practice/'); setSession(null); setTalking(false); setPreparing(false); setFrom(null); void load(); };
  const feedback = useCallback(async (s: Session, seconds: number) => {
    setWriting(true);
    setProblem('');
    try { await gate(async () => { setSession((await practice('finish', { id: s.id, seconds })).session); }); } catch (e) { setProblem((e as Error).message); } finally { setWriting(false); }
  }, [gate]);
  const again = async (s: Session, how: 'same' | 'difficult' | 'harder' | 'style') => {
    setProblem('');
    const people = PARTNERS.map((p) => p.id);
    const next = people[(people.indexOf(s.setup.partner) + 1) % people.length];
    const manner = options?.styles.map((x) => x.id) ?? [];
    try {
      await gate(async () => open((await practice('start', {
        from: { id: s.id, again: how === 'style' ? 'same' : how }, keep_transcript: s.keep_transcript, ...(chat.current ? { chat_id: chat.current } : {}), ...(how === 'style' ? { setup: { partner: next, style: manner[(manner.indexOf(s.setup.style) + 1) % manner.length] ?? s.setup.style } } : {}),
      })).session, true));
    } catch (e) { setProblem((e as Error).message); }
  };

  repeat.current = again;

  return (
    <RequireAuth>
      <Shell>
        {dialog}
        {session && talking && <Meeting key={session.id} session={session} onEnd={(seconds, wanted) => { setTalking(false); if (wanted) void feedback(session, seconds); else home(); }} />}
        <div className="mx-auto w-full max-w-4xl px-4 py-6">
          {session ? (<>
            <button className="mb-4 inline-flex items-center gap-2 text-sm text-text-secondary hover:text-text-primary" onClick={home}><ArrowLeft size={16} aria-hidden />Live Practice</button>
            {session.status === 'active' && !writing && !talking && !problem ? (
              <div className="card p-6"><h1 className="text-2xl font-bold">{session.title}</h1><p className="mt-1 text-text-secondary">This conversation is still open: {session.answers} {session.answers === 1 ? 'answer' : 'answers'} so far.</p>
                <div className="mt-4 flex flex-wrap gap-2"><button className="btn-primary" onClick={() => setTalking(true)}><Play size={16} aria-hidden />Continue with {partnerOf(session.setup.partner).name}</button>{session.answers > 0 && <button className="btn-ghost" onClick={() => void feedback(session, session.seconds)}>End and get feedback</button>}</div></div>
            ) : !talking && <FeedbackView session={session} writing={writing} error={problem} onRetry={() => void feedback(session, session.seconds)} onAgain={(how) => void again(session, how)} onChange={setSession} onDeleted={home} onChat={(id) => router.push(`/chat/?c=${encodeURIComponent(id)}`)} />}
          </>) : (<>
            <div className="mb-6 flex items-start gap-4">
              <span className="icon-tile"><StudioGlyph id="practice" size={24} /></span>
              <div className="min-w-0 flex-1"><h1 className="text-2xl font-bold">Live Practice</h1><p className="text-text-secondary">Have the real conversation before it happens: an interview, a meeting, your defence. By voice, with an AI character who listens and asks further.</p></div>
            </div>
            {error && <p role="alert" className="mb-4 text-error">{error} <button className="underline" onClick={() => void load()}>Try again</button></p>}
            {!options && !error && <p className="text-text-muted">Loading…</p>}
            {options && !preparing && cards && cards.length > 0 && <>
              <button className="btn-primary mb-8 w-full py-3.5 text-base sm:w-auto sm:px-8" onClick={() => setPreparing(true)}>New conversation</button>
              <h2 className="mb-3 text-xl font-semibold">Your conversations</h2>
              <ul className="space-y-3">{cards.map((c) => (
                <li key={c.id} className="flex items-start gap-2 rounded-card border border-border bg-surface pr-3 hover:border-accent">
                  <button className="flex min-w-0 flex-1 items-start gap-3 p-4 text-left" onClick={() => { history.pushState(null, '', `/practice/?id=${c.id}`); void show(c.id); }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/avatars/${partnerOf(c.setup.partner).id}_small.jpg`} alt="" className="h-12 w-12 rounded-xl object-cover" />
                    <span className="min-w-0 flex-1"><b className="block truncate">{c.title}</b>{c.summary && <span className="mt-0.5 line-clamp-2 block text-sm text-text-secondary">{c.summary}</span>}
                      <span className="mt-1 block text-xs text-text-muted">{c.status === 'active' ? 'Still open · ' : ''}{when(c.last_activity)} · {minutesOf(c.seconds)}{c.hard ? ` · ${c.hard} to practise again` : ''}</span></span>
                  </button>
                  <span className="pt-3"><MoreMenu label={`More for ${c.title}`} items={[
                    { label: 'Rename', icon: Pencil, onClick: () => { const n = prompt('Name of this conversation', c.title)?.trim(); if (n) void practice('update', { id: c.id, title: n }).then(load, (e) => setError((e as Error).message)); } },
                    { label: 'Delete', icon: Trash2, danger: true, onClick: () => { if (confirm(`Delete "${c.title}" and its feedback? This can’t be undone.`)) void practice('delete', { id: c.id }).then(load, (e) => setError((e as Error).message)); } },
                  ]} /></span>
                </li>
              ))}</ul>
            </>}
            {options && cards && (preparing || cards.length === 0) && <SetUp options={options} from={from} onStart={(s) => open(s, true)} />}
          </>)}
        </div>
      </Shell>
    </RequireAuth>
  );
}
