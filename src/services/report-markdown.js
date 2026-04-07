const fs = require('fs');
const path = require('path');

function normalizeMode(mode) {
  return mode === 'release' ? 'release' : 'debug';
}

function getMarkdownDir(mode) {
  const m = normalizeMode(mode);
  return path.join(__dirname, '..', '..', 'data', m, 'report');
}

function ensureReportDir(mode) {
  const dir = getMarkdownDir(mode);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function toList(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return '- 无';
  return arr.map((x) => `- ${x}`).join('\n');
}

function renderReportMarkdown(report) {
  const lines = [];
  lines.push(`# 🚀 AI Alpha Daily ${report.date || ''}`);
  lines.push('');
  lines.push(`- 生成时间：${report.generatedAt || ''}`);
  lines.push(`- 总结：${report.summary || ''}`);
  lines.push(`- 市场情绪：${report.marketSentiment?.overall || 'neutral'}`);
  lines.push(`- 情绪依据：${report.marketSentiment?.reasoning || ''}`);
  lines.push('');

  lines.push('## 🔴 核心观点');
  const coreViews = Array.isArray(report.coreViews) ? report.coreViews : [];
  if (coreViews.length === 0 && Array.isArray(report.highlights)) {
    for (const h of report.highlights) {
      coreViews.push({
        title: h.title,
        tag: h.category,
        kol: Array.isArray(h.sources) ? h.sources[0] : '',
        quote: h.content,
        signals: h.level || '',
        sourceUrl: ''
      });
    }
  }
  if (coreViews.length === 0) {
    lines.push('- 无');
  } else {
    for (const item of coreViews) {
      lines.push(`### ${item.title || '未命名观点'}`);
      lines.push(`- 标签：${item.tag || ''}`);
      lines.push(`- KOL：${item.kol || ''}`);
      if (item.kolAvatarUrl) lines.push(`- 头像：${item.kolAvatarUrl}`);
      if (item.kolProfileUrl) lines.push(`- 主页：${item.kolProfileUrl}`);
      lines.push(`- 观点：${item.quote || ''}`);
      if (item.actionType || item.engagement) {
        lines.push(`- 行为：${item.actionType || ''}`);
        lines.push(`- 互动：${item.engagement || ''}`);
      } else {
        lines.push(`- 信号：${item.signals || ''}`);
      }
      const sourceUrl = item.source?.url || item.sourceUrl || '';
      const sourceLabel = item.source?.account || item.kol || '来源';
      lines.push(`- 来源：${sourceLabel}${item.source?.platform ? ` (${item.source.platform})` : ''}`);
      if (sourceUrl) {
        lines.push(`- 原帖：[\u67e5\u770b\u539f\u6587](${sourceUrl})`);
      } else {
        lines.push('- 原帖：无');
      }
      lines.push('');
    }
  }

  lines.push('## 👀 行为信号');
  if (!Array.isArray(report.behaviorSignals) || report.behaviorSignals.length === 0) {
    lines.push('- 无');
  } else {
    for (const b of report.behaviorSignals) {
      const link = (b.url && String(b.url).trim()) ? ` [原文](${b.url})` : '';
      lines.push(`- ${b.kol || ''} ${b.action || ''} ${b.target || ''}：${b.implication || ''}${link}`);
    }
  }
  lines.push('');

  lines.push('## 🎯 KOL近日动态');
  lines.push('');
  lines.push('> 规则：每位 KOL 仅展示**最近 24 小时内**最近一条动态，并标注动态类型与北京时间。');
  lines.push('');
  if (!Array.isArray(report.kolInsights) || report.kolInsights.length === 0) {
    lines.push('- 无（最近24小时内无符合条件的记录）');
  } else {
    for (const k of report.kolInsights) {
      lines.push(`- ${k.displayName || k.username} (@${k.username})`);
      lines.push(`  - 动态类型：${k.activityType || ''}`);
      lines.push(
        `  - 时间：${k.publishedAtDisplay || k.publishedAt || ''}${k.publishedAtDisplay ? '（北京时间）' : ''}`
      );
      lines.push(`  - 内容：${k.keyPoint || ''}`);
      lines.push(
        `  - 链接：${k.sourceUrl ? `[查看推文](${k.sourceUrl})` : '无'}`
      );
    }
  }
  lines.push('');

  lines.push('## 🔥 热门话题');
  if (!Array.isArray(report.trendingTopics) || report.trendingTopics.length === 0) {
    lines.push('- 无');
  } else {
    for (const t of report.trendingTopics) {
      if (t != null && typeof t === 'object' && t.url) {
        const lab = t.label != null ? t.label : t.text || '';
        lines.push(`- [${lab}](${t.url})`);
      } else {
        const lab = t != null && typeof t === 'object' ? String(t.label != null ? t.label : t.text || '') : String(t);
        const q = encodeURIComponent(lab.trim() || 'AI');
        lines.push(`- [${lab}](https://x.com/search?q=${q}&src=typed_query&f=live)`);
      }
    }
  }
  lines.push('');

  lines.push('## 📊 数据观察');
  if (!Array.isArray(report.dataWatch) || report.dataWatch.length === 0) {
    lines.push('- 无');
  } else {
    for (const d of report.dataWatch) {
      lines.push(`- ${d.name || ''}：${Array.isArray(d.metrics) ? d.metrics.join(' | ') : ''}`);
      lines.push(`  - 来源：${d.source || ''}${d.sourceUrl ? ` [链接](${d.sourceUrl})` : ''}`);
      lines.push(`  - 解读：${d.comment || ''}`);
    }
  }
  lines.push('');

  lines.push('## 📉 市场与定价');
  if (!Array.isArray(report.marketAndPricing) || report.marketAndPricing.length === 0) {
    lines.push('- 无');
  } else {
    for (const m of report.marketAndPricing) {
      lines.push(`- ${m.event || ''}`);
      lines.push(`  - 细节：${m.detail || ''}`);
      lines.push(`  - 影响：${m.impact || ''}`);
    }
  }
  lines.push('');

  lines.push('## 🚀 产品发布');
  if (!Array.isArray(report.productLaunches) || report.productLaunches.length === 0) {
    lines.push('- 无');
  } else {
    for (const p of report.productLaunches) {
      lines.push(`- ${p.product || ''}`);
      lines.push(`  - 发布：${p.releaseNote || ''}`);
      lines.push(`  - 价值：${p.value || ''}`);
    }
  }
  lines.push('');

  lines.push('## 🏛️ 监管与治理');
  if (!Array.isArray(report.policyGovernance) || report.policyGovernance.length === 0) {
    lines.push('- 无');
  } else {
    for (const g of report.policyGovernance) {
      lines.push(`- ${g.region || ''}：${g.policy || ''}`);
      lines.push(`  - 风险：${g.risk || ''}`);
    }
  }
  lines.push('');

  lines.push('## ⭐ 持续跟踪');
  if (!Array.isArray(report.watchlist) || report.watchlist.length === 0) {
    lines.push('- 无');
  } else {
    for (const w of report.watchlist) {
      lines.push(`- ${w.item || ''}：${w.reason || ''}`);
    }
  }
  lines.push('');

  lines.push('## 统计');
  lines.push(`- 推文总数：${report.stats?.totalTweets || 0}`);
  lines.push(`- KOL 数量：${report.stats?.kolCount || 0}`);
  lines.push(`- 模型：${report.stats?.model || ''}`);
  lines.push('');

  return lines.join('\n');
}

function saveReportMarkdown(report, date, mode = 'debug') {
  ensureReportDir(mode);
  const dir = getMarkdownDir(mode);
  const d = date || report.date || new Date().toISOString().slice(0, 10);
  const filename = `report-${d}.md`;
  const filepath = path.join(dir, filename);
  fs.writeFileSync(filepath, renderReportMarkdown(report), 'utf8');
  return filepath;
}

module.exports = { saveReportMarkdown, renderReportMarkdown };
