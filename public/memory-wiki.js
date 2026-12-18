// L2/L3 Wiki-RAG UI helpers: [[wikilink]] outlinks/backlinks navigation chips & Wiki Linter audit view.
// Pure DOM view module: zero reverse imports from memory.js (strictly acyclic).
import { el } from './dom.js';
import { icon } from './icons.js';
import { drillGroup, drillRow } from './drilldown.js';

const LINT_TYPE_LABELS = {
  broken_link: '断链',
  conflict_pending: '待解冲突',
  oversize: '正文超长',
  duplicate_title: '标题重复',
  near_duplicate: '内容相似',
  stale: '长期未更新',
  orphan: '孤岛页',
};

/** Renders clickable Outlinks, Backlinks, and Unresolved (broken) [[wikilink]] chips inside L3 Card Detail. */
export function buildWikiLinksSection(card, cardById, { onOpenCard, onCreateSlug }) {
  const out = card.outlinks || [];
  const back = card.backlinks || [];
  const broken = card.unresolvedLinks || [];
  if (!out.length && !back.length && !broken.length) return null;

  const box = el('div', 'mem-panel mem-wiki-links');
  box.append(el('h4', 'mem-sec-h', 'Wiki 双向链接图谱'));

  const addChipGroup = (label, ids, kind) => {
    if (!ids.length) return;
    const row = el('div', 'mem-link-group');
    row.append(el('span', 'sheet-muted mem-link-lbl', `${label} (${ids.length})`));
    const chips = el('div', 'mem-link-chips');
    for (const slug of ids) {
      const target = cardById.get(slug);
      const isBroken = kind === 'broken' || !target || target.status === 'archived';
      const btn = el('button', `mem-link-chip${isBroken ? ' broken' : ''}`);
      btn.type = 'button';
      if (isBroken) {
        btn.append(
          icon(kind === 'broken' ? 'plus' : 'alert', 12),
          el('span', '', target?.status === 'archived' ? `${slug} (已归档)` : `[[${slug}]] · 新建`),
        );
        btn.addEventListener('click', () => {
          if (target?.status === 'archived') onOpenCard(slug);
          else onCreateSlug?.(slug);
        });
      } else {
        btn.append(icon('arrow-up-right', 12), el('span', '', target.title || slug));
        btn.addEventListener('click', () => onOpenCard(slug));
      }
      chips.append(btn);
    }
    row.append(chips);
    box.append(row);
  };

  addChipGroup('引用出链', out, 'out');
  addChipGroup('反向链接', back, 'back');
  addChipGroup('未建断链', broken, 'broken');
  return box;
}

/** Renders the L3 Wiki Linter health audit frame. */
export function buildWikiLintView(lint, { onOpenCard, onAskAi, onRefresh, refreshing = false }) {
  const wrap = el('div', 'mem-list');
  const sum = lint?.summary || { total: 0, errors: 0, warnings: 0, infos: 0 };
  const issues = lint?.issues || [];

  const head = el('div', 'mem-panel');
  head.append(
    el('h4', 'mem-sec-h', 'Wiki 知识库结构体检'),
    el('p', 'sheet-muted', sum.total
      ? `共发现 ${sum.total} 项（告警 ${sum.errors + sum.warnings} · 提示 ${sum.infos}），点击任意条目可直接跳转处理。`
      : '全部活跃记忆卡结构健康：零断链、零冲突、零重复与超长页。'),
  );

  const acts = el('div', 'mem-act-row');
  const refBtn = el('button', 'btn btn-ghost btn-sm');
  refBtn.type = 'button';
  refBtn.disabled = refreshing;
  refBtn.append(icon('refresh', 14), el('span', '', refreshing ? '体检中…' : '重新体检'));
  refBtn.addEventListener('click', onRefresh);

  const aiBtn = el('button', 'btn btn-primary btn-sm');
  aiBtn.type = 'button';
  aiBtn.append(icon('sparkles', 14), el('span', '', '让 AI 编译整理'));
  aiBtn.addEventListener('click', onAskAi);

  acts.append(refBtn, aiBtn);
  head.append(acts);
  wrap.append(head);

  if (!issues.length) return wrap;

  wrap.append(drillGroup(`体检发现 (${issues.length})`, issues.map((it) => {
    const tone = it.severity === 'error' ? 'danger' : it.severity === 'warn' ? 'warn' : '';
    return drillRow({
      iconName: it.severity === 'info' ? 'activity' : 'alert',
      title: it.title || it.cardId,
      subtitle: it.message,
      badge: LINT_TYPE_LABELS[it.type] || it.type,
      badgeTone: tone,
      onClick: () => onOpenCard(it.cardId),
    });
  })));
  return wrap;
}
