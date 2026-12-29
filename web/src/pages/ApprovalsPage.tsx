import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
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
import { RISK_LEVEL_META } from "@/components/ToolTriggerPanel";
import { TraceLink } from "@/components/TraceLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
  const { counts, dataVersion, killSwitch, refreshSidebarCounts } = useConsole();

  const [statusFilter, setStatusFilter] = useState<ApprovalFilterValue>("ALL");
  const [approvals, setApprovals] = useState<ApprovalInfo[]>([]);
  const [loadedFilter, setLoadedFilter] = useState<ApprovalFilterValue | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [activeDialog, setActiveDialog] = useState<ActiveApprovalDialog>(null);
  const [submitting, setSubmitting] = useState(false);
  const [dialogError, setDialogError] = useState<DialogSubmitError | null>(null);
  const [lastOutcome, setLastOutcome] = useState<LastApprovalOutcome>(null);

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

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1
            ref={pageHeadingRef}
            tabIndex={-1}
            className="text-[18px] font-semibold leading-tight tracking-[-0.02em] text-ds-ink text-balance focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
          >
            Approvals 审批中心
          </h1>
          <p className="mt-1.5 max-w-[44ic] text-xs leading-[1.6] text-ds-ink-faint text-pretty">
            遵循 ADR-0001 分离{" "}
            <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
              Approval
            </code>{" "}
            与 60&nbsp;秒一次性{" "}
            <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
              ExecutionToken
            </code>
            ；
            <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
              ApproverAgent
            </code>{" "}
            摘要仅作风险辅助提示（Advisory Only），人工批准前需弹窗二次核对完整{" "}
            <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
              intent_sha256
            </code>
            。
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={loading}
          onClick={() => {
            refreshSidebarCounts();
            void loadApprovals();
          }}
        >
          <RefreshCw
            className={cn("size-3.5", loading && "motion-safe:animate-spin")}
            aria-hidden="true"
          />
          <span>刷新列表</span>
        </Button>
      </div>

      <section
        aria-label="审批态势概览"
        className="grid grid-cols-1 divide-y divide-ds-hairline overflow-hidden rounded-lg border border-ds-hairline bg-ds-surface sm:grid-cols-3 sm:divide-x sm:divide-y-0"
      >
        <div className="px-4 py-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-ds-ink-faint">
            <span
              className={cn(
                "size-2 rounded-full",
                counts.pendingApprovals !== null && counts.pendingApprovals > 0
                  ? "bg-caution"
                  : "bg-brand",
              )}
              aria-hidden="true"
            />
            <span>
              待人工审批{" "}
              <span className="font-mono text-[0.92em] uppercase tracking-[0.04em]">PENDING</span>
            </span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-[24px] font-semibold leading-none tracking-[-0.03em] text-ds-ink tabular-nums">
              {counts.pendingApprovals === null ? "—" : counts.pendingApprovals}
            </span>
            <span className="text-xs text-ds-ink-faint">条待处理</span>
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-[11px] font-medium text-ds-ink-faint">当前筛选视图</div>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
            <span className="text-[24px] font-semibold leading-none tracking-[-0.03em] text-ds-ink tabular-nums">
              {listCountUnavailable ? "—" : visibleApprovals.length}
            </span>
            <span className="text-xs text-ds-ink-faint">
              条 · {activeFilterOption.shortLabel}
            </span>
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-[11px] font-medium text-ds-ink-faint">当前批复权限</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <Badge variant={isAdmin ? "brand" : "outline"}>{session.role}</Badge>
            <span className="text-xs text-ds-ink-secondary">
              {isAdmin ? "可弹窗二次确认批准或拒绝" : "仅只读查看（需 admin 角色）"}
            </span>
          </div>
        </div>
      </section>

      {!isAdmin && (
        <div
          role="status"
          data-testid="approvals-readonly-notice"
          className="flex items-start gap-2.5 rounded-lg border border-ds-hairline-strong bg-ds-surface-subtle px-4 py-3 text-xs leading-[1.6] text-ds-ink-secondary"
        >
          <Lock className="mt-0.5 size-4 shrink-0 text-ds-ink-faint" aria-hidden="true" />
          <div className="max-w-[44ic] text-pretty">
            <span className="font-semibold text-ds-ink">只读审批视图：</span>
            当前登录主体{" "}
            <code className="rounded bg-ds-surface px-1 py-px font-mono text-[0.9em] text-ds-ink">
              {session.actorId}
            </code>
            （角色{" "}
            <code className="rounded bg-ds-surface px-1 py-px font-mono text-[0.9em] text-ds-ink">
              {session.role}
            </code>
            ）仅可浏览审批记录与{" "}
            <code className="rounded bg-ds-surface px-1 py-px font-mono text-[0.9em] text-ds-ink">
              ApproverAgent
            </code>{" "}
            风险预审摘要，仅{" "}
            <code className="rounded bg-ds-surface px-1 py-px font-mono text-[0.9em] text-ds-ink">
              admin
            </code>{" "}
            角色可执行批准或拒绝操作。
          </div>
        </div>
      )}

      {loadError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-text"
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
          className="overflow-hidden rounded-lg border border-safe-border bg-ds-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-safe-border bg-safe-soft px-5 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <CheckCircle2 className="size-4 text-safe" aria-hidden="true" />
              <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-ds-ink text-balance">
                审批批准并执行完成
              </h2>
              <Badge variant="safe">{lastOutcome.result.approval.status}</Badge>
              <code className="rounded border border-safe-border bg-ds-surface px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary">
                {lastOutcome.result.approval.plugin_id}/{lastOutcome.result.approval.tool_name}
              </code>
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label="关闭执行结果提示"
              onClick={() => setLastOutcome(null)}
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          </div>

          <div className="space-y-4 p-5">
            <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-md border border-ds-hairline bg-ds-hairline text-xs md:grid-cols-2">
              <div className="bg-ds-surface px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <dt className="font-mono text-[10.5px] font-medium tracking-[0.02em] text-ds-ink-faint">
                    approval_id
                  </dt>
                  <CopyButton
                    value={lastOutcome.result.approval.id}
                    label="复制 approval_id"
                  />
                </div>
                <dd className="mt-1">
                  <code className="break-all font-mono text-[11.5px] text-ds-ink select-all">
                    {lastOutcome.result.approval.id}
                  </code>
                </dd>
              </div>

              <div className="bg-ds-surface px-3.5 py-2.5">
                <dt className="font-mono text-[10.5px] font-medium tracking-[0.02em] text-ds-ink-faint">
                  trace_id
                </dt>
                <dd className="mt-1">
                  <TraceLink traceId={lastOutcome.result.trace_id} />
                </dd>
              </div>

              <div className="bg-ds-surface px-3.5 py-2.5 md:col-span-2">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[11px] font-medium text-ds-ink-faint">
                    <span className="font-mono text-[10.5px]">intent_sha256</span>
                    （已验证一次性 ExecutionToken 绑定哈希）
                  </dt>
                  <CopyButton
                    value={lastOutcome.result.intent_sha256}
                    label="复制 intent_sha256"
                  />
                </div>
                <dd className="mt-1">
                  <code className="break-all font-mono text-[11.5px] leading-[1.55] text-ds-ink select-all">
                    {lastOutcome.result.intent_sha256}
                  </code>
                </dd>
              </div>
            </dl>

            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-ds-ink-faint">
                ToolBus 执行输出（经 Redactor 双向脱敏）
              </div>
              <pre className="max-h-72 overflow-auto rounded-md border border-ds-hairline bg-ds-surface-subtle p-3 font-mono text-[11.5px] leading-[1.6] text-ds-ink">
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
          className="overflow-hidden rounded-lg border border-danger-border bg-ds-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/35"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-danger-border bg-danger-soft px-5 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <XCircle className="size-4 text-danger" aria-hidden="true" />
              <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-ds-ink text-balance">
                审批单已永久拒绝
              </h2>
              <Badge variant="danger">{lastOutcome.approval.status}</Badge>
              <code className="rounded border border-danger-border bg-ds-surface px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary">
                {lastOutcome.approval.plugin_id}/{lastOutcome.approval.tool_name}
              </code>
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label="关闭拒绝结果提示"
              onClick={() => setLastOutcome(null)}
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          </div>

          <div className="space-y-4 p-5 text-xs">
            <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-md border border-ds-hairline bg-ds-hairline md:grid-cols-2">
              <div className="bg-ds-surface px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <dt className="font-mono text-[10.5px] font-medium tracking-[0.02em] text-ds-ink-faint">
                    approval_id
                  </dt>
                  <CopyButton value={lastOutcome.approval.id} label="复制 approval_id" />
                </div>
                <dd className="mt-1">
                  <code className="break-all font-mono text-[11.5px] text-ds-ink select-all">
                    {lastOutcome.approval.id}
                  </code>
                </dd>
              </div>
              <div className="bg-ds-surface px-3.5 py-2.5">
                <dt className="font-mono text-[10.5px] font-medium tracking-[0.02em] text-ds-ink-faint">
                  trace_id
                </dt>
                <dd className="mt-1">
                  <TraceLink traceId={lastOutcome.approval.trace_id} />
                </dd>
              </div>
            </dl>

            {lastOutcome.approval.reject_reason && (
              <div className="min-w-0 break-words rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 leading-[1.6] text-danger-text text-pretty">
                <span className="font-semibold">拒绝原因：</span>
                <span>{lastOutcome.approval.reject_reason}</span>
              </div>
            )}
          </div>
        </section>
      )}

      <Tabs
        value={statusFilter}
        onValueChange={(nextValue) => setStatusFilter(nextValue as ApprovalFilterValue)}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList ref={tabsListRef} aria-label="按审批状态筛选" className="h-auto flex-wrap">
            {APPROVAL_FILTER_OPTIONS.map((option) => (
              <TabsTrigger
                key={option.value}
                value={option.value}
                className="data-[state=active]:text-brand-soft-text"
              >
                {option.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        <TabsContent value={statusFilter} className="mt-4">
          {loading && visibleApprovals.length === 0 ? (
            <div className="rounded-lg border border-ds-hairline bg-ds-surface px-5 py-10 text-center text-xs text-ds-ink-faint">
              正在加载审批单列表...
            </div>
          ) : loadError && visibleApprovals.length === 0 ? null : visibleApprovals.length === 0 ? (
            <div className="rounded-lg border border-ds-hairline bg-ds-surface px-5 py-10 text-center">
              <ClipboardCheck className="mx-auto size-5 text-ds-ink-faint" aria-hidden="true" />
              <p className="mt-2.5 text-[14px] font-semibold tracking-[-0.01em] text-ds-ink text-balance">
                当前筛选条件下暂无审批单
              </p>
              <p className="mx-auto mt-1.5 max-w-[36ic] text-xs leading-[1.6] text-ds-ink-faint text-pretty">
                可在顶栏点击「触发工具测试」发起写操作（如{" "}
                <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
                  demo-ops/restart_demo_service
                </code>
                ）以生成待审批记录。
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {visibleApprovals.map((item) => {
                const statusMeta = getApprovalStatusMeta(item.status);
                const riskMeta = RISK_LEVEL_META[item.risk_level];
                const actionable = canActOnApproval(item, session.role);
                const expiredPending =
                  item.status === "PENDING" && isApprovalExpiredAt(item.expires_at);

                return (
                  <section
                    key={item.id}
                    data-testid={`approval-card-${item.id}`}
                    className="overflow-hidden rounded-lg border border-ds-hairline bg-ds-surface"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ds-hairline px-5 py-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-[15px] font-semibold leading-snug tracking-[-0.015em] text-ds-ink text-balance">
                            <code className="break-all font-mono text-[0.92em]">
                              {item.plugin_id}/{item.tool_name}
                            </code>
                          </h2>
                          <Badge variant={riskMeta.badgeVariant}>{item.risk_level}</Badge>
                          {expiredPending && <Badge variant="neutral">已过有效期</Badge>}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs leading-[1.5] text-ds-ink-faint">
                          <span>
                            申请主体：
                            <code className="font-mono text-[0.92em] text-ds-ink-secondary">
                              {item.actor_id}
                            </code>
                          </span>
                          <span className="inline-flex items-center gap-1 tabular-nums">
                            <Clock className="size-3" aria-hidden="true" />
                            <span>过期时间：{formatApprovalTimestamp(item.expires_at)}</span>
                          </span>
                          {(item.window_start || item.window_end) && (
                            <span className="tabular-nums">
                              允许窗口：{formatApprovalTimestamp(item.window_start)} —{" "}
                              {formatApprovalTimestamp(item.window_end)}
                            </span>
                          )}
                        </div>
                      </div>

                      <Badge variant={statusMeta.badgeVariant}>{statusMeta.label}</Badge>
                    </div>

                    <dl className="grid grid-cols-1 gap-px border-b border-ds-hairline bg-ds-hairline text-xs md:grid-cols-2">
                      <div className="bg-ds-surface-subtle px-5 py-3">
                        <div className="flex items-center justify-between gap-2">
                          <dt className="font-mono text-[10.5px] font-medium tracking-[0.02em] text-ds-ink-faint">
                            approval_id
                          </dt>
                          <CopyButton value={item.id} label={`复制 approval_id ${item.id}`} />
                        </div>
                        <dd className="mt-1">
                          <code className="break-all font-mono text-[11.5px] text-ds-ink select-all">
                            {item.id}
                          </code>
                        </dd>
                      </div>

                      <div className="bg-ds-surface-subtle px-5 py-3">
                        <dt className="font-mono text-[10.5px] font-medium tracking-[0.02em] text-ds-ink-faint">
                          trace_id
                        </dt>
                        <dd className="mt-1">
                          <TraceLink traceId={item.trace_id} />
                        </dd>
                      </div>

                      <div className="bg-ds-surface-subtle px-5 py-3 md:col-span-2">
                        <div className="flex items-center justify-between gap-2">
                          <dt className="text-[11px] font-medium text-ds-ink-faint">
                            <span className="font-mono text-[10.5px]">intent_sha256</span>
                            （64&nbsp;位内容绑定哈希）
                          </dt>
                          <CopyButton
                            value={item.intent_sha256}
                            label={`复制 ${item.id} 的 intent_sha256`}
                          />
                        </div>
                        <dd className="mt-1">
                          <code className="break-all font-mono text-[11px] leading-[1.55] text-ds-ink-secondary select-all">
                            {item.intent_sha256}
                          </code>
                        </dd>
                      </div>

                      {item.approved_by && (
                        <div className="bg-ds-surface-subtle px-5 py-3 md:col-span-2">
                          <dt className="text-[11px] font-medium text-ds-ink-faint">
                            批复人{" "}
                            <span className="font-mono text-[10.5px]">approved_by</span>
                          </dt>
                          <dd className="mt-1">
                            <code className="font-mono text-[11.5px] text-ds-ink">
                              {item.approved_by}
                            </code>
                          </dd>
                        </div>
                      )}
                    </dl>

                    <div className="space-y-4 px-5 py-4">
                      <RiskSummaryCallout summary={item.risk_summary} />

                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-ds-ink-faint">
                          调用参数{" "}
                          <span className="font-mono text-[10.5px]">arguments</span>
                        </div>
                        <pre className="max-h-60 overflow-auto rounded-md border border-ds-hairline bg-ds-surface-subtle p-3 font-mono text-[11.5px] leading-[1.6] text-ds-ink">
                          {JSON.stringify(item.arguments, null, 2)}
                        </pre>
                      </div>

                      {item.reject_reason && (
                        <div
                          role="note"
                          className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-[1.6] text-danger-text text-pretty"
                        >
                          <XCircle
                            className="mt-0.5 size-4 shrink-0 text-danger"
                            aria-hidden="true"
                          />
                          <div className="min-w-0 break-words">
                            <span className="font-semibold">拒绝原因：</span>
                            <span>{item.reject_reason}</span>
                          </div>
                        </div>
                      )}
                    </div>

                    {actionable && (
                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ds-hairline bg-ds-surface-subtle/60 px-5 py-3">
                        <span className="text-[11px] text-ds-ink-faint">
                          批准或拒绝均需通过无障碍弹窗二次确认
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            variant="danger-outline"
                            size="sm"
                            disabled={submitting}
                            onClick={() => openDialog("reject", item)}
                          >
                            <XCircle className="size-3.5" aria-hidden="true" />
                            <span>拒绝</span>
                          </Button>
                          <Button
                            variant="primary"
                            size="sm"
                            disabled={submitting}
                            onClick={() => openDialog("approve", item)}
                          >
                            <ShieldCheck className="size-3.5" aria-hidden="true" />
                            <span>批准并执行</span>
                          </Button>
                        </div>
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </TabsContent>
      </Tabs>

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
