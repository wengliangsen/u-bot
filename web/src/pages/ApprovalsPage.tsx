import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ApprovalInfo,
  type ApprovalStatus,
  type ApproveExecutionResult,
  type AuthSession,
  approveApproval,
  fetchApprovals,
  formatApiError,
  rejectApproval,
} from "../api/client";
import { useConsole } from "../components/ConsoleContext";
import { TraceLink } from "../components/TraceLink";

interface ApprovalsPageProps {
  session: AuthSession;
  onAuthExpired: () => void;
}

const STATUS_FILTERS: Array<{ label: string; value?: ApprovalStatus }> = [
  { label: "全部" },
  { label: "待审批 (PENDING)", value: "PENDING" },
  { label: "已换票执行 (TOKEN_ISSUED)", value: "TOKEN_ISSUED" },
  { label: "已拒绝 (REJECTED)", value: "REJECTED" },
  { label: "已过期 (EXPIRED)", value: "EXPIRED" },
];

function statusBadgeClass(status: ApprovalStatus): string {
  switch (status) {
    case "PENDING":
      return "badge badge-warn";
    case "APPROVED":
    case "TOKEN_ISSUED":
      return "badge badge-ok";
    case "REJECTED":
    case "REVOKED":
    case "EXPIRED":
      return "badge badge-err";
  }
}

