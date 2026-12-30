import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildOverviewMetrics,
  durationParts,
  formatDurationMs,
} from "../src/lib/overviewMetrics.ts";

function makeTrace(overrides = {}) {
  return {
    trace_id: "trace-1",
    span_count: 3,
    planes: ["decision", "control", "execution"],
    actor_ids: ["human:admin"],
    actions: ["intent.submit", "policy.evaluate", "tool.execute"],
    plugin_id: "demo-ops",
    tool_name: "ping_asset",
    skill_id: null,
    latest_status: "COMPLETED",
    has_denied_or_failed: false,
    started_at: "2026-12-25T10:00:00.000Z",
    ended_at: "2026-12-25T10:00:00.120Z",
    ...overrides,
  };
}

function makeApproval(overrides = {}) {
  return {
    id: "appr-1",
    trace_id: "trace-pending",
    intent_id: "intent-1",
    intent_sha256: "a".repeat(64),
    actor_id: "human:operator",
    plugin_id: "demo-ops",
    tool_name: "restart_demo_service",
    arguments: { service_name: "nvr-gateway" },
    risk_level: "write_confirm",
    risk_summary: "Advisory risk summary",
    status: "PENDING",
    approved_by: null,
    reject_reason: null,
    window_start: null,
    window_end: null,
    expires_at: "2026-12-25T11:00:00.000Z",
    created_at: "2026-12-25T10:00:00.000Z",
    updated_at: "2026-12-25T10:00:00.000Z",
    ...overrides,
  };
}

const SAMPLE_PLUGINS = [
  {
    id: "demo-ops",
    name: "Demo Ops 验证插件",
    version: "0.1.0",
    description: "M0 最小验证插件",
    sha256: "f".repeat(64),
    verified: true,
    permissions: { network: [], secrets: ["demo_*"], write_ops: true },
    tools: [
      {
        name: "ping_asset",
        entrypoint: "tools.demo:ping_asset",
        risk_level: "read",
        timeout_sec: 10,
      },
      {
        name: "restart_demo_service",
        entrypoint: "tools.demo:restart_demo_service",
        risk_level: "write_confirm",
        timeout_sec: 15,
      },
    ],
  },
];

const SAMPLE_SKILLS = [
  {
    skill_id: "demo-ops-guide",
    name: "Demo Ops Guide",
    description: "Guide",
    tags: [],
    role: "executor",
    source: "project",
    plugin_id: null,
  },
  {
    skill_id: "risk-reviewer",
    name: "Risk Reviewer",
    description: "Review",
    tags: [],
    role: "approver",
    source: "plugin",
    plugin_id: "demo-ops",
  },
];

describe("formatDurationMs", () => {
  it("formats null, milliseconds, seconds, and minutes cleanly", () => {
    assert.equal(formatDurationMs(null), "—");
    assert.equal(formatDurationMs(42.4), "42ms");
    assert.equal(formatDurationMs(1250), "1.25s");
    assert.equal(formatDurationMs(90_000), "1.5m");
  });
});

describe("durationParts", () => {
  it("mirrors formatDurationMs without thousands grouping", () => {
    assert.equal(durationParts(null), null);
    assert.deepEqual(durationParts(42.4), { value: 42, suffix: "ms", digits: 0 });
    // 999.6 rounds to 1000 and must render "1000ms", never "1,000ms"
    // (NumberFlow is always passed useGrouping: false in the page).
    assert.deepEqual(durationParts(999.6), { value: 1000, suffix: "ms", digits: 0 });
    assert.equal(formatDurationMs(999.6), "1000ms");
    assert.deepEqual(durationParts(1250), { value: 1.25, suffix: "s", digits: 2 });
    assert.deepEqual(durationParts(90_000), { value: 1.5, suffix: "m", digits: 1 });
  });
});

