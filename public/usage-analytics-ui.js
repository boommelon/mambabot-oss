// Usage & Insights Center controller (mounted as Layer 2 inside Settings › 额度与用量).
// Keeps persistent module-level state across quota refreshes, L3 drilldown returns, and
// responsive breakpoint transitions; guards against stale fetch races via AbortController.
import { el } from './dom.js';
import { icon } from './icons.js';
import { closeDialogStack } from './dialog-nav.js';
import { fmtDuration, fmtPct, fmtTokens, fmtUsd, providerCls } from './usage-svg.js';
import { renderAttributionTab, renderOverviewTab } from './usage-charts.js';
import { renderPortraitTab, renderRhythmTab } from './usage-insights-views.js';

const PERIODS = [
  { days: 7, label: '近 7 天' },
  { days: 30, label: '近 30 天' },
  { days: 90, label: '近 90 天' },
  { days: 0, label: '全部' },
];

const SUBTABS = [
  { id: 'overview', label: '总览与趋势' },
  { id: 'attribution', label: '归因账本' },
  { id: 'rhythm', label: '时段与时长' },
  { id: 'portrait', label: '词云与画像' },
];

const CACHE_TTL_MS = 20_000;
const COMPACT_MQ = window.matchMedia('(max-width: 559px)');

// Persistent across L3 returns and breakpoint re-mounts
const uiState = {
  days: 7,
  scope: 'human',
  tab: 'overview',
  trendMetric: 'runs',
  trendMode: 'bar',
  attrMetric: 'tokens',
  activeProv: null,
  expanded: {},
  wcFilter: 'all',
  selectedWord: null,
};

const clientCache = new Map(); // `${days}:${scope}` -> { at, data }
let pendingTab = null;

export function setPendingAnalyticsTab(tab) {
  if (SUBTABS.some((t) => t.id === tab)) pendingTab = tab;
}

function jumpToConversation(h, cid) {
  if (!cid) return;
  const dlg = document.getElementById('settings-dialog');
  if (dlg?.open) closeDialogStack(dlg);
  h.openConversation?.(cid);
}

function buildProjectDetailNode(h, item, { days, scope, tzOffset }) {
  const box = el('div', 'ua-proj-detail');
  box.append(el('p', 'sheet-muted', `正在加载「${item.label}」的项目明细…`));
  let alive = true;
  const qs = `id=${encodeURIComponent(item.key)}&days=${days}&scope=${scope}&tzOffset=${tzOffset}`;
  h.api(`/api/usage/project?${qs}`).then(({ project: p }) => {
    if (!alive || !box.isConnected) return;
    box.replaceChildren();
    if (!p?.runs) {
      box.append(el('p', 'sheet-muted', '该周期下此项目暂无已结算调用记录。'));
      return;
    }
    const kpi = el('div', 'ua-bento ua-bento-compact');
    const tile = (val, lbl) => {
      const c = el('div', 'ua-kpi-tile');
      c.append(el('span', 'ua-kpi-lbl', lbl), el('strong', 'ua-kpi-val', val));
      return c;
    };
    kpi.append(
      tile(String(p.runs), '调用轮次'),
      tile(fmtTokens(p.tokens?.nonCacheRead || 0), '净 Tokens'),
      tile(fmtDuration(p.aiComputeMs || 0), 'AI 算力耗时'),
      tile(p.costUsd > 0 ? fmtUsd(p.costUsd) : '套餐内', 'API 折算'),
    );
    box.append(kpi);

    if (p.byProvider?.length) {
      const pCard = el('div', 'ua-card');
      pCard.append(el('h4', 'ua-card-title', '引擎分布'));
      const row = el('div', 'ua-proj-pills');
      for (const pr of p.byProvider) {
        const pill = el('span', 'ua-proj-pill');
        pill.append(
          el('span', `ua-dot ${providerCls(pr.key)}`),
          el('span', '', `${pr.label} · ${pr.runs} 次 · 净 ${fmtTokens(pr.nonCacheReadTokens)}`),
        );
        row.append(pill);
      }
      pCard.append(row);
      box.append(pCard);
    }

    if (p.conversations?.length) {
      const cCard = el('div', 'ua-card');
      cCard.append(el('h4', 'ua-card-title', `相关对话 (Top ${p.conversations.length})`));
      const list = el('div', 'ua-wc-convs');
      for (const c of p.conversations) {
        const btn = el('button', 'ua-conv-link ua-proj-conv');
        btn.type = 'button';
        const meta = el('span', 'ua-proj-conv-meta', `${c.runs} 轮 · 净 ${fmtTokens(c.nonCacheReadTokens)} · ${fmtDuration(c.aiComputeMs)}`);
        btn.append(icon('message', 14), el('span', 'ua-conv-title', c.title || '无标题对话'), meta, icon('arrow-up-right', 13));
        btn.addEventListener('click', () => jumpToConversation(h, c.id));
        list.append(btn);
      }
      cCard.append(list);
      box.append(cCard);
    }
  }).catch((err) => {
    if (!alive || err.status === 401) return;
    box.replaceChildren(el('p', 'sheet-error', `读取项目明细失败：${err.message}`));
  });
  box._cleanup = () => { alive = false; };
  return box;
}

