// A tiny stdio MCP server for tests: tools "look" (read-only), "make" (changes something) and "shot" (a picture).
import { createInterface } from 'node:readline';

const rl = createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
console.error('fake server starting'); // logs go to stderr, as MCP asks
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } });
  } else if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools: [
      { name: 'look', description: 'Looks', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
      { name: 'make', description: 'Makes a cube', inputSchema: { type: 'object', properties: { size: { type: 'number' } } } },
      { name: 'shot', description: 'A picture', inputSchema: { type: 'object', properties: {} } },
    ] } });
  } else if (msg.method === 'tools/call') {
    const { name, arguments: args } = msg.params;
    if (name === 'make') send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: `made a cube of size ${args.size}` }] } });
    else if (name === 'shot') send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }] } });
    else if (name === 'crash') process.exit(3);
    else send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'a scene with 1 object' }] } });
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'no' } });
  }
});
