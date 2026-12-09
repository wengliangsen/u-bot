# `u-bot` — 个人运维助手 & 企业数字员工统一运维底座架构设计

- **文档版本**：`v4.4`
- **文档状态**：`Architecture RFC`（待进入 M0 编码前补充逐文件 DDL、API 契约与测试矩阵的 M0 Technical Spec）
- **更新日期**：`2026-12-09`
- **关联文档**：[AGENTS.md](../AGENTS.md) | [GLOSSARY.md](../GLOSSARY.md) | [ADR-0001：分离 Approval 与短时一次性 ExecutionToken](./adr/0001-separate-approval-and-single-use-execution-token.md)

---

## 1. 背景、目标与非目标（Goals & Non-Goals）

### 1.1 问题陈述与定位
日常企业运维同时存在两类痛点：个人运维需要快速自动化巡检、检索知识库与处理重复操作以减少人工值守；企业生产网则要求严格的变更审批、权限隔离与可追溯审计。现有面向个人开发的 Agent 工具（如 `Pi`，即 `pi-mono`）聚焦本地编码辅助，未内置企业设备资产拓扑、运维事件闭环、生产变更审批锁与团队审计能力。

`u-bot` 定位为**统一运维底座（Ops Core）**：底座内置跨场景共享的领域数据结构（轻量资产拓扑 `Mini-CMDB`、事件与 SOP 中枢 `Incident Hub`）、三权分立安全内核、Skill 按需加载与 `React 运维控制台（web/）`；巡检、公司事务中心（`TMS`）知识库、浏览器自动化、企业微信（企微）通道、夜间网络设备变更等具体运维场景均以独立插件按需装卸。

> **关键缩写简注**：`CMDB`（配置管理数据库）、`SOP`（标准操作规程）、`NVR`（网络硬盘录像机）、`TMS`（公司内部事务中心系统）、`P0/P1`（核心/重要资产与故障分级）。

### 1.2 核心目标（Goals）
1. **三权分立安全执行模型**：
   - **Agent 决策层（Decision Plane）** 仅负责决定**「做什么」**，产出结构化 `ActionIntent`（不直连设备、不直写业务库、不接触明文凭证）；
   - **安全控制层（Control Plane）** 负责决定**「能不能做」**（纯确定性 Python 规则 + 人工审批门禁，绝不依赖 LLM 放行），产出 `PolicyDecision` 并签发短时一次性 `ExecutionToken`；
   - **插件执行层（Execution Plane）** 负责**「实际做什么」**，通过 `ToolBus` 独立核验并原子消费 `ExecutionToken`，由 `SecretVault` 按前缀解密注入凭证，出参经 `Redactor` 脱敏后返回。
2. **底座与插件解耦**：通过声明式 `plugin.yaml`（`ubot/v1`）注册工具、Skill、定时触发器与扩展配置，新增或卸载业务场景不修改底座核心代码。
3. **分期增量交付**：从 M0 最小可验证底座起步，每阶段交付独立可验收的业务闭环。

### 1.3 非目标（Non-Goals）
- **不替代专业监控采集系统**：不替代 Zabbix / Prometheus 的秒级时序指标采集与存储，仅承接分层巡检探测与告警收敛闭环。
- **不替代企业全量 CMDB / ITSM 平台**：`Mini-CMDB` 仅维护巡检收敛、变更爆炸半径与报障定位所需的最小资产与父子拓扑字段。
- **不支持多租户 SaaS**：面向单组织或个人内网部署（单机 Docker Compose 或内网服务器），不做跨租户隔离。
- **不在同进程内实现恶意插件沙箱**：本地第一方 Python 插件属于受信任代码（详见第 3.3 节信任边界），外部不可信能力统一通过独立进程 MCP Server 隔离。

### 1.4 成功指标（Success Metrics）
- **安全闭环完整性**：M0 安全单元测试 100% 通过；Token 防篡改、防重放、过期拦截与 `KillSwitch` 阻断写操作达 100% 确定性生效。
- **审计可靠性**：所有跨层写操作在 `AuditSpan` 落库失败时 100% 执行 **Fail-Closed**（拒绝执行），审计记录与出参中零明文凭证泄露。
- **插件可维护性**：卸载业务插件后自动注销其 API 路由、调度任务与 Skill 索引，不破坏底座启动与核心流程。

---

## 2. 底座与插件的职责边界

