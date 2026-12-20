'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, Bot, CircleStop, CornerDownLeft, Delete, Hand, MousePointerClick, Pause, Play, Space } from 'lucide-react';
import type { BrowserFrame } from '@/lib/browserTask';

export type ControlOp = 'take' | 'pause' | 'give_back' | 'cancel';
export type UserAction =
  | { type: 'tap'; x: number; y: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: string }
  | { type: 'scroll'; dx?: number; dy: number }
  | { type: 'back' };

/** The buttons under a running browser task. The server keeps the lock: while you have control or have paused, ARO
 *  does nothing on the page. */
export function BrowserControlBar({ owner, takeover, busy, onControl }: {
  owner: 'aro' | 'user' | 'paused'; takeover: boolean; busy: boolean; onControl: (op: ControlOp) => void;
}) {
  const take = (primary: boolean) => (
    <button data-testid="browser-take" className={primary ? 'btn-primary' : 'btn-ghost'} disabled={busy} onClick={() => onControl('take')}>
      <Hand size={16} aria-hidden />Take control
    </button>
  );
  return (
    <div data-testid="browser-control-bar" className="flex flex-wrap items-center gap-2 px-3 pt-2.5">
      {owner === 'user' ? (
        <button data-testid="browser-give-back" className="btn-primary" disabled={busy} onClick={() => onControl('give_back')}>
          <Bot size={16} aria-hidden />Hand back to ARO
        </button>
      ) : owner === 'paused' ? (
        <>
          <button data-testid="browser-carry-on" className="btn-primary" disabled={busy} onClick={() => onControl('give_back')}>
            <Play size={16} aria-hidden />Carry on
          </button>
          {takeover && take(false)}
        </>
      ) : (
        <>
          {takeover && take(true)}
          <button data-testid="browser-pause" className="btn-ghost" disabled={busy} onClick={() => onControl('pause')}>
            <Pause size={16} aria-hidden />Pause
          </button>
        </>
      )}
      <button data-testid="browser-stop" className="btn text-error" disabled={busy} onClick={() => onControl('cancel')}>
        <CircleStop size={16} aria-hidden />Stop
      </button>
    </div>
  );
}

