import {
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type Ref,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  ArrowUpRight,
  Clock,
  Loader2,
  Lock,
  Play,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import {
  ApiError,
  type AuthSession,
  type ExecuteIntentResult,
  type PendingApprovalResult,
  type PluginInfo,
  type RiskLevel,
  executeIntent,
  formatApiError,
} from "@/api/client";
import { useConsole } from "@/components/ConsoleContext";
import { CopyButton } from "@/components/CopyButton";
import { TraceLink } from "@/components/TraceLink";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  type ToolErrorTone,
  canTriggerTools,
  classifyToolErrorTone,
  flattenPluginTools,
  parseToolArgumentsJson,
  resolveSelectedTool,
} from "@/lib/toolTrigger";
import { cn } from "@/lib/utils";

interface RiskLevelMeta {
  badgeVariant: NonNullable<BadgeProps["variant"]>;
  label: string;
  flowDescription: string;
  isWrite: boolean;
}

export const RISK_LEVEL_META: Record<RiskLevel, RiskLevelMeta> = {
  read: {
    badgeVariant: "brand",
    label: "read · 只读直通",
    flowDescription:
      "只读工具：经 PolicyEngine 判定放行后签发 60s 一次性 ExecutionToken，由 ToolBus 原子消费执行并返回 Redactor 脱敏输出。",
    isWrite: false,
  },
  write_confirm: {
    badgeVariant: "caution",
    label: "write_confirm · 审批确认",
    flowDescription:
      "写操作工具：经 PolicyEngine 拦截生成 PENDING Approval 与 ApproverAgent 风险预审摘要（Advisory Only），需 admin 批准后才签发 60s 一次性 ExecutionToken 执行。",
    isWrite: true,
  },
  write_locked: {
    badgeVariant: "caution",
    label: "write_locked · 锁定写操作",
    flowDescription:
      "跨时段锁定写操作：经 PolicyEngine 拦截生成绑定 intent_sha256 与允许时间窗的 Approval，需 admin 批准并在时间窗内实时换取一次性 ExecutionToken 执行。",
    isWrite: true,
  },
};

interface ExecErrorState {
  message: string;
  tone: ToolErrorTone;
  isValidation: boolean;
}

export interface ToolTriggerPanelProps {
  session: AuthSession;
  plugins: readonly PluginInfo[];
  onAuthExpired: () => void;
  variant?: "inline" | "drawer";
  selectedToolKey?: string;
  onSelectedToolKeyChange?: (toolKey: string) => void;
  onRunningChange?: (running: boolean) => void;
  toolSelectRef?: Ref<HTMLSelectElement>;
  testIdPrefix?: string;
  onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void;
}

