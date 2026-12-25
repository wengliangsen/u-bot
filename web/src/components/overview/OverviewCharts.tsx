import { useId } from "react";
import {
  AUDIT_WINDOW_SIZE,
  ERROR_FREE_BASELINE_PCT,
  type ErrorFreeTrendPoint,
  type MatrixSlot,
  type OverviewCounts,
  type OverviewTraceCategory,
  type TimelineMetrics,
  formatDurationMs,
} from "@/lib/overviewMetrics";
import { formatToolKey } from "@/lib/toolTrigger";
import { cn } from "@/lib/utils";

const CATEGORY_META: Record<
  OverviewTraceCategory,
  { label: string; slotClass: string }
> = {
  COMPLETED: {
    label: "已完成",
    slotClass: "bg-brand border-brand/20 hover:opacity-85",
  },
  PENDING: {
    label: "安全拦截（待人工审批）",
    slotClass: "bg-chart-secondary border-chart-secondary/25 hover:opacity-85",
  },
  DENIED: {
    label: "安全拦截（策略/急停拒绝）",
    slotClass: "bg-chart-secondary/75 border-chart-secondary/30 hover:opacity-85",
  },
  STARTED: {
    label: "进行中",
    slotClass: "bg-ds-hairline-strong border-ds-hairline-strong hover:opacity-85",
  },
  FAILED: {
    label: "执行故障",
    slotClass: "bg-danger border-danger/30 hover:opacity-90",
  },
};

function sanitizeSvgId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, "");
}

function formatSlotTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString();
}

