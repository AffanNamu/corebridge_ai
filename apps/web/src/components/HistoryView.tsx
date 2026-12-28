'use client';

import { jobWord, plainOf } from '@/lib/jobStates';
import { confirm, prompt } from '@/lib/pidgin';
import Link from 'next/link';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive, Box, CalendarDays, Clock, Code2, FolderGit2, Image as ImageIcon, Info, MessageSquare, MoreHorizontal, Music, Pencil,
  Pin, Search, Sparkles, Telescope, Trash2, Video, X,
} from 'lucide-react';
import { JobStateGlyph } from '@/components/Icons';
import { ACTIVE, type Job } from '@/lib/api';

// History in the glass design (same as the app): search, Chats / Code / Jobs, items grouped by day with a count, and
// a ••• menu on chats to rename, archive, pin to the top or delete.

export type Tab = 'chats' | 'code' | 'jobs';
export interface Chat { id: string; title: string; updatedAt: number; pinned: boolean; archived: boolean }
export interface Task { id: string; title: string; repo: string; status: string; updatedAt: number }

const ORDER = ['Today', 'Yesterday', 'Previous 7 Days', 'Previous 30 Days', 'Older'];
const STATUS: Record<string, string> = {
  paused: 'Paused', awaiting_confirmation: 'Waiting for your approval', awaiting_input: 'Waiting for your answer', error: 'Stopped with an error',
};

export function sectionFor(at: number, now = new Date()): string {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(now) - day(new Date(at))) / 86_400_000);
  if (diff <= 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff <= 7) return 'Previous 7 Days';
  if (diff <= 30) return 'Previous 30 Days';
  return 'Older';
}

