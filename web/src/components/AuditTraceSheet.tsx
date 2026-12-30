import { useRef } from "react";
import {
  AlertTriangle,
  Clock,
  FileSearch,
  Layers,
  RefreshCw,
  ScrollText,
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
  computeSpanDeltaMs,
  formatAuditDurationMs,
  formatAuditTimestamp,
  getAuditPlaneMeta,
  getAuditStatusMeta,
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

                        return (
                          <li
                            key={span.id}
                            data-testid={`audit-span-${span.plane}-${span.action}`}
                            style={staggerStyle(index)}
                            className={cn(
                              "motion-row-in relative rounded-lg border bg-ds-surface",
                              isFailed ? "border-danger-border" : "border-ds-hairline",
                            )}
                          >
                            <span
                              aria-hidden="true"
                              className={cn(
                                "absolute -left-[25px] top-4 size-2.5 rounded-full ring-2 ring-ds-surface",
                                isFailed ? "bg-danger" : planeMeta.dotClass,
                              )}
                            />

                            <div
                              className={cn(
                                "flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5",
                                isFailed
                                  ? "border-danger-border bg-danger-soft/45"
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
                                  {auditStatusLabel(span.status)}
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
