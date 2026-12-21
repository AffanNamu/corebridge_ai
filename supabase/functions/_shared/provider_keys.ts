// Your own AI provider keys, kept on the server (docs/ARO_SKILLS_PLATFORM.md, stage 3).
//
// A key is checked with the provider (listing its models, which costs nothing), sealed with secret_box bound to
// "provider-key:<user>:<provider>", and stored in aro_provider_keys. Functions open it only to call that provider.
// The app and the web never get it back: they see the provider, the last four characters and the detected models.
//
// Older apps still send `apiKey` with each request; that keeps working. A request without one uses the saved key.

import type { Db } from './db.ts';
import { BEDROCK_REGIONS, bedrockCredential, HUB_PROVIDERS, isBedrockRegion } from './llm/catalog.ts';
import { FREE_KEEP, listModels, listModelsWithFree } from './llm/list_models.ts';
import { HUB_PROVIDER_IDS, isHubProvider, ProviderError, type ProviderId } from './llm/types.ts';
import { openAny, seal, secretKey } from './secret_box.ts';

export type KeyProvider = Exclude<ProviderId, 'aro'>;
export const KEY_PROVIDERS: readonly KeyProvider[] = ['claude', 'openai', 'gemini', 'qwen', ...HUB_PROVIDER_IDS];

type Env = (name: string) => string | undefined;

export function isKeyProvider(value: unknown): value is KeyProvider {
  return typeof value === 'string' && (KEY_PROVIDERS as readonly string[]).includes(value);
}

export interface SavedProviderKey {
  provider: KeyProvider;
  hint: string;
  profile: { models?: string[]; visionModels?: string[]; free?: string[]; checked?: boolean; region?: string };
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
}

export class KeyProblem extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const context = (user: string, provider: KeyProvider) => `provider-key:${user}:${provider}`;

/** The last four characters, for "•••• abcd" in settings. */
export function keyHint(key: string): string {
  return key.trim().slice(-4);
}

/** Why a pasted key can't be right, or null. Checks the text only; the provider decides whether it works. */
export function keyTextProblem(key: string): string | null {
  const k = key.trim();
  if (!k) return 'Paste a key.';
  if (k.length < 16) return "That's too short to be an API key.";
  if (k.length > 512) return "That's too long to be an API key.";
  if (/\s/.test(k)) return 'An API key has no spaces or line breaks.';
  if (!/^[\x21-\x7e]+$/.test(k)) return 'An API key has only plain letters, numbers and symbols.';
  return null;
}

export interface SaveOptions {
  /** Ask the provider first (default). The one-time move from Firestore skips it, so a key that worked keeps working. */
  check?: boolean;
  fetchImpl?: typeof fetch;
  env?: Env;
  /** Amazon Bedrock only: the key's AWS region (default us-east-1). */
  region?: string;
}

