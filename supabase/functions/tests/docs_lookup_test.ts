// lookup_docs: current library docs from Context7 for ARO Code.

import { assert, assertEquals, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';
import { clearDocsCache, DocsError, docsLookupConfigured, lookupDocs, pickLibrary } from '../_shared/docs_lookup.ts';
import { handleRequest } from '../aro-agent/handler.ts';
import { base, events, fakeRepo, githubFetch, request, scriptedModel, verify } from './agent_harness.ts';

const KEY = 'ctx7sk-test-123';
const env = (vars: Record<string, string> = { CONTEXT7_API_KEY: KEY }) => (n: string) => vars[n];

const DOCS = '### Middleware redirect\nSource: https://nextjs.org/docs/middleware\n```ts\nexport function middleware(req) { return NextResponse.redirect(new URL("/login", req.url)); }\n```';

function context7(calls: URL[], over: Partial<Record<'search' | 'context', () => Response>> = {}) {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    assertEquals(new Headers(init?.headers).get('Authorization'), `Bearer ${KEY}`);
    if (url.pathname === '/api/v2/libs/search') {
      return over.search?.() ?? Response.json({
        results: [
          { id: '/someone/nextjs-fork', title: 'Next.js fork', state: 'processing' },
          { id: '/vercel/next.js', title: 'Next.js', state: 'finalized', trustScore: 10, versions: ['v14.3.0', 'v15.1.0'] },
        ],
      });
    }
    if (url.pathname === '/api/v2/context') return over.context?.() ?? new Response(DOCS);
    return new Response('{}', { status: 500 });
  }) as typeof fetch;
}

Deno.test('lookupDocs: finds the library, fetches passages, says where they came from, caches', async () => {
  clearDocsCache();
  const calls: URL[] = [];
  const deps = { env: env(), fetchImpl: context7(calls) };
  const out = await lookupDocs('next.js', 'middleware redirect when signed out', deps);
  assertEquals(calls.map((c) => c.pathname), ['/api/v2/libs/search', '/api/v2/context']);
  assertEquals(calls[0].searchParams.get('libraryName'), 'next.js');
  assertEquals(calls[1].searchParams.get('libraryId'), '/vercel/next.js', 'an indexed library, not the one still processing');
  assertEquals(calls[1].searchParams.get('type'), 'txt');
  assertStringIncludes(out, 'Documentation for Next.js (/vercel/next.js), from Context7');
  assertStringIncludes(out, 'Indexed versions: v14.3.0, v15.1.0');
  assertStringIncludes(out, 'NextResponse.redirect');

  await lookupDocs('Next.js', 'Middleware redirect when signed out', deps);
  assertEquals(calls.length, 2, 'the same question is answered from the cache');

  // A Context7 id skips the search; the version is passed without a leading v.
  await lookupDocs('/vercel/next.js', 'route handlers', deps, { version: 'v14.3.0' });
  assertEquals(calls.at(-1)!.searchParams.get('version'), '14.3.0');
  assertEquals(calls.length, 3);
});

Deno.test('lookupDocs: long docs are cut at a snippet; errors tell the agent to use web search', async () => {
  clearDocsCache();
  const long = Array.from({ length: 50 }, (_, i) => `### Snippet ${i}\n${'x'.repeat(200)}`).join('\n');
  const out = await lookupDocs('react', 'hooks', { env: env(), fetchImpl: context7([], { context: () => new Response(long) }) }, { maxChars: 2_000 });
  assert(out.length < 2_400);
  assertStringIncludes(out, 'more documentation was cut');

  clearDocsCache();
  const quota = context7([], { search: () => Response.json({ error: 'rate_limit_exceeded' }, { status: 429 }) });
  const err = await assertRejects(() => lookupDocs('react', 'hooks', { env: env(), fetchImpl: quota }), DocsError);
  assertStringIncludes(err.message, 'Use web_search');

  const none = await lookupDocs('nothing-like-this', 'x', { env: env(), fetchImpl: context7([], { search: () => Response.json({ results: [] }) }) });
  assertStringIncludes(none, 'has no documentation');
  const noPassages = await lookupDocs('react', 'zzz', {
    env: env(), fetchImpl: context7([], { context: () => Response.json({ error: 'no_relevant_snippets' }, { status: 404 }) }),
  });
  assertStringIncludes(noPassages, 'no passages about that');
});

Deno.test('pickLibrary and the key check', () => {
  assertEquals(pickLibrary([{ id: '/a/b', title: 'Other' }, { id: '/c/react', title: 'React' }], 'react')?.id, '/c/react');
  assertEquals(pickLibrary([], 'react'), undefined);
  assert(docsLookupConfigured(env()));
  assert(!docsLookupConfigured(env({})));
  assert(!docsLookupConfigured(env({ CONTEXT7_API_KEY: 'sk-wrong' })));
});

Deno.test('ARO Code gets lookup_docs only when the key is set, and at most 5 per run', async () => {
  clearDocsCache();
  const repo = fakeRepo({ 'package.json': '{"dependencies":{"next":"14.3.0"}}' });
  const ask = (q: string) => ({ name: 'lookup_docs', args: { library: '/vercel/next.js', question: q, version: '14.3.0' } });
  const model = scriptedModel([
    { calls: [ask('middleware')] },
    { calls: [ask('q2'), ask('q3'), ask('q4'), ask('q5'), ask('q6')] },
    { text: 'Middleware uses NextResponse.redirect (Next.js 14.3 docs).' },
  ]);
  const calls: URL[] = [];
  const docs = context7(calls);
  const github = githubFetch(repo, model.handler);
  const fetchImpl = ((input: string | URL, init?: RequestInit) =>
    String(input).startsWith('https://context7.com') ? docs(input, init) : github(String(input), init)) as typeof fetch;

  const out = await events(await handleRequest(request({ ...base, message: 'how do I redirect signed-out users in middleware?' }), {
    verify, fetchImpl, env: env(),
  }));
  assertEquals(out.at(-1), { type: 'done', status: 'completed' });
  const offered = model.seen[0].tools.map((t: any) => t.function.name);
  assert(offered.includes('lookup_docs'));
  assertStringIncludes(model.seen[0].messages[0].content, 'call lookup_docs');
  const results = model.seen[2].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
  assertStringIncludes(results[0], 'NextResponse.redirect');
  assertStringIncludes(results.at(-1), 'already looked up documentation 5 times');
  assertEquals(calls.filter((c) => c.pathname === '/api/v2/context').length, 5);

  // No key: the tool isn't offered.
  const plain = scriptedModel([{ text: 'ok' }]);
  await events(await handleRequest(request({ ...base, message: 'hi' }), { verify, fetchImpl: githubFetch(repo, plain.handler), env: env({}) }));
  assert(!plain.seen[0].tools.some((t: any) => t.function.name === 'lookup_docs'));
  assert(!plain.seen[0].messages[0].content.includes('lookup_docs ('));
});
