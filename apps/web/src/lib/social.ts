'use client';

import {
  type AuthProvider, GithubAuthProvider, GoogleAuthProvider, OAuthProvider, signInWithPopup, type User, type UserCredential,
} from 'firebase/auth';
import { firebase } from './firebase';

/** Sign-in besides email and password: Firebase Auth providers switched on in the Firebase console (docs/SIGN_IN.md). */
export const SOCIAL = [
  { id: 'google.com', label: 'Google' },
  { id: 'apple.com', label: 'Apple' },
  { id: 'microsoft.com', label: 'Microsoft' },
  { id: 'github.com', label: 'GitHub' },
] as const;
export type SocialId = (typeof SOCIAL)[number]['id'];

const label = (id: SocialId) => SOCIAL.find((s) => s.id === id)!.label;

/** The provider with only the scopes ARO needs (the user's email and name). Same settings as the app. */
export function socialProvider(id: SocialId): AuthProvider {
  switch (id) {
    case 'google.com': {
      const p = new GoogleAuthProvider();
      p.addScope('email');
      p.setCustomParameters({ prompt: 'select_account' });
      return p;
    }
    case 'apple.com': {
      const p = new OAuthProvider('apple.com');
      p.addScope('email');
      p.addScope('name');
      return p;
    }
    case 'microsoft.com': {
      const p = new OAuthProvider('microsoft.com');
      p.addScope('email');
      p.setCustomParameters({ prompt: 'select_account', tenant: 'common' });
      return p;
    }
    case 'github.com': {
      const p = new GithubAuthProvider();
      p.addScope('read:user');
      p.addScope('user:email');
      return p;
    }
  }
}

/** The social provider an account signs in with, if any. */
export function socialOf(user: User): SocialId | null {
  for (const info of user.providerData) {
    const hit = SOCIAL.find((s) => s.id === info.providerId);
    if (hit) return hit.id;
  }
  return null;
}

/** A first sign-in creates the account, so there is no separate sign-up. */
export function signInWithSocial(id: SocialId): Promise<UserCredential> {
  return signInWithPopup(firebase().auth, socialProvider(id));
}

/** What to tell the user, or null when they closed the popup. */
export function socialError(err: unknown, id: SocialId): string | null {
  const code = String((err as { code?: string })?.code ?? '').replace(/^auth\//, '');
  const name = label(id);
  if (/cancel|closed-by-user/.test(code)) return null;
  switch (code) {
    case 'account-exists-with-different-credential': {
      const email = (err as { customData?: { email?: string } })?.customData?.email;
      return `An ARO AI account already uses ${email ?? 'this email'} with a different sign-in method. Log in the way you did before (for example with email and password).`;
    }
    case 'operation-not-allowed': return `${name} sign-in is not switched on yet. Use another method for now.`;
    case 'popup-blocked': return 'Your browser blocked the sign-in window. Allow pop-ups for this site and try again.';
    case 'unauthorized-domain': return `${name} sign-in is not set up for this website yet.`;
    case 'network-request-failed': return 'No internet connection. Check your connection and try again.';
    case 'user-disabled': return 'This account has been disabled. Contact us from the Account page.';
  }
  const msg = err instanceof Error ? err.message.replace('Firebase: ', '') : String(err);
  return `${name} sign-in failed: ${msg}`;
}
