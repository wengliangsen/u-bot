# `u-bot` — 个人运维助手 & 企业数字员工统一运维底座设计文档 (v4.1 定稿)

> [!IMPORTANT]
> **核心定位：`u-bot` = 面向“个人运维助手 + 企业数字员工”的「一切运维统一底座（All-in-One Ops Core）」**。
> - **为什么不是空壳底座（区别于 Pi）**：Pi 面向个人写代码，没有“企业设备拓扑、运维事件闭环、生产变更审批锁与团队审计台”。`u-bot` 直接在底座内置 **轻量资产拓扑（Mini-CMDB）+ 运维事件与 SOP 沉淀中枢 + 三权分立多 Agent 安全内核 + Skill 按需加载 + React 运维控制台**，既能让单个运维开箱即用大幅减负，也能直接扛住企业生产网的合规与安全要求。
> - **一切具体运维场景皆插件**：海康/大华/网络巡检、公司事务中心 MCP 知识库、浏览器自动化、企微通道与报障、夜间路由器/防火墙变更全部作为独立插件按需装卸，共享底座的资产拓扑、事件中枢与安全审计。
> - **三权分立铁律**：
>   - **Agent 决策层（Decision Plane）** 只负责决定 **「做什么」**（产出结构化 `ActionIntent`）；
>   - **安全控制层（Policy & Control Plane）** 决定 **「能不能做」**（纯确定性规则 + 人工审批门禁，签发一次性 `ExecutionToken`）；
>   - **插件执行层（Execution Plane）** 负责 **「实际做什么」**（核验 Token，注入加密凭证并执行）。

---

## 1. 底座 vs 插件的黄金边界

| 归属 | 包含模块 | 职责边界 |
| :--- | :--- | :--- |
| **`u-bot` 运维底座（Core）** | 1. **轻量资产与拓扑图谱（Mini-CMDB）**：统一管理服务器/路由器/防火墙/交换机/NVR/摄像头台账、区域、P0/P1 级别、父子拓扑依赖与凭证引用，供所有插件共享（巡检做拓扑收敛、变更算爆炸半径、报障快速定位）<br>2. **运维事件与 SOP 沉淀中枢（Incident Hub）**：统一承接各插件上报的异常事件（防抖、拓扑聚合、恢复计时），自动关联检索知识库 SOP，并在故障解决后驱动 AI 起草脱敏 SOP 草稿<br>3. **三权分立安全内核 & 多 Agent 编排**：执行 / 审批 / 检查三 Agent + 纯确定性 `PolicyEngine` + 一次性 `ExecutionToken` + 双向脱敏 + 全链路 `trace_id / audit_spans` 审计（支持个人轻量模式 / 企业严控模式切换）<br>4. **插件宿主 & Skill 按需加载器**：`ubot/v1` 插件生命周期管理（本地 Tool + 官方 MCP SDK + 独立存储 + 动态 API/UI）+ 扫描复用你现有的 `SKILL.md`（渐进式按需加载）<br>5. **高可靠基础设施**：`SecretVault` 加密凭证库、`ModelRouter` 多模型路由与断联退避、`Scheduler`（单飞防重入）、`Durable Outbox` 幂等队列<br>6. **React 运维管理台 (`web/`)**：总览、资产与凭证、事件中心、插件中心、Skill 技能库、审批中心、全链路审计回放 | 沉淀所有运维场景共用的“数据结构 + 安全护栏 + 闭环机制”，真正成为一切运维的统一底座。 |
| **独立运维插件（Plugins）** | • `ubot-plugin-net-cam-inspector`（网络与摄像头 L1/L2 分层巡检）<br>• `ubot-plugin-kb-tms`（公司事务中心 MCP 知识库与 SOP 发布）<br>• `ubot-plugin-browser-auto`（浏览器自动化 + 一次性 noVNC 人工接管）<br>• `ubot-plugin-wecom`（企微告警日报 + 员工报障与 Judge 过滤）<br>• `ubot-plugin-net-change`（夜间路由器/防火墙自动配置与回滚） | 每个具体运维能力独立打包、按需安装卸载，只负责“对接具体设备/系统并向底座回报数据或事件”，绝不与底座强耦合。 |

---

## 2. `u-bot` 微内核总体架构

