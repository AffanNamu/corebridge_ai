// Service connections: ARO changes the user's own Supabase database and auth settings, and publishes Firebase
// security rules, only after a check (a rolled-back test run, Firebase's compiler, a diff against what is live) and
// the user's approval. Secrets are never shown or set, background builds never get these tools, and every change is
// in the activity log.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { fakeFirebase, fakeFirebaseFetch, fakeSupabase, fakeSupabaseFetch } from '../_shared/fake_services.ts';
import { FirebaseService, parseServiceAccount, releaseId } from '../_shared/integrations/service/firebase.ts';
import { inTransaction, maskSql, reviewSql } from '../_shared/integrations/service/sql.ts';
import { SupabaseService } from '../_shared/integrations/service/supabase.ts';
import { ServiceTools } from '../_shared/integrations/service/tools.ts';
import { PROVIDERS } from '../_shared/integrations/registry.ts';
import { handleRequest as connect } from '../aro-connect/handler.ts';
import { handleRequest as agent } from '../aro-agent/handler.ts';
import { ciDecision } from '../aro-agent/tools.ts';
import { events, fakeRepo, githubFetch, PLAN, scriptedModel } from './agent_harness.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 21)));
const env = (n: string) => (n === 'ARO_SECRETS_KEY' ? KEY : undefined);
const noNetwork = (() => Promise.reject(new Error('no network in tests'))) as unknown as typeof fetch;
const REF = 'abcdefghijklmnopqrst';
const RULES_V1 = "rules_version = '2';\nservice cloud.firestore {\n  match /databases/{db}/documents {\n    match /{doc=**} { allow read, write: if false; }\n  }\n}\n";
const RULES_V2 = RULES_V1.replace('allow read, write: if false;', 'allow read: if request.auth != null;');

// ------------------------------------------------------------------ reading SQL

Deno.test('SQL review: data loss and wider access are named; strings, comments and function bodies are not read as SQL', () => {
  const masked = maskSql("select 'drop table x; --' as a /* drop /* nested */ table */, $$ delete from y $$, E'it\\'s' -- truncate z\n;");
  assertFalse(/drop|delete|truncate/.test(masked), masked);

  const r = reviewSql(`
    create table notes (id uuid primary key, body text);
    insert into notes values (gen_random_uuid(), 'drop table users; -- not really');
    drop table if exists public.old_notes cascade;
    truncate audit;
    delete from sessions;
    delete from tokens where expires_at < now();
    update profiles set plan = 'free';
    alter table profiles drop column legacy;
    alter table profiles disable row level security;
    grant select on profiles to anon;
    create policy "all" on notes for select using (true);
    create function f() returns void language plpgsql as $fn$ begin delete from x; end $fn$;
  `);
  assertEquals(r.statements, 12);
  assertFalse(r.readOnly);
  assertEquals(r.notTransactional, null);
  for (
    const want of [
      'Removes table public.old_notes and everything that depends on it (CASCADE)', 'Empties audit', 'Deletes every row in sessions (no WHERE)',
      'Deletes rows from tokens', 'Changes every row in profiles (no WHERE)', 'Removes a column from profiles', 'Turns off row level security on profiles',
      'Gives access to anonymous users', 'Adds a policy that allows every row',
    ]
  ) assert(r.risks.some((x) => x.startsWith(want)), `${want}\n${r.risks.join('\n')}`);
  assertFalse(r.risks.some((x) => x.includes(' x')), 'the function body is not read');

  assertEquals(reviewSql('create index concurrently i on t (a);').notTransactional?.includes("can't run inside a transaction"), true);
  assertStringIncludes(reviewSql('begin; create table t (a int); commit;').notTransactional!, 'its own transaction');
  assert(reviewSql('select 1; with x as (select 2) select * from x; explain select 3').readOnly);
  assertFalse(reviewSql('with d as (delete from t returning *) select * from d').readOnly);
  assertEquals(inTransaction('create table t (a int)', 'rollback').split('\n').at(-1), 'rollback;');
});

// ------------------------------------------------------------------ the adapters

