import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { DurableChild } from './run-link.js';
import { displayPath, MachineError, remoteWithin } from './remote-paths.js';
import { ID_RE } from './store.js';
import { remoteSessions } from './remote-sessions.js';
import { remoteJobs } from './remote-jobs.js';

const ownerActions = ['sessions', 'preview', 'import', 'jobs', 'submit', 'job', 'approve', 'cancel'];
const aiActions = ['jobs', 'submit', 'job'];
export const REMOTE_JOB_TOOL = {
  name: 'remote_job',
  description: '当前远程项目的长作业。jobs 列出电脑预置作业及记录；submit 只创建待批准申请，必须先生成 UUID 作为 id，重试沿用原 id。请所有者到项目设置 → 远程作业核对后启动。job 按 id 查询状态和增量日志，offset 使用上次 next。状态不明时禁止自动重跑。',
  inputSchema: { type: 'object', properties: {
    action: { type: 'string', enum: aiActions }, recipe: { type: 'string' },
    id: { type: 'string' }, offset: { type: 'integer', minimum: 0 },
  }, required: ['action'], additionalProperties: false },
};

function callRemote(hosts, host, input, live) {
  const sessions = ['sessions', 'preview', 'import'].includes(input.action);
  const fn = sessions ? remoteSessions : remoteJobs;
  const code = '(' + fn.toString() + ')(JSON.parse(Buffer.from(process.argv[1],"base64")))' +
    '.then(x=>process.stdout.write(JSON.stringify(x)+"\\n")).catch(()=>process.exit(1))';
  const args = ['--input-type=commonjs', '-e', code, Buffer.from(JSON.stringify(input)).toString('base64')];
  const durable = input.action === 'approve';
  const child = durable
    ? new DurableChild({ id: 'work-' + randomUUID(), link: hosts.link(host), spec: { bin: 'node', args } })
    : hosts.spawn(host, 'node', args);
  if (durable) live.add(child);
  child.stderr.resume();
  return new Promise((resolve, reject) => {
    let out = '';
    let done = false;
    const fail = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!durable) child.kill();
      reject(new MachineError(502, '远程操作未确认，请检查连接和配置，再按原 ID 查询'));
    };
    const timer = setTimeout(fail, 60000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (s) => {
      if (done) return;
      out += s;
      if (out.length > 22 * 1024 * 1024) return fail();
      const i = out.indexOf('\n');
      if (i < 0) return;
      try {
        const result = JSON.parse(out.slice(0, i));
        clearTimeout(timer);
        done = true;
        if (result.error) reject(new MachineError(409, String(result.error)));
        else resolve(result);
      } catch { fail(); }
    });
    child.once('error', fail);
    child.once('close', () => { live.delete(child); fail(); });
  });
}

async function importSession(data, project, host, store, uploads, key) {
  const images = new Map();
  for (const image of data.images.filter((x) => x.data).slice(0, 8)) {
    if (!['png', 'webp', 'jpeg', 'gif'].includes(image.type)) continue;
    const { item } = await uploads.save(Readable.from([Buffer.from(image.data, 'base64')]), {
      name: 'codex-' + image.index + '.' + image.type, type: 'image/' + image.type,
    });
    if (!item) continue;
    if (!images.has(image.message)) images.set(image.message, []);
    images.get(image.message).push(uploads.publicView(item));
  }
  let leafId = null;
  const messages = data.messages.map((m, index) => {
    const id = randomUUID();
    const parentId = leafId;
    leafId = id;
    return { id, parentId, createdAt: m.createdAt, status: 'done', parts: [{ type: 'text', text: m.text }],
      ...(m.role === 'user' ? { role: 'user', attachments: images.get(index) || [] }
        : { role: 'assistant', provider: 'codex', machine: host, projectId: project.id }) };
  });
  const conv = await store.create({ provider: 'codex', machine: host });
  Object.assign(conv, { title: data.title, projectId: project.id, cwd: project.dir, leafId, messages,
    createdAt: messages[0].createdAt, updatedAt: data.updatedAt,
    codexCopy: { digest: data.digest, source: data.id, host, key } });
  await store.saveNow(conv);
  return { id: conv.id };
}

export function createRemoteWork({ projects, machines, hosts, store, uploads }) {
  const live = new Set();
  const imports = new Map();
  function authorizedMachine(project) {
    const m = project?.remote && machines.get(project.remote.machineId);
    return m && hosts.get(m.host) && m.roots.some(r => remoteWithin(project.remote.path, r)) ? m : null;
  }
  async function invoke(projectId, body, owner = false) {
    const project = projects.get(projectId);
    const m = authorizedMachine(project);
    if (!m) {
      throw new MachineError(403, '请先授权远程项目目录并在设备中心接入 AI');
    }
    const { action, id, offset = 0, recipe, digest, images = [] } = body || {};
    if (!(owner ? ownerActions : aiActions).includes(action)) throw new MachineError(403, '不允许此操作');
    const conversation = ['sessions', 'preview', 'import'].includes(action);
    if (conversation && !hosts.get(m.host).tools?.includes('codex')) throw new MachineError(403, '此电脑尚未接入 Codex');
    if (!conversation && !m.writable) throw new MachineError(403, '远程作业需要授权可写设备');
    if (!['sessions', 'jobs'].includes(action) && (typeof id !== 'string' || !ID_RE.test(id))) throw new MachineError(400, '需要有效的 UUID');
    if (!Number.isSafeInteger(offset) || offset < 0) throw new MachineError(400, '起始位置无效');
    if (['submit', 'approve'].includes(action) && (typeof recipe !== 'string' || !/^[\w.-]{1,64}$/.test(recipe))) throw new MachineError(400, '作业名称无效');
    if (['import', 'approve'].includes(action) && (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest))) throw new MachineError(400, '请先预览');
    if (!Array.isArray(images) || images.length > 8 || images.some((i) => !Number.isInteger(i) || i < 0 || i >= 8)) throw new MachineError(400, '附件选择无效');
    const input = { owner, action, projectId, cwd: displayPath(project.remote.path), offset,
      ...(!['sessions', 'jobs'].includes(action) ? { id } : {}),
      ...(['submit', 'approve'].includes(action) ? { recipe } : {}),
      ...(action === 'approve' ? { digest } : {}), ...(action === 'import' ? { images } : {}) };
    const data = await callRemote(hosts, m.host, input, live);
    if (machines.get(m.id) !== m || !hosts.get(m.host) || projects.get(projectId) !== project) throw new MachineError(409, '授权或项目已变更');
    if (action !== 'import') return data;
    if (!data.messages?.length || data.messages.at(-1).role !== 'assistant') throw new MachineError(409, '仅支持已完成回复的会话');
    if (data.digest !== digest) throw new MachineError(409, '会话已更新，请重新预览');
    const key = [projectId, m.host, digest, ...images.slice().sort()].join(':');
    const prior = store.list().find((c) => c.projectId === projectId && c.codexCopy?.key === key);
    if (prior) return { id: prior.id };
    if (!imports.has(key)) {
      imports.set(key, importSession(data, project, m.host, store, uploads, key).finally(() => imports.delete(key)));
    }
    return imports.get(key);
  }
  return { invoke, canSubmit: project => Boolean(authorizedMachine(project)?.writable),
    close() { for (const child of live) child.detach(); live.clear(); } };
}
