import {
  type FormEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Eye,
  PanelRightOpen,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Search,
} from "lucide-react";
import {
  ApiError,
  type AuditTraceDetail,
  type AuditTraceSummary,
  type AuthSession,
  fetchAuditTraceDetail,
  fetchAuditTraces,
  formatApiError,
} from "@/api/client";
import {
  type AuditDetailErrorState,
  AuditTraceSheet,
} from "@/components/AuditTraceSheet";
import { useConsole } from "@/components/ConsoleContext";
import { CopyButton } from "@/components/CopyButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AUDIT_PLANE_FILTER_OPTIONS,
  AUDIT_STATUS_FILTER_OPTIONS,
  type AuditFilterOption,
  type AuditPlaneFilterValue,
  type AuditStatusFilterValue,
  buildAuditFilterKey,
  buildAuditListKey,
  buildAuditSearchParams,
  computeTotalPages,
  formatAuditDurationMs,
  formatAuditTimestamp,
  getAuditPlaneMeta,
  getAuditStatusMeta,
  isAuditTraceNotFoundError,
  parseAuditStatusParam,
  parseTraceIdParam,
  planeFilterToApi,
  statusFilterToApi,
} from "@/lib/auditTraces";
import { cn } from "@/lib/utils";

interface SegmentedFilterGroupProps<T extends string> {
  ariaLabel: string;
  options: readonly AuditFilterOption<T>[];
  value: T;
  dangerValue?: T;
  onChange: (nextValue: T) => void;
}

