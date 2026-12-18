// Pure zero-PII behavior aggregation & rolling time-series habit-drift analyzer.
// Splits raw events by surface (desktop / touch), applies exponential recency decay
// (4-day half-life), and compares short-term activity rate against prior 21-day baseline.

export const DAY_MS = 24 * 60 * 60 * 1000;
export const WINDOW_MS = 14 * DAY_MS;
const HALF_LIFE_MS = 4 * DAY_MS;
const SHORT_DAYS = 3;
const FALLBACK_SHORT_DAYS = 7;
const BASE_DAYS = 21;

export const TOOL_LABELS = {
  files: '文件与阅读器', terminal: '终端面板', browser: '云端浏览器', side: '旁路提问',
};

export const MOD_LABELS = {
  files: '文件与阅读器', terminal: '终端面板', browser: '云端浏览器', side: '旁路提问',
  daily: '每日任务', todos: '待办清单', memory: '共享记忆', tasks: '定时任务', monitor: '设备监控',
  settings: '系统设置', usage: '额度与用量', git: 'Git 与文件快照', workbench: '效率工作台',
  upload: '上传文件', slash: '斜杠指令', perm: '权限模式', context: '上下文与花费', compact: '压缩上下文',
};

export const PRUNABLE_MODS = ['terminal', 'browser', 'side', 'daily', 'todos', 'tasks', 'monitor'];

const surfaceOf = (e) => {
  const dev = e?.meta?.device;
  if (dev === 'mobile' || dev === 'tablet') return 'touch';
  if (e?.meta?.pointer === 'coarse') return 'touch';
  return 'desktop';
};

const dayKey = (ts) => new Date(ts).toISOString().slice(0, 10);
const inc = (obj, k, n = 1) => { if (k) obj[k] = (obj[k] || 0) + n; };

function blankSurfaceStats() {
  return {
    total: 0, sessions: 0, panelOpens: {}, foldedPicks: {}, plusPicks: {},
    centerModules: {}, quickDismisses: {}, slotClicks: {}, usageOpens: 0,
    filePreviews: 0, modelSwitches: 0, replyStops: 0, steers: 0, followups: 0,
    activeDays: new Set(),
  };
}

function signalKeysOf(e) {
  switch (e.type) {
    case 'panel_open':
    case 'workspace_menu_pick':
    case 'plus_menu_pick':
    case 'center_module':
    case 'slot_click':
      return e.target ? [e.target] : [];
    case 'usage_open':
      return ['usage'];
    case 'file_preview':
      return ['files'];
    case 'slash_use':
      return ['slash'];
    case 'model_switch':
      return ['model'];
    case 'settings_tab':
      return e.target === 'usage' ? ['usage'] : [];
    default:
      return [];
  }
}

