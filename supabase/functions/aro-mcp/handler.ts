// aro-mcp: checks a tool server (MCP) the user wants to connect, before they save it. Kept for older app versions;
// newer ones use aro-connect (mcp_probe, mcp_add), which also keeps the server on ARO's side (docs/ARO_CONNECT.md).
//
// POST JSON { action: 'probe', server: { name, url, headers } }
//   → { server: { name, version }, protocol, tools: [{ name, description, readOnly, cls, flag }] }
// readOnly: ARO's name rules suggest the tool only reads (the server's own label is never trusted alone).

import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { CORS_HEADERS, errorResponse, jsonResponse } from '../_shared/http.ts';
import { McpClient, McpError, parseMcpServers, serverSecrets } from '../_shared/mcp.ts';
import type { Resolver } from '../_shared/connect/net.ts';
import { redact } from '../_shared/integrations/errors.ts';
import { dynamicAccess } from '../_shared/connect/dynamic.ts';

export interface McpDeps {
  verify: (req: Request) => Promise<VerifiedUser | null>;
  fetchImpl?: typeof fetch;
  resolveDns?: Resolver;
  env?: (name: string) => string | undefined;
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
  const dyn = dynamicAccess(deps.env ?? ((n: string) => Deno.env.get(n)), user.uid);
  if (!dyn.mcp(parsed[0].url)) return errorResponse(dyn.message, 403);
  const client = new McpClient(parsed[0], { fetchImpl: deps.fetchImpl, resolve: deps.resolveDns });
  try {
    await client.initialize();
    const tools = await client.listTools();
    return jsonResponse({
      server: client.serverInfo,
      protocol: client.protocol,
      tools: tools.map((t) => ({
        name: t.remoteName, description: t.description, readOnly: t.classification.suggestRead, cls: t.classification.cls, flag: t.flag,
      })),
    });
  } catch (err) {
    return errorResponse(redact(err instanceof McpError ? err.message : "Couldn't connect to that tool server.", serverSecrets(parsed[0])), 502);
  }
}
