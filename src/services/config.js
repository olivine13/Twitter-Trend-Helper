const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

const ROOT = path.join(__dirname, '..', '..');
const ENV_PATH = path.join(ROOT, '.env');

let envCache;

/**
 * 仅从项目根目录 .env 读取（不依赖系统环境变量）
 */
function loadEnvConfig() {
  if (envCache) return envCache;
  const result = dotenv.config({ path: ENV_PATH, override: true });
  envCache = result.parsed || {};
  return envCache;
}

function envStr(key, defaultValue) {
  const e = loadEnvConfig();
  const raw = e[key];
  if (raw === undefined || raw === null) {
    return defaultValue === undefined ? '' : defaultValue;
  }
  const s = String(raw).trim();
  if (s === '' && defaultValue !== undefined) return defaultValue;
  return s;
}

function envNum(key, defaultValue) {
  const s = envStr(key, '');
  if (s === '') return defaultValue;
  const n = Number(s);
  return Number.isFinite(n) ? n : defaultValue;
}

/** 未配置或空时按 defaultValue；'0'/'false'/'no' 为 false */
function envBool(key, defaultValue = true) {
  const s = envStr(key, '').toLowerCase();
  if (s === '') return defaultValue;
  return s !== '0' && s !== 'false' && s !== 'no';
}

function getServerConfig() {
  return {
    port: envNum('PORT', 3000)
  };
}

/** 大模型（OpenAI 兼容接口） */
function getLlmConfig() {
  return {
    apiKey: envStr('LLM_API_KEY'),
    baseURL: envStr('LLM_BASE_URL'),
    model: envStr('LLM_MODEL', 'gpt-4o-mini')
  };
}

/**
 * X (Twitter) 平台配置
 * 仅支持 X_BEARER_TOKEN（官方 API v2，付费）或 Mock 本地数据
 */
function getXConfig() {
  return {
    // mock 模式：完全使用本地模拟数据，不请求 X API
    useMock: envBool('X_USE_MOCK', false),
    // 官方 API（付费，必选；非 Mock 时用于抓取与热门话题搜索）
    bearerToken: envStr('X_BEARER_TOKEN', ''),
    // 可选代理地址（如 Clash Verge: http://127.0.0.1:7890）
    proxyUrl: envStr('X_PROXY_URL', ''),
    // 抓取超时（ms）
    fetchTimeoutMs: envNum('X_FETCH_TIMEOUT_MS', 15000),
    // 每个 KOL 最多抓取推文数
    maxTweetsPerKol: envNum('X_MAX_TWEETS_PER_KOL', 20),
    // 请求间隔（ms），避免被限流
    requestDelayMs: envNum('X_REQUEST_DELAY_MS', 2000),
    // 每个账号的最大重试次数（含首次）
    maxRetriesPerKol: envNum('X_MAX_RETRIES_PER_KOL', 1),
    // 是否启用调试日志
    debug: envBool('X_DEBUG', false)
  };
}

/**
 * 邮件发送配置（SMTP）
 */
function getEmailConfig() {
  return {
    // SMTP 服务器
    host: envStr('EMAIL_SMTP_HOST', ''),
    port: envNum('EMAIL_SMTP_PORT', 465),
    secure: envBool('EMAIL_SMTP_SECURE', true),
    // 认证
    user: envStr('EMAIL_USER', ''),
    pass: envStr('EMAIL_PASS', ''),
    // 发件人
    from: envStr('EMAIL_FROM', ''),
    // 默认收件人（逗号分隔）
    to: envStr('EMAIL_TO', ''),
    // 邮件主题前缀
    subjectPrefix: envStr('EMAIL_SUBJECT_PREFIX', '【AI投资日报】')
  };
}

/**
 * 日报调度配置
 */
function getScheduleConfig() {
  return {
    // 每日发送时间，格式 HH:MM（24小时制，北京时间）
    dailySendTime: envStr('SCHEDULE_DAILY_TIME', '08:00'),
    // 是否启用自动发送
    enabled: envBool('SCHEDULE_ENABLED', false),
    // 时区
    timezone: envStr('SCHEDULE_TIMEZONE', 'Asia/Shanghai')
  };
}

function clearEnvCache() {
  envCache = undefined;
}

module.exports = {
  loadEnvConfig,
  getServerConfig,
  getLlmConfig,
  getXConfig,
  getEmailConfig,
  getScheduleConfig,
  clearEnvCache,
  envStr,
  envNum,
  envBool
};
