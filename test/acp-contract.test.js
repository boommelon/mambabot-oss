import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { AcpClient } from '../src/acp-client.js';
import { AcpError } from '../src/acp-errors.js';
import { AcpDiagnostics } from '../src/acp-diagnostics.js';
import { replayAcp } from '../src/acp-replay.js';
import { acpModels, selectAcpModel } from '../src/acp-service.js';
import { launchAcp } from '../src/acp-transport.js';
import { ACP_ADAPTERS } from '../src/acp-adapters.js';
import { DurableChild } from '../src/run-link.js';
import { localFailure } from '../src/run-recovery.js';
import { once } from 'node:events';

const fixture = fileURLToPath(new URL('./fixtures/acp-example.mjs', import.meta.url));
const example = { bin: process.execPath, args: [fixture] };
const block = (text) => [{ type: 'text', text }];
const httpMcp = { type: 'http', name: 'example', url: 'https://example.invalid' };

test('host restart remains interrupted without passing CLI stderr to the runner', async () => {
  const child = new DurableChild({ id: 'fixture', link: { connect: () => assert.fail('offline test') } });
  const c = new AcpClient({}, { child });
  const done = once(child, 'close');
  child.onFrame({ op: 'err' }, Buffer.from('MAMBABOT_LOST /sensitive/path'));
  assert.equal(child.transportFailure, undefined);
  child.onFrame({ op: 'fail', text: 'MAMBABOT_GONE\n', code: 255 });
  await done;
  assert.equal(child.transportFailure, 'MAMBABOT_GONE');
  assert.equal(localFailure(child.transportFailure, 'example').status, 'interrupted');
  assert.equal(c.exited, true);
});
function stub(caps, handler = () => ({})) {
  const client = Object.assign(Object.create(AcpClient.prototype), {
    cwd: 'workspace', servers: [httpMcp], calls: [],
    async request(method, params) {
      this.calls.push({ method, params });
      if (method === 'initialize') return { agentCapabilities: caps };
      if (method === 'session/new') return { sessionId: 'fresh' };
      return handler(method, params);
    },
  });
  return client;
}

test('capabilities: choose resume, load, or new with the original ID and authorized MCP only', async () => {
  const resume = { sessionCapabilities: { resume: {} } };
  for (const [caps, expected] of [
    [{ loadSession: true }, 'session/load'], [resume, 'session/resume'],
    [{ ...resume, loadSession: true }, 'session/resume'], [{}, 'session/new'],
  ]) {
    const c = stub(caps);
    const result = await c.open({ resumeSessionId: 'prior' });
    assert.deepEqual(c.calls.map((r) => r.method), ['initialize', expected]);
    assert.equal(c.calls[1].params.cwd, 'workspace');
    assert.deepEqual(c.calls[1].params.mcpServers, [httpMcp]);
    assert.equal(result.sessionId, expected === 'session/new' ? 'fresh' : 'prior');
    assert.equal(c.resumeFallback, expected === 'session/new');
  }
  for (const http of [true, false]) {
    const c = stub({ loadSession: true, mcpCapabilities: { http } });
    c.adapter = example;
    await c.open({ resumeSessionId: 'prior' });
    assert.deepEqual(c.calls[1].params.mcpServers, http ? [httpMcp] : []);
  }
});

test('restore: only expired and unsupported methods may fall back, never auth, permission, unknown or disconnect', async () => {
  for (const [code, kind] of [[-32000, 'auth'], [null, 'denied'], [null, 'disconnected'], [-32700, 'unknown'], [-32800, 'cancelled']]) {
    const c = stub({ loadSession: true }, (method) => { throw new AcpError(method, { code, kind }); });
    await assert.rejects(c.open({ resumeSessionId: 'prior' }), (err) => err.kind === kind);
    assert.equal(c.calls.length, 2);
    assert.equal(c.replaying, false);
  }
  const expired = stub({ loadSession: true }, (method) => { throw new AcpError(method, { code: -32002 }); });
  assert.equal((await expired.open({ resumeSessionId: 'prior' })).sessionId, 'fresh');
  assert.equal(expired.resumeFallback, true);
  const both = stub({ loadSession: true, sessionCapabilities: { resume: {} } }, (method) => {
    if (method === 'session/resume') throw new AcpError(method, { code: -32601 });
    return {};
  });
  assert.equal((await both.open({ resumeSessionId: 'prior' })).sessionId, 'prior');
  assert.deepEqual(both.calls.map((c) => c.method), ['initialize', 'session/resume', 'session/load']);
});

