// Providers that serve many models with one key and speak the OpenAI API (chat completions + GET /models).
//
// One table instead of a branch per provider: resolveEndpoints, listModels, the key check and seesImages all read it.
// Each entry was written to the provider's published API. With no key here, only the endpoints were checked: each one
// answered a request with a made-up key with 401/400 "invalid key" (2026-12-20). No real request has been run yet,
// so the app labels these providers "new".
//
// Amazon Bedrock needs a region. Its saved credential is "<region>|<key>" (bedrockCredential), so one text field
// still carries everything a request needs; the app shows only the region and the key's last four characters.

import { isFreeListing } from './free_listing.ts';
import { HUB_PROVIDER_IDS, type HubProviderId } from './types.ts';

type Env = (name: string) => string | undefined;

export interface HubProvider {
  id: HubProviderId;
  /** Shown in the app and in messages. */
  name: string;
  /** Where the user makes a key. */
  keysUrl: string;
  /** Group in the app's list. */
  group: 'many' | 'fast' | 'maker';
  /** One line for the app. */
  blurb: string;
  /** OpenAI-compatible base URL (no trailing slash). */
  baseUrl: (region?: string) => string;
  /** GET this to list models (relative to baseUrl unless absolute). */
  modelsPath: string;
  /** GET this first to check the key, when the model list doesn't need one (absolute URL). */
  checkUrl?: string;
  /** Models whose id says they read pictures. */
  vision: RegExp;
  /** Keep at most this many detected models. */
  keep: number;
}

const COMMON_VISION =
  /(vision|(^|[-_/.])vl([-_.]|$)|omni|pixtral|llava|gpt-4o|gpt-4\.1|gpt-[5-9]|claude|gemini|llama-4|grok-[2-9]|kimi-k[2-9]|qwen[3-9]\.[5-9]|qwen[4-9]|glm-[4-9](\.\d)?v|mistral-(medium|small|large)-[3-9]|mistral-[5-9])/i;

