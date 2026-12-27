// Small HTTP helpers shared by every ARO AI Edge Function.

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export const SSE_HEADERS: Record<string, string> = {
  ...CORS_HEADERS,
  'content-type': 'text/event-stream',
  'cache-control': 'no-cache',
  connection: 'keep-alive',
};

/** An SSE comment line: every client here reads only `data:` lines, so it is ignored, but it keeps the connection busy. */
export const SSE_PING = new TextEncoder().encode(': keepalive\n\n');

/**
 * Sends an SSE comment at once (the answer's headers only leave with the first bytes) and then every `everyMs` while a long step (a model thinking for a minute, a slow tool) writes nothing,
 * so phone networks and proxies don't drop an idle stream. Returns the function that stops it; call it before closing.
 */
export function keepAlive(controller: ReadableStreamDefaultController<Uint8Array>, everyMs = 5_000): () => void {
  try { controller.enqueue(SSE_PING); } catch { return () => {}; }
  const timer = setInterval(() => {
    try {
      controller.enqueue(SSE_PING);
    } catch {
      clearInterval(timer); // the stream is already closed or cancelled
    }
  }, everyMs);
  return () => clearInterval(timer);
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
  });
}

export function errorResponse(message: string, status: number): Response {
  return jsonResponse({ error: message }, status);
}

/** Encodes one SSE `data:` frame carrying a JSON payload. */
export function sseFrame(payload: unknown): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`);
}

export const SSE_DONE = new TextEncoder().encode('data: [DONE]\n\n');

/**
 * Reads an upstream Server-Sent Events body and yields each `data:`
 * payload (already trimmed). Handles frames split across network chunks.
 */
export async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload) yield payload;
      }
    }
    const tail = buffer.trim();
    if (tail.startsWith('data:')) {
      const payload = tail.slice(5).trim();
      if (payload) yield payload;
    }
  } finally {
    reader.releaseLock();
  }
}

/** Keeps upstream error bodies short so they are safe to show in the app. */
export function shortError(text: string, max = 400): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}
