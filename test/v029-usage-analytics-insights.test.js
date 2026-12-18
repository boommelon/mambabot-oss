import test from 'node:test';
import assert from 'node:assert/strict';
import { extractConvFacts, canonicalizeTool } from '../src/analytics-extract.js';
import { buildWordCloud, extractUtteranceTerms } from '../src/analytics-text.js';
import { computeEngagement, computeCircadian, summarizeSurfaces, DAY_MS } from '../src/analytics-habits.js';
import { normalizeModelId, resolveRunCost } from '../src/analytics-pricing.js';
import { UnifiedAnalyticsEngine } from '../src/analytics-engine.js';
import { UsageLedger } from '../src/usage-analytics.js';
import { makeDirs, startApp, login, request } from './helpers.js';

test('analytics-extract: Claude stopped-turn rollback, mid-session model switch & /compact dedup', () => {
  const conv = {
    id: 'c-claude-1',
    title: 'Claude 多轮差分校验',
    createdAt: '2026-12-15T01:00:00.000Z',
    updatedAt: '2026-12-15T03:00:00.000Z',
    projectId: 'p-1',
    messages: [
      { id: 'u1', parentId: null, role: 'user', createdAt: '2026-12-15T01:00:00.000Z', parts: [{ type: 'text', text: '帮我分析 Waymark 性能瓶颈' }] },
      {
        id: 'a1', parentId: 'u1', role: 'assistant', status: 'done', provider: 'claude',
        sessionId: 'sess-A', modelUsed: 'claude-sonnet-5-5',
        createdAt: '2026-12-15T01:00:01.000Z', finishedAt: '2026-12-15T01:02:01.000Z',
        usage: { costUsd: 1.0, inputTokens: 1000, outputTokens: 2000, cacheWriteTokens: 500, cacheReadTokens: 100000, durationMs: 3000 },
        parts: [{ type: 'tool', name: 'Bash' }, { type: 'text', text: 'done 1' }],
      },
      // Turn 2: model switched to opus inside same sessionId, cumulative total = 3.5 (delta = 2.5)
      { id: 'u2', parentId: 'a1', role: 'user', createdAt: '2026-12-15T01:05:00.000Z', parts: [{ type: 'text', text: '继续重构并跑 E2E' }] },
      {
        id: 'a2', parentId: 'u2', role: 'assistant', status: 'done', provider: 'claude',
        sessionId: 'sess-A', modelUsed: 'claude-opus-5-5',
        createdAt: '2026-12-15T01:05:01.000Z', finishedAt: '2026-12-15T01:10:01.000Z',
        usage: { costUsd: 3.5, inputTokens: 1500, outputTokens: 5000, cacheWriteTokens: 800, cacheReadTokens: 300000 },
        parts: [{ type: 'followup', text: '顺便看下手机端布局', createdAt: '2026-12-15T01:07:00.000Z' }],
      },
      // Turn 3: stopped turn emits cumulative 5.0 (delta = 1.5), does not commit tailUuid
      { id: 'u3', parentId: 'a2', role: 'user', createdAt: '2026-12-15T01:12:00.000Z', parts: [{ type: 'text', text: '先跑全量测试' }] },
      {
        id: 'a3', parentId: 'u3', role: 'assistant', status: 'stopped', provider: 'claude',
        sessionId: 'sess-A', modelUsed: 'claude-opus-5-5',
        createdAt: '2026-12-15T01:12:01.000Z', finishedAt: '2026-12-15T01:14:01.000Z',
        usage: { costUsd: 5.0, inputTokens: 2000, outputTokens: 6000, cacheWriteTokens: 900, cacheReadTokens: 400000 },
        parts: [],
      },
      // Turn 4: next resumed turn rolls back to committed a2 (3.5) -> reports 3.8 (true delta = 0.3, NOT 3.8!)
      { id: 'u4', parentId: 'a3', role: 'user', createdAt: '2026-12-15T01:14:03.000Z', parts: [{ type: 'text', text: '改跑单测就好' }] },
      {
        id: 'a4', parentId: 'u4', role: 'assistant', status: 'done', provider: 'claude',
        sessionId: 'sess-A', modelUsed: 'claude-opus-5-5',
        createdAt: '2026-12-15T01:14:04.000Z', finishedAt: '2026-12-15T01:16:04.000Z',
        usage: { costUsd: 3.8, inputTokens: 1600, outputTokens: 5400, cacheWriteTokens: 850, cacheReadTokens: 320000 },
        parts: [],
      },
    ],
  };

  const f = extractConvFacts(conv);
  assert.equal(f.runs.length, 4);
  const byId = Object.fromEntries(f.runs.map((r) => [r.msgId, r]));
  assert.equal(byId.a1.costUsd, 1.0);
  assert.equal(byId.a1.durationMs, 120_000, 'wall-clock primary over short usage.durationMs');
  assert.equal(byId.a2.costUsd, 2.5, 'mid-session model switch keeps session dedup');
  assert.equal(byId.a2.output, 3000);
  assert.equal(byId.a3.costUsd, 1.5);
  assert.equal(byId.a4.costUsd, 0.3, 'rollback walks past stopped a3 to committed a2');
  assert.equal(byId.a4.output, 400);
  assert.equal(f.inferredSteers, 1, 'detected steer within 5s after stopped a3');
  assert.equal(f.utterances.length, 5, 'includes 4 user prompts + 1 followup part');
});

