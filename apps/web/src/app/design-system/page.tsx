'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Logo, LogoMark } from '@/components/Logo';
import { Shell } from '@/components/Shell';
import { StatusBadge } from '@/components/StatusBadge';
import { STUDIOS, studioTint } from '@/lib/studios';
import { ThemePicker, useTheme } from '@/lib/theme';
import { Box, SendHorizontal, Sparkles } from 'lucide-react';
import { JobStateGlyph, StudioGlyph } from '@/components/Icons';

/**
 * ARO AI's design system on one page: tokens, components and their states, in the active theme. Public and data-free, so
 * designers and reviewers can check both themes without an account. Every signed-in page uses these same classes.
 */
const SWATCHES: [string, string][] = [
  ['canvas', 'Background'], ['canvas-alt', 'Secondary background'], ['surface', 'Card'], ['surface-raised', 'Elevated'],
  ['surface-soft', 'Soft green'], ['border', 'Border'], ['accent', 'Primary accent'], ['accent-alt', 'Secondary accent'],
  ['accent-text', 'Accent text'], ['text-primary', 'Primary text'], ['text-secondary', 'Secondary text'], ['text-muted', 'Muted text'],
  ['success', 'Success'], ['warning', 'Warning'], ['error', 'Error'],
];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card p-5" aria-label={title}>
      <h2 className="mb-4 text-lg font-semibold text-text-primary">{title}</h2>
      {children}
    </section>
  );
}

