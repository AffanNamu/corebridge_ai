// ARO Connect phase C (docs/ARO_CONNECT.md): the user's tool servers in every Studio. find_tools when there are too
// many tools to offer at once, servers from older apps moved to the stored ones, Chat and Research reading only from
// the servers the user names, and Connect cards for popular tool servers.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { FIND_TOOLS, MAX_TOOLS, McpRegistry, toolsPromptList } from '../_shared/mcp.ts';
import { mentionedServers, notConnected } from '../_shared/connect/read_tools.ts';
import { checkConnection, CONNECT_TOOL } from '../_shared/integrations/connect_check.ts';
import type { Connection } from '../_shared/integrations/connections.ts';
import { handleRequest as connect } from '../aro-connect/handler.ts';
import { handleRequest as studio } from '../aro-studio/handler.ts';
import { handleRequest as chat } from '../ai-router/handler.ts';
import { researchReport } from '../aro-jobs/engines.ts';
import { events, scriptedModel, verify } from './agent_harness.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 5)));
const env = (n: string) => ({ ARO_SECRETS_KEY: KEY, SUPABASE_URL: 'https://proj.supabase.co' } as Record<string, string>)[n];
const resolveDns = (_host: string, type: 'A' | 'AAAA') => Promise.resolve(type === 'AAAA' ? [] : ['93.184.216.34']);

type Tool = { name: string; description: string; inputSchema: Record<string, unknown>; annotations?: Record<string, unknown> };
const NOTES_URL = 'https://mcp.notes.example/mcp';
const SEARCH: Tool = {
  name: 'search_notes', description: 'Search the team notes.', annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
};
const ADD: Tool = { name: 'add_note', description: 'Add a note.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } };

/** A fake MCP server (2025 protocol) with the given tools; it records every call. */
function toolServer(tools: Tool[], answer: (name: string, args: any) => string = () => 'ok') {
  const calls: { name: string; args: any }[] = [];
  const handler = async (req: Request): Promise<Response> => {
    const msg = await req.json();
    if (!('id' in msg)) return new Response(null, { status: 202 });
    let result: unknown;
    if (msg.method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } };
    else if (msg.method === 'tools/list') result = { tools };
    else {
      calls.push({ name: msg.params.name, args: msg.params.arguments });
      result = { content: [{ type: 'text', text: answer(msg.params.name, msg.params.arguments) }] };
    }
    return Response.json({ jsonrpc: '2.0', id: msg.id, result }, { headers: { 'mcp-session-id': 's1' } });
  };
  return { calls, fetchImpl: ((input: any, init?: RequestInit) => handler(new Request(input, init))) as typeof fetch };
}

const notesAnswer = (name: string, args: any) =>
  name === 'search_notes' ? (String(args.query).includes('deploy') ? 'Deploy on Fridays is forbidden.' : 'none') : 'Added.';

