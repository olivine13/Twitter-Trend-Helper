const fs = require('fs');
const path = require('path');
const express = require('express');
const morgan = require('morgan');
const OpenAI = require('openai');

const {
  getServerConfig,
  getLlmConfig,
  getXConfig,
  loadEnvConfig,
  clearEnvCache
} = require('./src/services/config');
const { fetchAllKols } = require('./src/services/x-scraper');
const { analyzeAndGenerateReport } = require('./src/services/ai-analyst');
const { fetchRecentHotTopics } = require('./src/services/hot-topics');
const { saveReport, loadReport, loadLatestReport, listReports } = require('./src/services/report-store');
const { saveReportMarkdown } = require('./src/services/report-markdown');
const { saveCollection, loadCollection } = require('./src/services/collection-store');
const { sendReportEmail, saveRenderedEmailFile, renderReportHtml } = require('./src/services/email');
const { scheduler } = require('./src/services/scheduler');

const app = express();
const { port } = getServerConfig();
const KOLS_PATH = path.join(__dirname, 'config', 'kols.json');

app.use(express.json({ limit: '1mb' }));
app.use(morgan('dev'));
app.use(express.static(path.join(__dirname, 'public')));

function loadKols() {
  const raw = fs.readFileSync(KOLS_PATH, 'utf8');
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed.kols) ? parsed.kols : [];
}

function getRuntimeMode() {
  return getXConfig().useMock ? 'debug' : 'release';
}

function isSkillTriggerMessage(message) {
  const text = String(message || '').toLowerCase();
  const keywords = [
    '投资日报',
    'ai日报',
    '日报',
    'x平台',
    'twitter',
    '推特',
    'kol',
    '抓取',
    'skill',
    '信息整理',
    '生成报表'
  ];
  return keywords.some((kw) => text.includes(kw.toLowerCase()));
}

function buildSkillReply(result) {
  const highlightCount = Array.isArray(result.report?.coreViews)
    ? result.report.coreViews.length
    : (Array.isArray(result.report?.highlights) ? result.report.highlights.length : 0);
  const failed = result.stats?.failedKols || [];
  const failedText = failed.length === 0 ? '无' : failed.map((x) => `@${x.username}`).join(', ');
  return [
    '已触发 AI 行业投资信息 Skill，并完成一次日报流程：',
    `- 日期：${result.date}`,
    `- KOL 数：${result.stats?.kolCount || 0}`,
    `- 抓取条数：${result.stats?.fetchedTweets || 0}`,
    `- 要闻数：${highlightCount}`,
    `- JSON 落盘：${result.file}`,
    `- Markdown 报表：${result.mdFile}`,
    `- 失败账号：${failedText}`
  ].join('\n');
}

