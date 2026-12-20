// Profile and application skills (platform stage 9): the profile is checked and never holds secrets; a task uses it
// only after the user agrees on that task, and only the parts they tick reach the model; the skill's way of working
// is in the model's instructions; the result is recorded in the Applications list ("submitted" only when the site
// confirmed it); the aro-jobs actions; the chat plan picks the skill. Runs browser.task against the recorded
// Playwright MCP 0.0.86 outputs, like browser_task_test.ts.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as bridgeFn } from '../aro-bridge/handler.ts';
import { LIVE_ENGINES } from '../aro-jobs/engines.ts';
import { runJob } from '../aro-jobs/runner.ts';
import { validateBrowserTask } from '../aro-jobs/browser_engine.ts';
import { applicationPatch, handleRequest as jobsApi } from '../aro-jobs/handler.ts';
import { builtinEntries } from '../_shared/registry/builtin.ts';
import { browserTaskRequest, proposeBrowserTask } from '../_shared/orchestrator.ts';
import { isEmptyProfile, isIsoDate, looksSecret, parseProfile, pickParts, profileParts, profileText } from '../_shared/profile/profile.ts';
import { APPLICATION_SKILLS, detectSkill, skillPrompt } from '../_shared/profile/skills.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import { scriptedModel } from './agent_harness.ts';
import { type TestDb, testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const env = (n: string) => ({ SUPABASE_URL: 'https://proj.supabase.co' } as Record<string, string>)[n];
const ARO: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://aro.example/v1', apiKey: 'k', model: 'aro-1.5', servedBy: 'aro' };
const REC = JSON.parse(await Deno.readTextFile(new URL('./fixtures/playwright_mcp_0.0.86.json', import.meta.url))).calls as { name: string; args: Record<string, any>; text: string }[];
const SITE = 'http://127.0.0.1:8765/';
const SUBMITTED = SITE + 'submitted.html?name=Test+Person&email=test%40example.org&country=Kenya&about=&plan=plan.txt&agree=on';

const TOOL_NAMES = ['browser_navigate', 'browser_snapshot', 'browser_type', 'browser_select_option', 'browser_click', 'browser_file_upload',
  'browser_press_key', 'browser_navigate_back'];
const toolsOf = (names: string[]) => names.map((name) => ({ server: 'browser', name, description: name, inputSchema: { type: 'object', properties: {} }, readOnly: name === 'browser_snapshot' || name === 'browser_take_screenshot' }));
const TOOLS = toolsOf(TOOL_NAMES);
/** A tiny JPEG (base64) standing in for the page picture. */
const JPEG = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9));

/** The recorded answer for a call: same tool, and the same page or element. */
function answer(c: { tool: string; args: Record<string, any> }, page: { url: string }) {
  const pick = (pred: (r: typeof REC[number]) => boolean) => REC.find((r) => r.name === c.tool && pred(r));
  let rec;
  if (c.tool === 'browser_navigate') { rec = pick((r) => r.args.url === c.args.url); page.url = c.args.url; }
  else if (c.tool === 'browser_snapshot') rec = REC.filter((r) => r.name === 'browser_snapshot' && r.text.includes(`Page URL: ${page.url}`)).at(page.url.endsWith('apply.html') ? -1 : 0);
  else if (c.tool === 'browser_click') rec = pick((r) => r.args.target === c.args.target);
  else if (c.tool === 'aro_fetch_file') {
    return { content: [{ type: 'text', text: `Saved: /home/u/ARO Browser Files/.aro-library/${c.args.name}` }] };
  }
  else if (c.tool === 'browser_take_screenshot') {
    return { content: [{ type: 'text', text: `### Result\nTook the viewport screenshot of ${page.url}` }, { type: 'image', data: JPEG, mimeType: 'image/jpeg' }] };
  }
  else rec = pick(() => true);
  if (rec?.text.includes('submitted.html')) page.url = SUBMITTED;
  return { content: [{ type: 'text', text: rec?.text ?? '### Error\nno recording' }] };
}

const post = (db: TestDb, body: Record<string, unknown>, token?: string) =>
  bridgeFn(new Request('http://localhost/aro-bridge', { method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} }),
    { verify: () => Promise.resolve({ uid: 'u1' } as any), db, env, sleep: () => Promise.resolve() }).then((r) => r.json());

