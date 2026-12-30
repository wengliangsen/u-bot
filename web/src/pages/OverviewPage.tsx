import { useCallback, useEffect, useRef, useState } from "react";
import NumberFlow from "@number-flow/react";
import { Link, useNavigate } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Hexagon,
  Lock,
  RefreshCw,
  Shield,
  ShieldAlert,
  Terminal,
  Zap,
} from "lucide-react";
import type { AuthSession } from "@/api/client";
import { useConsole } from "@/components/ConsoleContext";
import type { KillSwitchViewState } from "@/components/KillSwitchControl";
import {
  AuditDistributionGauge,
  ErrorFreeTrendChart,
  ExecutionStatusMatrix,
  InterceptVsFaultBars,
  InvocationWaveformChart,
  PluginHealthTickBar,
} from "@/components/overview/OverviewCharts";
import { Button } from "@/components/ui/button";
import {
  AUDIT_WINDOW_SIZE,
  ERROR_FREE_BASELINE_PCT,
  STATUS_MATRIX_SIZE,
  durationParts,
  formatDurationMs,
} from "@/lib/overviewMetrics";
import { canTriggerTools } from "@/lib/toolTrigger";
import { useOverviewData } from "@/lib/useOverviewData";
import { cn } from "@/lib/utils";

interface OverviewPageProps {
  session: AuthSession;
  onAuthExpired: () => void;
}

const KILL_SWITCH_PILL_META: Record<
  KillSwitchViewState,
  { label: string; className: string }
> = {
  inactive: {
    label: "KillSwitch 未开启",
    className: "border-transparent bg-brand-soft text-brand-soft-text",
  },
  active: {
    label: "KillSwitch 已开启",
    className: "border-danger-border bg-danger-soft text-danger-text",
  },
  unknown: {
    label: "KillSwitch 状态未知",
    className: "border-caution-border bg-caution-soft text-caution-text",
  },
  loading: {
    label: "KillSwitch 同步中",
    className: "border-ds-hairline bg-ds-surface-muted text-ds-ink-faint",
  },
};

function pctValue(part: number, total: number): number {
  if (total <= 0) {
    return 0;
  }
  return Math.round((part / total) * 100);
}

/** Same-size skeleton block shown while a card's data is still loading. */
function CardSkeleton({ className, label }: { className: string; label: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      className={cn(
        "flex items-center justify-center gap-2 rounded-xl bg-ds-surface-muted/70 motion-safe:animate-pulse",
        className,
      )}
    >
      <span className="sr-only">{label}</span>
      <span className="h-2 w-16 rounded-full bg-ds-hairline" aria-hidden="true" />
      <span className="h-2 w-10 rounded-full bg-ds-hairline" aria-hidden="true" />
    </div>
  );
}

