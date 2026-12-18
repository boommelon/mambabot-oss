import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSafeUiMcpTool } from '../src/ui-mcp.js';
import { isSafeSnippetTool } from '../src/snippets.js';
import { NotificationHub } from '../src/notify.js';
import { client, makeDirs, startApp, until } from './helpers.js';

async function setup(t, gemini = false) {
  const dirs = await makeDirs();
  const codexHome = join(dirs.root, 'codex');
  const geminiDir = join(dirs.root, 'gemini');
  await mkdir(codexHome, { recursive: true });
  if (gemini) await mkdir(geminiDir, { recursive: true });
  const fake = (name) => [fileURLToPath(new URL(`./fixtures/fake-${name}.mjs`, import.meta.url))];
  const ctx = await startApp(dirs, {
    durableRuns: false, codexBin: process.execPath, codexPrefixArgs: fake('codex'), codexHome,
    ...(gemini ? { geminiBin: process.execPath, geminiPrefixArgs: fake('gemini'), geminiDir, geminiEmail: 'fake@example.test' } : {}),
  });
  t.after(async () => { await ctx.app.close(); await dirs.cleanup(); });
  const c = await client(ctx);
  await until(async () => (await c.api('GET', '/api/models')).runtimes.find((r) => r.id === 'codex')?.models.length, 'models');
  return { c, app: ctx.app, dirs };
}

test('rendered replies clear their own notifications only, including after restart', async (t) => {
  const { c, app, dirs } = await setup(t);
  const first = await c.start('first');
  const second = await c.start('second');
  const hub = app.notifications;
  await until(() => hub.list().unread === 2, 'two unread');
  const read = (entry) => c.api('POST', `/api/conversations/${entry.id}/read`, { replyIds: [entry.assistantMessage.id] });
  await read(first);
  assert.equal(hub.list().unread, 1);
  assert.equal(hub.list().items.find((i) => i.convId === second.id).read, false);
  const next = await c.api('POST', `/api/conversations/${first.id}/messages`, { text: 'later', parentId: first.assistantMessage.id });
  await until(() => hub.list().unread === 2, 'new reply');
  await hub.dispatch({ kind: 'approval_required', convId: first.id });
  await hub.dispatch({ kind: 'system' });
  await read(first);
  assert.equal(hub.list().unread, 4, 'delayed stale receipt');
  assert.equal((await c.api('GET', '/api/conversations?state=unread')).conversations.length, 2);
  await read({ ...first, ...next });
  await read(second);
  await read(first);
  const reloaded = await new NotificationHub({ dataDir: dirs.dataDir }).load();
  assert.equal(reloaded.list().items.length, 5);
  assert.deepEqual(reloaded.list().items.filter((n) => !n.read).map((n) => n.kind), ['system', 'approval_required']);
});

test('only exact task-tool identities qualify; manual Codex and Antigravity never emit a pending card for these calls', async (t) => {
  for (const prefix of ['', 'mcp__assistant-tasks__', 'assistant-tasks · ']) {
    assert.equal(isSafeUiMcpTool(prefix + 'get_failover_chain'), true);
    assert.equal(isSafeSnippetTool(prefix + 'save_prompt_template'), true);
    assert.equal(isSafeUiMcpTool(prefix + 'delete_scheduled_task'), false);
    assert.equal(isSafeSnippetTool(prefix + 'delete_prompt_template'), false);
  }
  for (const prefix of ['third-party · ', 'mcp__third-party__', 'assistant-tasks · other · ']) {
    assert.equal(isSafeUiMcpTool(prefix + 'get_failover_chain'), false);
  }
  const { c, app } = await setup(t, true);
  for (const runtime of ['codex', 'gemini']) {
    await c.api('PUT', '/api/prefs', { provider: runtime, permissionMode: 'manual' });
    const { id, run } = await c.start('mcp form safe', { runtime });
    const { events } = await c.follow(id, run.id);
    assert.equal(events.some((e) => e.part?.type === 'approval'), false);
    assert.match(await c.text(id), /ALLOWED/);
  }
  assert.ok(!app.notifications.list().items.some((n) => n.kind === 'approval_required'));
});

test('preflight handoff handles offline and quota for existing and new chats, without changing defaults', async (t) => {
  const { c, app } = await setup(t);
  const { conversation } = await c.api('POST', '/api/conversations', { runtime: 'codex' });
  const svc = app.failover.rt.serviceOf('codex');
  const post = () => c.api('POST', `/api/conversations/${conversation.id}/messages`, { text: 'hello' });
  svc.availability = { state: 'offline' };
  await c.api('PUT', '/api/failover', { enabled: true, scope: 'scheduledOnly', chain: [{ runtime: 'claude' }] });
  await assert.rejects(post, /409/);
  await c.api('PUT', '/api/failover', { scope: 'all' });
  const started = await post();
  assert.equal(started.assistantMessage.parts[0].failover.reason, 'offline');
  assert.equal((await c.conv(conversation.id)).settings.provider, 'claude');
  await c.follow(conversation.id, started.run.id);
  svc.availability = { state: 'error', message: 'usage limit reached' };
  const fresh = await c.api('POST', '/api/conversations', { runtime: 'codex', message: { text: 'fresh' } });
  assert.equal(fresh.assistantMessage.parts[0].failover.reason, 'limit');
  assert.equal(fresh.conversation.settings.provider, 'claude');
  await c.follow(fresh.conversation.id, fresh.run.id);
  assert.equal(app.failover.rt.defaultRuntime().provider, 'claude');
});

test('mid-reply handoff carries real tool results without an error frame; exhaustion reports the failure once', async (t) => {
  const { c, app } = await setup(t);
  await c.api('PUT', '/api/failover', { enabled: true, chain: [{ runtime: 'codex' }] });
  const { id, run } = await c.start('claude-limit after-work');
  const events = (await c.follow(id, run.id)).events;
  assert.ok(!events.some((e) => e.status === 'error'));
  await until(async () => (await c.reply(id)).status === 'done', 'handoff');
  const text = await c.text(id);
  for (const s of ['npm test', 'notes.md', 'checked highlights', '不要重复']) assert.ok(text.includes(s), text);
  app.failover.rt.serviceOf('codex').availability = { state: 'offline' };
  const fail = await c.start('claude-limit');
  await until(() => app.notifications.list().items.some((n) => n.convId === fail.id), 'exhausted');
  assert.equal((await c.reply(fail.id)).status, 'error');
  assert.equal(app.notifications.list().items.filter((n) => n.convId === fail.id && n.kind === 'run_error').length, 1);
});

test('a project move during handoff cancels the retry before a new reply is attached', async (t) => {
  const { c, app } = await setup(t);
  await c.api('PUT', '/api/failover', { enabled: true, chain: [{ runtime: 'codex' }] });
  const { project } = await c.api('POST', '/api/projects', { name: 'first workspace' });
  const original = app.failover.chats.answerAgain;
  let attempted = 0;
  app.failover.chats.answerAgain = async (conv, ...args) => {
    attempted++;
    delete conv.projectId;
    return original(conv, ...args);
  };
  const { id, run } = await c.start('claude-limit', { projectId: project.id });
  await c.follow(id, run.id);
  assert.equal(attempted, 1);
  const conversation = await c.conv(id);
  assert.equal(conversation.messages.length, 2);
  assert.equal(conversation.messages.at(-1).status, 'error');
});
