# Offwork Radar（下班归档 · 早会与待办事项进度看板）

一套自动从团队 IM 聊天与文档评论中提炼「明日早会要点」、「结构化待办清单」以及「跨日专项每日进度」的个人工作台，包含本地同步引擎与桌面/手机自适应全栈 Web 看板。

---

## 核心功能

1. **早会与待办看板**
   - 自动扫描核心工作群、@我消息、私聊与个人备忘，提炼明日早会待同步事项与结构化待办。
   - **高召回与精准降噪**：私聊、点名`@我`、`@所有人`、本人参与对话与文档评论强制保底；支持配置高噪群仅抓`@我`、角色职责边界及旁观发版/投放降噪规则（同时保留线上 Bug 排查与版本上线进度），自动过滤已当场聊完闭环的对话并避免由纯聊天图片生成冗余待办；支持全模块置顶与分类搜索。
   - 支持按分组查看、行内改分组、优先级/临近截止/个人承诺筛选、上下文原文与图片查看。
   - **已挂起状态**：未归档但暂时搁置不处理的事项/待办可一键挂起收纳，随时恢复至原分组；空分组自动收起，恢复后重新出现。
   - 四层去重保护：批量相似度去重、云端已归档/已挂起防重、近期已删除记忆、AI 进展合并。

2. **事项进度追踪（专项时间轴）**
   - 按具体专项（如平台迁移、版本迭代、年度规划等）汇总每日进展与当前剩余待办。
   - 支持 **双栏（目录 + 详情）** 与 **可折叠卡片流** 两种视图一键切换。
   - 支持记录 **负责人** 与多条带职责标签的 **沟通人**（前端、后端、教研、UI、产品、投放及自定义职责）。
   - 支持 **AI 新识别专项待确认弹窗**：同步发现新专项时，可手动确认纳入、改名、合并到已有事项或忽略。
   - 勾选完成关联待办时自动在当天时间轴记录一条「待办完成」进展；支持一键复制纯文本汇报摘要。

3. **桌面联动、定时同步与可视化模型设置**
   - **OpenAI 兼容 API / 第三方中转站优先**：默认优先使用任意 OpenAI Chat Completions 兼容接口（自定义中转站、DeepSeek、OpenAI、OpenRouter、硅基流动、通义千问等）。
   - **双端可视化配置 + 一键测通**：支持在 **桌面启动器（`offwork_app.py`）** 与 **Web 看板右上角「模型设置」** 中直接填入 Base URL、API Key、模型名与超时时间，并点击「测试连接」验证真实延迟与响应，无需手动改命令行或配置文件。
   - 支持网页端点击「同步飞书」下发同步信号，本地常驻守护进程自动接管执行并回传状态。
   - 支持 Windows 定时任务（早间开机补跑 + 工作日每 2 小时静默同步）。

---

## 目录结构

```text
.
├── analyzer.py                 # LLM + 规则混合提取器与四层去重、事项对齐核心（IM 平台无关）
├── collector.py                # 飞书信号采集（IM / 文档评论 / 群聊），对接企微等时主要改这里
├── lark_client.py              # lark-cli 命令行封装，对接企微等时替换为对应 API 客户端
├── sync_feishu.py              # 将提炼结果写入数据库 & 发送个人 IM 回执
├── run_pipeline.py             # 主流水线编排与跨进程排他锁
├── sync_watcher.py             # 本地静默后台监听守护，响应网页端手动触发同步
├── silent_sync.py              # 供定时任务调用的静默增量同步入口
├── catchup_check.py            # 开机/早间遗漏补跑检查
├── offwork_app.py              # Windows 桌面端窗口与进度启动器
├── render_web.py               # 生成本地离线备份 HTML
├── install_startup_catchup.ps1 # Windows 桌面快捷方式与计划任务注册脚本
├── config.example.json         # 配置模板（复制为 config.json 后填写）
└── webapp/                     # NestJS + React + Tailwind + Drizzle 全栈看板
    ├── shared/                 # 前后端共享 DTO 接口定义
    ├── server/                 # NestJS API 与数据库 Schema
    ├── client/                 # React 前端页面与组件
    └── schema_init.sql         # PostgreSQL 建表脚本
```