export function analyticsBlock(h, nav = null) {
  if (pendingTab) {
    uiState.tab = pendingTab;
    pendingTab = null;
  }

  const wrap = el('section', 'us-analytics');
  let alive = true;
  let seq = 0;
  let ctrl = null;
  let currentData = null;

  const head = el('div', 'us-an-head');
  const titleWrap = el('div', 'us-an-title-wrap');
  const titleEl = el('strong', 'us-an-title', '历史用量与行为洞察中心');
  const historyNote = el('span', 'us-an-sub', '正在同步本机历史账本…');
  titleWrap.append(titleEl, historyNote);

  const controls = el('div', 'us-an-controls');
  const periodSeg = el('div', 'seg');
  periodSeg.setAttribute('role', 'radiogroup');
  periodSeg.setAttribute('aria-label', '统计周期');

  const syncPeriodSeg = () => {
    for (const btn of periodSeg.querySelectorAll('button')) {
      const on = Number(btn.dataset.days) === uiState.days;
      btn.setAttribute('aria-checked', String(on));
      btn.tabIndex = on ? 0 : -1;
    }
  };
  for (const p of PERIODS) {
    const b = el('button', '', p.label);
    b.type = 'button';
    b.dataset.days = String(p.days);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(p.days === uiState.days));
    b.tabIndex = p.days === uiState.days ? 0 : -1;
    b.addEventListener('click', () => {
      if (uiState.days === p.days) return;
      uiState.days = p.days;
      syncPeriodSeg();
      load();
    });
    periodSeg.append(b);
  }
  periodSeg.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const btns = [...periodSeg.querySelectorAll('button')];
    const i = btns.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    const nxt = e.key === 'Home' ? 0 : e.key === 'End' ? btns.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : btns.length - 1)) % btns.length;
    btns[nxt].focus();
    btns[nxt].click();
  });

  const scopeBtn = el('button', 'ua-scope-pill', '仅人工对话');
  scopeBtn.type = 'button';
  scopeBtn.setAttribute('aria-pressed', String(uiState.scope === 'all'));
  scopeBtn.addEventListener('click', () => {
    uiState.scope = uiState.scope === 'human' ? 'all' : 'human';
    load();
  });

  controls.append(periodSeg, scopeBtn);
  head.append(titleWrap, controls);

  // 4 Sub-Tabs bar (mirrors .mem-tabs single-row responsive behavior)
  const tabBar = el('div', 'ua-tabs');
  tabBar.setAttribute('role', 'tablist');
  tabBar.setAttribute('aria-label', '洞察视图分类');
  const syncTabs = () => {
    for (const btn of tabBar.querySelectorAll('button')) {
      const on = btn.dataset.subtab === uiState.tab;
      btn.setAttribute('aria-selected', String(on));
      btn.tabIndex = on ? 0 : -1;
    }
  };
  for (const t of SUBTABS) {
    const b = el('button', '', t.label);
    b.type = 'button';
    b.dataset.subtab = t.id;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(t.id === uiState.tab));
    b.tabIndex = t.id === uiState.tab ? 0 : -1;
    b.addEventListener('click', () => {
      if (uiState.tab === t.id) return;
      uiState.tab = t.id;
      syncTabs();
      renderBody();
    });
    tabBar.append(b);
  }
  tabBar.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const btns = [...tabBar.querySelectorAll('button')];
    const i = btns.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    const nxt = e.key === 'Home' ? 0 : e.key === 'End' ? btns.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : btns.length - 1)) % btns.length;
    btns[nxt].focus();
    btns[nxt].click();
  });

  const content = el('div', 'us-an-body');
  content.append(el('p', 'sheet-muted', '正在聚合本机历史对话、账本与行为数据…'));
  wrap.append(head, tabBar, content);

  const updateChrome = (a) => {
    const schedN = a?.runs?.scheduled || 0;
    const isAll = uiState.scope === 'all';
    scopeBtn.setAttribute('aria-pressed', String(isAll));
    scopeBtn.textContent = isAll
      ? `含定时任务${schedN ? ` (+${schedN})` : ''}`
      : (schedN ? `仅人工 · 已隐藏 ${schedN} 定时` : '仅人工对话');
    if (a?.meta) {
      const spanTxt = a.meta.range === 'all' ? `全部 ${a.meta.historyDays} 天` : `近 ${a.days} 天`;
      historyNote.textContent = `${spanTxt}（本机沉淀自 ${a.meta.historySince}，共 ${a.meta.historyDays} 天历史）`;
    }
  };

  const renderBody = () => {
    if (!alive) return;
    const a = currentData;
    if (!a) return;
    updateChrome(a);
    content.replaceChildren();

    const totalScoped = a.totalRuns || 0;
    const hasHuman = (a.circadian?.totalHuman || 0) > 0;
    if (!totalScoped && !hasHuman) {
      const empty = el('div', 'ua-empty');
      const hasHistory = (a.meta?.historyDays || 0) > (uiState.days || 0) && uiState.days > 0;
      empty.append(el('p', 'sheet-muted', uiState.days ? `近 ${uiState.days} 天暂无已结算的本地调用记录。` : '暂无本地调用记录，完成首次对话后会自动生成用量与洞察。'));
      if (hasHistory) {
        const allBtn = el('button', 'btn btn-ghost btn-sm', '切换到「全部」历史');
        allBtn.type = 'button';
        allBtn.addEventListener('click', () => {
          uiState.days = 0;
          syncPeriodSeg();
          load();
        });
        empty.append(allBtn);
      }
      content.append(empty);
      return;
    }

    const tzOffset = -new Date().getTimezoneOffset();
    const common = {
      isCompact: COMPACT_MQ.matches,
      onStateChange: () => renderBody(),
      onJumpTab: (t) => { uiState.tab = t; syncTabs(); renderBody(); },
      onOpenConv: (cid) => jumpToConversation(h, cid),
      onOpenBehaviorSettings: nav?.openSub ? () => nav.openSub('behavior') : null,
      onOpenProject: (item) => {
        if (!nav?.pushDetail) return;
        nav.pushDetail({
          id: `proj:${item.key}`,
          title: item.label,
          backLabel: '额度与用量',
          render: () => buildProjectDetailNode(h, item, { days: uiState.days, scope: uiState.scope, tzOffset }),
        });
      },
    };

    let view;
    if (uiState.tab === 'attribution') view = renderAttributionTab(a, uiState, common);
    else if (uiState.tab === 'rhythm') view = renderRhythmTab(a, uiState, common);
    else if (uiState.tab === 'portrait') view = renderPortraitTab(a, uiState, common);
    else view = renderOverviewTab(a, uiState, common);

    content.append(view);
  };

  const load = async (force = false) => {
    const my = ++seq;
    const tzOffset = -new Date().getTimezoneOffset();
    const key = `${uiState.days}:${uiState.scope}:${tzOffset}`;
    const hit = !force ? clientCache.get(key) : null;
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      currentData = hit.data;
      renderBody();
      return;
    }
    ctrl?.abort();
    ctrl = new AbortController();
    content.setAttribute('aria-busy', 'true');
    try {
      const qs = `days=${uiState.days}&scope=${encodeURIComponent(uiState.scope)}&tzOffset=${tzOffset}`;
      const { analytics: a } = await h.api(`/api/usage/analytics?${qs}`, { signal: ctrl.signal });
      if (!alive || my !== seq) return;
      // If human scope is empty but scheduled runs exist, fall back gently to all
      if (uiState.scope === 'human' && !a?.totalRuns && (a?.runs?.scheduled || 0) > 0) {
        uiState.scope = 'all';
        load(true);
        return;
      }
      clientCache.set(key, { at: Date.now(), data: a });
      currentData = a;
      renderBody();
    } catch (err) {
      if (err.name === 'AbortError' || !alive || my !== seq || err.status === 401) return;
      content.replaceChildren(el('p', 'sheet-muted', `历史统计暂不可用：${err.message}`));
    } finally {
      if (alive && my === seq) content.removeAttribute('aria-busy');
    }
  };

  const onCompactChange = () => {
    if (alive && currentData && uiState.tab === 'rhythm') renderBody();
  };
  COMPACT_MQ.addEventListener('change', onCompactChange);

  load();
  wrap._cleanup = () => {
    alive = false;
    ctrl?.abort();
    COMPACT_MQ.removeEventListener('change', onCompactChange);
  };
  return wrap;
}
