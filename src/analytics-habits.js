// Engagement sessionization (interval-union + local-midnight splitting), 7x24 circadian
// rhythm, behavior surface split (excluding mobile sidebar_toggle distortion), and
// deterministic evidence-backed persona traits. Pure domain module.
import { MOD_LABELS } from './behavior-summary.js';

export const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_IDLE_GAP_MS = 15 * 60 * 1000;
const SESSION_TAIL_PAD_MS = 90 * 1000;
const ATTENTIVE_WAIT_CAP_MS = 5 * 60 * 1000;

const EXTRA_FEATURE_LABELS = {
  notify: '通知中心',
  model: '模型切换',
  new_chat: '新建对话',
  search: '对话搜索',
};

const PASSIVE_BEHAVIOR_TYPES = new Set(['sidebar_toggle', 'panel_close']);

const pad2 = (n) => String(n).padStart(2, '0');

export function localParts(ms, tzOffsetMin) {
  const d = new Date(ms + tzOffsetMin * 60_000);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const date = d.getUTCDate();
  const hour = d.getUTCHours();
  const jsDay = d.getUTCDay(); // 0=Sun..6=Sat
  const monDay = (jsDay + 6) % 7; // 0=Mon..6=Sun
  const dayKey = `${year}-${pad2(month)}-${pad2(date)}`;
  const midnightMs = Date.UTC(year, month - 1, date) - tzOffsetMin * 60_000;
  return { year, month, date, hour, monDay, dayKey, midnightMs };
}

export function localMidnightMs(ms, tzOffsetMin) {
  return localParts(ms, tzOffsetMin).midnightMs;
}

export function localDayKey(ms, tzOffsetMin) {
  return localParts(ms, tzOffsetMin).dayKey;
}

/** Merges overlapping/touching [start, end] intervals and clamps to [minMs, maxMs]. */
export function mergeIntervals(intervals, minMs, maxMs) {
  const clean = [];
  for (const [rawS, rawE] of intervals) {
    const s = Math.max(minMs, rawS);
    const e = Math.min(maxMs, rawE);
    if (e > s) clean.push([s, e]);
  }
  if (!clean.length) return [];
  clean.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [clean[0]];
  for (let i = 1; i < clean.length; i += 1) {
    const cur = out[out.length - 1];
    const nxt = clean[i];
    if (nxt[0] <= cur[1]) {
      if (nxt[1] > cur[1]) cur[1] = nxt[1];
    } else {
      out.push([nxt[0], nxt[1]]);
    }
  }
  return out;
}

/** Sums merged interval durations and distributes accurately across local calendar days. */
export function splitIntervalsByDay(merged, tzOffsetMin) {
  const byDay = new Map();
  let totalMs = 0;
  for (const [s, e] of merged) {
    let cursor = s;
    while (cursor < e) {
      const p = localParts(cursor, tzOffsetMin);
      const nextMidnight = p.midnightMs + DAY_MS;
      const segEnd = Math.min(e, nextMidnight);
      const dur = segEnd - cursor;
      if (dur > 0) {
        byDay.set(p.dayKey, (byDay.get(p.dayKey) || 0) + dur);
        totalMs += dur;
      }
      cursor = segEnd;
    }
  }
  return { totalMs, byDay };
}

export function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function computeStreaks(activeDayKeys, todayKey, tzOffsetMin, nowMs) {
  if (!activeDayKeys.size) return { currentStreakDays: 0, longestStreakDays: 0 };
  const sorted = [...activeDayKeys].sort();
  let longest = 1;
  let run = 1;
  const toEpoch = (dk) => Date.parse(`${dk}T00:00:00Z`);
  for (let i = 1; i < sorted.length; i += 1) {
    const diff = Math.round((toEpoch(sorted[i]) - toEpoch(sorted[i - 1])) / DAY_MS);
    if (diff === 1) {
      run += 1;
      if (run > longest) longest = run;
    } else if (diff > 1) {
      run = 1;
    }
  }
  const yesterdayKey = localDayKey(nowMs - DAY_MS, tzOffsetMin);
  let anchor = activeDayKeys.has(todayKey) ? todayKey : (activeDayKeys.has(yesterdayKey) ? yesterdayKey : null);
  let current = 0;
  if (anchor) {
    let curEpoch = toEpoch(anchor);
    while (true) {
      const d = new Date(curEpoch);
      const dk = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
      if (!activeDayKeys.has(dk)) break;
      current += 1;
      curEpoch -= DAY_MS;
    }
  }
  return { currentStreakDays: current, longestStreakDays: longest };
}

