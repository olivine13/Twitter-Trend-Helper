/**
 * X (Twitter) 数据抓取服务
 *
 * 策略：
 * - 若 X_USE_MOCK=true → 本地模拟数据
 * - 否则必须配置 X_BEARER_TOKEN，使用官方 API v2
 *
 * 抓取内容：
 * - KOL 自己发的推文（原创 + 引用转发）
 * - KOL 的转发（含被转发原文）
 * - KOL 的回复（含上下文）
 */

const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { getXConfig } = require('./config');
const { getMockTweetsForKol, getMockKolMeta } = require('./x-mock-data');

const LOG_PREFIX = '[x-scraper]';

function log(msg, data) {
  if (data !== undefined) {
    console.log(LOG_PREFIX, msg, typeof data === 'string' ? data : JSON.stringify(data));
  } else {
    console.log(LOG_PREFIX, msg);
  }
}

function debugLog(msg, data) {
  const cfg = getXConfig();
  if (!cfg.debug) return;
  log(msg, data);
}

let proxyAgentCache = {
  proxyUrl: '',
  agent: null
};

function getProxyAgent() {
  const cfg = getXConfig();
  const proxyUrl = String(cfg.proxyUrl || '').trim();
  if (!proxyUrl) return null;
  if (proxyAgentCache.proxyUrl === proxyUrl && proxyAgentCache.agent) {
    return proxyAgentCache.agent;
  }
  proxyAgentCache = {
    proxyUrl,
    agent: new HttpsProxyAgent(proxyUrl)
  };
  return proxyAgentCache.agent;
}

// ─── HTTP 工具 ────────────────────────────────────────────────────────────────

function fetchUrl(urlStr, options = {}) {
  const cfg = getXConfig();
  const timeoutMs = options.timeoutMs || cfg.fetchTimeoutMs;
  const headers = options.headers || {};
  const proxyAgent = getProxyAgent();

  return new Promise((resolve, reject) => {
    const urlObj = new URL(urlStr);
    const lib = urlObj.protocol === 'https:' ? https : http;

    const reqOptions = {
      hostname: urlObj.hostname,
      port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
      path: urlObj.pathname + urlObj.search,
      method: 'GET',
      agent: proxyAgent || undefined,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
        ...headers
      }
    };

    if (proxyAgent) {
      debugLog(`通过代理请求: ${cfg.proxyUrl} -> ${urlObj.host}`);
    }

    const req = lib.request(reqOptions, (res) => {
      // 处理重定向
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        const redirectUrl = res.headers.location.startsWith('http')
          ? res.headers.location
          : `${urlObj.protocol}//${urlObj.host}${res.headers.location}`;
        debugLog(`重定向 ${res.statusCode} → ${redirectUrl}`);
        fetchUrl(redirectUrl, options).then(resolve).catch(reject);
        return;
      }

      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        resolve({ statusCode: res.statusCode, body: data, headers: res.headers });
      });
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`请求超时 (${timeoutMs}ms): ${urlStr}`));
    });

    req.on('error', reject);
    req.end();
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getTodayDate() {
  return new Date().toISOString().slice(0, 10);
}

function getReleaseCachePath(username, date) {
  return path.join(
    __dirname,
    '..',
    '..',
    'data',
    'release',
    'cache',
    'x-api',
    date,
    `${username}.json`
  );
}

function loadReleaseCache(username, date) {
  try {
    const cachePath = getReleaseCachePath(username, date);
    if (!fs.existsSync(cachePath)) return null;
    return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  } catch {
    return null;
  }
}

function saveReleaseCache(username, date, payload) {
  const cachePath = getReleaseCachePath(username, date);
  const dir = path.dirname(cachePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(cachePath, JSON.stringify(payload, null, 2), 'utf8');
  return cachePath;
}

function filterRecentAndLimitBehaviors(tweets, daysBack = 5, maxPerBehavior = 5) {
  const now = Date.now();
  const windowMs = Math.max(1, daysBack) * 24 * 60 * 60 * 1000;
  const recent = (tweets || []).filter((t) => {
    const ts = new Date(t.publishedAt || '').getTime();
    return Number.isFinite(ts) && now - ts <= windowMs;
  });

  recent.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());

  const buckets = {
    tweet: [],
    like_signal: [],
    comment: []
  };

  for (const t of recent) {
    if ((t.type === 'tweet' || t.type === 'quote') && buckets.tweet.length < maxPerBehavior) {
      buckets.tweet.push(t);
    }
    // 点赞行为：通过高点赞公开信号近似
    if ((t.stats?.likes || 0) > 0 && buckets.like_signal.length < maxPerBehavior) {
      buckets.like_signal.push(t);
    }
    if ((t.type === 'reply' || (t.stats?.replies || 0) > 0) && buckets.comment.length < maxPerBehavior) {
      buckets.comment.push(t);
    }
  }

  const merged = [...buckets.tweet, ...buckets.like_signal, ...buckets.comment];
  const uniqById = new Map();
  for (const t of merged) {
    if (!uniqById.has(t.id)) uniqById.set(t.id, t);
  }

  return {
    tweets: Array.from(uniqById.values()),
    behaviorBuckets: buckets
  };
}

