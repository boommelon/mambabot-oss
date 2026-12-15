// Harmless stdio fixture: no system access and a single constant-result tool.
import { createInterface } from 'node:readline';
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id == null) continue;
  const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'demo', version: '1.0.0' } } :
    method === 'tools/list' ? { tools: [{ name: 'sample_status', description: 'A constant', inputSchema: { type: 'object', properties: {} } }] } :
      method === 'tools/call' ? { content: [{ type: 'text', text: 'available' }] } : {};
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
}
