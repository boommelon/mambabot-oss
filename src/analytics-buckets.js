// Pure aggregation bucket helpers, orphan tombstone ledger reconciliation, and
// L3 project drill-in summary builder. Zero HTTP dependencies.
import {
  buildTokenSummary, modelDisplayName, providerLabel, resolveRunCost, roundUsd,
} from './analytics-pricing.js';
import { DAY_MS, localMidnightMs } from './analytics-habits.js';

export function clampTzOffset(raw) {
  if (raw === null || raw === undefined || raw === '') return -new Date().getTimezoneOffset();
  const n = Number(raw);
  if (!Number.isFinite(n)) return -new Date().getTimezoneOffset();
  return Math.max(-720, Math.min(840, Math.round(n)));
}

export function pctDelta(cur, prev) {
  if (!Number.isFinite(prev) || prev <= 0) return cur > 0 ? null : 0;
  return Number((((cur - prev) / prev) * 100).toFixed(1));
}

export function makeBucket(key, label) {
  return {
    key, label,
    runs: 0, humanRuns: 0, scheduledRuns: 0, failedRuns: 0,
    tokens: 0, nonCacheReadTokens: 0,
    inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0,
    costUsd: 0, pricedRuns: 0, unpricedRuns: 0, aiComputeMs: 0,
  };
}

export function addToBucket(map, key, label, r) {
  let b = map.get(key);
  if (!b) { b = makeBucket(key, label); map.set(key, b); }
  const nonCache = r.input + r.output + r.cacheWrite;
  const gross = nonCache + r.cacheRead;
  b.runs += 1;
  if (r.scheduled) b.scheduledRuns += 1; else b.humanRuns += 1;
  if (r.status === 'error' || r.status === 'timeout') b.failedRuns += 1;
  b.tokens += gross;
  b.nonCacheReadTokens += nonCache;
  b.inputTokens += r.input;
  b.outputTokens += r.output;
  b.cacheWriteTokens += r.cacheWrite;
  b.cacheReadTokens += r.cacheRead;
  b.costUsd = roundUsd(b.costUsd + r.costUsd);
  if (r.costBasis === 'reported' || r.costBasis === 'estimated') b.pricedRuns += 1;
  else if (r.costBasis === 'unpriced') b.unpricedRuns += 1;
  b.aiComputeMs += r.durationMs;
  return b;
}

export function finalizeBuckets(map) {
  return [...map.values()].map((b) => {
    const promptTot = b.inputTokens + b.cacheWriteTokens + b.cacheReadTokens;
    return {
      ...b,
      cacheHitRate: promptTot > 0 ? Number((b.cacheReadTokens / promptTot).toFixed(4)) : 0,
      costCoveragePct: b.runs ? Number(((b.pricedRuns / b.runs) * 100).toFixed(1)) : 0,
    };
  }).sort((a, b) => b.runs - a.runs || b.nonCacheReadTokens - a.nonCacheReadTokens || b.costUsd - a.costUsd);
}

/** Dedups legacy v1 Claude ledger tombstones (deleted convs) chronologically by convId. */
export function normalizeOrphanLedgerRuns(records, liveConvIds, liveMsgIds) {
  const orphans = [];
  const claudeByConv = new Map();
  for (const r of records || []) {
    if (!r) continue;
    if (r.msgId && liveMsgIds.has(r.msgId)) continue;
    if (r.convId && liveConvIds.has(r.convId)) continue;
    const ts = Date.parse(r.ts || '');
    if (!Number.isFinite(ts) || ts <= 0) continue;
    const prov = String(r.provider || 'claude').toLowerCase();
    const wall = Number(r.wallMs || r.durationMs) || 0;
    const rec = {
      msgId: r.msgId || null,
      convId: r.convId || null,
      projectId: r.projectId || null,
      provider: prov,
      model: String(r.model || 'default'),
      machine: r.machine || null,
      status: String(r.status || 'done'),
      scheduled: Boolean(r.scheduled),
      ts,
      startMs: Math.max(0, ts - wall),
      endMs: ts,
      rawWallMs: wall,
      durationMs: Math.min(2 * 3600_000, wall),
      capped: wall > 2 * 3600_000,
      input: Number(r.inputTokens) || 0,
      output: Number(r.outputTokens) || 0,
      cacheWrite: Number(r.cacheWriteTokens) || 0,
      cacheRead: Number(r.cacheReadTokens) || 0,
      rawCost: Number(r.costUsd) || 0,
      isDelta: Boolean(r.isDelta),
      toolCount: 0,
      followupCount: 0,
    };
    if (!rec.isDelta && prov === 'claude' && rec.convId) {
      let arr = claudeByConv.get(rec.convId);
      if (!arr) { arr = []; claudeByConv.set(rec.convId, arr); }
      arr.push(rec);
    } else {
      const c = resolveRunCost({ reportedCostUsd: rec.rawCost, model: rec.model, input: rec.input, output: rec.output, cacheWrite: rec.cacheWrite, cacheRead: rec.cacheRead });
      orphans.push({ ...rec, costUsd: c.costUsd, costBasis: c.basis });
    }
  }
  for (const arr of claudeByConv.values()) {
    arr.sort((a, b) => a.ts - b.ts);
    let prev = null;
    for (const r of arr) {
      let dIn = r.input; let dOut = r.output; let dCR = r.cacheRead; let dCW = r.cacheWrite; let dCost = r.rawCost;
      if (prev && r.rawCost >= prev.rawCost - 1e-6 && r.output >= prev.output && r.cacheRead >= prev.cacheRead) {
        dIn = Math.max(0, r.input - prev.input);
        dOut = Math.max(0, r.output - prev.output);
        dCR = Math.max(0, r.cacheRead - prev.cacheRead);
        dCW = Math.max(0, r.cacheWrite - prev.cacheWrite);
        dCost = Math.max(0, r.rawCost - prev.rawCost);
      }
      if (r.rawCost > 0 || r.output > 0 || r.cacheRead > 0) prev = r;
      const c = resolveRunCost({ reportedCostUsd: dCost, model: r.model, input: dIn, output: dOut, cacheWrite: dCW, cacheRead: dCR });
      orphans.push({ ...r, input: dIn, output: dOut, cacheWrite: dCW, cacheRead: dCR, costUsd: c.costUsd, costBasis: c.basis });
    }
  }
  return orphans;
}