```mermaid
flowchart TB
    subgraph WebShell["u-bot 前端管理壳 (React + TypeScript + Vite)"]
        W1["基础页: 插件中心 / Skill 技能库"]
        W2["基础页: 高危审批中心 / 全链路审计回放"]
        W3["基础页: 加密凭证库 / 模型与安全策略"]
        W4["动态插件挂载区 (插件声明的菜单与配置/业务视图)"]
    end

    subgraph Core["u-bot 微内核后端 (Python 3.11+ / FastAPI)"]
        subgraph Decision["1. Agent 决策层 (决定做什么)"]
            ORCH["多 Agent 编排器 (Executor / Approver / Verifier)"]
            SKILL["Skill 按需加载器 (复用现有 SKILL.md)"]
            LLM["Model Router (多模型 + 断联退避韧性)"]
        end
        subgraph Control["2. 安全控制层 (决定能不能做 / 非LLM纯代码)"]
            POL["PolicyEngine (权限 / 白名单 / 风险分级 / 时间窗)"]
            GATE["人工审批门禁 (签发一次性 HMAC ExecutionToken)"]
            RED["双向脱敏器 + Append-Only 全链路审计"]
        end
        subgraph Exec["3. 插件执行层 (负责实际做什么)"]
            HOST["PluginHost (生命周期 / 动态挂载API / 独立存储)"]
            BUS["Unified Tool Bus (本地Tool + 官方MCP SDK)"]
            VAULT["SecretVault (AES-256-GCM 运行时注入)"]
            SCHED["APScheduler (单飞防重入) + Durable Outbox"]
        end
    end

    subgraph ExtPlugins["独立可插拔业务插件生态 (按需安装)"]
        P0["M0: ubot-plugin-demo (最小验证插件)"]
        P1["M1: ubot-plugin-net-cam-inspector (巡检插件)"]
        P2["M2: ubot-plugin-kb-tms (事务中心知识库插件)"]
        P3["M3: ubot-plugin-browser-auto (浏览器插件)"]
        P4["M4: ubot-plugin-wecom (企微插件)"]
        P5["M5: ubot-plugin-net-change (夜间网络配置插件)"]
    end

    WebShell <-->|"REST / SSE"| Core
    Decision -->|"仅产出 ActionIntent"| Control
    Control -->|"签发一次性 ExecutionToken"| Exec
    HOST <--> P0
    HOST <--> P1
    HOST <--> P2
    HOST <--> P3
    HOST <--> P4
    HOST <--> P5
```

---

## 3. 插件全栈扩展契约 (`plugin.yaml` — `ubot/v1`)

为了让巡检、知识库等业务模块彻底从底座剥离、又能无缝融入底座的 API、数据库和 React 管理后台，`u-bot` 的 `plugin.yaml` 支持以下 7 项声明式扩展点：

```yaml
apiVersion: ubot/v1
id: net-cam-inspector
name: 网络与监控摄像头分层巡检
version: 0.1.0
description: 独立巡检插件，不侵入 u-bot 底座核心代码。

# 1. 权限声明（安全控制层硬校验）
permissions:
  network: ["icmp", "tcp", "snmp", "rtsp", "http_internal"]
  secrets: ["nvr_*", "snmp_*"]
  write_ops: false

# 2. 独立数据存储命名空间（插件自带表结构，不污染底座表）
storage:
  namespace: "ext_net_cam"

# 3. 外部 MCP Server 挂载（如事务中心 MCP 插件声明此处）
mcp_servers: []

# 4. 工具声明（纳入 ToolBus 与风险分级门禁）
tools:
  - name: run_batch_inspection
    entrypoint: "tools.inspector:run_batch_inspection"
    risk_level: read          # read | write_confirm | write_locked
    timeout_sec: 60

# 5. 插件自带 Skill（自动汇入底座 SkillRegistry，按需加载）
skills:
  - id: inspect-triage
    role: executor
    path: "skills/inspect_triage.md"

# 6. 定时/事件触发器（由底座调度器托管：单飞防重入、宕机不补跑）
triggers:
  - id: l1-check
    type: cron
    cron: "*/5 * * * *"
    mode: deterministic
    action: "tools.inspector:run_batch_inspection"

# 7. 可选：后端扩展 API 与前端菜单/配置表单声明
api:
  router: "api.routes:router"           # 自动挂载到 /api/v1/ext/net-cam-inspector/*
ui:
  nav_title: "巡检与告警"                # 自动注册到 React 侧边栏「插件扩展」区
  config_schema:                        # 底座自动渲染插件配置表单
    type: object
    properties:
      fail_threshold: { type: integer, default: 2, title: "连续失败告警阈值" }
```

---

## 4. 现有 Skill 按需加载（Progressive Disclosure）

