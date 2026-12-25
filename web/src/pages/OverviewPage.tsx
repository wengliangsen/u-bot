import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  ArrowUpRight,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import {
  ApiError,
  type ApprovalInfo,
  type AuditTraceSummary,
  type AuthSession,
  type PluginInfo,
  type SkillIndexItem,
  fetchApprovals,
  fetchAuditTraces,
  fetchPlugins,
  fetchSkills,
  formatApiError,
} from "@/api/client";
import { useConsole } from "@/components/ConsoleContext";
import {
  AuditDistributionGauge,
  ErrorFreeTrendChart,
  ExecutionStatusMatrix,
  InterceptVsFaultBars,
  InvocationWaveformChart,
  getCategoryLabel,
  getCategorySlotClass,
} from "@/components/overview/OverviewCharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { buildOverviewMetrics, formatDurationMs } from "@/lib/overviewMetrics";
import { canTriggerTools } from "@/lib/toolTrigger";
import { useVisibilityPolling } from "@/lib/useVisibilityPolling";
import { cn } from "@/lib/utils";

const OVERVIEW_POLL_INTERVAL_MS = 15_000;
const AUDIT_WINDOW_SIZE = 100;

interface OverviewPageProps {
  session: AuthSession;
  onAuthExpired: () => void;
}

interface OverviewSnapshot {
  token: string;
  hasLoaded: boolean;
  traces: AuditTraceSummary[];
  auditTotal: number;
  approvals: ApprovalInfo[];
  plugins: PluginInfo[];
  skills: SkillIndexItem[];
  lastUpdatedAt: Date | null;
}

function createEmptySnapshot(token: string): OverviewSnapshot {
  return {
    token,
    hasLoaded: false,
    traces: [],
    auditTotal: 0,
    approvals: [],
    plugins: [],
    skills: [],
    lastUpdatedAt: null,
  };
}

function formatPct(part: number, total: number): string {
  if (total <= 0) {
    return "0%";
  }
  return `${Math.round((part / total) * 100)}%`;
}

