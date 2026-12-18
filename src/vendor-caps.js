// Schema-driven vendor capabilities: per-model service/speed tiers (Fast mode),
// dynamic ACP configOption discovery, unified slash/skill command normalization,
// and semantic version gating. Pure domain module with zero local imports.

const TIER_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/i;
const CMD_NAME_RE = /^[\w:.-]+$/;
const ACP_TIER_OPT_RE = /^(service_?tier|speed|speed_?tier|fast_?mode)$/i;

/** Normalizes provider-declared per-model service/speed tiers (e.g. Codex serviceTiers, Claude supportsFastMode). */
export function normalizeServiceTiers(rawTiers = null, fallbackSpeedTiers = null) {
  const out = [];
  const seen = new Set();
  if (Array.isArray(rawTiers)) {
    for (const t of rawTiers) {
      if (!t || typeof t !== 'object') continue;
      const id = String(t.id ?? t.value ?? '').trim();
      if (!id || !TIER_ID_RE.test(id) || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        name: String(t.name || t.displayName || id).trim(),
        description: String(t.description || '').trim(),
      });
    }
  }
  if (!out.length && Array.isArray(fallbackSpeedTiers)) {
    for (const raw of fallbackSpeedTiers) {
      const id = String(raw || '').trim();
      if (!id || !TIER_ID_RE.test(id) || seen.has(id)) continue;
      seen.add(id);
      const isFast = id.toLowerCase() === 'fast' || id.toLowerCase() === 'priority';
      out.push({ id, name: isFast ? 'Fast' : id, description: isFast ? '快速输出模式' : '' });
    }
  }
  return out;
}

/**
 * Resolves a requested tier id (or semantic alias like 'fast') against a model's declared serviceTiers.
 * Returns the matched tier object, or null when unsupported.
 */
export function resolveServiceTier(model, requested) {
  const want = String(requested || '').trim();
  if (!want || !model?.serviceTiers?.length) return null;
  const direct = model.serviceTiers.find((t) => t.id === want);
  if (direct) return direct;
  const low = want.toLowerCase();
  if (low === 'fast' || low === 'priority') {
    return model.serviceTiers.find((t) => t.id.toLowerCase() === 'fast'
      || t.id.toLowerCase() === 'priority'
      || t.name.toLowerCase() === 'fast') || null;
  }
  return model.serviceTiers.find((t) => t.name.toLowerCase() === low) || null;
}

/** Scans ACP session.configOptions for any vendor-declared speed/service-tier select option. */
export function discoverAcpServiceTiers(session) {
  const opts = Array.isArray(session?.configOptions) ? session.configOptions : [];
  const cfg = opts.find((c) => c && c.type === 'select' && (ACP_TIER_OPT_RE.test(String(c.category || '')) || ACP_TIER_OPT_RE.test(String(c.id || ''))));
  if (!cfg || !Array.isArray(cfg.options)) return { configId: null, serviceTiers: [], defaultServiceTier: null };
  const flat = cfg.options.flatMap((x) => (Array.isArray(x?.options) ? x.options : [x]));
  const raw = flat
    .filter((o) => o && typeof o.value === 'string' && o.value && !/^(default|standard|normal|off)$/i.test(o.value))
    .map((o) => ({ id: o.value, name: o.name || o.value, description: o.description || '' }));
  const serviceTiers = normalizeServiceTiers(raw);
  const cur = typeof cfg.currentValue === 'string' && serviceTiers.some((t) => t.id === cfg.currentValue) ? cfg.currentValue : null;
  return { configId: serviceTiers.length ? cfg.id : null, serviceTiers, defaultServiceTier: cur };
}

/** Normalizes slash/skill command entries from any vendor CLI into one uniform shape. */
export function normalizeVendorCommands(list, { source = 'cli', defaultKind = 'command', defaultPrefix = '/' } = {}) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const c of list) {
    if (!c || typeof c !== 'object') continue;
    if (c.enabled === false) continue;
    const rawName = String(c.name || '').trim().replace(/^[/\$]+/, '');
    if (!rawName || !CMD_NAME_RE.test(rawName) || rawName.startsWith('__')) continue;
    const prefix = c.prefix === '$' ? '$' : defaultPrefix;
    const key = `${prefix}${rawName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const kind = c.kind || (rawName.includes(':') ? 'skill' : defaultKind);
    const hint = c.argumentHint ?? c.input?.hint ?? '';
    const desc = c.shortDescription || c.interface?.shortDescription || c.description || '';
    out.push({
      name: rawName,
      description: String(desc).trim(),
      argumentHint: String(hint || '').trim(),
      source: c.source || source,
      kind,
      prefix,
    });
  }
  return out;
}

/** Compares dotted numeric semver prefixes (`1.5.31` >= `1.5.30`); returns false on unparseable versions. */
export function semverGte(version, min) {
  const parse = (s) => {
    const m = String(s || '').match(/(\d+)\.(\d+)(?:\.(\d+))?/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3] || 0)] : null;
  };
  const a = parse(version);
  const b = parse(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}
