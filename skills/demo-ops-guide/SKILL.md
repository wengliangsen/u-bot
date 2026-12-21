---
name: demo-ops-guide
description: 面向 demo-ops 验证插件的标准运维排障与审批操作指南，演示 SkillRegistry 按需加载与三权分立调用规范。
tags:
  - demo-ops
  - m0
  - runbook
role: executor
---

# demo-ops 运维排障与变更操作指南

本技能用于指导决策层按 `u-bot` 三权分立安全模型调用 `demo-ops` 插件工具。

## 1. 只读连通性探测（`read`）

- 优先调用 `demo-ops/ping_asset`，入参示例：`{"target": "10.0.0.1"}`。
- `PolicyEngine` 查表判定为 `read` 后自动签发 60 秒一次性 `ExecutionToken`，经 `ToolBus` 原子消费执行。
- 即使全局 `KillSwitch` 处于开启状态，只读探测仍可用于故障定位。

## 2. 受控服务重启（`write_confirm`）

- 当确认需要重启服务时，提交 `ActionIntent` 调用 `demo-ops/restart_demo_service`，入参示例：`{"service_name": "nvr-gateway"}`。
- 决策层**严禁**自报风险等级或绕过审批；请求将由 `PolicyEngine` 挂起为 `Approval`，附带 `ApproverAgent` 风险预审摘要并等待 `admin` 批准。
- 工具执行所需凭证由 `SecretVault` 按 `demo_*` 前缀运行时注入，出参经 `Redactor` 脱敏后返回。

## 3. 附属参考文档

- 详细核对清单见 `references/demo-ops-checklist.md`（按需加载，严禁在决策层直接执行任何附属脚本）。
