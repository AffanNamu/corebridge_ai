// Pinned egress (phase G): the connection goes to exactly the address ARO checked, answers are read as HTTP/1.1
// (lengths, chunks, gzip, event streams), redirects are refused, and TLS checks the certificate against the host name.

import { assert, assertEquals, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';
import { type EgressConn, hostPinnedFetch, openTls, pinnedFetch } from '../_shared/connect/egress.ts';
import { guardedFetch, NetError } from '../_shared/connect/net.ts';
import { resolvesPublic } from '../_shared/integrations/connections.ts';

const PUBLIC = '93.184.216.34';

/** A local plain-TCP server; `handle` gets the raw request and writes the raw answer. */
function server(handle: (req: string, conn: Deno.Conn) => Promise<void>) {
  const listener = Deno.listen({ hostname: '127.0.0.1', port: 0 });
  const requests: string[] = [];
  const done = (async () => {
    for await (const conn of listener) {
      (async () => {
        const buf = new Uint8Array(64 * 1024);
        let text = '';
        // Read the head, then as much body as Content-Length says.
        for (;;) {
          const n = await conn.read(buf);
          if (n === null) break;
          text += new TextDecoder().decode(buf.subarray(0, n));
          const end = text.indexOf('\r\n\r\n');
          if (end >= 0) {
            const len = Number(/content-length: (\d+)/i.exec(text.slice(0, end))?.[1] ?? 0);
            if (text.length - end - 4 >= len) break;
          }
        }
        requests.push(text);
        try {
          await handle(text, conn);
        } finally {
          try {
            conn.close();
          } catch { /* closed */ }
        }
      })();
    }
  })().catch(() => {});
  const port = (listener.addr as Deno.NetAddr).port;
  return {
    requests,
    opened: [] as string[],
    /** Opens a connection to this server whatever address ARO asked for, and records the address. */
    open(this: { opened: string[] }, address: string): Promise<EgressConn> {
      this.opened.push(address);
      return Deno.connect({ hostname: '127.0.0.1', port });
    },
    close() {
      listener.close();
      return done;
    },
  };
}

const write = (conn: Deno.Conn, text: string | Uint8Array) => conn.write(typeof text === 'string' ? new TextEncoder().encode(text) : text);
const publicDns = (host: string, type: 'A' | 'AAAA') => Promise.resolve(type === 'A' && host === 'api.example.com' ? [PUBLIC] : []);

Deno.test('pinned egress: one checked address, the request as sent, a Content-Length answer', async () => {
  const s = server(async (_req, conn) => {
    await write(conn, 'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nX-A: 1\r\nX-A: 2\r\n\r\n{"ok":true}');
  });
  const open = s.open.bind(s);
  const res = await pinnedFetch('https://api.example.com/v1/items?q=1', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer k' },
    body: JSON.stringify({ a: 1 }),
  }, { resolve: publicDns, open });
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { ok: true });
  assertEquals(res.headers.get('x-a'), '1, 2');
  assertEquals(s.opened, [PUBLIC]);
  const req = s.requests[0];
  assert(req.startsWith('POST /v1/items?q=1 HTTP/1.1\r\n'), req);
  assertStringIncludes(req, 'host: api.example.com\r\n');
  assertStringIncludes(req, 'connection: close\r\n');
  assertStringIncludes(req, 'content-length: 7\r\n');
  assertStringIncludes(req, 'authorization: Bearer k\r\n');
  assert(req.endsWith('\r\n\r\n{"a":1}'));
  await s.close();
});

Deno.test('pinned egress: DNS rebinding can only move the check, never the connection', async () => {
  const s = server(async (_req, conn) => {
    await write(conn, 'HTTP/1.1 204 No Content\r\n\r\n');
  });
  const open = s.open.bind(s);
  // A public address for the first look-up, a private one for anything after.
  let lookups = 0;
  const rebinding = (_host: string, type: 'A' | 'AAAA') => Promise.resolve(type !== 'A' ? [] : lookups++ === 0 ? [PUBLIC] : ['127.0.0.1']);
  const res = await pinnedFetch('https://api.example.com/', {}, { resolve: rebinding, open });
  assertEquals(res.status, 204);
  assertEquals(s.opened, [PUBLIC], 'connected to the checked address');
  assertEquals(lookups, 1, 'the name is looked up once per request');

  // A name that points anywhere private is refused before any connection.
  await assertRejects(() => pinnedFetch('https://api.example.com/', {}, { resolve: rebinding, open }), NetError, 'private network address');
  await assertRejects(
    () => pinnedFetch('https://api.example.com/', {}, { resolve: () => Promise.resolve([PUBLIC, '169.254.169.254']), open }),
    NetError,
    'private network address',
  );
  assertEquals(s.opened, [PUBLIC]);
  await s.close();
});