export default function DesignSystemPage() {
  const { mode } = useTheme();
  const [on, setOn] = useState(true);
  const [chip, setChip] = useState('Afrobeats');
  return (
    <Shell>
      <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
        <header className="flex flex-wrap items-center gap-4">
          <LogoMark size={56} />
          <div className="flex-1">
            <h1 className="text-3xl font-bold">ARO AI design system</h1>
            <p className="text-text-secondary">The {mode} theme. Tokens from design/tokens.json, shared with the app.</p>
          </div>
          <ThemePicker />
        </header>

        <Section title="Colour tokens">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {SWATCHES.map(([v, label]) => (
              <div key={v} className="overflow-hidden rounded-xl border border-border">
                <div className="h-12" style={{ background: `rgb(var(--aro-${v}))` }} />
                <div className="px-2 py-1.5 text-xs"><div className="font-semibold text-text-primary">{label}</div><div className="text-text-muted">--aro-{v}</div></div>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Buttons and states">
          <div className="flex flex-wrap items-center gap-3">
            <button className="btn-primary">Build 3D model</button>
            <button className="btn-primary" disabled>Disabled</button>
            <button className="btn-primary" aria-busy><span className="h-4 w-4 animate-spin rounded-full border-2 border-on-accent border-t-transparent" />Working…</button>
            <button className="btn-ghost">Cancel</button>
            <button className="btn-ghost" disabled>Disabled</button>
            <button className="btn text-accent-text hover:underline">Text link</button>
            <button className="btn border border-error/50 text-error">Delete</button>
          </div>
        </Section>

        <Section title="Inputs, chips and controls">
          <div className="grid gap-4 md:grid-cols-2">
            <label className="text-sm text-text-secondary">Name<input className="input mt-1" placeholder="My truck" /></label>
            <label className="text-sm text-text-secondary">Length (m)<input className="input mt-1 border-error" defaultValue="70" aria-invalid /><span className="mt-1 block text-xs text-error">Sizes are in metres, between 0 and 60.</span></label>
            <label className="text-sm text-text-secondary">Category
              <select className="input mt-1"><option>Heavy truck</option><option>Car</option></select>
            </label>
            <label className="text-sm text-text-secondary">Disabled<input className="input mt-1" disabled placeholder="Not available" /></label>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            {['Afrobeats', 'Highlife', 'Gospel', 'Amapiano'].map((s) => (
              <button key={s} className={chip === s ? 'chip-on' : 'chip'} onClick={() => setChip(s)}>{s}</button>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-6 text-sm text-text-primary">
            <label className="flex items-center gap-2"><input type="checkbox" checked={on} onChange={() => setOn(!on)} /> Web search</label>
            <label className="flex items-center gap-2"><input type="radio" name="r" defaultChecked /> Standard</label>
            <label className="flex items-center gap-2"><input type="radio" name="r" /> High</label>
            <label className="flex items-center gap-2">Detail <input type="range" defaultValue={60} /></label>
            <button role="switch" aria-checked={on} onClick={() => setOn(!on)}
              className={`relative h-6 w-11 rounded-full border transition ${on ? 'border-transparent bg-accent-strong' : 'border-border bg-raised'}`}>
              <span className={`absolute top-0.5 h-[18px] w-[18px] rounded-full transition ${on ? 'left-[22px] bg-on-accent' : 'left-0.5 bg-text-muted'}`} />
              <span className="sr-only">Notifications</span>
            </button>
          </div>
        </Section>

        <Section title="Badges, progress and messages">
          <div className="flex flex-wrap gap-2"><StatusBadge status="available" /><StatusBadge status="preview" /><StatusBadge status="coming_soon" /></div>
          <div className="mt-4 h-1.5 overflow-hidden rounded bg-border"><div className="h-full w-2/3 bg-button" /></div>
          <div className="mt-4 grid gap-3 md:grid-cols-3">
            <p role="status" className="rounded-xl border border-success/40 bg-success/10 p-3 text-sm text-success">Saved to your Library.</p>
            <p className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm text-warning">The first model after a quiet spell takes longer.</p>
            <p role="alert" className="rounded-xl border border-error/40 bg-error/10 p-3 text-sm text-error">That photo is larger than 6 MB.</p>
          </div>
        </Section>

        <Section title="Studios">
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            {STUDIOS.slice(0, 4).map((s) => (
              <Link key={s.id} href={s.href ?? `/studio/?id=${s.id}`} className="flex aspect-[0.9] flex-col rounded-card border p-4 transition hover:brightness-105" style={studioTint(s)}>
                <div className="flex justify-end"><StatusBadge status={s.status} /></div>
                <div className="flex flex-1 items-center justify-center"><StudioGlyph id={s.id} size={52} /></div>
                <div className="font-bold">{s.name}</div>
                <div className="text-sm text-text-secondary">{s.tagline}</div>
              </Link>
            ))}
          </div>
        </Section>

        <Section title="Chat">
          <div className="space-y-5">
            <div className="flex justify-end"><div className="max-w-[85%] rounded-2xl bg-button px-4 py-3 text-on-accent">Turn this photo into a 3D model. It is 6.9 m long.</div></div>
            <div className="flex gap-3">
              <Sparkles size={18} className="mt-1 text-accent-text" aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="mb-1 text-xs text-text-muted">ARO AI</div>
                <div className="prose-aro">
                  <p>I can build a <strong>game-ready 3D model</strong> from your photo. Here is the plan; approve it to start.</p>
                  <pre><code>model.glb · LODs · collision</code></pre>
                </div>
                <div className="my-2 rounded-card border border-accent/40 bg-gradient-to-r from-accent/10 to-surface p-4">
                  <div className="flex items-center gap-2 text-xs font-semibold text-text-secondary"><Sparkles size={14} className="text-accent-text" aria-hidden /><span className="flex-1">Working in the background · 65%</span><span className="text-text-muted">80 credits</span></div>
                  <div className="mt-1 font-bold text-text-primary">Heavy truck 3D model</div>
                  <div className="mt-3 h-1.5 overflow-hidden rounded bg-border"><div className="h-full w-[65%] bg-button" /></div>
                  <ul className="mt-2 space-y-2 text-sm">
                    <li className="flex gap-3"><span className="flex w-5 justify-center pt-0.5"><JobStateGlyph state="completed" /></span><div><div className="text-text-primary">Read the photo</div><div className="text-text-muted">Done</div></div></li>
                    <li className="flex gap-3"><span className="flex w-5 justify-center pt-0.5"><JobStateGlyph state="running" /></span><div><div className="text-text-primary">Build the 3D model</div><div className="text-text-muted">Building the 3D model</div></div></li>
                  </ul>
                  <div className="mt-3 flex gap-2"><button className="btn-primary">Approve</button><button className="btn-ghost">Cancel</button></div>
                </div>
              </div>
            </div>
            <div className="flex items-end gap-2 rounded-3xl border border-border bg-surface p-2">
              <textarea className="min-h-[44px] flex-1 resize-none bg-transparent px-3 py-2 outline-none placeholder:text-text-muted" placeholder="Message ARO AI…" rows={1} />
              <button className="btn-primary h-11 w-11 p-0" aria-label="Send"><SendHorizontal size={18} aria-hidden className="mx-auto" /></button>
            </div>
          </div>
        </Section>

        <Section title="Dialog, menu, tooltip and empty state">
          <div className="grid gap-4 md:grid-cols-3">
            <div className="rounded-[26px] border border-border bg-surface p-5 shadow-card">
              <div className="text-lg font-bold">Delete this model?</div>
              <p className="mt-1 text-sm text-text-secondary">It leaves your Library and projects. This can&apos;t be undone.</p>
              <div className="mt-4 flex justify-end gap-2"><button className="btn-ghost">Keep</button><button className="btn border border-error/50 text-error">Delete</button></div>
            </div>
            <div className="w-48 rounded-xl border border-border bg-raised p-1 text-sm shadow-card">
              {['Open in 3D', 'Download GLB', 'Add to project'].map((m, i) => (
                <div key={m} className={`rounded-lg px-3 py-2 ${i === 0 ? 'bg-accent/10 text-accent-text' : 'text-text-primary'}`}>{m}</div>
              ))}
              <div className="mt-2 inline-block rounded-md bg-text-primary px-2 py-1 text-xs text-canvas-alt">Tooltip</div>
            </div>
            <div className="flex flex-col items-center justify-center rounded-card border border-dashed border-border p-6 text-center">
              <Box size={32} aria-hidden className="text-accent-text" />
              <div className="mt-2 font-semibold">No 3D models yet</div>
              <p className="text-sm text-text-muted">Build one from a photo.</p>
            </div>
          </div>
        </Section>
        <footer className="pb-6 text-xs text-text-muted"><Logo size={18} /></footer>
      </div>
    </Shell>
  );
}
