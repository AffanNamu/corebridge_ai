'use client';

import { confirm } from '@/lib/pidgin';
import { ArrowRight, Download, MessageSquare, RotateCcw, Target, Trash2, TrendingUp, UserRound } from 'lucide-react';
import { useState } from 'react';
import { MoreMenu } from '@/components/HistoryView';
import { type Answer, minutesOf, partnerOf, practice, type Progress, type Session } from '@/lib/practice';

const RATING: Record<Answer['rating'], [string, string]> = { good: ['Strong', 'text-success'], fair: ['Fair', 'text-text-secondary'], weak: ['Needs work', 'text-error'], unanswered: ['Not answered', 'text-error'] };
const LEVEL = { strong: 'Strong', fair: 'Fair', 'needs work': 'Needs work' } as const;

const LEVEL_NAME: Record<string, string> = { beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Advanced' };

/** What changed since the last practice of the same conversation. Counted from both feedbacks, not written by the model. */
function SinceLast({ p }: { p: Progress }) {
  const lines: [string, string[], string][] = [['Better', p.better, 'text-success'], ['Still needs work', p.still, 'text-error'], ['Less strong this time', p.worse, 'text-text-secondary']];
  const last = p.practices.at(-1)!, before = p.practices.at(-2)!;
  return (
    <section data-testid="progress"><h2 className="mb-2 text-lg font-semibold">Since your last practice</h2>
      <div className="card space-y-3 p-4">
        {lines.map(([name, items, color]) => items.length > 0 && <p key={name} className="text-sm"><b className={color}>{name}: </b>{items.join(', ')}</p>)}
        {p.questions.map((q) => <p key={q.question} dir="auto" className="text-sm"><span className="font-medium">{q.question}</span> <span className="text-text-secondary">{RATING[q.before][0]}</span> <ArrowRight size={14} aria-label="now" className="inline rtl:rotate-180" /> <b className={RATING[q.now][1]}>{RATING[q.now][0]}</b></p>)}
        <ol className="space-y-1 border-t border-border pt-3 text-sm">{p.practices.map((x) => (
          <li key={x.id} className="flex flex-wrap gap-x-3"><span className="w-20 text-text-secondary">{x.id === last.id ? 'This time' : new Date(x.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span><span className="w-24 text-text-secondary">{LEVEL_NAME[x.difficulty] ?? x.difficulty}</span><span>{x.strong} of {x.answers} strong</span></li>
        ))}</ol>
        {last.difficulty !== before.difficulty && <p className="text-xs text-text-muted">The level was different, so the two are not exactly the same test.</p>}
      </div>
    </section>
  );
}

/** A finished conversation: what was strong, what to improve, the words, and ways to go on. */
export function FeedbackView({ session, writing, error, onRetry, onAgain, onChange, onDeleted, onChat }: {
  session: Session; writing: boolean; error: string; onRetry: () => void; onAgain: (again: 'same' | 'difficult' | 'harder' | 'style') => void; onChange: (s: Session) => void; onDeleted: () => void; onChat: (id: string) => void;
}) {
  const [problem, setProblem] = useState('');
  const f = session.feedback;
  const partner = partnerOf(session.setup.partner);
  const hard = f?.answers.filter((a) => a.rating === 'weak' || a.rating === 'unanswered').length ?? 0;
  const act = async (work: () => Promise<void>) => { setProblem(''); try { await work(); } catch (e) { setProblem((e as Error).message); } };
  const save = () => act(async () => {
    const r = await practice<{ title: string; markdown: string }>('export', { id: session.id });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([r.markdown], { type: 'text/markdown' }));
    a.download = `${r.title.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 60)}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1_000);
  });
  const list = (title: string, items: string[]) => items.length > 0 && <section><h2 className="mb-2 text-lg font-semibold">{title}</h2><ul className="list-disc space-y-1 ps-5">{items.map((x) => <li key={x} dir="auto">{x}</li>)}</ul></section>;

  return (
    <div className="space-y-7" data-testid="feedback">
      <header className="flex items-start gap-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/avatars/${partner.id}_small.jpg`} alt="" className="h-14 w-14 rounded-2xl object-cover" />
        <div className="min-w-0 flex-1"><h1 className="text-2xl font-bold">{session.title}</h1><p className="text-sm text-text-muted">With {partner.name} (AI character){writing ? '' : ` · ${minutesOf(session.seconds)} · ${session.answers} ${session.answers === 1 ? 'answer' : 'answers'}`}</p></div>
        <MoreMenu label="More for this conversation" items={[
          { label: 'Download', icon: Download, onClick: () => void save() },
          ...(session.keep_transcript && session.turns.length ? [{ label: 'Delete the words', icon: MessageSquare, onClick: () => { if (confirm('Delete what was said? The feedback stays, without quotes.')) void act(async () => onChange((await practice('update', { id: session.id, keep_transcript: false })).session)); } }] : []),
          { label: 'Delete', icon: Trash2, danger: true, onClick: () => { if (confirm('Delete this conversation and its feedback? This can’t be undone.')) void act(async () => { await practice('delete', { id: session.id }); onDeleted(); }); } },
        ]} />
      </header>
      {(problem || error) && <p role="alert" className="text-sm text-error">{problem || error} {error && !writing && <button className="underline" onClick={onRetry}>Try again</button>}</p>}
      {writing && <p role="status" className="card p-5">ARO is going through your answers. This takes up to a minute.</p>}
      {!writing && !f && !error && <p className="card p-5">There is no feedback for this conversation yet. <button className="underline" onClick={onRetry}>Get feedback</button></p>}
      {f?.short && <p className="card p-5">That was too short for feedback. Answer at least two questions, and ARO tells you what was strong and what to improve.</p>}
      {f && !f.short && <>
        <p dir="auto" className="text-lg leading-relaxed">{f.summary}</p>
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary" onClick={() => onAgain('same')}><RotateCcw size={16} aria-hidden />Practise again</button>
          {hard > 0 && <button className="btn-ghost" onClick={() => onAgain('difficult')}><Target size={16} aria-hidden />Repeat {hard === 1 ? 'the difficult question' : `the ${hard} difficult questions`}</button>}
          {session.setup.difficulty !== 'advanced' && <button className="btn-ghost" onClick={() => onAgain('harder')}><TrendingUp size={16} aria-hidden />Make it harder</button>}
          <button className="btn-ghost" onClick={() => onAgain('style')}><UserRound size={16} aria-hidden />Someone else</button>
          {session.chat_id && <button className="btn-ghost" onClick={() => onChat(session.chat_id!)}><MessageSquare size={16} aria-hidden />Back to your chat</button>}
        </div>
        {session.progress && session.progress.practices.length > 1 && <SinceLast p={session.progress} />}
        {f.answers.length > 0 && <section><h2 className="mb-2 text-lg font-semibold">Your answers</h2><ol className="space-y-3">{f.answers.map((a) => (
          <li key={a.n} className="card p-4"><div className="flex items-start gap-3"><p dir="auto" className="min-w-0 flex-1 font-medium">{a.question}</p><span className={`shrink-0 text-sm font-semibold ${RATING[a.rating][1]}`}>{RATING[a.rating][0]}</span></div>
            {a.quote && <p dir="auto" className="mt-2 border-s-2 border-accent ps-3 text-sm text-text-secondary">“{a.quote}”</p>}
            {a.why && <p dir="auto" className="mt-2 text-sm">{a.why}</p>}{a.better && <p dir="auto" className="mt-1 flex gap-2 text-sm"><ArrowRight size={16} aria-hidden className="mt-0.5 shrink-0 text-accent-text" />{a.better}</p>}</li>
        ))}</ol></section>}
        {f.scores.length > 0 && <section><h2 className="mb-2 text-lg font-semibold">How it came across</h2><ul className="space-y-2">{f.scores.map((s) => <li key={s.name} className="flex flex-wrap gap-x-3 text-sm"><b className="capitalize">{s.name}</b><span className={s.level === 'strong' ? 'text-success' : s.level === 'fair' ? 'text-text-secondary' : 'text-error'}>{LEVEL[s.level]}</span><span dir="auto" className="w-full text-text-secondary">{s.why}</span></li>)}</ul></section>}
        {list('Improve next', f.improve)}
        {list('Look into', f.study)}
        {f.next && <section><h2 className="mb-2 text-lg font-semibold">Next practice</h2><p dir="auto">{f.next}</p></section>}
        <p className="text-sm text-text-muted">Counted: {f.speaking.words_per_answer} words an answer{f.speaking.words_per_minute ? `, about ${f.speaking.words_per_minute} words a minute` : ''}. ARO looks at what you said, not at your accent, your face or your voice. It is advice from an AI and can be wrong.</p>
      </>}
      {session.turns.length > 0 && (
        <details className="card p-4"><summary className="cursor-pointer font-semibold">What was said</summary>
          <div className="mt-3 space-y-3">{session.turns.filter((t) => t.text).map((t) => <p key={t.n} dir="auto" className="text-[15px] leading-relaxed"><b className={`mr-2 text-sm ${t.role === 'user' ? 'text-text-secondary' : 'text-accent-text'}`}>{t.role === 'user' ? 'You' : partner.name}</b>{t.text}{t.data.cut ? ' …' : ''}</p>)}</div>
        </details>
      )}
    </div>
  );
}
