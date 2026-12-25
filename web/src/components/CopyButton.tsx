import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "@/lib/utils";

interface CopyButtonProps {
  value: string;
  label: string;
  className?: string;
}

export function CopyButton({ value, label, className }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  async function handleCopy() {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1500);
    } catch {
      // Ignore clipboard permission errors in restricted contexts.
    }
  }

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label={copied ? `${label}（已复制）` : label}
      title={copied ? "已复制" : label}
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1 rounded border border-ds-hairline bg-ds-surface px-1.5 text-[11px] font-medium text-ds-ink-faint transition-colors cursor-pointer hover:border-ds-hairline-strong hover:bg-ds-surface-subtle hover:text-ds-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface",
        copied && "border-safe-border bg-safe-soft text-safe hover:bg-safe-soft hover:text-safe",
        className,
      )}
    >
      {copied ? (
        <>
          <Check className="size-3" aria-hidden="true" />
          <span>已复制</span>
        </>
      ) : (
        <>
          <Copy className="size-3" aria-hidden="true" />
          <span>复制</span>
        </>
      )}
    </button>
  );
}
