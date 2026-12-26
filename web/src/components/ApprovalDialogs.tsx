import { type FormEvent, type KeyboardEvent, useEffect, useId, useState } from "react";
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
import { cn } from "@/lib/utils";

export interface DialogSubmitError {
  message: string;
  tone: ApprovalErrorTone;
}

interface ApproveConfirmDialogProps {
  approval: ApprovalInfo | null;
  killSwitchActive: boolean;
  submitting: boolean;
  submitError: DialogSubmitError | null;
  onClose: () => void;
  onConfirm: (approval: ApprovalInfo) => Promise<void>;
  consumeLastTrigger: () => HTMLElement | null;
}

export function ApproveConfirmDialog({
  approval,
  killSwitchActive,
  submitting,
  submitError,
  onClose,
  onConfirm,
  consumeLastTrigger,
}: ApproveConfirmDialogProps) {
  const isOpen = approval !== null;
  const expiredLocally = approval ? isApprovalExpiredAt(approval.expires_at) : false;

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogContent
        data-testid="approve-confirm-dialog"
        className="max-w-2xl"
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
        onCloseAutoFocus={(event) => {
          const trigger = consumeLastTrigger();
          if (trigger?.isConnected) {
            event.preventDefault();
            trigger.focus();
          }
        }}
      >
        {approval && (
          <>
            <DialogHeader>
              <DialogTitle>二次确认：批准并执行高危写操作</DialogTitle>
              <DialogDescription>
                请核对下方完整 64 位{" "}
                <code className="font-mono text-ds-ink-secondary">intent_sha256</code>、
                <code className="font-mono text-ds-ink-secondary">ApproverAgent</code>{" "}
                风险预审摘要与脱敏调用参数。确认后将签发 60 秒一次性{" "}
                <code className="font-mono text-ds-ink-secondary">ExecutionToken</code> 并立即经{" "}
                <code className="font-mono text-ds-ink-secondary">ToolBus</code> 原子消费执行。
              </DialogDescription>
            </DialogHeader>

            {killSwitchActive && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-relaxed text-danger-text"
              >
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
                <span>
                  当前全局 <code className="font-mono font-semibold">KillSwitch</code>{" "}
                  急停保护已开启，此时批准执行将被安全控制层与{" "}
                  <code className="font-mono">ToolBus</code> 双重阻断并返回{" "}
                  <code className="font-mono">503 KILL_SWITCH_ACTIVE</code>。
                </span>
              </div>
            )}

            {expiredLocally && !killSwitchActive && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-md border border-caution-border bg-caution-soft px-3.5 py-2.5 text-xs leading-relaxed text-caution-text"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-caution" aria-hidden="true" />
                <span>
                  该审批单已超过本地显示有效期（{formatApprovalTimestamp(approval.expires_at)}
                  ），提交后可能由安全控制层判定为{" "}
                  <code className="font-mono">APPROVAL_EXPIRED</code>。
                </span>
              </div>
            )}

            {submitError && (
              <div
                role="alert"
                data-testid="approve-dialog-error"
                className={cn(
                  "flex items-start gap-2 rounded-md border px-3.5 py-2.5 text-xs leading-relaxed",
                  submitError.tone === "caution"
                    ? "border-caution-border bg-caution-soft text-caution-text"
                    : "border-danger-border bg-danger-soft text-danger-text",
                )}
              >
                <AlertTriangle
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    submitError.tone === "caution" ? "text-caution" : "text-danger",
                  )}
                  aria-hidden="true"
                />
                <span className="min-w-0 break-words">{submitError.message}</span>
              </div>
            )}

            <div className="space-y-3.5">
              <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-md border border-ds-hairline bg-ds-hairline text-xs sm:grid-cols-2">
                <div className="bg-ds-surface px-3 py-2.5">
                  <dt className="text-[11px] font-medium text-ds-ink-faint">目标插件工具</dt>
                  <dd className="mt-1 flex flex-wrap items-center gap-1.5">
                    <code className="break-all font-mono font-semibold text-ds-ink">
                      {approval.plugin_id}/{approval.tool_name}
                    </code>
                    <Badge variant={RISK_LEVEL_META[approval.risk_level].badgeVariant}>
                      {approval.risk_level}
                    </Badge>
                  </dd>
                </div>

                <div className="bg-ds-surface px-3 py-2.5">
                  <dt className="text-[11px] font-medium text-ds-ink-faint">
                    申请主体（actor_id）
                  </dt>
                  <dd className="mt-1">
                    <code className="break-all font-mono text-ds-ink">{approval.actor_id}</code>
                  </dd>
                </div>

                <div className="bg-ds-surface px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[11px] font-medium text-ds-ink-faint">approval_id</dt>
                    <CopyButton value={approval.id} label="复制 approval_id" />
                  </div>
                  <dd className="mt-1">
                    <code className="break-all font-mono text-ds-ink select-all">
                      {approval.id}
                    </code>
                  </dd>
                </div>

                <div className="bg-ds-surface px-3 py-2.5">
                  <dt className="text-[11px] font-medium text-ds-ink-faint">审批过期时间</dt>
                  <dd className="mt-1 tabular-nums text-ds-ink-secondary">
                    {formatApprovalTimestamp(approval.expires_at)}
                  </dd>
                </div>

                {(approval.window_start || approval.window_end) && (
                  <div className="bg-ds-surface px-3 py-2.5 sm:col-span-2">
                    <dt className="text-[11px] font-medium text-ds-ink-faint">允许执行时间窗</dt>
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
                    <span>intent_sha256（完整 64 位摘要 · 令牌绑定校验）</span>
                  </span>
                  <CopyButton
                    value={approval.intent_sha256}
                    label="复制完整 intent_sha256"
                  />
                </div>
                <code
                  data-testid="approve-dialog-intent-sha256"
                  className="mt-1.5 block break-all rounded border border-ds-hairline bg-ds-surface px-2.5 py-2 font-mono text-xs leading-relaxed text-ds-ink select-all"
                >
                  {approval.intent_sha256}
                </code>
              </div>

              <div className="rounded-md border border-ds-hairline border-l-[3px] border-l-caution bg-caution-soft/35 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-ds-ink">
                    ApproverAgent 风险预审摘要
                  </span>
                  <Badge variant="caution">Advisory Only · 无放行权限</Badge>
                </div>
                {approval.risk_summary ? (
                  <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-ds-ink-secondary">
                    {approval.risk_summary}
                  </p>
                ) : (
                  <p className="mt-1.5 text-xs leading-relaxed text-ds-ink-faint">
                    该审批单未附带 ApproverAgent 预审摘要；人工核对仍为唯一放行依据。
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-ds-ink">
                  完整调用参数（arguments · 脱敏展示）
                </div>
                <pre className="max-h-52 overflow-auto rounded-md border border-ds-hairline bg-ds-surface-subtle p-3 font-mono text-xs leading-relaxed text-ds-ink">
                  {JSON.stringify(approval.arguments, null, 2)}
                </pre>
              </div>

              <div className="flex items-start gap-2 rounded-md border border-ds-hairline bg-brand-soft/60 px-3 py-2.5 text-xs leading-relaxed text-ds-ink-secondary">
                <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden="true" />
                <span>
                  <strong className="font-semibold text-ds-ink">ADR-0001 执行约束：</strong>
                  确认批准后，安全控制层将签发{" "}
                  <strong className="font-semibold text-ds-ink">60 秒一次性 ExecutionToken</strong>{" "}
                  并立即经 <code className="font-mono text-ds-ink">ToolBus</code>{" "}
                  原子消费执行（消费优先于执行，抛错不退还令牌），出参经{" "}
                  <code className="font-mono text-ds-ink">Redactor</code> 双向脱敏后返回并落入{" "}
                  <code className="font-mono text-ds-ink">AuditSpan</code>。
                </span>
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
                data-testid="approve-dialog-confirm-btn"
                onClick={() => void onConfirm(approval)}
              >
                {submitting ? (
                  <>
                    <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
                    <span>签发令牌并执行中...</span>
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
      </DialogContent>
    </Dialog>
  );
}

interface RejectConfirmDialogProps {
  approval: ApprovalInfo | null;
  submitting: boolean;
  submitError: DialogSubmitError | null;
  onClose: () => void;
  onConfirm: (approval: ApprovalInfo, reason: string) => Promise<void>;
  consumeLastTrigger: () => HTMLElement | null;
}

export function RejectConfirmDialog({
  approval,
  submitting,
  submitError,
  onClose,
  onConfirm,
  consumeLastTrigger,
}: RejectConfirmDialogProps) {
  const isOpen = approval !== null;
  const reasonInputId = useId();
  const reasonHintId = useId();
  const reasonErrorId = useId();

  const [reasonInput, setReasonInput] = useState("");
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setReasonInput("");
      setTouched(false);
    }
  }, [isOpen, approval?.id]);

  const validation = validateRejectReason(reasonInput);
  const showValidationError = touched && !validation.ok;
  const trimmedLength = reasonInput.trim().length;

  function submitIfValid() {
    if (!approval || submitting) {
      return;
    }
    setTouched(true);
    if (!validation.ok) {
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
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogContent
        data-testid="reject-confirm-dialog"
        className="max-w-lg"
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
        onCloseAutoFocus={(event) => {
          const trigger = consumeLastTrigger();
          if (trigger?.isConnected) {
            event.preventDefault();
            trigger.focus();
          }
        }}
      >
        {approval && (
          <>
            <DialogHeader>
              <DialogTitle>确认拒绝审批单</DialogTitle>
              <DialogDescription>
                提交后该审批单将永久转为{" "}
                <code className="font-mono font-semibold text-danger-text">REJECTED</code>{" "}
                且不可恢复，拒绝原因将写入审批记录与{" "}
                <code className="font-mono text-ds-ink-secondary">AuditSpan</code>。
              </DialogDescription>
            </DialogHeader>

            <dl className="divide-y divide-ds-hairline rounded-md border border-ds-hairline bg-ds-surface-subtle text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <dt className="text-[11px] font-medium text-ds-ink-faint">目标插件工具</dt>
                <dd className="font-mono font-semibold text-ds-ink">
                  {approval.plugin_id}/{approval.tool_name}
                </dd>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <dt className="text-[11px] font-medium text-ds-ink-faint">申请主体</dt>
                <dd className="font-mono text-ds-ink-secondary">{approval.actor_id}</dd>
              </div>
              <div className="px-3 py-2">
                <dt className="text-[11px] font-medium text-ds-ink-faint">intent_sha256</dt>
                <dd className="mt-1">
                  <code className="block break-all font-mono text-[11px] text-ds-ink-secondary select-all">
                    {approval.intent_sha256}
                  </code>
                </dd>
              </div>
            </dl>

            {submitError && (
              <div
                role="alert"
                data-testid="reject-dialog-error"
                className={cn(
                  "flex items-start gap-2 rounded-md border px-3.5 py-2.5 text-xs leading-relaxed",
                  submitError.tone === "caution"
                    ? "border-caution-border bg-caution-soft text-caution-text"
                    : "border-danger-border bg-danger-soft text-danger-text",
                )}
              >
                <AlertTriangle
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    submitError.tone === "caution" ? "text-caution" : "text-danger",
                  )}
                  aria-hidden="true"
                />
                <span className="min-w-0 break-words">{submitError.message}</span>
              </div>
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
                      trimmedLength > REJECT_REASON_MAX_LENGTH
                        ? "font-medium text-danger"
                        : "text-ds-ink-faint",
                    )}
                  >
                    {trimmedLength} / {REJECT_REASON_MAX_LENGTH}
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
                  aria-invalid={showValidationError ? true : undefined}
                  aria-describedby={
                    showValidationError ? `${reasonHintId} ${reasonErrorId}` : reasonHintId
                  }
                  onChange={(event) => {
                    setReasonInput(event.target.value);
                    if (!touched) {
                      setTouched(true);
                    }
                  }}
                  onBlur={() => setTouched(true)}
                  onKeyDown={handleKeyDown}
                  placeholder="例如：当前处于业务高峰期，变更参数未对齐工单要求，暂缓执行"
                  className={cn(
                    "w-full resize-y rounded-md border bg-ds-surface px-3 py-2 text-sm leading-relaxed text-ds-ink placeholder:text-ds-ink-faint transition-colors focus-visible:outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:bg-ds-surface-muted disabled:text-ds-ink-faint",
                    showValidationError
                      ? "border-danger focus-visible:ring-danger/35"
                      : "border-ds-hairline-strong focus-visible:ring-[var(--brand-ring)]",
                  )}
                />
                {showValidationError ? (
                  <p id={reasonErrorId} role="alert" className="text-xs text-danger-text">
                    {validation.error}
                  </p>
                ) : null}
                <p id={reasonHintId} className="text-[11px] text-ds-ink-faint">
                  拒绝原因将写入 <code className="font-mono text-ds-ink-secondary">AuditSpan</code>{" "}
                  审计轨迹；按{" "}
                  <kbd className="rounded border border-ds-hairline bg-ds-surface-subtle px-1 py-0.5 font-mono text-[10px]">
                    Ctrl
                  </kbd>{" "}
                  +{" "}
                  <kbd className="rounded border border-ds-hairline bg-ds-surface-subtle px-1 py-0.5 font-mono text-[10px]">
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
                  data-testid="reject-dialog-confirm-btn"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
                      <span>提交拒绝中...</span>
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
      </DialogContent>
    </Dialog>
  );
}
