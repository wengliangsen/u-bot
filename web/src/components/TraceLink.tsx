import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";

interface TraceLinkProps {
  traceId: string;
  onNavigate?: () => void;
  className?: string;
}

export function TraceLink({ traceId, onNavigate, className }: TraceLinkProps) {
  return (
    <Link
      to={`/audit-traces?trace_id=${encodeURIComponent(traceId)}`}
      onClick={onNavigate}
      className={cn(
        "trace-link inline-flex max-w-full items-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface",
        className,
      )}
    >
      <code className="hash-code break-all font-mono text-xs transition-colors hover:bg-brand-soft hover:text-brand-soft-text">
        {traceId}
      </code>
    </Link>
  );
}
