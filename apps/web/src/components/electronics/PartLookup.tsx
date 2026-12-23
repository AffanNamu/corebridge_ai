'use client';

import { type FormEvent, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, FileText, Loader2, Plus, Search } from 'lucide-react';
import { findParts, getPart, matchNote, packageName, type PartFound, type PartRow, type Pin, pinKind, pinName, pinsWith } from '@/lib/parts';

const EXAMPLES = ['LM317', 'STM32F103C8T6', '3.3 V regulator 500 mA', 'N-channel MOSFET 60 V'];

/** Look up a real part: its pins, package and data sheet. */
export function PartLookup({ onUse }: { /** Puts the part into the brief. */ onUse: (text: string) => void }) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<PartFound | null>(null);
  const [open, setOpen] = useState<(PartRow & { pins: Pin[] }) | null>(null);
  const [busy, setBusy] = useState<'search' | 'more' | number | null>(null);
  const [error, setError] = useState('');
  const asked = useRef('');

  const run = async (what: 'search' | 'more' | number, work: () => Promise<void>) => {
    setBusy(what);
    setError('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };
  const search = (text: string) => {
    const q = text.trim();
    if (q.length < 2 || busy !== null) return;
    setQuery(q);
    void run('search', async () => {
      const r = await findParts(q);
      asked.current = q;
      setFound(r);
      setOpen(null);
      const only = r.parts.length === 1 ? r.parts[0] : undefined;
      if (only) setOpen(await getPart(only.id));
    });
  };
  const more = () => run('more', async () => {
    const r = await findParts(asked.current, found!.parts.length);
    setFound((f) => (f ? { ...f, more: r.more, parts: [...f.parts, ...r.parts.filter((p) => !f.parts.some((x) => x.id === p.id))] } : f));
  });

  return (
    <section className="card mt-4 p-5" aria-labelledby="lookup">
      <h2 id="lookup" className="font-semibold">Look up a part</h2>
      <p className="mt-1 text-sm text-text-secondary">Pins, package and data sheet of 20,888 real parts.</p>
      <form className="mt-3 flex gap-2" role="search" onSubmit={(e: FormEvent) => { e.preventDefault(); search(query); }}>
        <input className="input min-w-0 flex-1 py-2.5" type="search" enterKeyHint="search" maxLength={200} autoComplete="off" spellCheck={false} aria-label="Part number or what it does" placeholder="Part number or what it does" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button type="submit" className="btn-ghost px-4" disabled={busy !== null || query.trim().length < 2} aria-label="Search">
          {busy === 'search' ? <Loader2 size={18} aria-hidden className="motion-safe:animate-spin" /> : <Search size={18} aria-hidden />}
          <span className="hidden sm:inline">Search</span>
        </button>
      </form>
      {!found && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <span className="text-text-muted">Examples:</span>
          {EXAMPLES.map((x) => <button key={x} type="button" translate="no" className="text-accent-text underline-offset-2 hover:underline" onClick={() => search(x)}>{x}</button>)}
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-text-secondary">{error}</p>}
      <div aria-live="polite">{found && !open && matchNote(found) && <p className="mt-3 text-sm text-text-secondary">{matchNote(found)}</p>}</div>
      {found && !open && found.parts.length > 0 && (
        <>
          <ul className="mt-3 divide-y divide-border border-y border-border">
            {found.parts.map((p) => (
              <li key={p.id}>
                <button type="button" className="flex w-full items-center gap-3 rounded-lg px-1 py-3 text-start hover:bg-raised" disabled={busy !== null} onClick={() => run(p.id, async () => setOpen(await getPart(p.id)))}>
                  <span translate="no" className="min-w-0 flex-1">
                    <span className="block font-medium">{p.name}</span>
                    <span className="block text-sm text-text-secondary">{p.about}</span>
                  </span>
                  <span className="shrink-0 text-end text-sm text-text-muted">{`${p.pin_count} pins`}</span>
                  {busy === p.id ? <Loader2 size={18} aria-hidden className="shrink-0 motion-safe:animate-spin" /> : <ChevronRight size={18} aria-hidden className="shrink-0 text-text-muted rtl:rotate-180" />}
                </button>
              </li>
            ))}
          </ul>
          {found.more && <button type="button" className="btn-ghost mt-3" disabled={busy !== null} onClick={more}>{busy === 'more' ? 'Loading…' : 'Show more'}</button>}
        </>
      )}
      {open && <PartDetails key={open.id} part={open} note={found && found.parts.length === 1 ? matchNote(found) : ''} onBack={found && found.parts.length > 1 ? () => setOpen(null) : undefined} onUse={onUse} />}
      {found && <p className="mt-4 text-xs text-text-muted">Source: <a className="underline underline-offset-2" href="https://www.kicad.org/libraries/license/" target="_blank" rel="noreferrer">KiCad library, CC BY-SA 4.0</a></p>}
    </section>
  );
}

function PartDetails({ part, note, onBack, onUse }: { part: PartRow & { pins: Pin[] }; note: string; onBack?: () => void; onUse: (text: string) => void }) {
  const [words, setWords] = useState('');
  const [added, setAdded] = useState(false);
  const pins = pinsWith(part.pins, words), kinds = part.pins.some((p) => pinKind(p[2])), uses = part.pins.some((p) => p[3]?.length);
  return (
    <article className="mt-4">
      {onBack && <button type="button" className="mb-3 flex items-center gap-1.5 text-sm text-accent-text hover:underline" onClick={onBack}><ArrowLeft size={16} aria-hidden className="rtl:rotate-180" />Back to the results</button>}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 translate="no" className="text-lg font-semibold">{part.name}</h3>
          <p translate="no" className="text-sm text-text-secondary">{part.about}</p>
          <p className="mt-1 text-sm text-text-muted"><span translate="no">{part.package ? `${packageName(part.package)}, ` : ''}</span><span>{`${part.pin_count} pins`}</span></p>
          {note && <p className="mt-2 max-w-prose text-sm text-text-secondary">{note}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {part.sheet && <a className="btn-ghost px-4" href={part.sheet} target="_blank" rel="noreferrer"><FileText size={18} aria-hidden />Data sheet</a>}
          <button type="button" className="btn-ghost px-4" disabled={added} onClick={() => { onUse(part.name); setAdded(true); }}><Plus size={18} aria-hidden />{added ? 'Added to your brief' : 'Use in my design'}</button>
        </div>
      </div>
      {part.pins.length > 12 && <input className="input mt-4 py-2.5" type="search" aria-label="Find a pin" placeholder="Find a pin" value={words} onChange={(e) => setWords(e.target.value)} />}
      {pins.length === 0 ? <p className="mt-3 text-sm text-text-muted">{words ? 'No pin has this name.' : 'The library has no pins for this part.'}</p> : (
        <div className="mt-4 max-h-[26rem] overflow-auto rounded-xl border border-border" tabIndex={0} role="region" aria-label="Pins">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-raised text-start text-text-secondary">
              <tr><th className="px-3 py-2 text-start font-medium">Pin</th><th className="px-3 py-2 text-start font-medium">Name</th>{kinds && <th className="px-3 py-2 text-start font-medium">Kind</th>}{uses && <th className="hidden px-3 py-2 text-start font-medium md:table-cell">Other uses</th>}</tr>
            </thead>
            <tbody>
              {pins.map((p) => (
                <tr key={p[0]} className="border-t border-border align-top">
                  <td translate="no" className="px-3 py-2 tabular-nums text-text-secondary">{p[0]}</td>
                  <td translate="no" className="px-3 py-2 font-medium">
                    {p[1] ? <PinName name={p[1]} /> : <span className="text-text-muted">-</span>}
                    {p[3]?.length ? <span className="mt-0.5 block text-xs font-normal text-text-muted md:hidden">{p[3].join(', ')}</span> : null}
                  </td>
                  {kinds && <td className="px-3 py-2 text-text-secondary">{pinKind(p[2])}</td>}
                  {uses && <td translate="no" className="hidden px-3 py-2 text-text-muted md:table-cell">{p[3]?.join(', ')}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-sm text-text-muted">Pin numbers are for this package only. Compare them with the data sheet before you solder.</p>
    </article>
  );
}

const PinName = ({ name }: { name: string }) => <>{pinName(name).map((x, i) => (x.low ? <span key={i} className="overline" title="Active when low">{x.text}</span> : <span key={i}>{x.text}</span>))}</>;