function SegmentedFilterGroup<T extends string>({
  ariaLabel,
  options,
  value,
  dangerValue,
  onChange,
}: SegmentedFilterGroupProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="inline-flex flex-wrap items-center gap-1 rounded-md border border-ds-hairline bg-ds-surface-subtle p-1"
    >
      {options.map((item) => {
        const isActive = value === item.value;
        const isDanger = dangerValue !== undefined && item.value === dangerValue;
        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={isActive}
            onClick={() => onChange(item.value)}
            className={cn(
              "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface",
              isDanger ? "focus-visible:ring-danger/35" : "focus-visible:ring-[var(--brand-ring)]",
              isActive
                ? isDanger
                  ? "bg-ds-surface text-danger shadow-xs"
                  : "bg-ds-surface text-brand-soft-text shadow-xs"
                : "text-ds-ink-faint hover:text-ds-ink",
            )}
          >
            {isDanger && <span className="size-1.5 rounded-full bg-danger" aria-hidden="true" />}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}

interface AuditTracesPageProps {
  session: AuthSession;
  onAuthExpired: () => void;
}

const PAGE_SIZE = 15;

export function AuditTracesPage({ session, onAuthExpired }: AuditTracesPageProps) {
  const { dataVersion } = useConsole();
  const [searchParams, setSearchParams] = useSearchParams();

  const selectedTraceId = parseTraceIdParam(searchParams.get("trace_id"));
  const statusFilter = parseAuditStatusParam(searchParams.get("status"));

  const [lookupInput, setLookupInput] = useState(selectedTraceId ?? "");
  const [planeFilter, setPlaneFilter] = useState<AuditPlaneFilterValue>("ALL");
  const filterKey = buildAuditFilterKey(planeFilter, statusFilter);
  const [pageState, setPageState] = useState<{ key: string; page: number }>({
    key: filterKey,
    page: 1,
  });
  const currentPage = pageState.key === filterKey ? pageState.page : 1;
  const currentListKey = buildAuditListKey(planeFilter, statusFilter, currentPage);

  const [traces, setTraces] = useState<AuditTraceSummary[]>([]);
  const [loadedFilterKey, setLoadedFilterKey] = useState<string | null>(null);
  const [loadedListKey, setLoadedListKey] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [hasNext, setHasNext] = useState(false);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<{ listKey: string; message: string } | null>(null);

  const [detail, setDetail] = useState<AuditTraceDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<AuditDetailErrorState | null>(null);

  const activeTokenRef = useRef<string | null>(session.accessToken);
  const listSeqRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);
  const loadedDetailTraceIdRef = useRef<string | null>(null);
  const lastDataVersionRef = useRef(dataVersion);
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const onAuthExpiredRef = useRef(onAuthExpired);

  useEffect(() => {
    onAuthExpiredRef.current = onAuthExpired;
  }, [onAuthExpired]);

  useEffect(() => {
    setLookupInput(selectedTraceId ?? "");
  }, [selectedTraceId]);

  const loadTraces = useCallback(async () => {
    if (activeTokenRef.current !== session.accessToken) {
      return;
    }

    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const seq = ++listSeqRef.current;

    setListLoading(true);
    setListError(null);
    try {
      const result = await fetchAuditTraces(
        session.accessToken,
        {
          page: currentPage,
          pageSize: PAGE_SIZE,
          plane: planeFilterToApi(planeFilter),
          status: statusFilterToApi(statusFilter),
        },
        controller.signal,
      );
      if (
        activeTokenRef.current !== session.accessToken ||
        controller.signal.aborted ||
        seq !== listSeqRef.current
      ) {
        return;
      }
      setTraces(result.traces);
      setLoadedFilterKey(filterKey);
      setLoadedListKey(currentListKey);
      setTotal(result.total);
      setHasNext(result.has_next);
    } catch (err) {
      if (
        controller.signal.aborted ||
        activeTokenRef.current !== session.accessToken ||
        seq !== listSeqRef.current
      ) {
        return;
      }
      const msg = formatApiError(err, onAuthExpiredRef.current, "加载审计轨迹列表失败");
      if (msg) {
        setListError({ listKey: currentListKey, message: msg });
      }
    } finally {
      if (activeTokenRef.current === session.accessToken && seq === listSeqRef.current) {
        setListLoading(false);
      }
    }
  }, [session.accessToken, currentPage, planeFilter, statusFilter, filterKey, currentListKey]);

  const loadTraceDetail = useCallback(
    async (traceId: string) => {
      if (activeTokenRef.current !== session.accessToken) {
        return;
      }

      detailAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;
      const seq = ++detailSeqRef.current;

      setDetailLoading(true);
      setDetailError(null);
      if (loadedDetailTraceIdRef.current !== traceId) {
        setDetail(null);
        loadedDetailTraceIdRef.current = null;
      }
      try {
        const result = await fetchAuditTraceDetail(
          session.accessToken,
          traceId,
          controller.signal,
        );
        if (
          activeTokenRef.current !== session.accessToken ||
          controller.signal.aborted ||
          seq !== detailSeqRef.current
        ) {
          return;
        }
        loadedDetailTraceIdRef.current = result.trace_id;
        setDetail(result);
        setDetailError(null);
      } catch (err) {
        if (
          controller.signal.aborted ||
          activeTokenRef.current !== session.accessToken ||
          seq !== detailSeqRef.current
        ) {
          return;
        }
        const msg = formatApiError(
          err,
          onAuthExpiredRef.current,
          `加载 trace ${traceId} 时间线失败`,
        );
        if (msg) {
          const isNotFound = isAuditTraceNotFoundError(
            err instanceof ApiError ? { status: err.status, errorCode: err.errorCode } : null,
          );
          if (isNotFound) {
            setDetail(null);
            loadedDetailTraceIdRef.current = null;
          }
          setDetailError({ traceId, message: msg, isNotFound });
        }
      } finally {
        if (activeTokenRef.current === session.accessToken && seq === detailSeqRef.current) {
          setDetailLoading(false);
        }
      }
    },
    [session.accessToken],
  );

  useEffect(() => {
    activeTokenRef.current = session.accessToken;
    setTraces([]);
    setLoadedFilterKey(null);
    setLoadedListKey(null);
    setTotal(0);
    setHasNext(false);
    setListError(null);
    setDetail(null);
    setDetailError(null);
    loadedDetailTraceIdRef.current = null;
    lastTriggerRef.current = null;

    return () => {
      activeTokenRef.current = null;
      listSeqRef.current += 1;
      listAbortRef.current?.abort();
      detailSeqRef.current += 1;
      detailAbortRef.current?.abort();
    };
  }, [session.accessToken]);

  useEffect(() => {
    void loadTraces();
    return () => {
      listSeqRef.current += 1;
      listAbortRef.current?.abort();
    };
  }, [loadTraces]);

  useEffect(() => {
    if (!selectedTraceId) {
      detailSeqRef.current += 1;
      detailAbortRef.current?.abort();
      loadedDetailTraceIdRef.current = null;
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    void loadTraceDetail(selectedTraceId);
    return () => {
      detailSeqRef.current += 1;
      detailAbortRef.current?.abort();
    };
  }, [selectedTraceId, loadTraceDetail]);

  useEffect(() => {
    if (dataVersion === lastDataVersionRef.current) {
      return;
    }
    lastDataVersionRef.current = dataVersion;
    void loadTraces();
    if (selectedTraceId) {
      void loadTraceDetail(selectedTraceId);
    }
  }, [dataVersion, loadTraces, loadTraceDetail, selectedTraceId]);

  const consumeCloseFocusTarget = useCallback(() => {
    const target = lastTriggerRef.current;
    lastTriggerRef.current = null;
    return target;
  }, []);

  function captureActiveTrigger(fallbackTrigger?: HTMLElement | null) {
    const activeEl = document.activeElement;
    if (activeEl instanceof HTMLElement && activeEl !== document.body) {
      lastTriggerRef.current = activeEl;
      return;
    }
    if (fallbackTrigger) {
      lastTriggerRef.current = fallbackTrigger;
    }
  }

  function openTrace(traceId: string, fallbackTrigger?: HTMLElement | null) {
    const cleaned = traceId.trim();
    if (!cleaned) {
      return;
    }
    captureActiveTrigger(fallbackTrigger);
    if (cleaned === selectedTraceId) {
      void loadTraceDetail(cleaned);
      return;
    }
    setSearchParams(buildAuditSearchParams(searchParams, { traceId: cleaned }));
  }

  function handleTraceRowClick(
    event: MouseEvent<HTMLTableRowElement>,
    traceId: string,
  ) {
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest("button, a, input, select, textarea, [role='button']")
    ) {
      return;
    }
    if (window.getSelection()?.toString().trim()) {
      return;
    }
    const actionButton = event.currentTarget.querySelector<HTMLElement>(
      'button[data-trace-action="open"]',
    );
    openTrace(traceId, actionButton);
  }

  function closeTrace() {
    if (!selectedTraceId) {
      return;
    }
    setSearchParams(buildAuditSearchParams(searchParams, { traceId: null }));
  }

  function handlePlaneFilterChange(nextPlane: AuditPlaneFilterValue) {
    if (nextPlane === planeFilter) {
      return;
    }
    setPlaneFilter(nextPlane);
    setPageState({ key: buildAuditFilterKey(nextPlane, statusFilter), page: 1 });
  }

  function handleStatusFilterChange(nextStatus: AuditStatusFilterValue) {
    const currentParam = searchParams.get("status");
    const expectedParam = nextStatus === "ALL" ? null : nextStatus;
    if (nextStatus === statusFilter && currentParam === expectedParam) {
      return;
    }
    setPageState({ key: buildAuditFilterKey(planeFilter, nextStatus), page: 1 });
    setSearchParams(buildAuditSearchParams(searchParams, { status: nextStatus }));
  }

  function handleResetFilters() {
    setPlaneFilter("ALL");
    setPageState({ key: buildAuditFilterKey("ALL", "ALL"), page: 1 });
    if (statusFilter !== "ALL" || searchParams.has("status")) {
      setSearchParams(buildAuditSearchParams(searchParams, { status: "ALL" }));
    }
  }

  function handleLookupSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = lookupInput.trim();
    if (!cleaned) {
      closeTrace();
      return;
    }
    openTrace(cleaned);
  }

  function handleRefreshAll() {
    void loadTraces();
    if (selectedTraceId) {
      void loadTraceDetail(selectedTraceId);
    }
  }

  const visibleTraces = loadedListKey === currentListKey ? traces : [];
  const visibleListError =
    listError && listError.listKey === currentListKey ? listError.message : null;
  const effectiveListLoading =
    listLoading || (loadedListKey !== currentListKey && visibleListError === null);
  const totalUnavailable =
    loadedFilterKey !== filterKey && (effectiveListLoading || visibleListError !== null);
  const totalPages = computeTotalPages(total, PAGE_SIZE);
  const canGoNext = loadedListKey === currentListKey && hasNext && !effectiveListLoading;
  const hasActiveFilter = planeFilter !== "ALL" || statusFilter !== "ALL";
  const activePlaneOption =
    AUDIT_PLANE_FILTER_OPTIONS.find((item) => item.value === planeFilter) ??
    AUDIT_PLANE_FILTER_OPTIONS[0];
  const activeStatusMeta = statusFilter !== "ALL" ? getAuditStatusMeta(statusFilter) : null;

  const visibleDetail =
    selectedTraceId && detail && detail.trace_id === selectedTraceId ? detail : null;
  const visibleDetailError =
    selectedTraceId && detailError && detailError.traceId === selectedTraceId ? detailError : null;
  const effectiveDetailLoading =
    detailLoading ||
    (selectedTraceId !== null && visibleDetail === null && visibleDetailError === null);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[18px] font-semibold leading-tight tracking-[-0.02em] text-ds-ink text-balance">
            AuditTraces 全链路审计回放
          </h1>
          <p className="mt-1.5 max-w-[44ic] text-xs leading-[1.6] text-ds-ink-faint text-pretty">
            只追加（Append-Only）脱敏{" "}
            <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
              AuditSpan
            </code>{" "}
            时间线：按{" "}
            <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
              trace_id
            </code>{" "}
            还原跨决策层（decision）、安全控制层（control）与执行层（execution）的完整轨迹。
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={effectiveListLoading}
          onClick={handleRefreshAll}
        >
          <RefreshCw
            className={cn("size-3.5", effectiveListLoading && "motion-safe:animate-spin")}
            aria-hidden="true"
          />
          <span>刷新列表</span>
        </Button>
      </div>

      <section
        aria-label="审计轨迹态势概览"
        className="grid grid-cols-1 divide-y divide-ds-hairline overflow-hidden rounded-lg border border-ds-hairline bg-ds-surface sm:grid-cols-3 sm:divide-x sm:divide-y-0"
      >
        <div className="px-4 py-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-ds-ink-faint">
            <span
              className={cn(
                "size-2 rounded-full",
                statusFilter === "FAILED" ? "bg-danger" : "bg-brand",
              )}
              aria-hidden="true"
            />
            <span>匹配审计轨迹</span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-[24px] font-semibold leading-none tracking-[-0.03em] text-ds-ink tabular-nums">
              {totalUnavailable ? "—" : total}
            </span>
            <span className="text-xs text-ds-ink-faint tabular-nums">
              条 · 第&nbsp;{currentPage}&nbsp;/&nbsp;{totalUnavailable ? "—" : totalPages}&nbsp;页
            </span>
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-[11px] font-medium text-ds-ink-faint">当前筛选口径</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Badge variant={planeFilter === "ALL" ? "neutral" : getAuditPlaneMeta(planeFilter).badgeVariant}>
              {activePlaneOption.label}
            </Badge>
            {activeStatusMeta ? (
              <Badge variant={activeStatusMeta.badgeVariant}>{activeStatusMeta.label}</Badge>
            ) : (
              <Badge variant="neutral">全部状态</Badge>
            )}
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-[11px] font-medium text-ds-ink-faint">右侧时间线抽屉</div>
          <div className="mt-1.5 flex items-center gap-2 text-xs">
            {selectedTraceId ? (
              <>
                <PanelRightOpen className="size-3.5 shrink-0 text-brand" aria-hidden="true" />
                <code
                  className="truncate font-mono text-[11.5px] text-ds-ink"
                  title={selectedTraceId}
                >
                  {selectedTraceId}
                </code>
              </>
            ) : (
              <span className="text-ds-ink-faint">点击任意轨迹行从右侧展开三层时间线</span>
            )}
          </div>
        </div>
      </section>

      <section
        aria-label="按 trace_id 精准回放"
        className="rounded-lg border border-ds-hairline bg-ds-surface p-4"
      >
        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={handleLookupSubmit}
        >
          <div className="min-w-0 flex-1 space-y-1.5">
            <label
              htmlFor="trace-id-lookup"
              className="block text-xs font-semibold text-ds-ink"
            >
              按{" "}
              <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
                trace_id
              </code>{" "}
              精准回放
            </label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-ds-ink-faint"
                aria-hidden="true"
              />
              <input
                id="trace-id-lookup"
                type="text"
                value={lookupInput}
                onChange={(e) => setLookupInput(e.target.value)}
                placeholder="输入或粘贴 trace_id（例如审批单或工具执行结果中的 UUID）"
                className="h-9 w-full rounded-md border border-ds-hairline-strong bg-ds-surface pl-8 pr-3 font-mono text-xs text-ds-ink placeholder:font-sans placeholder:text-ds-ink-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
              />
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button type="submit" variant="primary" size="md">
              <PanelRightOpen className="size-3.5" aria-hidden="true" />
              <span>回放时间线</span>
            </Button>
          </div>
        </form>
      </section>

      <section
        aria-label="层级与状态筛选"
        className="space-y-3 rounded-lg border border-ds-hairline bg-ds-surface px-4 py-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="w-12 shrink-0 text-[11px] font-medium text-ds-ink-faint">
              三权层级
            </span>
            <SegmentedFilterGroup
              ariaLabel="按三权分立层级筛选"
              options={AUDIT_PLANE_FILTER_OPTIONS}
              value={planeFilter}
              onChange={handlePlaneFilterChange}
            />
          </div>

          {hasActiveFilter && (
            <Button variant="ghost" size="sm" onClick={handleResetFilters}>
              <RotateCcw className="size-3.5" aria-hidden="true" />
              <span>重置筛选</span>
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <span className="w-12 shrink-0 text-[11px] font-medium text-ds-ink-faint">
            审计状态
          </span>
          <SegmentedFilterGroup
            ariaLabel="按审计状态筛选"
            options={AUDIT_STATUS_FILTER_OPTIONS}
            value={statusFilter}
            dangerValue="FAILED"
            onChange={handleStatusFilterChange}
          />
        </div>
      </section>

      {visibleListError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-text"
        >
          <div className="flex min-w-0 items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
            <span className="min-w-0 break-words">{visibleListError}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {currentPage > 1 && visibleTraces.length === 0 && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setPageState({ key: filterKey, page: Math.max(1, currentPage - 1) })}
              >
                <ChevronLeft className="size-3.5" aria-hidden="true" />
                <span>返回上一页</span>
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => void loadTraces()}>
              <RefreshCw className="size-3.5" aria-hidden="true" />
              <span>重试</span>
            </Button>
          </div>
        </div>
      )}

      {effectiveListLoading && visibleTraces.length === 0 ? (
        <div className="rounded-lg border border-ds-hairline bg-ds-surface px-5 py-10 text-center text-xs text-ds-ink-faint">
          正在加载审计轨迹摘要...
        </div>
      ) : visibleListError && visibleTraces.length === 0 ? null : visibleTraces.length === 0 ? (
        <div className="rounded-lg border border-ds-hairline bg-ds-surface px-5 py-10 text-center">
          <ScrollText className="mx-auto size-5 text-ds-ink-faint" aria-hidden="true" />
          <p className="mt-2.5 text-[14px] font-semibold tracking-[-0.01em] text-ds-ink text-balance">
            当前筛选条件下暂无审计轨迹记录
          </p>
          <p className="mx-auto mt-1.5 max-w-[38ic] text-xs leading-[1.6] text-ds-ink-faint text-pretty">
            {hasActiveFilter
              ? "可以尝试重置层级或状态筛选条件查看全部审计轨迹。"
              : "触发工具测试、审批或查看 Skill 详情后，跨三层 AuditSpan 将自动落库展示。"}
          </p>
          {hasActiveFilter && (
            <div className="mt-3">
              <Button variant="secondary" size="sm" onClick={handleResetFilters}>
                <RotateCcw className="size-3.5" aria-hidden="true" />
                <span>查看全部轨迹</span>
              </Button>
            </div>
          )}
        </div>
      ) : (
        <section
          aria-label="审计轨迹列表"
          aria-busy={effectiveListLoading}
          className={cn(
            "overflow-hidden rounded-lg border border-ds-hairline bg-ds-surface transition-opacity",
            effectiveListLoading && "opacity-70",
          )}
        >
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-ds-hairline bg-ds-surface-subtle text-[11px] font-medium tracking-[0.01em] text-ds-ink-faint">
                  <th
                    scope="col"
                    className="whitespace-nowrap px-4 py-2.5 font-mono text-[10.5px] font-medium"
                  >
                    trace_id
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3.5 py-2.5 font-medium">
                    涉及层级
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3.5 py-2.5 font-medium">
                    动作摘要
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3.5 py-2.5 font-medium">
                    主体 / 目标
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3.5 py-2.5 font-medium">
                    状态
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3.5 py-2.5 font-medium">
                    最近时间 / 耗时
                  </th>
                  <th
                    scope="col"
                    className="whitespace-nowrap px-4 py-2.5 text-right font-medium"
                  >
                    操作
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ds-hairline">
                {visibleTraces.map((trace) => {
                  const isSelected = trace.trace_id === selectedTraceId;
                  const statusMeta = getAuditStatusMeta(trace.latest_status);
                  const isFailed = trace.latest_status === "FAILED";

                  return (
                    <tr
                      key={trace.trace_id}
                      data-testid={`trace-row-${trace.trace_id}`}
                      onClick={(event) => handleTraceRowClick(event, trace.trace_id)}
                      className={cn(
                        "cursor-pointer transition-colors",
                        isSelected
                          ? "bg-brand-soft/45"
                          : isFailed
                            ? "bg-danger-soft/20 hover:bg-danger-soft/40"
                            : "hover:bg-ds-surface-subtle/70",
                      )}
                    >
                      <td className="px-4 py-3 align-top">
                        <div className="flex items-center gap-1.5">
                          <code
                            title={trace.trace_id}
                            className="inline-block max-w-[148px] truncate rounded border border-ds-hairline bg-ds-surface-subtle px-1.5 py-0.5 font-mono text-[11px] text-ds-ink"
                          >
                            {trace.trace_id}
                          </code>
                          <CopyButton
                            value={trace.trace_id}
                            label={`复制 trace_id ${trace.trace_id}`}
                          />
                        </div>
                        <div className="mt-1 text-[11px] text-ds-ink-faint tabular-nums">
                          {trace.span_count}&nbsp;spans
                        </div>
                      </td>

                      <td className="px-3.5 py-3 align-top">
                        <div className="flex flex-wrap gap-1">
                          {trace.planes.map((plane) => {
                            const planeMeta = getAuditPlaneMeta(plane);
                            return (
                              <Badge key={plane} variant={planeMeta.badgeVariant}>
                                {planeMeta.shortLabel}
                              </Badge>
                            );
                          })}
                        </div>
                      </td>

                      <td className="px-3.5 py-3 align-top">
                        <div className="flex max-w-[260px] flex-wrap gap-1">
                          {trace.actions.map((action) => (
                            <code
                              key={action}
                              className="whitespace-nowrap rounded border border-ds-hairline bg-ds-surface-subtle px-1.5 py-0.5 font-mono text-[10.5px] text-ds-ink-secondary"
                            >
                              {action}
                            </code>
                          ))}
                        </div>
                      </td>

                      <td className="px-3.5 py-3 align-top">
                        <div className="font-mono text-[11.5px] font-medium text-ds-ink">
                          {trace.actor_ids.join(", ")}
                        </div>
                        {trace.plugin_id && (
                          <div className="mt-0.5 font-mono text-[10.5px] text-ds-ink-faint">
                            {trace.plugin_id}
                            {trace.tool_name ? `/${trace.tool_name}` : ""}
                          </div>
                        )}
                        {trace.skill_id && (
                          <div className="mt-0.5 font-mono text-[10.5px] text-ds-ink-faint">
                            skill: {trace.skill_id}
                          </div>
                        )}
                      </td>

                      <td className="whitespace-nowrap px-3.5 py-3 align-top">
                        <Badge variant={statusMeta.badgeVariant} title={statusMeta.label}>
                          {trace.latest_status}
                        </Badge>
                      </td>

                      <td className="whitespace-nowrap px-3.5 py-3 align-top tabular-nums">
                        <div className="text-ds-ink-secondary">
                          {formatAuditTimestamp(trace.ended_at)}
                        </div>
                        <div className="mt-0.5 text-[11px] text-ds-ink-faint">
                          耗时&nbsp;{formatAuditDurationMs(trace.started_at, trace.ended_at)}
                        </div>
                      </td>

                      <td className="whitespace-nowrap px-4 py-3 text-right align-top">
                        <Button
                          variant={isSelected ? "primary" : "secondary"}
                          size="sm"
                          data-trace-action="open"
                          onClick={() => openTrace(trace.trace_id)}
                        >
                          <Eye className="size-3.5" aria-hidden="true" />
                          <span>{isSelected ? "已展开" : "查看时间线"}</span>
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ds-hairline bg-ds-surface-subtle px-4 py-2.5 text-xs">
            <span className="text-ds-ink-faint tabular-nums">
              第&nbsp;{currentPage}&nbsp;/&nbsp;{totalPages}&nbsp;页（共&nbsp;{total}&nbsp;条）
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={currentPage <= 1 || effectiveListLoading}
                onClick={() =>
                  setPageState({ key: filterKey, page: Math.max(1, currentPage - 1) })
                }
              >
                <ChevronLeft className="size-3.5" aria-hidden="true" />
                <span>上一页</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!canGoNext}
                onClick={() =>
                  setPageState({ key: filterKey, page: currentPage + 1 })
                }
              >
                <span>下一页</span>
                <ChevronRight className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </section>
      )}

      <AuditTraceSheet
        traceId={selectedTraceId}
        state={{
          detail: visibleDetail,
          loading: effectiveDetailLoading,
          error: visibleDetailError,
        }}
        onClose={closeTrace}
        onRefresh={() => {
          if (selectedTraceId) {
            void loadTraceDetail(selectedTraceId);
          }
        }}
        consumeCloseFocusTarget={consumeCloseFocusTarget}
      />
    </div>
  );
}
