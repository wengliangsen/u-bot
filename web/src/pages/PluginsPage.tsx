import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Blocks,
  Check,
  Globe,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import {
  type AuthSession,
  type PluginInfo,
  fetchPlugins,
  formatApiError,
} from "@/api/client";
import { CopyButton } from "@/components/CopyButton";
import {
  ToolTriggerPanel,
  riskLevelBadgeVariant,
} from "@/components/ToolTriggerPanel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  canTriggerTools,
  flattenPluginTools,
  resolveSelectedTool,
  summarizePluginCatalog,
} from "@/lib/toolTrigger";
import { cn } from "@/lib/utils";

interface PluginsPageProps {
  session: AuthSession;
  onAuthExpired: () => void;
}

export function PluginsPage({ session, onAuthExpired }: PluginsPageProps) {
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedToolKey, setSelectedToolKey] = useState("");

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const onAuthExpiredRef = useRef(onAuthExpired);
  const runnerSectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    onAuthExpiredRef.current = onAuthExpired;
  }, [onAuthExpired]);

  const loadPlugins = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setLoading(true);
    setLoadError(null);
    try {
      const items = await fetchPlugins(session.accessToken, controller.signal);
      if (controller.signal.aborted || seq !== requestSeqRef.current) {
        return;
      }
      setPlugins(items);
    } catch (err) {
      if (controller.signal.aborted || seq !== requestSeqRef.current) {
        return;
      }
      const msg = formatApiError(err, onAuthExpiredRef.current, "加载插件列表失败");
      if (msg) {
        setLoadError(msg);
      }
    } finally {
      if (!controller.signal.aborted && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [session.accessToken]);

  useEffect(() => {
    void loadPlugins();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadPlugins]);

  const isViewer = !canTriggerTools(session.role);
  const stats = useMemo(() => summarizePluginCatalog(plugins), [plugins]);
  const allTools = useMemo(() => flattenPluginTools(plugins), [plugins]);
  const activeTool = useMemo(
    () => resolveSelectedTool(allTools, selectedToolKey),
    [allTools, selectedToolKey],
  );

  function handleLoadToolForTest(toolKey: string) {
    if (isViewer) {
      return;
    }
    setSelectedToolKey(toolKey);
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    runnerSectionRef.current?.scrollIntoView({
      behavior: prefersReducedMotion ? "auto" : "smooth",
      block: "nearest",
    });
  }

  return (
    <div className="space-y-5">
      {/* Page header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-ds-ink">Plugins 插件中心</h1>
          <p className="mt-1 text-xs leading-relaxed text-ds-ink-faint">
            经 <code className="font-mono text-ds-ink-secondary">PluginHost</code> 白名单与 SHA-256
            哈希验签加载的 <code className="font-mono text-ds-ink-secondary">ubot/v1</code>{" "}
            业务插件及注册工具清单。
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={loading}
          onClick={() => void loadPlugins()}
        >
          <RefreshCw
            className={cn("size-3.5", loading && "motion-safe:animate-spin")}
            aria-hidden="true"
          />
          <span>刷新清单</span>
        </Button>
      </div>

      {/* 1px hairline summary metrics */}
      <section
        aria-label="插件目录概览"
        className="grid grid-cols-1 divide-y divide-ds-hairline overflow-hidden rounded-lg border border-ds-hairline bg-ds-surface sm:grid-cols-3 sm:divide-x sm:divide-y-0"
      >
        <div className="px-4 py-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-ds-ink-faint">
            <span
              className={cn(
                "size-2 rounded-full",
                stats.verifiedPlugins > 0 ? "bg-brand" : "bg-ds-hairline-strong",
              )}
              aria-hidden="true"
            />
            <span>已验签白名单插件</span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-2xl font-semibold leading-none tracking-tight text-ds-ink tabular-nums">
              {loading && plugins.length === 0 ? "—" : stats.verifiedPlugins}
            </span>
            <span className="text-xs text-ds-ink-faint tabular-nums">
              / {loading && plugins.length === 0 ? "—" : stats.totalPlugins} 已加载
            </span>
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-[11px] font-medium text-ds-ink-faint">注册工具清单</div>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
            <span className="text-2xl font-semibold leading-none tracking-tight text-ds-ink tabular-nums">
              {loading && plugins.length === 0 ? "—" : stats.totalTools}
            </span>
            <span className="text-xs text-ds-ink-faint tabular-nums">
              read {stats.readTools} · 写操作 {stats.writeTools}
            </span>
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-[11px] font-medium text-ds-ink-faint">当前操作权限</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <Badge variant={isViewer ? "outline" : "brand"}>{session.role}</Badge>
            <span className="text-xs text-ds-ink-secondary">
              {isViewer ? "仅只读查看（不可触发）" : "可触发页内与抽屉工具测试"}
            </span>
          </div>
        </div>
      </section>

      {loadError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-text"
        >
          <div className="flex min-w-0 items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
            <span className="min-w-0 break-words">{loadError}</span>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void loadPlugins()}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            重试
          </Button>
        </div>
      )}

      {/* Loaded plugins list */}
      {loading && plugins.length === 0 ? (
        <div className="rounded-lg border border-ds-hairline bg-ds-surface px-5 py-8 text-center text-xs text-ds-ink-faint">
          正在加载已验签白名单插件...
        </div>
      ) : plugins.length === 0 ? (
        <div className="rounded-lg border border-ds-hairline bg-ds-surface px-5 py-8 text-center">
          <Blocks className="mx-auto size-5 text-ds-ink-faint" aria-hidden="true" />
          <p className="mt-2 text-sm font-medium text-ds-ink">暂无已加载插件</p>
          <p className="mt-1 text-xs text-ds-ink-faint">
            请检查白名单配置与插件清单 SHA-256 哈希锁定状态。
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {plugins.map((plugin) => (
            <section
              key={plugin.id}
              data-testid={`plugin-card-${plugin.id}`}
              className="overflow-hidden rounded-lg border border-ds-hairline bg-ds-surface"
            >
              {/* Plugin header */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ds-hairline px-5 py-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold tracking-tight text-ds-ink">
                      {plugin.name}
                    </h2>
                    <code className="rounded border border-ds-hairline bg-ds-surface-subtle px-1.5 py-0.5 font-mono text-xs text-ds-ink-secondary">
                      {plugin.id}
                    </code>
                    <span className="text-xs text-ds-ink-faint tabular-nums">
                      v{plugin.version}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-ds-ink-faint">
                    {plugin.description}
                  </p>
                </div>

                {plugin.verified ? (
                  <Badge variant="safe">
                    <ShieldCheck className="size-3" aria-hidden="true" />
                    SHA-256 哈希校验通过
                  </Badge>
                ) : (
                  <Badge variant="danger">
                    <ShieldAlert className="size-3" aria-hidden="true" />
                    未通过哈希校验
                  </Badge>
                )}
              </div>

              {/* Metadata & permissions 1px hairline strip */}
              <div className="grid grid-cols-1 divide-y divide-ds-hairline border-b border-ds-hairline bg-ds-surface-subtle/60 md:grid-cols-12 md:divide-x md:divide-y-0">
                <div className="px-5 py-3 md:col-span-5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-ds-ink-faint">
                      SHA-256 哈希摘要
                    </span>
                    <CopyButton
                      value={plugin.sha256}
                      label={`复制插件 ${plugin.id} 的 SHA-256`}
                    />
                  </div>
                  <code className="mt-1.5 block break-all font-mono text-[11px] leading-relaxed text-ds-ink-secondary select-all">
                    {plugin.sha256}
                  </code>
                </div>

                <div className="space-y-2 px-5 py-3 md:col-span-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-ds-ink-faint">写权限声明</span>
                    {plugin.permissions.write_ops ? (
                      <Badge variant="caution">允许写操作</Badge>
                    ) : (
                      <Badge variant="safe">仅只读</Badge>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ds-ink-faint">
                      <Globe className="size-3" aria-hidden="true" />
                      网络出口
                    </span>
                    {plugin.permissions.network.length > 0 ? (
                      <div className="flex flex-wrap justify-end gap-1">
                        {plugin.permissions.network.map((host) => (
                          <code
                            key={host}
                            className="rounded border border-ds-hairline bg-ds-surface px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary"
                          >
                            {host}
                          </code>
                        ))}
                      </div>
                    ) : (
                      <span className="text-[11px] text-ds-ink-faint">无外联声明（隔离）</span>
                    )}
                  </div>
                </div>

                <div className="px-5 py-3 md:col-span-3">
                  <div className="inline-flex items-center gap-1 text-[11px] font-medium text-ds-ink-faint">
                    <KeyRound className="size-3" aria-hidden="true" />
                    <span>密钥前缀（SecretVault）</span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {plugin.permissions.secrets.length > 0 ? (
                      plugin.permissions.secrets.map((prefix) => (
                        <code
                          key={prefix}
                          className="rounded border border-ds-hairline bg-ds-surface px-1.5 py-0.5 font-mono text-[11px] text-ds-ink"
                        >
                          {prefix}
                        </code>
                      ))
                    ) : (
                      <span className="text-[11px] text-ds-ink-faint">无密钥访问声明</span>
                    )}
                  </div>
                </div>
              </div>

              {/* Registered tools table */}
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-ds-hairline bg-ds-surface-subtle text-[11px] font-medium text-ds-ink-faint">
                      <th scope="col" className="whitespace-nowrap px-5 py-2.5 font-medium">
                        注册工具
                      </th>
                      <th scope="col" className="whitespace-nowrap px-4 py-2.5 font-medium">
                        RiskLevel
                      </th>
                      <th scope="col" className="whitespace-nowrap px-4 py-2.5 font-medium">
                        入口（entrypoint）
                      </th>
                      <th scope="col" className="whitespace-nowrap px-4 py-2.5 font-medium">
                        超时
                      </th>
                      <th
                        scope="col"
                        className="whitespace-nowrap px-5 py-2.5 text-right font-medium"
                      >
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ds-hairline">
                    {plugin.tools.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-5 py-4 text-center text-ds-ink-faint">
                          该插件未注册任何可调用工具。
                        </td>
                      </tr>
                    ) : (
                      plugin.tools.map((tool) => {
                        const toolKey = `${plugin.id}/${tool.name}`;
                        const isSelected = activeTool?.key === toolKey;
                        return (
                          <tr
                            key={tool.name}
                            className={cn(
                              "transition-colors",
                              isSelected ? "bg-brand-soft/45" : "hover:bg-ds-surface-subtle/70",
                            )}
                          >
                            <td className="whitespace-nowrap px-5 py-3">
                              <code className="font-mono font-medium text-ds-ink">
                                {tool.name}
                              </code>
                            </td>
                            <td className="whitespace-nowrap px-4 py-3">
                              <Badge variant={riskLevelBadgeVariant(tool.risk_level)}>
                                {tool.risk_level}
                              </Badge>
                            </td>
                            <td className="whitespace-nowrap px-4 py-3">
                              <code className="font-mono text-ds-ink-secondary">
                                {tool.entrypoint}
                              </code>
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 tabular-nums text-ds-ink-secondary">
                              {tool.timeout_sec}s
                            </td>
                            <td className="whitespace-nowrap px-5 py-3 text-right">
                              {isViewer ? (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled
                                  title="viewer 角色仅只读，不可触发工具测试"
                                >
                                  <Lock className="size-3" aria-hidden="true" />
                                  <span>只读</span>
                                </Button>
                              ) : isSelected ? (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => handleLoadToolForTest(toolKey)}
                                >
                                  <Check className="size-3 text-brand" aria-hidden="true" />
                                  <span>当前已选</span>
                                </Button>
                              ) : (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => handleLoadToolForTest(toolKey)}
                                >
                                  <span>载入测试</span>
                                </Button>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Inline tool testing panel sharing ToolTriggerPanel */}
      {plugins.length > 0 && (
        <section
          ref={runnerSectionRef}
          aria-label="页内工具触发测试"
          className="overflow-hidden rounded-lg border border-ds-hairline bg-ds-surface"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-hairline bg-ds-surface-subtle px-5 py-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <Terminal className="size-4 text-brand" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-ds-ink">页内工具触发测试</h2>
              {activeTool && (
                <code className="rounded border border-ds-hairline bg-ds-surface px-1.5 py-0.5 font-mono text-xs text-ds-ink-secondary">
                  {activeTool.key}
                </code>
              )}
            </div>
            <span className="text-[11px] text-ds-ink-faint">
              与顶栏右侧「触发工具测试」抽屉共享同一三权分立闭环
            </span>
          </div>

          <div className="p-5">
            <ToolTriggerPanel
              session={session}
              plugins={plugins}
              onAuthExpired={onAuthExpired}
              variant="inline"
              selectedToolKey={selectedToolKey}
              onSelectedToolKeyChange={setSelectedToolKey}
              testIdPrefix=""
            />
          </div>
        </section>
      )}
    </div>
  );
}
