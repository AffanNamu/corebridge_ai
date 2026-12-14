// Pinned egress (docs/ARO_CONNECT.md, section 7.3, phase G). fetch() resolves a host name again after ARO has checked
// it, so a DNS server that answers with a public address for the check and a private one for the connection (DNS
// rebinding) could steer a connector into ARO's own network. Here ARO resolves the name once, refuses private
// addresses, and opens the TCP connection to exactly the address it checked. TLS still verifies the certificate
// against the host name, so the connection can only be to that host.
//
// It speaks plain HTTP/1.1 (one request per connection, Connection: close), streams the answer (MCP's event streams
// keep working), undoes gzip and deflate, and follows no redirects (the caller refuses them).

import { checkHost, NetError, type Resolver } from './net.ts';

/** A connection that can be read, written and closed (a TLS connection in production, plain TCP in tests). */
export interface EgressConn {
  read(p: Uint8Array): Promise<number | null>;
  write(p: Uint8Array): Promise<number>;
  close(): void;
}

export interface EgressDeps {
  resolve?: Resolver;
  /** Opens a connection to `address` (an IP) for `host`. Tests pass their own. */
  open?: (address: string, port: number, host: string) => Promise<EgressConn>;
  connectTimeoutMs?: number;
}

const MAX_HEAD = 64 * 1024;
const MAX_HEADERS = 200;
const NULL_BODY = new Set([101, 103, 204, 205, 304]);

/** True where this runtime can open TCP and upgrade it to TLS (Supabase Edge Functions and Deno can). */
export function pinnedEgressAvailable(): boolean {
  try {
    const d = (globalThis as { Deno?: typeof Deno }).Deno;
    if (!d || typeof d.connect !== 'function' || typeof d.startTls !== 'function') return false;
    return (d.env.get('ARO_EGRESS_PINNED') ?? '').toLowerCase() !== 'off';
  } catch {
    return typeof Deno?.connect === 'function' && typeof Deno?.startTls === 'function';
  }
}

/** TCP to the checked address, then TLS for the host name (the certificate must be for `host`). */
export async function openTls(address: string, port: number, host: string, caCerts?: string[]): Promise<EgressConn> {
  const tcp = await Deno.connect({ hostname: address, port });
  try {
    const tls = await Deno.startTls(tcp, { hostname: host, alpnProtocols: ['http/1.1'], ...(caCerts ? { caCerts } : {}) });
    // Finish the handshake here, so a certificate that isn't for `host` fails as a connection error.
    await tls.handshake();
    return tls;
  } catch (err) {
    try {
      tcp.close();
    } catch { /* already closed */ }
    throw err;
  }
}

function withTimeout<T extends EgressConn>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // A connection that arrives after the deadline is closed, not leaked.
      p.then((c) => c.close(), () => {});
      reject(new NetError(`${what} didn't answer in time.`));
    }, ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** Addresses in the order to try: IPv4 first (more often reachable from cloud runtimes), then IPv6. */
function order(addrs: string[]): string[] {
  return [...addrs.filter((a) => !a.includes(':')), ...addrs.filter((a) => a.includes(':'))];
}

class Reader {
  private buf = new Uint8Array(0);
  private eof = false;
  constructor(private conn: EgressConn) {}

  private async fill(): Promise<boolean> {
    if (this.eof) return false;
    const chunk = new Uint8Array(16 * 1024);
    const n = await this.conn.read(chunk);
    if (n === null || n === 0) {
      this.eof = n === null;
      return n !== null;
    }
    const next = new Uint8Array(this.buf.length + n);
    next.set(this.buf);
    next.set(chunk.subarray(0, n), this.buf.length);
    this.buf = next;
    return true;
  }

  private take(n: number): Uint8Array {
    const out = this.buf.slice(0, n);
    this.buf = this.buf.slice(n);
    return out;
  }

  /** One line without its CRLF, or null at the end. */
  async line(max: number): Promise<string | null> {
    for (;;) {
      const i = this.buf.indexOf(10);
      if (i >= 0) {
        const raw = this.take(i + 1);
        const end = raw.length >= 2 && raw[raw.length - 2] === 13 ? raw.length - 2 : raw.length - 1;
        return new TextDecoder().decode(raw.subarray(0, end));
      }
      if (this.buf.length > max) throw new NetError('The service sent a header line that is too long.');
      if (!(await this.fill())) return this.buf.length ? new TextDecoder().decode(this.take(this.buf.length)) : null;
    }
  }

  /** Up to `max` bytes, or null at the end. */
  async some(max: number): Promise<Uint8Array | null> {
    if (!this.buf.length && !(await this.fill())) return null;
    return this.take(Math.min(max, this.buf.length));
  }