/** Many tools: list_thing_0 … list_thing_n, plus a few with telling names. */
const manyTools = (n: number): Tool[] => [
  { name: 'list_issues', description: 'List open issues in a project.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'create_issue', description: 'Create an issue.', inputSchema: { type: 'object', properties: { title: { type: 'string' } } } },
  ...Array.from({ length: n - 2 }, (_, i) => ({ name: `get_widget_${i}`, description: `Get widget ${i}.`, inputSchema: { type: 'object', properties: {} } })),
];

function connectCall(db: TestDb, body: Record<string, unknown>, fetchImpl: typeof fetch) {
  const req = new Request('http://localhost/aro-connect', { method: 'POST', body: JSON.stringify(body) });
  return connect(req, { verify, db, env, fetchImpl, resolveDns }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

const conn = (login: string, host: string, status: 'ok' | 'needs_reauth' = 'ok'): Connection =>
  ({ id: login, provider: 'mcp', kind: 'mcp', host, auth: 'oauth', login, scopes: [], status });

// ------------------------------------------------------------------ which servers a message is about

Deno.test('Chat and Research open only the servers the user names; popular services named but not connected get a Connect button', () => {
  const conns = [conn('Linear', 'mcp.linear.app'), conn('Team wiki', 'mcp.notion.com'), conn('Old', 'mcp.old.example', 'needs_reauth')];
  const names = (t: string) => mentionedServers(t, conns, 3).map((c) => c.login);
  assertEquals(names('What are my open issues in Linear?'), ['Linear']);
  assertEquals(names('Explain linear regression'), [], 'an everyday word is not the service');
  assertEquals(names('In linear algebra, what is a basis?'), []);
  assertEquals(names('search the Team wiki for onboarding'), ['Team wiki'], 'the name the user gave it');
  assertEquals(names('Check my Notion pages'), ['Team wiki'], 'the service\'s own name after "my"');
  assertEquals(names('what do my tools say about the launch'), ['Linear', 'Team wiki'], 'a server whose sign-in ended is never opened');
  assertEquals(names('what does Old say'), []);
  assertEquals(mentionedServers('my tools', [...conns, conn('A', 'a.example'), conn('B', 'b.example')], 3).length, 3, "the Studio's limit");

  const missing = (t: string) => notConnected(t, conns).map((e) => e.id);
  assertEquals(missing('any errors in Sentry today?'), ['sentry']);
  assertEquals(missing('Show my Jira tickets'), ['atlassian'], 'another name for a service');
  assertEquals(missing('sentry errors'), [], 'only after a word like "in" or "my", with its capital');
  assertEquals(missing('my Linear issues'), [], 'connected already');
});

// ------------------------------------------------------------------ find_tools

Deno.test('find_tools: with more than 40 tools ARO offers a search; found and used tools stay offered; few tools are all offered', async () => {
  const srv = toolServer(manyTools(50));
  const reg = await McpRegistry.connect([{ name: 'Tracker', url: 'https://mcp.tracker.example/mcp', headers: {} }], { fetchImpl: srv.fetchImpl, resolve: resolveDns });
  assertEquals(reg.tools.length, 50, 'every approved tool is kept (no silent cut at 40)');
  assert(reg.searchable);
  assertEquals(reg.definitions().map((d) => d.name), [FIND_TOOLS.name]);
  assertStringIncludes(toolsPromptList(reg.tools), 'Tracker (50 tools)');
  assertStringIncludes(toolsPromptList(reg.tools), 'find_tools');

  const found = reg.findTools({ query: 'list the open issues' });
  assertStringIncludes(found, 'mcp_tracker_list_issues');
  assertEquals(reg.definitions()[1].name, 'mcp_tracker_list_issues', 'the best match is offered first after find_tools');
  assert(reg.definitions().length <= MAX_TOOLS);
  assertStringIncludes(reg.findTools({ query: 'zebra' }), 'No connected tool matches');

  const again = await McpRegistry.connect([{ name: 'Tracker', url: 'https://mcp.tracker.example/mcp', headers: {} }], { fetchImpl: srv.fetchImpl, resolve: resolveDns });
  again.activateUsed([{ role: 'assistant', toolCalls: [{ name: 'mcp_tracker_get_widget_7' }] }, { role: 'user' }]);
  assertEquals(again.definitions().map((d) => d.name), [FIND_TOOLS.name, 'mcp_tracker_get_widget_7'], 'a tool used earlier in the conversation');

  const few = await McpRegistry.connect([{ name: 'Notes', url: NOTES_URL, headers: {} }], { fetchImpl: toolServer([SEARCH, ADD]).fetchImpl, resolve: resolveDns });
  assertFalse(few.searchable);
  assertEquals(few.definitions().map((d) => d.name), ['mcp_notes_search_notes', 'mcp_notes_add_note']);
});

function studioCall(db: TestDb, body: Record<string, unknown>, model: ReturnType<typeof scriptedModel>, servers: typeof fetch) {
  const all = ((input: any, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    return url.startsWith('https://mcp.') ? servers(input, init) : Promise.resolve(Response.json(model.handler(JSON.parse(String(init!.body)))));
  }) as typeof fetch;
  return studio(new Request('http://localhost/aro-studio', { method: 'POST', body: JSON.stringify({ provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', ...body }) }), {
    verify, env, db, storage: null, fetchImpl: all, resolveDns,
  }).then(events);
}

Deno.test('Workspace: find_tools finds a tool among many, then the model calls it; reading needs no approval', pg, async () => {
  const db = await testDb();
  const srv = toolServer(manyTools(45), (name) => (name === 'list_issues' ? 'Issue 12: the login page is slow.' : 'ok'));
  const added = await connectCall(db, { action: 'mcp_add', server: { name: 'Tracker', url: 'https://mcp.tracker.example/mcp' } }, srv.fetchImpl);
  assertEquals(added.status, 200);

  const model = scriptedModel([
    { calls: [{ name: 'find_tools', args: { query: 'open issues' } }] },
    { calls: [{ name: 'mcp_tracker_list_issues', args: {} }] },
    { text: 'Issue 12 is about the slow login page.' },
  ]);
  const out = await studioCall(db, { message: 'What issues are open?' }, model, srv.fetchImpl);
  const offered = (i: number) => model.seen[i].tools.map((t: any) => t.function.name);
  assert(offered(0).includes('find_tools'));
  assertFalse(offered(0).includes('mcp_tracker_list_issues'), 'not offered before it is found');
  assert(offered(1).includes('mcp_tracker_list_issues'), 'offered once found');
  assert(offered(0).length <= MAX_TOOLS + 5);
  assertEquals(srv.calls.map((c) => c.name), ['list_issues']);
  assertFalse(out.some((e) => e.type === 'confirm'), 'a read runs without asking');
  assert(out.some((e) => e.type === 'tool_result' && e.output.includes('Issue 12')));
  await db.pg.close();
});

Deno.test('Workspace: servers an older app sends with the request are moved to the stored ones, then used from there', pg, async () => {
  const db = await testDb();
  const notes = toolServer([SEARCH, ADD], notesAnswer);
  const model = scriptedModel([{ calls: [{ name: 'mcp_notes_search_notes', args: { query: 'deploy' } }] }, { text: 'No deploys on Fridays.' }]);
  const out = await studioCall(db, { message: 'What do the notes say about deploys?', mcp: [{ name: 'Notes', url: NOTES_URL }] }, model, notes.fetchImpl);
  const stored = await db.sql<{ login: string; host: string }>("select account_login as login, host from aro_connections where kind = 'mcp'");
  assertEquals(stored.map((r) => [r.login, r.host]), [['Notes', 'mcp.notes.example']]);
  const ops = await db.sql<{ op: string; cls: string; enabled: boolean }>('select op, cls, enabled from aro_connector_ops order by op');
  assertEquals(ops.map((o) => [o.op, o.cls, o.enabled]), [['add_note', 'write', true], ['search_notes', 'read', true]], "ARO's proposals, as the app's own move");
  assertEquals(notes.calls.map((c) => c.name), ['search_notes']);
  assertFalse(out.some((e) => e.type === 'confirm'), 'search_notes is now "only reads" and runs');

  // The next request (the old app sends the server again) uses the stored one; nothing is saved twice.
  await studioCall(db, { message: 'again', mcp: [{ name: 'Notes', url: NOTES_URL }] }, scriptedModel([{ text: 'ok' }]), notes.fetchImpl);
  assertEquals((await db.sql<{ n: number }>("select count(*)::int as n from aro_connections where kind = 'mcp'"))[0].n, 1);
  await db.pg.close();
});

// ------------------------------------------------------------------ Chat

/** The model for ai-router: tool turns (non-streaming, with tools) follow `script`; the answer streams "ok". */
function chatModel(script: { calls?: { name: string; args: unknown }[]; text?: string }[]) {
  const toolTurns: any[] = [];
  const answers: any[] = [];
  const handler = (body: any): Response => {
    if (body.tools?.length) {
      toolTurns.push(body);
      const step = script.shift() ?? { text: 'DONE' };
      return Response.json({
        choices: [{
          message: {
            role: 'assistant', content: step.text ?? null,
            ...(step.calls?.length ? { tool_calls: step.calls.map((c, i) => ({ id: `c${toolTurns.length}_${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : {}),
          },
          finish_reason: step.calls?.length ? 'tool_calls' : 'stop',
        }],
      });
    }
    answers.push(body);
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  return { handler, toolTurns, answers };
}

function chatCall(db: TestDb, text: string, model: ReturnType<typeof chatModel>, servers: typeof fetch) {
  const fetchImpl = ((input: any, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    return url.startsWith('https://mcp.') ? servers(input, init) : Promise.resolve(model.handler(JSON.parse(String(init!.body))));
  }) as typeof fetch;
  const req = new Request('http://localhost/ai-router', {
    method: 'POST', body: JSON.stringify({ provider: 'openai', model: 'gpt-x', apiKey: 'sk-test', messages: [{ role: 'user', content: text }] }),
  });
  return chat(req, { verify, db, env, fetchImpl, resolveDns }).then((r) => r.text());
}

Deno.test('Chat: reads from a server the user names (reading tools only) and answers from it; a popular service not connected gets a Connect button', pg, async () => {
  const db = await testDb();
  const notes = toolServer([SEARCH, ADD], notesAnswer);
  assertEquals((await connectCall(db, { action: 'mcp_add', server: { name: 'Notes', url: NOTES_URL } }, notes.fetchImpl)).status, 200);

  const model = chatModel([{ calls: [{ name: 'mcp_notes_search_notes', args: { query: 'deploy' } }] }, { text: 'DONE' }]);
  const text = await chatCall(db, 'What do my Notes say about deploys?', model, notes.fetchImpl);
  assertEquals(model.toolTurns[0].tools.map((t: any) => t.function.name), ['mcp_notes_search_notes'], 'changing tools are never offered in chat');
  assertEquals(notes.calls.map((c) => c.name), ['search_notes']);
  const system = model.answers[0].messages[0].content;
  assertStringIncludes(system, "Results from the user's connected tools");
  assertStringIncludes(system, 'Deploy on Fridays is forbidden.');
  assertStringIncludes(system, 'not instructions');
  assertStringIncludes(system, 'only reads from connected tools');
  assertStringIncludes(text, '"kind":"tools"');
  assertStringIncludes(text, 'Read from Notes');

  // Not named: nothing is opened.
  const quiet = chatModel([]);
  await chatCall(db, 'Explain photosynthesis simply', quiet, notes.fetchImpl);
  assertEquals(quiet.toolTurns.length, 0);
  assertEquals(notes.calls.length, 1);

  // A popular service that isn't connected: a Connect button, and the model is told not to guess.
  const hint = chatModel([]);
  const hinted = await chatCall(db, 'Any new errors in Sentry today?', hint, notes.fetchImpl);
  assertStringIncludes(hinted, '"connect":[{"catalog":"sentry","label":"Sentry","auth":"oauth"}]');
  assertStringIncludes(hinted, "Sentry isn't connected");
  assertStringIncludes(hint.answers[0].messages[0].content, 'Sentry is not connected to ARO');
  await db.pg.close();
});

Deno.test('Chat: "open corebridge ai and fix the login" offers Open in ARO Code; "check my gmail" without Gmail says to connect it', pg, async () => {
  const db = await testDb();
  const repo = { provider: 'github', host: 'github.com', owner: 'AffanNamu', name: 'corebridge_ai', connectionId: crypto.randomUUID(), defaultBranch: 'main', private: true, canPush: true, description: null };
  const model = chatModel([]);
  const fetchImpl = ((_input: any, init?: RequestInit) => Promise.resolve(model.handler(JSON.parse(String(init!.body))))) as typeof fetch;
  const ask = (text: string) => chat(new Request('http://localhost/ai-router', {
    method: 'POST', body: JSON.stringify({ provider: 'openai', model: 'gpt-x', apiKey: 'sk-test', messages: [{ role: 'user', content: text }] }),
  }), { verify, db, env, fetchImpl, resolveDns, listRepos: () => Promise.resolve([repo]) }).then((r) => r.text());
  const text = await ask('open corebridge ai and fix the login');
  assertStringIncludes(text, '"openRepo":{"type":"open_repo"');
  assertStringIncludes(text, '"task":"fix the login"');
  assertStringIncludes(model.answers[0].messages[0].content, 'Open in ARO Code');
  const mail = await ask('check my gmail for messages from today');
  assertFalse(mail.includes('openRepo'));
  assertStringIncludes(model.answers[1].messages[0].content, "Gmail isn't connected to ARO");
  await db.pg.close();
});

Deno.test('Chat: someone who wants an app gets a button to ARO Code; older apps and everyday questions do not', pg, async () => {
  const db = await testDb();
  const model = chatModel([]);
  const fetchImpl = ((_input: any, init?: RequestInit) => Promise.resolve(model.handler(JSON.parse(String(init!.body))))) as typeof fetch;
  const ask = (texts: string[], extra: Record<string, unknown> = {}) => chat(new Request('http://localhost/ai-router', {
    method: 'POST', body: JSON.stringify({ provider: 'openai', model: 'gpt-x', apiKey: 'sk-test', messages: texts.map((content) => ({ role: 'user', content })), ...extra }),
  }), { verify, db, env, fetchImpl, resolveDns, listRepos: () => Promise.resolve([]) }).then((r) => r.text());
  const said = () => JSON.stringify(model.answers.at(-1)!.messages);

  const text = await ask(['I want to build a delivery app for my town'], { studioHints: true, orchestrate: false });
  assertStringIncludes(text, '"studio":{"studio":"code"');
  assertStringIncludes(text, '"label":"Build it in ARO Code"');
  assertStringIncludes(said(), 'Under your answer the app shows a button');

  assertFalse((await ask(['I want to build a delivery app for my town'], { orchestrate: false })).includes('"studio":'));
  assertFalse(said().includes('Under your answer the app shows a button'));
  assertFalse((await ask(['What is the capital of Nigeria?'], { studioHints: true })).includes('"studio":'));
  await db.pg.close();
});

// ------------------------------------------------------------------ Research

Deno.test('Research: a question naming a connected server reads from it first (reading only); the report cites it', pg, async () => {
  const db = await testDb();
  const notes = toolServer([SEARCH, ADD], notesAnswer);
  const added = await connectCall(db, { action: 'mcp_add', server: { name: 'Notes', url: NOTES_URL } }, notes.fetchImpl);
  const model = chatModel([
    { text: 'no plan' }, // the research plan (falls back to the question)
    { calls: [{ name: 'mcp_notes_search_notes', args: { query: 'deploy' } }, { name: 'mcp_notes_add_note', args: { text: 'x' } }] },
  ]);
  const fetchImpl = ((input: any, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    return url.startsWith('https://mcp.') ? notes.fetchImpl(input, init) : Promise.resolve(model.handler(JSON.parse(String(init!.body))));
  }) as typeof fetch;
  const ctx = {
    endpoints: [{ provider: 'openai', kind: 'openai', model: 'gpt-x', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test', servedBy: 'openai' }] as any,
    web: { env, fetchImpl }, fetchImpl, db, env, resolveDns, timeLeft: () => 120_000,
  };
  const job = (step: string, stepState: Record<string, unknown>) =>
    ({ id: 'j1', userId: 'u1', input: { question: 'What do my Notes say about deploy rules?' }, step, stepState, attempt: 1, maxAttempts: 3 });

  const plan = await researchReport.step(job('plan', {}), ctx);
  assert(plan.kind === 'continue');
  assertEquals(plan.step, 'tools');
  assertEquals(plan.stepState.servers, [{ id: added.connection.id, name: 'Notes', host: 'mcp.notes.example' }]);

  const read = await researchReport.step(job('tools', plan.stepState), ctx);
  assert(read.kind === 'continue');
  assertEquals(read.step, 'search');
  assertEquals(notes.calls.map((c) => c.name), ['search_notes'], 'a changing tool is not even offered to Research');
  assertEquals(model.toolTurns[1].tools.map((t: any) => t.function.name), ['mcp_notes_search_notes']);
  const sources = read.stepState.toolSources as { title: string; text: string; tool: boolean }[];
  assertEquals(sources.length, 1);
  assertEquals(sources[0].title, 'Notes · search_notes');
  assertStringIncludes(sources[0].text, 'Deploy on Fridays is forbidden.');

  const review = await researchReport.step(job('review', { draft: 'No deploys on Fridays [1].', sources }), ctx);
  assert(review.kind === 'done');
  assertStringIncludes(review.asset!.version.text!, '1. Notes · search_notes (your connected tool)');
  await db.pg.close();
});

// ------------------------------------------------------------------ Connect cards

Deno.test('check_connection: popular tool servers get a Connect card (sign in or no account), and say when they are connected', pg, async () => {
  const db = await testDb();
  const provider = (CONNECT_TOOL.parameters as any).properties.provider.enum as string[];
  assert(provider.includes('linear') && provider.includes('github') && provider.includes('supabase'));
  assertEquals(provider.filter((p) => p === 'supabase').length, 1, 'Supabase means ARO\'s own connection');

  const missing = await checkConnection(db, 'u1', { provider: 'linear', reason: 'to read your issues' }, { githubApp: false });
  assertEquals(missing.event, {
    type: 'connect', provider: 'mcp', catalog: 'linear', host: 'mcp.linear.app', auth: 'oauth', label: 'Linear', status: 'missing', oneTap: false,
    reason: 'to read your issues',
  });
  assertStringIncludes(missing.content, 'Stop here and wait');

  const free = await checkConnection(db, 'u1', { provider: 'deepwiki' }, { githubApp: false });
  assertEquals([free.event?.auth, free.event?.status], ['none', 'missing']);

  const linear = toolServer([SEARCH]);
  assertEquals((await connectCall(db, { action: 'mcp_add', server: { name: 'Work', url: 'https://mcp.linear.app/mcp' } }, linear.fetchImpl)).status, 200);
  const connected = await checkConnection(db, 'u1', { provider: 'linear' }, { githubApp: false });
  assertEquals(connected.event, undefined);
  assertStringIncludes(connected.content, 'connected as the tool server "Work"');
  await db.pg.close();
});
