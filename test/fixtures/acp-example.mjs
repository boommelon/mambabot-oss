// Standalone offline reference agent. No shell, filesystem, network, login or model.
import { createInterface } from 'node:readline';

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
let restored = false;
let model = 'small';
let turn;
function emit(payload) {
  const frame = JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n';
  process.stdout.write(frame.slice(0, 3));
  process.stdout.write(frame.slice(3));
}
const reply = (id, result) => emit({ id, result });
const update = (update) => emit({ method: 'session/update', params: { sessionId: 'example', update } });
const text = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const models = { currentModelId: model, availableModels: ['small', 'large'].map((modelId) => ({ modelId, name: modelId })) };
const ask = (id) => emit({ id, method: 'session/request_permission', params: {
  sessionId: 'example', options: [{ kind: 'reject_once', optionId: 'deny' }, { kind: 'allow_once', optionId: 'yes' }],
  toolCall: { toolCallId: 'sample', title: 'Sample', kind: 'other' },
} });

for await (const line of lines) {
  const { method, id, params, result } = JSON.parse(line);
  if (id === 'deny-live') {
    text(result?.outcome?.optionId === 'deny' ? 'denied' : 'unexpected');
    reply(turn, { stopReason: 'end_turn' });
    continue;
  }
  switch (method) {
    case 'initialize':
      reply(id, {
        protocolVersion: 1, agentInfo: { name: 'example', version: '1.2.3' },
        agentCapabilities: { loadSession: true, auth: { status: {} } },
      });
      break;
    case 'auth/status': reply(id, { state: 'not_required' }); break;
    case 'session/new': reply(id, { sessionId: 'example', models }); break;
    case 'session/load':
      restored = params.sessionId === 'example';
      text('history replay');
      ask('deny-replay');
      reply(id, { models });
      break;
    case 'session/set_model': model = params.modelId; reply(id, {}); break;
    case 'session/prompt': {
      turn = id;
      const request = params.prompt.at(-1).text;
      if (request === 'exit') process.exit(2);
      if (request === 'wait') break;
      if (request === 'deny') { ask('deny-live'); break; }
      if (request === 'error') {
        emit({ id, error: { code: -32000, message: 'user@example.invalid', data: { secret: 'sensitive' } } });
        break;
      }
      emit({ method: 'extension/unknown' });
      update({ sessionUpdate: 'tool_call', toolCallId: 'sample', title: 'Sample', kind: 'other', status: 'completed' });
      text((restored ? 'restored' : 'new') + ':' + model);
      reply(id, { stopReason: 'end_turn' });
      break;
    }
    case 'session/cancel': reply(turn, { stopReason: 'cancelled' }); break;
    default: if (method) emit({ id, error: { code: -32601 } });
  }
}
