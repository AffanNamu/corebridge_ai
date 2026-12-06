'use client';

import { doc, getDoc, setDoc } from 'firebase/firestore';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { useAuth } from './auth';
import { firebase } from './firebase';
import { THEME_ICONS } from '@/components/Icons';

/** System default follows the device; Dark and Light are fixed. The same choice the app offers. */
export type ThemeChoice = 'system' | 'dark' | 'light';
export const THEME_CHOICES: { id: ThemeChoice; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
];

const KEY = 'aro-theme';

export const parseChoice = (v: unknown): ThemeChoice => (v === 'dark' || v === 'light' || v === 'system' ? v : 'system');

/** Runs in <head> before the page paints, so the first frame is already in the right theme (no flash). */
export const THEME_BOOT_SCRIPT = `(function(){try{var c=localStorage.getItem('${KEY}');var d=c==='dark'||(c!=='light'&&!(window.matchMedia&&window.matchMedia('(prefers-color-scheme: light)').matches));document.documentElement.dataset.theme=d?'dark':'light';}catch(e){document.documentElement.dataset.theme='dark';}})();`;

function resolve(choice: ThemeChoice): 'dark' | 'light' {
  if (choice !== 'system') return choice;
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function apply(choice: ThemeChoice) {
  const mode = resolve(choice);
  document.documentElement.dataset.theme = mode;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', mode === 'dark' ? '#050905' : '#F5F9F5');
}

function readLocal(): ThemeChoice {
  try {
    return parseChoice(localStorage.getItem(KEY));
  } catch {
    return 'system';
  }
}

function writeLocal(choice: ThemeChoice) {
  try {
    localStorage.setItem(KEY, choice);
  } catch {
    // Private mode: the account copy still remembers it.
  }
}

const ThemeContext = createContext<{ choice: ThemeChoice; mode: 'dark' | 'light'; choose: (c: ThemeChoice) => void }>({
  choice: 'system',
  mode: 'dark',
  choose: () => {},
});

/**
 * Holds the theme choice: saved in this browser and on the account (users/{uid}.themeMode, shared with the app), and
 * applied at once by switching <html data-theme>. Every colour is a CSS variable, so nothing reloads.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [choice, setChoice] = useState<ThemeChoice>('system');
  const [mode, setMode] = useState<'dark' | 'light'>('dark');

  useEffect(() => {
    const c = readLocal();
    setChoice(c);
    setMode(resolve(c));
  }, []);

  // System default: follow the device when it changes.
  useEffect(() => {
    apply(choice);
    setMode(resolve(choice));
    if (choice !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => {
      apply('system');
      setMode(resolve('system'));
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [choice]);

  // After sign-in, the account's choice wins (the last one made on any device).
  useEffect(() => {
    if (!user) return;
    let live = true;
    getDoc(doc(firebase().db, 'users', user.uid))
      .then((snap) => {
        const remote = snap.data()?.themeMode;
        if (!live || remote === undefined) return;
        const c = parseChoice(remote);
        writeLocal(c);
        setChoice(c);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [user]);

  const choose = useCallback(
    (c: ThemeChoice) => {
      setChoice(c);
      writeLocal(c);
      if (user) {
        setDoc(doc(firebase().db, 'users', user.uid), { themeMode: c, themeModeUpdatedAt: Date.now() }, { merge: true }).catch(() => {});
      }
    },
    [user],
  );

  return <ThemeContext.Provider value={{ choice, mode, choose }}>{children}</ThemeContext.Provider>;
}

export const useTheme = () => useContext(ThemeContext);

/** The System / Dark / Light switch (Settings, and the sidebar). */
export function ThemePicker({ compact = false }: { compact?: boolean }) {
  const { choice, choose } = useTheme();
  return (
    <div role="radiogroup" aria-label="Theme" className="inline-flex rounded-full border border-border bg-canvas-alt p-1">
      {THEME_CHOICES.map((c) => (
        <button
          key={c.id}
          role="radio"
          aria-checked={choice === c.id}
          onClick={() => choose(c.id)}
          title={c.id === 'system' ? 'System default: follows your device' : c.label}
          className={`rounded-full px-3 py-1.5 text-sm transition ${
            choice === c.id ? 'bg-accent/15 font-semibold text-accent-text' : 'text-text-secondary hover:text-text-primary'
          }`}
        >
          {(() => { const Icon = THEME_ICONS[c.id]; return <Icon size={15} aria-hidden className="inline-block align-[-2px]" />; })()}
          {!compact && <span className="ml-1.5">{c.label}</span>}
        </button>
      ))}
    </div>
  );
}