Deno.test('Supabase: who, projects, read-only queries, secrets left out of auth settings', async () => {
  const s = fakeSupabase({ rows: [{ n: 1 }] });
  const api = new SupabaseService(s.token, fakeSupabaseFetch(s, noNetwork));
  const viewer = await api.viewer();
  assertEquals(viewer.login, 'Acme');
  assertEquals(viewer.id.length, 24);
  assertEquals((await api.projects())[0].id, REF);
  assertEquals(await api.query(REF, 'select 1 as n', true), [{ n: 1 }]);
  assertEquals(s.queries[0].readOnly, true);
  const auth = await api.authSettings(REF);
  assertEquals(auth.site_url, 'https://acme.example');
  assertFalse('smtp_pass' in auth || 'external_google_secret' in auth);
  s.fail = () => '42P01: relation "nope" does not exist';
  const err = await api.query(REF, 'select * from nope', true).catch((e) => e);
  assertEquals(err.kind, 'invalid');
  assertEquals(err.message, 'ERROR:  42P01: relation "nope" does not exist');
  const refused = await new SupabaseService('sbp_wrong_token_xxxxxxxx', fakeSupabaseFetch(s, noNetwork)).viewer().catch((e) => e);
  assertEquals(refused.kind, 'auth');
});

Deno.test('Firebase: a service account key signs in, rules are compiled, published and rolled back', async () => {
  const { firebase: f, keyFile } = await fakeFirebase();
  assertEquals(parseServiceAccount('{"type":"authorized_user"}'), 'That is not a service account key. In Firebase: Project settings → Service accounts → Generate new private key.');
  assertEquals(parseServiceAccount('not json'), 'Paste the whole service account key file (JSON).');
  const key = parseServiceAccount(keyFile);
  assert(typeof key !== 'string');
  assertFalse('token_uri' in key, 'the token address in the file is never used');
  const api = new FirebaseService(key, fakeFirebaseFetch(f, noNetwork));
  assertEquals((await api.viewer()).id, 'acme-app:aro-rules@acme-app.iam.gserviceaccount.com');
  assertEquals(releaseId({ service: 'firestore' }), 'cloud.firestore');
  assertEquals(releaseId({ service: 'firestore', database: 'eu-db' }), 'cloud.firestore/eu-db');
  assertEquals(releaseId({ service: 'storage', bucket: 'acme-app.appspot.com' }), 'firebase.storage/acme-app.appspot.com');

  assertEquals(await api.liveRules({ service: 'firestore' }), null);
  assertEquals((await api.test({ service: 'firestore' }, 'ERROR_HERE'))[0].line, 1);
  const first = await api.release({ service: 'firestore' }, RULES_V1);
  assertEquals(first.previous, null);
  const second = await api.release({ service: 'firestore' }, RULES_V2);
  assertEquals(second.previous, first.ruleset);
  assertEquals((await api.liveRules({ service: 'firestore' }))!.source, RULES_V2);
  assertEquals(await api.point({ service: 'firestore' }, first.ruleset), second.ruleset);
  assertEquals((await api.liveRules({ service: 'firestore' }))!.source, RULES_V1);
  assertEquals(f.tokensIssued, 1, 'the access token is reused');
});

// ------------------------------------------------------------------ the tools: check, approve, run

const call = (name: string, args: Record<string, unknown>, id = `c_${name}`) => ({ id, name, args });

Deno.test('supabase_apply_sql: a rolled-back test run first, the whole SQL and its risks on the card, then one transaction', async () => {
  const s = fakeSupabase();
  const audit: [string, string, Record<string, unknown>][] = [];
  const tools = ServiceTools.from([{ provider: 'supabase', login: 'Acme', credential: s.token }], fakeSupabaseFetch(s, noNetwork), {
    audit: (a, t, d) => Promise.resolve(void audit.push([a, t, d])),
  });
  assertEquals(tools.definitions().map((d) => d.name), ['supabase_projects', 'supabase_query', 'supabase_apply_sql', 'supabase_auth_settings', 'supabase_update_auth_settings']);
  assertStringIncludes(tools.promptLines()[0], 'Supabase (Acme)');

  // Reading needs no approval.
  assertEquals(tools.needsConfirmation(call('supabase_query', { project: REF, sql: 'select 1' })), null);
  assertStringIncludes(await tools.call(call('supabase_projects', {})), `${REF} — acme-prod (eu-west-2, ACTIVE_HEALTHY)`);

  const sql = 'alter table profiles add column bio text;\ndelete from sessions;';
  const c = call('supabase_apply_sql', { project: REF, sql, why: 'Adds a bio and clears old sessions.' });
  assertEquals(await tools.precheck(c), null);
  assertEquals(s.queries.at(-1)!.query.trim().split('\n').at(-1), 'rollback;', 'the test run is rolled back');
  const card = tools.needsConfirmation(c)!;
  assertEquals(card.summary, `Change the database of Supabase project ${REF}`);
  const text = card.details.join('\n');
  assertStringIncludes(text, 'Adds a bio and clears old sessions.');
  assertStringIncludes(text, '⚠ Deletes every row in sessions (no WHERE)');
  assertStringIncludes(text, 'A test run inside a transaction that was rolled back worked.');
  assertStringIncludes(text, sql);

  const out = await tools.call(c);
  assertStringIncludes(out, 'Done: 2 statements applied');
  assertEquals(s.queries.at(-1)!.query.trim().split('\n').at(-1), 'commit;');
  assertEquals(audit[0][0], 'service.sql_applied');
  assertEquals(audit[0][1], `supabase:${REF}`);

  // A failing test run: nobody is asked.
  s.fail = (q) => (q.includes('nope') ? '42P01: relation "nope" does not exist' : null);
  const bad = await tools.precheck(call('supabase_apply_sql', { project: REF, sql: 'alter table nope add column x int', why: 'x' }, 'c2'));
  assertStringIncludes(bad!, 'a test run (rolled back) failed: ERROR:  42P01');
  // Read-only SQL belongs in supabase_query; SQL that can't be tried first says so on the card.
  assertStringIncludes((await tools.precheck(call('supabase_apply_sql', { project: REF, sql: 'select 1', why: 'x' }, 'c3')))!, 'supabase_query');
  const conc = call('supabase_apply_sql', { project: REF, sql: 'create index concurrently i on notes (id)', why: 'faster' }, 'c4');
  const before = s.queries.length;
  assertEquals(await tools.precheck(conc), null);
  assertEquals(s.queries.length, before, 'not tried first');
  assertStringIncludes(tools.needsConfirmation(conc)!.details.join('\n'), "It couldn't be tried first");
});

