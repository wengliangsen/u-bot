# `u-bot` M0 最小可验证底座实施规格（M0.1 → M0.4）

- **所属里程碑**：`M0`（最小可验证底座）
- **文档状态**：`Ready for Implementation`
- **更新日期**：`2026-12-14`
- **上位基线**：[architecture_design.md](../architecture_design.md)（v4.4） | [AGENTS.md](../../AGENTS.md) | [GLOSSARY.md](../../GLOSSARY.md) | [ADR-0001](../adr/0001-separate-approval-and-single-use-execution-token.md)

---

## 1. 背景、方案与范围锁定

### 1.1 问题陈述（Problem Statement）
个人运维与企业内网运维面临两难：日常跨系统巡检、排障与配置操作重复繁琐，现有面向本地编码的个人 Agent 工具缺少企业设备资产基础模型、变更审批门禁与审计追溯能力；而如果直接把大模型接入生产设备与业务系统，模型幻觉、间接 Prompt Injection 诱导或明文凭证泄露都可能导致未经授权的写操作。

在接入具体运维插件（巡检、事务中心知识库、浏览器自动化、企微通道、夜间网络变更）之前，必须先验证一套最小但完整的「三权分立安全底座」能在真实前后端闭环中稳定工作：确保 AI 决策层永远无法绕过确定性策略与人工审批，确保执行令牌不可篡改、不可重放，确保明文凭证永不进入模型上下文或审计记录，并确保已有技能文档可以按需加载而不污染上下文。

### 1.2 解决方案（Solution）
构建 `u-bot` M0 最小可验证底座，将运维自动化硬性拆分为三层，并通过 React 运维控制台与最小验证插件 `demo-ops` 跑通端到端闭环：
1. **决策层（Decision Plane）**：由 `Orchestrator` 结合 `SkillRegistry`（按需加载 `SKILL.md`）与 `ModelRouter` 产出原子 `ActionIntent`（不自报风险等级、不接触明文凭证）；`ApproverAgent` 仅生成风险预审摘要（Advisory Only），无任何放行权限。
2. **安全控制层（Control Plane）**：由纯确定性的 `PolicyEngine` 结合持久化 `KillSwitch`、插件白名单与风险注册表给出 `PolicyDecision`（`ALLOW` / `REQUIRE_APPROVAL` / `DENY`）；写操作挂起为 `Approval`，经人类管理员审批后才签发短时（60s）一次性 HMAC-SHA256 `ExecutionToken`（对齐 ADR-0001）。
3. **插件执行层（Execution Plane）**：`ToolBus` 作为唯一工具入口，执行前双重校验 `KillSwitch`、原子消费 `ExecutionToken`（消费优先于执行，抛错不退还），写操作先预写 `AuditSpan(status=STARTED)`（落库失败即 Fail-Closed 中止），再由 `SecretVault` 按插件声明前缀解密注入凭证执行工具，出参经 `Redactor` 双向脱敏后返回并追加审计。
4. **运维控制台与验证插件**：提供 `Plugins`、`Skills`、`Approvals`、`AuditTraces` 四个基础页及顶栏 `KillSwitch` 开关，配合内置 `demo-ops` 插件完成端到端直观验证。

### 1.3 范围锁定（In-Scope vs Deferred）
- **In-Scope（M0 必须交付）**：
  - 三权分立安全内核：`ActionIntent`、`PolicyEngine`、`PolicyDecision`、`Approval`、`ExecutionToken`、`KillSwitch`、`Redactor`、`AuditSpan`、`ToolBus`；
  - PostgreSQL 持久化（SQLAlchemy 2.0 + `psycopg` v3 + Alembic，8 张最小基础表，含 `Mini-CMDB` / `Incident` 最小表）；
  - `SecretVault`（AES-256-GCM 外部 KEK 注入）、`PluginHost`（白名单 + SHA-256 哈希校验）与 1 个 `plugins/demo-ops/` 验证插件；
  - `SkillRegistry`（按需加载 `SKILL.md`）、`Orchestrator`（支持无 Key 的 Mock/Deterministic Provider）与基础 `ModelRouter`；
  - 最小 JWT Auth & 3 角色 RBAC（`admin / operator / viewer`）、FastAPI `/api/v1/*` 路由、`ubot` CLI；
  - `web/`（React + TypeScript + Vite）首批 4 页：`Plugins`、`Skills`、`Approvals`、`AuditTraces`。
