// Per-project recent-chat folding for the sidebar (OSS #30):
// - Pinned, running, and approval-waiting chats never count against the recent-N cap and stay visible.
// - The currently open chat (or batch-selected chats) count normally when already in the recent N,
//   and stay pinned into view when they fall beyond the first N so the user never loses them.

const STORAGE_KEY = 'aw.projChatMore';

export function isExemptChat(chat) {
  if (!chat) return false;
  return Boolean(
    chat.pinned
    || chat.running
    || chat.activityState === 'running'
    || chat.activityState === 'approval',
  );
}

export function isProtectedChat(chat, { activeConvId = null, selectedIds = null } = {}) {
  if (!chat) return false;
  return Boolean(
    (activeConvId && chat.id === activeConvId)
    || (selectedIds && selectedIds.has(chat.id)),
  );
}

/**
 * Computes which chats of a project should render now and whether a fold toggle is needed.
 * Preserves the original recency order from `/api/conversations?project=<id>&pinned=0`.
 */
export function selectVisibleProjectChats(chats, {
  limit = 5,
  expanded = false,
  activeConvId = null,
  selectedIds = null,
} = {}) {
  const list = Array.isArray(chats) ? chats : [];
  const cap = Number(limit);
  if (!Number.isInteger(cap) || cap <= 0) {
    return { visible: list, hiddenCount: 0, expandable: false, expanded: false };
  }
  const ctx = { activeConvId, selectedIds };
  const visible = [];
  let regularShown = 0;
  for (const c of list) {
    if (isExemptChat(c)) {
      visible.push(c);
    } else if (regularShown < cap) {
      visible.push(c);
      regularShown += 1;
    } else if (isProtectedChat(c, ctx)) {
      visible.push(c);
    }
  }
  const hiddenCount = list.length - visible.length;
  if (hiddenCount <= 0) {
    return { visible: list, hiddenCount: 0, expandable: false, expanded: false };
  }
  if (expanded) {
    return { visible: list, hiddenCount: 0, expandable: true, expanded: true };
  }
  return { visible, hiddenCount, expandable: true, expanded: false };
}

export function createProjectFoldStore(store) {
  let expanded = new Set();
  try {
    const raw = JSON.parse(store?.get(STORAGE_KEY) || '[]');
    if (Array.isArray(raw)) expanded = new Set(raw.filter((id) => typeof id === 'string' && id));
  } catch { /* ignore corrupt storage */ }

  const persist = () => {
    try { store?.set(STORAGE_KEY, JSON.stringify([...expanded])); } catch { /* ignore */ }
  };

  return {
    isExpanded: (projectId) => expanded.has(projectId),
    toggle(projectId) {
      if (expanded.has(projectId)) expanded.delete(projectId);
      else expanded.add(projectId);
      persist();
      return expanded.has(projectId);
    },
    prune(projectId) {
      if (expanded.delete(projectId)) persist();
    },
  };
}
