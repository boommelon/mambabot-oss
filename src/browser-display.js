// Xvfb display allocation, safe ownership-checked lock reclamation, and restart display detection.
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const defaultKill = (pid, sig) => process.kill(pid, sig);
const defaultFs = { existsSync, readFile, rm };

export const MAX_DISPLAY_PROBE = 50;

export function parseDisplayNumber(raw, fallback = 99) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const cleaned = String(raw).trim().replace(/^:/, '');
  if (!/^\d+$/.test(cleaned)) return fallback;
  const n = Number(cleaned);
  return Number.isSafeInteger(n) && n >= 0 && n <= 65535 ? n : fallback;
}

function lockPath(n) { return `/tmp/.X${n}-lock`; }
function sockPath(n) { return `/tmp/.X11-unix/X${n}`; }

/**
 * Reclaims a display lock ONLY when owned by a previous Xvfb launched with our `xauth` file,
 * or when its PID is provably dead (`ESRCH`) and we have permission to remove the lock.
 * Under Linux `hidepid=2`, another user's live process returns `ENOENT` on `/proc/<pid>/cmdline`,
 * so we ALWAYS check kernel `kill(pid, 0)` first and treat unreadable `/proc` as occupied.
 */
export async function reclaimDisplay(n, {
  xauth,
  log = console,
  fsOps = defaultFs,
  killFn = defaultKill,
  sleepFn = defaultSleep,
} = {}) {
  const disp = `:${n}`;
  const lock = lockPath(n);
  const sock = sockPath(n);
  const pid = Number((await fsOps.readFile(lock, 'utf8').catch(() => '')).trim());
  if (!Number.isInteger(pid) || pid <= 0) return false;

  let alive = false;
  try {
    killFn(pid, 0);
    alive = true;
  } catch (err) {
    if (err?.code === 'EPERM') alive = true;
    else if (err?.code !== 'ESRCH') return false;
  }

  if (!alive) {
    log.warn(`清理失效的显示器锁 ${disp}（进程 ${pid} 已不存在）`);
    try {
      await fsOps.rm(lock, { force: true });
      await fsOps.rm(sock, { force: true });
    } catch {
      return false;
    }
    return !fsOps.existsSync(lock) && !fsOps.existsSync(sock);
  }

  let argv;
  try {
    argv = (await fsOps.readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0');
  } catch {
    return false;
  }
  if (!/(^|\/)Xvfb$/.test(argv[0]) || !argv.includes(xauth)) return false;

  log.warn(`回收本服务遗留的虚拟显示器 ${disp} pid=${pid}`);
  try { killFn(pid, 'SIGTERM'); } catch { /* already gone */ }
  for (let i = 0; i < 50 && fsOps.existsSync(lock); i += 1) await sleepFn(100);
  return !fsOps.existsSync(lock);
}

/** Restores the active `:N` display across server restarts (falls back to inspecting Xvfb cmdline). */
export async function detectSavedDisplay(saved, fallbackDisplay = 99, { readFileFn = readFile } = {}) {
  if (typeof saved?.display === 'string' && /^:\d+$/.test(saved.display)) return saved.display;
  if (Number.isInteger(saved?.xvfb) && saved.xvfb > 0) {
    try {
      const argv = (await readFileFn(`/proc/${saved.xvfb}/cmdline`, 'utf8')).split('\0');
      const found = argv.find((a) => /^:\d+$/.test(a));
      if (found) return found;
    } catch { /* unreadable or gone */ }
  }
  return `:${parseDisplayNumber(fallbackDisplay, 99)}`;
}

/**
 * Starts Xvfb on `preferred` (default `:99`). When `explicit` is false and `preferred` is held by
 * an unrelated process or lock/socket, probes subsequent displays up to `preferred + maxProbe`,
 * writing matching Xauthority entries and retrying on TOCTOU bind collisions.
 */
export async function startXvfbDisplay({
  preferred = 99,
  explicit = false,
  width = 1280,
  height = 800,
  xauth,
  log = console,
  isCancelled = () => false,
  maxProbe = MAX_DISPLAY_PROBE,
  fsOps = defaultFs,
  spawnFn = spawn,
  runFn = execFileAsync,
  killFn = defaultKill,
  sleepFn = defaultSleep,
}) {
  const start = parseDisplayNumber(preferred, 99);
  const count = explicit ? 1 : Math.max(1, maxProbe + 1);
  let lastReason = '';

  for (let offset = 0; offset < count; offset += 1) {
    if (isCancelled()) throw new Error('浏览器启动已取消');
    const n = start + offset;
    const disp = `:${n}`;
    const lock = lockPath(n);
    const sock = sockPath(n);

    if (fsOps.existsSync(lock)) {
      const reclaimed = await reclaimDisplay(n, { xauth, log, fsOps, killFn, sleepFn });
      if (!reclaimed) {
        if (explicit) {
          throw new Error(`显示器 ${disp} 已被其他进程占用（已通过 AW_BROWSER_DISPLAY 固定；如需自动选用空闲显示器，请取消设置 AW_BROWSER_DISPLAY 或更换显示号）`);
        }
        lastReason = `显示器 ${disp} 已被占用`;
        continue;
      }
    }

    if (fsOps.existsSync(sock)) {
      if (explicit) {
        throw new Error(`显示器 ${disp} 的套接字已被其他进程占用（已通过 AW_BROWSER_DISPLAY 固定；如需自动选用空闲显示器，请取消设置 AW_BROWSER_DISPLAY 或更换显示号）`);
      }
      lastReason = `显示器 ${disp} 套接字已被占用`;
      continue;
    }

    const cookie = randomBytes(16).toString('hex');
    await fsOps.rm(xauth, { force: true });
    await runFn('xauth', ['-f', xauth, 'add', disp, '.', cookie]);

    const child = spawnFn('Xvfb', [disp, '-screen', '0', `${width}x${height}x24`, '-nolisten', 'tcp', '-auth', xauth], {
      detached: true, stdio: 'ignore',
    });
    child.unref?.();

    let exited = false;
    let spawnErr = null;
    child.once?.('exit', () => { exited = true; });
    child.once?.('error', (err) => { spawnErr = err; exited = true; });

    for (let i = 0; i < 40 && !exited && !fsOps.existsSync(sock); i += 1) {
      if (isCancelled()) break;
      await sleepFn(100);
    }

    if (isCancelled()) {
      if (child.pid) { try { killFn(child.pid, 'SIGTERM'); } catch { /* gone */ } }
      throw new Error('浏览器启动已取消');
    }

    if (!exited && !spawnErr && fsOps.existsSync(sock)) {
      if (n !== start) log.info(`默认显示器 :${start} 已被占用，已自动改用空闲显示器 ${disp}`);
      return { display: disp, displayNum: n, pid: child.pid };
    }

    if (child.pid && !exited) {
      try { killFn(child.pid, 'SIGTERM'); } catch { /* gone */ }
    }
    if (spawnErr?.code === 'ENOENT') throw new Error('未找到 Xvfb，请先安装虚拟显示器组件');
    lastReason = spawnErr ? `虚拟显示器 ${disp} 启动失败：${spawnErr.message}` : `虚拟显示器 ${disp} 没有启动`;
    if (explicit) throw new Error(lastReason);
  }

  throw new Error(`从 :${start} 起连续 ${count} 个显示器均不可用（${lastReason || '无可用显示号'}）`);
}