test('analytics-extract: Codex thread-total dedup recovers stopped turns & prevents cache double-count', () => {
  const conv = {
    id: 'c-codex-1',
    createdAt: '2026-12-16T02:00:00.000Z',
    updatedAt: '2026-12-16T02:30:00.000Z',
    messages: [
      { id: 'u1', parentId: null, role: 'user', createdAt: '2026-12-16T02:00:00.000Z', parts: [{ type: 'text', text: '查一下数据' }] },
      {
        id: 'a1', parentId: 'u1', role: 'assistant', status: 'done', provider: 'codex',
        codexThreadId: 'th-1', modelUsed: 'gpt-6.3-astra',
        createdAt: '2026-12-16T02:00:01.000Z', finishedAt: '2026-12-16T02:05:01.000Z',
        codexUsage: { total: { inputTokens: 100000, cachedInputTokens: 90000, outputTokens: 2000 } },
        parts: [{ type: 'tool', name: 'commandExecution' }],
      },
      // Stopped turn has NO msg.usage, only cumulative codexUsage.total
      { id: 'u2', parentId: 'a1', role: 'user', createdAt: '2026-12-16T02:06:00.000Z', parts: [{ type: 'text', text: '继续' }] },
      {
        id: 'a2', parentId: 'u2', role: 'assistant', status: 'stopped', provider: 'codex',
        codexThreadId: 'th-1', modelUsed: 'gpt-6.3-astra',
        createdAt: '2026-12-16T02:06:01.000Z', finishedAt: '2026-12-16T02:08:01.000Z',
        codexUsage: { total: { inputTokens: 150000, cachedInputTokens: 135000, outputTokens: 2600 } },
        parts: [{ type: 'tool', name: 'fileChange' }],
      },
    ],
  };

  const f = extractConvFacts(conv);
  assert.equal(f.runs[0].input, 10000);
  assert.equal(f.runs[0].cacheRead, 90000);
  assert.equal(f.runs[0].output, 2000);
  assert.equal(f.runs[1].input, 5000, 'stopped Codex turn recovers net input delta');
  assert.equal(f.runs[1].cacheRead, 45000);
  assert.equal(f.runs[1].output, 600);
  assert.equal(f.runs[1].durationMs, 120_000);
  assert.equal(canonicalizeTool('File ../workspace/assistant-web-v2/public/app.js').category, 'file_read');
  assert.equal(canonicalizeTool('File ../workspace/assistant-web-v2/public/app.js').name, 'FileRead');
});