/** "2:16 PM" today, "Dec 10 • 1:24 PM" before. */
export function timeLabel(at: number, now = new Date()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return time;
  if (d.getFullYear() === now.getFullYear()) return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} • ${time}`;
  return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}

/** The icon that tells what a chat was about, from its title (chats don't store a kind). */
export function chatIcon(title: string) {
  const t = title.toLowerCase();
  const has = (words: string[]) => words.some((w) => new RegExp(`\\b${w}`).test(t));
  if (has(['3d', 'model', 'mesh', 'blender', 'glb'])) return Box;
  if (has(['image', 'picture', 'photo', 'logo', 'poster', 'drawing', 'illustration', 'wallpaper'])) return ImageIcon;
  if (has(['video', 'clip', 'animation', 'shorts', 'reel'])) return Video;
  if (has(['song', 'music', 'lyrics', 'beat', 'track'])) return Music;
  if (has(['code', 'bug', 'function', 'script', 'api', 'repo', 'flutter', 'python', 'javascript'])) return Code2;
  if (has(['research', 'report', 'study', 'compare'])) return Telescope;
  return MessageSquare;
}

function groupByDay<T>(items: T[], at: (x: T) => number): [string, T[]][] {
  const m = new Map<string, T[]>();
  for (const x of items) {
    const s = sectionFor(at(x));
    m.set(s, [...(m.get(s) ?? []), x]);
  }
  return ORDER.filter((s) => m.has(s)).map((s) => [s, m.get(s)!]);
}

export function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  const Icon = title === 'Pinned' ? Pin : title === 'Archived' ? Archive : title === 'Today' || title === 'Yesterday' ? Clock : CalendarDays;
  return (
    <section className="mt-7">
      <div className="mb-3 flex items-center gap-2.5 px-1">
        <Icon size={20} className="text-text-secondary" aria-hidden />
        <h2 className="flex-1 text-[17px] font-bold">{title}</h2>
        <span className="glass rounded-full px-3 py-1 text-[13px] font-medium text-text-secondary">{count} {count === 1 ? 'item' : 'items'}</span>
      </div>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

interface MenuItem { label: string; icon: typeof Pin; onClick: () => void; danger?: boolean }

/** `label` says whose menu this is, where a page has several. */
export function MoreMenu({ items, label = 'More', disabled }: { items: MenuItem[]; label?: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button type="button" aria-label={label} disabled={disabled} aria-haspopup="menu" aria-expanded={open} onClick={(e) => { e.preventDefault(); setOpen((o) => !o); }}
        className="flex h-10 w-10 items-center justify-center rounded-full border border-border bg-surface text-text-secondary transition hover:text-text-primary">
        <MoreHorizontal size={20} aria-hidden />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-12 z-20 w-52 overflow-hidden rounded-2xl border border-border bg-surface py-1.5 shadow-2xl">
          {items.map((it) => (
            <button key={it.label} role="menuitem" type="button" onClick={(e) => { e.preventDefault(); setOpen(false); it.onClick(); }}
              className={`flex w-full items-center gap-3.5 px-4 py-3 text-left text-[15px] font-medium hover:bg-raised ${it.danger ? 'mt-1 border-t border-border text-error' : 'text-text-primary'}`}>
              <it.icon size={19} aria-hidden className={it.danger ? '' : 'text-text-secondary'} />{it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function GlassItem({ icon, title, sub, subIcon = Clock, subError, href, onClick, right }: {
  icon: ReactNode; title: string; sub: string; subIcon?: typeof Clock; subError?: boolean; href?: string; onClick?: () => void; right?: ReactNode;
}) {
  const SubIcon = subIcon;
  const body = (
    <>
      <span className="icon-tile">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base font-bold tracking-tight text-text-primary">{title}</span>
        <span className={`mt-1 flex items-center gap-1.5 text-[13px] ${subError ? 'text-error' : 'text-text-muted'}`}>
          <SubIcon size={14} aria-hidden className="shrink-0" /><span className="truncate">{sub}</span>
        </span>
      </span>
    </>
  );
  return (
    <div className="glass-card flex items-center gap-3.5 py-3.5 pl-3.5 pr-3 transition hover:-translate-y-px">
      {href ? <Link href={href} className="flex min-w-0 flex-1 items-center gap-3.5">{body}</Link>
        : <button type="button" onClick={onClick} disabled={!onClick} className="flex min-w-0 flex-1 items-center gap-3.5 text-left disabled:cursor-default">{body}</button>}
      {right}
    </div>
  );
}

export interface HistoryViewProps {
  tab: Tab;
  onTab: (t: Tab) => void;
  chats: Chat[] | null;
  tasks: Task[] | null;
  jobs: Job[] | null;
  error?: string | null;
  onNewChat: () => void;
  onSave: (id: string, change: Partial<Pick<Chat, 'title' | 'pinned' | 'archived'>>) => void;
  onDelete: (c: Chat) => void;
  onOpenAsset: (assetId: string) => void;
  onCancelJob: (j: Job) => void;
}

/** History's page content (data comes from the History page, or from a preview). */
export function HistoryView({ tab, onTab: setTab, chats, tasks, jobs, error, onNewChat, onSave: save, onDelete, onOpenAsset, onCancelJob }: HistoryViewProps) {
  const [q, setQ] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const match = useCallback((...texts: string[]) => !q.trim() || texts.some((t) => t.toLowerCase().includes(q.trim().toLowerCase())), [q]);

  const rename = (c: Chat) => {
    const t = prompt('Rename chat', c.title)?.trim();
    if (t && t !== c.title) save(c.id, { title: t.slice(0, 120) });
  };
  const chatCard = (c: Chat) => {
    const Icon = chatIcon(c.title);
    return (
      <GlassItem key={c.id} href={`/chat/?c=${c.id}`} icon={<Icon size={22} aria-hidden />} title={c.title} sub={timeLabel(c.updatedAt)}
        right={<>
          {c.pinned && <Pin size={16} className="text-accent-text" aria-label="Pinned" />}
          <MoreMenu items={[
            { label: 'Rename', icon: Pencil, onClick: () => rename(c) },
            { label: c.archived ? 'Unarchive' : 'Archive', icon: Archive, onClick: () => save(c.id, { archived: !c.archived }) },
            { label: c.pinned ? 'Unpin' : 'Pin to top', icon: Pin, onClick: () => save(c.id, { pinned: !c.pinned }) },
            { label: 'Delete', icon: Trash2, onClick: () => { if (confirm(`"${c.title}" will be permanently deleted.`)) onDelete(c); }, danger: true },
          ]} />
        </>} />
    );
  };

  const chatView = useMemo(() => {
    if (!chats) return null;
    const shown = chats.filter((c) => match(c.title));
    return { shown, pinned: shown.filter((c) => c.pinned && !c.archived), archived: shown.filter((c) => c.archived), days: groupByDay(shown.filter((c) => !c.pinned && !c.archived), (c) => c.updatedAt) };
  }, [chats, match]);

  const empty = (text: string) => <p className="glass-card mt-8 p-8 text-center text-[15px] text-text-muted">{text}</p>;
  const noMatch = `No results for "${q}"`;

  return (
        <div className="min-h-full">
          <div className="mx-auto max-w-3xl px-5 pb-16 pt-8 sm:pt-12">
            <header className="flex items-start gap-4">
              <div className="min-w-0 flex-1">
                <h1 className="text-[34px] font-extrabold leading-tight tracking-tight">History</h1>
                <p className="mt-2 text-[15px] text-text-secondary">Review and manage your past AI conversations.</p>
              </div>
              <button type="button" className="pill-gradient shrink-0" onClick={onNewChat}><Sparkles size={18} aria-hidden />New Chat</button>
            </header>

            <label className="glass-card mt-6 flex h-[52px] items-center gap-3 px-4">
              <Search size={22} className="text-text-muted" aria-hidden />
              <input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search"
                placeholder={tab === 'code' ? 'Search tasks or repos…' : tab === 'jobs' ? 'Search jobs…' : 'Search conversations…'}
                className="min-w-0 flex-1 bg-transparent text-[15px] text-text-primary placeholder:text-text-muted focus:outline-none" />
              {q && <button type="button" aria-label="Clear" onClick={() => setQ('')} className="text-text-muted hover:text-text-primary"><X size={18} aria-hidden /></button>}
            </label>

            <div role="tablist" className="glass mt-3.5 flex rounded-full p-[5px]">
              {([['chats', 'Chats', MessageSquare], ['code', 'Code', Code2], ['jobs', 'Jobs', Sparkles]] as const).map(([id, label, Icon]) => (
                <button key={id} role="tab" type="button" aria-selected={tab === id} onClick={() => setTab(id)}
                  className={`flex h-[42px] flex-1 items-center justify-center gap-2 rounded-full text-[15px] transition ${tab === id ? 'seg-on font-bold text-accent-text' : 'font-medium text-text-secondary hover:text-text-primary'}`}>
                  <Icon size={18} aria-hidden />{label}
                </button>
              ))}
            </div>

            {error && <p role="alert" className="mt-4 rounded-2xl border border-error/40 bg-error/10 px-4 py-3 text-sm text-error">{error}</p>}

            {tab === 'chats' && (!chatView ? empty('Loading…') : chats!.length === 0 ? (
              <div className="glass-card mt-8 flex flex-col items-center p-10 text-center">
                <span className="icon-tile h-20 w-20 rounded-3xl"><MessageSquare size={36} aria-hidden /></span>
                <h2 className="mt-5 text-xl font-bold">No conversations yet</h2>
                <p className="mt-2 text-[15px] text-text-secondary">Chats you start are saved here, so you can pick up where you left off.</p>
                <button type="button" className="pill-gradient mt-6" onClick={onNewChat}><Sparkles size={18} aria-hidden />Start a new chat</button>
              </div>
            ) : chatView.shown.length === 0 ? empty(noMatch) : (
              <>
                {chatView.pinned.length > 0 && <Section title="Pinned" count={chatView.pinned.length}>{chatView.pinned.map(chatCard)}</Section>}
                {chatView.days.map(([s, items]) => <Section key={s} title={s} count={items.length}>{items.map(chatCard)}</Section>)}
                {chatView.archived.length > 0 && (
                  <div className="mt-7 text-center">
                    <button type="button" className="btn-ghost" onClick={() => setShowArchived((v) => !v)}>
                      <Archive size={16} aria-hidden />{showArchived ? 'Hide archived' : `Archived (${chatView.archived.length})`}
                    </button>
                  </div>
                )}
                {showArchived && chatView.archived.length > 0 && <Section title="Archived" count={chatView.archived.length}>{chatView.archived.map(chatCard)}</Section>}
              </>
            ))}

            {tab === 'code' && (() => {
              if (!tasks) return empty('Loading…');
              const shown = tasks.filter((t) => match(t.title, t.repo));
              if (shown.length === 0) return empty(q ? noMatch : 'No code tasks yet. Tasks you give ARO in Code Studio are saved here.');
              return groupByDay(shown, (t) => t.updatedAt).map(([s, items]) => (
                <Section key={s} title={s} count={items.length}>
                  {items.map((t) => (
                    <GlassItem key={t.id} href={`/code-studio/?chat=${t.id}`} icon={<Code2 size={22} aria-hidden />} title={t.title} subIcon={FolderGit2}
                      subError={t.status === 'error'} sub={`${t.repo || 'No repository'} · ${STATUS[t.status] ?? 'Done'} · ${timeLabel(t.updatedAt)}`} />
                  ))}
                </Section>
              ));
            })()}

            {tab === 'jobs' && (() => {
              if (!jobs) return empty('Loading…');
              const shown = jobs.filter((j) => match(j.title));
              if (shown.length === 0) return empty(q ? noMatch : 'No background jobs yet. Ask ARO for a research report, or to make a song or a video, and approve the plan.');
              return groupByDay(shown, (j) => new Date(j.created_at).getTime()).map(([s, items]) => (
                <Section key={s} title={s} count={items.length}>
                  {items.map((j) => (
                    <GlassItem key={j.id} icon={<JobStateGlyph state={j.state} />} title={j.title}
                      onClick={j.asset_id ? () => onOpenAsset(j.asset_id!) : undefined}
                      subIcon={j.state === 'failed' ? Info : Clock} subError={j.state === 'failed'}
                      sub={`${j.state === 'failed' ? j.error_message : plainOf(j) === 'working' && j.stage ? j.stage : jobWord(j)} · ${timeLabel(new Date(j.created_at).getTime())}`}
                      right={ACTIVE.has(j.state) ? <button type="button" className="text-sm font-semibold text-accent-text" onClick={() => onCancelJob(j)}>Cancel</button> : undefined} />
                  ))}
                </Section>
              ));
            })()}
          </div>
        </div>
  );
}
