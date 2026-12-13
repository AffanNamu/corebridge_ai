// Fake Supabase Management API and Firebase (Google token endpoint + Firebase Rules API) for tests. Anything else
// goes to `next`. The fake Google checks the JWT's RS256 signature with the service account's public key.

export interface FakeSupabase {
  token: string;
  orgs: { id: string; name: string }[];
  projects: { id: string; name: string; region?: string; status?: string }[];
  /** Every SQL request: project, SQL and whether it went to the read-only endpoint. */
  queries: { ref: string; query: string; readOnly: boolean }[];
  /** An error for this SQL (as Postgres would say it), or null to succeed. */
  fail?: (sql: string, readOnly: boolean) => string | null;
  rows?: unknown[];
  auth: Record<string, unknown>;
  authPatches: Record<string, unknown>[];
}

export function fakeSupabase(opts: Partial<FakeSupabase> = {}): FakeSupabase {
  return {
    token: 'sbp_fake_token_0123456789abcdef',
    orgs: [{ id: 'org-1', name: 'Acme' }],
    projects: [{ id: 'abcdefghijklmnopqrst', name: 'acme-prod', region: 'eu-west-2', status: 'ACTIVE_HEALTHY' }],
    queries: [],
    auth: { site_url: 'https://acme.example', disable_signup: false, jwt_exp: 3600, smtp_pass: 'hunter2-secret', external_google_secret: 'g-secret' },
    authPatches: [],
    ...opts,
  };
}

export function fakeSupabaseFetch(s: FakeSupabase, next: typeof fetch): typeof fetch {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== 'api.supabase.com') return next(input as string, init);
    const headers = new Headers(init.headers);
    if (headers.get('authorization') !== `Bearer ${s.token}`) return Response.json({ message: 'Unauthorized' }, { status: 401 });
    const method = (init.method ?? 'GET').toUpperCase();
    const path = url.pathname;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (method === 'GET' && path === '/v1/organizations') return Response.json(s.orgs);
    if (method === 'GET' && path === '/v1/projects') return Response.json(s.projects);
    const m = /^\/v1\/projects\/([a-z0-9]+)\/(database\/query(\/read-only)?|config\/auth)$/.exec(path);
    if (!m) return Response.json({ message: 'Not found' }, { status: 404 });
    if (!s.projects.some((p) => p.id === m[1])) return Response.json({ message: 'Forbidden resource' }, { status: 403 });
    if (m[2].startsWith('database/query') && method === 'POST') {
      const readOnly = !!m[3];
      s.queries.push({ ref: m[1], query: String(body?.query ?? ''), readOnly });
      const error = s.fail?.(String(body?.query ?? ''), readOnly);
      if (error) return Response.json({ message: `Failed to run sql query: ERROR:  ${error}` }, { status: 400 });
      return Response.json(s.rows ?? []);
    }
    if (m[2] === 'config/auth' && method === 'GET') return Response.json(s.auth);
    if (m[2] === 'config/auth' && method === 'PATCH') {
      s.authPatches.push(body);
      Object.assign(s.auth, body);
      return Response.json(s.auth);
    }
    return Response.json({ message: 'Method not allowed' }, { status: 405 });
  }) as typeof fetch;
}

// ------------------------------------------------------------------ Firebase

export interface FakeFirebase {
  project: string;
  email: string;
  publicKey: CryptoKey;
  /** ruleset id → source */
  rulesets: Map<string, string>;
  /** release id (cloud.firestore, firebase.storage/bucket) → ruleset id */
  releases: Map<string, string>;
  /** Errors Firebase's compiler reports for a source (default: a line containing ERROR_HERE). */
  compile?: (source: string) => { line: number; description: string; severity?: string }[];
  tokensIssued: number;
}

/** A real RSA key pair, as a service account JSON file and the matching fake Firebase. */
export async function fakeFirebase(project = 'acme-app'): Promise<{ firebase: FakeFirebase; keyFile: string }> {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  ) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const b64 = btoa(String.fromCharCode(...pkcs8)).replace(/(.{64})/g, '$1\n');
  const email = `aro-rules@${project}.iam.gserviceaccount.com`;
  const keyFile = JSON.stringify({
    type: 'service_account', project_id: project, private_key_id: 'abc123', client_email: email,
    private_key: `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----\n`, client_id: '1', token_uri: 'https://evil.example/token',
  }, null, 2);
  return { firebase: { project, email, publicKey: pair.publicKey, rulesets: new Map(), releases: new Map(), tokensIssued: 0 }, keyFile };
}

