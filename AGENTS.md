# u-bot 编码与架构规范

本文件约束所有 AI 编程助手与开发者在 `u-bot` 仓库中的代码与文档变更。总体架构、数据模型、威胁模型与分期范围（In-Scope / Deferred）以 [docs/architecture_design.md](docs/architecture_design.md) 为唯一事实来源（SSOT），本文件仅保留跨阶段不变的红线与协作约定。

---

## 1. 核心架构红线

### 1.1 三权分立执行模型（对齐 [ADR-0001](docs/adr/0001-separate-approval-and-single-use-execution-token.md)）
- **Agent 决策层（`backend/src/ubot/agents/`）**：仅决定「做什么」，输出结构化 `ActionIntent`（不自报 `RiskLevel`）。严禁直连网络设备、直写业务库或读取明文凭证。`ApproverAgent` 仅用于生成风险预审摘要（Advisory Only），**无任何放行或签发令牌权限**。
- **安全控制层（`backend/src/ubot/control/`）**：纯确定性 Python 代码（**绝不依赖 LLM 放行**），由 `PolicyEngine` 执行白名单、`KillSwitch`、风险分级校验并产出 `PolicyDecision`。`Approval` 与短时（默认 60s）一次性 HMAC-SHA256 `ExecutionToken`（绑定 `intent_sha256`）分离。
- **插件执行层（`backend/src/ubot/execution/` 与 `plugins/`）**：`ToolBus` 执行任何工具前必须双重校验 `KillSwitch` 并原子消费 `ExecutionToken`（**消费优先于执行，抛错不退还**）；写操作必须先预写 `AuditSpan(status=STARTED)`，落库失败则 **Fail-Closed** 中止执行；凭证仅由 `SecretVault` 按插件权限前缀解密注入，出参经 `Redactor` 双向脱敏后再返回并追加审计。
- **安全补充约束**：
  - 外部文本（工单评论、网页 DOM、设备日志、企微消息）统一视为不可信数据并用边界隔离，禁止拼入系统指令；
  - 每个人类用户、Agent 与插件必须拥有唯一 `Actor` 标识（`actor_id`），全程透传至 `ExecutionToken` 与 `AuditSpan`；
  - 未经白名单审核与 SHA-256 哈希锁定的外部 MCP Server 与插件默认拒绝加载；
  - `KillSwitch` 持久化于数据库，开启后立即阻断所有非 `read` 写操作；`ModelRouter` 维护每日 Token 硬上限熔断。

### 1.2 底座与插件边界
- **底座（`backend/src/ubot/`）**：仅沉淀跨场景共享的核心能力（三权分立安全内核、`PluginHost` / `ToolBus` / `SecretVault`、`SkillRegistry`、`Mini-CMDB`、`Incident Hub`、基础治理设施与 `web/` 运维控制台）。
- **业务插件（`plugins/<id>/`）**：巡检、事务中心知识库、浏览器自动化、企微通道与意图 Triage 预过滤、夜间网络设备变更（依赖设备侧原生确认回滚机制）等具体业务必须以 `ubot/v1` 独立插件交付，严禁硬编码在底座中。

---

## 2. 技术栈与编码规范

- **后端（`backend/`）**：Python 3.11+，`uv` 管理依赖；FastAPI + Uvicorn + Pydantic v2 + SQLAlchemy 2.0 + PostgreSQL（Alembic 迁移，统一锁定单一 `psycopg` v3 驱动）+ 官方 `mcp` SDK + `cryptography`。全量使用 `from __future__ import annotations` 与类型注解；异步 I/O 优先，禁止阻塞事件循环。
- **前端（`web/`）**：React + TypeScript + Vite + Tailwind CSS v4，前后端分离，通过 `/api/v1/*` 通信（**严禁引入 Vue**）。前端绝不缓存或明文回显凭证；审批页必须清晰展示 `ApproverAgent` 风险摘要与 `intent_sha256`；SSE 鉴权采用基于 `fetch` 流式读取的客户端（避免原生 `EventSource` 无法携带 `Authorization` 头）。新增或重构页面必须统一使用 `ds-*` 设计令牌与 `components/ui/*`（禁止新增旧版 `styles.css` 语义类），遵循控制台排版约束（优先用亲密性间距替代多余分隔线、数值加 `tabular-nums` 且与单位用 `&nbsp;` 绑定、行内等宽代码按 `0.9em` 校准、多行说明限宽 `40ic–44ic` 并加 `text-pretty`）。**新增或改版任何前端页面前，必须先读 [docs/frontend-design.md](docs/frontend-design.md) 并按其规范执行**（一屏布局与缩放降级、图表选型、动效补齐、字体文案、配色不改 token、截图量测交付验证）。
- **Skill 按需加载（`SkillRegistry`）**：生产环境默认仅扫描受控目录 `skills/` 与已审核 `plugins/<id>/skills/`；本机 `~/.agents/skills/` 仅作为显式开启的本地开发选项。启动时仅解析 Frontmatter（仅 `name`/`description` 必填，`tags` 默认 `[]`，`role` 默认 `executor`），严禁将全部正文一次性注入上下文；附属脚本禁止在决策层直接执行。

