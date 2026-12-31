import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Check, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * 刷新按钮状态机（共享件）：按下压缩 → 转圈「刷新中」→ 对勾「已更新」/ 抖动。
 * 独立计时器收尾，自动刷新或窗口聚焦打断时不会卡死在「已更新」。
 * 后续审计 / 技能 / 插件页直接套用。
 */
export function RefreshButton({
  loading,
  error,
  onRefresh,
  label = "刷新",
  className,
}: {
  loading: boolean;
  error: boolean;
  onRefresh: () => void;
  label?: string;
  className?: string;
}) {
  const [phase, setPhase] = useState<"idle" | "done" | "error">("idle");
  const manualPendingRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => {
    if (loading) {
      // 新一轮加载开始：立刻清掉上一轮的完成态，防打断卡死。
      clearTimer();
      setPhase("idle");
      return;
    }
    if (!manualPendingRef.current) {
      return;
    }
    manualPendingRef.current = false;
    setPhase(error ? "error" : "done");
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setPhase("idle");
    }, 1400);
  }, [loading, error]);

  useEffect(() => clearTimer, []);

  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={loading}
      aria-live="polite"
      data-testid="refresh-button"
      onClick={() => {
        clearTimer();
        manualPendingRef.current = true;
        setPhase("idle");
        onRefresh();
      }}
      className={cn(
        "min-w-[92px] justify-center transition-transform duration-150 ease-[var(--ease-out)] active:scale-95",
        phase === "error" && "motion-shake",
        className,
      )}
    >
      {phase === "done" && !loading ? (
        <>
          <Check className="size-3.5 text-brand-soft-text" aria-hidden="true" />
          <span>已更新</span>
        </>
      ) : (
        <>
          <RefreshCw
            className={cn("size-3.5", loading && "motion-safe:animate-spin")}
            aria-hidden="true"
          />
          <span>{loading ? "刷新中" : label}</span>
        </>
      )}
    </Button>
  );
}

/**
 * 列表错峰入场（共享件）：给行/卡片加 motion-row-in / motion-card-in + 80ms 错峰延迟（全站唯一延迟机制），
 * 延迟封顶避免长列表尾部等太久。刷新时 key 不变不重播。
 */
export function staggerStyle(index: number): CSSProperties {
  return { animationDelay: `${Math.min(index, 8) * 80}ms` };
}
