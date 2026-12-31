import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import NumberFlow from "@number-flow/react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Lock,
  RefreshCw,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-react";
import {
  ApiError,
  type ApprovalInfo,
  type ApproveExecutionResult,
  type AuthSession,
  approveApproval,
  fetchApprovals,
  formatApiError,
  rejectApproval,
} from "@/api/client";
import {
  ApproveConfirmDialog,
  type DialogSubmitError,
  RejectConfirmDialog,
  RiskSummaryCallout,
} from "@/components/ApprovalDialogs";
import { useConsole } from "@/components/ConsoleContext";
import { CopyButton } from "@/components/CopyButton";
import { RefreshButton, staggerStyle } from "@/components/RefreshButton";
import { TraceLink } from "@/components/TraceLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ApprovalDetailSkeleton, QueueListSkeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  APPROVAL_FILTER_OPTIONS,
  type ApprovalFilterValue,
  canActOnApproval,
  canReviewApprovals,
  classifyApprovalErrorTone,
  filterValueToApiStatus,
  formatApprovalTimestamp,
  getApprovalStatusMeta,
  isApprovalExpiredAt,
} from "@/lib/approvals";
import { actorRoleLabel, approvalStatusLabel, riskLevelColors, riskLevelLabel } from "@/lib/enumLabels";
import { cn } from "@/lib/utils";

interface ApprovalsPageProps {
  session: AuthSession;
  onAuthExpired: () => void;
}

type ApprovalDialogKind = "approve" | "reject";

type ActiveApprovalDialog = {
  kind: ApprovalDialogKind;
  approval: ApprovalInfo;
} | null;

type LastApprovalOutcome =
  | { kind: "approved"; result: ApproveExecutionResult }
  | { kind: "rejected"; approval: ApprovalInfo }
  | null;

