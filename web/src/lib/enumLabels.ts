import type { ActorRole, ApprovalStatus, RiskLevel } from "@/api/client";

/**
 * 中文枚举映射（共享件）：后端原始枚举只做数据值，上屏一律中文。
 * 原始值保留在 title 属性里供排查，不做装饰性展示。
 * 后续审计 / 技能 / 插件页直接套用，不要在页面里再写一份映射。
 */

export const APPROVAL_STATUS_LABELS: Record<ApprovalStatus, string> = {
  PENDING: "待审批",
  APPROVED: "已批准待换票",
  TOKEN_ISSUED: "已换票执行",
  REJECTED: "已拒绝",
  REVOKED: "已撤销",
  EXPIRED: "已过期",
};

export function approvalStatusLabel(status: string): string {
  return APPROVAL_STATUS_LABELS[status as ApprovalStatus] ?? status;
}

export const RISK_LEVEL_LABELS: Record<RiskLevel, string> = {
  read: "只读",
  write_confirm: "需审批确认",
  write_locked: "锁定写操作",
};

export function riskLevelLabel(level: string): string {
  return RISK_LEVEL_LABELS[level as RiskLevel] ?? level;
}

export const ACTOR_ROLE_LABELS: Record<ActorRole, string> = {
  admin: "管理员",
  operator: "操作员",
  viewer: "只读用户",
};

export function actorRoleLabel(role: string): string {
  return ACTOR_ROLE_LABELS[role as ActorRole] ?? role;
}