/**
 * The user's computer. Each wait of ARO's is one poll of the bridge. `mode`: 'answer' runs the call; 'crash' makes
 * ARO's invocation die before the computer sees the call; 'hold' lets the computer take the call and never answer.
 */
async function fakeComputer(db: TestDb, tools = TOOLS) {
  const { code } = await post(db, { action: 'pair_start' });
  const { token } = await post(db, { action: 'pair', code, name: 'Home PC' });
  await post(db, { action: 'poll', tools }, token);
  const ran: any[] = [];
  const page = { url: '' };
  let offset = 0;
  const pc = {
    ran, page, mode: 'answer' as 'answer' | 'crash' | 'hold',
    now: () => Date.now() + offset,
    sleep: async (ms: number) => {
      offset += ms;
      if (pc.mode === 'crash') { pc.mode = 'answer'; throw new Error('the edge function was stopped'); }
      if (pc.mode === 'hold') {
        const { call } = await post(db, { action: 'poll' }, token);
        if (call) ran.push(call);
        return;
      }
      const { call } = await post(db, { action: 'poll' }, token);
      if (!call) return;
      ran.push(call);
      await post(db, { action: 'result', id: call.id, ok: true, result: answer(call, page) }, token);
    },
  };
  return pc;
}

/** Stored files, for the live page pictures. */
function fakeStorage() {
  const files = new Map<string, { body: Uint8Array; type: string }>();
  const removed: string[] = [];
  const uploads: string[] = [];
  return {
    files, removed, uploads,
    signedUploadUrl: (b: string, p: string) => Promise.resolve(`https://proj.supabase.co/up/${b}/${p}`),
    signedDownloadUrl: (b: string, p: string, s = 60) => Promise.resolve(`https://proj.supabase.co/sign/${b}/${p}?expires=${s}`),
    remove: (b: string, ps: string[]) => { for (const p of ps) { files.delete(`${b}/${p}`); removed.push(`${b}/${p}`); } return Promise.resolve(); },
    upload: (b: string, p: string, body: Uint8Array, type: string) => { files.set(`${b}/${p}`, { body, type }); uploads.push(`${b}/${p}`); return Promise.resolve(); },
    download: () => Promise.reject(new Error('not used')),
    list: () => Promise.resolve([]),
  };
}

async function setup(input: Record<string, unknown>, script: Parameters<typeof scriptedModel>[0], opts: { frames?: boolean; tools?: string[] } = {}) {
  const db = await testDb();
  const pc = await fakeComputer(db, opts.frames ? toolsOf([...TOOL_NAMES, 'browser_take_screenshot']) : opts.tools ? toolsOf(opts.tools) : TOOLS);
  const storage = opts.frames || opts.tools ? fakeStorage() : undefined;
  const model = scriptedModel(script);
  const created = await db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: 'Browser', jobs: [{ engine: 'browser.task', input }] }, p_approve: true });
  assert(created.plan, JSON.stringify(created));
  const id = created.plan.jobs[0].id as string;
  const deps = (deadlineMs = 120_000) => ({
    db, engines: LIVE_ENGINES, deadline: Date.now() + deadlineMs,
    context: (_j: unknown, timeLeft: () => number) => ({
      endpoints: [ARO], web: { env: () => undefined }, timeLeft, db, sleep: pc.sleep, now: pc.now, ...(storage ? { storage } : {}),
      fetchImpl: (async (_u: string, init: RequestInit) => Response.json(model.handler(JSON.parse(String(init.body))))) as typeof fetch,
    }),
  });
  /** What the user sees, plus the checkpoint (server only). */
  const get = async () => {
    const j = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: id });
    const [row] = await db.sql<any>(`select step, step_state from aro_jobs where id = '${id}'`);
    return { ...j, step: row.step, step_state: row.step_state };
  };
  /** Runs the job until it waits for the user, finishes or fails. */
  const runUntilStill = async () => {
    for (let i = 0; i < 12; i++) {
      await runJob(deps() as any, id);
      const j = await get();
      if (['waiting_for_user_approval', 'completed', 'failed', 'cancelled'].includes(j.state)) return j;
    }
    return await get();
  };
  const reply = async (r: Record<string, unknown>) => {
    const out = await db.rpc<any>('aro_job_reply', { p_user: 'u1', p_job: id, p_reply: r });
    assert(out.job, JSON.stringify(out));
  };
  return { db, pc, model, id, deps, get, runUntilStill, reply, storage };
}

