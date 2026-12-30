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
