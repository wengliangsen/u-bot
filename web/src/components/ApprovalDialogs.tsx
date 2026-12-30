import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { AlertTriangle, KeyRound, Loader2, ShieldAlert, ShieldCheck, XCircle } from "lucide-react";
import type { ApprovalInfo } from "@/api/client";
import { CopyButton } from "@/components/CopyButton";
import { RISK_LEVEL_META } from "@/components/ToolTriggerPanel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  type ApprovalErrorTone,
  REJECT_REASON_MAX_LENGTH,
  formatApprovalTimestamp,
  isApprovalExpiredAt,
  validateRejectReason,
} from "@/lib/approvals";
import { riskLevelLabel } from "@/lib/enumLabels";
import { cn } from "@/lib/utils";

export interface DialogSubmitError {
  message: string;
  tone: ApprovalErrorTone;
}

export function RiskSummaryCallout({
  summary,
  showEmptyFallback = false,
}: {
  summary: string | null;
  showEmptyFallback?: boolean;
}) {
  if (!summary && !showEmptyFallback) {
    return null;
  }
  return (
    <div className="rounded-md border border-ds-hairline border-l-[3px] border-l-caution bg-caution-soft/35 px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] font-semibold tracking-[-0.005em] text-ds-ink">
          风险预审摘要（只给建议）
        </span>
        <Badge variant="caution">不直接放行</Badge>
      </div>
      {summary ? (
        <p className="mt-1.5 max-w-[44ic] whitespace-pre-wrap break-words text-xs leading-[1.6] text-ds-ink-secondary text-pretty">
          {summary}
        </p>
      ) : (
        <p className="mt-1.5 max-w-[44ic] text-xs leading-[1.6] text-ds-ink-faint text-pretty">
          这条没有预审摘要，靠你人工核对决定放不放行。
        </p>
      )}
    </div>
  );
}

function DialogErrorAlert({
  error,
  testId,
}: {
  error: DialogSubmitError;
  testId: string;
}) {
  return (
    <div
      role="alert"
      data-testid={testId}
      className={cn(
        "flex items-start gap-2 rounded-md border px-3.5 py-2.5 text-xs leading-relaxed",
        error.tone === "caution"
          ? "border-caution-border bg-caution-soft text-caution-text"
          : "border-danger-border bg-danger-soft text-danger-text",
      )}
    >
      <AlertTriangle
        className={cn(
          "mt-0.5 size-4 shrink-0",
          error.tone === "caution" ? "text-caution" : "text-danger",
        )}
        aria-hidden="true"
      />
      <span className="min-w-0 break-words">{error.message}</span>
    </div>
  );
}

function ApprovalDialogShell({
  open,
  submitting,
  testId,
  className,
  onClose,
  consumeCloseFocusTarget,
  children,
}: {
  open: boolean;
  submitting: boolean;
  testId: string;
  className: string;
  onClose: () => void;
  consumeCloseFocusTarget: () => HTMLElement | null;
  children: ReactNode;
}) {
  const contentRef = useRef<HTMLDivElement | null>(null);
  const submittingRef = useRef(submitting);
  submittingRef.current = submitting;

  useEffect(() => {
    if (open && submitting) {
      contentRef.current?.focus({ preventScroll: true });
    }
  }, [open, submitting]);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
    >
      <DialogContent
        ref={contentRef}
        data-testid={testId}
        className={className}
        closeDisabled={submitting}
        onEscapeKeyDown={(event) => {
          if (submitting) {
            event.preventDefault();
          }
        }}
        onPointerDownOutside={(event) => {
          if (submitting) {
            event.preventDefault();
          }
        }}
        onBlur={(event) => {
          if (!submittingRef.current) {
            return;
          }
          const nextTarget = event.relatedTarget;
          if (nextTarget instanceof Node && contentRef.current?.contains(nextTarget)) {
            return;
          }
          queueMicrotask(() => {
            const content = contentRef.current;
            if (
              submittingRef.current &&
              content?.isConnected &&
              document.hasFocus() &&
              !content.contains(document.activeElement)
            ) {
              content.focus({ preventScroll: true });
            }
          });
        }}
        onCloseAutoFocus={(event) => {
          const target = consumeCloseFocusTarget();
          if (target?.isConnected) {
            event.preventDefault();
            target.focus();
          }
        }}
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}