### 2.1 底座核心模块（Core）
沉淀所有运维场景共用的数据结构、安全护栏与运行基础设施：

| 模块 | 核心职责 | 首批落地阶段 |
| :--- | :--- | :--- |
| **轻量资产与拓扑图谱（`Mini-CMDB`）** | 管理服务器、路由器、防火墙、交换机、NVR、摄像头台账、区域、P0/P1 级别、父子拓扑依赖与凭证引用，供巡检收敛、变更爆炸半径计算与报障定位复用 | M0（基础表）→ M1（页面与完整使用） |
| **运维事件与 SOP 中枢（`Incident Hub`）** | 承接各插件上报的异常事件（防抖、拓扑聚合、恢复计时），关联检索知识库 SOP，故障恢复后辅助起草脱敏 SOP 草稿 | M0（基础表）→ M1/M2（闭环） |
| **三权分立安全内核 & 多 Agent 编排** | `Orchestrator`（`ExecutorAgent` / `ApproverAgent[Advisory]` / `VerifierAgent`）、`DelegationChain`（权限交集衰减、默认 `max_delegation_depth = 2`）、唯一 `Actor` 标识；确定性 `PolicyEngine`、`Approval` 与一次性 `ExecutionToken`、不可信数据边界隔离、MCP/插件白名单与哈希锁定、`KillSwitch`、双向 `Redactor`、Append-Only `AuditSpan` | M0（核心闭环，预留 `delegation_chain` 字段）→ M5（启用 `VerifierAgent` 与委派衰减校验） |
| **插件宿主 & Skill 按需加载器** | `PluginHost`、`ToolBus`（本地 Tool + 官方 `mcp` SDK）、`SkillRegistry`（渐进式按需加载 `SKILL.md`） | M0 |
| **基础运行设施** | 最小 JWT Auth & 3 角色 RBAC（`admin / operator / viewer`）、异步 Job 状态机与 SSE 实时日志、`SecretVault`（AES-256-GCM）、`ModelRouter`（多模型 + 断联退避 + Token 预算熔断）、`Scheduler`（单飞防重入）、`Durable Outbox`、`ubot doctor` 自检 | M0（`SecretVault`/`ModelRouter`/基础 Auth/CLI）→ M1（`Scheduler`）→ M4（`Durable Outbox`） |
| **React 运维控制台（`web/`）** | 完整版含 7 个基础页：总览、资产与凭证、事件中心、插件中心、Skill 技能库、审批中心、全链路审计回放 | M0 首批交付 4 页（Plugins / Skills / Approvals / AuditTraces），其余随 M1+ 补齐 |

### 2.2 独立业务插件（Plugins）
每个具体运维能力独立打包（包名规范 `ubot-plugin-<id>`，本地目录 `plugins/<id>/`），通过声明式契约与底座交互，不修改底座核心代码：
- `ubot-plugin-demo-ops`（M0）：最小验证插件，提供 1 个只读工具与 1 个写工具验证三权分立闭环。
- `ubot-plugin-net-cam-inspector`（M1）：网络与摄像头 L1/L2 分层巡检（复用底座 `Mini-CMDB` 资产表，仅自带巡检明细/快照表）。
- `ubot-plugin-kb-tms`（M2）：公司事务中心（`TMS`）MCP 知识库检索与 SOP 审批发布。
- `ubot-plugin-browser-auto`（M3）：Playwright 固化脚本 + AI 临时操作 + 一次性 noVNC 人工接管。
- `ubot-plugin-wecom`（M4）：企业微信消息通道 Adapter、告警日报、员工报障与意图 Triage 预过滤。
- `ubot-plugin-net-change`（M5）：白天规划审批锁定命令哈希，夜间设备侧原生回滚保护下确定性下发。

---

## 3. `u-bot` 总体架构与核心安全协议

### 3.1 总体架构图

