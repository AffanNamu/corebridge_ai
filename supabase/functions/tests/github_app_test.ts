// One-tap Connect GitHub (ARO's GitHub App): the user taps Connect, GitHub asks which repositories and to allow ARO,
// and they come back connected. Nothing to paste, no workflow file. Short-lived tokens are refreshed on the server,
// one request at a time.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { fakeGitHubFetch, fakeRepo } from '../_shared/fake_github.ts';
import { appJwt, appManifest, githubAppConfig, normalizePem, parseAppCredential, pkcs8Der, verifyWebhook } from '../_shared/integrations/github_app.ts';
import { openConnection } from '../_shared/integrations/connections.ts';
import { openAny } from '../_shared/secret_box.ts';
import { handleRequest as connect } from '../aro-connect/handler.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 31)));
const APP_ENV: Record<string, string> = {
  ARO_SECRETS_KEY: KEY,
  SUPABASE_URL: 'https://proj.supabase.co',
  GITHUB_APP_ID: '123456',
  GITHUB_APP_SLUG: 'aro-ai',
  GITHUB_APP_CLIENT_ID: 'Iv23liFAKE',
  GITHUB_APP_CLIENT_SECRET: 'client-secret-value-123',
  GITHUB_APP_WEBHOOK_SECRET: 'hook-secret',
};
const env = (n: string): string | undefined => APP_ENV[n];
const noApp = (n: string) => (n === 'ARO_SECRETS_KEY' ? KEY : undefined);

/** github.com's sign-in and the app's installations; everything else goes to the fake repository API. */
function fakeGitHubSignIn(opts: { installs: { id: number; account: { login: string; id: number }; repository_selection: string }[] }) {
  const s = { codes: new Set(['code-1', 'code-2', 'code-3']), refresh: 'ghr_1', issued: 1, refreshes: 0, expiresIn: 28800 };
  const repo = fakeRepo({ 'README.md': '# App\n' }, 'octo', 'app');
  const rest = fakeGitHubFetch(repo, (() => Promise.reject(new Error('no network'))) as unknown as typeof fetch);
  const f = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === 'github.com' && url.pathname === '/login/oauth/access_token') {
      const p = new URLSearchParams(String(init.body));
      if (p.get('client_secret') !== APP_ENV.GITHUB_APP_CLIENT_SECRET) return Response.json({ error: 'incorrect_client_credentials' });
      const issue = () => {
        s.issued++;
        s.refresh = `ghr_${s.issued}`;
        return Response.json({ access_token: `ghu_${s.issued}`, refresh_token: s.refresh, expires_in: s.expiresIn, refresh_token_expires_in: 15_811_200 });
      };
      if (p.get('grant_type') === 'refresh_token') {
        s.refreshes++;
        // GitHub answers 200 with an error, and a used refresh token never works again.
        return p.get('refresh_token') === s.refresh ? issue() : Response.json({ error: 'bad_refresh_token' });
      }
      return s.codes.delete(String(p.get('code'))) ? issue() : Response.json({ error: 'bad_verification_code' });
    }
    if (url.hostname === 'api.github.com' && url.pathname === '/user/installations') return Response.json({ total_count: opts.installs.length, installations: opts.installs });
    return rest(input as string, init);
  }) as typeof fetch;
  return { fetch: f, s };
}

