// Zero-PII client-side behavior collector & calm surface-aware proactive UX optimization strips.
// Collects only allowlisted UI interaction slugs + coarse viewport/timing metrics, batched and
// flushed to this host (/api/behavior/events). Never reads or sends chat text, paths or URLs.
import { icon } from './icons.js';
import { el } from './dom.js';
import {
  editUiLayout, getLifecycle, getUiConfig, onLifecycleChange, onUiConfigChange, saveUiPatch, setLifecycle,
} from './ui-prefs.js';
import { getSurface, onSurfaceChange } from './widget-registry.js';

const FLUSH_MS = 12000;
const MAX_QUEUE = 20;
const QUICK_DISMISS_MS = 1500;
const REFRESH_WAKE_MS = 30 * 60 * 1000;

let hooks = {};
let queue = [];
let flushTimer = null;
let insights = null;
let lastLoadedAt = 0;
let lastWorkspaceMenuAt = 0;
let sessionSent = false;
let dockHost = null;
const openTimes = new Map(); // surface id -> { at, interacted }
const insightListeners = new Set();

function deviceBucket() {
  const w = window.innerWidth || 0;
  const fine = window.matchMedia?.('(hover: hover) and (pointer: fine)')?.matches;
  if (w < 768) return 'mobile';
  if (!fine && w < 1100) return 'tablet';
  return 'desktop';
}

function pointerKind() {
  return window.matchMedia?.('(pointer: fine)')?.matches ? 'fine' : 'coarse';
}

export function getBehaviorInsights() { return insights; }

export function onBehaviorInsightsChange(fn) {
  insightListeners.add(fn);
  return () => insightListeners.delete(fn);
}

export function setBehaviorInsights(next) {
  insights = next || null;
  if (next) lastLoadedAt = Date.now();
  if (next?.lifecycle) setLifecycle(next.lifecycle);
  for (const fn of insightListeners) {
    try { fn(insights); } catch { /* ignore */ }
  }
  syncBehaviorDock();
}

export function trackEvent(type, target = '', meta = {}) {
  if (!hooks.isAuthed?.() || getUiConfig().telemetry?.enabled === false) return;
  queue.push({
    ts: Date.now(),
    type,
    ...(target ? { target } : {}),
    meta: { device: deviceBucket(), pointer: pointerKind(), width: window.innerWidth || 0, ...meta },
  });
  if (queue.length >= MAX_QUEUE) flushEvents();
  else if (!flushTimer) flushTimer = setTimeout(() => flushEvents(), FLUSH_MS);
}

export function flushEvents({ beacon = false } = {}) {
  clearTimeout(flushTimer);
  flushTimer = null;
  if (!queue.length || !hooks.isAuthed?.() || getUiConfig().telemetry?.enabled === false) {
    queue = [];
    return;
  }
  const batch = queue.splice(0, 50);
  const payload = JSON.stringify({ events: batch });
  if (beacon && navigator.sendBeacon) {
    try {
      navigator.sendBeacon('/api/behavior/events', new Blob([payload], { type: 'application/json' }));
      return;
    } catch { /* fallback */ }
  }
  fetch('/api/behavior/events', {
    method: 'POST', credentials: 'same-origin', keepalive: beacon,
    headers: { 'Content-Type': 'application/json' }, body: payload,
  }).then((r) => (r.ok ? r.json() : null))
    .then((d) => { if (d?.lifecycle) setLifecycle(d.lifecycle); })
    .catch(() => { /* best effort */ });
}

export async function loadBehaviorInsights() {
  if (!hooks.isAuthed?.()) return null;
  try {
    const data = await hooks.api('/api/behavior/insights');
    setBehaviorInsights(data);
    return data;
  } catch {
    return insights;
  }
}

export async function ackBehavior(payload) {
  const data = await hooks.api('/api/behavior/ack', { method: 'POST', body: payload });
  setBehaviorInsights(data);
  return data;
}

export async function clearBehaviorData() {
  queue = [];
  const data = await hooks.api('/api/behavior', { method: 'DELETE' });
  setBehaviorInsights(data);
  hooks.toast?.('已清空本机使用行为记录');
  return data;
}

export function noteWorkspacePick() {
  lastWorkspaceMenuAt = Date.now();
}

export function onBehaviorAuthed() {
  if (!sessionSent) {
    sessionSent = true;
    trackEvent('session_start', '', { via: getUiConfig().preset || 'standard' });
  }
  loadBehaviorInsights();
}

export function onBehaviorLoggedOut() {
  flushEvents({ beacon: true });
  sessionSent = false;
  setBehaviorInsights(null);
}

