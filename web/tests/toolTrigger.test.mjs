import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canTriggerTools,
  classifyToolErrorTone,
  flattenPluginTools,
  formatToolKey,
  parseToolArgumentsJson,
  resolveSelectedTool,
  shouldCloseDrawerOnLinkClick,
  summarizePluginCatalog,
} from "../src/lib/toolTrigger.ts";

const SAMPLE_PLUGINS = [
  {
    id: "demo-ops",
    name: "Demo Ops 验证插件",
    version: "0.1.0",
    description: "M0 最小验证插件",
    sha256: "a".repeat(64),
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
  {
    id: "audit-helper",
    name: "Audit Helper",
    version: "0.2.0",
    description: "Unverified test stub",
    sha256: "b".repeat(64),
    verified: false,
    permissions: { network: ["10.0.0.0/8"], secrets: [], write_ops: false },
    tools: [
      {
        name: "inspect_route",
        entrypoint: "tools.audit:inspect_route",
        risk_level: "read",
        timeout_sec: 5,
      },
    ],
  },
];

describe("parseToolArgumentsJson", () => {
  it("treats empty or whitespace-only input as an empty JSON object", () => {
    assert.deepEqual(parseToolArgumentsJson(""), { ok: true, value: {} });
    assert.deepEqual(parseToolArgumentsJson("   \n\t "), { ok: true, value: {} });
  });

  it("parses a valid JSON object", () => {
    assert.deepEqual(parseToolArgumentsJson('{"target": "10.0.0.1", "count": 2}'), {
      ok: true,
      value: { target: "10.0.0.1", count: 2 },
    });
  });

  it("rejects malformed JSON syntax with a clear validation error", () => {
    const result = parseToolArgumentsJson("{target: 10.0.0.1}");
    assert.equal(result.ok, false);
    assert.match(result.error, /JSON/);
  });

  it("rejects non-object JSON values such as null, arrays, strings, numbers, and booleans", () => {
    for (const raw of ["null", "[1, 2]", '"hello"', "42", "true"]) {
      const result = parseToolArgumentsJson(raw);
      assert.equal(result.ok, false, `expected ${raw} to fail`);
      assert.match(result.error, /JSON 对象/);
    }
  });
});

describe("canTriggerTools", () => {
  it("allows admin and operator roles while blocking viewer", () => {
    assert.equal(canTriggerTools("admin"), true);
    assert.equal(canTriggerTools("operator"), true);
    assert.equal(canTriggerTools("viewer"), false);
  });
});

describe("flattenPluginTools & resolveSelectedTool", () => {
  it("flattens plugin tools with plugin metadata and unique plugin/tool keys", () => {
    const tools = flattenPluginTools(SAMPLE_PLUGINS);
    assert.equal(tools.length, 3);
    assert.deepEqual(tools[0], {
      key: "demo-ops/ping_asset",
      pluginId: "demo-ops",
      pluginName: "Demo Ops 验证插件",
      toolName: "ping_asset",
      entrypoint: "tools.demo:ping_asset",
      riskLevel: "read",
      timeoutSec: 10,
    });
    assert.equal(tools[1].key, "demo-ops/restart_demo_service");
    assert.equal(tools[1].riskLevel, "write_confirm");
  });

  it("selects matching key or falls back to the first available tool (or null when empty)", () => {
    const tools = flattenPluginTools(SAMPLE_PLUGINS);
    assert.equal(resolveSelectedTool(tools, "demo-ops/restart_demo_service")?.toolName, "restart_demo_service");
    assert.equal(resolveSelectedTool(tools, "missing/tool")?.key, "demo-ops/ping_asset");
    assert.equal(resolveSelectedTool(tools, "")?.key, "demo-ops/ping_asset");
    assert.equal(resolveSelectedTool([], "demo-ops/ping_asset"), null);
  });
});

describe("summarizePluginCatalog", () => {
  it("computes verified plugin count and read vs write tool totals without mutating input", () => {
    assert.deepEqual(summarizePluginCatalog(SAMPLE_PLUGINS), {
      totalPlugins: 2,
      verifiedPlugins: 1,
      totalTools: 3,
      readTools: 2,
      writeTools: 1,
    });
    assert.deepEqual(summarizePluginCatalog([]), {
      totalPlugins: 0,
      verifiedPlugins: 0,
      totalTools: 0,
      readTools: 0,
      writeTools: 0,
    });
  });
});

describe("formatToolKey", () => {
  it("builds a canonical plugin/tool composite key", () => {
    assert.equal(formatToolKey("demo-ops", "ping_asset"), "demo-ops/ping_asset");
  });
});

describe("classifyToolErrorTone", () => {
  it("maps normal security control denials (403 / POLICY_DENIED) to caution instead of fault danger", () => {
    assert.equal(classifyToolErrorTone({ status: 403, errorCode: "POLICY_DENIED" }), "caution");
    assert.equal(classifyToolErrorTone({ status: 403, errorCode: "FORBIDDEN" }), "caution");
  });

  it("maps KillSwitch active (503) and execution faults (5xx / 422 / unknown) to locked fault danger", () => {
    assert.equal(classifyToolErrorTone({ status: 503, errorCode: "KILL_SWITCH_ACTIVE" }), "danger");
    assert.equal(classifyToolErrorTone({ status: 422, errorCode: "INVALID_ARGUMENTS" }), "danger");
    assert.equal(classifyToolErrorTone({ status: 500, errorCode: "INTERNAL_ERROR" }), "danger");
    assert.equal(classifyToolErrorTone(null), "danger");
  });
});

describe("shouldCloseDrawerOnLinkClick", () => {
  const plainPrimaryClick = {
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    altKey: false,
    ctrlKey: false,
    shiftKey: false,
  };

  it("returns true for an unmodified primary-button click", () => {
    assert.equal(shouldCloseDrawerOnLinkClick(plainPrimaryClick), true);
  });

  it("returns false when any modifier key is held so new-tab/window clicks keep the drawer open", () => {
    assert.equal(shouldCloseDrawerOnLinkClick({ ...plainPrimaryClick, ctrlKey: true }), false);
    assert.equal(shouldCloseDrawerOnLinkClick({ ...plainPrimaryClick, metaKey: true }), false);
    assert.equal(shouldCloseDrawerOnLinkClick({ ...plainPrimaryClick, shiftKey: true }), false);
    assert.equal(shouldCloseDrawerOnLinkClick({ ...plainPrimaryClick, altKey: true }), false);
  });

  it("returns false for non-primary mouse buttons and default-prevented events", () => {
    assert.equal(shouldCloseDrawerOnLinkClick({ ...plainPrimaryClick, button: 1 }), false);
    assert.equal(shouldCloseDrawerOnLinkClick({ ...plainPrimaryClick, button: 2 }), false);
    assert.equal(
      shouldCloseDrawerOnLinkClick({ ...plainPrimaryClick, defaultPrevented: true }),
      false,
    );
  });
});