test('stdio: segmented frames, unknown events, replay suppression, denied permission, cancellation and exit', async () => {
  const updates = [];
  let approvals = 0;
  const c = new AcpClient({}, {
    adapter: example, onUpdate: (u) => updates.push(u),
    onRequest: () => { approvals++; return { outcome: { outcome: 'selected', optionId: 'deny' } }; },
  });
  try {
    const session = await c.open({ resumeSessionId: 'example' });
    assert.equal(session.sessionId, 'example');
    assert.deepEqual(updates, []);
    assert.equal(approvals, 0);
    await selectAcpModel(c, session, 'large');
    await c.prompt('example', block('sample'));
    assert.equal(updates[0].sessionUpdate, 'tool_call');
    assert.equal(updates[1].content.text, 'restored:large');
    await c.prompt('example', block('deny'));
    assert.equal(approvals, 1);
    assert.equal(updates.at(-1).content.text, 'denied');
    const waiting = c.prompt('example', block('wait'));
    c.notify('session/cancel', { sessionId: 'example' });
    assert.equal((await waiting).stopReason, 'cancelled');
    await assert.rejects(c.prompt('example', block('exit')), (e) => e.kind === 'disconnected');
  } finally { c.close(); }
});

test('errors: same text different code, different locales, unknown and missing codes, duplicate response, timeout', async () => {
  for (const [code, kind] of [[-32000, 'auth'], [-32601, 'unsupported'], [-32800, 'cancelled'], [-32555, 'unknown'], [undefined, 'unknown']]) {
    for (const message of ['test', '拒绝访问 /private/sample']) {
      let count = 0;
      const c = stub({});
      c.pending = new Map([[1, { method: 'session/load', reject: (e) => {
        count++;
        assert.equal(e.code, code ?? null);
        assert.equal(e.method, 'session/load');
        assert.equal(e.kind, kind);
        assert.doesNotMatch(e.message + JSON.stringify(e), /private|test|sensitive/);
      } }]]);
      const response = JSON.stringify({ id: 1, error: { message, code, data: { token: 'sensitive' } } });
      c.onLine(response);
      c.onLine(response);
      assert.equal(count, 1);
    }
  }
  const c = Object.assign(Object.create(AcpClient.prototype), { serial: 0, pending: new Map(), write() {} });
  await assert.rejects(c.request('initialize', {}, 5), (e) => e.kind === 'timeout' && e.method === 'initialize');
  assert.equal(c.pending.size, 0);
});

test('prompt rejection survives restart without raw protocol payload', async () => {
  const c = new AcpClient({}, { adapter: example });
  try {
    const session = await c.open();
    await assert.rejects(c.prompt(session.sessionId, block('error')), (e) => e.code === -32000 && e.method === 'session/prompt');
    const state = JSON.stringify(c.state());
    assert.doesNotMatch(state, /example.invalid|sensitive/);
    await assert.rejects(stub({}).rejoin(JSON.parse(state)), (e) => e.kind === 'auth');
  } finally { c.close(); }
});