```mermaid
flowchart TB
    subgraph WebShell["React 运维控制台 (web/ — React + TypeScript + Vite)"]
        W1["M0 基础页: Plugins / Skills / Approvals / AuditTraces"]
        W2["M1+ 扩展页: 总览 / 资产与凭证 / 事件中心 / 插件配置表单"]
    end

    subgraph Core["u-bot 底座后端 (Python 3.11+ / FastAPI)"]
        subgraph Decision["1. Agent 决策层 (Decision Plane)"]
            ORCH["Orchestrator (Executor / Approver[Advisory] / Verifier)"]
            SKILL["SkillRegistry (按需加载 SKILL.md)"]
            LLM["ModelRouter (多模型 + 断联退避 + 预算熔断)"]
        end
        subgraph Control["2. 安全控制层 (Control Plane — 纯确定性代码)"]
            POL["PolicyEngine (白名单 / RiskLevel / DelegationChain / KillSwitch)"]
            GATE["Approval 门禁 (签发 60s 一次性 ExecutionToken)"]
            RED["Redactor (双向脱敏) + AuditSpan (Append-Only)"]
        end
        subgraph Exec["3. 插件执行层 (Execution Plane)"]
            HOST["PluginHost (白名单哈希校验 / 生命周期)"]
            BUS["ToolBus (唯一工具入口: 本地 Tool + 官方 MCP SDK)"]
            VAULT["SecretVault (AES-256-GCM 按前缀运行时注入)"]
        end
        subgraph OpsDomain["底座共享运维域 & 后台进程"]
            OPS["ops/: Mini-CMDB + Incident Hub"]
            WORKER["ubot-worker: Scheduler (单飞锁) + Durable Outbox"]
        end
    end

    DB[("PostgreSQL (M0: approvals / execution_tokens / audit_spans / secrets / system_flags / users / assets / incidents；M1+: jobs / outbox)")]

    subgraph ExtPlugins["独立业务插件 (plugins/<id>/)"]
        P0["M0: demo-ops"]
        P1["M1: net-cam-inspector"]
        P2["M2: kb-tms (MCP)"]
        P3["M3: browser-auto"]
        P4["M4: wecom"]
        P5["M5: net-change"]
    end

    WebShell <-->|"REST / Fetch SSE (JWT + RBAC)"| Core
    ORCH -->|"仅产出 ActionIntent"| POL
    WORKER -->|"定时任务作为 Intent Producer"| POL
    POL -->|"PolicyDecision (ALLOW / REQUIRE_APPROVAL / DENY)"| GATE
    GATE -->|"签发一次性 ExecutionToken"| BUS
    BUS <-->|"按前缀解密凭证"| VAULT
    BUS <--> HOST
    HOST <--> P0
    HOST <--> P1
    HOST <--> P2
    HOST <--> P3
    HOST <--> P4
    HOST <--> P5
    BUS -->|"原始出参脱敏"| RED
    RED -->|"脱敏结果回流"| ORCH
    RED -->|"写入 AuditSpan"| DB
    GATE <--> DB
    OPS <--> DB
    WORKER <--> DB
```

### 3.2 三权分立执行与审批挂起/恢复时序

```mermaid
sequenceDiagram
    participant U as 人类运维 / 前端
    participant A as 应用编排入口 (App)
    participant D as 决策层 (Orchestrator)
    participant C as 安全控制层 (PolicyEngine & Approval)
    participant DB as PostgreSQL
    participant E as 执行层 (ToolBus & SecretVault)

    U->>A: 发起运维请求 (trace_id)
    A->>D: 解析意图并规划动作
    D-->>A: 返回 ActionIntent (不含风险自报)
    A->>C: 评估 ActionIntent
    C->>DB: 校验 KillSwitch 与白名单 / 计算 intent_sha256
    alt RiskLevel == read 且策略允许
        C->>DB: 签发短时一次性 ExecutionToken (TTL=60s)
        C-->>A: PolicyDecision(ALLOW, ExecutionToken)
    else RiskLevel == write_confirm (即时人工审批)
        C->>DB: 创建 Approval (PENDING, intent_sha256)
        C-->>A: PolicyDecision(REQUIRE_APPROVAL, approval_id)
        A-->>U: 挂起等待人工终审（可附 ApproverAgent 风险摘要）
        U->>A: 审批中心批准 (审批人 actor_id)
        A->>C: 确认批准并请求换票
        C->>DB: 更新 Approval (APPROVED → TOKEN_ISSUED)，签发 60s ExecutionToken
        C-->>A: 返回 ExecutionToken
    else RiskLevel == write_locked (跨时段锁定，如 M5 夜间变更)
        C->>DB: 创建 Approval (PENDING, intent_sha256, 允许时间窗)
        C-->>A: PolicyDecision(REQUIRE_APPROVAL, approval_id)
        U->>C: 白天批准，仅落库 Approval(APPROVED)，暂不签发 Token
        Note over U,C: 夜间到达时间窗时，由 ubot-worker 凭 Approval 向控制层实时换取 60s Token
    end
    A->>E: 携带 ExecutionToken 调用 ToolBus
    E->>DB: 校验 KillSwitch + 原子消费 Token（消费优先于执行，抛错不退还）
    E->>DB: 预写 AuditSpan(status=STARTED)（写操作落库失败则 Fail-Closed 中止执行）
    E->>E: SecretVault 按前缀解密注入凭证 → 执行插件工具
    E->>E: Redactor 脱敏原始出参
    E->>DB: 追加 AuditSpan(status=COMPLETED / FAILED)
    E-->>A: 返回脱敏结果
    A-->>U: 返回结果与 trace_id 回放链接
```

