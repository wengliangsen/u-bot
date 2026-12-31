import { useEffect, useId, useRef, useState } from "react";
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
    slotClass: "bg-brand border-transparent hover:brightness-95",
  },
  PENDING: {
    label: "安全拦截（待人工审批）",
    slotClass: "bg-chart-secondary border-transparent hover:brightness-95",
  },
  DENIED: {
    label: "安全拦截（策略/急停拒绝）",
    slotClass: "bg-chart-secondary/80 border-transparent hover:brightness-95",
  },
  STARTED: {
    label: "进行中",
    slotClass: "bg-brand/45 border-transparent hover:brightness-95",
  },
  FAILED: {
    label: "执行故障",
    slotClass: "bg-danger border-transparent hover:brightness-95",
  },
};

function sanitizeSvgId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, "");
}


/**
 * Measure the chart box in real CSS pixels so the SVG viewBox can match it
 * 1:1. A fixed viewBox stretched with preserveAspectRatio="none" into a
 * differently-proportioned box non-uniformly scales glyphs (axis labels and
 * callouts look flattened); a pixel-matched viewBox never distorts text.
 */
function useMeasuredSize(fallbackW: number, fallbackH: number) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: fallbackW, h: fallbackH });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 40 && rect.height > 40) {
        setSize((prev) =>
          Math.abs(prev.w - rect.width) < 0.5 && Math.abs(prev.h - rect.height) < 0.5
            ? prev
            : { w: rect.width, h: rect.height },
        );
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { ref, size };
}

function formatSlotTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString();
}

/**
 * Fritsch-Carlson monotone cubic Hermite spline.
 * Produces smooth curves while strictly preserving local monotonicity (zero overshoot).
 */
function buildMonotoneSmoothPath(coords: ReadonlyArray<{ x: number; y: number }>): string {
  const n = coords.length;
  if (n < 2) {
    return "";
  }
  if (n === 2) {
    return `M ${coords[0].x.toFixed(2)} ${coords[0].y.toFixed(2)} L ${coords[1].x.toFixed(2)} ${coords[1].y.toFixed(2)}`;
  }

  const dx: number[] = new Array(n - 1);
  const d: number[] = new Array(n - 1);
  for (let i = 0; i < n - 1; i += 1) {
    dx[i] = coords[i + 1].x - coords[i].x;
    d[i] = dx[i] > 1e-6 ? (coords[i + 1].y - coords[i].y) / dx[i] : 0;
  }

  const m: number[] = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i += 1) {
    if (d[i - 1] * d[i] <= 0) {
      m[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
    }
  }

  for (let i = 0; i < n - 1; i += 1) {
    if (Math.abs(d[i]) < 1e-9) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const alpha = m[i] / d[i];
      const beta = m[i + 1] / d[i];
      const sumSq = alpha * alpha + beta * beta;
      if (sumSq > 9) {
        const tau = 3 / Math.sqrt(sumSq);
        m[i] = tau * alpha * d[i];
        m[i + 1] = tau * beta * d[i];
      }
    }
  }

  let path = `M ${coords[0].x.toFixed(2)} ${coords[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const segDx = dx[i] / 3;
    const cp1x = coords[i].x + segDx;
    const cp1y = coords[i].y + m[i] * segDx;
    const cp2x = coords[i + 1].x - segDx;
    const cp2y = coords[i + 1].y - m[i + 1] * segDx;
    path += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${coords[i + 1].x.toFixed(2)} ${coords[i + 1].y.toFixed(2)}`;
  }

  return path;
}

function buildClosedAreaPath(
  linePath: string,
  coords: ReadonlyArray<{ x: number }>,
  baseY: number,
): string {
  if (!linePath || coords.length < 2) {
    return "";
  }
  const firstX = coords[0].x.toFixed(2);
  const lastX = coords[coords.length - 1].x.toFixed(2);
  return `${linePath} L ${lastX} ${baseY.toFixed(2)} L ${firstX} ${baseY.toFixed(2)} Z`;
}

function pickEvenlySpacedIndices(length: number, maxLabels: number): number[] {
  if (length <= 0) return [];
  if (length <= maxLabels) {
    return Array.from({ length }, (_, i) => i);
  }
  const indices: number[] = [];
  const step = (length - 1) / (maxLabels - 1);
  for (let i = 0; i < maxLabels; i += 1) {
    const idx = Math.round(i * step);
    if (indices[indices.length - 1] !== idx) {
      indices.push(idx);
    }
  }
  return indices;
}

interface AuditDistributionGaugeProps {
  windowTotal: number;
  counts: OverviewCounts;
}

const GAUGE_CX = 110;
const GAUGE_CY = 104;
const GAUGE_RADIUS = 74;
const GAUGE_INNER_RING_RADIUS = 62;
const GAUGE_TICK_COUNT = 37;
const GAUGE_ARC_PATH = `M ${GAUGE_CX - GAUGE_RADIUS} ${GAUGE_CY} A ${GAUGE_RADIUS} ${GAUGE_RADIUS} 0 0 1 ${GAUGE_CX + GAUGE_RADIUS} ${GAUGE_CY}`;
const GAUGE_INNER_ARC_PATH = `M ${GAUGE_CX - GAUGE_INNER_RING_RADIUS} ${GAUGE_CY} A ${GAUGE_INNER_RING_RADIUS} ${GAUGE_INNER_RING_RADIUS} 0 0 1 ${GAUGE_CX + GAUGE_INNER_RING_RADIUS} ${GAUGE_CY}`;

function buildGaugeArcSegmentPath(startFrac: number, endFrac: number): string {
  const clampedStart = Math.min(1, Math.max(0, startFrac));
  const clampedEnd = Math.min(1, Math.max(0, endFrac));
  const startAngle = Math.PI * (1 - clampedStart);
  const endAngle = Math.PI * (1 - clampedEnd);
  const x1 = GAUGE_CX + GAUGE_RADIUS * Math.cos(startAngle);
  const y1 = GAUGE_CY - GAUGE_RADIUS * Math.sin(startAngle);
  const x2 = GAUGE_CX + GAUGE_RADIUS * Math.cos(endAngle);
  const y2 = GAUGE_CY - GAUGE_RADIUS * Math.sin(endAngle);
  return `M ${x1.toFixed(3)} ${y1.toFixed(3)} A ${GAUGE_RADIUS} ${GAUGE_RADIUS} 0 0 1 ${x2.toFixed(3)} ${y2.toFixed(3)}`;
}

