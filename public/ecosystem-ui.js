// Wave 3 Ecosystem UI blocks (mounted inside Settings L3 sub-pages & Usage Dashboard):
// - Extensions / MCP / Skills / Rules 3-tab discovery & toggle manager
// - Self-healing Doctor diagnostics panel
// - 7d / 30d Local Usage & Cost Attribution analytics panel
import { el } from './dom.js';
import { diagnosticSample } from './acp-diagnostics.js';

const fmtTokens = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(2)}M` : n >= 1000 ? `${+(n / 1000).toFixed(1)}k` : String(n || 0));
const fmtUsd = (c) => (!c ? '$0' : c < 0.01 ? `$${c.toFixed(4)}` : `$${c.toFixed(2)}`);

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

/* ---------------- 3. 7d / 30d Usage & Cost Attribution (Usage Dashboard) ---------------- */

export function analyticsBlock(h) {
  const wrap = el('section', 'us-analytics');
  let days = 7;
  let alive = true;

  const head = el('div', 'us-an-head');
  head.append(el('strong', '', '历史用量与归因账本'));
  const seg = el('div', 'seg');
  seg.setAttribute('role', 'radiogroup');
  seg.setAttribute('aria-label', '统计周期');
  for (const d of [7, 30]) {
    const b = el('button', '', `近 ${d} 天`);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(d === days));
    b.tabIndex = d === days ? 0 : -1;
    b.addEventListener('click', () => {
      if (days === d) return;
      days = d;
      for (const btn of seg.querySelectorAll('button')) {
        const on = btn === b;
        btn.setAttribute('aria-checked', String(on));
        btn.tabIndex = on ? 0 : -1;
      }
      load();
    });
    seg.append(b);
  }
  head.append(seg);
  const content = el('div', 'us-an-body');
  content.append(el('p', 'sheet-muted', '正在统计本机账本…'));
  wrap.append(head, content);

  const renderBars = (title, items) => {
    if (!items?.length) return null;
    const sec = el('div', 'us-an-group');
    sec.append(el('h4', 'eco-h', title));
    const maxVal = Math.max(1, ...items.map((x) => x.costUsd || x.tokens || x.runs));
    for (const item of items.slice(0, 6)) {
      const row = el('div', 'us-an-row');
      const top = el('div', 'us-an-top');
      top.append(
        el('span', 'us-an-lbl', item.label),
        el('span', 'us-an-val', `${item.runs} 次 · ${fmtTokens(item.tokens)} tok${item.costUsd ? ` · ${fmtUsd(item.costUsd)}` : ''}`),
      );
      const bar = el('div', 'usage-bar us-an-bar');
      const fill = el('span', 'usage-fill');
      const val = item.costUsd || item.tokens || item.runs;
      fill.style.width = `${Math.max(4, Math.round((val / maxVal) * 100))}%`;
      bar.append(fill);
      row.append(top, bar);
      sec.append(row);
    }
    return sec;
  };

  const load = async () => {
    try {
      const { analytics: a } = await h.api(`/api/usage/analytics?days=${days}`);
      if (!alive) return;
      content.replaceChildren();
      if (!a?.totalRuns) {
        content.append(el('p', 'sheet-muted', `近 ${days} 天暂无已结算的本地调用记录（每次回复结束后会自动记账）。`));
        return;
      }
      const kpi = el('div', 'us-an-kpi');
      const cell = (n, lbl) => { const c = el('div', 'us-an-cell'); c.append(el('b', '', n), el('span', '', lbl)); return c; };
      kpi.append(
        cell(String(a.totalRuns), '总调用'),
        cell(fmtTokens(a.totalTokens), '总 Tokens'),
        cell(fmtUsd(a.totalCostUsd), '累计估算花费'),
        cell(String(a.scheduledRuns), '定时任务'),
      );
      content.append(kpi);
      const cols = el('div', 'us-an-cols');
      for (const blk of [renderBars('按引擎', a.byProvider), renderBars('按模型', a.byModel), renderBars('按项目', a.byProject)]) {
        if (blk) cols.append(blk);
      }
      content.append(cols);
    } catch (err) {
      if (!alive || err.status === 401) return;
      content.replaceChildren(el('p', 'sheet-muted', `统计暂不可用：${err.message}`));
    }
  };

  load();
  wrap._cleanup = () => { alive = false; };
  return wrap;
}
