/**
 * 定时任务调度服务
 *
 * 功能：
 * - 每日定时触发日报生成和发送
 * - 支持手动触发
 * - 任务状态追踪
 */

const fs = require('fs');
const path = require('path');
const { getScheduleConfig } = require('./config');

const LOG_PREFIX = '[scheduler]';
const STATE_FILE = path.join(__dirname, '../../data/scheduler-state.json');

function log(msg, data) {
  if (data !== undefined) {
    console.log(LOG_PREFIX, msg, typeof data === 'string' ? data : JSON.stringify(data));
  } else {
    console.log(LOG_PREFIX, msg);
  }
}

// ─── 状态持久化 ───────────────────────────────────────────────────────────────

function ensureDataDir() {
  const dir = path.dirname(STATE_FILE);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function loadState() {
  try {
    ensureDataDir();
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
  } catch {}
  return {
    lastRunDate: null,
    lastRunAt: null,
    lastStatus: null,
    runCount: 0,
    history: []
  };
}

function saveState(state) {
  try {
    ensureDataDir();
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  } catch (err) {
    log('保存状态失败:', err.message);
  }
}

// ─── 时间工具 ─────────────────────────────────────────────────────────────────

/**
 * 获取当前时区的日期字符串 YYYY-MM-DD
 */
function getTodayInTz(tz = 'Asia/Shanghai') {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

/**
 * 获取当前时区的 HH:MM
 */
function getCurrentTimeInTz(tz = 'Asia/Shanghai') {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date()).replace(/^24:/, '00:');
}

/**
 * 计算距离下次执行的毫秒数
 */
function msUntilNextRun(targetTime, tz = 'Asia/Shanghai') {
  const [targetHour, targetMin] = targetTime.split(':').map(Number);
  const now = new Date();

  // 获取当前时区的时间组件
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(now);

  const get = (type) => parseInt(parts.find((p) => p.type === type)?.value || '0', 10);
  const year = get('year');
  const month = get('month') - 1;
  const day = get('day');
  const hour = get('hour') === 24 ? 0 : get('hour');
  const minute = get('minute');
  const second = get('second');

  // 今天的目标时间（UTC）
  const todayTarget = new Date(
    Date.UTC(year, month, day, targetHour, targetMin, 0) -
    getTimezoneOffsetMs(tz, new Date(Date.UTC(year, month, day)))
  );

  // 如果今天的目标时间已过，则计算明天的
  let nextRun = todayTarget;
  if (now >= todayTarget) {
    nextRun = new Date(todayTarget.getTime() + 24 * 60 * 60 * 1000);
  }

  return nextRun.getTime() - now.getTime();
}

/**
 * 获取时区偏移毫秒数
 */
function getTimezoneOffsetMs(tz, date = new Date()) {
  const utcDate = new Date(date.toLocaleString('en-US', { timeZone: 'UTC' }));
  const tzDate = new Date(date.toLocaleString('en-US', { timeZone: tz }));
  return utcDate - tzDate;
}

// ─── 调度器 ───────────────────────────────────────────────────────────────────

class Scheduler {
  constructor() {
    this.timer = null;
    this.isRunning = false;
    this.taskFn = null;
    this.state = loadState();
  }

  /**
   * 注册任务函数
   * @param {Function} fn - async () => void
   */
  setTask(fn) {
    this.taskFn = fn;
  }

  /**
   * 启动调度器
   */
  start() {
    const cfg = getScheduleConfig();

    if (!cfg.enabled) {
      log('定时任务未启用（SCHEDULE_ENABLED=false）');
      return;
    }

    if (!this.taskFn) {
      log('未注册任务函数，调度器不启动');
      return;
    }

    log(`调度器启动: 每日 ${cfg.dailySendTime} (${cfg.timezone}) 执行`);
    this._scheduleNext();
  }

  /**
   * 停止调度器
   */
  stop() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      log('调度器已停止');
    }
  }

  /**
   * 安排下次执行
   */
  _scheduleNext() {
    const cfg = getScheduleConfig();
    const ms = msUntilNextRun(cfg.dailySendTime, cfg.timezone);
    const nextRunTime = new Date(Date.now() + ms);

    log(`下次执行时间: ${nextRunTime.toLocaleString('zh-CN', { timeZone: cfg.timezone })} (${Math.round(ms / 60000)} 分钟后)`);

    this.timer = setTimeout(async () => {
      await this._execute();
      this._scheduleNext(); // 执行完后安排下次
    }, ms);
  }

  /**
   * 执行任务
   */
  async _execute(manual = false) {
    if (this.isRunning) {
      log('任务正在执行中，跳过本次触发');
      return { skipped: true, reason: '任务正在执行中' };
    }

    const cfg = getScheduleConfig();
    const today = getTodayInTz(cfg.timezone);

    // 防止同一天重复执行（手动触发除外）
    if (!manual && this.state.lastRunDate === today) {
      log(`今日 (${today}) 已执行过，跳过`);
      return { skipped: true, reason: '今日已执行' };
    }

    this.isRunning = true;
    const startAt = new Date().toISOString();
    log(`开始执行任务 (${manual ? '手动' : '定时'}) - ${today}`);

    try {
      await this.taskFn(today);

      this.state.lastRunDate = today;
      this.state.lastRunAt = startAt;
      this.state.lastStatus = 'success';
      this.state.runCount = (this.state.runCount || 0) + 1;
      this.state.history = [
        { date: today, at: startAt, status: 'success', manual },
        ...(this.state.history || []).slice(0, 29) // 保留最近30条
      ];
      saveState(this.state);

      log(`✓ 任务执行成功 - ${today}`);
      return { success: true, date: today };
    } catch (err) {
      this.state.lastStatus = 'error';
      this.state.history = [
        { date: today, at: startAt, status: 'error', error: err.message, manual },
        ...(this.state.history || []).slice(0, 29)
      ];
      saveState(this.state);

      log(`✗ 任务执行失败: ${err.message}`);
      return { success: false, error: err.message };
    } finally {
      this.isRunning = false;
    }
  }

  /**
   * 手动触发任务
   */
  async triggerManually(date) {
    const cfg = getScheduleConfig();
    const targetDate = date || getTodayInTz(cfg.timezone);

    if (this.isRunning) {
      return { skipped: true, reason: '任务正在执行中，请稍后再试' };
    }

    return this._execute(true);
  }

  /**
   * 获取调度器状态
   */
  getStatus() {
    const cfg = getScheduleConfig();
    const today = getTodayInTz(cfg.timezone);
    const currentTime = getCurrentTimeInTz(cfg.timezone);

    let nextRunMs = null;
    let nextRunTime = null;
    if (cfg.enabled) {
      try {
        nextRunMs = msUntilNextRun(cfg.dailySendTime, cfg.timezone);
        nextRunTime = new Date(Date.now() + nextRunMs).toLocaleString('zh-CN', {
          timeZone: cfg.timezone
        });
      } catch {}
    }

    return {
      enabled: cfg.enabled,
      dailySendTime: cfg.dailySendTime,
      timezone: cfg.timezone,
      isRunning: this.isRunning,
      today,
      currentTime,
      lastRunDate: this.state.lastRunDate,
      lastRunAt: this.state.lastRunAt,
      lastStatus: this.state.lastStatus,
      runCount: this.state.runCount || 0,
      nextRunTime,
      nextRunMs,
      history: (this.state.history || []).slice(0, 10)
    };
  }
}

// 单例
const scheduler = new Scheduler();

module.exports = { scheduler, getTodayInTz };
