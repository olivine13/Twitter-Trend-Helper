/**
 * AI 分析服务
 *
 * 核心职责：
 * 1. 对原始推文数据进行价值评分和排序
 * 2. 去重、聚类相关信息
 * 3. 调用 LLM 生成结构化日报
 *
 * 信息价值排序逻辑：
 * - KOL 权重（影响力）
 * - 互动数据（点赞/转发/评论）
 * - 内容类型（原创 > 引用 > 转发 > 回复）
 * - 时效性（越新越高）
 * - 主题相关性（AI/投资相关度）
 */

const OpenAI = require('openai');
const { getLlmConfig, getXConfig } = require('./config');

const LOG_PREFIX = '[ai-analyst]';

function log(msg, data) {
  if (data !== undefined) {
    console.log(LOG_PREFIX, msg, typeof data === 'string' ? data : JSON.stringify(data));
  } else {
    console.log(LOG_PREFIX, msg);
  }
}

function getOpenAIClient() {
  const { apiKey, baseURL } = getLlmConfig();
  if (!apiKey || !baseURL) {
    throw new Error('缺少 LLM 配置：LLM_API_KEY / LLM_BASE_URL');
  }
  return new OpenAI({ apiKey, baseURL });
}

// ─── 信息价值评分 ─────────────────────────────────────────────────────────────

/**
 * AI/投资相关关键词（用于快速预筛）
 */
const AI_KEYWORDS = [
  // 模型/技术
  'gpt', 'claude', 'gemini', 'llm', 'model', 'ai', 'agi', 'ml', 'neural',
  'transformer', 'diffusion', 'multimodal', 'reasoning', 'agent', 'inference',
  'training', 'fine-tuning', 'rlhf', 'benchmark', 'evals',
  // 公司/产品
  'openai', 'anthropic', 'google', 'deepmind', 'meta', 'microsoft', 'nvidia',
  'xai', 'grok', 'mistral', 'cohere', 'stability', 'midjourney', 'sora',
  'chatgpt', 'copilot', 'gemini', 'llama', 'falcon',
  // 投资/商业
  'funding', 'valuation', 'ipo', 'acquisition', 'revenue', 'growth',
  'startup', 'venture', 'billion', 'million', 'market', 'competition',
  // 政策/安全
  'regulation', 'safety', 'alignment', 'risk', 'policy', 'ban', 'law',
  'copyright', 'privacy', 'bias', 'hallucination',
  // 研究
  'paper', 'research', 'study', 'published', 'arxiv', 'breakthrough',
  'sota', 'state-of-the-art', 'outperforms'
];

/**
 * 计算推文的 AI/投资相关度分数 (0-1)
 */
function calcRelevanceScore(text) {
  if (!text) return 0;
  const lower = text.toLowerCase();
  let matches = 0;
  for (const kw of AI_KEYWORDS) {
    if (lower.includes(kw)) matches++;
  }
  // 归一化，最多匹配 10 个关键词得满分
  return Math.min(matches / 10, 1);
}

/**
 * 计算互动热度分数 (0-1)
 * 使用对数缩放，避免超高互动数据主导
 */
function calcEngagementScore(stats) {
  if (!stats) return 0;
  const { likes = 0, retweets = 0, replies = 0, quotes = 0 } = stats;
  // 权重：点赞1 + 转发2 + 引用2 + 回复1.5
  const raw = likes * 1 + retweets * 2 + quotes * 2 + replies * 1.5;
  if (raw === 0) return 0;
  // 对数缩放：10000 互动得 1.0 分
  return Math.min(Math.log10(raw + 1) / Math.log10(10001), 1);
}

/**
 * 内容类型权重
 */
const TYPE_WEIGHTS = {
  tweet: 1.0,    // 原创推文
  quote: 0.85,   // 引用转发（含评论）
  reply: 0.6,    // 回复
  retweet: 0.4   // 纯转发
};

/**
 * 计算时效性分数 (0-1)
 * 24小时内满分，超过72小时降为0
 */
function calcFreshnessScore(publishedAt) {
  try {
    const ageMs = Date.now() - new Date(publishedAt).getTime();
    const ageHours = ageMs / (1000 * 60 * 60);
    if (ageHours <= 24) return 1.0;
    if (ageHours >= 72) return 0.0;
    return 1 - (ageHours - 24) / 48;
  } catch {
    return 0.5;
  }
}

