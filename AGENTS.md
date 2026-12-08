# u-bot — Agent Coding & Architecture Rules

`u-bot` 是面向**个人运维助手 & 企业数字员工**的统一运维底座（All-in-One Ops Core）。所有 AI 编程助手与开发者在修改本仓库代码时，必须严格遵守以下规则。

---

## 1. 核心架构红线（不可违反）

### 1.1 三权分立执行模型
- **Agent 决策层 (`backend/src/ubot/agents/`)**：只负责决定**「做什么」**，输出结构化 `ActionIntent`。严禁在决策层直连网络设备、直写业务库或读取明文凭证。
- **安全控制层 (`backend/src/ubot/control/`)**：纯确定性 Python 代码（**绝不依赖 LLM 放行**），负责决定**「能不能做」**（网段白名单、权限校验、风险分级、人工审批门禁），审核通过后签发短时一次性 HMAC `ExecutionToken`（绑定 `intent_sha256` 防篡改、防重放）。
- **插件执行层 (`backend/src/ubot/execution/` & `plugins/`)**：负责**「实际做什么」**。`ToolBus` 执行任何插件工具前必须独立核验并消费 `ExecutionToken`；凭证仅在执行层由 `SecretVault` 按插件权限前缀解密注入，出参必须经 `Redactor` 脱敏后再返回。
- **全链路审计**：所有跨层动作必须携带全局 `trace_id`，以 Append-Only 方式写入 `audit_spans`（脱敏后落库）。

### 1.2 底座 vs 插件边界
- **底座 (`src/ubot/`) 仅包含通用运维核心**：
  - 轻量资产与拓扑图谱（Mini-CMDB）
  - 运维事件与 SOP 沉淀中枢（Incident Hub）
  - 三权分立内核 & 多 Agent 编排（`ExecutorAgent` / `ApproverAgent` / `VerifierAgent`）
  - Skill 按需加载器（`SkillRegistry`，遵循 Progressive Disclosure，直接兼容 `SKILL.md`）
  - 插件宿主（`PluginHost` / `ToolBus` / 官方 MCP SDK / `SecretVault` / 调度器 / Durable Outbox）
  - React 通用运维管理壳（`web/`）
- **严禁将具体运维业务写死在底座**：网络/摄像头巡检、事务中心知识库、浏览器自动化、企微通道与报障、夜间路由器/防火墙变更等，必须以 `ubot/v1` 独立插件包形式放在 `plugins/` 或独立仓库按需安装。

---

## 2. 技术栈与编码规范

### 2.1 后端 (`backend/`)
- **语言与工具**：Python 3.11+，`uv` 管理依赖。
- **核心框架**：FastAPI + Uvicorn + Pydantic v2 + SQLAlchemy 2.0（SQLite WAL 起步，兼容 PostgreSQL）+ 官方 `mcp` SDK + `cryptography`。
- **代码风格**：全量使用 `from __future__ import annotations` 与类型注解；所有配置模型与 API Schema 使用 Pydantic v2；异步 I/O 优先，禁止阻塞事件循环。
- **高可靠约束**：定时任务必须具备**单飞防重入**与**宕机错峰不补跑**；外部通知必须走带幂等 `send_id` 的 Durable Outbox。

### 2.2 前端 (`web/`)
- **技术栈**：**React + TypeScript + Vite**（前后端完全分离，通过 `/api/v1/*` 通信；**严禁引入 Vue**）。
- **安全约束**：前端绝不缓存或明文回显任何凭证/密钥；高危操作审批页必须清晰展示 `ApproverAgent` 风险评估与 `intent_sha256`。

### 2.3 Skill 按需加载规范
- 支持扫描多目录 `SKILL.md`（全局 `~/.agents/skills/`、项目 `skills/`、插件 `plugins/*/skills/`）。
- 启动时仅索引 YAML Frontmatter（`name` / `description` / `role` / `tags`），**严禁把全部 Skill 正文一次性塞进模型上下文**；仅在显式调用或路由命中时按需加载正文，并将 `skill_id` 记入审计。

---

## 3. 分期演进纪律（小步快跑）

严格按当前所处里程碑范围实现，**严禁跨阶段一次性堆砌大量未要求的功能**：
- **M0**：`u-bot` 最小可验证底座（三权分立内核 + Mini-CMDB/Incident 基础表 + Skill 按需加载 + 1 个 Demo 插件 + React 极简验证页）
- **M1**：独立插件 `net-cam-inspector`（网络与摄像头 L1/L2 分层巡检）
- **M2**：独立插件 `kb-tms`（公司事务中心 MCP 知识库与 SOP 沉淀）
- **M3**：独立插件 `browser-auto`（Playwright 固化脚本 + AI 自主操作 + 一次性 noVNC 人工接管）
- **M4**：独立插件 `wecom`（企微告警日报 + 员工报障与轻量 Judge 过滤）
- **M5**：独立插件 `net-change`（白天审批锁定命令哈希 + 夜间确定性下发与自动回滚）

---

## 4. 变更验收门槛

每次代码提交前必须通过以下检查：
1. **后端测试**：`cd backend && uv run pytest -v` 全部通过（安全控制层、Token 防重放、凭证脱敏测试不得跳过或弱化）。
2. **前端构建**：`cd web && npm run build`（含 TypeScript 类型检查）0 报错。
3. **敏感信息检查**：严禁将 `.env`、`.vault.key`、真实内网 IP/密码/API Key、本地数据库文件提交到 Git。
