// Your own AI provider keys, kept sealed on ARO's server (aro-keys provider_* actions). The web never gets a key back:
// only the provider, the last four characters and the models the provider listed for it.

import { doc, getDoc, setDoc } from 'firebase/firestore';
import { callFn } from './api';
import { firebase } from './firebase';

/** One key, many models (supabase/functions/_shared/llm/catalog.ts): OpenRouter, Amazon Bedrock and others. */
export const HUB_PROVIDERS = [
  'openrouter', 'felo', 'relace', 'bedrock', 'requesty', 'vercel', 'huggingface', 'together', 'fireworks', 'deepinfra', 'novita',
  'nebius', 'hyperbolic', 'groq', 'cerebras', 'deepseek', 'mistral', 'xai', 'moonshot', 'zai',
] as const;
export const KEY_PROVIDERS = ['claude', 'openai', 'gemini', 'qwen', ...HUB_PROVIDERS] as const;
export type KeyProvider = (typeof KEY_PROVIDERS)[number];

export function isHubProvider(p: string): boolean {
  return (HUB_PROVIDERS as readonly string[]).includes(p);
}

/** Regions offered for Amazon Bedrock (any AWS region works). */
export const BEDROCK_REGIONS = [
  'us-east-1', 'us-east-2', 'us-west-2', 'eu-central-1', 'eu-west-1', 'eu-west-2', 'eu-north-1',
  'ap-south-1', 'ap-northeast-1', 'ap-southeast-1', 'ap-southeast-2', 'sa-east-1',
];

export interface SavedProviderKey {
  provider: KeyProvider;
  hint: string;
  profile: { models?: string[]; visionModels?: string[]; free?: string[]; checked?: boolean; region?: string };
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
}

export async function listProviderKeys(): Promise<SavedProviderKey[]> {
  return (await callFn<{ keys: SavedProviderKey[] }>('aro-keys', 'provider_list')).keys ?? [];
}

/** Checked with the provider first; throws its message when the key is refused. `region` is for Amazon Bedrock. */
export async function saveProviderKey(provider: KeyProvider, key: string, region?: string): Promise<SavedProviderKey> {
  return (await callFn<{ key: SavedProviderKey }>('aro-keys', 'provider_save', { provider, key, ...(region ? { region } : {}) })).key;
}

export async function removeProviderKey(provider: KeyProvider): Promise<boolean> {
  return (await callFn<{ removed: boolean }>('aro-keys', 'provider_remove', { provider })).removed;
}

/** The hint map the app reads from Firestore (users/{uid}.apiKeys.serverKeys), kept in step with the server. */
export async function setServerHint(uid: string, provider: KeyProvider, hint: string, model?: string): Promise<void> {
  const fields: Record<string, unknown> = { [provider]: '', serverKeys: { [provider]: hint } };
  // The app keeps the many-model providers' models in one map (UserApiKeys.models).
  if (model !== undefined) {
    if (isHubProvider(provider)) fields.models = { [provider]: model };
    else fields[`${provider}Model`] = model;
  }
  await setDoc(doc(firebase().db, 'users', uid), { apiKeys: fields, updatedAt: Date.now() }, { merge: true });
}

/**
 * A model the provider lists at no cost. Some mark it in the id (OpenRouter and Felo: ":free"; some Vercel models:
 * "-free"); others only by a zero price, so the server names them in the saved key's profile (`free`).
 */
export function isFreeModel(id: string, named: readonly string[] = []): boolean {
  return /(:|-)free$/i.test(id) || named.includes(id);
}

/** The model chosen for each provider, as the app keeps it (users/{uid}.apiKeys: models map, or <provider>Model). */
export async function chosenModels(uid: string): Promise<Partial<Record<KeyProvider, string>>> {
  const keys = ((await getDoc(doc(firebase().db, 'users', uid))).data()?.apiKeys ?? {}) as Record<string, unknown>;
  const hub = (keys.models ?? {}) as Record<string, unknown>;
  const out: Partial<Record<KeyProvider, string>> = {};
  for (const p of KEY_PROVIDERS) {
    const m = isHubProvider(p) ? hub[p] : keys[`${p}Model`];
    if (typeof m === 'string' && m) out[p] = m;
  }
  return out;
}

/** One-time move of keys still kept in Firestore to the server, then clears them there. Returns the providers moved. */
export async function moveProviderKeys(uid: string): Promise<KeyProvider[]> {
  const snap = await getDoc(doc(firebase().db, 'users', uid));
  const stored = (snap.data()?.apiKeys ?? {}) as Record<string, unknown>;
  const local: Partial<Record<KeyProvider, string>> = {};
  for (const p of KEY_PROVIDERS.filter((k) => !isHubProvider(k))) {
    const v = stored[p];
    if (typeof v === 'string' && v.trim()) local[p] = v.trim();
  }
  if (!Object.keys(local).length) return [];
  const { moved } = await callFn<{ moved: KeyProvider[] }>('aro-keys', 'provider_move', { keys: local });
  for (const p of moved) await setServerHint(uid, p, local[p]!.slice(-4));
  return moved;
}
