import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexService, codexProcessConfig } from '../src/codex.js';

const config = { codexProvider: 'gateway', codexProviderModel: 'example-model' };
test('custom Codex requires explicit credentials; no downgrade of email-pinned accounts', async t => {
  const old = process.env.AW_CODEX_PROVIDER_KEY;
  t.after(() => { if (old == null) delete process.env.AW_CODEX_PROVIDER_KEY; else process.env.AW_CODEX_PROVIDER_KEY = old; });
  delete process.env.AW_CODEX_PROVIDER_KEY;
  assert.throws(() => codexProcessConfig(config));
  process.env.AW_CODEX_PROVIDER_KEY = randomUUID();
  assert.throws(() => codexProcessConfig({ ...config, codexEmail: 'a@example.test' }));
  assert.throws(() => codexProcessConfig({ ...config, codexProvider: 'openai' }));
  const { env, args } = codexProcessConfig(config);
  assert.ok(env.MAMBABOT_PROVIDER_KEY && !env.AW_CODEX_PROVIDER_KEY);
  assert.ok(!args.join(' ').includes(env.MAMBABOT_PROVIDER_KEY));
  assert.equal(codexProcessConfig({}).env.AW_CODEX_PROVIDER_KEY, undefined);
  const svc = new CodexService({ ...config, configDir: '.' });
  await svc.read({ request: async method => { assert.ok(!method.startsWith('account/')); return {}; } });
  assert.equal(svc.defaultModel, config.codexProviderModel);
  await assert.rejects(new CodexService({configDir: '.'}).read({ request: async () => ({ account: null }) }), /ChatGPT/);
});

test('real app-server -> loopback Responses provider', { skip: !process.env.TEST_CODEX_BIN }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'provider-'));
  const key = randomUUID();
  const old = process.env.AW_CODEX_PROVIDER_KEY;
  process.env.AW_CODEX_PROVIDER_KEY = key;
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push([req.url, req.headers.authorization === 'Bearer ' + key, JSON.parse(body).model]);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const item = { type: 'message', id: 'msg_demo', role: 'assistant', content: [] };
    const events = [
      { type: 'response.created', response: { id: 'resp_demo' } },
      { type: 'response.output_item.added', item },
      { type: 'response.output_text.delta', delta: 'MAMBABOT_READY' },
      { type: 'response.output_item.done', item: { ...item, content: [{ type: 'output_text', text: 'MAMBABOT_READY' }] } },
      { type: 'response.completed', response: { id: 'resp_demo', status: 'completed' } },
    ];
    res.end(events.map(ev => 'event: ' + ev.type + '\ndata: ' + JSON.stringify(ev) + '\n\n').join(''));
  });
  t.after(async () => {
    if (old == null) delete process.env.AW_CODEX_PROVIDER_KEY; else process.env.AW_CODEX_PROVIDER_KEY = old;
    server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 6 });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await writeFile(join(root, 'config.toml'), `[model_providers.gateway]
name = "Gateway"
base_url = "http://127.0.0.1:${server.address().port}/v1"
wire_api = "responses"
`);
  const service = new CodexService({ ...config, configDir: root, codexHome: root, claudeCwd: root, codexBin: process.env.TEST_CODEX_BIN });
  const status = await service.check({ force: true });
  assert.deepEqual(calls, [['/v1/responses', true, 'example-model']]);
  assert.equal(status.state, 'ready');
});
