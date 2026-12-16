import { type FormEvent, useEffect, useState } from "react";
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

export function PluginsPage({ session, onAuthExpired }: PluginsPageProps) {
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [target, setTarget] = useState("10.0.0.1");
  const [running, setRunning] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<ExecuteIntentResult | null>(null);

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
        if (err instanceof ApiError && err.status === 401) {
          onAuthExpired();
          return;
        }
        setLoadError(err instanceof ApiError ? `[${err.errorCode}] ${err.message}` : "加载插件列表失败");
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

  async function handleRunPing(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setProbeError(null);
    setProbeResult(null);
    setRunning(true);
    try {
      const result = await executeIntent(session.accessToken, {
        plugin_id: "demo-ops",
        tool_name: "ping_asset",
        arguments: { target: target.trim() },
      });
      setProbeResult(result);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onAuthExpired();
        return;
      }
      if (err instanceof ApiError) {
        setProbeError(`[${err.errorCode}] ${err.message}`);
      } else {
        setProbeError("调用 ping_asset 失败");
      }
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

      <section className="card">
        <h2 className="plugin-title">只读探针测试：demo-ops / ping_asset</h2>
        <p style={{ margin: "6px 0 0", color: "var(--muted)", fontSize: 13 }}>
          请求将经 PolicyEngine 判定 RiskLevel、签发 60s 一次性 ExecutionToken 并由 ToolBus
          原子消费后执行。
        </p>

        <form className="probe-form" onSubmit={handleRunPing}>
          <div className="field">
            <label htmlFor="ping-target">目标地址（target）</label>
            <input
              id="ping-target"
              type="text"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="例如 10.0.0.1"
              required
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={running}>
            {running ? "执行中..." : "触发 ping_asset"}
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
    </div>
  );
}
