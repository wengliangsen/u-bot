import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError, fetchAuditTraceDetail } from "../src/api/client.ts";
import {
  AUDIT_PLANE_FILTER_OPTIONS,
  AUDIT_STATUS_FILTER_OPTIONS,
  buildAuditFilterKey,
  buildAuditListKey,
  buildAuditSearchParams,
  computeSpanDeltaMs,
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
  buildTraceTimeline,
  isSpanStillRunning,
  summarizeTraceOutcome,
} from "../src/lib/auditTraces.ts";

describe("AUDIT_PLANE_FILTER_OPTIONS & AUDIT_STATUS_FILTER_OPTIONS", () => {
  it("exposes ALL plus the three separation-of-powers planes and four audit statuses", () => {
    assert.deepEqual(
      AUDIT_PLANE_FILTER_OPTIONS.map((o) => o.value),
      ["ALL", "decision", "control", "execution"],
    );
    assert.deepEqual(
      AUDIT_STATUS_FILTER_OPTIONS.map((o) => o.value),
      ["ALL", "COMPLETED", "STARTED", "DENIED", "FAILED"],
    );
  });

  it("maps ALL to undefined and concrete filter values to API query params", () => {
    assert.equal(planeFilterToApi("ALL"), undefined);
    assert.equal(planeFilterToApi("decision"), "decision");
    assert.equal(planeFilterToApi("control"), "control");
    assert.equal(planeFilterToApi("execution"), "execution");

    assert.equal(statusFilterToApi("ALL"), undefined);
    assert.equal(statusFilterToApi("COMPLETED"), "COMPLETED");
    assert.equal(statusFilterToApi("STARTED"), "STARTED");
    assert.equal(statusFilterToApi("DENIED"), "DENIED");
    assert.equal(statusFilterToApi("FAILED"), "FAILED");
  });
});

describe("URL search param parsing & bidirectional sync", () => {
  it("parses valid status query params (case-insensitive) and safely falls back to ALL", () => {
    assert.equal(parseAuditStatusParam("FAILED"), "FAILED");
    assert.equal(parseAuditStatusParam("failed"), "FAILED");
    assert.equal(parseAuditStatusParam("  denied  "), "DENIED");
    assert.equal(parseAuditStatusParam("COMPLETED"), "COMPLETED");
    assert.equal(parseAuditStatusParam("STARTED"), "STARTED");
    assert.equal(parseAuditStatusParam(null), "ALL");
    assert.equal(parseAuditStatusParam(""), "ALL");
    assert.equal(parseAuditStatusParam("UNKNOWN_STATUS"), "ALL");
  });

  it("trims trace_id query params and normalizes blank values to null", () => {
    assert.equal(parseTraceIdParam("trace-123"), "trace-123");
    assert.equal(parseTraceIdParam("  trace-abc  "), "trace-abc");
    assert.equal(parseTraceIdParam("   "), null);
    assert.equal(parseTraceIdParam(null), null);
  });

  it("preserves status when opening or closing trace_id drawer and preserves trace_id when changing status", () => {
    const initial = new URLSearchParams("status=FAILED");

    const opened = buildAuditSearchParams(initial, { traceId: "trace-999" });
    assert.equal(opened.get("status"), "FAILED");
    assert.equal(opened.get("trace_id"), "trace-999");

    const switchedTrace = buildAuditSearchParams(opened, { traceId: "  trace-888  " });
    assert.equal(switchedTrace.get("status"), "FAILED");
    assert.equal(switchedTrace.get("trace_id"), "trace-888");

    const closed = buildAuditSearchParams(switchedTrace, { traceId: null });
    assert.equal(closed.get("status"), "FAILED");
    assert.equal(closed.has("trace_id"), false);

    const clearedStatus = buildAuditSearchParams(opened, { status: "ALL" });
    assert.equal(clearedStatus.has("status"), false);
    assert.equal(clearedStatus.get("trace_id"), "trace-999");
  });

  it("does not mutate the input URLSearchParams instance", () => {
    const original = new URLSearchParams("status=FAILED&trace_id=abc");
    const updated = buildAuditSearchParams(original, { traceId: null });
    assert.equal(original.get("trace_id"), "abc");
    assert.equal(updated.has("trace_id"), false);
  });
});