---

## 快速开始

### 1. 准备配置文件与大模型接入

```bash
cp config.example.json config.json
```

编辑 `config.json`，填入自己的用户标识、群匹配关键词及部署目标应用信息。

#### 大模型配置方式（推荐中转站或 OpenAI 兼容 API）

默认按以下优先级自动探测可用通道：**OpenAI 兼容 API / 中转站** -> **自定义网关** -> **本地 `claude` CLI（可选备用）** -> **本地规则引擎兜底**。

你可以任选下面三种方式之一完成配置：

- **方式 A：可视化界面配置（最简单，推荐）**
  - **桌面端**：运行 `python offwork_app.py`，点击右上角「**模型设置**」，选择预设或输入中转站 Base URL（如 `https://your-relay.com/v1`，请求时会自动补全 `/chat/completions`）、API Key 与模型名，点击「测试连接」验证通过后保存，配置会写入本地 `config.json`（不上传云端）。
  - **Web 端**：打开看板页面，点击右上角「**模型设置**」，即可可视化编辑、测试连通性并保存至云端数据库。页面对已存 Key 全程脱敏展示，不会明文回显；本地运行同步时始终以本机 `config.json` 或环境变量为最高优先级，云端配置仅作为未配置本机 Key 时的补充回退（适合个人自托管环境）。

- **方式 B：写入 `config.json` 的 `llm` 字段**

```json
"llm": {
  "provider": "auto",
  "api_base": "https://your-relay.com/v1",
  "api_key": "your-api-key",
  "model": "gpt-4o-mini",
  "timeout_sec": 45
}
```

- **方式 C：通过环境变量注入（适合 CI 或服务器部署）**

```bash
export OPENAI_API_BASE="https://your-relay.com/v1"
export OPENAI_API_KEY="your-api-key"
export OPENAI_MODEL="gpt-4o-mini"

# 或直接使用 DeepSeek 官方接口（未设 OPENAI_API_BASE 时自动走 DeepSeek）
export DEEPSEEK_API_KEY="your-deepseek-key"
```

> 说明：若本地安装了 `claude` CLI，也会作为备用通道（可显式将 `llm.provider` 设为 `claude_cli`）；即使未配置任何大模型，程序仍会自动降级为内置规则引擎完成基础提取，不会阻塞归档流程。

### 2. 初始化数据库与启动 Web 看板

1. 在 PostgreSQL 中执行 `webapp/schema_init.sql`（若使用普通 PostgreSQL 而非妙搭平台，按文件顶部注释去掉 `user_profile` 审计列和 RLS 策略即可）。
2. 启动 Web 服务：

```bash
cd webapp
npm install
npm run dev
```

### 3. 运行本地同步

```bash
# 仅本地采集分析并生成 dist/index.html 预览，不写库
python run_pipeline.py --hours 24 --dry-run

# 执行全量采集与云端同步
python run_pipeline.py
```

---

## 改造成企业微信或其他 IM 的建议

核心分析与前端展示层已经与具体 IM 解耦，若需要适配 **企业微信 / 钉钉 / Slack**：

1. **`lark_client.py` + `collector.py`**：把 `run_lark(...)` 替换为企业微信 API / 本地数据库读取或抓包数据源，按 `collector.py` 返回的 `signals` 字典结构组装即可：
   - `self_msgs`（个人备忘/文件传输助手）
   - `p2p_msgs`（私聊消息）
   - `group_msgs`、`mention_msgs`（核心群与 @我消息）
   - `doc_comments`（可选，在线文档未解决评论）
2. **`sync_feishu.py`**：如果你自己部署普通 PostgreSQL，可把 `run_lark(["apps", "+db-execute", ...])` 替换为 `psycopg` 直连数据库写入，并用企业微信机器人 Webhook 替换 `notify_self_im` 中的消息发送。
3. **`analyzer.py` 与 `webapp/`**：几乎无需修改，可直接复用全部提取逻辑、去重逻辑、看板交互与事项进度管理模块。