describe("buildOverviewMetrics — empty state", () => {
  it("returns zero counts, null rates/durations, empty curves, and 48 empty matrix slots with zero NaN", () => {
    const metrics = buildOverviewMetrics({
      traces: [],
      auditTotal: 0,
      approvals: [],
      plugins: SAMPLE_PLUGINS,
      skills: SAMPLE_SKILLS,
    });

    assert.equal(metrics.windowTotal, 0);
    assert.equal(metrics.auditTotal, 0);
    assert.equal(metrics.counts.completed, 0);
    assert.equal(metrics.counts.started, 0);
    assert.equal(metrics.counts.pending, 0);
    assert.equal(metrics.counts.denied, 0);
    assert.equal(metrics.counts.failed, 0);
    assert.equal(metrics.counts.securityIntercept, 0);

    assert.equal(metrics.errorFree.rate, null);
    assert.equal(metrics.errorFree.completed, 0);
    assert.equal(metrics.errorFree.failed, 0);
    assert.equal(metrics.errorFree.denominator, 0);
    assert.deepEqual(metrics.errorFree.trend, []);

    assert.equal(metrics.duration.avgMs, null);
    assert.equal(metrics.duration.minMs, null);
    assert.equal(metrics.duration.maxMs, null);

    assert.deepEqual(metrics.timeline.buckets, []);
    assert.equal(metrics.timeline.peakCount, 0);

    assert.equal(metrics.statusMatrix.length, 48);
    assert.equal(
      metrics.statusMatrix.every((slot) => slot.kind === "empty"),
      true,
    );

    assert.equal(metrics.plugins[0].version, "0.1.0");
    assert.deepEqual(metrics.plugins[0].toolNames, ["ping_asset", "restart_demo_service"]);
    assert.equal(metrics.plugins[0].errorFreeRate, null);
    assert.equal(metrics.plugins[0].recentTicks.length, 24);
    assert.equal(
      metrics.plugins[0].recentTicks.every((tick) => tick.kind === "empty"),
      true,
    );
    assert.deepEqual(metrics.skillsByRole, {
      executor: 1,
      approver: 1,
      verifier: 0,
      total: 2,
    });
  });
});

describe("buildOverviewMetrics — cross-classification, identity & error-free formula", () => {
  it("cross-classifies PENDING approvals by trace_id with strict precedence and excludes DENIED from error-free rate", () => {
    const traces = [
      makeTrace({
        trace_id: "t-ok-1",
        latest_status: "COMPLETED",
        started_at: "2026-12-25T10:00:00.000Z",
        ended_at: "2026-12-25T10:00:00.100Z",
      }),
      makeTrace({
        trace_id: "t-ok-2",
        latest_status: "COMPLETED",
        started_at: "2026-12-25T10:01:00.000Z",
        ended_at: "2026-12-25T10:01:00.300Z",
      }),
      makeTrace({
        trace_id: "t-pending-1",
        planes: ["decision", "control"],
        latest_status: "COMPLETED",
        started_at: "2026-12-25T10:02:00.000Z",
        ended_at: "2026-12-25T10:02:00.200Z",
      }),
      makeTrace({
        trace_id: "t-denied-1",
        planes: ["decision", "control"],
        latest_status: "DENIED",
        has_denied_or_failed: true,
        started_at: "2026-12-25T10:03:00.000Z",
        ended_at: "2026-12-25T10:03:00.050Z",
      }),
      makeTrace({
        trace_id: "t-failed-1",
        latest_status: "FAILED",
        has_denied_or_failed: true,
        started_at: "2026-12-25T10:04:00.000Z",
        ended_at: "2026-12-25T10:04:00.550Z",
      }),
      makeTrace({
        trace_id: "t-started-1",
        planes: ["decision"],
        latest_status: "STARTED",
        started_at: "2026-12-25T10:05:00.000Z",
        ended_at: "2026-12-25T10:05:00.000Z",
      }),
    ];

    const approvals = [
      makeApproval({ id: "a-1", trace_id: "t-pending-1", status: "PENDING" }),
      makeApproval({ id: "a-2", trace_id: "t-ok-2", status: "TOKEN_ISSUED" }),
      makeApproval({ id: "a-3", trace_id: "t-old-rej", status: "REJECTED" }),
      makeApproval({ id: "a-4", trace_id: "t-old-exp", status: "EXPIRED" }),
      makeApproval({ id: "a-5", trace_id: "t-failed-1", status: "PENDING" }),
      makeApproval({ id: "a-6", trace_id: "t-locked-approved", status: "APPROVED" }),
      makeApproval({ id: "a-7", trace_id: "t-locked-revoked", status: "REVOKED" }),
    ];

    const metrics = buildOverviewMetrics({
      traces,
      auditTotal: 42,
      approvals,
      plugins: SAMPLE_PLUGINS,
      skills: SAMPLE_SKILLS,
    });

    assert.equal(metrics.windowTotal, 6);
    assert.equal(metrics.auditTotal, 42);
    assert.equal(metrics.counts.completed, 2);
    assert.equal(metrics.counts.pending, 1);
    assert.equal(metrics.counts.denied, 1);
    assert.equal(metrics.counts.failed, 1);
    assert.equal(metrics.counts.started, 1);
    assert.equal(metrics.counts.securityIntercept, 2);

    assert.equal(
      metrics.counts.completed +
        metrics.counts.started +
        metrics.counts.securityIntercept +
        metrics.counts.failed,
      metrics.windowTotal,
    );

    assert.equal(metrics.errorFree.completed, 2);
    assert.equal(metrics.errorFree.failed, 1);
    assert.equal(metrics.errorFree.denominator, 3);
    assert.ok(metrics.errorFree.rate !== null);
    assert.ok(Math.abs(metrics.errorFree.rate - (2 / 3) * 100) < 0.001);

    const trendCompleted = metrics.errorFree.trend.reduce((sum, p) => sum + p.completed, 0);
    const trendFailed = metrics.errorFree.trend.reduce((sum, p) => sum + p.failed, 0);
    assert.equal(trendCompleted, 2);
    assert.equal(trendFailed, 1);

    assert.equal(metrics.duration.avgMs, 200);
    assert.equal(metrics.duration.minMs, 0);
    assert.equal(metrics.duration.maxMs, 550);

    assert.equal(metrics.planeCoverage.decision, 6);
    assert.equal(metrics.planeCoverage.control, 5);
    assert.equal(metrics.planeCoverage.execution, 3);
    assert.equal(metrics.planeCoverage.allThree, 3);

    assert.equal(metrics.approvalStats.pending, 2);
    assert.equal(metrics.approvalStats.approved, 1);
    assert.equal(metrics.approvalStats.tokenIssued, 1);
    assert.equal(metrics.approvalStats.rejected, 1);
    assert.equal(metrics.approvalStats.expired, 1);
    assert.equal(metrics.approvalStats.revoked, 1);
  });

  it("keeps error-free rate null when only DENIED or PENDING traces exist", () => {
    const metrics = buildOverviewMetrics({
      traces: [
        makeTrace({ trace_id: "t-d1", latest_status: "DENIED" }),
        makeTrace({ trace_id: "t-p1", latest_status: "COMPLETED" }),
      ],
      auditTotal: 2,
      approvals: [makeApproval({ id: "a-p1", trace_id: "t-p1", status: "PENDING" })],
      plugins: [],
      skills: [],
    });

    assert.equal(metrics.counts.securityIntercept, 2);
    assert.equal(metrics.errorFree.rate, null);
    assert.deepEqual(metrics.errorFree.trend, []);
  });
});