test('analytics-habits & text: interval union caps <=24h/day, separates cron vs human & prevents paste hijack', () => {
  const base = Date.parse('2026-12-18T02:00:00.000Z'); // 10:00 UTC+8
  // 10 parallel human runs starting at the same time must union to <= 5m attentive wait, NOT 50m!
  const humanRuns = Array.from({ length: 10 }, (_, i) => ({
    startMs: base, endMs: base + 3600_000, durationMs: 3600_000, rawWallMs: 3600_000, scheduled: false, capped: false,
  }));
  const eng = computeEngagement({
    humanTimestamps: [base],
    humanRuns,
    allRuns: humanRuns,
    behaviorEvents: [],
    windowStartMs: base - 6 * DAY_MS,
    nowMs: base + 3600_000,
    tzOffsetMin: 480,
  });
  assert.ok(eng.activeUsageMs <= 6 * 60_000, `parallel runs unioned cleanly (${eng.activeUsageMs}ms)`);
  assert.equal(eng.compute.parallelismFactor, 10, '10 identical concurrent 1h runs -> 10x parallelism');
  for (const ms of eng.activeByDay.values()) assert.ok(ms <= DAY_MS);

  const circ = computeCircadian({
    humanTimestamps: [base, base + 60_000],
    scheduledTimestamps: [Date.parse('2026-12-17T23:00:00.000Z')], // 07:00 UTC+8 cron
    windowStartMs: base - 6 * DAY_MS,
    nowMs: base + 3600_000,
    tzOffsetMin: 480,
    timezone: 'Asia/Shanghai',
  });
  assert.equal(circ.peakHour, 10, 'UTC+8 10:00 peak not skewed by UTC or 07:00 cron');
  assert.equal(circ.hourlyHuman[7], 0, 'cron run excluded from human circadian curve');

  // Word cloud anti-paste hijack: pasting "waymark" 100x in 1 conv shouldn't beat "mambabot" across 4 convs
  const spamBag = extractUtteranceTerms(`${'waymark '.repeat(100)} https://example.com/secret /home/claudebot/a.js`);
  const cleanBag = extractUtteranceTerms('优化 mambabot 词云 算法 与 架构');
  const wc = buildWordCloud([
    { convId: 's1', title: 'spam', updatedAt: '2026-12-18T00:00:00Z', utterances: [spamBag] },
    { convId: 's2', title: 'spam2', updatedAt: '2026-12-18T00:00:00Z', utterances: [extractUtteranceTerms('waymark 调试')] },
    { convId: 'c1', title: 'c1', updatedAt: '2026-12-18T01:00:00Z', utterances: [cleanBag] },
    { convId: 'c2', title: 'c2', updatedAt: '2026-12-18T02:00:00Z', utterances: [cleanBag] },
    { convId: 'c3', title: 'c3', updatedAt: '2026-12-18T03:00:00Z', utterances: [cleanBag] },
    { convId: 'c4', title: 'c4', updatedAt: '2026-12-18T04:00:00Z', utterances: [cleanBag] },
  ]);
  assert.equal(wc.words[0].word, 'mambabot', 'per-conv cap + DF prevents 100x paste hijack');
  assert.ok(!wc.words.some((w) => w.word.includes('example') || w.word.includes('claudebot')), 'URLs and paths stripped');

  // Behavior surface split ignores mobile sidebar_toggle noise
  const surf = summarizeSurfaces([
    ...Array.from({ length: 50 }, (_, i) => ({ ts: base + i, type: 'sidebar_toggle', meta: { device: 'mobile', pointer: 'coarse' } })),
    { ts: base + 100, type: 'panel_open', target: 'files', meta: { device: 'mobile', pointer: 'coarse' } },
    { ts: base + 200, type: 'panel_open', target: 'files', meta: { device: 'desktop', pointer: 'fine' } },
  ], { windowStartMs: base - DAY_MS, nowMs: base + DAY_MS, tzOffsetMin: 480 });
  assert.equal(surf.byMeaningfulEvents.desktop, 1);
  assert.equal(surf.byMeaningfulEvents.touch, 1);
  assert.equal(surf.byMeaningfulEvents.touchShare, 0.5, 'sidebar_toggle excluded from surface share');
});

