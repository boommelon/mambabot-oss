// Tab 3 (时段与时长: 24h Diurnal Curve, 7x24/7x8 Heatmap, Session Histogram) &
// Tab 4 (词云与画像: 4-Tier Flex Pill Word Cloud + Keyword Evidence + Persona + Tool Lollipops).
import { el } from './dom.js';
import { icon } from './icons.js';
import {
  fmtDuration, fmtPct, niceCeiling, smoothCurvePath, svgEl,
} from './usage-svg.js';

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const THREE_HOUR_BINS = ['00–03', '03–06', '06–09', '09–12', '12–15', '15–18', '18–21', '21–24'];

function heatLevel(val, maxVal) {
  if (!val || maxVal <= 0) return 0;
  const r = Math.sqrt(val / maxVal);
  if (r >= 0.78) return 4;
  if (r >= 0.52) return 3;
  if (r >= 0.28) return 2;
  return 1;
}

/* ---------------- Tab 3: 时段与时长 (Circadian Rhythm & Duration) ---------------- */

export function renderRhythmTab(data, uiState, { isCompact }) {
  const wrap = el('div', 'ua-tab-body');
  const circ = data.circadian || {};
  const eng = data.engagement || {};
  const sess = eng.sessions || {};
  const comp = eng.compute || {};
  const hourly = circ.hourlyHuman || Array(24).fill(0);
  const totalHuman = circ.totalHuman || 0;

  // Chronotype & Streak Highlight Strip
  const chips = el('div', 'ua-highlight-strip');
  const chip = (ico, k, v, sub) => {
    const c = el('div', 'ua-hi-chip');
    c.append(icon(ico, 15), el('div', 'ua-hi-body'));
    c.lastChild.append(el('span', 'ua-hi-lbl', k), el('strong', 'ua-hi-val', v), el('span', 'ua-hi-sub', sub));
    return c;
  };
  chips.append(
    chip('clock', '高频提问窗口', totalHuman ? (circ.peakWindow?.label || '—') : '样本积累中', totalHuman ? `占全天 ${fmtPct(circ.peakWindow?.share || 0)} · 峰值 ${String(circ.peakHour ?? 0).padStart(2, '0')}:00` : '仅统计人工提问（已排除定时）'),
    chip('activity', '连续活跃打卡', `${eng.currentStreakDays || 0} 天`, `周期最长 ${eng.longestStreakDays || 0} 天 · 活跃 ${eng.activeDays || 0} 天`),
    chip('history', '单次会话时长', fmtDuration(sess.medianMs || 0), `中位数 · 均值 ${fmtDuration(sess.avgMs || 0)} · 共 ${sess.count || 0} 次会话`),
  );
  wrap.append(chips);

  // (e1) 24-Hour Diurnal Curve SVG (Full 24h resolution on BOTH desktop & mobile + touch scrub!)
  const curveCard = el('div', 'ua-card');
  const cHead = el('div', 'ua-card-head');
  cHead.append(
    el('h4', 'ua-card-title', '24 小时高频提问曲线'),
    el('span', 'ua-card-hint', `时区 ${circ.timezone || '本地'} · 已剔除定时任务`),
  );
  curveCard.append(cHead);

  const W = 520;
  const H = 122;
  const padL = 12;
  const padR = 12;
  const padT = 22;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxH = Math.max(1, ...hourly);

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'ua-svg ua-diurnal-svg', role: 'img', 'aria-label': '24小时高频提问分布曲线' });
  // 4 Time-of-day quadrant subtle backdrop bands (00-06, 06-12, 12-18, 18-24)
  const bandLabels = ['凌晨', '上午', '下午', '晚间'];
  for (let q = 0; q < 4; q += 1) {
    const bx = padL + (plotW / 4) * q;
    if (q % 2 === 1) {
      svg.append(svgEl('rect', { x: bx.toFixed(1), y: padT, width: (plotW / 4).toFixed(1), height: plotH, class: 'ua-q-band' }));
    }
    svg.append(svgEl('text', { x: (bx + plotW / 8).toFixed(1), y: 13, 'text-anchor': 'middle', class: 'ua-q-lbl' }, bandLabels[q]));
  }

  const pts = hourly.map((v, hr) => [
    padL + ((hr + 0.5) / 24) * plotW,
    padT + plotH - (v / maxH) * (plotH - 8),
  ]);
  const lineD = smoothCurvePath(pts, padT + plotH);
  const areaD = `${lineD} L${pts[23][0].toFixed(1)},${(padT + plotH).toFixed(1)} L${pts[0][0].toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
  svg.append(
    svgEl('path', { d: areaD, class: 'ua-area' }),
    svgEl('path', { d: lineD, class: 'ua-area-line', fill: 'none' }),
  );
  const peakHr = circ.peakHour ?? 0;
  if (hourly[peakHr] > 0) {
    svg.append(svgEl('circle', { cx: pts[peakHr][0].toFixed(1), cy: pts[peakHr][1].toFixed(1), r: 4, class: 'ua-peak-dot' }));
  }

  const xG = svgEl('g', { class: 'ua-axis-x' });
  for (const hr of [0, 4, 8, 12, 16, 20, 23]) {
    const x = padL + ((hr + 0.5) / 24) * plotW;
    xG.append(svgEl('text', { x: x.toFixed(1), y: H - 5, 'text-anchor': 'middle', class: 'ua-axis-lbl' }, `${String(hr).padStart(2, '0')}时`));
  }
  svg.append(xG);

  const curveInspect = el('div', 'ua-inspect');
  curveInspect.setAttribute('aria-live', 'polite');
  const colW = plotW / 24;
  const hourHits = [];
  const selectHour = (hr) => {
    hourHits.forEach((r, i) => r.classList.toggle('is-selected', i === hr));
    const cnt = hourly[hr] || 0;
    const share = totalHuman ? ((cnt / totalHuman) * 100).toFixed(1) : '0.0';
    curveInspect.replaceChildren(
      el('strong', 'ua-inspect-key', `${String(hr).padStart(2, '0')}:00 – ${String((hr + 1) % 24).padStart(2, '0')}:00`),
      el('span', 'ua-inspect-val', `${cnt} 次人工提问`),
      el('span', 'ua-inspect-muted', `占周期总提问 ${share}% · 工作日均 ${circ.weekdayAvg || 0}/天 · 周末均 ${circ.weekendAvg || 0}/天`),
    );
  };
  for (let hr = 0; hr < 24; hr += 1) {
    const hit = svgEl('rect', {
      x: +(padL + hr * colW).toFixed(1), y: padT, width: +colW.toFixed(1), height: plotH,
      class: 'ua-hit', tabindex: '0', role: 'button', 'aria-label': `${hr}点 ${hourly[hr]} 次提问`,
    });
    hit.addEventListener('click', () => selectHour(hr));
    hit.addEventListener('mouseenter', () => selectHour(hr));
    hit.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectHour(hr); }
    });
    hourHits.push(hit);
    svg.append(hit);
  }
  // Support touch horizontal scrubbing without blocking vertical scroll
  svg.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'touch' && e.buttons === 0) return;
    const r = svg.getBoundingClientRect();
    const frac = (e.clientX - r.left) / Math.max(1, r.width);
    const hr = Math.max(0, Math.min(23, Math.floor(frac * 24)));
    selectHour(hr);
  });
  selectHour(peakHr);
  curveCard.append(svg, curveInspect);
  wrap.append(curveCard);

  // (e2) Week x Hour Activity Heatmap Matrix (Desktop: 7x24 | Mobile <560px: 7x8 3-hour tactile blocks)
  const hmCard = el('div', 'ua-card');
  const hmHead = el('div', 'ua-card-head');
  hmHead.append(
    el('h4', 'ua-card-title', '周 × 时段活跃热力图'),
    el('span', 'ua-card-hint', isCompact ? '每格 3 小时 · 点按查明细' : '周一至周日 × 0–23 时 · 点击查明细'),
  );
  hmCard.append(hmHead);

  const rawMatrix = circ.humanMatrix || Array.from({ length: 7 }, () => Array(24).fill(0));
  const cols = isCompact ? 8 : 24;
  const gridMatrix = isCompact
    ? rawMatrix.map((row) => Array.from({ length: 8 }, (_, b) => row[b * 3] + row[b * 3 + 1] + row[b * 3 + 2]))
    : rawMatrix;
  let hmMax = 0;
  for (const row of gridMatrix) for (const v of row) if (v > hmMax) hmMax = v;

  const hmGrid = el('div', `ua-hm-grid ${isCompact ? 'is-compact' : 'is-wide'}`);
  // Column header row
  hmGrid.append(el('span', 'ua-hm-corner', ''));
  for (let c = 0; c < cols; c += 1) {
    const lbl = isCompact ? THREE_HOUR_BINS[c].slice(0, 2) : (c % 3 === 0 ? String(c).padStart(2, '0') : '');
    hmGrid.append(el('span', 'ua-hm-col-lbl', lbl));
  }

  const hmInspect = el('div', 'ua-inspect');
  hmInspect.setAttribute('aria-live', 'polite');
  const cells = [];
  let bestCell = { d: 0, c: 0, v: -1 };

  const selectCell = (d, c) => {
    const idx = d * cols + c;
    cells.forEach((btn, i) => btn.classList.toggle('is-selected', i === idx));
    const val = gridMatrix[d][c] || 0;
    const share = totalHuman ? ((val / totalHuman) * 100).toFixed(1) : '0.0';
    let detail = '';
    if (isCompact) {
      const h0 = c * 3;
      detail = `（${String(h0).padStart(2, '0')}点:${rawMatrix[d][h0]} · ${String(h0 + 1).padStart(2, '0')}点:${rawMatrix[d][h0 + 1]} · ${String(h0 + 2).padStart(2, '0')}点:${rawMatrix[d][h0 + 2]}）`;
    }
    const timeLbl = isCompact ? THREE_HOUR_BINS[c] : `${String(c).padStart(2, '0')}:00–${String((c + 1) % 24).padStart(2, '0')}:00`;
    hmInspect.replaceChildren(
      el('strong', 'ua-inspect-key', `${WEEKDAYS[d]} ${timeLbl}`),
      el('span', 'ua-inspect-val', `${val} 次提问 (${share}%)`),
      detail ? el('span', 'ua-inspect-muted', detail) : el('span', 'ua-inspect-muted', `当日累计 ${circ.weekdayHuman?.[d] || 0} 次`),
    );
  };

  for (let d = 0; d < 7; d += 1) {
    hmGrid.append(el('span', 'ua-hm-row-lbl', WEEKDAYS[d].replace('周', '')));
    for (let c = 0; c < cols; c += 1) {
      const v = gridMatrix[d][c] || 0;
      if (v > bestCell.v) bestCell = { d, c, v };
      const btn = el('button', 'ua-hm-cell');
      btn.type = 'button';
      btn.dataset.level = String(heatLevel(v, hmMax));
      const tLbl = isCompact ? THREE_HOUR_BINS[c] : `${c}点`;
      btn.setAttribute('aria-label', `${WEEKDAYS[d]} ${tLbl} ${v} 次`);
      btn.addEventListener('click', () => selectCell(d, c));
      cells.push(btn);
      hmGrid.append(btn);
    }
  }

  const hmScale = el('div', 'ua-hm-scale');
  hmScale.append(el('span', '', '低频'));
  for (let lv = 0; lv <= 4; lv += 1) {
    const sw = el('span', 'ua-hm-swatch');
    sw.dataset.level = String(lv);
    hmScale.append(sw);
  }
  hmScale.append(el('span', '', '高频'));

  selectCell(bestCell.d, bestCell.c);
  hmCard.append(hmGrid, hmScale, hmInspect);
  wrap.append(hmCard);

  // (f) Session Duration 5-Bucket Histogram + Active-vs-AI Compute Comparison
  const durCard = el('div', 'ua-card');
  const dHead = el('div', 'ua-card-head');
  dHead.append(
    el('h4', 'ua-card-title', '平时用多久 · 会话时长分布'),
    el('span', 'ua-card-hint', `按 ${sess.idleGapMin || 15} 分钟无操作自动切分会话`),
  );
  durCard.append(dHead);

  const buckets = sess.buckets || [];
  const hW = 480;
  const hH = 114;
  const hPadT = 20;
  const hPadB = 24;
  const hPlotH = hH - hPadT - hPadB;
  const bMax = niceCeiling(Math.max(1, ...buckets.map((b) => b.count)));
  const hSvg = svgEl('svg', { viewBox: `0 0 ${hW} ${hH}`, class: 'ua-svg ua-hist-svg', role: 'img', 'aria-label': '会话时长分桶分布图' });
  const bSlot = hW / Math.max(1, buckets.length);
  buckets.forEach((b, i) => {
    const bw = Math.min(48, bSlot * 0.52);
    const x = bSlot * i + (bSlot - bw) / 2;
    const bh = b.count > 0 ? Math.max(4, (b.count / bMax) * hPlotH) : 2;
    const y = hPadT + hPlotH - bh;
    hSvg.append(
      svgEl('rect', { x: x.toFixed(1), y: y.toFixed(1), width: bw.toFixed(1), height: bh.toFixed(1), rx: 4, class: `ua-hist-bar${b.count === 0 ? ' is-empty' : ''}` }),
      svgEl('text', { x: (x + bw / 2).toFixed(1), y: (y - 5).toFixed(1), 'text-anchor': 'middle', class: 'ua-hist-val' }, b.count ? `${b.count}` : '0'),
      svgEl('text', { x: (x + bw / 2).toFixed(1), y: hH - 6, 'text-anchor': 'middle', class: 'ua-hist-lbl' }, b.label),
    );
  });
  durCard.append(hSvg);

  // Paired Active Time vs AI Compute Time comparison
  const activeMs = eng.activeUsageMs || 0;
  const aiMs = comp.totalAiMs || 0;
  const compMax = Math.max(1, activeMs, aiMs);
  const cmpBox = el('div', 'ua-cmp-box');
  const cmpRow = (lbl, ms, extra, fillCls) => {
    const row = el('div', 'ua-cmp-row');
    const top = el('div', 'ua-cmp-top');
    top.append(el('span', '', lbl), el('strong', '', `${fmtDuration(ms)}${extra ? ` · ${extra}` : ''}`));
    const track = el('div', 'ua-rank-track');
    const fill = el('span', `ua-attr-fill ${fillCls}`);
    fill.style.width = `${ms > 0 ? Math.max(3, Math.round((ms / compMax) * 100)) : 0}%`;
    track.append(fill);
    row.append(top, track);
    return row;
  };
  cmpBox.append(
    cmpRow('你的活跃投入（去重叠会话）', activeMs, `日均 ${fmtDuration(eng.avgDailyActiveMs || 0)}`, 'p-accent'),
    cmpRow('AI 累计算力时长（含并行多对话）', aiMs, `并行度 ${comp.parallelismFactor || 0}× · 单轮中位 ${fmtDuration(comp.medianRunMs || 0)}`, 'p-codex'),
  );
  durCard.append(cmpBox);
  wrap.append(durCard);

  return wrap;
}

/* ---------------- Tab 4: 词云与画像 (Word Cloud & Behavior Portrait) ---------------- */

function interleaveCenterOut(words) {
  const out = [];
  words.forEach((w, i) => {
    if (i % 2 === 0) out.push(w);
    else out.unshift(w);
  });
  return out;
}

export function renderPortraitTab(data, uiState, { onStateChange, onOpenConv, onOpenBehaviorSettings }) {
  const wrap = el('div', 'ua-tab-body');
  const topics = data.topics || {};
  const habits = data.habits || {};
  const allWords = topics.words || [];

  // (g) Interactive Semantic Word Cloud (4-Tier Flex-Wrap Pill Cloud, Zero Collisions!)
  const wcCard = el('div', 'ua-card');
  const wcHead = el('div', 'ua-card-head');
  const wcTitle = el('div', 'ua-card-title-wrap');
  wcTitle.append(
    el('h4', 'ua-card-title', '高频关注词云'),
    el('span', 'ua-card-hint', `提取自 ${topics.totalUtterances || 0} 条人工提问（已去停用词与定时模板）`),
  );
  const wcFilter = uiState.wcFilter || 'all';
  const fSeg = el('div', 'seg ua-mini-seg');
  fSeg.setAttribute('role', 'radiogroup');
  fSeg.setAttribute('aria-label', '词云分类筛选');
  for (const [id, lbl] of [['all', '全部'], ['cjk', '中文主题'], ['tech', '技术/项目']]) {
    const b = el('button', '', lbl);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(wcFilter === id));
    b.tabIndex = wcFilter === id ? 0 : -1;
    b.addEventListener('click', () => {
      if (wcFilter === id) return;
      uiState.wcFilter = id;
      uiState.selectedWord = null;
      onStateChange();
    });
    fSeg.append(b);
  }
  wcHead.append(wcTitle, fSeg);
  wcCard.append(wcHead);

  const filtered = wcFilter === 'all' ? allWords : allWords.filter((w) => w.kind === wcFilter);
  if (!filtered.length) {
    wcCard.append(el('p', 'sheet-muted', '当前周期内人工提问词汇还在积累中，多聊几轮后自动生成高频词云。'));
  } else {
    const cloud = el('div', 'ua-wc');
    const detail = el('div', 'ua-wc-detail');
    detail.hidden = true;
    const arranged = interleaveCenterOut(filtered.slice(0, 32));
    const pills = new Map();

    const showWord = (w) => {
      uiState.selectedWord = uiState.selectedWord === w.word ? null : w.word;
      for (const [k, btn] of pills) btn.setAttribute('aria-pressed', String(k === uiState.selectedWord));
      if (!uiState.selectedWord) { detail.hidden = true; detail.replaceChildren(); return; }
      detail.hidden = false;
      detail.replaceChildren();
      const dTop = el('div', 'ua-wc-detail-head');
      dTop.append(
        el('strong', '', `「${w.display}」`),
        el('span', 'ua-wc-detail-meta', `提及 ${w.count} 次 · 分布于 ${w.convCount} 个对话 · 占比 ${w.sharePct}%`),
      );
      detail.append(dTop);
      if (w.sampleConvs?.length) {
        const list = el('div', 'ua-wc-convs');
        for (const c of w.sampleConvs) {
          const btn = el('button', 'ua-conv-link');
          btn.type = 'button';
          btn.append(icon('message', 13), el('span', 'ua-conv-title', c.title || '无标题对话'), icon('arrow-up-right', 13));
          btn.addEventListener('click', () => onOpenConv?.(c.id));
          list.append(btn);
        }
        detail.append(list);
      }
    };

    for (const w of arranged) {
      const btn = el('button', 'ua-wc-word');
      btn.type = 'button';
      btn.dataset.tier = String(w.tier || 4);
      btn.setAttribute('aria-pressed', String(uiState.selectedWord === w.word));
      btn.append(el('span', '', w.display), el('span', 'ua-wc-cnt', String(w.convCount)));
      btn.addEventListener('click', () => showWord(w));
      pills.set(w.word, btn);
      cloud.append(btn);
    }
    wcCard.append(cloud, detail);
    if (uiState.selectedWord) {
      const hit = filtered.find((x) => x.word === uiState.selectedWord);
      if (hit) { uiState.selectedWord = null; showWord(hit); }
    }
  }
  wrap.append(wcCard);

  // (h) Persona Traits + Tool Ecosystem Lollipop Chart + Dual-Pole Surface Split + Interaction Style
  const persona = habits.persona || [];
  if (persona.length) {
    const pCard = el('div', 'ua-card');
    pCard.append(el('h4', 'ua-card-title', '你的使用画像标签'));
    const pGrid = el('div', 'ua-persona-grid');
    for (const tr of persona) {
      const box = el('div', `ua-persona-card is-${tr.tone || 'neutral'}`);
      const head = el('div', 'ua-persona-head');
      head.append(el('strong', 'ua-persona-tag', tr.label), el('span', 'ua-persona-metric', tr.metric));
      box.append(head, el('p', 'ua-persona-desc', tr.summary));
      pGrid.append(box);
    }
    pCard.append(pGrid);
    wrap.append(pCard);
  }

  const lowerPair = el('div', 'ua-pair-grid');

  // Tool Ecosystem Horizontal Lollipop Chart (distinct from Tab 2 solid bars!)
  const toolCard = el('div', 'ua-card');
  const tCats = habits.tools?.byCategory || [];
  const tHead = el('div', 'ua-card-head');
  tHead.append(
    el('h4', 'ua-card-title', 'AI 工具生态偏好'),
    el('span', 'ua-card-hint', `累计 ${habits.tools?.totalCalls?.toLocaleString?.() || 0} 次调用`),
  );
  toolCard.append(tHead);
  if (!tCats.length) {
    toolCard.append(el('p', 'sheet-muted', '当前周期暂无工具调用记录。'));
  } else {
    const maxT = Math.max(1, tCats[0].count);
    const lolliList = el('div', 'ua-lolli-list');
    for (const cat of tCats.slice(0, 7)) {
      const row = el('div', 'ua-lolli-row');
      const pct = Math.max(4, Math.round((cat.count / maxT) * 100));
      row.append(el('span', 'ua-lolli-lbl', cat.label));
      const track = el('div', 'ua-lolli-track');
      const stem = el('span', 'ua-lolli-stem');
      stem.style.width = `${pct}%`;
      stem.append(el('span', 'ua-lolli-dot'));
      track.append(stem);
      row.append(track, el('span', 'ua-lolli-val', `${cat.count.toLocaleString()} (${Math.round(cat.share * 100)}%)`));
      lolliList.append(row);
    }
    toolCard.append(lolliList);
  }

  // Right Card: Desktop vs Mobile Dual-Pole Split + Interaction Style Micro-Metrics
  const bhCard = el('div', 'ua-card');
  const surf = habits.surfaces || {};
  const inter = habits.interaction || {};
  const bHead = el('div', 'ua-card-head');
  bHead.append(
    el('h4', 'ua-card-title', '设备与交互风格'),
    surf.coverageDays ? el('span', 'ua-card-hint', `设备统计覆盖近 ${surf.coverageDays} 天`) : el('span', 'ua-card-hint', '基于本地对话记录'),
  );
  bhCard.append(bHead);

  const evTot = (surf.byMeaningfulEvents?.desktop || 0) + (surf.byMeaningfulEvents?.touch || 0);
  if (evTot > 0) {
    const touchPct = Math.round((surf.byMeaningfulEvents.touchShare || 0) * 100);
    const deskPct = 100 - touchPct;
    const poleWrap = el('div', 'ua-pole-wrap');
    const poleHead = el('div', 'ua-pole-head');
    poleHead.append(
      el('span', 'ua-pole-lbl is-desk', `桌面键鼠 ${deskPct}% (${surf.bySessions?.desktop || 0} 会话)`),
      el('span', 'ua-pole-lbl is-touch', `手机触屏 ${touchPct}% (${surf.bySessions?.touch || 0} 会话)`),
    );
    const poleBar = el('div', 'ua-pole-bar');
    if (deskPct > 0) { const dSeg = el('span', 'ua-pole-desk'); dSeg.style.width = `${deskPct}%`; poleBar.append(dSeg); }
    if (touchPct > 0) { const tSeg = el('span', 'ua-pole-touch'); tSeg.style.width = `${touchPct}%`; poleBar.append(tSeg); }
    poleWrap.append(poleHead, poleBar);
    bhCard.append(poleWrap);
  }

  const micro = el('div', 'ua-micro-grid');
  const mTile = (v, k) => { const d = el('div', 'ua-micro-tile'); d.append(el('strong', '', v), el('span', '', k)); return d; };
  micro.append(
    mTile(`${inter.avgTurnsPerConv || 0} 轮`, '均对话深度'),
    mTile(`${inter.avgToolsPerRun || 0} 次`, '均工具/轮'),
    mTile(fmtPct(inter.followupRate || 0), '中途追问率'),
    mTile(fmtPct(inter.stopRate || 0), '主动中止率'),
    mTile(`${inter.medianPromptChars || 0} 字`, '中位提问字数'),
    mTile(`${habits.locality?.remoteRuns || 0} 次`, '远程机器协同'),
  );
  bhCard.append(micro);

  if (surf.topFeatures?.length) {
    const featRow = el('div', 'ua-feat-row');
    featRow.append(el('span', 'ua-feat-lbl', '高频入口：'));
    for (const f of surf.topFeatures.slice(0, 4)) {
      featRow.append(el('span', 'ua-feat-pill', `${f.label} · ${f.count}`));
    }
    bhCard.append(featRow);
  }

  if (onOpenBehaviorSettings) {
    const link = el('button', 'link-btn ua-bh-link', '管理本机行为隐私与界面自动优化建议 →');
    link.type = 'button';
    link.addEventListener('click', onOpenBehaviorSettings);
    bhCard.append(link);
  }

  lowerPair.append(toolCard, bhCard);
  wrap.append(lowerPair);
  return wrap;
}
