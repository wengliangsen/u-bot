import { Link } from "react-router-dom";

interface TraceLinkProps {
  traceId: string;
}

export function TraceLink({ traceId }: TraceLinkProps) {
  return (
    <Link to={`/audit-traces?trace_id=${encodeURIComponent(traceId)}`} className="trace-link">
      <code className="hash-code">{traceId}</code>
    </Link>
  );
}
