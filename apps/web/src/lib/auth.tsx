'use client';

import { onAuthStateChanged, type User } from 'firebase/auth';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { firebase } from './firebase';

interface AuthState {
  user: User | null;
  ready: boolean;
  error: string | null;
}

const AuthContext = createContext<AuthState>({ user: null, ready: false, error: null });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ user: null, ready: false, error: null });
  useEffect(() => {
    try {
      return onAuthStateChanged(firebase().auth, (user) => setState({ user, ready: true, error: null }));
    } catch (e) {
      setState({ user: null, ready: true, error: e instanceof Error ? e.message : String(e) });
    }
  }, []);
  return <AuthContext.Provider value={state}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);

/** Shows children only when signed in; otherwise goes to /login. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, ready, error } = useAuth();
  const router = useRouter();
  const path = usePathname();
  useEffect(() => {
    if (ready && !user && !error) router.replace(`/login/?next=${encodeURIComponent(path ?? '/chat/')}`);
  }, [ready, user, error, router, path]);
  if (error) return <div className="p-8 text-center text-text-secondary">{error}</div>;
  if (!ready || !user) return <div className="flex min-h-screen items-center justify-center text-text-muted">Loading…</div>;
  return <>{children}</>;
}
