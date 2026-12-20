import { el } from './dom.js';

const names = { pending: '待批准', running: '运行中', cancelling: '正在取消', cancelled: '已取消', unknown: '待核实', failed: '失败', done: '已结束' };
const date = (iso) => new Date(iso).toLocaleString();
const note = (s) => el('p', 'sheet-muted', s);

export function remotePanel(project, hooks) {
  const box = el('section', 'pc-form pc-remote');
  const nav = el('div', 'pc-remote-nav');
  const body = el('div', 'pc-form');
  const info = note('');
  info.hidden = true;
  const call = (data) => hooks.api('/api/projects/' + project.id + '/remote-work', { method: 'POST', body: data });
  function button(text, fn, primary = false) {
    const btn = el('button', primary ? 'btn btn-primary' : 'btn btn-ghost', text);
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      const buttons = box.querySelectorAll('button');
      for (const b of buttons) b.disabled = true;
      info.hidden = false;
      info.textContent = '正在联系电脑…';
      try { await fn(); info.hidden = true; }
      catch (err) { info.textContent = err.message; }
      finally { for (const b of buttons) b.disabled = false; }
    });
    return btn;
  }
  async function sessions(offset = 0) {
    const { sessions: rows, next } = await call({ action: 'sessions', offset });
    body.replaceChildren(note('仅列出工作目录与本项目一致的 Codex 会话。选择后预览可导入的消息。'));
    for (const s of rows) body.append(button(s.title + ' · ' + date(s.updatedAt), () => preview(s.id)));
    if (!rows.length) body.append(note('本页没有匹配会话。'));
    if (next) body.append(button('下一页', () => sessions(next)));
  }
  async function preview(id) {
    const data = await call({ action: 'preview', id });
    body.replaceChildren(note(data.title + ' · ' + data.messages.length + ' 条用户消息和最终回复。独立副本，不同步桌面端。'));
    const content = el('pre', '', data.messages.map((m) => (m.role === 'user' ? '我' : 'Codex') + ' · ' + date(m.createdAt) + '\n' + m.text).join('\n\n'));
    body.append(content);
    const images = new Set();
    for (const i of data.images) {
      const label = el('label', '', ' 带上第 ' + (i.message + 1) + ' 条的图片 ' + (i.index + 1) + ' (' + i.type + ')');
      const check = el('input'); check.type = 'checkbox';
      check.onchange = () => check.checked ? images.add(i.index) : images.delete(i.index);
      label.prepend(check);
      body.append(label);
    }
    body.append(note('不读取本地附件路径、工具日志或推理过程。仅可选导入内嵌小图。'));
    if (data.messages.at(-1)?.role !== 'assistant') return body.append(note('请等待桌面端回复完成后重新预览。'));
    body.append(button('导入独立副本', async () => {
      const result = await call({ action: 'import', id, digest: data.digest, images: [...images] });
      await hooks.refreshList();
      if (!box.isConnected || !box.closest('dialog')?.open) return;
      body.replaceChildren(note('已导入，可在侧栏置顶。'), button('打开副本', async () => {
        box.closest('dialog').close();
        await hooks.openConversation(result.id);
      }, true));
    }, true));
  }
  async function list(offset = 0) {
    const { jobs, recipes, next } = await call({ action: 'jobs', offset });
    body.replaceChildren(note('限本项目。AI 可提交申请，只有你核对并批准后才会启动。'));
    for (const recipe of recipes) {
      const id = crypto.randomUUID();
      body.append(button('申请 · ' + recipe, async () => {
        await call({ action: 'submit', recipe, id });
        await detail(id);
      }));
    }
    if (!recipes.length) body.append(note('此电脑尚未为本项目配置 ~/.mambabot/job-recipes.json。'));
    for (const job of jobs) body.append(button(names[job.state] + ' · ' + job.recipe + ' · ' + date(job.createdAt), () => detail(job.id)));
    if (next) body.append(button('下一页', () => list(next)));
  }
  async function detail(id, offset = 0) {
    const { job, command, cwd, outputs, log, next } = await call({ action: 'job', id, offset });
    body.replaceChildren(note(job.recipe + ' · ' + names[job.state] + ' · ' + id));
    if (job.state === 'pending' && command) {
      body.append(el('pre', '', cwd + '\n' + JSON.stringify(command) + '\n预计产物：' + outputs.join('、')),
        note('以这台电脑的 SSH 用户运行，不提供沙箱隔离。只批准你信任的命令和项目。'),
        button('批准并启动', async () => {
          await call({ action: 'approve', recipe: job.recipe, digest: job.digest, id });
          await detail(id);
        }, true));
    }
    if (job.state === 'unknown') body.append(note('未收到心跳，请核实原进程，切勿直接重新提交。'));
    if (job.code != null) body.append(note('退出码：' + job.code));
    if (job.artifacts?.length) body.append(note('产物路径：' + job.artifacts.join('、')));
    if (log) body.append(el('pre', '', log));
    body.append(button('刷新状态', () => detail(id, offset)));
    if (next > offset) body.append(button('读取后续日志', () => detail(id, next)));
    if (['pending', 'running', 'unknown'].includes(job.state)) body.append(button('取消作业', async () => {
      if (!window.confirm('取消此作业？已产生的文件将保留。')) return;
      await call({ action: 'cancel', id });
      await detail(id);
    }));
  }
  nav.append(button('导入 Codex 会话', () => sessions()), button('远程作业', () => list()),
    button('收起', () => body.replaceChildren()));
  box.append(nav, info, body);
  return box;
}