const SESSION_BUCKETS = [
  { key: 'quick', label: '<2m', title: '快问 (<2分钟)', maxMs: 2 * 60_000 },
  { key: 'short', label: '2–10m', title: '短协作 (2–10分钟)', maxMs: 10 * 60_000 },
  { key: 'medium', label: '10–30m', title: '深度推进 (10–30分钟)', maxMs: 30 * 60_000 },
  { key: 'long', label: '30–60m', title: '专注攻坚 (30–60分钟)', maxMs: 60 * 60_000 },
  { key: 'marathon', label: '60m+', title: '长周期探索 (60分钟+)', maxMs: Infinity },
];

/**
 * Computes interval-merged human active time, session duration histogram, active streaks,
 * and AI compute wall-clock + parallelism factor.
 */
export function computeEngagement({
  humanTimestamps, humanRuns, allRuns, behaviorEvents, windowStartMs, nowMs, tzOffsetMin,
}) {
  const tsList = [];
  for (const t of humanTimestamps) {
    if (t >= windowStartMs && t <= nowMs) tsList.push(t);
  }
  for (const e of behaviorEvents || []) {
    if (!e || !Number.isFinite(e.ts)) continue;
    if (e.ts < windowStartMs || e.ts > nowMs) continue;
    if (PASSIVE_BEHAVIOR_TYPES.has(e.type)) continue;
    tsList.push(e.ts);
  }
  tsList.sort((a, b) => a - b);

  // Sessionize human timestamps by 15-minute idle gap
  const sessionDurs = [];
  const rawIntervals = [];
  if (tsList.length) {
    let sStart = tsList[0];
    let sEnd = tsList[0];
    const closeSession = () => {
      const endPadded = Math.min(nowMs, sEnd + SESSION_TAIL_PAD_MS);
      const dur = Math.max(SESSION_TAIL_PAD_MS, endPadded - sStart);
      sessionDurs.push(dur);
      rawIntervals.push([sStart, endPadded]);
    };
    for (let i = 1; i < tsList.length; i += 1) {
      if (tsList[i] - sEnd <= SESSION_IDLE_GAP_MS) {
        sEnd = tsList[i];
      } else {
        closeSession();
        sStart = tsList[i];
        sEnd = tsList[i];
      }
    }
    closeSession();
  }

  // Add short attentive-wait spans (capped at 5m) for human-triggered runs
  for (const r of humanRuns) {
    const start = Math.max(windowStartMs, r.startMs);
    const end = Math.min(nowMs, r.endMs, start + ATTENTIVE_WAIT_CAP_MS);
    if (end > start) rawIntervals.push([start, end]);
  }

  const mergedActive = mergeIntervals(rawIntervals, windowStartMs, nowMs);
  const activeSplit = splitIntervalsByDay(mergedActive, tzOffsetMin);

  // Active days set: days with either active time or human prompts
  const activeDayKeys = new Set(activeSplit.byDay.keys());
  for (const t of humanTimestamps) {
    if (t >= windowStartMs && t <= nowMs) activeDayKeys.add(localDayKey(t, tzOffsetMin));
  }
  const todayKey = localDayKey(nowMs, tzOffsetMin);
  const streaks = computeStreaks(activeDayKeys, todayKey, tzOffsetMin, nowMs);

  // Session duration histogram
  sessionDurs.sort((a, b) => a - b);
  const buckets = SESSION_BUCKETS.map((b) => ({ key: b.key, label: b.label, title: b.title, count: 0, share: 0 }));
  for (const d of sessionDurs) {
    const idx = SESSION_BUCKETS.findIndex((b) => d < b.maxMs);
    buckets[idx < 0 ? buckets.length - 1 : idx].count += 1;
  }
  const sessCount = sessionDurs.length;
  for (const b of buckets) b.share = sessCount ? Number((b.count / sessCount).toFixed(3)) : 0;
  const sessSum = sessionDurs.reduce((s, x) => s + x, 0);

  // AI Compute wall-clock + parallelism factor (union of run intervals)
  let totalAiMs = 0;
  let humanAiMs = 0;
  let scheduledAiMs = 0;
  let cappedOutliers = 0;
  const validRawDurs = [];
  const computeIntervals = [];
  for (const r of allRuns) {
    totalAiMs += r.durationMs;
    if (r.scheduled) scheduledAiMs += r.durationMs;
    else humanAiMs += r.durationMs;
    if (r.capped) cappedOutliers += 1;
    if (r.rawWallMs > 0) validRawDurs.push(r.rawWallMs);
    if (r.durationMs > 0) computeIntervals.push([r.startMs, r.startMs + r.durationMs]);
  }
  validRawDurs.sort((a, b) => a - b);
  const mergedCompute = mergeIntervals(computeIntervals, windowStartMs, nowMs);
  const busyWallMs = mergedCompute.reduce((s, [a, b]) => s + (b - a), 0);
  const parallelismFactor = busyWallMs > 0 ? Number((totalAiMs / busyWallMs).toFixed(2)) : (totalAiMs > 0 ? 1 : 0);

  const activeDays = activeDayKeys.size;
  return {
    activeUsageMs: activeSplit.totalMs,
    activeByDay: activeSplit.byDay,
    avgDailyActiveMs: activeDays ? Math.round(activeSplit.totalMs / activeDays) : 0,
    activeDays,
    ...streaks,
    sessions: {
      count: sessCount,
      medianMs: percentile(sessionDurs, 0.5),
      avgMs: sessCount ? Math.round(sessSum / sessCount) : 0,
      maxMs: sessCount ? sessionDurs[sessCount - 1] : 0,
      idleGapMin: Math.round(SESSION_IDLE_GAP_MS / 60_000),
      buckets,
    },
    compute: {
      totalAiMs,
      humanAiMs,
      scheduledAiMs,
      busyWallMs,
      parallelismFactor,
      medianRunMs: percentile(validRawDurs, 0.5),
      p90RunMs: percentile(validRawDurs, 0.9),
      cappedOutliers,
    },
  };
}

