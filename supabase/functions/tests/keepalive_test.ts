// Long ARO Code and Workspace steps (a slow model call) used to leave the stream silent until the connection was
// dropped. keepAlive sends an SSE comment line every few seconds; every reader of ARO streams skips comment lines.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { keepAlive, readSseData, SSE_PING } from '../_shared/http.ts';

Deno.test('keepAlive sends comment pings until stopped, and readers skip them', async () => {
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      stop = keepAlive(controller, 10);
      await new Promise((r) => setTimeout(r, 45));
      controller.enqueue(new TextEncoder().encode('data: {"type":"delta","text":"hi"}\n\n'));
      stop();
      await new Promise((r) => setTimeout(r, 30));
      controller.close();
    },
  });
  const [a, b] = body.tee();
  const raw = await new Response(a).text();
  const pings = raw.split(new TextDecoder().decode(SSE_PING)).length - 1;
  assert(pings >= 2, `expected pings, got ${pings}`);
  assert(raw.endsWith('data: {"type":"delta","text":"hi"}\n\n'), 'no pings after stop');
  const payloads: string[] = [];
  for await (const p of readSseData(b)) payloads.push(p);
  assertEquals(payloads, ['{"type":"delta","text":"hi"}']);
});

Deno.test('keepAlive stops by itself once the stream is closed', async () => {
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(c) { ctl = c; } });
  keepAlive(ctl, 5);
  ctl.close();
  await new Promise((r) => setTimeout(r, 25));
  assertEquals(await new Response(body).text(), new TextDecoder().decode(SSE_PING)); // only the one sent at once
});
