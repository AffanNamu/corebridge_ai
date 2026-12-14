// AWS Signature Version 4 (https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html),
// for the AWS official connector. Only what ARO's calls need: one request at a time, header signing, an optional
// session token, and the payload hash header S3 wants.

export interface AwsKeys {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

const enc = new TextEncoder();

async function sha256Hex(data: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(data))));
}

async function hmac(key: Uint8Array<ArrayBuffer> | string, data: string): Promise<Uint8Array<ArrayBuffer>> {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? enc.encode(key) : key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** RFC 3986 encoding, as SigV4 wants it. */
const uriEncode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** "20150830T123600Z" */
export const amzDate = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** Which service and region a host belongs to: ec2.eu-west-1.amazonaws.com → ec2, eu-west-1. Global hosts are us-east-1. */
export function serviceOf(host: string): { service: string; region: string } | null {
  const m = /^([a-z0-9-]+)(?:\.([a-z]{2}(?:-[a-z]+)+-\d))?\.amazonaws\.com$/.exec(host);
  if (!m) return null;
  return { service: m[1], region: m[2] ?? 'us-east-1' };
}

/**
 * The headers to send: the given ones plus x-amz-date, the session token, and Authorization. `s3` adds
 * x-amz-content-sha256 (S3 wants it signed).
 */
export async function signV4(
  req: { method: string; url: string; headers: Record<string, string>; body?: string },
  keys: AwsKeys, scope: { service: string; region: string }, now: Date, opts: { payloadHeader?: boolean } = {},
): Promise<Record<string, string>> {
  const url = new URL(req.url);
  const date = amzDate(now);
  const day = date.slice(0, 8);
  const payloadHash = await sha256Hex(req.body ?? '');
  const headers: Record<string, string> = { ...req.headers, host: url.host, 'x-amz-date': date };
  if (keys.sessionToken) headers['x-amz-security-token'] = keys.sessionToken;
  if (opts.payloadHeader) headers['x-amz-content-sha256'] = payloadHash;
  // Only these are signed: the rest (User-Agent, Accept) may be changed on the way without breaking the signature.
  const signedNames = Object.keys(headers).map((k) => k.toLowerCase())
    .filter((k) => k === 'host' || k === 'content-type' || k.startsWith('x-amz-')).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, ' ')]));
  const canonicalHeaders = signedNames.map((k) => `${k}:${lower[k]}\n`).join('');
  const signedHeaders = signedNames.join(';');
  const path = url.pathname.split('/').map((seg) => uriEncode(decodeURIComponent(seg))).join('/') || '/';
  const query = [...url.searchParams.entries()].map(([k, v]) => [uriEncode(k), uriEncode(v)]).sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`).join('&');
  const canonical = [req.method.toUpperCase(), path, query, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const credScope = `${day}/${scope.region}/${scope.service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', date, credScope, await sha256Hex(canonical)].join('\n');
  let key = await hmac(`AWS4${keys.secretAccessKey}`, day);
  key = await hmac(key, scope.region);
  key = await hmac(key, scope.service);
  key = await hmac(key, 'aws4_request');
  const signature = hex(await hmac(key, toSign));
  const { host: _host, ...rest } = headers;
  return { ...rest, Authorization: `AWS4-HMAC-SHA256 Credential=${keys.accessKeyId}/${credScope}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
}