export function ApprovalsPage({ session, onAuthExpired }: ApprovalsPageProps) {
  const { dataVersion, killSwitch, refreshSidebarCounts, toolDrawerOpen } = useConsole();

  const [statusFilter, setStatusFilter] = useState<ApprovalFilterValue>("ALL");
  const [approvals, setApprovals] = useState<ApprovalInfo[]>([]);
  const [loadedFilter, setLoadedFilter] = useState<ApprovalFilterValue | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [activeDialog, setActiveDialog] = useState<ActiveApprovalDialog>(null);
  const [submitting, setSubmitting] = useState(false);
  const [dialogError, setDialogError] = useState<DialogSubmitError | null>(null);
  const [lastOutcome, setLastOutcome] = useState<LastApprovalOutcome>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const activeTokenRef = useRef<string | null>(session.accessToken);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastDataVersionRef = useRef(dataVersion);
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const outcomeBannerRef = useRef<HTMLElement | null>(null);
  const tabsListRef = useRef<HTMLDivElement | null>(null);
  const pageHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const focusOutcomeOnCloseRef = useRef(false);
  const submittingRef = useRef(false);
  const onAuthExpiredRef = useRef(onAuthExpired);

  useEffect(() => {
    onAuthExpiredRef.current = onAuthExpired;
  }, [onAuthExpired]);

  const isAdmin = canReviewApprovals(session.role);
  const activeFilterOption =
    APPROVAL_FILTER_OPTIONS.find((item) => item.value === statusFilter) ??
    APPROVAL_FILTER_OPTIONS[0];
  const visibleApprovals = loadedFilter === statusFilter ? approvals : [];
  const listCountUnavailable = visibleApprovals.length === 0 && (loading || loadError !== null);
  const selected =
    visibleApprovals.find((item) => item.id === selectedId) ?? visibleApprovals[0] ?? null;
  const lockedCount = visibleApprovals.filter((i) => i.risk_level === "write_locked").length;
  const confirmCount = visibleApprovals.filter((i) => i.risk_level === "write_confirm").length;
  const readCount = visibleApprovals.filter((i) => i.risk_level === "read").length;
  const pendingVisible = visibleApprovals.filter((i) => i.status === "PENDING").length;
  const expiredPendingCount = visibleApprovals.filter(
    (i) => i.status === "PENDING" && isApprovalExpiredAt(i.expires_at),
  ).length;
  const [tabPill, setTabPill] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const list = tabsListRef.current;
    if (!list) return;
    const measure = () => {
      const active = list.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
      if (active) setTabPill({ left: active.offsetLeft, width: active.offsetWidth });
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(list);
    return () => ro?.disconnect();
  }, [statusFilter]);

  // 键盘流（affectUI Approval Card 的快捷键思路）：J/K 移动选择，A 批准，R 拒绝。
  // 守卫：本页弹窗、工具抽屉、KillSwitch 弹窗、任意 dialog/menu、输入控件、
  // 输入法组合态与长按连发时一律不触发，避免穿透其他弹窗。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        activeDialog ||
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
      const idx = selected ? visibleApprovals.findIndex((i) => i.id === selected.id) : -1;
      const move = (next: ApprovalInfo | undefined) => {
        if (!next) return;
        e.preventDefault();
        setSelectedId(next.id);
        requestAnimationFrame(() => {
          document
            .querySelector(`[data-testid="approval-card-${next.id}"]`)
            ?.scrollIntoView({ block: "nearest" });
        });
      };
      if (e.key === "j" || e.key === "J") {
        move(visibleApprovals[Math.min(idx + 1, visibleApprovals.length - 1)]);
      } else if (e.key === "k" || e.key === "K") {
        move(visibleApprovals[Math.max(idx - 1, 0)]);
      } else if ((e.key === "a" || e.key === "A") && selected && canActOnApproval(selected, session.role)) {
        e.preventDefault();
        openDialog("approve", selected);
      } else if ((e.key === "r" || e.key === "R") && selected && canActOnApproval(selected, session.role)) {
        e.preventDefault();
        openDialog("reject", selected);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeDialog, toolDrawerOpen, killSwitch.modalTargetActive, selected, visibleApprovals, session.role]);

  const loadApprovals = useCallback(
    async (options?: { preserveError?: boolean }) => {
      if (activeTokenRef.current !== session.accessToken) {
        return;
      }

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const seq = ++requestSeqRef.current;

      setLoading(true);
      if (!options?.preserveError) {
        setLoadError(null);
      }
      try {
        const items = await fetchApprovals(
          session.accessToken,
          filterValueToApiStatus(statusFilter),
          controller.signal,
        );
        if (
          activeTokenRef.current !== session.accessToken ||
          controller.signal.aborted ||
          seq !== requestSeqRef.current
        ) {
          return;
        }
        setApprovals(items);
        setLoadedFilter(statusFilter);
        if (!options?.preserveError) {
          setLoadError(null);
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          activeTokenRef.current !== session.accessToken ||
          seq !== requestSeqRef.current
        ) {
          return;
        }
        const msg = formatApiError(err, onAuthExpiredRef.current, "加载审批单列表失败");
        if (msg && !options?.preserveError) {
          setLoadError(msg);
        }
      } finally {
        if (activeTokenRef.current === session.accessToken && seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [session.accessToken, statusFilter],
  );

  useEffect(() => {
    activeTokenRef.current = session.accessToken;
    setActiveDialog(null);
    setDialogError(null);
    setSubmitting(false);
    submittingRef.current = false;
    setLastOutcome(null);
    setSelectedId(null);
    setApprovals([]);
    setLoadedFilter(null);
    lastTriggerRef.current = null;
    focusOutcomeOnCloseRef.current = false;

    return () => {
      activeTokenRef.current = null;
      abortControllerRef.current?.abort();
      requestSeqRef.current += 1;
    };
  }, [session.accessToken]);

  useEffect(() => {
    void loadApprovals();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadApprovals]);

  useEffect(() => {
    if (dataVersion === lastDataVersionRef.current) {
      return;
    }
    lastDataVersionRef.current = dataVersion;
    void loadApprovals();
  }, [dataVersion, loadApprovals]);

  const consumeCloseFocusTarget = useCallback(() => {
    const preferOutcome = focusOutcomeOnCloseRef.current;
    focusOutcomeOnCloseRef.current = false;
    const trigger = lastTriggerRef.current;
    lastTriggerRef.current = null;

    if (preferOutcome && outcomeBannerRef.current?.isConnected) {
      return outcomeBannerRef.current;
    }
    if (trigger?.isConnected) {
      return trigger;
    }
    const activeTab = tabsListRef.current?.querySelector<HTMLElement>(
      '[role="tab"][data-state="active"]',
    );
    if (activeTab?.isConnected) {
      return activeTab;
    }
    return pageHeadingRef.current?.isConnected ? pageHeadingRef.current : null;
  }, []);

  function openDialog(kind: ApprovalDialogKind, approval: ApprovalInfo) {
    if (!canActOnApproval(approval, session.role) || submittingRef.current) {
      return;
    }
    const activeEl = document.activeElement;
    lastTriggerRef.current =
      activeEl instanceof HTMLElement && activeEl !== document.body ? activeEl : null;
    focusOutcomeOnCloseRef.current = false;
    setDialogError(null);
    setActiveDialog({ kind, approval });
  }

  function closeDialog() {
    if (submittingRef.current) {
      return;
    }
    setActiveDialog(null);
    setDialogError(null);
  }

  async function runApprovalMutation(
    approval: ApprovalInfo,
    executor: (token: string) => Promise<NonNullable<LastApprovalOutcome>>,
    fallbackError: string,
  ) {
    if (!canActOnApproval(approval, session.role) || submittingRef.current) {
      return;
    }
    const tokenAtStart = session.accessToken;
    submittingRef.current = true;
    setSubmitting(true);
    setDialogError(null);
    setLastOutcome(null);

    try {
      const outcome = await executor(tokenAtStart);
      if (activeTokenRef.current !== tokenAtStart) {
        return;
      }
      focusOutcomeOnCloseRef.current = true;
      setLastOutcome(outcome);
      setActiveDialog(null);
      setDialogError(null);
      refreshSidebarCounts();
      await loadApprovals();
    } catch (err) {
      if (activeTokenRef.current !== tokenAtStart) {
        return;
      }
      if (err instanceof ApiError && err.status === 401) {
        setActiveDialog(null);
        onAuthExpiredRef.current();
        return;
      }
      if (err instanceof ApiError && err.errorCode === "KILL_SWITCH_ACTIVE") {
        killSwitch.refresh();
      }
      const msg = formatApiError(err, onAuthExpiredRef.current, fallbackError);
      if (msg) {
        const tone = classifyApprovalErrorTone(
          err instanceof ApiError ? { status: err.status, errorCode: err.errorCode } : null,
        );
        setDialogError({ message: msg, tone });
        refreshSidebarCounts();
        void loadApprovals({ preserveError: true });
      }
    } finally {
      if (activeTokenRef.current === tokenAtStart) {
        submittingRef.current = false;
        setSubmitting(false);
      }
    }
  }

  async function handleConfirmApprove(approval: ApprovalInfo) {
    await runApprovalMutation(
      approval,
      async (token) => {
        const result = await approveApproval(token, approval.id);
        return { kind: "approved", result };
      },
      "批准并执行失败",
    );
  }

  async function handleConfirmReject(approval: ApprovalInfo, reason: string) {
    await runApprovalMutation(
      approval,
      async (token) => {
        const rejected = await rejectApproval(token, approval.id, reason);
        return { kind: "rejected", approval: rejected };
      },
      "拒绝审批单失败",
    );
  }

  const cardCls = "ds-card";

  return (
    <div className="flex min-h-full flex-1 flex-col bg-ds-surface-subtle">
      {/* 页眉：与运行总览同一条白底栏 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-ds-hairline bg-ds-surface px-4 py-2.5 sm:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <h1
            ref={pageHeadingRef}
            tabIndex={-1}
            className="text-[18px] font-semibold leading-tight tracking-[-0.02em] text-ds-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
          >
            审批中心
          </h1>
          <p className="text-xs leading-[1.6] text-ds-ink-secondary">
            风险预审只给建议，不直接放行；批准前再核对一次，执行令牌 60&nbsp;秒内只能用一次。
          </p>
        </div>
        <RefreshButton
          loading={loading}
          error={loadError !== null}
          label="刷新列表"
          onRefresh={() => {
            refreshSidebarCounts();
            void loadApprovals();
          }}
        />
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4 xl:gap-2.5 xl:p-3">
        {/* 四卡平铺：指标互不重叠（待批总数 + 三档风险构成），简单易懂；
            每卡主数字 + 人话副文案 + 占当前筛选比例的小条，真实数据不编造。 */}
        <div className="grid shrink-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4 xl:gap-2.5">
          {[
            {
              key: "pending",
              label: "待人工审批",
              value: pendingVisible,
              sub: expiredPendingCount > 0
                ? `当前筛选（${activeFilterOption.shortLabel}）里，其中 ${expiredPendingCount}\u00a0条已过有效期`
                : `当前筛选（${activeFilterOption.shortLabel}）里，都还在有效期内`,
              barClass: "bg-brand-cta",
              ratio: visibleApprovals.length ? pendingVisible / visibleApprovals.length : 0,
            },
            {
              key: "write_locked",
              label: "锁定写操作",
              value: lockedCount,
              sub: "绑定时间窗，窗口内批准才能换票执行",
              barClass: riskLevelColors("write_locked").barClass,
              ratio: visibleApprovals.length ? lockedCount / visibleApprovals.length : 0,
            },
            {
              key: "write_confirm",
              label: "需审批确认",
              value: confirmCount,
              sub: "写操作被拦下，等你点头才放行",
              barClass: riskLevelColors("write_confirm").barClass,
              ratio: visibleApprovals.length ? confirmCount / visibleApprovals.length : 0,
            },
            {
              key: "read",
              label: "只读",
              value: readCount,
              sub: "只读不改数据，风险最低",
              barClass: riskLevelColors("read").barClass,
              ratio: visibleApprovals.length ? readCount / visibleApprovals.length : 0,
            },
          ].map((card, index) => (
            <section
              key={card.key}
              aria-label={card.label}
              style={staggerStyle(index)}
              className={cn(cardCls, "motion-card-in flex flex-col px-5 py-3.5")}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[13px] font-semibold tracking-[0.015em] text-ds-ink">{card.label}</h2>
                {card.key === "pending" && (
                  <span className="hidden items-center gap-1.5 text-[11px] text-ds-ink-faint 2xl:inline-flex">
                    <kbd className="rounded border border-ds-hairline-strong bg-ds-surface-subtle px-1 font-mono text-[10px] leading-4">J</kbd>
                    <kbd className="rounded border border-ds-hairline-strong bg-ds-surface-subtle px-1 font-mono text-[10px] leading-4">K</kbd>
                    移动
                    {isAdmin && (
                      <>
                        <kbd className="rounded border border-ds-hairline-strong bg-ds-surface-subtle px-1 font-mono text-[10px] leading-4">A</kbd>
                        批准
                        <kbd className="rounded border border-ds-hairline-strong bg-ds-surface-subtle px-1 font-mono text-[10px] leading-4">R</kbd>
                        拒绝
                      </>
                    )}
                  </span>
                )}
              </div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-[30px] font-display font-semibold leading-none tracking-[-0.03em] text-ds-ink tabular-nums">
                  {listCountUnavailable ? "—" : <NumberFlow value={card.value} format={{ useGrouping: false }} />}
                </span>
                <span className="text-xs text-ds-ink-secondary">条</span>
                <span className="ml-auto text-[11.5px] text-ds-ink-faint tabular-nums">
                  {listCountUnavailable
                    ? "当前筛选 —"
                    : `占当前筛选 ${Math.round(card.ratio * 100)}\u00a0%`}
                </span>
              </div>
              <p className="mt-1.5 flex-1 text-xs leading-[1.55] text-ds-ink-secondary">{card.sub}</p>
              <div
                className="mt-3 h-1.5 overflow-hidden rounded-full bg-ds-surface-muted"
                role="img"
                aria-label={
                  listCountUnavailable
                    ? `${card.label}：数据加载中`
                    : `${card.label} ${card.value}\u00a0条，占当前筛选 ${Math.round(card.ratio * 100)}\u00a0%`
                }
              >
                <span
                  className={cn("chart-bar-grow block h-full rounded-full transition-[width] duration-500 ease-[var(--ease-out)]", card.barClass)}
                  style={{ width: `${listCountUnavailable ? 0 : card.ratio * 100}%` }}
                />
              </div>
            </section>
          ))}
        </div>

        {!isAdmin && (
          <div
            role="status"
            data-testid="approvals-readonly-notice"
            className="motion-banner-in flex items-start gap-2.5 rounded-2xl border border-ds-hairline-strong bg-ds-surface px-4 py-3 text-xs leading-[1.6] text-ds-ink-secondary"
          >
            <Lock className="mt-0.5 size-4 shrink-0 text-ds-ink-faint" aria-hidden="true" />
            <div className="text-pretty">
              <span className="font-semibold text-ds-ink">你现在只能看，不能批。</span>
              当前账号{" "}
              <code className="rounded bg-ds-surface-subtle px-1 py-px font-mono text-[0.9em] text-ds-ink">
                {session.actorId}
              </code>
              （{actorRoleLabel(session.role)}）可以浏览审批记录和风险预审摘要；批准或拒绝需要管理员权限。
            </div>
          </div>
        )}

        {loadError && (
          <div
            role="alert"
            className="motion-banner-in flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-text"
          >
            <div className="flex min-w-0 items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
              <span className="min-w-0 break-words">{loadError}</span>
            </div>
            <Button variant="secondary" size="sm" onClick={() => void loadApprovals()}>
              <RefreshCw className="size-3.5" aria-hidden="true" />
              重试
            </Button>
          </div>
        )}

        {lastOutcome?.kind === "approved" && (
          <section
            ref={outcomeBannerRef}
            tabIndex={-1}
            data-testid="approval-exec-result"
            aria-label="审批批准并执行完成结果"
            className="motion-banner-in overflow-hidden rounded-2xl border border-safe-border bg-ds-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-safe-border bg-safe-soft px-5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <CheckCircle2 className="size-4 text-safe" aria-hidden="true" />
                <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-ds-ink">已批准并执行完成</h2>
                <Badge variant="safe" title={lastOutcome.result.approval.status}>{approvalStatusLabel(lastOutcome.result.approval.status)}</Badge>
                <code className="rounded border border-safe-border bg-ds-surface px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary">
                  {lastOutcome.result.approval.plugin_id}/{lastOutcome.result.approval.tool_name}
                </code>
              </div>
              <Button variant="ghost" size="icon" aria-label="关闭执行结果提示" onClick={() => setLastOutcome(null)}>
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
            <div className="grid gap-4 p-5 xl:grid-cols-2">
              <dl className="grid grid-cols-1 gap-px self-start overflow-hidden rounded-xl border border-ds-hairline bg-ds-hairline text-xs md:grid-cols-2">
                <div className="flex flex-col justify-center bg-ds-surface-subtle px-3.5 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[11.5px] font-medium text-ds-ink-secondary" title="approval_id">审批单编号</dt>
                    <CopyButton value={lastOutcome.result.approval.id} label="复制审批单编号" />
                  </div>
                  <dd className="mt-1"><code className="break-all font-mono text-[11.5px] text-ds-ink select-all">{lastOutcome.result.approval.id}</code></dd>
                </div>
                <div className="flex flex-col justify-center bg-ds-surface-subtle px-3.5 py-2.5">
                  <dt className="text-[11.5px] font-medium text-ds-ink-secondary" title="trace_id">审计链路</dt>
                  <dd className="mt-1"><TraceLink traceId={lastOutcome.result.trace_id} /></dd>
                </div>
                <div className="bg-ds-surface-subtle px-3.5 py-2.5 md:col-span-2">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[11.5px] font-medium text-ds-ink-secondary" title="intent_sha256">意图哈希（令牌绑定的就是这一串）</dt>
                    <CopyButton value={lastOutcome.result.intent_sha256} label="复制意图哈希" />
                  </div>
                  <dd className="mt-1"><code className="break-all font-mono text-[11.5px] leading-[1.55] text-ds-ink select-all">{lastOutcome.result.intent_sha256}</code></dd>
                </div>
              </dl>
              <div className="space-y-1.5">
                <div className="text-[12px] font-semibold text-ds-ink">执行输出（已脱敏）</div>
                <pre className="max-h-72 overflow-auto rounded-xl border border-ds-hairline bg-ds-surface-subtle p-3 font-mono text-[11.5px] leading-[1.6] text-ds-ink">
                  {JSON.stringify(lastOutcome.result.output, null, 2)}
                </pre>
              </div>
            </div>
          </section>
        )}

        {lastOutcome?.kind === "rejected" && (
          <section
            ref={outcomeBannerRef}
            tabIndex={-1}
            data-testid="approval-reject-result"
            aria-label="审批单已拒绝结果"
            className="motion-banner-in overflow-hidden rounded-2xl border border-danger-border bg-ds-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/35"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-danger-border bg-danger-soft px-5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <XCircle className="size-4 text-danger" aria-hidden="true" />
                <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-ds-ink">已拒绝这条审批</h2>
                <Badge variant="danger" title={lastOutcome.approval.status}>{approvalStatusLabel(lastOutcome.approval.status)}</Badge>
                <code className="rounded border border-danger-border bg-ds-surface px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary">
                  {lastOutcome.approval.plugin_id}/{lastOutcome.approval.tool_name}
                </code>
              </div>
              <Button variant="ghost" size="icon" aria-label="关闭拒绝结果提示" onClick={() => setLastOutcome(null)}>
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
            <div className="space-y-4 p-5 text-xs">
              <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-ds-hairline bg-ds-hairline md:grid-cols-2">
                <div className="flex flex-col justify-center bg-ds-surface-subtle px-3.5 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[11.5px] font-medium text-ds-ink-secondary" title="approval_id">审批单编号</dt>
                    <CopyButton value={lastOutcome.approval.id} label="复制审批单编号" />
                  </div>
                  <dd className="mt-1"><code className="break-all font-mono text-[11.5px] text-ds-ink select-all">{lastOutcome.approval.id}</code></dd>
                </div>
                <div className="flex flex-col justify-center bg-ds-surface-subtle px-3.5 py-2.5">
                  <dt className="text-[11.5px] font-medium text-ds-ink-secondary" title="trace_id">审计链路</dt>
                  <dd className="mt-1"><TraceLink traceId={lastOutcome.approval.trace_id} /></dd>
                </div>
              </dl>
              {lastOutcome.approval.reject_reason && (
                <div className="min-w-0 break-words rounded-xl border border-danger-border bg-danger-soft px-3.5 py-2.5 leading-[1.6] text-danger-text">
                  <span className="font-semibold">拒绝原因：</span>
                  <span>{lastOutcome.approval.reject_reason}</span>
                </div>
              )}
            </div>
          </section>
        )}

        {/* 主从区：左队列右详情 */}
        <Tabs
          value={statusFilter}
          onValueChange={(nextValue) => {
            setStatusFilter(nextValue as ApprovalFilterValue);
            setSelectedId(null);
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="grid min-h-0 flex-1 grid-cols-1 items-stretch gap-3 xl:grid-cols-12 xl:gap-2.5 overview-fit:h-[calc(100dvh-275px)] overview-fit:min-h-[600px] overview-fit:flex-none">
            <section aria-label="审批队列" style={staggerStyle(4)} className={cn(cardCls, "motion-card-in flex min-h-0 flex-col overflow-hidden xl:col-span-5 2xl:col-span-4")}>
              <div className="flex min-h-[60px] shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-ds-hairline px-5 py-2">
                <h2 className="shrink-0 text-[13.5px] font-semibold tracking-[0.015em] text-ds-ink">审批队列</h2>
                <TabsList ref={tabsListRef} aria-label="按审批状态筛选" className="relative h-auto flex-nowrap overflow-x-auto">
                  {tabPill && (
                    <span aria-hidden="true" className="pointer-events-none absolute top-1 bottom-1 left-0 rounded bg-ds-surface shadow-xs transition-[transform,width] duration-300 ease-[var(--ease-out)]" style={{ width: tabPill.width, transform: `translateX(${tabPill.left}px)` }} />
                  )}
                  {APPROVAL_FILTER_OPTIONS.map((option) => (
                    <TabsTrigger
                      key={option.value}
                      value={option.value}
                      className="relative z-10 px-2 transition-colors duration-300 ease-[var(--ease-out)] data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-brand-soft-text 2xl:px-2.5"
                    >
                      {option.label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </div>
              <TabsContent value={statusFilter} className="mt-0 flex min-h-0 flex-1 flex-col">
                {loading && visibleApprovals.length === 0 ? (
                  <QueueListSkeleton count={6} label="正在加载审批单" />
                ) : loadError && visibleApprovals.length === 0 ? (
                  <p className="px-5 py-10 text-center text-xs text-ds-ink-secondary">列表没加载出来，点上方重试。</p>
                ) : visibleApprovals.length === 0 ? (
                  <div className="px-5 py-12 text-center">
                    <ClipboardCheck className="mx-auto size-5 text-ds-ink-faint" aria-hidden="true" />
                    <p className="mt-2.5 text-[14px] font-semibold tracking-[-0.01em] text-ds-ink">这个筛选下没有审批单</p>
                    <p className="mx-auto mt-1.5 max-w-[36ic] text-xs leading-[1.6] text-ds-ink-secondary text-pretty">
                      写操作被拦下时会在这里生成待审批记录。想试一条，去顶栏点「触发工具测试」。
                    </p>
                  </div>
                ) : (
                  <div
                    data-testid="approvals-list-scroll"
                    tabIndex={0}
                    aria-label="审批单列表，可滚动"
                    className="overview-scroll max-h-[62dvh] min-h-0 flex-1 divide-y divide-ds-hairline overflow-y-auto overview-fit:max-h-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
                  >
                    {visibleApprovals.map((item, index) => {
                      const statusMeta = getApprovalStatusMeta(item.status);
                      const expiredPending = item.status === "PENDING" && isApprovalExpiredAt(item.expires_at);
                      const isSelected = selected?.id === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-testid={`approval-card-${item.id}`}
                          aria-pressed={isSelected}
                          style={staggerStyle(index)}
                          onClick={() => setSelectedId(item.id)}
                          className={cn(
                            "motion-row-in group relative block w-full px-4 py-3.5 pl-5 text-left transition-[background-color,box-shadow] duration-300 ease-[var(--ease-out)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--brand-ring)]",
                            "before:absolute before:inset-y-0 before:left-0 before:transition-[width] before:duration-300 before:ease-[var(--ease-out)]",
                            isSelected ? "before:w-[4px]" : "before:w-[3px] group-hover:before:w-[4px]",
                            riskLevelColors(item.risk_level).stripeClass,
                            isSelected ? "bg-brand-soft/45 shadow-[inset_0_0_0_1px_var(--brand-soft)]" : "hover:bg-ds-surface-subtle/70",
                          )}
                        >
                          <span className="flex items-start justify-between gap-2">
                            <code className={cn("min-w-0 break-all font-mono text-[13px] font-semibold leading-snug", expiredPending && !isSelected ? "text-ds-ink-secondary" : "text-ds-ink")}>
                              {item.plugin_id}/{item.tool_name}
                            </code>
                            <span className="flex shrink-0 items-center gap-1">
                              <Badge variant={statusMeta.badgeVariant} title={item.status}><span className="size-1.5 rounded-full bg-current opacity-70" aria-hidden="true" />{statusMeta.label}</Badge>
                              <ChevronRight className={cn("size-3.5 transition-[opacity,transform] duration-300 ease-[var(--ease-out)]", isSelected ? "translate-x-0 text-brand opacity-100" : "-translate-x-1 text-ds-ink-faint opacity-0 group-hover:translate-x-0 group-hover:opacity-60")} aria-hidden="true" />
                            </span>
                          </span>
                          <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] leading-[1.5] text-ds-ink-secondary">
                            <span title={item.risk_level}>{riskLevelLabel(item.risk_level)}</span>
                            <code className="font-mono text-[0.92em]">{item.actor_id}</code>
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              <Clock className="size-3" aria-hidden="true" />
                              {formatApprovalTimestamp(item.expires_at)}
                            </span>
                            {expiredPending && <span className="font-medium text-danger-text">已过有效期</span>}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </TabsContent>
            </section>

            {/* 详情 */}
            <section aria-label="审批详情" style={staggerStyle(5)} className={cn(cardCls, "motion-card-in flex min-h-0 flex-col overflow-hidden xl:col-span-7 2xl:col-span-8")}>
              {selected === null && loading ? (
                <ApprovalDetailSkeleton label="正在加载审批详情" />
              ) : selected === null ? (
                <div className="grid flex-1 place-items-center px-5 py-16 text-center"><div>
                  <ShieldCheck className="mx-auto size-5 text-ds-ink-faint" aria-hidden="true" />
                  <p className="mt-2.5 text-[14px] font-semibold text-ds-ink">左边选一条，这里看详情</p>
                  <p className="mt-1.5 text-xs text-ds-ink-secondary">风险预审、调用参数和批复操作都在这里。</p>
                </div></div>
              ) : (
                <>
                  <div className="flex min-h-[60px] shrink-0 flex-wrap items-center justify-between gap-3 border-b border-ds-hairline px-5 py-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-[16px] font-semibold leading-snug tracking-[-0.015em] text-ds-ink">
                          <code className="break-all font-mono text-[0.92em]">{selected.plugin_id}/{selected.tool_name}</code>
                        </h2>
                        <Badge variant={riskLevelColors(selected.risk_level).badgeVariant} title={selected.risk_level}>{riskLevelLabel(selected.risk_level)}</Badge>
                        {selected.status === "PENDING" && isApprovalExpiredAt(selected.expires_at) && (
                          <Badge variant="neutral">已过有效期</Badge>
                        )}
                      </div>
                    </div>
                    <Badge variant={getApprovalStatusMeta(selected.status).badgeVariant} title={selected.status}>
                      {getApprovalStatusMeta(selected.status).label}
                    </Badge>
                  </div>

                  <div key={selected.id} className="motion-detail-in grid min-h-0 flex-1 gap-5 px-5 py-4 xl:grid-cols-2">
                    <div className="overview-scroll flex min-h-0 min-w-0 flex-col gap-4 [&>*]:shrink-0 overview-fit:overflow-y-auto overview-fit:pr-1">
                      <div className="flex h-[18px] shrink-0 items-center text-[12px] font-semibold text-ds-ink">风险预审与元数据</div>
                      <RiskSummaryCallout summary={selected.risk_summary} />
                      <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-ds-hairline bg-ds-hairline text-xs">
                        <div className="flex flex-col justify-center bg-ds-surface-subtle px-3.5 py-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-[11.5px] font-medium text-ds-ink-secondary" title="approval_id">审批单编号</dt>
                            <CopyButton value={selected.id} label={`复制审批单编号 ${selected.id}`} />
                          </div>
                          <dd className="mt-1"><code className="break-all font-mono text-[11.5px] text-ds-ink select-all">{selected.id}</code></dd>
                        </div>
                        <div className="flex flex-col justify-center bg-ds-surface-subtle px-3.5 py-2.5">
                          <dt className="text-[11.5px] font-medium text-ds-ink-secondary" title="trace_id">审计链路</dt>
                          <dd className="mt-1"><TraceLink traceId={selected.trace_id} /></dd>
                        </div>
                        <div className="flex flex-col justify-center bg-ds-surface-subtle px-3.5 py-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-[11.5px] font-medium text-ds-ink-secondary" title="intent_sha256">意图哈希（64&nbsp;位，批准的就是这串内容）</dt>
                            <CopyButton value={selected.intent_sha256} label={`复制 ${selected.id} 的意图哈希`} />
                          </div>
                          <dd className="mt-1"><code className="break-all font-mono text-[11px] leading-[1.55] text-ds-ink-secondary select-all">{selected.intent_sha256}</code></dd>
                        </div>
                        <div className="flex flex-col justify-center bg-ds-surface-subtle px-3.5 py-2.5">
                          <dt className="text-[11.5px] font-medium text-ds-ink-secondary">申请主体</dt>
                          <dd className="mt-1"><code className="break-all font-mono text-[11.5px] text-ds-ink">{selected.actor_id}</code></dd>
                        </div>
                        <div className="flex flex-col justify-center bg-ds-surface-subtle px-3.5 py-2.5">
                          <dt className="text-[11.5px] font-medium text-ds-ink-secondary">有效期到</dt>
                          <dd className="mt-1 inline-flex items-center gap-1 tabular-nums text-ds-ink"><Clock className="size-3" aria-hidden="true" />{formatApprovalTimestamp(selected.expires_at)}</dd>
                        </div>
                        {(selected.window_start || selected.window_end) && (
                          <div className="flex flex-col justify-center bg-ds-surface-subtle px-3.5 py-2.5">
                            <dt className="text-[11.5px] font-medium text-ds-ink-secondary">允许窗口</dt>
                            <dd className="mt-1 tabular-nums text-ds-ink">{formatApprovalTimestamp(selected.window_start)} — {formatApprovalTimestamp(selected.window_end)}</dd>
                          </div>
                        )}
                        {selected.approved_by && (
                          <div className="flex flex-col justify-center bg-ds-surface-subtle px-3.5 py-2.5">
                            <dt className="text-[11.5px] font-medium text-ds-ink-secondary">批复人</dt>
                            <dd className="mt-1"><code className="break-all font-mono text-[11.5px] text-ds-ink">{selected.approved_by}</code></dd>
                          </div>
                        )}
                      </dl>
                      <div aria-label="审批轨迹" className="px-1">
                        <div className="text-[12px] font-semibold text-ds-ink">审批轨迹</div>
                        <ol className="relative mt-2.5 space-y-3 border-l border-ds-hairline-strong pl-4 text-[11.5px] leading-[1.5]">
                          <li className="relative">
                            <span className="absolute -left-[21px] top-1 size-2 rounded-full bg-brand ring-4 ring-ds-surface" aria-hidden="true" />
                            <span className="font-medium text-ds-ink">申请提交</span>
                            <span className="ml-2 tabular-nums text-ds-ink-secondary">{formatApprovalTimestamp(selected.created_at)}</span>
                          </li>
                          <li className="relative">
                            <span className={cn("absolute -left-[21px] top-1 size-2 rounded-full ring-4 ring-ds-surface", selected.status === "PENDING" && !isApprovalExpiredAt(selected.expires_at) ? "bg-caution" : "bg-ds-ink-faint")} aria-hidden="true" />
                            <span className="font-medium text-ds-ink">{selected.status === "PENDING" ? (isApprovalExpiredAt(selected.expires_at) ? "已过有效期，等不到批复了" : "等你批复") : approvalStatusLabel(selected.status)}</span>
                            <span className="ml-2 tabular-nums text-ds-ink-secondary">
                              {selected.status === "PENDING" ? `有效期到 ${formatApprovalTimestamp(selected.expires_at)}` : formatApprovalTimestamp(selected.updated_at)}
                            </span>
                          </li>
                        </ol>
                      </div>
                      {selected.reject_reason && (
                        <div role="note" className="flex items-start gap-2 rounded-xl border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-[1.6] text-danger-text">
                          <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
                          <div className="min-w-0 break-words">
                            <span className="font-semibold">拒绝原因：</span>
                            <span>{selected.reject_reason}</span>
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="flex min-h-0 min-w-0 flex-col gap-4">
                      <div className="flex h-[18px] items-center justify-between text-[12px] font-semibold text-ds-ink" title="arguments">
                        <span>调用参数<span className="ml-2 font-normal text-ds-ink-faint tabular-nums">{Object.keys(selected.arguments).length}&nbsp;个字段</span></span>
                        <CopyButton value={JSON.stringify(selected.arguments, null, 2)} label="复制调用参数" />
                      </div>
                      <pre className="overview-scroll max-h-[52dvh] min-h-0 flex-1 overflow-auto rounded-xl border border-ds-hairline bg-ds-surface-subtle p-3.5 font-mono text-[11.5px] leading-[1.65] text-ds-ink overview-fit:max-h-none">
                        {JSON.stringify(selected.arguments, null, 2)}
                      </pre>
                    </div>
                  </div>

                  {canActOnApproval(selected, session.role) && (
                    <div className="mt-auto flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-ds-hairline bg-ds-surface-subtle/60 px-5 py-3.5">
                      <span className="text-[11.5px] text-ds-ink-secondary">点下去不会立刻生效，会再让你核对一次</span>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="danger-outline"
                          disabled={submitting}
                          data-testid={`approval-reject-${selected.id}`}
                          className="transition-transform duration-150 ease-[var(--ease-out)] active:scale-95"
                          onClick={() => openDialog("reject", selected)}
                        >
                          <XCircle className="size-4" aria-hidden="true" />
                          <span>拒绝</span><kbd className="rounded border border-current/30 px-1 font-mono text-[10px] leading-4 opacity-70">R</kbd>
                        </Button>
                        <Button
                          variant="primary"
                          disabled={submitting}
                          data-testid={`approval-approve-${selected.id}`}
                          className="transition-transform duration-150 ease-[var(--ease-out)] active:scale-95"
                          onClick={() => openDialog("approve", selected)}
                        >
                          <ShieldCheck className="size-4" aria-hidden="true" />
                          <span>批准并执行</span><kbd className="rounded border border-white/40 px-1 font-mono text-[10px] leading-4 opacity-80">A</kbd>
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>
          </div>
        </Tabs>
      </div>

      <ApproveConfirmDialog
        approval={activeDialog?.kind === "approve" ? activeDialog.approval : null}
        killSwitchActive={killSwitch.viewState === "active"}
        submitting={submitting}
        submitError={activeDialog?.kind === "approve" ? dialogError : null}
        onClose={closeDialog}
        onConfirm={handleConfirmApprove}
        consumeCloseFocusTarget={consumeCloseFocusTarget}
      />

      <RejectConfirmDialog
        approval={activeDialog?.kind === "reject" ? activeDialog.approval : null}
        submitting={submitting}
        submitError={activeDialog?.kind === "reject" ? dialogError : null}
        onClose={closeDialog}
        onConfirm={handleConfirmReject}
        consumeCloseFocusTarget={consumeCloseFocusTarget}
      />
    </div>
  );
}
