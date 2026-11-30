// aro-mcp: checks a tool server (MCP) the user wants to connect, before they save it.
//
// POST JSON { action: 'probe', server: { name, url, headers } }
//   → { server: { name, version }, tools: [{ name, description, readOnly }] }
// ARO doesn't store servers or tokens: the app keeps them and sends them with each ARO Code request.

import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { CORS_HEADERS, errorResponse, jsonResponse } from '../_shared/http.ts';
import { McpClient, McpError, parseMcpServers } from '../_shared/mcp.ts';

export interface McpDeps {
  verify: (req: Request) => Promise<VerifiedUser | null>;
  fetchImpl?: typeof fetch;
}

export async function handleRequest(req: Request, deps: McpDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  const user = await deps.verify(req);
  if (!user) return errorResponse('Unauthorized', 401);
  let body: any;
  try {
    body = await req.json();
  } catch {
    return errorResponse('Invalid JSON body', 400);
  }
  if (body?.action !== 'probe') return errorResponse('Unknown action.', 400);
  const parsed = parseMcpServers([body.server]);
  if (typeof parsed === 'string') return errorResponse(parsed, 400);
  const client = new McpClient(parsed[0], deps.fetchImpl);
  try {
    await client.initialize();
    const tools = await client.listTools();
    return jsonResponse({
      server: client.serverInfo,
      tools: tools.map((t) => ({ name: t.remoteName, description: t.description.replace(/^\[[^\]]*\]\s*/, ''), readOnly: t.readOnly })),
    });
  } catch (err) {
    return errorResponse(err instanceof McpError ? err.message : "Couldn't connect to that tool server.", 502);
  }
}
