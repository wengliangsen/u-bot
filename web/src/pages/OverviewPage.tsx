import { useCallback } from "react";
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
import type { AuthSession } from "@/api/client";
import { useConsole } from "@/components/ConsoleContext";
import {
  AuditDistributionGauge,
  ErrorFreeTrendChart,
  ExecutionStatusMatrix,
  InterceptVsFaultBars,
  InvocationWaveformChart,
  PluginHealthTickBar,
} from "@/components/overview/OverviewCharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AUDIT_WINDOW_SIZE,
  ERROR_FREE_BASELINE_PCT,
  PLUGIN_HEALTH_TICKS,
  STATUS_MATRIX_SIZE,
  formatDurationMs,
} from "@/lib/overviewMetrics";
import { canTriggerTools } from "@/lib/toolTrigger";
import { useOverviewData } from "@/lib/useOverviewData";
import { cn } from "@/lib/utils";

interface OverviewPageProps {
  session: AuthSession;
  onAuthExpired: () => void;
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

  const handleManualRefresh = () => {
    refreshSidebarCounts();
    void reload();
  };

  const handleSelectTrace = useCallback(
    (traceId: string) => {
      navigate(`/audit-traces?trace_id=${encodeURIComponent(traceId)}`);
    },
    [navigate],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-ds-ink">运行总览</h1>
          <p className="mt-1 text-xs leading-relaxed text-ds-ink-faint">
            基于近 {AUDIT_WINDOW_SIZE} 条{" "}
            <code className="font-mono text-ds-ink-secondary">AuditTraceSummary</code> 与实时{" "}
            <code className="font-mono text-ds-ink-secondary">Approval</code> /{" "}
            <code className="font-mono text-ds-ink-secondary">PluginHost</code> /{" "}
            <code className="font-mono text-ds-ink-secondary">SkillRegistry</code> 实算聚合，零假数据。
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {lastUpdatedAt && (
            <span className="hidden text-[11px] text-ds-ink-faint tabular-nums sm:inline">
              更新于 {lastUpdatedAt.toLocaleTimeString()}
            </span>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={handleManualRefresh}
          >
            <RefreshCw
              className={cn("size-3.5", loading && "motion-safe:animate-spin")}
              aria-hidden="true"
            />
            <span>刷新</span>
          </Button>
        </div>
      </div>

      {loadError && (
        <div
          role="alert"
          data-testid="overview-error-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-text"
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
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ds-hairline bg-ds-surface-subtle px-4 py-3.5"
        >
          <div className="min-w-0 space-y-0.5">
            <div className="text-xs font-semibold text-ds-ink">
              审计库当前为空（0 条执行轨迹）
            </div>
            <p className="text-xs leading-relaxed text-ds-ink-faint">
              总览页绝不伪造演示曲线。触发一次工具测试后，所有指标、三层覆盖与 {STATUS_MATRIX_SIZE} 格矩阵将自动实时刷新。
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

      <div
        data-testid="overview-grid"
        className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-ds-hairline bg-ds-hairline min-[769px]:grid-cols-2 min-[1121px]:grid-cols-3"
      >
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
            {auditUnavailable ? (
              loading ? (
                <div className="flex h-[124px] items-center justify-center text-xs text-ds-ink-faint">
                  正在实算审计分布...
                </div>
              ) : (
                <div className="flex h-[124px] items-center justify-center rounded-md border border-dashed border-ds-hairline bg-ds-surface-subtle px-4 text-center text-xs text-ds-ink-faint">
                  审计与审批数据暂不可用，请重试刷新。
                </div>
              )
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
                {auditUnavailable ? (
                  "—"
                ) : (
                  <>
                    {metrics.counts.completed}{" "}
                    <span className="font-normal text-ds-ink-faint">
                      ({formatPct(metrics.counts.completed, metrics.windowTotal)})
                    </span>
                  </>
                )}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-ds-ink-secondary">
                <span className="size-2 rounded-full bg-chart-secondary" aria-hidden="true" />
                安全拦截（PENDING + DENIED）
              </span>
              <span className="font-medium text-ds-ink tabular-nums">
                {auditUnavailable ? (
                  "—"
                ) : (
                  <>
                    {metrics.counts.securityIntercept}{" "}
                    <span className="font-normal text-ds-ink-faint">
                      ({formatPct(metrics.counts.securityIntercept, metrics.windowTotal)})
                    </span>
                  </>
                )}
              </span>
            </div>

            {!auditUnavailable && metrics.counts.started > 0 && (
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
                  !auditUnavailable && metrics.counts.failed > 0 ? "text-danger" : "text-ds-ink",
                )}
              >
                {auditUnavailable ? (
                  "—"
                ) : (
                  <>
                    {metrics.counts.failed}{" "}
                    <span className="font-normal text-ds-ink-faint">
                      ({formatPct(metrics.counts.failed, metrics.windowTotal)})
                    </span>
                  </>
                )}
              </span>
            </div>

            <div className="pt-1 text-[11px] text-ds-ink-faint tabular-nums">
              累计审计轨迹：{auditUnavailable ? "—" : metrics.auditTotal} 条
            </div>
          </div>
        </section>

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
                  {auditUnavailable ? "—" : metrics.approvalStats.pending}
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

            <div className="grid grid-cols-3 divide-x divide-ds-hairline rounded-md border border-ds-hairline bg-ds-surface-subtle text-center">
              <div className="px-2 py-2">
                <div className="text-[10px] text-ds-ink-faint">已签发</div>
                <div className="mt-0.5 text-sm font-semibold text-ds-ink tabular-nums">
                  {auditUnavailable ? "—" : metrics.approvalStats.tokenIssued}
                </div>
              </div>
              <div className="px-2 py-2">
                <div className="text-[10px] text-ds-ink-faint">已拒绝</div>
                <div className="mt-0.5 text-sm font-semibold text-ds-ink tabular-nums">
                  {auditUnavailable ? "—" : metrics.approvalStats.rejected}
                </div>
              </div>
              <div className="px-2 py-2">
                <div className="text-[10px] text-ds-ink-faint">已过期</div>
                <div className="mt-0.5 text-sm font-semibold text-ds-ink tabular-nums">
                  {auditUnavailable ? "—" : metrics.approvalStats.expired}
                </div>
              </div>
            </div>

            {!auditUnavailable &&
              (metrics.approvalStats.approved > 0 || metrics.approvalStats.revoked > 0) && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ds-ink-faint tabular-nums">
                  {metrics.approvalStats.approved > 0 && (
                    <span>已批准待签发 (APPROVED)：{metrics.approvalStats.approved}</span>
                  )}
                  {metrics.approvalStats.revoked > 0 && (
                    <span>已撤销 (REVOKED)：{metrics.approvalStats.revoked}</span>
                  )}
                </div>
              )}
          </div>

          <div className="space-y-2 border-t border-ds-hairline pt-3">
            <div className="flex items-center justify-between text-[11px] text-ds-ink-faint">
              <span>决策 / 控制 / 执行三层覆盖</span>
              <span className="tabular-nums">
                全三层闭环 {auditUnavailable ? "—" : metrics.planeCoverage.allThree} 条
              </span>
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
                !auditUnavailable && metrics.windowTotal > 0
                  ? Math.round((plane.count / metrics.windowTotal) * 100)
                  : 0;
              return (
                <div key={plane.key} className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-mono text-ds-ink-secondary">{plane.label}</span>
                    <span className="text-ds-ink-faint tabular-nums">
                      {auditUnavailable ? "—" : `${plane.count}/${metrics.windowTotal} (${pct}%)`}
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
              {auditUnavailable ? "—" : formatDurationMs(metrics.duration.avgMs)}
            </div>
            <div className="text-xs text-ds-ink-faint tabular-nums">
              {auditUnavailable
                ? loading
                  ? "正在加载轨迹耗时样本..."
                  : "轨迹耗时数据暂不可用"
                : metrics.duration.sampleCount > 0
                  ? `耗时范围 ${formatDurationMs(metrics.duration.minMs)} – ${formatDurationMs(metrics.duration.maxMs)}（${metrics.duration.sampleCount} 条样本）`
                  : "暂无可计算的轨迹耗时样本"}
            </div>
          </div>

          <div className="grid grid-cols-2 divide-x divide-ds-hairline rounded-md border border-ds-hairline bg-ds-surface-subtle">
            <div className="p-3">
              <div className="text-[11px] text-ds-ink-faint">已验签插件</div>
              <div className="mt-1 flex items-baseline gap-1">
                <span className="text-xl font-semibold leading-none text-ds-ink tabular-nums">
                  {pluginsUnavailable ? "—" : metrics.verifiedPluginCount}
                </span>
                <span className="text-xs text-ds-ink-faint tabular-nums">
                  / {pluginsUnavailable ? "—" : metrics.totalPluginCount}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-ds-ink-faint tabular-nums">
                注册工具 {pluginsUnavailable ? "—" : metrics.totalToolCount} 个
              </div>
            </div>
            <div className="p-3">
              <div className="text-[11px] text-ds-ink-faint">已索引技能</div>
              <div className="mt-1 text-xl font-semibold leading-none text-ds-ink tabular-nums">
                {skillsUnavailable ? "—" : metrics.skillsByRole.total}
              </div>
              <div className="mt-1 text-[11px] text-ds-ink-faint">
                SkillRegistry 按需加载
              </div>
            </div>
          </div>
        </section>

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
                公式：<code className="font-mono">COMPLETED / (COMPLETED + FAILED)</code> ·{" "}
                {ERROR_FREE_BASELINE_PCT}% 健康基线上方随主题色、下方锁定故障红 #DC2626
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
                {auditUnavailable || metrics.errorFree.rate === null
                  ? "—"
                  : `${metrics.errorFree.rate.toFixed(1)}%`}
              </span>
              <span className="text-xs text-ds-ink-faint tabular-nums">
                已完成 {auditUnavailable ? "—" : metrics.errorFree.completed} · 执行故障{" "}
                {auditUnavailable ? "—" : metrics.errorFree.failed}
              </span>
            </div>
            <span className="text-[11px] text-ds-ink-faint tabular-nums">
              {auditUnavailable
                ? loading
                  ? "正在实算..."
                  : "数据暂不可用"
                : metrics.errorFree.trend.length > 0
                  ? `${metrics.errorFree.trend.length} 个实算分桶`
                  : "等待执行样本"}
            </span>
          </div>

          <div className="mt-3">
            {auditUnavailable ? (
              loading ? (
                <div className="flex h-[184px] items-center justify-center text-xs text-ds-ink-faint">
                  正在实算无错率趋势...
                </div>
              ) : (
                <div className="flex min-h-[150px] items-center justify-center rounded-md border border-dashed border-ds-hairline bg-ds-surface-subtle px-4 py-6 text-center text-xs text-ds-ink-faint">
                  审计与审批数据暂不可用，暂不计算执行无错率。
                </div>
              )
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
              <Link
                to="/audit-traces?status=FAILED"
                aria-label="点击趋势图跳转至执行故障审计轨迹（/audit-traces?status=FAILED）"
                className="block rounded-md transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface"
              >
                <ErrorFreeTrendChart trend={metrics.errorFree.trend} />
              </Link>
            )}
          </div>
        </section>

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
              unavailable={auditUnavailable}
              loading={loading}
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
            {pluginsUnavailable ? (
              <div className="rounded-md border border-dashed border-ds-hairline bg-ds-surface-subtle px-3 py-4 text-center text-xs text-ds-ink-faint">
                {loading ? "正在加载白名单插件清单..." : "插件清单暂不可用，请重试刷新。"}
              </div>
            ) : metrics.plugins.length === 0 ? (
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

                  {auditUnavailable ? (
                    <div className="rounded border border-dashed border-ds-hairline bg-ds-surface-subtle px-2.5 py-1.5 text-[11px] text-ds-ink-faint">
                      {loading ? "正在加载插件健康刻度..." : "审计数据暂不可用，暂无法展示健康刻度"}
                    </div>
                  ) : (
                    <PluginHealthTickBar
                      pluginId={plugin.id}
                      traceCount={plugin.traceCount}
                      ticks={plugin.recentTicks}
                    />
                  )}

                  <div className="flex items-center justify-between text-[11px] text-ds-ink-faint tabular-nums">
                    <span>近 {PLUGIN_HEALTH_TICKS} 次健康刻度</span>
                    <span>
                      窗口 {auditUnavailable ? "—" : plugin.traceCount} 次 · {plugin.toolCount} 工具
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="space-y-1.5 border-t border-ds-hairline pt-3">
            <div className="flex items-center justify-between text-[11px] text-ds-ink-faint">
              <span>技能库按 role 分组</span>
              <span className="tabular-nums">
                共 {skillsUnavailable ? "—" : metrics.skillsByRole.total} 项
              </span>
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
                    {skillsUnavailable ? "—" : entry.count}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section
          data-testid="overview-card-timeline"
          aria-label="近期调用时间分布"
          className="flex flex-col justify-between bg-ds-surface p-5"
        >
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-ds-ink">近期调用时间分布</h2>
            <span className="text-xs font-medium text-ds-ink-secondary tabular-nums">
              {!auditUnavailable && metrics.timeline.peakCount > 0
                ? `峰值 ${metrics.timeline.peakCount} 次/桶`
                : "—"}
            </span>
          </div>

          <div className="my-3">
            {auditUnavailable ? (
              loading ? (
                <div className="flex h-[148px] items-center justify-center text-xs text-ds-ink-faint">
                  正在计算时间分桶...
                </div>
              ) : (
                <div className="flex min-h-[140px] items-center justify-center rounded-md border border-dashed border-ds-hairline bg-ds-surface-subtle px-4 text-center text-xs text-ds-ink-faint">
                  审计数据暂不可用，无法计算时间分桶。
                </div>
              )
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
              {auditUnavailable
                ? "—"
                : metrics.timeline.peakLabel
                  ? `峰值时段 ${metrics.timeline.peakLabel}`
                  : `${metrics.timeline.buckets.length} 桶`}
            </span>
          </div>
        </section>

        <section
          data-testid="overview-card-matrix"
          aria-label={`近 ${STATUS_MATRIX_SIZE} 次执行状态矩阵`}
          className="flex flex-col justify-between bg-ds-surface p-5"
        >
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-ds-ink">
              近 {STATUS_MATRIX_SIZE} 次执行状态矩阵
            </h2>
            <span className="text-xs text-ds-ink-faint tabular-nums">
              {auditUnavailable ? "—" : Math.min(metrics.windowTotal, STATUS_MATRIX_SIZE)} /{" "}
              {STATUS_MATRIX_SIZE}
            </span>
          </div>

          <div className="my-3">
            {auditUnavailable ? (
              loading ? (
                <div className="flex min-h-[104px] items-center justify-center text-xs text-ds-ink-faint">
                  正在加载执行状态矩阵...
                </div>
              ) : (
                <div className="flex min-h-[104px] items-center justify-center rounded-md border border-dashed border-ds-hairline bg-ds-surface-subtle px-4 text-center text-xs text-ds-ink-faint">
                  审计与审批数据暂不可用，无法展示执行状态矩阵。
                </div>
              )
            ) : (
              <ExecutionStatusMatrix
                slots={metrics.statusMatrix}
                onSelectTrace={handleSelectTrace}
              />
            )}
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