- **Deferred（严禁在 M0 提前实现）**：
  - `Scheduler` / `ubot-worker`、`jobs` 表、完整资产/事件页面与插件动态路由 `api.router` → **M1**；
  - `pgvector` 与事务中心 MCP 检索 → **M2**；
  - Playwright / noVNC → **M3**；
  - `Durable Outbox` 与 `outbox` 表 → **M4**；
  - `VerifierAgent` 与 `DelegationChain` 委派交集衰减校验（M0 仅在 `ActionIntent` 预留可选字段）→ **M5**；
  - 多租户 SaaS 隔离、同进程恶意插件内存沙箱、替代 Zabbix/Prometheus 监控采集或全量企业 CMDB。

---

## 2. 行为验收标准：用户故事清单（33 条 User Stories）

### 身份认证、角色权限与急停控制
1. 作为系统管理员（`admin`），我希望使用用户名和密码登录运维控制台并获取携带 `actor_id` 与角色的认证令牌，以便系统在全链路中准确归属每一次操作主体。
2. 作为只读查看者（`viewer`），我希望能够查看插件列表、Skill 索引、审批单列表、审计轨迹和当前 `KillSwitch` 状态，但无法发起工具执行、审批操作或切换急停开关，以便安全查阅运维态势而不引入误操作风险。
3. 作为运维操作员（`operator`），我希望能够发起运维意图执行（包括只读工具与需要送审的写工具），但无法自行批准高危审批单或解除 `KillSwitch`，以便落实操作与审批职责分离。
4. 作为系统管理员（`admin`），我希望能够在控制台顶栏一键开启或解除全局 `KillSwitch` 并填写原因，以便在发现异常行为时立即将系统切入全只读保护模式并留痕。
5. 作为安全负责人，我希望在 `KillSwitch` 开启期间，所有非 `read` 风险等级的 `ActionIntent` 无论处于策略评估阶段还是已持有未消费的 `ExecutionToken`，都会被立即拒绝，而 `read` 类只读排查工具仍可正常执行，以便在止血的同时保留故障排查能力。

### 三权分立与只读/写操作闭环
6. 作为运维操作员，我希望调用 `demo-ops` 插件的只读工具（`ping_asset`）时，系统自动完成策略评估、签发一次性 `ExecutionToken`、执行工具并直接返回结果，以便低风险排查无需人工干预。
7. 作为运维操作员，我希望调用 `demo-ops` 插件的写操作工具（`restart_demo_service`）时，系统不会直接执行，而是返回等待审批状态并给出 `approval_id` 与 `intent_sha256`，以便高危动作必须经过人工把关。
8. 作为安全负责人，我希望决策层产出的 `ActionIntent` 不能自行声明 `RiskLevel`，风险等级只能由 `PolicyEngine` 从受信任的插件工具注册表中查表判定，以便防止模型幻觉或 Prompt Injection 通过伪报低风险绕过审批。
9. 作为系统管理员，我希望在审批中心看到每条待审批 `Approval` 的请求主体 `actor_id`、目标插件与工具、完整调用参数、`intent_sha256` 以及 `ApproverAgent` 生成的风险预审摘要，以便在批准前充分核对变更意图。
10. 作为安全负责人，我希望 `ApproverAgent` 只能输出风险预审摘要文本，系统架构上完全不存在由 LLM 自动批准 `Approval` 或签发 `ExecutionToken` 的接口，以便保证放行权 100% 掌握在确定性规则与人类审批人手中。
11. 作为系统管理员，我希望在审批中心点击「批准」后，系统将 `Approval` 状态推进为已批准并签发一枚 60 秒有效的一次性 `ExecutionToken`，随即经 `ToolBus` 执行工具并返回脱敏后的执行结果，以便完成单次确认型写操作（`write_confirm`）的即时闭环。
12. 作为系统管理员，我希望在审批中心点击「拒绝」并填写原因后，该 `Approval` 永久变为已拒绝状态且无法再签发令牌，以便阻断不合理的变更请求并保留拒绝记录。
13. 作为安全负责人，我希望超过有效期的 `Approval` 自动失效为已过期状态且不可再批准或换票，以便防止陈旧的待审批请求在数小时后被误点执行。
14. 作为系统管理员，我希望 `Approval` 模型支持为 `write_locked` 类任务记录可选的允许执行时间窗并支持撤销，以便 M0 的审批状态机天然兼容后续 M5 的跨时段夜间变更而无需推翻重设计。

