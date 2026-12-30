import { cn } from "@/lib/utils";

/**
 * 骨架屏共享件：与最终内容同形占位，不用「加载中」文字。
 * 后续审计 / 技能 / 插件页直接套用。
 */

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn("rounded-md bg-ds-surface-muted motion-safe:animate-pulse", className)}
    />
  );
}

/** 卡片列表骨架：标题行 + 元信息行 + 内容块，与审批卡同形。 */
export function CardListSkeleton({
  count = 2,
  label,
  className,
}: {
  count?: number;
  label: string;
  className?: string;
}) {
  return (
    <div role="status" aria-label={label} className={cn("space-y-4", className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: count }, (_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="motion-card-in rounded-lg border border-ds-hairline bg-ds-surface px-5 py-4"
          style={{ "--motion-delay": `${index * 80}ms` } as React.CSSProperties}
        >
          <div className="flex items-center justify-between gap-3">
            <Skeleton className="h-4 w-56 max-w-[60%]" />
            <Skeleton className="h-5 w-16 rounded-full" />
          </div>
          <Skeleton className="mt-3 h-3 w-80 max-w-[85%]" />
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
          <Skeleton className="mt-4 h-20 w-full" />
        </div>
      ))}
    </div>
  );
}

/** 审批队列骨架：紧凑双行条目（约 72px），与队列行同形。 */
export function QueueListSkeleton({ count = 6, label }: { count?: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="divide-y divide-ds-hairline">
      <span className="sr-only">{label}</span>
      {Array.from({ length: count }, (_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="motion-card-in px-4 py-3.5 pl-5"
          style={{ "--motion-delay": `${index * 80}ms` } as React.CSSProperties}
        >
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-4 w-44 max-w-[60%]" />
            <Skeleton className="h-5 w-14 rounded-full" />
          </div>
          <Skeleton className="mt-2.5 h-3 w-64 max-w-[80%]" />
        </div>
      ))}
    </div>
  );
}

/** 审批详情骨架：卡头 + 双栏（左预审/元数据、右调用参数），与详情同形。 */
export function ApprovalDetailSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="flex min-h-0 flex-1 flex-col">
      <span className="sr-only">{label}</span>
      <div aria-hidden="true" className="flex min-h-[60px] shrink-0 items-center justify-between gap-3 border-b border-ds-hairline px-5 py-2">
        <Skeleton className="h-5 w-64 max-w-[60%]" />
        <Skeleton className="h-5 w-16 rounded-full" />
      </div>
      <div aria-hidden="true" className="grid min-h-0 flex-1 gap-5 px-5 py-4 xl:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          <Skeleton className="h-[18px] w-28" />
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-56 w-full rounded-xl" />
          <Skeleton className="h-16 w-3/4" />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Skeleton className="h-[18px] w-24" />
          <Skeleton className="min-h-40 flex-1 rounded-xl" />
        </div>
      </div>
    </div>
  );
}

/** 审计轨迹表骨架：表头行 + 紧凑数据行，与审计表同形。 */
export function AuditTableSkeleton({ count = 8, label }: { count?: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="flex min-h-0 flex-1 flex-col">
      <span className="sr-only">{label}</span>
      <div aria-hidden="true" className="flex shrink-0 items-center gap-4 border-b border-ds-hairline bg-ds-surface-subtle px-4 py-3">
        <Skeleton className="h-3 w-20" />
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-3 w-24" />
        <Skeleton className="ml-auto h-3 w-14" />
      </div>
      <div aria-hidden="true" className="min-h-0 flex-1 divide-y divide-ds-hairline overflow-hidden">
        {Array.from({ length: count }, (_, index) => (
          <div
            key={index}
            className="motion-row-in flex items-center gap-4 px-4 py-3.5"
            style={{ animationDelay: `${Math.min(index, 8) * 80}ms` }}
          >
            <Skeleton className="h-5 w-32 max-w-[28%]" />
            <Skeleton className="h-5 w-20 rounded-full" />
            <Skeleton className="h-3.5 w-44 max-w-[32%]" />
            <Skeleton className="ml-auto h-5 w-16 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** 技能索引骨架：标题行 + 描述行 + 元信息行，与技能行同形。 */
export function SkillListSkeleton({ count = 6, label }: { count?: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="min-h-0 flex-1 divide-y divide-ds-hairline overflow-hidden">
      <span className="sr-only">{label}</span>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} aria-hidden="true" className="motion-row-in px-5 py-3.5" style={{ animationDelay: `${Math.min(index, 8) * 80}ms` }}>
          <div className="flex items-center gap-2">
            <Skeleton className="h-4 w-36 max-w-[45%]" />
            <Skeleton className="h-5 w-20 rounded" />
          </div>
          <Skeleton className="mt-2 h-3 w-full max-w-[92%]" />
          <Skeleton className="mt-1.5 h-3 w-3/4" />
          <div className="mt-2.5 flex items-center gap-1.5">
            <Skeleton className="h-5 w-16 rounded-full" />
            <Skeleton className="h-5 w-24 rounded-full" />
            <Skeleton className="h-5 w-14 rounded" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** 插件索引骨架：标题行 + 描述行 + 元信息行，与插件行同形。 */
export function PluginListSkeleton({ count = 6, label }: { count?: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="min-h-0 flex-1 divide-y divide-ds-hairline overflow-hidden">
      <span className="sr-only">{label}</span>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} aria-hidden="true" className="motion-row-in px-5 py-3.5" style={{ animationDelay: `${Math.min(index, 8) * 80}ms` }}>
          <div className="flex items-center gap-2">
            <Skeleton className="h-4 w-36 max-w-[45%]" />
            <Skeleton className="h-5 w-20 rounded" />
            <Skeleton className="ml-auto h-5 w-16 rounded-full" />
          </div>
          <Skeleton className="mt-2 h-3 w-full max-w-[92%]" />
          <div className="mt-2.5 flex items-center gap-1.5">
            <Skeleton className="h-5 w-16 rounded-full" />
            <Skeleton className="h-5 w-20 rounded-full" />
            <Skeleton className="h-5 w-14 rounded-full" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** 插件详情骨架：卡头 + 元数据网格 + 工具表行，与详情同形。 */
export function PluginDetailSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="flex min-h-0 flex-1 flex-col">
      <span className="sr-only">{label}</span>
      <div aria-hidden="true" className="flex min-h-[60px] shrink-0 items-center justify-between gap-3 border-b border-ds-hairline px-5 py-2">
        <Skeleton className="h-5 w-64 max-w-[60%]" />
        <Skeleton className="h-5 w-20 rounded-full" />
      </div>
      <div aria-hidden="true" className="px-5 py-4">
        <Skeleton className="h-3 w-full max-w-[92%]" />
        <Skeleton className="mt-1.5 h-3 w-2/3" />
        <div className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-ds-hairline bg-ds-hairline lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="bg-ds-surface px-4 py-3">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="mt-2 h-4 w-24 max-w-full" />
            </div>
          ))}
        </div>
        <Skeleton className="mt-4 h-16 w-full rounded-xl" />
        <div className="mt-4 space-y-2.5">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="flex items-center gap-4">
              <Skeleton className="h-4 w-40 max-w-[35%]" />
              <Skeleton className="h-5 w-20 rounded-full" />
              <Skeleton className="ml-auto h-4 w-16" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function SkillDetailSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label}>
      <span className="sr-only">{label}</span>
      <div aria-hidden="true">
        <Skeleton className="h-3 w-72 max-w-[80%]" />
        <Skeleton className="mt-2.5 h-40 w-full rounded-xl" />
      </div>
    </div>
  );
}
