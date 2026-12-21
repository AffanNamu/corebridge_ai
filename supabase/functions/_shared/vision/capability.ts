// Can this model take this picture? (docs/VISION_GATEWAY.md, "Which models see")
//
// Asked per model, never per provider. In order: what this server learned from the model itself, the provider's own model
// list, then the names ARO knows. An unknown model counts as unable to see: reading the picture for it costs a little,
// sending it a picture it can't take costs the user their answer.

import { HUB_PROVIDERS } from '../llm/catalog.ts';
import { isFreeModelId } from '../llm/free_listing.ts';
import { FREE_KEEP, hubListing, listModels } from '../llm/list_models.ts';
import { rankHub } from '../llm/catalog.ts';
import { seesImages } from '../llm/tool_chat.ts';
import { type Endpoint, isHubProvider, type ProviderId } from '../llm/types.ts';
import type { PictureInfo, PictureType } from './image_info.ts';

export type VisionState = 'native_vision' | 'text_only' | 'unknown' | 'temporarily_unavailable' | 'unsupported_format';

export interface VisionCapability {
  state: VisionState;
  /** Where the answer comes from. */
  source: 'learned' | 'provider_list' | 'names';
  /** The model costs nothing, so only free models on the same key read pictures for it. */
  free: boolean;
}

export interface CapabilityDeps {
  fetchImpl?: typeof fetch;
  env: (name: string) => string | undefined;
  now?: () => number;
}

export interface PictureLimits {
  types: readonly PictureType[];
  /** Largest picture, as base64 characters. */
  chars: number;
  /** Most pictures in one request. */
  count: number;
}

const ALL: readonly PictureType[] = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MB = 1024 * 1024;
const DEFAULT_LIMITS: PictureLimits = { types: ALL, chars: 20 * MB, count: 10 };
/** Where a provider's documented limits are tighter than the default. */
const LIMITS: Partial<Record<ProviderId, Partial<PictureLimits>>> = {
  claude: { chars: 5 * MB },
  gemini: { types: ['image/jpeg', 'image/png', 'image/webp'] },
  xai: { types: ['image/jpeg', 'image/png'] },
  groq: { chars: 4 * MB, count: 5 },
};

export function pictureLimits(endpoint: Pick<Endpoint, 'provider'>): PictureLimits {
  return { ...DEFAULT_LIMITS, ...LIMITS[endpoint.provider] };
}

/** Whether these pictures fit the model's formats and sizes. */
export function takesPictures(endpoint: Pick<Endpoint, 'provider'>, pictures: { info: PictureInfo; data: string }[]): boolean {
  const l = pictureLimits(endpoint);
  return pictures.length <= l.count && pictures.every((p) => l.types.includes(p.info.type) && p.data.length <= l.chars);
}

// ------------------------------------------------------------------------------------------------------------- learned

/** How long a model that refused a picture as "text only" is remembered as such. */
export const LEARNED_MS = 6 * 60 * 60 * 1000;
const learned = new Map<string, number>();
const nameOf = (e: Pick<Endpoint, 'provider' | 'model' | 'servedBy'>) => `${e.provider}|${e.servedBy}|${e.model}`;

/** The model said it doesn't take pictures: they are read for it from now on. */
export function learnTextOnly(endpoint: Endpoint, now = Date.now()): void {
  if (learned.size > 500) learned.clear();
  learned.set(nameOf(endpoint), now + LEARNED_MS);
}

export function forgetLearned(): void {
  learned.clear();
}

// ------------------------------------------------------------------------------------------------------------ provider list

export const LISTING_MS = 10 * 60 * 1000;
type Listing = Awaited<ReturnType<typeof hubListing>>;
/** Kept per connection (tests bring their own fetch) and per key, so a new key or model is looked up afresh. */
const listings = new WeakMap<typeof fetch, Map<string, { at: number; list: Listing }>>();

async function listingFor(endpoint: Endpoint, deps: CapabilityDeps): Promise<Listing | null> {
  if (!isHubProvider(endpoint.provider) || endpoint.provider === 'bedrock') return null;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now?.() ?? Date.now();
  const byKey = listings.get(fetchImpl) ?? new Map<string, { at: number; list: Listing }>();
  listings.set(fetchImpl, byKey);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${endpoint.provider}|${endpoint.apiKey}`));
  const key = [...new Uint8Array(digest).subarray(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const kept = byKey.get(key);
  if (kept && now - kept.at < LISTING_MS) return kept.list;
  try {
    const list = await hubListing(endpoint.provider, endpoint.apiKey, fetchImpl, deps.env);
    if (byKey.size > 200) byKey.clear();
    byKey.set(key, { at: now, list });
    return list;
  } catch {
    return null;
  }
}

export async function resolveVision(endpoint: Endpoint, deps: CapabilityDeps): Promise<VisionCapability> {
  const free = isFreeModelId(endpoint.model);
  const now = deps.now?.() ?? Date.now();
  if ((learned.get(nameOf(endpoint)) ?? 0) > now) return { state: 'text_only', source: 'learned', free };
  const list = await listingFor(endpoint, deps);
  const me = list?.find((m) => m.id === endpoint.model);
  if (me) {
    if (me.image !== undefined) return { state: me.image ? 'native_vision' : 'text_only', source: 'provider_list', free: free || me.free === true };
    return { state: seesImages(endpoint) ? 'native_vision' : 'unknown', source: 'names', free: free || me.free === true };
  }
  if (seesImages(endpoint)) return { state: 'native_vision', source: 'names', free };
  // ARO's own text models and the providers whose names ARO knows; anything else is unknown.
  return { state: isHubProvider(endpoint.provider) ? 'unknown' : 'text_only', source: 'names', free };
}

/** How many models on the same key may try to read a picture. */
export const KEY_READERS = 3;

/**
 * Models on the user's own key that can read a picture for the chosen one, best first. A free model only gets free
 * readers, so nobody pays for a picture they sent to a free model.
 */
export async function keyReaders(endpoint: Endpoint, free: boolean, deps: CapabilityDeps, limit = KEY_READERS): Promise<Endpoint[]> {
  if (endpoint.provider === 'aro') return [];
  const now = deps.now?.() ?? Date.now();
  const usable = (e: Endpoint) => e.model !== endpoint.model && (learned.get(nameOf(e)) ?? 0) <= now;
  if (isHubProvider(endpoint.provider)) {
    const entry = HUB_PROVIDERS[endpoint.provider];
    const list = (await listingFor(endpoint, deps) ?? []).filter((m) => m.image ?? entry.vision.test(m.id));
    const ids = [
      ...rankHub(list.filter((m) => m.free), FREE_KEEP),
      ...(free ? [] : rankHub(list.filter((m) => !m.free), entry.keep)),
    ];
    return ids.map((model) => ({ ...endpoint, model, sees: undefined })).filter(usable).slice(0, limit);
  }
  // Anthropic, OpenAI, Gemini, Qwen: their own picture models (Qwen VL for a text Qwen model).
  const ids = await listModels(endpoint.provider, endpoint.apiKey, 'vision', deps.fetchImpl ?? fetch, deps.env).catch(() => [] as string[]);
  return ids.map((model) => ({ ...endpoint, model, sees: undefined })).filter((e) => usable(e) && seesImages(e)).slice(0, Math.min(limit, 2));
}
