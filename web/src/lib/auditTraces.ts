import type { AuditPlane, AuditStatus } from "@/api/client";

export type AuditPlaneFilterValue = "ALL" | AuditPlane;
export type AuditStatusFilterValue = "ALL" | AuditStatus;

export interface AuditFilterOption<T extends string> {
  value: T;
  label: string;
}

export const AUDIT_PLANE_FILTER_OPTIONS: readonly AuditFilterOption<AuditPlaneFilterValue>[] = [
  { value: "ALL", label: "全部层级" },
  { value: "decision", label: "decision 决策层" },
  { value: "control", label: "control 控制层" },
  { value: "execution", label: "execution 执行层" },
];

export const AUDIT_STATUS_FILTER_OPTIONS: readonly AuditFilterOption<AuditStatusFilterValue>[] = [
  { value: "ALL", label: "全部状态" },
  { value: "COMPLETED", label: "COMPLETED" },
  { value: "STARTED", label: "STARTED" },
  { value: "DENIED", label: "DENIED" },
  { value: "FAILED", label: "FAILED" },
];

const VALID_AUDIT_STATUSES: ReadonlySet<string> = new Set<AuditStatus>([
  "COMPLETED",
  "STARTED",
  "DENIED",
  "FAILED",
]);

export function planeFilterToApi(value: AuditPlaneFilterValue): AuditPlane | undefined {
  return value === "ALL" ? undefined : value;
}

export function statusFilterToApi(value: AuditStatusFilterValue): AuditStatus | undefined {
  return value === "ALL" ? undefined : value;
}

export function buildAuditFilterKey(
  plane: AuditPlaneFilterValue,
  status: AuditStatusFilterValue,
): string {
  return `${plane}:${status}`;
}

export function buildAuditListKey(
  plane: AuditPlaneFilterValue,
  status: AuditStatusFilterValue,
  page: number,
): string {
  return `${plane}:${status}:${page}`;
}

export function isAuditTraceNotFoundError(
  error: { status: number; errorCode: string } | null,
): boolean {
  if (!error) {
    return false;
  }
  return error.status === 404 || error.errorCode === "AUDIT_TRACE_NOT_FOUND";
}

export function parseAuditStatusParam(raw: string | null): AuditStatusFilterValue {
  if (!raw) {
    return "ALL";
  }
  const normalized = raw.trim().toUpperCase();
  if (VALID_AUDIT_STATUSES.has(normalized)) {
    return normalized as AuditStatus;
  }
  return "ALL";
}

export function parseTraceIdParam(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const cleaned = raw.trim();
  return cleaned.length > 0 ? cleaned : null;
}

export interface AuditSearchParamsPatch {
  status?: AuditStatusFilterValue;
  traceId?: string | null;
}

export function buildAuditSearchParams(
  current: URLSearchParams,
  patch: AuditSearchParamsPatch,
): URLSearchParams {
  const next = new URLSearchParams(current);

  if (patch.status !== undefined) {
    if (patch.status === "ALL") {
      next.delete("status");
    } else {
      next.set("status", patch.status);
    }
  }

  if (patch.traceId !== undefined) {
    const cleaned = patch.traceId ? patch.traceId.trim() : "";
    if (!cleaned) {
      next.delete("trace_id");
    } else {
      next.set("trace_id", cleaned);
    }
  }

  return next;
}

export type AuditBadgeVariant = "neutral" | "brand" | "safe" | "caution" | "danger" | "outline";

export interface AuditPlaneMeta {
  label: string;
  shortLabel: string;
  badgeVariant: AuditBadgeVariant;
  dotClass: string;
}

const AUDIT_PLANE_META_MAP: Record<AuditPlane, AuditPlaneMeta> = {
  decision: {
    label: "decision 决策层",
    shortLabel: "decision",
    badgeVariant: "outline",
    dotClass: "bg-ds-ink-secondary",
  },
  control: {
    label: "control 控制层",
    shortLabel: "control",
    badgeVariant: "caution",
    dotClass: "bg-caution",
  },
  execution: {
    label: "execution 执行层",
    shortLabel: "execution",
    badgeVariant: "brand",
    dotClass: "bg-brand",
  },
};

export function getAuditPlaneMeta(plane: AuditPlane): AuditPlaneMeta {
  return AUDIT_PLANE_META_MAP[plane];
}

export interface AuditStatusMeta {
  label: string;
  badgeVariant: AuditBadgeVariant;
}

const AUDIT_STATUS_META_MAP: Record<AuditStatus, AuditStatusMeta> = {
  COMPLETED: {
    label: "已完成 · COMPLETED",
    badgeVariant: "safe",
  },
  STARTED: {
    label: "进行中 · STARTED",
    badgeVariant: "brand",
  },
  DENIED: {
    label: "安全拦截 · DENIED",
    badgeVariant: "caution",
  },
  FAILED: {
    label: "执行故障 · FAILED",
    badgeVariant: "danger",
  },
};

export function getAuditStatusMeta(status: AuditStatus): AuditStatusMeta {
  return AUDIT_STATUS_META_MAP[status];
}

export function formatAuditTimestamp(iso: string | null | undefined): string {
  if (!iso) {
    return "—";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const ms = String(date.getMilliseconds()).padStart(3, "0");
  return `${date.toLocaleString()}.${ms}`;
}

function formatMs(diffMs: number): string {
  const clamped = Math.max(0, diffMs);
  return clamped >= 1000 ? `${(clamped / 1000).toFixed(2)}s` : `${clamped}ms`;
}

export function formatAuditDurationMs(startedAt: string, endedAt: string): string {
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  if (Number.isNaN(start) || Number.isNaN(end)) {
    return "—";
  }
  return formatMs(end - start);
}

export function computeSpanDeltaMs(
  prevCreatedAt: string | null,
  currentCreatedAt: string,
): string | null {
  if (!prevCreatedAt) {
    return null;
  }
  const prev = Date.parse(prevCreatedAt);
  const curr = Date.parse(currentCreatedAt);
  if (Number.isNaN(prev) || Number.isNaN(curr)) {
    return null;
  }
  return `+${formatMs(curr - prev)}`;
}

export function computeTotalPages(total: number, pageSize: number): number {
  if (pageSize <= 0) {
    return 1;
  }
  return Math.max(1, Math.ceil(total / pageSize));
}