/** Applies either an atomic Layout v2 operation or a legacy UI patch and acknowledges the suggestion. */
export async function applyBehaviorSuggestion(sg) {
  if (!sg) return false;
  if (sg.suggestedLayoutOps?.ops?.length) {
    await editUiLayout({ ...sg.suggestedLayoutOps, reason: sg.title }, { silent: true });
  } else if (sg.suggestedPatch) {
    await saveUiPatch(sg.suggestedPatch, { silent: true, reason: sg.title });
  } else {
    return false;
  }
  await ackBehavior({ id: sg.id, action: 'applied', baselineMetric: sg.metric ?? null });
  hooks.toast?.(`已应用：${sg.title}（可在设置或通知里撤销）`);
  return true;
}

/** Returns the top eligible proactive nudge for the current surface and lifecycle stage. */
export function pickActiveNudge() {
  const eff = getLifecycle()?.effective;
  if (eff && !eff.allowProactiveNudge) return null;
  if (!insights?.shouldPrompt || !insights.suggestions?.length) return null;
  const surface = getSurface();
  const surfaceMatched = insights.suggestions.filter((s) => !s.surface || s.surface === 'both' || s.surface === surface);
  const pool = eff?.nudgeHighOnly
    ? surfaceMatched.filter((s) => s.confidence === 'high')
    : surfaceMatched;
  return pool[0] || null;
}

/**
 * Calm, single-line neutral inline suggestion strip for familiar/veteran users.
 * Suppressed during onboarding (avoids clashing with starters) and in quiet guidance mode.
 */
export function buildBehaviorNudge({ dock = false } = {}) {
  const top = pickActiveNudge();
  if (!top) return null;

  const strip = el('div', `bh-strip${dock ? ' is-dock' : ''}`);
  strip.setAttribute('role', 'region');
  strip.setAttribute('aria-label', '界面优化建议');
  strip.title = top.reason;

  const main = el('div', 'bh-strip-main');
  main.append(icon('sparkles', 15), el('span', 'bh-strip-text', top.title));

  const acts = el('div', 'bh-strip-acts');
  if (top.suggestedLayoutOps?.ops?.length || top.suggestedPatch) {
    const applyBtn = el('button', 'bh-strip-btn primary', '应用');
    applyBtn.type = 'button';
    applyBtn.addEventListener('click', async () => {
      applyBtn.disabled = true;
      try {
        await applyBehaviorSuggestion(top);
      } catch (err) {
        applyBtn.disabled = false;
        if (err.status !== 401) hooks.toast?.(err.message);
      }
    });
    acts.append(applyBtn);
  }
  const chatBtn = el('button', 'bh-strip-btn', '聊聊');
  chatBtn.type = 'button';
  chatBtn.addEventListener('click', () => {
    ackBehavior({ id: top.id, action: 'snooze_prompt' }).catch(() => {});
    hooks.askAi?.('请读取我最近的本机使用习惯洞察（get_behavior_insights），结合最近时间趋势和我的设备习惯逐条跟我说说哪些界面或功能值得开启、调整或精简，等我确认后你再帮我改');
  });
  const dismissBtn = el('button', 'bh-strip-close');
  dismissBtn.type = 'button';
  dismissBtn.setAttribute('aria-label', '7 天内暂不提醒此项');
  dismissBtn.title = '7 天内暂不提醒此项';
  dismissBtn.append(icon('x', 14));
  dismissBtn.addEventListener('click', async () => {
    strip.remove();
    try { await ackBehavior({ id: top.id, action: 'snoozed', days: 7, baselineMetric: top.metric ?? null }); } catch { /* ignore */ }
  });
  acts.append(chatBtn, dismissBtn);
  strip.append(main, acts);
  return strip;
}

/** Keeps the calm above-composer dock in sync when inside an active idle conversation. */
export function syncBehaviorDock() {
  if (!dockHost) return;
  const show = Boolean(
    hooks.isAuthed?.()
    && hooks.hasConversation?.()
    && !hooks.isLive?.()
    && (window.innerHeight || 0) >= 420
    && pickActiveNudge(),
  );
  if (!show) {
    dockHost.hidden = true;
    dockHost.replaceChildren();
    return;
  }
  const strip = buildBehaviorNudge({ dock: true });
  if (!strip) {
    dockHost.hidden = true;
    dockHost.replaceChildren();
    return;
  }
  dockHost.replaceChildren(strip);
  dockHost.hidden = false;
}

/* ---------------- passive DOM instrumentation ---------------- */

const PANEL_MAP = [
  ['files-panel', 'files'], ['term-panel', 'terminal'], ['browser-panel', 'browser'], ['side-panel', 'side'],
];
const DIALOG_MAP = [
  ['center-dialog', 'center'], ['tasks-dialog', 'tasks'], ['monitor-dialog', 'monitor'],
  ['settings-dialog', 'settings'],
];