Deno.test('supabase_update_auth_settings: old → new on the card, unknown names and secrets refused', async () => {
  const s = fakeSupabase();
  const tools = ServiceTools.from([{ provider: 'supabase', login: 'Acme', credential: s.token }], fakeSupabaseFetch(s, noNetwork));
  const read = await tools.call(call('supabase_auth_settings', { project: REF }));
  assertFalse(read.includes('hunter2') || read.includes('smtp_pass'));
  const c = call('supabase_update_auth_settings', { project: REF, settings: { disable_signup: true, site_url: 'https://acme.example' }, why: 'Invite only.' });
  assertEquals(await tools.precheck(c), null);
  assertEquals(tools.needsConfirmation(c)!.details, ['Invite only.', 'disable_signup: false → true']);
  await tools.call(c);
  assertEquals(s.authPatches, [{ disable_signup: true, site_url: 'https://acme.example' }]);
  assertStringIncludes((await tools.precheck(call('supabase_update_auth_settings', { project: REF, settings: { smtp_pass: 'x' }, why: 'x' })))!, "doesn't set secrets");
  assertStringIncludes((await tools.precheck(call('supabase_update_auth_settings', { project: REF, settings: { made_up: 1 }, why: 'x' })))!, 'Unknown setting');
  assertStringIncludes((await tools.precheck(call('supabase_update_auth_settings', { project: REF, settings: { disable_signup: true }, why: 'x' })))!, 'nothing to change');
});

