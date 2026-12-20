// Site rules for ARO's browser: ARO's list and the user's, applied by code to every page action
// (_shared/browser/sites.ts, policy.ts), stored by aro_browser_sites, managed through aro-bridge, and checked before a
// background browser task opens its first page.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { classifyBrowserCall, emptyBrowserState, type BrowserState } from '../_shared/browser/policy.ts';
import { ARO_SITES, normalizeHost, type SiteEntry, siteRuleFor } from '../_shared/browser/sites.ts';
import { handleRequest } from '../aro-bridge/handler.ts';
import { browserTask } from '../aro-jobs/browser_engine.ts';
import { type TestDb, testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const env = (n: string) => ({ SUPABASE_URL: 'https://proj.supabase.co' } as Record<string, string>)[n];

function on(url: string, refs: BrowserState['refs'] = {}): BrowserState {
  return { ...emptyBrowserState(), hosts: [new URL(url).hostname], url, refs };
}
const you = (host: string, rule: SiteEntry['rule']): SiteEntry => ({ host, rule, by: 'you' });

Deno.test('site rules: host matching, the strictest rule wins, and the user can only tighten ARO\'s list', () => {
  assertEquals(normalizeHost(' https://www.Example.com/jobs?x=1 '), 'example.com');
  assertEquals(normalizeHost('jobs.example.co.uk'), 'jobs.example.co.uk');
  assertEquals([normalizeHost('localhost'), normalizeHost('10.0.0.1'), normalizeHost('not a site'), normalizeHost(42)], [null, null, null, null]);

  const sites = [...ARO_SITES, you('example.com', 'ask'), you('forms.example.com', 'block'), you('linkedin.com', 'allow')];
  assertEquals(siteRuleFor(sites, 'www.example.com')?.rule, 'ask');
  assertEquals(siteRuleFor(sites, 'a.forms.example.com')?.rule, 'block', 'a stricter rule for a subdomain wins');
  assertEquals(siteRuleFor(sites, 'example.org'), undefined);
  assertEquals(siteRuleFor(sites, 'notexample.com'), undefined, 'a rule covers subdomains, not look-alike names');
  const li = siteRuleFor(sites, 'www.linkedin.com')!;
  assertEquals([li.rule, li.by], ['read', 'aro'], "the user's allow can't loosen ARO's read-only rule");
});

Deno.test('site rules in the policy: block, read-only, ask before every step, and allow', () => {
  const sites = [...ARO_SITES, you('blocked.example', 'block'), you('careful.example', 'ask'), you('trusted.example', 'allow')];

  // block: never opened, nothing done on it even after a redirect lands there; leaving is fine.
  const open = classifyBrowserCall(emptyBrowserState(), 'browser_navigate', { url: 'https://www.blocked.example/x' }, sites);
  assertEquals(open.level, 'blocked');
  assertStringIncludes(open.reason, 'blocked.example is blocked on your site list');
  assertEquals(classifyBrowserCall(on('https://blocked.example/'), 'browser_snapshot', {}, sites).level, 'blocked');
  assertEquals(classifyBrowserCall(on('https://blocked.example/'), 'browser_navigate_back', {}, sites).level, 'prepare');

  // read (ARO's list): open and read, follow links; no typing, no buttons.
  const page = on('https://www.linkedin.com/jobs', { e1: { role: 'link', name: 'Next page' }, e2: { role: 'button', name: 'Easy Apply' }, e3: { role: 'textbox', name: 'Message' } });
  assertEquals(classifyBrowserCall(emptyBrowserState(), 'browser_navigate', { url: 'https://linkedin.com' }, sites).level, 'approve', 'a new site still asks');
  assertEquals(classifyBrowserCall(page, 'browser_snapshot', {}, sites).level, 'read');
  assertEquals(classifyBrowserCall(page, 'browser_click', { target: 'e1', element: 'Next page' }, sites).level, 'prepare');
  const press = classifyBrowserCall(page, 'browser_click', { target: 'e2', element: 'Easy Apply' }, sites);
  assertEquals(press.level, 'blocked');
  assertStringIncludes(press.reason, "read-only on ARO's site list");
  assertStringIncludes(press.reason, "ARO doesn't post, message, follow or change anything on social networks for you.");
  assertEquals(classifyBrowserCall(page, 'browser_type', { target: 'e3', element: 'Message', text: 'hi' }, sites).level, 'blocked');

  // ask: even filling a field waits for the user; sends still ask; card fields stay the user's.
  const form = on('https://careful.example/apply', { f1: { role: 'textbox', name: 'Full name' }, f2: { role: 'textbox', name: 'Card number' }, b1: { role: 'button', name: 'Submit' } });
  const fill = classifyBrowserCall(form, 'browser_type', { target: 'f1', element: 'Full name', text: 'Ada' }, sites);
  assertEquals(fill.level, 'approve');
  assertStringIncludes(fill.reason, 'Your site list says to ask before every step on careful.example. Next: fills in the form (nothing is sent).');
  assertEquals(classifyBrowserCall(form, 'browser_click', { target: 'b1', element: 'Submit' }, sites).level, 'approve');
  assertEquals(classifyBrowserCall(form, 'browser_type', { target: 'f2', element: 'Card number', text: '4242' }, sites).level, 'user_only');
  assertEquals(classifyBrowserCall(form, 'browser_snapshot', {}, sites).level, 'read');

  // allow: no new-site card; a send there still asks.
  assertEquals(classifyBrowserCall(emptyBrowserState(), 'browser_navigate', { url: 'https://shop.trusted.example/' }, sites).level, 'prepare');
  const trusted = on('https://trusted.example/form', { b1: { role: 'button', name: 'Send' } });
  assertEquals(classifyBrowserCall(trusted, 'browser_click', { target: 'b1', element: 'Send' }, sites).level, 'approve');

  // Without the user's list, ARO's list in code still applies.
  assertEquals(classifyBrowserCall(page, 'browser_click', { target: 'e2', element: 'Easy Apply' }).level, 'blocked');
});

const app = (db: TestDb, body: Record<string, unknown>, uid = 'u1') =>
  handleRequest(new Request('http://localhost/aro-bridge', { method: 'POST', body: JSON.stringify(body) }), {
    verify: () => Promise.resolve({ uid } as any), db, env, sleep: () => Promise.resolve(),
  }).then(async (r) => ({ status: r.status, ...(await r.json()) }));

Deno.test({ name: 'site rules in the app: set, list, change, remove; each user sees only their own', ...pg, fn: async () => {
  const db = await testDb();
  assertEquals((await app(db, { action: 'site_set', host: 'https://www.Jobs.Example.com/apply', rule: 'ask' })), { status: 200, ok: true, host: 'jobs.example.com' });
  await app(db, { action: 'site_set', host: 'shop.example', rule: 'block' });
  await app(db, { action: 'site_set', host: 'jobs.example.com', rule: 'read' });
  const list = await app(db, { action: 'sites' });
  assertEquals(list.mine, [{ host: 'jobs.example.com', rule: 'read' }, { host: 'shop.example', rule: 'block' }]);
  assert(list.aro.some((e: any) => e.host === 'facebook.com' && e.rule === 'read'));
  assertEquals(list.max, 200);
  assertEquals((await app(db, { action: 'sites' }, 'u2')).mine, []);

  assertEquals((await app(db, { action: 'site_set', host: 'm.facebook.com', rule: 'allow' })).status, 400);
  assertEquals((await app(db, { action: 'site_set', host: 'm.facebook.com', rule: 'block' })).ok, true, 'stricter than ARO is fine');
  assertEquals((await app(db, { action: 'site_set', host: 'localhost', rule: 'block' })).status, 400);
  assertEquals((await app(db, { action: 'site_set', host: 'example.com', rule: 'trust' })).status, 400);

  assertEquals((await app(db, { action: 'site_remove', host: 'shop.example' })).ok, true);
  assertEquals((await app(db, { action: 'site_remove', host: 'shop.example' })).ok, false);

  // ARO's stored list (added by ARO Group) shows to everyone and never holds "allow".
  await db.sql(`insert into aro_browser_sites (host, rule, reason) values ('tickets.example', 'block', 'Its terms forbid automated use.')`);
  assert((await app(db, { action: 'sites' }, 'u2')).aro.some((e: any) => e.host === 'tickets.example' && e.reason === 'Its terms forbid automated use.'));
  let refused = false;
  await db.sql(`insert into aro_browser_sites (host, rule) values ('other.example', 'allow')`).catch(() => (refused = true));
  assert(refused);

  // The limit.
  for (let i = 0; i < 200; i++) await db.rpc('aro_browser_site_set', { p_user: 'u3', p_host: `s${i}.example`, p_rule: 'block' });
  assertStringIncludes((await app(db, { action: 'site_set', host: 'one-more.example', rule: 'block' }, 'u3')).error, 'up to 200');
  assertEquals((await app(db, { action: 'site_set', host: 's1.example', rule: 'read' }, 'u3')).ok, true, 'changing an existing rule is fine at the limit');
  await db.pg.close();
} });

Deno.test({ name: 'browser.task: a first site on the block list ends the task before anything opens', ...pg, fn: async () => {
  const db = await testDb();
  await db.rpc('aro_browser_site_set', { p_user: 'u1', p_host: 'grants.example', p_rule: 'block' });
  const job = { id: '00000000-0000-0000-0000-000000000001', userId: 'u1', input: { goal: 'Apply for the grant', start_url: 'https://apply.grants.example/form' }, step: 'start', stepState: {}, attempt: 1, maxAttempts: 3 };
  const out = await browserTask.step(job as any, { db, endpoints: [], web: { env: () => undefined }, timeLeft: () => 60_000 } as any);
  assertEquals(out.kind, 'fail');
  assertStringIncludes((out as any).message, 'apply.grants.example is blocked on your site list');
  const [{ n }] = await db.sql<any>(`select count(*)::int as n from aro_bridge_calls`);
  assertEquals(n, 0);

  // Allowed sites start as before.
  const ok = await browserTask.step({ ...job, input: { ...job.input, start_url: 'https://other.example/' } } as any, { db, endpoints: [], web: { env: () => undefined }, timeLeft: () => 60_000 } as any);
  assertEquals([ok.kind, (ok as any).step], ['continue', 'act']);
  await db.pg.close();
} });