export const HUB_PROVIDERS: Record<HubProviderId, HubProvider> = {
  openrouter: {
    id: 'openrouter', name: 'OpenRouter', group: 'many', keysUrl: 'https://openrouter.ai/keys',
    blurb: 'One key for hundreds of models: Claude, GPT, Gemini, Grok, DeepSeek, Qwen, Llama and more.',
    baseUrl: () => 'https://openrouter.ai/api/v1',
    // The models this key may use (it honours the account's provider settings); needs the key.
    modelsPath: '/models/user', vision: COMMON_VISION, keep: 40,
  },
  bedrock: {
    id: 'bedrock', name: 'Amazon Bedrock', group: 'many', keysUrl: 'https://console.aws.amazon.com/bedrock/home#/api-keys',
    blurb: 'An Amazon Bedrock API key and its region. Uses the OpenAI-compatible bedrock-mantle endpoint.',
    baseUrl: (region) => `https://bedrock-mantle.${region || 'us-east-1'}.api.aws/v1`,
    modelsPath: '/models', vision: COMMON_VISION, keep: 40,
  },
  huggingface: {
    id: 'huggingface', name: 'Hugging Face', group: 'many', keysUrl: 'https://huggingface.co/settings/tokens',
    blurb: 'Inference Providers: open models from many hosts with one Hugging Face token.',
    baseUrl: () => 'https://router.huggingface.co/v1',
    modelsPath: '/models', checkUrl: 'https://huggingface.co/api/whoami-v2', vision: COMMON_VISION, keep: 40,
  },
  together: {
    id: 'together', name: 'Together AI', group: 'many', keysUrl: 'https://api.together.ai/settings/api-keys',
    blurb: 'Open models (Llama, DeepSeek, Qwen, Kimi, GLM and more).',
    baseUrl: () => 'https://api.together.xyz/v1', modelsPath: '/models', vision: COMMON_VISION, keep: 30,
  },
  fireworks: {
    id: 'fireworks', name: 'Fireworks AI', group: 'many', keysUrl: 'https://fireworks.ai/account/api-keys',
    blurb: 'Fast open models.',
    baseUrl: () => 'https://api.fireworks.ai/inference/v1', modelsPath: '/models', vision: COMMON_VISION, keep: 30,
  },
  groq: {
    id: 'groq', name: 'Groq', group: 'fast', keysUrl: 'https://console.groq.com/keys',
    blurb: 'Very fast answers from open models.',
    baseUrl: () => 'https://api.groq.com/openai/v1', modelsPath: '/models', vision: COMMON_VISION, keep: 20,
  },
  cerebras: {
    id: 'cerebras', name: 'Cerebras', group: 'fast', keysUrl: 'https://cloud.cerebras.ai',
    blurb: 'Very fast answers from open models.',
    baseUrl: () => 'https://api.cerebras.ai/v1', modelsPath: '/models', vision: COMMON_VISION, keep: 20,
  },
  deepseek: {
    id: 'deepseek', name: 'DeepSeek', group: 'maker', keysUrl: 'https://platform.deepseek.com/api_keys',
    blurb: "DeepSeek's own models.",
    baseUrl: () => 'https://api.deepseek.com', modelsPath: '/models', vision: /vl|vision/i, keep: 10,
  },
  mistral: {
    id: 'mistral', name: 'Mistral AI', group: 'maker', keysUrl: 'https://console.mistral.ai/api-keys',
    blurb: "Mistral's own models.",
    baseUrl: () => 'https://api.mistral.ai/v1', modelsPath: '/models', vision: COMMON_VISION, keep: 20,
  },
  xai: {
    id: 'xai', name: 'xAI (Grok)', group: 'maker', keysUrl: 'https://console.x.ai',
    blurb: "xAI's Grok models.",
    baseUrl: () => 'https://api.x.ai/v1', modelsPath: '/models', vision: /grok-([2-9]|\d{2})|vision/i, keep: 20,
  },
  moonshot: {
    id: 'moonshot', name: 'Moonshot AI (Kimi)', group: 'maker', keysUrl: 'https://platform.moonshot.ai/console/api-keys',
    blurb: "Moonshot's Kimi models.",
    baseUrl: () => 'https://api.moonshot.ai/v1', modelsPath: '/models', vision: /vision|kimi-k[2-9]|vl/i, keep: 20,
  },
  // Added 2026-12-20. Each answered a made-up key with 401 or 403 (Novita: its /models is public, so the key is checked
  // with /v3/user first).
  felo: {
    id: 'felo', name: 'Felo API', group: 'many', keysUrl: 'https://openapi.felo.ai/console/api-keys',
    blurb: 'One key for 100+ chat models (Claude, GPT, Gemini, DeepSeek, GLM and open models), billed per call.',
    baseUrl: () => 'https://openapi.felo.ai/api/v1', modelsPath: '/models', vision: COMMON_VISION, keep: 40,
  },
  // Added 2026-12-22 (docs.relace.ai). A made-up key gets 401. Its list says which models read pictures (input_modalities).
  relace: {
    id: 'relace', name: 'Relace', group: 'many', keysUrl: 'https://app.relace.ai',
    blurb: 'Low-priced open models with a very long memory: DeepSeek, GLM and Kimi. Prompts are not kept.',
    baseUrl: () => 'https://models.relace.ai/v1', modelsPath: '/models', vision: COMMON_VISION, keep: 30,
  },
  requesty: {
    id: 'requesty', name: 'Requesty', group: 'many', keysUrl: 'https://app.requesty.ai',
    blurb: 'A model router: one key for many providers.',
    baseUrl: () => 'https://router.requesty.ai/v1', modelsPath: '/models', vision: COMMON_VISION, keep: 40,
  },
  vercel: {
    id: 'vercel', name: 'Vercel AI Gateway', group: 'many',
    keysUrl: 'https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai%2Fapi-keys',
    blurb: 'One AI Gateway key for models from many providers.',
    baseUrl: () => 'https://ai-gateway.vercel.sh/v1', modelsPath: '/models', vision: COMMON_VISION, keep: 40,
  },
  deepinfra: {
    id: 'deepinfra', name: 'DeepInfra', group: 'many', keysUrl: 'https://deepinfra.com/dash/keys',
    blurb: 'Open models (Llama, DeepSeek, Qwen, Kimi, GLM, Gemma and more).',
    baseUrl: () => 'https://api.deepinfra.com/v1/openai', modelsPath: '/models', vision: COMMON_VISION, keep: 30,
  },
  novita: {
    id: 'novita', name: 'Novita AI', group: 'many', keysUrl: 'https://novita.ai/settings/key-management',
    blurb: 'Open models at low prices.',
    baseUrl: () => 'https://api.novita.ai/openai/v1', modelsPath: '/models', checkUrl: 'https://api.novita.ai/v3/user',
    vision: COMMON_VISION, keep: 30,
  },
  nebius: {
    id: 'nebius', name: 'Nebius Token Factory', group: 'many', keysUrl: 'https://tokenfactory.nebius.com',
    blurb: 'Open models hosted in Europe and the US.',
    baseUrl: () => 'https://api.tokenfactory.nebius.com/v1', modelsPath: '/models', vision: COMMON_VISION, keep: 30,
  },
  hyperbolic: {
    id: 'hyperbolic', name: 'Hyperbolic', group: 'many', keysUrl: 'https://app.hyperbolic.ai/settings',
    blurb: 'Open models on GPUs priced by the token.',
    baseUrl: () => 'https://api.hyperbolic.xyz/v1', modelsPath: '/models', vision: COMMON_VISION, keep: 30,
  },
  zai: {
    id: 'zai', name: 'Z.ai (GLM)', group: 'maker', keysUrl: 'https://z.ai/manage-apikey/apikey-list',
    blurb: "Z.ai's GLM models.",
    baseUrl: () => 'https://api.z.ai/api/paas/v4', modelsPath: '/models', vision: /glm-[4-9](\.\d)?v|vision/i, keep: 20,
  },
};