  /** Exactly `n` bytes; throws when the connection ends first. */
  async exactly(n: number): Promise<Uint8Array> {
    while (this.buf.length < n) {
      if (!(await this.fill())) throw new NetError('The service closed the connection early.');
    }
    return this.take(n);
  }
}

interface Head {
  status: number;
  statusText: string;
  headers: Headers;
}

async function readHead(r: Reader): Promise<Head> {
  let size = 0;
  const first = await r.line(MAX_HEAD);
  if (first === null) throw new NetError('The service closed the connection without answering.');
  const m = /^HTTP\/1\.[01] (\d{3})(?: (.*))?$/.exec(first);
  if (!m) throw new NetError("The service's answer isn't HTTP/1.1.");
  const headers = new Headers();
  let count = 0;
  for (;;) {
    const line = await r.line(MAX_HEAD);
    if (line === null) throw new NetError('The service closed the connection in the middle of its answer.');
    if (line === '') break;
    size += line.length;
    if (++count > MAX_HEADERS || size > MAX_HEAD) throw new NetError('The service sent too many headers.');
    if (/^[ \t]/.test(line)) throw new NetError('The service sent a folded header, which ARO refuses.');
    const colon = line.indexOf(':');
    if (colon <= 0) throw new NetError('The service sent a header ARO cannot read.');
    try {
      headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    } catch {
      throw new NetError('The service sent a header ARO cannot read.');
    }
  }
  return { status: Number(m[1]), statusText: m[2] ?? '', headers };
}

function bodyStream(r: Reader, head: Head, close: () => void): ReadableStream<Uint8Array> {
  const te = (head.headers.get('transfer-encoding') ?? '').toLowerCase();
  const lengthHeader = head.headers.get('content-length');
  const chunked = te.split(',').map((s) => s.trim()).includes('chunked');
  if (te && !chunked) throw new NetError(`The service used a transfer encoding ARO doesn't read (${te}).`);
  let left = !chunked && lengthHeader !== null ? Number(lengthHeader) : -1;
  if (!chunked && lengthHeader !== null && (!/^\d{1,15}$/.test(lengthHeader.trim()) || !Number.isFinite(left))) {
    throw new NetError('The service sent a bad Content-Length.');
  }
  let chunkLeft = 0;
  let done = false;
  const finish = (c: ReadableStreamDefaultController<Uint8Array>) => {
    done = true;
    close();
    c.close();
  };
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        if (done) return;
        if (chunked) {
          if (chunkLeft === 0) {
            const sizeLine = await r.line(4096);
            if (sizeLine === null) throw new NetError('The service closed the connection in the middle of its answer.');
            const size = parseInt(sizeLine.split(';')[0].trim(), 16);
            if (!Number.isFinite(size) || size < 0) throw new NetError('The service sent a bad chunk.');
            if (size === 0) {
              // Trailers, then the end.
              for (let i = 0; i < MAX_HEADERS; i++) {
                const t = await r.line(MAX_HEAD);
                if (t === null || t === '') break;
              }
              return finish(c);
            }
            chunkLeft = size;
          }
          const part = await r.some(Math.min(chunkLeft, 64 * 1024));
          if (!part) throw new NetError('The service closed the connection in the middle of its answer.');
          chunkLeft -= part.length;
          if (chunkLeft === 0) await r.exactly(2); // the CRLF after the chunk
          c.enqueue(part);
          return;
        }
        if (left === 0) return finish(c);
        const part = await r.some(left > 0 ? Math.min(left, 64 * 1024) : 64 * 1024);
        if (!part) {
          if (left > 0) throw new NetError('The service closed the connection early.');
          return finish(c);
        }
        if (left > 0) left -= part.length;
        c.enqueue(part);
        if (left === 0) finish(c);
      } catch (err) {
        done = true;
        close();
        c.error(err);
      }
    },
    cancel() {
      done = true;
      close();
    },
  });
}