function buildPolylinePath(coords: ReadonlyArray<{ x: number; y: number }>): string {
  if (coords.length < 2) {
    return "";
  }
  return coords
    .map((pt, idx) => `${idx === 0 ? "M" : "L"} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(" ");
}

function buildClosedAreaPath(
  linePath: string,
  coords: ReadonlyArray<{ x: number }>,
  baseY: number,
): string {
  if (!linePath || coords.length < 2) {
    return "";
  }
  const firstX = coords[0].x.toFixed(1);
  const lastX = coords[coords.length - 1].x.toFixed(1);
  return `${linePath} L ${lastX} ${baseY.toFixed(1)} L ${firstX} ${baseY.toFixed(1)} Z`;
}

/* -------------------------------------------------------------------------- */
/* Card 1: Semicircle Audit Distribution Gauge                                */
/* -------------------------------------------------------------------------- */

interface AuditDistributionGaugeProps {
  windowTotal: number;
  counts: OverviewCounts;
}

const GAUGE_RADIUS = 80;
const GAUGE_ARC_LENGTH = Math.PI * GAUGE_RADIUS;
const GAUGE_ARC_PATH = "M 30 108 A 80 80 0 0 1 190 108";

export function AuditDistributionGauge({
  windowTotal,
  counts,
}: AuditDistributionGaugeProps) {
  const rawSegments = [
    { key: "completed", count: counts.completed, stroke: "var(--brand)" },
    { key: "intercept", count: counts.securityIntercept, stroke: "var(--chart-sec-fill)" },
    { key: "started", count: counts.started, stroke: "var(--ds-hairline-strong)" },
    { key: "failed", count: counts.failed, stroke: "var(--danger)" },
  ].filter((seg) => seg.count > 0);

  let cumulative = 0;
  const segments = rawSegments.map((seg) => {
    const length = windowTotal > 0 ? (seg.count / windowTotal) * GAUGE_ARC_LENGTH : 0;
    const offset = cumulative;
    cumulative += length;
    return { ...seg, length, offset };
  });

  return (
    <div className="flex flex-col items-center">
      <svg
        viewBox="0 0 220 124"
        className="w-full max-w-[230px] overflow-visible"
        role="img"
        aria-label={
          windowTotal === 0
            ? "近期审计分布半圆图：暂无审计记录"
            : `近期审计分布半圆图：窗口共 ${windowTotal} 条，已完成 ${counts.completed} 条，安全拦截 ${counts.securityIntercept} 条，执行故障 ${counts.failed} 条`
        }
      >
        <path
          d={GAUGE_ARC_PATH}
          fill="none"
          stroke="var(--ds-surface-muted)"
          strokeWidth="14"
          strokeLinecap="butt"
          vectorEffect="non-scaling-stroke"
        />

        {segments.map((seg) => (
          <path
            key={seg.key}
            d={GAUGE_ARC_PATH}
            fill="none"
            stroke={seg.stroke}
            strokeWidth="14"
            strokeLinecap="butt"
            vectorEffect="non-scaling-stroke"
            strokeDasharray={`${seg.length} ${GAUGE_ARC_LENGTH}`}
            strokeDashoffset={-seg.offset}
          />
        ))}

        <text
          x="110"
          y="88"
          textAnchor="middle"
          className="fill-ds-ink text-[26px] font-semibold tabular-nums"
        >
          {windowTotal}
        </text>
        <text
          x="110"
          y="108"
          textAnchor="middle"
          className="fill-ds-ink-faint text-[11px]"
        >
          {windowTotal === 0 ? "暂无轨迹样本" : `近 ${AUDIT_WINDOW_SIZE} 条窗口样本`}
        </text>
      </svg>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Card 4: Execution Error-Free Rate Trend (90% baseline, brand vs #DC2626)   */
/* -------------------------------------------------------------------------- */

interface ErrorFreeTrendChartProps {
  trend: readonly ErrorFreeTrendPoint[];
}

const TREND_VB_W = 560;
const TREND_VB_H = 184;
const TREND_PAD = { left: 40, right: 16, top: 18, bottom: 28 };
const TREND_PLOT_W = TREND_VB_W - TREND_PAD.left - TREND_PAD.right;
const TREND_PLOT_H = TREND_VB_H - TREND_PAD.top - TREND_PAD.bottom;

function rateToY(rate: number): number {
  const clamped = Math.min(100, Math.max(0, rate));
  return TREND_PAD.top + ((100 - clamped) / 100) * TREND_PLOT_H;
}

export function ErrorFreeTrendChart({ trend }: ErrorFreeTrendChartProps) {
  const rawId = sanitizeSvgId(useId());
  const aboveClipId = `ef-above-clip-${rawId}`;
  const belowClipId = `ef-below-clip-${rawId}`;
  const aboveGradId = `ef-above-grad-${rawId}`;
  const belowGradId = `ef-below-grad-${rawId}`;

  const y100 = rateToY(100);
  const y90 = rateToY(ERROR_FREE_BASELINE_PCT);
  const y50 = rateToY(50);
  const y0 = rateToY(0);
  const splitY = y90 + 0.5;

  const coords = trend.map((point, idx) => {
    const x =
      trend.length === 1
        ? TREND_PAD.left + TREND_PLOT_W / 2
        : TREND_PAD.left + (idx / (trend.length - 1)) * TREND_PLOT_W;
    return {
      ...point,
      x,
      y: rateToY(point.rate),
    };
  });

  const linePath = buildPolylinePath(coords);
  const areaBaselinePath = buildClosedAreaPath(linePath, coords, y90);

  const xAxisLabels =
    coords.length === 0
      ? []
      : coords.length === 1
        ? [coords[0]]
        : coords.length === 2
          ? [coords[0], coords[1]]
          : [coords[0], coords[Math.floor(coords.length / 2)], coords[coords.length - 1]];

  return (
    <svg
      viewBox={`0 0 ${TREND_VB_W} ${TREND_VB_H}`}
      className="h-auto w-full overflow-visible"
      role="img"
      aria-label={`执行无错率趋势折线图，共 ${trend.length} 个实算分桶，${ERROR_FREE_BASELINE_PCT}% 为健康基线`}
    >
      <defs>
        <clipPath id={aboveClipId}>
          <rect x="0" y="0" width={TREND_VB_W} height={splitY} />
        </clipPath>
        <clipPath id={belowClipId}>
          <rect x="0" y={splitY} width={TREND_VB_W} height={TREND_VB_H - splitY} />
        </clipPath>
        <linearGradient id={aboveGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--brand)" stopOpacity="0.28" />
          <stop offset="100%" stopColor="var(--brand)" stopOpacity="0.03" />
        </linearGradient>
        <linearGradient id={belowGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--danger)" stopOpacity="0.20" />
          <stop offset="100%" stopColor="var(--danger)" stopOpacity="0.03" />
        </linearGradient>
      </defs>

      {[
        { pct: 100, y: y100 },
        { pct: 50, y: y50 },
        { pct: 0, y: y0 },
      ].map((grid) => (
        <g key={grid.pct}>
          <line
            x1={TREND_PAD.left}
            y1={grid.y}
            x2={TREND_VB_W - TREND_PAD.right}
            y2={grid.y}
            stroke="var(--ds-hairline)"
            strokeWidth="1"
            vectorEffect="non-scaling-stroke"
          />
          <text
            x={TREND_PAD.left - 6}
            y={grid.y + 3.5}
            textAnchor="end"
            className="fill-ds-ink-faint text-[10px] tabular-nums"
          >
            {grid.pct}%
          </text>
        </g>
      ))}

      <line
        x1={TREND_PAD.left}
        y1={y90}
        x2={TREND_VB_W - TREND_PAD.right}
        y2={y90}
        stroke="var(--ds-hairline-strong)"
        strokeWidth="1"
        strokeDasharray="4 3"
        vectorEffect="non-scaling-stroke"
      />
      <text
        x={TREND_PAD.left - 6}
        y={y90 + 3.5}
        textAnchor="end"
        className="fill-ds-ink-secondary text-[10px] font-medium tabular-nums"
      >
        {ERROR_FREE_BASELINE_PCT}%
      </text>

      {coords.length >= 2 && (
        <>
          <path d={areaBaselinePath} fill={`url(#${aboveGradId})`} clipPath={`url(#${aboveClipId})`} />
          <path d={areaBaselinePath} fill={`url(#${belowGradId})`} clipPath={`url(#${belowClipId})`} />
          <path
            d={linePath}
            fill="none"
            stroke="var(--brand)"
            strokeWidth="1.3"
            vectorEffect="non-scaling-stroke"
            clipPath={`url(#${aboveClipId})`}
          />
          <path
            d={linePath}
            fill="none"
            stroke="var(--danger)"
            strokeWidth="1.3"
            vectorEffect="non-scaling-stroke"
            clipPath={`url(#${belowClipId})`}
          />
        </>
      )}

      {coords.length === 1 && (
        <line
          x1={coords[0].x}
          y1={coords[0].y}
          x2={coords[0].x}
          y2={y0}
          stroke={coords[0].rate >= ERROR_FREE_BASELINE_PCT ? "var(--brand)" : "var(--danger)"}
          strokeWidth="1.25"
          strokeDasharray="3 3"
          vectorEffect="non-scaling-stroke"
        />
      )}

      {coords.map((pt) => {
        const healthy = pt.rate >= ERROR_FREE_BASELINE_PCT;
        return (
          <circle
            key={pt.index}
            cx={pt.x}
            cy={pt.y}
            r={coords.length === 1 ? 4 : 3}
            fill={healthy ? "var(--brand)" : "var(--danger)"}
            stroke="var(--ds-surface)"
            strokeWidth="1.5"
          >
            <title>{`${pt.label} · 无错率 ${pt.rate.toFixed(1)}%（已完成 ${pt.completed} / 执行故障 ${pt.failed}）`}</title>
          </circle>
        );
      })}

      {xAxisLabels.map((pt, idx) => (
        <text
          key={`${pt.index}-${idx}`}
          x={pt.x}
          y={TREND_VB_H - 6}
          textAnchor={
            xAxisLabels.length === 1
              ? "middle"
              : idx === 0
                ? "start"
                : idx === xAxisLabels.length - 1
                  ? "end"
                  : "middle"
          }
          className="fill-ds-ink-faint text-[10px] tabular-nums"
        >
          {pt.label}
        </text>
      ))}
    </svg>
  );
}