describe("getAuditPlaneMeta & getAuditStatusMeta", () => {
  it("returns distinct metadata for all three architectural planes", () => {
    assert.equal(getAuditPlaneMeta("decision").shortLabel, "决策");
    assert.equal(getAuditPlaneMeta("decision").label, "决策层");
    assert.equal(getAuditPlaneMeta("control").label, "安全控制层");
    assert.equal(getAuditPlaneMeta("execution").shortLabel, "执行");
    assert.equal(getAuditPlaneMeta("control").badgeVariant, "caution");
    assert.equal(getAuditPlaneMeta("execution").badgeVariant, "brand");
  });

  it("locks FAILED to danger red and separates DENIED security blocks as caution", () => {
    assert.equal(getAuditStatusMeta("COMPLETED").badgeVariant, "safe");
    assert.equal(getAuditStatusMeta("STARTED").badgeVariant, "brand");
    assert.equal(getAuditStatusMeta("DENIED").badgeVariant, "caution");
    assert.equal(getAuditStatusMeta("FAILED").badgeVariant, "danger");
    assert.equal(getAuditStatusMeta("COMPLETED").label, "已完成");
    assert.equal(getAuditStatusMeta("STARTED").label, "进行中");
    assert.equal(getAuditStatusMeta("DENIED").label, "安全拦截");
    assert.equal(getAuditStatusMeta("FAILED").label, "执行故障");
  });
});

describe("timestamp, duration, span delta & pagination helpers", () => {
  it("formats durations cleanly in ms or seconds and handles invalid dates", () => {
    assert.equal(
      formatAuditDurationMs("2026-12-26T08:00:00.000Z", "2026-12-26T08:00:00.245Z"),
      "245ms",
    );
    assert.equal(
      formatAuditDurationMs("2026-12-26T08:00:00.000Z", "2026-12-26T08:00:01.500Z"),
      "1.50s",
    );
    assert.equal(
      formatAuditDurationMs("2026-12-26T08:00:02.000Z", "2026-12-26T08:00:01.000Z"),
      "0ms",
    );
    assert.equal(formatAuditDurationMs("invalid", "2026-12-26T08:00:01.000Z"), "—");
  });

  it("computes inter-span delta strings and returns null for first span or invalid inputs", () => {
    assert.equal(computeSpanDeltaMs(null, "2026-12-26T08:00:00.100Z"), null);
    assert.equal(
      computeSpanDeltaMs("2026-12-26T08:00:00.100Z", "2026-12-26T08:00:00.135Z"),
      "+35ms",
    );
    assert.equal(
      computeSpanDeltaMs("2026-12-26T08:00:00.000Z", "2026-12-26T08:00:02.250Z"),
      "+2.25s",
    );
    assert.equal(computeSpanDeltaMs("bad", "2026-12-26T08:00:00.135Z"), null);
  });

  it("formats timestamps with millisecond suffix and returns dash for empty inputs", () => {
    assert.equal(formatAuditTimestamp(null), "—");
    assert.equal(formatAuditTimestamp(""), "—");
    assert.equal(formatAuditTimestamp("not-a-date"), "not-a-date");
    assert.match(formatAuditTimestamp("2026-12-26T08:00:00.042Z"), /\.042$/);
  });

  it("computes total pages with a minimum of 1", () => {
    assert.equal(computeTotalPages(0, 15), 1);
    assert.equal(computeTotalPages(1, 15), 1);
    assert.equal(computeTotalPages(15, 15), 1);
    assert.equal(computeTotalPages(16, 15), 2);
  });

  it("builds distinct filter/list keys and classifies 404 / AUDIT_TRACE_NOT_FOUND errors", () => {
    assert.equal(buildAuditFilterKey("control", "FAILED"), "control:FAILED");
    assert.equal(buildAuditListKey("control", "FAILED", 2), "control:FAILED:2");
    assert.notEqual(
      buildAuditListKey("ALL", "ALL", 1),
      buildAuditListKey("ALL", "ALL", 2),
    );

    assert.equal(
      isAuditTraceNotFoundError({ status: 404, errorCode: "AUDIT_TRACE_NOT_FOUND" }),
      true,
    );
    assert.equal(isAuditTraceNotFoundError({ status: 404, errorCode: "HTTP_404" }), true);
    assert.equal(
      isAuditTraceNotFoundError({ status: 400, errorCode: "AUDIT_TRACE_NOT_FOUND" }),
      true,
    );
    assert.equal(
      isAuditTraceNotFoundError({ status: 500, errorCode: "INTERNAL_ERROR" }),
      false,
    );
    assert.equal(isAuditTraceNotFoundError(null), false);
  });

  it("rejects empty, dot-segment, and NUL-byte trace_ids at client boundary as 404 AUDIT_TRACE_NOT_FOUND", async () => {
    for (const invalidId of ["", "   ", ".", "..", "abc\u0000def"]) {
      await assert.rejects(
        () => fetchAuditTraceDetail("test-token", invalidId),
        (err) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, 404);
          assert.equal(err.errorCode, "AUDIT_TRACE_NOT_FOUND");
          return true;
        },
      );
    }
  });
});