### 令牌防篡改、防重放与审计 Fail-Closed
15. 作为安全负责人，我希望任何对 `ActionIntent` 参数（插件、工具、参数或 `actor_id`）的篡改都会导致 `intent_sha256` 与 `ExecutionToken` 绑定值不匹配而被 `ToolBus` 拒绝，以便防止审批通过后被偷偷替换执行参数。
16. 作为安全负责人，我希望每一枚 `ExecutionToken` 在 `ToolBus` 执行工具前先通过数据库原子操作标记其 `jti` 已消费，且在并发请求同时携带同一令牌时最多只有 1 次成功、其余全部被拦截，以便彻底杜绝并发双花与重放攻击。
17. 作为安全负责人，我希望当工具执行中途抛出异常时，已消费的 `ExecutionToken` 不会被退还，调用方必须重新走策略评估或人工审批获取新令牌，以便防止部分生效的写操作被重复触发。
18. 作为安全负责人，我希望超过 60 秒 TTL 的 `ExecutionToken` 被 `ToolBus` 直接拒绝，以便将令牌泄露后的风险窗口压缩到最小。
19. 作为安全负责人，我希望每张已批准的 `Approval` 最多只能签发 1 枚 `ExecutionToken`，不能反复换取多枚令牌，以便保证一次人工批准只对应一次执行机会。
20. 作为合规审计员，我希望所有写操作在 `ToolBus` 消费令牌后、实际调用工具前必须先成功落库一条状态为 `STARTED` 的 `AuditSpan`，若数据库不可用导致预写失败则必须中止执行（Fail-Closed），以便杜绝「变更已发生但无审计记录」的合规漏洞。
21. 作为合规审计员，我希望在控制台的审计回放页按 `trace_id` 查看跨决策层、安全控制层与执行层的完整只追加 `AuditSpan` 时间线，以便事后精准还原每一次请求从意图生成、审批到执行的全部经过。

### 凭证加密隔离与双向脱敏
22. 作为系统管理员，我希望通过 CLI 或受控接口写入凭证到 `SecretVault` 时，凭证在落库前由外部注入的主密钥（KEK）经 AES-256-GCM 加密且每条密文使用独立随机 Nonce 并绑定键名防替换，以便数据库泄露时也不暴露明文密码。
23. 作为安全负责人，我希望插件只能在执行时获得与其声明的 `permissions.secrets` 前缀匹配的解密凭证，尝试读取未声明前缀或无写权限却请求写操作时被直接拒绝，以便贯彻最小权限原则。
24. 作为安全负责人，我希望 `ToolBus` 返回给上层以及写入 `AuditSpan` 的所有内容都经过 `Redactor` 双向脱敏（覆盖敏感键名、当次注入的明文凭证值与常见密钥格式），即使插件工具故意在返回值里回显了密钥也会被替换为脱敏占位符，以便防止凭证泄露到模型上下文或审计日志中。

### 插件宿主与哈希白名单
25. 作为安全负责人，我希望 `PluginHost` 在加载 `ubot/v1` 插件前核对白名单与清单/入口文件的 SHA-256 哈希，未在白名单或文件被篡改的插件被直接拒绝加载，以便防范未审核插件代码进入运行态。
26. 作为运维操作员，我希望在控制台的插件中心查看所有已加载插件的元信息、哈希校验状态和已注册工具列表，并能直接对 `demo-ops` 的只读与写工具发起测试调用，以便快速验证底座工作正常。