/** Compares recent usage rate (3d, or 7d if sparse) against prior baseline (up to 21d) with decay. */
export function analyzeDrift(events, { nowMs = Date.now(), shortDays = SHORT_DAYS, baseDays = BASE_DAYS } = {}) {
  const valid = (events || []).filter((e) => e && Number.isFinite(e.ts) && e.ts <= nowMs + 60_000 && e.ts >= nowMs - baseDays * DAY_MS);
  const short3Cut = nowMs - shortDays * DAY_MS;
  const days3 = new Set(valid.filter((e) => e.ts >= short3Cut).map((e) => dayKey(e.ts)));
  const effShortDays = days3.size >= 2 ? shortDays : FALLBACK_SHORT_DAYS;
  const shortCut = nowMs - effShortDays * DAY_MS;

  const recentDays = new Set();
  const baseDaysSet = new Set();
  const recentSurface = { desktop: 0, touch: 0 };
  const baseSurface = { desktop: 0, touch: 0 };
  const signals = new Map();

  const touchSignal = (surface, key) => {
    const id = `${surface}:${key}`;
    let rec = signals.get(id);
    if (!rec) {
      rec = { surface, key, recent: 0, base: 0, weighted: 0, recentDays: new Set(), baseDays: new Set() };
      signals.set(id, rec);
    }
    return rec;
  };

  for (const e of valid) {
    const surf = surfaceOf(e);
    const dk = dayKey(e.ts);
    const isRecent = e.ts >= shortCut;
    const w = 0.5 ** (Math.max(0, nowMs - e.ts) / HALF_LIFE_MS);
    if (isRecent) { recentDays.add(dk); recentSurface[surf] += 1; }
    else { baseDaysSet.add(dk); baseSurface[surf] += 1; }
    for (const k of signalKeysOf(e)) {
      const rec = touchSignal(surf, k);
      rec.weighted += w;
      if (isRecent) { rec.recent += 1; rec.recentDays.add(dk); }
      else { rec.base += 1; rec.baseDays.add(dk); }
    }
  }

  const rDays = Math.max(1, recentDays.size);
  const bDays = baseDaysSet.size;
  const hasBaseline = bDays >= 3;
  const metrics = {};
  const emerging = [];
  const cooling = [];

  for (const [id, r] of signals) {
    const recentRate = Number((r.recent / rDays).toFixed(2));
    const baseRate = bDays ? Number((r.base / bDays).toFixed(2)) : 0;
    const driftRatio = Number(((recentRate + 0.5) / (baseRate + 0.5)).toFixed(2));
    let trend = 'steady';
    if (r.recent >= 4 && ((hasBaseline && driftRatio >= 1.8) || (!hasBaseline && r.recent >= 6))) {
      trend = 'emerging';
      emerging.push({ surface: r.surface, key: r.key, recent: r.recent, driftRatio, weighted: Number(r.weighted.toFixed(1)) });
    } else if (hasBaseline && r.base >= 5 && r.recent === 0 && rDays >= 3) {
      trend = 'cooling';
      cooling.push({ surface: r.surface, key: r.key, base: r.base });
    } else if (r.weighted >= 5 && r.recentDays.size >= 2) {
      trend = 'sustained';
    }
    metrics[id] = {
      surface: r.surface, key: r.key, recent: r.recent, base: r.base,
      weighted: Number(r.weighted.toFixed(2)), recentDays: r.recentDays.size,
      recentRate, baseRate, driftRatio, trend,
    };
  }

  emerging.sort((a, b) => b.weighted - a.weighted);
  const rTot = recentSurface.desktop + recentSurface.touch;
  const bTot = baseSurface.desktop + baseSurface.touch;
  const recentTouchShare = rTot ? Number((recentSurface.touch / rTot).toFixed(2)) : 0;
  const baseTouchShare = bTot ? Number((baseSurface.touch / bTot).toFixed(2)) : 0;

  return {
    shortWindowDays: effShortDays,
    recentActiveDays: recentDays.size,
    baselineActiveDays: bDays,
    hasBaseline,
    recentTouchShare,
    baseTouchShare,
    touchShift: hasBaseline ? Number((recentTouchShare - baseTouchShare).toFixed(2)) : 0,
    emerging: emerging.slice(0, 8),
    cooling: cooling.slice(0, 8),
    metrics,
  };
}

