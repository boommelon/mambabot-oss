// Zero-dependency bilingual (Chinese + English) topic & word-cloud extractor.
// Uses Node 22 native Intl.Segmenter('zh-CN'), strips code/URLs/paths/hashes/boilerplate,
// merges cohesive adjacent bigrams, and scores via sublinear TF + per-conversation cap * DF
// so no single long paste or mega-chat can hijack the word cloud.

const SEGMENTER = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
  : null;

const MAX_UTTERANCE_CHARS = 4000;
const PER_MSG_WEIGHT_CAP = 2.5;
const PER_CONV_WEIGHT_CAP = 3.5;

const STOPWORDS = new Set([
  // Chinese function words, pronouns & spoken fillers (audited on real chats)
  '我们', '你们', '他们', '她们', '它们', '自己', '大家', '别人', '这个', '那个', '这些', '那些',
  '这里', '那里', '这边', '那边', '这块', '一块', '一起', '一下', '一些', '一个', '一种', '一样',
  '一点', '一定', '一直', '一般', '已经', '以后', '以前', '以上', '以下', '以及', '以为', '因为',
  '因此', '所以', '但是', '不过', '虽然', '如果', '要是', '只要', '只有', '还是', '或者', '而且',
  '并且', '然后', '接着', '最后', '首先', '其次', '另外', '此外', '同时', '现在', '目前', '刚才',
  '刚刚', '今天', '昨天', '明天', '最近', '之前', '之后', '时候', '时间', '可以', '可能', '应该',
  '需要', '必须', '能够', '不能', '不要', '不用', '没有', '不是', '就是', '也是', '都是', '还是',
  '是不是', '有没有', '能不能', '要不要', '好不好', '行不行', '什么', '怎么', '怎样', '怎么样',
  '为什么', '为啥', '哪里', '哪儿', '哪个', '哪些', '多少', '几个', '这样', '那样', '这么', '那么',
  '这种', '那种', '之类', '之类的', '非常', '特别', '比较', '稍微', '基本', '基本上', '主要',
  '大概', '应该', '其实', '反正', '感觉', '觉得', '认为', '希望', '想要', '打算', '准备', '开始',
  '继续', '完成', '结束', '确认', '检查', '看看', '看一下', '看下', '帮我', '帮忙', '请你', '麻烦',
  '告诉', '说明', '解释', '理解', '知道', '记得', '注意', '考虑', '按照', '根据', '关于', '对于',
  '通过', '使用', '进行', '实现', '处理', '解决', '修改', '调整', '更新', '添加', '增加', '删除',
  '去掉', '保留', '支持', '直接', '自动', '手动', '重新', '再次', '分别', '所有', '全部', '部分',
  '其他', '其它', '每个', '每次', '每条', '里面', '外面', '上面', '下面', '前面', '后面', '中间',
  '旁边', '对应', '相关', '类似', '不同', '相同', '一样', '问题', '东西', '事情', '内容', '方式',
  '方法', '情况', '结果', '方面', '地方', '位置', '意思', '懂我意思', '懂我', '我的', '你的',
  '他的', '她的', '它的', '我们的', '你们的', '做的', '做个', '做一个', '来做', '你来', '我来',
  '出来', '进来', '起来', '下来', '上去', '下去', '回来', '回去', '过来', '过去', '也可以', '也要',
  '还要', '还有', '也有', '都有', '会有', '只有', '只要', '的话', '比如', '例如', '包括', '以及',
  '等等', '好了', '好的', '行吧', '嗯嗯', '哈哈', '呵呵', '谢谢', '感谢', '收到', '明白', '了解',
  '可以吗', '行吗', '对吧', '是吧', '没错', '确实', '的确', '真的', '实在', '完全', '彻底',
  '稍微', '尽量', '最好', '先别', '不用管', '别管', '先看', '给我', '发我', '发给', '给我看',
  '对话', '回复', '消息', '文字', '文件', '目录', '路径', '代码', '命令', '运行', '执行', '测试',
  '报错', '错误', '日志', '结果', '状态', '信息', '数据', '显示', '页面', '功能', '系统', '项目',
  '任务', '工具', '设置', '配置', '版本', '记录', '列表', '内容', '文档', '报告', '分析', '总结',
  '方案', '建议', '计划', '步骤', '流程', '逻辑', '规则', '标准', '要求', '目标', '效果', '体验',
  '今天', '今日', '每日', '晚上', '中午', '傍晚', '早上', '上午', '下午', '凌晨', '所有者', '用户',
  '当前', '默认', '本地', '本机', '最新', '原来', '原本', '新的', '旧的', '第一', '第二', '第三',
  '一次', '两次', '多次', '一下下', '一会儿', '一会', '这边', '那边', '这里面', '那里面',
  '不知道', '很多', '别的', '实际', '莫名其妙', '方便', '肯定', '确实', '好像', '应该', '大概',
  '操作', '进度', '看看', '情况', '样子', '估计', '难道', '到底', '本来', '原本', '其实', '反正',
  '尽量', '顺便', '干脆', '直接', '赶紧', '马上', '立刻', '稍微', '有点', '一点点', '完全', '彻底',
  '已经', '正在', '刚刚', '总是', '经常', '偶尔', '一直', '从来', '根本', '简直', '居然', '竟然',
  '显然', '明显', '正常', '异常', '奇怪', '麻烦', '简单', '复杂', '具体', '详细', '大致', '整体',
  '整个', '所有', '各种', '各类', '不同', '相同', '类似', '其他', '另外', '除了', '包括', '以及',
  // English stopwords & generic coding noise
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were', 'been', 'being',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'our', 'they', 'them', 'their', 'what',
  'which', 'who', 'whom', 'when', 'where', 'why', 'how', 'all', 'any', 'both', 'each', 'few',
  'more', 'most', 'other', 'some', 'such', 'only', 'own', 'same', 'than', 'too', 'very', 'can',
  'will', 'just', 'should', 'now', 'also', 'into', 'out', 'about', 'then', 'there', 'here',
  'use', 'used', 'using', 'make', 'made', 'get', 'got', 'set', 'run', 'see', 'look', 'check',
  'help', 'please', 'thanks', 'thank', 'ok', 'okay', 'yes', 'yeah', 'no', 'anyway', 'like',
  'want', 'need', 'know', 'think', 'good', 'bad', 'new', 'old', 'one', 'two', 'first', 'last',
  'file', 'files', 'code', 'line', 'lines', 'text', 'data', 'json', 'true', 'false', 'null',
  'undefined', 'const', 'let', 'var', 'function', 'return', 'import', 'export', 'default',
  'http', 'https', 'www', 'com', 'org', 'net', 'html', 'localhost', 'tmp', 'home', 'usr',
  'error', 'warn', 'info', 'debug', 'test', 'tests', 'log', 'logs', 'output', 'input', 'status',
]);