const tools = (pc: { ran: any[] }) => pc.ran.map((c) => c.tool === 'browser_click' ? `click ${c.args.target}` : c.tool.replace('browser_', ''));

const api = (db: TestDb, body: Record<string, unknown>, uid = 'u1') => jobsApi(new Request('http://localhost/aro-jobs', {
  method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify(body),
}), { verify: () => Promise.resolve({ uid } as any), db, env: () => undefined, engines: {}, storage: null, model3d: null } as any)
  .then(async (res) => ({ status: res.status, ...(await res.json()) }));

const CV = '00000000-0000-4000-8000-0000000000c1';
async function addCv(db: TestDb, user = 'u1', id = CV) {
  await db.sql(`insert into aro_assets (id, user_id, kind, title, source, current_version) values ('${id}', '${user}', 'document', 'CV.pdf', 'upload', 1)`);
  await db.sql(`insert into aro_asset_versions (asset_id, version, storage_bucket, storage_path, mime, bytes) values ('${id}', 1, 'aro-assets', '${user}/uploads/cv.pdf', 'application/pdf', 900)`);
}

const PROFILE = {
  name: { full: 'Test Person', given: 'Test', family: 'Person' },
  email: 'test@example.org',
  phone: '+254 700 000000',
  location: { city: 'Nairobi', country: 'Kenya' },
  education: [{ school: 'University of Nairobi', qualification: 'BSc', field: 'Computer Science', start: '2015', end: '2019' }],
  work: [{ organisation: 'Acme Ltd', title: 'Software Engineer', start: '2019-09', end: 'present', summary: 'Built payment services.' }],
  skills: ['TypeScript', 'SQL'],
  answers: [{ question: 'Why do you want this grant?', answer: 'To grow my community coding school.' }],
  documents: [{ asset_id: CV, label: 'CV.pdf' }],
};

Deno.test('profile: checked, normalised, and never holds card numbers, bank accounts or passwords', () => {
  const ok = parseProfile(PROFILE);
  assert('profile' in ok, JSON.stringify(ok));
  assertEquals(ok.profile.name?.full, 'Test Person');
  assertEquals(parseProfile(null), { profile: {} });
  assertStringIncludes((parseProfile({ salary: 1 }) as any).error, 'Unknown profile part: salary');
  assertStringIncludes((parseProfile({ email: 'not-an-email' }) as any).error, 'email');
  assertStringIncludes((parseProfile({ links: ['javascript:alert(1)'] }) as any).error, 'http');
  assertStringIncludes((parseProfile({ documents: [{ asset_id: 'x', label: 'CV' }] }) as any).error, '');
  assertStringIncludes((parseProfile({ answers: [{ question: 'Card', answer: 'My card is 4111 1111 1111 1111' }] }) as any).error, 'card number');
  assertStringIncludes((parseProfile({ answers: [{ question: 'Login', answer: 'password: hunter2' }] }) as any).error, 'password');
  assertStringIncludes((parseProfile({ headline: 'IBAN GB82 WEST 1234 5698 7654 32' }) as any).error, 'bank');
  assert(looksSecret('4111111111111111'));
  assertFalse(looksSecret('Phone +254 700 000000'), 'a phone number is not a card');
  assertFalse(looksSecret('1234567890123'), 'a number that fails the card check is not a card');
  assertStringIncludes((parseProfile({ skills: Array(61).fill('x') }) as any).error, '');
  assert(isIsoDate('2027-02-28'));
  assertFalse(isIsoDate('2027-02-30'));
  assertFalse(isIsoDate('28/02/2027'));
  assert(isEmptyProfile({}));
});

Deno.test('profile: the consent lines, only the parts ticked, and the text the model gets', () => {
  const p = (parseProfile(PROFILE) as any).profile;
  const parts = profileParts(p);
  assertEquals(parts.map((x) => x.part), ['name', 'contact', 'location', 'education', 'work', 'skills', 'answers', 'documents']);
  assertEquals(parts[1].label, 'Contact: test@example.org, +254 700 000000');
  assertEquals(parts.at(-1)!.label, 'Documents: CV.pdf');
  const some = pickParts(p, ['name', 'education']);
  assertEquals(Object.keys(some).sort(), ['education', 'name']);
  const text = profileText(some);
  assertStringIncludes(text, 'Name: Test Person');
  assertStringIncludes(text, '- BSc, Computer Science at University of Nairobi (2015 to 2019)');
  assertFalse(text.includes('test@example.org'), 'a part not ticked is not in the text');
});

