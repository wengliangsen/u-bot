import type { MouseEvent } from "react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";

interface TraceLinkProps {
  traceId: string;
  onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void;
  className?: string;
}

export function TraceLink({ traceId, onNavigate, className }: TraceLinkProps) {
  return (
    <Link
      to={`/audit-traces?trace_id=${encodeURIComponent(traceId)}`}
      onClick={onNavigate}
      className={cn(
        "group inline-flex max-w-full items-center rounded no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface",
        className,
      )}
    >
      <code className="break-all rounded bg-ds-surface-muted px-1.5 py-0.5 font-mono text-xs text-ds-ink-secondary transition-colors group-hover:bg-brand-soft group-hover:text-brand-soft-text group-hover:underline">
        {traceId}
      </code>
    </Link>
  );
}