function getSkillManifest() {
  return {
    name: 'x_ai_invest_daily_skill',
    displayName: 'X AI 投资日报 Skill',
    version: '1.0.0',
    description: '抓取X平台KOL动态，生成结构化AI投资日报，并支持邮件发送。',
    entrypoint: '/api/skill/invoke',
    actions: [
      {
        name: 'run_daily',
        description: '执行完整链路：抓取+分析+生成（可选发邮件）',
        inputSchema: {
          type: 'object',
          properties: {
            date: { type: 'string', description: 'YYYY-MM-DD，默认今天' },
            mode: { type: 'string', enum: ['debug', 'release'], description: '运行环境，默认自动推断' },
            sendEmail: { type: 'boolean', description: '是否发送邮件，默认 false' },
            to: { type: 'string', description: '收件人，逗号分隔' }
          }
        }
      },
      {
        name: 'fetch_data',
        description: '只抓取并缓存KOL数据，不生成日报',
        inputSchema: {
          type: 'object',
          properties: {
            date: { type: 'string', description: 'YYYY-MM-DD，默认今天' },
            mode: { type: 'string', enum: ['debug', 'release'], description: '运行环境，默认自动推断' }
          }
        }
      },
      {
        name: 'build_report',
        description: '基于当日已采集数据生成日报',
        inputSchema: {
          type: 'object',
          properties: {
            date: { type: 'string', description: 'YYYY-MM-DD，默认今天' },
            mode: { type: 'string', enum: ['debug', 'release'], description: '运行环境，默认自动推断' }
          }
        }
      },
      {
        name: 'send_email',
        description: '发送指定日期（或最新）的日报到邮箱',
        inputSchema: {
          type: 'object',
          properties: {
            date: { type: 'string', description: 'YYYY-MM-DD，不传则发最新' },
            mode: { type: 'string', enum: ['debug', 'release'], description: '运行环境，默认自动推断' },
            to: { type: 'string', description: '收件人，逗号分隔；不传使用 .env EMAIL_TO' }
          }
        }
      },
      {
        name: 'send_email_with_report',
        description: '发送 Agent 传入的日报对象到邮箱（不依赖本地 LLM 生成）',
        inputSchema: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['debug', 'release'], description: '运行环境，默认自动推断' },
            to: { type: 'string', description: '收件人，逗号分隔；不传使用 .env EMAIL_TO' },
            report: { type: 'object', description: '由外部 Agent 生成的日报 JSON（建议包含 date/summary/coreViews 等）' },
            persist: { type: 'boolean', description: '是否落盘存档，默认 true' }
          },
          required: ['report']
        }
      },
      {
        name: 'get_latest_report',
        description: '读取最新日报',
        inputSchema: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['debug', 'release'], description: '运行环境，默认自动推断' }
          }
        }
      },
      {
        name: 'get_config_schema',
        description: '读取可配置项清单（用于 Agent 动态渲染配置表单）',
        inputSchema: {
          type: 'object',
          properties: {}
        }
      },
      {
        name: 'get_config',
        description: '读取当前配置值（敏感信息默认脱敏）',
        inputSchema: {
          type: 'object',
          properties: {
            revealSensitive: { type: 'boolean', description: '是否返回敏感配置明文，默认 false' }
          }
        }
      },
      {
        name: 'set_config',
        description: '写入配置项到 .env 并立即生效（仅白名单键）',
        inputSchema: {
          type: 'object',
          properties: {
            updates: {
              type: 'object',
              description: '键值对更新，如 {"X_USE_MOCK":"false","LLM_MODEL":"gpt-4o-mini"}'
            }
          },
          required: ['updates']
        }
      }
    ]
  };
}

const CONFIG_ITEMS = [
  { key: 'LLM_API_KEY', group: 'llm', type: 'string', required: false, sensitive: true, description: 'LLM API Key（仅本地生成日报时需要）' },
  { key: 'LLM_BASE_URL', group: 'llm', type: 'string', required: false, sensitive: false, description: 'LLM Base URL（仅本地生成日报时需要）' },
  { key: 'LLM_MODEL', group: 'llm', type: 'string', required: false, sensitive: false, description: 'LLM 模型名（仅本地生成日报时需要）' },
  { key: 'X_BEARER_TOKEN', group: 'x', type: 'string', required: true, sensitive: true, description: 'X API Bearer Token' },
  { key: 'X_USE_MOCK', group: 'x', type: 'boolean', required: true, sensitive: false, description: '是否使用 Mock' },
  { key: 'X_PROXY_URL', group: 'x', type: 'string', required: false, sensitive: false, description: '代理地址' },
  { key: 'X_FETCH_TIMEOUT_MS', group: 'x', type: 'number', required: false, sensitive: false, description: 'X 请求超时(ms)' },
  { key: 'X_MAX_TWEETS_PER_KOL', group: 'x', type: 'number', required: false, sensitive: false, description: '每个 KOL 抓取条数' },
  { key: 'X_REQUEST_DELAY_MS', group: 'x', type: 'number', required: false, sensitive: false, description: '抓取请求间隔(ms)' },
  { key: 'X_MAX_RETRIES_PER_KOL', group: 'x', type: 'number', required: false, sensitive: false, description: '抓取失败重试次数' },
  { key: 'X_DEBUG', group: 'x', type: 'boolean', required: false, sensitive: false, description: 'X 抓取调试日志' },
  { key: 'EMAIL_SMTP_HOST', group: 'email', type: 'string', required: false, sensitive: false, description: 'SMTP 地址' },
  { key: 'EMAIL_SMTP_PORT', group: 'email', type: 'number', required: false, sensitive: false, description: 'SMTP 端口' },
  { key: 'EMAIL_SMTP_SECURE', group: 'email', type: 'boolean', required: false, sensitive: false, description: 'SMTP 是否 SSL' },
  { key: 'EMAIL_USER', group: 'email', type: 'string', required: false, sensitive: false, description: 'SMTP 用户' },
  { key: 'EMAIL_PASS', group: 'email', type: 'string', required: false, sensitive: true, description: 'SMTP 密码/授权码' },
  { key: 'EMAIL_FROM', group: 'email', type: 'string', required: false, sensitive: false, description: '发件人' },
  { key: 'EMAIL_TO', group: 'email', type: 'string', required: false, sensitive: false, description: '默认收件人' },
  { key: 'EMAIL_SUBJECT_PREFIX', group: 'email', type: 'string', required: false, sensitive: false, description: '邮件主题前缀' },
  { key: 'SCHEDULE_ENABLED', group: 'schedule', type: 'boolean', required: false, sensitive: false, description: '是否启用定时任务' },
  { key: 'SCHEDULE_DAILY_TIME', group: 'schedule', type: 'string', required: false, sensitive: false, description: '定时发送时间(HH:MM)' },
  { key: 'SCHEDULE_TIMEZONE', group: 'schedule', type: 'string', required: false, sensitive: false, description: '定时时区' }
];