export function AuditDistributionGauge({
  windowTotal,
  counts,
}: AuditDistributionGaugeProps) {
  const grown = useArcGrow();
  const rawSegments = [
    { key: "completed", count: counts.completed, stroke: "var(--brand)" },
    { key: "intercept", count: counts.securityIntercept, stroke: "var(--chart-sec-fill)" },
    { key: "failed", count: counts.failed, stroke: "var(--danger)" },
    { key: "started", count: counts.started, stroke: "var(--ds-hairline-strong)" },
  ].filter((seg) => seg.count > 0);

  let cumulative = 0;
  const segments = rawSegments.map((seg, idx) => {
    const rawStart = windowTotal > 0 ? cumulative / windowTotal : 0;
    cumulative += seg.count;
    const rawEnd = windowTotal > 0 ? cumulative / windowTotal : 0;

    const gap = rawSegments.length > 1 ? 0.009 : 0;
    const padStart = idx > 0 ? gap / 2 : 0;
    const padEnd = idx < rawSegments.length - 1 ? gap / 2 : 0;
    const span = rawEnd - rawStart;
    const startFrac = span > gap * 1.5 ? rawStart + padStart : rawStart;
    const endFrac = span > gap * 1.5 ? rawEnd - padEnd : rawEnd;

    return {
      ...seg,
      rawStart,
      rawEnd,
      d: buildGaugeArcSegmentPath(startFrac, endFrac),
    };
  });

  const ticks = Array.from({ length: GAUGE_TICK_COUNT }, (_, idx) => {
    const frac = idx / (GAUGE_TICK_COUNT - 1);
    const angle = Math.PI * (1 - frac);
    const isMajor = idx % 9 === 0;
    const rIn = 83.5;
    const rOut = isMajor ? 91.5 : 88.5;

    let stroke = "var(--ds-hairline-strong)";
    if (windowTotal > 0) {
      const matched = segments.find(
        (seg, sIdx) =>
          frac >= seg.rawStart &&
          (frac < seg.rawEnd || (sIdx === segments.length - 1 && frac <= 1)),
      );
      if (matched) {
        stroke = matched.stroke;
      }
    }

    return {
      idx,
      x1: GAUGE_CX + rIn * Math.cos(angle),
      y1: GAUGE_CY - rIn * Math.sin(angle),
      x2: GAUGE_CX + rOut * Math.cos(angle),
      y2: GAUGE_CY - rOut * Math.sin(angle),
      stroke,
      isMajor,
    };
  });

  return (
    <div className="flex h-full max-h-[116px] w-full max-w-[240px] items-center justify-center self-center">
      <svg
        viewBox="8 2 204 114"
        className="h-full w-full overflow-visible"
        role="img"
        aria-label={
          windowTotal === 0
            ? "近期审计分布半圆图：暂无审计记录"
            : `近期审计分布半圆图：窗口共 ${windowTotal} 条，已完成 ${counts.completed} 条，安全拦截 ${counts.securityIntercept} 条，执行故障 ${counts.failed} 条`
        }
      >
        {/* Outer precision dial ticks */}
        {ticks.map((tick) => (
          <line
            key={tick.idx}
            x1={tick.x1.toFixed(2)}
            y1={tick.y1.toFixed(2)}
            x2={tick.x2.toFixed(2)}
            y2={tick.y2.toFixed(2)}
            stroke={tick.stroke}
            strokeWidth={tick.isMajor ? "1.4" : "1"}
            strokeOpacity={windowTotal > 0 ? (tick.isMajor ? 0.65 : 0.38) : 0.45}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            className="chart-tick-in"
            style={{ animationDelay: `${tick.idx * 10}ms` }}
          />
        ))}

        {/* Subtle inner hairline guide arc */}
        <path
          d={GAUGE_INNER_ARC_PATH}
          fill="none"
          stroke="var(--ds-hairline)"
          strokeWidth="0.8"
          strokeOpacity="0.8"
          vectorEffect="non-scaling-stroke"
        />

        {/* Base track: same width as the data arcs so it never peeks out.
            Butt caps everywhere; round outer ends come from endpoint
            circles below, so segment gaps stay clean. */}
        <path
          d={GAUGE_ARC_PATH}
          fill="none"
          stroke="var(--ds-surface-muted)"
          strokeWidth="12"
          strokeLinecap={segments.length > 0 ? "butt" : "round"}
          vectorEffect="non-scaling-stroke"
        />

        {/* Segmented data arcs, in legend order:
            completed / security intercept / failed / started */}
        {segments.map((seg, segIdx) => {
          const segLen = Math.PI * GAUGE_RADIUS * Math.max(0, seg.rawEnd - seg.rawStart);
          return (
            <path
              key={seg.key}
              d={seg.d}
              fill="none"
              stroke={seg.stroke}
              strokeWidth="12"
              strokeLinecap="butt"
              vectorEffect="non-scaling-stroke"
              strokeDasharray={segLen}
              strokeDashoffset={grown ? 0 : segLen}
              style={{
                transition: `stroke-dashoffset 900ms var(--ease-out) ${segIdx * 110}ms`,
              }}
            />
          );
        })}
        {segments.length > 0 && (
          <>
            <circle
              cx={GAUGE_CX - GAUGE_RADIUS}
              cy={GAUGE_CY}
              r="6"
              fill={segments[0].stroke}
              className="chart-callout-in"
              style={{ animationDelay: "120ms" }}
            />
            <circle
              cx={GAUGE_CX + GAUGE_RADIUS}
              cy={GAUGE_CY}
              r="6"
              fill={segments[segments.length - 1].stroke}
              className="chart-callout-in"
              style={{ animationDelay: `${120 + segments.length * 110}ms` }}
            />
          </>
        )}

        {/* Center KPI readout */}
        <text x={GAUGE_CX} y="82" textAnchor="middle" className="tabular-nums">
          <tspan className="fill-ds-ink text-[30px] font-display font-semibold tracking-[-0.03em]">
            {windowTotal}
          </tspan>
          <tspan dx="3" className="fill-ds-ink-faint text-[11px] font-medium">
            条记录
          </tspan>
        </text>
        <text
          x={GAUGE_CX}
          y="99"
          textAnchor="middle"
          className="fill-ds-ink-faint text-[11px]"
        >
          {windowTotal === 0 ? "暂无轨迹样本" : `近\u00A0${AUDIT_WINDOW_SIZE}\u00A0条审计窗口`}
        </text>

      </svg>
    </div>
  );
}