/**
 * 综合评分（0-100）
 * 权重分配：KOL权重30% + 互动热度25% + 相关性25% + 内容类型10% + 时效性10%
 */
function scoreTweet(tweet, kolWeight = 5) {
  const kolScore = (kolWeight / 10); // 归一化到 0-1
  const engagementScore = calcEngagementScore(tweet.stats);
  const relevanceScore = calcRelevanceScore(tweet.text + ' ' + (tweet.quotedText || ''));
  const typeWeight = TYPE_WEIGHTS[tweet.type] || 0.5;
  const freshnessScore = calcFreshnessScore(tweet.publishedAt);

  const total =
    kolScore * 0.30 +
    engagementScore * 0.25 +
    relevanceScore * 0.25 +
    typeWeight * 0.10 +
    freshnessScore * 0.10;

  return Math.round(total * 100);
}

/**
 * 对所有 KOL 的推文进行评分和排序
 * @param {Array<KolData>} kolDataList
 * @returns {Array<ScoredTweet>}
 */
function scoreAndRankTweets(kolDataList) {
  const scored = [];

  for (const kolData of kolDataList) {
    for (const tweet of kolData.tweets || []) {
      const score = scoreTweet(tweet, kolData.weight || 5);
      scored.push({
        ...tweet,
        kolDisplayName: kolData.displayName,
        kolTitle: kolData.title,
        kolAvatarUrl: kolData.avatarUrl || '',
        kolProfileUrl: kolData.profileUrl || '',
        kolWeight: kolData.weight,
        kolTags: kolData.tags,
        score
      });
    }
  }

  // 按分数降序排列
  scored.sort((a, b) => b.score - a.score);

  return scored;
}

function getActionTextByType(type) {
  if (type === 'retweet') return '转发并评论';
  if (type === 'reply') return '评论互动';
  if (type === 'quote') return '引用转发';
  return '独立发文';
}

function buildEngagementLine(stats) {
  const s = stats || {};
  return `👍${s.likes || 0} / 🔁${s.retweets || 0} / 💬${s.replies || 0}`;
}

/**
 * 统一核心观点字段：行为类型 + 互动一行（兼容旧版合并字段 signals）
 */
function enrichCoreViewItem(v) {
  if (!v || typeof v !== 'object') return v;
  let actionType = String(v.actionType || '').trim();
  let engagement = String(v.engagement || '').trim();
  const sig = String(v.signals || '').trim();
  if (!actionType || !engagement) {
    if (sig.includes(' · ')) {
      const idx = sig.indexOf(' · ');
      if (!actionType) actionType = sig.slice(0, idx).trim();
      if (!engagement) engagement = sig.slice(idx + 3).trim();
    } else if (sig) {
      if (/👍|🔁|💬/.test(sig)) {
        if (!engagement) engagement = sig;
        if (!actionType) actionType = '独立发文';
      } else {
        if (!actionType) actionType = sig;
      }
    }
  }
  if (!actionType) actionType = '独立发文';
  if (!engagement) engagement = '暂无';
  return {
    ...v,
    actionType,
    engagement,
    signals: `${actionType} · ${engagement}`
  };
}

function enrichCoreViewsArray(list) {
  if (!Array.isArray(list)) return [];
  return list.map((x) => enrichCoreViewItem(x));
}

function isValidHttpUrl(str) {
  if (!str || typeof str !== 'string') return false;
  const s = str.trim();
  return /^https?:\/\//i.test(s);
}

function getCoreViewAuthorKey(v) {
  const fromKol = String(v.kol || '').replace(/^@/, '').trim().toLowerCase();
  if (fromKol) return fromKol;
  return String(v.source?.account || '').replace(/^@/, '').trim().toLowerCase();
}

/**
 * 每位作者取 filtered 中第一条（分数最高）的推文链接
 */
function buildTweetUrlByAuthor(filtered) {
  const map = new Map();
  for (const t of filtered || []) {
    const key = String(t.author || '').toLowerCase();
    if (!key || map.has(key)) continue;
    const u = t.url && String(t.url).trim();
    if (isValidHttpUrl(u)) map.set(key, u);
  }
  return map;
}

