# X AI 投资日报 Skill 接入文档（通用 Agent）

本文档用于把本项目作为一个可调用 Skill 服务，接入任意 Agent / 工作流平台（自研、Dify、Coze、LangChain、MCP 网关等）。

## 1. 服务定位

- 服务类型：HTTP Skill Provider
- 能力范围：抓取 X 平台 KOL 动态、邮件发送、日报查询（可选本地生成）
- 统一入口：
  - `GET /api/skill/manifest`（能力发现）
  - `POST /api/skill/invoke`（动作执行）

## 2. 前置条件

1. 启动服务：

```bash
npm run start
```

2. 基础环境变量（`.env`）：
- 最低必填：`X_BEARER_TOKEN` / `X_USE_MOCK`
- 邮件发送必填：`EMAIL_SMTP_HOST` / `EMAIL_USER` / `EMAIL_PASS`
- 可选（仅使用本地生成日报动作时）：`LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL`
- X 抓取：
  - 生产：`X_USE_MOCK=false` + `X_BEARER_TOKEN`
  - 调试：`X_USE_MOCK=true`
- 邮件发送（如果要调用 `send_email`）：`EMAIL_SMTP_HOST` / `EMAIL_USER` / `EMAIL_PASS` / `EMAIL_TO`

3. 服务地址示例：
- 本地：`http://localhost:3000`
- 云端：`https://your-skill.example.com`

## 3.1 云端部署接入约定（重点）

为了让 Agent 能读取“云端运行中的 Skill 服务”，建议统一使用以下约定：

- `SKILL_BASE_URL`：Skill 服务根地址（例如 `https://your-skill.example.com`）
- `SKILL_MANIFEST_URL`：`${SKILL_BASE_URL}/api/skill/manifest`
- `SKILL_INVOKE_URL`：`${SKILL_BASE_URL}/api/skill/invoke`

### Agent 侧最小流程

1. 先请求 `SKILL_MANIFEST_URL` 读取 actions 与 schema  
2. 基于 schema 组织参数  
3. 向 `SKILL_INVOKE_URL` 发起调用  
4. 按 `ok/error.code` 做分支处理（重试或补偿动作）

### 云端访问要求

- 使用 HTTPS（强烈建议）
- 开启网关鉴权（如 API Key / JWT）
- 允许 Agent 出网访问你的域名（安全组/防火墙）
- 推荐加健康检查：`GET /api/health`

## 3. 能力发现（Manifest）

## 请求

```http
GET /api/skill/manifest
```

## 返回（示意）

```json
{
  "ok": true,
  "skill": {
    "name": "x_ai_invest_daily_skill",
    "displayName": "X AI 投资日报 Skill",
    "version": "1.0.0",
    "entrypoint": "/api/skill/invoke",
    "actions": [
      { "name": "run_daily" },
      { "name": "fetch_data" },
      { "name": "build_report" },
      { "name": "send_email" },
      { "name": "send_email_with_report" },
      { "name": "get_latest_report" },
      { "name": "get_config_schema" },
      { "name": "get_config" },
      { "name": "set_config" }
    ]
  }
}
```

建议上层 Agent 在初始化时先读取 manifest，再动态构建工具参数定义。

云端读取示例（使用 `SKILL_BASE_URL`）：

```bash
curl -s "${SKILL_BASE_URL}/api/skill/manifest"
```

## 4. 统一调用协议（Invoke）

## 请求

```http
POST /api/skill/invoke
Content-Type: application/json
```

```json
{
  "action": "run_daily",
  "input": {
    "mode": "release",
    "date": "2026-04-08",
    "sendEmail": false,
    "to": "demo@example.com"
  }
}
```

云端调用示例（可加鉴权头）：

```bash
curl -X POST "${SKILL_BASE_URL}/api/skill/invoke" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <YOUR_TOKEN>" \
  -d '{
    "action":"run_daily",
    "input":{"mode":"release","sendEmail":false}
  }'
```

### 通用字段

- `action`：动作名（支持别名，见下文）
- `input.mode`：`debug` / `release`，不传自动推断
- `input.date`：`YYYY-MM-DD`，不传默认当天

### 动作与参数

1. `run_daily`
- 作用：抓取 + 生成 + （可选）发邮件
- 输入：`mode?`, `date?`, `sendEmail?`, `to?`

2. `fetch_data`
- 作用：只抓取并缓存数据
- 输入：`mode?`, `date?`

3. `build_report`
- 作用：基于当日采集数据生成日报
- 输入：`mode?`, `date?`
- 前置：已完成 `fetch_data` 或当日已有缓存采集文件

4. `send_email`
- 作用：发送日报邮件
- 输入：`mode?`, `date?`, `to?`
- 说明：`date` 不传时发送最新日报

5. `send_email_with_report`
- 作用：发送 Agent 传入的日报对象（无需本地 LLM）
- 输入：`mode?`, `to?`, `report(required)`, `persist?`
- 说明：适用于“外部 Agent 生成日报，本服务只负责发信”

6. `get_latest_report`
- 作用：读取最新日报
- 输入：`mode?`

7. `get_config_schema`
- 作用：读取可配置项定义（用于 Agent 动态生成配置 UI）
- 输入：无

8. `get_config`
- 作用：读取当前配置值
- 输入：`revealSensitive?`（默认 `false`，敏感值脱敏返回）

9. `set_config`
- 作用：写入配置到 `.env` 并立即刷新内存缓存
- 输入：`updates`（object，键值对）
- 约束：仅允许白名单配置键（LLM / X / Email / Schedule）

