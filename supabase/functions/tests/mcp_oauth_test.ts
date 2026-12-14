// ARO Connect phase B (docs/ARO_CONNECT.md): signing in to tool servers with OAuth. A fake tool server and sign-in
// server check every step: discovery, PKCE (S256), the resource indicator, ARO's client (metadata document or
// registration), the iss check, refresh with rotation, the end of a sign-in, and revocation.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as connect } from '../aro-connect/handler.ts';
import { openMcpServers } from '../_shared/connect/mcp_store.ts';
import { parseChallenge, resourceCovers, scopeList } from '../_shared/connect/oauth.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 11)));
const env = (n: string) => ({ ARO_SECRETS_KEY: KEY, SUPABASE_URL: 'https://proj.supabase.co' } as Record<string, string>)[n];
const FUNCTIONS = 'https://proj.supabase.co/functions/v1';
const resolveDns = (_host: string, type: 'A' | 'AAAA') => Promise.resolve(type === 'AAAA' ? [] : ['93.184.216.34']);

interface Opts {
  host?: string;
  cimd?: boolean;
  dcr?: boolean;
  s256?: boolean;
  issParam?: boolean;
  /** Seconds an access token lives. */
  life?: number;
  /** The resource the server's metadata names. */
  resource?: string;
  /** The issuer the sign-in server's metadata names. */
  issuer?: string;
  /** Leave resource_metadata out of the challenge (found at the well-known address instead). */
  bareChallenge?: boolean;
  /** Answer without a sign-in. */
  open?: boolean;
}

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A tool server (MCP, wants a sign-in) and its sign-in server. */
function world(o: Opts = {}) {
  const host = o.host ?? 'mcp.acme.example';
  const mcpUrl = `https://${host}/mcp`;
  const issuer = 'https://auth.acme.example';
  const codes = new Map<string, { clientId: string; redirect: string; challenge: string; resource: string; scope: string | null }>();
  const access = new Set<string>();
  const refresh = new Set<string>();
  const log = {
    registered: [] as any[], tokens: [] as { grant: string; resource: string | null; auth: string | null; clientId: string | null }[],
    revoked: [] as string[], mcpAuth: [] as (string | null)[],
  };
  let n = 0;
  let denyRefresh = false;
  const issue = () => {
    n++;
    access.add(`at-${n}`);
    refresh.add(`rt-${n}`);
    return { access_token: `at-${n}`, refresh_token: `rt-${n}`, token_type: 'Bearer', expires_in: o.life ?? 3600, scope: 'read write' };
  };
  const handler = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    if (url.host === host && url.pathname === '/mcp') {
      const auth = req.headers.get('authorization');
      log.mcpAuth.push(auth);
      if (!o.open && !(auth && access.has(auth.replace(/^Bearer /, '')))) {
        const challenge = o.bareChallenge ? 'Bearer realm="acme"' : `Bearer resource_metadata="https://${host}/.well-known/oauth-protected-resource/mcp", scope="read write"`;
        return new Response('sign in', { status: 401, headers: { 'www-authenticate': challenge } });
      }
      const msg = await req.json();
      if (!('id' in msg)) return new Response(null, { status: 202 });
      const result = msg.method === 'initialize'
        ? { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'acme' } }
        : msg.method === 'tools/list'
        ? { tools: [{ name: 'list_tasks', description: 'List tasks.', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }, { name: 'create_task', description: 'Create a task.', inputSchema: { type: 'object' } }] }
        : { content: [{ type: 'text', text: 'ok' }] };
      return Response.json({ jsonrpc: '2.0', id: msg.id, result });
    }
    if (url.host === host && url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
      if (o.bareChallenge && url.pathname !== '/.well-known/oauth-protected-resource/mcp') return new Response('no', { status: 404 });
      return Response.json({ resource: o.resource ?? mcpUrl, authorization_servers: [issuer], scopes_supported: ['read', 'write'] });
    }
    if (url.host === 'auth.acme.example') {
      if (url.pathname === '/.well-known/oauth-authorization-server') {
        return Response.json({
          issuer: o.issuer ?? issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
          revocation_endpoint: `${issuer}/revoke`, ...(o.dcr !== false ? { registration_endpoint: `${issuer}/register` } : {}),
          code_challenge_methods_supported: o.s256 === false ? ['plain'] : ['S256'], client_id_metadata_document_supported: o.cimd !== false,
          authorization_response_iss_parameter_supported: o.issParam !== false, token_endpoint_auth_methods_supported: ['client_secret_basic', 'none'],
        });
      }
      if (url.pathname === '/register') {
        const body = await req.json();
        log.registered.push(body);
        return Response.json({ client_id: `dcr-${log.registered.length}`, client_secret: 's3cret-value', token_endpoint_auth_method: 'client_secret_basic', redirect_uris: body.redirect_uris }, { status: 201 });
      }
      if (url.pathname === '/token') {
        const form = new URLSearchParams(await req.text());
        const basic = req.headers.get('authorization');
        log.tokens.push({ grant: form.get('grant_type')!, resource: form.get('resource'), auth: basic, clientId: form.get('client_id') });
        if (form.get('grant_type') === 'authorization_code') {
          const c = codes.get(form.get('code') ?? '');
          codes.delete(form.get('code') ?? '');
          if (!c) return Response.json({ error: 'invalid_grant' }, { status: 400 });
          const s256 = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(form.get('code_verifier') ?? ''))));
          if (s256 !== c.challenge || form.get('redirect_uri') !== c.redirect || form.get('resource') !== c.resource) {
            return Response.json({ error: 'invalid_grant', error_description: 'mismatch' }, { status: 400 });
          }
          const clientId = basic ? atob(basic.replace(/^Basic /, '')).split(':')[0] : form.get('client_id');
          if (clientId !== c.clientId) return Response.json({ error: 'invalid_client' }, { status: 401 });
          return Response.json(issue());
        }
        if (form.get('grant_type') === 'refresh_token') {
          const r = form.get('refresh_token') ?? '';
          if (denyRefresh || !refresh.has(r)) return Response.json({ error: 'invalid_grant' }, { status: 400 });
          refresh.delete(r); // rotation: the old one stops working
          return Response.json(issue());
        }
      }
      if (url.pathname === '/revoke') {
        const form = new URLSearchParams(await req.text());
        log.revoked.push(form.get('token') ?? '');
        refresh.delete(form.get('token') ?? '');
        return new Response(null, { status: 200 });
      }
    }
    return new Response('not found', { status: 404 });
  };
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => handler(new Request(input, init))) as typeof fetch;
  /** The user's browser: signs in and allows ARO, then follows the redirect back to ARO. */
  const browser = (authorizeUrl: string, over: Record<string, string | null> = {}) => {
    const u = new URL(authorizeUrl);
    assertEquals(u.origin + u.pathname, `${issuer}/authorize`);
    assertEquals(u.searchParams.get('response_type'), 'code');
    assertEquals(u.searchParams.get('code_challenge_method'), 'S256');
    const code = `code-${codes.size + 1}-${crypto.randomUUID()}`;
    codes.set(code, {
      clientId: u.searchParams.get('client_id')!, redirect: u.searchParams.get('redirect_uri')!, challenge: u.searchParams.get('code_challenge')!,
      resource: u.searchParams.get('resource')!, scope: u.searchParams.get('scope'),
    });
    const back = new URL(u.searchParams.get('redirect_uri')!);
    const params: Record<string, string | null> = { code, state: u.searchParams.get('state'), iss: issuer, ...over };
    for (const [k, v] of Object.entries(params)) if (v !== null) back.searchParams.set(k, v);
    return back.toString();
  };
  return {
    mcpUrl, issuer, log, access, fetchImpl, browser, codes,
    revokeAll: () => access.clear(),
    endRefresh: () => (denyRefresh = true),
  };
}

