// A plain, non-streaming completion (no tools) for background work: tries each
// OpenAI-compatible endpoint in order until one answers, within a time limit.

import { hubMaxTokens, providerProblem } from './openrouter.ts';
import type { Endpoint } from './types.ts';

export interface Completion {
  text: string;
  endpoint: Endpoint;
  usage?: { input: number; output: number };
  latencyMs: number;
}

export interface CompleteOptions {
  maxTokens?: number;
  temperature?: number;
  fetchImpl?: typeof fetch;
  /** Total time for all attempts. */
  timeoutMs?: number;
}

/** Strips a model's visible reasoning (<think>…</think>) from its answer. */
export function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^[\s\S]*?<\/think>/, '').trim();
}

export async function completeText(endpoints: Endpoint[], system: string, user: string, options: CompleteOptions = {}): Promise<Completion> {
  const doFetch = options.fetchImpl ?? fetch;
  const deadline = Date.now() + (options.timeoutMs ?? 100_000);
  let lastError: unknown = new Error('No model is configured.');
  for (const endpoint of endpoints.filter((e) => e.kind === 'openai')) {
    const left = deadline - Date.now();
    if (left < 2_000) break;
    const started = Date.now();
    try {
      const res = await doFetch(`${endpoint.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { ...(endpoint.headers ?? {}), 'content-type': 'application/json', Authorization: `Bearer ${endpoint.apiKey}` },
        body: JSON.stringify({
          model: endpoint.model,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
          ...(!options.maxTokens && hubMaxTokens(endpoint.provider, false) ? { max_tokens: hubMaxTokens(endpoint.provider, false) } : {}),
          ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
          ...(endpoint.extraBody ?? {}),
        }),
        signal: AbortSignal.timeout(left),
      });
      const raw = await res.text();
      if (!res.ok) {
        // ARO's own servers keep the short technical note; a user's provider gets a plain sentence.
        if (endpoint.provider === 'aro') throw new Error(`The model server answered ${res.status}: ${raw.slice(0, 160)}`);
        throw new Error(providerProblem(endpoint.provider, res.status, raw, endpoint.model).message);
      }
      const data = JSON.parse(raw);
      const text = stripThinking(String(data?.choices?.[0]?.message?.content ?? ''));
      if (!text) throw new Error('The model returned an empty answer.');
      const u = data?.usage;
      return {
        text,
        endpoint,
        latencyMs: Date.now() - started,
        ...(u ? { usage: { input: Number(u.prompt_tokens) || 0, output: Number(u.completion_tokens) || 0 } } : {}),
      };
    } catch (err) {
      lastError = err instanceof Error && err.name === 'TimeoutError' ? new Error('The model took too long to answer (it may be starting up).') : err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
