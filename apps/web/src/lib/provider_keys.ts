// Your own AI provider keys, kept sealed on ARO's server (aro-keys provider_* actions). The web never gets a key back:
// only the provider, the last four characters and the models the provider listed for it.

import { doc, getDoc, setDoc } from 'firebase/firestore';
import { callFn } from './api';
import { firebase } from './firebase';

export const KEY_PROVIDERS = ['claude', 'openai', 'gemini', 'qwen'] as const;
export type KeyProvider = (typeof KEY_PROVIDERS)[number];

export interface SavedProviderKey {
  provider: KeyProvider;
  hint: string;
  profile: { models?: string[]; visionModels?: string[]; checked?: boolean };
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
}

export async function listProviderKeys(): Promise<SavedProviderKey[]> {
  return (await callFn<{ keys: SavedProviderKey[] }>('aro-keys', 'provider_list')).keys ?? [];
}

/** Checked with the provider first; throws its message when the key is refused. */
export async function saveProviderKey(provider: KeyProvider, key: string): Promise<SavedProviderKey> {
  return (await callFn<{ key: SavedProviderKey }>('aro-keys', 'provider_save', { provider, key })).key;
}

export async function removeProviderKey(provider: KeyProvider): Promise<boolean> {
  return (await callFn<{ removed: boolean }>('aro-keys', 'provider_remove', { provider })).removed;
}

/** The hint map the app reads from Firestore (users/{uid}.apiKeys.serverKeys), kept in step with the server. */
export async function setServerHint(uid: string, provider: KeyProvider, hint: string, model?: string): Promise<void> {
  const fields: Record<string, unknown> = { [provider]: '', serverKeys: { [provider]: hint } };
  if (model !== undefined) fields[`${provider}Model`] = model;
  await setDoc(doc(firebase().db, 'users', uid), { apiKeys: fields, updatedAt: Date.now() }, { merge: true });
}

/** One-time move of keys still kept in Firestore to the server, then clears them there. Returns the providers moved. */
export async function moveProviderKeys(uid: string): Promise<KeyProvider[]> {
  const snap = await getDoc(doc(firebase().db, 'users', uid));
  const stored = (snap.data()?.apiKeys ?? {}) as Record<string, unknown>;
  const local: Partial<Record<KeyProvider, string>> = {};
  for (const p of KEY_PROVIDERS) {
    const v = stored[p];
    if (typeof v === 'string' && v.trim()) local[p] = v.trim();
  }
  if (!Object.keys(local).length) return [];
  const { moved } = await callFn<{ moved: KeyProvider[] }>('aro-keys', 'provider_move', { keys: local });
  for (const p of moved) await setServerHint(uid, p, local[p]!.slice(-4));
  return moved;
}
