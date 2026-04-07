/**
 * 邮件发送服务（SMTP，无第三方依赖）
 *
 * 支持：
 * - Gmail (smtp.gmail.com:465 SSL)
 * - QQ邮箱 (smtp.qq.com:465 SSL)
 * - 163邮箱 (smtp.163.com:465 SSL)
 * - 其他标准 SMTP 服务
 *
 * 日报邮件格式：HTML 富文本
 */

const net = require('net');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const { getEmailConfig } = require('./config');

const LOG_PREFIX = '[email]';

function escapeHtml(s) {
  if (s == null || s === undefined) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeHref(url) {
  if (!url || typeof url !== 'string') return '';
  const u = url.trim();
  if (!/^https?:\/\//i.test(u)) return '';
  return u;
}

/** 将文本包成可点击链接；无合法 url 时仅转义文本 */
function linkWrap(text, url) {
  const h = safeHref(url);
  const t = text === undefined || text === null ? '' : String(text);
  if (!h) return escapeHtml(t);
  const display = t.trim() || '打开';
  return `<a href="${escapeHtml(h)}" target="_blank" rel="noopener noreferrer">${escapeHtml(display)}</a>`;
}

function renderTrendingTopicsHtml(topics) {
  if (!Array.isArray(topics) || topics.length === 0) {
    return escapeHtml('暂无热门话题');
  }
  const parts = [];
  for (const t of topics) {
    if (t != null && typeof t === 'object' && safeHref(t.url)) {
      const label = t.label != null ? t.label : t.text;
      parts.push(linkWrap(label != null ? String(label) : '', t.url));
    } else {
      const label =
        t != null && typeof t === 'object' ? String(t.label != null ? t.label : t.text || '') : String(t);
      const q = label.trim() || 'AI';
      const searchUrl = `https://x.com/search?q=${encodeURIComponent(q)}&src=typed_query&f=live`;
      parts.push(linkWrap(label, searchUrl));
    }
  }
  return parts.join(' <span style="color:#9ca3af">·</span> ');
}

function log(msg, data) {
  if (data !== undefined) {
    console.log(LOG_PREFIX, msg, typeof data === 'string' ? data : JSON.stringify(data));
  } else {
    console.log(LOG_PREFIX, msg);
  }
}

// ─── SMTP 客户端（原生实现）──────────────────────────────────────────────────

/**
 * Base64 编码
 */
function base64Encode(str) {
  return Buffer.from(str, 'utf8').toString('base64');
}

/**
 * 简单的 SMTP 客户端
 */
class SmtpClient {
  constructor(config) {
    this.host = config.host;
    this.port = config.port;
    this.secure = config.secure;
    this.user = config.user;
    this.pass = config.pass;
    this.socket = null;
    this.buffer = '';
    this.resolvers = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      const options = {
        host: this.host,
        port: this.port,
        rejectUnauthorized: false // 允许自签名证书
      };

      if (this.secure) {
        this.socket = tls.connect(options, () => {
          log(`TLS 连接成功: ${this.host}:${this.port}`);
        });
      } else {
        this.socket = net.connect({ host: this.host, port: this.port });
      }

      this.socket.setEncoding('utf8');
      this.socket.setTimeout(30000);

      this.socket.on('data', (data) => {
        this.buffer += data;
        this._processBuffer();
      });

      this.socket.on('timeout', () => {
        reject(new Error('SMTP 连接超时'));
        this.socket.destroy();
      });

      this.socket.on('error', (err) => {
        reject(err);
      });

      // 等待服务器欢迎消息
      this._waitForResponse(220).then(resolve).catch(reject);
    });
  }

  _processBuffer() {
    const lines = this.buffer.split('\r\n');
    this.buffer = lines.pop(); // 保留不完整的行

    for (const line of lines) {
      if (!line) continue;
      // 检查是否是多行响应的最后一行（格式：CODE SPACE TEXT）
      const match = line.match(/^(\d{3}) /);
      if (match) {
        const code = parseInt(match[1], 10);
        const resolver = this.resolvers.shift();
        if (resolver) {
          resolver({ code, line });
        }
      }
    }
  }

  _waitForResponse(expectedCode) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error(`等待 SMTP 响应超时（期望 ${expectedCode}）`));
      }, 15000);

      this.resolvers.push(({ code, line }) => {
        clearTimeout(timeout);
        if (code === expectedCode) {
          resolve(line);
        } else {
          reject(new Error(`SMTP 错误 ${code}: ${line}`));
        }
      });
    });
  }

  async sendCommand(cmd, expectedCode) {
    this.socket.write(cmd + '\r\n');
    return this._waitForResponse(expectedCode);
  }

  async authenticate() {
    await this.sendCommand('EHLO localhost', 250);
    await this.sendCommand('AUTH LOGIN', 334);
    await this.sendCommand(base64Encode(this.user), 334);
    await this.sendCommand(base64Encode(this.pass), 235);
    log('SMTP 认证成功');
  }

  async sendMail(from, to, subject, htmlBody, textBody) {
    const toList = Array.isArray(to) ? to : [to];

    await this.sendCommand(`MAIL FROM:<${from}>`, 250);

    for (const recipient of toList) {
      await this.sendCommand(`RCPT TO:<${recipient}>`, 250);
    }

    await this.sendCommand('DATA', 354);

    // 构建邮件头和正文
    const boundary = `boundary_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const messageId = `<${Date.now()}.${Math.random().toString(36).slice(2)}@ai-daily>`;
    const dateStr = new Date().toUTCString();

    const headers = [
      `From: ${from}`,
      `To: ${toList.join(', ')}`,
      `Subject: =?UTF-8?B?${base64Encode(subject)}?=`,
      `Date: ${dateStr}`,
      `Message-ID: ${messageId}`,
      `MIME-Version: 1.0`,
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      ''
    ].join('\r\n');

    const textPart = [
      `--${boundary}`,
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      base64Encode(textBody || '请使用支持 HTML 的邮件客户端查看此邮件'),
      ''
    ].join('\r\n');

    const htmlPart = [
      `--${boundary}`,
      'Content-Type: text/html; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      base64Encode(htmlBody),
      ''
    ].join('\r\n');

    const footer = `--${boundary}--`;

    const fullMessage = headers + '\r\n' + textPart + '\r\n' + htmlPart + '\r\n' + footer + '\r\n.\r\n';

    this.socket.write(fullMessage);
    await this._waitForResponse(250);
    log(`邮件发送成功: ${toList.join(', ')}`);
  }

  async quit() {
    try {
      await this.sendCommand('QUIT', 221);
    } catch {
      // 忽略 QUIT 错误
    }
    this.socket.destroy();
  }
}

// ─── 日报 HTML 模板 ───────────────────────────────────────────────────────────

/**
 * 将日报数据渲染为 HTML 邮件
 * @param {ReportData} report
 * @returns {string} HTML
 */
function renderReportHtml(report) {
  const date = report.date || new Date().toISOString().slice(0, 10);
  const issueNumber = Number(String(date).replaceAll('-', '')) % 1000;
  const topStoryTitle =
    (Array.isArray(report.coreViews) && report.coreViews[0]?.title) ||
    (Array.isArray(report.highlights) && report.highlights[0]?.title) ||
    'AI 资讯更新';

  const coreViews = Array.isArray(report.coreViews) ? report.coreViews.slice(0, 3) : [];
  const fallbackViews = Array.isArray(report.highlights)
    ? report.highlights.slice(0, 3).map((h) => ({
        title: h.title || '',
        tag: h.category || 'tech',
        kol: Array.isArray(h.sources) ? h.sources[0] : '',
        quote: h.content || '',
        signals: h.level || '',
        source: { account: Array.isArray(h.sources) ? h.sources[0] : '', platform: 'X', url: h.sourceUrl || '' }
      }))
    : [];
  const views = coreViews.length ? coreViews : fallbackViews;

  const toBadgeClass = (tag) => {
    const t = String(tag || '').toLowerCase();
    if (t.includes('政策') || t.includes('监管')) return 'badge-policy';
    if (t.includes('商业') || t.includes('定价') || t.includes('融资')) return 'badge-business';
    if (t.includes('技术') || t.includes('模型') || t.includes('产品')) return 'badge-tech';
    return 'badge-model';
  };

  /** 核心观点：行为类型 + 互动一行（与 ai-analyst enrich 字段一致，兼容旧版 signals） */
  const coreViewMetaForHtml = (v) => {
    const at = String(v.actionType || '').trim();
    const eg = String(v.engagement || '').trim();
    if (at && eg) return { actionType: at, engagement: eg };
    const sig = String(v.signals || '').trim();
    if (sig.includes(' · ')) {
      const idx = sig.indexOf(' · ');
      return {
        actionType: sig.slice(0, idx).trim() || '独立发文',
        engagement: sig.slice(idx + 3).trim() || '暂无'
      };
    }
    if (/👍|🔁|💬/.test(sig)) {
      return { actionType: '独立发文', engagement: sig || '暂无' };
    }
    return { actionType: sig || '独立发文', engagement: '暂无' };
  };

  const buildCoreCard = (v) => {
    const sourceAccount = v.source?.account || v.kol || '';
    const profile = v.kolProfileUrl || '';
    const sourceUrl = v.source?.url || v.sourceUrl || '';
    const handle = String(sourceAccount || '').replace(/^@/, '').trim();
    const profileFallback =
      handle && !profile ? `https://twitter.com/${handle}` : '';
    const href = safeHref(sourceUrl) || safeHref(profile) || safeHref(profileFallback);
    const initials = String(sourceAccount || 'AI').replace('@', '').slice(0, 2).toUpperCase();
    const role = v.source?.displayName || 'AI 领域 KOL';
    const meta = coreViewMetaForHtml(v);
    const isTweetStatus = href && /\/status\/\d+/.test(href);
    const linkLabel = isTweetStatus ? '查看原帖' : '查看主页';
    const linkHtml = href
      ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${linkLabel}</a>`
      : '无可用链接';
    return `
    <div class="opinion-card">
      <div class="opinion-header">
        <span class="badge ${toBadgeClass(v.tag)}">${escapeHtml(v.tag || '模型发布')}</span>
      </div>
      <div class="event-title">${escapeHtml(v.title || '')}</div>
      <div class="kol-profile">
        <div class="kol-avatar">${escapeHtml(initials)}</div>
        <div class="kol-info">
          <div class="kol-name">${escapeHtml(sourceAccount)} <span style="color:#6b7280;font-weight:normal;">${escapeHtml(profile || '')}</span></div>
          <div class="kol-role">${escapeHtml(role)}</div>
          <div class="kol-opinion">${escapeHtml(v.quote || '')}</div>
        </div>
      </div>
      <div class="meta">
        行为：${escapeHtml(meta.actionType)} · 互动：${escapeHtml(meta.engagement)} · ${linkHtml}
      </div>
    </div>`;
  };

  const behaviorHtml = (report.behaviorSignals || [])
    .slice(0, 3)
    .map((b, idx) => {
      const icons = ['❤️', '💬', '🔄'];
      const linkLine = safeHref(b.url)
        ? ` · ${linkWrap('查看原文', b.url)}`
        : '';
      return `
      <div class="behavior-item">
        <div class="behavior-icon">${icons[idx] || '👀'}</div>
        <div>
          <div class="behavior-text"><strong>${escapeHtml(b.kol || '')}</strong> ${escapeHtml(b.action || '')}</div>
          <div class="behavior-meta">${escapeHtml(b.target || '')} · ${escapeHtml(b.implication || '')}${linkLine}</div>
        </div>
      </div>`;
    })
    .join('');

  const data = Array.isArray(report.dataWatch) ? report.dataWatch : [];
  const p0 = data[0] || {};
  const p1 = data[1] || {};
  const mp0 = (report.marketAndPricing || [])[0] || {};
  const prod = (report.productLaunches || [])[0] || {};
  const pol = (report.policyGovernance || [])[0] || {};

  const dataSourceLine = (label, url) => {
    const u = safeHref(url);
    if (!u) return `来源：${escapeHtml(label || '')}`;
    const display = String(label || '').trim() || '打开链接';
    return `来源：${linkWrap(display, u)}`;
  };

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; line-height: 1.6; color: #1f2937; max-width: 600px; margin: 0 auto; background-color: #f3f4f6; }
    .container { background-color: #ffffff; padding: 20px; }
    .header { background: linear-gradient(135deg, #1e3a8a 0%, #3730a3 100%); padding: 25px 20px; border-radius: 12px 12px 0 0; color: white; text-align: center; margin: -20px -20px 20px -20px; }
    .header h1 { margin: 0; font-size: 22px; letter-spacing: -0.5px; }
    .header p { margin: 6px 0 0 0; opacity: 0.9; font-size: 13px; }
    .section-title { font-size: 16px; font-weight: bold; margin: 28px 0 12px 0; color: #111827; border-bottom: 2px solid #e5e7eb; padding-bottom: 6px; display: flex; align-items: center; gap: 8px; }
    .opinion-card { background: #ffffff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 16px; margin-bottom: 14px; box-shadow: 0 1px 2px rgba(0,0,0,0.05); }
    .opinion-header { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; flex-wrap: wrap; }
    .badge { padding: 3px 8px; border-radius: 12px; font-size: 10px; font-weight: bold; text-transform: uppercase; letter-spacing: 0.3px; }
    .badge-model { background: #dbeafe; color: #1e40af; }
    .badge-business { background: #fef3c7; color: #92400e; }
    .badge-policy { background: #fce7f3; color: #be185d; }
    .badge-tech { background: #d1fae5; color: #065f46; }
    .stance { padding: 3px 8px; border-radius: 12px; font-size: 10px; font-weight: bold; }
    .stance-bullish { background: #d1fae5; color: #065f46; }
    .stance-bearish { background: #fee2e2; color: #991b1b; }
    .stance-neutral { background: #f3f4f6; color: #4b5563; }
    .event-title { font-size: 15px; font-weight: bold; color: #1f2937; margin: 8px 0; }
    .kol-profile { display: flex; align-items: start; margin: 12px 0; padding: 10px; background: #f8fafc; border-radius: 6px; }
    .kol-avatar { width: 36px; height: 36px; border-radius: 50%; background: #4f46e5; color: white; display: flex; align-items: center; justify-content: center; font-weight: bold; font-size: 14px; margin-right: 10px; flex-shrink: 0; }
    .kol-info { flex: 1; }
    .kol-name { font-weight: bold; color: #1f2937; font-size: 13px; }
    .kol-role { font-size: 11px; color: #6b7280; margin-bottom: 4px; }
    .kol-opinion { font-size: 13px; color: #374151; font-style: italic; border-left: 2px solid #6366f1; padding-left: 8px; margin-top: 6px; line-height: 1.5; }
    .meta { font-size: 11px; color: #9ca3af; margin-top: 8px; }
    .meta a { color: #4f46e5; text-decoration: none; }
    .behavior-item a, .data-item a { color: #4f46e5; text-decoration: none; }
    .behavior-item a:hover, .data-item a:hover { text-decoration: underline; }
    .debate-box { background: #fafafa; border: 1px solid #e5e7eb; border-radius: 8px; padding: 16px; margin-bottom: 14px; }
    .debate-title { font-weight: bold; color: #1f2937; margin-bottom: 12px; font-size: 14px; }
    .debate-side { display: flex; margin-bottom: 10px; align-items: start; }
    .side-indicator { width: 3px; min-height: 30px; border-radius: 2px; margin-right: 10px; flex-shrink: 0; }
    .side-pro { background: #059669; }
    .side-con { background: #dc2626; }
    .side-content { flex: 1; }
    .side-kol { font-weight: bold; font-size: 12px; color: #4b5563; margin-bottom: 2px; }
    .side-quote { font-size: 12px; color: #1f2937; font-style: italic; line-height: 1.5; }
    .behavior-item { display: flex; align-items: start; padding: 10px; background: #f9fafb; border-radius: 6px; margin-bottom: 8px; border-left: 3px solid #8b5cf6; }
    .behavior-icon { font-size: 16px; margin-right: 8px; line-height: 1.2; }
    .behavior-text { flex: 1; font-size: 13px; color: #374151; line-height: 1.5; }
    .behavior-meta { font-size: 11px; color: #9ca3af; margin-top: 3px; }
    .data-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 15px; }
    @media (max-width: 480px) { .data-grid { grid-template-columns: 1fr; } }
    .data-item { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 12px; }
    .data-label { font-size: 10px; color: #64748b; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 4px; }
    .data-value { font-size: 14px; font-weight: 600; color: #1e293b; margin-bottom: 4px; }
    .data-desc { font-size: 12px; color: #475569; line-height: 1.4; }
    .data-source { font-size: 10px; color: #94a3b8; margin-top: 6px; font-style: italic; }
    .footer { margin-top: 30px; padding-top: 16px; border-top: 1px solid #e5e7eb; font-size: 11px; color: #9ca3af; text-align: center; line-height: 1.6; }
  </style>
</head>
<body>
<div class="container">
  <div class="header">
    <h1>🎯 AI Alpha Daily</h1>
    <p>${date} · 第${issueNumber}期 · 追踪20位KOL观点</p>
  </div>

  <div class="section-title">🔴 核心观点</div>
  ${views.map(buildCoreCard).join('') || '<div class="opinion-card">暂无核心观点</div>'}

  <div class="section-title">👀 行为信号</div>
  ${behaviorHtml || '<div class="behavior-item"><div class="behavior-text">暂无行为信号</div></div>'}

  <div class="section-title">📊 数据观察</div>
  <div class="data-grid">
    <div class="data-item">
      <div class="data-label">💰 融资动态</div>
      <div class="data-value">${escapeHtml(p0.name || '')}</div>
      <div class="data-desc">${escapeHtml(Array.isArray(p0.metrics) ? p0.metrics.join(' | ') : '')}</div>
      <div class="data-source">${dataSourceLine(p0.source || '', p0.sourceUrl)}</div>
    </div>
    <div class="data-item">
      <div class="data-label">📉 定价变动</div>
      <div class="data-value">${escapeHtml(p1.name || mp0.event || '')}</div>
      <div class="data-desc">${escapeHtml(mp0.detail || p1.comment || '')}</div>
      <div class="data-source">${dataSourceLine(p1.source || 'KOL汇总', p1.sourceUrl || mp0.sourceUrl)}</div>
    </div>
    <div class="data-item">
      <div class="data-label">🚀 产品发布</div>
      <div class="data-value">${escapeHtml(prod.product || '')}</div>
      <div class="data-desc">${escapeHtml(prod.releaseNote || '')}</div>
      <div class="data-source">${dataSourceLine('产品发布信号', prod.sourceUrl)}</div>
    </div>
    <div class="data-item">
      <div class="data-label">⚖️ 政策监管</div>
      <div class="data-value">${escapeHtml(pol.region || '')}</div>
      <div class="data-desc">${escapeHtml(pol.policy || '')}</div>
      <div class="data-source">${dataSourceLine('监管讨论', pol.sourceUrl)}</div>
    </div>
  </div>

  <div class="section-title">🎯 KOL近日动态</div>
  <p style="font-size:12px;color:#64748b;margin:-8px 0 12px 0;">以下仅展示各 KOL <strong>最近 24 小时内</strong>最近一条动态，并标注类型与时间（北京时间）。</p>
  ${(report.kolInsights || [])
    .map((k) => {
      const name = k.displayName || k.username || '';
      const uname = k.username || '';
      const profile = k.profileUrl || (uname ? `https://twitter.com/${uname}` : '');
      const nameBlock = profile
        ? `<strong>${escapeHtml(name)}</strong> ${linkWrap('@' + uname, profile)}`
        : `<strong>${escapeHtml(name)}</strong> @${escapeHtml(uname)}`;
      const tweetLink = safeHref(k.sourceUrl)
        ? ` · ${linkWrap('查看推文', k.sourceUrl)}`
        : '';
      const timeStr = k.publishedAtDisplay
        ? `${escapeHtml(k.publishedAtDisplay)}（北京时间）`
        : escapeHtml(k.publishedAt || '') || '—';
      const typeStr = escapeHtml(k.activityType || '—');
      return `<div class="behavior-item"><div class="behavior-text">${nameBlock}<div class="behavior-meta" style="color:#64748b;">动态类型：${typeStr} · 时间：${timeStr}</div><div class="behavior-meta">${escapeHtml(k.keyPoint || '')}${tweetLink}</div></div></div>`;
    })
    .join('') || '<div class="behavior-item"><div class="behavior-text">暂无KOL动态（最近24小时内无符合条件的抓取记录）</div></div>'}

  <div class="section-title">🔥 热门话题</div>
  <div class="behavior-item"><div class="behavior-text">${renderTrendingTopicsHtml(report.trendingTopics || [])}</div></div>

  <div class="footer">
    <p>本报告基于X平台公开信息整理，展示AI领域KOL的观点、行为及市场数据</p>
    <p>数据来源：Twitter/X API | 更新时间：${new Date().toISOString()} UTC</p>
    <p><a href="#">调整订阅</a> · <a href="#">查看归档</a> · <a href="#">反馈</a></p>
  </div>
