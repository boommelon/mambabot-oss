import { el } from './dom.js';

function fold(title) {
  const det = el('details', 'eco-group');
  det.append(el('summary', 'eco-name', title));
  return det;
}

export function extensionCatalog(host, { h, action, selector, target, change, valid }) {
  const req = (path, body) => h.api('/api/extensions/' + path, { method: 'POST', body: { ...target, ...body } });
  const panel = fold('添加工作空间扩展');
  host.append(panel);
  panel.append(el('p', 'eco-desc', '仅用于当前项目的本机 Codex 回复。预览不会安装、执行或修改原配置。'));
  const preview = el('div', 'eco-group');
  let request = 0;
  const reset = () => { request++; preview.replaceChildren(); };
  async function review(candidate) {
    const at = ++request;
    preview.replaceChildren(el('p', 'eco-desc', '正在核对…'));
    try {
      const info = await req('preview', candidate);
      if (at !== request || !valid()) return;
      const project = h.projects().find(p => p.id === target.projectId);
      preview.replaceChildren(el('p', 'eco-name', info.name + ' · ' + info.version),
        el('p', 'eco-desc', '目标：服务器 Codex · ' + (project?.name || '原工作空间')));
      if (info.problem) preview.append(el('p', 'eco-hint', info.problem));
      else if (info.action === 'same') preview.append(el('p', 'eco-desc', '已添加相同版本，无需重复操作。'));
      else {
        preview.append(el('p', 'eco-hint', info.changes));
        if (candidate.bundle) {
          const s = candidate.bundle.skill;
          preview.append(el('p', 'eco-desc', s.purpose + ' · 未验证 · 无外部依赖'),
            el('p', 'eco-desc', '示例：' + s.example + ' → ' + s.expected), el('p', 'eco-desc', s.body),
            el('p', 'eco-desc', 'SHA-256 · ' + candidate.bundle.sha256));
        }
        preview.append(action(info.action === 'add' ? '确认添加' : '确认更新', () => {
          if (at === request && valid()) return change('apply', { ...candidate, revision: info.revision, confirm: true });
        }));
      }
      preview.append(action('取消', reset));
      preview.scrollIntoView({ block: 'nearest' });
    } catch (err) { if (at === request && valid()) preview.replaceChildren(el('p', 'eco-hint', err.message)); }
  }
  const sources = h.runtimes().filter(r => r.provider === 'claude' && !r.machine).map(rt => [rt.id, rt.name]);
  if (sources.length) {
    const source = selector('来源账号', sources, sources[0][0]);
    const offers = el('div', 'eco-group');
    let revision = 0;
    source.onchange = () => { revision++; offers.replaceChildren(); reset(); };
    panel.append(source, action('检查可复用的 MCP', async () => {
      const job = ++revision, sourceRuntime = source.value;
      reset();
      offers.replaceChildren();
      try {
        const data = await req('inspect', { runtime: sourceRuntime, projectId: null });
        if (!valid() || revision !== job) return;
        for (const row of data.mcpServers.filter(s => !s.builtin)) {
          offers.append(action('预览 ' + row.name + ' · ' + row.source, () =>
            review({ sourceRuntime, name: row.name, source: row.source })));
        }
        if (!offers.childElementCount) offers.append(el('p', 'eco-desc', '此账号没有可复用的 MCP 配置。'));
      } catch (e) { if (valid() && revision === job) offers.append(el('p', 'eco-hint', e.message)); }
    }), offers);
  }
  const raw = el('textarea');
  raw.placeholder = '粘贴纯文本技能包 JSON';
  raw.setAttribute('aria-label', raw.placeholder);
  raw.maxLength = 20000;
  raw.oninput = reset;
  panel.append(raw, action('检查技能包', () => {
    try { return review({ bundle: JSON.parse(raw.value) }); }
    catch { reset(); preview.append(el('p', 'eco-hint', '请输入完整的 JSON 技能包。')); }
  }), preview, author(req, action));
}

function author(req, action) {
  const box = fold('制作纯文本技能包');
  box.append(el('p', 'eco-desc', '仅填写可公开的文字。兼容 MambaBot 工作空间，无脚本、无依赖、未验证。请自行核对隐私内容。'));
  const fields = {};
  const result = el('div', 'eco-group');
  let revision = 0;
  for (const [key, title] of Object.entries({ name: '技能名称', version: '版本 1.0.0', purpose: '用途',
    example: '公开示例输入', expected: '预期产物', body: '技能正文' })) {
    const input = el(key === 'body' ? 'textarea' : 'input');
    input.placeholder = title;
    input.setAttribute('aria-label', title);
    input.maxLength = key === 'body' ? 8000 : 240;
    fields[key] = input;
    input.oninput = () => { revision++; result.replaceChildren(); };
    box.append(input);
  }
  box.append(action('预览分享包', async () => {
    const at = ++revision;
    const skill = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.value]));
    try {
      const checked = await req('package', { skill });
      if (revision !== at) return;
      const content = JSON.stringify(checked, null, 2);
      result.replaceChildren(el('p', 'eco-desc', content), action('下载 JSON', () => {
        const a = el('a');
        a.href = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
        a.download = checked.skill.name + '.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }));
    } catch (err) { if (revision === at) result.replaceChildren(el('p', 'eco-hint', err.message)); }
  }), result);
  return box;
}
