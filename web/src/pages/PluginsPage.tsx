import { type FormEvent, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  type AuthSession,
  type ExecuteIntentResult,
  type PendingApprovalResult,
  type PluginInfo,
  type RiskLevel,
  executeIntent,
  fetchPlugins,
  formatApiError,
} from "../api/client";

interface PluginsPageProps {
  session: AuthSession;
  onAuthExpired: () => void;
}

interface SelectableTool {
  key: string;
  pluginId: string;
  toolName: string;
  riskLevel: RiskLevel;
}

function riskBadgeClass(riskLevel: RiskLevel): string {
  return riskLevel === "read" ? "badge badge-info" : "badge badge-warn";
}

export function PluginsPage({ session, onAuthExpired }: PluginsPageProps) {
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedToolKey, setSelectedToolKey] = useState("");
  const [argumentsJson, setArgumentsJson] = useState("{}");
  const [running, setRunning] = useState(false);
  const [execError, setExecError] = useState<string | null>(null);
  const [execResult, setExecResult] = useState<ExecuteIntentResult | null>(null);
  const [pendingApproval, setPendingApproval] = useState<PendingApprovalResult | null>(null);

  const allTools = useMemo<SelectableTool[]>(() => {
    return plugins.flatMap((plugin) =>
      plugin.tools.map((tool) => ({
        key: `${plugin.id}/${tool.name}`,
        pluginId: plugin.id,
        toolName: tool.name,
        riskLevel: tool.risk_level,
      })),
    );
  }, [plugins]);

  const activeTool = useMemo(
    () => allTools.find((item) => item.key === selectedToolKey) ?? allTools[0] ?? null,
    [allTools, selectedToolKey],
  );

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setLoadError(null);
      try {
        const items = await fetchPlugins(session.accessToken);
        if (active) {
          setPlugins(items);
        }
      } catch (err) {
        if (!active) return;
        const msg = formatApiError(err, onAuthExpired, "加载插件列表失败");
        if (msg) setLoadError(msg);
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [session.accessToken, onAuthExpired]);

  function handleSelectTool(nextKey: string) {
    setSelectedToolKey(nextKey);
    setArgumentsJson("{}");
    setExecError(null);
    setExecResult(null);
    setPendingApproval(null);
  }

  async function handleExecuteTool(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeTool) return;
    setExecError(null);
    setExecResult(null);
    setPendingApproval(null);

    let parsedArgs: unknown;
    try {
      parsedArgs = argumentsJson.trim() ? JSON.parse(argumentsJson) : {};
    } catch {
      setExecError("调用参数必须是合法的 JSON 对象");
      return;
    }
    if (parsedArgs === null || typeof parsedArgs !== "object" || Array.isArray(parsedArgs)) {
      setExecError('调用参数必须是 JSON 对象（例如 {"target": "10.0.0.1"}）');
      return;
    }

    setRunning(true);
    try {
      const outcome = await executeIntent(session.accessToken, {
        plugin_id: activeTool.pluginId,
        tool_name: activeTool.toolName,
        arguments: parsedArgs as Record<string, unknown>,
      });
      if (outcome.kind === "pending_approval") {
        setPendingApproval(outcome.data);
      } else {
        setExecResult(outcome.data);
      }
    } catch (err) {
      const msg = formatApiError(err, onAuthExpired, `调用 ${activeTool.toolName} 失败`);
      if (msg) setExecError(msg);
    } finally {
      setRunning(false);
    }
  }

  return (
    <div>
      <div className="page-header">
        <h1>Plugins 插件中心</h1>
        <span className="badge badge-info">已加载 {plugins.length} 个白名单插件</span>
      </div>

      {loadError && (
        <div className="alert-error" role="alert">
          {loadError}
        </div>
      )}

      {loading ? (
        <div className="card">正在加载已验证插件...</div>
      ) : (
        plugins.map((plugin) => (
          <section className="card" key={plugin.id}>
            <div className="plugin-header">
              <div>
                <h2 className="plugin-title">
                  {plugin.name} (<code>{plugin.id}</code>)
                </h2>
                <p style={{ margin: "4px 0 0", color: "var(--muted)", fontSize: 14 }}>
                  {plugin.description}
                </p>
              </div>
              <span className="badge badge-ok">
                {plugin.verified ? "SHA-256 哈希校验通过" : "未校验"}
              </span>
            </div>

            <div className="meta-row">
              <span>版本：v{plugin.version}</span>
              <span>写权限：{plugin.permissions.write_ops ? "允许" : "仅只读"}</span>
              <span>
                SHA-256：<code className="hash-code">{plugin.sha256}</code>
              </span>
            </div>

            <table className="table">
              <thead>
                <tr>
                  <th>工具名</th>
                  <th>RiskLevel</th>
                  <th>入口</th>
                  <th>超时</th>
                </tr>
              </thead>
              <tbody>
                {plugin.tools.map((tool) => (
                  <tr key={tool.name}>
                    <td>
                      <code>{tool.name}</code>
                    </td>
                    <td>
                      <span className={riskBadgeClass(tool.risk_level)}>{tool.risk_level}</span>
                    </td>
                    <td>
                      <code>{tool.entrypoint}</code>
                    </td>
                    <td>{tool.timeout_sec}s</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))
      )}

      {activeTool && (
        <section className="card">
          <div className="plugin-header">
            <h2 className="plugin-title">工具触发测试：{activeTool.key}</h2>
            <span className={riskBadgeClass(activeTool.riskLevel)}>{activeTool.riskLevel}</span>
          </div>
          <p style={{ margin: "4px 0 0", color: "var(--muted)", fontSize: 13 }}>
            {activeTool.riskLevel === "read"
              ? "只读工具：经 PolicyEngine 判定后签发 60s 一次性 ExecutionToken，由 ToolBus 原子消费执行。"
              : "写操作工具：经 PolicyEngine 拦截生成 PENDING 审批单与 ApproverAgent 风险预审摘要，需 admin 批准后才签发令牌执行。"}
          </p>

          <form className="probe-form" onSubmit={handleExecuteTool}>
            {allTools.length > 1 && (
              <div className="field">
                <label htmlFor="tool-select">目标工具</label>
                <select
                  id="tool-select"
                  value={activeTool.key}
                  onChange={(e) => handleSelectTool(e.target.value)}
                >
                  {allTools.map((tool) => (
                    <option key={tool.key} value={tool.key}>
                      {tool.key} ({tool.riskLevel})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="field">
              <label htmlFor="tool-arguments">调用参数（JSON）</label>
              <input
                id="tool-arguments"
                type="text"
                value={argumentsJson}
                onChange={(e) => setArgumentsJson(e.target.value)}
                placeholder='例如 {"target": "10.0.0.1"} 或 {"service_name": "nvr-gateway"}'
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={running}>
              {running ? "提交中..." : `触发 ${activeTool.toolName}`}
            </button>
          </form>

          {execError && (
            <div className="alert-error" role="alert" style={{ marginTop: 14, marginBottom: 0 }}>
              {execError}
            </div>
          )}

          {pendingApproval && (
            <div className="pending-box" data-testid="approval-pending-box">
              <div className="plugin-header">
                <strong>写操作已拦截，等待人工审批（HTTP 202）</strong>
                <Link to="/approvals" className="btn btn-primary">
                  前往审批中心
                </Link>
              </div>
              <div className="result-grid">
                <div>
                  <div className="result-label">approval_id</div>
                  <div>
                    <code className="hash-code">{pendingApproval.approval_id}</code>
                  </div>
                </div>
                <div>
                  <div className="result-label">intent_sha256</div>
                  <div>
                    <code className="hash-code">{pendingApproval.intent_sha256}</code>
                  </div>
                </div>
                <div>
                  <div className="result-label">trace_id</div>
                  <div>
                    <Link
                      to={`/audit-traces?trace_id=${encodeURIComponent(pendingApproval.trace_id)}`}
                      className="trace-link"
                    >
                      <code className="hash-code">{pendingApproval.trace_id}</code>
                    </Link>
                  </div>
                </div>
              </div>
              {pendingApproval.risk_summary && (
                <div className="advisory-box">
                  <div className="result-label">ApproverAgent 风险预审摘要（Advisory Only）</div>
                  <div>{pendingApproval.risk_summary}</div>
                </div>
              )}
            </div>
          )}

          {execResult && (
            <div className="result-box" data-testid="exec-result">
              <div className="result-grid">
                <div>
                  <div className="result-label">PolicyDecision</div>
                  <div>
                    <span className="badge badge-ok">{execResult.verdict}</span>{" "}
                    <code>{execResult.risk_level}</code>
                  </div>
                </div>
                <div>
                  <div className="result-label">执行主体（actor_id）</div>
                  <div>
                    <code>{execResult.actor_id}</code>
                  </div>
                </div>
                <div>
                  <div className="result-label">trace_id</div>
                  <div>
                    <Link
                      to={`/audit-traces?trace_id=${encodeURIComponent(execResult.trace_id)}`}
                      className="trace-link"
                    >
                      <code className="hash-code">{execResult.trace_id}</code>
                    </Link>
                  </div>
                </div>
                <div>
                  <div className="result-label">intent_sha256</div>
                  <div>
                    <code className="hash-code">{execResult.intent_sha256}</code>
                  </div>
                </div>
              </div>
              <pre className="result-pre">{JSON.stringify(execResult.output, null, 2)}</pre>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
