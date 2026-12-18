// Local usage & cost attribution ledger (<dataDir>/usage-ledger.jsonl).
// Persists settled run deltas with msgId/sessionId/cacheWriteTokens/wallMs so deleted
// conversations retain historical attribution and standalone UsageLedger.summarize() works cleanly.
import { appendFile, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ensurePrivateDir } from './fsutil.js';
import {
  COST_BASIS_NOTE, buildTokenSummary, modelDisplayName, normalizeModelId, providerLabel, roundUsd,
} from './analytics-pricing.js';
import { DAY_MS, localDayKey, localMidnightMs } from './analytics-habits.js';

const MAX_RECORDS = 10000;

async function writeAtomic(filePath, content) {
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, content, { mode: 0o600 });
  await rename(tmp, filePath);
}

export class UsageLedger {
  constructor(dataDir) {
    this.dir = dataDir;
    this.path = join(dataDir, 'usage-ledger.jsonl');
    this.records = [];
    this.writeChain = Promise.resolve();
  }

  async load() {
    await ensurePrivateDir(this.dir);
    const raw = await readFile(this.path, 'utf8').catch(() => '');
    const out = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch { /* skip corrupt line */ }
    }
    this.records = out.slice(-MAX_RECORDS);
  }

  async record(entry) {
    const prov = String(entry.provider || 'claude').toLowerCase();
    const rec = {
      ts: entry.ts || new Date().toISOString(),
      msgId: entry.msgId || null,
      sessionId: entry.sessionId || null,
      convId: entry.convId || null,
      projectId: entry.projectId || null,
      provider: prov,
      model: normalizeModelId(entry.model || 'default', prov),
      machine: entry.machine || null,
      status: String(entry.status || 'done'),
      scheduled: Boolean(entry.scheduled ?? entry.scheduledTaskId),
      inputTokens: Math.max(0, Number(entry.inputTokens) || 0),
      outputTokens: Math.max(0, Number(entry.outputTokens) || 0),
      cacheWriteTokens: Math.max(0, Number(entry.cacheWriteTokens) || 0),
      cacheReadTokens: Math.max(0, Number(entry.cacheReadTokens) || 0),
      costUsd: roundUsd(entry.costUsd),
      durationMs: Math.max(0, Number(entry.durationMs) || 0),
      wallMs: Math.max(0, Number(entry.wallMs ?? entry.durationMs) || 0),
      isDelta: Boolean(entry.isDelta),
    };
    this.records.push(rec);
    if (this.records.length > MAX_RECORDS) {
      this.records = this.records.slice(-MAX_RECORDS);
      const full = `${this.records.map((r) => JSON.stringify(r)).join('\n')}\n`;
      this.writeChain = this.writeChain.catch(() => {}).then(() => writeAtomic(this.path, full));
    } else {
      this.writeChain = this.writeChain.catch(() => {}).then(() => appendFile(this.path, `${JSON.stringify(rec)}\n`, { mode: 0o600 }));
    }
    await this.writeChain;
    return rec;
  }

  flush() {
    return this.writeChain.catch(() => {});
  }

  /** Standalone ledger summary (used by unit tests & fallback when no store is attached). */
  summarize({ days = 30, projects = null, tzOffset = null, nowMs = Date.now() } = {}) {
    const tzOffsetMin = tzOffset === null || tzOffset === undefined ? -new Date().getTimezoneOffset() : Number(tzOffset) || 0;
    const span = Math.max(1, Math.min(365, Number(days) || 30));
    const cutoff = localMidnightMs(nowMs, tzOffsetMin) - (span - 1) * DAY_MS;
    const rows = this.records.filter((r) => Date.parse(r.ts) >= cutoff);

    const byProvider = new Map();
    const byModel = new Map();
    const byProject = new Map();
    const byDay = new Map();
    let totalCostUsd = 0;
    let totIn = 0; let totOut = 0; let totCW = 0; let totCR = 0;
    let scheduledRuns = 0;
    let failedRuns = 0;

    const bump = (map, key, label, r, toks, nonCache) => {
      const cur = map.get(key) || {
        key, label, runs: 0, tokens: 0, nonCacheReadTokens: 0,
        inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0,
        costUsd: 0, aiComputeMs: 0,
      };
      cur.runs += 1;
      cur.tokens += toks;
      cur.nonCacheReadTokens += nonCache;
      cur.inputTokens += r.inputTokens || 0;
      cur.outputTokens += r.outputTokens || 0;
      cur.cacheWriteTokens += r.cacheWriteTokens || 0;
      cur.cacheReadTokens += r.cacheReadTokens || 0;
      cur.costUsd = roundUsd(cur.costUsd + (r.costUsd || 0));
      cur.aiComputeMs += Number(r.wallMs || r.durationMs) || 0;
      map.set(key, cur);
    };

    for (const r of rows) {
      const inp = r.inputTokens || 0;
      const out = r.outputTokens || 0;
      const cw = r.cacheWriteTokens || 0;
      const cr = r.cacheReadTokens || 0;
      const nonCache = inp + out + cw;
      const toks = nonCache + cr;
      totIn += inp; totOut += out; totCW += cw; totCR += cr;
      totalCostUsd = roundUsd(totalCostUsd + (r.costUsd || 0));
      if (r.scheduled) scheduledRuns += 1;
      if (r.status === 'error' || r.status === 'timeout') failedRuns += 1;
      bump(byProvider, r.provider, providerLabel(r.provider), r, toks, nonCache);
      bump(byModel, r.model, modelDisplayName(r.model), r, toks, nonCache);
      const pName = r.projectId ? (projects?.get?.(r.projectId)?.name || r.projectId.slice(0, 8)) : '普通对话（无项目）';
      bump(byProject, r.projectId || '_none', pName, r, toks, nonCache);
      const day = localDayKey(Date.parse(r.ts), tzOffsetMin);
      bump(byDay, day, day, r, toks, nonCache);
    }

    const sortDesc = (m) => [...m.values()].sort((a, b) => b.runs - a.runs || b.nonCacheReadTokens - a.nonCacheReadTokens || b.costUsd - a.costUsd);
    const tokens = buildTokenSummary({ input: totIn, output: totOut, cacheWrite: totCW, cacheRead: totCR });
    return {
      days: span,
      totalRuns: rows.length,
      scheduledRuns,
      failedRuns,
      totalTokens: tokens.gross,
      totalCostUsd,
      tokens,
      cost: { totalCostUsd, pricingBasis: 'api_list_estimate', note: COST_BASIS_NOTE },
      byProvider: sortDesc(byProvider),
      byModel: sortDesc(byModel).slice(0, 12),
      byProject: sortDesc(byProject).slice(0, 12),
      daily: [...byDay.values()].sort((a, b) => a.key.localeCompare(b.key)),
    };
  }
}
