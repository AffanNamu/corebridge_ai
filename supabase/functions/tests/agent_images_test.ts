import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../aro-agent/handler.ts';
import { parseUserImages } from '../_shared/vision/agent.ts';
import { readSseData } from '../_shared/http.ts';
import { scriptedModel } from './agent_harness.ts';
import { dropImages, toAnthropicMessages, toOpenAIMessages, withoutImages, type AgentMessage } from '../_shared/llm/tool_chat.ts';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function githubFetch(onModel: (body: any) => any) {
  return (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (url.hostname !== 'api.github.com') return Response.json(onModel(body));
    const path = url.pathname.replace('/repos/acme/app', '');
    if (path === '') return Response.json({ default_branch: 'main', private: true, permissions: { push: true } });
    if (path.startsWith('/git/ref/heads/')) return Response.json({ object: { sha: 'c0' } });
    if (path.startsWith('/git/trees/')) return Response.json({ tree: [{ path: 'README.md', mode: '100644', type: 'blob', sha: 'x' }], truncated: false });
    return Response.json({ message: 'unhandled' }, { status: 500 });
  }) as typeof fetch;
}

function request(body: unknown): Request {
  return new Request('http://localhost/aro-agent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer firebase' },
    body: JSON.stringify(body),
  });
}

async function events(response: Response): Promise<any[]> {
  const out: any[] = [];
  for await (const payload of readSseData(response.body!)) {
    if (payload !== '[DONE]') out.push(JSON.parse(payload));
  }
  return out;
}

const verify = () => Promise.resolve({ uid: 'u1' });
const base = {
  provider: 'openai',
  model: 'gpt-4o',
  apiKey: 'sk-test',
  githubToken: 'github_pat_test',
  repo: { owner: 'acme', name: 'app' },
};

Deno.test('pictures are checked: type, size, count and encoding', () => {
  assertEquals(parseUserImages(undefined), []);
  assertEquals(parseUserImages([{ mimeType: 'image/PNG', data: `data:image/png;base64,${PNG}` }]), [{ mimeType: 'image/png', data: PNG }]);
  assertStringIncludes(String(parseUserImages('x')), 'list');
  assertStringIncludes(String(parseUserImages([{ mimeType: 'application/pdf', data: PNG }])), 'PNG, JPEG');
  assertStringIncludes(String(parseUserImages([{ mimeType: 'image/png', data: 'not base64!' }])), 'could not be read');
  assertStringIncludes(String(parseUserImages(Array(5).fill({ mimeType: 'image/png', data: PNG }))), 'at most 4');
  assertStringIncludes(String(parseUserImages([{ mimeType: 'image/png', data: 'A'.repeat(4_000_001) }])), 'too large');
});

Deno.test('a picture reaches a model that sees images, and is not kept in the saved state', async () => {
  const model = scriptedModel([{ text: 'The screenshot shows a login form with a broken button.' }]);
  const res = await handleRequest(
    request({ ...base, message: 'What is wrong in this screenshot?', images: [{ mimeType: 'image/png', data: PNG }] }),
    { verify, fetchImpl: githubFetch(model.handler) },
  );
  assertEquals(res.status, 200);
  const out = await events(res);
  assertEquals(out.at(-1), { type: 'done', status: 'completed' });

  const user = model.seen[0].messages.find((m: any) => m.role === 'user' && Array.isArray(m.content));
  assert(user, 'the user message carries the picture');
  const image = user.content.find((part: any) => part.type === 'image_url');
  assertEquals(image.image_url.url, `data:image/png;base64,${PNG}`);

  const saved = JSON.stringify(out.find((e) => e.type === 'state').state);
  assert(!saved.includes(PNG), 'the picture is not stored');
  assertStringIncludes(saved, '1 picture attached by the user');
});

Deno.test('a text-only model with nobody to read the picture says so, and the model is not asked', async () => {
  const model = scriptedModel([{ text: 'never called' }]);
  const res = await handleRequest(
    request({ ...base, model: 'gpt-3.5-turbo', message: 'Look at this', images: [{ mimeType: 'image/png', data: PNG }] }),
    { verify, fetchImpl: githubFetch((body) => (body ? model.handler(body) : { data: [] })), db: null },
  );
  const out = await events(res);
  assertStringIncludes(out.find((e) => e.type === 'error').message, "can't see pictures");
  assertEquals(out.at(-1).status, 'error');
  assertEquals(model.seen.length, 0);
});

Deno.test('transcript helpers carry pictures to Anthropic and OpenAI and can drop them', () => {
  const transcript: AgentMessage[] = [{ role: 'user', text: 'see', images: [{ mimeType: 'image/jpeg', data: PNG }] }];
  const anthropic = toAnthropicMessages(transcript) as any[];
  assertEquals(anthropic[0].content[1], { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: PNG } });
  const openai = toOpenAIMessages('sys', transcript) as any[];
  assert(JSON.stringify(openai).includes('data:image/jpeg;base64,'));
  assert(!JSON.stringify(withoutImages(transcript)).includes(PNG));
  dropImages(transcript);
  assert(!JSON.stringify(transcript).includes(PNG));
});