### 3.3 核心安全原语与信任边界（对齐 ADR-0001）
1. **`ActionIntent` 与 `intent_sha256`**：
   - 核心字段：`intent_id`、`trace_id`、`actor_id`、`plugin_id`、`tool_name`、`arguments`（以及面向 M5 预留的可选 `delegation_chain`）。决策层不自报 `RiskLevel`，由 `PolicyEngine` 从受信任工具注册表查表判定。
   - `intent_sha256` 对规范化序列化（Canonical JSON）后的 `{plugin_id, tool_name, arguments, actor_id}` 计算 SHA-256，防止签发后篡改参数。
2. **`Approval` 与 `ExecutionToken` 分离（详见 [ADR-0001](./adr/0001-separate-approval-and-single-use-execution-token.md)）**：
   - `Approval` 绑定 `intent_sha256`、允许执行时间窗与批复人，状态机为 `PENDING → APPROVED → TOKEN_ISSUED / REJECTED / EXPIRED`，可跨时段有效并支持随时撤销。
   - `ExecutionToken` 仅在执行当下实时签发（HMAC-SHA256，默认 TTL `60s`，每张 `Approval` 最多签发 1 枚）。`ToolBus` 执行前必须以数据库原子操作标记 Token 已消费，**消费优先于工具执行，抛错不退还**。
3. **写操作审计 Fail-Closed 与 `KillSwitch` 双重校验**：
   - 写操作在 `ToolBus` 消费 Token 后、**实际调用工具前**必须先成功落库 `AuditSpan(status=STARTED)`，若数据库不可用则直接中止执行（Fail-Closed），避免副作用已发生却无审计记录。
   - `KillSwitch` 状态持久化于 PostgreSQL，开启后在 `PolicyEngine` 评估与 `ToolBus` 执行前双重拦截所有非 `read` 操作，并向在途写任务发送取消信号。
4. **`SecretVault` 与 `Redactor`**：
   - 密文采用 `AES-256-GCM` 认证加密（每条密文使用随机唯一 Nonce，并将 `secret_key` 绑定为认证附加数据防密文替换）；主密钥（KEK）通过环境变量或权限收紧的 `.vault.key` 外部注入，不入库、不进 Git。
   - `Redactor` 在「出参返回决策层前」与「`AuditSpan` 落库前」执行双向脱敏；同时将其定位为纵深防御，配合只读工具出网目标白名单防止侧信道外泄。
5. **多 Agent 角色与 `DelegationChain`**：
   - `ApproverAgent` 仅用于生成风险预审摘要（Advisory Only），**无任何放行或签发 Token 权限**。
   - M0 仅保留单 Agent 执行闭环并在 `ActionIntent` 预留可选 `delegation_chain` 字段；多 Agent 委派权限交集收窄与 `max_delegation_depth = 2` 硬限制在 M5 引入多 Agent 协作时启用。
   - 外部文本（工单评论、网页 DOM、设备日志、企微消息）统一以结构化边界标签隔离，禁止拼入系统指令。
6. **插件安全信任边界**：
   - **本地第一方 Python 插件（`plugins/<id>/`）**：属于受信任代码，依赖管理员代码审计与 `core.yaml` 中的版本/SHA-256 哈希白名单锁定；三权分立内核防护的核心威胁是 **LLM 幻觉与 Prompt Injection 越权调用**，而非恶意插件同进程内存逃逸。
   - **外部或不可信能力**：统一通过独立进程 **MCP Server**（`stdio` / `streamable-http`）挂载，由子进程环境变量隔离（禁止透传底座 `.env` 与 `.vault.key`）提供进程级边界。

---

## 4. 插件扩展契约（`plugin.yaml` — `ubot/v1`）