export function OverviewPage({ session, onAuthExpired }: OverviewPageProps) {
  const { dataVersion, openToolDrawer, refreshSidebarCounts } = useConsole();
  const navigate = useNavigate();

  const [snapshot, setSnapshot] = useState<OverviewSnapshot>(() =>
    createEmptySnapshot(session.accessToken),
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const activeTokenRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const onAuthExpiredRef = useRef(onAuthExpired);
  const lastDataVersionRef = useRef(dataVersion);

  useEffect(() => {
    onAuthExpiredRef.current = onAuthExpired;
  }, [onAuthExpired]);

  const effectiveSnapshot =
    snapshot.token === session.accessToken
      ? snapshot
      : createEmptySnapshot(session.accessToken);
  const effectiveLoading = snapshot.token !== session.accessToken ? true : loading;
  const effectiveError = snapshot.token !== session.accessToken ? null : loadError;

  const loadOverview = useCallback(async () => {
    if (activeTokenRef.current !== session.accessToken) {
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setLoading(true);
    const [tracesRes, approvalsRes, pluginsRes, skillsRes] = await Promise.allSettled([
      fetchAuditTraces(session.accessToken, { page: 1, pageSize: AUDIT_WINDOW_SIZE }, controller.signal),
      fetchApprovals(session.accessToken, undefined, controller.signal),
      fetchPlugins(session.accessToken, controller.signal),
      fetchSkills(session.accessToken, undefined, controller.signal),
    ]);

    if (
      activeTokenRef.current !== session.accessToken ||
      controller.signal.aborted ||
      seq !== requestSeqRef.current
    ) {
      return;
    }

    const results = [tracesRes, approvalsRes, pluginsRes, skillsRes];
    const authExpired = results.some(
      (res) => res.status === "rejected" && res.reason instanceof ApiError && res.reason.status === 401,
    );
    if (authExpired) {
      onAuthExpiredRef.current();
      return;
    }

    const failedMessages: string[] = [];
    const labeled: Array<[string, PromiseSettledResult<unknown>]> = [
      ["审计轨迹", tracesRes],
      ["审批单", approvalsRes],
      ["插件清单", pluginsRes],
      ["技能索引", skillsRes],
    ];
    for (const [label, res] of labeled) {
      if (res.status === "rejected") {
        const msg = formatApiError(res.reason, onAuthExpiredRef.current, `${label}加载失败`);
        if (msg) {
          failedMessages.push(`${label}：${msg}`);
        }
      }
    }

    const anyFulfilled = results.some((res) => res.status === "fulfilled");
    const coreAuditReady = tracesRes.status === "fulfilled" && approvalsRes.status === "fulfilled";

    if (anyFulfilled) {
      setSnapshot((prev) => {
        const base =
          prev.token === session.accessToken ? prev : createEmptySnapshot(session.accessToken);
        return {
          token: session.accessToken,
          hasLoaded: base.hasLoaded || coreAuditReady,
          traces: tracesRes.status === "fulfilled" ? tracesRes.value.traces : base.traces,
          auditTotal: tracesRes.status === "fulfilled" ? tracesRes.value.total : base.auditTotal,
          approvals: approvalsRes.status === "fulfilled" ? approvalsRes.value : base.approvals,
          plugins: pluginsRes.status === "fulfilled" ? pluginsRes.value : base.plugins,
          skills: skillsRes.status === "fulfilled" ? skillsRes.value : base.skills,
          lastUpdatedAt: new Date(),
        };
      });
    }

    setLoadError(failedMessages.length > 0 ? failedMessages.join("；") : null);
    setLoading(false);
  }, [session.accessToken]);

  useEffect(() => {
    activeTokenRef.current = session.accessToken;
    setSnapshot(createEmptySnapshot(session.accessToken));
    setLoading(true);
    setLoadError(null);
    lastDataVersionRef.current = dataVersion;
    void loadOverview();

    return () => {
      activeTokenRef.current = null;
      requestSeqRef.current += 1;
      abortRef.current?.abort();
    };
  }, [loadOverview, session.accessToken]);

  useEffect(() => {
    if (dataVersion !== lastDataVersionRef.current) {
      lastDataVersionRef.current = dataVersion;
      void loadOverview();
    }
  }, [dataVersion, loadOverview]);

  const pollOverview = useCallback(() => {
    void loadOverview();
  }, [loadOverview]);

  useVisibilityPolling(pollOverview, OVERVIEW_POLL_INTERVAL_MS, session.accessToken);

  const metrics = useMemo(
    () =>
      buildOverviewMetrics({
        traces: effectiveSnapshot.traces,
        auditTotal: effectiveSnapshot.auditTotal,
        approvals: effectiveSnapshot.approvals,
        plugins: effectiveSnapshot.plugins,
        skills: effectiveSnapshot.skills,
      }),
    [effectiveSnapshot],
  );

  const canTrigger = canTriggerTools(session.role);
  const isInitialLoading = effectiveLoading && !effectiveSnapshot.hasLoaded;
  const isConfirmedEmpty =
    effectiveSnapshot.hasLoaded && !effectiveError && metrics.windowTotal === 0;

  const handleManualRefresh = () => {
    refreshSidebarCounts();
    void loadOverview();
  };

  const handleSelectTrace = useCallback(
    (traceId: string) => {
      navigate(`/audit-traces?trace_id=${encodeURIComponent(traceId)}`);
    },
    [navigate],
  );

  const errorFreeBelowBaseline =
    metrics.errorFree.rate !== null && metrics.errorFree.rate < 90;

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-ds-ink">运行总览</h1>
          <p className="mt-1 text-xs leading-relaxed text-ds-ink-faint">
            基于近 100 条 <code className="font-mono text-ds-ink-secondary">AuditTraceSummary</code>{" "}
            与实时 <code className="font-mono text-ds-ink-secondary">Approval</code> /{" "}
            <code className="font-mono text-ds-ink-secondary">PluginHost</code> /{" "}
            <code className="font-mono text-ds-ink-secondary">SkillRegistry</code> 实算聚合，零假数据。
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {effectiveSnapshot.lastUpdatedAt && (
            <span className="hidden text-[11px] text-ds-ink-faint tabular-nums sm:inline">
              更新于 {effectiveSnapshot.lastUpdatedAt.toLocaleTimeString()}
            </span>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={effectiveLoading}
            onClick={handleManualRefresh}
          >
            <RefreshCw
              className={cn("size-3.5", effectiveLoading && "motion-safe:animate-spin")}
              aria-hidden="true"
            />
            <span>刷新</span>
          </Button>
        </div>
      </div>

      {/* Sync / Load error alert */}
      {effectiveError && (
        <div
          role="alert"
          data-testid="overview-error-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-text"
        >
          <div className="flex min-w-0 items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
            <span className="min-w-0 break-words">{effectiveError}</span>
          </div>
          <Button variant="secondary" size="sm" onClick={handleManualRefresh}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            重试
          </Button>
        </div>
      )}

      {/* Zero-record empty state onboarding strip */}
      {isConfirmedEmpty && (
        <div
          data-testid="overview-empty-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ds-hairline bg-ds-surface-subtle px-4 py-3.5"
        >
          <div className="min-w-0 space-y-0.5">
            <div className="text-xs font-semibold text-ds-ink">
              审计库当前为空（0 条执行轨迹）
            </div>
            <p className="text-xs leading-relaxed text-ds-ink-faint">
              总览页绝不伪造演示曲线。触发一次工具测试后，所有指标、三层覆盖与 48 格矩阵将自动实时刷新。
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

      {/* Unified 3-row 1px hairline grid:
          - >1120px: 3 columns, Card 4 spans 2 cols -> continuous right 1px vertical hairline across all 3 rows
          - 769-1120px: 2 columns (4 full rows of 2 cards, zero orphan gaps)
          - <=768px: 1 column vertical flow */}
      <div
        data-testid="overview-grid"
        className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-ds-hairline bg-ds-hairline min-[769px]:grid-cols-2 min-[1121px]:grid-cols-3"
      >
        {/* Card 1: 近期审计分布（半圆弧仪表盘） */}
        <section
          data-testid="overview-card-distribution"
          aria-label="近期审计分布"
          className="flex flex-col justify-between bg-ds-surface p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-ds-ink">近期审计分布</h2>
            <Link
              to="/audit-traces"
              className="inline-flex items-center gap-0.5 rounded text-xs font-medium text-brand-soft-text transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
            >
              <span>审计回放</span>
              <ArrowUpRight className="size-3.5" aria-hidden="true" />
            </Link>
          </div>

          <div className="my-3">
            {isInitialLoading ? (
              <div className="flex h-[124px] items-center justify-center text-xs text-ds-ink-faint">
                正在实算审计分布...
              </div>
            ) : (
              <AuditDistributionGauge
                windowTotal={metrics.windowTotal}
                counts={metrics.counts}
              />
            )}
          </div>

          <div className="space-y-1.5 border-t border-ds-hairline pt-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-ds-ink-secondary">
                <span className="size-2 rounded-full bg-brand" aria-hidden="true" />
                已完成
              </span>
              <span className="font-medium text-ds-ink tabular-nums">
                {metrics.counts.completed}{" "}
                <span className="font-normal text-ds-ink-faint">
                  ({formatPct(metrics.counts.completed, metrics.windowTotal)})
                </span>
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-ds-ink-secondary">
                <span className="size-2 rounded-full bg-chart-secondary" aria-hidden="true" />
                安全拦截（PENDING + DENIED）
              </span>
              <span className="font-medium text-ds-ink tabular-nums">
                {metrics.counts.securityIntercept}{" "}
                <span className="font-normal text-ds-ink-faint">
                  ({formatPct(metrics.counts.securityIntercept, metrics.windowTotal)})
                </span>
              </span>
            </div>

            {metrics.counts.started > 0 && (
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-ds-ink-secondary">
                  <span className="size-2 rounded-full bg-ds-hairline-strong" aria-hidden="true" />
                  进行中（STARTED）
                </span>
                <span className="font-medium text-ds-ink tabular-nums">
                  {metrics.counts.started}{" "}
                  <span className="font-normal text-ds-ink-faint">
                    ({formatPct(metrics.counts.started, metrics.windowTotal)})
                  </span>
                </span>
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-ds-ink-secondary">
                <span className="size-2 rounded-full bg-danger" aria-hidden="true" />
                执行故障（FAILED）
              </span>
              <span
                className={cn(
                  "font-medium tabular-nums",
                  metrics.counts.failed > 0 ? "text-danger" : "text-ds-ink",
                )}
              >
                {metrics.counts.failed}{" "}
                <span className="font-normal text-ds-ink-faint">
                  ({formatPct(metrics.counts.failed, metrics.windowTotal)})
                </span>
              </span>
            </div>

            <div className="pt-1 text-[11px] text-ds-ink-faint tabular-nums">
              累计审计轨迹：{metrics.auditTotal} 条
            </div>
          </div>
        </section>

        {/* Card 2: 审批与三权审计覆盖 */}
        <section
          data-testid="overview-card-approvals"
          aria-label="审批与三权审计覆盖"
          className="flex flex-col justify-between bg-ds-surface p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-ds-ink">审批与三权审计覆盖</h2>
            <Link
              to="/approvals"
              className="inline-flex items-center gap-0.5 rounded text-xs font-medium text-brand-soft-text transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
            >
              <span>审批中心</span>
              <ArrowUpRight className="size-3.5" aria-hidden="true" />
            </Link>
          </div>

          <div className="my-3 space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex items-baseline gap-1.5">
                <span className="text-3xl font-semibold leading-none tracking-tight text-ds-ink tabular-nums">
                  {isInitialLoading ? "—" : metrics.approvalStats.pending}
                </span>
                <span className="text-xs text-ds-ink-faint">条待人工审批 (PENDING)</span>
              </div>
              <Badge variant="caution">ApproverAgent Advisory Only</Badge>
            </div>

            <p className="text-[11px] leading-relaxed text-ds-ink-faint">
              <code className="font-mono text-ds-ink-secondary">ApproverAgent</code>{" "}
              仅产出风险预审摘要，不具备放行或签发{" "}
              <code className="font-mono text-ds-ink-secondary">ExecutionToken</code> 权限。
            </p>

            {/* Approval lifecycle stats */}
            <div className="grid grid-cols-3 divide-x divide-ds-hairline rounded-md border border-ds-hairline bg-ds-surface-subtle text-center">
              <div className="px-2 py-2">
                <div className="text-[10px] text-ds-ink-faint">已签发</div>
                <div className="mt-0.5 text-sm font-semibold text-ds-ink tabular-nums">
                  {metrics.approvalStats.tokenIssued + metrics.approvalStats.approved}
                </div>
              </div>
              <div className="px-2 py-2">
                <div className="text-[10px] text-ds-ink-faint">已拒绝</div>
                <div className="mt-0.5 text-sm font-semibold text-ds-ink tabular-nums">
                  {metrics.approvalStats.rejected}
                </div>
              </div>
              <div className="px-2 py-2">
                <div className="text-[10px] text-ds-ink-faint">已过期</div>
                <div className="mt-0.5 text-sm font-semibold text-ds-ink tabular-nums">
                  {metrics.approvalStats.expired}
                </div>
              </div>
            </div>
          </div>

          {/* Three-plane coverage bars */}
          <div className="space-y-2 border-t border-ds-hairline pt-3">
            <div className="flex items-center justify-between text-[11px] text-ds-ink-faint">
              <span>决策 / 控制 / 执行三层覆盖</span>
              <span className="tabular-nums">全三层闭环 {metrics.planeCoverage.allThree} 条</span>
            </div>
            {(
              [
                {
                  key: "decision",
                  label: "decision 决策层",
                  count: metrics.planeCoverage.decision,
                  barClass: "bg-brand",
                },
                {
                  key: "control",
                  label: "control 控制层",
                  count: metrics.planeCoverage.control,
                  barClass: "bg-chart-secondary",
                },
                {
                  key: "execution",
                  label: "execution 执行层",
                  count: metrics.planeCoverage.execution,
                  barClass: "bg-brand/70",
                },
              ] as const
            ).map((plane) => {
              const pct =
                metrics.windowTotal > 0 ? Math.round((plane.count / metrics.windowTotal) * 100) : 0;
              return (
                <div key={plane.key} className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-mono text-ds-ink-secondary">{plane.label}</span>
                    <span className="text-ds-ink-faint tabular-nums">
                      {plane.count}/{metrics.windowTotal} ({pct}%)
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-ds-surface-muted">
                    <div
                      className={cn("h-full rounded-full transition-all", plane.barClass)}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Card 3: 资产验签与平均耗时 */}
        <section
          data-testid="overview-card-assets"
          aria-label="资产验签与平均耗时"
          className="flex flex-col justify-between bg-ds-surface p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-ds-ink">资产验签与平均耗时</h2>
            <Link
              to="/plugins"
              className="inline-flex items-center gap-0.5 rounded text-xs font-medium text-brand-soft-text transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
            >
              <span>核对 SHA-256</span>
              <ArrowUpRight className="size-3.5" aria-hidden="true" />
            </Link>
          </div>

          <div className="my-4 space-y-1.5">
            <div className="text-[11px] font-medium text-ds-ink-faint">
              平均端到端耗时（<code className="font-mono">ended_at - started_at</code>）
            </div>
            <div className="text-3xl font-semibold leading-none tracking-tight text-ds-ink tabular-nums">
              {isInitialLoading ? "—" : formatDurationMs(metrics.duration.avgMs)}
            </div>
            <div className="text-xs text-ds-ink-faint tabular-nums">
              {metrics.duration.sampleCount > 0
                ? `耗时范围 ${formatDurationMs(metrics.duration.minMs)} – ${formatDurationMs(metrics.duration.maxMs)}（${metrics.duration.sampleCount} 条样本）`
                : "暂无可计算的轨迹耗时样本"}
            </div>
          </div>

          <div className="grid grid-cols-2 divide-x divide-ds-hairline rounded-md border border-ds-hairline bg-ds-surface-subtle">
            <div className="p-3">
              <div className="text-[11px] text-ds-ink-faint">已验签插件</div>
              <div className="mt-1 flex items-baseline gap-1">
                <span className="text-xl font-semibold leading-none text-ds-ink tabular-nums">
                  {metrics.verifiedPluginCount}
                </span>
                <span className="text-xs text-ds-ink-faint tabular-nums">
                  / {metrics.totalPluginCount}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-ds-ink-faint tabular-nums">
                注册工具 {metrics.totalToolCount} 个
              </div>
            </div>
            <div className="p-3">
              <div className="text-[11px] text-ds-ink-faint">已索引技能</div>
              <div className="mt-1 text-xl font-semibold leading-none text-ds-ink tabular-nums">
                {metrics.skillsByRole.total}
              </div>
              <div className="mt-1 text-[11px] text-ds-ink-faint">
                SkillRegistry 按需加载
              </div>
            </div>
          </div>
        </section>

        {/* Card 4: 执行无错率趋势（Row 2 Col 1-2 on >1120px） */}
        <section
          data-testid="overview-card-error-free"
          aria-label="执行无错率趋势"
          className="flex flex-col justify-between bg-ds-surface p-5 min-[1121px]:col-span-2"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-ds-ink">执行无错率趋势</h2>
                <Badge variant="outline">DENIED 已排除</Badge>
              </div>
              <p className="mt-0.5 text-[11px] text-ds-ink-faint">
                公式：<code className="font-mono">COMPLETED / (COMPLETED + FAILED)</code> · 90%
                健康基线上方随主题色、下方锁定故障红 #DC2626
              </p>
            </div>
            <Link
              to="/audit-traces?status=FAILED"
              className="inline-flex items-center gap-0.5 rounded text-xs font-medium text-brand-soft-text transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
            >
              <span>排查执行故障</span>
              <ArrowUpRight className="size-3.5" aria-hidden="true" />
            </Link>
          </div>

          <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-2">
              <span
                data-testid="overview-error-free-rate"
                className={cn(
                  "text-2xl font-semibold leading-none tracking-tight tabular-nums",
                  errorFreeBelowBaseline ? "text-danger" : "text-ds-ink",
                )}
              >
                {metrics.errorFree.rate === null ? "—" : `${metrics.errorFree.rate.toFixed(1)}%`}
              </span>
              <span className="text-xs text-ds-ink-faint tabular-nums">
                已完成 {metrics.errorFree.completed} · 执行故障 {metrics.errorFree.failed}
              </span>
            </div>
            <span className="text-[11px] text-ds-ink-faint tabular-nums">
              {metrics.errorFree.trend.length > 0
                ? `${metrics.errorFree.trend.length} 个实算分桶`
                : "等待执行样本"}
            </span>
          </div>

          <div className="mt-3">
            {isInitialLoading ? (
              <div className="flex h-[184px] items-center justify-center text-xs text-ds-ink-faint">
                正在实算无错率趋势...
              </div>
            ) : metrics.errorFree.trend.length === 0 ? (
              <div className="flex min-h-[150px] flex-col items-center justify-center gap-2 rounded-md border border-dashed border-ds-hairline bg-ds-surface-subtle px-4 py-6 text-center">
                <p className="text-xs font-medium text-ds-ink-secondary">
                  暂无已完成或故障执行样本
                </p>
                <p className="max-w-md text-[11px] leading-relaxed text-ds-ink-faint">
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
              <ErrorFreeTrendChart trend={metrics.errorFree.trend} />
            )}
          </div>
        </section>

        {/* Card 5: 安全拦截 vs 执行故障（Row 2 Col 3 on >1120px） */}
        <section
          data-testid="overview-card-intercept-fault"
          aria-label="安全拦截与执行故障对比"
          className="flex flex-col justify-between bg-ds-surface p-5"
        >
          <div>
            <h2 className="text-sm font-semibold text-ds-ink">安全拦截 vs 执行故障</h2>
            <p className="mt-0.5 text-[11px] text-ds-ink-faint">
              隔离正常安全控制拦截与真实运行故障，口径与全页恒等式一致。
            </p>
          </div>

          <div className="my-4">
            <InterceptVsFaultBars
              pendingCount={metrics.counts.pending}
              deniedCount={metrics.counts.denied}
              failedCount={metrics.counts.failed}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ds-hairline pt-3 text-xs">
            <Link
              to="/approvals"
              className="inline-flex items-center gap-0.5 rounded font-medium text-brand-soft-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
            >
              <span>查看待审批</span>
              <ArrowUpRight className="size-3.5" aria-hidden="true" />
            </Link>
            <Link
              to="/audit-traces?status=FAILED"
              className="inline-flex items-center gap-0.5 rounded font-medium text-danger-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/35"
            >
              <span>查看 FAILED 轨迹</span>
              <ArrowUpRight className="size-3.5" aria-hidden="true" />
            </Link>
          </div>
        </section>

        {/* Card 6: 已审核插件与技能状态 */}
        <section
          data-testid="overview-card-plugins-skills"
          aria-label="已审核插件与技能状态"
          className="flex flex-col justify-between bg-ds-surface p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-ds-ink">已审核插件与技能状态</h2>
            <Link
              to="/skills"
              className="inline-flex items-center gap-0.5 rounded text-xs font-medium text-brand-soft-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
            >
              <span>技能库</span>
              <ArrowUpRight className="size-3.5" aria-hidden="true" />
            </Link>
          </div>

          <div className="my-3 space-y-3">
            {metrics.plugins.length === 0 ? (
              <div className="rounded-md border border-ds-hairline bg-ds-surface-subtle px-3 py-4 text-center text-xs text-ds-ink-faint">
                暂无已加载的白名单插件。
              </div>
            ) : (
              metrics.plugins.map((plugin) => (
                <div key={plugin.id} className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <code className="truncate font-mono text-xs font-semibold text-ds-ink">
                        {plugin.id}
                      </code>
                      <span
                        title={`SHA-256: ${plugin.sha256}`}
                        className="font-mono text-[10px] text-ds-ink-faint"
                      >
                        {plugin.sha256.slice(0, 10)}…
                      </span>
                    </div>
                    {plugin.verified ? (
                      <Badge variant="safe">
                        <ShieldCheck className="size-3" aria-hidden="true" />
                        已验签
                      </Badge>
                    ) : (
                      <Badge variant="danger">
                        <ShieldAlert className="size-3" aria-hidden="true" />
                        未验签
                      </Badge>
                    )}
                  </div>

                  {/* Recent 24 health ticks */}
                  <div
                    className="grid grid-cols-[repeat(24,minmax(0,1fr))] gap-[2px]"
                    role="img"
                    aria-label={`插件 ${plugin.id} 近 24 次健康刻度，窗口内共 ${plugin.traceCount} 次调用`}
                  >
                    {plugin.recentTicks.map((tick) =>
                      tick.kind === "empty" ? (
                        <span
                          key={`empty-${tick.slotIndex}`}
                          className="h-3.5 rounded-[2px] bg-ds-surface-muted"
                        />
                      ) : (
                        <span
                          key={tick.traceId}
                          title={`${tick.traceId.slice(0, 8)} · ${getCategoryLabel(tick.category)} · ${tick.toolName ?? tick.action}`}
                          className={cn(
                            "h-3.5 rounded-[2px]",
                            getCategorySlotClass(tick.category),
                          )}
                        />
                      ),
                    )}
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-ds-ink-faint tabular-nums">
                    <span>近 24 次健康刻度</span>
                    <span>
                      窗口 {plugin.traceCount} 次 · {plugin.toolCount} 工具
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Skills grouped by role */}
          <div className="space-y-1.5 border-t border-ds-hairline pt-3">
            <div className="flex items-center justify-between text-[11px] text-ds-ink-faint">
              <span>技能库按 role 分组</span>
              <span className="tabular-nums">共 {metrics.skillsByRole.total} 项</span>
            </div>
            <div className="grid grid-cols-3 divide-x divide-ds-hairline rounded-md border border-ds-hairline bg-ds-surface-subtle text-center">
              {(
                [
                  { role: "executor", count: metrics.skillsByRole.executor },
                  { role: "approver", count: metrics.skillsByRole.approver },
                  { role: "verifier", count: metrics.skillsByRole.verifier },
                ] as const
              ).map((entry) => (
                <div key={entry.role} className="px-2 py-2">
                  <div className="font-mono text-[10px] text-ds-ink-faint">{entry.role}</div>
                  <div className="mt-0.5 text-sm font-semibold text-ds-ink tabular-nums">
                    {entry.count}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Card 7: 近期调用时间分布（波形面积图） */}
        <section
          data-testid="overview-card-timeline"
          aria-label="近期调用时间分布"
          className="flex flex-col justify-between bg-ds-surface p-5"
        >
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-ds-ink">近期调用时间分布</h2>
            <span className="text-xs font-medium text-ds-ink-secondary tabular-nums">
              {metrics.timeline.peakCount > 0 ? `峰值 ${metrics.timeline.peakCount} 次/桶` : "—"}
            </span>
          </div>

          <div className="my-3">
            {isInitialLoading ? (
              <div className="flex h-[148px] items-center justify-center text-xs text-ds-ink-faint">
                正在计算时间分桶...
              </div>
            ) : metrics.timeline.buckets.length === 0 ? (
              <div className="flex min-h-[140px] items-center justify-center rounded-md border border-dashed border-ds-hairline bg-ds-surface-subtle px-4 text-center text-xs text-ds-ink-faint">
                暂无可分桶的调用时间记录。
              </div>
            ) : (
              <InvocationWaveformChart timeline={metrics.timeline} />
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ds-hairline pt-3 text-[11px] text-ds-ink-faint tabular-nums">
            <span>按 started_at 自适应分桶</span>
            <span>
              {metrics.timeline.peakLabel
                ? `峰值时段 ${metrics.timeline.peakLabel}`
                : `${metrics.timeline.buckets.length} 桶`}
            </span>
          </div>
        </section>

        {/* Card 8: 近 48 次执行状态矩阵 */}
        <section
          data-testid="overview-card-matrix"
          aria-label="近 48 次执行状态矩阵"
          className="flex flex-col justify-between bg-ds-surface p-5"
        >
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-ds-ink">近 48 次执行状态矩阵</h2>
            <span className="text-xs text-ds-ink-faint tabular-nums">
              {Math.min(metrics.windowTotal, 48)} / 48
            </span>
          </div>

          <div className="my-3">
            <ExecutionStatusMatrix
              slots={metrics.statusMatrix}
              onSelectTrace={handleSelectTrace}
            />
          </div>

          <div className="space-y-2 border-t border-ds-hairline pt-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ds-ink-faint">
              <span className="inline-flex items-center gap-1">
                <span className="size-2 rounded-[2px] bg-brand" aria-hidden="true" />
                已完成
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="size-2 rounded-[2px] bg-chart-secondary" aria-hidden="true" />
                安全拦截
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="size-2 rounded-[2px] bg-danger" aria-hidden="true" />
                执行故障
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="size-2 rounded-[2px] bg-ds-surface-muted" aria-hidden="true" />
                空槽
              </span>
            </div>
            <p className="text-[11px] text-ds-ink-faint">
              每个有效方格支持键盘聚焦并点击跳转至对应审计回放。
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
