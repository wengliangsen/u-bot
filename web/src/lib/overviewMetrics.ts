import type {
  ApprovalInfo,
  AuditTraceSummary,
  PluginInfo,
  SkillIndexItem,
} from "@/api/client";
import { summarizePluginCatalog } from "./toolTrigger.ts";

export const AUDIT_WINDOW_SIZE = 100;
export const ERROR_FREE_BASELINE_PCT = 90;
export const STATUS_MATRIX_SIZE = 48;
export const PLUGIN_HEALTH_TICKS = 24;

export type OverviewTraceCategory =
  | "COMPLETED"
  | "STARTED"
  | "PENDING"
  | "DENIED"
  | "FAILED";

export interface OverviewCounts {
  completed: number;
  started: number;
  pending: number;
  denied: number;
  failed: number;
  securityIntercept: number;
}

export interface ErrorFreeTrendPoint {
  index: number;
  label: string;
  completed: number;
  failed: number;
  total: number;
  rate: number;
}

export interface ErrorFreeMetrics {
  completed: number;
  failed: number;
  denominator: number;
  rate: number | null;
  trend: ErrorFreeTrendPoint[];
}

export interface DurationMetrics {
  sampleCount: number;
  avgMs: number | null;
  minMs: number | null;
  maxMs: number | null;
}

export interface PlaneCoverageMetrics {
  decision: number;
  control: number;
  execution: number;
  allThree: number;
}

export interface ApprovalStats {
  pending: number;
  approved: number;
  tokenIssued: number;
  rejected: number;
  expired: number;
  revoked: number;
}

export type MatrixSlot =
  | {
      kind: "trace";
      slotIndex: number;
      traceId: string;
      category: OverviewTraceCategory;
      pluginId: string | null;
      toolName: string | null;
      action: string;
      startedAt: string;
      durationMs: number | null;
    }
  | {
      kind: "empty";
      slotIndex: number;
    };

export interface PluginHealthSummary {
  id: string;
  version: string;
  sha256: string;
  verified: boolean;
  toolCount: number;
  toolNames: string[];
  traceCount: number;
  errorFreeRate: number | null;
  recentTicks: MatrixSlot[];
}

export interface SkillsByRoleStats {
  executor: number;
  approver: number;
  verifier: number;
  total: number;
}

export interface TimelineBucket {
  index: number;
  label: string;
  count: number;
}

export interface TimelineMetrics {
  buckets: TimelineBucket[];
  peakCount: number;
  peakLabel: string | null;
}

export interface OverviewMetrics {
  windowTotal: number;
  auditTotal: number;
  counts: OverviewCounts;
  errorFree: ErrorFreeMetrics;
  duration: DurationMetrics;
  planeCoverage: PlaneCoverageMetrics;
  approvalStats: ApprovalStats;
  plugins: PluginHealthSummary[];
  verifiedPluginCount: number;
  totalPluginCount: number;
  totalToolCount: number;
  skillsByRole: SkillsByRoleStats;
  timeline: TimelineMetrics;
  statusMatrix: MatrixSlot[];
}

export interface BuildOverviewMetricsInput {
  traces: readonly AuditTraceSummary[];
  auditTotal: number;
  approvals: readonly ApprovalInfo[];
  plugins: readonly PluginInfo[];
  skills: readonly SkillIndexItem[];
}

const MAX_TREND_BUCKETS = 12;
const MAX_TIMELINE_BUCKETS = 12;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const FIVE_MIN_MS = 5 * 60 * 1000;

interface ClassifiedTrace {
  trace: AuditTraceSummary;
  category: OverviewTraceCategory;
  startedAtMs: number | null;
  durationMs: number | null;
  originalIndex: number;
}