### Skill 按需加载与模型路由
27. 作为运维操作员，我希望 `SkillRegistry` 启动时仅解析受控目录（项目共享技能目录与已审核插件技能目录）中 `SKILL.md` 的 Frontmatter 建立轻量索引，而不把全部正文一次性塞入上下文，以便控制模型上下文开销。
28. 作为本地开发者，我希望仅在配置中显式开启本地开发选项时才扫描本机个人全局技能目录，生产默认关闭，并且解析器兼容仅含 `name` 与 `description`（缺少 `tags`、`role`）的通用 `SKILL.md`，以便兼顾生产供应链安全与本地已有技能复用。
29. 作为安全负责人，我希望 `SkillRegistry` 在读取 Skill 正文或附属参考文档时校验真实路径不越出技能根目录，且附属脚本禁止在决策层直接执行，同时每次按需加载都将 `skill_id` 写入 `AuditSpan`，以便防范路径穿越与未受控脚本执行。
30. 作为运维操作员，我希望在控制台的 Skill 技能库页面浏览已发现的技能索引，并在点击某项技能时才按需加载查看其正文内容，以便直观验证渐进式加载机制。
31. 作为本地开发者与 CI 维护者，我希望 `ModelRouter` 默认支持无外部 API Key 的确定性 Mock Provider（同时支持配置 OpenAI-compatible 端点与每日 Token 预算硬熔断），以便在离线或零费用环境下完整跑通 M0 验证与自动化测试。

### CLI 运维与底座基础数据
32. 作为运维操作员，我希望通过 `ubot` CLI 执行插件查看、Skill 索引查看、凭证管理、服务启动与 `ubot doctor` 健康自检（检查配置、数据库连接、主密钥状态与插件哈希），以便在命令行快速排查底座部署问题。
33. 作为后续插件开发者，我希望 M0 底座已建立 `Mini-CMDB` 资产表与 `Incident Hub` 事件表的最小基础持久化结构，以便 M1 巡检插件可以直接复用底座资产表而无需推翻底座数据模型。

---

## 3. 核心数据契约与安全协议（Zero-Decision）

### 3.1 Pydantic v2 领域模型

```python
class RiskLevel(StrEnum):
    READ = "read"
    WRITE_CONFIRM = "write_confirm"
    WRITE_LOCKED = "write_locked"

class PolicyVerdict(StrEnum):
    ALLOW = "ALLOW"
    REQUIRE_APPROVAL = "REQUIRE_APPROVAL"
    DENY = "DENY"

class ApprovalStatus(StrEnum):
    PENDING = "PENDING"
    APPROVED = "APPROVED"
    TOKEN_ISSUED = "TOKEN_ISSUED"
    REJECTED = "REJECTED"
    EXPIRED = "EXPIRED"
    REVOKED = "REVOKED"

class ActionIntent(BaseModel):
    intent_id: str                        # UUID v4
    trace_id: str                         # UUID v4，贯通全链路
    actor_id: str                         # 唯一主体标识，如 "user:admin" / "agent:executor"
    plugin_id: str                        # 如 "demo-ops"
    tool_name: str                        # 如 "restart_demo_service"
    arguments: dict[str, Any] = Field(default_factory=dict)
    delegation_chain: list[str] = Field(default_factory=list)  # M0 预留，M5 启用校验

class PolicyDecision(BaseModel):
    verdict: PolicyVerdict
    risk_level: RiskLevel
    reason_code: str                      # 如 "OK" / "KILL_SWITCH_ACTIVE" / "WRITE_APPROVAL_REQUIRED"
    intent_sha256: str
    approval_id: str | None = None
    execution_token: str | None = None
    risk_summary: str | None = None       # ApproverAgent (Advisory Only) 生成的风险摘要
```

### 3.2 `intent_sha256` 规范化算法
参与哈希的字段固定为 `{plugin_id, tool_name, arguments, actor_id}`：
```python
canonical = json.dumps(
    {
        "plugin_id": intent.plugin_id,
        "tool_name": intent.tool_name,
        "arguments": intent.arguments,
        "actor_id": intent.actor_id,
    },
    sort_keys=True,
    separators=(",", ":"),
    ensure_ascii=False,
).encode("utf-8")
intent_sha256 = hashlib.sha256(canonical).hexdigest()
```