interface ApproveConfirmDialogProps {
  approval: ApprovalInfo | null;
  killSwitchActive: boolean;
  submitting: boolean;
  submitError: DialogSubmitError | null;
  onClose: () => void;
  onConfirm: (approval: ApprovalInfo) => Promise<void>;
  consumeCloseFocusTarget: () => HTMLElement | null;
}

export function ApproveConfirmDialog({
  approval,
  killSwitchActive,
  submitting,
  submitError,
  onClose,
  onConfirm,
  consumeCloseFocusTarget,
}: ApproveConfirmDialogProps) {
  const expiredLocally = approval ? isApprovalExpiredAt(approval.expires_at) : false;

  return (
    <ApprovalDialogShell
      open={approval !== null}
      submitting={submitting}
      testId="approve-confirm-dialog"
      className="max-w-2xl"
      onClose={onClose}
      consumeCloseFocusTarget={consumeCloseFocusTarget}
    >
      {approval && (
        <>
          <DialogHeader>
            <DialogTitle className="tracking-[-0.015em] text-balance">
              二次确认：批准并执行高危写操作
            </DialogTitle>
            <DialogDescription className="leading-[1.6] text-pretty">
              先核对完整的意图哈希、风险预审摘要和调用参数。
              确认后会签发 60&nbsp;秒一次性执行令牌并立即执行，
              令牌用过即失效，执行失败也不会退还。
            </DialogDescription>
          </DialogHeader>

          {killSwitchActive && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-[1.6] text-danger-text text-pretty"
            >
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
              <span>
                全局急停已开启，现在批准也会被拦下，不会执行。
                先解除急停再回来批。
              </span>
            </div>
          )}

          {expiredLocally && !killSwitchActive && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-md border border-caution-border bg-caution-soft px-3.5 py-2.5 text-xs leading-[1.6] text-caution-text text-pretty"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-caution" aria-hidden="true" />
              <span>
                这条审批已过有效期（{formatApprovalTimestamp(approval.expires_at)}
                ），提交后大概率会被判定过期、执行不了。
              </span>
            </div>
          )}

          {submitError && (
            <DialogErrorAlert error={submitError} testId="approve-dialog-error" />
          )}

          <div className="min-w-0 space-y-4">
            <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-md border border-ds-hairline bg-ds-hairline text-xs sm:grid-cols-2">
              <div className="bg-ds-surface px-3 py-2.5">
                <dt className="text-[11.5px] font-medium text-ds-ink-secondary">目标插件工具</dt>
                <dd className="mt-1 flex flex-wrap items-center gap-1.5">
                  <code className="break-all font-mono text-[11.5px] font-semibold text-ds-ink">
                    {approval.plugin_id}/{approval.tool_name}
                  </code>
                  <Badge
                    variant={RISK_LEVEL_META[approval.risk_level].badgeVariant}
                    title={approval.risk_level}
                  >
                    {riskLevelLabel(approval.risk_level)}
                  </Badge>
                </dd>
              </div>

              <div className="bg-ds-surface px-3 py-2.5">
                <dt className="text-[11.5px] font-medium text-ds-ink-secondary">
                  申请主体
                </dt>
                <dd className="mt-1">
                  <code className="break-all font-mono text-[11.5px] text-ds-ink">
                    {approval.actor_id}
                  </code>
                </dd>
              </div>

              <div className="bg-ds-surface px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[11.5px] font-medium text-ds-ink-secondary" title="approval_id">
                    审批单编号
                  </dt>
                  <CopyButton value={approval.id} label="复制审批单编号" />
                </div>
                <dd className="mt-1">
                  <code className="break-all font-mono text-[11.5px] text-ds-ink select-all">
                    {approval.id}
                  </code>
                </dd>
              </div>

              <div className="bg-ds-surface px-3 py-2.5">
                <dt className="text-[11.5px] font-medium text-ds-ink-secondary">审批过期时间</dt>
                <dd className="mt-1 tabular-nums text-ds-ink-secondary">
                  {formatApprovalTimestamp(approval.expires_at)}
                </dd>
              </div>

              {(approval.window_start || approval.window_end) && (
                <div className="bg-ds-surface px-3 py-2.5 sm:col-span-2">
                  <dt className="text-[11.5px] font-medium text-ds-ink-secondary">允许执行时间窗</dt>
                  <dd className="mt-1 tabular-nums text-ds-ink-secondary">
                    {formatApprovalTimestamp(approval.window_start)} —{" "}
                    {formatApprovalTimestamp(approval.window_end)}
                  </dd>
                </div>
              )}
            </dl>

            <div className="rounded-md border border-ds-hairline-strong bg-ds-surface-subtle p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-ds-ink">
                  <KeyRound className="size-3.5 text-brand" aria-hidden="true" />
                  <span title="intent_sha256">
                    意图哈希（完整 64&nbsp;位，令牌绑定的就是这一串）
                  </span>
                </span>
                <CopyButton
                  value={approval.intent_sha256}
                  label="复制完整意图哈希"
                />
              </div>
              <code
                data-testid="approve-dialog-intent-sha256"
                className="mt-1.5 block break-all rounded border border-ds-hairline bg-ds-surface px-2.5 py-2 font-mono text-[11.5px] leading-[1.6] text-ds-ink select-all"
              >
                {approval.intent_sha256}
              </code>
            </div>

            <RiskSummaryCallout summary={approval.risk_summary} showEmptyFallback />

            <div className="space-y-1.5">
              <div className="text-[12px] font-semibold text-ds-ink" title="arguments">
                完整调用参数（已脱敏）
              </div>
              <pre className="max-h-52 overflow-auto rounded-md border border-ds-hairline bg-ds-surface-subtle p-3 font-mono text-[11.5px] leading-[1.6] text-ds-ink">
                {JSON.stringify(approval.arguments, null, 2)}
              </pre>
            </div>

            <div className="flex items-start gap-2 rounded-md border border-ds-hairline bg-brand-soft/60 px-3 py-2.5 text-xs leading-[1.6] text-ds-ink-secondary text-pretty">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden="true" />
              <span>
                <strong className="font-semibold text-ds-ink">批准后会发生什么：</strong>
                签发 60&nbsp;秒一次性执行令牌并立即执行；
                令牌先消费再执行，执行报错也不会退还。
                输出会先脱敏，再写入审计记录。</span>
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
              onClick={onClose}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={submitting}
              className="transition-transform duration-150 ease-[var(--ease-out)] active:scale-95"
              data-testid="approve-dialog-confirm-btn"
              onClick={() => void onConfirm(approval)}
            >
              {submitting ? (
                <>
                  <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
                  <span>正在执行…</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="size-4" aria-hidden="true" />
                  <span>确认批准并执行</span>
                </>
              )}
            </Button>
          </DialogFooter>
        </>
      )}
    </ApprovalDialogShell>
  );
}

