import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PLUGIN_VERIFIED_FILTER_OPTIONS,
  filterPluginsByVerified,
  getPluginVerifiedMeta,
  pluginWriteOpsLabel,
} from "../src/lib/plugins.ts";

const SAMPLE = [
  { id: "a", verified: true },
  { id: "b", verified: false },
  { id: "c", verified: true },
];

describe("plugins 筛选与徽章", () => {
  it("按验签状态筛选，全部返回副本", () => {
    assert.deepEqual(
      filterPluginsByVerified(SAMPLE, "ALL").map((p) => p.id),
      ["a", "b", "c"],
    );
    assert.deepEqual(
      filterPluginsByVerified(SAMPLE, "verified").map((p) => p.id),
      ["a", "c"],
    );
    assert.deepEqual(
      filterPluginsByVerified(SAMPLE, "unverified").map((p) => p.id),
      ["b"],
    );
    assert.notEqual(filterPluginsByVerified(SAMPLE, "ALL"), SAMPLE);
  });

  it("筛选选项中文且顺序稳定", () => {
    assert.deepEqual(
      PLUGIN_VERIFIED_FILTER_OPTIONS.map((o) => o.label),
      ["全部插件", "已验签", "未通过校验"],
    );
  });

  it("验签徽章用品牌色不用 safe 固定绿，未通过保留 danger", () => {
    assert.deepEqual(getPluginVerifiedMeta(true), {
      label: "已验签",
      badgeVariant: "brand",
    });
    assert.deepEqual(getPluginVerifiedMeta(false), {
      label: "未通过校验",
      badgeVariant: "danger",
    });
  });

  it("写权限文案中文化", () => {
    assert.equal(pluginWriteOpsLabel(true), "允许写操作");
    assert.equal(pluginWriteOpsLabel(false), "仅只读");
  });
});