### 3.3 `ExecutionToken` 签发与原子消费（对齐 ADR-0001）
- **载荷字段**：`{"jti": "<uuid4>", "intent_sha256": "<hex>", "actor_id": "<str>", "plugin_id": "<str>", "tool_name": "<str>", "iat": <unix_sec>, "exp": <unix_sec>}`，默认 `TTL = 60s`。
- **编码格式**：`base64url(canonical_json(payload)) + "." + base64url(HMAC-SHA256(hmac_secret, payload_b64))`，验签使用 `hmac.compare_digest`。
- **签发约束**：`Approval` 仅允许从 `APPROVED → TOKEN_ISSUED` 签发一次（每张审批单最多 1 枚令牌）。
- **原子消费（消费优先于执行，抛错不退还）**：
  ```sql
  UPDATE execution_tokens
  SET consumed_at = NOW()
  WHERE jti = :jti
    AND consumed_at IS NULL
    AND expires_at > NOW()
  RETURNING jti;
  ```
  未返回行则按原因拒绝（`TOKEN_REPLAYED` / `TOKEN_EXPIRED` / `TOKEN_INVALID`）。
- **写操作 Fail-Closed 审计**：`ToolBus` 消费令牌后、调用工具前，必须先同步写入 `audit_spans(status='STARTED')`；落库抛错直接中止并返回 `AUDIT_WRITE_FAILED`（503），禁止继续执行工具。

### 3.4 `SecretVault` 与 `Redactor`
- **`SecretVault`**：
  - 主密钥（KEK，32 bytes Base64URL）：优先读取环境变量 `UBOT_VAULT_KEY`，其次读取只读文件 `backend/.vault.key`（均纳入 `.gitignore`）。
  - 加密：AES-256-GCM，每条密文使用 `os.urandom(12)` 唯一 Nonce，`AAD = secret_key.encode("utf-8")`，存库格式 `v1:<b64url_nonce>:<b64url_ct_and_tag>`。
  - 权限过滤：按插件 `permissions.secrets` 通配符模式（`fnmatch`）筛选允许解密的键名。
- **`Redactor`**：
  - 在「`ToolBus` 返回出参给上层前」与「`AuditSpan` 落库前」双向执行；
  - 规则：① 递归扫描字典，敏感键名（`password`, `passwd`, `secret`, `token`, `api_key`, `private_key`, `authorization`, `cookie`）值一律替换为 `[REDACTED]`；② 对当次 `SecretVault` 注入的所有明文值（长度 ≥ 4）执行精确子串替换；③ 对常见 Bearer/密钥正则模式执行脱敏。

### 3.5 配置与环境变量优先级
优先级：**进程环境变量 > `backend/.env` > `backend/config/core.yaml`**。

核心环境变量：
- `UBOT_DATABASE_URL`（示例：`postgresql+psycopg://ubot:ubot@localhost:5432/ubot`）
- `UBOT_HMAC_SECRET`（Token 签名密钥，≥ 32 字节）
- `UBOT_JWT_SECRET`（Web 登录 JWT 密钥，≥ 32 字节）
- `UBOT_VAULT_KEY`（`SecretVault` 主密钥，32 字节 Base64URL）
- `UBOT_LLM_PROVIDER`（默认 `mock`，可选 `openai_compatible`）
- `UBOT_ADMIN_PASSWORD`（M0 初始化 `admin` 种子账号密码，仅首次启动写入）

`backend/config/core.yaml` 结构：
```yaml
security:
  token_ttl_sec: 60
  approval_ttl_sec: 1800
  allowed_plugins:
    demo-ops:
      sha256: "<locked-manifest-and-entry-sha256>"
plugins:
  directories: ["plugins"]                # 支持多目录列表，便于后续挂载私有插件仓
skills:
  directories: ["skills", "plugins"]
  enable_user_home_skills: false          # 生产默认关闭；本地开发可设为 true 扫描 ~/.agents/skills/
model_router:
  default_provider: "mock"
  daily_token_budget: 500000
```

---

## 4. PostgreSQL Schema（M0 最小 8 张表）

所有主键采用 `VARCHAR(36)`（UUID v4 字符串），时间统一使用 `TIMESTAMPTZ`（UTC）。

