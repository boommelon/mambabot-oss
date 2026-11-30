// A runtime is where a reply runs: one AI service and, for Claude, one of the owner's accounts
// (claude-accounts.js). Every chat and every scheduled task keeps its own, so switching the
// default in Settings only changes what new chats start with.
//
// Ids are `codex`, `gemini`, `claude` (no accounts configured) or `claude:<config dir>`.

export const PROVIDERS = ['claude', 'codex', 'gemini'];

export function runtimeId(provider, account = null) {
  return provider === 'claude' && account ? `claude:${account}` : provider;
}

/** `codex` -> { provider: 'codex', account: null }; null for anything malformed. */
export function parseRuntime(id) {
  if (typeof id !== 'string' || !id) return null;
  const i = id.indexOf(':');
  const provider = i < 0 ? id : id.slice(0, i);
  if (!PROVIDERS.includes(provider) || (i >= 0 && provider !== 'claude')) return null;
  return { provider, account: i < 0 ? null : id.slice(i + 1) || null };
}
