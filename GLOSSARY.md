# u-bot 领域术语表

面向个人与企业运维自动化的统一运维底座（Ops Core），通过三权分立安全内核隔离决策、策略控制与插件执行。

## 核心术语

### 三权分立与执行闭环

**ActionIntent**
由决策层产出的单次原子工具调用意图，携带目标插件与工具标识、调用参数、执行主体及追踪标识，不包含多步执行计划，也不自报风险等级。
- **避免同义词**：Command, ToolCallRequest, Task

**RiskLevel**
由安全控制层从受信任工具注册表中判定的工具风险分级，决定动作是否需要人工介入：
- `read`：只读查询，策略放行后签发短时令牌并审计；
- `write_confirm`：即时写操作，需人工审批通过后即时换取短时令牌执行；
- `write_locked`：跨时段锁定写操作（如 M5 夜间变更），审批时锁定 `intent_sha256` 与允许时间窗，执行当下再实时换取短时令牌。
- **避免同义词**：Severity, Priority, DangerLevel

**PolicyEngine**
安全控制层内的纯确定性规则评估器，负责对 **ActionIntent** 执行白名单、`KillSwitch`、委派权限与风险分级校验，并产出 **PolicyDecision**。
- **避免同义词**：Guard, Filter, Judge

**PolicyDecision**
**PolicyEngine** 对单条 **ActionIntent** 给出的确定性评估结论（`ALLOW`、`REQUIRE_APPROVAL` 或 `DENY`），附带原因码及对应的 **ExecutionToken** 或 **Approval**。
- **避免同义词**：Verdict, Result

**KillSwitch**
安全控制层的持久化全局只读急停开关；开启后在 **PolicyEngine** 与 **ToolBus** 双重拦截所有非 `read` 风险等级的 **ActionIntent**，并向在途写任务发送取消信号。
- **避免同义词**：EmergencyStop, FreezeFlag

**Redactor**
在 **ToolBus** 返回执行结果给决策层前与 **AuditSpan** 落库前，按敏感键名、密钥模式与当次注入凭证清除明文密钥的确定性脱敏组件。
- **避免同义词**：Sanitizer, Masker

**Approval**
绑定到特定 **ActionIntent** 内容哈希（`intent_sha256`）及可选允许执行时间窗的人工审批单，记录审批状态与批复人，生命周期独立于短时执行令牌。
- **避免同义词**：Permit, Ticket, AuthRecord

**ExecutionToken**
由安全控制层签发的短时（默认 60s）、一次性 HMAC-SHA256 加密令牌，携带唯一 `jti`，绑定单条 **ActionIntent** 内容哈希与执行主体，只能被 **ToolBus** 原子消费一次。
- **避免同义词**：AccessToken, SessionToken, AuthToken

**ToolBus**
插件执行层的唯一工具调用入口，执行前校验 **KillSwitch**、原子消费 **ExecutionToken**（消费优先于执行），对写操作先预写 **AuditSpan**（Fail-Closed），再经 **SecretVault** 注入凭证调用工具并在返回前由 **Redactor** 脱敏。
- **避免同义词**：Runner, Executor, Dispatcher

### 身份、权限与审计

**Actor**
系统中拥有唯一标识（`actor_id`）的独立行为主体，包括人类用户、各类 Agent、定时调度器及插件，不共享账号。
- **避免同义词**：Account, Principal, Identity

**DelegationChain**
记录多 Agent 权限逐级委派路径的有序 **Actor** 列表；整条链的有效权限只能通过交集收窄、禁止叠加，且受最大委派深度限制（M0 预留字段，M5 启用）。
- **避免同义词**：CallStack, ProxyChain

**AuditSpan**
关联全局追踪标识（`trace_id`）的只追加（Append-Only）脱敏审计记录，记录跨三层的决策、审批与执行轨迹。
- **避免同义词**：LogEntry, EventLog

### 底座核心组件

**ApproverAgent**
位于决策层的辅助 Agent，仅用于生成风险评估与预审摘要（Advisory Only），不具备任何放行或签发 **ExecutionToken** 的权限。
- **避免同义词**：ApprovalEngine, Gatekeeper

**SecretVault**
执行层加密凭证库（AES-256-GCM，外部注入主密钥），仅在工具执行时按插件声明的权限前缀解密注入凭证。
- **避免同义词**：KeyStore, PasswordTable

**SkillRegistry**
渐进式按需加载器，启动时仅解析受控目录内 `SKILL.md` 的 Frontmatter 建立轻量索引，运行时按需加载正文并记录审计。
- **避免同义词**：PromptLoader, TemplateManager

**PluginHost**
负责 `ubot/v1` 插件的白名单与 SHA-256 哈希校验、生命周期管理及工具/MCP Server 注册的底座宿主。
- **避免同义词**：PluginLoader, ExtensionManager

**Mini-CMDB**
底座内置的轻量资产与父子拓扑表，维护设备台账、区域、重要级别与凭证引用，供巡检收敛、变更影响评估与报障定位共享。
- **避免同义词**：AssetCache, DeviceList

**Incident Hub**
底座内置的运维事件与 SOP 沉淀中枢，承接各插件上报的异常事件（防抖、拓扑聚合、恢复计时），并在故障恢复后辅助沉淀脱敏 SOP 草稿。
- **避免同义词**：AlertCenter, TicketHub