/**
 * 同作者下优先按 quote 与正文匹配，否则用该作者在 filtered 中的首条
 */
function findBestTweetUrlForAuthor(filtered, authorKey, quote) {
  const key = String(authorKey || '').toLowerCase();
  const candidates = (filtered || []).filter((t) => String(t.author || '').toLowerCase() === key);
  if (candidates.length === 0) return '';
  const q = String(quote || '').trim().toLowerCase();
  if (q.length >= 12) {
    const hit = candidates.find((t) => {
      const tx = String(t.text || '').toLowerCase();
      return tx.includes(q.slice(0, 40)) || (tx.length >= 20 && q.includes(tx.slice(0, 30)));
    });
    if (hit && isValidHttpUrl(hit.url)) return String(hit.url).trim();
  }
  const first = candidates[0];
  return first && isValidHttpUrl(first.url) ? String(first.url).trim() : '';
}

/**
 * LLM 常漏写 sourceUrl：用当日已评分推文回填原帖链接；仍无时回退到主页
 */
function enrichCoreViewUrlsFromScraped(coreViews, filtered) {
  const urlByAuthor = buildTweetUrlByAuthor(filtered);
  return (coreViews || []).map((v) => {
    const existing = (v.source && v.source.url) || v.sourceUrl;
    if (isValidHttpUrl(existing)) return v;
    const ak = getCoreViewAuthorKey(v);
    let url = ak ? findBestTweetUrlForAuthor(filtered, ak, v.quote) : '';
    if (!url && ak) url = urlByAuthor.get(ak) || '';
    if (!url && ak) url = `https://twitter.com/${ak}`;
    if (!url) return v;
    return {
      ...v,
      sourceUrl: url,
      source: {
        ...(v.source || {}),
        platform: v.source?.platform || 'X',
        account: v.source?.account || v.kol || (ak ? `@${ak}` : ''),
        displayName: v.source?.displayName || '',
        url
      }
    };
  });
}

/** 近日动态展示用：动态类型（中文） */
function getActivityTypeLabel(type) {
  if (type === 'retweet') return '转发';
  if (type === 'reply') return '回复';
  if (type === 'quote') return '引用';
  if (type === 'tweet') return '原创推文';
  return '动态';
}

function formatPublishedAtDisplay(iso) {
  try {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return '';
    return d.toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });
  } catch {
    return '';
  }
}

const KOL_INSIGHT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * 简单去重：基于文本相似度（去除转推重复）
 */
function deduplicateTweets(tweets) {
  const seen = new Set();
  const result = [];

  for (const tweet of tweets) {
    // 取前100字符作为指纹
    const fingerprint = (tweet.text || '').slice(0, 100).toLowerCase().replace(/\s+/g, ' ').trim();
    if (fingerprint && seen.has(fingerprint)) continue;
    if (fingerprint) seen.add(fingerprint);
    result.push(tweet);
  }

  return result;
}

function pickTopUniqueKols(tweets, limit = 5) {
  const result = [];
  const seen = new Set();
  for (const t of tweets) {
    const key = String(t.author || '').toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(t);
    if (result.length >= limit) break;
  }
  return result;
}

function buildBehaviorSignalsFromBuckets(kolDataList) {
  const signals = [];
  for (const k of kolDataList || []) {
    const b = k.behaviorBuckets || {};
    if (Array.isArray(b.like_signal) && b.like_signal[0]) {
      const tw = b.like_signal[0];
      signals.push({
        kol: `@${k.username}`,
        action: '点赞高热内容',
        target: tw.text.slice(0, 50),
        implication: `点赞信号，当前帖互动 ${tw.stats?.likes || 0}`,
        url: tw.url || ''
      });
    }
    if (Array.isArray(b.comment) && b.comment[0]) {
      const tw = b.comment[0];
      signals.push({
        kol: `@${k.username}`,
        action: '评论/回复参与',
        target: tw.text.slice(0, 50),
        implication: `评论行为，当前帖回复 ${tw.stats?.replies || 0}`,
        url: tw.url || ''
      });
    }
    if (Array.isArray(b.tweet) && b.tweet[0]) {
      const tw = b.tweet[0];
      signals.push({
        kol: `@${k.username}`,
        action: getActionTextByType(tw.type),
        target: tw.text.slice(0, 50),
        implication: '主动发布信号',
        url: tw.url || ''
      });
    }
  }
  return signals.slice(0, 6);
}