- **多目录自动发现**：同时扫描你现有的全局技能目录（如 `~/.agents/skills/`）、`u-bot` 共享目录 `skills/` 以及各已装插件的 `plugins/<id>/skills/`。
- **按需加载省 Token**：
  1. 启动时仅解析 `SKILL.md` Frontmatter（`name`、`description`、`tags`、`role`），构建轻量索引目录；
  2. 运行时仅当用户显式指定或 `Orchestrator` 匹配命中时，才读取该 `SKILL.md` 正文及其附属脚本/参考文档注入对应 Agent 角色，并将本次加载的 `skill_id` 记入 `audit_spans`。
- **受三权分立约束**：Skill 仅影响决策层产出 `ActionIntent`，任何写操作仍须经过安全控制层与人工审批门禁。

---

## 5. 小步快跑分期路线（M0 → M5）

每个阶段都是**独立可验收的最小闭环**，绝不一次性堆砌无关代码：

| 阶段 | 目标 | 交付物（极简聚焦） | 验收标准 |
| :--- | :--- | :--- | :--- |
| **M0** | **`u-bot` 最小可验证底座** | 仅搭建纯粹的 `u-bot` 底座（三权分立内核 + 多 Agent 编排 + `SkillRegistry` 按需加载 + `SecretVault` + `PluginHost` + 1 个 50 行的 `demo` 验证插件）+ React 极简管理壳（**插件中心 / Skill 技能库 / 审批中心 / 全链路审计回放**） | ① 能扫描并按需加载你本机现有的 `SKILL.md`；② Demo 插件只读工具直通、写工具被安全层拦截 → React 审批中心批准 → 签发一次性 Token 执行 → 回放完整三层 `trace_id` 轨迹；③ 安全单测全绿。 |
| **M1** | **独立插件 1：巡检插件** | 新增 `plugins/net-cam-inspector/` 插件包（自带资产/巡检表、L1/L2 分层探测、告警防抖与 NVR 聚合、插件扩展 API 与页面） | 装入插件即可巡检真实内网设备与摄像头；卸载插件底座零残留。 |
| **M2** | **独立插件 2：事务中心知识库插件** | 新增 `plugins/kb-tms/` 插件包（挂载公司事务中心 MCP + 混合检索 + SOP 草稿审阅与审批发布） | 可检索事务中心文档，故障生成脱敏 SOP 草稿经审批中心终审入库。 |
| **M3** | **独立插件 3：浏览器自动化插件** | 新增 `plugins/browser-auto/`（Playwright 固化脚本 + AI 临时操作 + 一次性 noVNC 验证码/2FA 人工接管） | 跑通老旧网管/NVR 网页采集，写操作送审，遇验证码弹出人工接管页。 |
| **M4** | **独立插件 4：企微通道与报障插件** | 新增 `plugins/wecom/`（统一 5 词通道 Adapter + 企微告警日报 + 员工报障与轻量 Judge 过滤 + 事务中心建单升级） | 告警直推企微；员工报障先自助再自动建单，结单触发知识沉淀。 |
| **M5** | **独立插件 5：夜间网络设备配置插件** | 新增 `plugins/net-change/`（白天规划审批锁定命令哈希 → 夜间备份 + 回滚计时器 + 确定性下发 + 检查 Agent 拨测） | 测试路由器/防火墙夜间定时变更与模拟断联自动回滚演练通过。 |

---

## 6. `u-bot` 底座极简目录结构（M0 范围）

```text
u-bot/
├── README.md
├── backend/
│   ├── pyproject.toml                # 包名 ubot，CLI 命令 ubot
│   ├── config/
│   │   └── core.yaml                 # 模型路由、安全策略、Skill 扫描目录
│   ├── src/ubot/
│   │   ├── main.py                   # FastAPI 底座入口 + 动态挂载插件路由
│   │   ├── cli.py                    # ubot plugin / skill / secret / run
│   │   ├── agents/                   # 1. Decision Plane (Executor/Approver/Verifier + SkillRegistry + ModelRouter)
│   │   ├── control/                  # 2. Control Plane (PolicyEngine + Token + Redactor + AuditLogger)
│   │   ├── execution/                # 3. Execution Plane (PluginHost + ToolBus + MCP + SecretVault + Scheduler)
│   │   ├── ops/                      # 底座专属运维域: Mini-CMDB 资产拓扑 + Incident 事件中枢
│   │   └── db/                       # 底座核心表 (assets / incidents / traces / audit_spans / approvals / secrets / outbox)
│   ├── plugins/
│   │   └── demo-ops/                 # M0 唯一最小验证插件（后续巡检/知识库/企微等均同级独立扩展）
│   └── tests/
└── web/                              # React + TypeScript + Vite 通用管理壳
    └── src/
        ├── api/
        └── pages/                    # M0 仅 4 个基础页: Plugins / Skills / Approvals / AuditTraces
```