function parseTimestampMs(iso: string): number | null {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatBucketTime(ms: number, spanMs: number): string {
  const date = new Date(ms);
  const hh = pad2(date.getHours());
  const mm = pad2(date.getMinutes());
  if (spanMs >= ONE_DAY_MS) {
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hh}:${mm}`;
  }
  if (spanMs > 0 && spanMs < FIVE_MIN_MS) {
    return `${hh}:${mm}:${pad2(date.getSeconds())}`;
  }
  return `${hh}:${mm}`;
}

export function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) {
    return "—";
  }
  const clamped = Math.max(0, ms);
  if (clamped < 1000) {
    return `${Math.round(clamped)}ms`;
  }
  if (clamped < 60_000) {
    return `${(clamped / 1000).toFixed(2)}s`;
  }
  return `${(clamped / 60_000).toFixed(1)}m`;
}

/**
 * Split a duration into a rolling value + unit, mirroring formatDurationMs.
 * Rendered without thousands grouping (e.g. 999.6ms -> value 1000, "ms"),
 * matching formatDurationMs output exactly.
 */
export function durationParts(
  ms: number | null,
): { value: number; suffix: string; digits: number } | null {
  if (ms === null || !Number.isFinite(ms)) {
    return null;
  }
  const clamped = Math.max(0, ms);
  if (clamped < 1000) {
    return { value: Math.round(clamped), suffix: "ms", digits: 0 };
  }
  if (clamped < 60_000) {
    return { value: clamped / 1000, suffix: "s", digits: 2 };
  }
  return { value: clamped / 60_000, suffix: "m", digits: 1 };
}

export function classifyOverviewTrace(
  trace: AuditTraceSummary,
  pendingTraceIds: ReadonlySet<string>,
): OverviewTraceCategory {
  if (trace.latest_status === "FAILED") {
    return "FAILED";
  }
  if (trace.latest_status === "DENIED") {
    return "DENIED";
  }
  if (pendingTraceIds.has(trace.trace_id)) {
    return "PENDING";
  }
  if (trace.latest_status === "STARTED") {
    return "STARTED";
  }
  return "COMPLETED";
}

function buildMatrixSlots(items: readonly ClassifiedTrace[], size: number): MatrixSlot[] {
  const recent = items.slice(-size);
  const slots: MatrixSlot[] = recent.map((item, idx) => ({
    kind: "trace",
    slotIndex: idx,
    traceId: item.trace.trace_id,
    category: item.category,
    pluginId: item.trace.plugin_id,
    toolName: item.trace.tool_name,
    action: item.trace.actions[item.trace.actions.length - 1] ?? "audit.span",
    startedAt: item.trace.started_at,
    durationMs: item.durationMs,
  }));

  for (let i = slots.length; i < size; i += 1) {
    slots.push({ kind: "empty", slotIndex: i });
  }
  return slots;
}

function buildErrorFreeTrend(chronological: readonly ClassifiedTrace[]): ErrorFreeTrendPoint[] {
  const evaluated = chronological.filter(
    (item) => item.category === "COMPLETED" || item.category === "FAILED",
  );
  if (evaluated.length === 0) {
    return [];
  }

  const timestamps = evaluated
    .map((item) => item.startedAtMs)
    .filter((ms): ms is number => ms !== null);
  const spanMs =
    timestamps.length >= 2 ? timestamps[timestamps.length - 1] - timestamps[0] : 0;

  const bucketCount = Math.min(evaluated.length, MAX_TREND_BUCKETS);
  const points: ErrorFreeTrendPoint[] = [];

  for (let i = 0; i < bucketCount; i += 1) {
    const start = Math.floor((i * evaluated.length) / bucketCount);
    const end = Math.floor(((i + 1) * evaluated.length) / bucketCount);
    const slice = evaluated.slice(start, end);

    let completed = 0;
    let failed = 0;
    for (const item of slice) {
      if (item.category === "COMPLETED") {
        completed += 1;
      } else {
        failed += 1;
      }
    }

    const total = completed + failed;
    const representative = slice[slice.length - 1];
    const label =
      representative && representative.startedAtMs !== null
        ? formatBucketTime(representative.startedAtMs, spanMs)
        : `#${i + 1}`;

    points.push({
      index: i,
      label,
      completed,
      failed,
      total,
      rate: total > 0 ? (completed / total) * 100 : 0,
    });
  }

  return points;
}

