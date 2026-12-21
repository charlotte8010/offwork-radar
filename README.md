# Offwork Radar（下班归档·早会与待办事项进度看板）

一套自动从团队IM聊天与文档评论中提炼“明日早会要点”“结构化待办清单”以及“跨日专项每日进度”的个人工作台，包含本地同步引擎、常驻对话式AI工作台与桌面/手机自适应全栈Web看板。

---

## 核心功能

1. **早会与待办看板**
   - 自动扫描核心工作群、`@我`消息、私聊与个人备忘，提炼明日早会待同步事项与结构化待办。
   - **高召回与精准降噪**：私聊、点名`@我`、`@所有人`、本人参与对话与文档评论强制保底；支持配置高噪群仅抓`@我`、角色职责边界及旁观发版/投放降噪规则（同时保留线上Bug排查与版本上线进度），自动过滤已当场聊完闭环的对话并避免由纯聊天图片生成冗余待办；支持全模块置顶与分类搜索。
   - 支持按分组查看、行内改分组、优先级/临近截止/个人承诺筛选、上下文原文与图片查看。
   - **已挂起状态**：未归档但暂时搁置不处理的事项/待办可一键挂起收纳，随时恢复至原分组；空分组自动收起，恢复后重新出现。
   - 四层去重保护：批量相似度去重、云端已归档/已挂起防重、近期已删除记忆、AI进展合并。

2. **事项进度追踪（主事项+子需求文件夹）**
   - 支持“主事项+子需求文件夹”两级树形结构，子需求可关联主需求待办，主需求自动汇总子需求待办。
   - 支持**双栏（整屏独立滚动目录+详情）**与**可折叠卡片流**两种视图一键切换，移动端采用独立列表→详情钻取布局。
   - 支持**飞书文档风格拖拽排序**与跨文件夹拖入/移出（支持拖拽边缘自动滚动），移动端提供排序模式。
   - 支持记录**负责人**与多条带职责标签的**沟通人**（前端、后端、教研、UI、产品、投放及自定义职责）。
   - 支持**单事项“AI扫描关联”**：填写标题与可选扫描要求，自动检索飞书聊天与现有待办并给出可编辑预览，支持快Roll重提炼。
   - 支持**AI新识别专项待确认弹窗**：同步发现新专项时，可手动确认纳入、改名、合并到已有事项或忽略。
   - **“已完结”安全锁定**：严格禁止AI建议或同步脚本将事项自动标为已完结，该状态仅允许本人手动切换。
   - 勾选完成关联待办时自动在当天时间轴记录一条“待办完成”进展；支持一键复制纯文本汇报摘要。

3. **右侧常驻AI工作台**
   - 点击看板顶部“AI工作台”，桌面端以右侧无蒙层停靠栏常驻显示，可边上下滚动编辑左侧待办边对话指挥；移动端自动切换为轻遮罩抽屉。
   - 支持口述触发**飞书全量同步**与**定向检索**（如“去飞书搜一下最近7天我和某位同事聊了什么，帮我整理成子需求和待办”），本机守护进程检索回传后自动整理为变更方案。
   - 支持多轮自然语言增改待办/早会、新建或拆分事项、补充进展日志与问答总结。
   - 所有写入操作均先展示**可逐条勾选的变更预览卡片**，点击“确认执行”后再落库，并硬性拦截删除操作与自动标完结。

4. **桌面联动、定时同步与可视化模型设置**
   - **OpenAI兼容API/第三方中转站优先**：默认优先使用任意OpenAI Chat Completions兼容接口（自定义中转站、DeepSeek、OpenAI、OpenRouter、硅基流动、通义千问等）。
   - **双端可视化配置+模型拉取+一键测通**：支持在**桌面启动器（`offwork_app.py`）**与**Web看板右上角“模型设置”**中直接填入Base URL、API Key、自定义站点列表、拉取模型列表与超时时间，并点击“测试连接”验证真实延迟与响应。
   - 支持网页端点击“同步飞书”或AI工作台指令下发信号，本地常驻守护进程自动接管执行并回传状态。
   - 支持Windows定时任务（早间开机补跑+工作日每2小时静默同步）。

---

## 目录结构

```text
.
├── analyzer.py                 # LLM+规则混合提取器与四层去重、事项对齐核心（IM平台无关）
├── collector.py                # 飞书信号采集（IM/文档评论/群聊），对接企微等时主要改这里
├── topic_scanner.py            # 单事项定向飞书+待办AI扫描与快Roll缓存
├── assistant_feishu.py         # 右侧AI工作台使用的飞书私聊/群聊/消息/云文档定向检索
├── lark_client.py              # lark-cli命令行封装，对接企微等时替换为对应API客户端
├── sync_feishu.py              # 将提炼结果写入数据库并发送个人IM回执
├── run_pipeline.py             # 主流水线编排与跨进程排他锁
├── sync_watcher.py             # 本地静默后台监听守护，响应网页端同步/扫描/工作台检索指令
├── silent_sync.py              # 供定时任务调用的静默增量同步入口
├── catchup_check.py            # 开机/早间遗漏补跑检查
├── offwork_app.py              # Windows桌面端窗口与进度启动器
├── render_web.py               # 生成本地离线备份HTML
├── install_startup_catchup.ps1 # Windows桌面快捷方式与计划任务注册脚本
├── config.example.json         # 配置模板（复制为config.json后填写）
└── webapp/                     # NestJS+React+Tailwind+Drizzle全栈看板
    ├── shared/                 # 前后端共享DTO接口定义
    ├── server/                 # NestJS API、AI工作台规划/执行服务与数据库Schema
    ├── client/                 # React前端页面与组件
    │   └── src/pages/radar/
    │       ├── index.tsx             # 看板主页面（早会、待办、筛选与顶栏）
    │       ├── TopicProgressPanel.tsx# 事项进度树形双栏/卡片流与拖拽排序
    │       ├── TopicAiScanModal.tsx  # 单事项AI扫描关联与预览编辑弹窗
    │       ├── AiWorkbenchDrawer.tsx # 右侧无蒙层常驻AI工作台停靠栏
    │       └── LlmSettingsModal.tsx  # 可视化模型与站点配置弹窗
    └── schema_init.sql         # PostgreSQL建表脚本
```