/** Checks, seals and saves a key. Returns what the app may see. */
export async function saveProviderKey(db: Db, user: string, provider: KeyProvider, rawKey: string, opts: SaveOptions = {}): Promise<SavedProviderKey> {
  const env = opts.env ?? ((name: string) => Deno.env.get(name));
  let key = rawKey.trim();
  const problem = keyTextProblem(provider === 'bedrock' ? bedrockCredential(key).key : key);
  if (problem) throw new KeyProblem(problem);
  const profile: SavedProviderKey['profile'] = { checked: opts.check !== false };
  if (provider === 'bedrock') {
    // Saved as "<region>|<key>" so a request has both (catalog.ts bedrockCredential).
    const region = opts.region === undefined || opts.region === '' ? bedrockCredential(key).region : opts.region;
    if (!isBedrockRegion(region)) throw new KeyProblem(`That isn't an AWS region. Use one like ${BEDROCK_REGIONS.slice(0, 3).join(', ')}.`);
    key = `${region}|${bedrockCredential(key).key}`;
    profile.region = region;
  }
  const box = await secretKey(env);
  if (!box) throw new KeyProblem("Saving keys isn't set up on the server yet.", 503);

  if (opts.check !== false) {
    try {
      // Free models are kept besides the best paid ones (list_models.ts), and named so the app can mark them.
      const keep = isHubProvider(provider) ? HUB_PROVIDERS[provider].keep + FREE_KEEP : 20;
      const listed = await listModelsWithFree(provider, key, 'chat', opts.fetchImpl, env);
      profile.models = listed.models.slice(0, keep);
      if (listed.free.length) profile.free = listed.free.filter((id) => profile.models!.includes(id));
      if (provider === 'openrouter') {
        // OpenRouter's list says which models read pictures (its free ones too), so ask it.
        profile.visionModels = (await listModels(provider, key, 'vision', opts.fetchImpl, env).catch(() => [])).slice(0, 10);
      } else if (isHubProvider(provider)) {
        const vision = HUB_PROVIDERS[provider].vision;
        profile.visionModels = profile.models.filter((id) => vision.test(id)).slice(0, 10);
      } else if (provider === 'qwen') {
        profile.visionModels = (await listModels(provider, key, 'vision', opts.fetchImpl, env).catch(() => [])).slice(0, 10);
      }
    } catch (err) {
      const status = err instanceof ProviderError ? err.status : 0;
      // xAI answers 400 to a wrong key; a model list has no other way to be a bad request.
      if (status === 401 || status === 403 || (status === 400 && isHubProvider(provider))) throw new KeyProblem(`${providerName(provider)} didn't accept this key. Check that you copied all of it.`);
      throw new KeyProblem(`Couldn't reach ${providerName(provider)} to check this key. Try again in a moment.`, 502);
    }
  }
  const sealed = await seal(box, key, context(user, provider));
  const hint = keyHint(provider === 'bedrock' ? bedrockCredential(key).key : key);
  return await db.rpc<SavedProviderKey>('aro_provider_key_save', {
    p_user: user, p_provider: provider, p_sealed: sealed, p_hint: hint, p_profile: profile,
  });
}

export async function listProviderKeys(db: Db, user: string): Promise<SavedProviderKey[]> {
  return (await db.rpc<SavedProviderKey[]>('aro_provider_key_list', { p_user: user })) ?? [];
}

export async function removeProviderKey(db: Db, user: string, provider: KeyProvider): Promise<boolean> {
  return Boolean(await db.rpc('aro_provider_key_remove', { p_user: user, p_provider: provider }));
}

/** The user's saved key for a provider, opened; null when there is none (or it can't be opened). */
export async function savedProviderKey(db: Db | null, user: string, provider: KeyProvider, env: Env): Promise<string | null> {
  if (!db) return null;
  const sealed = await db.rpc<string | null>('aro_provider_key_take', { p_user: user, p_provider: provider });
  if (!sealed) return null;
  const opened = await openAny(env, sealed, context(user, provider));
  return opened?.plain ?? null;
}

/**
 * The key to call a provider with: the one sent with the request (older apps), else the saved one.
 * 'aro' needs none. A missing key gives the same message as before, pointing to Settings.
 */
export async function keyForRequest(
  db: Db | null,
  user: string,
  provider: ProviderId,
  sent: unknown,
  env: Env,
): Promise<string | undefined> {
  if (provider === 'aro') return undefined;
  if (typeof sent === 'string' && sent.trim()) return sent.trim();
  try {
    return (await savedProviderKey(db, user, provider, env)) ?? undefined;
  } catch (err) {
    console.error('provider key lookup failed:', err instanceof Error ? err.message : err);
    return undefined;
  }
}

export function providerName(provider: KeyProvider): string {
  if (isHubProvider(provider)) return HUB_PROVIDERS[provider].name;
  return { claude: 'Anthropic', openai: 'OpenAI', gemini: 'Google Gemini', qwen: 'Qwen' }[provider];
}