```yaml
apiVersion: ubot/v1
id: net-cam-inspector
name: 网络与监控摄像头分层巡检
version: 0.1.0
description: 独立巡检插件，复用底座 Mini-CMDB 资产表并上报事件。

# 1. 权限声明（安全控制层硬校验）
permissions:
  network: ["icmp", "tcp", "snmp", "rtsp", "http_internal"]  # http_internal 仅限 core.yaml 配置的内网 CIDR 白名单
  secrets: ["nvr_*", "snmp_*"]                                # 仅允许按前缀引用 SecretVault 键名
  write_ops: false

# 2. 独立数据存储命名空间（采用统一表前缀 ext_<id>_*，与底座表隔离）
storage:
  namespace: "ext_net_cam"

# 3. 外部 MCP Server 挂载（按需声明，须匹配 core.yaml 白名单哈希）
mcp_servers: []
  # 示例：
  # - id: tms-mcp
  #   transport: stdio                 # stdio | streamable-http
  #   command: ["uvx", "tms-mcp-server"]
  #   sha256: "<locked-hash>"
  #   default_risk_level: read

# 4. 工具声明（纳入 ToolBus 与 RiskLevel 门禁）
tools:
  - name: run_batch_inspection
    entrypoint: "tools.inspector:run_batch_inspection"
    risk_level: read                   # read | write_confirm | write_locked
    timeout_sec: 60

# 5. 插件自带 Skill（自动汇入 SkillRegistry，按需加载）
skills:
  - id: inspect-triage
    role: executor                     # executor | approver | verifier
    path: "skills/inspect_triage.md"

# 6. 定时/事件触发器（由独立 ubot-worker 调度，作为 Intent Producer 经 PolicyEngine 签发 Token）
triggers:
  - id: l1-check
    type: cron
    cron: "*/5 * * * *"
    mode: deterministic                # deterministic | agent
    tool: "run_batch_inspection"       # 必须绑定已注册的 tool_name，禁止直调 Python 路径

# 7. 可选：后端只读/提单 API 与前端配置表单声明
api:
  router: "api.routes:router"          # 自动挂载到 /api/v1/ext/net-cam-inspector/*（强制注入 Auth/RBAC/KillSwitch）
ui:
  nav_title: "巡检与告警"
  config_schema:                       # 仅存非敏感参数；凭证类字段必须使用 format: "secret-ref"
    type: object
    properties:
      fail_threshold: { type: integer, default: 2, title: "连续失败告警阈值" }
```

### 4.1 关键契约约束
| 字段 | 必填 | 约束与语义说明 |
| :--- | :--- | :--- |
| `id` / `version` | 是 | `id` 为小写字母/数字/连字符标识；启动时与 `core.yaml` 白名单及清单/源码哈希比对，未放行拒绝加载 |
| `tools[].risk_level` | 是 | `read`（只读直通，仍须签发 Token 并审计）；`write_confirm`（需人工审批后即时换票执行）；`write_locked`（白天审批锁定 `intent_sha256` 与时间窗，供 M5 夜间到达时间窗后再换票下发） |
| `storage.namespace` | 否 | 初期采用统一表名前缀（`ext_<id>_*`）与底座表隔离（按需再演进独立 Schema）；底座与插件表之间**禁止强外键**（采用软引用 ID + 快照） |
| `triggers[].tool` | 否 | 必须引用本插件已注册的 `tool_name`；调度器以系统 `actor_id`（`system:scheduler:<plugin_id>`）向 `PolicyEngine` 提交标准 `ActionIntent`，受 `KillSwitch` 与审计统一约束 |
| `api.router` | 否 | M0 不开放动态路由挂载（交互统一收口到 `ToolBus` 与底座 API）；M1+ 按需启用时强制挂接底座 Auth/RBAC/`KillSwitch` 中间件，**仅允许只读查询或提交标准 `ActionIntent`** |
| `ui.config_schema` | 否 | 仅保存非敏感配置；任何密钥/Token 配置项必须声明 `format: "secret-ref"`，仅存储 `SecretVault` 键名 |

---

## 5. `Skill` 按需加载规范（Progressive Disclosure）