const CONFIG_KEY_SET = new Set(CONFIG_ITEMS.map((x) => x.key));
const SENSITIVE_KEY_SET = new Set(CONFIG_ITEMS.filter((x) => x.sensitive).map((x) => x.key));
const ENV_FILE_PATH = path.join(__dirname, '.env');

function maskValue(key, val) {
  if (!SENSITIVE_KEY_SET.has(key)) return val;
  const s = String(val || '');
  if (!s) return '';
  if (s.length <= 8) return '******';
  return `${s.slice(0, 3)}***${s.slice(-3)}`;
}

function getConfigSchema() {
  clearEnvCache();
  const env = loadEnvConfig();
  return {
    groups: ['llm', 'x', 'email', 'schedule'],
    items: CONFIG_ITEMS.map((item) => {
      const raw = env[item.key];
      const current = raw === undefined ? '' : String(raw);
      return {
        ...item,
        defaultValue: item.sensitive ? maskValue(item.key, current) : current
      };
    }),
    minimumRequired: ['X_BEARER_TOKEN', 'X_USE_MOCK'],
    actionRequirements: {
      fetch_data: ['X_BEARER_TOKEN', 'X_USE_MOCK'],
      send_email: ['EMAIL_SMTP_HOST', 'EMAIL_USER', 'EMAIL_PASS'],
      send_email_with_report: ['EMAIL_SMTP_HOST', 'EMAIL_USER', 'EMAIL_PASS'],
      build_report: ['LLM_API_KEY', 'LLM_BASE_URL', 'LLM_MODEL'],
      run_daily: ['X_BEARER_TOKEN', 'X_USE_MOCK', 'LLM_API_KEY', 'LLM_BASE_URL', 'LLM_MODEL']
    }
  };
}

function getConfigValues(options = {}) {
  const revealSensitive = !!options.revealSensitive;
  clearEnvCache();
  const env = loadEnvConfig();
  const result = {};
  for (const item of CONFIG_ITEMS) {
    const raw = env[item.key];
    const val = raw === undefined ? '' : String(raw);
    result[item.key] = revealSensitive ? val : maskValue(item.key, val);
  }
  return result;
}

function coerceConfigValue(type, value) {
  if (value === null || value === undefined) return '';
  if (type === 'boolean') {
    const s = String(value).toLowerCase().trim();
    if (s === '1' || s === 'true' || s === 'yes') return 'true';
    if (s === '0' || s === 'false' || s === 'no') return 'false';
    throw new Error(`布尔值非法: ${value}`);
  }
  if (type === 'number') {
    const n = Number(value);
    if (!Number.isFinite(n)) throw new Error(`数字值非法: ${value}`);
    return String(n);
  }
  return String(value);
}

