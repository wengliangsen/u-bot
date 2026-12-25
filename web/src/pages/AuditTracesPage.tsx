import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  type AuditPlane,
  type AuditStatus,
  type AuditTraceDetail,
  type AuditTraceSummary,
  type AuthSession,
  fetchAuditTraceDetail,
  fetchAuditTraces,
  formatApiError,
} from "../api/client";
import { useConsole } from "../components/ConsoleContext";

interface AuditTracesPageProps {
  session: AuthSession;
  onAuthExpired: () => void;
}

const PAGE_SIZE = 15;

const PLANE_FILTERS: Array<{ label: string; value?: AuditPlane }> = [
  { label: "全部层级" },
  { label: "decision 决策层", value: "decision" },
  { label: "control 控制层", value: "control" },
  { label: "execution 执行层", value: "execution" },
];

const STATUS_FILTERS: Array<{ label: string; value?: AuditStatus }> = [
  { label: "全部状态" },
  { label: "COMPLETED", value: "COMPLETED" },
  { label: "STARTED", value: "STARTED" },
  { label: "DENIED", value: "DENIED" },
  { label: "FAILED", value: "FAILED" },
];

const PLANE_META: Record<AuditPlane, { label: string; badgeClass: string }> = {
  decision: { label: "decision 决策层", badgeClass: "badge badge-plane-decision" },
  control: { label: "control 控制层", badgeClass: "badge badge-plane-control" },
  execution: { label: "execution 执行层", badgeClass: "badge badge-plane-execution" },
};

function statusBadgeClass(status: AuditStatus): string {
  switch (status) {
    case "COMPLETED":
      return "badge badge-ok";
    case "STARTED":
      return "badge badge-info";
    case "DENIED":
      return "badge badge-warn";
    case "FAILED":
      return "badge badge-err";
  }
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const ms = String(date.getMilliseconds()).padStart(3, "0");
  return `${date.toLocaleString()}.${ms}`;
}

function formatDurationMs(startedAt: string, endedAt: string): string {
  const start = new Date(startedAt).getTime();
  const end = new Date(endedAt).getTime();
  if (Number.isNaN(start) || Number.isNaN(end)) {
    return "-";
  }
  const diff = Math.max(0, end - start);
  return diff >= 1000 ? `${(diff / 1000).toFixed(2)}s` : `${diff}ms`;
}