function enrichBehaviorUrlsFromBuckets(report, kolDataList) {
  const fromBuckets = buildBehaviorSignalsFromBuckets(kolDataList);
  const list = report.behaviorSignals;
  if (!Array.isArray(list)) return;
  for (let i = 0; i < list.length; i++) {
    if ((list[i].url || '').trim()) continue;
    if (fromBuckets[i]?.url) list[i].url = fromBuckets[i].url;
  }
  for (const bs of list) {
    if ((bs.url || '').trim()) continue;
    const match = fromBuckets.find((x) => x.kol === bs.kol && x.action === bs.action);
    if (match?.url) bs.url = match.url;
  }
}

function buildRecentKolInsights(kolDataList) {
  const list = [];
  const now = Date.now();
  for (const k of kolDataList || []) {
    const tweets = Array.isArray(k.tweets) ? [...k.tweets] : [];
    const recent = tweets.filter((t) => {
      const ts = new Date(t.publishedAt || '').getTime();
      return Number.isFinite(ts) && now - ts >= 0 && now - ts <= KOL_INSIGHT_WINDOW_MS;
    });
    if (recent.length === 0) continue;
    recent.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
    const latest = recent[0];
    const rawType = latest.type || 'tweet';
    list.push({
      username: k.username,
      displayName: k.displayName || k.username,
      keyPoint: latest.text || '',
      sourceUrl: latest.url || '',
      profileUrl: k.profileUrl || `https://twitter.com/${k.username}`,
      publishedAt: latest.publishedAt || '',
      publishedAtDisplay: formatPublishedAtDisplay(latest.publishedAt),
      activityType: getActivityTypeLabel(rawType),
      activityTypeRaw: rawType
    });
  }
  return list;
}

// ─── LLM 日报生成 ─────────────────────────────────────────────────────────────

/**
 * 将推文数据格式化为 LLM 输入
 */
function formatTweetsForLlm(scoredTweets, topN = 40) {
  const top = scoredTweets.slice(0, topN);

  return top.map((t, i) => {
    const lines = [
      `[${i + 1}] @${t.author} (${t.kolDisplayName}, ${t.kolTitle}) | 评分:${t.score} | 类型:${t.type}`,
      `时间: ${t.publishedAt}`,
      `互动: 👍${t.stats?.likes || 0} 🔁${t.stats?.retweets || 0} 💬${t.stats?.replies || 0}`,
      `内容: ${t.text}`
    ];
    if (t.quotedText) {
      lines.push(`引用原文: ${t.quotedText}`);
    }
    return lines.join('\n');
  }).join('\n\n---\n\n');
}

/**
 * 构建日报生成的系统提示
 */