---

## 同事快速上手指南（飞书+妙搭独立部署）

> 重要提醒：本看板按个人视角设计，请务必各自新建并部署**自己独立的妙搭应用（或自建PostgreSQL）**，不要共用他人的应用ID或线上地址，否则待办与聊天数据会互相覆盖。

### 第1步：拉取代码并准备本地环境

- 确保本机已安装Python 3.10+与Node.js 20+。
- 克隆仓库后进入项目目录：

```bash
git clone https://github.com/charlotte8010/offwork-radar.git
cd offwork-radar
```

### 第2步：安装并登录你自己的飞书命令行工具（`lark-cli`）

- 安装并完成`lark-cli`授权登录（使用你自己的飞书账号身份），确认能够读取自己的IM消息与妙搭应用权限：

```bash
lark-cli auth status --json --verify
```

### 第3步：在妙搭新建个人独立应用并初始化数据库

1. 在飞书妙搭创建一个全新的全栈应用（Node.js NestJS+React模板），记录生成的应用ID（形如`app_xxxxxxxxx`）与访问地址。
2. 将本项目`webapp/`目录下的代码推送至你的妙搭应用仓库（注意先执行`npm install`与本地构建验证），并发布上线。
3. 在妙搭应用数据库（或自建PostgreSQL）中执行`webapp/schema_init.sql`完成建表。
   - 若使用普通PostgreSQL而非妙搭平台，可按`schema_init.sql`顶部注释移除`user_profile`审计列与RLS策略后执行。

### 第4步：复制并填写个人配置文件`config.json`

```bash
cp config.example.json config.json
```

编辑`config.json`，重点修改以下字段：

| 字段 | 说明 |
| --- | --- |
| `user.name` | 你的飞书姓名 |
| `user.open_id` | 你的飞书`open_id`（`ou_`开头） |
| `user.self_p2p_chat_id` | 个人备忘/给自己发消息的会话ID（`oc_`开头，可选） |
| `core_group_rules` | 你想重点关注的工作群、排除群及仅`@我`群关键词 |
| `outputs.feishu_app_id` | 你在妙搭新建的**个人独立**应用ID |
| `outputs.feishu_app_url` | 你的妙搭应用访问链接 |

### 第5步：配置大模型并启动本地同步/守护进程

1. **配置大模型**（任选一种，推荐方式A）：
   - **方式A（可视化，推荐）**：打开你的Web看板，点击右上角“模型设置”（或运行`python offwork_app.py`打开桌面端“模型设置”），选择预设或添加自定义站点，填入Base URL（如`https://your-relay.com/v1`）、API Key与模型名，点击“拉取模型”与“测试连接”通过后保存。
     - 说明：Web端已存Key全程脱敏展示，不会明文回显；本地同步脚本优先读取本机`config.json`或环境变量，未配置本机Key时才会回退读取云端配置。
   - **方式B（写入`config.json`）**：填写`llm.api_base`、`llm.api_key`、`llm.model`（或自定义网关`llm.gateway_url`+环境变量`LLM_GATEWAY_URL`）。
   - **方式C（环境变量）**：设置`OPENAI_API_BASE`、`OPENAI_API_KEY`、`OPENAI_MODEL`，或`DEEPSEEK_API_KEY`。
   - 若本地装有`claude` CLI，也会作为备用通道（可显式将`llm.provider`设为`claude_cli`）；未配置任何大模型时自动降级为内置规则引擎兜底。

2. **运行首次同步与后台监听**：

```bash
# 仅本地采集分析并生成dist/index.html预览，不写库
python run_pipeline.py --hours 24 --dry-run

# 执行全量采集并同步至你的云端看板
python run_pipeline.py

# 启动后台静默监听守护（用于响应网页端“同步飞书”“AI扫描关联”与“AI工作台”飞书检索）
python sync_watcher.py
```

3. **可选：注册Windows开机补跑与定时任务**
   - 右键使用PowerShell执行`install_startup_catchup.ps1`，即可自动创建桌面启动方式、后台常驻监听任务与工作日定时增量同步任务。

> 提示：在手机或外部打开网页时，纯看板读写、AI工作台改待办与拆事项可随时直接使用；若要触发“同步飞书”或“检索飞书聊天记录”，需要运行守护进程的电脑保持开机联网。

---

## 本地Web开发预览

```bash
cd webapp
npm install
npm run dev
```

---

## 改造成企业微信或其他IM的建议

核心分析、AI工作台与前端展示层已经与具体IM解耦，若需要适配**企业微信/钉钉/Slack**：

1. **`lark_client.py`+`collector.py`+`assistant_feishu.py`**：把`run_lark(...)`替换为目标IM的API/本地数据读取客户端，按`collector.py`返回的`signals`字典结构组装`self_msgs`、`p2p_msgs`、`group_msgs`、`mention_msgs`与可选`doc_comments`。
2. **`sync_feishu.py`+`sync_watcher.py`**：若自行部署普通PostgreSQL，可将`run_lark(["apps", "+db-execute", ...])`替换为`psycopg`直连写入，并替换`notify_self_im`的消息推送渠道。
3. **`analyzer.py`与`webapp/`**：可直接复用全部提取逻辑、去重逻辑、事项进度树、AI工作台规划/执行与前端交互。
