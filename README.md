# AI 投资日报 Agent（X 平台原型）

一个尽量简单、可直接跑起来的原型（聊天 + Skill 模式）：

- 基于 `config/kols.json` 固定 KOL 列表（当前默认 20 个，不通过 X 官方 API 获取名单）
- 默认保留聊天模式，命中关键词时自动触发 Skill（日报抓取与生成）
- 每次执行抓取 KOL 最新动态（推文/转发/回复等行为）
- 对信息做价值评分与排序，调用大模型进行高质量压缩总结
- 生成结构化日报并落盘到 `data/debug` 或 `data/release`
- 支持每日定时发送到指定邮箱（SMTP）

## 核心价值排序逻辑（已实现）

在 `src/services/ai-analyst.js` 中，单条信息分数 = 0~100：

- KOL 影响力权重（30%）
- 互动热度（25%，点赞/转发/回复/引用对数缩放）
- AI/投资相关度（25%，关键词相关性）
- 内容类型（10%，原创 > 引用 > 回复 > 转发）
- 时效性（10%，24h 内更高）

然后进行去重、低分过滤，再交给 LLM 产出日报 JSON。

## 快速启动

1. 安装依赖

```bash
npm install
```

2. 配置环境变量

```bash
cp .env.example .env
```

重点填写：

- 最低配置：`X_BEARER_TOKEN` / `X_USE_MOCK`
- 邮件发送：`EMAIL_SMTP_HOST`、`EMAIL_USER`、`EMAIL_PASS`、`EMAIL_TO`
- 如果使用本地日报生成：`LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL`
- `X_USE_MOCK=true`（默认启用，先走 mock 数据测试）
- 如需走 Clash Verge 代理访问 X：`X_PROXY_URL=http://127.0.0.1:7890`

3. 启动服务

```bash
npm run start
```

打开：`http://localhost:3000`

## 主要 API

- `POST /api/run-daily`  
  手动生成日报（可选发邮件）
  - body: `{ date?: "YYYY-MM-DD", sendEmail?: boolean, to?: "a@x.com,b@y.com" }`
- `GET /api/reports/latest`  
  获取最新日报
- `POST /api/chat`  
  普通聊天；若文本包含“日报 / 推特 / KOL / 抓取 / skill”等关键词会自动触发 Skill
- `GET /api/reports`  
  获取日报列表
- `GET /api/scheduler/status`  
  查看定时任务状态

## 作为 Skill 接入（新增）

你可以把本项目作为“可调用 Skill 服务”接入其他 Agent/工作流系统。

- `GET /api/skill/manifest`  
  获取 Skill 元信息、支持的 actions、参数说明

- `POST /api/skill/invoke`  
  统一执行入口
  - body:
    - `action`: `run_daily | fetch_data | build_report | send_email | send_email_with_report | get_latest_report | get_config_schema | get_config | set_config`
    - `input`: 各 action 对应参数对象（`date`、`mode`、`sendEmail`、`to` 等）

### 调用示例

```bash
curl -X POST http://localhost:3000/api/skill/invoke \
  -H "Content-Type: application/json" \
  -d '{
    "action":"run_daily",
    "input":{
      "mode":"release",
      "date":"2026-04-08",
      "sendEmail":false
    }
  }'
```

```bash
curl -X POST http://localhost:3000/api/skill/invoke \
  -H "Content-Type: application/json" \
  -d '{
    "action":"send_email",
    "input":{
      "mode":"release",
      "date":"2026-04-08",
      "to":"you@example.com"
    }
  }'
```

## 定时发送配置

`.env`：

- `SCHEDULE_ENABLED=true`
- `SCHEDULE_DAILY_TIME=08:00`
- `SCHEDULE_TIMEZONE=Asia/Shanghai`

服务启动后会自动注册定时任务，按固定时间执行“抓取 + 生成 + 发邮件”。

## Markdown 报表落地

每次执行 Skill 后，都会把报表额外保存为 `test/report-YYYY-MM-DD.md`。