async function call(db: TestDb, body: Record<string, unknown>, fetchImpl: typeof fetch, e = env, uid = 'u1') {
  const req = new Request('http://localhost/aro-connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const r = await connect(req, { verify: () => Promise.resolve({ uid }), db, env: e, fetchImpl });
  return { status: r.status, ...(await r.json()) };
}
const get = (db: TestDb, path: string, fetchImpl: typeof fetch, e = env) =>
  connect(new Request(`https://proj.supabase.co/functions/v1/aro-connect${path}`), { verify: () => Promise.resolve(null), db, env: e, fetchImpl });

// ------------------------------------------------------------------ the app's own keys

Deno.test('GitHub App: config, manifest, a PKCS#1 key signs the app JWT, webhook signatures', async () => {
  assertEquals(githubAppConfig(noApp), null);
  assertEquals(githubAppConfig(env)!.slug, 'aro-ai');
  const m = appManifest(env, 'ARO AI');
  assertEquals(m.callback_urls, ['https://proj.supabase.co/functions/v1/aro-connect/github/callback']);
  assertEquals(m.hook_attributes.url, 'https://proj.supabase.co/functions/v1/aro-github');
  assertEquals(m.request_oauth_on_install, true);
  assertEquals(m.default_permissions.contents, 'write');

  // GitHub hands out PKCS#1 keys ("BEGIN RSA PRIVATE KEY"); WebCrypto needs PKCS#8.
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const p8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const p1 = p8.slice(26); // RSA PKCS#8 = header + the PKCS#1 key
  const pem = `-----BEGIN RSA PRIVATE KEY-----\n${btoa(String.fromCharCode(...p1)).replace(/(.{64})/g, '$1\n')}\n-----END RSA PRIVATE KEY-----\n`;
  assertEquals(new Uint8Array(pkcs8Der(pem)), p8);
  assertEquals(normalizePem(btoa(pem)), pem, 'base64 of the PEM (one line, as the setup page shows it)');
  assertEquals(normalizePem(pem.replace(/\n/g, '\\n')), pem);
  const jwt = await appJwt({ ...githubAppConfig(env)!, privateKey: normalizePem(btoa(pem)) }, 1_700_000_000_000);
  const [h, c, sig] = jwt.split('.');
  const un = (x: string) => Uint8Array.from(atob(x.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (x.length % 4)) % 4)), (ch) => ch.charCodeAt(0));
  assert(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', pair.publicKey, un(sig), new TextEncoder().encode(`${h}.${c}`)));
  assertEquals(JSON.parse(new TextDecoder().decode(un(c))).iss, '123456');

  const body = '{"action":"created"}';
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', new TextEncoder().encode('hook-secret'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), new TextEncoder().encode(body)));
  const header = `sha256=${[...mac].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  assert(await verifyWebhook('hook-secret', body, header));
  assertFalse(await verifyWebhook('hook-secret', body + ' ', header));
  assertFalse(await verifyWebhook('hook-secret', body, null));
});

// ------------------------------------------------------------------ Connect GitHub

Deno.test('Connect GitHub: tap, allow on GitHub (choosing repositories the first time), back connected — nothing pasted', pg, async () => {
  const db = await testDb();
  const installs: { id: number; account: { login: string; id: number }; repository_selection: string }[] = [];
  const gh = fakeGitHubSignIn({ installs });

  // Without the app set up, the app keeps offering a token.
  assertEquals((await call(db, { action: 'providers' }, gh.fetch, noApp)).githubApp, false);
  assertEquals((await call(db, { action: 'github_start' }, gh.fetch, noApp)).status, 501);
  assertEquals((await call(db, { action: 'providers' }, gh.fetch)).githubApp, true);

  const start = await call(db, { action: 'github_start' }, gh.fetch);
  const url = new URL(start.url);
  assertEquals(url.origin + url.pathname, 'https://github.com/login/oauth/authorize');
  assertEquals(url.searchParams.get('client_id'), 'Iv23liFAKE');
  const state = url.searchParams.get('state')!;
  assertEquals(state.length, 64);
  const stored = await db.sql<{ state_hash: string }>('select state_hash from aro_oauth_states');
  assertFalse(stored.some((r) => r.state_hash === state), 'only a hash of the state is stored');

  // First time: allowed, but not installed anywhere yet → GitHub's "choose repositories" page, with a fresh state.
  const first = await get(db, `/github/callback?code=code-1&state=${state}`, gh.fetch);
  assertEquals(first.status, 302);
  const install = new URL(first.headers.get('location')!);
  assertEquals(install.pathname, '/apps/aro-ai/installations/new');
  const next = install.searchParams.get('state')!;
  assert(next && next !== state);
  // The first state is used up.
  assertStringIncludes(await (await get(db, `/github/callback?code=code-2&state=${state}`, gh.fetch)).text(), 'expired or was already used');

  // Installed on all repositories: GitHub comes back with a new code, and ARO is connected.
  gh.s.codes.add('code-9');
  installs.push({ id: 77, account: { login: 'octo', id: 4242 }, repository_selection: 'all' });
  const done = await get(db, `/github/callback?code=code-9&state=${next}&installation_id=77&setup_action=install`, gh.fetch);
  const text = await done.text();
  assertEquals(done.status, 200, text);
  assertEquals(done.headers.get('content-type'), 'text/plain; charset=utf-8');
  assertStringIncludes(text, 'Connected to GitHub as @octo');
  assertStringIncludes(text, 'octo (all repositories)');
  assertFalse(/gh[ur]_/.test(text), 'no token on the page');

  const list = await call(db, { action: 'list', kind: 'source' }, gh.fetch);
  assertEquals(list.connections.length, 1);
  assertEquals(list.connections[0].provider, 'github');
  assertEquals(list.connections[0].auth, 'oauth');
  assertEquals(list.connections[0].login, 'octo');
  const sealed = await db.sql<{ sealed_credential: string }>('select sealed_credential from aro_connections');
  assertFalse(/gh[ur]_/.test(sealed[0].sealed_credential), 'sealed at rest');

  // Repositories and a new repository work through the connection, as with a token.
  const repos = await call(db, { action: 'repos', id: list.connections[0].id }, gh.fetch);
  assertEquals(repos.repos[0].name, 'app');

  // Links without a state, or cancelled on GitHub, connect nothing.
  assertStringIncludes(await (await get(db, '/github/callback?installation_id=77&setup_action=install', gh.fetch)).text(), 'tap Connect GitHub');
  const s2 = new URL((await call(db, { action: 'github_start' }, gh.fetch)).url).searchParams.get('state')!;
  assertStringIncludes(await (await get(db, `/github/callback?error=access_denied&state=${s2}`, gh.fetch)).text(), 'cancelled');
});

Deno.test('Connect GitHub: an expired token is refreshed once, even when two requests need it at the same moment', pg, async () => {
  const db = await testDb();
  const installs = [{ id: 77, account: { login: 'octo', id: 4242 }, repository_selection: 'selected' }];
  const gh = fakeGitHubSignIn({ installs });
  const state = new URL((await call(db, { action: 'github_start' }, gh.fetch)).url).searchParams.get('state')!;
  assertEquals((await get(db, `/github/callback?code=code-1&state=${state}`, gh.fetch)).status, 200);
  const id = (await call(db, { action: 'list' }, gh.fetch)).connections[0].id;

  const fresh = await openConnection(db, env, 'u1', id, gh.fetch);
  assertEquals(fresh!.credential, 'ghu_2');
  assertEquals(gh.s.refreshes, 0, 'not refreshed while it is fresh');

  // Five minutes left: refreshed (GitHub rotates the refresh token), only one refresh for two requests at once.
  await expireSoon(db, id);
  const [a, b] = await Promise.all([openConnection(db, env, 'u1', id, gh.fetch), openConnection(db, env, 'u1', id, gh.fetch)]);
  assertEquals(gh.s.refreshes, 1);
  assertEquals(a!.credential, 'ghu_3');
  assertEquals(b!.credential, 'ghu_3');
  const log = await db.sql<{ action: string }>("select action from aro_audit_log where action like 'connection.%' order by id");
  assertEquals(log.map((r) => r.action), ['connection.added'], 'a refresh is not a change the user made');

  // A slow request read the old token, but reaches the refresh only after another request has refreshed and saved:
  // it uses the saved token instead of refreshing again with the used-up refresh token.
  await expireSoon(db, id);
  let open!: () => void;
  const gate = new Promise<void>((r) => open = r);
  const slowDb = new Proxy(db, {
    get: (t, k) => k === 'rpc'
      ? (name: string, args: unknown) => name === 'aro_connection_refresh_claim' ? gate.then(() => t.rpc(name, args as never)) : t.rpc(name, args as never)
      : Reflect.get(t, k),
  });
  const slow = openConnection(slowDb, env, 'u1', id, gh.fetch);
  await new Promise((r) => setTimeout(r, 50));
  assertEquals((await openConnection(db, env, 'u1', id, gh.fetch))!.credential, 'ghu_4');
  open();
  const late = await slow;
  assertEquals(late!.credential, 'ghu_4');
  assertEquals(late!.status, 'ok', 'still connected');
  assertEquals(gh.s.refreshes, 2, 'one refresh, not two');
  assertEquals((await call(db, { action: 'list' }, gh.fetch)).connections[0].status, 'ok');

  // GitHub stops accepting the refresh (the user removed the app): the connection asks to connect again.
  await expireSoon(db, id);
  gh.s.refresh = 'revoked';
  const ended = await openConnection(db, env, 'u1', id, gh.fetch);
  assertEquals(ended!.status, 'needs_reauth');
  assertEquals((await call(db, { action: 'list' }, gh.fetch)).connections[0].status, 'needs_reauth');
  // Someone else's connection can't be opened.
  assertEquals(await openConnection(db, env, 'u2', id, gh.fetch), null);
});

/** Rewrites the sealed credential so it expires in five minutes. */
async function expireSoon(db: TestDb, id: string) {
  const { seal, secretKey } = await import('../_shared/secret_box.ts');
  const row = (await db.sql<{ sealed_credential: string }>(`select sealed_credential from aro_connections where id = '${id}'`))[0];
  const c = parseAppCredential((await openAny(env, row.sealed_credential, `connection:${id}`))!.plain)!;
  const resealed = await seal((await secretKey(env))!, JSON.stringify({ ...c, expiresAt: Date.now() + 5 * 60_000 }), `connection:${id}`);
  // As a refresh would (so it isn't logged as the user's change).
  await db.sql(`update aro_connections set refreshing_until = now() where id = '${id}'`);
  await db.sql(`update aro_connections set sealed_credential = '${resealed}', refreshing_until = null, status = 'ok' where id = '${id}'`);
}