interface RejectConfirmDialogProps {
  approval: ApprovalInfo | null;
  submitting: boolean;
  submitError: DialogSubmitError | null;
  onClose: () => void;
  onConfirm: (approval: ApprovalInfo, reason: string) => Promise<void>;
  consumeCloseFocusTarget: () => HTMLElement | null;
}

export function RejectConfirmDialog({
  approval,
  submitting,
  submitError,
  onClose,
  onConfirm,
  consumeCloseFocusTarget,
}: RejectConfirmDialogProps) {
  const isOpen = approval !== null;
  const reasonInputId = useId();
  const reasonHintId = useId();
  const reasonErrorId = useId();

  const [reasonInput, setReasonInput] = useState("");
  const [showError, setShowError] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setReasonInput("");
      setShowError(false);
    }
  }, [isOpen, approval?.id]);

  const validation = validateRejectReason(reasonInput);
  const displayValidationError = showError && !validation.ok;

  function submitIfValid() {
    if (!approval || submitting) {
      return;
    }
    if (!validation.ok) {
      setShowError(true);
      return;
    }
    void onConfirm(approval, validation.value);
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submitIfValid();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      submitIfValid();
    }
  }

  return (
    <ApprovalDialogShell
      open={isOpen}
      submitting={submitting}
      testId="reject-confirm-dialog"
      className="max-w-lg"
      onClose={onClose}
      consumeCloseFocusTarget={consumeCloseFocusTarget}
    >
      {approval && (
        <>
          <DialogHeader>
            <DialogTitle className="tracking-[-0.015em] text-balance">
              确认拒绝审批单
            </DialogTitle>
            <DialogDescription className="leading-[1.6] text-pretty">
              拒绝后这条审批就结束了，不能恢复。
              拒绝原因会写进审批记录和审计链路，申请方能看到。
            </DialogDescription>
          </DialogHeader>

          <dl className="min-w-0 space-y-2.5 rounded-md border border-ds-hairline bg-ds-surface-subtle px-3.5 py-3 text-xs">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <dt className="text-[11.5px] font-medium text-ds-ink-secondary">目标插件工具</dt>
              <dd className="min-w-0 break-all font-mono text-[11.5px] font-semibold text-ds-ink">
                {approval.plugin_id}/{approval.tool_name}
              </dd>
            </div>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <dt className="text-[11.5px] font-medium text-ds-ink-secondary">申请主体</dt>
              <dd className="min-w-0 break-all font-mono text-[11.5px] text-ds-ink-secondary">
                {approval.actor_id}
              </dd>
            </div>
            <div className="min-w-0 pt-0.5">
              <dt className="text-[11.5px] font-medium text-ds-ink-secondary" title="intent_sha256">
                意图哈希
              </dt>
              <dd className="mt-1">
                <code className="block break-all font-mono text-[11px] leading-[1.55] text-ds-ink-secondary select-all">
                  {approval.intent_sha256}
                </code>
              </dd>
            </div>
          </dl>

          {submitError && (
            <DialogErrorAlert error={submitError} testId="reject-dialog-error" />
          )}

          <form onSubmit={handleFormSubmit} className="space-y-4" noValidate>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={reasonInputId}
                  className="text-xs font-semibold text-ds-ink"
                >
                  拒绝原因（必填）
                </label>
                <span
                  className={cn(
                    "text-[11px] tabular-nums",
                    reasonInput.length > REJECT_REASON_MAX_LENGTH
                      ? "font-medium text-danger"
                      : "text-ds-ink-faint",
                  )}
                >
                  {reasonInput.length}&nbsp;/&nbsp;{REJECT_REASON_MAX_LENGTH}
                </span>
              </div>
              <textarea
                id={reasonInputId}
                rows={3}
                value={reasonInput}
                disabled={submitting}
                maxLength={REJECT_REASON_MAX_LENGTH}
                autoFocus
                required
                aria-invalid={displayValidationError ? true : undefined}
                aria-describedby={
                  displayValidationError ? `${reasonHintId} ${reasonErrorId}` : reasonHintId
                }
                onChange={(event) => {
                  const next = event.target.value;
                  setReasonInput(next);
                  if (showError && validateRejectReason(next).ok) {
                    setShowError(false);
                  }
                }}
                onKeyDown={handleKeyDown}
                placeholder="例如：当前处于业务高峰期，变更参数未对齐工单要求，暂缓执行"
                className={cn(
                  "w-full resize-y rounded-md border bg-ds-surface px-3 py-2 text-sm leading-relaxed text-ds-ink placeholder:text-ds-ink-faint transition-colors focus-visible:outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:bg-ds-surface-muted disabled:text-ds-ink-faint",
                  displayValidationError
                    ? "border-danger focus-visible:ring-danger/35"
                    : "border-ds-hairline-strong focus-visible:ring-[var(--brand-ring)]",
                )}
              />
              {displayValidationError ? (
                <p id={reasonErrorId} role="alert" className="text-xs text-danger-text">
                  {validation.error}
                </p>
              ) : null}
              <p id={reasonHintId} className="text-[11.5px] leading-[1.55] text-ds-ink-secondary text-pretty">
                拒绝原因会写入审计记录；按{" "}
                <kbd className="rounded border border-ds-hairline bg-ds-surface-subtle px-1 py-0.5 font-mono text-[11px]">
                  Ctrl
                </kbd>{" "}
                +{" "}
                <kbd className="rounded border border-ds-hairline bg-ds-surface-subtle px-1 py-0.5 font-mono text-[11px]">
                  Enter
                </kbd>{" "}
                快捷提交。
              </p>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="secondary"
                disabled={submitting}
                onClick={onClose}
              >
                取消
              </Button>
              <Button
                type="submit"
                variant="danger"
                disabled={submitting || !validation.ok}
                className="transition-transform duration-150 ease-[var(--ease-out)] active:scale-95"
                data-testid="reject-dialog-confirm-btn"
              >
                {submitting ? (
                  <>
                    <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
                    <span>正在提交…</span>
                  </>
                ) : (
                  <>
                    <XCircle className="size-4" aria-hidden="true" />
                    <span>确认拒绝审批单</span>
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        </>
      )}
    </ApprovalDialogShell>
  );
}