function markInteracted(target) {
  if (!(target instanceof Element)) return;
  const dlg = target.closest('dialog[open]');
  if (dlg && !target.closest('[data-close]') && target !== dlg) {
    const d = DIALOG_MAP.find(([id]) => id === dlg.id);
    if (d && openTimes.has(d[1])) openTimes.get(d[1]).interacted = true;
  }
  const pnl = target.closest('aside.bpanel');
  if (pnl && !target.closest('.bp-close, .bp-back')) {
    const p = PANEL_MAP.find(([id]) => id === pnl.id);
    if (p && openTimes.has(p[1])) openTimes.get(p[1]).interacted = true;
  }
}

function watchSurfaces() {
  const obs = new MutationObserver((muts) => {
    for (const m of muts) {
      const node = m.target;
      const pEntry = PANEL_MAP.find(([id]) => id === node.id);
      if (pEntry) {
        const [, name] = pEntry;
        const open = !node.hidden;
        if (open && !openTimes.has(name)) {
          const via = Date.now() - lastWorkspaceMenuAt < 800 ? 'workspace_menu' : 'direct';
          openTimes.set(name, { at: Date.now(), interacted: false });
          trackEvent('panel_open', name, { via });
        } else if (!open && openTimes.has(name)) {
          const rec = openTimes.get(name);
          openTimes.delete(name);
          const ms = Date.now() - rec.at;
          trackEvent('panel_close', name, { ms });
          if (ms < QUICK_DISMISS_MS && !rec.interacted) trackEvent('quick_dismiss', name, { ms });
        }
        continue;
      }
      const dEntry = DIALOG_MAP.find(([id]) => id === node.id);
      if (dEntry) {
        const [, name] = dEntry;
        const open = node.hasAttribute('open');
        if (open && !openTimes.has(name)) {
          openTimes.set(name, { at: Date.now(), interacted: false });
          if (name === 'center') trackEvent('center_open', 'center');
        } else if (!open && openTimes.has(name)) {
          const rec = openTimes.get(name);
          openTimes.delete(name);
          const ms = Date.now() - rec.at;
          if (ms < QUICK_DISMISS_MS && !rec.interacted && name !== 'center') trackEvent('quick_dismiss', name, { ms });
        }
      }
    }
  });
  for (const [id] of PANEL_MAP) {
    const elNode = document.getElementById(id);
    if (elNode) obs.observe(elNode, { attributes: true, attributeFilter: ['hidden'] });
  }
  for (const [id] of DIALOG_MAP) {
    const elNode = document.getElementById(id);
    if (elNode) obs.observe(elNode, { attributes: true, attributeFilter: ['open'] });
  }
}

export function initBehavior(h) {
  hooks = h;
  watchSurfaces();
  const wrap = document.querySelector('.composer-wrap');
  const form = document.getElementById('composer');
  if (wrap && form && !document.getElementById('bh-dock')) {
    dockHost = el('div', 'bh-dock');
    dockHost.id = 'bh-dock';
    dockHost.hidden = true;
    wrap.insertBefore(dockHost, form);
  }
  document.addEventListener('pointerdown', (e) => markInteracted(e.target), { capture: true, passive: true });
  document.addEventListener('scroll', (e) => markInteracted(e.target), { capture: true, passive: true });
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!(t instanceof Element)) return;
    markInteracted(t);
    if (t.closest('#workspace-btn')) trackEvent('workspace_menu_open', 'workspace');
    const modBtn = t.closest('#center-dialog [data-module]');
    if (modBtn) trackEvent('center_module', modBtn.dataset.module);
    if (t.closest('#sb-collapse, #menu')) trackEvent('sidebar_toggle', 'sidebar');
    const stopBtn = t.closest('#stop');
    if (stopBtn) trackEvent(stopBtn.classList.contains('steer') ? 'reply_steer' : 'reply_stop', 'composer');
    const act = t.closest('button[data-action]');
    if (act?.dataset.action === 'edit') trackEvent('message_edit', 'message');
    if (act?.dataset.action === 'regenerate') trackEvent('message_regen', 'message');
    if (t.closest('#model-pop .model-opt')) trackEvent('model_switch', 'model');
    if (t.closest('#slash-pop .slash-opt')) trackEvent('slash_use', 'slash');
    const starterBtn = t.closest('.starter-pill');
    if (starterBtn) trackEvent('starter_click', starterBtn.dataset.starter || 'starter');
    if (t.closest('.path-link, a[data-upload]')) trackEvent('file_preview', 'reader');
  }, { capture: true, passive: true });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushEvents({ beacon: true });
    else if (hooks.isAuthed?.() && Date.now() - lastLoadedAt > REFRESH_WAKE_MS) loadBehaviorInsights();
  });
  window.addEventListener('pagehide', () => flushEvents({ beacon: true }));
  window.addEventListener('resize', syncBehaviorDock, { passive: true });
  onSurfaceChange(syncBehaviorDock);
  onLifecycleChange(syncBehaviorDock);
  onUiConfigChange((_, src) => {
    if (src === 'local') loadBehaviorInsights();
    else syncBehaviorDock();
  });
}
