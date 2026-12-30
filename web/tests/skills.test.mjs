import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SKILL_ROLE_FILTER_OPTIONS,
  createKeyedRequestManager,
  formatSkillSourceLabel,
  getSkillSourceMeta,
  skillRoleFilterToApi,
} from "../src/lib/skills.ts";

describe("SKILL_ROLE_FILTER_OPTIONS & skillRoleFilterToApi", () => {
  it("exposes ALL plus the three SkillRegistry roles in order", () => {
    assert.deepEqual(
      SKILL_ROLE_FILTER_OPTIONS.map((item) => item.value),
      ["ALL", "executor", "approver", "verifier"],
    );
    assert.deepEqual(
      SKILL_ROLE_FILTER_OPTIONS.map((item) => item.label),
      ["全部角色", "执行类", "审批类", "验证类"],
    );
  });

  it("maps ALL to undefined and concrete roles to matching API query values", () => {
    assert.equal(skillRoleFilterToApi("ALL"), undefined);
    assert.equal(skillRoleFilterToApi("executor"), "executor");
    assert.equal(skillRoleFilterToApi("approver"), "approver");
    assert.equal(skillRoleFilterToApi("verifier"), "verifier");
  });
});

describe("getSkillSourceMeta & formatSkillSourceLabel", () => {
  it("returns distinct semantic badge variants for project, plugin, and user_home sources", () => {
    assert.deepEqual(getSkillSourceMeta("project"), {
      label: "项目受控目录",
      badgeVariant: "brand",
    });
    assert.deepEqual(getSkillSourceMeta("plugin"), {
      label: "已审核插件",
      badgeVariant: "neutral",
    });
    assert.deepEqual(getSkillSourceMeta("user_home"), {
      label: "本机开发目录",
      badgeVariant: "caution",
    });
  });

  it("appends plugin_id only for plugin-sourced skills with a non-empty plugin_id", () => {
    assert.equal(formatSkillSourceLabel("plugin", "demo-ops"), "已审核插件 (demo-ops)");
    assert.equal(formatSkillSourceLabel("plugin", null), "已审核插件");
    assert.equal(formatSkillSourceLabel("project", "ignored-id"), "项目受控目录");
    assert.equal(
      formatSkillSourceLabel("user_home", null),
      "本机开发目录",
    );
  });
});

describe("createKeyedRequestManager", () => {
  it("aborts and invalidates a previous in-flight request for the same key", () => {
    const manager = createKeyedRequestManager();
    const first = manager.begin("demo-ops-guide");
    assert.equal(first.signal.aborted, false);
    assert.equal(first.isCurrent(), true);

    const second = manager.begin("demo-ops-guide");
    assert.equal(first.signal.aborted, true);
    assert.equal(first.isCurrent(), false);
    assert.equal(second.signal.aborted, false);
    assert.equal(second.isCurrent(), true);
  });

  it("cancels a single key without disturbing unrelated keys", () => {
    const manager = createKeyedRequestManager();
    const reqA = manager.begin("skill-a");
    const reqB = manager.begin("skill-b");

    manager.cancel("skill-a");
    assert.equal(reqA.signal.aborted, true);
    assert.equal(reqA.isCurrent(), false);
    assert.equal(reqB.signal.aborted, false);
    assert.equal(reqB.isCurrent(), true);
  });

  it("aborts and invalidates all active keys on cancelAll (e.g. role filter switch)", () => {
    const manager = createKeyedRequestManager();
    const reqA = manager.begin("skill-a");
    const reqB = manager.begin("skill-b");

    manager.cancelAll();
    assert.equal(reqA.signal.aborted, true);
    assert.equal(reqA.isCurrent(), false);
    assert.equal(reqB.signal.aborted, true);
    assert.equal(reqB.isCurrent(), false);
  });

  it("invalidates a completed request if cancelAll runs before its callback finishes", () => {
    const manager = createKeyedRequestManager();
    const req = manager.begin("skill-a");
    manager.finish("skill-a", req.controller);
    assert.equal(req.isCurrent(), true);

    manager.cancelAll();
    assert.equal(req.isCurrent(), false);
  });

  it("keeps finish scoped to the matching controller so stale finally blocks do not drop newer controllers", () => {
    const manager = createKeyedRequestManager();
    const first = manager.begin("skill-a");
    const second = manager.begin("skill-a");

    manager.finish("skill-a", first.controller);
    manager.cancelAll();
    assert.equal(second.signal.aborted, true);
    assert.equal(second.isCurrent(), false);
  });
});