const HAS_CJK_RE = /[\u4e00-\u9fff]/;
const PURE_CJK_RE = /^[\u4e00-\u9fff]+$/;
const PURE_LATIN_RE = /^[a-z0-9][a-z0-9.+#_-]*$/i;
const PURE_NUM_RE = /^[\d._:+-]+$/;
const HEX_HASH_RE = /^[0-9a-f]{10,}$/i;

/** Strips fenced code blocks, URLs, file paths, UUIDs, hex hashes, IPs and timestamps. */
export function stripPromptNoise(raw) {
  let s = String(raw || '').slice(0, MAX_UTTERANCE_CHARS);
  if (!s.trim()) return '';
  // Skip pure slash commands like "/compact" or "/status"
  if (/^\/[a-z0-9_-]{1,32}\s*$/i.test(s.trim())) return '';
  s = s.replace(/```[\s\S]*?```/g, ' ');
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  s = s.replace(/\[([^\]]{1,60})\]\([^)]*\)/g, ' $1 ');
  s = s.replace(/`([a-zA-Z0-9_.+-]{2,28})`/g, ' $1 ');
  s = s.replace(/`[^`]*`/g, ' ');
  s = s.replace(/https?:\/\/\S+/gi, ' ');
  s = s.replace(/(?:~\/|\/(?:home|usr|var|etc|tmp|opt|mnt|Users|root|srv)\/|[A-Za-z]:\\)[^\s\u4e00-\u9fff"'`<>()[\]]+/g, ' ');
  s = s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ' ');
  s = s.replace(/\b20\d{2}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)?\b/g, ' ');
  s = s.replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, ' ');
  s = s.replace(/\b[0-9a-f]{12,}\b/gi, ' ');
  return s;
}

