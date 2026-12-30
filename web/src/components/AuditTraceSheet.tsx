import { useRef } from "react";
import {
  AlertTriangle,
  Check,
  Clock,
  FileSearch,
  Layers,
  LoaderCircle,
  Play,
  RefreshCw,
  ScrollText,
  ShieldAlert,
  X,
} from "lucide-react";
import type { AuditTraceDetail } from "@/api/client";
import { CopyButton } from "@/components/CopyButton";
import { staggerStyle } from "@/components/RefreshButton";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  buildTraceTimeline,
  computeSpanDeltaMs,
  formatAuditDurationMs,
  formatAuditTimestamp,
  formatGapMs,
  getAuditPlaneMeta,
  getAuditStatusMeta,
  isSpanStillRunning,
  summarizeTraceOutcome,
} from "@/lib/auditTraces";
import { auditStatusLabel } from "@/lib/enumLabels";
import { cn } from "@/lib/utils";

export interface AuditDetailErrorState {
  traceId: string;
  message: string;
  isNotFound: boolean;
}

export interface AuditTraceDetailState {
  detail: AuditTraceDetail | null;
  loading: boolean;
  error: AuditDetailErrorState | null;
}

interface AuditTraceSheetProps {
  traceId: string | null;
  state: AuditTraceDetailState;
  onClose: () => void;
  onRefresh: () => void;
  consumeCloseFocusTarget: () => HTMLElement | null;
}