function formatClockTime(date: Date): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function OverviewPage({ session, onAuthExpired }: OverviewPageProps) {
  const { killSwitch, dataVersion, openToolDrawer, refreshSidebarCounts } = useConsole();
  const navigate = useNavigate();

  const { metrics, sourcesReady, loading, loadError, lastUpdatedAt, reload } = useOverviewData(
    session.accessToken,
    dataVersion,
    onAuthExpired,
  );

  const canTrigger = canTriggerTools(session.role);
  const auditUnavailable = !sourcesReady.audit;
  const pluginsUnavailable = !sourcesReady.plugins;
  const skillsUnavailable = !sourcesReady.skills;
  const isConfirmedEmpty = sourcesReady.audit && !loadError && metrics.windowTotal === 0;
  const errorFreeBelowBaseline =
    sourcesReady.audit &&
    metrics.errorFree.rate !== null &&
    metrics.errorFree.rate < ERROR_FREE_BASELINE_PCT;

  const ksPill = KILL_SWITCH_PILL_META[killSwitch.viewState];

  // Interior-style refresh feedback: press -> spin -> check / shake -> idle.
  // State machine: idle --manual click--> idle+pending --load ends-->
  // done|error --1400ms timer--> idle. Any new load (manual, poll, or
  // window-focus) cancels the timer and resets done|error to idle, so an
  // automatic refresh interrupting the "done" window can never strand the
  // button on "已更新". The timer lives in a ref, cleared only on unmount,
  // a new load, or a new manual click -- never by effect cleanup.
  const [refreshPhase, setRefreshPhase] = useState<"idle" | "done" | "error">("idle");
  const manualRefreshPending = useRef(false);
  const refreshTimerRef = useRef<number | null>(null);

  const clearRefreshTimer = useCallback(() => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearRefreshTimer, [clearRefreshTimer]);

  useEffect(() => {
    if (loading) {
      clearRefreshTimer();
      setRefreshPhase((phase) => (phase === "idle" ? phase : "idle"));
      return;
    }
    if (!manualRefreshPending.current) {
      return;
    }
    manualRefreshPending.current = false;
    setRefreshPhase(loadError ? "error" : "done");
    clearRefreshTimer();
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      setRefreshPhase("idle");
    }, 1400);
  }, [loading, loadError, clearRefreshTimer]);

  const handleManualRefresh = () => {
    clearRefreshTimer();
    manualRefreshPending.current = true;
    setRefreshPhase("idle");
    refreshSidebarCounts();
    void reload();
  };

  const handleSelectTrace = useCallback(
    (traceId: string) => {
      navigate(`/audit-traces?trace_id=${encodeURIComponent(traceId)}`);
    },
    [navigate],
  );

  const avgDuration = durationParts(metrics.duration.avgMs);
  const healthyRatio =
    !auditUnavailable && metrics.windowTotal > 0
      ? metrics.counts.completed / metrics.windowTotal
      : 0;
  const verifiedRatio =
    !pluginsUnavailable && metrics.totalPluginCount > 0
      ? metrics.verifiedPluginCount / metrics.totalPluginCount
      : 0;

  return (
    <div className="flex min-h-full flex-1 flex-col bg-ds-surface-subtle xl:min-h-0">
      {/* Top Overview Header Strip */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-ds-hairline bg-ds-surface px-4 py-2.5 sm:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h1 className="text-[17px] font-semibold leading-tight tracking-[-0.02em] text-ds-ink text-balance">
            运行总览
          </h1>
          <span
            className={cn(
              "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium leading-4 transition-colors duration-300 ease-[var(--ease-out)]",
              ksPill.className,
            )}
          >
            {ksPill.label}
          </span>
          <span className="hidden text-xs leading-5 text-ds-ink-faint 2xl:inline">
            ApproverAgent 仅风险预审（Advisory Only）· 60s&nbsp;一次性 ExecutionToken
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="inline-flex h-7 items-center rounded-md border border-ds-hairline bg-ds-surface-subtle px-2.5 text-[11px] font-medium text-ds-ink-secondary tabular-nums">
            聚合窗口：近&nbsp;{AUDIT_WINDOW_SIZE}&nbsp;条审计
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={handleManualRefresh}
            aria-live="polite"
            className={cn(
              "h-7 min-w-[76px] justify-center px-2.5 text-xs transition-transform duration-150 ease-[var(--ease-out)] active:scale-95",
              refreshPhase === "error" && "motion-shake",
            )}
          >
            {refreshPhase === "done" && !loading ? (
              <>
                <Check className="size-3 text-brand-soft-text" aria-hidden="true" />
                <span>已更新</span>
              </>
            ) : (
              <>
                <RefreshCw
                  className={cn("size-3", loading && "motion-safe:animate-spin")}
                  aria-hidden="true"
                />
                <span>{loading ? "刷新中" : "刷新"}</span>
              </>
            )}
          </Button>
        </div>
      </div>

      {/* Alert & Empty State Banners */}
      {loadError && (
        <div
          role="alert"
          data-testid="overview-error-banner"
          className="motion-banner-in flex flex-wrap items-center justify-between gap-3 border-b border-danger-border bg-danger-soft px-6 py-2.5 text-xs text-danger-text"
        >
          <div className="flex min-w-0 items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
            <span className="min-w-0 break-words">{loadError}</span>
          </div>
          <Button variant="secondary" size="sm" onClick={handleManualRefresh}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            重试
          </Button>
        </div>
      )}

      {isConfirmedEmpty && (
        <div
          data-testid="overview-empty-banner"
          className="motion-banner-in flex flex-wrap items-center justify-between gap-3 border-b border-ds-hairline bg-ds-surface-subtle px-6 py-3"
        >
          <div className="min-w-0 space-y-1">
            <div className="text-[13px] font-semibold text-ds-ink text-balance">
              审计库当前为空（0&nbsp;条执行轨迹）
            </div>
            <p className="max-w-[40ic] text-xs leading-[1.6] text-ds-ink-faint text-pretty">
              总览页绝不伪造演示曲线。触发一次工具测试后，所有指标、三层覆盖与&nbsp;{STATUS_MATRIX_SIZE}&nbsp;格矩阵将自动实时刷新。
            </p>
          </div>
          {canTrigger ? (
            <Button
              variant="primary"
              size="sm"
              data-testid="overview-empty-trigger"
              onClick={openToolDrawer}
            >
              <Terminal className="size-3.5" aria-hidden="true" />
              <span>触发首次工具测试</span>
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              disabled
              data-testid="overview-empty-trigger"
              title="当前角色为 viewer（只读），不可触发工具测试"
            >
              <Lock className="size-3.5" aria-hidden="true" />
              <span>触发首次工具测试（只读）</span>
            </Button>
          )}
        </div>
      )}

      {/* One-screen grid at xl: fixed top row, flexible trend and bottom
          rows share the remaining viewport height; no page scroll. */}
      <div
        data-testid="overview-grid"
        className="grid flex-1 grid-cols-1 content-start gap-3 p-4 md:grid-cols-2 xl:gap-2.5 xl:p-3 xl:min-h-0 xl:grid-cols-12 xl:grid-rows-[auto_minmax(0,1.08fr)_auto_minmax(0,1.07fr)] xl:content-stretch"
      >
        {/* CARD 1: 近期审计分布 */}
        <section
          data-testid="overview-card-distribution"
          aria-label="近期审计分布"
          className="overview-card flex min-h-0 flex-col px-5 py-3.5 motion-card-in md:col-span-2 xl:col-span-5"
          style={{ "--motion-delay": "0ms" } as React.CSSProperties}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="group flex items-center gap-1.5 text-[13px] font-medium tracking-[-0.005em] text-ds-ink-secondary text-balance">
              <Zap className="size-3.5 shrink-0 text-ds-ink-faint transition-transform duration-300 ease-[var(--ease-out)] group-hover:-rotate-6 group-hover:scale-110" aria-hidden="true" />
              <span>近期审计分布（近&nbsp;{AUDIT_WINDOW_SIZE}&nbsp;条）</span>
            </h2>
          </div>

          <div className="my-2 flex flex-wrap items-center justify-between gap-4 xl:h-[116px] xl:flex-nowrap">
            <div className="min-w-[132px] space-y-2 text-xs">
              <div
                className="flex items-baseline gap-2.5"
                title={
                  auditUnavailable ? undefined : `已完成 ${metrics.counts.completed} 条`
                }
              >
                <span className="w-14 text-right text-[20px] font-semibold leading-none tracking-[-0.01em] text-brand-soft-text tabular-nums">
                  {auditUnavailable ? (
                    "—"
                  ) : (
                    <NumberFlow
                      value={pctValue(metrics.counts.completed, metrics.windowTotal)}
                      suffix="%"
                      format={{ useGrouping: false }}
                    />
                  )}
                </span>
                <span className="text-ds-ink-secondary">已完成</span>
              </div>

              <div
                className="flex items-baseline gap-2.5"
                title={
                  auditUnavailable
                    ? undefined
                    : `安全拦截 ${metrics.counts.securityIntercept} 条（PENDING ${metrics.counts.pending} + DENIED ${metrics.counts.denied}）`
                }
              >
                <span className="w-14 text-right text-[20px] font-semibold leading-none tracking-[-0.01em] text-caution tabular-nums">
                  {auditUnavailable ? (
                    "—"
                  ) : (
                    <NumberFlow
                      value={pctValue(metrics.counts.securityIntercept, metrics.windowTotal)}
                      suffix="%"
                      format={{ useGrouping: false }}
                    />
                  )}
                </span>
                <span className="text-ds-ink-secondary">安全拦截</span>
              </div>

              <div
                className="flex items-baseline gap-2.5"
                title={auditUnavailable ? undefined : `执行故障 ${metrics.counts.failed} 条`}
              >
                <span className="w-14 text-right text-[20px] font-semibold leading-none tracking-[-0.01em] text-danger tabular-nums">
                  {auditUnavailable ? (
                    "—"
                  ) : (
                    <NumberFlow
                      value={pctValue(metrics.counts.failed, metrics.windowTotal)}
                      suffix="%"
                      format={{ useGrouping: false }}
                    />
                  )}
                </span>
                <span className="text-ds-ink-secondary">执行故障</span>
              </div>

              {!auditUnavailable && metrics.counts.started > 0 && (
                <div
                  className="flex items-baseline gap-2.5"
                  title={`进行中 ${metrics.counts.started} 条`}
                >
                  <span className="w-14 text-right text-[20px] font-semibold leading-none tracking-[-0.01em] text-ds-ink-faint tabular-nums">
                    <NumberFlow
                    value={pctValue(metrics.counts.started, metrics.windowTotal)}
                    suffix="%"
                    format={{ useGrouping: false }}
                  />
                  </span>
                  <span className="text-ds-ink-secondary">进行中</span>
                </div>
              )}
            </div>

            <div className="flex min-w-[168px] flex-1 items-center justify-center">
              {auditUnavailable ? (
                loading ? (
                  <CardSkeleton className="h-[104px] w-full" label="正在实算审计分布" />
                ) : (
                  <div className="flex h-[104px] w-full items-center justify-center rounded-xl border border-dashed border-ds-hairline bg-ds-surface-subtle px-3 text-center text-xs text-ds-ink-faint">
                    审计数据暂不可用
                  </div>
                )
              ) : (
                <AuditDistributionGauge
                  windowTotal={metrics.windowTotal}
                  counts={metrics.counts}
                />
              )}
            </div>
          </div>

          <div className="mt-auto flex items-center justify-between gap-2 pt-2.5 text-[11px] leading-[1.45]">
            <span className="truncate text-ds-ink-faint">
              策略拒绝归入「安全拦截」，与执行故障分离
            </span>
            <Link
              to="/audit-traces"
              className="shrink-0 font-medium text-ds-ink-secondary transition-colors hover:text-brand-soft-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
            >
              查看审计
            </Link>
          </div>
        </section>

        {/* CARD 2: 审批与三权审计覆盖 */}
        <section
          data-testid="overview-card-approvals"
          aria-label="审批与三权审计覆盖"
          className="overview-card flex min-h-0 flex-col px-5 py-3.5 motion-card-in xl:col-span-4"
          style={{ "--motion-delay": "40ms" } as React.CSSProperties}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="group flex items-center gap-1.5 text-[13px] font-medium tracking-[-0.005em] text-ds-ink-secondary text-balance">
              <Shield className="size-3.5 shrink-0 text-ds-ink-faint transition-transform duration-300 ease-[var(--ease-out)] group-hover:-rotate-6 group-hover:scale-110" aria-hidden="true" />
              <span>审批与三权审计覆盖</span>
            </h2>
          </div>

          <div className="my-2 flex flex-col justify-between gap-2 xl:h-[116px]">
            <div>
              <div className="flex items-baseline gap-2">
                <span className="text-[30px] font-semibold leading-none tracking-[-0.03em] text-ds-ink tabular-nums">
                  {auditUnavailable ? "—" : <NumberFlow value={metrics.approvalStats.pending} format={{ useGrouping: false }} />}
                </span>
                <span className="text-xs text-ds-ink-faint">条待审批</span>
              </div>
              <p className="mt-0.5 text-[11px] leading-[1.45] text-ds-ink-faint">
                ApproverAgent 仅风险预审 · Advisory Only
              </p>
            </div>

            {/* Horizontal 3-Plane Segmented Strip */}
            <div className="space-y-2">
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    {
                      key: "decision",
                      label: "决策层",
                      count: metrics.planeCoverage.decision,
                      fillClass: "bg-brand-cta-bg",
                      highlighted: false,
                    },
                    {
                      key: "control",
                      label: "控制层",
                      count: metrics.planeCoverage.control,
                      fillClass: "bg-brand",
                      highlighted: false,
                    },
                    {
                      key: "execution",
                      label: "执行层",
                      count: metrics.planeCoverage.execution,
                      fillClass: "bg-brand/60",
                      highlighted: true,
                    },
                  ] as const
                ).map((plane) => {
                  const pct =
                    !auditUnavailable && metrics.windowTotal > 0
                      ? Math.round((plane.count / metrics.windowTotal) * 100)
                      : 0;
                  return (
                    <div
                      key={plane.key}
                      className="flex flex-col items-center gap-2"
                      title={
                        auditUnavailable
                          ? undefined
                          : `${plane.label}覆盖：${plane.count}/${metrics.windowTotal} (${pct}%)`
                      }
                    >
                      <div className="flex h-4 items-center justify-center">
                        {plane.highlighted ? (
                          <span className="text-xs font-semibold text-ds-ink">
                            {plane.label}
                          </span>
                        ) : (
                          <span className="text-xs font-medium text-ds-ink-secondary">
                            {plane.label}
                          </span>
                        )}
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-ds-surface-muted">
                        <div
                          className={cn(
                            "h-full rounded-full transition-[width] duration-500 ease-[var(--ease-out)]",
                            plane.fillClass,
                          )}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-ds-ink-faint tabular-nums">
                <span>已签发 {auditUnavailable ? "—" : metrics.approvalStats.tokenIssued}</span>
                <span>已拒绝 {auditUnavailable ? "—" : metrics.approvalStats.rejected}</span>
                <span>已过期 {auditUnavailable ? "—" : metrics.approvalStats.expired}</span>
                {!auditUnavailable && metrics.approvalStats.approved > 0 && (
                  <span>已批准待签发 {metrics.approvalStats.approved}</span>
                )}
                {!auditUnavailable && metrics.approvalStats.revoked > 0 && (
                  <span>已撤销 {metrics.approvalStats.revoked}</span>
                )}
              </div>
            </div>
          </div>

          <div className="mt-auto flex items-center justify-between gap-2 pt-2.5 text-[11px] leading-[1.45]">
            <span className="truncate text-ds-ink-faint">
              60s&nbsp;一次性 ExecutionToken · 消费优先于执行
            </span>
            <Link
              to="/approvals"
              className="shrink-0 font-medium text-ds-ink-secondary transition-colors hover:text-brand-soft-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
            >
              审批中心
            </Link>
          </div>
        </section>

        {/* CARD 3: 资产验签与平均耗时 */}
        <section
          data-testid="overview-card-assets"
          aria-label="资产验签与平均耗时"
          className="overview-card flex min-h-0 flex-col px-5 py-3.5 motion-card-in xl:col-span-3"
          style={{ "--motion-delay": "80ms" } as React.CSSProperties}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="group flex items-center gap-1.5 text-[13px] font-medium tracking-[-0.005em] text-ds-ink-secondary text-balance">
              <Clock className="size-3.5 shrink-0 text-ds-ink-faint transition-transform duration-300 ease-[var(--ease-out)] group-hover:-rotate-6 group-hover:scale-110" aria-hidden="true" />
              <span>资产验签与平均耗时</span>
            </h2>
            
          </div>

          <div className="my-2 flex flex-col justify-between gap-2 xl:h-[116px]">
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <div className="text-[30px] font-semibold leading-none tracking-[-0.03em] text-ds-ink tabular-nums">
                {auditUnavailable || !avgDuration ? (
                  "—"
                ) : (
                  <NumberFlow
                    value={avgDuration.value}
                    suffix={avgDuration.suffix}
                    format={{
                      useGrouping: false,
                      minimumFractionDigits: avgDuration.digits,
                      maximumFractionDigits: avgDuration.digits,
                    }}
                  />
                )}
              </div>
              <p className="text-[11px] leading-[1.45] text-ds-ink-faint">平均耗时 · 审计起止实算</p>
            </div>

            {/* 4-Segment Sleek Health & Verification Bar */}
            <div className="grid grid-cols-12 gap-1" aria-hidden="true">
              <div className="col-span-5 h-2 overflow-hidden rounded-full bg-ds-surface-muted">
                <div
                  className="h-full rounded-full bg-brand-cta-bg transition-[width] duration-500 ease-[var(--ease-out)]"
                  style={{ width: `${Math.round(verifiedRatio * 100)}%` }}
                />
              </div>
              <div className="col-span-4 h-2 overflow-hidden rounded-full bg-ds-surface-muted">
                <div
                  className="h-full rounded-full bg-brand transition-[width] duration-500 ease-[var(--ease-out)]"
                  style={{ width: `${Math.round(healthyRatio * 100)}%` }}
                />
              </div>
              <div className="col-span-2 h-2 overflow-hidden rounded-full bg-ds-surface-muted">
                <div
                  className="h-full rounded-full bg-brand/60 transition-[width] duration-500 ease-[var(--ease-out)]"
                  style={{
                    width:
                      !skillsUnavailable && metrics.skillsByRole.total > 0 ? "100%" : "0%",
                  }}
                />
              </div>
              <div className="col-span-1 h-2 overflow-hidden rounded-full bg-ds-surface-muted">
                <div
                  className="h-full rounded-full bg-brand/35 transition-[width] duration-500 ease-[var(--ease-out)]"
                  style={{
                    width:
                      !auditUnavailable && metrics.duration.sampleCount > 0 ? "100%" : "0%",
                  }}
                />
              </div>
            </div>

            {/* Compact Dot Key-Value Rows */}
            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-ds-ink-secondary">
                  <span className="size-1.5 rounded-full bg-brand-cta-bg" aria-hidden="true" />
                  已验签插件
                </span>
                <span className="font-semibold text-ds-ink tabular-nums">
                  {pluginsUnavailable
                    ? "—"
                    : `${metrics.verifiedPluginCount} / ${metrics.totalPluginCount}`}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-ds-ink-secondary">
                  <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
                  已索引技能
                </span>
                <span className="font-semibold text-ds-ink tabular-nums">
                  {skillsUnavailable ? "—" : `${metrics.skillsByRole.total}\u00A0项`}
                </span>
              </div>
            </div>
          </div>

          <div className="mt-auto flex items-center justify-between gap-2 pt-2.5 text-[11px] leading-[1.45]">
            <span className="truncate text-ds-ink-faint tabular-nums">
              耗时范围&nbsp;
              {auditUnavailable
                ? "—"
                : metrics.duration.sampleCount > 0
                  ? `${formatDurationMs(metrics.duration.minMs)} – ${formatDurationMs(metrics.duration.maxMs)}`
                  : "暂无样本"}
            </span>
            <Link
              to="/plugins"
              className="shrink-0 font-medium text-ds-ink-secondary transition-colors hover:text-brand-soft-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
            >
              插件中心
            </Link>
          </div>
        </section>

        {/* CARD 4: 执行无错率趋势 (2/3 width Hero Chart) */}
        <section
          data-testid="overview-card-error-free"
          aria-label="执行无错率趋势"
          className="overview-card flex min-h-0 flex-col px-5 py-3.5 motion-card-in md:col-span-2 xl:col-span-8"
          style={{ "--motion-delay": "120ms" } as React.CSSProperties}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <span className="group mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-ds-hairline bg-ds-surface-subtle text-ds-ink-secondary">
                <Activity className="size-3.5 transition-transform duration-300 ease-[var(--ease-out)] group-hover:scale-110" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 className="text-[14px] font-semibold leading-snug tracking-[-0.01em] text-ds-ink text-balance">
                  执行无错率趋势（不含安全拦截）
                </h2>
                <p className="mt-1 text-[11px] leading-[1.5] text-ds-ink-faint text-pretty">
                  仅计算{" "}
                  <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
                    COMPLETED / (COMPLETED + FAILED)
                  </code>{" "}
                  · 策略/急停拒绝（DENIED）不计入故障
                </p>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              <span
                data-testid="overview-error-free-rate"
                className={cn(
                  "inline-flex items-center rounded-lg border px-2.5 py-1 text-[14px] font-semibold tabular-nums transition-colors duration-300 ease-[var(--ease-out)]",
                  auditUnavailable || metrics.errorFree.rate === null
                    ? "border-ds-hairline bg-ds-surface-subtle text-ds-ink-faint"
                    : errorFreeBelowBaseline
                      ? "border-danger-border bg-danger-soft text-danger-text"
                      : "border-transparent bg-brand-soft text-brand-soft-text",
                )}
              >
                {auditUnavailable || metrics.errorFree.rate === null ? (
                  "当前 —"
                ) : (
                  <>
                    无错率&nbsp;
                    <NumberFlow
                      value={metrics.errorFree.rate}
                      suffix="%"
                      format={{ useGrouping: false, minimumFractionDigits: 1, maximumFractionDigits: 1 }}
                    />
                  </>
                )}
              </span>
              <span className="hidden items-center rounded-md border border-ds-hairline bg-ds-surface px-2 py-1 text-[11px] font-medium text-ds-ink-secondary tabular-nums 2xl:inline-flex">
                健康基线&nbsp;{ERROR_FREE_BASELINE_PCT}%
              </span>
              <span className="hidden items-center rounded-md border border-ds-hairline bg-ds-surface px-2 py-1 text-[11px] font-medium text-ds-ink-faint tabular-nums 2xl:inline-flex">
                近&nbsp;{AUDIT_WINDOW_SIZE}&nbsp;条分桶
              </span>
            </div>
          </div>

          <div className="relative mt-2 min-h-[190px] flex-1 xl:min-h-0">
            {auditUnavailable ? (
              loading ? (
                <CardSkeleton className="h-full min-h-[190px] xl:min-h-0" label="正在实算无错率趋势" />
              ) : (
                <div className="flex h-full min-h-[170px] items-center justify-center rounded-xl border border-dashed xl:min-h-0 border-ds-hairline bg-ds-surface-subtle px-4 py-6 text-center text-xs text-ds-ink-faint">
                  审计与审批数据暂不可用，暂不计算执行无错率。
                </div>
              )
            ) : metrics.errorFree.trend.length === 0 ? (
              <div className="flex h-full min-h-[170px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed xl:min-h-0 border-ds-hairline bg-ds-surface-subtle px-4 py-6 text-center">
                <p className="text-xs font-medium text-ds-ink-secondary text-balance">
                  暂无已完成或故障执行样本
                </p>
                <p className="max-w-[40ic] text-[11px] leading-[1.6] text-ds-ink-faint text-pretty">
                  策略拒绝（DENIED）与待人工审批（PENDING）属于正常安全保护，不计入执行无错率分母。
                </p>
                {isConfirmedEmpty && canTrigger && (
                  <Button variant="secondary" size="sm" onClick={openToolDrawer} className="mt-1">
                    <Terminal className="size-3.5" aria-hidden="true" />
                    <span>触发首次工具测试</span>
                  </Button>
                )}
              </div>
            ) : (
              <Link
                to="/audit-traces?status=FAILED"
                aria-label="点击趋势图跳转至执行故障审计轨迹（/audit-traces?status=FAILED）"
                className="relative block h-full rounded-md transition-[background-color,opacity] duration-300 ease-[var(--ease-out)] hover:bg-ds-surface-subtle/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface"
              >
                <ErrorFreeTrendChart trend={metrics.errorFree.trend} />
              </Link>
            )}
          </div>
        </section>

        {/* CARD 5: 安全拦截 vs 执行故障 */}
        <section
          data-testid="overview-card-intercept-fault"
          aria-label="安全拦截与执行故障对比"
          className="overview-card flex min-h-0 flex-col px-5 py-3.5 motion-card-in md:col-span-2 xl:col-span-4"
          style={{ "--motion-delay": "160ms" } as React.CSSProperties}
        >
          <div className="flex items-start gap-2.5">
            <span className="group mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-ds-hairline bg-ds-surface-subtle text-ds-ink-secondary">
              <ShieldAlert className="size-3.5 transition-transform duration-300 ease-[var(--ease-out)] group-hover:scale-110" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="text-[14px] font-semibold leading-snug tracking-[-0.01em] text-ds-ink text-balance">
                安全拦截 vs 执行故障
              </h2>
              <p className="mt-1 hidden text-[11px] leading-[1.5] text-ds-ink-faint text-pretty 2xl:block">
                严格区分正常安全保护与真实执行故障
              </p>
            </div>
          </div>

          <div className="my-2 flex min-h-0 flex-1 flex-col justify-center">
            <InterceptVsFaultBars
              pendingCount={metrics.counts.pending}
              deniedCount={metrics.counts.denied}
              failedCount={metrics.counts.failed}
              unavailable={auditUnavailable}
              loading={loading}
            />
          </div>

          <div className="mt-auto flex items-center justify-between gap-2 pt-2.5 text-[11px] leading-[1.45]">
            <span className="truncate text-ds-ink-faint">
              DENIED 属于安全防线生效，不计入故障率
            </span>
            <Link
              to="/audit-traces?status=FAILED"
              className="shrink-0 font-medium text-ds-ink-secondary transition-colors hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/35"
            >
              审计日志
            </Link>
          </div>
        </section>

        {/* SECTION DIVIDER BAND: 运行态监控 */}
        <div className="col-span-full flex flex-wrap items-center justify-between gap-3 px-1 pt-1">
          <div className="flex min-w-0 items-baseline gap-3">
            <h2 className="shrink-0 text-[14px] font-semibold leading-snug tracking-[-0.01em] text-ds-ink">
              运行态监控
            </h2>
            <p className="hidden truncate text-[11px] leading-[1.5] text-ds-ink-faint lg:block">
              已审核插件 SHA-256 验签状态、近期调用时间分布与最新&nbsp;{STATUS_MATRIX_SIZE}&nbsp;条执行状态
            </p>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={handleManualRefresh}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-ds-hairline bg-ds-surface px-3 py-1 text-[11px] font-medium text-ds-ink-secondary transition-[color,border-color,transform] duration-150 ease-[var(--ease-out)] hover:border-ds-hairline-strong hover:text-ds-ink active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] disabled:cursor-wait"
            title="每 15 秒自动刷新，点击立即刷新"
          >
            <span
              className={cn(
                "size-1.5 rounded-full bg-brand",
                loading && "motion-safe:animate-pulse",
              )}
              aria-hidden="true"
            />
            <span className="tabular-nums">
              每&nbsp;15s&nbsp;自动刷新{lastUpdatedAt ? ` · ${formatClockTime(lastUpdatedAt)}` : ""}
            </span>
          </button>
        </div>

        {/* CARD 6: 已审核插件与技能状态 */}
        <section
          data-testid="overview-card-plugins-skills"
          aria-label="已审核插件与技能状态"
          className="overview-card flex min-h-0 flex-col px-5 py-3.5 motion-card-in xl:col-span-4"
          style={{ "--motion-delay": "200ms" } as React.CSSProperties}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="group flex items-center gap-1.5 text-[13px] font-medium tracking-[-0.005em] text-ds-ink-secondary text-balance">
              <Hexagon className="size-3.5 shrink-0 text-ds-ink-faint transition-transform duration-300 ease-[var(--ease-out)] group-hover:-rotate-6 group-hover:scale-110" aria-hidden="true" />
              <span>已审核插件与技能状态</span>
            </h2>
            <span className="text-[11px] text-ds-ink-faint tabular-nums">
              {pluginsUnavailable ? "—" : metrics.totalPluginCount}&nbsp;插件 ·{" "}
              {skillsUnavailable ? "—" : metrics.skillsByRole.total}&nbsp;技能
            </span>
          </div>

          <div className="my-3 flex min-h-0 flex-1 flex-col gap-3">
            {/* Plugin list scrolls inside the card: any plugin count keeps
                the row height fixed instead of stretching sibling cards. */}
            <div
              className="overview-scroll max-h-[300px] min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] xl:max-h-none"
              tabIndex={0}
              aria-label="已审核插件列表，可滚动查看全部"
            >
              {pluginsUnavailable ? (
                loading ? (
                  <CardSkeleton className="h-[72px]" label="正在加载白名单插件清单" />
                ) : (
                  <div className="rounded-xl border border-dashed border-ds-hairline bg-ds-surface-subtle px-3 py-4 text-center text-xs text-ds-ink-faint">
                    插件清单暂不可用，请重试刷新。
                  </div>
                )
              ) : metrics.plugins.length === 0 ? (
                <div className="rounded-xl border border-ds-hairline bg-ds-surface-subtle px-3 py-4 text-center text-xs text-ds-ink-faint">
                  暂无已加载的白名单插件。
                </div>
              ) : (
                metrics.plugins.map((plugin) => (
                  <div key={plugin.id} className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={cn(
                            "size-2 shrink-0 rounded-full",
                            plugin.verified ? "bg-brand" : "bg-danger",
                          )}
                          aria-hidden="true"
                        />
                        <code className="truncate font-mono text-[12.5px] font-semibold tracking-[-0.01em] text-ds-ink">
                          {plugin.id}
                        </code>
                        <span className="font-mono text-[10.5px] text-ds-ink-faint">
                          v{plugin.version}
                        </span>
                      </div>
                      <span className="flex shrink-0 items-center gap-2">
                        {!auditUnavailable && plugin.errorFreeRate !== null && (
                          <span className="hidden text-[11px] text-ds-ink-faint tabular-nums 2xl:inline">
                            无错率&nbsp;{plugin.errorFreeRate.toFixed(1)}%
                          </span>
                        )}
                        {plugin.verified ? (
                          <span
                            title={`SHA-256: ${plugin.sha256} · 工具: ${plugin.toolNames.join(" / ")}`}
                            className="inline-flex items-center rounded-md bg-brand-soft px-1.5 py-0.5 text-[10.5px] font-semibold text-brand-soft-text tabular-nums"
                          >
                            已验签 · {plugin.toolCount}&nbsp;工具
                          </span>
                        ) : (
                          <span
                            title={`SHA-256: ${plugin.sha256}`}
                            className="inline-flex items-center rounded-md border border-danger-border bg-danger-soft px-1.5 py-0.5 text-[10.5px] font-semibold text-danger-text"
                          >
                            未验签
                          </span>
                        )}
                      </span>
                    </div>

                    {auditUnavailable ? (
                      loading ? (
                        <CardSkeleton className="h-[14px]" label="正在加载插件健康刻度" />
                      ) : (
                        <div className="rounded border border-dashed border-ds-hairline bg-ds-surface-subtle px-2.5 py-2 text-[11px] text-ds-ink-faint">
                          审计数据暂不可用
                        </div>
                      )
                    ) : (
                      <PluginHealthTickBar
                        pluginId={plugin.id}
                        traceCount={plugin.traceCount}
                        ticks={plugin.recentTicks}
                      />
                    )}
                  </div>
                ))
              )}
            </div>

            {/* Skills summary: single strip, fixed height at any count */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl bg-ds-surface-subtle px-3.5 py-2.5 text-[11px]">
              <span className="font-medium text-ds-ink-secondary">
                技能库&nbsp;·&nbsp;共&nbsp;
                <span className="font-semibold text-ds-ink tabular-nums">
                  {skillsUnavailable ? "—" : metrics.skillsByRole.total}
                </span>
                &nbsp;项
              </span>
              <span className="text-ds-ink-faint tabular-nums">
                executor&nbsp;
                <span className="font-semibold text-ds-ink">{skillsUnavailable ? "—" : metrics.skillsByRole.executor}</span>
                &nbsp;·&nbsp;approver&nbsp;
                <span className="font-semibold text-ds-ink">{skillsUnavailable ? "—" : metrics.skillsByRole.approver}</span>
                &nbsp;·&nbsp;verifier&nbsp;
                <span className="font-semibold text-ds-ink">{skillsUnavailable ? "—" : metrics.skillsByRole.verifier}</span>
              </span>
            </div>
          </div>

          <div className="mt-auto flex items-center justify-between gap-2 pt-2.5 text-[11px] leading-[1.45]">
            <span className="truncate text-ds-ink-faint">
              仅扫描受控 skills/ 与已审核插件目录
            </span>
            <Link
              to="/skills"
              className="shrink-0 font-medium text-ds-ink-secondary transition-colors hover:text-brand-soft-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
            >
              技能库
            </Link>
          </div>
        </section>

        {/* CARD 7: 近期调用时间分布 */}
        <section
          data-testid="overview-card-timeline"
          aria-label="近期调用时间分布"
          className="overview-card flex min-h-0 flex-col px-5 py-3.5 motion-card-in xl:col-span-4"
          style={{ "--motion-delay": "240ms" } as React.CSSProperties}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="group flex items-center gap-1.5 text-[13px] font-medium tracking-[-0.005em] text-ds-ink-secondary text-balance">
              <Activity className="size-3.5 shrink-0 text-ds-ink-faint transition-transform duration-300 ease-[var(--ease-out)] group-hover:-rotate-6 group-hover:scale-110" aria-hidden="true" />
              <span>近期调用时间分布</span>
            </h2>
<span className="text-[11px] text-ds-ink-faint">按开始时间分桶</span>
          </div>

          <div className="my-2.5 flex min-h-0 flex-1 flex-col gap-3">
            <div className="flex items-baseline gap-1.5">
              <span className="text-[28px] font-semibold leading-none tracking-[-0.03em] text-ds-ink tabular-nums">
                {auditUnavailable ? "—" : <NumberFlow value={metrics.windowTotal} format={{ useGrouping: false }} />}
              </span>
              <span className="text-xs text-ds-ink-faint">
                条链路（近&nbsp;{AUDIT_WINDOW_SIZE}&nbsp;条窗口）
              </span>
            </div>

            {auditUnavailable ? (
              loading ? (
                <CardSkeleton className="min-h-[130px] flex-1" label="正在计算时间分桶" />
              ) : (
                <div className="flex min-h-[130px] flex-1 items-center justify-center rounded-xl border border-dashed border-ds-hairline bg-ds-surface-subtle px-4 text-center text-xs text-ds-ink-faint">
                  审计数据暂不可用，无法计算时间分桶。
                </div>
              )
            ) : metrics.timeline.buckets.length === 0 ? (
              <div className="flex min-h-[130px] flex-1 items-center justify-center rounded-xl border border-dashed border-ds-hairline bg-ds-surface-subtle px-4 text-center text-xs text-ds-ink-faint">
                暂无可分桶的调用时间记录。
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col gap-3">
                <div className="relative min-h-[130px] flex-1 xl:min-h-0">
                  <InvocationWaveformChart timeline={metrics.timeline} />
                </div>
                <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="whitespace-nowrap text-ds-ink-secondary">峰值分桶</span>
                    <span className="font-semibold text-ds-ink tabular-nums">
                      {metrics.timeline.peakCount}&nbsp;条
                      {metrics.timeline.peakLabel ? ` · ${metrics.timeline.peakLabel}` : ""}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="whitespace-nowrap text-ds-ink-secondary">平均每桶</span>
                    <span className="font-semibold text-ds-ink tabular-nums">
                      {(metrics.windowTotal / metrics.timeline.buckets.length).toFixed(1)}
                      &nbsp;条
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="mt-auto flex items-center justify-between gap-2 pt-2.5 text-[11px] leading-[1.45] text-ds-ink-faint tabular-nums">
            <span>总链路&nbsp;{auditUnavailable ? "—" : metrics.windowTotal}&nbsp;条</span>
            <span>安全拦截&nbsp;{auditUnavailable ? "—" : metrics.counts.securityIntercept}&nbsp;条</span>
            <span>执行故障&nbsp;{auditUnavailable ? "—" : metrics.counts.failed}&nbsp;条</span>
          </div>
        </section>

        {/* CARD 8: 近 48 次执行状态 */}
        <section
          data-testid="overview-card-matrix"
          aria-label={`近 ${STATUS_MATRIX_SIZE} 次执行状态矩阵`}
          className="overview-card flex min-h-0 flex-col px-5 py-3.5 motion-card-in md:col-span-2 xl:col-span-4"
          style={{ "--motion-delay": "280ms" } as React.CSSProperties}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="group flex items-center gap-1.5 text-[13px] font-medium tracking-[-0.005em] text-ds-ink-secondary text-balance">
              <CheckCircle2 className="size-3.5 shrink-0 text-ds-ink-faint transition-transform duration-300 ease-[var(--ease-out)] group-hover:-rotate-6 group-hover:scale-110" aria-hidden="true" />
              <span>近&nbsp;{STATUS_MATRIX_SIZE}&nbsp;次执行状态</span>
            </h2>
            <span className="text-[11px] text-ds-ink-faint tabular-nums">
              最新最多&nbsp;{STATUS_MATRIX_SIZE}&nbsp;条
            </span>
          </div>

          <div className="my-2.5 flex min-h-0 flex-1 flex-col justify-between gap-3">
            <div className="space-y-3">
              <div className="flex items-baseline gap-1.5">
                <span className="text-[28px] font-semibold leading-none tracking-[-0.03em] text-ds-ink tabular-nums">
                  {auditUnavailable ? (
                    "—"
                  ) : (
                    <NumberFlow
                      value={Math.min(metrics.windowTotal, STATUS_MATRIX_SIZE)}
                      format={{ useGrouping: false }}
                    />
                  )}
                </span>
                <span className="text-xs text-ds-ink-faint">
                  /&nbsp;{STATUS_MATRIX_SIZE}&nbsp;槽位
                </span>
              </div>

              <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-ds-ink-secondary">
                    <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
                    已完成
                  </span>
                  <span className="font-semibold text-ds-ink tabular-nums">
                    {auditUnavailable ? "—" : metrics.counts.completed}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-ds-ink-secondary">
                    <span className="size-1.5 rounded-full bg-brand/50" aria-hidden="true" />
                    进行中
                  </span>
                  <span className="font-semibold text-ds-ink tabular-nums">
                    {auditUnavailable ? "—" : metrics.counts.started}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-ds-ink-secondary">
                    <span
                      className="size-1.5 rounded-full bg-chart-secondary"
                      aria-hidden="true"
                    />
                    安全拦截
                  </span>
                  <span className="font-semibold text-ds-ink tabular-nums">
                    {auditUnavailable ? "—" : metrics.counts.securityIntercept}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-ds-ink-secondary">
                    <span className="size-1.5 rounded-full bg-danger" aria-hidden="true" />
                    执行故障
                  </span>
                  <span className="font-semibold text-ds-ink tabular-nums">
                    {auditUnavailable ? "—" : metrics.counts.failed}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-col justify-center space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px] text-ds-ink-faint">
                <span>每格支持键盘聚焦查看详情（浅灰为空槽）</span>
                <span className="shrink-0 font-medium text-ds-ink-secondary">最新 →</span>
              </div>

              {auditUnavailable ? (
                loading ? (
                  <CardSkeleton className="h-[60px]" label="正在加载执行状态矩阵" />
                ) : (
                  <div className="flex h-[60px] items-center justify-center rounded-xl border border-dashed border-ds-hairline bg-ds-surface-subtle px-4 text-center text-xs text-ds-ink-faint">
                    审计数据暂不可用
                  </div>
                )
              ) : (
                <ExecutionStatusMatrix
                  slots={metrics.statusMatrix}
                  onSelectTrace={handleSelectTrace}
                />
              )}
              {!auditUnavailable && metrics.windowTotal > 0 && (
                <div className="space-y-1 pt-1">
                  <div className="flex items-center justify-between text-[11px] text-ds-ink-faint">
                    <span>窗口已完成占比</span>
                    <span className="font-semibold text-ds-ink tabular-nums">
                      {pctValue(metrics.counts.completed, metrics.windowTotal)}%
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-ds-surface-muted" aria-hidden="true">
                    <div
                      className="h-full rounded-full bg-brand transition-[width] duration-500 ease-[var(--ease-out)]"
                      style={{
                        width: `${pctValue(metrics.counts.completed, metrics.windowTotal)}%`,
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
