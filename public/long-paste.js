// How long a pasted message can be before it becomes a file, and the file itself.

export const LONG_PASTE_DEFAULT = 18000;
export const LONG_PASTE_MIN = 1000;
export const LONG_PASTE_MAX = 200000;
const STORAGE_KEY = 'mambabot.longPasteChars';

export function clampLongPasteLimit(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return LONG_PASTE_DEFAULT;
  return Math.min(LONG_PASTE_MAX, Math.max(LONG_PASTE_MIN, Math.round(n)));
}

export function longPasteLimit() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved == null || saved === '') return LONG_PASTE_DEFAULT;
    return clampLongPasteLimit(saved);
  } catch {
    return LONG_PASTE_DEFAULT;
  }
}

export function setLongPasteLimit(value) {
  const n = clampLongPasteLimit(value);
  try { localStorage.setItem(STORAGE_KEY, String(n)); } catch { /* private mode */ }
  return n;
}

export function pastedFile(text, ext) {
  const stamp = new Date().toISOString().replace(/[:.T]/g, '-').slice(0, 19);
  const type = ext === 'md' ? 'text/markdown' : 'text/plain';
  return new File([text], `pasted-${stamp}.${ext}`, { type });
}