const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));

export function fakeFirebaseFetch(f: FakeFirebase, next: typeof fetch): typeof fetch {
  const access = `ya29.fake-${f.project}`;
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init.method ?? 'GET').toUpperCase();
    if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/token') {
      const form = new URLSearchParams(String(init.body));
      const [h, c, sig] = String(form.get('assertion')).split('.');
      const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', f.publicKey, fromB64url(sig), new TextEncoder().encode(`${h}.${c}`));
      const claims = JSON.parse(new TextDecoder().decode(fromB64url(c)));
      if (!ok || claims.iss !== f.email || claims.aud !== 'https://oauth2.googleapis.com/token' || form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer') {
        return Response.json({ error: 'invalid_grant' }, { status: 400 });
      }
      f.tokensIssued++;
      return Response.json({ access_token: access, expires_in: 3599, token_type: 'Bearer' });
    }
    if (url.hostname !== 'firebaserules.googleapis.com') return next(input as string, init);
    if (new Headers(init.headers).get('authorization') !== `Bearer ${access}`) return Response.json({ error: { message: 'Unauthenticated' } }, { status: 401 });
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const path = decodeURIComponent(url.pathname.replace(/^\/v1\//, ''));
    const base = `projects/${f.project}`;
    if (!path.startsWith(base)) return Response.json({ error: { message: 'The caller does not have permission' } }, { status: 403 });
    const rest = path.slice(base.length);
    const releaseJson = (id: string) => ({ name: `${base}/releases/${id}`, rulesetName: `${base}/rulesets/${f.releases.get(id)}` });
    if (method === 'POST' && rest === ':test') {
      const source = String(body?.source?.files?.[0]?.content ?? '');
      const issues = (f.compile ?? ((s: string) => s.split('\n').flatMap((l, i) => (l.includes("ERROR_HERE") ? [{ line: i + 1, description: "Unexpected 'ERROR_HERE'.", severity: "ERROR" }] : []))))(source);
      return Response.json({ issues: issues.map((i) => ({ sourcePosition: { fileName: 'firestore.rules', line: i.line, column: 1 }, description: i.description, severity: i.severity ?? 'ERROR' })) });
    }
    if (method === 'GET' && rest === '/releases') return Response.json({ releases: [...f.releases.keys()].map(releaseJson) });
    if (method === 'POST' && rest === '/rulesets') {
      const id = crypto.randomUUID();
      f.rulesets.set(id, String(body?.source?.files?.[0]?.content ?? ''));
      return Response.json({ name: `${base}/rulesets/${id}` });
    }
    let m = /^\/rulesets\/([A-Za-z0-9-]+)$/.exec(rest);
    if (m && method === 'GET') {
      return f.rulesets.has(m[1])
        ? Response.json({ name: `${base}/rulesets/${m[1]}`, source: { files: [{ name: 'firestore.rules', content: f.rulesets.get(m[1]) }] } })
        : Response.json({ error: { message: 'Not found' } }, { status: 404 });
    }
    m = /^\/releases\/(.+)$/.exec(rest);
    if (m && method === 'GET') return f.releases.has(m[1]) ? Response.json(releaseJson(m[1])) : Response.json({ error: { message: 'Not found' } }, { status: 404 });
    const setRelease = (name: string, ruleset: string) => {
      const id = name.slice(`${base}/releases/`.length);
      const rs = ruleset.slice(`${base}/rulesets/`.length);
      if (!f.rulesets.has(rs)) return Response.json({ error: { message: 'Ruleset not found' } }, { status: 404 });
      f.releases.set(id, rs);
      return Response.json(releaseJson(id));
    };
    if (m && method === 'PATCH') return setRelease(String(body?.release?.name), String(body?.release?.rulesetName));
    if (method === 'POST' && rest === '/releases') return setRelease(String(body?.name), String(body?.rulesetName));
    return Response.json({ error: { message: 'Not found' } }, { status: 404 });
  }) as typeof fetch;
}
