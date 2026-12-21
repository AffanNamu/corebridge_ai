// Pictures in tool results (ToolResult.images): how each provider receives them, and which models get them.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { compactTranscript } from '../aro-agent/state.ts';
import { type AgentMessage, dropImages, seesImages, toAnthropicMessages, toOpenAIMessages, withoutImages } from '../_shared/llm/tool_chat.ts';

const IMG = { mimeType: 'image/png', data: 'iVBORw0KGgo=' };
const transcript = (): AgentMessage[] => [
  { role: 'user', text: 'Make a chair' },
  { role: 'assistant', text: '', toolCalls: [{ id: 't1', name: 'cloud_blender', args: {} }] },
  { role: 'tool', results: [{ id: 't1', name: 'cloud_blender', content: 'Built "Chair".', images: [IMG, IMG] }] },
];

Deno.test('Anthropic: the pictures go inside the tool result, after its text', () => {
  const msgs = toAnthropicMessages(transcript()) as any[];
  const result = msgs[2].content[0];
  assertEquals(result.type, 'tool_result');
  assertEquals(result.content[0].type, 'text');
  assert(result.content[0].text.startsWith('Built "Chair".'));
  assertEquals(result.content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: IMG.data } });
  assertEquals(result.content.length, 3);
});

Deno.test('Chat Completions: tool messages stay text; one user message after them carries the pictures', () => {
  const msgs = toOpenAIMessages('sys', transcript()) as any[];
  assertEquals(msgs.map((m) => m.role), ['system', 'user', 'assistant', 'tool', 'user']);
  assertEquals(msgs[3].content, 'Built "Chair".');
  assertEquals(msgs[4].content.filter((p: any) => p.type === 'image_url').length, 2);
  assertEquals(msgs[4].content[1].image_url.url, `data:image/png;base64,${IMG.data}`);
  // No pictures: no extra message.
  assertEquals((toOpenAIMessages('sys', withoutImages(transcript())) as any[]).length, 4);
});

Deno.test('which models read images', () => {
  const e = (provider: any, model: string, kind: any = 'openai') => seesImages({ provider, model, kind });
  assert(e('claude', 'claude-sonnet-5-5', 'anthropic'));
  assert(e('openai', 'gpt-4.1'));
  assert(!e('openai', 'gpt-3.5-turbo'));
  assert(e('gemini', 'gemini-2.5-flash'));
  assert(e('qwen', 'qwen-vl-max'));
  assert(!e('qwen', 'qwen-plus'));
  assert(!e('aro', 'aro-1.5'), 'ARO 1.5 reads text only (ARO Vision reads pictures for it)');
});

Deno.test('pictures are dropped before saving, and never count against the text budget', () => {
  const t = transcript();
  const copy = withoutImages(t);
  assert(!JSON.stringify(copy).includes(IMG.data));
  assert(JSON.stringify(t).includes(IMG.data), 'withoutImages leaves the live transcript alone');
  const big = [{ ...t[2], results: [{ ...(t[2] as any).results[0], images: [{ mimeType: 'image/png', data: 'x'.repeat(400_000) }] }] }] as AgentMessage[];
  assertEquals(compactTranscript([t[0], t[1], ...big], 250_000).length, 3, 'a large picture does not push out text');
  dropImages(t);
  assert(!JSON.stringify(t).includes(IMG.data));
});
