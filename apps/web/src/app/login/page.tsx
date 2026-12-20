'use client';

import { createUserWithEmailAndPassword, sendPasswordResetEmail, signInWithEmailAndPassword } from 'firebase/auth';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { LogoMark } from '@/components/Logo';
import { useAuth } from '@/lib/auth';
import { firebase } from '@/lib/firebase';
import { SOCIAL, type SocialId, signInWithSocial, socialError } from '@/lib/social';

/** Monochrome brand marks drawn in the text colour, so they read in the dark and the light theme. */
function SocialIcon({ id }: { id: SocialId }) {
  const common = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': true } as const;
  switch (id) {
    case 'google.com':
      return <svg {...common}><path d="M21.35 11.1H12v2.98h5.35c-.23 1.43-1.6 4.2-5.35 4.2a5.9 5.9 0 0 1 0-11.8c1.84 0 3.07.78 3.78 1.45l2.57-2.48A9.4 9.4 0 0 0 12 2.6a9.4 9.4 0 1 0 0 18.8c5.43 0 9.02-3.82 9.02-9.2 0-.62-.07-1.09-.15-1.56z" /></svg>;
    case 'apple.com':
      return <svg {...common}><path d="M16.37 12.73c-.02-2.33 1.9-3.45 1.99-3.5-1.08-1.59-2.77-1.8-3.37-1.83-1.43-.15-2.8.85-3.53.85-.73 0-1.85-.83-3.04-.81a4.5 4.5 0 0 0-3.8 2.3c-1.62 2.81-.41 6.97 1.17 9.25.77 1.11 1.69 2.37 2.9 2.32 1.16-.05 1.6-.75 3.01-.75 1.4 0 1.8.75 3.03.73 1.25-.02 2.04-1.13 2.81-2.25.88-1.29 1.25-2.54 1.27-2.6-.03-.01-2.43-.93-2.45-3.71zM14.06 5.9c.64-.78 1.07-1.85.95-2.93-.92.04-2.04.61-2.7 1.39-.59.69-1.11 1.79-.97 2.85 1.03.08 2.08-.52 2.72-1.31z" /></svg>;
    case 'microsoft.com':
      return <svg {...common}><path d="M3 3h8.5v8.5H3zM12.5 3H21v8.5h-8.5zM3 12.5h8.5V21H3zM12.5 12.5H21V21h-8.5z" /></svg>;
    case 'github.com':
      return <svg {...common}><path d="M12 2.2a9.8 9.8 0 0 0-3.1 19.1c.5.1.67-.21.67-.47v-1.7c-2.73.6-3.3-1.31-3.3-1.31-.45-1.14-1.1-1.44-1.1-1.44-.89-.61.07-.6.07-.6.98.07 1.5 1.01 1.5 1.01.88 1.5 2.3 1.07 2.86.82.09-.64.34-1.07.62-1.31-2.18-.25-4.47-1.09-4.47-4.85 0-1.07.38-1.95 1.01-2.63-.1-.25-.44-1.25.1-2.6 0 0 .82-.27 2.7 1a9.3 9.3 0 0 1 4.9 0c1.87-1.27 2.7-1 2.7-1 .53 1.35.2 2.35.1 2.6.62.68 1 1.56 1 2.63 0 3.77-2.3 4.6-4.48 4.84.35.3.67.9.67 1.82v2.7c0 .26.17.57.68.47A9.8 9.8 0 0 0 12 2.2z" /></svg>;
  }
}

function Login() {
  const router = useRouter();
  const params = useSearchParams();
  const next = params?.get('next') || '/chat/';
  const { user, ready } = useAuth();
  const [signUp, setSignUp] = useState(params?.get('mode') === 'signup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [socialBusy, setSocialBusy] = useState<SocialId | null>(null);

  const social = async (id: SocialId) => {
    if (busy || socialBusy) return;
    setSocialBusy(id);
    setError(null);
    try {
      await signInWithSocial(id);
    } catch (err) {
      const msg = socialError(err, id);
      if (msg) setError(msg);
    } finally {
      setSocialBusy(null);
    }
  };

  useEffect(() => { if (ready && user) router.replace(next); }, [ready, user, router, next]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return setError('Enter your email and password.');
    setBusy(true);
    setError(null);
    try {
      const { auth } = firebase();
      if (signUp) await createUserWithEmailAndPassword(auth, email.trim(), password);
      else await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message.replace('Firebase: ', '') : String(err));
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    if (!email.trim()) return setError('Enter your email first, then tap "Forgot password?".');
    try {
      await sendPasswordResetEmail(firebase().auth, email.trim());
      setError(`Password reset email sent to ${email.trim()}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center px-6 py-10">
      <form onSubmit={submit} className="w-full max-w-md text-center">
        <div className="flex justify-center"><LogoMark size={72} /></div>
        <div className="mt-2 text-3xl font-extrabold tracking-wide">ARO AI</div>
        <h1 className="mt-6 bg-gradient-to-r from-accent-text to-text-primary bg-clip-text text-3xl font-extrabold text-transparent">
          {signUp ? 'Create your account' : 'Welcome Back'}
        </h1>
        <p className="mt-1 text-text-secondary">{signUp ? 'Start creating with ARO AI' : 'Log in to your ARO AI account'}</p>
        <div className="mt-6 flex rounded-full border border-border bg-surface p-1">
          {[false, true].map((s) => (
            <button key={String(s)} type="button" onClick={() => { setSignUp(s); setError(null); }}
              className={`flex-1 rounded-full py-3 font-semibold ${signUp === s ? 'bg-button text-on-accent' : 'text-text-secondary'}`}>
              {s ? 'Sign Up' : 'Log In'}
            </button>
          ))}
        </div>
        <input className="input mt-5" type="email" placeholder="Email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input className="input mt-3" type="password" placeholder="Password" autoComplete={signUp ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)} />
        {!signUp && <div className="mt-2 text-right"><button type="button" onClick={reset} className="text-sm font-semibold text-accent-text">Forgot password?</button></div>}
        {error && <p className="mt-3 text-sm text-error">{error}</p>}
        <button className="btn-primary mt-5 w-full py-4 text-base" disabled={busy}>{busy ? '…' : signUp ? 'Create Account →' : 'Log In →'}</button>
        <p className="mt-3 text-center text-xs text-text-muted">
          {signUp ? 'By creating an account you agree to the' : 'By continuing you agree to the'}{' '}
          <a className="font-semibold text-accent-text hover:underline" href="/legal/terms" target="_blank" rel="noreferrer">Terms of service</a> and the{' '}
          <a className="font-semibold text-accent-text hover:underline" href="/legal/privacy" target="_blank" rel="noreferrer">Privacy policy</a>.
          <span className="mt-1 block">ARO AI is for people 18 and older.</span>
        </p>
        <div className="mt-6 flex items-center gap-3 text-sm text-text-muted">
          <span className="h-px flex-1 bg-border" />Or continue with<span className="h-px flex-1 bg-border" />
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3">
          {SOCIAL.map((s) => (
            <button key={s.id} type="button" onClick={() => social(s.id)} disabled={!!socialBusy}
              aria-label={`Continue with ${s.label}`}
              className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-surface py-3 font-semibold text-text-primary hover:border-accent-text disabled:opacity-60">
              <SocialIcon id={s.id} />
              {socialBusy === s.id ? '…' : s.label}
            </button>
          ))}
        </div>
      </form>
    </main>
  );
}

export default function LoginPage() {
  return <Suspense><Login /></Suspense>;
}