/** Builds 7x24 circadian matrices (human vs scheduled), circular 3h peak window, and quadrants. */
export function computeCircadian({ humanTimestamps, scheduledTimestamps, windowStartMs, nowMs, tzOffsetMin, timezone }) {
  const humanMatrix = Array.from({ length: 7 }, () => Array(24).fill(0));
  const scheduledMatrix = Array.from({ length: 7 }, () => Array(24).fill(0));
  const hourlyHuman = Array(24).fill(0);
  const weekdayHuman = Array(7).fill(0);

  let totalHuman = 0;
  for (const ts of humanTimestamps) {
    if (ts < windowStartMs || ts > nowMs) continue;
    const p = localParts(ts, tzOffsetMin);
    humanMatrix[p.monDay][p.hour] += 1;
    hourlyHuman[p.hour] += 1;
    weekdayHuman[p.monDay] += 1;
    totalHuman += 1;
  }
  for (const ts of scheduledTimestamps) {
    if (ts < windowStartMs || ts > nowMs) continue;
    const p = localParts(ts, tzOffsetMin);
    scheduledMatrix[p.monDay][p.hour] += 1;
  }

  let peakHour = 0;
  for (let h = 1; h < 24; h += 1) {
    if (hourlyHuman[h] > hourlyHuman[peakHour]) peakHour = h;
  }

  // Circular 3-hour peak window (handles midnight wrap e.g. 22:00-01:00)
  let bestStart = 0;
  let bestSum = -1;
  for (let h = 0; h < 24; h += 1) {
    const s = hourlyHuman[h] + hourlyHuman[(h + 1) % 24] + hourlyHuman[(h + 2) % 24];
    if (s > bestSum) { bestSum = s; bestStart = h; }
  }
  const peakWindow = {
    startHour: bestStart,
    endHour: (bestStart + 3) % 24,
    label: `${pad2(bestStart)}:00–${pad2((bestStart + 3) % 24)}:00`,
    count: Math.max(0, bestSum),
    share: totalHuman ? Number((Math.max(0, bestSum) / totalHuman).toFixed(3)) : 0,
  };

  const sumRange = (a, b) => {
    let s = 0;
    for (let h = a; h <= b; h += 1) s += hourlyHuman[h];
    return s;
  };
  const q = (hours, c) => ({ hours, count: c, share: totalHuman ? Number((c / totalHuman).toFixed(3)) : 0 });
  const quadrants = {
    lateNight: q('00–05', sumRange(0, 5)),
    morning: q('06–11', sumRange(6, 11)),
    afternoon: q('12–17', sumRange(12, 17)),
    evening: q('18–23', sumRange(18, 23)),
  };

  // Normalize weekday vs weekend by actual calendar days in window
  let wkDays = 0;
  let weDays = 0;
  for (let t = windowStartMs; t <= nowMs; t += DAY_MS) {
    const d = localParts(t, tzOffsetMin).monDay;
    if (d < 5) wkDays += 1; else weDays += 1;
  }
  const wkSum = weekdayHuman.slice(0, 5).reduce((a, b) => a + b, 0);
  const weSum = weekdayHuman[5] + weekdayHuman[6];

  return {
    timezone,
    tzOffsetMin,
    weekStartsOn: 'monday',
    totalHuman,
    humanMatrix,
    scheduledMatrix,
    hourlyHuman,
    weekdayHuman,
    peakHour,
    peakWindow,
    quadrants,
    weekdayAvg: wkDays ? Number((wkSum / wkDays).toFixed(1)) : 0,
    weekendAvg: weDays ? Number((weSum / weDays).toFixed(1)) : 0,
  };
}

