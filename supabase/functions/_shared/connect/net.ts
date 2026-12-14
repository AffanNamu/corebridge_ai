// The network guard for connected services (docs/ARO_CONNECT.md, section 7.3). It is the only way connectors reach the
// network: https to a public host name, every address that name resolves to checked on every request, no redirects.
//
// In production the request goes through pinned egress (egress.ts): the connection is opened to exactly the address
// that was checked, so a DNS server that answers differently a moment later (DNS rebinding) can't steer it elsewhere.
// Tests pass their own fetch, which keeps the older check-then-fetch path.

import { type EgressDeps, pinnedEgressAvailable, pinnedFetch } from './egress.ts';

export type Resolver = (host: string, type: 'A' | 'AAAA') => Promise<string[]>;

export interface NetDeps {
  fetchImpl?: typeof fetch;
  /** Looks up a host's addresses. Defaults to Deno.resolveDns; tests pass their own. */
  resolve?: Resolver;
  /** Pinned egress with these settings, even when `fetchImpl` is given (tests of the pinned path). */
  egress?: EgressDeps;
}

export class NetError extends Error {}

const ALLOWED_PORTS = new Set(['', '443', '8443']);
const NAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const PRIVATE_SUFFIX = /\.(local|localhost|internal|intranet|lan|home|corp|private|arpa|test|invalid|localdomain|home\.arpa)$/;

/** Why a URL can't be used by a connector, or null. Checks the text only; addresses are checked by `guardedFetch`. */
export function urlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "That isn't a valid web address.";
  }
  if (url.protocol !== 'https:') return 'The address must start with https://';
  if (url.username || url.password) return "Don't put a user name or password in the address.";
  if (!ALLOWED_PORTS.has(url.port)) return 'Only the standard https ports (443 and 8443) can be used.';
  const host = url.hostname.toLowerCase();
  if (host.startsWith('[') || /^[0-9.]+$/.test(host) || host.includes(':')) return 'Use a host name, not an IP address.';
  if (!NAME.test(host) || host === 'localhost' || PRIVATE_SUFFIX.test(host)) {
    return "That address isn't reachable from ARO's servers. Use a public address, or connect it through your computer.";
  }
  return null;
}

function v4Parts(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return nums.every((n) => n >= 0 && n <= 255) ? nums : null;
}

// [first octets as a number, prefix length]
const PRIVATE_V4: [number, number][] = [
  [0x00000000, 8], // this network
  [0x0a000000, 8], // private
  [0x64400000, 10], // carrier-grade NAT
  [0x7f000000, 8], // loopback
  [0xa9fe0000, 16], // link-local, cloud metadata
  [0xac100000, 12], // private
  [0xc0000000, 24], // protocol assignments
  [0xc0000200, 24], // documentation
  [0xc0a80000, 16], // private
  [0xc6120000, 15], // benchmarking
  [0xc6336400, 24], // documentation
  [0xcb007100, 24], // documentation
  [0xe0000000, 4], // multicast
  [0xf0000000, 4], // reserved, broadcast
];

function v4Private(ip: string): boolean {
  const p = v4Parts(ip);
  if (!p) return true;
  const n = ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
  return PRIVATE_V4.some(([base, bits]) => (n >>> (32 - bits)) === (base >>> (32 - bits)));
}

/** The eight 16-bit groups of an IPv6 address, or null when it isn't one. */
function v6Groups(ip: string): number[] | null {
  let text = ip.toLowerCase().split('%')[0];
  const tail = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const p = v4Parts(tail[1]);
    if (!p) return null;
    text = `${text.slice(0, -tail[1].length)}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...rest].map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return groups.length === 8 && groups.every((g) => !Number.isNaN(g)) ? groups : null;
}

function v6Private(ip: string): boolean {
  const g = v6Groups(ip);
  if (!g) return true;
  const embeddedV4 = () => `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
  if (g.slice(0, 6).every((x) => x === 0)) return true; // ::, ::1 and the old IPv4-compatible form
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return v4Private(embeddedV4()); // IPv4-mapped
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4Private(embeddedV4()); // NAT64
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true; // local NAT64
  if ((g[0] & 0xfe00) === 0xfc00) return true; // unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // old site-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return true; // discard
  if (g[0] === 0x2002) return v4Private(`${g[1] >> 8}.${g[1] & 255}.${g[2] >> 8}.${g[2] & 255}`); // 6to4
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo
  return false;
}

/** True for any address ARO's servers must not connect to on a user's behalf. */
export function isPrivateAddress(ip: string): boolean {
  return ip.includes(':') ? v6Private(ip) : v4Private(ip);
}

const defaultResolve: Resolver = (host, type) => Deno.resolveDns(host, type);

/** Resolves a host and refuses it unless every address is public. Returns the addresses it checked. */
export async function checkHost(host: string, resolve: Resolver = defaultResolve): Promise<string[]> {
  const lookup = async (type: 'A' | 'AAAA') => {
    try {
      return await resolve(host, type);
    } catch (err) {
      // No records of this type is normal; anything else means we can't check, so the call doesn't go out.
      if (err instanceof Deno.errors.NotFound) return [];
      const name = (err as Error)?.name ?? '';
      if (/NotFound|NXDOMAIN|NoData/i.test(name) || /no (data|records)|not found|NXDOMAIN/i.test(String((err as Error)?.message))) return [];
      throw new NetError(`Couldn't look up ${host}.`);
    }
  };
  const addrs = [...await lookup('A'), ...await lookup('AAAA')];
  if (!addrs.length) throw new NetError(`${host} doesn't exist or has no address.`);
  if (addrs.some(isPrivateAddress)) {
    throw new NetError(`${host} points to a private network address, which ARO's servers don't connect to. Connect it through your computer instead.`);
  }
  return addrs;
}

/** Whether this call goes out through pinned egress: always in production, never with a test's own fetch. */
function pinned(deps: NetDeps): EgressDeps | null {
  if (deps.egress) return { resolve: deps.resolve, ...deps.egress };
  if (deps.fetchImpl && deps.fetchImpl !== globalThis.fetch) return null;
  return pinnedEgressAvailable() ? { resolve: deps.resolve } : null;
}

/** fetch() for connectors: checked URL, checked addresses on every call, redirects refused. */
export async function guardedFetch(raw: string, init: RequestInit, deps: NetDeps = {}): Promise<Response> {
  const problem = urlProblem(raw);
  if (problem) throw new NetError(problem);
  const url = new URL(raw);
  const egress = pinned(deps);
  let res: Response;
  if (egress) {
    res = await pinnedFetch(url, init, egress);
  } else {
    await checkHost(url.hostname.toLowerCase(), deps.resolve);
    res = await (deps.fetchImpl ?? fetch)(url.toString(), { ...init, redirect: 'manual' });
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {});
    const to = res.headers.get('location') ?? '';
    let where = '';
    try {
      where = to ? new URL(to, url).host : '';
    } catch { /* ignore */ }
    throw new NetError(`The service redirected${where ? ` to ${where}` : ''}. Use its final address.`);
  }
  return res;
}
