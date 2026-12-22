// The central ARO router: picks the right ARO capability for a request,
// checks the user's entitlement in Postgres, and resolves where to send it.
//
// ARO 1.5's capabilities (general, code, research, translate) are LoRA
// adapters on one vLLM server (ARO_MODEL_BASE_URL). The planned Vision
// capability would run on its own server (ARO_VISION_BASE_URL). A capability
// whose adapter isn't published yet answers through ARO 1.5's general weights.

import { aboutElectronics } from './electronics/ask.ts';
import type { Db } from './db.ts';
import { type Authorization, authorize, denialMessage, refund } from './entitlements.ts';
import { HUB_PROVIDERS, isBedrockRegion, openRouterHeaders } from './llm/catalog.ts';
import { ARO_SYSTEM_PROMPT } from './llm/providers.ts';
import { type ChatMessage, type Endpoint, ProviderError, textOf } from './llm/types.ts';

export const ARO_MODEL_IDS = ['aro-1.5', 'aro-code', 'aro-research', 'aro-vision', 'aro-voice', 'aro-creative', 'aro-translate'] as const;
export type AroModelId = typeof ARO_MODEL_IDS[number];

// ARO is one model family by ARO Group, released in generations (ARO 1.5, ARO 2.0, …).
// The ids are stable keys for capabilities, not separate products: aro-1.5 is
// the current generation's general capability; aro-code, aro-research and
// aro-translate are ARO 1.5's coding, research and translation capabilities;
// aro-vision looks at pictures, also for models that can't see
// (docs/VISION_GATEWAY.md); aro-voice and aro-creative are planned capabilities
// that no released generation has yet. Display names match models/catalog.json.
export const CURRENT_GENERATION = 'ARO 1.5';

const NAMES: Record<AroModelId, string> = {
  'aro-1.5': 'ARO 1.5',
  'aro-code': 'ARO 1.5 · Code',
  'aro-research': 'ARO 1.5 · Research',
  'aro-vision': 'Vision',
  'aro-voice': 'Voice',
  'aro-creative': 'Creative',
  'aro-translate': 'ARO 1.5 · Translate',
};

export function aroName(id: string): string {
  return NAMES[id as AroModelId] ?? id;
}

export function isAroModelId(value: unknown): value is AroModelId {
  return typeof value === 'string' && (ARO_MODEL_IDS as readonly string[]).includes(value);
}

// ------------------------------------------------------------ auto routing

const LANGUAGES = 'hausa|yoruba|igbo|pidgin|fulfulde|fula|swahili|kiswahili|amharic|wolof|zulu|xhosa|arabic|french|english';