/* -------------------------------------------------------------------------- */
/* Card 5: Security Intercept vs Execution Fault Diagonal-Stripe Bars         */
/* -------------------------------------------------------------------------- */

interface DiagonalStripeBarProps {
  patternId: string;
  colorVar: string;
  bgOpacity: number;
  stripeOpacity: number;
  widthPct: number;
  ariaLabel: string;
}

function DiagonalStripeBar({
  patternId,
  colorVar,
  bgOpacity,
  stripeOpacity,
  widthPct,
  ariaLabel,
}: DiagonalStripeBarProps) {
  return (
    <svg
      width="100%"
      height="20"
      className="block w-full overflow-hidden rounded border border-ds-hairline bg-ds-surface-subtle"
      role="img"
      aria-label={ariaLabel}
    >
      <defs>
        <pattern
          id={patternId}
          width="8"
          height="8"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <rect width="8" height="8" fill={colorVar} fillOpacity={bgOpacity} />
          <line
            x1="0"
            y1="0"
            x2="0"
            y2="8"
            stroke={colorVar}
            strokeWidth="3.2"
            strokeOpacity={stripeOpacity}
          />
        </pattern>
      </defs>
      {widthPct > 0 && (
        <rect
          x="0"
          y="0"
          width={`${widthPct.toFixed(2)}%`}
          height="20"
          fill={`url(#${patternId})`}
        />
      )}
    </svg>
  );
}