function buildReportSystemPrompt() {
  return `你是一位专业的AI行业投资研究分析师，擅长从海量信息中提炼投资价值。

你的任务是将X(Twitter)上AI领域顶级KOL的推文，整理成一份高质量的投资参考日报。

## 核心原则

**信息价值优先级（从高到低）：**
1. 🔴 重大事件/突破：新模型发布、重大融资、政策变化、技术突破
2. 🟠 趋势信号：多个KOL同时关注的话题、市场情绪转变
3. 🟡 深度观点：有独特见解的分析、对行业的预判
4. 🟢 一般动态：日常讨论、产品更新、学术进展

**呈现原则：**
- 信息压缩：每条信息用最少的字表达最多的价值
- 去噪：过滤无实质内容的互动、个人生活、无关话题
- 归因：明确标注信息来源（哪位KOL，什么背景）
- 投资视角：每个重要事件后附上投资含义分析

## 输出格式（参考 AI Alpha Daily 风格）

严格按以下 JSON 输出，不要有任何额外文字：

{
  "date": "YYYY-MM-DD",
  "summary": "一句话总览（50字以内）",
  "coreViews": [
    {
      "title": "核心观点标题",
      "tag": "模型发布|定价策略|政策监管|融资并购|技术判断",
      "kol": "@username",
      "quote": "代表性观点原文（可压缩）",
      "actionType": "独立发文|转发并评论|评论互动|引用转发（与推文类型一致）",
      "engagement": "互动一行，如 👍2400 / 🔁412 / 💬89",
      "sourceUrl": "原帖链接"
    }
  ],
  "behaviorSignals": [
    {
      "kol": "@username",
      "action": "点赞/转发/评论",
      "target": "针对谁或哪条内容",
      "implication": "行为信号解读",
      "url": "对应推文或原帖的 https 链接，无则空字符串"
    }
  ],
  "dataWatch": [
    {
      "name": "公司/项目名",
      "metrics": ["融资:$200M", "估值:$2B"],
      "source": "信息来源",
      "comment": "一句投资含义",
      "sourceUrl": "可点击的来源链接（新闻或X帖），无则空字符串"
    }
  ],
  "marketAndPricing": [
    {
      "event": "价格或商业化变化",
      "detail": "关键数据变化",
      "impact": "对产业链/投资端影响",
      "sourceUrl": "可点击的来源链接，无则空字符串"
    }
  ],
  "productLaunches": [
    {
      "product": "产品名",
      "releaseNote": "发布要点",
      "value": "实用价值判断",
      "sourceUrl": "可点击的来源链接，无则空字符串"
    }
  ],
  "policyGovernance": [
    {
      "region": "地区/监管主体",
      "policy": "政策内容",
      "risk": "潜在影响或风险",
      "sourceUrl": "可点击的来源链接，无则空字符串"
    }
  ],
  "marketSentiment": {
    "overall": "bullish|bearish|neutral|mixed",
    "reasoning": "情绪判断依据（50字以内）"
  },
  "watchlist": [
    { "item": "持续跟踪对象", "reason": "原因" }
  ]
}`;
}

/**
 * 调用 LLM 生成日报
 * @param {Array<ScoredTweet>} scoredTweets
 * @param {string} date - YYYY-MM-DD
 * @returns {Promise<ReportData>}
 */
async function generateReport(scoredTweets, date) {
  const cfg = getLlmConfig();
  const openai = getOpenAIClient();

  const tweetsText = formatTweetsForLlm(scoredTweets, 40);
  const kolCount = new Set(scoredTweets.map((t) => t.author)).size;

  log(`生成日报: ${scoredTweets.length} 条推文, ${kolCount} 个 KOL, 日期: ${date}`);

  const userPrompt = `以下是 ${date} 从 ${kolCount} 位AI领域顶级KOL收集的推文数据（已按价值评分排序，取前40条）：

${tweetsText}

请根据以上数据，生成今日AI行业投资日报。注意：
1. 只提取有实质价值的信息，过滤噪音
2. 合并相同事件的多个来源
3. 重点关注对AI投资有参考价值的内容
4. 如果某类信息今日没有，对应字段可以为空数组
5. 行为信号、数据观察、市场定价、产品发布、监管条目：尽量填写可核验的 sourceUrl/url（推文或权威网页 https 链接）；若无则填空字符串
6. coreViews 每条必须分别填写 actionType（发文行为）与 engagement（点赞/转发/评论一行），不要用合并字段代替
7. coreViews 每条 sourceUrl 尽量填写对应 X 推文 https 链接；若不确定可留空，系统会按 @kol 从原始推文列表自动补齐`;

  const completion = await openai.chat.completions.create({
    model: cfg.model,
    messages: [
      { role: 'system', content: buildReportSystemPrompt() },
      { role: 'user', content: userPrompt }
    ],
    temperature: 0.3,
    response_format: { type: 'json_object' },
    enable_thinking: false
  });

  const rawContent = completion.choices[0]?.message?.content || '{}';

  let reportData;
  try {
    reportData = JSON.parse(rawContent);
  } catch (err) {
    log('JSON 解析失败，尝试提取 JSON 块');
    const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      reportData = JSON.parse(jsonMatch[0]);
    } else {
      throw new Error(`LLM 返回内容无法解析为 JSON: ${rawContent.slice(0, 200)}`);
    }
  }

  // 补充元数据
  reportData.date = reportData.date || date;
  reportData.generatedAt = new Date().toISOString();
  reportData.stats = {
    totalTweets: scoredTweets.length,
    kolCount,
    model: cfg.model
  };

  log(`日报生成完成: ${reportData.highlights?.length || 0} 条要闻`);
  return reportData;
}