</div>
</body>
</html>`;
}

/**
 * 将日报数据渲染为纯文本（邮件备用）
 */
function renderReportText(report) {
  const date = report.date || new Date().toISOString().slice(0, 10);
  const lines = [
    `AI 投资日报 ${date}`,
    '='.repeat(50),
    '',
    `📊 今日概要：${report.summary || ''}`,
    `📈 市场情绪：${report.marketSentiment?.overall || 'neutral'} - ${report.marketSentiment?.reasoning || ''}`,
    ''
  ];

  const textViews = Array.isArray(report.coreViews) && report.coreViews.length > 0
    ? report.coreViews.map((v) => ({
      level: 'notable',
      category: v.tag || '市场动态',
      title: v.title || '',
      content: v.quote || '',
      behaviorLine:
        v.actionType && v.engagement
          ? `行为：${v.actionType} · 互动：${v.engagement}`
          : v.signals || '',
      source: `${v.source?.account || v.kol || ''} ${v.source?.url || v.sourceUrl || ''}`.trim()
    }))
    : (report.highlights || []).map((h) => ({
      level: h.level,
      category: h.category,
      title: h.title,
      content: h.content,
      source: (h.sources || []).join(', ')
    }));

  if (textViews.length) {
    lines.push('🔴 核心观点', '-'.repeat(30));
    for (const h of textViews) {
      const lvl = { critical: '🔴', important: '🟠', notable: '🟡' }[h.level] || '⚪';
      lines.push(`${lvl} [${h.category}] ${h.title}`);
      lines.push(h.content || '');
      if (h.behaviorLine) lines.push(h.behaviorLine);
      lines.push(`来源：${h.source || '未知来源'}`);
      lines.push('');
    }
  }

  if (report.behaviorSignals?.length) {
    lines.push('', '👀 行为信号', '-'.repeat(30));
    for (const b of report.behaviorSignals) {
      const tail = b.url ? ` ${b.url}` : '';
      lines.push(`- ${b.kol || ''} ${b.action || ''} ${b.target || ''} ${b.implication || ''}${tail}`);
    }
  }

  if (report.dataWatch?.length) {
    lines.push('', '📊 数据观察', '-'.repeat(30));
    for (const d of report.dataWatch) {
      const tail = d.sourceUrl ? ` ${d.sourceUrl}` : '';
      lines.push(`- ${d.name || ''}：${Array.isArray(d.metrics) ? d.metrics.join(' | ') : ''}（${d.source || ''}）${tail}`);
    }
  }

  if (report.kolInsights?.length) {
    lines.push('', '🎯 KOL近日动态（最近24小时内）', '-'.repeat(30));
    for (const k of report.kolInsights) {
      const tail = k.sourceUrl ? ` ${k.sourceUrl}` : '';
      const t = k.publishedAtDisplay ? `${k.publishedAtDisplay}（北京时间）` : k.publishedAt || '';
      lines.push(
        `- ${k.displayName || k.username}(@${k.username}) | 类型：${k.activityType || ''} | 时间：${t}`
      );
      lines.push(`  ${k.keyPoint || ''}${tail}`);
    }
  }

  if (report.trendingTopics?.length) {
    const topicLabels = report.trendingTopics.map((t) =>
      t != null && typeof t === 'object' ? String(t.label != null ? t.label : t.text || '') : String(t)
    );
    lines.push('', `🔥 热门话题：${topicLabels.join(' · ')}`);
  }

  return lines.join('\n');
}

function normalizeMode(mode) {
  return mode === 'release' ? 'release' : 'debug';
}

function persistEmailContent(report, subject, htmlBody, textBody, toList, mode = 'debug') {
  const m = normalizeMode(mode);
  const base = path.join(__dirname, '..', '..', 'data', m, 'report');
  if (!fs.existsSync(base)) fs.mkdirSync(base, { recursive: true });
  const date = report.date || new Date().toISOString().slice(0, 10);
  const file = path.join(base, `report-${date}.email.html`);
  fs.writeFileSync(file, htmlBody, 'utf8');
  const metaFile = path.join(base, `report-${date}.email.meta.json`);
  fs.writeFileSync(
    metaFile,
    JSON.stringify(
      {
        date,
        mode: m,
        savedAt: new Date().toISOString(),
        subject,
        to: toList,
        htmlBody,
        textBody
      },
      null,
      2
    ),
    'utf8'
  );
  return file;
}

function saveRenderedEmailFile(report, mode = 'debug') {
  const htmlBody = renderReportHtml(report);
  const date = report.date || new Date().toISOString().slice(0, 10);
  const m = normalizeMode(mode);
  const base = path.join(__dirname, '..', '..', 'data', m, 'report');
  if (!fs.existsSync(base)) fs.mkdirSync(base, { recursive: true });
  const file = path.join(base, `report-${date}.email.html`);
  fs.writeFileSync(file, htmlBody, 'utf8');
  return file;
}

// ─── 主发送函数 ───────────────────────────────────────────────────────────────

/**
 * 发送日报邮件
 * @param {ReportData} report
 * @param {string|string[]} [toOverride] - 覆盖收件人
 * @returns {Promise<{success: boolean, message: string}>}
 */
async function sendReportEmail(report, toOverride, options = {}) {
  const cfg = getEmailConfig();

  if (!cfg.host || !cfg.user || !cfg.pass) {
    throw new Error('邮件配置不完整，请检查 EMAIL_SMTP_HOST / EMAIL_USER / EMAIL_PASS');
  }

  const toList = toOverride
    ? (Array.isArray(toOverride) ? toOverride : toOverride.split(',').map((s) => s.trim()).filter(Boolean))
    : cfg.to.split(',').map((s) => s.trim()).filter(Boolean);

  if (toList.length === 0) {
    throw new Error('未配置收件人，请设置 EMAIL_TO');
  }

  const date = report.date || new Date().toISOString().slice(0, 10);
  const subject = `${cfg.subjectPrefix}${date} · ${report.summary || 'AI行业动态'}`;

  const htmlBody = renderReportHtml(report);
  const textBody = renderReportText(report);
  const emailContentFile = persistEmailContent(
    report,
    subject,
    htmlBody,
    textBody,
    toList,
    options.mode || 'debug'
  );

  // 提取发件人地址
  const fromMatch = cfg.from.match(/<(.+?)>/) || [null, cfg.from];
  const fromAddress = fromMatch[1] || cfg.from;

  log(`发送邮件: ${subject}`);
  log(`收件人: ${toList.join(', ')}`);
  log(`SMTP: ${cfg.host}:${cfg.port} (secure=${cfg.secure})`);

  const client = new SmtpClient({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    user: cfg.user,
    pass: cfg.pass
  });

  try {
    await client.connect();
    await client.authenticate();
    await client.sendMail(fromAddress, toList, subject, htmlBody, textBody);
    await client.quit();

    log('✓ 邮件发送成功');
    return {
      success: true,
      message: `邮件已发送至 ${toList.join(', ')}`,
      emailContentFile
    };
  } catch (err) {
    log(`✗ 邮件发送失败: ${err.message}`);
    try { client.socket?.destroy(); } catch {}
    throw err;
  }
}

/**
 * 测试邮件配置
 */
async function testEmailConfig() {
  const cfg = getEmailConfig();
  const testReport = {
    date: new Date().toISOString().slice(0, 10),
    summary: '这是一封测试邮件，用于验证邮件配置是否正确',
    highlights: [],
    kolInsights: [],
    trendingTopics: ['测试', 'AI'],
    marketSentiment: { overall: 'neutral', reasoning: '测试邮件' },
    watchlist: [],
    generatedAt: new Date().toISOString(),
    stats: { totalTweets: 0, kolCount: 0, model: 'test' }
  };

  return sendReportEmail(testReport);
}

module.exports = {
  sendReportEmail,
  testEmailConfig,
  saveRenderedEmailFile,
  renderReportHtml,
  renderReportText
};