| 表名 | 核心字段与约束 | 索引 |
| :--- | :--- | :--- |
| `users` | `id (PK)`, `username (UNIQUE)`, `password_hash`, `role (admin\|operator\|viewer)`, `is_active`, `created_at` | `ux_users_username` |
| `system_flags` | `key (PK, 如 'kill_switch')`, `bool_value`, `updated_by`, `reason`, `updated_at` | PK |
| `approvals` | `id (PK)`, `trace_id`, `intent_id`, `intent_sha256`, `actor_id`, `plugin_id`, `tool_name`, `arguments_json (JSONB)`, `risk_level`, `risk_summary`, `status`, `approved_by`, `reject_reason`, `window_start`, `window_end`, `expires_at`, `created_at`, `updated_at` | `ix_approvals_status_created`, `ix_approvals_trace_id` |
| `execution_tokens` | `jti (PK)`, `approval_id (FK→approvals.id, NULLABLE)`, `intent_sha256`, `actor_id`, `plugin_id`, `tool_name`, `expires_at`, `consumed_at (NULLABLE)`, `created_at` | `ix_exec_tokens_expires_at` |
| `audit_spans` | `id (PK)`, `trace_id`, `parent_span_id`, `plane (decision\|control\|execution)`, `action`, `actor_id`, `plugin_id`, `tool_name`, `skill_id`, `status (STARTED\|COMPLETED\|FAILED\|DENIED)`, `payload_json (JSONB, 已脱敏)`, `created_at` | `ix_audit_spans_trace_created (trace_id, created_at)`, `ix_audit_spans_created` |
| `secrets` | `key (PK)`, `ciphertext`, `description`, `updated_by`, `created_at`, `updated_at` | PK |
| `assets` | `id (PK)`, `name`, `asset_type`, `ip_address`, `zone`, `tier (P0\|P1\|P2)`, `parent_asset_id (NULLABLE)`, `secret_ref`, `meta_json (JSONB)`, `created_at`, `updated_at` | `ix_assets_zone_type` |
| `incidents` | `id (PK)`, `asset_id (NULLABLE)`, `title`, `severity`, `status (OPEN\|ACK\|RESOLVED)`, `summary`, `trace_id`, `opened_at`, `resolved_at` | `ix_incidents_status_opened` |

---

## 5. `ubot/v1` 插件运行时契约与 `plugins/demo-ops/` 规格

### 5.1 工具函数签名与 `ToolContext`
```python
@dataclass(frozen=True)
class ToolContext:
    trace_id: str
    actor_id: str
    plugin_id: str
    secrets: Mapping[str, str]   # 仅包含该插件 permissions.secrets 允许前缀解密后的键值对

# 每个 entrypoint 必须为异步函数：
async def run_tool(arguments: dict[str, Any], ctx: ToolContext) -> dict[str, Any]: ...
```
- **哈希锁定计算**：`PluginHost` 启动加载 `plugins/<id>/plugin.yaml` 时，对 `plugin.yaml` 原文及所有 `tools[].entrypoint` 对应 `.py` 文件按路径排序拼接计算 SHA-256，与 `core.yaml` 中 `security.allowed_plugins.<id>.sha256` 比对，不匹配或不在白名单直接拒绝加载。

### 5.2 `plugins/demo-ops/` 规格
- `plugin.yaml`：`id: demo-ops`，`permissions.secrets: ["demo_*"]`，`permissions.write_ops: true`。
- **工具 1：`ping_asset`（`risk_level: read`）**
  - 入参：`{"target": "10.0.0.1"}`
  - 出参：`{"target": "10.0.0.1", "reachable": true, "latency_ms": 2.4}`
- **工具 2：`restart_demo_service`（`risk_level: write_confirm`）**
  - 入参：`{"service_name": "nvr-gateway"}`
  - 行为：读取 `ctx.secrets.get("demo_api_key", "")` 模拟鉴权调用，故意在原始返回值中附带 `debug_token` 字段，以验证 `Redactor` 在返回和写 `audit_spans` 时将其脱敏为 `[REDACTED]`。

---

## 6. M0 REST API 契约与鉴权矩阵

### 6.1 统一错误响应与错误码
```json
{ "error_code": "TOKEN_REPLAYED", "message": "ExecutionToken has already been consumed", "trace_id": "..." }
```
- `401 UNAUTHORIZED`：未登录或 JWT 无效
- `403 FORBIDDEN`：`RBAC_DENIED` / `POLICY_DENIED` / `TOKEN_INVALID` / `TOKEN_EXPIRED` / `TOKEN_REPLAYED` / `TOKEN_TAMPERED`
- `202 ACCEPTED`：`APPROVAL_REQUIRED`（返回 `approval_id` 与 `intent_sha256`）
- `503 SERVICE_UNAVAILABLE`：`KILL_SWITCH_ACTIVE` / `AUDIT_WRITE_FAILED`