Deno.test('pinned egress: chunked event streams arrive as they are sent; gzip is undone', async () => {
  let release!: () => void;
  const later = new Promise<void>((r) => (release = r));
  const s = server(async (req, conn) => {
    if (req.includes('/gzip')) {
      const zipped = new Uint8Array(await new Response(new Blob(['hello, compressed world']).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
      await write(conn, `HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: ${zipped.length}\r\n\r\n`);
      await write(conn, zipped);
      return;
    }
    await write(conn, 'HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n');
    const first = 'data: one\n\n';
    await write(conn, `${first.length.toString(16)};ext=1\r\n${first}\r\n`);
    await later;
    const second = 'data: two\n\n';
    await write(conn, `${second.length.toString(16)}\r\n${second}\r\n0\r\nX-Trailer: x\r\n\r\n`);
  });
  const open = s.open.bind(s);
  const res = await pinnedFetch('https://api.example.com/events', { headers: { Accept: 'text/event-stream' } }, { resolve: publicDns, open });
  const reader = res.body!.getReader();
  const first = await reader.read();
  assertEquals(new TextDecoder().decode(first.value), 'data: one\n\n', 'the first event before the server finished');
  release();
  let rest = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    rest += new TextDecoder().decode(value);
  }
  assertEquals(rest, 'data: two\n\n');

  const zipped = await pinnedFetch('https://api.example.com/gzip', {}, { resolve: publicDns, open });
  assertEquals(await zipped.text(), 'hello, compressed world');
  assertEquals(zipped.headers.get('content-encoding'), null);
  await s.close();
});

Deno.test('pinned egress: an answer read to the end of the connection, early ends, bad answers, aborts', async () => {
  const s = server(async (req, conn) => {
    if (req.includes('/close')) return void await write(conn, 'HTTP/1.1 200 OK\r\n\r\nall of it');
    if (req.includes('/short')) return void await write(conn, 'HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\ntoo short');
    if (req.includes('/junk')) return void await write(conn, 'SSH-2.0-OpenSSH\r\n\r\n');
    if (req.includes('/continue')) return void await write(conn, 'HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 201 Created\r\nContent-Length: 2\r\n\r\nok');
    // /slow: headers, then nothing.
    await write(conn, 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n');
    await new Promise((r) => setTimeout(r, 2_000));
  });
  const open = s.open.bind(s);
  const go = (path: string, init: RequestInit = {}) => pinnedFetch(`https://api.example.com${path}`, init, { resolve: publicDns, open });
  assertEquals(await (await go('/close')).text(), 'all of it');
  await assertRejects(async () => await (await go('/short')).text(), Error, 'closed the connection early');
  await assertRejects(() => go('/junk'), NetError, "isn't HTTP/1.1");
  const created = await go('/continue');
  assertEquals([created.status, await created.text()], [201, 'ok']);

  const ctrl = new AbortController();
  const slow = await go('/slow', { signal: ctrl.signal });
  const reading = slow.text();
  setTimeout(() => ctrl.abort(), 50);
  await assertRejects(() => reading);
  await s.close();
});

Deno.test('pinned egress through guardedFetch: redirects are refused, and a fake fetch keeps the old path', async () => {
  const s = server(async (_req, conn) => {
    await write(conn, 'HTTP/1.1 302 Found\r\nLocation: https://elsewhere.example/x\r\nContent-Length: 0\r\n\r\n');
  });
  const open = s.open.bind(s);
  await assertRejects(
    () => guardedFetch('https://api.example.com/', {}, { resolve: publicDns, egress: { open } }),
    NetError,
    'redirected to elsewhere.example',
  );
  assertEquals(s.opened, [PUBLIC]);
  // Tests that pass their own fetch never open a connection.
  const res = await guardedFetch('https://api.example.com/', {}, { resolve: publicDns, fetchImpl: () => Promise.resolve(new Response('fake')) });
  assertEquals(await res.text(), 'fake');
  assertEquals(s.opened, [PUBLIC]);
  await s.close();
});

Deno.test("a company's own GitLab: one host only, redirects followed on that host, each hop checked again", async () => {
  const s = server(async (req, conn) => {
    if (req.startsWith('GET /a ')) return void await write(conn, 'HTTP/1.1 302 Found\r\nLocation: /b\r\nContent-Length: 0\r\n\r\n');
    if (req.startsWith('GET /b ')) return void await write(conn, 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nb!');
    if (req.startsWith('GET /away ')) return void await write(conn, 'HTTP/1.1 302 Found\r\nLocation: https://elsewhere.example/\r\nContent-Length: 0\r\n\r\n');
    await write(conn, 'HTTP/1.1 307 Temporary Redirect\r\nLocation: /b\r\nContent-Length: 0\r\n\r\n');
  });
  const open = s.open.bind(s);
  const dns = (h: string, type: 'A' | 'AAAA') => Promise.resolve(type === 'A' && h === 'git.example.com' ? [PUBLIC] : []);
  const f = hostPinnedFetch('git.example.com', { resolve: dns, open });
  assertEquals(await (await f('https://git.example.com/a')).text(), 'b!');
  assertEquals(s.opened.length, 2, 'each hop is checked and pinned again');
  assertEquals((await f('https://git.example.com/a', { redirect: 'manual' })).status, 302, 'manual redirects come back as they are');
  await assertRejects(() => f('https://git.example.com/away'), NetError, 'only connects to git.example.com');
  await assertRejects(() => f('https://other.example.com/'), NetError, 'only connects to git.example.com');
  await assertRejects(() => f('https://git.example.com/post', { method: 'POST', body: 'x' }), NetError, "doesn't repeat it");
  await s.close();
});

Deno.test('resolvesPublic uses the same address rules as connectors', async () => {
  const dns = (addrs: string[]) => (_h: string, type: 'A' | 'AAAA') => Promise.resolve(type === 'A' ? addrs : []);
  assertEquals(await resolvesPublic('x', dns([PUBLIC])), true);
  for (const bad of ['10.1.2.3', '100.100.100.200', '169.254.169.254', '198.18.0.1', '0.0.0.0']) assertEquals(await resolvesPublic('x', dns([bad])), false, bad);
  assertEquals(await resolvesPublic('x', dns([])), false);
});

// A real TLS handshake with a certificate made for this test: the right name connects, any other name is refused.
async function testCert(dir: string): Promise<{ cert: string; key: string } | null> {
  try {
    const out = await new Deno.Command('openssl', {
      args: ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=mcp.example.com',
        '-addext', 'subjectAltName=DNS:mcp.example.com', '-addext', 'basicConstraints=critical,CA:FALSE', '-keyout', `${dir}/key.pem`, '-out', `${dir}/cert.pem`],
      stdout: 'null',
      stderr: 'null',
    }).output();
    if (!out.success) return null;
    return { cert: await Deno.readTextFile(`${dir}/cert.pem`), key: await Deno.readTextFile(`${dir}/key.pem`) };
  } catch {
    return null;
  }
}

Deno.test('pinned egress: TLS checks the certificate against the host name, not the address', async () => {
  const dir = await Deno.makeTempDir();
  const pair = await testCert(dir);
  if (!pair) {
    console.warn('openssl is not available: skipping the TLS check');
    return;
  }
  const listener = Deno.listenTls({ hostname: '127.0.0.1', port: 0, cert: pair.cert, key: pair.key, alpnProtocols: ['http/1.1'] });
  const port = (listener.addr as Deno.NetAddr).port;
  const serving = (async () => {
    for await (const conn of listener) {
      (async () => {
        try {
          const buf = new Uint8Array(4096);
          await conn.read(buf);
          await conn.write(new TextEncoder().encode('HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nsecure'));
        } catch { /* a refused handshake */ } finally {
          try {
            conn.close();
          } catch { /* closed */ }
        }
      })();
    }
  })().catch(() => {});
  const dns = (_h: string, type: 'A' | 'AAAA') => Promise.resolve(type === 'A' ? [PUBLIC] : []);
  const open = (_address: string, _port: number, host: string) => openTls('127.0.0.1', port, host, [pair.cert]);
  const res = await pinnedFetch('https://mcp.example.com/mcp', {}, { resolve: dns, open });
  assertEquals(await res.text(), 'secure');
  await assertRejects(() => pinnedFetch('https://other.example.com/mcp', {}, { resolve: dns, open }), NetError, "Couldn't connect to other.example.com");
  listener.close();
  await serving;
  await Deno.remove(dir, { recursive: true });
});