const KEYS = new Set(['Enter', 'Tab', 'Backspace', 'Delete', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);

/** Joins typed letters that follow each other into one text action. */
function merge(actions: UserAction[]): UserAction[] {
  const out: UserAction[] = [];
  for (const a of actions) {
    const last = out.at(-1);
    if (a.type === 'text' && last?.type === 'text' && last.text.length + a.text.length <= 500) last.text += a.text;
    else if (a.type === 'scroll' && last?.type === 'scroll') last.dy = Math.max(-5000, Math.min(5000, last.dy + a.dy));
    else out.push({ ...a });
  }
  return out.slice(0, 20);
}

/** The page while you control it: click the picture to click the page, scroll over it, and type with your keyboard
 *  (or the box below). Each input comes back with a fresh picture; it also refreshes every few seconds. Nothing typed
 *  here is kept: it goes to the page and the server forgets it. */
export function BrowserTakeoverPanel({ onInput, refreshMs = 4000 }: {
  onInput: (actions: UserAction[]) => Promise<BrowserFrame>; refreshMs?: number;
}) {
  const [frame, setFrame] = useState<BrowserFrame | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(false);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const queue = useRef<UserAction[]>([]);
  const flushTimer = useRef<ReturnType<typeof setTimeout>>();
  const refreshTimer = useRef<ReturnType<typeof setTimeout>>();
  const busy = useRef(false);
  const img = useRef<HTMLImageElement>(null);
  const alive = useRef(true);

  const send = useCallback(async (actions: UserAction[]) => {
    if (busy.current) { queue.current.push(...actions); return; }
    busy.current = true;
    setSending(true);
    clearTimeout(refreshTimer.current);
    let retry = refreshMs;
    try {
      const f = await onInput(merge(actions));
      if (!alive.current) return;
      setFrame(f);
      setNote(null);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const finishing = msg.includes('finishing its step');
      if (finishing) retry = 1500;
      if (alive.current) setNote(finishing ? 'ARO is finishing its step. The page opens for you in a moment…' : msg);
    } finally {
      busy.current = false;
      if (alive.current) {
        setSending(false);
        // Input that arrived while sending goes next; otherwise refresh the picture later.
        const next = queue.current.splice(0);
        if (next.length) void send(next);
        else refreshTimer.current = setTimeout(() => void send([]), retry);
      }
    }
  }, [onInput, refreshMs]);

  useEffect(() => {
    alive.current = true;
    void send([]);
    return () => { alive.current = false; clearTimeout(refreshTimer.current); clearTimeout(flushTimer.current); };
  }, [send]);

  /** Typing and scrolling are gathered for a moment, then sent together. */
  const later = (a: UserAction) => {
    queue.current.push(a);
    clearTimeout(flushTimer.current);
    flushTimer.current = setTimeout(() => { if (!busy.current) void send(queue.current.splice(0)); }, 300);
  };

  const click = (e: React.MouseEvent<HTMLImageElement>) => {
    const el = img.current;
    if (!el || !el.naturalWidth) return;
    const r = el.getBoundingClientRect();
    const x = Math.round(((e.clientX - r.left) / r.width) * el.naturalWidth);
    const y = Math.round(((e.clientY - r.top) / r.height) * el.naturalHeight);
    void send([{ type: 'tap', x, y }]);
  };

  const keyDown = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); later({ type: 'key', key: 'Shift+Tab' }); return; }
    if (KEYS.has(e.key)) { e.preventDefault(); later({ type: 'key', key: e.key }); return; }
    if (e.key === ' ') { e.preventDefault(); later({ type: 'text', text: ' ' }); return; }
    if (e.key.length === 1) { e.preventDefault(); later({ type: 'text', text: e.key }); }
  };

  const typeBox = () => {
    if (!text) return;
    void send([{ type: 'text', text: text.slice(0, 500) }]);
    setText('');
  };

  const chips: [string, string, typeof Hand | null, UserAction][] = [
    ['tab', 'Tab', null, { type: 'key', key: 'Tab' }],
    ['enter', 'Enter', CornerDownLeft, { type: 'key', key: 'Enter' }],
    ['backspace', 'Delete', Delete, { type: 'key', key: 'Backspace' }],
    ['space', 'Space', Space, { type: 'key', key: 'Space' }],
    ['up', 'Up', ArrowUp, { type: 'scroll', dy: -400 }],
    ['down', 'Down', ArrowDown, { type: 'scroll', dy: 400 }],
    ['back', 'Back', ArrowLeft, { type: 'back' }],
    ['esc', 'Esc', null, { type: 'key', key: 'Escape' }],
  ];

  return (
    <div data-testid="browser-takeover">
      <div className="px-2.5 pt-2.5">
        <div
          data-testid="browser-takeover-page"
          tabIndex={0}
          role="application"
          aria-label="The page you control. Click to click it, type to type into it."
          onKeyDown={keyDown}
          onPaste={(e) => { const t = e.clipboardData.getData('text'); if (t) { e.preventDefault(); void send([{ type: 'text', text: t.slice(0, 500) }]); } }}
          onWheel={(e) => later({ type: 'scroll', dy: Math.round(e.deltaY) })}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          className={`relative overflow-hidden rounded-2xl bg-accent/5 outline-none ring-2 transition ${focused ? 'ring-accent' : 'ring-transparent'}`}
          style={{ aspectRatio: size ? `${size.w} / ${size.h}` : '16 / 9' }}
        >
          {frame ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img ref={img} src={`data:${frame.mime};base64,${frame.data}`} alt="The page you control" onClick={click} draggable={false}
              onLoad={(e) => { const t = e.currentTarget; if (t.naturalWidth) setSize({ w: t.naturalWidth, h: t.naturalHeight }); }}
              className="absolute inset-0 size-full cursor-pointer select-none" />
          ) : (
            <div className="absolute inset-0 grid place-items-center p-5 text-center text-[13px] text-text-secondary">{note ?? 'Opening the page for you…'}</div>
          )}
          <div className="pointer-events-none absolute bottom-2 right-2 flex items-center gap-1.5 rounded-full bg-surface/80 px-2.5 py-1 text-[11.5px] font-semibold text-text-primary backdrop-blur">
            <MousePointerClick size={13} aria-hidden className="text-accent-text" />
            {sending ? 'Sending…' : focused ? 'Typing goes to the page' : 'Click the page, then type'}
          </div>
        </div>
      </div>
      {note && frame && <p data-testid="browser-takeover-note" className="px-3.5 pt-2 text-[13px] text-warning">{note}</p>}
      <div className="flex items-center gap-2 px-3 pt-2.5">
        <input data-testid="browser-takeover-text" className="input flex-1" value={text} maxLength={500} disabled={!frame}
          autoComplete="off" spellCheck={false} placeholder="Or type here, then Enter"
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); typeBox(); } }} />
        <button data-testid="browser-takeover-send" className="btn-primary" disabled={!frame || sending || !text} onClick={typeBox} aria-label="Type it">
          <CornerDownLeft size={16} aria-hidden />
        </button>
      </div>
      <div className="flex gap-1.5 overflow-x-auto px-3 pt-2">
        {chips.map(([id, label, Icon, action]) => (
          <button key={id} data-testid={`browser-key-${id}`} disabled={!frame || sending} onClick={() => void send([action])}
            className="flex shrink-0 items-center gap-1 rounded-full border border-border bg-surface px-2.5 py-1 text-[12.5px] text-text-primary disabled:opacity-50">
            {Icon && <Icon size={14} aria-hidden />}{label}
          </button>
        ))}
      </div>
      <p className="px-3.5 pt-2 text-[11.5px] text-text-muted">You have control. ARO waits and does nothing on the page. What you type goes to the page and is not saved.</p>
    </div>
  );
}
