// Streaming chat for every provider, normalised to StreamEvent
// ({type: 'content' | 'thinking', text}).

import { readSseData, shortError } from '../http.ts';
import { hubMaxTokens, problemFromLabel, providerDisplayName, readableError } from './openrouter.ts';
import {
  callCost,
  ChatMessage,
  ContentPart,
  Endpoint,
  isHubProvider,
  isRetryableStatus,
  ProviderError,
  StreamEvent,
  textOf,
} from './types.ts';

export interface ChatOptions {
  thinking?: boolean;
  maxTokens?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

const THINKING_BUDGET = 4000;

/** Claude models from before adaptive thinking (they take a fixed thinking budget). */
export function usesThinkingBudget(model: string): boolean {
  return /claude-(3|instant)|claude-(opus|sonnet|haiku)-4-[0-5]\b|claude-(opus|sonnet)-4-?\d{8}|claude-(opus|sonnet|haiku)-4$/.test(model);
}

/** Thinking settings for the Messages API: adaptive on current models, a budget on older ones. */
export function anthropicThinking(model: string): Record<string, unknown> {
  return usesThinkingBudget(model)
    ? { type: 'enabled', budget_tokens: THINKING_BUDGET }
    : { type: 'adaptive', display: 'summarized' };
}

export function streamChat(
  endpoint: Endpoint,
  messages: ChatMessage[],
  options: ChatOptions = {},
): AsyncGenerator<StreamEvent> {
  switch (endpoint.kind) {
    case 'anthropic':
      return streamAnthropic(endpoint, messages, options);
    case 'gemini':
      return streamGemini(endpoint, messages, options);
    default:
      return streamOpenAI(endpoint, messages, options);
  }
}

/**
 * ARO's own model server refused ARO's key. The user can't do anything about that, so they are told in plain words; what the owner needs
 * to know (which secret, what the server said) goes to the log.
 */
export const KEY_REFUSED = "ARO can't answer right now: the connection to its own model server has to be renewed by ARO's team. Please pick another model for now.";
export function keyRefused(status: number, body: string): ProviderError {
  console.error(`ARO's model server refused the key in ARO_MODEL_API_KEY (${status}): ${shortError(body, 200)}. Make a new RunPod API key, or check that this one has not expired.`);
  return new ProviderError(KEY_REFUSED, 502, true);
}

async function post(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  options: ChatOptions,
  label: string,
): Promise<Response> {
  const doFetch = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: options.signal,
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new ProviderError(`${label} is unreachable: ${shortError(reason, 200)}`, 502, true);
  }
  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => '');
    if (label === 'ARO model server' && (response.status === 401 || response.status === 403)) throw keyRefused(response.status, text);
    if (label === 'ARO model server') {
      throw new ProviderError(`${label} error (${response.status}): ${shortError(text)}`, response.status, isRetryableStatus(response.status));
    }
    // A user's provider: a plain sentence, never the raw answer; a host that is down may be replaced (ai-router).
    const problem = problemFromLabel(label, response.status, text, (body as any)?.model);
    throw new ProviderError(problem.message, response.status, problem.retryable, problem.hostDown);
  }
  return response;
}

// ---------------------------------------------------------------- Anthropic

export function toAnthropicContent(content: string | ContentPart[]): unknown {
  if (typeof content === 'string') return content;
  return content.map((part) =>
    part.type === 'text' ? { type: 'text', text: part.text } : {
      type: 'image',
      source: { type: 'base64', media_type: part.mimeType, data: part.data },
    }
  );
}