function writeEnvUpdates(updates) {
  const exists = fs.existsSync(ENV_FILE_PATH);
  const origin = exists ? fs.readFileSync(ENV_FILE_PATH, 'utf8') : '';
  const lines = origin ? origin.split(/\r?\n/) : [];
  const keyToLine = new Map();
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^([A-Z0-9_]+)=/);
    if (m && !keyToLine.has(m[1])) keyToLine.set(m[1], i);
  }

  const changedKeys = [];
  for (const [key, value] of Object.entries(updates)) {
    if (!CONFIG_KEY_SET.has(key)) {
      throw new Error(`不允许修改配置项: ${key}`);
    }
    const item = CONFIG_ITEMS.find((x) => x.key === key);
    const normalized = coerceConfigValue(item.type, value);
    const line = `${key}=${normalized}`;
    if (keyToLine.has(key)) {
      lines[keyToLine.get(key)] = line;
    } else {
      if (lines.length > 0 && lines[lines.length - 1].trim() !== '') lines.push('');
      lines.push(line);
      keyToLine.set(key, lines.length - 1);
    }
    changedKeys.push(key);
  }

  fs.writeFileSync(ENV_FILE_PATH, lines.join('\n'), 'utf8');
  clearEnvCache();
  return {
    changedKeys,
    envFile: ENV_FILE_PATH,
    appliedAt: new Date().toISOString()
  };
}

function normalizeMode(inputMode) {
  if (inputMode === 'debug' || inputMode === 'release') return inputMode;
  return getRuntimeMode();
}

function normalizeDate(inputDate) {
  const raw = String(inputDate || '').trim();
  return raw || new Date().toISOString().slice(0, 10);
}

function normalizeSkillAction(action) {
  const a = String(action || '').trim().toLowerCase();
  if (a === 'run' || a === 'run-daily') return 'run_daily';
  if (a === 'fetch' || a === 'collect') return 'fetch_data';
  if (a === 'build' || a === 'generate_report') return 'build_report';
  if (a === 'send' || a === 'email') return 'send_email';
  if (a === 'send_with_report' || a === 'email_with_report') return 'send_email_with_report';
  if (a === 'latest' || a === 'get_latest') return 'get_latest_report';
  if (a === 'config_schema' || a === 'schema') return 'get_config_schema';
  if (a === 'get_settings' || a === 'settings') return 'get_config';
  if (a === 'set_settings' || a === 'configure' || a === 'update_config') return 'set_config';
  return a;
}

async function chatNormally(userMessage, history, modelName) {
  const cfg = getLlmConfig();
  if (!cfg.apiKey || !cfg.baseURL) {
    return '当前未配置可用大模型参数，无法执行普通聊天。你也可以直接说“生成投资日报”触发 skill。';
  }
  const openai = new OpenAI({ apiKey: cfg.apiKey, baseURL: cfg.baseURL });
  const messages = [
    {
      role: 'system',
      content:
        '你是一个中文助手。默认进行普通对话。只有后端判定触发 skill 时，才会执行 AI 投资日报流程。回答简洁、可执行。'
    },
    ...history,
    { role: 'user', content: userMessage }
  ];
  const completion = await openai.chat.completions.create({
    model: modelName || cfg.model,
    messages,
    temperature: 0.4,
    enable_thinking: false
  });
  return completion.choices[0]?.message?.content || '';
}

