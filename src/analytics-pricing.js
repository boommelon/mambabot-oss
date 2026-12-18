// Declarative provider labels, model-ID normalization, 5-bucket token taxonomy,
// and honest API-list-price reference metadata. Pure leaf domain module.

export const PROVIDER_LABELS = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Antigravity',
};

export function providerLabel(key) {
  const k = String(key || 'claude').toLowerCase();
  return PROVIDER_LABELS[k] || (k ? k[0].toUpperCase() + k.slice(1) : '未知引擎');
}

const GEMINI_EFFORT_SUFFIX_RE = /-(minimal|low|medium|high|xhigh)$/i;

/** Collapses legacy effort-suffixed Gemini model ids (e.g. gemini-4-carbon-high -> gemini-4-carbon). */
export function normalizeModelId(raw, provider = '') {
  const s = String(raw || '').trim();
  if (!s) return 'default';
  if (provider === 'gemini' || /^gemini-/i.test(s)) {
    return s.replace(GEMINI_EFFORT_SUFFIX_RE, '');
  }
  return s;
}

const MODEL_ALIASES = {
  default: '默认模型',
  opus: 'Claude Opus',
  sonnet: 'Claude Sonnet',
  haiku: 'Claude Haiku',
};

export function modelDisplayName(id) {
  const s = String(id || '').trim() || 'default';
  return MODEL_ALIASES[s] || s;
}

/**
 * Documented public API list prices (USD per 1M tokens) for standard models.
 * Subscription-only / preview codenames without official published list rates intentionally
 * stay unpriced (null) instead of inventing synthetic dollar figures.
 */
const PUBLIC_API_PRICING = [
  { match: /^claude-opus-4(?:[-.]|$)/i, input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 },
  { match: /^claude-sonnet-4(?:[-.]|$)/i, input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  { match: /^claude-haiku-4(?:[-.]|$)/i, input: 0.8, output: 4, cacheWrite: 1.0, cacheRead: 0.08 },
  { match: /^gpt-4o-mini(?:[-.]|$)/i, input: 0.15, output: 0.6, cacheWrite: 0.15, cacheRead: 0.075 },
  { match: /^gpt-4o(?:[-.]|$)/i, input: 2.5, output: 10, cacheWrite: 2.5, cacheRead: 1.25 },
  { match: /^gpt-5(?:[-.]|$)/i, input: 1.25, output: 10, cacheWrite: 1.25, cacheRead: 0.125 },
  { match: /^o3-mini(?:[-.]|$)/i, input: 1.1, output: 4.4, cacheWrite: 1.1, cacheRead: 0.55 },
  { match: /^o3(?:[-.]|$)/i, input: 2, output: 8, cacheWrite: 2, cacheRead: 0.5 },
  { match: /^gemini-2\.5-pro/i, input: 1.25, output: 10, cacheWrite: 1.25, cacheRead: 0.31 },
  { match: /^gemini-2\.5-flash/i, input: 0.15, output: 0.6, cacheWrite: 0.15, cacheRead: 0.0375 },
];

export function lookupPublicPricing(modelId) {
  const id = String(modelId || '').trim();
  if (!id) return null;
  for (const row of PUBLIC_API_PRICING) {
    if (row.match.test(id)) return row;
  }
  return null;
}

export function roundUsd(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 1e6) / 1e6;
}

/**
 * Resolves a single run's cost semantics honestly:
 * - 'reported': CLI natively reported costUsd > 0 (e.g. Claude Code API list equivalent)
 * - 'estimated': computed from PUBLIC_API_PRICING when tokens > 0
 * - 'unpriced': subscription/preview model with no published API price
 */
export function resolveRunCost({ reportedCostUsd = 0, model = '', input = 0, output = 0, cacheWrite = 0, cacheRead = 0 }) {
  const rep = roundUsd(reportedCostUsd);
  if (rep > 0) return { costUsd: rep, basis: 'reported' };
  const total = input + output + cacheWrite + cacheRead;
  if (total <= 0) return { costUsd: 0, basis: 'none' };
  const p = lookupPublicPricing(model);
  if (!p) return { costUsd: 0, basis: 'unpriced' };
  const est = (
    input * p.input
    + output * p.output
    + cacheWrite * p.cacheWrite
    + cacheRead * p.cacheRead
  ) / 1e6;
  return { costUsd: roundUsd(est), basis: est > 0 ? 'estimated' : 'unpriced' };
}

/** Builds mutually exclusive token breakdown + cache hit rate (prompt-only denominator). */
export function buildTokenSummary({ input = 0, output = 0, cacheWrite = 0, cacheRead = 0 }) {
  const inp = Math.max(0, Math.round(Number(input) || 0));
  const out = Math.max(0, Math.round(Number(output) || 0));
  const cw = Math.max(0, Math.round(Number(cacheWrite) || 0));
  const cr = Math.max(0, Math.round(Number(cacheRead) || 0));
  const direct = inp + out;
  const nonCacheRead = inp + cw + out;
  const gross = inp + out + cw + cr;
  const promptTotal = inp + cw + cr;
  const cacheHitRate = promptTotal > 0 ? Number((cr / promptTotal).toFixed(4)) : 0;
  return { input: inp, output: out, cacheWrite: cw, cacheRead: cr, direct, nonCacheRead, gross, cacheHitRate };
}

export const COST_BASIS_NOTE = '金额为 API 牌价折算参考（订阅套餐并非实际扣费）；未上报或无公开费率的模型不强行估算。';