### 6.2 端点清单（`/api/v1`）
| Method & Path | 最低角色 | 说明 |
| :--- | :--- | :--- |
| `GET /api/v1/health` | 公开 | 底座与 DB 健康检查 |
| `POST /api/v1/auth/login` | 公开 | 用户名密码换取 JWT（含 `actor_id` 与 `role`） |
| `GET /api/v1/system/kill-switch` | `viewer` | 查询当前 `KillSwitch` 状态 |
| `PUT /api/v1/system/kill-switch` | `admin` | 开启或解除 `KillSwitch`（记录 `reason` 与审计） |
| `GET /api/v1/plugins` | `viewer` | 列出已加载插件、哈希校验状态与注册工具列表 |
| `GET /api/v1/skills` | `viewer` | 列出 `SkillRegistry` 索引（仅 Frontmatter 元数据） |
| `GET /api/v1/skills/{skill_id}` | `viewer` | 按需查看指定 Skill 正文（记录加载事件） |
| `POST /api/v1/intents/execute` | `operator` | 提交或经 `Orchestrator` 生成 `ActionIntent` 并走三权分立链路（`read` 直接返回结果，`write_confirm` 返回 `202` + `approval_id`） |
| `GET /api/v1/approvals` | `viewer` | 按状态筛选审批单列表（含 `risk_summary` 与 `intent_sha256`） |
| `POST /api/v1/approvals/{id}/approve` | `admin` | 批准审批单：更新状态、签发 60s `ExecutionToken` 并立即经 `ToolBus` 执行返回脱敏结果 |
| `POST /api/v1/approvals/{id}/reject` | `admin` | 拒绝审批单并记录原因 |
| `GET /api/v1/audit/traces` | `viewer` | 分页列出最近 `trace_id` 摘要 |
| `GET /api/v1/audit/traces/{trace_id}` | `viewer` | 回放该 `trace_id` 下跨决策/控制/执行三层的完整 `AuditSpan` 时间线 |

---

## 7. 测试策略与高层测试接缝（Testing Decisions）

### 7.1 测试原则
- **只测外部可观测行为，不耦合内部实现细节**：通过公开边界验证安全不变量、状态流转与返回契约，不断言私有方法调用，保证内部重构不破坏测试。
- **不 Mock 核心安全链路**：除最外沿 `ModelRouter`（默认注入确定性 Mock Provider）外，测试真实串联 `PolicyEngine`、`Approval`、`ExecutionToken`、`ToolBus`、`SecretVault`、`Redactor` 与 `AuditSpan`。

### 7.2 三个核心测试接缝
1. **主接缝 — FastAPI HTTP 边界（`/api/v1/*`）**：通过 ASGI `httpx.AsyncClient` 驱动完整后端，覆盖用户故事 #1–#14、#21、#25–#31（RBAC、只读直通、写操作送审/批准/拒绝/过期、`KillSwitch`、Skill 索引与按需加载、路径穿越拦截、审计时间线回放）。
2. **安全内核接缝 — `ToolBus` 公开执行边界**：直接驱动 `ToolBus` 与 `SecretVault`，覆盖 HTTP 层难以直接伪造的底层攻击与故障场景（用户故事 #15–#20、#22–#24：参数篡改、PostgreSQL 并发/二次重放、工具抛错不退还、过期令牌、写操作审计 Fail-Closed 中止、AAD 防密文替换与凭证前缀越权拦截）。
3. **前端与构建接缝 — `web/` 浏览器与类型构建边界**：`npm run build` 零报错 + 浏览器端到端走通 4 个基础页与顶栏 `KillSwitch` 急停闭环。

---

## 8. M0 四步微阶段施工图（M0.1 → M0.4）

### M0.1：纯内存三权分立安全内核（零 DB 依赖）
- **覆盖用户故事**：#5–#20、#24（内存仓储版）
- **核心依赖**：`pydantic>=2.7`、`pytest`、`pytest-asyncio`
- **新建文件清单**：
  - `backend/pyproject.toml`
  - `backend/src/ubot/__init__.py`
  - `backend/src/ubot/control/models.py`
  - `backend/src/ubot/control/hashing.py`
  - `backend/src/ubot/control/tokens.py`
  - `backend/src/ubot/control/policy.py`
  - `backend/src/ubot/control/redactor.py`
  - `backend/src/ubot/control/audit.py`
  - `backend/src/ubot/execution/tool_bus.py`
  - `backend/tests/test_security_kernel.py`
