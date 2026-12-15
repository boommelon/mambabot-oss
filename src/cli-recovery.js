import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { CLI_TOOLS, compareVersions, findManagedBin } from './cli-tools.js';
import { writeJsonAtomic } from './fsutil.js';

// Only a binary kept by the managed updater may become a rollback target.
export async function fingerprint(root, tool, bin, version) {
  if (!CLI_TOOLS[tool]?.managed || !bin || !/^\d+\.\d+\.\d+[\w.-]*$/.test(version)) return null;
  try {
    const dir = join(root, tool, version);
    if (await findManagedBin(tool, dir) !== bin || await realpath(bin) !== bin) return null;
    const hash = createHash('sha256');
    for await (const block of createReadStream(bin)) hash.update(block);
    return hash.digest('hex');
  } catch { return null; }
}

const conflict = (msg) => Object.assign(new Error(msg), { status: 409 });

export function recoveryOptions(updater) {
  return updater.targets().filter((t) => !t.host && CLI_TOOLS[t.tool]?.managed).flatMap((t) => {
    const s = updater.state.tools[t.id];
    if (!s?.bin || s.bin !== t.bin || !(s.pausedVersion || s.previous)) return [];
    const prev = s.previous;
    const blocked = !prev?.sha256 ? '没有保留校验记录的旧版'
      : prev.version === s.badVersion || prev.blocked || prev.incompatible ? '旧版已标记为不兼容'
        : compareVersions(s.version, prev.version) <= 0 ? '没有更早的可用版本' : '';
    return [{ id: t.id, name: CLI_TOOLS[t.tool].name, version: s.version,
      previous: prev?.version || null, pausedVersion: s.pausedVersion || null, blocked }];
  });
}

export async function recoverCli(updater, request, field) {
  const { action, id, version, previous, pausedVersion } = request;
  if (request.confirm !== true || !['rollback', 'resume'].includes(action)) throw conflict('需要明确确认操作');
  if (updater.running || updater.recovering) throw conflict('正在检查或切换版本，请稍后重试');
  const option = recoveryOptions(updater).find((o) => o.id === id);
  if (!option || option.version !== version || option.previous !== previous || option.pausedVersion !== pausedVersion) {
    throw conflict('版本已改变，请刷新后重试');
  }
  const original = updater.state.tools[id];
  const current = updater.cfg[field];
  const prev = original.previous;
  const rollback = action === 'rollback';
  if (rollback && option.blocked) throw conflict(option.blocked);
  if (rollback === Boolean(pausedVersion)) throw conflict('操作已过期');
  updater.recovering = id;
  try {
    if (rollback) {
      if (await fingerprint(updater.root, id, prev.bin, previous) !== prev.sha256) throw conflict('保留的旧版已移除或校验不符');
      if (await updater.version(prev.bin) !== previous) throw conflict('旧版的版本检查未通过');
      await updater.verify(id, prev.bin);
      updater.cfg[field] = prev.bin;
      await updater.refreshLocal(id);
      updater.record(id, { bin: prev.bin, version: previous, pausedVersion: version, previous: null,
        lastError: null, updatedAt: new Date(updater.now()).toISOString() });
    } else {
      updater.record(id, { pausedVersion: null });
    }
    await writeJsonAtomic(updater.file, updater.state);
    return recoveryOptions(updater);
  } catch (err) {
    updater.state.tools[id] = original;
    if (updater.cfg[field] !== current) {
      updater.cfg[field] = current;
      await updater.refreshLocal(id).catch(() => {});
    }
    if (err.status === 409) throw err;
    throw conflict('验证或保存失败，已保留原版本');
  } finally {
    updater.recovering = false;
  }
}
