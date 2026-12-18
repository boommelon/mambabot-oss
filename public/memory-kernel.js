// L0 System Kernel (Static System Prompt) UI tab, module switch rows, L3 editor & live Turn-0 preview.
// Pure view module: zero reverse imports from memory.js (callbacks passed down to guarantee 0 cycles).
import { el } from './dom.js';
import { icon } from './icons.js';
import { drillGroup, drillRow } from './drilldown.js';

let previewOpen = false;
const pendingIds = new Set();

function makeSwitch(checked, label, onToggle) {
  let state = Boolean(checked);
  const btn = el('button', 'switch');
  btn.type = 'button';
  btn.setAttribute('role', 'switch');
  btn.setAttribute('aria-label', label);
  btn.setAttribute('aria-checked', String(state));
  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (btn.disabled) return;
    const next = !state;
    state = next;
    btn.setAttribute('aria-checked', String(next));
    btn.disabled = true;
    const ok = await onToggle(next);
    btn.disabled = false;
    if (!ok) {
      state = !next;
      btn.setAttribute('aria-checked', String(state));
    }
  });
  return btn;
}

/** Renders the L2 "思维内核" tab inside #memory-dialog. */
export function buildKernelTab({ kernel, preview, meta }, acts) {
  const wrap = el('div', 'mem-list');
  const k = kernel || { enabled: true, maxChars: 3500, blocks: [] };
  const p = preview || { text: '', activeCount: 0, totalCount: 0, charCount: 0, maxChars: k.maxChars || 3500, estTokens: 0, omittedBlocks: [], truncatedBlocks: [] };
  const catLabels = meta?.categoryLabels || {};

  // 1. Header card with master dynamic toggle + budget bar + primary actions
  const headCard = el('div', 'mem-panel');
  const headRow = el('div', 'mem-kern-head');
  const titleBox = el('div', 'mem-kern-title');
  titleBox.append(
    el('h4', 'mem-sec-h', '常驻思维内核（L0 System Prompt）'),
    el('p', 'sheet-muted', '独立于事实记忆库，所有新对话第 0 轮必发；每个模块均可随时动态启停。'),
  );
  const masterSw = makeSwitch(k.enabled !== false, '启用常驻思维内核', async (on) => acts.toggleGlobal(on));
  headRow.append(titleBox, masterSw);
  headCard.append(headRow);

  const warnParts = [];
  if (p.omittedBlocks?.length) warnParts.push(`${p.omittedBlocks.length} 块超预算省略`);
  if (p.truncatedBlocks?.length) warnParts.push(`${p.truncatedBlocks.length} 块已裁剪`);
  const budgetText = k.enabled === false
    ? `内核总开关已暂停（已配置 ${k.blocks.length} 块，新对话不注入）`
    : `生效 ${p.activeCount}/${p.totalCount} 块 · ${p.charCount}/${p.maxChars} 字（约 ${p.estTokens} tok）${warnParts.length ? ` · ${warnParts.join('，')}` : ''}`;

  const budgetBar = el('div', 'mem-budget-bar');
  budgetBar.append(el('span', warnParts.length ? 'mem-warn' : '', budgetText));

  const pct = p.maxChars > 0 ? Math.min(100, Math.round((p.charCount / p.maxChars) * 100)) : 0;
  const meter = el('div', 'mem-meter');
  const fill = el('div', `mem-meter-fill${pct >= 90 ? ' warn' : ''}`);
  fill.style.width = `${pct}%`;
  meter.append(fill);
  headCard.append(budgetBar, meter);

  const actsRow = el('div', 'mem-act-row');
  const addBtn = el('button', 'btn btn-primary btn-sm');
  addBtn.type = 'button';
  addBtn.append(icon('plus', 14), el('span', '', '新增模块'));
  addBtn.addEventListener('click', () => acts.openEditor(null));

  const tplBtn = el('button', 'btn btn-ghost btn-sm');
  tplBtn.type = 'button';
  tplBtn.append(icon('sparkles', 14), el('span', '', k.blocks.length ? '补全推荐模板' : '一键载入推荐模板'));
  tplBtn.addEventListener('click', () => acts.applyTemplates());

  const prevBtn = el('button', 'btn btn-ghost btn-sm');
  prevBtn.type = 'button';
  prevBtn.setAttribute('aria-expanded', String(previewOpen));
  prevBtn.append(el('span', '', previewOpen ? '收起初始预览' : '预览初始 Prompt'));
  prevBtn.addEventListener('click', () => {
    previewOpen = !previewOpen;
    acts.rerender();
  });

  actsRow.append(addBtn, tplBtn, prevBtn);
  headCard.append(actsRow);

  if (previewOpen) {
    const pre = el('pre', 'mem-code mem-kern-preview');
    pre.textContent = p.text || '（当前没有启用的常驻思维内核内容；点击「新增模块」或「一键载入推荐模板」即可立即生效）';
    headCard.append(pre);
  }
  wrap.append(headCard);

  // 2. Module list with instant inline switches (touch-safe via drilldown.css .dd-row-trail .switch::before)
  if (!k.blocks.length) {
    const empty = el('div', 'mem-empty');
    empty.append(
      el('p', '', '还没有配置常驻思维内核模块'),
      el('p', 'sheet-muted', '把第一性原理、专业转译、研究与特征建模等跨任务原则放在这里，和事实记忆分开管理。'),
    );
    wrap.append(empty);
    return wrap;
  }

  wrap.append(drillGroup(`思维模块 (${k.blocks.length})`, k.blocks.map((b) => {
    const sw = makeSwitch(b.enabled, `切换模块 ${b.title}`, async (on) => {
      if (pendingIds.has(b.id)) return false;
      pendingIds.add(b.id);
      try { return await acts.toggleBlock(b.id, on); }
      finally { pendingIds.delete(b.id); }
    });
    const cat = catLabels[b.category] || b.category;
    return drillRow({
      iconName: 'sparkles',
      title: b.title,
      subtitle: `${cat} · ${b.body.replace(/\s+/g, ' ').trim()}`,
      badge: b.enabled ? '生效' : '已关',
      badgeTone: b.enabled && k.enabled !== false ? 'accent' : '',
      trailing: sw,
      chevron: false,
      onClick: () => acts.openEditor(b),
    });
  })));

  return wrap;
}

