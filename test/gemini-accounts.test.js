import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeJsonAtomic } from '../src/fsutil.js';
import { finalStatus, login, makeDirs, readEvents, request, startApp, until } from './helpers.js';

const fixture = fileURLToPath(new URL('./fixtures/fake-gemini.mjs', import.meta.url));
const token = (dir, email) => writeJsonAtomic(join(dir, 'antigravity-cli', 'antigravity-oauth-token'), { access_token: 't', id_token_email: email });

async function boot() {
  const dirs = await makeDirs();
  const primary = join(dirs.root, 'agy');
  const profiles = `${primary}-profiles`;
  await token(primary, 'main@example.test');
  return { dirs, primary, profiles };
}

test('Antigravity accounts are discovered from disk: primary stays `gemini`, others appear without config or restart', async () => {
  const { dirs, primary, profiles } = await boot();
  await token(join(profiles, 'p-old'), 'second@example.test');
  await token(join(profiles, 'p-same'), 'main@example.test'); // same Google account twice: shown once
  const ctx = await startApp(dirs, { geminiBin: process.execPath, geminiPrefixArgs: [fixture], geminiDir: primary });
  try {
    const cookie = await login(ctx.port, ctx.password);
    const api = (method, path, body) => request(ctx.port, method, path, { body, cookie });
    let list = (await api('GET', '/api/gemini-accounts')).json.accounts;
    assert.deepEqual(list.map((a) => [a.id, a.name, a.primary]), [['', 'main', true], [join(profiles, 'p-old'), 'second', false]]);

    const rts = (await api('GET', '/api/models')).json.runtimes.filter((r) => r.provider === 'gemini');
    assert.deepEqual(rts.map((r) => r.id), ['gemini', `gemini:${join(profiles, 'p-old')}`], 'the primary keeps its old runtime id');

    // A profile signed in outside the page shows up on the next listing.
    await token(join(profiles, 'p-new'), 'third@example.test');
    await new Promise((r) => setTimeout(r, 5100));
    list = (await api('GET', '/api/gemini-accounts')).json.accounts;
    assert.deepEqual(list.map((a) => a.email), ['main@example.test', 'second@example.test', 'third@example.test']);

    // Picking the primary again for new chats works with its empty id.
    assert.equal((await api('PUT', '/api/prefs', { geminiAccount: join(profiles, 'p-old') })).status, 200);
    assert.equal((await api('GET', '/api/gemini-accounts')).json.accounts.find((a) => a.active).email, 'second@example.test');
    assert.equal((await api('PUT', '/api/prefs', { geminiAccount: '' })).status, 200);
    assert.equal((await api('GET', '/api/gemini-accounts')).json.accounts.find((a) => a.active).email, 'main@example.test');

    // A chat on the added account runs in that profile.
    const conv = (await api('POST', '/api/conversations', { runtime: `gemini:${join(profiles, 'p-old')}` })).json.conversation.id;
    const turn = await api('POST', `/api/conversations/${conv}/messages`, { text: 'hi' });
    assert.equal(turn.status, 201, turn.text);
    const evs = await readEvents(ctx.port, `/api/conversations/${conv}/events?run=${turn.json.run.id}&after=0`, cookie);
    assert.equal(finalStatus(evs.events), 'done');
    assert.ok(existsSync(join(profiles, 'p-old', 'fake-acp-sessions.json')) || existsSync(join(profiles, 'p-old', '.agy-home')));
  } finally {
    await ctx.app.close();
    await dirs.cleanup();
  }
});

