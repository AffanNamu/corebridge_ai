'use client';

import { Check, Pencil, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { BASIS, expects, GROUPS, statusOf, toneOf, type Visual, type VisualRecord } from '@/lib/visual';

const TONE = { good: 'text-success', bad: 'text-error', plain: 'text-text-muted' };

/** What ARO remembers about a project: where each thing comes from, and the user can correct or delete all of it. */
export function VisualMemory({ visual, busy, onCorrect, onDelete, onPhoto }: {
  visual: Visual; busy: boolean; onCorrect: (r: VisualRecord, change: { text?: string; value?: number }) => void; onDelete: (r: VisualRecord) => void; onPhoto: (id: string) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [history, setHistory] = useState(false);
  const live = visual.records.filter((r) => r.status !== 'superseded');
  const old = visual.records.filter((r) => r.status === 'superseded');
  const isNumber = (r: VisualRecord) => typeof r.body.value === 'number';

  const row = (r: VisualRecord) => {
    const photo = visual.images.find((i) => i.id === r.image_id);
    const save = () => {
      const t = draft.trim();
      if (isNumber(r)) { const n = Number(t.replace(',', '.')); if (t && Number.isFinite(n)) onCorrect(r, { value: n }); } else if (t) onCorrect(r, { text: t });
      setEditing(null);
    };
    return (
      <li key={r.id} className="group rounded-xl border border-border bg-surface p-3 text-sm">
        {editing === r.id ? (
          <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <input className="input min-w-0 flex-1 py-1.5 text-sm" autoFocus inputMode={isNumber(r) ? 'decimal' : 'text'} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Correct it" />
            {isNumber(r) && <span className="text-text-muted">{r.body.unit}</span>}
            <button className="p-1.5 text-success" aria-label="Save"><Check size={16} aria-hidden /></button>
            <button type="button" className="p-1.5 text-text-muted" aria-label="Cancel" onClick={() => setEditing(null)}><X size={16} aria-hidden /></button>
          </form>
        ) : (
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="break-words">{r.text}{statusOf(r) && <span className={`font-semibold ${TONE[toneOf(r)]}`}> · {statusOf(r)}</span>}</p>
              <p className="mt-0.5 text-xs text-text-muted">
                {r.ref} · {BASIS[r.basis]}{r.kind === 'measurement' && r.body.result ? ` · expected ${r.body.result}` : ''}{r.kind === 'test' && r.body.result ? ` · ${r.body.result}` : ''}
                {r.kind === 'test' && r.status === 'next' && expects(r.body) ? ` · expect ${expects(r.body)}` : ''}{r.evidence.length ? ` · based on ${r.evidence.join(', ')}` : ''}
                {photo && <> · <button className="underline" onClick={() => onPhoto(photo.id)}>photo {photo.n}</button></>}
              </p>
              {r.body.reason && <p className="mt-0.5 text-xs text-text-secondary">{r.body.reason}</p>}
            </div>
            {r.status !== 'superseded' && <button className="p-1 text-text-muted hover:text-text-primary" disabled={busy} aria-label={`Correct ${r.ref}`} title="Correct" onClick={() => { setEditing(r.id); setDraft(isNumber(r) ? String(r.body.value) : r.text); }}><Pencil size={14} aria-hidden /></button>}
            <button className="p-1 text-text-muted hover:text-error" disabled={busy} aria-label={`Delete ${r.ref}`} title="Delete" onClick={() => { if (confirm(`Delete "${r.text.slice(0, 80)}" from this project's memory?`)) onDelete(r); }}><Trash2 size={14} aria-hidden /></button>
          </div>
        )}
      </li>
    );
  };

  if (!visual.records.length) return <p className="text-sm text-text-muted">Nothing yet. What you measure, see and decide is kept here.</p>;
  return (
    <div className="space-y-4" data-testid="visual-memory">
      {GROUPS.map(([kind, title]) => {
        const rs = live.filter((r) => r.kind === kind);
        return rs.length > 0 && <section key={kind}><h3 className="mb-2 text-sm font-semibold">{title}</h3><ul className="space-y-2">{rs.map(row)}</ul></section>;
      })}
      {old.length > 0 && (
        <section>
          <button className="text-sm font-semibold underline" aria-expanded={history} onClick={() => setHistory(!history)}>{history ? 'Hide' : 'Show'} replaced entries ({old.length})</button>
          {history && <ul className="mt-2 space-y-2 opacity-80">{old.map(row)}</ul>}
        </section>
      )}
    </div>
  );
}
