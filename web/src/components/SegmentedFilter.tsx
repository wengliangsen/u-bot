import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * 滑动指示器筛选组（共享件）：指示块实测位置平移+变宽（300ms ease-out），
 * 窄屏换行时按 offsetTop/offsetHeight 定位，不撑成双倍高度。
 * 审计 / 技能页共用，不要在页面里再写一份。
 */
export interface SegmentedFilterOption<T extends string> {
  value: T;
  label: string;
}

interface SegmentedFilterProps<T extends string> {
  ariaLabel: string;
  options: readonly SegmentedFilterOption<T>[];
  value: T;
  dangerValue?: T;
  onChange: (nextValue: T) => void;
}

export function SegmentedFilter<T extends string>({
  ariaLabel,
  options,
  value,
  dangerValue,
  onChange,
}: SegmentedFilterProps<T>) {
  const groupRef = useRef<HTMLDivElement | null>(null);
  const [pill, setPill] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    const measure = () => {
      const active = group.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (active) {
        setPill({
          left: active.offsetLeft,
          top: active.offsetTop,
          width: active.offsetWidth,
          height: active.offsetHeight,
        });
      } else {
        // 当前值不在选项里（如选项动态变化）时清掉指示块，不留残影。
        setPill(null);
      }
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(group);
    return () => ro?.disconnect();
  }, [value, options]);

  return (
    <div
      ref={groupRef}
      role="group"
      aria-label={ariaLabel}
      className="relative inline-flex flex-wrap items-center gap-1 rounded-md border border-ds-hairline bg-ds-surface-subtle p-1"
    >
      {pill && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 rounded bg-ds-surface shadow-xs transition-[transform,width,height] duration-300 ease-[var(--ease-out)]"
          style={{
            width: pill.width,
            height: pill.height,
            transform: `translate(${pill.left}px, ${pill.top}px)`,
          }}
        />
      )}
      {options.map((item) => {
        const isActive = value === item.value;
        const isDanger = dangerValue !== undefined && item.value === dangerValue;
        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={isActive}
            title={item.value === "ALL" ? undefined : item.value}
            onClick={() => { if (!isActive) onChange(item.value); }}
            className={cn(
              "relative z-10 inline-flex cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors duration-300 ease-[var(--ease-out)] select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface",
              isDanger ? "focus-visible:ring-danger/35" : "focus-visible:ring-[var(--brand-ring)]",
              isActive
                ? isDanger
                  ? "text-danger"
                  : "text-brand-soft-text"
                : "text-ds-ink-secondary hover:text-ds-ink",
            )}
          >
            {isDanger && <span className="size-1.5 rounded-full bg-danger" aria-hidden="true" />}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
