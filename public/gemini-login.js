// Adds an Antigravity (Google AI) account from the web page: the server runs `agy login
// --no-browser` in a new profile (src/gemini-accounts.js); the owner opens Google's sign-in,
// signs in with the account to add, and pastes back the code Google's page shows. The account
// then appears in the picker and in Settings without any restart. Opened from both places.
import { el, iconButton } from './dom.js';

const POLL_MS = 900;
let dlg = null;
let ctx = null;
let pollTimer = null;
let view = { phase: 'idle' };

const stopPoll = () => { clearTimeout(pollTimer); pollTimer = null; };

function ensureDialog() {
  if (dlg) return dlg;
  dlg = el('dialog', 'dialog sheet glogin-sheet');
  dlg.setAttribute('aria-labelledby', 'glogin-title');
  const head = el('div', 'sheet-head');
  const title = el('h2', 'dialog-title', '添加 Antigravity 账号');
  title.id = 'glogin-title';
  const close = iconButton('x', '关闭', 'icon-btn');
  close.addEventListener('click', () => dlg.close());
  head.append(title, close);
  dlg.append(head, el('div', 'sheet-body glogin-body'));
  dlg.addEventListener('close', onClose);
  document.body.append(dlg);
  return dlg;
}

async function onClose() {
  stopPoll();
  const active = ['starting', 'awaiting_code', 'verifying'].includes(view.phase);
  if (active) await ctx.api('/api/gemini-accounts/login', { method: 'POST', body: { action: 'cancel' } }).catch(() => {});
  view = { phase: 'idle' };
}

function step(n, text) {
  const row = el('div', 'glogin-step');
  row.append(el('span', 'glogin-num', String(n)), el('span', 'glogin-step-text', text));
  return row;
}

function render(error = '') {
  const body = dlg.querySelector('.glogin-body');
  const nodes = [];
  if (view.phase === 'starting' || view.phase === 'idle') {
    nodes.push(el('p', 'dialog-text', '正在生成 Google 登录链接…'));
  } else if (view.phase === 'awaiting_code') {
    nodes.push(step(1, ctx.target ? `使用 ${ctx.target.email} 重新授权。登录其他邮箱不会更新原账号。` : '打开 Google 登录，用要添加的账号登录并同意授权。'));
    const open = el('a', 'btn btn-primary glogin-open', '打开 Google 登录');
    open.href = view.url;
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    nodes.push(open);
    nodes.push(step(2, '登录完成后页面会显示一串授权码，复制后粘贴到这里。'));
    const form = el('form', 'glogin-form');
    const input = el('input', 'glogin-code');
    input.type = 'text';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = '粘贴授权码（或整个回调网址）';
    input.setAttribute('aria-label', '授权码');
    const submit = el('button', 'btn btn-primary', ctx.target ? '确认授权' : '完成添加');
    submit.type = 'submit';
    form.append(input, submit);
    form.addEventListener('submit', (e) => { e.preventDefault(); sendCode(input.value); });
    nodes.push(form);
  } else if (view.phase === 'committing') {
    nodes.push(el('p', 'dialog-text', '正在更新账号并检查连接…'));
  } else if (view.phase === 'verifying') {
    nodes.push(el('p', 'dialog-text', '正在验证授权码…'));
  } else if (view.phase === 'done') {
    nodes.push(el('p', 'dialog-text', view.message || `已添加 ${view.email || '新账号'}。在模型菜单里选它就能用。`));
    const ok = el('button', 'btn btn-primary', '好的');
    ok.type = 'button';
    ok.addEventListener('click', () => dlg.close());
    nodes.push(ok);
  } else if (view.phase === 'failed') {
    nodes.push(el('p', 'dialog-text glogin-error', view.message || '登录没有完成'));
    const again = el('button', 'btn btn-primary', '重新开始');
    again.type = 'button';
    again.addEventListener('click', () => start());
    nodes.push(again);
  }
  if (error) nodes.push(el('p', 'glogin-error', error));
  body.replaceChildren(...nodes);
}

async function poll() {
  stopPoll();
  if (!dlg?.open) return;
  try {
    const { login } = await ctx.api('/api/gemini-accounts');
    if (login) view = login;
  } catch { /* keep polling */ }
  render();
  if (['starting', 'verifying', 'committing'].includes(view.phase)) pollTimer = setTimeout(poll, POLL_MS);
  if (view.phase === 'done') await ctx.reloadModels?.();
}

async function start() {
  view = { phase: 'starting' };
  render();
  try {
    const body = ctx.target ? { action: 'renew', account: ctx.target.id } : { action: 'start' };
    view = (await ctx.api('/api/gemini-accounts/login', { method: 'POST', body })).login;
  } catch (err) {
    view = { phase: 'failed', message: err.message };
  }
  render();
  if (['starting', 'verifying', 'committing'].includes(view.phase)) poll(); // e.g. already running in another tab
}

async function sendCode(code) {
  if (!code.trim()) { render('请先粘贴授权码'); return; }
  try {
    view = (await ctx.api('/api/gemini-accounts/login', { method: 'POST', body: { action: 'code', code } })).login;
  } catch (err) {
    render(err.message);
    return;
  }
  render();
  poll();
}

/** `hooks`: { api, reloadModels }. Picks up a sign-in already in progress. */
export function openGeminiLogin(hooks) {
  ctx = hooks;
  ensureDialog();
  dlg.querySelector('#glogin-title').textContent = hooks.target ? '重新登录 Antigravity' : '添加 Antigravity 账号';
  if (!dlg.open) dlg.showModal();
  start();
}
