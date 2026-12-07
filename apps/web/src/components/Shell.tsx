'use client';

import { signOut } from 'firebase/auth';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { useAuth } from '@/lib/auth';
import { firebase } from '@/lib/firebase';
import { STUDIOS } from '@/lib/studios';
import { ThemePicker } from '@/lib/theme';
import { Logo } from './Logo';
import { type LucideIcon, Menu } from 'lucide-react';
import { NAV_ICONS, StudioGlyph } from './Icons';
import { TermsOfServiceGate } from './TermsDialog';

const MAIN = [
  { href: '/chat/', label: 'Chat', icon: NAV_ICONS.chat },
  { href: '/studios/', label: 'Studios', icon: NAV_ICONS.studios },
];
const MORE = [
  { href: '/projects/', label: 'Projects', icon: NAV_ICONS.projects },
  { href: '/library/', label: 'Library', icon: NAV_ICONS.library },
  { href: '/history/', label: 'History', icon: NAV_ICONS.history },
  { href: '/usage/', label: 'Usage', icon: NAV_ICONS.usage },
  { href: '/settings/', label: 'Settings', icon: NAV_ICONS.settings },
];

function NavLink({ href, label, icon: Icon, active, onClick }: { href: string; label: string; icon: LucideIcon; active: boolean; onClick?: () => void }) {
  return (
    <Link
      href={href}
      onClick={onClick}
      className={`flex items-center gap-3 rounded-xl px-3 py-2 text-sm ${active ? 'bg-button font-semibold text-on-accent' : 'text-text-primary hover:bg-raised'}`}
    >
      <Icon size={18} aria-hidden className={active ? '' : 'text-accent-text'} />
      {label}
    </Link>
  );
}

/** The frame of every signed-in page: the sidebar from the ARO AI web mockup (a drawer on phones). */
export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname() ?? '';
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const sidebar = (
    <nav className="flex h-full flex-col gap-1 bg-gradient-to-b from-canvas-alt to-canvas p-4">
      <div className="mb-4 px-2"><Logo size={28} /></div>
      {MAIN.map((l) => <NavLink key={l.href} {...l} active={path.startsWith(l.href)} onClick={close} />)}
      <div className="mb-2 ml-6 flex flex-col">
        {STUDIOS.map((s) => (
          <Link key={s.id} href={s.href ?? `/studio/?id=${s.id}`} onClick={close} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-text-secondary hover:bg-raised">
            <StudioGlyph id={s.id} size={16} />
            <span className="flex-1">{s.name}</span>
            {s.status === 'coming_soon' && <span className="text-[11px] text-text-muted">Soon</span>}
          </Link>
        ))}
      </div>
      {MORE.map((l) => <NavLink key={l.href} {...l} active={path.startsWith(l.href)} onClick={close} />)}
      <div className="mt-auto rounded-card border border-border p-3 text-sm">
        <div className="truncate text-text-primary">{user?.email}</div>
        <div className="mt-2"><ThemePicker compact /></div>
        <button className="mt-2 text-text-muted hover:text-text-primary" onClick={() => signOut(firebase().auth)}>Sign out</button>
      </div>
    </nav>
  );
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 border-r border-border bg-canvas-alt lg:block">{sidebar}</aside>
      {open && (
        <div className="fixed inset-0 z-40 bg-[rgb(var(--aro-scrim))] lg:hidden" onClick={close}>
          <div className="h-full w-72 border-r border-border bg-canvas-alt" onClick={(e) => e.stopPropagation()}>{sidebar}</div>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b border-border bg-canvas-alt px-4 py-3 lg:hidden">
          <button aria-label="Menu" className="rounded-lg p-1 text-text-primary" onClick={() => setOpen(true)}><Menu size={22} aria-hidden /></button>
          <Logo size={22} />
        </header>
        <main className="min-w-0 flex-1">{children}</main>
        {user && <TermsOfServiceGate key={user.uid} onDecline={() => signOut(firebase().auth)} />}
      </div>
    </div>
  );
}