test('v0.29 UnifiedAnalyticsEngine + HTTP /api/usage/analytics & /api/usage/project', async () => {
  const dirs = await makeDirs();
  const ctx = await startApp(dirs);
  try {
    const cookie = await login(ctx.port, ctx.password);
    const api = (method, p, body) => request(ctx.port, method, p, { cookie, body });

    const projRes = await api('POST', '/api/projects', { name: '洞察验证项目' });
    assert.equal(projRes.status, 201);
    const pid = projRes.json.project.id;

    // Seed 2 human conversations (Claude + Codex) + 1 scheduled conversation + 1 forked conversation
    const tNow = Date.now();
    const c1 = await ctx.app.store.create({ provider: 'claude' });
    c1.title = '重构归因账本与词云';
    c1.projectId = pid;
    c1.messages.push(
      { id: 'u1', parentId: null, role: 'user', createdAt: new Date(tNow - 3600_000).toISOString(), parts: [{ type: 'text', text: '优化 MambaBot 归因账本 词云 可视化' }] },
      {
        id: 'a1', parentId: 'u1', role: 'assistant', status: 'done', provider: 'claude', sessionId: 's1', modelUsed: 'claude-opus-5-5',
        createdAt: new Date(tNow - 3590_000).toISOString(), finishedAt: new Date(tNow - 3470_000).toISOString(),
        usage: { costUsd: 1.25, inputTokens: 12000, outputTokens: 3000, cacheWriteTokens: 4000, cacheReadTokens: 180000 },
        parts: [{ type: 'tool', name: 'Bash' }, { type: 'text', text: 'ok' }],
      },
    );
    await ctx.app.store.saveNow(c1);

    // Forked conv cloning u1+a1 with new UUIDs — must NOT double-count a1!
    const cFork = await ctx.app.store.create({ provider: 'claude' });
    cFork.title = '分叉测试';
    cFork.projectId = pid;
    cFork.createdAt = new Date(tNow - 3000_000).toISOString();
    cFork.forkedFrom = { convId: c1.id, messageId: 'a1' };
    cFork.messages.push(
      { ...c1.messages[0], id: 'fu1' },
      { ...c1.messages[1], id: 'fa1', parentId: 'fu1' },
      { id: 'fu2', parentId: 'fa1', role: 'user', createdAt: new Date(tNow - 2400_000).toISOString(), parts: [{ type: 'text', text: '继续优化 归因账本 词云' }] },
      {
        id: 'fa2', parentId: 'fu2', role: 'assistant', status: 'done', provider: 'claude', sessionId: 's1', modelUsed: 'claude-opus-5-5',
        createdAt: new Date(tNow - 2390_000).toISOString(), finishedAt: new Date(tNow - 2330_000).toISOString(),
        usage: { costUsd: 1.75, inputTokens: 14000, outputTokens: 4200, cacheWriteTokens: 4500, cacheReadTokens: 220000 },
        parts: [{ type: 'tool', name: 'Read' }],
      },
    );
    await ctx.app.store.saveNow(cFork);

    // Scheduled run (must be excluded from scope=human, counted in scope=all)
    const cSched = await ctx.app.store.create({ provider: 'codex' });
    cSched.title = '定时：早报';
    cSched.messages.push(
      { id: 'su1', parentId: null, role: 'user', scheduledTask: true, createdAt: new Date(tNow - 7200_000).toISOString(), parts: [{ type: 'text', text: '生成今日早报 傍晚 日历' }] },
      {
        id: 'sa1', parentId: 'su1', role: 'assistant', status: 'done', provider: 'codex', scheduledTaskId: 'task-1', modelUsed: 'gpt-6.3-astra',
        createdAt: new Date(tNow - 7190_000).toISOString(), finishedAt: new Date(tNow - 7130_000).toISOString(),
        codexUsage: { total: { inputTokens: 50000, cachedInputTokens: 40000, outputTokens: 1000 } },
        parts: [{ type: 'tool', name: 'commandExecution' }],
      },
    );
    await ctx.app.store.saveNow(cSched);

    const resHuman = await api('GET', '/api/usage/analytics?days=7&scope=human&tzOffset=480');
    assert.equal(resHuman.status, 200);
    const a = resHuman.json.analytics;
    assert.equal(a.totalRuns, 2, 'forked prefix fa1 deduped, scheduled sa1 excluded');
    assert.equal(a.runs.scheduled, 1, 'still reports scheduled count for UI toggle pill');
    assert.equal(a.totalCostUsd, 1.75, 'a1 ($1.25) + fa2 delta ($0.50) = $1.75 (no double-count)');
    assert.equal(a.meta.sources.forkedDeduped, 2);
    assert.ok(a.topics.words.some((w) => w.word === '归因' || w.word === '账本' || w.word === '词云'));
    assert.ok(!a.topics.words.some((w) => w.word === '早报'), 'scheduled prompt excluded from word cloud');

    const resAll = await api('GET', '/api/usage/analytics?days=7&scope=all&tzOffset=480');
    assert.equal(resAll.status, 200);
    assert.equal(resAll.json.analytics.totalRuns, 3);
    assert.equal(resAll.json.analytics.scheduledRuns, 1);
    const codexProv = resAll.json.analytics.byProvider.find((p) => p.key === 'codex');
    assert.ok(codexProv && codexProv.costUsd > 0, 'Codex gpt-6.3-astra is priced via official 2026 API list rates');
    assert.equal(codexProv.unpricedRuns, 0);

    const resProj = await api('GET', `/api/usage/project?id=${pid}&days=7&scope=human&tzOffset=480`);
    assert.equal(resProj.status, 200);
    assert.equal(resProj.json.project.runs, 2);
    assert.equal(resProj.json.project.conversations.length, 2);
  } finally {
    await ctx.app.close();
    await dirs.cleanup();
  }
});

