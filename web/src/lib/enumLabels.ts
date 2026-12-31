import type {
  ActorRole,
  ApprovalStatus,
  AuditPlane,
  AuditStatus,
  RiskLevel,
  SkillRole,
  SkillSource,
} from "@/api/client";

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

/**
 * 风险等级颜色收口（共享件）：徽章 / 队列色条 / 统计图例同源同色，
 * 页面里不要再单独写风险颜色。danger 红按规范只用于执行故障、拒绝与
 * KillSwitch，锁定写操作用实心 caution、需确认用半透明 caution，两者统计条都叠
 * bar-caution-striped 斜纹，与待审批的实心 brand-cta 条区分（海蓝青下同色）。
 */
export const RISK_LEVEL_COLORS: Record<
  RiskLevel,
  { badgeVariant: "brand" | "caution"; barClass: string; dotClass: string; stripeClass: string }
> = {
  read: {
    badgeVariant: "brand",
    barClass: "bg-brand",
    dotClass: "bg-brand",
    stripeClass: "before:bg-brand",
  },
  write_confirm: {
    badgeVariant: "caution",
    barClass: "bg-caution/55 bar-caution-striped",
    dotClass: "bg-caution/55",
    stripeClass: "before:bg-caution/55",
  },
  write_locked: {
    badgeVariant: "caution",
    barClass: "bg-caution bar-caution-striped",
    dotClass: "bg-caution",
    stripeClass: "before:bg-caution",
  },
};

export function riskLevelColors(level: string) {
  return RISK_LEVEL_COLORS[level as RiskLevel] ?? RISK_LEVEL_COLORS.read;
}

export const AUDIT_STATUS_LABELS: Record<AuditStatus, string> = {
  STARTED: "进行中",
  COMPLETED: "已完成",
  DENIED: "安全拦截",
  FAILED: "执行故障",
};

export function auditStatusLabel(status: string): string {
  return AUDIT_STATUS_LABELS[status as AuditStatus] ?? status;
}

export const AUDIT_PLANE_LABELS: Record<AuditPlane, string> = {
  decision: "决策层",
  control: "安全控制层",
  execution: "执行层",
};

export function auditPlaneLabel(plane: string): string {
  return AUDIT_PLANE_LABELS[plane as AuditPlane] ?? plane;
}

export const AUDIT_PLANE_SHORT_LABELS: Record<AuditPlane, string> = {
  decision: "决策",
  control: "控制",
  execution: "执行",
};

export function auditPlaneShortLabel(plane: string): string {
  return AUDIT_PLANE_SHORT_LABELS[plane as AuditPlane] ?? plane;
}

export const SKILL_ROLE_LABELS: Record<SkillRole, string> = {
  executor: "执行类",
  approver: "审批类",
  verifier: "验证类",
};

export function skillRoleLabel(role: string): string {
  return SKILL_ROLE_LABELS[role as SkillRole] ?? role;
}

export const SKILL_SOURCE_LABELS: Record<SkillSource, string> = {
  project: "项目受控目录",
  plugin: "已审核插件",
  user_home: "本机开发目录",
};

export function skillSourceLabel(source: string): string {
  return SKILL_SOURCE_LABELS[source as SkillSource] ?? source;
}

export const PLUGIN_VERIFIED_LABELS = {
  verified: "已验签",
  unverified: "未通过校验",
} as const;

export function pluginVerifiedLabel(verified: boolean): string {
  return verified ? PLUGIN_VERIFIED_LABELS.verified : PLUGIN_VERIFIED_LABELS.unverified;
}
