// Settings L3 subpage for configuring AI handoff document directory, template, and memory-card option (OSS #29).
import { el } from './dom.js';
import { toggleRow } from './settings-sections.js';
import { invalidateHandoffCache, setCachedHandoffConfig } from './handoff-doc.js';

export function handoffSettingsSection(section, h) {
  const sec = section('交接文档模板与目录');
  const box = el('div', 'ho-set-box');
  box.append(el('p', 'sheet-muted', '正在读取交接文档配置…'));
  sec.append(box);

  let alive = true;
  sec._cleanup = () => { alive = false; };

  async function load() {
    try {
      const { config } = await h.api('/api/handoff-doc/config');
      if (!alive) return;
      setCachedHandoffConfig(config);
      render(config);
    } catch (err) {
      if (alive) box.replaceChildren(el('p', 'sheet-error', err.message));
    }
  }

  function render(cfg) {
    box.replaceChildren();
    box.append(el('p', 'sheet-muted', '在对话里点「+ → 写交接文档」或输入 /handoff 时，会让当前 AI 按这里的目录与模板整理交接文件。'));

    const form = el('form', 'mc-form ho-set-form');
    const dirWrap = el('div', 'field');
    const dirLabel = el('label', 'field-label', '存放目录（相对工作空间根目录）');
    const dirInput = el('input');
    dirInput.type = 'text';
    dirInput.maxLength = 120;
    dirInput.autocomplete = 'off';
    dirInput.spellcheck = false;
    dirInput.placeholder = 'docs/handoffs';
    dirInput.value = cfg.dir || 'docs/handoffs';
    dirLabel.append(dirInput);
    dirWrap.append(dirLabel, el('p', 'sheet-muted', '文件名会自动按「YYYY-MM-DD-主题.md」生成，可直接在文件面板打开。'));

    let writeMem = Boolean(cfg.writeMemoryCard);
    const memToggle = toggleRow(
      '默认顺手写入 1 行共享记忆卡入口',
      '仅写入「接手先读 xxx 文件」一行指针，方便其他 AI 引擎开局发现，不塞入全文。',
      writeMem,
      (on) => { writeMem = on; },
    );

    const tplWrap = el('div', 'field');
    const tplLabel = el('label', 'field-label', '交接文档模板（支持 {{topic}}、{{date}}、{{conversation}}）');
    const tplArea = el('textarea');
    tplArea.rows = 14;
    tplArea.maxLength = 8000;
    tplArea.value = cfg.template || '';
    tplLabel.append(tplArea);
    tplWrap.append(tplLabel);

    const errEl = el('p', 'form-error');
    errEl.hidden = true;

    const bar = el('div', 'ho-set-actions');
    const saveBtn = el('button', 'btn btn-primary btn-sm', '保存模板设置');
    saveBtn.type = 'submit';
    const resetBtn = el('button', 'btn btn-ghost btn-sm', '恢复默认模板');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', async () => {
      resetBtn.disabled = true;
      errEl.hidden = true;
      try {
        const res = await h.api('/api/handoff-doc/reset', { method: 'POST', body: {} });
        setCachedHandoffConfig(res.config);
        invalidateHandoffCache();
        if (alive) render(res.config);
        h.toast?.('已恢复默认交接模板');
      } catch (err) {
        if (err.status !== 401) { errEl.textContent = err.message; errEl.hidden = false; }
      } finally { resetBtn.disabled = false; }
    });
    bar.append(saveBtn, resetBtn);

    form.append(dirWrap, memToggle, tplWrap, errEl, bar);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      saveBtn.disabled = true;
      errEl.hidden = true;
      try {
        const res = await h.api('/api/handoff-doc/config', {
          method: 'PUT',
          body: { dir: dirInput.value.trim(), template: tplArea.value, writeMemoryCard: writeMem },
        });
        setCachedHandoffConfig(res.config);
        invalidateHandoffCache();
        if (alive) render(res.config);
        h.toast?.('交接文档模板已保存');
      } catch (err) {
        if (err.status !== 401) { errEl.textContent = err.message; errEl.hidden = false; }
      } finally { saveBtn.disabled = false; }
    });
    box.append(form);
  }

  load();
  return sec;
}
