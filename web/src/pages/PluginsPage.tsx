import { type FormEvent, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  type AuthSession,
  type ExecuteIntentResult,
  type PluginInfo,
  executeIntent,
  fetchPlugins,
} from "../api/client";

interface PluginsPageProps {
  session: AuthSession;
  onAuthExpired: () => void;
}

interface SelectableTool {
  key: string;
  pluginId: string;
  toolName: string;
  riskLevel: string;
}

function defaultArgumentsJson(tool: SelectableTool | null): string {
  if (tool && tool.pluginId === "demo-ops" && tool.toolName === "ping_asset") {
    return JSON.stringify({ target: "10.0.0.1" }, null, 2);
  }
  return "{}";
}

function formatApiError(err: unknown, onAuthExpired: () => void, fallback: string): string | null {
  if (err instanceof ApiError && err.status === 401) {
    onAuthExpired();
    return null;
  }
  if (err instanceof ApiError) {
    return `[${err.errorCode}] ${err.message}`;
  }
  return fallback;
}

export function PluginsPage({ session, onAuthExpired }: PluginsPageProps) {
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedToolKey, setSelectedToolKey] = useState("");
  const [argumentsJson, setArgumentsJson] = useState('{\n  "target": "10.0.0.1"\n}');
  const [running, setRunning] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<ExecuteIntentResult | null>(null);

  const readTools = useMemo<SelectableTool[]>(() => {
    return plugins.flatMap((plugin) =>
      plugin.tools
        .filter((tool) => tool.risk_level === "read")
        .map((tool) => ({
          key: `${plugin.id}/${tool.name}`,
          pluginId: plugin.id,
          toolName: tool.name,
          riskLevel: tool.risk_level,
        })),
    );
  }, [plugins]);

  const activeTool = useMemo(
    () => readTools.find((item) => item.key === selectedToolKey) ?? readTools[0] ?? null,
    [readTools, selectedToolKey],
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
          const firstRead = items
            .flatMap((plugin) =>
              plugin.tools
                .filter((tool) => tool.risk_level === "read")
                .map((tool) => ({
                  key: `${plugin.id}/${tool.name}`,
                  pluginId: plugin.id,
                  toolName: tool.name,
                  riskLevel: tool.risk_level,
                })),
            )[0] ?? null;
          setArgumentsJson(defaultArgumentsJson(firstRead));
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
    const nextTool = readTools.find((item) => item.key === nextKey) ?? null;
    setArgumentsJson(defaultArgumentsJson(nextTool));
    setProbeError(null);
    setProbeResult(null);
  }

  async function handleExecuteTool(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeTool) return;
    setProbeError(null);
    setProbeResult(null);

    let parsedArgs: unknown;
    try {
      parsedArgs = argumentsJson.trim() ? JSON.parse(argumentsJson) : {};
    } catch {
      setProbeError("调用参数必须是合法的 JSON 对象");
      return;
    }
    if (parsedArgs === null || typeof parsedArgs !== "object" || Array.isArray(parsedArgs)) {
      setProbeError("调用参数必须是 JSON 对象（例如 {\"target\": \"10.0.0.1\"}）");
      return;
    }

    setRunning(true);
    try {
      const result = await executeIntent(session.accessToken, {
        plugin_id: activeTool.pluginId,
        tool_name: activeTool.toolName,
        arguments: parsedArgs as Record<string, unknown>,
      });
      setProbeResult(result);
    } catch (err) {
      const msg = formatApiError(err, onAuthExpired, `调用 ${activeTool.toolName} 失败`);
      if (msg) setProbeError(msg);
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
                      <span className="badge badge-info">{tool.risk_level}</span>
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
          <h2 className="plugin-title">只读工具触发测试：{activeTool.key}</h2>
          <p style={{ margin: "6px 0 0", color: "var(--muted)", fontSize: 13 }}>
            请求将经 PolicyEngine 判定 RiskLevel、签发 60s 一次性 ExecutionToken 并由 ToolBus
            原子消费后执行。
          </p>

          <form className="probe-form" onSubmit={handleExecuteTool}>
            {readTools.length > 1 && (
              <div className="field">
                <label htmlFor="tool-select">目标工具</label>
                <select
                  id="tool-select"
                  value={activeTool.key}
                  onChange={(e) => handleSelectTool(e.target.value)}
                >
                  {readTools.map((tool) => (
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
                placeholder='例如 {"target": "10.0.0.1"}'
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={running}>
              {running ? "执行中..." : `触发 ${activeTool.toolName}`}
            </button>
          </form>

          {probeError && (
            <div className="alert-error" role="alert" style={{ marginTop: 14, marginBottom: 0 }}>
              {probeError}
            </div>
          )}

          {probeResult && (
            <div className="result-box" data-testid="ping-result">
              <div className="result-grid">
                <div>
                  <div className="result-label">PolicyDecision</div>
                  <div>
                    <span className="badge badge-ok">{probeResult.verdict}</span>{" "}
                    <code>{probeResult.risk_level}</code>
                  </div>
                </div>
                <div>
                  <div className="result-label">执行主体（actor_id）</div>
                  <div>
                    <code>{probeResult.actor_id}</code>
                  </div>
                </div>
                <div>
                  <div className="result-label">trace_id</div>
                  <div>
                    <code className="hash-code">{probeResult.trace_id}</code>
                  </div>
                </div>
                <div>
                  <div className="result-label">intent_sha256</div>
                  <div>
                    <code className="hash-code">{probeResult.intent_sha256}</code>
                  </div>
                </div>
              </div>
              <pre className="result-pre">{JSON.stringify(probeResult.output, null, 2)}</pre>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