async function runDailyWorkflow(options = {}) {
  const mode = options.mode || getRuntimeMode();
  const date = options.date || new Date().toISOString().slice(0, 10);
  const sendEmail = !!options.sendEmail;
  const to = options.to;
  const kols = loadKols();

  const kolData = await fetchAllKols(kols);
  const hotTopicsData = await fetchRecentHotTopics(date, mode);
  saveCollection(date, kolData, mode);
  const report = await analyzeAndGenerateReport(kolData, date, {
    trendingTopics: hotTopicsData.topics || []
  });
  const file = saveReport(report, mode);
  const mdFile = saveReportMarkdown(report, date, mode);
  const emailRenderFile = saveRenderedEmailFile(report, mode);
  const renderedHtml = renderReportHtml(report);

  let emailResult = null;
  if (sendEmail) {
    emailResult = await sendReportEmail(report, to, { mode });
  }

  return {
    mode,
    date,
    report,
    file,
    mdFile,
    emailRenderFile,
    renderedHtml,
    emailResult,
    stats: {
      kolCount: kolData.length,
      fetchedTweets: kolData.reduce((sum, k) => sum + (k.tweets || []).length, 0),
      trendingTopics: hotTopicsData.topics || [],
      failedKols: kolData.filter((k) => !!k.error).map((k) => ({ username: k.username, error: k.error }))
    }
  };
}

app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'ai-invest-daily-agent', mockMode: getXConfig().useMock });
});

app.get('/api/skill/manifest', (req, res) => {
  res.json({ ok: true, skill: getSkillManifest() });
});

app.post('/api/skill/invoke', async (req, res) => {
  const startedAt = new Date().toISOString();
  try {
    const action = normalizeSkillAction(req.body?.action);
    if (!action) {
      return res.status(400).json({
        ok: false,
        error: { code: 'INVALID_ACTION', message: '缺少 action，无法执行 skill。' }
      });
    }

    const input = req.body?.input || {};
    const mode = normalizeMode(input.mode);
    const date = normalizeDate(input.date);

    let output;
    if (action === 'run_daily') {
      output = await runDailyWorkflow({
        date,
        mode,
        sendEmail: !!input.sendEmail,
        to: input.to
      });
    } else if (action === 'fetch_data') {
      const kols = loadKols();
      const kolData = await fetchAllKols(kols);
      const hotTopicsData = await fetchRecentHotTopics(date, mode);
      const file = saveCollection(date, kolData, mode);
      output = {
        mode,
        date,
        file,
        stats: {
          kolCount: kolData.length,
          fetchedTweets: kolData.reduce((sum, k) => sum + (k.tweets || []).length, 0),
          trendingTopics: hotTopicsData.topics || [],
          failedKols: kolData.filter((k) => !!k.error).map((k) => ({ username: k.username, error: k.error }))
        }
      };
    } else if (action === 'build_report') {
      const collection = loadCollection(date, mode);
      if (!collection || !Array.isArray(collection.kolData) || collection.kolData.length === 0) {
        return res.status(400).json({
          ok: false,
          error: { code: 'COLLECTION_NOT_FOUND', message: `未找到 ${date} 的采集数据，请先调用 fetch_data。` }
        });
      }
      const hotTopicsData = await fetchRecentHotTopics(date, mode);
      const report = await analyzeAndGenerateReport(collection.kolData, date, {
        trendingTopics: hotTopicsData.topics || []
      });
      const file = saveReport(report, mode);
      const mdFile = saveReportMarkdown(report, date, mode);
      const emailRenderFile = saveRenderedEmailFile(report, mode);
      output = {
        mode,
        date,
        sourceCollectionAt: collection.collectedAt,
        file,
        mdFile,
        emailRenderFile,
        renderedHtml: renderReportHtml(report),
        report
      };
    } else if (action === 'send_email') {
      const report = input.date ? loadReport(date, mode) : loadLatestReport(mode);
      if (!report) {
        return res.status(400).json({
          ok: false,
          error: { code: 'REPORT_NOT_FOUND', message: input.date ? `未找到 ${date} 的日报。` : '暂无日报可发送。' }
        });
      }
      const emailResult = await sendReportEmail(report, String(input.to || '').trim() || undefined, { mode });
      output = { mode, date: report.date, emailResult };
    } else if (action === 'send_email_with_report') {
      const incoming = input.report;
      if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
        return res.status(400).json({
          ok: false,
          error: { code: 'INVALID_INPUT', message: 'send_email_with_report 需要 input.report (object)。' }
        });
      }
      const report = { ...incoming };
      report.date = report.date || date;
      report.generatedAt = report.generatedAt || new Date().toISOString();
      report.stats = report.stats || {
        totalTweets: Number(input?.stats?.totalTweets || 0),
        kolCount: Number(input?.stats?.kolCount || 0),
        model: 'external-agent'
      };

      const persist = input.persist !== false;
      let file = null;
      let mdFile = null;
      let emailRenderFile = null;
      if (persist) {
        file = saveReport(report, mode);
        mdFile = saveReportMarkdown(report, report.date, mode);
        emailRenderFile = saveRenderedEmailFile(report, mode);
      }

      const emailResult = await sendReportEmail(report, String(input.to || '').trim() || undefined, { mode });
      output = { mode, date: report.date, file, mdFile, emailRenderFile, emailResult };
    } else if (action === 'get_latest_report') {
      const report = loadLatestReport(mode);
      if (!report) {
        return res.status(404).json({
          ok: false,
          error: { code: 'REPORT_NOT_FOUND', message: '暂无日报。' }
        });
      }
      output = { mode, report, renderedHtml: renderReportHtml(report) };
    } else if (action === 'get_config_schema') {
      output = getConfigSchema();
    } else if (action === 'get_config') {
      output = {
        revealSensitive: !!input.revealSensitive,
        values: getConfigValues({ revealSensitive: !!input.revealSensitive })
      };
    } else if (action === 'set_config') {
      const updates = input.updates;
      if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
        return res.status(400).json({
          ok: false,
          error: { code: 'INVALID_INPUT', message: 'set_config 需要 input.updates (object)。' }
        });
      }
      const writeResult = writeEnvUpdates(updates);
      output = {
        ...writeResult,
        values: getConfigValues({ revealSensitive: false }),
        note: '配置已写入 .env 并刷新缓存。若第三方连接池/长连接依赖旧配置，建议重启服务。'
      };
    } else {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'UNSUPPORTED_ACTION',
          message: `不支持的 action: ${action}`,
          supported: getSkillManifest().actions.map((x) => x.name)
        }
      });
    }

    return res.json({
      ok: true,
      skill: { name: getSkillManifest().name, version: getSkillManifest().version },
      action,
      input: { ...input, mode, date },
      output,
      meta: { startedAt, finishedAt: new Date().toISOString() }
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: { code: 'SKILL_EXECUTION_ERROR', message: err.message || String(err) },
      meta: { startedAt, finishedAt: new Date().toISOString() }
    });
  }
});

