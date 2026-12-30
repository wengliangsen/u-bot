import {
  type FormEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import NumberFlow from "@number-flow/react";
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
import { RefreshButton, staggerStyle } from "@/components/RefreshButton";
import { Badge } from "@/components/ui/badge";
import { AuditTableSkeleton } from "@/components/ui/skeleton";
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
import { auditStatusLabel } from "@/lib/enumLabels";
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
  const groupRef = useRef<HTMLDivElement | null>(null);
  const [pill, setPill] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    const measure = () => {
      const active = group.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (active)
        setPill({
          left: active.offsetLeft,
          top: active.offsetTop,
          width: active.offsetWidth,
          height: active.offsetHeight,
        });
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(group);
    return () => ro?.disconnect();
  }, [value]);

  return (
    <div
      ref={groupRef}
      role="group"
      aria-label={ariaLabel}
      className="relative inline-flex flex-wrap items-center gap-1 rounded-md border border-ds-hairline bg-ds-surface-subtle p-1"
    >
      {pill && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 rounded bg-ds-surface shadow-xs transition-[transform,width,height] duration-300 ease-[var(--ease-out)]"
          style={{
            width: pill.width,
            height: pill.height,
            transform: `translate(${pill.left}px, ${pill.top}px)`,
          }}
        />
      )}
      {options.map((item) => {
        const isActive = value === item.value;
        const isDanger = dangerValue !== undefined && item.value === dangerValue;
        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={isActive}
            title={item.value === "ALL" ? undefined : item.value}
            onClick={() => onChange(item.value)}
            className={cn(
              "relative z-10 inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors duration-300 ease-[var(--ease-out)] cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface",
              isDanger ? "focus-visible:ring-danger/35" : "focus-visible:ring-[var(--brand-ring)]",
              isActive
                ? isDanger
                  ? "text-danger"
                  : "text-brand-soft-text"
                : "text-ds-ink-secondary hover:text-ds-ink",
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
  const { dataVersion, killSwitch, toolDrawerOpen } = useConsole();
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

  const [cursorIndex, setCursorIndex] = useState(-1);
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
    setCursorIndex(-1);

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

  const openTrace = useCallback(
    (traceId: string, fallbackTrigger?: HTMLElement | null) => {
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
    },
    [selectedTraceId, searchParams, setSearchParams, loadTraceDetail],
  );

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

  // 四卡统计：总数 + 本页三种结果，互不重叠、真实数据。
  const pageCompleted = visibleTraces.filter((t) => t.latest_status === "COMPLETED").length;
  const pageDenied = visibleTraces.filter((t) => t.latest_status === "DENIED").length;
  const pageFailed = visibleTraces.filter((t) => t.latest_status === "FAILED").length;
  const statsUnavailable = totalUnavailable || (effectiveListLoading && visibleTraces.length === 0);
  // 翻页加载失败时本页三卡没有数据，显示 — 而不是误显 0 条。
  const pageStatsUnavailable =
    statsUnavailable || (visibleListError !== null && visibleTraces.length === 0);
  const statsErrorLabel =
    visibleListError !== null && visibleTraces.length === 0 ? "数据加载失败" : "数据加载中";

  // 键盘流：J/K 移动行光标，Enter 打开时间线。守卫与审批页一致：
  // 抽屉/弹窗/menu 打开、输入控件、输入法组合态、长按连发时不触发。
  useEffect(() => {
    setCursorIndex(-1);
  }, [currentListKey]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        selectedTraceId !== null ||
        toolDrawerOpen ||
        killSwitch.modalTargetActive !== null ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.isComposing ||
        e.repeat
      ) {
        return;
      }
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.tagName === "SELECT" ||
          t.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) {
        return;
      }
      if (visibleTraces.length === 0) return;
      const move = (next: number) => {
        e.preventDefault();
        setCursorIndex(next);
        requestAnimationFrame(() => {
          document
            .querySelector(`[data-testid="trace-row-${visibleTraces[next].trace_id}"]`)
            ?.scrollIntoView({ block: "nearest" });
        });
      };
      if (e.key === "j" || e.key === "J") {
        move(Math.min(cursorIndex + 1, visibleTraces.length - 1));
      } else if (e.key === "k" || e.key === "K") {
        move(Math.max(cursorIndex - 1, 0));
      } else if (e.key === "Enter" && cursorIndex >= 0 && visibleTraces[cursorIndex]) {
        if (t && t.closest("button, a")) return;
        e.preventDefault();
        const rowButton = document.querySelector<HTMLElement>(
          `[data-testid="trace-row-${visibleTraces[cursorIndex].trace_id}"] button[data-trace-action="open"]`,
        );
        openTrace(visibleTraces[cursorIndex].trace_id, rowButton);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedTraceId, toolDrawerOpen, killSwitch.modalTargetActive, visibleTraces, cursorIndex, openTrace]);

  const cardCls = "ds-card";
  const statCards = [
    {
      key: "total",
      label: "匹配审计轨迹",
      value: total,
      sub: hasActiveFilter
        ? `当前筛选（${activePlaneOption.label}${activeStatusMeta ? ` · ${activeStatusMeta.label}` : ""}）下的全部记录`
        : "全部层级、全部状态的审计记录",
      barClass: "bg-brand-cta",
      ratio: total > 0 ? visibleTraces.length / total : 0,
      ratioText: `本页 ${visibleTraces.length}\u00a0条`,
    },
    {
      key: "completed",
      label: "本页已完成",
      value: pageCompleted,
      sub: "跑通了，没被拦也没跑挂",
      barClass: "bg-safe",
      ratio: visibleTraces.length ? pageCompleted / visibleTraces.length : 0,
      ratioText: `占本页 ${visibleTraces.length ? Math.round((pageCompleted / visibleTraces.length) * 100) : 0}\u00a0%`,
    },
    {
      key: "denied",
      label: "本页安全拦截",
      value: pageDenied,
      sub: "被策略拦下的不算故障，是保护生效",
      barClass: "bg-caution",
      ratio: visibleTraces.length ? pageDenied / visibleTraces.length : 0,
      ratioText: `占本页 ${visibleTraces.length ? Math.round((pageDenied / visibleTraces.length) * 100) : 0}\u00a0%`,
    },
    {
      key: "failed",
      label: "本页执行故障",
      value: pageFailed,
      sub: "跑挂的才是故障，点开看时间线定位",
      barClass: "bg-danger",
      ratio: visibleTraces.length ? pageFailed / visibleTraces.length : 0,
      ratioText: `占本页 ${visibleTraces.length ? Math.round((pageFailed / visibleTraces.length) * 100) : 0}\u00a0%`,
    },
  ];

  return (
    <div className="flex min-h-full flex-1 flex-col bg-ds-surface-subtle">
      {/* 页眉：与运行总览、审批中心同一条白底栏 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-ds-hairline bg-ds-surface px-4 py-2.5 sm:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-[18px] font-semibold leading-tight tracking-[-0.02em] text-ds-ink">
            全链路审计回放
          </h1>
          <p className="text-xs leading-[1.6] text-ds-ink-secondary">
            每条记录只追加、不修改；点开任意一条，按时间还原决策、安全控制、执行三层发生了什么。
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <form className="flex items-center gap-2" onSubmit={handleLookupSubmit}>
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
                placeholder="粘贴轨迹编号精准回放"
                aria-label="按轨迹编号精准回放"
                title="trace_id"
                className="h-9 w-56 rounded-md border border-ds-hairline-strong bg-ds-surface pl-8 pr-3 font-mono text-xs text-ds-ink placeholder:font-sans placeholder:text-ds-ink-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] sm:w-64"
              />
            </div>
            <Button type="submit" variant="primary" size="md">
              <PanelRightOpen className="size-3.5" aria-hidden="true" />
              <span>回放时间线</span>
            </Button>
          </form>
          <RefreshButton
            loading={effectiveListLoading}
            error={visibleListError !== null}
            label="刷新列表"
            onRefresh={handleRefreshAll}
          />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4 xl:gap-2.5 xl:p-3">
        {/* 四卡平铺：匹配总数 + 本页三种结果，简单易懂、互不重叠 */}
        <div className="grid shrink-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4 xl:gap-2.5">
          {statCards.map((card, index) => {
            const cardUnavailable =
              card.key === "total" ? statsUnavailable : pageStatsUnavailable;
            return (
            <section
              key={card.key}
              aria-label={card.label}
              style={staggerStyle(index)}
              className={cn(cardCls, "motion-card-in flex flex-col px-5 py-3.5")}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[13px] font-semibold tracking-[0.015em] text-ds-ink">{card.label}</h2>
                {card.key === "total" && (
                  <span className="hidden items-center gap-1.5 text-[11px] text-ds-ink-faint 2xl:inline-flex">
                    <kbd className="rounded border border-ds-hairline-strong bg-ds-surface-subtle px-1 font-mono text-[10px] leading-4">J</kbd>
                    <kbd className="rounded border border-ds-hairline-strong bg-ds-surface-subtle px-1 font-mono text-[10px] leading-4">K</kbd>
                    移动
                    <kbd className="rounded border border-ds-hairline-strong bg-ds-surface-subtle px-1 font-mono text-[10px] leading-4">Enter</kbd>
                    打开
                  </span>
                )}
              </div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-[30px] font-semibold leading-none tracking-[-0.03em] text-ds-ink tabular-nums">
                  {cardUnavailable ? "—" : <NumberFlow value={card.value} format={{ useGrouping: false }} />}
                </span>
                <span className="text-xs text-ds-ink-secondary">条</span>
                <span className="ml-auto text-[11.5px] text-ds-ink-faint tabular-nums">
                  {cardUnavailable ? "—" : card.ratioText}
                </span>
              </div>
              <p className="mt-1.5 flex-1 text-xs leading-[1.55] text-ds-ink-secondary">{card.sub}</p>
              <div
                className="mt-3 h-1.5 overflow-hidden rounded-full bg-ds-surface-muted"
                role="img"
                aria-label={cardUnavailable ? `${card.label}：${statsErrorLabel}` : `${card.label} ${card.value}\u00a0条，${card.ratioText}`}
              >
                <span
                  className={cn("chart-bar-grow block h-full rounded-full transition-[width] duration-500 ease-[var(--ease-out)]", card.barClass)}
                  style={{ width: `${cardUnavailable ? 0 : card.ratio * 100}%` }}
                />
              </div>
            </section>
            );
          })}
        </div>

        {visibleListError && (
          <div
            role="alert"
            className="motion-banner-in flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-text"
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

        {/* 主卡：筛选 + 表格内滚 + 分页沉底 */}
        <section
          aria-label="审计轨迹列表"
          aria-busy={effectiveListLoading}
          className={cn(
            cardCls,
            "motion-card-in flex min-h-[520px] flex-1 flex-col overflow-hidden overview-fit:h-[calc(100dvh-284px)] overview-fit:min-h-[520px] overview-fit:flex-none",
          )}
        >
          <div className="flex min-h-[60px] shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-ds-hairline px-5 py-2">
            <h2 className="shrink-0 text-[13.5px] font-semibold tracking-[0.015em] text-ds-ink">审计轨迹</h2>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11.5px] font-medium text-ds-ink-secondary">层级</span>
              <SegmentedFilterGroup
                ariaLabel="按三权分立层级筛选"
                options={AUDIT_PLANE_FILTER_OPTIONS}
                value={planeFilter}
                onChange={handlePlaneFilterChange}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11.5px] font-medium text-ds-ink-secondary">状态</span>
              <SegmentedFilterGroup
                ariaLabel="按审计状态筛选"
                options={AUDIT_STATUS_FILTER_OPTIONS}
                value={statusFilter}
                dangerValue="FAILED"
                onChange={handleStatusFilterChange}
              />
            </div>
            {hasActiveFilter && (
              <Button variant="ghost" size="sm" onClick={handleResetFilters} className="ml-auto">
                <RotateCcw className="size-3.5" aria-hidden="true" />
                <span>重置筛选</span>
              </Button>
            )}
          </div>

          {effectiveListLoading && visibleTraces.length === 0 ? (
            <AuditTableSkeleton count={8} label="正在加载审计轨迹" />
          ) : visibleListError && visibleTraces.length === 0 ? (
            <p className="px-5 py-12 text-center text-xs text-ds-ink-secondary">列表没加载出来，点上方重试。</p>
          ) : visibleTraces.length === 0 ? (
            <div className="grid flex-1 place-items-center px-5 py-12 text-center">
              <div>
                <ScrollText className="mx-auto size-5 text-ds-ink-faint" aria-hidden="true" />
                <p className="mt-2.5 text-[14px] font-semibold tracking-[-0.01em] text-ds-ink">
                  这个筛选下没有审计记录
                </p>
                <p className="mx-auto mt-1.5 max-w-[38ic] text-xs leading-[1.6] text-ds-ink-secondary text-pretty">
                  {hasActiveFilter
                    ? "换个层级或状态看看，或者重置筛选看全部。"
                    : "触发工具测试、审批或查看技能详情后，跨三层的审计记录会自动落到这里。"}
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
            </div>
          ) : (
            <div
              data-testid="audit-list-scroll"
              tabIndex={0}
              aria-label="审计轨迹表格，可滚动"
              className={cn(
                "overview-scroll max-h-[62dvh] min-h-0 flex-1 overflow-auto overview-fit:max-h-none transition-opacity duration-300 ease-[var(--ease-out)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--brand-ring)]",
                effectiveListLoading && "opacity-70",
              )}
            >
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10">
                  <tr className="border-b border-ds-hairline bg-ds-surface-subtle text-[11.5px] font-medium text-ds-ink-secondary">
                    <th scope="col" className="whitespace-nowrap px-4 py-2.5 font-medium" title="trace_id">
                      轨迹编号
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
                    <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium">
                      操作
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ds-hairline">
                  {visibleTraces.map((trace, index) => {
                    const isSelected = trace.trace_id === selectedTraceId;
                    const isCursor = index === cursorIndex;
                    const statusMeta = getAuditStatusMeta(trace.latest_status);
                    const isFailed = trace.latest_status === "FAILED";

                    return (
                      <tr
                        key={trace.trace_id}
                        data-testid={`trace-row-${trace.trace_id}`}
                        onClick={(event) => handleTraceRowClick(event, trace.trace_id)}
                        style={staggerStyle(index)}
                        className={cn(
                          "motion-row-in group cursor-pointer transition-[background-color,box-shadow] duration-300 ease-[var(--ease-out)]",
                          isSelected
                            ? "bg-brand-soft/45 shadow-[inset_4px_0_0_var(--brand),inset_0_0_0_1px_var(--brand-soft)]"
                            : isCursor
                              ? "bg-brand-soft/30 shadow-[inset_4px_0_0_var(--brand)]"
                              : isFailed
                                ? "bg-danger-soft/20 shadow-[inset_3px_0_0_var(--danger)] hover:bg-danger-soft/40"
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
                              label={`复制轨迹编号 ${trace.trace_id}`}
                            />
                          </div>
                          <div className="mt-1 text-[11px] text-ds-ink-faint tabular-nums">
                            {trace.span_count}&nbsp;个步骤
                          </div>
                        </td>

                        <td className="px-3.5 py-3 align-top">
                          <div className="flex flex-wrap gap-1">
                            {trace.planes.map((plane) => {
                              const planeMeta = getAuditPlaneMeta(plane);
                              return (
                                <Badge key={plane} variant={planeMeta.badgeVariant} title={plane}>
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
                                className="whitespace-nowrap rounded border border-ds-hairline bg-ds-surface-subtle px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary"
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
                            <div className="mt-0.5 font-mono text-[11px] text-ds-ink-secondary">
                              {trace.plugin_id}
                              {trace.tool_name ? `/${trace.tool_name}` : ""}
                            </div>
                          )}
                          {trace.skill_id && (
                            <div className="mt-0.5 text-[11px] text-ds-ink-secondary">
                              技能 <span className="font-mono">{trace.skill_id}</span>
                            </div>
                          )}
                        </td>

                        <td className="whitespace-nowrap px-3.5 py-3 align-top">
                          <Badge variant={statusMeta.badgeVariant} title={trace.latest_status}>
                            <span className="size-1.5 rounded-full bg-current opacity-70" aria-hidden="true" />
                            {auditStatusLabel(trace.latest_status)}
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
                          <span className="inline-flex items-center gap-1">
                            <Button
                              variant={isSelected ? "primary" : "secondary"}
                              size="sm"
                              data-trace-action="open"
                              onClick={() => openTrace(trace.trace_id)}
                            >
                              <Eye className="size-3.5" aria-hidden="true" />
                              <span>{isSelected ? "已展开" : "查看时间线"}</span>
                            </Button>
                            <ChevronRight
                              className={cn(
                                "size-3.5 transition-[opacity,transform] duration-300 ease-[var(--ease-out)]",
                                isSelected || isCursor
                                  ? "translate-x-0 text-brand opacity-100"
                                  : "-translate-x-1 text-ds-ink-faint opacity-0 group-hover:translate-x-0 group-hover:opacity-60",
                              )}
                              aria-hidden="true"
                            />
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-ds-hairline bg-ds-surface-subtle px-4 py-2.5 text-xs">
            <span className="text-ds-ink-secondary tabular-nums">
              第&nbsp;{currentPage}&nbsp;/&nbsp;{totalUnavailable ? "—" : totalPages}&nbsp;页（共&nbsp;{totalUnavailable ? "—" : total}&nbsp;条）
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
      </div>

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