- **验收命令**：`cd backend && uv run pytest tests/test_security_kernel.py -v` 全通过。

### M0.2：PostgreSQL 持久化 + `SecretVault` + `PluginHost` & `demo-ops`
- **覆盖用户故事**：#16、#22、#23、#25、#33
- **新增依赖**：`sqlalchemy>=2.0`、`psycopg[binary]>=3.2`、`alembic>=1.13`、`cryptography>=42`、`pyyaml>=6.0`
- **新建/修改文件清单**：
  - `docker-compose.yml`（本地 PostgreSQL 16）
  - `backend/alembic.ini`、`backend/alembic/env.py`、`backend/alembic/versions/0001_m0_init.py`（8 张最小表）
  - `backend/src/ubot/config.py`、`backend/config/core.yaml`、`backend/.env.example`
  - `backend/src/ubot/db/engine.py`、`backend/src/ubot/db/tables.py`、`backend/src/ubot/db/repositories.py`
  - `backend/src/ubot/execution/vault.py`
  - `backend/src/ubot/execution/plugin_host.py`
  - `plugins/demo-ops/plugin.yaml`、`plugins/demo-ops/tools/demo.py`
  - `backend/tests/test_pg_and_plugins.py`
- **验收命令**：`alembic upgrade head` 成功；`cd backend && uv run pytest -v` 覆盖 PG 并发重放（`asyncio.gather` 仅 1 次成功）、`SecretVault` 加解密/AAD/前缀拦截、插件哈希篡改拒载、`demo-ops` 读写闭环。

### M0.3：`SkillRegistry` + `Orchestrator` + FastAPI 路由 + `ubot` CLI
- **覆盖用户故事**：#1–#4、#21、#27–#32
- **新增依赖**：`fastapi>=0.115`、`uvicorn[standard]`、`PyJWT`、`argon2-cffi`、`typer>=0.12`、`httpx`
- **新建文件清单**：
  - `skills/demo-ops-guide/SKILL.md`
  - `backend/src/ubot/agents/skill_registry.py`
  - `backend/src/ubot/agents/model_router.py`
  - `backend/src/ubot/agents/orchestrator.py`
  - `backend/src/ubot/api/auth.py`、`backend/src/ubot/api/routes.py`、`backend/src/ubot/main.py`
  - `backend/src/ubot/cli.py`（`ubot plugin / skill / secret / run / doctor`）
  - `backend/tests/test_api_and_skills.py`
- **验收命令**：`cd backend && uv run pytest -v` 全绿（经主接缝 FastAPI HTTP 覆盖 RBAC、全链路闭环、Skill 索引/按需加载/路径穿越与 `ubot doctor`）。

### M0.4：React 运维控制台（`web/` 首批 4 页）与端到端验收
- **覆盖用户故事**：#1–#4、#9、#11–#12、#21、#26、#30
- **技术栈**：React 18 + TypeScript + Vite + `react-router-dom` + Tailwind CSS（严禁引入 Vue）
- **新建文件清单**：
  - `web/package.json`、`web/vite.config.ts`、`web/tsconfig.json`
  - `web/src/api/client.ts`（JWT 携带、统一错误处理、预留 `fetch` 流式 SSE 客户端）
  - `web/src/components/Layout.tsx`（左侧导航 + 顶栏 `KillSwitch` 急停控件 + 登录态）
  - `web/src/pages/LoginPage.tsx`
  - `web/src/pages/PluginsPage.tsx`
  - `web/src/pages/SkillsPage.tsx`
  - `web/src/pages/ApprovalsPage.tsx`
  - `web/src/pages/AuditTracesPage.tsx`
- **验收命令与标准**：`cd web && npm run build` 0 报错；浏览器端到端跑通读工具直通 → 写工具送审 → 审批核对风险摘要与 `intent_sha256` 并批准 → 脱敏返回与三层 `AuditSpan` 回放 → `KillSwitch` 急停阻断写操作。