---

## 3. 分期演进纪律

严格按 [docs/architecture_design.md](docs/architecture_design.md) 第 6 节定义的当前里程碑 In-Scope / Deferred 边界实现，**严禁跨阶段提前堆砌未要求的功能**：
- **M0**：最小可验证底座（三权分立内核 + `Mini-CMDB`/`Incident` 最小基础表 + `SkillRegistry` + `SecretVault` + `demo-ops` 插件 + `web/` 首批 4 页；`Scheduler` 延后至 M1、`Durable Outbox` 延后至 M4、`VerifierAgent` 与 `DelegationChain` 委派校验延后至 M5）。
- **M1–M5**：依次以独立插件交付 `net-cam-inspector`（M1）、`kb-tms`（M2）、`browser-auto`（M3）、`wecom`（M4）、`net-change`（M5）。

---

## 4. 变更验收门槛

当 `backend/` 或 `web/` 目录已初始化且涉及对应代码变更时，提交前必须通过以下检查（纯文档阶段仅需检查第 3 条与链接一致性）：
1. **后端测试**：`cd backend && uv run pytest -v` 全部通过（安全控制层、Token 防篡改/防重放、凭证脱敏测试不得跳过或弱化）。
2. **前端构建与单测**：`cd web && npm run build`（含 TypeScript 类型检查）0 报错；若涉及 `web/src/lib/` 或 `web/tests/` 逻辑变更，运行 `node --experimental-strip-types --test tests/*.test.mjs` 全部通过。
3. **敏感信息检查**：严禁将 `.env`、`.vault.key`、真实内网 IP/密码/API Key、本地数据库文件提交到 Git。

---

## 5. 协作规则：边学边构建（技术导师模式）

本仓库由项目发起人通过实战系统学习 **Python、Agent、MCP、React 与企业级安全架构**。

- **适用时机**：首次实现核心模块、启动新里程碑或用户显式要求教学时，按完整教学流程推进；常规文档修订、小缺陷修复或已明确的批量任务可直接精简执行。
- **推进方式**：
  1. 先阅读 `AGENTS.md`、[README.md](README.md)、[docs/architecture_design.md](docs/architecture_design.md)、[GLOSSARY.md](GLOSSARY.md)、`docs/adr/` 及现有代码/测试；
  2. 先说明当前任务解决的问题、架构位置、涉及文件与关键取舍（为什么这样做、替代方案与代价），**先解释设计再写代码**，严禁一次生成大量难以消化的代码；
  3. 拆成小步可验证目标，每步完成后运行测试并解释结果与边界，默认使用简体中文（保留必要英文术语），拒绝过度设计；
  4. 发现理解有误时明确指出并解释，不盲目附和；核心模块完成后留 1 个可动手验证的小练习或检查题，并同步更新文档与测试。

---

## 6. 领域文档与 Issue 协作

- **领域术语与 ADR**：修改代码或文档前，先阅读 [GLOSSARY.md](GLOSSARY.md) 与 `docs/adr/` 下相关决策记录；代码中命名与文档表述必须严守术语表，不得使用其标注的避免同义词；若当前需求与既有 ADR 冲突，必须显式说明并先确认是否新增取代性 ADR。
- **GitHub Issues**：本仓库任务跟踪托管在 GitHub Issues（`wengliangsen/u-bot`），操作规范与 5 个标准 Triage 标签见 [docs/agents/issue-tracker.md](docs/agents/issue-tracker.md)。
- **Git 提交规范**：提交与推送需遵循约定式提交（英文 `type(scope)` + 中文摘要），具体作用域与推送前检查清单见 [docs/agents/git-workflow.md](docs/agents/git-workflow.md)。

---

## 7. 开发原则：做难而正确的事

> Do the hard, right thing. Reject workarounds, embrace the pain, and fix root causes. Caching, timeouts, limits, caps are a crutch until the code is fast.
>
> Push to the limits of physics. On hot paths and scale, never accept the first working result. Compute hardware limits in bandwidth, cycles, cores, or frame time, iterate hard until near them, and keep only measured gains. Leave cold bugfixes simple.

落地口径：

- **拒绝绕行**：性能或正确性问题先找根因，不拿缓存、超时、限流、上限掩盖慢与缺陷；这些手段只能在根因修好、代码本身够快之后作为工程取舍引入，并说明理由。
- **热路径逼近物理极限**：高频调用、规模增长与前端帧时间（frame time）场景不接受「能跑就行」的第一版；先算硬件上限（带宽、CPU 周期、核心数、帧预算），实测迭代逼近上限，只保留有测量数据证明的优化，无数据不宣称变快。
- **冷路径保持简单**：低频小缺陷简单修复、测试覆盖即可，不过度工程，不为冷代码做热路径级优化。
- **安全上限不是拐杖**：本文件第 1 节的安全控制（`ExecutionToken` 时效与一次性消费、每日 Token 硬上限熔断、`KillSwitch`、审批与白名单）是安全红线，不属于本节所指的性能拐杖，不得以本节为由削弱或移除。