describe("trace timeline model", () => {
  const spans = [
    { id: "a", parent_span_id: null, status: "COMPLETED", created_at: "2026-12-30T00:00:00.000Z" },
    { id: "b", parent_span_id: "a", status: "DENIED", created_at: "2026-12-30T00:00:01.000Z" },
    { id: "c", parent_span_id: "b", status: "FAILED", created_at: "2026-12-30T00:00:04.000Z" },
  ];
  it("positions spans by time offset and gap to next span", () => {
    const t = buildTraceTimeline(spans, spans[0].created_at, "2026-12-30T00:00:05.000Z");
    assert.equal(t[0].offsetPct, 0);
    assert.equal(t[1].offsetPct, 20);
    assert.equal(t[1].gapMs, 3000);
    assert.equal(t[2].depth, 2);
  });
  it("outcome prioritizes failure over denial and finds slowest gap", () => {
    const t = buildTraceTimeline(spans, spans[0].created_at, "2026-12-30T00:00:05.000Z");
    const o = summarizeTraceOutcome(spans, t);
    assert.equal(o.kind, "failed");
    assert.equal(o.failedIndex, 2);
    assert.equal(o.deniedIndex, 1);
    assert.equal(o.slowestIndex, 1);
  });
  it("handles empty spans", () => {
    assert.equal(summarizeTraceOutcome([], []).kind, "empty");
  });
  it("append-only STARTED closed by terminal child counts as completed, not running", () => {
    const real = [
      { id: "s1", parent_span_id: null, status: "STARTED", created_at: "2026-12-30T00:00:00.000Z" },
      { id: "s2", parent_span_id: "s1", status: "COMPLETED", created_at: "2026-12-30T00:00:01.000Z" },
    ];
    const t = buildTraceTimeline(real, real[0].created_at, real[1].created_at);
    assert.equal(isSpanStillRunning(real, 0), false);
    assert.equal(summarizeTraceOutcome(real, t).kind, "completed");
  });
  it("unclosed tail STARTED still counts as running", () => {
    const running = [
      { id: "s1", parent_span_id: null, status: "COMPLETED", created_at: "2026-12-30T00:00:00.000Z" },
      { id: "s2", parent_span_id: null, status: "STARTED", created_at: "2026-12-30T00:00:01.000Z" },
    ];
    const t = buildTraceTimeline(running, running[0].created_at, running[1].created_at);
    assert.equal(isSpanStillRunning(running, 1), true);
    assert.equal(summarizeTraceOutcome(running, t).kind, "started");
  });
  it("FAILED not on last step does not claim later steps never ran", () => {
    const mid = [
      { id: "s1", parent_span_id: null, status: "FAILED", created_at: "2026-12-30T00:00:00.000Z" },
      { id: "s2", parent_span_id: null, status: "COMPLETED", created_at: "2026-12-30T00:00:01.000Z" },
    ];
    const o = summarizeTraceOutcome(mid, buildTraceTimeline(mid, mid[0].created_at, mid[1].created_at));
    assert.equal(o.kind, "failed");
    assert.ok(!o.headline.includes("没有继续"));
  });
});
