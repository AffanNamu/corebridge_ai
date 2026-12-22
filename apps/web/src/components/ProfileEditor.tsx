'use client';

import { confirm } from '@/lib/pidgin';
import { useCallback, useEffect, useState } from 'react';
import { Lock, Plus, X } from 'lucide-react';
import type { Asset } from '@/lib/api';
import {
  type Application, OPPORTUNITY_LABEL, type Profile, type ProfileData, type ProfileRow, SKILL_LABEL, STATUS_LABEL,
} from '@/lib/profile';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface ProfileCalls {
  load: () => Promise<Profile>;
  save: (data: ProfileData, version: number) => Promise<Profile>;
  remove: () => Promise<unknown>;
  applications: () => Promise<Application[]>;
  updateApplication: (id: string, patch: Record<string, unknown>) => Promise<unknown>;
  deleteApplication: (id: string) => Promise<unknown>;
  libraryDocuments: () => Promise<Asset[]>;
}

type ListKey = 'education' | 'work' | 'languages' | 'answers';
type Field = { key: string; label: string; long?: boolean; required?: boolean };

const LISTS: { key: ListKey; title: string; hint?: string; fields: Field[]; line: (r: ProfileRow) => string; sub: (r: ProfileRow) => string | undefined }[] = [
  {
    key: 'education', title: 'Education',
    fields: [{ key: 'school', label: 'School or university', required: true }, { key: 'qualification', label: 'Qualification' }, { key: 'field', label: 'Subject' }, { key: 'start', label: 'From (year)' }, { key: 'end', label: 'To (year, or now)' }, { key: 'grade', label: 'Grade' }],
    line: (r) => [[r.qualification, r.field].filter(Boolean).join(', '), r.school].filter(Boolean).join(' · '),
    sub: (r) => (r.start || r.end ? `${r.start ?? '?'} – ${r.end ?? '?'}` : undefined),
  },
  {
    key: 'work', title: 'Work history',
    fields: [{ key: 'title', label: 'Job title', required: true }, { key: 'organisation', label: 'Employer', required: true }, { key: 'start', label: 'From (YYYY-MM)' }, { key: 'end', label: 'To (YYYY-MM, or now)' }, { key: 'summary', label: 'What you did', long: true }],
    line: (r) => `${r.title} · ${r.organisation}`,
    sub: (r) => (r.start || r.end ? `${r.start ?? '?'} – ${r.end ?? '?'}` : undefined),
  },
  {
    key: 'languages', title: 'Languages',
    fields: [{ key: 'language', label: 'Language', required: true }, { key: 'level', label: 'Level (e.g. fluent)' }],
    line: (r) => r.language ?? '', sub: (r) => r.level,
  },
  {
    key: 'answers', title: 'Standard answers', hint: 'Answers you give often, such as "Why do you want this role?". ARO uses them as written.',
    fields: [{ key: 'question', label: 'Question', required: true }, { key: 'answer', label: 'Your answer', long: true, required: true }],
    line: (r) => r.question ?? '', sub: (r) => r.answer,
  },
];

