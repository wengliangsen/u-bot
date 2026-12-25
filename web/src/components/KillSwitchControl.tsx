import {
  type FormEvent,
  type Ref,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AlertTriangle, type LucideIcon, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import {
  type AuthSession,
  type KillSwitchStatus,
  fetchKillSwitch,
  formatApiError,
  updateKillSwitch,
} from "@/api/client";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export type KillSwitchViewState = "loading" | "inactive" | "active" | "unknown";

/**
 * Fail-Closed state derivation:
 * - If active is confirmed true, stay "active" even when a later poll fails (never downgrade red lock).
 * - If any fetch fails without a confirmed active lock, surface "unknown" (Fail-Closed amber).
 */
export function deriveKillSwitchViewState(
  status: KillSwitchStatus | null,
  loading: boolean,
  fetchError: string | null,
): KillSwitchViewState {
  if (status?.active) {
    return "active";
  }
  if (fetchError !== null) {
    return "unknown";
  }
  if (status === null) {
    return loading ? "loading" : "unknown";
  }
  return "inactive";
}

interface KillSwitchViewMeta {
  cardTone: string;
  icon: LucideIcon;
  iconTone: string;
  badgeLabel: string;
  badgeVariant: NonNullable<BadgeProps["variant"]>;
  defaultDesc: string;
}

const KILL_SWITCH_VIEW_META: Record<KillSwitchViewState, KillSwitchViewMeta> = {
  loading: {
    cardTone: "border-ds-hairline bg-ds-surface-subtle",
    icon: ShieldCheck,
    iconTone: "text-ds-ink-faint",
    badgeLabel: "同步中…",
    badgeVariant: "neutral",
    defaultDesc: "正在校验全局急停状态…",
  },
  inactive: {
    cardTone: "border-ds-hairline bg-ds-surface-subtle",
    icon: ShieldCheck,
    iconTone: "text-brand",
    badgeLabel: "未开启",
    badgeVariant: "brand",
    defaultDesc: "写操作按策略审批执行，只读排查正常放行。",
  },
  active: {
    cardTone: "border-danger-border bg-danger-soft",
    icon: ShieldAlert,
    iconTone: "text-danger",
    badgeLabel: "已开启",
    badgeVariant: "danger",
    defaultDesc: "已切入仅只读保护，所有写操作与审批执行被阻断。",
  },
  unknown: {
    cardTone: "border-caution-border bg-caution-soft",
    icon: AlertTriangle,
    iconTone: "text-caution",
    badgeLabel: "状态未知",
    badgeVariant: "caution",
    defaultDesc: "状态获取失败，按 Fail-Closed 语义视为高风险受限态。",
  },
};

export interface KillSwitchController {
  status: KillSwitchStatus | null;
  viewState: KillSwitchViewState;
  loading: boolean;
  fetchError: string | null;
  modalTargetActive: boolean | null;
  submitting: boolean;
  submitError: string | null;
  isAdmin: boolean;
  refresh: () => void;
  openModal: (targetActive: boolean) => void;
  closeModal: () => void;
  consumeLastTrigger: () => HTMLElement | null;
  submitToggle: (reason: string) => Promise<void>;
}

export function useKillSwitchController(
  session: AuthSession,
  onLogout: () => void,
  onAfterToggle?: () => void,
): KillSwitchController {
  const [status, setStatus] = useState<KillSwitchStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [modalTargetActive, setModalTargetActive] = useState<boolean | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const activeTokenRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);
  const activeGetAbortRef = useRef<AbortController | null>(null);
  const activePutSeqRef = useRef<number | null>(null);
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const onLogoutRef = useRef(onLogout);
  const onAfterToggleRef = useRef(onAfterToggle);

  useEffect(() => {
    onLogoutRef.current = onLogout;
  }, [onLogout]);

  useEffect(() => {
    onAfterToggleRef.current = onAfterToggle;
  }, [onAfterToggle]);

  const runFetch = useCallback(async () => {
    if (activeTokenRef.current !== session.accessToken || activePutSeqRef.current !== null) {
      return;
    }

    activeGetAbortRef.current?.abort();
    const controller = new AbortController();
    activeGetAbortRef.current = controller;
    const seq = ++requestSeqRef.current;

    try {
      const next = await fetchKillSwitch(session.accessToken, controller.signal);
      if (activeTokenRef.current !== session.accessToken || seq !== requestSeqRef.current) {
        return;
      }
      setStatus(next);
      setFetchError(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      if (activeTokenRef.current !== session.accessToken || seq !== requestSeqRef.current) {
        return;
      }
      const msg = formatApiError(err, onLogoutRef.current, "读取 KillSwitch 状态失败");
      if (msg !== null) {
        setFetchError(msg);
      }
    } finally {
      if (activeTokenRef.current === session.accessToken && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [session.accessToken]);

  useEffect(() => {
    activeTokenRef.current = session.accessToken;
    setLoading(true);
    setStatus(null);
    setFetchError(null);
    setModalTargetActive(null);
    setSubmitting(false);
    setSubmitError(null);
    void runFetch();

    return () => {
      activeTokenRef.current = null;
      activeGetAbortRef.current?.abort();
      activePutSeqRef.current = null;
      requestSeqRef.current += 1;
    };
  }, [runFetch, session.accessToken]);

  const refresh = useCallback(() => {
    void runFetch();
  }, [runFetch]);

  const openModal = useCallback((targetActive: boolean) => {
    const activeEl = document.activeElement;
    lastTriggerRef.current =
      activeEl instanceof HTMLElement && activeEl !== document.body ? activeEl : null;
    setModalTargetActive(targetActive);
    setSubmitError(null);
  }, []);

  const closeModal = useCallback(() => {
    if (activePutSeqRef.current !== null) {
      return;
    }
    setModalTargetActive(null);
    setSubmitError(null);
  }, []);

  const consumeLastTrigger = useCallback(() => {
    const trigger = lastTriggerRef.current;
    lastTriggerRef.current = null;
    return trigger;
  }, []);

  const submitToggle = useCallback(
    async (rawReason: string) => {
      const cleaned = rawReason.trim();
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
          onAfterToggleRef.current?.();
        }
      } catch (err) {
        if (seq === requestSeqRef.current) {
          const msg = formatApiError(err, onLogoutRef.current, "更新 KillSwitch 状态失败");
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
    [modalTargetActive, session.accessToken],
  );

  const viewState = deriveKillSwitchViewState(status, loading, fetchError);
  const isAdmin = session.role === "admin";

  return useMemo<KillSwitchController>(
    () => ({
      status,
      viewState,
      loading,
      fetchError,
      modalTargetActive,
      submitting,
      submitError,
      isAdmin,
      refresh,
      openModal,
      closeModal,
      consumeLastTrigger,
      submitToggle,
    }),
    [
      status,
      viewState,
      loading,
      fetchError,
      modalTargetActive,
      submitting,
      submitError,
      isAdmin,
      refresh,
      openModal,
      closeModal,
      consumeLastTrigger,
      submitToggle,
    ],
  );
}

export function KillSwitchSidebarCard({
  ks,
  onRequestToggle,
  toggleButtonRef,
}: {
  ks: KillSwitchController;
  onRequestToggle?: (targetActive: boolean) => void;
  toggleButtonRef?: Ref<HTMLButtonElement>;
}) {
  const meta = KILL_SWITCH_VIEW_META[ks.viewState];
  const Icon = meta.icon;
  const nextToggleTarget = ks.viewState === "active" ? false : true;
  const description =
    ks.viewState === "active" && ks.status?.reason
      ? `仅只读保护中：${ks.status.reason}`
      : meta.defaultDesc;

  return (
    <section
      aria-label="KillSwitch 全局急停控制"
      data-testid="kill-switch-card"
      data-state={ks.viewState}
      className={cn("rounded-lg border p-3 text-xs transition-colors", meta.cardTone)}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-ds-ink">
          <Icon className={cn("size-3.5", meta.iconTone)} aria-hidden="true" />
          KillSwitch
        </span>
        <Badge variant={meta.badgeVariant}>{meta.badgeLabel}</Badge>
      </div>

      <p className="mt-2 leading-relaxed text-ds-ink-faint">{description}</p>

      {ks.viewState === "active" && ks.fetchError && (
        <p className="mt-1.5 text-[11px] text-danger-text">最近一次状态同步失败，请重试校验。</p>
      )}

      <div className="mt-2.5 flex flex-col gap-1.5">
        {(ks.viewState === "unknown" || ks.fetchError !== null) && (
          <Button variant="secondary" size="sm" className="w-full" onClick={ks.refresh}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            重试状态检查
          </Button>
        )}

        {ks.isAdmin ? (
          ks.viewState !== "loading" && (
            <Button
              ref={toggleButtonRef}
              variant={nextToggleTarget ? "danger-outline" : "primary"}
              size="sm"
              className="w-full"
              onClick={() => {
                if (onRequestToggle) {
                  onRequestToggle(nextToggleTarget);
                } else {
                  ks.openModal(nextToggleTarget);
                }
              }}
            >
              {nextToggleTarget ? "开启 KillSwitch" : "解除 KillSwitch"}
            </Button>
          )
        ) : (
          <p className="text-[11px] text-ds-ink-faint">
            当前角色仅只读查看，切换急停需 admin 权限。
          </p>
        )}
      </div>
    </section>
  );
}

export function KillSwitchAlertBanner({ ks }: { ks: KillSwitchController }) {
  if (ks.viewState === "active" && ks.status) {
    return (
      <div
        role="alert"
        data-testid="kill-switch-banner"
        className="flex flex-wrap items-center justify-between gap-3 border-b border-danger-border bg-danger-soft px-4 py-2.5 text-xs text-danger-text"
      >
        <div className="flex min-w-0 flex-1 items-start gap-2 leading-relaxed">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
          <div className="min-w-0 break-words">
            <strong className="font-semibold text-danger">全局 KillSwitch 急停保护生效中：</strong>
            当前仅放行 <code className="rounded bg-white/70 px-1 py-0.5 text-[11px]">read</code>{" "}
            只读排查工具，所有写操作与审批执行均被阻断（503）。
            {ks.status.reason && <span> 原因：{ks.status.reason}</span>}
            {ks.status.updated_by && (
              <span>
                {" "}
                | 操作人：
                <code className="rounded bg-white/70 px-1 py-0.5 text-[11px]">
                  {ks.status.updated_by}
                </code>
              </span>
            )}
            {ks.status.updated_at && (
              <span> | 时间：{new Date(ks.status.updated_at).toLocaleString()}</span>
            )}
            {ks.fetchError && (
              <span className="ml-1.5 font-medium">（状态刷新失败：{ks.fetchError}）</span>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {ks.fetchError && (
            <Button variant="secondary" size="sm" onClick={ks.refresh}>
              <RefreshCw className="size-3.5" aria-hidden="true" />
              重试
            </Button>
          )}
          {ks.isAdmin && (
            <Button variant="danger" size="sm" onClick={() => ks.openModal(false)}>
              解除急停
            </Button>
          )}
        </div>
      </div>
    );
  }

  if (ks.viewState === "unknown") {
    return (
      <div
        role="alert"
        data-testid="kill-switch-unknown-banner"
        className="flex flex-wrap items-center justify-between gap-3 border-b border-caution-border bg-caution-soft px-4 py-2.5 text-xs text-caution-text"
      >
        <div className="flex min-w-0 flex-1 items-start gap-2 leading-relaxed">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-caution" aria-hidden="true" />
          <div className="min-w-0 break-words">
            <strong className="font-semibold">KillSwitch 状态未知（Fail-Closed 警示）：</strong>
            {ks.fetchError ?? "无法连接到安全控制层确认当前急停状态，请先排查网络或重试校验。"}
          </div>
        </div>
        <Button variant="secondary" size="sm" className="shrink-0" onClick={ks.refresh}>
          <RefreshCw className="size-3.5" aria-hidden="true" />
          重试状态检查
        </Button>
      </div>
    );
  }

  return null;
}

export function KillSwitchConfirmDialog({
  ks,
  onCloseFallbackFocus,
}: {
  ks: KillSwitchController;
  onCloseFallbackFocus?: () => HTMLElement | null;
}) {
  const isOpen = ks.modalTargetActive !== null;
  const enabling = ks.modalTargetActive === true;
  const [reasonInput, setReasonInput] = useState("");

  useEffect(() => {
    if (isOpen) {
      setReasonInput("");
    }
  }, [isOpen, ks.modalTargetActive]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void ks.submitToggle(reasonInput);
  }

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          ks.closeModal();
        }
      }}
    >
      <DialogContent
        onEscapeKeyDown={(event) => {
          if (ks.submitting) {
            event.preventDefault();
          }
        }}
        onPointerDownOutside={(event) => {
          if (ks.submitting) {
            event.preventDefault();
          }
        }}
        onCloseAutoFocus={(event) => {
          const fallback = onCloseFallbackFocus?.() ?? ks.consumeLastTrigger();
          if (fallback?.isConnected) {
            event.preventDefault();
            fallback.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {enabling ? "确认开启全局 KillSwitch 急停" : "确认解除全局 KillSwitch 急停"}
          </DialogTitle>
          <DialogDescription>
            {enabling
              ? "开启后系统立即进入全只读保护模式：所有非 read 写操作（含已签发未消费令牌与待审批执行）将被阻断并返回 503 KILL_SWITCH_ACTIVE，只读排查仍正常可用。"
              : "解除后系统将恢复写操作审批与执行链路，此操作与原因将永久记入 AuditSpan。"}
          </DialogDescription>
        </DialogHeader>

        {ks.submitError && (
          <div
            role="alert"
            className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-text"
          >
            {ks.submitError}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="kill-switch-reason"
              className="block text-xs font-semibold text-ds-ink"
            >
              操作原因（必填，写入 AuditSpan）
            </label>
            <input
              id="kill-switch-reason"
              type="text"
              value={reasonInput}
              onChange={(e) => setReasonInput(e.target.value)}
              placeholder={
                enabling
                  ? "例如：核心设备异常波动，立即切入只读止血"
                  : "例如：故障已收敛，确认恢复写操作"
              }
              maxLength={500}
              autoFocus
              required
              className="w-full rounded-md border border-ds-hairline-strong bg-ds-surface px-3 py-2 text-sm text-ds-ink placeholder:text-ds-ink-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)]"
            />
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={ks.submitting}
              onClick={ks.closeModal}
            >
              取消
            </Button>
            <Button
              type="submit"
              variant={enabling ? "danger" : "primary"}
              disabled={ks.submitting || !reasonInput.trim()}
            >
              {ks.submitting ? "提交中..." : enabling ? "确认开启急停" : "确认解除急停"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
