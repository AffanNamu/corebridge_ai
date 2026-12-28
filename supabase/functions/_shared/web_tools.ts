// The web and exact sums for the Workspace, as ARO Code has them (docs/SHARED_INTELLIGENCE.md).
//
// The Workspace reads from the user's connected accounts. A page that tries to trick ARO could have it "open" an address
// with private text in it, so read_webpage opens only addresses the user gave or a web search returned, never one that
// came from anywhere else.

import type { ToolDefinition } from './llm/tool_chat.ts';
import { readPage, type WebDeps, webSearch } from './web.ts';

export const WEB_TOOLS: ToolDefinition[] = [
  {
    name: 'web_search',
    description: 'Search the internet for facts you need or the user asks for: how a program works, current versions, sizes and prices of real things. Never put private data of the user in the query. ' +
      'Returns titles, URLs and snippets.',
    parameters: { type: 'object', properties: { query: { type: 'string', minLength: 2, maxLength: 300 } }, required: ['query'], additionalProperties: false },
  },
  {
    name: 'read_webpage',
    description: 'Read the text of a public web page: a result of web_search, or an address the user gave.',
    parameters: { type: 'object', properties: { url: { type: 'string', maxLength: 2000 } }, required: ['url'], additionalProperties: false },
  },
];

const bare = (url: string) => url.trim().replace(/[).,;:!?\]>'"]+$/, '').replace(/#.*$/, '').replace(/\/$/, '');
const URLS = /https?:\/\/[^\s<>"'`\])]+/gi;

/** The addresses that may be opened: the user's own, and those web searches returned. */
export function knownAddresses(userTexts: string[], searches: string[]): Set<string> {
  return new Set([...userTexts, ...searches].flatMap((t) => (t.match(URLS) ?? []).map(bare)));
}

export async function runWebTool(name: string, args: Record<string, unknown>, web: WebDeps, known: Set<string>): Promise<string> {
  if (name === 'web_search') {
    const query = String(args.query ?? '').trim().slice(0, 300);
    if (query.length < 2) throw new Error('Write what to search for.');
    const { provider, results } = await webSearch(query, web, 6);
    if (!results.length) return `No web results for "${query}" (${provider}).`;
    return results.map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}`).join('\n\n') +
      '\n\nRead the most relevant one with read_webpage before you rely on it, and name the addresses you used.';
  }
  const url = String(args.url ?? '').trim();
  const asked = /^www\./i.test(url) ? `https://${url}` : url;
  if (!known.has(bare(asked))) throw new Error('Not opened: only addresses the user gave or web_search returned are opened here. Search for the page, or ask the user for its address.');
  const page = await readPage(asked, web, 10_000);
  return `${page.title}\n${page.url}\n\n${page.text || '(no readable text)'}`;
}