export function ToolTriggerPanel({
  session,
  plugins,
  onAuthExpired,
  variant = "inline",
  selectedToolKey: controlledToolKey,
  onSelectedToolKeyChange,
  onRunningChange,
  toolSelectRef,
  testIdPrefix = "",
  onNavigate,
}: ToolTriggerPanelProps) {
  const { killSwitch, notifyDataChanged } = useConsole();
  const toolSelectId = useId();
  const argumentsInputId = useId();
  const argumentsHintId = useId();
  const errorId = useId();

  const [internalToolKey, setInternalToolKey] = useState("");
  const [argumentsJson, setArgumentsJson] = useState("{}");
  const [running, setRunning] = useState(false);
  const [execError, setExecError] = useState<ExecErrorState | null>(null);
  const [execResult, setExecResult] = useState<ExecuteIntentResult | null>(null);
  const [pendingApproval, setPendingApproval] = useState<PendingApprovalResult | null>(null);

  const mountedRef = useRef(true);
  const submitSeqRef = useRef(0);
  const lastActiveKeyRef = useRef<string | null>(null);
  const onRunningChangeRef = useRef(onRunningChange);

  useEffect(() => {
    onRunningChangeRef.current = onRunningChange;
  }, [onRunningChange]);

  useEffect(() => {
    onRunningChangeRef.current?.(running);
  }, [running]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onRunningChangeRef.current?.(false);
    };
  }, []);

  const isControlled = controlledToolKey !== undefined && onSelectedToolKeyChange !== undefined;
  const effectiveSelectedKey = isControlled ? controlledToolKey : internalToolKey;

  const allTools = useMemo(() => flattenPluginTools(plugins), [plugins]);
  const activeTool = useMemo(
    () => resolveSelectedTool(allTools, effectiveSelectedKey),
    [allTools, effectiveSelectedKey],
  );

  useEffect(() => {
    const nextKey = activeTool?.key ?? null;
    if (lastActiveKeyRef.current !== null && lastActiveKeyRef.current !== nextKey) {
      submitSeqRef.current += 1;
      setRunning(false);
      setArgumentsJson("{}");
      setExecError(null);
      setExecResult(null);
      setPendingApproval(null);
    }
    lastActiveKeyRef.current = nextKey;
  }, [activeTool?.key]);

  const isViewer = !canTriggerTools(session.role);
  const isKillSwitchActive = killSwitch.viewState === "active";
  const activeRiskMeta = activeTool ? RISK_LEVEL_META[activeTool.riskLevel] : null;
  const hasValidationError = execError?.isValidation === true;

  function handleSelectTool(nextKey: string) {
    if (isControlled) {
      onSelectedToolKeyChange(nextKey);
    } else {
      setInternalToolKey(nextKey);
    }
  }

  async function submitToolExecution() {
    if (isViewer || !activeTool || running) {
      return;
    }

    setExecError(null);
    setExecResult(null);
    setPendingApproval(null);

    const parsed = parseToolArgumentsJson(argumentsJson);
    if (!parsed.ok) {
      setExecError({
        message: parsed.error,
        tone: "caution",
        isValidation: true,
      });
      return;
    }

    const seq = ++submitSeqRef.current;
    setRunning(true);
    try {
      const outcome = await executeIntent(session.accessToken, {
        plugin_id: activeTool.pluginId,
        tool_name: activeTool.toolName,
        arguments: parsed.value,
      });
      notifyDataChanged();
      if (!mountedRef.current || seq !== submitSeqRef.current) {
        return;
      }
      if (outcome.kind === "pending_approval") {
        setPendingApproval(outcome.data);
      } else {
        setExecResult(outcome.data);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status !== 401) {
        if (err.errorCode === "KILL_SWITCH_ACTIVE") {
          killSwitch.refresh();
        }
        notifyDataChanged();
      }
      if (!mountedRef.current || seq !== submitSeqRef.current) {
        return;
      }
      const msg = formatApiError(err, onAuthExpired, `调用 ${activeTool.toolName} 失败`);
      if (msg) {
        const tone = classifyToolErrorTone(
          err instanceof ApiError ? { status: err.status, errorCode: err.errorCode } : null,
        );
        setExecError({ message: msg, tone, isValidation: false });
      }
    } finally {
      if (mountedRef.current && seq === submitSeqRef.current) {
        setRunning(false);
      }
    }
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitToolExecution();
  }

  function handleArgumentsKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      void submitToolExecution();
    }
  }

  if (allTools.length === 0) {
    return (
      <div className="rounded-md border border-ds-hairline bg-ds-surface-subtle px-4 py-6 text-center text-xs text-ds-ink-faint">
        当前无已注册的插件工具，请先确认 <code className="font-mono text-ds-ink">PluginHost</code>{" "}
        已加载白名单插件。
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {isViewer && (
        <div
          role="status"
          data-testid={`${testIdPrefix}viewer-readonly-notice`}
          className="flex items-start gap-2.5 rounded-md border border-ds-hairline-strong bg-ds-surface-subtle px-3.5 py-2.5 text-xs leading-relaxed text-ds-ink-secondary"
        >
          <Lock className="mt-0.5 size-4 shrink-0 text-ds-ink-faint" aria-hidden="true" />
          <div>
            <span className="font-semibold text-ds-ink">只读角色限制（viewer）：</span>
            当前主体 <code className="font-mono text-ds-ink">{session.actorId}</code>{" "}
            仅可查看已验签插件与工具清单，无法提交{" "}
            <code className="font-mono text-ds-ink">ActionIntent</code> 触发工具执行（需{" "}
            <code className="font-mono text-ds-ink">operator</code> 或{" "}
            <code className="font-mono text-ds-ink">admin</code> 角色）。
          </div>
        </div>
      )}

      {activeTool && activeRiskMeta && (
        <>
          <form onSubmit={handleFormSubmit} className="space-y-4" noValidate>
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor={toolSelectId}
                  className="text-xs font-semibold text-ds-ink"
                >
                  目标插件工具
                </label>
                <Badge variant={activeRiskMeta.badgeVariant}>{activeRiskMeta.label}</Badge>
              </div>
              <select
                ref={toolSelectRef}
                id={toolSelectId}
                value={activeTool.key}
                disabled={isViewer || running}
                onChange={(e) => handleSelectTool(e.target.value)}
                className="h-9 w-full rounded-md border border-ds-hairline-strong bg-ds-surface px-3 text-sm text-ds-ink transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] disabled:cursor-not-allowed disabled:bg-ds-surface-muted disabled:text-ds-ink-faint"
              >
                {allTools.map((tool) => (
                  <option key={tool.key} value={tool.key}>
                    {tool.key} ({tool.riskLevel})
                  </option>
                ))}
              </select>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ds-ink-faint">
                <span>
                  入口：<code className="font-mono text-ds-ink-secondary">{activeTool.entrypoint}</code>
                </span>
                <span className="tabular-nums">超时：{activeTool.timeoutSec}s</span>
              </div>

              <p className="text-xs leading-relaxed text-ds-ink-faint">
                {activeRiskMeta.flowDescription}
              </p>
            </div>

            {isKillSwitchActive && activeRiskMeta.isWrite && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs leading-relaxed text-danger-text"
              >
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
                <span>
                  当前全局 <code className="font-mono">KillSwitch</code> 已开启，提交非{" "}
                  <code className="font-mono">read</code> 写操作将被安全控制层拦截并返回{" "}
                  <code className="font-mono">503 KILL_SWITCH_ACTIVE</code>。
                </span>
              </div>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor={argumentsInputId}
                className="block text-xs font-semibold text-ds-ink"
              >
                调用参数（JSON 对象）
              </label>
              <textarea
                id={argumentsInputId}
                rows={variant === "drawer" ? 4 : 3}
                value={argumentsJson}
                disabled={isViewer || running}
                spellCheck={false}
                aria-invalid={hasValidationError ? true : undefined}
                aria-describedby={hasValidationError ? `${argumentsHintId} ${errorId}` : argumentsHintId}
                onChange={(e) => {
                  setArgumentsJson(e.target.value);
                  if (hasValidationError) {
                    setExecError(null);
                  }
                }}
                onKeyDown={handleArgumentsKeyDown}
                placeholder='例如 {"target": "10.0.0.1"} 或 {"service_name": "nvr-gateway"}'
                className={cn(
                  "w-full resize-y rounded-md border bg-ds-surface px-3 py-2 font-mono text-xs leading-relaxed text-ds-ink placeholder:text-ds-ink-faint transition-colors focus-visible:outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:bg-ds-surface-muted disabled:text-ds-ink-faint",
                  hasValidationError
                    ? "border-caution focus-visible:ring-caution/35"
                    : "border-ds-hairline-strong focus-visible:ring-[var(--brand-ring)]",
                )}
              />
              <p id={argumentsHintId} className="text-[11px] text-ds-ink-faint">
                留空默认提交 <code className="font-mono text-ds-ink-secondary">{"{}"}</code>；按{" "}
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

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <span className="text-[11px] text-ds-ink-faint">
                当前提交主体：<code className="font-mono text-ds-ink-secondary">{session.actorId}</code>
              </span>
              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={isViewer || running || !activeTool}
              >
                {running ? (
                  <>
                    <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
                    <span>提交中...</span>
                  </>
                ) : isViewer ? (
                  <>
                    <Lock className="size-3.5" aria-hidden="true" />
                    <span>触发 {activeTool.toolName}（只读禁用）</span>
                  </>
                ) : (
                  <>
                    <Play className="size-3.5" aria-hidden="true" />
                    <span>触发 {activeTool.toolName}</span>
                  </>
                )}
              </Button>
            </div>
          </form>

          {execError && (
            <div
              id={errorId}
              role="alert"
              data-testid={`${testIdPrefix}exec-error`}
              data-tone={execError.tone}
              className={cn(
                "flex items-start gap-2 rounded-md border px-3.5 py-2.5 text-xs leading-relaxed",
                execError.tone === "caution"
                  ? "border-caution-border bg-caution-soft text-caution-text"
                  : "border-danger-border bg-danger-soft text-danger-text",
              )}
            >
              <AlertTriangle
                className={cn(
                  "mt-0.5 size-4 shrink-0",
                  execError.tone === "caution" ? "text-caution" : "text-danger",
                )}
                aria-hidden="true"
              />
              <span className="min-w-0 break-words">{execError.message}</span>
            </div>
          )}

          {pendingApproval && (
            <div
              data-testid={`${testIdPrefix}approval-pending-box`}
              className="overflow-hidden rounded-lg border border-caution-border bg-caution-soft/45"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-caution-border bg-caution-soft px-4 py-3">
                <div className="flex min-w-0 items-center gap-2">
                  <Clock className="size-4 shrink-0 text-caution" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-caution-text">
                      写操作已拦截，等待人工审批（HTTP 202）
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-caution-text/80">
                      <span>PolicyDecision:</span>
                      <code className="font-mono font-semibold">{pendingApproval.verdict}</code>
                      <span>·</span>
                      <code className="font-mono">{pendingApproval.risk_level}</code>
                    </div>
                  </div>
                </div>
                <Button asChild variant="primary" size="sm">
                  <Link to="/approvals" onClick={onNavigate}>
                    <span>前往审批中心</span>
                    <ArrowUpRight className="size-3.5" aria-hidden="true" />
                  </Link>
                </Button>
              </div>

              <div className="space-y-3 p-4">
                <dl className="divide-y divide-ds-hairline rounded-md border border-ds-hairline bg-ds-surface text-xs">
                  <div className="flex flex-col gap-1 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <dt className="shrink-0 text-[11px] font-medium text-ds-ink-faint">approval_id</dt>
                    <dd className="flex min-w-0 items-center gap-2">
                      <code className="break-all font-mono text-ds-ink select-all">
                        {pendingApproval.approval_id}
                      </code>
                      <CopyButton value={pendingApproval.approval_id} label="复制 approval_id" />
                    </dd>
                  </div>
                  <div className="flex flex-col gap-1 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <dt className="shrink-0 text-[11px] font-medium text-ds-ink-faint">
                      intent_sha256
                    </dt>
                    <dd className="flex min-w-0 items-center gap-2">
                      <code className="break-all font-mono text-ds-ink select-all">
                        {pendingApproval.intent_sha256}
                      </code>
                      <CopyButton value={pendingApproval.intent_sha256} label="复制 intent_sha256" />
                    </dd>
                  </div>
                  <div className="flex flex-col gap-1 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <dt className="shrink-0 text-[11px] font-medium text-ds-ink-faint">trace_id</dt>
                    <dd className="min-w-0">
                      <TraceLink traceId={pendingApproval.trace_id} onNavigate={onNavigate} />
                    </dd>
                  </div>
                  <div className="flex flex-col gap-1 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <dt className="shrink-0 text-[11px] font-medium text-ds-ink-faint">
                      执行主体（actor_id）
                    </dt>
                    <dd className="min-w-0">
                      <code className="break-all font-mono text-ds-ink">
                        {pendingApproval.actor_id}
                      </code>
                    </dd>
                  </div>
                </dl>

                {pendingApproval.risk_summary && (
                  <div className="rounded-md border border-ds-hairline border-l-[3px] border-l-caution bg-ds-surface px-3.5 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-ds-ink">
                        ApproverAgent 风险预审摘要
                      </span>
                      <Badge variant="caution">Advisory Only · 无放行权限</Badge>
                    </div>
                    <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-ds-ink-secondary">
                      {pendingApproval.risk_summary}
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}

          {execResult && (
            <div
              data-testid={`${testIdPrefix}exec-result`}
              className="overflow-hidden rounded-lg border border-ds-hairline bg-ds-surface"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-hairline bg-ds-surface-subtle px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <ShieldCheck className="size-4 text-brand" aria-hidden="true" />
                  <span className="text-xs font-semibold text-ds-ink">
                    工具执行完成（HTTP 200）
                  </span>
                </div>
                <span className="text-[11px] font-medium text-ds-ink-faint">
                  Redactor 脱敏输出
                </span>
              </div>

              <div className="space-y-3 p-4">
                <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-md border border-ds-hairline bg-ds-hairline sm:grid-cols-2">
                  <div className="bg-ds-surface px-3 py-2">
                    <dt className="text-[11px] font-medium text-ds-ink-faint">PolicyDecision</dt>
                    <dd className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                      <Badge variant="brand">{execResult.verdict}</Badge>
                      <code className="font-mono text-ds-ink-secondary">{execResult.risk_level}</code>
                    </dd>
                  </div>
                  <div className="bg-ds-surface px-3 py-2">
                    <dt className="text-[11px] font-medium text-ds-ink-faint">
                      执行主体（actor_id）
                    </dt>
                    <dd className="mt-1 text-xs">
                      <code className="break-all font-mono text-ds-ink">{execResult.actor_id}</code>
                    </dd>
                  </div>
                  <div className="bg-ds-surface px-3 py-2 sm:col-span-2">
                    <dt className="text-[11px] font-medium text-ds-ink-faint">trace_id</dt>
                    <dd className="mt-1 text-xs">
                      <TraceLink traceId={execResult.trace_id} onNavigate={onNavigate} />
                    </dd>
                  </div>
                  <div className="bg-ds-surface px-3 py-2 sm:col-span-2">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[11px] font-medium text-ds-ink-faint">intent_sha256</dt>
                      <CopyButton value={execResult.intent_sha256} label="复制 intent_sha256" />
                    </div>
                    <dd className="mt-1 text-xs">
                      <code className="break-all font-mono text-ds-ink select-all">
                        {execResult.intent_sha256}
                      </code>
                    </dd>
                  </div>
                </dl>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-ds-ink-faint">
                    ToolBus 执行输出（经 Redactor 双向脱敏）
                  </div>
                  <pre className="max-h-72 overflow-auto rounded-md border border-ds-hairline bg-ds-surface-subtle p-3 font-mono text-xs leading-relaxed text-ds-ink">
                    {JSON.stringify(execResult.output, null, 2)}
                  </pre>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