// ─── 主流程 ───────────────────────────────────────────────────────────────────

/**
 * 完整分析流程：原始数据 → 评分排序 → 去重 → LLM 生成日报
 * @param {Array<KolData>} kolDataList
 * @param {string} date
 * @returns {Promise<ReportData>}
 */
async function analyzeAndGenerateReport(kolDataList, date, options = {}) {
  const trendingTopics = Array.isArray(options.trendingTopics) ? options.trendingTopics : [];
  const kolInsights = buildRecentKolInsights(kolDataList);
  // 1. 评分排序
  log('步骤1: 评分排序...');
  const scored = scoreAndRankTweets(kolDataList);

  // 2. 去重
  log('步骤2: 去重...');
  const deduped = deduplicateTweets(scored);
  log(`去重: ${scored.length} → ${deduped.length} 条`);

  // 3. 过滤低分（分数低于10的基本是噪音）
  const filtered = deduped.filter((t) => t.score >= 10);
  log(`过滤低分: ${deduped.length} → ${filtered.length} 条`);

  if (filtered.length === 0) {
    return {
      date,
      summary: '今日抓取到的高价值 AI 信息不足，建议检查 X 抓取配置或稍后重试。',
      highlights: [],
      coreViews: [],
      kolInsights,
      trendingTopics,
      marketSentiment: {
        overall: 'mixed',
        reasoning: '暂无足够有效样本'
      },
      watchlist: [
        { item: '检查 X_BEARER_TOKEN、代理与网络', reason: '当前样本为0' },
        { item: '补充可用 KOL 或提高抓取条数', reason: '提升信息覆盖度' }
      ],
      generatedAt: new Date().toISOString(),
      stats: {
        totalTweets: 0,
        kolCount: new Set(kolDataList.map((k) => k.username)).size,
        model: 'fallback'
      }
    };
  }

  // 4. LLM 生成日报
  log('步骤3: LLM 生成日报...');
  if (getXConfig().useMock) {
    const top = pickTopUniqueKols(filtered, 5);
    return {
      date,
      summary: 'Mock 环境日报：已基于模拟推文完成价值排序与信息压缩。',
      coreViews: enrichCoreViewUrlsFromScraped(
        enrichCoreViewsArray(
          top.map((t) => ({
            title: `${t.kolDisplayName} 观点信号`,
            tag: '技术判断',
            kol: `@${t.author}`,
            kolAvatarUrl: t.kolAvatarUrl || t.authorAvatarUrl || '',
            kolProfileUrl: t.kolProfileUrl || t.authorProfileUrl || '',
            quote: t.text,
            actionType: getActionTextByType(t.type),
            engagement: buildEngagementLine(t.stats),
            source: {
              platform: 'X',
              account: `@${t.author}`,
              displayName: t.kolDisplayName,
              url: t.url
            }
          }))
        ),
        filtered
      ),
      behaviorSignals: buildBehaviorSignalsFromBuckets(kolDataList),
      kolInsights,
      trendingTopics,
      dataWatch: [
        {
          name: 'Cognition Labs',
          metrics: ['融资:$200M', '估值:$2B'],
          source: 'mock',
          comment: '高估值与高热度并存，需关注客户留存与商业兑现。',
          sourceUrl: 'https://twitter.com/search?q=Cognition%20Labs%20funding&src=typed_query&f=live'
        }
      ],
      marketAndPricing: [
        {
          event: '模型 API 定价调整',
          detail: '输入输出 token 价格显著下调',
          impact: '有利于应用层放量，压缩基础模型毛利空间。',
          sourceUrl: 'https://twitter.com/search?q=OpenAI%20API%20pricing&src=typed_query&f=live'
        }
      ],
      productLaunches: [
        {
          product: 'Google DeepMind Gemini 1.5 Pro 窗口扩展',
          releaseNote: '支持更长上下文和视频理解能力',
          value: '提升企业知识处理与复杂任务编排能力。',
          sourceUrl: 'https://twitter.com/GoogleDeepMind'
        }
      ],
      policyGovernance: [
        {
          region: '美国',
          policy: '拟要求 AI 公司披露训练数据来源',
          risk: '中小模型厂商合规成本可能上升。',
          sourceUrl: 'https://twitter.com/search?q=AI%20regulation%20training%20data&src=typed_query&f=live'
        }
      ],
      marketSentiment: { overall: 'mixed', reasoning: '来自 mock 数据自动汇总' },
      watchlist: [
        { item: '企业级 Agent 落地', reason: '多位 KOL 出现相关表达' },
        { item: '推理成本下降速度', reason: '影响商业化拐点' }
      ],
      generatedAt: new Date().toISOString(),
      stats: {
        totalTweets: filtered.length,
        kolCount: new Set(kolDataList.map((k) => k.username)).size,
        model: 'mock-template'
      }
    };
  }

  try {
    const report = await generateReport(filtered, date);
    if (!Array.isArray(report.coreViews)) report.coreViews = [];
    const llmUnique = pickTopUniqueKols(
      report.coreViews.map((v) => ({
        ...v,
        author: String(v.kol || v.source?.account || '').replace(/^@/, ''),
        score: 100
      })),
      5
    );
    if (llmUnique.length < 5) {
      const backup = pickTopUniqueKols(filtered, 5).map((t) => ({
        title: `${t.kolDisplayName} 观点`,
        tag: '市场动态',
        kol: `@${t.author}`,
        kolAvatarUrl: t.kolAvatarUrl || t.authorAvatarUrl || '',
        kolProfileUrl: t.kolProfileUrl || t.authorProfileUrl || '',
        quote: t.text,
        actionType: getActionTextByType(t.type),
        engagement: buildEngagementLine(t.stats),
        source: {
          platform: 'X',
          account: `@${t.author}`,
          displayName: t.kolDisplayName,
          url: t.url
        },
        author: t.author
      }));
      const merged = [...llmUnique, ...backup];
      report.coreViews = pickTopUniqueKols(merged, 5);
    } else {
      report.coreViews = llmUnique;
    }
    report.coreViews = enrichCoreViewsArray(report.coreViews);
    report.coreViews = enrichCoreViewUrlsFromScraped(report.coreViews, filtered);
    if (report.debateFocus !== undefined) delete report.debateFocus;
    enrichBehaviorUrlsFromBuckets(report, kolDataList);
    report.kolInsights = kolInsights;
    report.trendingTopics = trendingTopics;
    return report;
  } catch (err) {
    const top = pickTopUniqueKols(filtered, 5);
    return {
      date,
      summary: '已使用降级策略生成日报（LLM 调用失败）。',
      coreViews: enrichCoreViewUrlsFromScraped(
        enrichCoreViewsArray(
          top.map((t) => ({
            title: `${t.kolDisplayName} 观点`,
            tag: '市场动态',
            kol: `@${t.author}`,
            kolAvatarUrl: t.kolAvatarUrl || t.authorAvatarUrl || '',
            kolProfileUrl: t.kolProfileUrl || t.authorProfileUrl || '',
            quote: t.text,
            actionType: getActionTextByType(t.type),
            engagement: `score:${t.score} · ${buildEngagementLine(t.stats)}`,
            source: {
              platform: 'X',
              account: `@${t.author}`,
              displayName: t.kolDisplayName,
              url: t.url
            }
          }))
        ),
        filtered
      ),
      behaviorSignals: buildBehaviorSignalsFromBuckets(kolDataList),
      kolInsights,
      trendingTopics,
      dataWatch: [],
      marketAndPricing: [],
      productLaunches: [],
      policyGovernance: [],
      marketSentiment: { overall: 'mixed', reasoning: '基于 mock 数据自动汇总' },
      watchlist: [{ item: '跟踪头部 KOL 重复提及主题', reason: '验证趋势一致性' }],
      generatedAt: new Date().toISOString(),
      stats: {
        totalTweets: filtered.length,
        kolCount: new Set(kolDataList.map((k) => k.username)).size,
        model: 'fallback'
      }
    };
  }
}

module.exports = {
  analyzeAndGenerateReport,
  scoreAndRankTweets,
  deduplicateTweets,
  scoreTweet,
  generateReport
};