/** Summarizes Desktop vs Touch behavior cleanly (excludes mobile sidebar_toggle distortion). */
export function summarizeSurfaces(behaviorEvents, { windowStartMs, nowMs, tzOffsetMin }) {
  const bySessions = { desktop: 0, touch: 0 };
  const byMeaningfulEvents = { desktop: 0, touch: 0 };
  const desktopDays = new Set();
  const touchDays = new Set();
  const featureCounts = new Map();
  let steerEvents = 0;
  let slashEvents = 0;
  let modelSwitchEvents = 0;
  let earliest = 0;

  const surfOf = (e) => {
    const dev = e?.meta?.device;
    if (dev === 'mobile' || dev === 'tablet' || e?.meta?.pointer === 'coarse') return 'touch';
    return 'desktop';
  };

  for (const e of behaviorEvents || []) {
    if (!e || !Number.isFinite(e.ts) || e.ts < windowStartMs || e.ts > nowMs) continue;
    if (!earliest || e.ts < earliest) earliest = e.ts;
    const surf = surfOf(e);
    const dk = localDayKey(e.ts, tzOffsetMin);
    if (surf === 'touch') touchDays.add(dk); else desktopDays.add(dk);

    if (e.type === 'session_start') bySessions[surf] += 1;
    if (!PASSIVE_BEHAVIOR_TYPES.has(e.type)) byMeaningfulEvents[surf] += 1;
    if (e.type === 'reply_steer') steerEvents += 1;
    if (e.type === 'slash_use') slashEvents += 1;
    if (e.type === 'model_switch') modelSwitchEvents += 1;

    if (['panel_open', 'center_module', 'slot_click', 'plus_menu_pick'].includes(e.type) && e.target) {
      featureCounts.set(e.target, (featureCounts.get(e.target) || 0) + 1);
    } else if (e.type === 'file_preview') {
      featureCounts.set('files', (featureCounts.get('files') || 0) + 1);
    } else if (e.type === 'usage_open') {
      featureCounts.set('usage', (featureCounts.get('usage') || 0) + 1);
    }
  }

  let bothDays = 0;
  for (const d of desktopDays) if (touchDays.has(d)) bothDays += 1;
  const sessTot = bySessions.desktop + bySessions.touch;
  const evTot = byMeaningfulEvents.desktop + byMeaningfulEvents.touch;
  const coverageDays = earliest ? Math.max(1, Math.min(30, Math.ceil((nowMs - earliest) / DAY_MS))) : 0;

  const topFeatures = [...featureCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([key, count]) => ({ key, label: MOD_LABELS[key] || EXTRA_FEATURE_LABELS[key] || key, count }));

  return {
    coverageDays,
    bySessions: { ...bySessions, touchShare: sessTot ? Number((bySessions.touch / sessTot).toFixed(3)) : 0 },
    byMeaningfulEvents: { ...byMeaningfulEvents, touchShare: evTot ? Number((byMeaningfulEvents.touch / evTot).toFixed(3)) : 0 },
    byActiveDays: { desktopDays: desktopDays.size, touchDays: touchDays.size, bothDays },
    topFeatures,
    steerEvents,
    slashEvents,
    modelSwitchEvents,
  };
}

