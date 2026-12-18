// One-click AI handoff document generator, `/handoff` command handler, and new-chat starter (OSS #29).
import { el } from './dom.js';
import { icon } from './icons.js';
import { getUiConfig } from './ui-prefs.js';
import { buildHandoffPrompt, buildHandoffTarget, buildResumePrompt, slugifyHandoffTopic } from './handoff-format.js';

export { buildHandoffPrompt, buildHandoffTarget, buildResumePrompt, slugifyHandoffTopic };

const $ = (id) => document.getElementById(id);

let h = {};
let cfgCache = null;
const listCache = new Map(); // workspaceKey -> { at, dir, docs, remote }
const LIST_TTL_MS = 15_000;
let emptySeq = 0;

export function invalidateHandoffCache(projectKey = null) {
  if (projectKey) listCache.delete(projectKey);
  else listCache.clear();
}

export function setCachedHandoffConfig(cfg) {
  cfgCache = cfg ? { ...cfg } : null;
}

async function fetchConfig(force = false) {
  if (cfgCache && !force) return cfgCache;
  const data = await h.api('/api/handoff-doc/config');
  cfgCache = data.config;
  return cfgCache;
}

async function fetchDocList(projectKey, force = false) {
  const key = projectKey || 'default';
  const hit = listCache.get(key);
  if (!force && hit && Date.now() - hit.at < LIST_TTL_MS) return hit;
  const data = await h.api(`/api/handoff-doc/list?project=${encodeURIComponent(key)}`);
  const entry = { at: Date.now(), dir: data.dir, docs: data.docs || [], remote: Boolean(data.remote) };
  listCache.set(key, entry);
  return entry;
}