const RULES: { model: AroModelId; patterns: RegExp[] }[] = [
  {
    model: 'aro-translate',
    patterns: [
      new RegExp(`\\b(translate|translation|fassara|traduire|tafsiri)\\b`, 'i'),
      new RegExp(`\\b(in|into|to)\\s+(${LANGUAGES})\\b`, 'i'),
      new RegExp(`\\bhow do (you|i) say\\b`, 'i'),
      new RegExp(`\\bwhat (language|lang) is\\b`, 'i'),
    ],
  },
  {
    model: 'aro-code',
    patterns: [
      /```/,
      /\b(code|coding|function|bug|debug|error|exception|stack ?trace|traceback|compile|refactor|unit tests?|regex|api|endpoint|sql|database|query|git|repo(sitory)?)\b/i,
      /\b(python|javascript|typescript|dart|flutter|kotlin|java|swift|rust|golang|c\+\+|c#|php|react|node\.?js|django|laravel|html|css)\b/i,
      /\b(def |class |import |const |let |=>|console\.log|print\()/,
    ],
  },
  {
    model: 'aro-research',
    patterns: [
      /\b(prove|proof|theorem|lemma|derive|derivative|integral|equation|calculus|algebra|probability|statistic(s|al)|hypothesis|experiment|research|thesis|dissertation|paper|journal|citation|physics|chemistry|biology|engineering)\b/i,
      /\b(solve|calculate|compute)\b.*\d/i,
      /[∫∑√π≤≥≠∞]|\^\d|\\frac|\\sum/,
    ],
  },
];

const PROGRAMMING = /```|\b(python|javascript|typescript|dart|flutter|kotlin|java|swift|rust|golang|c\+\+|c#|php|react|node\.?js|html|css|sql|repo(sitory)?|apps?|websites?)\b/i;
const HARDWARE_CODE = /\b((system)?verilog|vhdl|rtl|hdl|test ?bench(es)?|synthesi[sz]able)\b/i;
const WORKED_OUT = /\b(derive|calculate|work out|analy[sz]e|analysis|transfer function|stability|phase margin|loop gain|noise|setup (and|or) hold|metastab\w*|timing|trade-?offs?|compare|optimi[sz]e|thermal|efficiency|loss(es)?|impedance|architecture|micro-?architecture|pipelin\w*|design (an?|the|my|me|us|your)|design my own|prove|proof)\b/i;

export interface Route {
  model: AroModelId;
  reason: string;
}

/** Picks the specialist for "ARO (Auto)". Images → Vision; otherwise by topic; default ARO 1.5. */
export function routeAroModel(messages: ChatMessage[], hasImages: boolean): Route {
  if (hasImages) return { model: 'aro-vision', reason: 'image attached' };
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const text = lastUser ? textOf(lastUser.content) : '';
  // Hardware code is code; electronics that has to be worked out needs the reasoning capability ("transfer function" is no
  // function in a program). A simple electronics question stays with the general one.
  const hardware = RULES[0].patterns.some((p) => p.test(text)) || PROGRAMMING.test(text) ? null : aboutElectronics(text);
  if (hardware && HARDWARE_CODE.test(text)) return { model: 'aro-code', reason: 'topic' };
  if (hardware && WORKED_OUT.test(text)) return { model: 'aro-research', reason: 'topic' };
  for (const rule of RULES) {
    if (hardware && rule.model === 'aro-code') continue;
    if (rule.patterns.some((p) => p.test(text))) return { model: rule.model, reason: 'topic' };
  }
  return { model: 'aro-1.5', reason: 'general' };
}

export function hasImages(messages: ChatMessage[]): boolean {
  return messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image'));
}

// ------------------------------------------------------- access + endpoints

export interface AroResolution {
  aroModel: AroModelId;
  authorization: Authorization;
  endpoints: Endpoint[];
  systemPrompt: string;
  routed: boolean;
  /** Shown to the user, e.g. when Auto had to use ARO 1.5 instead of a specialist. */
  notice?: string;
}

type Env = (name: string) => string | undefined;

function denialStatus(reason: Authorization['reason']): number {
  switch (reason) {
    case 'upgrade_required':
      return 402;
    case 'daily_limit_reached':
      return 429;
    case 'unknown_model':
      return 400;
    default:
      return 503;
  }
}

/**
 * Chooses the ARO model, checks access (consuming one request) and builds
 * the endpoint list. Throws ProviderError with a user-facing message when
 * the request can't be served.
 */
export async function resolveAro(
  db: Db | null,
  userId: string,
  requested: string | undefined,
  messages: ChatMessage[],
  env: Env,
  admin = false,
): Promise<AroResolution> {
  if (!db) {
    throw new ProviderError("ARO plans aren't set up on the server yet (Supabase database secrets are missing).", 503, false);
  }
  // Auto sends a picture to ARO Vision. A model the user chose keeps the question: ARO Vision reads the picture for it.
  const images = hasImages(messages);
  const auto = !requested || requested === 'auto' || requested === 'aro';
  const route: Route = auto ? routeAroModel(messages, images) : { model: requested as AroModelId, reason: 'chosen' };
  if (!isAroModelId(route.model)) throw new ProviderError(`Unknown ARO model: ${requested}`, 400, false);

  if (route.model === 'aro-voice' || route.model === 'aro-creative') {
    throw new ProviderError(`${aroName(route.model)} isn't a chat capability — it's used from its own screen.`, 400, false);
  }

  let aroModel: AroModelId = route.model;
  let notice: string | undefined;
  // Admins: no plan check or daily request count (the request is still counted for the stats).
  const check = (model: AroModelId) =>
    admin ? db.rpc<Authorization>('aro_admin_authorize', { p_user: userId, p_model: model }) : authorize(db, userId, model);
  let auth = await check(aroModel);

  // Auto never blocks the user: if the specialist isn't available to them,
  // ARO 1.5 answers and the app explains why.
  if (!auth.allowed && auto && aroModel !== 'aro-1.5' && !images) {
    notice = `${denialMessage(auth, aroName(aroModel))} ARO 1.5's general capability answered instead.`;
    aroModel = 'aro-1.5';
    auth = await check(aroModel);
  }
  if (!auth.allowed) {
    if (images && auto && auth.reason === 'model_unavailable') {
      throw new ProviderError(
        "ARO can't look at pictures right now. Try again later, or ask Claude, ChatGPT or Gemini about this one.",
        503,
        false,
      );
    }
    throw new ProviderError(denialMessage(auth, aroName(aroModel)), denialStatus(auth.reason), false);
  }

  const info = auth.model!;
  let endpoints: Endpoint[];
  try {
    endpoints = aroEndpoints(info.endpoint, info.served_name ?? aroModel, env);
  } catch (err) {
    await refund(db, userId, aroModel, auth.via); // nothing can answer: don't charge
    throw err;
  }
  return {
    aroModel,
    authorization: auth,
    endpoints,
    systemPrompt: info.system_prompt || ARO_SYSTEM_PROMPT,
    routed: auto,
    notice,
  };
}

/**
 * Endpoints to try, in order: the model on its server, then (for text
 * specialists) ARO 1.5 on the same server, then the backup model.
 *
 * ARO's own cloud accounts can serve ARO's models too (Supabase secrets; docs/AI_PROVIDERS.md):
 *   OpenRouter  ARO_OPENROUTER_API_KEY
 *   Felo        ARO_FELO_API_KEY
 *   Relace      ARO_RELACE_API_KEY
 *   Bedrock     ARO_BEDROCK_API_KEY (+ ARO_BEDROCK_REGION, default us-east-1)
 * Each takes ARO_<P>_MODEL, ARO_<P>_VISION_MODEL, ARO_<P>_MODELS (JSON, one model per ARO model) and
 * ARO_<P>_USD_PER_MTOK_IN / _OUT (price per million tokens, for the cost log when the provider doesn't report one).
 * ARO_PROVIDER_ORDER says which goes first, e.g. "felo,bedrock,own,openrouter" ("own" = ARO's GPU server); the
 * default is "openrouter,felo,relace,bedrock,own". The backup model (ARO_FALLBACK_*) is always last. The user's plan,
 * token allowance and the daily budget apply as for any ARO call (aro_log_usage, served_by = the provider).
 */
export const ARO_REPETITION_PENALTY = 1.1;

export type AroCloudId = 'openrouter' | 'felo' | 'relace' | 'bedrock';
export const ARO_CLOUD_IDS: readonly AroCloudId[] = ['openrouter', 'felo', 'relace', 'bedrock'];

/** Default model per cloud, and its price (US$ per million tokens) for the cost log. */
export const ARO_CLOUD_DEFAULTS: Record<AroCloudId, { model: string; price: { input: number; output: number } }> = {
  // Reads pictures too. OpenRouter reports the exact cost of every call, so its price is only a fallback.
  openrouter: { model: 'qwen/qwen3.8-flash', price: { input: 0.15, output: 0.47 } },
  felo: { model: 'qwen3.8-flash', price: { input: 0.15, output: 0.47 } },
  // Text only: set ARO_RELACE_VISION_MODEL for pictures. Price on 2026-12-14 (docs.relace.ai).
  relace: { model: 'deepseek-ai/DeepSeek-V4.1-Flash', price: { input: 0.075, output: 0.3 } },
  // Text only: set ARO_BEDROCK_VISION_MODEL for pictures.
  bedrock: { model: 'openai.gpt-oss-120b', price: { input: 0.15, output: 0.6 } },
};

/** OpenRouter model for ARO's text models when ARO_OPENROUTER_MODEL isn't set. */
export const ARO_OPENROUTER_DEFAULT_MODEL = ARO_CLOUD_DEFAULTS.openrouter.model;

function priceFrom(env: Env, P: string, model: string, cloud: AroCloudId): { input: number; output: number } | undefined {
  const num = (name: string) => {
    const v = Number(env(name)?.trim());
    return env(name)?.trim() && Number.isFinite(v) && v >= 0 ? v : undefined;
  };
  const input = num(`ARO_${P}_USD_PER_MTOK_IN`);
  const output = num(`ARO_${P}_USD_PER_MTOK_OUT`);
  if (input !== undefined && output !== undefined) return { input, output };
  // Only the default model's price is known; otherwise the cost log uses the backup model's prices.
  return model === ARO_CLOUD_DEFAULTS[cloud].model ? ARO_CLOUD_DEFAULTS[cloud].price : undefined;
}

/** ARO's own account at one cloud, for one ARO model, or null when it isn't set up. */
export function aroCloud(cloud: AroCloudId, kind: string, servedName: string, env: Env): Endpoint | null {
  const P = cloud.toUpperCase();
  const key = cleanKey(env(`ARO_${P}_API_KEY`));
  if (!key) return null;
  const vision = HUB_PROVIDERS[cloud].vision;
  const text = env(`ARO_${P}_MODEL`)?.trim() || ARO_CLOUD_DEFAULTS[cloud].model;
  let model = text;
  if (kind === 'vision') {
    model = env(`ARO_${P}_VISION_MODEL`)?.trim() || (vision.test(text) ? text : '');
    if (!model) return null;
  } else {
    try {
      const map = JSON.parse(env(`ARO_${P}_MODELS`) || '{}');
      if (typeof map?.[servedName] === 'string' && map[servedName].trim()) model = map[servedName].trim();
    } catch {
      console.warn(`ARO_${P}_MODELS is not JSON; using ARO_${P}_MODEL for every ARO model.`);
    }
  }
  let baseUrl = HUB_PROVIDERS[cloud].baseUrl();
  if (cloud === 'bedrock') {
    const region = env('ARO_BEDROCK_REGION')?.trim() || 'us-east-1';
    if (!isBedrockRegion(region)) {
      console.warn('ARO_BEDROCK_REGION is not an AWS region; Amazon Bedrock is not used.');
      return null;
    }
    baseUrl = HUB_PROVIDERS.bedrock.baseUrl(region);
  }
  const price = priceFrom(env, P, model, cloud);
  return {
    provider: 'aro', kind: 'openai', baseUrl, apiKey: key, model, servedBy: cloud,
    ...(price ? { priceUsdPerMTok: price } : {}),
    ...(cloud === 'openrouter'
      ? {
        headers: openRouterHeaders(env),
        // Privacy policy promise: only hosts that don't collect data (OpenRouter provider routing,
        // data_collection "deny"). ARO_OPENROUTER_ZDR=true also asks for Zero Data Retention endpoints only.
        extraBody: { provider: { data_collection: 'deny', ...(env('ARO_OPENROUTER_ZDR')?.trim() === 'true' ? { zdr: true } : {}) } },
      }
      : {}),
  };
}

/** ARO's own OpenRouter endpoint for one ARO model, or null when it isn't set up. */
export function aroOpenRouter(kind: string, servedName: string, env: Env): Endpoint | null {
  return aroCloud('openrouter', kind, servedName, env);
}

/** "openrouter,felo,relace,bedrock,own" by default; unknown names are skipped, missing ones are added at the end. */
export function aroProviderOrder(env: Env): Array<AroCloudId | 'own'> {
  const all: Array<AroCloudId | 'own'> = [...ARO_CLOUD_IDS, 'own'];
  const asked = (env('ARO_PROVIDER_ORDER') ?? '').toLowerCase().split(',').map((s) => s.trim())
    .filter((s): s is AroCloudId | 'own' => (all as string[]).includes(s));
  // Before ARO_PROVIDER_ORDER: ARO_OPENROUTER_ORDER=backup meant ARO's own server first.
  const legacyBackup = !asked.length && (env('ARO_OPENROUTER_ORDER') ?? '').trim().toLowerCase() === 'backup';
  const order = asked.length ? [...new Set(asked)] : legacyBackup ? ['own' as const, ...ARO_CLOUD_IDS] : [];
  for (const id of all) if (!order.includes(id)) order.push(id);
  return order;
}

/** The hosted vision model on ARO's RunPod account, paid per call (also used by ARO 3D and ARO Image). US$ per million tokens. */
export const HOSTED_VISION = { endpoint: 'moonshot-kimi', model: 'kimi-k2.6', price: { input: 0.95, output: 4 } };

/**
 * ARO Vision on a hosted model, when ARO already has a RunPod key (its own models run there, or ARO_VISION_RUNPOD_API_KEY).
 * ARO_VISION_HOSTED=off turns it off; ARO_VISION_HOSTED_MODEL picks another model of that endpoint.
 */
export function hostedVision(env: Env): Endpoint | null {
  if (env('ARO_VISION_HOSTED')?.trim().toLowerCase() === 'off') return null;
  const onRunpod = /^https:\/\/api\.runpod\.ai\//.test(env('ARO_MODEL_BASE_URL')?.trim() ?? '');
  const apiKey = cleanKey(env('ARO_VISION_RUNPOD_API_KEY')) || (onRunpod ? cleanKey(env('ARO_MODEL_API_KEY')) : '');
  if (!apiKey) return null;
  const model = env('ARO_VISION_HOSTED_MODEL')?.trim() || HOSTED_VISION.model;
  return {
    provider: 'aro', kind: 'openai', baseUrl: `https://api.runpod.ai/v2/${HOSTED_VISION.endpoint}/openai/v1`, apiKey, model, servedBy: 'runpod',
    // Thinking off: a picture is described in seconds. This model takes only this temperature then.
    extraBody: { thinking: { type: 'disabled' }, temperature: 0.6 },
    ...(model === HOSTED_VISION.model ? { priceUsdPerMTok: HOSTED_VISION.price } : {}),
  };
}

export function aroEndpoints(kind: string, servedName: string, env: Env): Endpoint[] {
  const endpoints: Endpoint[] = [];
  const key = cleanKey(env('ARO_MODEL_API_KEY')) || 'aro-no-key';
  const strip = (url: string) => url.replace(/\/+$/, '');

  const own = (): Endpoint[] => {
    if (kind === 'vision') {
      const url = env('ARO_VISION_BASE_URL')?.trim();
      const hosted = hostedVision(env);
      return [
        ...(url
          ? [{ provider: 'aro' as const, kind: 'openai' as const, baseUrl: strip(url), apiKey: cleanKey(env('ARO_VISION_API_KEY')) || key, model: servedName, servedBy: 'aro' }]
          : []),
        ...(hosted ? [hosted] : []),
      ];
    }
    const url = env('ARO_MODEL_BASE_URL')?.trim();
    if (!url) return [];
    // A mild repetition penalty (vLLM sampling option): the small model can otherwise
    // loop on a word when it writes in a language it barely knows.
    const extraBody = { repetition_penalty: ARO_REPETITION_PENALTY };
    const out: Endpoint[] = [{ provider: 'aro', kind: 'openai', baseUrl: strip(url), apiKey: key, model: servedName, servedBy: 'aro', extraBody }];
    if (servedName !== 'aro-1.5') out.push({ provider: 'aro', kind: 'openai', baseUrl: strip(url), apiKey: key, model: 'aro-1.5', servedBy: 'aro', extraBody });
    return out;
  };

  for (const id of aroProviderOrder(env)) {
    if (id === 'own') endpoints.push(...own());
    else {
      const cloud = aroCloud(id, kind, servedName, env);
      if (cloud) endpoints.push(cloud);
    }
  }

  if (kind !== 'vision') {
    const fallbackUrl = env('ARO_FALLBACK_BASE_URL')?.trim();
    const fallbackModel = env('ARO_FALLBACK_MODEL')?.trim();
    if (fallbackUrl && fallbackModel) {
      endpoints.push({
        provider: 'aro', kind: 'openai', baseUrl: strip(fallbackUrl),
        apiKey: cleanKey(env('ARO_FALLBACK_API_KEY')) || 'aro-no-key', model: fallbackModel, servedBy: 'fallback',
      });
    }
  }

  if (kind === 'vision') for (const e of endpoints) e.sees = true;
  if (endpoints.length === 0) {
    throw new ProviderError('The ARO model server is offline right now. Please try again later or pick another model.', 503, false);
  }
  return endpoints;
}

/** A key as pasted into Supabase secrets: tolerate "Bearer ", quotes and whitespace around it. */
/**
 * Optional stronger model for ARO's coding agent (phase C): an OpenAI-compatible
 * server set with ARO_AGENT_BASE_URL + ARO_AGENT_MODEL (key: ARO_AGENT_API_KEY,
 * else ARO_MODEL_API_KEY). When set, the agent tries it first and falls back to
 * ARO 1.5 if it fails before answering. Unset = nothing changes.
 */
export function agentEndpoint(env: Env): Endpoint | null {
  const url = env('ARO_AGENT_BASE_URL')?.trim();
  const model = env('ARO_AGENT_MODEL')?.trim();
  if (!url || !model) return null;
  return {
    provider: 'aro', kind: 'openai', baseUrl: url.replace(/\/+$/, ''), model, servedBy: 'aro',
    apiKey: cleanKey(env('ARO_AGENT_API_KEY')) || cleanKey(env('ARO_MODEL_API_KEY')) || 'aro-no-key',
  };
}

export function cleanKey(value: string | undefined): string {
  return (value ?? '').trim().replace(/^bearer\s+/i, '').replace(/^["'](.*)["']$/, '$1').trim();
}

/** Whether a failure may move on to the next endpoint. */
export function canTryNext(err: unknown): boolean {
  if (!(err instanceof ProviderError)) return false;
  // The ARO server answers 404 for an adapter that isn't published yet.
  if (err.status === 404) return true;
  return err.retryable;
}