- **受控目录发现**：
  - 生产环境默认**仅扫描受控目录**：项目共享目录 `skills/` 与已审核插件目录 `plugins/<id>/skills/`（同时兼容目录扫描 `SKILL.md` 与 `plugin.yaml` 中 `skills[].path` 显式路径）。
  - 用户本机全局目录（如 `~/.agents/skills/`）仅作为 `core.yaml` 中显式开启的**本地开发选项**（默认关闭），避免未审计个人技能混入生产环境。
  - 同名 Skill 覆盖优先级：`插件目录 < 项目共享 skills/ < 显式指定 ID`。
- **渐进式加载与兼容性**：
  1. 启动时仅解析 Frontmatter 构建轻量索引；兼容通用 `SKILL.md` 格式（仅 `name`、`description` 必填，`tags` 默认 `[]`，`role` 默认 `executor`）。
  2. 运行时仅当用户显式指定或 `Orchestrator` 将索引提供给模型匹配命中时，才读取正文并注入对应 Agent 角色，同时将 `skill_id` 记入 `AuditSpan`。
- **安全边界**：
  - 读取附属参考文档时强制执行 `realpath` 边界校验，防止路径穿越。
  - 附属脚本**禁止在决策层直接执行**，必须纳入白名单/SHA-256 哈希校验并通过受控插件工具调用；任何 Skill 仅影响决策层产出 `ActionIntent`，不拥有放行权。

---

## 6. 分期演进路线（M0 → M5）

按阶段增量交付，每阶段形成独立可验收闭环：

| 阶段 | 目标 | 交付物 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **M0** | **`u-bot` 最小可验证底座** | **In-Scope**：三权分立安全内核（对齐 ADR-0001）+ `Orchestrator`（支持无 Key 的 Mock/Deterministic Provider）+ `SkillRegistry` + `SecretVault` + `PluginHost`/`ToolBus` + `Mini-CMDB`/`Incident` 最小基础表 + 1 个 `demo-ops` 验证插件（1 只读 + 1 写工具）+ `React 运维控制台（web/）` 首批 4 页（Plugins / Skills / Approvals / AuditTraces）。<br>**Deferred**：`Scheduler`（M1）、完整 CMDB/事件页（M1）、`Durable Outbox`（M4）、`VerifierAgent` 实战（M5）。 | ① 扫描并按需加载 `skills/`（及本地开启时的 `~/.agents/skills/`）中的 `SKILL.md`；② `demo-ops` 只读工具直通、写工具被拦截生成 `Approval` → 审批页批准 → 签发 60s 一次性 `ExecutionToken` → 执行并回放完整 `trace_id`；③ M0 安全单测矩阵全部通过。 |
| **M1** | **巡检插件 `net-cam-inspector`** | 新增 `plugins/net-cam-inspector/`（**复用底座 `Mini-CMDB` 资产表**，自带巡检明细/快照表、L1 基础连通/端口探测 + L2 SNMP/RTSP 深度探测、告警防抖与 NVR 聚合）+ 启用独立 `ubot-worker` 调度器 | 装入插件可巡检真实内网设备与摄像头；卸载后自动注销路由、调度任务与 Skill 索引（业务 Schema 按保留/清理策略处理，底座不可变审计日志永久保留）。 |
| **M2** | **知识库插件 `kb-tms`** | 新增 `plugins/kb-tms/`（挂载公司事务中心 `TMS` 独立进程 MCP Server + 混合检索 + 故障 SOP 草稿审阅与审批发布） | 可检索事务中心文档，故障恢复后生成脱敏 SOP 草稿经审批中心终审入库。 |
| **M3** | **浏览器自动化插件 `browser-auto`** | 新增 `plugins/browser-auto/`（Playwright 固化脚本 + AI 临时操作 + 一次性 noVNC 验证码/2FA 人工接管 + 并发会话池与空闲回收 TTL） | 跑通老旧网管/NVR 网页采集，写操作送审，遇验证码弹出一次性人工接管页。 |
| **M4** | **企微通道与报障插件 `wecom`** | 新增 `plugins/wecom/`（统一消息通道 Adapter：收/发/回执/富文本/交互卡片 + 告警日报 + 员工报障与基于规则/低成本模型的 Triage 预过滤 + 事务中心建单升级）+ 启用 `Durable Outbox` | 告警经幂等 Outbox 推送企微；员工报障先自助排查再自动建单，结单触发 SOP 沉淀。 |
| **M5** | **夜间网络变更插件 `net-change`** | 新增 `plugins/net-change/`（白天审批锁定 `intent_sha256` 与时间窗 → 夜间配置备份 + **设备侧原生确认回滚计时器** + 确定性下发 + **纯确定性探针拨测** + `VerifierAgent` 失败根因分析） | 支持 Cisco `configure confirm` / Juniper `commit confirmed` / 华为 `commit trial` 等原生回滚机制，模拟管理面断联自动回滚演练通过。 |