/**
 * Shared arc language for the top row: the distribution card is a segmented
 * half-gauge, approvals use concentric progress rings (one per plane), and
 * assets use four mini progress rings (one per readiness ratio -- these are
 * independent ratios, so a donut's part-of-whole reading would mislead).
 * Same box (max 240px wide, full 116px chart height), same round caps,
 * same 900ms ease-out growth. Growth animates stroke-dashoffset in real
 * user units (no pathLength), so there is no dash residue at any scale;
 * the global reduced-motion rule collapses the transition.
 */
function useArcGrow(): boolean {
  const [grown, setGrown] = useState(false);
  useEffect(() => {
    // Double rAF: guarantee the empty (0%) frame is painted before the
    // transition starts, even when data arrives in the same commit.
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setGrown(true));
    });
    return () => { cancelAnimationFrame(raf1); cancelAnimationFrame(raf2); };
  }, []);
  return grown;
}

/** Counts 0 -> target in sync with arc growth; snaps on later updates. */
function useCountUp(target: number | null, grown: boolean, delayMs = 0): number | null {
  const [value, setValue] = useState(0);
  const started = useRef(false);
  useEffect(() => {
    if (target === null) return;
    if (!grown) { setValue(0); return; }
    if (started.current) { setValue(target); return; }
    started.current = true;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) { setValue(target); return; }
    let raf = 0; const t0 = performance.now() + delayMs;
    const tick = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - t0) / 1000));
      const eased = 1 - Math.pow(1 - k, 4);
      setValue(Math.round(target * eased));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, grown, delayMs]);
  return target === null ? null : value;
}

function ProgressRing({
  cx,
  cy,
  radius,
  strokeWidth,
  ratio,
  stroke,
  strokeOpacity = 1,
  grown,
  delayMs = 0,
}: {
  cx: number;
  cy: number;
  radius: number;
  strokeWidth: number;
  /** 0..1, or null when the source is unavailable (track only). */
  ratio: number | null;
  stroke: string;
  strokeOpacity?: number;
  grown: boolean;
  delayMs?: number;
}) {
  const circumference = 2 * Math.PI * radius;
  const clamped = ratio === null ? 0 : Math.min(1, Math.max(0, ratio));
  return (
    <>
      <circle
        cx={cx}
        cy={cy}
        r={radius}
        fill="none"
        stroke="var(--ds-surface-muted)"
        strokeWidth={strokeWidth}
      />
      {/* Always mounted (even while ratio is null) so async data grows
          from empty instead of popping in at the final arc. */}
      <circle
          cx={cx}
          cy={cy}
          r={radius}
          fill="none"
          stroke={stroke}
          strokeOpacity={strokeOpacity}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={grown ? circumference * (1 - clamped) : circumference}
          transform={`rotate(-90 ${cx} ${cy})`}
          style={{
            transition: `stroke-dashoffset 1050ms var(--ease-out) ${delayMs}ms`,
          }}
        />
    </>
  );
}

export interface ApprovalPlaneCoverage {
  label: string;
  count: number;
}

