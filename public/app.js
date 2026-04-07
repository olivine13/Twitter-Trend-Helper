const dateInput = document.getElementById('dateInput');
const toInput = document.getElementById('toInput');
const fetchBtn = document.getElementById('fetchBtn');
const buildBtn = document.getElementById('buildBtn');
const emailBtn = document.getElementById('emailBtn');
const logEl = document.getElementById('log');
const reportFrame = document.getElementById('reportFrame');
const chatEl = document.getElementById('chat');
const chatForm = document.getElementById('chatForm');
const messageInput = document.getElementById('messageInput');
const modelInput = document.getElementById('modelInput');
const sendBtn = document.getElementById('sendBtn');
const tabChat = document.getElementById('tabChat');
const tabDebug = document.getElementById('tabDebug');
const chatPane = document.getElementById('chatPane');
const debugPane = document.getElementById('debugPane');
const chatHistory = [];

function logLine(text) {
  const line = `[${new Date().toLocaleTimeString('zh-CN')}] ${text}`;
  logEl.textContent = `${line}\n${logEl.textContent}`.trim();
}

function renderReportHtmlPreview(renderedHtml) {
  if (!renderedHtml) {
    reportFrame.srcdoc = '<html><body style="font-family:sans-serif;color:#666;padding:12px">暂无日报</body></html>';
    return;
  }
  reportFrame.srcdoc = renderedHtml;
}

function appendChat(role, text) {
  const div = document.createElement('div');
  div.className = `chat-msg ${role}`;
  div.textContent = `${role === 'user' ? '我' : '助手'}：${text}`;
  chatEl.appendChild(div);
  chatEl.scrollTop = chatEl.scrollHeight;
}

function switchTab(tab) {
  const isChat = tab === 'chat';
  tabChat.classList.toggle('active', isChat);
  tabDebug.classList.toggle('active', !isChat);
  chatPane.classList.toggle('active', isChat);
  debugPane.classList.toggle('active', !isChat);
}

async function loadLatestReport() {
  try {
    const resp = await fetch('/api/reports/latest');
    if (!resp.ok) {
      renderReportHtmlPreview('');
      return;
    }
    const data = await resp.json();
    renderReportHtmlPreview(data.renderedHtml || '');
  } catch (err) {
    renderReportHtmlPreview(
      `<html><body style="font-family:sans-serif;color:#b91c1c;padding:12px">加载日报失败: ${String(
        err.message || err
      )}</body></html>`
    );
  }
}

fetchBtn.addEventListener('click', async () => {
  fetchBtn.disabled = true;
  logLine('开始测试抓取数据...');
  try {
    const resp = await fetch('/api/debug/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: dateInput.value || undefined })
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) {
      throw new Error(data.error || '抓取失败');
    }
    logLine(
      `抓取完成：KOL ${data.stats?.kolCount || 0} 个，推文 ${data.stats?.fetchedTweets || 0} 条，mock=${data.mockMode}`
    );
  } catch (err) {
    logLine(`抓取失败：${err.message || String(err)}`);
  } finally {
    fetchBtn.disabled = false;
  }
});

buildBtn.addEventListener('click', async () => {
  buildBtn.disabled = true;
  logLine('开始测试整理成日报...');
  try {
    const resp = await fetch('/api/debug/build-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: dateInput.value || undefined })
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) {
      throw new Error(data.error || '日报生成失败');
    }
    renderReportHtmlPreview(data.renderedHtml || '');
    logLine(`日报生成成功，MD: ${data.mdFile || '-'}`);
  } catch (err) {
    logLine(`日报生成失败：${err.message || String(err)}`);
  } finally {
    buildBtn.disabled = false;
  }
});

emailBtn.addEventListener('click', async () => {
  emailBtn.disabled = true;
  logLine('开始发送日报邮件...');
  try {
    const resp = await fetch('/api/debug/send-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: dateInput.value || undefined,
        to: toInput.value.trim() || undefined
      })
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) {
      throw new Error(data.error || '邮件发送失败');
    }
    logLine(`邮件发送成功：${data.to}`);
  } catch (err) {
    logLine(`邮件发送失败：${err.message || String(err)}`);
  } finally {
    emailBtn.disabled = false;
  }
});

chatForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const message = messageInput.value.trim();
  if (!message) return;
  const model = modelInput.value.trim();

  appendChat('user', message);
  chatHistory.push({ role: 'user', content: message });
  messageInput.value = '';
  sendBtn.disabled = true;

  try {
    const resp = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, model, history: chatHistory })
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || '聊天失败');
    }
    const modeTip = data.mode === 'skill' ? '\n[已触发 skill]' : '';
    const reply = `${data.reply || ''}${modeTip}`;
    appendChat('assistant', reply);
    chatHistory.push({ role: 'assistant', content: data.reply || '' });
    if (data.report) {
      renderReportHtmlPreview(data.renderedHtml || '');
      logLine(`聊天触发 skill 成功，MD: ${data.mdFile || '-'}`);
    }
  } catch (err) {
    appendChat('assistant', `请求失败：${err.message || String(err)}`);
  } finally {
    sendBtn.disabled = false;
  }
});

tabChat.addEventListener('click', () => switchTab('chat'));
tabDebug.addEventListener('click', () => switchTab('debug'));

loadLatestReport();
