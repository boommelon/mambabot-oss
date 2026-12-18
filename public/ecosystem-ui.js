// Wave 3 Ecosystem UI blocks (mounted inside Settings L3 sub-pages):
// - Extensions / MCP / Skills / Rules 3-tab discovery & toggle manager
// - Self-healing Doctor diagnostics panel
import { el } from './dom.js';
import { diagnosticSample } from './acp-diagnostics.js';

const STATUS_META = {
  ok: { cls: 'ok', text: '正常' },
  warn: { cls: 'warn', text: '注意' },
  fail: { cls: 'fail', text: '异常' },
  info: { cls: 'info', text: '可选' },
};

/* ---------------- 1. Extensions, MCP, Skills & Rules (Settings › AI › L3) ---------------- */

export { extensionsSection } from './extensions-ui.js';

/* ---------------- 2. Self-healing Doctor (Settings › About › L3) ---------------- */

export function doctorSection(section, h) {
  const refBtn = el('button', 'link-btn', '重新体检');
  refBtn.type = 'button';
  const sec = section('环境健康体检 (Doctor)', refBtn);
  sec.append(diagnosticSample(h));
  const box = el('div', 'eco-box');
  box.append(el('p', 'sheet-muted', '正在检查服务器环境、AI 引擎、密钥安全与通道状态…'));
  sec.append(box);

  let alive = true;
  const load = async () => {
    refBtn.disabled = true;
    try {
      const data = await h.api('/api/doctor');
      if (!alive) return;
      render(data);
    } catch (err) {
      if (!alive || err.status === 401) return;
      box.replaceChildren(el('p', 'sheet-error', `体检失败：${err.message}`));
    } finally {
      if (alive) refBtn.disabled = false;
    }
  };

  const render = (data) => {
    box.replaceChildren();
    const s = data.summary || {};
    const head = el('div', 'doc-summary');
    head.append(
      el('span', 'doc-pill ok', `正常 ${s.ok || 0}`),
      el('span', 'doc-pill warn', `注意 ${s.warn || 0}`),
      el('span', 'doc-pill fail', `异常 ${s.fail || 0}`),
    );
    const issues = (data.checks || []).filter((c) => c.status === 'fail' || c.status === 'warn');
    if (issues.length) {
      const ask = el('button', 'btn btn-ghost btn-sm', '让 AI 协助排查');
      ask.type = 'button';
      ask.addEventListener('click', () => {
        const lines = issues.map((c) => `- [${c.status}] ${c.title}: ${c.detail}${c.hint ? `（${c.hint}）` : ''}`).join('\n');
        document.getElementById('settings-dialog')?.close();
        window.dispatchEvent(new CustomEvent('mambabot:quote', { detail: `请帮我排查以下 MambaBot 环境体检项：\n${lines}\n` }));
      });
      head.append(ask);
    }
    box.append(head);

    const list = el('div', 'eco-list');
    for (const c of data.checks || []) {
      const m = STATUS_META[c.status] || STATUS_META.info;
      const row = el('div', 'eco-row');
      const info = el('div', 'eco-info');
      const top = el('div', 'eco-top');
      top.append(el('span', `doc-dot ${m.cls}`), el('strong', 'eco-name', c.title), el('span', `doc-tag ${m.cls}`, m.text));
      info.append(top, el('p', 'eco-desc', c.detail));
      if (c.hint) info.append(el('p', 'eco-hint', c.hint));
      row.append(info);
      list.append(row);
    }
    box.append(list);
  };

  refBtn.addEventListener('click', load);
  load();
  sec._cleanup = () => { alive = false; };
  return sec;
}