/** Your profile (stage 9): the details ARO may use for applications, and the Applications list. */
export function ProfileView({ calls, initialTab = 'profile' }: { calls: ProfileCalls; initialTab?: 'profile' | 'applications' }) {
  const [tab, setTab] = useState(initialTab);
  return (
    <div>
      <div role="tablist" className="mt-4 flex gap-1 border-b border-border">
        {(['profile', 'applications'] as const).map((t) => (
          <button
            key={t} role="tab" aria-selected={tab === t} data-testid={`tab-${t}`} onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-semibold ${tab === t ? 'border-accent text-text-primary' : 'border-transparent text-text-muted hover:text-text-secondary'}`}
          >
            {t === 'profile' ? 'Profile' : 'Applications'}
          </button>
        ))}
      </div>
      {tab === 'profile' ? <Editor calls={calls} /> : <Applications calls={calls} />}
    </div>
  );
}

function Editor({ calls }: { calls: ProfileCalls }) {
  const [data, setData] = useState<ProfileData>({});
  const [version, setVersion] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [skill, setSkill] = useState('');
  const [editing, setEditing] = useState<{ key: ListKey; index: number | null; row: ProfileRow } | null>(null);
  const [docs, setDocs] = useState<Asset[] | null>(null);

  const fill = (p: Profile) => {
    setData(p.profile ?? {});
    setVersion(p.version);
  };

  useEffect(() => {
    calls.load().then(fill).catch((e) => setError(message(e))).finally(() => setLoaded(true));
  }, [calls]);

  const set = (patch: Partial<ProfileData>) => {
    setSaved(false);
    setData((d) => ({ ...d, ...patch }));
  };

  /** The profile as the server takes it: empty fields left out. */
  const clean = (d: ProfileData): ProfileData => {
    const out: ProfileData = {};
    const strip = <T extends Record<string, unknown>>(o: T | undefined) => {
      if (!o) return undefined;
      const r = Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === 'string' ? v.trim() : v !== undefined)) as T;
      return Object.keys(r).length ? r : undefined;
    };
    const name = strip(d.name);
    if (name) out.name = name;
    if (d.email?.trim()) out.email = d.email.trim();
    if (d.phone?.trim()) out.phone = d.phone.trim();
    const loc = strip(d.location);
    if (loc) out.location = loc;
    if (d.headline?.trim()) out.headline = d.headline.trim();
    for (const k of ['links', 'education', 'work', 'skills', 'languages', 'answers', 'documents'] as const) {
      const v = d[k];
      if (Array.isArray(v) && v.length) (out as Record<string, unknown>)[k] = v;
    }
    return out;
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      fill(await calls.save(clean(data), version));
      setSaved(true);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const removeAll = async () => {
    if (!confirm('Delete your profile? ARO forgets these details. Your Library files stay.')) return;
    setBusy(true);
    try {
      await calls.remove();
      fill(await calls.load());
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const pickDocs = async () => {
    try {
      setDocs(await calls.libraryDocuments());
    } catch (e) {
      setError(message(e));
    }
  };

  if (!loaded) return <p className="mt-6 text-sm text-text-muted">Loading…</p>;
  const text = (label: string, testid: string, value: string | undefined, onChange: (v: string) => void, opts: { long?: boolean; type?: string } = {}) => (
    <label className="block">
      <span className="text-xs font-medium text-text-secondary">{label}</span>
      {opts.long
        ? <textarea data-testid={testid} className="input mt-1 w-full" rows={2} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
        : <input data-testid={testid} type={opts.type ?? 'text'} className="input mt-1 w-full" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />}
    </label>
  );
  const skills = data.skills ?? [];
  const documents = data.documents ?? [];

  return (
    <div className="mt-5 space-y-4">
      <div className="flex gap-3 rounded-card border border-accent/30 bg-accent/10 p-3 text-sm text-text-secondary">
        <Lock size={16} aria-hidden className="mt-0.5 shrink-0 text-accent-text" />
        <p>ARO uses these details only for application tasks, and only after you say yes on that task. Never put card numbers, bank details or passwords here: ARO refuses them, and you type those yourself on the site.</p>
      </div>
      {error && <p role="alert" data-testid="profile-error" className="rounded-card bg-error/10 p-3 text-sm text-error">{error}</p>}

      <section className="card p-5">
        <h2 className="text-base font-semibold text-text-primary">About you</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {text('Full name', 'profile-full', data.name?.full, (v) => set({ name: { ...data.name, full: v } }))}
          {text('Email', 'profile-email', data.email, (v) => set({ email: v }), { type: 'email' })}
          {text('Phone', 'profile-phone', data.phone, (v) => set({ phone: v }), { type: 'tel' })}
          {text('Town or city', 'profile-city', data.location?.city, (v) => set({ location: { ...data.location, city: v } }))}
          {text('Country', 'profile-country', data.location?.country, (v) => set({ location: { ...data.location, country: v } }))}
        </div>
        <div className="mt-3">{text('About you, in a line or two', 'profile-headline', data.headline, (v) => set({ headline: v }), { long: true })}</div>
      </section>

      {LISTS.map((l) => {
        const rows = (data[l.key] ?? []) as ProfileRow[];
        return (
          <section key={l.key} className="card p-5" data-testid={`section-${l.key}`}>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-text-primary">{l.title}</h2>
              <button className="btn-ghost text-sm" data-testid={`add-${l.key}`} onClick={() => setEditing({ key: l.key, index: null, row: {} })}><Plus size={14} aria-hidden /> Add</button>
            </div>
            {l.hint && <p className="mt-1 text-xs text-text-muted">{l.hint}</p>}
            {rows.length === 0 && <p className="mt-2 text-sm text-text-muted">Nothing yet.</p>}
            <ul className="mt-2 divide-y divide-border">
              {rows.map((r, i) => (
                <li key={i} className="flex items-start gap-2 py-2">
                  <button className="min-w-0 flex-1 text-left" onClick={() => setEditing({ key: l.key, index: i, row: r })}>
                    <div className="truncate text-sm text-text-primary">{l.line(r)}</div>
                    {l.sub(r) && <div className="line-clamp-2 text-xs text-text-muted">{l.sub(r)}</div>}
                  </button>
                  <button aria-label="Remove" className="text-text-muted hover:text-error" onClick={() => set({ [l.key]: rows.filter((_, j) => j !== i) })}><X size={16} /></button>
                </li>
              ))}
            </ul>
            {editing?.key === l.key && (
              <RowForm
                fields={l.fields} row={editing.row}
                onCancel={() => setEditing(null)}
                onDone={(row) => {
                  const next = [...rows];
                  if (editing.index === null) next.push(row);
                  else next[editing.index] = row;
                  set({ [l.key]: next });
                  setEditing(null);
                }}
              />
            )}
          </section>
        );
      })}

      <section className="card p-5">
        <h2 className="text-base font-semibold text-text-primary">Skills</h2>
        <div className="mt-2 flex flex-wrap gap-2">
          {skills.map((s) => (
            <span key={s} className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-soft px-3 py-1 text-sm text-text-primary">
              {s}<button aria-label={`Remove ${s}`} onClick={() => set({ skills: skills.filter((x) => x !== s) })}><X size={12} /></button>
            </span>
          ))}
        </div>
        <form className="mt-3 flex gap-2" onSubmit={(e) => {
          e.preventDefault();
          const s = skill.trim();
          if (s && !skills.includes(s)) set({ skills: [...skills, s] });
          setSkill('');
        }}>
          <input data-testid="profile-skill" className="input flex-1" placeholder="Add a skill" value={skill} onChange={(e) => setSkill(e.target.value)} />
          <button className="btn-ghost" type="submit">Add</button>
        </form>
      </section>

      <section className="card p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-text-primary">Documents</h2>
          <button className="btn-ghost text-sm" data-testid="add-documents" onClick={pickDocs}><Plus size={14} aria-hidden /> Add from Library</button>
        </div>
        <p className="mt-1 text-xs text-text-muted">Your CV and other files from your Library. ARO asks before every upload.</p>
        {documents.length === 0 && <p className="mt-2 text-sm text-text-muted">Nothing yet.</p>}
        <ul className="mt-2 space-y-1">
          {documents.map((d) => (
            <li key={d.asset_id} className="flex items-center justify-between text-sm text-text-primary">
              {d.label}
              <button aria-label={`Remove ${d.label}`} className="text-text-muted hover:text-error" onClick={() => set({ documents: documents.filter((x) => x.asset_id !== d.asset_id) })}><X size={16} /></button>
            </li>
          ))}
        </ul>
        {docs && (
          <div className="mt-3 rounded-card border border-border p-2">
            {docs.filter((a) => !documents.some((d) => d.asset_id === a.id)).length === 0
              ? <p className="p-2 text-sm text-text-secondary">No other documents in your Library. Upload your CV in a chat or in the Library, then add it here.</p>
              : docs.filter((a) => !documents.some((d) => d.asset_id === a.id)).map((a) => (
                <button key={a.id} className="block w-full rounded px-2 py-1.5 text-left text-sm text-text-primary hover:bg-surface-soft"
                  onClick={() => { set({ documents: [...documents, { asset_id: a.id, label: a.title }] }); setDocs(null); }}>{a.title}</button>
              ))}
            <button className="btn-ghost mt-1 text-sm" onClick={() => setDocs(null)}>Close</button>
          </div>
        )}
      </section>

      <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-border bg-canvas/95 py-3 backdrop-blur">
        <button className="btn-primary" data-testid="profile-save" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save profile'}</button>
        {saved && <span className="text-sm text-success">Profile saved.</span>}
        <button className="btn-ghost ml-auto text-sm text-error" disabled={busy || version === 0} onClick={removeAll}>Delete my profile</button>
      </div>
    </div>
  );
}

function RowForm({ fields, row, onCancel, onDone }: { fields: Field[]; row: ProfileRow; onCancel: () => void; onDone: (r: ProfileRow) => void }) {
  const [r, setR] = useState<ProfileRow>(row);
  const ok = fields.every((f) => !f.required || (r[f.key] ?? '').trim());
  return (
    <form className="mt-3 space-y-2 rounded-card border border-border bg-surface-soft p-3" onSubmit={(e) => {
      e.preventDefault();
      if (!ok) return;
      onDone(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v?.trim()]).filter(([, v]) => v)) as ProfileRow);
    }}>
      {fields.map((f) => (
        <label key={f.key} className="block">
          <span className="text-xs font-medium text-text-secondary">{f.label}{f.required ? ' *' : ''}</span>
          {f.long
            ? <textarea data-testid={`row-${f.key}`} className="input mt-1 w-full" rows={3} value={r[f.key] ?? ''} onChange={(e) => setR({ ...r, [f.key]: e.target.value })} />
            : <input data-testid={`row-${f.key}`} className="input mt-1 w-full" value={r[f.key] ?? ''} onChange={(e) => setR({ ...r, [f.key]: e.target.value })} />}
        </label>
      ))}
      <div className="flex gap-2">
        <button className="btn-primary" type="submit" data-testid="row-done" disabled={!ok}>Done</button>
        <button className="btn-ghost" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

const DOT: Record<string, string> = { submitted: 'bg-success', unknown: 'bg-warning', failed: 'bg-error' };

function Applications({ calls }: { calls: ProfileCalls }) {
  const [list, setList] = useState<Application[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => calls.applications().then((l) => { setList(l); setError(null); }).catch((e) => setError(message(e))), [calls]);
  useEffect(() => { void load(); }, [load]);
  const run = async (f: () => Promise<unknown>) => {
    try {
      await f();
      await load();
    } catch (e) {
      setError(message(e));
    }
  };

  if (!list && !error) return <p className="mt-6 text-sm text-text-muted">Loading…</p>;
  return (
    <div className="mt-5 space-y-3">
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
      {list?.length === 0 && (
        <div className="card p-8 text-center">
          <h2 className="text-base font-semibold text-text-primary">No applications yet</h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-text-secondary">
            Ask ARO in a chat, for example: &ldquo;Apply for the junior developer job at https://… using my profile&rdquo;. Every application ARO works on is listed here.
          </p>
        </div>
      )}
      {list?.map((a) => (
        <article key={a.id} data-testid={`application-${a.id}`} className="card p-4">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <h3 className="font-semibold text-text-primary">{a.title}</h3>
              {a.organisation && <div className="text-sm text-text-secondary">{a.organisation}</div>}
              <div className="mt-1.5 flex items-center gap-2 text-sm font-semibold text-text-primary">
                <span className={`h-2 w-2 rounded-full ${DOT[a.status] ?? 'bg-text-muted'}`} aria-hidden />{STATUS_LABEL[a.status] ?? a.status}
              </div>
              {a.reference && <div className="text-sm text-text-secondary">Reference {a.reference}</div>}
              <div className="mt-1 text-xs text-text-muted">
                {[SKILL_LABEL[a.skill] ?? 'Application', OPPORTUNITY_LABEL[a.opportunity] ?? a.opportunity, a.deadline && `Closes ${a.deadline}`,
                  a.eligibility === 'likely_eligible' ? 'Likely eligible' : 'Eligibility: check it'].filter(Boolean).join(' · ')}
              </div>
              {a.notes && <p className="mt-1 line-clamp-3 text-sm text-text-secondary">{a.notes}</p>}
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1 text-xs">
              {a.status !== 'submitted' && <button className="text-accent-text hover:underline" data-testid={`mark-sent-${a.id}`} onClick={() => run(() => calls.updateApplication(a.id, { status: 'submitted' }))}>I checked: it was sent</button>}
              {a.status !== 'withdrawn' && <button className="text-text-secondary hover:underline" onClick={() => run(() => calls.updateApplication(a.id, { status: 'withdrawn' }))}>Mark as withdrawn</button>}
              <button className="text-text-muted hover:text-error hover:underline" data-testid={`remove-${a.id}`} onClick={() => run(() => calls.deleteApplication(a.id))}>Remove</button>
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}
