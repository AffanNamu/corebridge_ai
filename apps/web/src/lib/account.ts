'use client';

import { deleteUser, OAuthProvider, reauthenticateWithPopup, revokeAccessToken } from 'firebase/auth';
import { collection, doc, getDoc, getDocs, limit, query, type Query, where, writeBatch, deleteDoc } from 'firebase/firestore';
import { callFn } from './api';
import { firebase } from './firebase';
import { socialOf, socialProvider } from './social';

/** "Contact us" topics (aro-account). */
export const CONTACT_TOPICS: Record<string, string> = {
  privacy: 'My data and privacy', account: 'My account', billing: 'Plans and credits', bug: 'Something is broken', other: 'Something else',
};

export function sendContact(topic: string, message: string, email?: string) {
  return callFn('aro-account', 'contact', { topic, message, ...(email?.trim() ? { email: email.trim() } : {}) });
}

/** Firestore collections whose documents carry ownerId, and the sub-collections to empty first (firestore/firestore.rules). */
export const OWNED_COLLECTIONS: Record<string, string[]> = {
  conversations: ['items'], artifacts: ['versions'], files: [], projects: [], agentSessions: [],
};

async function wipe(q: Query): Promise<void> {
  const { db } = firebase();
  for (;;) {
    const page = await getDocs(query(q, limit(400)));
    if (page.empty) return;
    const batch = writeBatch(db);
    page.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}

/**
 * Deletes the account: everything on the server (aro-account), then the Firestore data, then the sign-in. Each step can
 * be repeated. Throws a FirebaseError with code auth/requires-recent-login when Firebase wants a fresh sign-in first and
 * the account uses email and password; a social account confirms with its provider in a popup instead. An Apple account
 * also has ARO's access revoked at Apple (App Store Review Guideline 5.1.1(v)).
 */
export async function deleteAccount(): Promise<void> {
  const { auth, db } = firebase();
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in first.');
  await callFn('aro-account', 'delete', { confirm: 'DELETE' });
  for (const [name, subs] of Object.entries(OWNED_COLLECTIONS)) {
    const owned = await getDocs(query(collection(db, name), where('ownerId', '==', user.uid)));
    for (const d of owned.docs) for (const sub of subs) await wipe(collection(d.ref, sub));
    await wipe(query(collection(db, name), where('ownerId', '==', user.uid)));
  }
  const profile = doc(db, 'users', user.uid);
  if ((await getDoc(profile)).exists()) await deleteDoc(profile);
  const social = socialOf(user);
  if (social === 'apple.com') {
    const fresh = await reauthenticateWithPopup(user, socialProvider(social));
    const token = OAuthProvider.credentialFromResult(fresh)?.accessToken;
    if (token) await revokeAccessToken(auth, token);
  }
  try {
    await deleteUser(user);
  } catch (e) {
    if ((e as { code?: string })?.code !== 'auth/requires-recent-login' || !social) throw e;
    await reauthenticateWithPopup(user, socialProvider(social));
    await deleteUser(user);
  }
}