export function AuditTracesPage({ session, onAuthExpired }: AuditTracesPageProps) {
  const { dataVersion } = useConsole();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedTraceId = (searchParams.get("trace_id") ?? "").trim() || null;

  const [lookupInput, setLookupInput] = useState(selectedTraceId ?? "");
  const [planeFilter, setPlaneFilter] = useState<AuditPlane | undefined>(undefined);
  const [statusFilter, setStatusFilter] = useState<AuditStatus | undefined>(undefined);
  const [page, setPage] = useState(1);

  const [traces, setTraces] = useState<AuditTraceSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [hasNext, setHasNext] = useState(false);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [detail, setDetail] = useState<AuditTraceDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const listSeqRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);
  const lastDataVersionRef = useRef(dataVersion);

  useEffect(() => {
    setLookupInput(selectedTraceId ?? "");
  }, [selectedTraceId]);

  const loadTraces = useCallback(async () => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const seq = ++listSeqRef.current;

    setListLoading(true);
    setListError(null);
    try {
      const result = await fetchAuditTraces(
        session.accessToken,
        {
          page,
          pageSize: PAGE_SIZE,
          plane: planeFilter,
          status: statusFilter,
        },
        controller.signal,
      );
      if (!controller.signal.aborted && seq === listSeqRef.current) {
        setTraces(result.traces);
        setTotal(result.total);
        setHasNext(result.has_next);
      }
    } catch (err) {
      if (controller.signal.aborted || seq !== listSeqRef.current) {
        return;
      }
      const msg = formatApiError(err, onAuthExpired, "加载审计轨迹列表失败");
      if (msg) {
        setTraces([]);
        setTotal(0);
        setHasNext(false);
        setListError(msg);
      }
    } finally {
      if (!controller.signal.aborted && seq === listSeqRef.current) {
        setListLoading(false);
      }
    }
  }, [session.accessToken, page, planeFilter, statusFilter, onAuthExpired]);

  const loadTraceDetail = useCallback(
    async (traceId: string) => {
      detailAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;
      const seq = ++detailSeqRef.current;

      setDetailLoading(true);
      setDetailError(null);
      setDetail(null);
      try {
        const result = await fetchAuditTraceDetail(session.accessToken, traceId, controller.signal);
        if (!controller.signal.aborted && seq === detailSeqRef.current) {
          setDetail(result);
        }
      } catch (err) {
        if (controller.signal.aborted || seq !== detailSeqRef.current) {
          return;
        }
        const msg = formatApiError(err, onAuthExpired, `加载 trace ${traceId} 时间线失败`);
        if (msg) {
          setDetailError(msg);
        }
      } finally {
        if (!controller.signal.aborted && seq === detailSeqRef.current) {
          setDetailLoading(false);
        }
      }
    },
    [session.accessToken, onAuthExpired],
  );

  useEffect(() => {
    void loadTraces();
    return () => {
      listSeqRef.current += 1;
      listAbortRef.current?.abort();
    };
  }, [loadTraces]);

  useEffect(() => {
    if (dataVersion === lastDataVersionRef.current) {
      return;
    }
    lastDataVersionRef.current = dataVersion;
    void loadTraces();
  }, [dataVersion, loadTraces]);

  useEffect(() => {
    if (!selectedTraceId) {
      detailSeqRef.current += 1;
      detailAbortRef.current?.abort();
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    void loadTraceDetail(selectedTraceId);
    return () => {
      detailSeqRef.current += 1;
      detailAbortRef.current?.abort();
    };
  }, [selectedTraceId, loadTraceDetail]);

  function selectTrace(traceId: string | null) {
    if (!traceId) {
      setSearchParams({});
      return;
    }
    setSearchParams({ trace_id: traceId });
  }

  function handleLookupSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = lookupInput.trim();
    if (!cleaned) {
      selectTrace(null);
      return;
    }
    if (cleaned === selectedTraceId) {
      void loadTraceDetail(cleaned);
    } else {
      selectTrace(cleaned);
    }
  }

  function handleRefreshAll() {
    void loadTraces();
    if (selectedTraceId) {
      void loadTraceDetail(selectedTraceId);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>AuditTraces 全链路审计回放</h1>
          <p style={{ margin: "4px 0 0", color: "var(--muted)", fontSize: 13 }}>
            只追加（Append-Only）脱敏 <code>AuditSpan</code> 时间线：按 <code>trace_id</code>{" "}
            还原跨决策层（decision）、安全控制层（control）与执行层（execution）的完整经过。
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="badge badge-info">共 {total} 条 Trace</span>
          <button type="button" className="btn btn-secondary" onClick={handleRefreshAll}>
            刷新列表
          </button>
        </div>
      </div>

      <section className="card">
        <form className="audit-lookup-form" onSubmit={handleLookupSubmit}>
          <div className="field" style={{ marginBottom: 0, flex: 1, minWidth: 260 }}>
            <label htmlFor="trace-id-lookup">按 trace_id 精准回放</label>
            <input
              id="trace-id-lookup"
              type="text"
              value={lookupInput}
              onChange={(e) => setLookupInput(e.target.value)}
              placeholder="输入或粘贴 trace_id（例如审批或执行结果中的 UUID）"
            />
          </div>
          <button type="submit" className="btn btn-primary">
            回放时间线
          </button>
          {selectedTraceId && (
            <button type="button" className="btn btn-secondary" onClick={() => selectTrace(null)}>
              关闭回放
            </button>
          )}
        </form>
      </section>

      {selectedTraceId && (
        <section className="card" data-testid="audit-trace-replay">
          <div className="plugin-header">
            <div>
              <h2 className="plugin-title">
                Trace 时间线回放：<code className="hash-code">{selectedTraceId}</code>
              </h2>
              {detail && (
                <div className="meta-row" style={{ marginBottom: 0, marginTop: 6 }}>
                  <span>Span 数：{detail.span_count}</span>
                  <span>耗时：{formatDurationMs(detail.started_at, detail.ended_at)}</span>
                  <span>起始：{formatTimestamp(detail.started_at)}</span>
                </div>
              )}
            </div>
            {detail && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {detail.planes.map((plane) => (
                  <span key={plane} className={PLANE_META[plane].badgeClass}>
                    {PLANE_META[plane].label}
                  </span>
                ))}
              </div>
            )}
          </div>

          {detailLoading && <div style={{ marginTop: 12 }}>正在加载三层脱敏审计时间线...</div>}
          {detailError && (
            <div className="alert-error" role="alert" style={{ marginTop: 12, marginBottom: 0 }}>
              {detailError}
            </div>
          )}

          {detail && (
            <ol className="audit-timeline">
              {detail.spans.map((span, index) => (
                <li
                  key={span.id}
                  className="audit-span-card"
                  data-testid={`audit-span-${span.plane}-${span.action}`}
                >
                  <div className="plugin-header" style={{ marginBottom: 8 }}>
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                      <span className="audit-step-index">#{index + 1}</span>
                      <span className={PLANE_META[span.plane].badgeClass}>
                        {PLANE_META[span.plane].label}
                      </span>
                      <code>{span.action}</code>
                      <span className={statusBadgeClass(span.status)}>{span.status}</span>
                    </div>
                    <span style={{ fontSize: 12, color: "var(--muted)" }}>
                      {formatTimestamp(span.created_at)}
                    </span>
                  </div>

                  <div className="meta-row" style={{ marginBottom: 8 }}>
                    <span>
                      主体：<code>{span.actor_id}</code>
                    </span>
                    {span.plugin_id && (
                      <span>
                        插件/工具：
                        <code>
                          {span.plugin_id}
                          {span.tool_name ? `/${span.tool_name}` : ""}
                        </code>
                      </span>
                    )}
                    {span.skill_id && (
                      <span>
                        Skill：<code className="hash-code">{span.skill_id}</code>
                      </span>
                    )}
                    {span.parent_span_id && (
                      <span>
                        parent_span：<code className="hash-code">{span.parent_span_id}</code>
                      </span>
                    )}
                    <span>
                      span_id：<code className="hash-code">{span.id}</code>
                    </span>
                  </div>

                  {Object.keys(span.payload_json).length > 0 && (
                    <pre className="result-pre">{JSON.stringify(span.payload_json, null, 2)}</pre>
                  )}
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      <div className="filter-tabs" role="tablist" aria-label="按三权分立层级筛选">
        {PLANE_FILTERS.map((item) => {
          const isActive = planeFilter === item.value;
          return (
            <button
              key={item.label}
              type="button"
              className={isActive ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
              onClick={() => {
                setPlaneFilter(item.value);
                setPage(1);
              }}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="filter-tabs" role="tablist" aria-label="按审计状态筛选">
        {STATUS_FILTERS.map((item) => {
          const isActive = statusFilter === item.value;
          return (
            <button
              key={item.label}
              type="button"
              className={isActive ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
              onClick={() => {
                setStatusFilter(item.value);
                setPage(1);
              }}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {listError && (
        <div className="alert-error" role="alert">
          {listError}
        </div>
      )}

      {listLoading && traces.length === 0 ? (
        <div className="card">正在加载审计轨迹摘要...</div>
      ) : listError ? null : traces.length === 0 ? (
        <div className="card">当前筛选条件下暂无审计轨迹记录。</div>
      ) : (
        <section
          className="card"
          aria-busy={listLoading}
          style={{
            padding: 0,
            overflow: "hidden",
            opacity: listLoading ? 0.65 : 1,
            transition: "opacity 120ms ease",
          }}
        >
          <div className="table-scroll">
            <table className="table audit-traces-table" style={{ marginTop: 0 }}>
              <thead>
                <tr>
                  <th>trace_id</th>
                  <th>涉及层级</th>
                  <th>动作摘要</th>
                  <th>主体 / 目标</th>
                  <th>状态</th>
                  <th>最近时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {traces.map((trace) => {
                  const isSelected = trace.trace_id === selectedTraceId;
                  return (
                    <tr
                      key={trace.trace_id}
                      className={isSelected ? "audit-trace-row selected" : "audit-trace-row"}
                      data-testid={`trace-row-${trace.trace_id}`}
                    >
                      <td>
                        <code className="hash-code audit-trace-id" title={trace.trace_id}>
                          {trace.trace_id}
                        </code>
                        <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>
                          {trace.span_count} spans
                        </div>
                      </td>
                      <td>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                          {trace.planes.map((plane) => (
                            <span key={plane} className={PLANE_META[plane].badgeClass}>
                              {plane}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                          {trace.actions.map((action) => (
                            <code key={action} className="hash-code audit-action-chip">
                              {action}
                            </code>
                          ))}
                        </div>
                      </td>
                      <td>
                        <div>
                          <code>{trace.actor_ids.join(", ")}</code>
                        </div>
                        {trace.plugin_id && (
                          <div style={{ fontSize: 12, color: "var(--muted)" }}>
                            {trace.plugin_id}
                            {trace.tool_name ? `/${trace.tool_name}` : ""}
                          </div>
                        )}
                        {trace.skill_id && (
                          <div style={{ fontSize: 12, color: "var(--muted)" }}>
                            skill: {trace.skill_id}
                          </div>
                        )}
                      </td>
                      <td>
                        <span className={statusBadgeClass(trace.latest_status)}>
                          {trace.latest_status}
                        </span>
                      </td>
                      <td style={{ whiteSpace: "nowrap", fontSize: 12, color: "var(--muted)" }}>
                        {formatTimestamp(trace.ended_at)}
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <button
                          type="button"
                          className={
                            isSelected ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"
                          }
                          onClick={() => selectTrace(trace.trace_id)}
                        >
                          {isSelected ? "已展开" : "查看时间线"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="pagination-bar">
            <span style={{ fontSize: 13, color: "var(--muted)" }}>
              第 {page} / {totalPages} 页（共 {total} 条）
            </span>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                上一页
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={!hasNext}
                onClick={() => setPage((p) => p + 1)}
              >
                下一页
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