Deno.test('skills: four application skills, each with the shared way of working', () => {
  assertEquals(APPLICATION_SKILLS.map((s) => s.id), ['job-application', 'funding-opportunity-application', 'online-registration', 'appointment-booking']);
  const p = skillPrompt('funding-opportunity-application');
  for (const x of ['open, upcoming, closed or uncertain', 'likely_eligible or needs_checking', 'Never invent it', 'shows a confirmation', 'fee to apply']) assertStringIncludes(p, x);
  assertEquals(detectSkill('Apply for the Tech Fund grant at https://fund.example/apply'), 'funding-opportunity-application');
  assertEquals(detectSkill('Apply for the junior developer job at https://jobs.example/123'), 'job-application');
  assertEquals(detectSkill('Book me a table for two at https://dine.example on Friday'), 'appointment-booking');
  assertEquals(detectSkill('Register me for the meetup at https://meet.example/e/9'), 'online-registration');
  assertEquals(detectSkill('Fill in the contact form at https://shop.example/contact'), null);
  assertEquals(detectSkill('Fill in https://grants.example/apply'), null, 'words in the address do not count');
  for (const s of APPLICATION_SKILLS) {
    const e = builtinEntries().find((x) => x.name === s.id)!;
    assertEquals([e.kind, e.category, e.status, e.surfaces, e.tools], ['method', 'business', 'preview', ['jobs'], ['browser.task']]);
  }
  assertEquals(validateBrowserTask({ goal: 'Apply for the grant', start_url: 'https://a.example', skill: 'job-application', use_profile: true }), null);
  assertStringIncludes(validateBrowserTask({ goal: 'Apply for the grant', start_url: 'https://a.example', skill: 'hack' })!, 'Skill must be one of');
  assertStringIncludes(validateBrowserTask({ goal: 'Apply for the grant', start_url: 'https://a.example', use_profile: 'yes' })!, 'use_profile');
});

Deno.test({ name: 'profile actions: save with versions, documents from the Library only, delete; applications update and delete', ...pg, fn: async () => {
  const db = await testDb();
  assertEquals(await api(db, { action: 'profile_get' }), { status: 200, profile: {}, version: 0, updated_at: null });
  // The CV is not in this user's Library yet.
  assertStringIncludes((await api(db, { action: 'profile_save', profile: PROFILE, version: 0 })).error, '"CV.pdf" is not a file in your Library');
  await addCv(db, 'u2');
  assertEquals((await api(db, { action: 'profile_save', profile: PROFILE, version: 0 })).status, 400, "another user's file is not yours");
  await addCv(db, 'u1', '00000000-0000-4000-8000-0000000000c2');
  const mine = { ...PROFILE, documents: [{ asset_id: '00000000-0000-4000-8000-0000000000c2', label: 'CV.pdf' }] };
  const saved = await api(db, { action: 'profile_save', profile: mine, version: 0 });
  assertEquals([saved.status, saved.version], [200, 1]);
  assertEquals(saved.profile.email, 'test@example.org');
  // A second device that edited version 0 can't overwrite it.
  const stale = await api(db, { action: 'profile_save', profile: { email: 'other@example.org' }, version: 0 });
  assertEquals([stale.status, stale.conflict], [409, true]);
  assertEquals((await api(db, { action: 'profile_save', profile: { email: 'other@example.org' }, version: 1 })).version, 2);
  assertStringIncludes((await api(db, { action: 'profile_save', profile: { answers: [{ question: 'PIN', answer: 'pin: 1234' }] }, version: 2 })).error, 'password');
  assertEquals((await api(db, { action: 'profile_get' }, 'u2')).version, 0, 'each user sees only their own');
  const [audit] = await db.sql<any>(`select action, detail from aro_audit_log where user_id = 'u1' and action = 'profile.saved' order by created_at limit 1`);
  assertEquals(audit.detail.parts, ['name', 'contact', 'location', 'education', 'work', 'skills', 'answers', 'documents']);
  assertFalse(JSON.stringify(audit.detail).includes('test@example.org'), 'the audit log names parts, not values');
  assertEquals((await api(db, { action: 'profile_delete' })).deleted, true);
  assertEquals((await api(db, { action: 'profile_get' })).version, 0);

  // Applications: patches are checked.
  assertEquals(applicationPatch({ status: 'withdrawn', deadline: '2027-03-01' }), { status: 'withdrawn', deadline: '2027-03-01' });
  assertStringIncludes(applicationPatch({ status: 'accepted' }) as string, 'Status must be one of');
  assertStringIncludes(applicationPatch({ deadline: '2027-02-30' }) as string, 'Deadline');
  assertStringIncludes(applicationPatch({ notes: 'card 4111 1111 1111 1111' }) as string, 'card number');
  assertEquals(applicationPatch({}), 'Nothing to change.');
  assertEquals(applicationPatch({ deadline: null, notes: null }), { deadline: null, notes: null });
  assertEquals((await api(db, { action: 'application_update', id: crypto.randomUUID(), status: 'withdrawn' })).status, 404);
  assertEquals((await api(db, { action: 'application_list' })).applications, []);

  // job_reply passes the ticked parts (names only) with the answer.
  const created = await db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: 'B', jobs: [{ engine: 'browser.task', input: { goal: 'Apply for it', start_url: 'https://a.example', use_profile: true } }] }, p_approve: true });
  const jid = created.plan.jobs[0].id;
  await db.sql(`update aro_jobs set state = 'waiting_for_user_approval' where id = '${jid}'`);
  const replied = await api(db, { action: 'job_reply', id: jid, reply: { approve: true, parts: ['name', 'education'], key: 'abcd1234' } });
  assertEquals(replied.status, 200, JSON.stringify(replied));
  const [row] = await db.sql<any>(`select step_state from aro_jobs where id = '${jid}'`);
  assertEquals(row.step_state.reply, { approve: true, parts: ['name', 'education'], key: 'abcd1234' });
  await db.sql(`update aro_jobs set state = 'waiting_for_user_approval', step_state = '{}' where id = '${jid}'`);
  assertEquals((await api(db, { action: 'job_reply', id: jid, reply: { approve: false, parts: ['<script>'] } })).status, 200);
  const [row2] = await db.sql<any>(`select step_state from aro_jobs where id = '${jid}'`);
  assertEquals(row2.step_state.reply, { approve: false }, 'anything but plain part names is dropped');
  await db.pg.close();
} });

