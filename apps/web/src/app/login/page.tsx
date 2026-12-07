'use client';

import { createUserWithEmailAndPassword, sendPasswordResetEmail, signInWithEmailAndPassword } from 'firebase/auth';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { LogoMark } from '@/components/Logo';
import { useAuth } from '@/lib/auth';
import { firebase } from '@/lib/firebase';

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
        </p>
        <p className="mt-6 text-xs text-text-muted">Google, Apple, Microsoft and GitHub sign-in are not available yet. Use email for now.</p>
      </form>
    </main>
  );
}

export default function LoginPage() {
  return <Suspense><Login /></Suspense>;
}
