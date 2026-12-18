// Safe, single-pass path resolution with ENOENT-only percent-decoding fallback and line-anchor stripping.
// Shared by HostFiles and ProjectStore so CommonMark percent-encoded paths (spaces, CJK, middots)
// work uniformly without weakening traversal, null-byte, double-decode, or credential guards.
import { homedir } from 'node:os';
import { realpath } from 'node:fs/promises';
import { isAbsolute, resolve, sep } from 'node:path';

const LINE_ANCHOR_RE = /#L\d+(?:-L?\d+)?$/;

export const within = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

/**
 * Decodes percent-encoding ONCE. Prefers whole-string decodeURIComponent; if a literal `%` in
 * another path segment causes URIError (e.g. `100% done/fig%201.png`), falls back to decoding
 * each `/` segment independently so valid percent-encoded segments still resolve.
 */
export function decodePercentOnce(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text.split('/').map((seg) => {
      if (!seg.includes('%')) return seg;
      try { return decodeURIComponent(seg); } catch { return seg; }
    }).join('/');
  }
}

function parseFileUri(text, onError) {
  let u;
  try {
    u = new URL(text);
  } catch {
    throw onError(400, '路径格式不正确');
  }
  if (u.hostname && u.hostname.toLowerCase() !== 'localhost') {
    throw onError(400, '路径格式不正确');
  }
  const decoded = decodePercentOnce(u.pathname);
  if (!decoded || decoded.includes('\0')) throw onError(400, '路径格式不正确');
  return decoded;
}

/**
 * Resolves a user/Markdown path safely:
 * 1. Tries the literal path first (preserving files whose real names contain `%20` or `#L1`).
 * 2. On `ENOENT` only (never after 400/403), strips trailing `#L10-L20` line anchors and, if not
 *    already decoded via `file://`, applies a single percent-decode pass and re-runs every check
 *    (null-byte, `~` expansion, `root` containment before & after `realpath`, and `checkReal`).
 */
export async function resolveUserPath(raw, {
  base,
  root = null,
  allowEmpty = false,
  notFoundMessage = '文件不存在',
  onError = (status, message) => Object.assign(new Error(message), { status }),
  checkReal = async () => {},
} = {}) {
  let text = String(raw ?? '').trim();
  if (!text) {
    if (allowEmpty && root) {
      await checkReal(root);
      return root;
    }
    throw onError(400, '缺少文件路径');
  }
  if (text.includes('\0')) throw onError(400, '路径格式不正确');

  let alreadyDecoded = false;
  if (/^file:\/\//i.test(text)) {
    text = parseFileUri(text, onError);
    alreadyDecoded = true;
  }

  const tryOnce = async (candidate) => {
    if (!candidate || candidate.includes('\0')) throw onError(400, '路径格式不正确');
    const expanded = candidate.replace(/^~(?=$|\/)/, homedir());
    const joined = isAbsolute(expanded) ? resolve(expanded) : resolve(base, expanded);
    if (root && !within(joined, root)) throw onError(403, '只能查看项目目录里的文件');
    let real;
    try {
      real = await realpath(joined);
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw onError(404, notFoundMessage);
    }
    if (root && !within(real, root)) throw onError(403, '只能查看项目目录里的文件');
    await checkReal(real);
    return real;
  };

  const direct = await tryOnce(text);
  if (direct) return direct;

  const stripped = text.replace(LINE_ANCHOR_RE, '');
  if (stripped && stripped !== text) {
    const hit = await tryOnce(stripped);
    if (hit) return hit;
  }

  const target = stripped || text;
  if (!alreadyDecoded && target.includes('%')) {
    const decoded = decodePercentOnce(target);
    if (decoded !== target) {
      const hit = await tryOnce(decoded);
      if (hit) return hit;
    }
  }

  throw onError(404, notFoundMessage);
}