describe("buildOverviewMetrics — sparse data, identical timestamps & 48-slot matrix", () => {
  it("handles 1-5 sparse traces and identical timestamps without NaN or zero-division", () => {
    const single = buildOverviewMetrics({
      traces: [
        makeTrace({
          trace_id: "t-only",
          started_at: "2026-12-25T10:00:00.000Z",
          ended_at: "2026-12-25T10:00:00.040Z",
        }),
      ],
      auditTotal: 1,
      approvals: [],
      plugins: SAMPLE_PLUGINS,
      skills: [],
    });

    assert.equal(single.errorFree.rate, 100);
    assert.equal(single.errorFree.trend.length, 1);
    assert.equal(Number.isNaN(single.errorFree.trend[0].rate), false);
    assert.equal(single.timeline.buckets.length, 1);
    assert.equal(single.timeline.buckets[0].count, 1);
    assert.equal(single.timeline.peakCount, 1);

    const sameTime = buildOverviewMetrics({
      traces: [
        makeTrace({ trace_id: "t-s1", started_at: "2026-12-25T10:00:00.000Z", ended_at: "2026-12-25T10:00:00.010Z" }),
        makeTrace({ trace_id: "t-s2", started_at: "2026-12-25T10:00:00.000Z", ended_at: "2026-12-25T10:00:00.020Z" }),
        makeTrace({ trace_id: "t-s3", started_at: "2026-12-25T10:00:00.000Z", ended_at: "2026-12-25T10:00:00.030Z" }),
      ],
      auditTotal: 3,
      approvals: [],
      plugins: SAMPLE_PLUGINS,
      skills: [],
    });

    assert.equal(sameTime.timeline.buckets.length, 1);
    assert.equal(sameTime.timeline.buckets[0].count, 3);
    assert.equal(sameTime.errorFree.trend.length, 3);
    assert.equal(
      sameTime.errorFree.trend.every((p) => Number.isFinite(p.rate)),
      true,
    );
  });

  it("caps status matrix at newest 48 traces and pads sparse histories to exact 48 slots", () => {
    const sixtyTraces = Array.from({ length: 60 }, (_, i) => {
      const minute = String(i).padStart(2, "0");
      return makeTrace({
        trace_id: `t-${String(i + 1).padStart(2, "0")}`,
        latest_status: i === 59 ? "FAILED" : "COMPLETED",
        started_at: `2026-12-25T10:${minute}:00.000Z`,
        ended_at: `2026-12-25T10:${minute}:00.100Z`,
      });
    });

    const full = buildOverviewMetrics({
      traces: sixtyTraces,
      auditTotal: 60,
      approvals: [],
      plugins: SAMPLE_PLUGINS,
      skills: [],
    });

    assert.equal(full.statusMatrix.length, 48);
    assert.equal(full.statusMatrix.every((s) => s.kind === "trace"), true);
    assert.equal(full.statusMatrix[0].traceId, "t-13");
    assert.equal(full.statusMatrix[47].traceId, "t-60");
    assert.equal(full.statusMatrix[47].category, "FAILED");

    assert.equal(full.plugins[0].recentTicks.length, 24);
    assert.equal(full.plugins[0].recentTicks[0].traceId, "t-37");
    assert.equal(full.plugins[0].recentTicks[23].traceId, "t-60");

    const sparse = buildOverviewMetrics({
      traces: sixtyTraces.slice(0, 5),
      auditTotal: 5,
      approvals: [],
      plugins: SAMPLE_PLUGINS,
      skills: [],
    });

    assert.equal(sparse.statusMatrix.length, 48);
    assert.equal(sparse.statusMatrix.filter((s) => s.kind === "trace").length, 5);
    assert.equal(sparse.statusMatrix.filter((s) => s.kind === "empty").length, 43);
    assert.equal(sparse.statusMatrix[0].traceId, "t-01");
    assert.equal(sparse.statusMatrix[4].traceId, "t-05");
    assert.equal(sparse.statusMatrix[5].kind, "empty");

    const timelineSum = full.timeline.buckets.reduce((sum, b) => sum + b.count, 0);
    assert.equal(timelineSum, 60);
  });

  it("sorts newest-first API responses chronologically and clamps skewed or invalid timestamps safely", () => {
    const newestFirst = [
      makeTrace({
        trace_id: "t-newest",
        started_at: "2026-12-25T10:10:00.000Z",
        ended_at: "2026-12-25T10:09:59.000Z",
      }),
      makeTrace({
        trace_id: "t-oldest",
        started_at: "2026-12-25T10:00:00.000Z",
        ended_at: "2026-12-25T10:00:00.200Z",
      }),
      makeTrace({
        trace_id: "t-invalid-ts",
        started_at: "not-a-timestamp",
        ended_at: "not-a-timestamp",
      }),
    ];

    const metrics = buildOverviewMetrics({
      traces: newestFirst,
      auditTotal: 3,
      approvals: [],
      plugins: [],
      skills: [],
    });

    assert.equal(metrics.statusMatrix[0].traceId, "t-oldest");
    assert.equal(metrics.statusMatrix[1].traceId, "t-newest");
    assert.equal(metrics.statusMatrix[2].traceId, "t-invalid-ts");
    assert.equal(metrics.duration.sampleCount, 2);
    assert.equal(metrics.duration.avgMs, 100);
    assert.equal(metrics.duration.minMs, 0);
    assert.equal(metrics.duration.maxMs, 200);
    assert.equal(metrics.timeline.buckets.reduce((s, b) => s + b.count, 0), 2);
  });

  it("preserves oldest-to-newest order on tied timestamps from newest-first API responses", () => {
    const tiedTimestamp = "2026-12-25T10:00:00.000Z";
    const fiftyNewestFirst = Array.from({ length: 50 }, (_, idx) => {
      const seq = 50 - idx;
      return makeTrace({
        trace_id: idx === 0 ? "t-newest-50" : `t-${String(seq).padStart(2, "0")}`,
        started_at: tiedTimestamp,
        ended_at: "2026-12-25T10:00:00.050Z",
      });
    });

    const fiftyMetrics = buildOverviewMetrics({
      traces: fiftyNewestFirst,
      auditTotal: 50,
      approvals: [],
      plugins: [],
      skills: [],
    });

    assert.equal(fiftyMetrics.statusMatrix.length, 48);
    assert.equal(fiftyMetrics.statusMatrix[0].kind, "trace");
    assert.equal(fiftyMetrics.statusMatrix[47].kind, "trace");
    assert.equal(fiftyMetrics.statusMatrix[0].traceId, "t-03");
    assert.equal(fiftyMetrics.statusMatrix[47].traceId, "t-newest-50");

    const tiedPairMetrics = buildOverviewMetrics({
      traces: [
        makeTrace({
          trace_id: "t-newer-fail",
          latest_status: "FAILED",
          has_denied_or_failed: true,
          started_at: tiedTimestamp,
          ended_at: "2026-12-25T10:00:00.050Z",
        }),
        makeTrace({
          trace_id: "t-older-ok",
          latest_status: "COMPLETED",
          started_at: tiedTimestamp,
          ended_at: "2026-12-25T10:00:00.050Z",
        }),
      ],
      auditTotal: 2,
      approvals: [],
      plugins: [],
      skills: [],
    });

    assert.deepEqual(
      tiedPairMetrics.statusMatrix.slice(0, 2).map((s) => (s.kind === "trace" ? s.traceId : null)),
      ["t-older-ok", "t-newer-fail"],
    );
    assert.deepEqual(
      tiedPairMetrics.errorFree.trend.map((p) => p.rate),
      [100, 0],
    );
  });
});