interface InterceptVsFaultBarsProps {
  pendingCount: number;
  deniedCount: number;
  failedCount: number;
}

export function InterceptVsFaultBars({
  pendingCount,
  deniedCount,
  failedCount,
}: InterceptVsFaultBarsProps) {
  const rawId = sanitizeSvgId(useId());
  const interceptTotal = pendingCount + deniedCount;
  const maxVal = Math.max(interceptTotal, failedCount, 1);

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-ds-ink">
            <span className="size-2 rounded-sm bg-chart-secondary" aria-hidden="true" />
            <span>安全控制拦截</span>
            <span className="text-[11px] font-normal text-ds-ink-faint">正常保护</span>
          </div>
          <span className="text-base font-semibold text-ds-ink tabular-nums">
            {interceptTotal}
          </span>
        </div>
        <DiagonalStripeBar
          patternId={`stripe-intercept-${rawId}`}
          colorVar="var(--chart-sec-fill)"
          bgOpacity={0.22}
          stripeOpacity={0.85}
          widthPct={interceptTotal > 0 ? (interceptTotal / maxVal) * 100 : 0}
          ariaLabel={`安全控制拦截条形图：共 ${interceptTotal} 条（待人工审批 ${pendingCount}，策略/急停拒绝 ${deniedCount}）`}
        />
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ds-ink-faint tabular-nums">
          <span>待人工审批 (PENDING)：{pendingCount}</span>
          <span>策略/急停拒绝 (DENIED)：{deniedCount}</span>
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-ds-ink">
            <span className="size-2 rounded-sm bg-danger" aria-hidden="true" />
            <span>执行故障</span>
            <span className="text-[11px] font-normal text-danger-text">需排查告警</span>
          </div>
          <span
            className={cn(
              "text-base font-semibold tabular-nums",
              failedCount > 0 ? "text-danger" : "text-ds-ink",
            )}
          >
            {failedCount}
          </span>
        </div>
        <DiagonalStripeBar
          patternId={`stripe-fault-${rawId}`}
          colorVar="var(--danger)"
          bgOpacity={0.16}
          stripeOpacity={0.9}
          widthPct={failedCount > 0 ? (failedCount / maxVal) * 100 : 0}
          ariaLabel={`执行故障条形图：共 ${failedCount} 条`}
        />
        <div className="text-[11px] text-ds-ink-faint">
          {failedCount === 0
            ? "窗口内无执行异常或超时故障。"
            : `检测到 ${failedCount} 条 FAILED 异常轨迹，建议立即下钻排查。`}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Card 6: Per-Plugin Recent 24 Health Tick Bar                               */
/* -------------------------------------------------------------------------- */

interface PluginHealthTickBarProps {
  pluginId: string;
  traceCount: number;
  ticks: readonly MatrixSlot[];
}

export function PluginHealthTickBar({
  pluginId,
  traceCount,
  ticks,
}: PluginHealthTickBarProps) {
  return (
    <div
      className="grid grid-cols-[repeat(24,minmax(0,1fr))] gap-[2px]"
      role="img"
      aria-label={`插件 ${pluginId} 近 ${ticks.length} 次健康刻度，窗口内共 ${traceCount} 次调用`}
    >
      {ticks.map((tick) =>
        tick.kind === "empty" ? (
          <span
            key={`empty-${tick.slotIndex}`}
            className="h-3.5 rounded-[2px] bg-ds-surface-muted"
          />
        ) : (
          <span
            key={tick.traceId}
            title={`${tick.traceId.slice(0, 8)} · ${CATEGORY_META[tick.category].label} · ${tick.toolName ?? tick.action}`}
            className={cn("h-3.5 rounded-[2px]", CATEGORY_META[tick.category].slotClass)}
          />
        ),
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Card 7: Invocation Timeline Waveform Area Chart                            */
/* -------------------------------------------------------------------------- */

interface InvocationWaveformChartProps {
  timeline: TimelineMetrics;
}

const WAVE_VB_W = 320;
const WAVE_VB_H = 148;
const WAVE_PAD = { left: 26, right: 12, top: 14, bottom: 26 };
const WAVE_PLOT_W = WAVE_VB_W - WAVE_PAD.left - WAVE_PAD.right;
const WAVE_PLOT_H = WAVE_VB_H - WAVE_PAD.top - WAVE_PAD.bottom;

export function InvocationWaveformChart({ timeline }: InvocationWaveformChartProps) {
  const rawId = sanitizeSvgId(useId());
  const waveGradId = `wave-grad-${rawId}`;
  const { buckets, peakCount } = timeline;

  const yMax = Math.max(peakCount, 1);
  const baseY = WAVE_PAD.top + WAVE_PLOT_H;

  const coords = buckets.map((bucket, idx) => {
    const x =
      buckets.length === 1
        ? WAVE_PAD.left + WAVE_PLOT_W / 2
        : WAVE_PAD.left + (idx / (buckets.length - 1)) * WAVE_PLOT_W;
    const y = baseY - (bucket.count / yMax) * WAVE_PLOT_H;
    return { ...bucket, x, y };
  });

  const linePath = buildPolylinePath(coords);
  const areaPath = buildClosedAreaPath(linePath, coords, baseY);

  const xLabels =
    coords.length === 0
      ? []
      : coords.length === 1
        ? [coords[0]]
        : [coords[0], coords[coords.length - 1]];

  return (
    <svg
      viewBox={`0 0 ${WAVE_VB_W} ${WAVE_VB_H}`}
      className="h-auto w-full overflow-visible"
      role="img"
      aria-label={`近期调用时间分布波形图，共 ${buckets.length} 个时间分桶，峰值 ${peakCount} 次`}
    >
      <defs>
        <linearGradient id={waveGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--brand)" stopOpacity="0.28" />
          <stop offset="100%" stopColor="var(--brand)" stopOpacity="0.02" />
        </linearGradient>
      </defs>

      <line
        x1={WAVE_PAD.left}
        y1={WAVE_PAD.top}
        x2={WAVE_VB_W - WAVE_PAD.right}
        y2={WAVE_PAD.top}
        stroke="var(--ds-hairline)"
        strokeWidth="1"
        strokeDasharray="2 3"
        vectorEffect="non-scaling-stroke"
      />
      <line
        x1={WAVE_PAD.left}
        y1={baseY}
        x2={WAVE_VB_W - WAVE_PAD.right}
        y2={baseY}
        stroke="var(--ds-hairline)"
        strokeWidth="1"
        vectorEffect="non-scaling-stroke"
      />
      <text
        x={WAVE_PAD.left - 5}
        y={WAVE_PAD.top + 3.5}
        textAnchor="end"
        className="fill-ds-ink-faint text-[10px] tabular-nums"
      >
        {peakCount}
      </text>
      <text
        x={WAVE_PAD.left - 5}
        y={baseY + 3.5}
        textAnchor="end"
        className="fill-ds-ink-faint text-[10px] tabular-nums"
      >
        0
      </text>

      {coords.length >= 2 && (
        <>
          <path d={areaPath} fill={`url(#${waveGradId})`} />
          <path
            d={linePath}
            fill="none"
            stroke="var(--brand)"
            strokeWidth="1.25"
            vectorEffect="non-scaling-stroke"
          />
        </>
      )}

      {coords.length === 1 && (
        <line
          x1={coords[0].x}
          y1={coords[0].y}
          x2={coords[0].x}
          y2={baseY}
          stroke="var(--brand)"
          strokeWidth="1.3"
          vectorEffect="non-scaling-stroke"
        />
      )}

      {coords.map((pt) => (
        <circle
          key={pt.index}
          cx={pt.x}
          cy={pt.y}
          r={coords.length === 1 ? 3.5 : 2.5}
          fill="var(--brand)"
          stroke="var(--ds-surface)"
          strokeWidth="1.2"
        >
          <title>{`${pt.label} · ${pt.count} 次调用`}</title>
        </circle>
      ))}

      {xLabels.map((pt, idx) => (
        <text
          key={`${pt.index}-${idx}`}
          x={pt.x}
          y={WAVE_VB_H - 6}
          textAnchor={xLabels.length === 1 ? "middle" : idx === 0 ? "start" : "end"}
          className="fill-ds-ink-faint text-[10px] tabular-nums"
        >
          {pt.label}
        </text>
      ))}
    </svg>
  );
}

/* -------------------------------------------------------------------------- */
/* Card 8: Recent 48 Executions Status Matrix                                 */
/* -------------------------------------------------------------------------- */

interface ExecutionStatusMatrixProps {
  slots: readonly MatrixSlot[];
  onSelectTrace: (traceId: string) => void;
}

export function ExecutionStatusMatrix({
  slots,
  onSelectTrace,
}: ExecutionStatusMatrixProps) {
  return (
    <div
      data-testid="overview-status-matrix"
      className="grid grid-cols-8 gap-1.5 sm:grid-cols-12"
      role="group"
      aria-label={`近 ${slots.length} 次执行状态矩阵`}
    >
      {slots.map((slot) => {
        if (slot.kind === "empty") {
          return (
            <button
              key={`empty-${slot.slotIndex}`}
              type="button"
              disabled
              aria-label={`空槽位 #${slot.slotIndex + 1}（尚无执行记录）`}
              className="h-5 w-full rounded-[3px] border border-ds-hairline/70 bg-ds-surface-muted cursor-default"
            />
          );
        }

        const targetLabel =
          slot.pluginId && slot.toolName
            ? formatToolKey(slot.pluginId, slot.toolName)
            : slot.action;
        const catLabel = CATEGORY_META[slot.category].label;
        const durationText = formatDurationMs(slot.durationMs);
        const tooltip = `${slot.traceId.slice(0, 8)} · ${catLabel} · ${targetLabel} · 耗时 ${durationText} · ${formatSlotTime(slot.startedAt)}`;

        return (
          <button
            key={slot.traceId}
            type="button"
            data-testid={`matrix-slot-${slot.traceId}`}
            data-category={slot.category}
            title={tooltip}
            aria-label={`查看审计回放：${tooltip}`}
            onClick={() => onSelectTrace(slot.traceId)}
            className={cn(
              "h-5 w-full rounded-[3px] border transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface",
              CATEGORY_META[slot.category].slotClass,
            )}
          />
        );
      })}
    </div>
  );
}
