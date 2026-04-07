const fs = require('fs');
const path = require('path');
const { getXConfig } = require('./config');
const { fetchRecentSearchTweets } = require('./x-scraper');

const DEFAULT_TOPICS = [
  'AI Agent',
  '多模态模型',
  '推理成本下降',
  '开源模型生态',
  '企业级AI落地'
];

function normalizeMode(mode) {
  return mode === 'release' ? 'release' : 'debug';
}

function getCacheFile(mode, date) {
  const m = normalizeMode(mode);
  return path.join(__dirname, '..', '..', 'data', m, 'cache', 'hot-topics', `${date}.json`);
}

function loadTopicsCache(mode, date) {
  try {
    const file = getCacheFile(mode, date);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function saveTopicsCache(mode, date, topics, source) {
  const file = getCacheFile(mode, date);
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const payload = {
    date,
    mode: normalizeMode(mode),
    source,
    cachedAt: new Date().toISOString(),
    topics: Array.isArray(topics) ? topics : []
  };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
  return payload;
}

function extractKeywords(tweets) {
  const text = (tweets || []).map((t) => t.text || '').join('\n').toLowerCase();
  const dict = [
    'agent',
    'openai',
    'gpt',
    'xai',
    'grok',
    'anthropic',
    'claude',
    'gemini',
    'deepmind',
    'nvidia',
    'robotics',
    'multimodal',
    'inference',
    'reasoning',
    'llm',
    'finetuning',
    'alignment',
    'ai safety'
  ];
  const matched = [];
  for (const w of dict) {
    if (text.includes(w)) matched.push(w.toUpperCase());
  }
  return matched.slice(0, 8);
}

async function fetchRecentHotTopics(date, mode = 'debug') {
  const d = date || new Date().toISOString().slice(0, 10);
  const cached = loadTopicsCache(mode, d);
  if (cached && Array.isArray(cached.topics) && cached.topics.length > 0) {
    return cached;
  }

  const cfg = getXConfig();
  if (cfg.useMock) {
    return saveTopicsCache(mode, d, DEFAULT_TOPICS, 'mock');
  }

  if (!cfg.bearerToken) {
    return saveTopicsCache(mode, d, DEFAULT_TOPICS, 'no-bearer-fallback');
  }

  try {
    const query =
      '(AI OR LLM OR "artificial intelligence" OR OpenAI OR Anthropic OR Gemini OR Grok) -is:retweet lang:en';
    const searchTweets = await fetchRecentSearchTweets(query, 30);
    const topics = extractKeywords(searchTweets || []);
    return saveTopicsCache(mode, d, topics.length ? topics : DEFAULT_TOPICS, 'x-api-recent-search');
  } catch {
    return saveTopicsCache(mode, d, DEFAULT_TOPICS, 'fallback');
  }
}

module.exports = {
  fetchRecentHotTopics,
  loadTopicsCache
};