app.post('/api/chat', async (req, res) => {
  try {
    const message = String(req.body?.message || '').trim();
    const modelName = String(req.body?.model || '').trim();
    const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
    const history = rawHistory
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .slice(-8);

    if (!message) return res.status(400).json({ error: 'message 不能为空' });

    if (isSkillTriggerMessage(message)) {
      const result = await runDailyWorkflow({ sendEmail: false, mode: getRuntimeMode() });
      return res.json({
        mode: 'skill',
        reply: buildSkillReply(result),
        report: result.report,
        mdFile: result.mdFile,
        renderedHtml: result.renderedHtml
      });
    }

    const reply = await chatNormally(message, history, modelName);
    return res.json({ mode: 'chat', reply, model: modelName || getLlmConfig().model });
  } catch (err) {
    return res.status(500).json({ error: err.message || String(err) });
  }
});

app.get('/api/kols', (req, res) => {
  const kols = loadKols().filter((k) => k.enabled !== false);
  res.json({ count: kols.length, kols });
});

app.post('/api/run-daily', async (req, res) => {
  try {
    const mode = getRuntimeMode();
    const date = String(req.body?.date || '').trim() || undefined;
    const sendEmail = !!req.body?.sendEmail;
    const to = req.body?.to;
    const result = await runDailyWorkflow({ date, sendEmail, to, mode });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.post('/api/debug/fetch', async (req, res) => {
  try {
    const mode = 'debug';
    const date = String(req.body?.date || '').trim() || new Date().toISOString().slice(0, 10);
    const kols = loadKols();
    const kolData = await fetchAllKols(kols);
    const hotTopicsData = await fetchRecentHotTopics(date, mode);
    const file = saveCollection(date, kolData, mode);
    return res.json({
      ok: true,
      date,
      mode,
      file,
      mockMode: getXConfig().useMock,
      stats: {
        kolCount: kolData.length,
        fetchedTweets: kolData.reduce((sum, k) => sum + (k.tweets || []).length, 0),
        trendingTopics: hotTopicsData.topics || [],
        failedKols: kolData.filter((k) => !!k.error).map((k) => ({ username: k.username, error: k.error }))
      }
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.post('/api/debug/build-report', async (req, res) => {
  try {
    const mode = 'debug';
    const date = String(req.body?.date || '').trim() || new Date().toISOString().slice(0, 10);
    const collection = loadCollection(date, mode);
    if (!collection || !Array.isArray(collection.kolData) || collection.kolData.length === 0) {
      return res.status(400).json({
        ok: false,
        error: `未找到 ${date} 的采集数据，请先执行“测试抓取数据”。建议每天采集一次并复用当天数据生成日报。`
      });
    }

    const hotTopicsData = await fetchRecentHotTopics(date, mode);
    const report = await analyzeAndGenerateReport(collection.kolData, date, {
      trendingTopics: hotTopicsData.topics || []
    });
    const file = saveReport(report, mode);
    const mdFile = saveReportMarkdown(report, date, mode);
    const emailRenderFile = saveRenderedEmailFile(report, mode);
    const renderedHtml = renderReportHtml(report);
    return res.json({
      ok: true,
      date,
      mode,
      sourceCollectionAt: collection.collectedAt,
      file,
      mdFile,
      emailRenderFile,
      renderedHtml,
      report
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.post('/api/debug/send-email', async (req, res) => {
  try {
    const mode = 'debug';
    const date = String(req.body?.date || '').trim();
    const to = String(req.body?.to || '').trim() || undefined;
    const report = date ? loadReport(date, mode) : loadLatestReport(mode);
    if (!report) {
      return res.status(400).json({
        ok: false,
        error: date ? `未找到 ${date} 的日报，请先执行“测试整理成日报”。` : '暂无日报，请先执行“测试整理成日报”。'
      });
    }
    const emailResult = await sendReportEmail(report, to, { mode });
    return res.json({ ok: true, emailResult, date: report.date, mode, to: to || '(使用 .env EMAIL_TO)' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.get('/api/reports', (req, res) => {
  const mode = getRuntimeMode();
  const limit = Math.max(1, Math.min(90, Number(req.query?.limit) || 30));
  res.json({ mode, reports: listReports(limit, mode) });
});

app.get('/api/reports/latest', (req, res) => {
  const mode = getRuntimeMode();
  const report = loadLatestReport(mode);
  if (!report) return res.status(404).json({ error: '暂无日报' });
  return res.json({ mode, renderedHtml: renderReportHtml(report), ...report });
});

app.get('/api/reports/:date', (req, res) => {
  const mode = getRuntimeMode();
  const report = loadReport(String(req.params.date || ''), mode);
  if (!report) return res.status(404).json({ error: '该日期日报不存在' });
  return res.json({ mode, renderedHtml: renderReportHtml(report), ...report });
});

app.get('/api/scheduler/status', (req, res) => {
  res.json(scheduler.getStatus());
});

app.post('/api/scheduler/trigger', async (req, res) => {
  try {
    const mode = getRuntimeMode();
    const date = String(req.body?.date || '').trim() || undefined;
    const sendEmail = req.body?.sendEmail !== false;
    const result = await runDailyWorkflow({ date, sendEmail, to: req.body?.to, mode });
    res.json({ ok: true, mode: 'manual', ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

scheduler.setTask(async (date) => {
  await runDailyWorkflow({ date, sendEmail: true, mode: getRuntimeMode() });
});
scheduler.start();

app.listen(port, () => {
  console.log(`AI 投资日报 Agent 已启动: http://localhost:${port}`);
});