// ─── 官方 API v2 ──────────────────────────────────────────────────────────────

/**
 * 通过官方 API v2 获取用户推文（需要 Bearer Token）
 * @param {string} username
 * @param {number} maxTweets
 * @returns {Promise<Array>}
 */
async function fetchViaOfficialApi(username, maxTweets = 20) {
  const cfg = getXConfig();

  // 先获取用户 ID
  const userResp = await fetchUrl(
    `https://api.twitter.com/2/users/by/username/${username}?user.fields=public_metrics`,
    {
      headers: { Authorization: `Bearer ${cfg.bearerToken}` }
    }
  );

  if (userResp.statusCode !== 200) {
    throw new Error(`获取用户信息失败 HTTP ${userResp.statusCode}: ${userResp.body}`);
  }

  const userData = JSON.parse(userResp.body);
  const userId = userData?.data?.id;
  if (!userId) throw new Error(`未找到用户 ${username}`);

  // 获取推文
  const tweetsUrl =
    `https://api.twitter.com/2/users/${userId}/tweets` +
    `?max_results=${Math.min(maxTweets, 100)}` +
    `&tweet.fields=created_at,public_metrics,referenced_tweets,text` +
    `&expansions=referenced_tweets.id,referenced_tweets.id.author_id` +
    `&exclude=replies`;

  const tweetsResp = await fetchUrl(tweetsUrl, {
    headers: { Authorization: `Bearer ${cfg.bearerToken}` }
  });

  if (tweetsResp.statusCode !== 200) {
    throw new Error(`获取推文失败 HTTP ${tweetsResp.statusCode}: ${tweetsResp.body}`);
  }

  const tweetsData = JSON.parse(tweetsResp.body);
  const rawTweets = tweetsData?.data || [];

  return rawTweets.map((t) => {
    const refType = t.referenced_tweets?.[0]?.type;
    let type = 'tweet';
    if (refType === 'retweeted') type = 'retweet';
    else if (refType === 'replied_to') type = 'reply';
    else if (refType === 'quoted') type = 'quote';

    return {
      id: t.id,
      author: username,
      type,
      text: t.text || '',
      quotedText: '',
      url: `https://twitter.com/${username}/status/${t.id}`,
      publishedAt: t.created_at || new Date().toISOString(),
      stats: {
        replies: t.public_metrics?.reply_count || 0,
        retweets: t.public_metrics?.retweet_count || 0,
        likes: t.public_metrics?.like_count || 0,
        quotes: t.public_metrics?.quote_count || 0
      },
      rawTitle: ''
    };
  });
}

/**
 * 近期搜索推文（用于热门话题等；需 Bearer Token 与 Recent Search 权限）
 * @param {string} query - X API v2 查询串
 * @param {number} maxResults - 10–100
 */
async function fetchRecentSearchTweets(query, maxResults = 20) {
  const cfg = getXConfig();
  if (!cfg.bearerToken) {
    throw new Error('缺少 X_BEARER_TOKEN');
  }
  const q = encodeURIComponent(query);
  const n = Math.min(100, Math.max(10, maxResults));
  const url =
    `https://api.twitter.com/2/tweets/search/recent?query=${q}` +
    `&max_results=${n}` +
    '&tweet.fields=created_at,public_metrics,text';

  const resp = await fetchUrl(url, {
    headers: { Authorization: `Bearer ${cfg.bearerToken}` }
  });

  if (resp.statusCode !== 200) {
    throw new Error(`搜索推文失败 HTTP ${resp.statusCode}: ${resp.body.slice(0, 300)}`);
  }

  const body = JSON.parse(resp.body);
  const raw = body?.data || [];
  return raw.map((t) => ({
    id: t.id,
    text: t.text || '',
    publishedAt: t.created_at || new Date().toISOString(),
    stats: {
      replies: t.public_metrics?.reply_count || 0,
      retweets: t.public_metrics?.retweet_count || 0,
      likes: t.public_metrics?.like_count || 0,
      quotes: t.public_metrics?.quote_count || 0
    }
  }));
}

// ─── 主入口 ───────────────────────────────────────────────────────────────────