> `get_config_schema` 额外返回：
> - `items[].defaultValue`：按当前 `.env` 计算出的默认值（敏感项脱敏）
> - `minimumRequired`：最小必填配置键列表

### action 别名（后端已兼容）

- `run` / `run-daily` -> `run_daily`
- `fetch` / `collect` -> `fetch_data`
- `build` / `generate_report` -> `build_report`
- `send` / `email` -> `send_email`
- `send_with_report` / `email_with_report` -> `send_email_with_report`
- `latest` / `get_latest` -> `get_latest_report`
- `schema` / `config_schema` -> `get_config_schema`
- `settings` / `get_settings` -> `get_config`
- `configure` / `set_settings` / `update_config` -> `set_config`

## 5. 返回协议

## 成功

```json
{
  "ok": true,
  "skill": {
    "name": "x_ai_invest_daily_skill",
    "version": "1.0.0"
  },
  "action": "run_daily",
  "input": {},
  "output": {},
  "meta": {
    "startedAt": "2026-04-08T01:00:00.000Z",
    "finishedAt": "2026-04-08T01:00:10.000Z"
  }
}
```

`output` 中常见字段：
- `report`：结构化日报 JSON
- `renderedHtml`：可直接展示的日报 HTML
- `file` / `mdFile` / `emailRenderFile`：落盘路径
- `stats`：统计信息（KOL 数、抓取数、失败列表、热门话题等）

## 失败

```json
{
  "ok": false,
  "error": {
    "code": "REPORT_NOT_FOUND",
    "message": "暂无日报。"
  },
  "meta": {
    "startedAt": "2026-04-08T01:00:00.000Z",
    "finishedAt": "2026-04-08T01:00:00.100Z"
  }
}
```

常见错误码：
- `INVALID_ACTION`
- `UNSUPPORTED_ACTION`
- `COLLECTION_NOT_FOUND`
- `REPORT_NOT_FOUND`
- `SKILL_EXECUTION_ERROR`

## 6. 推荐编排方式（通用 Agent）

### 方案 A：一步到位（最简单）

直接调用 `run_daily`：

```json
{
  "action": "run_daily",
  "input": { "mode": "release", "sendEmail": false }
}
```

### 方案 B：分步可控（推荐生产）

1) `fetch_data`  
2) `build_report`  
3) 读取 `output.report` 做二次审核/风控  
4) 通过后调用 `send_email`

优点：可插入人工审核、质量检查、审批流。

### 方案 C：外部 Agent 生成日报（推荐省 token）

1) 调 `fetch_data` 拉取原始数据  
2) Agent 使用自身大模型生成 `report` JSON  
3) 调 `send_email_with_report` 发送邮件（可选落盘）

示例：

```json
{
  "action": "send_email_with_report",
  "input": {
    "mode": "release",
    "to": "demo@example.com",
    "persist": true,
    "report": {
      "date": "2026-04-08",
      "summary": "今日AI投资日报摘要",
      "coreViews": [],
      "behaviorSignals": [],
      "kolInsights": [],
      "trendingTopics": []
    }
  }
}
```

## 7. 对接建议

1. 鉴权与安全
- 当前接口默认无内置鉴权，云端部署建议在网关层增加 API Key/JWT。
- 对 `send_email` 动作增加调用白名单或审批。

5. 云端可用性
- 建议为 Skill 服务设置固定域名与证书，避免临时地址变更导致 Agent 失效。
- 建议网关配置超时 >= 120s（`run_daily` 可能耗时较长）。
- 建议配置健康探针：`GET /api/health`，失败时自动摘除实例。

2. 超时与重试
- `run_daily` 可能较慢，建议上层设置 30~120s 超时。
- 对 `SKILL_EXECUTION_ERROR` 可有限重试；对 `COLLECTION_NOT_FOUND` 按提示先 `fetch_data`。

3. 展示策略
- 优先展示 `output.renderedHtml`（与邮件模板一致）
- 若需要结构化展示，用 `output.report`。

4. 幂等
- 同一天重复执行会复用当日缓存/文件，属于“弱幂等”。

## 8. 快速验证命令

```bash
curl -s "${SKILL_BASE_URL:-http://localhost:3000}/api/skill/manifest"
```

```bash
curl -X POST "${SKILL_BASE_URL:-http://localhost:3000}/api/skill/invoke" \
  -H "Content-Type: application/json" \
  -d '{
    "action":"run_daily",
    "input":{"mode":"debug","sendEmail":false}
  }'
```

```bash
curl -X POST "${SKILL_BASE_URL:-http://localhost:3000}/api/skill/invoke" \
  -H "Content-Type: application/json" \
  -d '{
    "action":"get_config_schema",
    "input":{}
  }'
```

```bash
curl -X POST "${SKILL_BASE_URL:-http://localhost:3000}/api/skill/invoke" \
  -H "Content-Type: application/json" \
  -d '{
    "action":"get_config",
    "input":{"revealSensitive":false}
  }'
```

```bash
curl -X POST "${SKILL_BASE_URL:-http://localhost:3000}/api/skill/invoke" \
  -H "Content-Type: application/json" \
  -d '{
    "action":"set_config",
    "input":{
      "updates":{
        "X_USE_MOCK":"false",
        "LLM_MODEL":"gpt-4o-mini",
        "SCHEDULE_ENABLED":"true"
      }
    }
  }'
```

