# 0001. 分离审批单（Approval）与短时一次性执行令牌（ExecutionToken）

- **状态**：`Accepted`
- **日期**：`2026-12-09`

## 决策摘要

在 `u-bot` 的三权分立安全内核中，将人类审批记录（`Approval`）与执行层核验凭证（`ExecutionToken`）拆分为两个独立领域对象：

1. **审批单（`Approval`）**：绑定 `intent_sha256` 与可选的允许执行时间窗，记录人类批复状态。合法状态流转为：`PENDING → APPROVED / REJECTED / EXPIRED`，以及 `APPROVED → TOKEN_ISSUED / EXPIRED / REVOKED`。
2. **短时一次性令牌（`ExecutionToken`）**：每张已批准的 `Approval` 最多只能在执行当下签发 1 枚短时（默认 60s）一次性 HMAC-SHA256 令牌，携带唯一令牌标识 `jti`。
3. **消费优先于执行**：`ToolBus` 在调用任何工具前必须先校验 `KillSwitch` 并原子标记该 `jti` 已消费（写操作同时先预写 `AuditSpan(status=STARTED)` 实现 Fail-Closed），随后才执行工具；即便工具执行中途抛错也不退还令牌。

## 备选方案

- **方案 A（已拒绝）：审批通过即视作长期凭证 / 无状态 JWT 直接执行**
  无法在有效期内防止令牌重放；当审批与执行时刻解耦（如 M5 白天审批锁定命令、夜间定时下发）时，长时令牌一旦泄露，攻击者可在窗口期内反复重放。
- **方案 B（已拒绝）：工具执行成功后再标记 Token 已消费**
  若并发请求携带同一枚令牌同时进入 `ToolBus`，或在网络设备变更已部分生效后抛出异常，会导致同一操作被重复执行（重放攻击）。
- **方案 C（已采纳）：`Approval` 与短时一次性 `ExecutionToken` 分离 + 消费优先于执行**
  将「人类是否批准（可跨时间窗并随时撤销）」与「此刻是否允许执行（短 TTL + 严格一次性）」解耦，既可阻断重放攻击，又可直接支持 M5 夜间定时变更。

## 影响与代价

- 任何已消费的 `ExecutionToken` 在工具执行失败后都无法直接重试，调用方必须重新走策略评估或重新审批签发新令牌。
- 控制层需持久化维护两份轻量状态：`Approval` 状态表与 `ExecutionToken` 的 `jti` 消费记录表（M0 早期单测可通过 `Protocol` 与内存仓储验证，集成与生产环境落入 PostgreSQL）。
