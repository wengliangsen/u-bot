import type { ActorRole, ApprovalInfo, ApprovalStatus } from "@/api/client";
import { APPROVAL_STATUS_LABELS } from "./enumLabels.ts";

export type ApprovalFilterValue = "ALL" | "PENDING" | "TOKEN_ISSUED" | "REJECTED" | "EXPIRED";

export interface ApprovalFilterOption {
  value: ApprovalFilterValue;
  label: string;
  shortLabel: string;
}

export const APPROVAL_FILTER_OPTIONS: readonly ApprovalFilterOption[] = [
  { value: "ALL", label: "全部", shortLabel: "全部" },
  { value: "PENDING", label: "待审批", shortLabel: "待审批" },
  { value: "TOKEN_ISSUED", label: "已换票执行", shortLabel: "已换票执行" },
  { value: "REJECTED", label: "已拒绝", shortLabel: "已拒绝" },
  { value: "EXPIRED", label: "已过期", shortLabel: "已过期" },
];

export const REJECT_REASON_MAX_LENGTH = 500;

export function filterValueToApiStatus(value: ApprovalFilterValue): ApprovalStatus | undefined {
  return value === "ALL" ? undefined : value;
}

export function canReviewApprovals(role: ActorRole): boolean {
  return role === "admin";
}

export function canActOnApproval(
  approval: Pick<ApprovalInfo, "status">,
  role: ActorRole,
): boolean {
  return role === "admin" && approval.status === "PENDING";
}

export type RejectReasonValidationResult =
  | { ok: true; value: string }
  | { ok: false; error: string };

export function validateRejectReason(raw: string): RejectReasonValidationResult {
  if (raw.includes("\u0000")) {
    return { ok: false, error: "拒绝原因不能包含非法控制字符" };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "请填写拒绝原因后再提交" };
  }
  if (trimmed.length > REJECT_REASON_MAX_LENGTH) {
    return {
      ok: false,
      error: `拒绝原因不能超过 ${REJECT_REASON_MAX_LENGTH} 个字符`,
    };
  }
  return { ok: true, value: trimmed };
}

export type ApprovalBadgeVariant = "neutral" | "brand" | "safe" | "caution" | "danger";

export interface ApprovalStatusMeta {
  label: string;
  badgeVariant: ApprovalBadgeVariant;
}

const APPROVAL_STATUS_META_MAP: Record<ApprovalStatus, ApprovalStatusMeta> = {
  PENDING: {
    label: APPROVAL_STATUS_LABELS.PENDING,
    badgeVariant: "caution",
  },
  APPROVED: {
    label: APPROVAL_STATUS_LABELS.APPROVED,
    badgeVariant: "brand",
  },
  TOKEN_ISSUED: {
    label: APPROVAL_STATUS_LABELS.TOKEN_ISSUED,
    badgeVariant: "safe",
  },
  REJECTED: {
    label: APPROVAL_STATUS_LABELS.REJECTED,
    badgeVariant: "danger",
  },
  REVOKED: {
    label: APPROVAL_STATUS_LABELS.REVOKED,
    badgeVariant: "danger",
  },
  EXPIRED: {
    label: APPROVAL_STATUS_LABELS.EXPIRED,
    badgeVariant: "neutral",
  },
};

export function getApprovalStatusMeta(status: ApprovalStatus): ApprovalStatusMeta {
  return APPROVAL_STATUS_META_MAP[status];
}

export type ApprovalErrorTone = "caution" | "danger";

export function classifyApprovalErrorTone(
  error: { status: number; errorCode: string } | null,
): ApprovalErrorTone {
  if (!error) {
    return "danger";
  }
  if (
    error.status === 403 ||
    error.status === 409 ||
    error.errorCode === "APPROVAL_EXPIRED" ||
    error.errorCode === "APPROVAL_INVALID_STATE" ||
    error.errorCode === "APPROVAL_OUTSIDE_WINDOW" ||
    error.errorCode === "FORBIDDEN"
  ) {
    return "caution";
  }
  return "danger";
}

export function formatApprovalTimestamp(iso: string | null | undefined): string {
  if (!iso) {
    return "—";
  }
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) {
    return "—";
  }
  return new Date(ts).toLocaleString();
}

export function isApprovalExpiredAt(expiresAt: string, nowMs: number = Date.now()): boolean {
  const ts = Date.parse(expiresAt);
  if (Number.isNaN(ts)) {
    return false;
  }
  return ts <= nowMs;
}