/** Emits deterministic, evidence-backed persona traits (only above minimum sample gate). */
export function buildPersonaTraits({ humanRuns, totalRuns, scheduledRuns, circadian, engagement, byProvider, tools, surfaces, interaction }) {
  if (humanRuns < 10) return [];
  const traits = [];

  // 1. Chronotype
  const q = circadian.quadrants;
  if (q.lateNight.share >= 0.18) {
    traits.push({
      id: 'chronotype', label: '深夜冲刺型', tone: 'accent',
      metric: `00–05 点占 ${Math.round(q.lateNight.share * 100)}%`,
      summary: `高峰窗口 ${circadian.peakWindow.label}，深夜提问活跃度显著高于常人。`,
    });
  } else if (q.evening.share >= 0.38) {
    traits.push({
      id: 'chronotype', label: '晚间高频型', tone: 'accent',
      metric: `峰值 ${circadian.peakWindow.label}`,
      summary: `18–23 点贡献了 ${Math.round(q.evening.share * 100)}% 的人工提问。`,
    });
  } else if (q.morning.share >= 0.35) {
    traits.push({
      id: 'chronotype', label: '晨间高效型', tone: 'ok',
      metric: `峰值 ${circadian.peakWindow.label}`,
      summary: `上午 06–11 点占全天 ${Math.round(q.morning.share * 100)}% 的提问量。`,
    });
  } else {
    traits.push({
      id: 'chronotype', label: '全天候均衡型', tone: 'neutral',
      metric: `峰值 ${circadian.peakWindow.label}`,
      summary: `白天与晚间分布平稳，单日高峰集中在 ${circadian.peakWindow.label}。`,
    });
  }

  // 2. Agent orchestration / tool intensity
  if (interaction.avgToolsPerRun >= 12 || engagement.compute.parallelismFactor >= 1.35) {
    traits.push({
      id: 'workstyle', label: '重度 Agent 编排者', tone: 'accent',
      metric: `均 ${interaction.avgToolsPerRun} 工具/轮`,
      summary: `单轮平均驱动 ${interaction.avgToolsPerRun} 次工具执行，算力并行度 ${engagement.compute.parallelismFactor}×。`,
    });
  } else if (interaction.deepConvShare >= 0.3) {
    traits.push({
      id: 'workstyle', label: '深度多轮对话派', tone: 'ok',
      metric: `深度对话占 ${Math.round(interaction.deepConvShare * 100)}%`,
      summary: `习惯在同一会话持续推进复杂任务，平均每对话 ${interaction.avgTurnsPerConv} 轮。`,
    });
  }

  // 3. Multi-engine routing
  const activeProviders = byProvider.filter((p) => p.runs >= Math.max(3, humanRuns * 0.15));
  if (activeProviders.length >= 2) {
    traits.push({
      id: 'multi_model', label: '多引擎混搭调度', tone: 'neutral',
      metric: `${activeProviders.length} 引擎主力协作`,
      summary: `高频在 ${activeProviders.map((p) => p.label).join(' / ')} 间按任务特征切换。`,
    });
  }

  // 4. Steering & control style
  if (interaction.followupRate >= 0.25 || interaction.stopRate >= 0.12) {
    traits.push({
      id: 'steering', label: '高频中途纠偏', tone: 'warn',
      metric: `追问 ${Math.round(interaction.followupRate * 100)}% · 中止 ${Math.round(interaction.stopRate * 100)}%`,
      summary: '回复执行中习惯即时补充要求或果断打断改道，掌控感极强。',
    });
  }

  // 5. Surface habit (when telemetry has enough sessions)
  const sessTot = surfaces.bySessions.desktop + surfaces.bySessions.touch;
  if (sessTot >= 10) {
    if (surfaces.bySessions.touchShare >= 0.68) {
      traits.push({
        id: 'surface', label: '移动优先指挥官', tone: 'ok',
        metric: `手机端 ${Math.round(surfaces.bySessions.touchShare * 100)}%`,
        summary: `近 ${surfaces.coverageDays} 天以手机随时派活与巡检为主，兼顾桌面深度处理。`,
      });
    } else if (surfaces.bySessions.touchShare <= 0.32) {
      traits.push({
        id: 'surface', label: '桌面沉浸工作流', tone: 'neutral',
        metric: `桌面端 ${Math.round((1 - surfaces.bySessions.touchShare) * 100)}%`,
        summary: `近 ${surfaces.coverageDays} 天以桌面宽屏键鼠操作为主。`,
      });
    } else {
      traits.push({
        id: 'surface', label: '跨端双栖用户', tone: 'neutral',
        metric: `手机 ${Math.round(surfaces.bySessions.touchShare * 100)}% / 桌面 ${Math.round((1 - surfaces.bySessions.touchShare) * 100)}%`,
        summary: '桌面编码与手机移动巡检高频接力切换。',
      });
    }
  }

  // 6. Automation share
  if (totalRuns >= 20 && scheduledRuns / totalRuns >= 0.1) {
    traits.push({
      id: 'automation', label: '定时自动化玩家', tone: 'ok',
      metric: `定时占 ${Math.round((scheduledRuns / totalRuns) * 100)}%`,
      summary: `已沉淀 ${scheduledRuns} 次自动定时执行，把重复工作交给后台值守。`,
    });
  }

  return traits.slice(0, 5);
}