/** What the app needs to show the list (no functions). */
export function hubCatalogue() {
  return HUB_PROVIDER_IDS.map((id) => HUB_PROVIDERS[id]).map(({ id, name, keysUrl, group, blurb }) => ({
    id, name, keysUrl, group, blurb, ...(id === 'bedrock' ? { needsRegion: true, regions: BEDROCK_REGIONS } : {}),
  }));
}

/** Regions offered in the app. Any region in the AWS form is accepted. */
export const BEDROCK_REGIONS = ['us-east-1', 'us-east-2', 'us-west-2', 'eu-central-1', 'eu-west-1', 'eu-west-2', 'eu-north-1', 'ap-south-1', 'ap-northeast-1', 'ap-southeast-1', 'ap-southeast-2', 'sa-east-1'];

const REGION = /^[a-z]{2}(-gov)?-[a-z]+-\d{1,2}$/;

export function isBedrockRegion(value: unknown): value is string {
  return typeof value === 'string' && REGION.test(value);
}

/** "<region>|<key>" → its parts. A bare key means us-east-1. */
export function bedrockCredential(text: string): { region: string; key: string } {
  const at = text.indexOf('|');
  if (at > 0 && isBedrockRegion(text.slice(0, at))) return { region: text.slice(0, at), key: text.slice(at + 1).trim() };
  return { region: 'us-east-1', key: text.trim() };
}

/** The base URL and the key itself, from the saved credential. */
export function hubTarget(provider: HubProviderId, credential: string): { baseUrl: string; key: string } {
  const entry = HUB_PROVIDERS[provider];
  if (provider === 'bedrock') {
    const { region, key } = bedrockCredential(credential);
    return { baseUrl: entry.baseUrl(region), key };
  }
  return { baseUrl: entry.baseUrl(), key: credential.trim() };
}

