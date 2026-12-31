import type { ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";

/**
 * 五页统一页眉（运行总览 / 审批中心 / 审计回放 / 插件中心 / 技能库）。
 *
 * 规格写死在这里，各页只传标题、副标题和右侧操作区，不许再单独调
 * 栏高、内边距、标题字号字距或副标题颜色——2026-12-31 用户反馈
 * 运行总览页眉被一屏 variant 压矮、标题显得比其他页小，就是各页
 * 各写一份 class 漂移出来的。
 *
 * - 栏：min-h-[53px]（右侧控件 h-8 + 上下 py-2.5 + 底边框），
 *   px-4 sm:px-5，白底 + 底 hairline；窄屏自然换行增高。
 * - 标题：18px semibold leading-tight tracking-[-0.02em]。
 * - 副标题：12px leading-[1.6] text-ds-ink-secondary，与标题 gap-x-3。
 * - 右侧控件高度统一 h-8，超过会把栏撑高、破坏五页一致。
 */
export function PageHeader({
  title,
  subtitle,
  afterTitle,
  afterSubtitle,
  headingRef,
  headingTabIndex,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  /** 标题与副标题之间的徽章（如总览 KillSwitch 状态） */
  afterTitle?: ReactNode;
  /** 副标题之后的徽章（如插件页角色徽章） */
  afterSubtitle?: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
  headingTabIndex?: number;
  /** 右侧操作区，控件高度统一 h-8 */
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-[53px] shrink-0 flex-wrap items-center justify-between gap-3 border-b border-ds-hairline bg-ds-surface px-4 py-2.5 sm:px-5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h1
          ref={headingRef}
          tabIndex={headingTabIndex}
          className={cn(
            "text-[18px] font-semibold leading-tight tracking-[-0.02em] text-ds-ink",
            headingTabIndex !== undefined &&
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]",
          )}
        >
          {title}
        </h1>
        {afterTitle}
        {subtitle ? (
          <p className="text-xs leading-[1.6] text-ds-ink-secondary">{subtitle}</p>
        ) : null}
        {afterSubtitle}
      </div>
      {children}
    </div>
  );
}
