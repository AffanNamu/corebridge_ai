// Provider-neutral types used by ai-router (chat) and aro-agent (tools).

/**
 * Providers that speak the OpenAI API and serve many models with one key (_shared/llm/catalog.ts):
 * aggregators (OpenRouter, Felo, Relace, Requesty, Vercel AI Gateway, Hugging Face), clouds (Amazon Bedrock) and fast or open-model hosts.
 */
export type HubProviderId =
  | 'openrouter' | 'bedrock' | 'groq' | 'together' | 'fireworks' | 'deepseek' | 'mistral' | 'xai'
  | 'cerebras' | 'moonshot' | 'huggingface' | 'felo' | 'requesty' | 'vercel' | 'deepinfra' | 'novita' | 'nebius'
  | 'hyperbolic' | 'zai' | 'relace';

export const HUB_PROVIDER_IDS: readonly HubProviderId[] = [
  'openrouter', 'felo', 'relace', 'bedrock', 'requesty', 'vercel', 'huggingface', 'together', 'fireworks', 'deepinfra', 'novita',
  'nebius', 'hyperbolic', 'groq', 'cerebras', 'deepseek', 'mistral', 'xai', 'moonshot', 'zai',
];

export type ProviderId = 'aro' | 'claude' | 'openai' | 'gemini' | 'qwen' | HubProviderId;

export const PROVIDER_IDS: readonly ProviderId[] = ['aro', 'claude', 'openai', 'gemini', 'qwen', ...HUB_PROVIDER_IDS];

export function isHubProvider(value: unknown): value is HubProviderId {
  return typeof value === 'string' && (HUB_PROVIDER_IDS as readonly string[]).includes(value);
}

/** For error messages: "provider must be one of: …". */
export const PROVIDER_LIST_TEXT = PROVIDER_IDS.join(', ');

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDER_IDS as readonly string[]).includes(value);
}

/** Wire protocol a provider speaks. */
export type ProviderKind = 'anthropic' | 'openai' | 'gemini';

export interface TextPart {
  type: 'text';
  text: string;
}

/** Image sent by the app as base64 (see ConversationRepositoryImpl._buildUserTurn). */
export interface ImagePart {
  type: 'image';
  mimeType: string;
  data: string;
}

export type ContentPart = TextPart | ImagePart;

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
}

/** A resolved, ready-to-call endpoint. */
export interface Endpoint {
  provider: ProviderId;
  kind: ProviderKind;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Who actually answers: 'aro' (our own model), 'fallback', or the user's provider. */
  servedBy: string;
  /** Extra JSON merged into OpenAI-compatible request bodies. */
  extraBody?: Record<string, unknown>;
  /** Extra request headers (e.g. OpenRouter's optional app attribution). Never a key: that is apiKey. */
  headers?: Record<string, string>;
  /** Set for ARO's own vision models, whatever they are called. */
  sees?: boolean;
  /** US$ per million tokens, to price a call the provider doesn't price itself (ARO's own cloud accounts). */
  priceUsdPerMTok?: { input: number; output: number };
}

/** What a call cost: the provider's own figure (OpenRouter's usage.cost), else tokens × the endpoint's price. */
export function callCost(endpoint: Pick<Endpoint, 'priceUsdPerMTok'>, input: number, output: number, reported: unknown): number | undefined {
  if (typeof reported === 'number' && Number.isFinite(reported) && reported >= 0) return reported;
  const p = endpoint.priceUsdPerMTok;
  return p ? (input * p.input + output * p.output) / 1e6 : undefined;
}

export type StreamEvent =
  | { type: 'content' | 'thinking'; text: string }
  /** Token usage for the whole reply, when the provider reports it (last event). */
  | { type: 'usage'; input: number; output: number; cached?: number; costUsd?: number }
  /** Why the answer ended: 'length' when it hit the max-tokens cap (it was cut), else the provider's reason. */
  | { type: 'stop'; reason: string };

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** True when nothing was produced yet and another endpoint may be tried. */
    readonly retryable: boolean,
    /** The model's host is down or busy and nothing was produced: another model may answer (ai-router backups). */
    readonly hostDown = false,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export function textOf(content: string | ContentPart[]): string {
  if (typeof content === 'string') return content;
  return content
    .filter((p): p is TextPart => p.type === 'text')
    .map((p) => p.text)
    .join('\n');
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}