/**
 * 抓取单个 KOL 的推文
 * @param {object} kol - KOL 配置对象 { username, displayName, weight, ... }
 * @returns {Promise<KolData>}
 */
async function fetchKolTweets(kol) {
  const cfg = getXConfig();
  const { username, displayName, weight, tags, title } = kol;
  const defaultAvatar = `https://unavatar.io/twitter/${username}`;
  const profileUrl = kol.profileUrl || `https://twitter.com/${username}`;
  const avatarUrl = kol.avatarUrl || defaultAvatar;

  log(`开始抓取: @${username} (${displayName})`);

  let tweets = [];
  let source = 'official_api';
  let error = null;

  try {
    const today = getTodayDate();
    if (!cfg.useMock) {
      const cached = loadReleaseCache(username, today);
      if (cached && Array.isArray(cached.tweets)) {
        log(`命中生产缓存: @${username} (${cached.tweets.length} 条)`);
        return cached;
      }
    }

    if (cfg.useMock) {
      tweets = getMockTweetsForKol(username, cfg.maxTweetsPerKol);
      const limited = filterRecentAndLimitBehaviors(tweets, 5, 5);
      const mockMeta = getMockKolMeta(username);
      source = 'mock';
      return {
        username,
        displayName,
        title,
        weight,
        tags: tags || [],
        avatarUrl: mockMeta.avatarUrl || avatarUrl,
        profileUrl: mockMeta.profileUrl || profileUrl,
        bio: mockMeta.bio || kol.bio || '',
        source,
        fetchedAt: new Date().toISOString(),
        error: null,
        tweets: limited.tweets,
        behaviorBuckets: limited.behaviorBuckets
      };
    }

    if (!cfg.bearerToken) {
      throw new Error('未配置 X_BEARER_TOKEN：非 Mock 模式下仅支持官方 X API v2');
    }
    tweets = await fetchViaOfficialApi(username, cfg.maxTweetsPerKol);
    source = 'official_api';

    const limited = filterRecentAndLimitBehaviors(tweets, 5, 5);
    tweets = limited.tweets;
    const payload = {
      username,
      displayName,
      title,
      weight,
      tags: tags || [],
      avatarUrl,
      profileUrl,
      bio: kol.bio || '',
      source,
      fetchedAt: new Date().toISOString(),
      error: null,
      tweets,
      behaviorBuckets: limited.behaviorBuckets
    };
    saveReleaseCache(username, getTodayDate(), payload);
    return payload;
  } catch (err) {
    error = err.message;
    log(`✗ @${username} 抓取失败: ${err.message}`);
  }

  return {
    username,
    displayName,
    title,
    weight,
    tags: tags || [],
    avatarUrl,
    profileUrl,
    bio: kol.bio || '',
    source,
    fetchedAt: new Date().toISOString(),
    error,
    tweets,
    behaviorBuckets: {
      tweet: [],
      like_signal: [],
      comment: []
    }
  };
}

/**
 * 批量抓取所有 KOL 的推文
 * @param {Array} kols - KOL 配置列表
 * @returns {Promise<Array<KolData>>}
 */
async function fetchAllKols(kols) {
  const cfg = getXConfig();
  const enabledKols = kols.filter((k) => k.enabled !== false);
  const targetValidCount = Math.min(10, enabledKols.length);

  log(`开始批量抓取 ${enabledKols.length} 个 KOL，目标有效样本 ${targetValidCount} 个`);

  const results = [];
  let invalidCount = 0;

  for (let i = 0; i < enabledKols.length; i++) {
    if (results.length >= targetValidCount) break;
    const kol = enabledKols[i];

    if (i > 0) {
      // 请求间隔，避免被限流
      await sleep(cfg.requestDelayMs);
    }

    const result = await fetchKolTweets(kol);
    const tweetCount = Array.isArray(result.tweets) ? result.tweets.length : 0;
    const valid = !result.error && tweetCount > 0;
    if (valid) {
      results.push(result);
      log(`进度: ${i + 1}/${enabledKols.length} - @${kol.username}: 有效(${tweetCount} 条)`);
    } else {
      invalidCount += 1;
      log(`进度: ${i + 1}/${enabledKols.length} - @${kol.username}: 无效样本，已跳过`);
    }
  }

  const totalTweets = results.reduce((sum, r) => sum + r.tweets.length, 0);
  log(`批量抓取完成: 有效 ${results.length} 个 KOL, 无效 ${invalidCount} 个, 共 ${totalTweets} 条推文`);

  return results;
}

module.exports = {
  fetchKolTweets,
  fetchAllKols,
  fetchViaOfficialApi,
  fetchRecentSearchTweets
};