test('auth: only advertised protocol methods, recheck after auth, stop expired before session/new', async () => {
  for (const [type, allowed] of [['terminal', false], ['unknown', false], ['agent', true], [undefined, true]]) {
    const c = stub({}, () => ({ state: 'authenticated' }));
    c.info = { authMethods: [{ type, id: 'trusted' }], agentCapabilities: { auth: { status: {} } } };
    if (allowed) {
      assert.equal(await c.authenticate('trusted'), 'authenticated');
      assert.deepEqual(c.calls.map((x) => x.method), ['authenticate', 'auth/status']);
    } else {
      await assert.rejects(c.authenticate('trusted'));
      assert.equal(c.calls.length, 0);
    }
  }
  const none = stub({});
  assert.equal(await none.authStatus(), 'unknown');
  await assert.rejects(none.authenticate('none'));
  assert.equal(none.calls.length, 0);
  const expired = stub({ auth: { status: {} } }, () => ({ state: 'unauthenticated' }));
  expired.adapter = example;
  await assert.rejects(expired.open(), (e) => e.kind === 'auth');
  assert.deepEqual(expired.calls.map((x) => x.method), ['initialize', 'auth/status']);
});

test('adapter isolation: fixed arguments for local and remote; no host control environment, no inferred bypass', () => {
  const cfg = {};
  const seen = [];
  const start = (bin, args, opts) => seen.push({ bin, args, opts });
  process.env.AW_TEST_EXAMPLE = 'sensitive';
  try {
    for (const adapter of ACP_ADAPTERS) {
      launchAcp(cfg, { adapter, bypass: true, start });
      assert.equal(seen.at(-1).opts.env.AW_TEST_EXAMPLE, undefined);
      launchAcp(cfg, { adapter, remoteSpawn: start, cwd: 'target', bypass: true });
      assert.equal(seen.at(-1).opts.remoteCwd, 'target');
      assert.equal(seen.at(-1).opts.env, undefined);
      for (const call of seen.slice(-2)) {
        assert.equal(call.bin, adapter.bin);
        assert.deepEqual(call.args, adapter.args);
      }
    }
  } finally { delete process.env.AW_TEST_EXAMPLE; }
});

test('negotiated select options: choose only advertised models', async () => {
  const session = { sessionId: 's', configOptions: [{
    category: 'model', type: 'select', id: 'model-id', currentValue: 'a', options: [{ options: [{ value: 'a' }, { value: 'b' }] }],
  }] };
  assert.equal(acpModels(session).models.length, 2);
  const c = stub({});
  await selectAcpModel(c, session, 'b');
  assert.equal(c.calls[0].method, 'session/set_config_option');
  await assert.rejects(selectAcpModel(c, session, 'not-advertised'));
});

test('diagnostics: opt-in, one sample only, no secrets, replay without invoking the captured target', async () => {
  for (const resume of [true, false]) {
    const slot = new AcpDiagnostics();
    assert.equal(slot.claim(true), null);
    slot.start();
    const t = slot.claim(true);
    assert.equal(slot.claim(true), null);
    const sensitive = 'private@example.invalid /home/hidden api_key=EXAMPLE';
    t.begin('initialize')({
      agentInfo: { version: sensitive }, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: resume ? {} : null }, extra: sensitive },
    });
    t.begin(resume ? 'session/resume' : 'session/load')({ sessionId: sensitive });
    assert.equal(t.begin(sensitive), undefined);
    t.begin('session/prompt')(null, new AcpError('session/prompt', { code: -32000, detail: sensitive }));
    const { sample, state } = slot.view();
    assert.equal(state, 'complete');
    assert.doesNotMatch(JSON.stringify(sample), /EXAMPLE|hidden|private|invalid/);
    const good = await replayAcp(sample);
    assert.equal(good.regression, false);
    assert.equal(good.mismatch, false);
    if (!resume) {
      sample.events[1] = { method: 'session/resume', ok: false, code: -32601 };
      const repaired = await replayAcp(sample);
      assert.equal(repaired.mismatch, true);
      assert.deepEqual(repaired.actual, ['session/load']);
    }
    slot.cancel();
    assert.equal(slot.view().sample, null);
  }
  assert.equal((await replayAcp({ command: 'bad' })).state, 'insufficient');
});
