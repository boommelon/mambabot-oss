import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { mkdir, writeFile, realpath } from 'node:fs/promises';
import { CliUpdater, prepareClis } from '../src/cli-updater.js';
import { makeDirs } from './helpers.js';

async function rig(t) {
  const dirs = await makeDirs();
  t.after(dirs.cleanup);
  await mkdir(dirs.configDir);
  const root = join(await realpath(dirs.root), 'managed');
  const cfg = { cliRoot: root, configDir: dirs.configDir, autoCheckServices: false, cliSeeds: { codexBin: '' } };
  const bin = (v) => join(root, 'codex', v, process.platform === 'win32' ? 'codex.exe' : 'codex');
  const old = bin('1.0.0');
  const next = bin('1.0.1');
  for (const v of ['1.0.0', '1.0.1']) {
    await mkdir(join(root, 'codex', v), { recursive: true });
    await writeFile(bin(v), v);
  }
  cfg.codexBin = old;
  const make = (c) => new CliUpdater({
    cfg: c, version: async (b) => b === old ? '1.0.0' : '1.0.1', verifier: async () => ['model'],
    fetchImpl: async () => new Response(JSON.stringify({ version: '1.0.1' })),
    install: async () => next, prune: async () => {}, log: {},
  }).attach({ rt: { codex: { refresh: async () => {} }, runtimeList: () => [] }, catalog: {} });
  const u = make(cfg);
  await u.switchTo(u.targets()[0], next, '1.0.1', '1.0.0');
  const request = { ...u.recoveryOptions()[0], action: 'rollback', confirm: true };
  return { cfg, old, next, u, request, make };
}

test('rollback is explicit, persists across restart, skips only one release and resumes', async (t) => {
  const { cfg, old, next, u, request, make } = await rig(t);
  const launch = () => {
    const executable = cfg.codexBin;
    return () => executable === old ? 'completed' : 'incompatible-session';
  };
  const existing = launch();
  await assert.rejects(u.recover({ ...request, confirm: false }), /确认/);
  await assert.rejects(u.recover({ ...request, previous: '0.9.9' }), /刷新/);
  assert.equal(cfg.codexBin, next);
  const [paused] = await u.recover(request);
  assert.equal(existing(), 'incompatible-session');
  assert.equal(launch()(), 'completed');
  const fresh = { ...cfg, codexBin: '' };
  await prepareClis(fresh);
  const reopened = await make(fresh).load();
  assert.equal(fresh.codexBin, old);
  await reopened.checkAll();
  assert.equal(fresh.codexBin, old);
  await reopened.recover({ ...paused, action: 'resume', confirm: true });
  await reopened.checkAll();
  assert.equal(fresh.codexBin, next);
});

test('modified, missing or incompatible copies and failed refresh never replace the current selection', async (t) => {
  const { u, cfg, request, old, next } = await rig(t);
  u.state.tools.codex.previous.incompatible = true;
  await assert.rejects(u.recover(request), /不兼容/);
  u.state.tools.codex.previous.incompatible = false;
  u.refreshLocal = async () => { throw new Error('fixture'); };
  await assert.rejects(u.recover(request), /原版本/);
  assert.equal(cfg.codexBin, next);
  await writeFile(old, 'unexpected');
  await assert.rejects(u.recover(request), /校验/);
  u.state.tools.codex.previous.bin = old + '.missing';
  await assert.rejects(u.recover(request), /移除/);
  assert.equal(cfg.codexBin, next);
});
