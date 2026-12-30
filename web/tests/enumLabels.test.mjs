import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  actorRoleLabel,
  approvalStatusLabel,
  riskLevelLabel,
} from "../src/lib/enumLabels.ts";

describe("enumLabels 中文映射", () => {
  it("审批状态全部中文化", () => {
    assert.equal(approvalStatusLabel("PENDING"), "待审批");
    assert.equal(approvalStatusLabel("APPROVED"), "已批准待换票");
    assert.equal(approvalStatusLabel("REVOKED"), "已撤销");
    assert.equal(approvalStatusLabel("UNKNOWN_STATUS"), "UNKNOWN_STATUS");
    assert.equal(approvalStatusLabel("TOKEN_ISSUED"), "已换票执行");
    assert.equal(approvalStatusLabel("REJECTED"), "已拒绝");
    assert.equal(approvalStatusLabel("EXPIRED"), "已过期");
  });

  it("风险等级与角色中文化，未知值原样返回", () => {
    assert.equal(riskLevelLabel("read"), "只读");
    assert.equal(riskLevelLabel("write_confirm"), "需审批确认");
    assert.equal(riskLevelLabel("write_locked"), "锁定写操作");
    assert.equal(actorRoleLabel("admin"), "管理员");
    assert.equal(actorRoleLabel("operator"), "操作员");
    assert.equal(actorRoleLabel("unknown_role"), "unknown_role");
    assert.equal(actorRoleLabel("viewer"), "只读用户");
    assert.equal(riskLevelLabel("unknown_level"), "unknown_level");
  });
});
