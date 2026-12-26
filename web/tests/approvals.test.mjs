import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  APPROVAL_FILTER_OPTIONS,
  canActOnApproval,
  canReviewApprovals,
  classifyApprovalErrorTone,
  filterValueToApiStatus,
  formatApprovalTimestamp,
  getApprovalStatusMeta,
  isApprovalExpiredAt,
  validateRejectReason,
} from "../src/lib/approvals.ts";

describe("APPROVAL_FILTER_OPTIONS & filterValueToApiStatus", () => {
  it("exposes ALL plus the four M0 filterable approval statuses in order", () => {
    assert.deepEqual(
      APPROVAL_FILTER_OPTIONS.map((item) => item.value),
      ["ALL", "PENDING", "TOKEN_ISSUED", "REJECTED", "EXPIRED"],
    );
  });

  it("maps ALL to undefined and concrete statuses to matching API status query values", () => {
    assert.equal(filterValueToApiStatus("ALL"), undefined);
    assert.equal(filterValueToApiStatus("PENDING"), "PENDING");
    assert.equal(filterValueToApiStatus("TOKEN_ISSUED"), "TOKEN_ISSUED");
    assert.equal(filterValueToApiStatus("REJECTED"), "REJECTED");
    assert.equal(filterValueToApiStatus("EXPIRED"), "EXPIRED");
  });
});

describe("canReviewApprovals & canActOnApproval", () => {
  it("allows only admin role to review approvals", () => {
    assert.equal(canReviewApprovals("admin"), true);
    assert.equal(canReviewApprovals("operator"), false);
    assert.equal(canReviewApprovals("viewer"), false);
  });

  it("permits approve/reject actions only when role is admin AND status is PENDING", () => {
    assert.equal(canActOnApproval({ status: "PENDING" }, "admin"), true);
    assert.equal(canActOnApproval({ status: "PENDING" }, "operator"), false);
    assert.equal(canActOnApproval({ status: "PENDING" }, "viewer"), false);

    for (const status of ["APPROVED", "TOKEN_ISSUED", "REJECTED", "EXPIRED", "REVOKED"]) {
      assert.equal(
        canActOnApproval({ status }, "admin"),
        false,
        `expected status ${status} to forbid actions even for admin`,
      );
    }
  });
});

describe("validateRejectReason", () => {
  it("rejects empty or whitespace-only rejection reasons", () => {
    for (const raw of ["", "   ", "\n\t  "]) {
      const result = validateRejectReason(raw);
      assert.equal(result.ok, false);
      assert.match(result.error, /拒绝原因/);
    }
  });

  it("trims valid rejection reasons and accepts up to 500 characters", () => {
    assert.deepEqual(validateRejectReason("  非维护窗口，暂缓重启  "), {
      ok: true,
      value: "非维护窗口，暂缓重启",
    });

    const maxLen = "a".repeat(500);
    assert.deepEqual(validateRejectReason(` ${maxLen} `), {
      ok: true,
      value: maxLen,
    });
  });

  it("rejects reasons exceeding 500 characters after trimming", () => {
    const result = validateRejectReason("x".repeat(501));
    assert.equal(result.ok, false);
    assert.match(result.error, /500/);
  });

  it("rejects NUL control characters that PostgreSQL text columns disallow", () => {
    const result = validateRejectReason("bad\u0000reason");
    assert.equal(result.ok, false);
    assert.match(result.error, /非法/);
  });
});

describe("getApprovalStatusMeta", () => {
  it("returns ADR-0001-aligned badge variants and labels for all 6 statuses", () => {
    assert.deepEqual(getApprovalStatusMeta("PENDING"), {
      label: "待审批 · PENDING",
      badgeVariant: "caution",
    });
    assert.deepEqual(getApprovalStatusMeta("APPROVED"), {
      label: "已批准待换票 · APPROVED",
      badgeVariant: "brand",
    });
    assert.deepEqual(getApprovalStatusMeta("TOKEN_ISSUED"), {
      label: "已换票执行 · TOKEN_ISSUED",
      badgeVariant: "safe",
    });
    assert.deepEqual(getApprovalStatusMeta("REJECTED"), {
      label: "已拒绝 · REJECTED",
      badgeVariant: "danger",
    });
    assert.deepEqual(getApprovalStatusMeta("REVOKED"), {
      label: "已撤销 · REVOKED",
      badgeVariant: "danger",
    });
    assert.deepEqual(getApprovalStatusMeta("EXPIRED"), {
      label: "已过期 · EXPIRED",
      badgeVariant: "neutral",
    });
  });
});

describe("classifyApprovalErrorTone", () => {
  it("maps state conflict and permission denials to caution", () => {
    assert.equal(
      classifyApprovalErrorTone({ status: 409, errorCode: "APPROVAL_EXPIRED" }),
      "caution",
    );
    assert.equal(
      classifyApprovalErrorTone({ status: 409, errorCode: "APPROVAL_INVALID_STATE" }),
      "caution",
    );
    assert.equal(
      classifyApprovalErrorTone({ status: 409, errorCode: "APPROVAL_OUTSIDE_WINDOW" }),
      "caution",
    );
    assert.equal(
      classifyApprovalErrorTone({ status: 403, errorCode: "FORBIDDEN" }),
      "caution",
    );
  });

  it("maps KillSwitch active (503) and execution/server errors to locked danger", () => {
    assert.equal(
      classifyApprovalErrorTone({ status: 503, errorCode: "KILL_SWITCH_ACTIVE" }),
      "danger",
    );
    assert.equal(
      classifyApprovalErrorTone({ status: 500, errorCode: "INTERNAL_ERROR" }),
      "danger",
    );
    assert.equal(classifyApprovalErrorTone(null), "danger");
  });
});

describe("formatApprovalTimestamp & isApprovalExpiredAt", () => {
  it("returns fallback dash for null, empty, or invalid timestamps", () => {
    assert.equal(formatApprovalTimestamp(null), "—");
    assert.equal(formatApprovalTimestamp(undefined), "—");
    assert.equal(formatApprovalTimestamp("not-a-date"), "—");
    assert.notEqual(formatApprovalTimestamp("2026-12-26T08:00:00Z"), "—");
  });

  it("detects whether an approval expiration timestamp is in the past relative to nowMs", () => {
    const now = Date.parse("2026-12-26T08:05:00Z");
    assert.equal(isApprovalExpiredAt("2026-12-26T08:04:59Z", now), true);
    assert.equal(isApprovalExpiredAt("2026-12-26T08:05:00Z", now), true);
    assert.equal(isApprovalExpiredAt("2026-12-26T08:05:01Z", now), false);
    assert.equal(isApprovalExpiredAt("invalid", now), false);
  });
});