Deno.test({ name: 'application_record: only for the user\'s own browser task, one row per task', ...pg, fn: async () => {
  const db = await testDb();
  const created = await db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: 'B', jobs: [{ engine: 'browser.task', input: { goal: 'Apply for it', start_url: 'https://a.example' } }] }, p_approve: false });
  const job = created.plan.jobs[0].id;
  const row = { skill: 'job-application', title: 'Junior developer', status: 'not_submitted' };
  assertEquals((await db.rpc<any>('aro_application_record', { p_user: 'u2', p_job: job, p_row: row })).error, 'Browser task not found.');
  const a = await db.rpc<any>('aro_application_record', { p_user: 'u1', p_job: job, p_row: row });
  const b = await db.rpc<any>('aro_application_record', { p_user: 'u1', p_job: job, p_row: { ...row, status: 'submitted', reference: 'R-1' } });
  assertEquals(a.id, b.id, 'the same task updates its row');
  const [list] = await db.rpc<any[]>('aro_application_list', { p_user: 'u1', p_limit: 10 });
  assertEquals([list.status, list.reference, list.opportunity, list.eligibility], ['submitted', 'R-1', 'uncertain', 'needs_checking']);
  let bad = '';
  try { await db.rpc('aro_application_record', { p_user: 'u1', p_job: job, p_row: { ...row, status: 'accepted' } }); } catch (e) { bad = String(e); }
  assertStringIncludes(bad, 'check', 'the table refuses a status it does not know');
  await db.pg.close();
} });