/** OpenRouter's optional app attribution headers (openrouter.ai/docs/quickstart). */
export function openRouterHeaders(env?: Env): Record<string, string> {
  const site = env?.('ARO_SITE_URL')?.trim();
  return { 'X-OpenRouter-Title': 'ARO AI', ...(site && /^https:\/\//.test(site) ? { 'HTTP-Referer': site } : {}) };
}

const NOT_CHAT =
  /(embed|bge-|whisper|tts|speech|audio|transcri|rerank|moderation|guard|safeguard|dall-e|flux|stable-diffusion|sdxl|imagen|lyria|veo|sora|nano-banana|image-gen|-ocr|ocr-|text-to|music|video-gen)/i;

const FAMILIES = [
  /claude|anthropic/i, /(^|\/)(openai\/)?gpt|o[1-9]-/i, /gemini|google/i, /grok|x-ai/i, /deepseek/i, /qwen/i,
  /kimi|moonshot/i, /glm|z-ai|zhipu/i, /llama|meta/i, /mistral|mixtral|magistral|devstral|codestral/i,
];

export interface Listed {
  id: string;
  created?: number;
  /** Costs nothing (the listing marks it free: free_listing.ts). */
  free?: boolean;
  /** The listing says it reads pictures (OpenRouter, Hugging Face: architecture.input_modalities). */
  image?: boolean;
}

/** Model records from a /models answer: OpenAI's {data: [...]}, or a bare array (Together). Chat models only. */
export function chatModelsFrom(data: unknown): Listed[] {
  const d = data as any;
  // Felo's catalogue nests the list: {data: {models: [...]}}.
  const list = Array.isArray(d) ? d : Array.isArray(d?.data) ? d.data : Array.isArray(d?.data?.models) ? d.data.models : [];
  const out: Listed[] = [];
  for (const m of list) {
    const id = typeof m?.id === 'string' ? m.id : '';
    if (!id || NOT_CHAT.test(id)) continue;
    // OpenRouter: one row per routing variant. Batch and TEE rows are the same model, slower or dearer.
    if (/:(batch|tee)$/.test(id)) continue;
    // Together: type; Mistral: capabilities; OpenRouter / Hugging Face: architecture.
    if (typeof m.type === 'string' && !['chat', 'language', 'code'].includes(m.type)) continue;
    if (m.capabilities && m.capabilities.completion_chat === false) continue;
    // Felo: model_kind is chat, image_generation, video_generation, decisions, audio_speech or audio_transcription.
    if (typeof m.model_kind === 'string' && m.model_kind !== 'chat') continue;
    const outs = m.architecture?.output_modalities;
    if (Array.isArray(outs) && (outs.length !== 1 || outs[0] !== 'text')) continue;
    // OpenRouter: ["text", "image"]. Relace: [{type: "text", …}, {type: "image"}].
    const listed = m.architecture?.input_modalities ?? m.input_modalities;
    const ins = Array.isArray(listed) ? listed.map((i: any) => (typeof i === 'string' ? i : i?.type)) : null;
    out.push({
      id,
      created: typeof m.created === 'number' ? m.created : undefined,
      ...(isFreeListing(m) ? { free: true } : {}),
      ...(ins ? { image: ins.includes('image') } : {}),
    });
  }
  return out;
}

/** Best-known families first, newest first within a family (by `created`, else by the id's numbers). */
export function rankHub(models: Listed[], keep = 40): string[] {
  const family = (id: string) => {
    const i = FAMILIES.findIndex((re) => re.test(id));
    return i === -1 ? FAMILIES.length : i;
  };
  const seen = new Set<string>();
  const unique = models.filter((m) => !seen.has(m.id) && seen.add(m.id));
  const sorted = unique.sort((a, b) =>
    family(a.id) - family(b.id) ||
    (b.created ?? 0) - (a.created ?? 0) ||
    b.id.localeCompare(a.id, undefined, { numeric: true })
  );
  const ids = sorted.map((m) => m.id);
  // OpenRouter's own router picks a model per request; offer it first.
  const auto = ids.indexOf('openrouter/auto');
  if (auto > 0) ids.unshift(...ids.splice(auto, 1));
  return ids.slice(0, keep);
}