function call(db: TestDb, w: ReturnType<typeof world>, body: Record<string, unknown>, uid = 'u1') {
  const req = new Request(`${FUNCTIONS}/aro-connect`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return connect(req, { verify: () => Promise.resolve({ uid }), db, env, fetchImpl: w.fetchImpl, resolveDns }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

async function open(db: TestDb, w: ReturnType<typeof world>, url: string) {
  const res = await connect(new Request(url), { verify: () => Promise.resolve(null), db, env, fetchImpl: w.fetchImpl, resolveDns });
  return { status: res.status, text: await res.text(), type: res.headers.get('content-type') ?? '' };
}

Deno.test('challenge, scopes and resource matching', () => {
  assertEquals(parseChallenge('Bearer realm="OAuth", resource_metadata="https://x.example/.well-known/oauth-protected-resource/mcp", scope="read write"'), {
    resourceMetadata: 'https://x.example/.well-known/oauth-protected-resource/mcp', scope: 'read write',
  });
  assertEquals(parseChallenge('Bearer error="insufficient_scope", scope="admin"')?.error, 'insufficient_scope');
  assertEquals(parseChallenge('Basic realm="x"'), null);
  assertEquals(scopeList('read  write read "bad'), ['read', 'write']);
  assert(resourceCovers('https://a.example/mcp', 'https://a.example/mcp'));
  assert(resourceCovers('https://a.example', 'https://a.example/v1/mcp'));
  assert(resourceCovers('https://a.example/', 'https://a.example/'));
  assertFalse(resourceCovers('https://a.example/mcp', 'https://a.example/mcpx'));
  assertFalse(resourceCovers('https://evil.example/mcp', 'https://a.example/mcp'));
});

Deno.test('Sign in (metadata document): PKCE, resource, iss; sealed tokens; tools wait for review; link works once', pg, async () => {
  const db = await testDb();
  try {
    const w = world();
    // Checking the server without a key tells the app to offer "Sign in".
    const probe = await call(db, w, { action: 'mcp_probe', server: { name: 'Acme', url: w.mcpUrl } });
    assertEquals([probe.status, probe.code], [401, 'sign_in']);

    const start = await call(db, w, { action: 'mcp_sign_in', server: { name: 'Acme', url: w.mcpUrl } });
    assertEquals(start.status, 200, start.error);
    assertEquals(start.signInHost, 'auth.acme.example');
    const u = new URL(start.url);
    assertEquals(u.searchParams.get('client_id'), `${FUNCTIONS}/aro-connect/oauth/client`);
    assertEquals(u.searchParams.get('redirect_uri'), `${FUNCTIONS}/aro-connect/mcp/callback`);
    assertEquals(u.searchParams.get('resource'), w.mcpUrl);
    assertEquals(u.searchParams.get('scope'), 'read write');
    assertEquals(w.log.registered.length, 0, 'the metadata document is used; nothing registered');

    // ARO's client document is served where its client_id says.
    const doc = await open(db, w, `${FUNCTIONS}/aro-connect/oauth/client`);
    assertEquals(JSON.parse(doc.text).client_id, `${FUNCTIONS}/aro-connect/oauth/client`);
    assertEquals(JSON.parse(doc.text).redirect_uris, [`${FUNCTIONS}/aro-connect/mcp/callback`]);

    const back = w.browser(start.url);
    const page = await open(db, w, back);
    assertEquals(page.status, 200, page.text);
    assertStringIncludes(page.text, 'Signed in to Acme. ARO found 2 tools.');
    assertEquals(w.log.tokens[0].resource, w.mcpUrl);
    assertEquals(w.log.tokens[0].clientId, `${FUNCTIONS}/aro-connect/oauth/client`);

    // The same link again does nothing.
    const again = await open(db, w, back);
    assertEquals(again.status, 400);
    assertStringIncludes(again.text, 'expired or was already used');

    const [row] = await db.sql<{ auth: string; status: string; sealed_credential: string }>(`select auth, status, sealed_credential from aro_connections where provider = 'mcp'`);
    assertEquals([row.auth, row.status], ['oauth', 'ok']);
    assertFalse(row.sealed_credential.includes('at-1') || row.sealed_credential.includes('rt-1'), 'tokens are sealed');

    const list = await call(db, w, { action: 'list', kind: 'mcp' });
    const id = list.connections[0].id;
    assertEquals(list.connections[0].auth, 'oauth');
    const tools = await call(db, w, { action: 'mcp_tools', id });
    assertEquals(tools.ops.map((o: any) => [o.op, o.state, o.usable]), [['create_task', 'new', false], ['list_tasks', 'new', false]]);
    assertEquals(w.log.mcpAuth.at(-1), 'Bearer at-1');

    const review = await call(db, w, {
      action: 'mcp_review', id, ops: tools.ops.map((o: any) => ({ op: o.op, def_hash: o.def_hash, enabled: true, cls: o.op === 'list_tasks' ? 'read' : 'write' })),
    });
    assert(review.ops.every((o: any) => o.usable));
    const servers = await openMcpServers(db, env, 'u1', { fetchImpl: w.fetchImpl, resolve: resolveDns });
    assertEquals(servers[0].headers, { Authorization: 'Bearer at-1' });
    assert(servers[0].oauth);
  } finally {
    await db.pg.close();
  }
});

Deno.test('Signed-in servers: refreshed before expiry (rotated, resource sent); an ended sign-in asks to sign in again, keeping approvals', pg, async () => {
  const db = await testDb();
  try {
    const w = world({ life: 30 });
    const start = await call(db, w, { action: 'mcp_sign_in', server: { name: 'Acme', url: w.mcpUrl } });
    assertEquals((await open(db, w, w.browser(start.url))).status, 200);
    const id = (await call(db, w, { action: 'list', kind: 'mcp' })).connections[0].id;
    const tools = await call(db, w, { action: 'mcp_tools', id });
    // The token lives 30 s, less than ARO's margin: every use refreshes it.
    assertEquals(w.log.tokens.filter((t) => t.grant === 'refresh_token').length, 1);
    assertEquals(w.log.tokens.at(-1)!.resource, w.mcpUrl);
    assertEquals(w.log.mcpAuth.at(-1), 'Bearer at-2');
    await call(db, w, { action: 'mcp_review', id, ops: tools.ops.map((o: any) => ({ op: o.op, def_hash: o.def_hash, enabled: true, cls: 'write' })) });

    // The sign-in server stops accepting the refresh: the server needs a new sign-in and isn't used meanwhile.
    w.endRefresh();
    const ended = await call(db, w, { action: 'mcp_tools', id });
    assertStringIncludes(ended.error, 'Sign in again');
    assertEquals(ended.connection.status, 'needs_reauth');
    assertEquals(await openMcpServers(db, env, 'u1', { fetchImpl: w.fetchImpl, resolve: resolveDns }), []);

    // Signing in again keeps the same server and the tools the user approved.
    const again = await call(db, w, { action: 'mcp_sign_in', id });
    assertEquals(again.status, 200, again.error);
    assertEquals((await open(db, w, w.browser(again.url))).status, 200);
    const after = await call(db, w, { action: 'list', kind: 'mcp' });
    assertEquals([after.connections.length, after.connections[0].id, after.connections[0].status], [1, id, 'ok']);
    assert((await call(db, w, { action: 'mcp_tools', id })).ops.every((o: any) => o.usable), 'approvals kept');
  } finally {
    await db.pg.close();
  }
});

Deno.test('Signed-in servers: a revoked token marks the server; registration (secret sealed, reused); removing revokes', pg, async () => {
  const db = await testDb();
  try {
    const w = world({ cimd: false });
    const start = await call(db, w, { action: 'mcp_sign_in', server: { name: 'Acme', url: w.mcpUrl } });
    assertEquals(w.log.registered.length, 1);
    assertEquals(w.log.registered[0].redirect_uris, [`${FUNCTIONS}/aro-connect/mcp/callback`]);
    assertEquals(w.log.registered[0].token_endpoint_auth_method, 'client_secret_basic');
    assertEquals(new URL(start.url).searchParams.get('client_id'), 'dcr-1');
    assertEquals((await open(db, w, w.browser(start.url))).status, 200);
    assertEquals(atob(w.log.tokens[0].auth!.replace(/^Basic /, '')), 'dcr-1:s3cret-value');
    const [client] = await db.sql<{ sealed_secret: string; method: string }>('select sealed_secret, method from aro_oauth_clients');
    assertEquals(client.method, 'dcr');
    assertFalse(client.sealed_secret.includes('s3cret'));

    // A second user's sign-in reuses ARO's registration.
    const other = await call(db, w, { action: 'mcp_sign_in', server: { name: 'Acme', url: w.mcpUrl } }, 'u2');
    assertEquals(other.status, 200);
    assertEquals(w.log.registered.length, 1);

    // The user withdrew ARO's access at the service: the next check marks it.
    const id = (await call(db, w, { action: 'list', kind: 'mcp' })).connections[0].id;
    w.revokeAll();
    const out = await call(db, w, { action: 'mcp_tools', id });
    assertStringIncludes(out.error, 'refused the sign-in');
    assertEquals(out.connection.status, 'needs_reauth');

    // Removing it asks the sign-in server to forget ARO's tokens.
    const removed = await call(db, w, { action: 'disconnect', id });
    assert(removed.removed);
    assertEquals(w.log.revoked, ['rt-1']);
  } finally {
    await db.pg.close();
  }
});

Deno.test('Sign-in refusals: wrong iss, denied, other address, no S256, issuer mismatch, no sign-in needed, unknown links', pg, async () => {
  const db = await testDb();
  try {
    const w = world();
    const start = await call(db, w, { action: 'mcp_sign_in', server: { name: 'Acme', url: w.mcpUrl } });
    const mixUp = await open(db, w, w.browser(start.url, { iss: 'https://evil.example' }));
    assertEquals(mixUp.status, 400);
    assertStringIncludes(mixUp.text, 'different sign-in server');
    const noIss = await open(db, w, w.browser((await call(db, w, { action: 'mcp_sign_in', server: { name: 'Acme', url: w.mcpUrl } })).url, { iss: null }));
    assertEquals(noIss.status, 400);
    const denied = await open(db, w, w.browser((await call(db, w, { action: 'mcp_sign_in', server: { name: 'Acme', url: w.mcpUrl } })).url, { error: 'access_denied', code: null }));
    assertStringIncludes(denied.text, "You didn't allow ARO to use Acme");
    assertEquals((await call(db, w, { action: 'list', kind: 'mcp' })).connections, []);
    assertEquals(w.log.tokens.length, 0, 'no code was exchanged');
    const unknown = await open(db, w, `${FUNCTIONS}/aro-connect/mcp/callback?code=x&state=${'a'.repeat(43)}`);
    assertEquals(unknown.status, 400);

    const elsewhere = world({ resource: 'https://other.example/mcp' });
    const r1 = await call(db, elsewhere, { action: 'mcp_sign_in', server: { name: 'Acme', url: elsewhere.mcpUrl } });
    assertEquals(r1.status, 502);
    assertStringIncludes(r1.error, 'different address');

    const plain = world({ s256: false });
    const r2 = await call(db, plain, { action: 'mcp_sign_in', server: { name: 'Acme', url: plain.mcpUrl } });
    assertEquals(r2.status, 501);
    assertStringIncludes(r2.error, 'PKCE');

    const imposter = world({ issuer: 'https://evil.example' });
    const r3 = await call(db, imposter, { action: 'mcp_sign_in', server: { name: 'Acme', url: imposter.mcpUrl } });
    assertStringIncludes(r3.error, "don't match its address");

    const noReg = world({ cimd: false, dcr: false });
    const r4 = await call(db, noReg, { action: 'mcp_sign_in', server: { name: 'Acme', url: noReg.mcpUrl } });
    assertEquals(r4.status, 501);
    assertStringIncludes(r4.error, 'registered by hand');

    const open_ = world({ open: true });
    const r5 = await call(db, open_, { action: 'mcp_sign_in', server: { name: 'Acme', url: open_.mcpUrl } });
    assertEquals(r5.status, 400);
    assertStringIncludes(r5.error, 'works without signing in');

    // Found at the well-known address when the challenge doesn't say.
    const bare = world({ bareChallenge: true });
    assertEquals((await call(db, bare, { action: 'mcp_sign_in', server: { name: 'Acme', url: bare.mcpUrl } })).status, 200);

    const bad = await call(db, w, { action: 'mcp_sign_in', server: { name: 'Acme', url: 'https://localhost/mcp' } });
    assertEquals(bad.status, 400);
  } finally {
    await db.pg.close();
  }
});

Deno.test('Catalogue: checked servers; read-only sign-in asks only for read scopes', pg, async () => {
  const db = await testDb();
  try {
    const w = world({ host: 'mcp.linear.app' });
    const cat = await call(db, w, { action: 'catalog' });
    assert(cat.catalog.some((e: any) => e.id === 'linear' && e.auth === 'oauth' && e.readScopes?.includes('read')));
    assert(cat.catalog.every((e: any) => e.url.startsWith('https://')));
    const start = await call(db, w, { action: 'mcp_sign_in', catalog: 'linear', read_only: true });
    assertEquals(start.status, 200, start.error);
    assertEquals(new URL(start.url).searchParams.get('scope'), 'read');
    assertEquals((await call(db, w, { action: 'mcp_sign_in', catalog: 'notion', read_only: true })).status, 400);
    assertEquals((await call(db, w, { action: 'mcp_sign_in', catalog: 'nope' })).status, 400);
    const audit = await db.sql<{ action: string }>(`select action from aro_audit_log where action = 'connection.sign_in_started'`);
    assertEquals(audit.length, 1);
  } finally {
    await db.pg.close();
  }
});