/** Builds the L3 project drill-in summary with engine/model breakdown and top conversations. */
export function buildProjectDetail({ convFacts, earliestMs, projectId, projectName, days = 30, scope = 'human', tzOffset = null, nowMs = Date.now() }) {
  const pid = projectId === '_none' || !projectId ? null : String(projectId);
  const tzOffsetMin = clampTzOffset(tzOffset);
  const normScope = scope === 'human' || scope === 'scheduled' ? scope : 'all';
  const isAllRange = days === 0 || days === 'all' || Number(days) === 0;
  const todayMid = localMidnightMs(nowMs, tzOffsetMin);
  const historyDays = earliestMs ? Math.max(1, Math.floor((todayMid - localMidnightMs(earliestMs, tzOffsetMin)) / DAY_MS) + 1) : 1;
  const spanDays = isAllRange ? Math.max(7, Math.min(3650, historyDays)) : Math.max(1, Math.min(3650, Number(days) || 30));
  const windowStartMs = todayMid - (spanDays - 1) * DAY_MS;

  const byProvider = new Map();
  const byModel = new Map();
  const convs = [];
  let runs = 0; let aiComputeMs = 0; let totIn = 0; let totOut = 0; let totCW = 0; let totCR = 0; let costUsd = 0;

  for (const f of convFacts) {
    let cRuns = 0; let cTok = 0; let cCost = 0; let cDur = 0; let lastTs = 0;
    for (const r of f.runs) {
      if ((r.projectId || null) !== pid) continue;
      if (r.ts < windowStartMs || r.ts > nowMs) continue;
      if (normScope === 'human' && r.scheduled) continue;
      if (normScope === 'scheduled' && !r.scheduled) continue;
      runs += 1; cRuns += 1;
      totIn += r.input; totOut += r.output; totCW += r.cacheWrite; totCR += r.cacheRead;
      aiComputeMs += r.durationMs; cDur += r.durationMs;
      costUsd = roundUsd(costUsd + r.costUsd); cCost = roundUsd(cCost + r.costUsd);
      cTok += r.input + r.output + r.cacheWrite;
      if (r.ts > lastTs) lastTs = r.ts;
      addToBucket(byProvider, r.provider, providerLabel(r.provider), r);
      addToBucket(byModel, `${r.provider}:${r.model}`, modelDisplayName(r.model), r).provider = r.provider;
    }
    if (cRuns > 0) {
      convs.push({
        id: f.convId,
        title: f.title || '无标题对话',
        updatedAt: f.updatedAt || new Date(lastTs).toISOString(),
        runs: cRuns,
        nonCacheReadTokens: cTok,
        costUsd: cCost,
        aiComputeMs: cDur,
      });
    }
  }
  convs.sort((a, b) => b.runs - a.runs || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return {
    projectId: pid || '_none',
    label: projectName,
    days: spanDays,
    scope: normScope,
    runs,
    aiComputeMs,
    costUsd,
    tokens: buildTokenSummary({ input: totIn, output: totOut, cacheWrite: totCW, cacheRead: totCR }),
    byProvider: finalizeBuckets(byProvider),
    byModel: finalizeBuckets(byModel).slice(0, 10),
    conversations: convs.slice(0, 12),
  };
}
