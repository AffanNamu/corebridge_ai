'use client';

import { alert } from '@/lib/pidgin';
import { takeStudioPrefill } from '@/lib/studio_hint';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AssetDialog } from '@/components/AssetDialog';
import { PlanCard } from '@/components/PlanCard';
import { Shell } from '@/components/Shell';
import { callFn, type Plan } from '@/lib/api';
import { RequireAuth } from '@/lib/auth';
import { Sparkles } from 'lucide-react';
import { StudioGlyph } from '@/components/Icons';

const STYLES = ['Afrobeats', 'Amapiano', 'Hip-hop', 'R&B', 'Pop', 'Gospel', 'Highlife', 'Nasheed (voice only)', 'Reggae', 'Rock'];
const LANGUAGES = ['English', 'Hausa', 'Yoruba', 'Igbo', 'Swahili', 'Arabic', 'French', 'Spanish', 'Portuguese', 'Hindi'];

export default function MusicStudioPage() {
  const [idea, setIdea] = useState('');
  // What the user already asked for in the chat (docs/STUDIO_HINTS.md).
  useEffect(() => { const t = takeStudioPrefill(); if (t) setIdea(t); }, []);
  const [style, setStyle] = useState<string | null>(null);
  const [languages, setLanguages] = useState<string[]>(['English']);
  const [busy, setBusy] = useState(false);
  const [planId, setPlanId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const toggleLanguage = (l: string) =>
    setLanguages((cur) => (cur.includes(l) ? cur.filter((x) => x !== l) : cur.length < 5 ? [...cur, l] : cur));

  const start = async () => {
    if (idea.trim().length < 5) return alert('Describe the song in a few words.');
    setBusy(true);
    try {
      const r = await callFn<{ plan: Plan; project: { id: string } }>('aro-jobs', 'kit_submit', {
        kit: 'release', input: { idea: idea.trim(), ...(style ? { style } : {}), languages },
      });
      setPlanId(r.plan.id);
      setProjectId(r.project.id);
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <RequireAuth>
      <Shell>
        <div className="mx-auto max-w-3xl p-6">
          <h1 className="flex items-center gap-3 text-3xl font-bold"><StudioGlyph id="music" size={30} />Music Studio</h1>
          <p className="mt-1 text-text-secondary">Create songs, beats and audio. Preview: the Release Kit is free; producing the music is coming soon.</p>
          <div className="mt-5 studio-panel">
            <div className="flex items-center"><h2 className="flex-1 text-lg font-bold">Release Kit</h2><span className="rounded-full border border-success/50 bg-success/15 px-2 py-0.5 text-[11px] font-semibold text-success">Free</span></div>
            <p className="mt-1 text-sm text-text-secondary">
              From one idea: the lyrics, then the release copy (captions for TikTok, Reels, WhatsApp and X, hashtags, bio, press pitch)
              and a plan for the lyric video and three short clips, all written from those lyrics and kept together in a new project.
            </p>
            <textarea className="input mt-3 min-h-[80px]" maxLength={1500} placeholder='What is the song about? e.g. "Sunrise over Kano, hope after a hard year"' value={idea} onChange={(e) => setIdea(e.target.value)} />
            <div className="mt-3 text-sm font-semibold">Style</div>
            <div className="mt-1 flex flex-wrap gap-2">
              {STYLES.map((s) => <button key={s} onClick={() => setStyle(style === s ? null : s)} className={`rounded-full border px-3 py-1 text-sm ${style === s ? 'border-accent bg-accent/15 text-text-primary' : 'border-border text-text-secondary'}`}>{s}</button>)}
            </div>
            <div className="mt-3 text-sm font-semibold">Languages (the first is the lyrics; the others get captions too)</div>
            <div className="mt-1 flex flex-wrap gap-2">
              {LANGUAGES.map((l) => (
                <button key={l} onClick={() => toggleLanguage(l)} className={`rounded-full border px-3 py-1 text-sm ${languages.includes(l) ? 'border-accent bg-accent/15 text-text-primary' : 'border-border text-text-secondary'}`}>
                  {languages.includes(l) ? `${languages.indexOf(l) + 1}. ${l}` : l}
                </button>
              ))}
            </div>
            <div className="mt-4 text-right"><button className="btn-primary" disabled={busy} onClick={start}><Sparkles size={16} aria-hidden className="mr-1.5 inline -mt-0.5" />Make my Release Kit</button></div>
            {planId && <PlanCard key={planId} planId={planId} onOpenAsset={setOpen} />}
            {projectId && <div className="text-right"><Link className="text-sm text-accent-text" href={`/project/?id=${projectId}`}>Open the project →</Link></div>}
          </div>
          <div className="card mt-4 p-4 text-sm text-text-secondary">
            <div className="mb-1 font-semibold text-text-primary">How it fits together</div>
            <p>• Open the lyrics and choose “Make lyric video” to make it in the Video Studio.</p>
            <p>• Change the lyrics (Edit) and ARO offers to update the release copy and video plan to match.</p>
            <p>• Producing the music and vocals, and cover art, are coming soon.</p>
          </div>
        </div>
        {open && <AssetDialog assetId={open} onClose={() => setOpen(null)} />}
      </Shell>
    </RequireAuth>
  );
}
