// Reading an ARO Code / Workspace stream (server-sent events). Kept apart from code.ts (no Firebase) so it can be
// tested on its own.

export interface AgentEvent { type: string; [key: string]: unknown }

/** The connection broke before the run finished: the phone locked, the network changed, or a proxy closed it. */
export class DroppedConnection extends Error {
  constructor() {
    super('The connection to ARO dropped.');
    this.name = 'DroppedConnection';
  }
}

export const isDroppedConnection = (e: unknown): e is DroppedConnection => e instanceof DroppedConnection;

export const DROPPED_CONNECTION_MESSAGE =
  'The connection to ARO dropped while it was working (the computer may have slept, or the network changed). ' +
  'What ARO did up to its last saved step is kept. Press Continue to pick up from there.';

/**
 * Yields the events of one run. Comment lines (": keepalive", sent while a model thinks) are skipped. A stream that
 * breaks, or ends without its final "done" event, throws DroppedConnection unless the caller aborted it.
 */
export async function* readAgentStream(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<AgentEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch (e) {
      if (signal?.aborted) throw e;
      throw new DroppedConnection();
    }
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      const payload = t.slice(5).trim();
      if (!payload) continue;
      if (payload === '[DONE]') {
        finished = true;
        continue;
      }
      try {
        const e = JSON.parse(payload);
        const event: AgentEvent = { ...e, type: typeof e.type === 'string' ? e.type : 'status' };
        if (event.type === 'done') finished = true;
        yield event;
      } catch {
        // A partial or non-JSON line: skip it.
      }
    }
  }
  if (!finished && !signal?.aborted) throw new DroppedConnection();
}
