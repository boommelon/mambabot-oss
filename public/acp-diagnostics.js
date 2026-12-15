import { el } from './dom.js';

export function diagnosticSample(h) {
  const box = el('section', 'dd-detail-card');
  const hint = el('p', 'sheet-muted', '读取诊断状态…');
  const controls = el('div', 'dd-detail-acts');
  const preview = el('details');
  box.append(el('strong', '', 'ACP 会话诊断'), hint, controls, preview);
  const button = (label, click) => {
    const b = el('button', 'btn btn-sm btn-ghost', label);
    b.type = 'button';
    b.onclick = click;
    controls.append(b);
  };
  const refresh = async (action) => {
    controls.replaceChildren();
    preview.replaceChildren();
    preview.hidden = true;
    try {
      const { state, sample } = await h.api('/api/acp/diagnostics', action ? { method: 'POST', body: { action } } : {});
      if (state === 'off') {
        hint.textContent = '仅记录随后一次 ACP 对话的协议步骤、能力与错误码。两分钟内有效，不含消息正文，不自动上传。';
        button('开始一次采集', () => refresh('start'));
        return;
      }
      if (state === 'complete' && sample) {
        hint.textContent = '样例已生成。请先检查，再选择是否保存到本机。';
        const json = JSON.stringify(sample, null, 2);
        preview.hidden = false;
        preview.append(el('summary', '', '预览脱敏样例'), el('pre', 'dd-detail-body', json));
        button('保存样例', () => {
          const a = el('a');
          a.download = 'acp-sample.json';
          a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 1500);
        });
      } else {
        hint.textContent = state === 'listening' ? '请在两分钟内发起一次 ACP 对话，然后回到这里查看。' : '正在采集本次会话的协议步骤。';
        button('刷新状态', () => refresh());
      }
      button(sample ? '清除样例' : '取消采集', () => refresh('cancel'));
    } catch (e) {
      hint.textContent = e.message;
      button('重试', () => refresh());
    }
  };
  refresh();
  return box;
}
