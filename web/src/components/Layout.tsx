import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";
import { NavLink } from "react-router-dom";
import {
  type AuthSession,
  type KillSwitchStatus,
  fetchKillSwitch,
  formatApiError,
  updateKillSwitch,
} from "../api/client";

interface LayoutProps {
  session: AuthSession;
  onLogout: () => void;
  children: ReactNode;
}

const POLL_INTERVAL_MS = 15000;

export function Layout({ session, onLogout, children }: LayoutProps) {
  const [ksStatus, setKsStatus] = useState<KillSwitchStatus | null>(null);
  const [ksLoading, setKsLoading] = useState(true);
  const [ksError, setKsError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [reasonInput, setReasonInput] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const isAdmin = session.role === "admin";

  const refreshKillSwitch = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const status = await fetchKillSwitch(session.accessToken, signal);
        setKsStatus(status);
        setKsError(null);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        const msg = formatApiError(err, onLogout, "读取 KillSwitch 状态失败");
        if (msg !== null) {
          setKsError(msg);
        }
      } finally {
        setKsLoading(false);
      }
    },
    [session.accessToken, onLogout],
  );

  useEffect(() => {
    const controller = new AbortController();
    void refreshKillSwitch(controller.signal);

    const timer = window.setInterval(() => {
      void refreshKillSwitch();
    }, POLL_INTERVAL_MS);
    const handleFocus = () => {
      void refreshKillSwitch();
    };
    window.addEventListener("focus", handleFocus);

    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", handleFocus);
    };
  }, [refreshKillSwitch]);

  const targetActive = !(ksStatus?.active ?? false);

  const openToggleModal = () => {
    setReasonInput("");
    setKsError(null);
    setModalOpen(true);
  };

  const handleToggleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = reasonInput.trim();
    if (!cleaned || ksStatus === null) {
      return;
    }
    setSubmitting(true);
    setKsError(null);
    try {
      const updated = await updateKillSwitch(session.accessToken, {
        active: !ksStatus.active,
        reason: cleaned,
      });
      setKsStatus(updated);
      setModalOpen(false);
      setReasonInput("");
    } catch (err) {
      const msg = formatApiError(err, onLogout, "更新 KillSwitch 状态失败");
      if (msg !== null) {
        setKsError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="app-layout">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-title">u-bot Ops Core</div>
          <div className="brand-sub">三权分立安全运维底座</div>
        </div>
        <nav className="sidebar-nav">
          <NavLink
            to="/plugins"
            className={({ isActive }) => (isActive ? "nav-link active" : "nav-link")}
          >
            Plugins 插件中心
          </NavLink>
          <NavLink
            to="/approvals"
            className={({ isActive }) => (isActive ? "nav-link active" : "nav-link")}
          >
            Approvals 审批中心
          </NavLink>
        </nav>
      </aside>
      <div className="main-col">
        <header className="topbar">
          <strong>运维控制台</strong>
          <div className="topbar-controls">
            <div className="kill-switch-widget" role="status" aria-live="polite">
              {ksLoading ? (
                <span className="badge badge-info">KillSwitch 同步中…</span>
              ) : ksStatus?.active ? (
                <span className="badge badge-err">KillSwitch 已开启（仅只读）</span>
              ) : (
                <span className="badge badge-ok">KillSwitch 未开启</span>
              )}
              {isAdmin && ksStatus !== null && (
                <button
                  type="button"
                  className={
                    ksStatus.active ? "btn btn-primary btn-sm" : "btn btn-danger btn-sm"
                  }
                  onClick={openToggleModal}
                >
                  {ksStatus.active ? "解除急停" : "开启急停"}
                </button>
              )}
            </div>
            <div className="topbar-actor">
              <span>
                主体：<code>{session.actorId}</code>
              </span>
              <span className="badge badge-info">{session.role}</span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={onLogout}>
                退出登录
              </button>
            </div>
          </div>
        </header>

        {ksStatus?.active && (
          <div className="kill-switch-banner" role="alert">
            <strong>全局 KillSwitch 急停保护生效中：</strong>
            当前仅放行 <code>read</code> 只读排查工具，所有写操作与审批执行均被阻断（503）。
            {ksStatus.reason && <span> 原因：{ksStatus.reason}</span>}
            {ksStatus.updated_by && (
              <span>
                {" "}
                | 操作人：<code>{ksStatus.updated_by}</code>
              </span>
            )}
            {ksStatus.updated_at && (
              <span> | 时间：{new Date(ksStatus.updated_at).toLocaleString()}</span>
            )}
          </div>
        )}

        {ksError && !modalOpen && (
          <div className="topbar-alert">
            <div className="alert-error">{ksError}</div>
          </div>
        )}

        <main className="content">{children}</main>
      </div>

      {modalOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="kill-switch-modal-title"
        >
          <div className="modal-card">
            <h2 id="kill-switch-modal-title" className="modal-title">
              {targetActive ? "确认开启全局 KillSwitch 急停" : "确认解除全局 KillSwitch 急停"}
            </h2>
            <p className="modal-desc">
              {targetActive
                ? "开启后系统立即进入全只读保护模式：所有非 read 写操作（含已签发未消费令牌与待审批执行）将被阻断并返回 503 KILL_SWITCH_ACTIVE，只读排查仍正常可用。"
                : "解除后系统将恢复写操作审批与执行链路，此操作与原因将永久记入 AuditSpan。"}
            </p>
            {ksError && <div className="alert-error">{ksError}</div>}
            <form onSubmit={handleToggleSubmit}>
              <div className="field">
                <label htmlFor="kill-switch-reason">操作原因（必填，写入审计）</label>
                <input
                  id="kill-switch-reason"
                  type="text"
                  value={reasonInput}
                  onChange={(e) => setReasonInput(e.target.value)}
                  placeholder={
                    targetActive
                      ? "例如：核心设备异常波动，立即切入只读止血"
                      : "例如：故障已收敛，确认恢复写操作"
                  }
                  maxLength={500}
                  autoFocus
                  required
                />
              </div>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={submitting}
                  onClick={() => setModalOpen(false)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className={targetActive ? "btn btn-danger" : "btn btn-primary"}
                  disabled={submitting || !reasonInput.trim()}
                >
                  {submitting
                    ? "提交中..."
                    : targetActive
                      ? "确认开启急停"
                      : "确认解除急停"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