export function ApprovalsPage({ session, onAuthExpired }: ApprovalsPageProps) {
  const { dataVersion, refreshSidebarCounts } = useConsole();
  const [statusFilter, setStatusFilter] = useState<ApprovalStatus | undefined>(undefined);
  const [approvals, setApprovals] = useState<ApprovalInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [lastExecution, setLastExecution] = useState<ApproveExecutionResult | null>(null);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastDataVersionRef = useRef(dataVersion);

  const loadApprovals = useCallback(
    async (options?: { preserveError?: boolean }) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const seq = ++requestSeqRef.current;

      setLoading(true);
      if (!options?.preserveError) {
        setError(null);
      }
      try {
        const items = await fetchApprovals(session.accessToken, statusFilter, controller.signal);
        if (seq === requestSeqRef.current) {
          setApprovals(items);
        }
      } catch (err) {
        if (controller.signal.aborted || seq !== requestSeqRef.current) {
          return;
        }
        const msg = formatApiError(err, onAuthExpired, "加载审批单列表失败");
        if (msg && !options?.preserveError) {
          setError(msg);
        }
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [session.accessToken, statusFilter, onAuthExpired],
  );

  useEffect(() => {
    void loadApprovals();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadApprovals]);

  useEffect(() => {
    if (dataVersion === lastDataVersionRef.current) {
      return;
    }
    lastDataVersionRef.current = dataVersion;
    void loadApprovals();
  }, [dataVersion, loadApprovals]);

  async function handleApprove(approvalId: string) {
    setBusyId(approvalId);
    setError(null);
    setLastExecution(null);
    try {
      const result = await approveApproval(session.accessToken, approvalId);
      setLastExecution(result);
      await loadApprovals();
      refreshSidebarCounts();
    } catch (err) {
      const msg = formatApiError(err, onAuthExpired, "批准执行失败");
      if (msg) {
        setError(msg);
        await loadApprovals({ preserveError: true });
        refreshSidebarCounts();
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleReject(approvalId: string) {
    const reason = (rejectReasons[approvalId] ?? "").trim();
    if (!reason) {
      setError("请填写拒绝原因后再提交");
      return;
    }
    setBusyId(approvalId);
    setError(null);
    try {
      await rejectApproval(session.accessToken, approvalId, reason);
      setRejectReasons((prev) => ({ ...prev, [approvalId]: "" }));
      await loadApprovals();
      refreshSidebarCounts();
    } catch (err) {
      const msg = formatApiError(err, onAuthExpired, "拒绝审批单失败");
      if (msg) {
        setError(msg);
        await loadApprovals({ preserveError: true });
        refreshSidebarCounts();
      }
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div>
      <div className="page-header">
        <h1>Approvals 审批中心</h1>
        <button type="button" className="btn btn-secondary" onClick={() => void loadApprovals()}>
          刷新列表
        </button>
      </div>

      <div className="filter-tabs" role="tablist">
        {STATUS_FILTERS.map((item) => {
          const isActive = statusFilter === item.value;
          return (
            <button
              key={item.label}
              type="button"
              className={isActive ? "btn btn-primary" : "btn btn-secondary"}
              onClick={() => setStatusFilter(item.value)}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {session.role !== "admin" && (
        <div className="advisory-box" style={{ marginBottom: 16 }}>
          当前登录角色为 <code>{session.role}</code>，仅 <code>admin</code>{" "}
          角色可执行审批批准或拒绝操作。
        </div>
      )}

      {error && (
        <div className="alert-error" role="alert">
          {error}
        </div>
      )}

      {lastExecution && (
        <section className="card" data-testid="approval-exec-result">
          <div className="plugin-header">
            <h2 className="plugin-title">审批批准并执行完成</h2>
            <span className="badge badge-ok">{lastExecution.approval.status}</span>
          </div>
          <div className="result-grid">
            <div>
              <div className="result-label">approval_id</div>
              <div>
                <code className="hash-code">{lastExecution.approval.id}</code>
              </div>
            </div>
            <div>
              <div className="result-label">trace_id</div>
              <div>
                <TraceLink traceId={lastExecution.trace_id} />
              </div>
            </div>
            <div>
              <div className="result-label">intent_sha256</div>
              <div>
                <code className="hash-code">{lastExecution.intent_sha256}</code>
              </div>
            </div>
          </div>
          <pre className="result-pre">{JSON.stringify(lastExecution.output, null, 2)}</pre>
        </section>
      )}

      {loading ? (
        <div className="card">正在加载审批单...</div>
      ) : approvals.length === 0 ? (
        <div className="card">当前筛选条件下暂无审批单。</div>
      ) : (
        approvals.map((item) => (
          <section className="card" key={item.id} data-testid={`approval-card-${item.id}`}>
            <div className="plugin-header">
              <div>
                <h2 className="plugin-title">
                  <code>
                    {item.plugin_id}/{item.tool_name}
                  </code>
                </h2>
                <div className="meta-row" style={{ marginBottom: 0, marginTop: 4 }}>
                  <span>
                    申请主体：<code>{item.actor_id}</code>
                  </span>
                  <span>
                    RiskLevel：<span className="badge badge-warn">{item.risk_level}</span>
                  </span>
                  <span>过期时间：{new Date(item.expires_at).toLocaleString()}</span>
                </div>
              </div>
              <span className={statusBadgeClass(item.status)}>{item.status}</span>
            </div>

            <div className="result-grid" style={{ marginTop: 12 }}>
              <div>
                <div className="result-label">approval_id</div>
                <div>
                  <code className="hash-code">{item.id}</code>
                </div>
              </div>
              <div>
                <div className="result-label">intent_sha256</div>
                <div>
                  <code className="hash-code">{item.intent_sha256}</code>
                </div>
              </div>
              <div>
                <div className="result-label">trace_id</div>
                <div>
                  <TraceLink traceId={item.trace_id} />
                </div>
              </div>
              {item.approved_by && (
                <div>
                  <div className="result-label">处理人</div>
                  <div>
                    <code>{item.approved_by}</code>
                  </div>
                </div>
              )}
            </div>

            {item.risk_summary && (
              <div className="advisory-box">
                <div className="result-label">ApproverAgent 风险预审摘要（Advisory Only）</div>
                <div>{item.risk_summary}</div>
              </div>
            )}

            <div style={{ marginTop: 12 }}>
              <div className="result-label" style={{ marginBottom: 4 }}>
                调用参数（arguments）
              </div>
              <pre className="result-pre">{JSON.stringify(item.arguments, null, 2)}</pre>
            </div>

            {item.reject_reason && (
              <div className="alert-error" style={{ marginTop: 12, marginBottom: 0 }}>
                拒绝原因：{item.reject_reason}
              </div>
            )}

            {item.status === "PENDING" && session.role === "admin" && (
              <div className="approval-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyId === item.id}
                  onClick={() => void handleApprove(item.id)}
                >
                  {busyId === item.id ? "执行中..." : "批准并执行"}
                </button>
                <input
                  type="text"
                  className="reject-input"
                  placeholder="填写拒绝原因..."
                  value={rejectReasons[item.id] ?? ""}
                  onChange={(e) =>
                    setRejectReasons((prev) => ({ ...prev, [item.id]: e.target.value }))
                  }
                />
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={busyId === item.id}
                  onClick={() => void handleReject(item.id)}
                >
                  拒绝
                </button>
              </div>
            )}
          </section>
        ))
      )}
    </div>
  );
}
