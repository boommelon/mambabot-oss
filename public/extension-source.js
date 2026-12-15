import { el } from './dom.js';

let selected = null;
export function takeSource() {
  const view = selected;
  selected = null;
  return view;
}

export function extensionEvents(parts) {
  const groups = new Map();
  for (const part of parts) {
    const source = part.extension;
    const name = source?.name || part.name?.match(/^mcp__([\w.-]+?)__/)?.[1];
    if (!name) continue;
    const key = JSON.stringify([name, source?.runtime, source?.projectId]);
    const group = groups.get(key) || { name, source, counts: {} };
    const state = source?.result || part.state;
    group.counts[state] = (group.counts[state] || 0) + 1;
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function appendExtensionEvents(list, parts) {
  const groups = extensionEvents(parts);
  if (!groups.length) return;
  const wrapper = el('li', 'tool-li');
  const details = el('details', 'tool-lazy-detail');
  details.append(el('summary', '', '调用来源 · ' + groups.length));
  const labels = { done: '成功', declined: '拒绝', error: '失败', running: '请求中', unknown: '结果未知' };
  for (const { name, source, counts } of groups) {
    const stats = Object.entries(counts).map(([k, v]) => (labels[k] || '状态未知') + ' ' + v).join(' · ');
    details.append(el('p', 'eco-desc', [name, source?.runtime || '范围未知', stats].join(' · ')));
    if (!source) continue;
    const btn = el('button', 'link-btn', '查看当前配置');
    btn.type = 'button';
    btn.onclick = () => {
      selected = source;
      document.dispatchEvent(new CustomEvent('mb-open-settings', { detail: 'extensions' }));
      selected = null;
    };
    details.append(btn);
  }
  wrapper.append(details);
  list.append(wrapper);
}
