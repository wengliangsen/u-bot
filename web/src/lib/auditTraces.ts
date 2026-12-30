import type { AuditPlane, AuditStatus } from "@/api/client";
import { auditPlaneLabel, auditPlaneShortLabel, auditStatusLabel } from "./enumLabels.ts";

export type AuditPlaneFilterValue = "ALL" | AuditPlane;
export type AuditStatusFilterValue = "ALL" | AuditStatus;

export interface AuditFilterOption<T extends string> {
  value: T;
  label: string;
}

export const AUDIT_PLANE_FILTER_OPTIONS: readonly AuditFilterOption<AuditPlaneFilterValue>[] = [
  { value: "ALL", label: "全部层级" },
  { value: "decision", label: "决策层" },
  { value: "control", label: "安全控制层" },
  { value: "execution", label: "执行层" },
];

export const AUDIT_STATUS_FILTER_OPTIONS: readonly AuditFilterOption<AuditStatusFilterValue>[] = [
  { value: "ALL", label: "全部状态" },
  { value: "COMPLETED", label: "已完成" },
  { value: "STARTED", label: "进行中" },
  { value: "DENIED", label: "安全拦截" },
  { value: "FAILED", label: "执行故障" },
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
    label: auditPlaneLabel("decision"),
    shortLabel: auditPlaneShortLabel("decision"),
    badgeVariant: "outline",
    dotClass: "bg-ds-ink-secondary",
  },
  control: {
    label: auditPlaneLabel("control"),
    shortLabel: auditPlaneShortLabel("control"),
    badgeVariant: "caution",
    dotClass: "bg-caution",
  },
  execution: {
    label: auditPlaneLabel("execution"),
    shortLabel: auditPlaneShortLabel("execution"),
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
    label: auditStatusLabel("COMPLETED"),
    badgeVariant: "safe",
  },
  STARTED: {
    label: auditStatusLabel("STARTED"),
    badgeVariant: "brand",
  },
  DENIED: {
    label: auditStatusLabel("DENIED"),
    badgeVariant: "caution",
  },
  FAILED: {
    label: auditStatusLabel("FAILED"),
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

/* ---- Trace timeline model (swimlane + waterfall) ----
   Spans only carry created_at (no per-span end), so a span's "duration"
   is the gap until the next span; the last span runs to ended_at.
   Positions are percentages of the whole trace window. */

export interface TraceSpanTiming {
  id: string;
  offsetPct: number;
  gapPct: number;
  gapMs: number;
  depth: number;
}

export interface TraceOutcome {
  kind: "completed" | "denied" | "failed" | "started" | "empty";
  headline: string;
  failedIndex: number | null;
  deniedIndex: number | null;
  slowestIndex: number | null;
  slowestGapMs: number;
}

interface TimelineSpanLike {
  id: string;
  parent_span_id: string | null;
  status: AuditStatus;
  created_at: string;
}

export function buildTraceTimeline(
  spans: readonly TimelineSpanLike[],
  startedAt: string,
  endedAt: string,
): TraceSpanTiming[] {
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  const windowMs =
    Number.isNaN(start) || Number.isNaN(end) || end <= start ? 1 : end - start;
  const byId = new Map(spans.map((s) => [s.id, s]));
  const depthOf = (span: TimelineSpanLike): number => {
    let depth = 0;
    let cursor: TimelineSpanLike | undefined = span;
    const seen = new Set<string>();
    while (cursor?.parent_span_id && byId.has(cursor.parent_span_id) && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      depth += 1;
      cursor = byId.get(cursor.parent_span_id);
    }
    return Math.min(depth, 3);
  };
  return spans.map((span, index) => {
    const at = Date.parse(span.created_at);
    const offsetMs = Number.isNaN(at) || Number.isNaN(start) ? 0 : Math.max(0, at - start);
    const next = spans[index + 1];
    const nextAt = next ? Date.parse(next.created_at) : end;
    const gapMs =
      Number.isNaN(at) || Number.isNaN(nextAt) ? 0 : Math.max(0, nextAt - at);
    return {
      id: span.id,
      offsetPct: Math.min(100, (offsetMs / windowMs) * 100),
      gapPct: Math.min(100, (gapMs / windowMs) * 100),
      gapMs,
      depth: depthOf(span),
    };
  });
}

const TERMINAL_STATUSES: ReadonlySet<string> = new Set(["COMPLETED", "FAILED", "DENIED"]);

/**
 * Append-only STARTED pre-writes stay in the trace forever: ToolBus appends
 * STARTED before running a tool, then appends a terminal child span whose
 * parent_span_id points back at it. Such a STARTED record is history, not
 * "still running". It only counts as running when nothing closed it and the
 * trace's last span is not terminal either.
 */
export function isSpanStillRunning(
  spans: readonly TimelineSpanLike[],
  index: number,
): boolean {
  const span = spans[index];
  if (!span || span.status !== "STARTED") return false;
  const closedByChild = spans
    .slice(index + 1)
    .some((s) => s.parent_span_id === span.id && TERMINAL_STATUSES.has(s.status));
  if (closedByChild) return false;
  const last = spans[spans.length - 1];
  if (last && TERMINAL_STATUSES.has(last.status)) return false;
  return true;
}

export function summarizeTraceOutcome(
  spans: readonly TimelineSpanLike[],
  timings: readonly TraceSpanTiming[],
): TraceOutcome {
  if (spans.length === 0) {
    return {
      kind: "empty",
      headline: "这条轨迹还没有步骤记录",
      failedIndex: null,
      deniedIndex: null,
      slowestIndex: null,
      slowestGapMs: 0,
    };
  }
  const failedIndex = spans.findIndex((s) => s.status === "FAILED");
  const deniedIndex = spans.findIndex((s) => s.status === "DENIED");
  const startedIndex = spans.findIndex((_, i) => isSpanStillRunning(spans, i));
  let slowestIndex: number | null = null;
  let slowestGapMs = 0;
  timings.forEach((t, i) => {
    if (t.gapMs > slowestGapMs) {
      slowestGapMs = t.gapMs;
      slowestIndex = i;
    }
  });
  if (failedIndex >= 0) {
    return {
      kind: "failed",
      headline:
        failedIndex === spans.length - 1
          ? `执行到第 ${failedIndex + 1} 步出了故障，后面的步骤没有继续`
          : `第 ${failedIndex + 1} 步出了故障，后面还有 ${spans.length - failedIndex - 1} 步记录`,
      failedIndex,
      deniedIndex: deniedIndex >= 0 ? deniedIndex : null,
      slowestIndex,
      slowestGapMs,
    };
  }
  if (deniedIndex >= 0) {
    return {
      kind: "denied",
      headline: `第 ${deniedIndex + 1} 步被安全策略拦下，没有真正执行`,
      failedIndex: null,
      deniedIndex,
      slowestIndex,
      slowestGapMs,
    };
  }
  if (startedIndex >= 0) {
    return {
      kind: "started",
      headline: `还在执行中，停在第 ${startedIndex + 1} 步`,
      failedIndex: null,
      deniedIndex: null,
      slowestIndex,
      slowestGapMs,
    };
  }
  return {
    kind: "completed",
    headline: `${spans.length} 步全部走完，没有拦截也没有故障`,
    failedIndex: null,
    deniedIndex: null,
    slowestIndex,
    slowestGapMs,
  };
}

export function formatGapMs(ms: number): string {
  return formatMs(ms);
}

export function computeTotalPages(total: number, pageSize: number): number {
  if (pageSize <= 0) {
    return 1;
  }
  return Math.max(1, Math.ceil(total / pageSize));
}