/** Aggregates raw events in the analysis window into counts, surface splits, and drift. */
export function summarizeBehavior(events, { nowMs = Date.now(), windowMs = WINDOW_MS } = {}) {
  const cutoff = nowMs - windowMs;
  const recent = (events || []).filter((e) => e && e.ts >= cutoff);
  const days = new Set();
  const deviceCounts = { desktop: 0, mobile: 0, tablet: 0 };
  const bySurfaceRaw = { desktop: blankSurfaceStats(), touch: blankSurfaceStats() };
  const panelOpens = {};
  const foldedPicks = {};
  const centerModules = {};
  const quickDismisses = {};
  const plusPicks = {};
  const fileKinds = {};
  const settingsTabs = {};
  const slotClicks = {};
  let sessions = 0;
  let desktopSessions = 0;
  let wideDesktopSessions = 0;
  let replyStops = 0;
  let followups = 0;
  let steers = 0;
  let modelSwitches = 0;
  let slashUses = 0;
  let filePreviews = 0;
  let workspaceMenuOpens = 0;
  let centerOpens = 0;
  let usageOpens = 0;
  let sidebarToggles = 0;

  for (const e of recent) {
    const dk = dayKey(e.ts);
    days.add(dk);
    const dev = e.meta?.device;
    if (dev && dev in deviceCounts) deviceCounts[dev] += 1;
    const surf = bySurfaceRaw[surfaceOf(e)];
    surf.total += 1;
    surf.activeDays.add(dk);

    switch (e.type) {
      case 'session_start':
        sessions += 1;
        surf.sessions += 1;
        if (dev === 'desktop') {
          desktopSessions += 1;
          if ((e.meta?.width || 0) >= 1360) wideDesktopSessions += 1;
        }
        break;
      case 'panel_open':
        inc(panelOpens, e.target);
        inc(surf.panelOpens, e.target);
        if (e.meta?.via === 'workspace_menu' || e.meta?.via === 'topbar_menu') {
          inc(foldedPicks, e.target);
          inc(surf.foldedPicks, e.target);
        }
        break;
      case 'workspace_menu_open': workspaceMenuOpens += 1; break;
      case 'workspace_menu_pick': inc(foldedPicks, e.target); inc(surf.foldedPicks, e.target); break;
      case 'center_open': centerOpens += 1; break;
      case 'center_module': inc(centerModules, e.target); inc(surf.centerModules, e.target); break;
      case 'plus_menu_pick': inc(plusPicks, e.target); inc(surf.plusPicks, e.target); break;
      case 'slot_click': inc(slotClicks, e.target); inc(surf.slotClicks, e.target); break;
      case 'quick_dismiss': inc(quickDismisses, e.target); inc(surf.quickDismisses, e.target); break;
      case 'usage_open': usageOpens += 1; surf.usageOpens += 1; break;
      case 'sidebar_toggle': sidebarToggles += 1; break;
      case 'settings_tab':
        inc(settingsTabs, e.target);
        if (e.target === 'usage') { usageOpens += 1; surf.usageOpens += 1; }
        break;
      case 'reply_stop': replyStops += 1; surf.replyStops += 1; break;
      case 'reply_followup': followups += 1; surf.followups += 1; break;
      case 'reply_steer': steers += 1; surf.steers += 1; break;
      case 'model_switch': modelSwitches += 1; surf.modelSwitches += 1; break;
      case 'slash_use': slashUses += 1; break;
      case 'file_preview':
        filePreviews += 1;
        surf.filePreviews += 1;
        if (e.meta?.kind) inc(fileKinds, e.meta.kind);
        break;
      default: break;
    }
  }

  const bySurface = {
    desktop: { ...bySurfaceRaw.desktop, activeDays: bySurfaceRaw.desktop.activeDays.size },
    touch: { ...bySurfaceRaw.touch, activeDays: bySurfaceRaw.touch.activeDays.size },
  };
  const totalDev = bySurface.desktop.total + bySurface.touch.total;
  const touchRatio = totalDev ? Number((bySurface.touch.total / totalDev).toFixed(2)) : 0;
  const dominantSurface = touchRatio >= 0.7 ? 'touch' : touchRatio <= 0.3 && totalDev > 0 ? 'desktop' : 'balanced';

  return {
    windowDays: Math.round(windowMs / DAY_MS),
    totalEvents: recent.length,
    activeDays: days.size,
    sessions,
    wideDesktopRatio: desktopSessions ? Number((wideDesktopSessions / desktopSessions).toFixed(2)) : 0,
    touchRatio,
    dominantSurface,
    deviceCounts,
    bySurface,
    panelOpens,
    foldedPicks,
    centerOpens,
    centerModules,
    plusPicks,
    slotClicks,
    quickDismisses,
    replyStops,
    followups,
    steers,
    modelSwitches,
    slashUses,
    filePreviews,
    fileKinds,
    workspaceMenuOpens,
    usageOpens,
    sidebarToggles,
    settingsTabs,
    drift: analyzeDrift(events, { nowMs }),
  };
}
