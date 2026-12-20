// The central ARO router: picks the right ARO capability for a request,
// checks the user's entitlement in Postgres, and resolves where to send it.
//
// ARO 1.5's capabilities (general, code, research, translate) are LoRA
// adapters on one vLLM server (ARO_MODEL_BASE_URL). The planned Vision
// capability would run on its own server (ARO_VISION_BASE_URL). A capability
// whose adapter isn't published yet answers through ARO 1.5's general weights.

import type { Db } from './db.ts';
import { type Authorization, authorize, denialMessage, refund } from './entitlements.ts';
import { HUB_PROVIDERS, openRouterHeaders } from './llm/catalog.ts';
import { ARO_SYSTEM_PROMPT } from './llm/providers.ts';
import { type ChatMessage, type Endpoint, ProviderError, textOf } from './llm/types.ts';

export const ARO_MODEL_IDS = ['aro-1.5', 'aro-code', 'aro-research', 'aro-vision', 'aro-voice', 'aro-creative', 'aro-translate'] as const;
export type AroModelId = typeof ARO_MODEL_IDS[number];

// ARO is one model family by ARO Group, released in generations (ARO 1.5, ARO 2.0, …).
// The ids are stable keys for capabilities, not separate products: aro-1.5 is
// the current generation's general capability; aro-code, aro-research and
// aro-translate are ARO 1.5's coding, research and translation capabilities;
// aro-vision, aro-voice and aro-creative are planned capabilities that no
// released generation has yet. Display names match models/catalog.json.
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

export interface Route {
  model: AroModelId;
  reason: string;
}

/** Picks the specialist for "ARO (Auto)". Images → Vision; otherwise by topic; default ARO 1.5. */
export function routeAroModel(messages: ChatMessage[], hasImages: boolean): Route {
  if (hasImages) return { model: 'aro-vision', reason: 'image attached' };
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const text = lastUser ? textOf(lastUser.content) : '';
  for (const rule of RULES) {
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
  const images = hasImages(messages);
  const auto = !requested || requested === 'auto' || requested === 'aro';
  const route: Route = auto ? routeAroModel(messages, images) : { model: requested as AroModelId, reason: 'chosen' };
  if (!isAroModelId(route.model)) throw new ProviderError(`Unknown ARO model: ${requested}`, 400, false);

  if (images && route.model !== 'aro-vision') {
    throw new ProviderError(`${aroName(route.model)} reads text only. Pick Auto to send images, or another model that can read them.`, 400, false);
  }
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
    if (images && auth.reason === 'model_unavailable') {
      throw new ProviderError(
        "ARO can't read images yet (Vision is a planned capability). To ask about an image, pick Claude, ChatGPT, Gemini or Qwen.",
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
 * ARO's own OpenRouter account (ARO_OPENROUTER_API_KEY, a Supabase secret) can serve ARO's models too: first by
 * default (always on, paid per token, no GPU start-up wait), or after ARO's own server with
 * ARO_OPENROUTER_ORDER=backup. The user's plan, token allowance and the daily budget apply as for any ARO call;
 * OpenRouter's reported cost is what is counted (aro_log_usage, served_by 'openrouter').
 */
export const ARO_REPETITION_PENALTY = 1.1;

/** OpenRouter model for ARO's text models when ARO_OPENROUTER_MODEL isn't set. Reads pictures too. */
export const ARO_OPENROUTER_DEFAULT_MODEL = 'qwen/qwen3.8-flash';

/** ARO's own OpenRouter endpoint for one ARO model, or null when it isn't set up. */
export function aroOpenRouter(kind: string, servedName: string, env: Env): Endpoint | null {
  const key = cleanKey(env('ARO_OPENROUTER_API_KEY'));
  if (!key) return null;
  const text = env('ARO_OPENROUTER_MODEL')?.trim() || ARO_OPENROUTER_DEFAULT_MODEL;
  let model = text;
  if (kind === 'vision') {
    model = env('ARO_OPENROUTER_VISION_MODEL')?.trim() || (HUB_PROVIDERS.openrouter.vision.test(text) ? text : '');
    if (!model) return null;
  } else {
    // ARO_OPENROUTER_MODELS: {"aro-code": "<openrouter model>", ...} for a different model per ARO model.
    try {
      const map = JSON.parse(env('ARO_OPENROUTER_MODELS') || '{}');
      if (typeof map?.[servedName] === 'string' && map[servedName].trim()) model = map[servedName].trim();
    } catch {
      console.warn('ARO_OPENROUTER_MODELS is not JSON; using ARO_OPENROUTER_MODEL for every ARO model.');
    }
  }
  return {
    provider: 'aro', kind: 'openai', baseUrl: HUB_PROVIDERS.openrouter.baseUrl(), apiKey: key, model,
    servedBy: 'openrouter', headers: openRouterHeaders(env),
    // Privacy policy promise: only hosts that don't store prompts or train on them (OpenRouter provider routing,
    // data_collection "deny"). ARO_OPENROUTER_ZDR=true also asks for Zero Data Retention endpoints only.
    extraBody: { provider: { data_collection: 'deny', ...(env('ARO_OPENROUTER_ZDR')?.trim() === 'true' ? { zdr: true } : {}) } },
  };
}

export function aroEndpoints(kind: string, servedName: string, env: Env): Endpoint[] {
  const endpoints: Endpoint[] = [];
  const key = cleanKey(env('ARO_MODEL_API_KEY')) || 'aro-no-key';
  const strip = (url: string) => url.replace(/\/+$/, '');
  const openRouter = aroOpenRouter(kind, servedName, env);
  const openRouterFirst = openRouter && (env('ARO_OPENROUTER_ORDER') ?? '').trim().toLowerCase() !== 'backup';
  if (openRouter && openRouterFirst) endpoints.push(openRouter);

  if (kind === 'vision') {
    const url = env('ARO_VISION_BASE_URL')?.trim();
    if (url) {
      endpoints.push({
        provider: 'aro', kind: 'openai', baseUrl: strip(url), apiKey: cleanKey(env('ARO_VISION_API_KEY')) || key,
        model: servedName, servedBy: 'aro',
      });
    }
    if (openRouter && !openRouterFirst) endpoints.push(openRouter);
  } else {
    const url = env('ARO_MODEL_BASE_URL')?.trim();
    if (url) {
      // A mild repetition penalty (vLLM sampling option): the small model can otherwise
      // loop on a word when it writes in a language it barely knows.
      const extraBody = { repetition_penalty: ARO_REPETITION_PENALTY };
      endpoints.push({ provider: 'aro', kind: 'openai', baseUrl: strip(url), apiKey: key, model: servedName, servedBy: 'aro', extraBody });
      if (servedName !== 'aro-1.5') {
        endpoints.push({ provider: 'aro', kind: 'openai', baseUrl: strip(url), apiKey: key, model: 'aro-1.5', servedBy: 'aro', extraBody });
      }
    }
    if (openRouter && !openRouterFirst) endpoints.push(openRouter);
    const fallbackUrl = env('ARO_FALLBACK_BASE_URL')?.trim();
    const fallbackModel = env('ARO_FALLBACK_MODEL')?.trim();
    if (fallbackUrl && fallbackModel) {
      endpoints.push({
        provider: 'aro', kind: 'openai', baseUrl: strip(fallbackUrl),
        apiKey: cleanKey(env('ARO_FALLBACK_API_KEY')) || 'aro-no-key', model: fallbackModel, servedBy: 'fallback',
      });
    }
  }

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