---

## 7. M0 目录结构、技术栈锁定与测试矩阵

### 7.1 目录结构（M0 范围）

```text
u-bot/
├── README.md
├── AGENTS.md
├── GLOSSARY.md
├── skills/                           # 项目受控共享 Skill 目录
├── plugins/
│   └── demo-ops/                     # M0 最小验证插件（后续巡检/知识库/企微等同级扩展）
├── backend/
│   ├── pyproject.toml                # 包名 ubot，CLI 命令 ubot
│   ├── config/
│   │   └── core.yaml                 # 模型路由、安全策略、白名单哈希、Skill 扫描目录
│   ├── src/ubot/
│   │   ├── main.py                   # FastAPI 底座入口
│   │   ├── cli.py                    # ubot plugin / skill / secret / run / doctor
│   │   ├── agents/                   # 1. Decision Plane (Orchestrator / SkillRegistry / ModelRouter)
│   │   ├── control/                  # 2. Control Plane (PolicyEngine / Approval / Token / KillSwitch / Redactor / Audit)
│   │   ├── execution/                # 3. Execution Plane (PluginHost / ToolBus / MCP / SecretVault)
│   │   ├── ops/                      # 底座共享运维域: Mini-CMDB + Incident Hub（M0 仅最小基础表）
│   │   └── db/                       # PostgreSQL + SQLAlchemy 2.0 + Alembic
│   │                                 # M0 表: approvals / execution_tokens / audit_spans / secrets / system_flags / users / assets / incidents
│   │                                 # （Scheduler/ubot-worker 与 jobs 延后至 M1+；outbox 延后至 M4）
│   └── tests/
└── web/                              # React 运维控制台 (React + TypeScript + Vite)
    └── src/
        ├── api/
        └── pages/                    # M0 首批 4 页: Plugins / Skills / Approvals / AuditTraces
```

### 7.2 关键技术栈约定
- **PostgreSQL 驱动与测试抽象**：统一使用单一 `psycopg` v3 驱动同时服务异步运行时与 Alembic 迁移；M0 早期单测按 `ADR-0001` 通过 `Protocol` + 内存仓储快速验证，集成测试对接本地 PostgreSQL。
- **调度与单飞**：M1 起将定时调度运行于独立单进程 `ubot-worker`（基于 APScheduler 3.x 单实例防重入），单机部署无需额外分布式锁；后续若演进多副本部署，再补齐 PostgreSQL Advisory Lock。
- **SSE 实时日志鉴权**：因浏览器原生 `EventSource` 无法携带 `Authorization` 请求头，前端采用基于 `fetch` 流式读取的 SSE 客户端（或一次性 SSE Ticket）；单机初期通过数据库游标读取任务日志，多副本演进时再引入 PostgreSQL `LISTEN/NOTIFY`。
- **`ModelRouter` 选型**：初期采用 OpenAI-compatible SDK + 轻量退避重试与每日 Token 计数器，后续按多厂商需求演进至 `LiteLLM`。

### 7.3 M0 核心安全验证目标
详细测试用例矩阵与逐文件 DDL/API 契约将在 `M0 Technical Spec` 中展开，M0 验收必须覆盖：只读直通与审计、写操作审批闭环、Token 防篡改/防重放/过期拦截、插件权限边界、`KillSwitch` 急停阻断写操作、双向脱敏验证，以及 `SkillRegistry` 渐进加载与审计记录。

---

## 8. 备选方案与关键权衡（Alternatives Considered）

