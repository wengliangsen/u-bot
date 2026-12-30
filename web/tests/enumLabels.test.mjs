import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  actorRoleLabel,
  approvalStatusLabel,
  auditPlaneLabel,
  auditPlaneShortLabel,
  auditStatusLabel,
  riskLevelLabel,
  skillRoleLabel,
  skillSourceLabel,
  pluginVerifiedLabel,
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

describe("enumLabels 审计映射", () => {
  it("审计状态全部中文化，未知值原样返回", () => {
    assert.equal(auditStatusLabel("STARTED"), "进行中");
    assert.equal(auditStatusLabel("COMPLETED"), "已完成");
    assert.equal(auditStatusLabel("DENIED"), "安全拦截");
    assert.equal(auditStatusLabel("FAILED"), "执行故障");
    assert.equal(auditStatusLabel("UNKNOWN"), "UNKNOWN");
  });

  it("三权层级中文化（全称与短名），未知值原样返回", () => {
    assert.equal(auditPlaneLabel("decision"), "决策层");
    assert.equal(auditPlaneLabel("control"), "安全控制层");
    assert.equal(auditPlaneLabel("execution"), "执行层");
    assert.equal(auditPlaneShortLabel("decision"), "决策");
    assert.equal(auditPlaneShortLabel("control"), "控制");
    assert.equal(auditPlaneShortLabel("execution"), "执行");
    assert.equal(auditPlaneLabel("unknown_plane"), "unknown_plane");
  });
});

describe("enumLabels 技能映射", () => {
  it("技能角色全部中文化，未知值原样返回", () => {
    assert.equal(skillRoleLabel("executor"), "执行类");
    assert.equal(skillRoleLabel("approver"), "审批类");
    assert.equal(skillRoleLabel("verifier"), "验证类");
    assert.equal(skillRoleLabel("unknown_role"), "unknown_role");
  });

  it("技能来源全部中文化，未知值原样返回", () => {
    assert.equal(skillSourceLabel("project"), "项目受控目录");
    assert.equal(skillSourceLabel("plugin"), "已审核插件");
    assert.equal(skillSourceLabel("user_home"), "本机开发目录");
    assert.equal(skillSourceLabel("unknown_source"), "unknown_source");
  });
});

describe("pluginVerifiedLabel", () => {
  it("验签状态中文化", () => {
    assert.equal(pluginVerifiedLabel(true), "已验签");
    assert.equal(pluginVerifiedLabel(false), "未通过校验");
  });
});
