/**
 * 日报数据存储服务
 * 将生成的日报持久化到本地文件，供前端展示
 */

const fs = require('fs');
const path = require('path');

function normalizeMode(mode) {
  return mode === 'release' ? 'release' : 'debug';
}

function getStorePaths(mode) {
  const m = normalizeMode(mode);
  const baseDir = path.join(__dirname, '..', '..', 'data', m);
  return {
    baseDir,
    reportDir: path.join(baseDir, 'report'),
    indexFile: path.join(baseDir, 'reports-index.json')
  };
}

function ensureDir(mode) {
  const { reportDir } = getStorePaths(mode);
  if (!fs.existsSync(reportDir)) {
    fs.mkdirSync(reportDir, { recursive: true });
  }
}

/**
 * 保存日报
 * @param {ReportData} report
 */
function saveReport(report, mode = 'debug') {
  ensureDir(mode);
  const { reportDir } = getStorePaths(mode);
  const date = report.date || new Date().toISOString().slice(0, 10);
  const filename = `report-${date}.json`;
  const filepath = path.join(reportDir, filename);

  fs.writeFileSync(filepath, JSON.stringify(report, null, 2), 'utf8');

  // 更新索引
  updateIndex(date, report.summary || '', report.generatedAt || new Date().toISOString(), mode);

  console.log(`[report-store] 日报已保存: ${filepath}`);
  return filepath;
}

/**
 * 读取指定日期的日报
 * @param {string} date - YYYY-MM-DD
 */
function loadReport(date, mode = 'debug') {
  const { reportDir } = getStorePaths(mode);
  const filepath = path.join(reportDir, `report-${date}.json`);
  if (!fs.existsSync(filepath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filepath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 获取最新日报
 */
function loadLatestReport(mode = 'debug') {
  const index = loadIndex(mode);
  if (!index.reports || index.reports.length === 0) return null;
  const latest = index.reports[0];
  return loadReport(latest.date, mode);
}

/**
 * 获取日报列表（最近N天）
 */
function listReports(limit = 30, mode = 'debug') {
  const index = loadIndex(mode);
  return (index.reports || []).slice(0, limit);
}

function loadIndex(mode = 'debug') {
  const { indexFile } = getStorePaths(mode);
  try {
    if (fs.existsSync(indexFile)) {
      return JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    }
  } catch {}
  return { reports: [] };
}

function updateIndex(date, summary, generatedAt, mode = 'debug') {
  const { indexFile } = getStorePaths(mode);
  const index = loadIndex(mode);
  const reports = index.reports || [];

  // 移除同日期的旧记录
  const filtered = reports.filter((r) => r.date !== date);

  // 插入新记录（按日期降序）
  filtered.unshift({ date, summary, generatedAt });
  filtered.sort((a, b) => b.date.localeCompare(a.date));

  // 只保留最近90天
  index.reports = filtered.slice(0, 90);

  const dir = path.dirname(indexFile);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(indexFile, JSON.stringify(index, null, 2), 'utf8');
}

module.exports = {
  saveReport,
  loadReport,
  loadLatestReport,
  listReports
};
