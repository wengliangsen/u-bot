import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  type AuthSession,
  type KillSwitchStatus,
  fetchKillSwitch,
  formatApiError,
  updateKillSwitch,
} from "../api/client";

const POLL_INTERVAL_MS = 15000;

export interface KillSwitchController {
  status: KillSwitchStatus | null;
  loading: boolean;
  fetchError: string | null;
  modalTargetActive: boolean | null;
  reasonInput: string;
  submitting: boolean;
  submitError: string | null;
  isAdmin: boolean;
  refresh: () => void;
  openModal: (targetActive: boolean) => void;
  closeModal: () => void;
  setReasonInput: (value: string) => void;
  submitToggle: (e: FormEvent) => Promise<void>;
}

export function useKillSwitchController(
  session: AuthSession,
  onLogout: () => void,
): KillSwitchController {
  const [status, setStatus] = useState<KillSwitchStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [modalTargetActive, setModalTargetActive] = useState<boolean | null>(null);
  const [reasonInput, setReasonInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const activeGetAbortRef = useRef<AbortController | null>(null);
  const activePutSeqRef = useRef<number | null>(null);

  const runFetch = useCallback(async () => {
    if (activePutSeqRef.current !== null) {
      return;
    }
    activeGetAbortRef.current?.abort();
    const controller = new AbortController();
    activeGetAbortRef.current = controller;
    const seq = ++requestSeqRef.current;

    try {
      const next = await fetchKillSwitch(session.accessToken, controller.signal);
      if (seq !== requestSeqRef.current) {
        return;
      }
      setStatus(next);
      setFetchError(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      if (seq !== requestSeqRef.current) {
        return;
      }
      const msg = formatApiError(err, onLogout, "读取 KillSwitch 状态失败");
      if (msg !== null) {
        setFetchError(msg);
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [session.accessToken, onLogout]);

  useEffect(() => {
    setLoading(true);
    setStatus(null);
    setFetchError(null);
    void runFetch();

    const timer = window.setInterval(() => {
      void runFetch();
    }, POLL_INTERVAL_MS);
    const handleFocus = () => {
      void runFetch();
    };
    window.addEventListener("focus", handleFocus);

    return () => {
      activeGetAbortRef.current?.abort();
      activePutSeqRef.current = null;
      requestSeqRef.current += 1;
      window.clearInterval(timer);
      window.removeEventListener("focus", handleFocus);
    };
  }, [runFetch]);

  const openModal = useCallback((targetActive: boolean) => {
    setModalTargetActive(targetActive);
    setReasonInput("");
    setSubmitError(null);
  }, []);

  const closeModal = useCallback(() => {
    setModalTargetActive(null);
    setSubmitError(null);
  }, []);

  const submitToggle = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      const cleaned = reasonInput.trim();
      if (!cleaned || modalTargetActive === null || activePutSeqRef.current !== null) {
        return;
      }
      activeGetAbortRef.current?.abort();
      const seq = ++requestSeqRef.current;
      activePutSeqRef.current = seq;
      setSubmitting(true);
      setSubmitError(null);

      try {
        const updated = await updateKillSwitch(session.accessToken, {
          active: modalTargetActive,
          reason: cleaned,
        });
        if (seq === requestSeqRef.current) {
          setStatus(updated);
          setFetchError(null);
          setLoading(false);
          setModalTargetActive(null);
          setReasonInput("");
        }
      } catch (err) {
        if (seq === requestSeqRef.current) {
          const msg = formatApiError(err, onLogout, "更新 KillSwitch 状态失败");
          if (msg !== null) {
            setSubmitError(msg);
          }
        }
      } finally {
        if (activePutSeqRef.current === seq) {
          activePutSeqRef.current = null;
          setSubmitting(false);
        }
      }
    },
    [modalTargetActive, onLogout, reasonInput, session.accessToken],
  );

  return {
    status,
    loading,
    fetchError,
    modalTargetActive,
    reasonInput,
    submitting,
    submitError,
    isAdmin: session.role === "admin",
    refresh: () => {
      void runFetch();
    },
    openModal,
    closeModal,
    setReasonInput,
    submitToggle,
  };
}

export function KillSwitchTopbarWidget({ ks }: { ks: KillSwitchController }) {
  const showUnknown = !ks.loading && ks.status === null;
  const nextToggleTarget = ks.status ? !ks.status.active : true;

  return (
    <div className="kill-switch-widget" role="status" aria-live="polite">
      {ks.loading && ks.status === null ? (
        <span className="badge badge-info">KillSwitch 同步中…</span>
      ) : showUnknown ? (
        <>
          <span className="badge badge-warn">KillSwitch 状态未知</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={ks.refresh}>
            重试
          </button>
        </>
      ) : ks.status?.active ? (
        <span className="badge badge-err">KillSwitch 已开启（仅只读）</span>
      ) : (
        <span className="badge badge-ok">KillSwitch 未开启</span>
      )}
      {ks.isAdmin && (!ks.loading || ks.status !== null) && (
        <button
          type="button"
          className={nextToggleTarget ? "btn btn-danger btn-sm" : "btn btn-primary btn-sm"}
          onClick={() => ks.openModal(nextToggleTarget)}
        >
          {nextToggleTarget ? "开启急停" : "解除急停"}
        </button>
      )}
    </div>
  );
}

export function KillSwitchBannerAndModal({ ks }: { ks: KillSwitchController }) {
  return (
    <>
      {ks.status?.active && (
        <div className="kill-switch-banner" role="alert">
          <strong>全局 KillSwitch 急停保护生效中：</strong>
          当前仅放行 <code>read</code> 只读排查工具，所有写操作与审批执行均被阻断（503）。
          {ks.status.reason && <span> 原因：{ks.status.reason}</span>}
          {ks.status.updated_by && (
            <span>
              {" "}
              | 操作人：<code>{ks.status.updated_by}</code>
            </span>
          )}
          {ks.status.updated_at && (
            <span> | 时间：{new Date(ks.status.updated_at).toLocaleString()}</span>
          )}
        </div>
      )}

      {ks.fetchError && (
        <div className="topbar-alert">
          <div className="alert-error">{ks.fetchError}</div>
        </div>
      )}

      {ks.modalTargetActive !== null && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="kill-switch-modal-title"
        >
          <div className="modal-card">
            <h2 id="kill-switch-modal-title" className="modal-title">
              {ks.modalTargetActive
                ? "确认开启全局 KillSwitch 急停"
                : "确认解除全局 KillSwitch 急停"}
            </h2>
            <p className="modal-desc">
              {ks.modalTargetActive
                ? "开启后系统立即进入全只读保护模式：所有非 read 写操作（含已签发未消费令牌与待审批执行）将被阻断并返回 503 KILL_SWITCH_ACTIVE，只读排查仍正常可用。"
                : "解除后系统将恢复写操作审批与执行链路，此操作与原因将永久记入 AuditSpan。"}
            </p>
            {ks.submitError && <div className="alert-error">{ks.submitError}</div>}
            <form onSubmit={ks.submitToggle}>
              <div className="field">
                <label htmlFor="kill-switch-reason">操作原因（必填，写入审计）</label>
                <input
                  id="kill-switch-reason"
                  type="text"
                  value={ks.reasonInput}
                  onChange={(e) => ks.setReasonInput(e.target.value)}
                  placeholder={
                    ks.modalTargetActive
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
                  disabled={ks.submitting}
                  onClick={ks.closeModal}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className={ks.modalTargetActive ? "btn btn-danger" : "btn btn-primary"}
                  disabled={ks.submitting || !ks.reasonInput.trim()}
                >
                  {ks.submitting
                    ? "提交中..."
                    : ks.modalTargetActive
                      ? "确认开启急停"
                      : "确认解除急停"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