/** The request as bytes: request line, headers (Host, Content-Length, Connection: close) and body. */
async function requestBytes(url: URL, init: RequestInit): Promise<{ bytes: Uint8Array; method: string }> {
  const req = new Request(url, { ...init, redirect: 'manual' });
  const method = req.method.toUpperCase();
  const body = init.body === undefined || init.body === null ? null : new Uint8Array(await req.arrayBuffer());
  const headers = new Headers(req.headers);
  for (const h of ['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'upgrade', 'te', 'proxy-connection']) headers.delete(h);
  headers.set('host', url.host);
  headers.set('connection', 'close');
  headers.set('accept-encoding', 'gzip, deflate');
  if (!headers.has('user-agent')) headers.set('user-agent', 'ARO-Connect/1.0');
  if (body || ['POST', 'PUT', 'PATCH'].includes(method)) headers.set('content-length', String(body?.length ?? 0));
  let text = `${method} ${url.pathname || '/'}${url.search} HTTP/1.1\r\n`;
  headers.forEach((v, k) => {
    text += `${k}: ${v}\r\n`;
  });
  text += '\r\n';
  const head = new TextEncoder().encode(text);
  if (!body?.length) return { bytes: head, method };
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  return { bytes: all, method };
}

async function writeAll(conn: EgressConn, bytes: Uint8Array) {
  let off = 0;
  while (off < bytes.length) off += await conn.write(bytes.subarray(off));
}

/**
 * fetch() pinned to a checked address: https only (the caller has already checked the URL's text), one connection per
 * request, no redirects followed. `init.signal` aborts the connection at any point, including while the body streams.
 */
export async function pinnedFetch(raw: string | URL, init: RequestInit = {}, deps: EgressDeps = {}): Promise<Response> {
  const url = new URL(raw);
  if (url.protocol !== 'https:') throw new NetError('The address must start with https://');
  const signal = init.signal ?? undefined;
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  const host = url.hostname.toLowerCase();
  const port = url.port ? Number(url.port) : 443;
  const addrs = order(await checkHost(host, deps.resolve));
  const open = deps.open ?? openTls;
  const timeout = deps.connectTimeoutMs ?? 10_000;

  let conn: EgressConn | null = null;
  let lastErr: unknown = null;
  for (const address of addrs.slice(0, 4)) {
    if (signal?.aborted) break;
    try {
      conn = await withTimeout(open(address, port, host), timeout, host);
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!conn) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    const why = lastErr instanceof Error && /certificate|tls|handshake/i.test(lastErr.message) ? " (its security certificate didn't check out)" : '';
    throw new NetError(`Couldn't connect to ${host}${why}.`);
  }

  const live = conn;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    try {
      live.close();
    } catch { /* already closed */ }
  };
  const onAbort = () => close();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const { bytes, method } = await requestBytes(url, init);
    await writeAll(live, bytes);
    const reader = new Reader(live);
    let head = await readHead(reader);
    // Informational answers (100 Continue, 103 Early Hints) come before the real one.
    for (let i = 0; head.status >= 100 && head.status < 200 && head.status !== 101 && i < 5; i++) head = await readHead(reader);
    if (head.status < 200 || head.status > 599) throw new NetError(`The service answered with status ${head.status}, which ARO doesn't accept.`);

    const done = () => {
      signal?.removeEventListener('abort', onAbort);
      close();
    };
    if (method === 'HEAD' || NULL_BODY.has(head.status)) {
      done();
      return new Response(null, { status: head.status, statusText: head.statusText, headers: head.headers });
    }
    let body: ReadableStream<Uint8Array> = bodyStream(reader, head, done);
    const enc = (head.headers.get('content-encoding') ?? '').trim().toLowerCase();
    if (enc === 'gzip' || enc === 'x-gzip' || enc === 'deflate') {
      body = body.pipeThrough(new DecompressionStream(enc === 'deflate' ? 'deflate' : 'gzip') as unknown as TransformStream<Uint8Array, Uint8Array>);
      head.headers.delete('content-encoding');
      head.headers.delete('content-length');
    } else if (enc && enc !== 'identity') {
      done();
      throw new NetError(`The service used a compression ARO doesn't read (${enc}).`);
    }
    return new Response(body, { status: head.status, statusText: head.statusText, headers: head.headers });
  } catch (err) {
    signal?.removeEventListener('abort', onAbort);
    close();
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    throw err;
  }
}

/**
 * A fetch() for one host only (a company's own GitLab): every request is pinned to a checked address, other hosts are
 * refused, and redirects are followed only while they stay on that host (at most 3), each one checked again.
 */
export function hostPinnedFetch(host: string, deps: EgressDeps = {}): typeof fetch {
  const want = host.toLowerCase();
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    if (input instanceof Request) throw new NetError('ARO sends requests to this host by address only.');
    let url = new URL(input);
    let req = init;
    const follow = (init.redirect ?? 'follow') === 'follow';
    for (let hop = 0;; hop++) {
      if (url.protocol !== 'https:' || url.host.toLowerCase() !== want) throw new NetError(`ARO only connects to ${host} for this connection.`);
      const res = await pinnedFetch(url, req, deps);
      const to = res.headers.get('location');
      if (!follow || res.status < 300 || res.status >= 400 || !to) return res;
      await res.body?.cancel().catch(() => {});
      if (hop >= 3) throw new NetError(`${host} redirected too many times.`);
      const method = (req.method ?? 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') throw new NetError(`${host} redirected a change; ARO doesn't repeat it elsewhere.`);
      url = new URL(to, url);
      req = { ...req, body: undefined };
    }
  }) as typeof fetch;
}