/** Renders the L3 Kernel Block Editor (create/edit/delete). */
export function buildKernelEditor(block, meta, { onSave, onDelete, onCancel }) {
  const form = el('form', 'mem-editor');
  const categories = meta?.categories || ['thinking', 'workflow', 'research', 'delivery', 'guardrail'];
  const catLabels = meta?.categoryLabels || {};

  const row1 = el('div', 'mem-form-grid');
  const titleIn = el('input');
  titleIn.placeholder = '模块标题（如：第一性原理与根因治理）';
  titleIn.value = block?.title || '';
  titleIn.required = true;

  const idIn = el('input');
  idIn.placeholder = '英文 slug（可选，如 first-principles）';
  idIn.value = block?.id || '';
  if (block) idIn.disabled = true;
  row1.append(titleIn, idIn);

  const row2 = el('div', 'mem-form-grid');
  const catSel = el('select');
  for (const c of categories) {
    const o = el('option', '', catLabels[c] || c);
    o.value = c;
    if ((block?.category || 'thinking') === c) o.selected = true;
    catSel.append(o);
  }
  const orderIn = el('input');
  orderIn.type = 'number';
  orderIn.placeholder = '排序权重（越小越靠前）';
  orderIn.value = String(block?.order ?? 50);
  row2.append(catSel, orderIn);

  const bodyIn = el('textarea');
  bodyIn.rows = 8;
  bodyIn.placeholder = '写清跨所有任务永远成立的思维方法论或硬性红线（保持精炼，避免塞入具体项目流水账）。';
  bodyIn.value = block?.body || '';
  bodyIn.required = true;

  const enLbl = el('label', 'mem-check');
  const enChk = el('input');
  enChk.type = 'checkbox';
  enChk.checked = block ? block.enabled !== false : true;
  enLbl.append(enChk, el('span', '', '启用此模块（新对话第 0 轮自动注入）'));

  const foot = el('div', 'mem-editor-acts');
  const saveBtn = el('button', 'btn btn-primary btn-sm', block ? '保存模块' : '创建模块');
  saveBtn.type = 'submit';
  const cancelBtn = el('button', 'btn btn-ghost btn-sm', '取消');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', onCancel);
  foot.append(saveBtn, cancelBtn);

  if (block && onDelete) {
    const delBtn = el('button', 'btn btn-ghost btn-sm danger-text', '删除');
    delBtn.type = 'button';
    delBtn.addEventListener('click', () => onDelete(block));
    foot.append(delBtn);
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      ...(idIn.value.trim() ? { id: idIn.value.trim() } : {}),
      title: titleIn.value.trim(),
      category: catSel.value,
      order: Number(orderIn.value) || 50,
      enabled: enChk.checked,
      body: bodyIn.value.trim(),
    };
    saveBtn.disabled = true;
    const ok = await onSave(payload, Boolean(block));
    if (!ok) saveBtn.disabled = false;
  });

  form.append(row1, row2, bodyIn, enLbl, foot);
  return form;
}