Deno.test({ name: 'browser.task with a skill and the profile: asks first, uses only the ticked parts, records a confirmed send as submitted', ...pg, fn: async () => {
  const t = await setup({
    goal: 'Apply for the grant with my profile.', start_url: SITE + 'apply.html', skill: 'funding-opportunity-application', use_profile: true,
  }, [
    { calls: [{ name: 'browser_type', args: { element: 'Full name', target: 'e6', text: 'Test Person' } }] },
    { calls: [{ name: 'browser_click', args: { element: 'Submit application', target: 'e18' } }] },
    { calls: [{ name: 'finish', args: { summary: 'Sent; the reference is ARO-TEST-0001.', title: 'Community Tech Grant', organisation: 'Test Fund', opportunity: 'open', eligibility: 'likely_eligible', deadline: '2027-02-30' } }] },
  ]);
  await addCv(t.db);
  assertEquals((await t.db.rpc<any>('aro_profile_save', { p_user: 'u1', p_data: (parseProfile(PROFILE) as any).profile, p_version: 0 })).version, 1);

  let job = await t.runUntilStill();
  assertEquals(job.output.waiting.kind, 'profile');
  assertEquals(job.output.task_state, 'WAITING_FOR_APPROVAL');
  assertStringIncludes(job.output.waiting.text, 'ARO will use only what you tick, for this task only, on 127.0.0.1');
  assertEquals(job.output.waiting.parts, ['name', 'contact', 'location', 'education', 'work', 'skills', 'answers', 'documents']);
  assertEquals(job.output.waiting.details[0], 'Name: Test Person');
  assertEquals(t.pc.ran.length, 0, 'nothing opens before the answer');
  assertEquals(t.model.seen.length, 0, 'the model sees nothing before the answer');

  // Name and education only.
  await t.reply({ approve: true, parts: ['name', 'education', 'not-a-part'], key: job.output.waiting.key });
  job = await t.runUntilStill();
  assertEquals(job.step_state.profileOffer, undefined, 'the full profile is not kept after the answer');
  assertEquals(job.step_state.profile.parts, ['name', 'education']);
  assertEquals(job.output.profile, { state: 'used', parts: ['name', 'education'] });
  const prompt = t.model.seen[0].messages.at(-1).content as string;
  assertStringIncludes(prompt, 'Skill: Funding application. Work in this order:');
  assertStringIncludes(prompt, "The user's profile (they agreed to use these details for this task");
  assertStringIncludes(prompt, 'Name: Test Person');
  assertStringIncludes(prompt, 'University of Nairobi');
  // (The recorded page itself shows the test name and email, so the profile block is checked on its own.)
  const block = prompt.slice(prompt.indexOf('<profile>'), prompt.indexOf('</profile>'));
  for (const not of ['test@example.org', 'Acme Ltd', 'community coding school', 'CV.pdf']) assertFalse(block.includes(not), `${not} was not ticked`);
  assertFalse(prompt.includes('Acme Ltd') || prompt.includes('community coding school') || prompt.includes('"CV.pdf"'), 'parts not ticked are nowhere in the prompt');
  assertEquals(job.output.waiting.kind, 'approval');
  assertStringIncludes(job.output.waiting.text, 'Submit application');

  await t.reply({ approve: true, key: job.output.waiting.key });
  job = await t.runUntilStill();
  assertEquals(job.state, 'completed', JSON.stringify(job.output));
  const [app] = await t.db.rpc<any[]>('aro_application_list', { p_user: 'u1', p_limit: 10 });
  assertEquals([app.skill, app.title, app.organisation, app.status, app.reference, app.opportunity, app.eligibility, app.deadline],
    ['funding-opportunity-application', 'Community Tech Grant', 'Test Fund', 'submitted', 'ARO-TEST-0001', 'open', 'likely_eligible', null]);
  assertEquals(app.job_id, t.id);
  assertEquals(app.asset_id, job.asset_id, 'the report is linked');
  await t.db.pg.close();
} });