async function* streamAnthropic(
  endpoint: Endpoint,
  messages: ChatMessage[],
  options: ChatOptions,
): AsyncGenerator<StreamEvent> {
  const system = messages.filter((m) => m.role === 'system').map((m) => textOf(m.content)).join('\n\n');
  const body: Record<string, unknown> = {
    model: endpoint.model,
    max_tokens: options.maxTokens ?? (options.thinking ? 16000 : 8192),
    stream: true,
    messages: messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role, content: toAnthropicContent(m.content) })),
  };
  if (system) body.system = system;
  if (options.thinking) body.thinking = anthropicThinking(endpoint.model);
  // Prompt caching: the cache breakpoint follows the end of the conversation,
  // so each new turn re-reads the earlier ones at a tenth of the price.
  body.cache_control = { type: 'ephemeral' };

  const response = await post(
    `${endpoint.baseUrl}/messages`,
    { 'x-api-key': endpoint.apiKey, 'anthropic-version': '2023-06-01' },
    body,
    options,
    'Claude API',
  );

  const usage = { input: 0, output: 0, cached: 0 };
  let stop: string | undefined;
  for await (const payload of readSseData(response.body!)) {
    let event: any;
    try {
      event = JSON.parse(payload);
    } catch {
      continue;
    }
    if (event.type === 'error') {
      throw new ProviderError(`Claude API error: ${event.error?.message ?? 'unknown'}`, 502, false);
    }
    if (event.type === 'message_start' && event.message?.usage) {
      const u = event.message.usage;
      usage.cached = (u.cache_read_input_tokens ?? 0);
      usage.input = (u.input_tokens ?? 0) + usage.cached + (u.cache_creation_input_tokens ?? 0);
      usage.output = u.output_tokens ?? 0;
    }
    if (event.type === 'message_delta' && event.usage?.output_tokens != null) usage.output = event.usage.output_tokens;
    if (event.type === 'message_delta' && typeof event.delta?.stop_reason === 'string') {
      stop = event.delta.stop_reason === 'max_tokens' ? 'length' : event.delta.stop_reason;
    }
    if (event.type !== 'content_block_delta') continue;
    if (event.delta?.type === 'thinking_delta' && event.delta.thinking) {
      yield { type: 'thinking', text: event.delta.thinking };
    } else if (event.delta?.type === 'text_delta' && event.delta.text) {
      yield { type: 'content', text: event.delta.text };
    }
  }
  if (stop) yield { type: 'stop', reason: stop };
  if (usage.input || usage.output) yield { type: 'usage', ...usage };
}

// ------------------------------------------------- OpenAI-compatible (+ ARO)

export function toOpenAIContent(content: string | ContentPart[]): unknown {
  if (typeof content === 'string') return content;
  return content.map((part) =>
    part.type === 'text'
      ? { type: 'text', text: part.text }
      : { type: 'image_url', image_url: { url: `data:${part.mimeType};base64,${part.data}` } }
  );
}

export function openAIThinkingFields(endpoint: Endpoint, thinking: boolean): Record<string, unknown> {
  if (endpoint.provider === 'qwen') return { enable_thinking: thinking };
  // ARO runs Qwen3 under vLLM; its chat template takes enable_thinking. Not when ARO's cloud accounts (OpenRouter, Felo, Bedrock) serve it.
  if (endpoint.provider === 'aro' && endpoint.servedBy !== 'runpod' && !isHubProvider(endpoint.servedBy)) return { chat_template_kwargs: { enable_thinking: thinking } };
  return {};
}

async function* streamOpenAI(
  endpoint: Endpoint,
  messages: ChatMessage[],
  options: ChatOptions,
): AsyncGenerator<StreamEvent> {
  const label = endpoint.provider === 'aro' ? 'ARO model server' : `${endpoint.provider} API`;
  const body = {
    model: endpoint.model,
    stream: true,
    // The final chunk then carries token usage (OpenAI, vLLM, DashScope, Gemini's OpenAI surface).
    stream_options: { include_usage: true },
    messages: messages.map((m) => ({ role: m.role, content: toOpenAIContent(m.content) })),
    ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
    // Without a cap OpenRouter reserves the model's whole output size, which a small credit balance can't cover.
    ...(!options.maxTokens && hubMaxTokens(endpoint.provider, options.thinking ?? false) ? { max_tokens: hubMaxTokens(endpoint.provider, options.thinking ?? false) } : {}),
    ...openAIThinkingFields(endpoint, options.thinking ?? false),
    ...(endpoint.extraBody ?? {}),
  };

  const response = await post(
    `${endpoint.baseUrl}/chat/completions`,
    { ...(endpoint.headers ?? {}), Authorization: `Bearer ${endpoint.apiKey}` },
    body,
    options,
    label,
  );

  let usage: StreamEvent | undefined;
  let produced = false;
  let stop: string | undefined;
  for await (const payload of readSseData(response.body!)) {
    if (payload === '[DONE]') break;
    let event: any;
    try {
      event = JSON.parse(payload);
    } catch {
      continue;
    }
    if (event.error) {
      // ARO's server fails a job inside the stream (e.g. an adapter that isn't loaded yet). Before any
      // output, that is safe to retry on the next endpoint (ARO 1.5), so the user still gets an answer.
      const retry = endpoint.provider === 'aro' && !produced;
      if (endpoint.provider === 'aro') {
        // What the server says ("Error decoding stream response") is for the log, not for the user.
        console.error(`${label} error in the stream (${endpoint.model}):`, shortError(errorText(event.error), 300));
        throw new ProviderError(produced ? 'The answer was cut off. Try again.' : "ARO couldn't answer just now. Try again in a moment.", retry ? 503 : 502, retry);
      }
      // A user's provider can also fail inside the stream (OpenRouter: the host failed after the call was accepted).
      const code = Number((event.error as any)?.code);
      const status = Number.isInteger(code) && code >= 400 && code < 600 ? code : 502;
      const problem = problemFromLabel(label, status, JSON.stringify({ error: event.error }), endpoint.model);
      if (produced) throw new ProviderError(`${providerDisplayName(endpoint.provider)} stopped in the middle of the answer: ${readableError(JSON.stringify({ error: event.error }))}`, status, false);
      throw new ProviderError(problem.message, status, problem.retryable, problem.hostDown);
    }
    if (event.usage && typeof event.usage.prompt_tokens === 'number') {
      const output = event.usage.completion_tokens ?? 0;
      // OpenRouter reports what the call cost, in US dollars (usage.cost); else ARO's own cloud accounts are priced.
      const costUsd = callCost(endpoint, event.usage.prompt_tokens, output, event.usage.cost);
      usage = {
        type: 'usage',
        input: event.usage.prompt_tokens,
        output,
        cached: event.usage.prompt_tokens_details?.cached_tokens ?? 0,
        ...(costUsd !== undefined ? { costUsd } : {}),
      };
    }
    const finish = event.choices?.[0]?.finish_reason;
    const delta = event.choices?.[0]?.delta ?? {};
    const reasoning = delta.reasoning_content ?? delta.reasoning;
    if (typeof reasoning === 'string' && reasoning) {
      produced = true;
      yield { type: 'thinking', text: reasoning };
    }
    if (typeof delta.content === 'string' && delta.content) {
      produced = true;
      yield { type: 'content', text: delta.content };
    }
    // At once, not when the stream closes: a voice can say the last sentence now.
    if (typeof finish === 'string' && finish && !stop) {
      stop = finish;
      yield { type: 'stop', reason: stop };
    }
  }
  if (usage) yield usage;
}

