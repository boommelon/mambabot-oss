// Shipped as a standalone function to Node on the selected SSH machine. No user
// path is accepted: scope is the exact project cwd from the rollout metadata.
export async function remoteSessions(input) {
  const fs = require('node:fs');
  const path = require('node:path');
  const crypto = require('node:crypto');
  const home = process.env.CODEX_HOME || path.join(require('node:os').homedir(), '.codex');
  const root = path.join(home, 'sessions');
  const equal = (p, q) => path.relative(path.toNamespacedPath(path.resolve(p)), path.toNamespacedPath(path.resolve(q))) === '';
  const project = fs.realpathSync(input.cwd);
  const titles = new Map();
  const files = [];
  const idPattern = /^rollout-.*-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl$/;
  const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  function walk(dir, depth) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, e.name);
      if (depth < 3 && e.isDirectory() && /^\d{2,4}$/.test(e.name)) walk(file, depth + 1);
      if (!e.isFile()) continue;
      const id = e.name.match(idPattern)?.[1];
      if (!id || (input.id && input.id !== id)) continue;
      files.push({ file, id, mtime: fs.statSync(file).mtimeMs });
    }
  }
  if (!fs.existsSync(root)) return { sessions: [] };
  if (!fs.lstatSync(root).isDirectory()) return { error: '无法读取会话目录' };
  walk(root, 0);
  const idx = path.join(home, 'session_index.jsonl');
  if (fs.existsSync(idx) && fs.lstatSync(idx).isFile() && fs.statSync(idx).size <= 16 * 1024 * 1024) {
    for (const line of fs.readFileSync(idx, 'utf8').split('\n')) {
      const x = parse(line);
      if (x?.id && x.thread_name) titles.set(x.id, clean(x.thread_name));
    }
  }
  const sessions = [];
  let scanned = 0;
  for (const { file, id, mtime } of files.sort((a, b) => b.mtime - a.mtime)) {
    if (!input.id && scanned++ < input.offset) continue;
    const stream = fs.createReadStream(file, { encoding: 'utf8' });
    const messages = [];
    const images = [];
    let valid = false;
    let title = titles.get(id);
    let size = 0;
    try {
      for await (const line of require('node:readline').createInterface({ input: stream, crlfDelay: Infinity })) {
        const event = parse(line);
        const p = event?.payload;
        if (!valid) {
          if (event?.type !== 'session_meta' || p?.id !== id || typeof p.cwd !== 'string'
            || !path.isAbsolute(p.cwd) || !equal(p.cwd, project)) break;
          valid = true;
          if (!input.id && title) break;
          continue;
        }
        if (event?.type !== 'event_msg' || typeof p?.message !== 'string' || !p.message.trim()) continue;
        const user = p.type === 'user_message';
        if (!user && !(p.type === 'agent_message' && (!p.phase || p.phase === 'final_answer'))) continue;
        if (user && !title) title = clean(p.message);
        if (!input.id && title) break;
        size += Buffer.byteLength(p.message);
        if (size > 1024 * 1024 || messages.length >= 2000) return { error: '会话超出导入上限（1 MiB / 2000 条），未截断或导入' };
        const createdAt = new Date(Date.parse(event.timestamp) || mtime).toISOString();
        messages.push({ role: user ? 'user' : 'assistant', text: p.message, createdAt });
        if (!user || !Array.isArray(p.images)) continue;
        for (const url of p.images) {
          const match = typeof url === 'string' && url.match(/^data:image\/(png|jpeg|webp|gif);base64,([a-zA-Z0-9+/]+=*)$/);
          if (!match || match[2].length > 2 * 1024 * 1024 || images.length >= 8) continue;
          const index = images.length;
          images.push({ index, message: messages.length - 1, type: match[1], hash: crypto.createHash('sha256').update(url).digest('hex'),
            ...(input.images?.includes(index) ? { data: match[2] } : {}) });
        }
      }
    } finally { stream.destroy(); }
    if (valid) {
      const meta = { id, title: title || 'Codex', updatedAt: new Date(mtime).toISOString() };
      if (!input.id) sessions.push(meta);
      else {
        const preview = { ...meta, messages, images: images.map(({ data, ...rest }) => rest) };
        const digest = crypto.createHash('sha256').update(JSON.stringify(preview)).digest('hex');
        return { ...preview, images, digest };
      }
    }
    if (sessions.length >= 40 || scanned - input.offset >= 500) break;
  }
  return input.id ? { error: '找不到本项目的会话' } : { sessions, next: scanned < files.length ? scanned : null };
}