function fmtShortTime(iso) {
  try {
    const d = new Date(iso);
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch { return ''; }
}

/** Sends the handoff generation prompt directly inside the active conversation. */
async function triggerGenerate({ topic, writeMemoryCard }) {
  const conv = h.currentConv?.();
  if (!conv?.id || !conv.hasMessages) {
    h.toast?.('当前对话还没有内容，无法生成交接文档');
    return false;
  }
  if (h.isLive?.() || h.isSending?.()) {
    h.toast?.('请等当前回复完成后再生成交接文档');
    return false;
  }
  let cfg;
  try {
    cfg = await fetchConfig();
  } catch (err) {
    if (err.status !== 401) h.toast?.(`读取交接模板失败：${err.message}`);
    return false;
  }
  const project = h.currentProject?.();
  const memEnabled = getUiConfig().memory?.enabled !== false;
  const { relPath, prompt } = buildHandoffPrompt({
    topic,
    conversationTitle: conv.title || '',
    dir: cfg.dir,
    template: cfg.template,
    writeMemoryCard: Boolean(writeMemoryCard),
    memoryEnabled: memEnabled,
    isRemote: Boolean(project?.remote),
  });
  invalidateHandoffCache(project?.id || 'default');
  h.sendInCurrent?.(prompt);
  h.toast?.(`已让当前 AI 编写交接文档：${relPath}`);
  return true;
}

/** Intercepts `/handoff` or `/handoff <topic>` in composer `send()`. Returns true if handled. */
export function handleHandoffCommand(text) {
  const m = String(text || '').match(/^\/handoff(?:\s+([\s\S]*))?$/);
  if (!m) return false;
  const topic = (m[1] || '').trim();
  if (!topic) {
    openHandoffDialog();
    return true;
  }
  fetchConfig().then((cfg) => triggerGenerate({ topic, writeMemoryCard: Boolean(cfg.writeMemoryCard) })).catch((err) => {
    if (err.status !== 401) h.toast?.(err.message);
  });
  return true;
}

/** Independent empty-screen pill (visible in both project and default empty screens, immune to onboarding fade). */
export function buildEmptyHandoffNode(project) {
  const key = project?.id || 'default';
  const wrap = el('div', 'empty-handoff');
  wrap.hidden = true;
  if (h.isAuthed && !h.isAuthed()) return wrap;
  const seq = ++emptySeq;
  fetchDocList(key).then((res) => {
    if (seq !== emptySeq || !wrap.isConnected) return;
    if (!res.docs.length) { wrap.hidden = true; return; }
    wrap.replaceChildren();
    const btn = el('button', 'empty-handoff-pill');
    btn.type = 'button';
    btn.append(icon('file-text', 15), el('span', '', `从交接文档继续（${res.docs.length} 份）`));
    btn.addEventListener('click', () => openHandoffDialog({ focusContinue: true }));
    wrap.append(btn);
    wrap.hidden = false;
  }).catch(() => {});
  return wrap;
}

function renderDocsList(host, { docs, dir, remote }, dlg) {
  host.replaceChildren();
  if (!docs.length) {
    host.append(el('p', 'sheet-muted ho-empty', remote
      ? `远程工作空间的本地目录 \`${dir}/\` 下暂无交接文档；如文档在远程主机上，可在文件面板中打开。`
      : `当前工作空间的 \`${dir}/\` 下还没有交接文档。`));
    return;
  }
  const ul = el('ul', 'ho-doc-list');
  for (const doc of docs) {
    const li = el('li', 'ho-doc-row');
    const meta = el('div', 'ho-doc-meta');
    meta.append(el('span', 'ho-doc-name', doc.name), el('span', 'ho-doc-sub', `${doc.relPath} · ${fmtShortTime(doc.mtime)}`));
    const acts = el('div', 'ho-doc-acts');
    const viewBtn = el('button', 'btn btn-ghost btn-sm', '预览');
    viewBtn.type = 'button';
    viewBtn.addEventListener('click', () => {
      dlg.close();
      h.openPath?.(doc.relPath);
    });
    const useBtn = el('button', 'btn btn-primary btn-sm', '以此开场');
    useBtn.type = 'button';
    useBtn.addEventListener('click', () => {
      dlg.close();
      h.startWithHandoff?.(doc.relPath, buildResumePrompt(doc.relPath));
    });
    acts.append(viewBtn, useBtn);
    li.append(meta, acts);
    ul.append(li);
  }
  host.append(ul);
}

export async function openHandoffDialog({ topic = '', focusContinue = false } = {}) {
  const dlg = $('handoff-dialog');
  const body = $('handoff-body');
  if (!dlg || !body) return;
  body.replaceChildren(el('p', 'sheet-muted', '正在加载交接设置…'));
  if (!dlg.open) dlg.showModal();

  const conv = h.currentConv?.();
  const project = h.currentProject?.();
  const projectKey = project?.id || 'default';
  const busy = Boolean(h.isLive?.() || h.isSending?.());
  const canGenerate = Boolean(conv?.id && conv.hasMessages && !busy);
  const memEnabled = getUiConfig().memory?.enabled !== false;

  let cfg;
  let docRes;
  try {
    [cfg, docRes] = await Promise.all([fetchConfig(true), fetchDocList(projectKey, true)]);
  } catch (err) {
    if (err.status !== 401) body.replaceChildren(el('p', 'sheet-error', err.message));
    return;
  }
  if (!dlg.open) return;

  const genSec = el('section', 'ho-sec');
  const head = el('div', 'sheet-section-head');
  const editTpl = el('button', 'link-btn', '编辑模板与目录 →');
  editTpl.type = 'button';
  editTpl.addEventListener('click', () => {
    dlg.close();
    h.openSettings?.('handoff-doc');
  });
  head.append(el('h3', 'sheet-h', '让当前 AI 写交接文档'), editTpl);
  genSec.append(head);

  const form = el('form', 'ho-form');
  const topicLabel = el('label', 'field-label', '交接主题');
  const topicInput = el('input');
  topicInput.type = 'text';
  topicInput.maxLength = 60;
  topicInput.autocomplete = 'off';
  topicInput.placeholder = '例如：登录重构阶段总结';
  topicInput.value = topic || conv?.title || '';
  topicLabel.append(topicInput);

  const pathPreview = el('p', 'ho-path-preview');
  const syncPreview = () => {
    const { relPath } = buildHandoffTarget(cfg.dir, topicInput.value || conv?.title || 'handoff');
    pathPreview.textContent = `保存路径：${relPath}`;
  };
  syncPreview();
  topicInput.addEventListener('input', syncPreview);

  const memCheck = el('input');
  memCheck.type = 'checkbox';
  memCheck.checked = Boolean(cfg.writeMemoryCard && memEnabled);
  memCheck.disabled = !memEnabled;
  const memLabel = el('label', 'ho-check');
  memLabel.append(memCheck, el('span', '', memEnabled
    ? '顺手写入 1 行共享记忆卡入口（跨引擎/新对话可见，不塞全文）'
    : '共享记忆已关闭（在设置中开启后可顺手写记忆入口）'));

  const secNote = el('p', 'ho-security-note');
  secNote.append(icon('shield', 14), el('span', '', '写入前会自动提醒 AI 不包含密码、API Key、令牌或私钥。'));

  const actions = el('div', 'ho-actions');
  const submit = el('button', 'btn btn-primary', '立即生成交接文档');
  submit.type = 'submit';
  submit.disabled = !canGenerate;
  actions.append(submit);
  if (!canGenerate) {
    actions.append(el('span', 'sheet-muted', busy ? '请等当前回复完成后再生成' : '当前对话还没有内容，请先进行对话或从下方续接'));
  }

  form.append(topicLabel, pathPreview, memLabel, secNote, actions);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!canGenerate) return;
    dlg.close();
    await triggerGenerate({ topic: topicInput.value.trim(), writeMemoryCard: memCheck.checked });
  });
  genSec.append(form);

  const contSec = el('section', 'ho-sec');
  const contHead = el('div', 'sheet-section-head');
  contHead.append(el('h3', 'sheet-h', `从已有交接文档继续${project ? ` · ${project.name}` : ''}`));
  const docsHost = el('div', 'ho-docs-host');
  renderDocsList(docsHost, docRes, dlg);
  contSec.append(contHead, docsHost);

  body.replaceChildren(genSec, contSec);
  if (focusContinue) contSec.scrollIntoView({ block: 'nearest' });
  else if (canGenerate) submit.focus();
}

export function initHandoffDoc(hooks) {
  h = hooks || {};
  const dlg = $('handoff-dialog');
  if (!dlg) return;
  dlg.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]') || e.target === dlg) dlg.close();
  });
}