function classifyToken(rawTok) {
  const trimmed = rawTok.replace(/^[._+-]+|[._+-]+$/g, '');
  if (!trimmed || PURE_NUM_RE.test(trimmed) || HEX_HASH_RE.test(trimmed)) return null;
  const low = trimmed.toLowerCase();
  if (STOPWORDS.has(low)) return null;
  if (PURE_CJK_RE.test(trimmed)) {
    if (trimmed.length < 2 || trimmed.length > 8) return null;
    return { key: low, display: trimmed, kind: 'cjk' };
  }
  if (HAS_CJK_RE.test(trimmed)) {
    if (trimmed.length < 2 || trimmed.length > 12) return null;
    return { key: low, display: trimmed, kind: 'cjk' };
  }
  if (PURE_LATIN_RE.test(trimmed)) {
    if (trimmed.length < 2 || trimmed.length > 24) return null;
    if (/^\d+[a-z]?$/i.test(trimmed)) return null;
    return { key: low, display: trimmed, kind: 'tech' };
  }
  return null;
}

function segmentWords(clean) {
  if (SEGMENTER) {
    const out = [];
    for (const seg of SEGMENTER.segment(clean)) {
      if (!seg.isWordLike) {
        if (/[\n\r。！？!?；;，,、]/.test(seg.segment)) out.push(null);
        continue;
      }
      out.push(seg.segment);
    }
    return out;
  }
  return clean.split(/[^a-zA-Z0-9\u4e00-\u9fff.+#_-]+/).filter(Boolean);
}

/**
 * Extracts compact per-utterance term & bigram frequency bags so Tier-1 cache stays tiny
 * and multi-period aggregation never re-runs Intl.Segmenter.
 */
export function extractUtteranceTerms(rawText) {
  const clean = stripPromptNoise(rawText);
  if (!clean.trim()) return null;
  const pieces = segmentWords(clean);
  const terms = new Map(); // key -> { tf, display, kind }
  const bigrams = new Map(); // key -> { tf, display, kind, w1, w2 }
  let prev = null;

  for (const p of pieces) {
    if (p === null) { prev = null; continue; }
    const tok = classifyToken(p);
    if (!tok) { prev = null; continue; }
    const cur = terms.get(tok.key);
    if (cur) cur.tf += 1;
    else terms.set(tok.key, { tf: 1, display: tok.display, kind: tok.kind });

    if (prev && prev.key !== tok.key) {
      const bothCjk = prev.kind === 'cjk' && tok.kind === 'cjk';
      const combinedLen = prev.key.length + tok.key.length;
      if (bothCjk && combinedLen >= 4 && combinedLen <= 6) {
        const bKey = `${prev.key}${tok.key}`;
        if (!STOPWORDS.has(bKey)) {
          const bCur = bigrams.get(bKey);
          if (bCur) bCur.tf += 1;
          else bigrams.set(bKey, { tf: 1, display: `${prev.display}${tok.display}`, kind: 'cjk', w1: prev.key, w2: tok.key });
        }
      }
    }
    prev = tok;
  }
  if (!terms.size) return null;
  return {
    terms: [...terms.entries()].map(([k, v]) => [k, v.tf, v.display, v.kind]),
    bigrams: [...bigrams.entries()].map(([k, v]) => [k, v.tf, v.display, v.kind, v.w1, v.w2]),
  };
}

/**
 * Aggregates cached utterance term bags across conversations into a ranked,
 * anti-hijack word cloud with sample conversation references.
 */
export function buildWordCloud(convBags, { limit = 38 } = {}) {
  const termAcc = new Map();
  const bigramAcc = new Map();
  let totalUtterances = 0;

  const ensureTerm = (map, key, display, kind) => {
    let rec = map.get(key);
    if (!rec) {
      rec = {
        key, kind, score: 0, count: 0, convCount: 0,
        displayCounts: new Map(), convs: [],
      };
      map.set(key, rec);
    }
    rec.displayCounts.set(display, (rec.displayCounts.get(display) || 0) + 1);
    return rec;
  };

  for (const bag of convBags) {
    if (!bag?.utterances?.length) continue;
    totalUtterances += bag.utterances.length;
    const convTermW = new Map();
    const convTermCount = new Map();
    const convBigramW = new Map();
    const convBigramCount = new Map();

    for (const u of bag.utterances) {
      for (const [k, tf, display, kind] of u.terms) {
        const w = Math.min(PER_MSG_WEIGHT_CAP, 1 + 0.5 * Math.log2(Math.max(1, tf)));
        const prev = convTermW.get(k);
        if (prev) prev.w += w;
        else convTermW.set(k, { w, display, kind });
        convTermCount.set(k, (convTermCount.get(k) || 0) + tf);
      }
      for (const [k, tf, display, kind, w1, w2] of u.bigrams || []) {
        const w = Math.min(PER_MSG_WEIGHT_CAP, 1 + 0.5 * Math.log2(Math.max(1, tf)));
        const prev = convBigramW.get(k);
        if (prev) prev.w += w;
        else convBigramW.set(k, { w, display, kind, w1, w2 });
        convBigramCount.set(k, (convBigramCount.get(k) || 0) + tf);
      }
    }

    const convMeta = { id: bag.convId, title: bag.title || '无标题对话', updatedAt: bag.updatedAt || '', projectId: bag.projectId || null };
    for (const [k, info] of convTermW) {
      const rec = ensureTerm(termAcc, k, info.display, info.kind);
      rec.score += Math.min(PER_CONV_WEIGHT_CAP, info.w);
      rec.count += convTermCount.get(k) || 1;
      rec.convCount += 1;
      rec.convs.push(convMeta);
    }
    for (const [k, info] of convBigramW) {
      const rec = ensureTerm(bigramAcc, k, info.display, info.kind);
      rec.w1 = info.w1;
      rec.w2 = info.w2;
      rec.score += Math.min(PER_CONV_WEIGHT_CAP, info.w);
      rec.count += convBigramCount.get(k) || 1;
      rec.convCount += 1;
      rec.convs.push(convMeta);
    }
  }

  const minDf = convBags.length >= 6 ? 2 : 1;
  const promoted = new Map();
  for (const [k, b] of bigramAcc) {
    if (b.convCount < Math.max(2, minDf)) continue;
    const t1 = termAcc.get(b.w1);
    const t2 = termAcc.get(b.w2);
    if (!t1 || !t2) continue;
    const cohesion = b.count / Math.max(1, Math.min(t1.count, t2.count));
    if (cohesion >= 0.35) {
      promoted.set(k, b);
      t1.score = Math.max(0, t1.score - b.score * 0.7);
      t2.score = Math.max(0, t2.score - b.score * 0.7);
    }
  }

  const merged = [];
  const pushScored = (rec) => {
    if (rec.convCount < minDf || rec.score <= 0.1) return;
    const finalScore = rec.score * Math.log2(1 + rec.convCount);
    let bestDisp = rec.key;
    let bestN = -1;
    for (const [d, n] of rec.displayCounts) {
      if (n > bestN) { bestN = n; bestDisp = d; }
    }
    const sampleConvs = rec.convs
      .slice()
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      .slice(0, 4);
    merged.push({
      word: rec.key,
      display: bestDisp,
      kind: rec.kind,
      score: Number(finalScore.toFixed(2)),
      count: rec.count,
      convCount: rec.convCount,
      sampleConvs,
    });
  };
  for (const rec of termAcc.values()) pushScored(rec);
  for (const rec of promoted.values()) pushScored(rec);

  merged.sort((a, b) => b.score - a.score || b.convCount - a.convCount || b.count - a.count);
  const top = merged.slice(0, limit);
  const maxLog = Math.log1p(top[0]?.score || 1);
  const minLog = Math.log1p(top[top.length - 1]?.score || 0);
  const span = Math.max(1e-6, maxLog - minLog);
  const totalTopCount = top.reduce((s, x) => s + x.count, 0) || 1;

  const words = top.map((item, idx) => {
    const logNorm = top.length === 1 ? 1 : (Math.log1p(item.score) - minLog) / span;
    const rankNorm = top.length === 1 ? 1 : 1 - (idx / (top.length - 1));
    const blended = 0.65 * logNorm + 0.35 * rankNorm;
    const weight = Math.round(25 + blended * 75);
    const tier = idx < Math.max(2, Math.round(top.length * 0.14)) ? 1
      : idx < Math.max(5, Math.round(top.length * 0.36)) ? 2
        : idx < Math.max(10, Math.round(top.length * 0.65)) ? 3 : 4;
    return {
      ...item,
      weight,
      tier,
      sharePct: Number(((item.count / totalTopCount) * 100).toFixed(1)),
    };
  });

  return {
    totalUtterances,
    uniqueTerms: termAcc.size,
    words,
  };
}