function buildTimeline(chronological: readonly ClassifiedTrace[]): TimelineMetrics {
  const valid = chronological.filter(
    (item): item is ClassifiedTrace & { startedAtMs: number } => item.startedAtMs !== null,
  );
  if (valid.length === 0) {
    return { buckets: [], peakCount: 0, peakLabel: null };
  }

  const minMs = valid[0].startedAtMs;
  const maxMs = valid[valid.length - 1].startedAtMs;
  const spanMs = maxMs - minMs;

  if (spanMs <= 0) {
    const label = formatBucketTime(minMs, 0);
    return {
      buckets: [{ index: 0, label, count: valid.length }],
      peakCount: valid.length,
      peakLabel: label,
    };
  }

  const bucketCount = Math.min(Math.max(valid.length, 2), MAX_TIMELINE_BUCKETS);
  const stepMs = spanMs / bucketCount;
  const buckets: TimelineBucket[] = Array.from({ length: bucketCount }, (_, index) => ({
    index,
    label: formatBucketTime(minMs + index * stepMs, spanMs),
    count: 0,
  }));

  for (const item of valid) {
    const rawIdx = Math.floor(((item.startedAtMs - minMs) / spanMs) * bucketCount);
    const clampedIdx = Math.min(bucketCount - 1, Math.max(0, rawIdx));
    buckets[clampedIdx].count += 1;
  }

  let peakCount = 0;
  let peakLabel: string | null = null;
  for (const bucket of buckets) {
    if (bucket.count > peakCount) {
      peakCount = bucket.count;
      peakLabel = bucket.label;
    }
  }

  return { buckets, peakCount, peakLabel };
}