test('analytics-pricing: 2026 Codex/Gemini/Claude models resolve accurately and hybrid orchestrators stay honestly unpriced', () => {
  // Codex GPT-6.3 Astra: $8 in, $40 out, $0.40 cacheRead
  const astra = resolveRunCost({ model: 'gpt-6.3-astra', input: 1_000_000, output: 100_000, cacheRead: 10_000_000 });
  assert.equal(astra.basis, 'estimated');
  assert.equal(astra.costUsd, 16); // $8 + $4 + $4

  // Codex GPT-6.2 Sol: $2 in, $10 out, $0.10 cacheRead
  const sol = resolveRunCost({ model: 'gpt-6.2-sol', input: 500_000, output: 100_000, cacheRead: 5_000_000 });
  assert.equal(sol.basis, 'estimated');
  assert.equal(sol.costUsd, 2.5); // $1 + $1 + $0.5

  // Antigravity Gemini 4 Neon: $3 in, $15 out, $0.15 cacheRead
  const neon = resolveRunCost({ model: 'gemini-4-neon', input: 1_000_000, output: 200_000, cacheRead: 10_000_000 });
  assert.equal(neon.basis, 'estimated');
  assert.equal(neon.costUsd, 7.5); // $3 + $3 + $1.5

  // Antigravity Gemini 4 Carbon: $4 in, $20 out, $0.20 cacheRead
  const carbon = resolveRunCost({ model: 'gemini-4-carbon', input: 500_000, output: 100_000, cacheRead: 5_000_000 });
  assert.equal(carbon.basis, 'estimated');
  assert.equal(carbon.costUsd, 5); // $2 + $2 + $1

  // Antigravity running partner Claude Opus 5.5 with thinking suffix
  const normOpus = normalizeModelId('claude-opus-5-5-max', 'gemini');
  assert.equal(normOpus, 'claude-opus-5-5');
  const opusEst = resolveRunCost({ model: normOpus, input: 1_000_000, output: 100_000, cacheRead: 5_000_000 });
  assert.equal(opusEst.basis, 'estimated');
  assert.equal(opusEst.costUsd, 7); // $4 + $2 + $1

  // Hybrid Orchestrator has no single standalone API rate -> stays unpriced (never fabricated)
  const orch = resolveRunCost({ model: 'gemini-pro-orchestrator', input: 100_000, output: 10_000, cacheRead: 1_000_000 });
  assert.equal(orch.basis, 'unpriced');
  assert.equal(orch.costUsd, 0);
});
