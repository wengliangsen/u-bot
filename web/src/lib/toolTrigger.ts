import type { ActorRole, PluginInfo, RiskLevel } from "@/api/client";

export interface SelectableTool {
  key: string;
  pluginId: string;
  pluginName: string;
  toolName: string;
  entrypoint: string;
  riskLevel: RiskLevel;
  timeoutSec: number;
}

export interface PluginCatalogStats {
  totalPlugins: number;
  verifiedPlugins: number;
  totalTools: number;
  readTools: number;
  writeTools: number;
}

export type ParseToolArgumentsResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: string };

export type ToolErrorTone = "caution" | "danger";

export interface DrawerLinkClickEvent {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
}

export function shouldCloseDrawerOnLinkClick(event: DrawerLinkClickEvent): boolean {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.altKey ||
    event.ctrlKey ||
    event.shiftKey
  ) {
    return false;
  }
  return true;
}

export function formatToolKey(pluginId: string, toolName: string): string {
  return `${pluginId}/${toolName}`;
}

export function parseToolArgumentsJson(raw: string): ParseToolArgumentsResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: {} };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      error: "调用参数必须是合法的 JSON 对象（请检查括号、引号与逗号格式）",
    };
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      error: '调用参数必须是 JSON 对象（例如 {"target": "10.0.0.1"}）',
    };
  }

  return { ok: true, value: parsed as Record<string, unknown> };
}

export function canTriggerTools(role: ActorRole): boolean {
  return role !== "viewer";
}

export function classifyToolErrorTone(
  apiError: { status: number; errorCode: string } | null,
): ToolErrorTone {
  if (apiError !== null && (apiError.status === 403 || apiError.errorCode === "POLICY_DENIED")) {
    return "caution";
  }
  return "danger";
}

export function flattenPluginTools(plugins: readonly PluginInfo[]): SelectableTool[] {
  return plugins.flatMap((plugin) =>
    plugin.tools.map((tool) => ({
      key: formatToolKey(plugin.id, tool.name),
      pluginId: plugin.id,
      pluginName: plugin.name,
      toolName: tool.name,
      entrypoint: tool.entrypoint,
      riskLevel: tool.risk_level,
      timeoutSec: tool.timeout_sec,
    })),
  );
}

export function resolveSelectedTool(
  tools: readonly SelectableTool[],
  selectedKey: string,
): SelectableTool | null {
  return tools.find((item) => item.key === selectedKey) ?? tools[0] ?? null;
}

export function summarizePluginCatalog(plugins: readonly PluginInfo[]): PluginCatalogStats {
  let verifiedPlugins = 0;
  let totalTools = 0;
  let readTools = 0;
  let writeTools = 0;

  for (const plugin of plugins) {
    if (plugin.verified) {
      verifiedPlugins += 1;
    }
    for (const tool of plugin.tools) {
      totalTools += 1;
      if (tool.risk_level === "read") {
        readTools += 1;
      } else {
        writeTools += 1;
      }
    }
  }

  return {
    totalPlugins: plugins.length,
    verifiedPlugins,
    totalTools,
    readTools,
    writeTools,
  };
}
