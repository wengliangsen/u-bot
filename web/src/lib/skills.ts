import type { SkillRole, SkillSource } from "@/api/client";
import { SKILL_ROLE_LABELS, SKILL_SOURCE_LABELS } from "./enumLabels.ts";

export type SkillRoleFilterValue = "ALL" | SkillRole;

export interface SkillRoleFilterOption {
  value: SkillRoleFilterValue;
  label: string;
}

export const SKILL_ROLE_FILTER_OPTIONS: readonly SkillRoleFilterOption[] = [
  { value: "ALL", label: "全部角色" },
  { value: "executor", label: SKILL_ROLE_LABELS.executor },
  { value: "approver", label: SKILL_ROLE_LABELS.approver },
  { value: "verifier", label: SKILL_ROLE_LABELS.verifier },
];

export function skillRoleFilterToApi(value: SkillRoleFilterValue): SkillRole | undefined {
  return value === "ALL" ? undefined : value;
}

export type SkillBadgeVariant = "brand" | "neutral" | "caution";

export interface SkillSourceMeta {
  label: string;
  badgeVariant: SkillBadgeVariant;
}

// 来源徽章与全局配色同源：项目受控目录用品牌色（随四套色板走），
// 已审核插件用中性灰，本机开发目录保留 caution 提醒。不要用 safe 固定绿，
// 那是执行成功语义色、不随色板变化，会与全局配色不一致且颜色更深。
const SKILL_SOURCE_META_MAP: Record<SkillSource, SkillSourceMeta> = {
  project: { label: SKILL_SOURCE_LABELS.project, badgeVariant: "brand" },
  plugin: { label: SKILL_SOURCE_LABELS.plugin, badgeVariant: "neutral" },
  user_home: { label: SKILL_SOURCE_LABELS.user_home, badgeVariant: "caution" },
};

export function getSkillSourceMeta(source: SkillSource): SkillSourceMeta {
  return SKILL_SOURCE_META_MAP[source];
}

export function formatSkillSourceLabel(source: SkillSource, pluginId: string | null): string {
  const base = SKILL_SOURCE_META_MAP[source].label;
  return source === "plugin" && pluginId ? `${base} (${pluginId})` : base;
}

export interface KeyedRequestHandle {
  controller: AbortController;
  signal: AbortSignal;
  isCurrent: () => boolean;
}

export interface KeyedRequestManager {
  begin: (key: string) => KeyedRequestHandle;
  finish: (key: string, controller: AbortController) => void;
  cancel: (key: string) => void;
  cancelAll: () => void;
}

export function createKeyedRequestManager(): KeyedRequestManager {
  const controllers = new Map<string, AbortController>();
  const seqs = new Map<string, number>();
  let generation = 0;

  return {
    begin(key: string): KeyedRequestHandle {
      controllers.get(key)?.abort();
      const controller = new AbortController();
      controllers.set(key, controller);
      const seq = (seqs.get(key) ?? 0) + 1;
      seqs.set(key, seq);
      const startGeneration = generation;

      return {
        controller,
        signal: controller.signal,
        isCurrent: () =>
          !controller.signal.aborted &&
          generation === startGeneration &&
          seqs.get(key) === seq,
      };
    },

    finish(key: string, controller: AbortController): void {
      if (controllers.get(key) === controller) {
        controllers.delete(key);
      }
    },

    cancel(key: string): void {
      controllers.get(key)?.abort();
      controllers.delete(key);
      seqs.set(key, (seqs.get(key) ?? 0) + 1);
    },

    cancelAll(): void {
      generation += 1;
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
      seqs.clear();
    },
  };
}