Deno.test({ name: 'browser.task with the profile: a no, or no profile, carries on with the message only; no send is recorded as not submitted', ...pg, fn: async () => {
  const t = await setup({ goal: 'Apply for the job with my CV.', start_url: SITE + 'apply.html', skill: 'job-application', use_profile: true }, [
    { calls: [{ name: 'ask_user', args: { question: 'What is your full name?' } }] },
  ]);
  await addCv(t.db);
  await t.db.rpc('aro_profile_save', { p_user: 'u1', p_data: (parseProfile(PROFILE) as any).profile, p_version: 0 });
  let job = await t.runUntilStill();
  assertEquals(job.output.waiting.kind, 'profile');
  await t.reply({ approve: false, key: job.output.waiting.key });
  job = await t.runUntilStill();
  assertEquals(job.output.profile, { state: 'declined' });
  const prompt = t.model.seen[0].messages.at(-1).content as string;
  assertFalse(prompt.includes('<profile>') || prompt.includes('Acme Ltd') || prompt.includes('University of Nairobi'), 'no profile after a no');
  assertStringIncludes(prompt, 'no saved profile (or chose not to use it');
  assertEquals(job.output.waiting.kind, 'question');
  await t.db.sql(`update aro_jobs set state = 'cancelled' where id = '${t.id}'`);
  await t.db.pg.close();

  // No profile at all: no card, a note instead.
  const u = await setup({ goal: 'Apply for the job.', start_url: SITE + 'apply.html', skill: 'job-application', use_profile: true }, [
    { calls: [{ name: 'finish', args: { summary: 'The job has closed, so ARO did not apply.', opportunity: 'closed', title: 'Junior developer' } }] },
  ]);
  job = await u.runUntilStill();
  assertEquals(job.state, 'completed');
  assertEquals(job.output.profile, { state: 'none' });
  const [app] = await u.db.rpc<any[]>('aro_application_list', { p_user: 'u1', p_limit: 10 });
  assertEquals([app.title, app.status, app.opportunity], ['Junior developer', 'not_submitted', 'closed']);
  assertStringIncludes(app.notes, 'has closed');
  await u.db.pg.close();
} });

Deno.test({ name: 'browser.task with the profile: the CV is uploaded from the Library only after the upload is approved', ...pg, fn: async () => {
  const t = await setup({ goal: 'Apply for the job with my CV.', start_url: SITE + 'apply.html', skill: 'job-application', use_profile: true }, [
    { calls: [{ name: 'browser_click', args: { element: 'Project plan', target: 'e14' } }] },
    { calls: [{ name: 'browser_file_upload', args: { paths: ['CV.pdf'] } }] },
    { calls: [{ name: 'finish', args: { summary: 'The CV is attached; nothing was sent.' } }] },
  ], { tools: [...TOOL_NAMES, 'aro_fetch_file'] });
  await addCv(t.db);
  await t.db.rpc('aro_profile_save', { p_user: 'u1', p_data: (parseProfile(PROFILE) as any).profile, p_version: 0 });
  let job = await t.runUntilStill();
  await t.reply({ approve: true, parts: ['name', 'documents'], key: job.output.waiting.key });
  job = await t.runUntilStill();
  assertStringIncludes(t.model.seen[0].messages.at(-1).content as string, 'Files from the user\'s ARO Library you may upload (use these exact names as the paths): "CV.pdf"');
  assertEquals(job.output.waiting.details.at(-1), 'File: CV.pdf');
  await t.reply({ approve: true, key: job.output.waiting.key });
  job = await t.runUntilStill();
  assertEquals(job.state, 'completed', JSON.stringify(job.output));
  assertEquals(t.pc.ran.find((c) => c.tool === 'aro_fetch_file').args.url, 'https://proj.supabase.co/sign/aro-assets/u1/uploads/cv.pdf?expires=600');
  assertEquals(job.output.uploads, ['CV.pdf']);
  const [app] = await t.db.rpc<any[]>('aro_application_list', { p_user: 'u1', p_limit: 10 });
  assertEquals(app.status, 'not_submitted');
  await t.db.pg.close();
} });

Deno.test('chat: an application becomes a plan with its skill and asks before using the profile', () => {
  const req = browserTaskRequest('Apply for the Community Tech grant at https://fund.example/apply using my profile')!;
  const plan = proposeBrowserTask(req, true) as any;
  assertEquals(plan.title, 'Funding application: fund.example');
  assertEquals(plan.jobs[0].input.skill, 'funding-opportunity-application');
  assertEquals(plan.jobs[0].input.use_profile, true);
  assert(plan.notes.some((n: string) => n.includes('shows you what from your profile it would use')));
  assert(plan.notes.some((n: string) => n.includes('Applications list')));
  const plain = proposeBrowserTask(browserTaskRequest('Fill in the contact form at https://shop.example/contact for me')!, true) as any;
  assertEquals(plain.jobs[0].input.skill, undefined);
  assertEquals(plain.jobs[0].input.use_profile, undefined);
  assert(plain.notes.includes('Only the details in your message are used. ARO asks when something is missing, and it never sends the same form twice.'));
  const cloud = proposeBrowserTask(browserTaskRequest('Book me an appointment at https://clinic.example/book')!, false, true) as any;
  assertEquals([cloud.jobs[0].input.where, cloud.jobs[0].input.skill, cloud.title], ['cloud', 'appointment-booking', 'Appointment booking: clinic.example']);
});