export function buildOverviewMetrics(input: BuildOverviewMetricsInput): OverviewMetrics {
  const { traces, auditTotal, approvals, plugins, skills } = input;

  const pendingTraceIds = new Set<string>();
  const approvalStats: ApprovalStats = {
    pending: 0,
    approved: 0,
    tokenIssued: 0,
    rejected: 0,
    expired: 0,
    revoked: 0,
  };

  for (const approval of approvals) {
    switch (approval.status) {
      case "PENDING":
        approvalStats.pending += 1;
        pendingTraceIds.add(approval.trace_id);
        break;
      case "APPROVED":
        approvalStats.approved += 1;
        break;
      case "TOKEN_ISSUED":
        approvalStats.tokenIssued += 1;
        break;
      case "REJECTED":
        approvalStats.rejected += 1;
        break;
      case "EXPIRED":
        approvalStats.expired += 1;
        break;
      case "REVOKED":
        approvalStats.revoked += 1;
        break;
    }
  }

  const classified: ClassifiedTrace[] = traces.map((trace, originalIndex) => {
    const startedAtMs = parseTimestampMs(trace.started_at);
    const endedAtMs = parseTimestampMs(trace.ended_at);
    const durationMs =
      startedAtMs !== null && endedAtMs !== null ? Math.max(0, endedAtMs - startedAtMs) : null;
    return {
      trace,
      category: classifyOverviewTrace(trace, pendingTraceIds),
      startedAtMs,
      durationMs,
      originalIndex,
    };
  });

  const chronological = [...classified].sort((a, b) => {
    if (a.startedAtMs !== null && b.startedAtMs !== null && a.startedAtMs !== b.startedAtMs) {
      return a.startedAtMs - b.startedAtMs;
    }
    if (a.startedAtMs !== null && b.startedAtMs === null) {
      return -1;
    }
    if (a.startedAtMs === null && b.startedAtMs !== null) {
      return 1;
    }
    return b.originalIndex - a.originalIndex;
  });

  const counts: OverviewCounts = {
    completed: 0,
    started: 0,
    pending: 0,
    denied: 0,
    failed: 0,
    securityIntercept: 0,
  };

  const planeCoverage: PlaneCoverageMetrics = {
    decision: 0,
    control: 0,
    execution: 0,
    allThree: 0,
  };

  let durationSum = 0;
  let durationCount = 0;
  let durationMin: number | null = null;
  let durationMax: number | null = null;

  for (const item of chronological) {
    switch (item.category) {
      case "COMPLETED":
        counts.completed += 1;
        break;
      case "STARTED":
        counts.started += 1;
        break;
      case "PENDING":
        counts.pending += 1;
        break;
      case "DENIED":
        counts.denied += 1;
        break;
      case "FAILED":
        counts.failed += 1;
        break;
    }

    const planes = new Set(item.trace.planes);
    const hasDecision = planes.has("decision");
    const hasControl = planes.has("control");
    const hasExecution = planes.has("execution");
    if (hasDecision) planeCoverage.decision += 1;
    if (hasControl) planeCoverage.control += 1;
    if (hasExecution) planeCoverage.execution += 1;
    if (hasDecision && hasControl && hasExecution) planeCoverage.allThree += 1;

    if (item.durationMs !== null) {
      durationSum += item.durationMs;
      durationCount += 1;
      durationMin = durationMin === null ? item.durationMs : Math.min(durationMin, item.durationMs);
      durationMax = durationMax === null ? item.durationMs : Math.max(durationMax, item.durationMs);
    }
  }

  counts.securityIntercept = counts.pending + counts.denied;

  const errorFreeDenom = counts.completed + counts.failed;
  const errorFree: ErrorFreeMetrics = {
    completed: counts.completed,
    failed: counts.failed,
    denominator: errorFreeDenom,
    rate: errorFreeDenom > 0 ? (counts.completed / errorFreeDenom) * 100 : null,
    trend: buildErrorFreeTrend(chronological),
  };

  const duration: DurationMetrics = {
    sampleCount: durationCount,
    avgMs: durationCount > 0 ? durationSum / durationCount : null,
    minMs: durationMin,
    maxMs: durationMax,
  };

  const pluginSummaries: PluginHealthSummary[] = plugins.map((plugin) => {
    const pluginTraces = chronological.filter((item) => item.trace.plugin_id === plugin.id);
    let pluginCompleted = 0;
    let pluginFailed = 0;
    for (const item of pluginTraces) {
      if (item.category === "COMPLETED") pluginCompleted += 1;
      else if (item.category === "FAILED") pluginFailed += 1;
    }
    const pluginDenom = pluginCompleted + pluginFailed;
    return {
      id: plugin.id,
      version: plugin.version,
      sha256: plugin.sha256,
      verified: plugin.verified,
      toolCount: plugin.tools.length,
      toolNames: plugin.tools.map((tool) => tool.name),
      traceCount: pluginTraces.length,
      errorFreeRate: pluginDenom > 0 ? (pluginCompleted / pluginDenom) * 100 : null,
      recentTicks: buildMatrixSlots(pluginTraces, PLUGIN_HEALTH_TICKS),
    };
  });

  const pluginCatalogStats = summarizePluginCatalog(plugins);

  const skillsByRole: SkillsByRoleStats = {
    executor: 0,
    approver: 0,
    verifier: 0,
    total: skills.length,
  };
  for (const skill of skills) {
    skillsByRole[skill.role] += 1;
  }

  return {
    windowTotal: chronological.length,
    auditTotal: Math.max(auditTotal, chronological.length),
    counts,
    errorFree,
    duration,
    planeCoverage,
    approvalStats,
    plugins: pluginSummaries,
    verifiedPluginCount: pluginCatalogStats.verifiedPlugins,
    totalPluginCount: pluginCatalogStats.totalPlugins,
    totalToolCount: pluginCatalogStats.totalTools,
    skillsByRole,
    timeline: buildTimeline(chronological),
    statusMatrix: buildMatrixSlots(chronological, STATUS_MATRIX_SIZE),
  };
}