/** RunPod sends `error` as a string; OpenAI-compatible servers send `{message}`. */
function errorText(error: unknown): string {
  if (typeof error === 'string') return error;
  const message = (error as { message?: unknown })?.message;
  return typeof message === 'string' ? message : 'unknown';
}

// ------------------------------------------------------------ Gemini native

function toGeminiParts(content: string | ContentPart[]): unknown[] {
  if (typeof content === 'string') return [{ text: content }];
  return content.map((part) =>
    part.type === 'text' ? { text: part.text } : { inline_data: { mime_type: part.mimeType, data: part.data } }
  );
}

async function* streamGemini(
  endpoint: Endpoint,
  messages: ChatMessage[],
  options: ChatOptions,
): AsyncGenerator<StreamEvent> {
  const system = messages.filter((m) => m.role === 'system').map((m) => textOf(m.content)).join('\n\n');
  const body: Record<string, unknown> = {
    contents: messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: toGeminiParts(m.content) })),
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  if (options.thinking) body.generationConfig = { thinkingConfig: { includeThoughts: true } };

  const url = `${endpoint.baseUrl}/models/${encodeURIComponent(endpoint.model)}:streamGenerateContent?alt=sse`;
  const response = await post(url, { 'x-goog-api-key': endpoint.apiKey }, body, options, 'Gemini API');

  let usage: StreamEvent | undefined;
  let geminiStop: string | undefined;
  for await (const payload of readSseData(response.body!)) {
    let event: any;
    try {
      event = JSON.parse(payload);
    } catch {
      continue;
    }
    if (event.error) {
      throw new ProviderError(`Gemini API error: ${event.error.message ?? 'unknown'}`, 502, false);
    }
    const meta = event.usageMetadata;
    if (meta && typeof meta.promptTokenCount === 'number') {
      usage = {
        type: 'usage',
        input: meta.promptTokenCount,
        output: (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0),
        cached: meta.cachedContentTokenCount ?? 0,
      };
    }
    const finish = event.candidates?.[0]?.finishReason;
    if (typeof finish === 'string' && finish) geminiStop = finish === 'MAX_TOKENS' ? 'length' : finish.toLowerCase();
    for (const part of event.candidates?.[0]?.content?.parts ?? []) {
      if (typeof part.text !== 'string' || !part.text) continue;
      yield { type: part.thought ? 'thinking' : 'content', text: part.text };
    }
  }
  if (geminiStop) yield { type: 'stop', reason: geminiStop };
  if (usage) yield usage;
}