test('in-app Antigravity sign-in: URL, code, new account in the picker; bad code and duplicates leave nothing behind', async () => {
  const { dirs, primary, profiles } = await boot();
  const ctx = await startApp(dirs, { geminiBin: process.execPath, geminiPrefixArgs: [fixture], geminiDir: primary });
  const prevEmail = process.env.FAKE_AGY_LOGIN_EMAIL;
  try {
    const cookie = await login(ctx.port, ctx.password);
    const api = (method, path, body) => request(ctx.port, method, path, { body, cookie });
    const loginState = async () => (await api('GET', '/api/gemini-accounts')).json.login;
    const startLogin = async () => {
      const r = await api('POST', '/api/gemini-accounts/login', { action: 'start' });
      assert.equal(r.status, 200, r.text);
      await until(async () => (await loginState()).phase === 'awaiting_code', 'sign-in URL');
      const v = await loginState();
      assert.match(v.url, /^https:\/\/accounts\.google\.com\//);
      return v;
    };
    assert.equal((await api('GET', '/api/models')).json.serverFeatures.geminiLogin, true);

    // Wrong code: the sign-in fails and its profile is removed.
    await startLogin();
    await api('POST', '/api/gemini-accounts/login', { action: 'code', code: 'bad' });
    await until(async () => (await loginState()).phase === 'failed', 'failed sign-in');
    assert.match((await loginState()).message, /invalid authorization code/);
    assert.deepEqual(await readdir(profiles).catch(() => []), []);

    // Right code: the account is listed at once.
    process.env.FAKE_AGY_LOGIN_EMAIL = 'added@example.test';
    await startLogin();
    assert.equal((await api('POST', '/api/gemini-accounts/login', { action: 'code', code: 'line1\nline2' })).status, 400);
    await api('POST', '/api/gemini-accounts/login', { action: 'code', code: 'good-code' });
    await until(async () => (await loginState()).phase === 'done', 'finished sign-in');
    assert.equal((await loginState()).email, 'added@example.test');
    const rts = (await api('GET', '/api/models')).json.runtimes.filter((r) => r.provider === 'gemini');
    assert.deepEqual(rts.map((r) => r.name), ['Antigravity · main', 'Antigravity · added']);

    // The same Google account again: reported, and the extra profile removed.
    await startLogin();
    await api('POST', '/api/gemini-accounts/login', { action: 'code', code: 'good-code' });
    await until(async () => (await loginState()).phase === 'done', 'duplicate sign-in');
    assert.match((await loginState()).message, /已经在列表里/);
    assert.equal((await readdir(profiles)).length, 1);

    // Cancel stops the CLI and removes the half-made profile.
    await startLogin();
    assert.equal((await api('POST', '/api/gemini-accounts/login', { action: 'cancel' })).json.login.phase, 'idle');
    assert.equal((await readdir(profiles)).length, 1);
  } finally {
    if (prevEmail === undefined) delete process.env.FAKE_AGY_LOGIN_EMAIL; else process.env.FAKE_AGY_LOGIN_EMAIL = prevEmail;
    await ctx.app.close();
    await dirs.cleanup();
  }
});

test('sign-in flow guards: concurrent starts share one CLI, split output waits for the whole URL, configured duplicates stay', async () => {
  const { GeminiLogin } = await import('../src/gemini-accounts.js');
  const { dirs, primary } = await boot();
  try {
    let adopted = 0;
    const flow = new GeminiLogin({ geminiBin: process.execPath, geminiPrefixArgs: [fixture], geminiDir: primary, geminiFlavor: 'agy' }, {
      onSignedIn: async () => { adopted += 1; return { email: 'x@example.test' }; }, log: { warn() {} },
    });
    const [a, b] = await Promise.all([flow.start(), flow.start()]);
    assert.ok(['starting', 'awaiting_code'].includes(a.phase) && ['starting', 'awaiting_code'].includes(b.phase));
    await until(() => flow.view().phase === 'awaiting_code', 'url');
    assert.match(flow.view().url, /state=x$/, 'the URL is taken only once complete');
    assert.equal((await readdir(`${primary}-profiles`)).length, 1, 'one profile, one CLI');
    flow.submitCode('good-code');
    await until(() => flow.view().phase === 'done', 'done');
    assert.equal(adopted, 1);
  } finally {
    await dirs.cleanup();
  }
});
