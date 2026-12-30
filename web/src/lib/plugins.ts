import type { PluginInfo } from "@/api/client";
import { PLUGIN_VERIFIED_LABELS } from "./enumLabels.ts";

/**
 * 插件页筛选与徽章元数据：验签状态是插件页的第一道门，
 * 筛选只看验签结果，不改变后端白名单与审核语义。
 */

export type PluginVerifiedFilterValue = "ALL" | "verified" | "unverified";

export interface PluginVerifiedFilterOption {
  value: PluginVerifiedFilterValue;
  label: string;
}

export const PLUGIN_VERIFIED_FILTER_OPTIONS: readonly PluginVerifiedFilterOption[] = [
  { value: "ALL", label: "全部插件" },
  { value: "verified", label: PLUGIN_VERIFIED_LABELS.verified },
  { value: "unverified", label: PLUGIN_VERIFIED_LABELS.unverified },
];

export function filterPluginsByVerified(
  plugins: readonly PluginInfo[],
  filter: PluginVerifiedFilterValue,
): PluginInfo[] {
  if (filter === "ALL") return [...plugins];
  return plugins.filter((plugin) => plugin.verified === (filter === "verified"));
}

export type PluginBadgeVariant = "brand" | "neutral" | "caution" | "danger";

export interface PluginVerifiedMeta {
  label: string;
  badgeVariant: PluginBadgeVariant;
}

// 验签徽章与全局配色同源：已验签用品牌色（随四套色板走），不要用 safe
// 固定绿——那是执行成功语义色、不随色板变化，会比全局配色深一截（技能页
// 已踩过）。未通过校验是真危险信号，保留 danger 红并带文字标签。
export function getPluginVerifiedMeta(verified: boolean): PluginVerifiedMeta {
  return verified
    ? { label: PLUGIN_VERIFIED_LABELS.verified, badgeVariant: "brand" }
    : { label: PLUGIN_VERIFIED_LABELS.unverified, badgeVariant: "danger" };
}

export function pluginWriteOpsLabel(writeOps: boolean): string {
  return writeOps ? "允许写操作" : "仅只读";
}