/** Three-plane coverage as concentric rings; center = mean coverage. */
export function ApprovalCoverageRings({
  planes,
  windowTotal,
  unavailable,
}: {
  planes: readonly ApprovalPlaneCoverage[];
  windowTotal: number;
  unavailable: boolean;
}) {
  const grown = useArcGrow();
  const strokes = [
    { stroke: "var(--brand-cta-bg)", opacity: 1 },
    { stroke: "var(--brand)", opacity: 1 },
    { stroke: "var(--brand)", opacity: 0.55 },
  ];
  const ratios = planes.map((plane) =>
    unavailable || windowTotal <= 0 ? null : plane.count / windowTotal,
  );
  const meanPct =
    unavailable || windowTotal <= 0
      ? null
      : Math.round(
          (planes.reduce((sum, plane) => sum + plane.count, 0) /
            (windowTotal * planes.length)) *
            100,
        );
  const meanShown = useCountUp(meanPct, grown, 90);
  const radii = [47, 35, 23];
  return (
    <div className="flex h-full max-h-[116px] w-full max-w-[240px] items-center justify-center self-center">
      <svg
        viewBox="0 0 240 116"
        className="h-full w-full overflow-visible"
        role="img"
        aria-label={
          unavailable
            ? "三权审计覆盖同心环图：审计数据暂不可用"
            : `三权审计覆盖同心环图：${planes
                .map(
                  (plane, idx) =>
                    `${plane.label} ${Math.round((ratios[idx] ?? 0) * 100)}%`,
                )
                .join("，")}`
        }
      >
        {planes.map((plane, idx) => (
          <ProgressRing
            key={plane.label}
            cx={58}
            cy={58}
            radius={radii[idx]}
            strokeWidth={9}
            ratio={ratios[idx]}
            stroke={strokes[idx].stroke}
            strokeOpacity={strokes[idx].opacity}
            grown={grown}
            delayMs={idx * 90}
          />
        ))}
        <text x={58} y={57} textAnchor="middle" className="tabular-nums">
          <tspan className="fill-ds-ink text-[19px] font-display font-semibold tracking-[-0.02em]">
            {meanShown === null ? "—" : `${meanShown}%`}
          </tspan>
        </text>
        <text
          x={58}
          y={72}
          textAnchor="middle"
          className="fill-ds-ink-faint text-[10.5px]"
        >
          综合覆盖
        </text>
        {planes.map((plane, idx) => {
          const y = 36 + idx * 22;
          return (
            <g key={plane.label}>
              <circle
                cx={126}
                cy={y - 4}
                r={4}
                fill={strokes[idx].stroke}
                fillOpacity={strokes[idx].opacity}
              />
              <text x={137} y={y} className="fill-ds-ink-secondary text-[12px]">
                {plane.label}
              </text>
              <text
                x={236}
                y={y}
                textAnchor="end"
                className="fill-ds-ink text-[13px] font-semibold tabular-nums"
              >
                {ratios[idx] === null
                  ? "—"
                  : `${Math.round((ratios[idx] ?? 0) * 100)}%`}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export interface AssetReadinessItem {
  label: string;
  /** 0..1, or null when the source is unavailable. */
  ratio: number | null;
  stroke: string;
  strokeOpacity?: number;
}


function AssetMiniRing({ item, idx, grown }: { item: AssetReadinessItem; idx: number; grown: boolean }) {
  const cx = 30 + idx * 60;
  const pct = useCountUp(item.ratio === null ? null : Math.round(item.ratio * 100), grown, idx * 80);
  return (
    <g>
      <ProgressRing cx={cx} cy={44} radius={25} strokeWidth={7.5} ratio={item.ratio}
        stroke={item.stroke} strokeOpacity={item.strokeOpacity ?? 1} grown={grown} delayMs={idx * 80} />
      <text x={cx} y={49} textAnchor="middle" className="fill-ds-ink text-[13.5px] font-semibold tabular-nums">
        {pct === null ? "—" : `${pct}%`}
      </text>
      <text x={cx} y={92} textAnchor="middle" className="fill-ds-ink-secondary text-[12.5px] font-medium">
        {item.label}
      </text>
    </g>
  );
}

/** Four independent readiness ratios as mini progress rings. */
export function AssetReadinessRings({
  items,
}: {
  items: readonly AssetReadinessItem[];
}) {
  const grown = useArcGrow();
  return (
    <div className="flex h-full max-h-[116px] w-full max-w-[240px] items-center justify-center self-center">
      <svg
        viewBox="0 0 240 116"
        className="h-full w-full overflow-visible"
        role="img"
        aria-label={`资产就绪度环图：${items
          .map(
            (item) =>
              `${item.label} ${item.ratio === null ? "暂不可用" : `${Math.round(item.ratio * 100)}%`}`,
          )
          .join("，")}`}
      >
        {items.map((item, idx) => (
          <AssetMiniRing key={item.label} item={item} idx={idx} grown={grown} />
        ))}
      </svg>
    </div>
  );
}

interface ErrorFreeTrendChartProps {
  trend: readonly ErrorFreeTrendPoint[];
}

const TREND_FALLBACK_W = 740;
const TREND_FALLBACK_H = 236;

function estimateTextWidthPx(text: string, fontSize: number): number {
  let width = 0;
  for (const ch of text) {
    width += ch.charCodeAt(0) > 0x7f ? fontSize : fontSize * 0.6;
  }
  return width;
}

function resolveTrendYDomain(trend: readonly ErrorFreeTrendPoint[]): {
  minY: number;
  ticks: number[];
} {
  if (trend.length === 0) {
    return { minY: 75, ticks: [100, 95, 90, 85, 80, 75] };
  }
  const minRate = Math.min(...trend.map((p) => p.rate));
  if (minRate >= 75) {
    return { minY: 75, ticks: [100, 95, 90, 85, 80, 75] };
  }
  if (minRate >= 45) {
    return { minY: 40, ticks: [100, 85, 70, 55, 40] };
  }
  return { minY: 0, ticks: [100, 75, 50, 25, 0] };
}

export function ErrorFreeTrendChart({ trend }: ErrorFreeTrendChartProps) {
  const { ref: boxRef, size } = useMeasuredSize(TREND_FALLBACK_W, TREND_FALLBACK_H);
  const TREND_VB_W = size.w;
  const TREND_VB_H = size.h;
  const TREND_PAD = { left: 42, right: 18, top: 50, bottom: 26 };
  const TREND_PLOT_W = Math.max(80, TREND_VB_W - TREND_PAD.left - TREND_PAD.right);
  const TREND_PLOT_H = Math.max(60, TREND_VB_H - TREND_PAD.top - TREND_PAD.bottom);
  const rawId = sanitizeSvgId(useId());
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const aboveClipId = `ef-above-clip-${rawId}`;
  const belowClipId = `ef-below-clip-${rawId}`;
  const aboveGradId = `ef-above-grad-${rawId}`;
  const belowGradId = `ef-below-grad-${rawId}`;

  const { minY, ticks } = resolveTrendYDomain(trend);
  const ySpan = 100 - minY;
  const rateToY = (rate: number): number => {
    const clamped = Math.min(100, Math.max(minY, rate));
    return TREND_PAD.top + ((100 - clamped) / ySpan) * TREND_PLOT_H;
  };

  const y90 = rateToY(ERROR_FREE_BASELINE_PCT);
  const baseY = TREND_PAD.top + TREND_PLOT_H;
  const splitY = y90;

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

  const linePath = buildMonotoneSmoothPath(coords);
  const areaBaselinePath = buildClosedAreaPath(linePath, coords, y90);

  // Pick default highlight: highest rate bucket (on tie, prefer higher volume, then visually balanced mid-right position)
  const idealIdx = Math.floor((coords.length - 1) * 0.55);
  let peakIdx = 0;
  for (let i = 1; i < coords.length; i += 1) {
    const curr = coords[i];
    const best = coords[peakIdx];
    if (curr.rate > best.rate) {
      peakIdx = i;
    } else if (curr.rate === best.rate) {
      if (curr.completed > best.completed) {
        peakIdx = i;
      } else if (
        curr.completed === best.completed &&
        Math.abs(i - idealIdx) < Math.abs(peakIdx - idealIdx)
      ) {
        peakIdx = i;
      }
    }
  }

  const activeIdx =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < coords.length
      ? hoveredIdx
      : coords.length > 0
        ? peakIdx
        : -1;
  const activePt = activeIdx >= 0 ? coords[activeIdx] : null;
  const activeHealthy = activePt ? activePt.rate >= ERROR_FREE_BASELINE_PCT : true;

  const xLabelIndices = pickEvenlySpacedIndices(coords.length, 6);

  // Callout placement (always sits cleanly above active point without clipping or colliding with baseline pill)
  const calloutW = 172;
  const calloutH = 44;
  let calloutX = 0;
  let calloutY = 2;
  if (activePt) {
    calloutX = Math.min(
      TREND_VB_W - TREND_PAD.right - calloutW,
      Math.max(TREND_PAD.left + 2, activePt.x - calloutW / 2),
    );
    calloutY = Math.max(2, activePt.y - calloutH - 8);
  }

  // Position baseline label pill cleanly so it never collides with top line
  const baselinePillW = 92;
  const baselinePillH = 20;
  const baselinePillX = TREND_VB_W - TREND_PAD.right - baselinePillW - 4;
  const baselinePillY =
    y90 - TREND_PAD.top < 22 ? y90 + 5 : y90 - baselinePillH - 5;

  const colHitWidth =
    coords.length <= 1 ? TREND_PLOT_W : TREND_PLOT_W / (coords.length - 1);

  return (
    <div ref={boxRef} className="absolute inset-0">
    <svg
      viewBox={`0 0 ${TREND_VB_W} ${TREND_VB_H}`}
      preserveAspectRatio="none"
      className="block h-full w-full select-none overflow-visible"
      role="img"
      aria-label={`执行无错率趋势图，共 ${trend.length} 个实算分桶，${ERROR_FREE_BASELINE_PCT}% 为健康基线`}
      onMouseLeave={() => setHoveredIdx(null)}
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
          <stop offset="100%" stopColor="var(--brand)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={belowGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--danger)" stopOpacity="0.18" />
          <stop offset="100%" stopColor="var(--danger)" stopOpacity="0.03" />
        </linearGradient>
      </defs>

      {/* Horizontal subtle grid lines */}
      {ticks.map((pct) => {
        const y = rateToY(pct);
        return (
          <g key={pct}>
            <line
              x1={TREND_PAD.left}
              y1={y}
              x2={TREND_VB_W - TREND_PAD.right}
              y2={y}
              stroke="var(--ds-hairline)"
              strokeWidth="1"
              strokeOpacity="0.45"
              vectorEffect="non-scaling-stroke"
            />
            <text
              x={TREND_PAD.left - 8}
              y={y + 3.5}
              textAnchor="end"
              className="fill-ds-ink-faint text-[11px] tabular-nums"
            >
              {pct}%
            </text>
          </g>
        );
      })}

      {/* Dual-tone area + smooth curve split at 90% baseline */}
      {coords.length >= 2 && (
        <>
          <path
            className="chart-area-in"
            d={areaBaselinePath}
            fill={`url(#${aboveGradId})`}
            clipPath={`url(#${aboveClipId})`}
          />
          <path
            className="chart-area-in"
            d={areaBaselinePath}
            fill={`url(#${belowGradId})`}
            clipPath={`url(#${belowClipId})`}
          />
          <g className="chart-line-reveal">
            <path
              d={linePath}
              fill="none"
              stroke="var(--brand-cta-bg)"
              strokeWidth="2.25"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              clipPath={`url(#${aboveClipId})`}
            />
            <path
              d={linePath}
              fill="none"
              stroke="var(--danger)"
              strokeWidth="2.25"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              clipPath={`url(#${belowClipId})`}
            />
          </g>
        </>
      )}

      {/* 90% Health baseline */}
      <line
        x1={TREND_PAD.left}
        y1={y90}
        x2={TREND_VB_W - TREND_PAD.right}
        y2={y90}
        stroke="var(--ds-text-secondary)"
        strokeWidth="1.15"
        strokeOpacity="0.45"
        strokeDasharray="4 4"
        vectorEffect="non-scaling-stroke"
      />

      {/* Right-aligned baseline pill badge */}
      <g pointerEvents="none" className="chart-callout-in" style={{ animationDelay: "450ms" }}>
        <rect
          x={baselinePillX}
          y={baselinePillY}
          width={baselinePillW}
          height={baselinePillH}
          rx="4"
          fill="var(--ds-surface)"
          stroke="var(--ds-hairline)"
          strokeWidth="1"
        />
        <text
          x={baselinePillX + baselinePillW / 2}
          y={baselinePillY + 13.2}
          textAnchor="middle"
          className="fill-ds-ink-secondary text-[10.5px] font-medium tabular-nums"
        >
          健康基线 {ERROR_FREE_BASELINE_PCT}%
        </text>
      </g>

      {/* Active vertical drop line + hollow marker + callout card */}
      {activePt && (
        <g pointerEvents="none" className="chart-callout-in" style={{ animationDelay: "550ms" }}>
          <line
            x1={activePt.x}
            y1={activePt.y}
            x2={activePt.x}
            y2={baseY}
            stroke={activeHealthy ? "var(--brand-cta-bg)" : "var(--danger)"}
            strokeWidth="1"
            strokeOpacity="0.45"
            strokeDasharray="3 3"
            vectorEffect="non-scaling-stroke"
          />

          <circle
            cx={activePt.x}
            cy={activePt.y}
            r="4.5"
            fill="var(--ds-surface)"
            stroke={activeHealthy ? "var(--brand-cta-bg)" : "var(--danger)"}
            strokeWidth="2.2"
          />

          {/* Floating Callout Pill */}
          <g transform={`translate(${calloutX.toFixed(1)}, ${calloutY.toFixed(1)})`}>
            <rect
              x="0"
              y="0"
              width={calloutW}
              height={calloutH}
              rx="6"
              fill="var(--ds-surface)"
              stroke="var(--ds-hairline)"
              strokeWidth="1"
            />
            <text
              x={calloutW / 2}
              y="16"
              textAnchor="middle"
              className="fill-ds-ink text-[12px] font-semibold tabular-nums"
            >
              {hoveredIdx !== null ? "分桶" : "峰值"} · {activePt.rate.toFixed(1)}% 无错
            </text>
            <text
              x={calloutW / 2}
              y="36"
              textAnchor="middle"
              className="fill-ds-ink-secondary text-[10.5px] tabular-nums"
            >
              {activePt.label} · {activePt.failed} 故障
            </text>
          </g>
        </g>
      )}

      {/* Subtle fault markers for non-active buckets below baseline */}
      {coords.map((pt, idx) => {
        if (idx === activeIdx || pt.rate >= ERROR_FREE_BASELINE_PCT) {
          return null;
        }
        return (
          <circle
            key={`fault-dot-${pt.index}`}
            cx={pt.x}
            cy={pt.y}
            r="2.8"
            fill="var(--ds-surface)"
            stroke="var(--danger)"
            strokeWidth="1.6"
            pointerEvents="none"
          />
        );
      })}

      {/* X-Axis Labels */}
      {xLabelIndices.map((idx, pos) => {
        const pt = coords[idx];
        return (
          <text
            key={`x-${pt.index}`}
            x={pt.x}
            y={TREND_VB_H - 6}
            textAnchor={
              xLabelIndices.length === 1
                ? "middle"
                : pos === 0
                  ? "start"
                  : pos === xLabelIndices.length - 1
                    ? "end"
                    : "middle"
            }
            className="fill-ds-ink-faint text-[11px] tabular-nums"
          >
            {pt.label}
          </text>
        );
      })}

      {/* Interactive hover columns */}
      {coords.map((pt, idx) => (
        <rect
          key={`hit-${pt.index}`}
          x={Math.max(TREND_PAD.left, pt.x - colHitWidth / 2)}
          y={TREND_PAD.top}
          width={Math.max(12, colHitWidth)}
          height={TREND_PLOT_H}
          fill="transparent"
          onMouseEnter={() => setHoveredIdx(idx)}
        >
          <title>{`${pt.label} · 无错率 ${pt.rate.toFixed(1)}%（已完成 ${pt.completed} / 执行故障 ${pt.failed}）`}</title>
        </rect>
      ))}
    </svg>
    </div>
  );
}

interface DiagonalCapsuleBarProps {
  colorVar: string;
  stripeOpacity: number;
  widthPct: number;
  ariaLabel: string;
}

function DiagonalCapsuleBar({
  colorVar,
  stripeOpacity,
  widthPct,
  ariaLabel,
  delayMs = 0,
}: DiagonalCapsuleBarProps & { delayMs?: number }) {
  const grown = useArcGrow();
  const targetPct = widthPct > 0 ? Math.max(4, Math.min(100, widthPct)) : 0;
  const visualPct = grown ? targetPct : 0;

  return (
    <svg
      width="100%"
      height="9"
      className="block w-full overflow-hidden rounded-full bg-ds-surface-muted"
      role="img"
      aria-label={ariaLabel}
    >
      {/* Always mounted at 0 width: data arriving after mount must grow,
          not pop in at final width. CSS width (not the attribute) is what
          transitions. Zero-value bars get a one-time track sweep. */}
      <rect
        x="0"
        y="0"
        style={{
          width: `${visualPct.toFixed(2)}%`,
          transition: `width 1000ms var(--ease-out) ${delayMs}ms`,
        }}
        height="9"
        rx="4.5"
        ry="4.5"
        fill={colorVar}
        fillOpacity={Math.min(1, stripeOpacity + 0.05)}
      />
      {grown && targetPct === 0 && (
        <rect x="0" y="0" height="9" rx="4.5" className="chart-bar-sweep" fill={colorVar} fillOpacity={0.18} style={{ animationDelay: `${delayMs}ms` }} />
      )}
    </svg>
  );
}

interface InterceptVsFaultBarsProps {
  pendingCount: number;
  deniedCount: number;
  failedCount: number;
  unavailable?: boolean;
  loading?: boolean;
}

export function InterceptVsFaultBars({
  pendingCount,
  deniedCount,
  failedCount,
  unavailable = false,
  loading = false,
}: InterceptVsFaultBarsProps) {
  const interceptTotal = pendingCount + deniedCount;
  const maxBar = Math.max(pendingCount, deniedCount, failedCount, 1);

  return (
    <div className="space-y-3.5">
      {/* Group 1: Normal Security Intercepts */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12.5px] font-semibold text-caution-text">
            安全控制拦截（正常保护，非故障）
          </span>
          <span className="rounded bg-caution-soft px-2 py-0.5 text-[11px] font-semibold text-caution-text tabular-nums">
            共&nbsp;{unavailable ? "—" : interceptTotal}&nbsp;条
          </span>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-ds-ink-secondary">
              待人工审批{" "}
            </span>
            <span className="font-medium text-ds-ink tabular-nums">
              {unavailable ? "—" : `${pendingCount}\u00A0条`}
            </span>
          </div>
          <DiagonalCapsuleBar
            delayMs={0}
            colorVar="var(--brand)"
            stripeOpacity={0.85}
            widthPct={!unavailable && pendingCount > 0 ? (pendingCount / maxBar) * 100 : 0}
            ariaLabel={
              unavailable
                ? "待人工审批条形图：数据暂不可用"
                : `待人工审批条形图：共 ${pendingCount} 条`
            }
          />
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-ds-ink-secondary">
              策略 / 急停拒绝{" "}
            </span>
            <span className="font-medium text-ds-ink tabular-nums">
              {unavailable ? "—" : `${deniedCount}\u00A0条`}
            </span>
          </div>
          <DiagonalCapsuleBar
            delayMs={110}
            colorVar="var(--chart-sec-fill)"
            stripeOpacity={0.9}
            widthPct={!unavailable && deniedCount > 0 ? (deniedCount / maxBar) * 100 : 0}
            ariaLabel={
              unavailable
                ? "策略或急停拒绝条形图：数据暂不可用"
                : `策略或急停拒绝条形图：共 ${deniedCount} 条`
            }
          />
        </div>
      </div>

      {/* Group 2: Real Execution Faults */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12.5px] font-semibold text-danger-text">
            执行故障（需排查）
          </span>
          <span className="rounded bg-danger-soft px-2 py-0.5 text-[11px] font-semibold text-danger-text tabular-nums">
            共&nbsp;{unavailable ? "—" : failedCount}&nbsp;条
          </span>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-ds-ink-secondary">
              执行异常 / 超时{" "}
            </span>
            <span
              className={cn(
                "font-medium tabular-nums",
                !unavailable && failedCount > 0 ? "text-danger" : "text-ds-ink",
              )}
            >
              {unavailable ? "—" : `${failedCount}\u00A0条`}
            </span>
          </div>
          <DiagonalCapsuleBar
            delayMs={220}
            colorVar="var(--danger)"
            stripeOpacity={0.92}
            widthPct={!unavailable && failedCount > 0 ? (failedCount / maxBar) * 100 : 0}
            ariaLabel={
              unavailable
                ? "执行故障条形图：数据暂不可用"
                : `执行故障条形图：共 ${failedCount} 条`
            }
          />
        </div>

        {unavailable && (
          <p className="text-[11px] text-ds-ink-faint">
            {loading
              ? "正在加载拦截与故障状态..."
              : "审计与审批数据暂不可用，暂无法判定拦截与故障状态。"}
          </p>
        )}
      </div>
    </div>
  );
}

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
      className="grid grid-cols-[repeat(24,minmax(0,1fr))] gap-1"
      role="img"
      aria-label={`插件 ${pluginId} 近 ${ticks.length} 次健康刻度，窗口内共 ${traceCount} 次调用`}
    >
      {ticks.map((tick, tickIdx) =>
        tick.kind === "empty" ? (
          <span
            key={`empty-${tick.slotIndex}`}
            className="chart-slot-in h-3.5 rounded bg-ds-surface-muted"
            style={{ animationDelay: `${tickIdx * 22}ms` }}
          />
        ) : (
          <span
            key={tick.traceId}
            title={`${tick.traceId.slice(0, 8)} · ${CATEGORY_META[tick.category].label} · ${tick.toolName ?? tick.action}`}
            style={{ animationDelay: `${tickIdx * 22}ms` }}
            className={cn(
              "chart-slot-in h-3.5 rounded transition-[opacity,transform] hover:scale-y-125 duration-300 ease-[var(--ease-out)]",
              CATEGORY_META[tick.category].slotClass,
            )}
          />
        ),
      )}
    </div>
  );
}

interface InvocationWaveformChartProps {
  timeline: TimelineMetrics;
}

const WAVE_FALLBACK_W = 380;
const WAVE_FALLBACK_H = 122;

export function InvocationWaveformChart({ timeline }: InvocationWaveformChartProps) {
  const { ref: boxRef, size } = useMeasuredSize(WAVE_FALLBACK_W, WAVE_FALLBACK_H);
  const WAVE_VB_W = size.w;
  const WAVE_VB_H = size.h;
  const WAVE_PAD = { left: 28, right: 12, top: 30, bottom: 22 };
  const WAVE_PLOT_W = Math.max(60, WAVE_VB_W - WAVE_PAD.left - WAVE_PAD.right);
  const WAVE_PLOT_H = Math.max(40, WAVE_VB_H - WAVE_PAD.top - WAVE_PAD.bottom);
  const rawId = sanitizeSvgId(useId());
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const waveGradId = `wave-grad-${rawId}`;
  const { buckets, peakCount } = timeline;

  const yMax = Math.max(peakCount, 2);
  const yMid = Math.round(yMax / 2);
  const baseY = WAVE_PAD.top + WAVE_PLOT_H;

  const coords = buckets.map((bucket, idx) => {
    const x =
      buckets.length === 1
        ? WAVE_PAD.left + WAVE_PLOT_W / 2
        : WAVE_PAD.left + (idx / (buckets.length - 1)) * WAVE_PLOT_W;
    const y = baseY - (bucket.count / yMax) * WAVE_PLOT_H;
    return { ...bucket, x, y };
  });

  const linePath = buildMonotoneSmoothPath(coords);
  const areaPath = buildClosedAreaPath(linePath, coords, baseY);

  let peakIdx = 0;
  for (let i = 1; i < coords.length; i += 1) {
    if (coords[i].count > coords[peakIdx].count) {
      peakIdx = i;
    }
  }

  const activeIdx =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < coords.length
      ? hoveredIdx
      : coords.length > 0
        ? peakIdx
        : -1;
  const activePt = activeIdx >= 0 ? coords[activeIdx] : null;
  const lastPt = coords.length > 0 ? coords[coords.length - 1] : null;

  const xLabelIndices = pickEvenlySpacedIndices(coords.length, 4);
  const colHitWidth =
    coords.length <= 1 ? WAVE_PLOT_W : WAVE_PLOT_W / (coords.length - 1);

  const badgeText = activePt
    ? hoveredIdx !== null
      ? `${activePt.count} 条/桶`
      : `峰值 ${activePt.count} 条/桶`
    : "";
  const badgeW = Math.max(84, Math.ceil(estimateTextWidthPx(badgeText, 11)) + 22);
  const badgeH = 22;
  const badgeX = activePt
    ? Math.min(
        WAVE_VB_W - WAVE_PAD.right - badgeW,
        Math.max(WAVE_PAD.left + 14, activePt.x - badgeW / 2),
      )
    : 0;
  const badgeY = activePt ? Math.max(2, activePt.y - badgeH - 8) : 2;

  const yTicks = yMid > 0 && yMid < yMax ? [yMax, yMid, 0] : [yMax, 0];

  return (
    <div ref={boxRef} className="absolute inset-0">
    <svg
      viewBox={`0 0 ${WAVE_VB_W} ${WAVE_VB_H}`}
      preserveAspectRatio="none"
      className="block h-full w-full select-none overflow-visible"
      role="img"
      aria-label={`近期调用时间分布波形图，共 ${buckets.length} 个时间分桶，峰值 ${peakCount} 次`}
      onMouseLeave={() => setHoveredIdx(null)}
    >
      <defs>
        <linearGradient id={waveGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--brand)" stopOpacity="0.28" />
          <stop offset="100%" stopColor="var(--brand)" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Horizontal gridlines */}
      {yTicks.map((val) => {
        const y = baseY - (val / yMax) * WAVE_PLOT_H;
        return (
          <g key={val}>
            <line
              x1={WAVE_PAD.left}
              y1={y}
              x2={WAVE_VB_W - WAVE_PAD.right}
              y2={y}
              stroke="var(--ds-hairline)"
              strokeWidth="1"
              strokeOpacity="0.45"
              vectorEffect="non-scaling-stroke"
            />
            <text
              x={WAVE_PAD.left - 6}
              y={y + 3.5}
              textAnchor="end"
              className="fill-ds-ink-faint text-[10.5px] tabular-nums"
            >
              {val}
            </text>
          </g>
        );
      })}

      {/* Smooth area & curve */}
      {coords.length >= 2 && (
        <>
          <path className="chart-area-in" d={areaPath} fill={`url(#${waveGradId})`} />
          <g className="chart-line-reveal">
            <path
            d={linePath}
            fill="none"
            stroke="var(--brand-cta-bg)"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            />
          </g>
        </>
      )}

      {coords.length === 1 && (
        <line
          x1={coords[0].x}
          y1={coords[0].y}
          x2={coords[0].x}
          y2={baseY}
          stroke="var(--brand-cta-bg)"
          strokeWidth="2.25"
          vectorEffect="non-scaling-stroke"
        />
      )}

      {/* Active peak/hover drop-line, marker, and pill */}
      {activePt && (
        <g pointerEvents="none" className="chart-callout-in" style={{ animationDelay: "550ms" }}>
          <line
            x1={activePt.x}
            y1={activePt.y}
            x2={activePt.x}
            y2={baseY}
            stroke="var(--brand-cta-bg)"
            strokeWidth="1"
            strokeOpacity="0.55"
            strokeDasharray="3 3"
            vectorEffect="non-scaling-stroke"
          />
          <circle
            cx={activePt.x}
            cy={activePt.y}
            r="3.8"
            fill="var(--ds-surface)"
            stroke="var(--brand-cta-bg)"
            strokeWidth="2"
          />
          <g transform={`translate(${badgeX.toFixed(1)}, ${badgeY.toFixed(1)})`}>
            <rect
              x="0"
              y="0"
              width={badgeW}
              height={badgeH}
              rx="10"
              fill="var(--ds-surface)"
              stroke="var(--ds-hairline)"
              strokeWidth="1"
            />
            <text
              x={badgeW / 2}
              y="14.5"
              textAnchor="middle"
              className="fill-ds-ink text-[11px] font-semibold tabular-nums"
            >
              {badgeText}
            </text>
          </g>
        </g>
      )}

      {/* Latest endpoint dot */}
      {lastPt && lastPt !== activePt && (
        <circle
          cx={lastPt.x}
          cy={lastPt.y}
          r="3.2"
          fill="var(--brand-cta-bg)"
          stroke="var(--ds-surface)"
          strokeWidth="1.4"
          pointerEvents="none"
        />
      )}

      {/* X-axis timestamps */}
      {xLabelIndices.map((idx, pos) => {
        const pt = coords[idx];
        return (
          <text
            key={`wx-${pt.index}`}
            x={pt.x}
            y={WAVE_VB_H - 5}
            textAnchor={
              xLabelIndices.length === 1
                ? "middle"
                : pos === 0
                  ? "start"
                  : pos === xLabelIndices.length - 1
                    ? "end"
                    : "middle"
            }
            className="fill-ds-ink-faint text-[10.5px] tabular-nums"
          >
            {pt.label}
          </text>
        );
      })}

      {/* Hover hit targets */}
      {coords.map((pt, idx) => (
        <rect
          key={`whit-${pt.index}`}
          x={Math.max(WAVE_PAD.left, pt.x - colHitWidth / 2)}
          y={WAVE_PAD.top}
          width={Math.max(12, colHitWidth)}
          height={WAVE_PLOT_H}
          fill="transparent"
          onMouseEnter={() => setHoveredIdx(idx)}
        >
          <title>{`${pt.label} · ${pt.count} 次调用`}</title>
        </rect>
      ))}
    </svg>
    </div>
  );
}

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
      className="grid grid-cols-12 gap-1.5 sm:grid-cols-[repeat(24,minmax(0,1fr))]"
      role="group"
      aria-label={`近 ${slots.length} 次执行状态矩阵`}
    >
      {slots.map((slot, slotIdx) => {
        if (slot.kind === "empty") {
          return (
            <button
              key={`empty-${slot.slotIndex}`}
              type="button"
              disabled
              aria-label={`空槽位 #${slot.slotIndex + 1}（尚无执行记录）`}
              style={{ animationDelay: `${(slotIdx % 24) * 16 + Math.floor(slotIdx / 24) * 60}ms` }}
              className="chart-slot-in h-5 w-full cursor-default rounded-md bg-ds-surface-muted 2xl:h-7"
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
            style={{ animationDelay: `${(slotIdx % 24) * 16 + Math.floor(slotIdx / 24) * 60}ms` }}
            className={cn(
              "chart-slot-in h-5 w-full cursor-pointer rounded-md border 2xl:h-7 transition-[background-color,border-color,opacity,transform] duration-200 ease-[var(--ease-out)] hover:scale-y-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface",
              CATEGORY_META[slot.category].slotClass,
            )}
          />
        );
      })}
    </div>
  );
}