export function AuditTraceSheet({
  traceId,
  state,
  onClose,
  onRefresh,
  consumeCloseFocusTarget,
}: AuditTraceSheetProps) {
  const { detail, loading, error } = state;
  const timings = detail
    ? buildTraceTimeline(detail.spans, detail.started_at, detail.ended_at)
    : [];
  const sheetContentRef = useRef<HTMLDivElement | null>(null);
  const isOpen = traceId !== null;

  function handleHeaderRefresh() {
    if (loading) {
      return;
    }
    onRefresh();
  }

  function handleRetryRefresh() {
    if (loading) {
      return;
    }
    sheetContentRef.current?.focus();
    onRefresh();
  }

  return (
    <Sheet
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <SheetContent
        ref={sheetContentRef}
        side="right"
        size="wide"
        data-testid="audit-trace-replay"
        className="max-w-3xl overflow-hidden p-0"
        onOpenAutoFocus={(event) => {
          if (loading && !detail) {
            event.preventDefault();
            sheetContentRef.current?.focus();
          }
        }}
        onCloseAutoFocus={(event) => {
          const target = consumeCloseFocusTarget();
          if (target?.isConnected) {
            event.preventDefault();
            target.focus();
          }
        }}
      >
        {traceId && (
          <>
            <SheetHeader className="shrink-0 bg-ds-surface">
              <div className="flex flex-wrap items-center gap-2">
                <ScrollText className="size-4 shrink-0 text-brand" aria-hidden="true" />
                <SheetTitle className="text-[15px] tracking-[-0.015em] text-balance">
                  全链路时间线回放
                </SheetTitle>
              </div>
              <SheetDescription className="max-w-[44ic] leading-[1.6] text-pretty">
                记录只追加、不修改，已脱敏。按时间顺序还原决策、安全控制、执行三层发生了什么。
              </SheetDescription>

              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-ds-hairline bg-ds-surface-subtle px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-medium text-ds-ink-secondary" title="trace_id">
                    轨迹编号
                  </div>
                  <code className="mt-0.5 block break-all font-mono text-[11.5px] font-medium text-ds-ink select-all">
                    {traceId}
                  </code>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <CopyButton value={traceId} label="复制轨迹编号" />
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-disabled={loading}
                    onClick={handleHeaderRefresh}
                    className="h-6 px-2 text-[11px]"
                  >
                    <RefreshCw
                      className={cn("size-3", loading && "motion-safe:animate-spin")}
                      aria-hidden="true"
                    />
                    <span>刷新</span>
                  </Button>
                </div>
              </div>

              {detail && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ds-ink-faint tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Layers className="size-3.5" aria-hidden="true" />
                      <span>
                        步骤数：<strong className="font-semibold text-ds-ink">{detail.span_count}</strong>
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="size-3.5" aria-hidden="true" />
                      <span>
                        总耗时：
                        <strong className="font-semibold text-ds-ink">
                          {formatAuditDurationMs(detail.started_at, detail.ended_at)}
                        </strong>
                      </span>
                    </span>
                    <span className="tabular-nums">起始：{formatAuditTimestamp(detail.started_at)}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {detail.planes.map((plane) => {
                      const planeMeta = getAuditPlaneMeta(plane);
                      return (
                        <Badge key={plane} variant={planeMeta.badgeVariant} title={plane}>
                          {planeMeta.label}
                        </Badge>
                      );
                    })}
                  </div>
                </div>
              )}
            </SheetHeader>

            <div key={traceId} className="overview-scroll motion-detail-in flex-1 overflow-y-auto px-5 py-4">
              {loading && !detail ? (
                <div role="status" aria-label="正在加载时间线" className="space-y-4">
                  <span className="sr-only">正在加载时间线</span>
                  {[0, 1, 2].map((index) => (
                    <div
                      key={index}
                      aria-hidden="true"
                      className="motion-row-in rounded-lg border border-ds-hairline bg-ds-surface px-4 py-3.5"
                      style={staggerStyle(index)}
                    >
                      <div className="flex items-center gap-2">
                        <Skeleton className="h-5 w-16 rounded-full" />
                        <Skeleton className="h-5 w-40 max-w-[50%]" />
                        <Skeleton className="ml-auto h-5 w-14 rounded-full" />
                      </div>
                      <Skeleton className="mt-3 h-3 w-72 max-w-[85%]" />
                      <Skeleton className="mt-2 h-3 w-52 max-w-[65%]" />
                    </div>
                  ))}
                </div>
              ) : error && !detail ? (
                error.isNotFound ? (
                  <div
                    role="alert"
                    data-testid="audit-trace-not-found"
                    className="rounded-lg border border-caution-border bg-caution-soft/55 p-5 text-xs"
                  >
                    <div className="flex items-start gap-2.5">
                      <FileSearch
                        className="mt-0.5 size-4 shrink-0 text-caution"
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="text-[13px] font-semibold text-caution-text text-balance">
                          没找到这条审计记录
                        </div>
                        <p className="max-w-[42ic] leading-[1.6] text-ds-ink-secondary text-pretty">
                          未能查到{" "}
                          <code className="break-all rounded bg-ds-surface/80 px-1 py-px font-mono text-[0.9em] text-ds-ink">
                            {traceId}
                          </code>{" "}
                          的审计记录。核对一下编号是不是完整，或者确认对应操作已经执行完并落库。
                        </p>
                        <p className="break-words font-mono text-[11px] text-caution-text/85">
                          {error.message}
                        </p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    role="alert"
                    className="space-y-3 rounded-lg border border-danger-border bg-danger-soft p-4 text-xs text-danger-text"
                  >
                    <div className="flex items-start gap-2">
                      <AlertTriangle
                        className="mt-0.5 size-4 shrink-0 text-danger"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 break-words">{error.message}</span>
                    </div>
                    <Button variant="secondary" size="sm" onClick={handleRetryRefresh}>
                      <RefreshCw className="size-3.5" aria-hidden="true" />
                      <span>重试加载</span>
                    </Button>
                  </div>
                )
              ) : detail ? (
                <div className="space-y-4">
                  {error && (
                    <div
                      role="alert"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-text"
                    >
                      <span className="min-w-0 break-words">刷新时间线失败：{error.message}</span>
                      <Button variant="secondary" size="sm" onClick={handleRetryRefresh}>
                        重试
                      </Button>
                    </div>
                  )}

                  {detail.spans.length === 0 ? (
                    <div className="rounded-lg border border-ds-hairline bg-ds-surface-subtle px-4 py-8 text-center text-xs text-ds-ink-faint">
                      这条轨迹还没有可展示的步骤记录。
                    </div>
                  ) : (
                    <>
                      <TraceOverview
                        detail={detail}
                        timings={timings}
                        onJump={(index) => {
                          const reduced = window.matchMedia(
                            "(prefers-reduced-motion: reduce)",
                          ).matches;
                          document
                            .getElementById(`audit-span-card-${index}`)
                            ?.scrollIntoView({
                              behavior: reduced ? "auto" : "smooth",
                              block: "center",
                            });
                        }}
                      />
                    <ol className="relative space-y-4 border-l border-ds-hairline pl-5">
                      {detail.spans.map((span, index) => {
                        const planeMeta = getAuditPlaneMeta(span.plane);
                        const statusMeta = getAuditStatusMeta(span.status);
                        const prevSpan = index > 0 ? detail.spans[index - 1] : null;
                        const delta = computeSpanDeltaMs(
                          prevSpan ? prevSpan.created_at : null,
                          span.created_at,
                        );
                        const payloadKeys = Object.keys(span.payload_json);
                        const payloadText =
                          payloadKeys.length > 0
                            ? JSON.stringify(span.payload_json, null, 2)
                            : null;
                        const isFailed = span.status === "FAILED";
                        const isDenied = span.status === "DENIED";
                        const timing = timings[index];
                        const stillRunning = isSpanStillRunning(detail.spans, index);
                        const isClosedStart = span.status === "STARTED" && !stillRunning;
                        const StatusIcon = isFailed
                          ? X
                          : isDenied
                            ? ShieldAlert
                            : stillRunning
                              ? LoaderCircle
                              : isClosedStart
                                ? Play
                                : Check;

                        return (
                          <li
                            key={span.id}
                            id={`audit-span-card-${index}`}
                            data-testid={`audit-span-${span.plane}-${span.action}`}
                            style={{
                              ...staggerStyle(index),
                              marginLeft: timing ? timing.depth * 18 : 0,
                            }}
                            className={cn(
                              "motion-row-in relative scroll-mt-4 rounded-lg border bg-ds-surface",
                              isFailed
                                ? "border-danger-border"
                                : isDenied
                                  ? "border-caution-border"
                                  : "border-ds-hairline",
                            )}
                          >
                            <span
                              aria-hidden="true"
                              className={cn(
                                "absolute top-3.5 flex size-5 items-center justify-center rounded-full text-white ring-2 ring-ds-surface",
                                isFailed
                                  ? "bg-danger"
                                  : isDenied
                                    ? "bg-caution"
                                    : stillRunning
                                      ? "bg-brand"
                                      : planeMeta.dotClass,
                              )}
                              style={{ left: -30 - (timing ? timing.depth * 18 : 0) }}
                            >
                              <StatusIcon
                                className={cn(
                                  "size-3",
                                  stillRunning && "motion-safe:animate-spin",
                                )}
                              />
                            </span>

                            <div
                              className={cn(
                                "flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5",
                                isFailed
                                  ? "border-danger-border bg-danger-soft/45"
                                  : isDenied
                                    ? "border-caution-border bg-caution-soft/55"
                                    : "border-ds-hairline bg-ds-surface-subtle/60",
                              )}
                            >
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                <span className="font-mono text-[11px] font-semibold text-ds-ink-faint tabular-nums">
                                  #{index + 1}
                                </span>
                                <Badge variant={planeMeta.badgeVariant} title={span.plane}>{planeMeta.label}</Badge>
                                <code className="break-all rounded border border-ds-hairline bg-ds-surface px-1.5 py-0.5 font-mono text-[11px] font-medium text-ds-ink">
                                  {span.action}
                                </code>
                                <Badge variant={statusMeta.badgeVariant} title={span.status}>
                                  <span className="size-1.5 rounded-full bg-current opacity-70" aria-hidden="true" />
                                  {isClosedStart ? "已开始" : auditStatusLabel(span.status)}
                                </Badge>
                              </div>

                              <div className="flex shrink-0 items-center gap-2 text-[11px] text-ds-ink-faint tabular-nums">
                                {delta && (
                                  <span className="rounded bg-ds-surface-muted px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary">
                                    {delta}
                                  </span>
                                )}
                                <span>{formatAuditTimestamp(span.created_at)}</span>
                              </div>
                            </div>

                            {timing && (
                              <div
                                className="flex items-center gap-2 border-b border-ds-hairline px-4 py-2"
                                title="这一步在整条链路中的位置与到下一步的间隔"
                              >
                                <div
                                  className="relative h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-ds-surface-muted"
                                  role="img"
                                  aria-label={
                                    index === detail.spans.length - 1
                                      ? `第 ${index + 1} 步位于链路 ${Math.round(timing.offsetPct)}% 处，最后一步`
                                      : `第 ${index + 1} 步位于链路 ${Math.round(timing.offsetPct)}% 处，到下一步间隔 ${formatGapMs(timing.gapMs)}`
                                  }
                                >
                                  <span
                                    className={cn(
                                      "chart-bar-grow absolute top-0 h-full rounded-full",
                                      isFailed
                                        ? "bg-danger"
                                        : isDenied
                                          ? "bg-caution"
                                          : planeMeta.dotClass,
                                    )}
                                    style={{
                                      left: `${Math.min(timing.offsetPct, 100 - Math.max(timing.gapPct, 1.2))}%`,
                                      width: `${Math.max(timing.gapPct, 1.2)}%`,
                                      animationDelay: `${Math.min(index, 8) * 80}ms`,
                                    }}
                                  />
                                </div>
                                <span className="shrink-0 text-[11px] text-ds-ink-faint tabular-nums">
                                  {index === detail.spans.length - 1
                                    ? "最后一步"
                                    : `到下一步 ${formatGapMs(timing.gapMs)}`}
                                </span>
                              </div>
                            )}

                            <div className="space-y-4 px-4 py-3.5 text-xs">
                              <dl className="grid grid-cols-1 gap-x-4 gap-y-2.5 sm:grid-cols-2">
                                <div className="min-w-0">
                                  <dt className="text-[11.5px] font-medium text-ds-ink-secondary" title="actor_id">
                                    主体
                                  </dt>
                                  <dd className="mt-0.5">
                                    <code className="break-all font-mono text-[11.5px] text-ds-ink">
                                      {span.actor_id}
                                    </code>
                                  </dd>
                                </div>

                                {span.plugin_id && (
                                  <div className="min-w-0">
                                    <dt className="text-[11.5px] font-medium text-ds-ink-secondary">
                                      插件 / 工具
                                    </dt>
                                    <dd className="mt-0.5">
                                      <code className="break-all font-mono text-[11.5px] text-ds-ink">
                                        {span.plugin_id}
                                        {span.tool_name ? `/${span.tool_name}` : ""}
                                      </code>
                                    </dd>
                                  </div>
                                )}

                                {span.skill_id && (
                                  <div className="min-w-0">
                                    <dt className="text-[11.5px] font-medium text-ds-ink-secondary" title="skill_id">
                                      技能
                                    </dt>
                                    <dd className="mt-0.5">
                                      <code className="break-all font-mono text-[11.5px] text-ds-ink">
                                        {span.skill_id}
                                      </code>
                                    </dd>
                                  </div>
                                )}

                                <div className="min-w-0">
                                  <div className="flex items-center justify-between gap-2">
                                    <dt className="text-[11.5px] font-medium text-ds-ink-secondary" title="span_id">
                                      步骤编号
                                    </dt>
                                    <CopyButton value={span.id} label={`复制步骤编号 ${span.id}`} />
                                  </div>
                                  <dd className="mt-0.5">
                                    <code className="break-all font-mono text-[11px] text-ds-ink-secondary select-all">
                                      {span.id}
                                    </code>
                                  </dd>
                                </div>

                                {span.parent_span_id && (
                                  <div className="min-w-0 sm:col-span-2">
                                    <div className="flex items-center justify-between gap-2">
                                      <dt className="text-[11.5px] font-medium text-ds-ink-secondary" title="parent_span_id">
                                        父步骤编号
                                      </dt>
                                      <CopyButton
                                        value={span.parent_span_id}
                                        label={`复制父步骤编号 ${span.parent_span_id}`}
                                      />
                                    </div>
                                    <dd className="mt-0.5">
                                      <code className="break-all font-mono text-[11px] text-ds-ink-secondary select-all">
                                        {span.parent_span_id}
                                      </code>
                                    </dd>
                                  </div>
                                )}
                              </dl>

                              {payloadText && (
                                <div className="space-y-1.5">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11.5px] font-medium text-ds-ink-secondary" title="payload_json">
                                      脱敏载荷
                                    </span>
                                    <CopyButton
                                      value={payloadText}
                                      label={`复制步骤 #${index + 1} 脱敏载荷`}
                                    />
                                  </div>
                                  <pre className="overview-scroll max-h-64 overflow-auto rounded-xl border border-ds-hairline bg-ds-surface-subtle p-3 font-mono text-[11.5px] leading-[1.6] text-ds-ink">
                                    {payloadText}
                                  </pre>
                                </div>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                    </>
                  )}
                </div>
              ) : null}
            </div>

            <SheetFooter className="shrink-0 bg-ds-surface">
              <Button variant="secondary" size="sm" onClick={onClose}>
                关闭时间线
              </Button>
            </SheetFooter>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

const PLANE_ORDER = ["decision", "control", "execution"] as const;

/**
 * Execution-at-a-glance: outcome headline + three-plane swimlane trail.
 * Pattern borrowed from affectUI Agent Trail / Agent Lanes / Trace
 * Waterfall and Kokonut AI Plan (rail fills to current step) — reimplemented
 * with ds tokens, no external code or dependencies.
 */
function TraceOverview({
  detail,
  timings,
  onJump,
}: {
  detail: AuditTraceDetail;
  timings: ReturnType<typeof buildTraceTimeline>;
  onJump: (index: number) => void;
}) {
  const outcome = summarizeTraceOutcome(detail.spans, timings);
  const outcomeCls =
    outcome.kind === "failed"
      ? "border-danger-border bg-danger-soft text-danger-text"
      : outcome.kind === "denied"
        ? "border-caution-border bg-caution-soft/55 text-caution-text"
        : outcome.kind === "started"
          ? "border-ds-hairline bg-brand-soft text-brand-soft-text"
          : "border-safe-border bg-safe-soft text-ds-ink";

  return (
    <section
      data-testid="audit-trace-overview"
      className="motion-detail-in rounded-lg border border-ds-hairline bg-ds-surface px-4 py-3.5"
      aria-label="执行过程总览"
    >
      <div className={cn("rounded-md border px-3 py-2 text-[13px] font-semibold", outcomeCls)}>
        {outcome.headline}
        <span className="ml-2 font-normal tabular-nums opacity-80">
          总耗时 {formatAuditDurationMs(detail.started_at, detail.ended_at)}
          {outcome.slowestIndex !== null && outcome.slowestGapMs > 0
            ? ` · 最大间隔在第 ${outcome.slowestIndex + 1} 步后（${formatGapMs(outcome.slowestGapMs)}）`
            : ""}
        </span>
      </div>

      <div className="mt-3 space-y-1.5">
        {PLANE_ORDER.map((plane) => {
          const meta = getAuditPlaneMeta(plane);
          const laneSpans = detail.spans
            .map((span, index) => ({ span, index }))
            .filter(({ span }) => span.plane === plane);
          // 同泳道节点最小水平间距：真实步骤常在数毫秒内连续落库，
          // 纯按时间定位会完全重叠、点不到早发生的节点。
          const laneLefts = laneSpans.map(({ index }) =>
            Math.min(98, Math.max(2, timings[index]?.offsetPct ?? 0)),
          );
          for (let i = 1; i < laneLefts.length; i += 1) {
            laneLefts[i] = Math.max(laneLefts[i], laneLefts[i - 1] + 4);
          }
          for (let i = laneLefts.length - 1; i >= 0; i -= 1) {
            const cap = i === laneLefts.length - 1 ? 98 : laneLefts[i + 1] - 4;
            laneLefts[i] = Math.min(laneLefts[i], cap);
          }
          return (
            <div key={plane} className="flex items-center gap-2">
              <span className="w-14 shrink-0 text-right text-[11px] font-medium text-ds-ink-secondary">
                {meta.shortLabel}
              </span>
              <div className="relative h-6 min-w-0 flex-1">
                <span
                  aria-hidden="true"
                  className="absolute left-0 right-0 top-1/2 h-px -translate-y-1/2 bg-ds-hairline"
                />
                {laneSpans.map(({ span, index }, laneIndex) => {
                  const isFailed = span.status === "FAILED";
                  const isDenied = span.status === "DENIED";
                  const stillRunning = isSpanStillRunning(detail.spans, index);
                  const isClosedStart = span.status === "STARTED" && !stillRunning;
                  const Icon = isFailed
                    ? X
                    : isDenied
                      ? ShieldAlert
                      : stillRunning
                        ? LoaderCircle
                        : isClosedStart
                          ? Play
                          : Check;
                  return (
                    <button
                      key={span.id}
                      type="button"
                      onClick={() => onJump(index)}
                      title={`第 ${index + 1} 步 · ${span.action} · ${isClosedStart ? "已开始" : auditStatusLabel(span.status)}`}
                      aria-label={`跳到第 ${index + 1} 步 ${span.action}`}
                      className={cn(
                        "motion-row-in absolute top-1/2 flex size-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full text-white ring-2 ring-ds-surface transition-transform hover:scale-125 focus-visible:scale-125",
                        isFailed
                          ? "bg-danger"
                          : isDenied
                            ? "bg-caution"
                            : stillRunning
                              ? "bg-brand"
                              : meta.dotClass,
                      )}
                      style={{
                        left: `${laneLefts[laneIndex]}%`,
                        animationDelay: `${Math.min(index, 8) * 80}ms`,
                      }}
                    >
                      <Icon
                        className={cn(
                          "size-3",
                          stillRunning && "motion-safe:animate-spin",
                        )}
                        aria-hidden="true"
                      />
                    </button>
                  );
                })}
                {laneSpans.length === 0 && (
                  <span className="absolute left-1 top-1/2 -translate-y-1/2 text-[11px] text-ds-ink-faint">
                    这层没有记录
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-[11px] leading-[1.6] text-ds-ink-faint">
        点任意节点跳到对应步骤。节点位置按发生时间排，越靠右越晚；红是故障、黄是被拦下、转圈是还在跑。
      </p>
    </section>
  );
}