| 决策维度 | 采纳方案 | 否决方案 | 权衡与取舍理由 |
| :--- | :--- | :--- | :--- |
| **插件隔离模式** | 本地第一方插件同进程 + 哈希白名单；外部能力独立进程 MCP Server | 全插件容器/子进程强制隔离 | 个人与小团队运维初期全容器化运维/调试成本过高；用 MCP 隔离外部不可信能力、用白名单与三权分立防 LLM 越权，在安全性与落地效率间取得平衡 |
| **数据库选型** | PostgreSQL（Alembic 迁移，M0 早期单测支持内存 `Protocol`） | 纯 SQLite | 生产环境需并发原子消费 Token、Advisory Lock、`JSONB` 审计检索及 M2 `pgvector` 向量能力；单测通过仓储抽象保持零依赖快跑 |
| **调度与异步任务** | 独立 `ubot-worker`（APScheduler 3.x + PG Advisory Lock + Outbox 表） | Celery + Redis / Temporal | 避免在底座初期引入 Redis / RabbitMQ 等额外有状态中间件，降低个人与企业内网部署门槛 |
| **多 Agent 编排** | 底座自研轻量确定性状态机 + 三权分立控制层 | 直接强绑定 LangGraph / ADK | 安全控制层必须保持 100% 透明确定性代码，避免框架黑盒升级破坏审计与审批门禁契约 |
| **执行授权凭证** | `Approval`（长时可撤销）+ `ExecutionToken`（60s 一次性 HMAC） | 审批通过直接签发长时无状态 JWT / mTLS | 见 [ADR-0001](./adr/0001-separate-approval-and-single-use-execution-token.md)：长时 JWT 无法在 TTL 内防重放，且难以兼顾 M5 夜间延迟执行与 `KillSwitch` 即时失效 |

---

## 9. 风险、威胁模型与故障回滚策略（Risks & Mitigations）

### 9.1 威胁模型（参考 OWASP Agentic Top 10）
| 威胁面 | 攻击路径 | 缓解措施 |
| :--- | :--- | :--- |
| **间接 Prompt Injection** | 恶意工单/日志/网页内容诱导 LLM 发起高危写操作或外泄数据 | 外部文本 XML 边界隔离；写操作强制经确定性 `PolicyEngine` 与人工审批；只读工具受内网 CIDR 出网白名单约束 |
| **Token 重放与参数篡改** | 截取或并发重放已批准的 `ExecutionToken`，或修改调用参数 | `intent_sha256` 绑定完整 Canonical 参数；DB 原子 `UPDATE` 消费优先于执行，抛错不退还 |
| **供应链与 Skill 投毒** | 加载未审计第三方插件、MCP Server 或本机个人目录 Skill | 生产环境默认关闭 `~/.agents/skills/` 扫描；插件/MCP/Skill 纳入白名单与 SHA-256 哈希锁定；附属脚本禁止决策层直接执行 |
| **凭证泄露** | 日志/LLM 上下文/插件配置明文泄露密钥 | `SecretVault` 外部注入 KEK + AES-256-GCM 唯一 Nonce + AAD；`Redactor` 双向脱敏；`config_schema` 强制 `secret-ref` |

### 9.2 故障模式与恢复策略
- **审计落库失败（PostgreSQL 短暂不可用）**：写操作在执行前预写 `AuditSpan(status=STARTED)` 失败时强制 **Fail-Closed** 中止执行；只读巡检允许降级记录本地错误日志并告警。
- **告警风暴击穿 Token 预算**：`ModelRouter` 触发每日 Token 硬上限熔断时，暂停非必要的 LLM 自主研判与富化任务，而 `mode: deterministic` 的定时巡检、告警推送与确定性工具照常运行，保证核心运维闭环不中断。
- **`Durable Outbox` 投递失败（M4 启用）**：维护 `pending → sending → sent | dead_letter` 状态机，携带幂等 `send_id` 指数退避重试，超限转入 `dead_letter` 并在控制台告警。
- **审批超时与 `KillSwitch` 恢复**：`Approval` 超时自动转 `EXPIRED`；`KillSwitch` 开启后立即阻断新写请求并向在途写任务发取消信号，仅允许 `admin` 角色在控制台审计确认后解除。
- **夜间网络变更断联**：不依赖外部计时器回滚，强制启用设备侧原生自动回滚机制，若确定性拨测失败或管理面失联，设备到期自动恢复变更前配置。

### 9.3 容量与配额约束
- **Agent 循环上限**：默认单任务最大步数 `max_steps = 10`，防止异常重试死循环。
- **数据库存储治理**：`audit_spans` 与 M1 巡检明细表初期使用单表加 `(created_at, trace_id)` 复合索引即可满足单组织长期运行需求，数据量增长后再按需演进按月分区与冷归档。
- **M3 浏览器资源上限**：限制 Playwright + noVNC 最大并发会话数（默认 2–4 个），单会话空闲 10 分钟自动回收并配置容器内存硬限额，防止宿主机 OOM。