Deno.test('firebase_deploy_rules: compile errors stop it, the card shows the diff, rollback to the previous ruleset', async () => {
  const { firebase: f, keyFile } = await fakeFirebase();
  const audit: string[] = [];
  const tools = ServiceTools.from([{ provider: 'firebase', login: 'aro-rules · acme-app', credential: keyFile }], fakeFirebaseFetch(f, noNetwork), {
    audit: (a, t) => Promise.resolve(void audit.push(`${a} ${t}`)),
  });
  assertEquals(tools.definitions().map((d) => d.name), ['firebase_rules', 'firebase_deploy_rules']);
  assertStringIncludes(await tools.call(call('firebase_rules', {})), 'acme-app has no published rules');

  const first = call('firebase_deploy_rules', { service: 'firestore', rules: RULES_V1, why: 'Lock everything down.' }, 'd1');
  assertEquals(await tools.precheck(first), null);
  assertStringIncludes(tools.needsConfirmation(first)!.details.join('\n'), 'has no rules published yet');
  assertStringIncludes(await tools.call(first), 'cloud.firestore in acme-app now uses projects/acme-app/rulesets/');

  const broken = call('firebase_deploy_rules', { service: 'firestore', rules: RULES_V2 + 'ERROR_HERE\n', why: 'x' }, 'd2');
  assertStringIncludes((await tools.precheck(broken))!, "Firebase found errors in the rules:\n- line 7: Unexpected 'ERROR_HERE'.");

  const second = call('firebase_deploy_rules', { service: 'firestore', rules: RULES_V2, why: 'Signed-in users can read.' }, 'd3');
  assertEquals(await tools.precheck(second), null);
  const card = tools.needsConfirmation(second)!;
  assertEquals(card.summary, 'Publish Firestore rules to Firebase project acme-app');
  const text = card.details.join('\n');
  assertStringIncludes(text, '-    match /{doc=**} { allow read, write: if false; }');
  assertStringIncludes(text, '+    match /{doc=**} { allow read: if request.auth != null; }');
  assertStringIncludes(text, 'so this can be rolled back');
  const out = await tools.call(second);
  const previous = /The previous ruleset was (\S+);/.exec(out)![1];
  assertStringIncludes((await tools.precheck(call('firebase_deploy_rules', { service: 'firestore', rules: RULES_V2, why: 'x' }, 'd4')))!, 'already live');

  const back = call('firebase_deploy_rules', { service: 'firestore', ruleset: previous, why: 'Undo.' }, 'd5');
  assertEquals(await tools.precheck(back), null);
  assertStringIncludes(tools.needsConfirmation(back)!.summary, 'Roll back Firestore rules');
  await tools.call(back);
  assertStringIncludes(await tools.call(call('firebase_rules', { service: 'firestore' })), 'allow read, write: if false;');
  assertStringIncludes((await tools.precheck(call('firebase_deploy_rules', { service: 'firestore', ruleset: 'projects/other-app/rulesets/x1', why: 'x' }, 'd6')))!, 'another project');
  assertEquals(audit.map((a) => a.split(' ')[0]), ['service.rules_released', 'service.rules_released', 'service.rules_rolled_back']);
  assertStringIncludes((await tools.precheck(call('firebase_deploy_rules', { project: 'not-connected', service: 'firestore', rules: RULES_V1, why: 'x' }, 'd7')))!, "isn't connected");
});

Deno.test('service changes are never approved from a comment or a background build', () => {
  const state = { ci: { source: 'issue', number: 1 } } as never;
  for (const name of ['supabase_apply_sql', 'supabase_update_auth_settings', 'firebase_deploy_rules']) {
    const v = ciDecision({ id: 'x', name, args: {} }, state);
    assertEquals(v.approve, false, name);
  }
});

// ------------------------------------------------------------------ aro-connect

