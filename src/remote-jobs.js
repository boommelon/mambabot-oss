// Runs on the selected computer. Recipes live outside the project; neither a
// chat nor an API caller supplies executable code, arguments or working paths.
export async function remoteJobs(input) {
  const fs = require('node:fs');
  const path = require('node:path');
  const cp = require('node:child_process');
  const crypto = require('node:crypto');
  const home = path.join(require('node:os').homedir(), '.mambabot');
  const root = path.join(home, 'jobs', input.projectId);
  const cwd = fs.realpathSync(input.cwd);
  const dir = path.join(root, input.id || '');
  const file = (name) => path.join(dir, name);
  const read = (p, fallback) => {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw e; return fallback; }
  };
  const recipes = read(path.join(home, 'job-recipes.json'), []);
  const available = recipes.filter((r) => r && typeof r.name === 'string' && /^[\w.-]{1,64}$/.test(r.name)
    && typeof r.cwd === 'string' && path.isAbsolute(r.cwd) && !path.relative(cwd, r.cwd)
    && typeof r.bin === 'string' && path.isAbsolute(r.bin) && Array.isArray(r.args) && r.args.every((a) => typeof a === 'string')
    && (r.outputs || []).every((p) => typeof p === 'string' && p && !path.isAbsolute(p) && !p.split(/[/\\]/).includes('..')));
  const hash = (x) => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
  const now = () => new Date().toISOString();
  const status = (id) => {
    const d = path.join(root, id);
    const job = read(path.join(d, 'job.json'));
    if (!job) return null;
    const current = read(path.join(d, 'status.json'), {});
    const claimed = fs.existsSync(path.join(d, 'claimed'));
    const cancelled = fs.existsSync(path.join(d, 'cancel'));
    const stale = claimed && (!current.at || Date.now() - Date.parse(current.at) > 30000);
    let state = current.state || 'pending';
    if (['pending', 'running'].includes(state)) {
      if (stale) state = 'unknown';
      else if (cancelled) state = claimed ? 'cancelling' : 'cancelled';
    }
    return { ...job, ...current, state };
  };
  if (input.action === 'jobs') {
    const entries = fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }) : [];
    const jobs = entries.filter((e) => e.isDirectory() && /^[a-f0-9-]{36}$/.test(e.name))
      .map((e) => status(e.name)).filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { recipes: available.map((r) => r.name), jobs: jobs.slice(input.offset, input.offset + 50),
      next: input.offset + 50 < jobs.length ? input.offset + 50 : null };
  }
  const recipe = available.find((r) => r.name === input.recipe);
  if (input.action === 'submit' && !fs.existsSync(dir)) {
    if (!recipe) return { error: '这台电脑没有为本项目启用此作业' };
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    // Publish an immutable intent before approval. Exclusive directory creation
    // also prevents a torn write from ever being interpreted as a new job.
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
      fs.writeFileSync(file('job.json'), JSON.stringify({ id: input.id, recipe: recipe.name,
        digest: hash(recipe), createdAt: now() }), { flag: 'wx', mode: 0o600, flush: true });
    } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  const job = status(input.id);
  if (!job) return { error: '作业记录不存在或未写完，请核实原 ID' };
  if (input.action === 'submit') {
    if (job.recipe !== input.recipe) return { error: '该 ID 已绑定另一作业' };
    return { job };
  }
  if (input.action === 'cancel') {
    if (['pending', 'running', 'unknown'].includes(job.state)) fs.writeFileSync(file('cancel'), '', { mode: 0o600 });
    return { job: status(input.id) };
  }
  if (input.action === 'job') {
    const log = file('output.log');
    let bytes = Buffer.alloc(0);
    if (fs.existsSync(log)) {
      const fd = fs.openSync(log, 'r');
      try {
        bytes = Buffer.alloc(32768);
        bytes = bytes.subarray(0, fs.readSync(fd, bytes, 0, bytes.length, input.offset));
        // Do not split multibyte UTF-8 characters between pages.
        if (bytes.length === 32768 || job.state === 'running') {
          let end = bytes.length - 1;
          while (end >= 0 && (bytes[end] & 192) === 128) end--;
          if (end >= 0 && bytes[end] >= 192 && bytes.length - end < (bytes[end] >= 240 ? 4 : bytes[end] >= 224 ? 3 : 2)) bytes = bytes.subarray(0, end);
        }
      } finally { fs.closeSync(fd); }
    }
    const live = available.find((r) => r.name === job.recipe && hash(r) === job.digest);
    return { job, log: bytes.toString(), next: input.offset + bytes.length,
      ...(input.owner && live ? { command: [live.bin, ...live.args], cwd, outputs: live.outputs || [] } : {}) };
  }
  if (input.action !== 'approve' || job.state !== 'pending') return { job };
  if (!recipe || job.recipe !== input.recipe || hash(recipe) !== job.digest || input.digest !== job.digest) {
    return { error: '作业配置已更改，请取消后重新提交' };
  }
  try { fs.writeFileSync(file('claimed'), now(), { flag: 'wx', mode: 0o600, flush: true }); }
  catch (e) { if (e.code === 'EEXIST') return { job: status(input.id) }; throw e; }
  function save(state, extra = {}) {
    fs.writeFileSync(file('next.json'), JSON.stringify({ state, at: now(), ...extra }), { mode: 0o600 });
    fs.renameSync(file('next.json'), file('status.json'));
  }
  if (fs.existsSync(file('cancel'))) { save('cancelled'); return { job: status(input.id) }; }
  const fd = fs.openSync(file('output.log'), 'wx', 0o600);
  let child;
  try {
    child = cp.spawn(recipe.bin, recipe.args, { cwd, windowsHide: true, shell: false, stdio: ['ignore', fd, fd] });
  } catch {
    save('failed', { code: null });
    return { job: status(input.id) };
  } finally { fs.closeSync(fd); }
  save('running');
  process.stdout.write(JSON.stringify({ job: status(input.id) }) + '\n');
  let cancelled = false;
  const timer = setInterval(() => {
    if (fs.existsSync(file('cancel')) && !cancelled && child.pid) {
      if (process.platform === 'win32') {
        cancelled = cp.spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).status === 0;
      } else cancelled = child.kill('SIGTERM');
    }
    save('running');
  }, 2000);
  child.on('error', () => {});
  const code = await new Promise((resolve) => child.once('close', resolve));
  clearInterval(timer);
  const artifacts = (recipe.outputs || []).filter((p) => {
    try {
      const dest = fs.realpathSync(path.resolve(cwd, p));
      const rel = path.relative(cwd, dest);
      return !path.isAbsolute(rel) && !rel.startsWith('..') && fs.statSync(dest).isFile();
    } catch { return false; }
  });
  save(cancelled ? 'cancelled' : code === 0 ? 'done' : 'failed', { code, artifacts });
  return { job: status(input.id) };
}