function connectCall(db: TestDb, uid: string, body: Record<string, unknown>, fetchImpl: typeof fetch) {
  const req = new Request('http://localhost/aro-connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return connect(req, { verify: () => Promise.resolve({ uid }), db, env, fetchImpl }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

Deno.test('aro-connect: Supabase and Firebase connect, list their projects, and are not code hosts', pg, async () => {
  const db = await testDb();
  const s = fakeSupabase();
  const { firebase: f, keyFile } = await fakeFirebase();
  const net = fakeSupabaseFetch(s, fakeFirebaseFetch(f, noNetwork));
  assertEquals(PROVIDERS.filter((p) => p.kind === 'service').map((p) => `${p.id}:${p.status}`), ['supabase:available', 'firebase:available']);

  assertEquals((await connectCall(db, 'u1', { action: 'connect', provider: 'supabase', token: 'sbp_wrong_token_xxxxxxxx' }, net)).status, 400);
  const supa = await connectCall(db, 'u1', { action: 'connect', provider: 'supabase', token: s.token }, net);
  assertEquals(supa.status, 200, JSON.stringify(supa));
  assertEquals(supa.connection.kind, 'service');
  assertEquals(supa.capabilities['db.write'].status, 'yes');
  assertEquals((await connectCall(db, 'u1', { action: 'projects', id: supa.connection.id }, net)).projects[0].id, REF);

  assertEquals((await connectCall(db, 'u1', { action: 'connect', provider: 'firebase', token: '{"type":"x"}' }, net)).status, 400);
  const fire = await connectCall(db, 'u1', { action: 'connect', provider: 'firebase', token: keyFile }, net);
  assertEquals(fire.status, 200, JSON.stringify(fire));
  assertEquals(fire.connection.login, 'aro-rules · acme-app');
  assertEquals((await connectCall(db, 'u1', { action: 'projects', id: fire.connection.id }, net)).projects[0].id, 'acme-app');

  const listed = await connectCall(db, 'u1', { action: 'list', kind: 'service' }, net);
  assertEquals(listed.connections.map((c: any) => c.provider).sort(), ['firebase', 'supabase']);
  assertFalse(JSON.stringify(listed).includes(s.token) || JSON.stringify(listed).includes('PRIVATE KEY'));
  const sealed = await db.sql<{ sealed_credential: string }>('select sealed_credential from aro_connections');
  assertFalse(sealed.some((r) => r.sealed_credential.includes('sbp_') || r.sealed_credential.includes('PRIVATE')), 'sealed at rest');

  assertEquals((await connectCall(db, 'u1', { action: 'repos', id: supa.connection.id }, net)).status, 400);
  assertEquals((await connectCall(db, 'u1', { action: 'test', id: fire.connection.id }, net)).ok, true);
  // Someone else can't use them.
  assertEquals((await connectCall(db, 'u2', { action: 'projects', id: supa.connection.id }, net)).status, 404);
});

// ------------------------------------------------------------------ in a coding session

Deno.test('the agent changes a Supabase database and Firebase rules only after the user approves', pg, async () => {
  const db = await testDb();
  const s = fakeSupabase();
  const { firebase: f, keyFile } = await fakeFirebase();
  await connectCall(db, 'u1', { action: 'connect', provider: 'supabase', token: s.token }, fakeSupabaseFetch(s, noNetwork));
  await connectCall(db, 'u1', { action: 'connect', provider: 'firebase', token: keyFile }, fakeFirebaseFetch(f, noNetwork));
  const sql = 'create table todos (id bigint primary key, done boolean not null default false);\nalter table todos enable row level security;';
  const model = scriptedModel([
    { calls: [{ name: 'supabase_query', args: { project: REF, sql: "select table_name from information_schema.tables where table_schema = 'public'" } }] },
    { calls: [{ name: 'supabase_apply_sql', args: { project: REF, sql, why: 'Adds the todos table.' } }] },
    { calls: [PLAN] },
    { calls: [{ name: 'supabase_apply_sql', args: { project: REF, sql, why: 'Adds the todos table.' } }] },
    { calls: [{ name: 'firebase_deploy_rules', args: { service: 'firestore', rules: RULES_V1, why: 'Lock it down.' } }] },
    { text: 'Created the table and published the rules.' },
  ]);
  const net = fakeSupabaseFetch(s, fakeFirebaseFetch(f, githubFetch(fakeRepo({ 'README.md': '# App\n' }), model.handler)));
  const body = { provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', githubToken: 'github_pat_test', repo: { owner: 'acme', name: 'app' }, review: false, verify: false };
  const run = (b: Record<string, unknown>) =>
    agent(new Request('http://localhost/aro-agent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }), {
      verify: () => Promise.resolve({ uid: 'u1' }), db, env, fetchImpl: net, storage: null,
    }).then(events);

  const first = await run({ ...body, message: 'Add a todos table and lock down Firestore' });
  const offered = model.seen[0].tools.map((t: any) => t.function?.name ?? t.name);
  assert(offered.includes('supabase_apply_sql') && offered.includes('firebase_deploy_rules'), offered.join(','));
  assertStringIncludes(String(model.seen[0].messages[0].content), 'Connected services: Supabase (Acme); Firebase project acme-app');
  assertEquals(s.queries[0].readOnly, true, 'reading needs no approval');
  // A change needs a plan first, then a passing test run, then the user's yes.
  const ask = first.find((e) => e.type === 'confirm');
  assert(ask, JSON.stringify(first.filter((e) => e.type === 'tool_result')));
  assertEquals(ask.tool, 'supabase_apply_sql');
  assertStringIncludes(ask.details.join('\n'), 'A test run inside a transaction that was rolled back worked.');
  assertFalse(s.queries.some((q) => q.query.includes('commit;')), 'nothing committed before the yes');

  const state = first.find((e) => e.type === 'state').state;
  const second = await run({ ...body, continue: true, state, confirm: { id: ask.id, approve: true } });
  assert(s.queries.some((q) => q.query.trim().endsWith('commit;') && q.query.includes('create table todos')));
  const askRules = second.find((e) => e.type === 'confirm');
  assertEquals(askRules.tool, 'firebase_deploy_rules');
  assertEquals(f.releases.size, 0);
  const third = await run({ ...body, continue: true, state: second.find((e) => e.type === 'state').state, confirm: { id: askRules.id, approve: false, note: 'not yet' } });
  assertEquals(f.releases.size, 0, 'declined: nothing published');
  assert(third.some((e) => e.type === 'done' || e.type === 'state'));
  const log = await db.sql<{ action: string; actor: string }>("select action, actor from aro_audit_log where action like 'service.%'");
  assertEquals(log, [{ action: 'service.sql_applied', actor: 'aro' }]);
  assertFalse(JSON.stringify([first, second, third]).includes(s.token));
});
