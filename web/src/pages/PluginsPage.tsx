import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import NumberFlow from "@number-flow/react";
import {
  AlertTriangle,
  Blocks,
  Check,
  ChevronRight,
  Globe,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import type { AuthSession } from "@/api/client";
import { useConsole } from "@/components/ConsoleContext";
import { CopyButton } from "@/components/CopyButton";
import { RefreshButton, staggerStyle } from "@/components/RefreshButton";
import { SegmentedFilter } from "@/components/SegmentedFilter";
import { ToolTriggerPanel } from "@/components/ToolTriggerPanel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PluginDetailSkeleton, PluginListSkeleton } from "@/components/ui/skeleton";
import {
  actorRoleLabel,
  pluginVerifiedLabel,
  riskLevelColors,
  riskLevelLabel,
} from "@/lib/enumLabels";
import {
  PLUGIN_VERIFIED_FILTER_OPTIONS,
  type PluginVerifiedFilterValue,
  filterPluginsByVerified,
  getPluginVerifiedMeta,
  pluginEmptyKind,
  pluginWriteOpsLabel,
  toolShareRatioText,
} from "@/lib/plugins";
import {
  canTriggerTools,
  flattenPluginTools,
  formatToolKey,
  resolveSelectedTool,
  summarizePluginCatalog,
} from "@/lib/toolTrigger";
import { usePluginsCatalog } from "@/lib/usePluginsCatalog";
import { cn } from "@/lib/utils";

interface PluginsPageProps {
  session: AuthSession;
  onAuthExpired: () => void;
}

/**
 * 插件中心：左插件索引、右详情常驻（参考 affectUI Agent Inbox 的列表+详情、
 * Tool Call Card 的工具行、BoardUI 仪表盘四卡统计），与运行总览/审批/审计/
 * 技能同一系统感。验签是第一道门：未通过校验的插件红色标出，不藏。
 */
export function PluginsPage({ session, onAuthExpired }: PluginsPageProps) {
  const { refreshSidebarCounts, killSwitch, toolDrawerOpen } = useConsole();
  const { plugins, loading, loadError, reload } = usePluginsCatalog(
    session.accessToken,
    onAuthExpired,
    { fallbackError: "加载插件列表失败" },
  );
  const [verifiedFilter, setVerifiedFilter] = useState<PluginVerifiedFilterValue>("ALL");
  const [selectedPluginId, setSelectedPluginId] = useState<string | null>(null);
  const [selectedToolKey, setSelectedToolKey] = useState("");
  const [inlineRunning, setInlineRunning] = useState(false);
  const runnerSectionRef = useRef<HTMLElement | null>(null);
  const detailScrollRef = useRef<HTMLDivElement | null>(null);

  const isViewer = !canTriggerTools(session.role);
  const metricsUnavailable = plugins.length === 0 && (loading || loadError !== null);
  const statsErrorLabel = loadError !== null ? "数据加载失败" : "数据加载中";
  const stats = useMemo(() => summarizePluginCatalog(plugins), [plugins]);
  const allTools = useMemo(() => flattenPluginTools(plugins), [plugins]);
  const activeTool = useMemo(
    () => resolveSelectedTool(allTools, selectedToolKey),
    [allTools, selectedToolKey],
  );
  const visiblePlugins = useMemo(
    () => filterPluginsByVerified(plugins, verifiedFilter),
    [plugins, verifiedFilter],
  );

  // 单一选中状态：selectedPluginId 为唯一来源，索引从 selected 派生，避免双状态失步。
  const selected =
    visiblePlugins.find((plugin) => plugin.id === selectedPluginId) ??
    visiblePlugins[0] ??
    null;
  const selectedIndex = selected
    ? visiblePlugins.findIndex((plugin) => plugin.id === selected.id)
    : -1;

  // 账号切换时重置筛选与选中，避免旧账号状态串到新账号。
  useEffect(() => {
    setVerifiedFilter("ALL");
    setSelectedPluginId(null);
    setSelectedToolKey("");
  }, [session.accessToken]);

  const selectPlugin = useCallback((pluginId: string, focusCard = false) => {
    setSelectedPluginId(pluginId);
    if (focusCard) {
      requestAnimationFrame(() => {
        const card = document.querySelector<HTMLElement>(
          `[data-testid="plugin-card-${pluginId}"]`,
        );
        card?.scrollIntoView({ block: "nearest" });
        // J/K 后焦点同步到新卡片，Enter/Tab 顺序与选中态一致。
        card?.focus({ preventScroll: true });
      });
    }
  }, []);

  // 切换插件时详情区回顶（测试面板在 keyed 子树外，状态不丢，见下方结构）。
  const selectedId = selected?.id ?? null;
  useEffect(() => {
    detailScrollRef.current?.scrollTo({ top: 0 });
  }, [selectedId]);

  const handleLoadToolForTest = useCallback(
    (toolKey: string) => {
      if (isViewer || inlineRunning) return;
      setSelectedToolKey(toolKey);
      const prefersReducedMotion =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      runnerSectionRef.current?.scrollIntoView({
        behavior: prefersReducedMotion ? "auto" : "smooth",
        block: "nearest",
      });
    },
    [isViewer, inlineRunning],
  );

  // 键盘流：J/K 移动选中插件、Enter 把当前插件第一个工具载入测试区；
  // 守卫与审批/审计/技能页一致，弹窗、抽屉、菜单、输入态一律不穿透。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        toolDrawerOpen ||
        killSwitch.modalTargetActive !== null ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.isComposing ||
        e.repeat
      ) {
        return;
      }
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.tagName === "SELECT" ||
          t.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) {
        return;
      }
      if (visiblePlugins.length === 0) return;
      const move = (next: number) => {
        e.preventDefault();
        selectPlugin(visiblePlugins[next].id, true);
      };
      if (e.key === "j" || e.key === "J") {
        move(Math.min(selectedIndex + 1, visiblePlugins.length - 1));
      } else if (e.key === "k" || e.key === "K") {
        move(Math.max(selectedIndex - 1, 0));
      } else if (e.key === "Enter" && selected && selected.tools.length > 0) {
        if (isViewer) return;
        // 焦点在当前选中卡片上时允许 Enter 载入首工具；其他按钮/链接不劫持。
        const focusedCard = t?.closest<HTMLElement>("[data-testid^='plugin-card-']");
        if (t && t.closest("button, a") && focusedCard?.dataset.testid !== `plugin-card-${selected.id}`) return;
        e.preventDefault();
        handleLoadToolForTest(formatToolKey(selected.id, selected.tools[0].name));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    toolDrawerOpen,
    killSwitch.modalTargetActive,
    visiblePlugins,
    selected,
    selectedIndex,
    selectPlugin,
    handleLoadToolForTest,
    isViewer,
  ]);

  function handleManualRefresh() {
    void reload();
    refreshSidebarCounts();
  }

  const toolRatio = (count: number) =>
    stats.totalTools > 0 ? count / stats.totalTools : 0;
  const catalogEmpty = !metricsUnavailable && stats.totalPlugins === 0;
  const emptyKind = pluginEmptyKind(
    plugins.length,
    visiblePlugins.length,
    loadError !== null,
  );
  const statCards = [
    {
      key: "verified",
      label: "已验签插件",
      value: stats.verifiedPlugins,
      unit: "个",
      sub: catalogEmpty
        ? "暂无已加载插件"
        : stats.totalPlugins > stats.verifiedPlugins
          ? `共 ${stats.totalPlugins}\u00a0个已加载，未通过的标红`
          : "全部通过哈希校验",
      barClass: "bg-brand-cta",
      ratio: stats.totalPlugins > 0 ? stats.verifiedPlugins / stats.totalPlugins : 0,
      ratioText: catalogEmpty ? "—" : `共 ${stats.totalPlugins}\u00a0个`,
    },
    {
      key: "tools",
      label: "注册工具",
      value: stats.totalTools,
      unit: "个",
      sub: catalogEmpty ? "暂无已加载插件" : "点工具行能载入下方测试区",
      barClass: "bg-brand",
      ratio: stats.totalTools > 0 ? 1 : 0,
      ratioText:
        stats.totalPlugins > 0 && stats.totalTools > 0
          ? `平均每插件 ${(stats.totalTools / stats.totalPlugins).toFixed(1)}\u00a0个`
          : "—",
    },
    {
      key: "read",
      label: "只读工具",
      value: stats.readTools,
      unit: "个",
      sub: catalogEmpty ? "暂无已加载插件" : "只查不改，放行后直接执行",
      barClass: "bg-brand/55",
      ratio: toolRatio(stats.readTools),
      ratioText: toolShareRatioText(stats.readTools, stats.totalTools),
    },
    {
      key: "write",
      label: "写操作工具",
      value: stats.writeTools,
      unit: "个",
      sub: catalogEmpty
        ? "暂无已加载插件"
        : isViewer
          ? "只读角色只能看，不能触发"
          : "会改东西，执行前要过审批",
      barClass: "bg-caution bar-caution-striped",
      ratio: toolRatio(stats.writeTools),
      ratioText: toolShareRatioText(stats.writeTools, stats.totalTools),
    },
  ];

  return (
    <div className="flex min-h-full flex-1 flex-col bg-ds-surface-subtle">
      {/* 页眉：与运行总览、审批中心、审计、技能同一条白底栏 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-ds-hairline bg-ds-surface px-4 py-2.5 sm:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-[18px] font-semibold leading-tight tracking-[-0.02em] text-ds-ink">
            插件中心
          </h1>
          <p className="text-xs leading-[1.6] text-ds-ink-secondary">
            只有通过白名单和哈希验签的插件才会加载进来；左边选插件，右边看它声明的权限和注册的工具。
          </p>
          <Badge variant={isViewer ? "outline" : "brand"} title={session.role}>
            {actorRoleLabel(session.role)}
            {isViewer ? " · 仅查看" : " · 可触发测试"}
          </Badge>
        </div>
        <RefreshButton
          loading={loading}
          error={loadError !== null}
          label="刷新清单"
          onRefresh={handleManualRefresh}
        />
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4 xl:gap-2.5 xl:p-3">
        {/* 四卡平铺：已验签 / 注册工具 / 只读 / 写操作，简单易懂、互不重叠 */}
        <div className="grid shrink-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4 xl:gap-2.5">
          {statCards.map((card, index) => (
            <section
              key={card.key}
              aria-label={card.label}
              style={staggerStyle(index)}
              className="ds-card motion-card-in flex flex-col px-5 py-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[13px] font-semibold tracking-[0.015em] text-ds-ink">
                  {card.label}
                </h2>
                {card.key === "verified" && (
                  <span className="hidden items-center gap-1.5 text-[11px] text-ds-ink-faint 2xl:inline-flex">
                    <kbd className="rounded border border-ds-hairline-strong bg-ds-surface-subtle px-1 font-mono text-[10px] leading-4">J</kbd>
                    <kbd className="rounded border border-ds-hairline-strong bg-ds-surface-subtle px-1 font-mono text-[10px] leading-4">K</kbd>
                    移动
                    {!isViewer && (
                      <>
                        <kbd className="rounded border border-ds-hairline-strong bg-ds-surface-subtle px-1 font-mono text-[10px] leading-4">Enter</kbd>
                        载入测试
                      </>
                    )}
                  </span>
                )}
              </div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-[30px] font-display font-semibold leading-none tracking-[-0.03em] text-ds-ink tabular-nums">
                  {metricsUnavailable ? (
                    "—"
                  ) : (
                    <NumberFlow value={card.value} format={{ useGrouping: false }} />
                  )}
                </span>
                <span className="text-xs text-ds-ink-secondary">{card.unit}</span>
                <span className="ml-auto text-[11.5px] text-ds-ink-faint tabular-nums">
                  {metricsUnavailable ? "—" : card.ratioText}
                </span>
              </div>
              <p className="mt-1.5 flex-1 text-xs leading-[1.55] text-ds-ink-secondary">
                {metricsUnavailable ? statsErrorLabel : card.sub}
              </p>
              <div
                className="mt-3 h-1.5 overflow-hidden rounded-full bg-ds-surface-muted"
                role="img"
                aria-label={
                  metricsUnavailable
                    ? `${card.label}：${statsErrorLabel}`
                    : `${card.label} ${card.value}\u00a0${card.unit}，${card.ratioText}`
                }
              >
                {!metricsUnavailable && card.ratio === 0 ? (
                  // 零值条底轨扫光：入场可见，不是一条死轨。
                  <span
                    className={cn("chart-bar-sweep block h-full rounded-full", card.barClass)}
                    style={{ width: "100%" }}
                  />
                ) : (
                  <span
                    className={cn(
                      "chart-bar-grow block h-full rounded-full transition-[width] duration-500 ease-[var(--ease-out)]",
                      card.barClass,
                    )}
                    style={{ width: `${metricsUnavailable ? 0 : card.ratio * 100}%` }}
                  />
                )}
              </div>
            </section>
          ))}
        </div>

        {loadError && (
          <div
            role="alert"
            className="motion-banner-in flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-danger-border bg-danger-soft px-4 py-3 text-xs leading-[1.6] text-danger-text"
          >
            <div className="flex min-w-0 items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
              <span className="min-w-0 break-words">{loadError}</span>
            </div>
            <Button variant="secondary" size="sm" disabled={loading} onClick={handleManualRefresh}>
              <RefreshCw className="size-3.5" aria-hidden="true" />
              <span>重试</span>
            </Button>
          </div>
        )}

        {/* 主从区：左插件索引、右详情常驻（权限声明 + 工具表 + 页内测试） */}
        <div className="grid min-h-0 flex-1 grid-cols-1 items-stretch gap-3 xl:grid-cols-12 xl:gap-2.5 overview-fit:h-[calc(100dvh-284px)] overview-fit:min-h-[520px] overview-fit:flex-none">
          <section
            aria-label="插件索引列表"
            aria-busy={loading}
            className="ds-card motion-card-in flex min-h-0 flex-col overflow-hidden xl:col-span-5 2xl:col-span-4"
            style={staggerStyle(4)}
          >
            <div className="flex min-h-[60px] shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-ds-hairline px-5 py-2">
              <h2 className="shrink-0 text-[13.5px] font-semibold tracking-[0.015em] text-ds-ink">
                插件索引
              </h2>
              <SegmentedFilter
                ariaLabel="按验签状态筛选"
                options={PLUGIN_VERIFIED_FILTER_OPTIONS}
                value={verifiedFilter}
                dangerValue="unverified"
                onChange={setVerifiedFilter}
              />
              <span className="ml-auto text-[11.5px] text-ds-ink-faint tabular-nums">
                {metricsUnavailable
                  ? statsErrorLabel
                  : `${visiblePlugins.length}\u00a0个`}
              </span>
            </div>

            {loading && plugins.length === 0 ? (
              <PluginListSkeleton label="正在加载插件清单" />
            ) : loadError && plugins.length === 0 ? (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-5 py-10 text-center">
                <AlertTriangle className="size-5 text-danger" aria-hidden="true" />
                <p className="mt-2.5 text-[14px] font-semibold tracking-[-0.01em] text-ds-ink">
                  插件清单没加载出来
                </p>
                <p className="mt-1.5 max-w-[38ic] text-xs leading-[1.6] text-ds-ink-secondary text-pretty">
                  点上方横幅里的「重试」再试一次；一直失败就先看后端服务是不是正常。
                </p>
              </div>
            ) : visiblePlugins.length === 0 ? (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-5 py-10 text-center">
                <Blocks className="size-5 text-ds-ink-faint" aria-hidden="true" />
                <p className="mt-2.5 text-[14px] font-semibold tracking-[-0.01em] text-ds-ink">
                  {plugins.length === 0
                    ? "暂无已加载插件"
                    : "当前筛选下没有插件"}
                </p>
                <p className="mt-1.5 max-w-[38ic] text-xs leading-[1.6] text-ds-ink-secondary text-pretty">
                  {plugins.length === 0
                    ? "先检查白名单配置和插件清单的哈希锁定状态，没通过校验的插件不会被加载。"
                    : "切回「全部插件」能看完整清单。"}
                </p>
              </div>
            ) : (
              <div
                tabIndex={0}
                aria-label="插件列表，可滚动"
                className="overview-scroll max-h-[62dvh] min-h-0 flex-1 divide-y divide-ds-hairline overflow-y-auto overview-fit:max-h-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--brand-ring)]"
              >
                {visiblePlugins.map((plugin, index) => {
                  const isSelected = selected?.id === plugin.id;
                  const verifiedMeta = getPluginVerifiedMeta(plugin.verified);
                  const writeCount = plugin.tools.filter(
                    (tool) => tool.risk_level !== "read",
                  ).length;
                  return (
                    <button
                      key={plugin.id}
                      type="button"
                      data-testid={`plugin-card-${plugin.id}`}
                      aria-pressed={isSelected}
                      style={staggerStyle(index)}
                      onClick={() => setSelectedPluginId(plugin.id)}
                      className={cn(
                        "motion-row-in group relative block w-full px-5 py-3.5 text-left transition-[background-color,box-shadow] duration-300 ease-[var(--ease-out)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--brand-ring)]",
                        isSelected
                          ? "bg-brand-soft/45 shadow-[inset_0_0_0_1px_var(--brand-soft)]"
                          : "hover:bg-ds-surface-subtle/70",
                      )}
                    >
                      <span className="flex items-start justify-between gap-2">
                        <span className="min-w-0">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="text-[14.5px] font-semibold leading-snug tracking-[-0.015em] text-ds-ink">
                              {plugin.name}
                            </span>
                            <code
                              title="插件编号"
                              className="rounded border border-ds-hairline bg-ds-surface-subtle px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary"
                            >
                              {plugin.id}
                            </code>
                            <span className="font-mono text-[11px] text-ds-ink-faint tabular-nums">
                              v{plugin.version}
                            </span>
                          </span>
                          <span className="mt-1 line-clamp-2 block text-xs leading-[1.6] text-ds-ink-secondary text-pretty">
                            {plugin.description}
                          </span>
                        </span>
                        <ChevronRight
                          className={cn(
                            "mt-1 size-4 shrink-0 transition-[opacity,transform] duration-300 ease-[var(--ease-out)]",
                            isSelected
                              ? "translate-x-0 text-brand opacity-100"
                              : "-translate-x-1 text-ds-ink-faint opacity-0 group-hover:translate-x-0 group-hover:opacity-60",
                          )}
                          aria-hidden="true"
                        />
                      </span>
                      <span className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        <Badge variant={verifiedMeta.badgeVariant}>
                          {plugin.verified ? (
                            <ShieldCheck className="size-3" aria-hidden="true" />
                          ) : (
                            <ShieldAlert className="size-3" aria-hidden="true" />
                          )}
                          {verifiedMeta.label}
                        </Badge>
                        <Badge
                          variant={plugin.permissions.write_ops ? "caution" : "neutral"}
                        >
                          <span
                            className="size-1.5 rounded-full bg-current opacity-70"
                            aria-hidden="true"
                          />
                          {pluginWriteOpsLabel(plugin.permissions.write_ops)}
                        </Badge>
                        <span className="text-[11.5px] text-ds-ink-faint tabular-nums">
                          {plugin.tools.length}&nbsp;个工具
                          {writeCount > 0 ? ` · 写操作 ${writeCount}\u00a0个` : ""}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* 详情常驻右栏：元数据多列 + 工具表 + 页内测试，内部滚动填满 */}
          <section
            aria-label="插件详情"
            className="ds-card motion-card-in flex min-h-[520px] flex-col overflow-hidden xl:col-span-7 xl:min-h-0 2xl:col-span-8"
            style={staggerStyle(5)}
          >
            {selected === null && loading ? (
              <PluginDetailSkeleton label="正在加载插件详情" />
            ) : selected === null ? (
              <div className="grid flex-1 place-items-center px-5 py-16 text-center">
                <div>
                  <Blocks className="mx-auto size-5 text-ds-ink-faint" aria-hidden="true" />
                  <p className="mt-2.5 text-[14px] font-semibold tracking-[-0.01em] text-ds-ink">
                    {emptyKind === "error"
                      ? "插件清单没加载出来"
                      : emptyKind === "no-plugins"
                        ? "暂无已加载插件"
                        : "当前筛选下没有插件"}
                  </p>
                  <p className="mx-auto mt-1.5 max-w-[38ic] text-xs leading-[1.6] text-ds-ink-secondary text-pretty">
                    {emptyKind === "error"
                      ? "点上方横幅里的「重试」再试一次。"
                      : emptyKind === "no-plugins"
                        ? "先检查白名单配置和插件清单的哈希锁定状态，没通过校验的插件不会被加载。"
                        : "切回「全部插件」能看完整清单。"}
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col">
                <div key={selected.id} className="motion-detail-in flex min-h-[60px] shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-ds-hairline px-5 py-2">
                  <h2 className="min-w-0 text-[15px] font-semibold leading-snug tracking-[-0.015em] text-ds-ink">
                    {selected.name}
                  </h2>
                  <code
                    title="插件编号"
                    className="rounded border border-ds-hairline bg-ds-surface-subtle px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary"
                  >
                    {selected.id}
                  </code>
                  <span className="font-mono text-[11px] text-ds-ink-faint tabular-nums">
                    v{selected.version}
                  </span>
                  <span className="ml-auto">
                    <Badge variant={getPluginVerifiedMeta(selected.verified).badgeVariant}>
                      {selected.verified ? (
                        <ShieldCheck className="size-3" aria-hidden="true" />
                      ) : (
                        <ShieldAlert className="size-3" aria-hidden="true" />
                      )}
                      {getPluginVerifiedMeta(selected.verified).label}
                    </Badge>
                  </span>
                </div>

                <div
                  ref={detailScrollRef}
                  tabIndex={0}
                  aria-label="插件详情，可滚动"
                  className="overview-scroll min-h-0 flex-1 overflow-y-auto px-5 py-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--brand-ring)]"
                >
                  {/* 仅详情内容 keyed 做切换编排；下方测试面板在 keyed 子树外，
                      切换插件不卸载、不丢已填参数与执行结果。 */}
                  <div key={selected.id} className="motion-detail-in">
                  <p className="max-w-[72ic] text-[13px] leading-[1.7] text-ds-ink-secondary text-pretty">
                    {selected.description}
                  </p>

                  <dl className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-ds-hairline bg-ds-hairline lg:grid-cols-4">
                    {[
                      {
                        label: "验签状态",
                        value: pluginVerifiedLabel(selected.verified),
                        hint: selected.verified
                          ? "清单哈希与锁定值一致"
                          : "哈希对不上，别用它的工具",
                      },
                      {
                        label: "写权限",
                        value: pluginWriteOpsLabel(selected.permissions.write_ops),
                        hint: selected.permissions.write_ops
                          ? "写工具执行前要过审批"
                          : "只能查，不能改",
                      },
                      {
                        label: "注册工具",
                        value: `${selected.tools.length}\u00a0个`,
                        hint: `只读 ${selected.tools.filter((t) => t.risk_level === "read").length}\u00a0个 · 写操作 ${selected.tools.filter((t) => t.risk_level !== "read").length}\u00a0个`,
                      },
                      {
                        label: "网络出口",
                        value:
                          selected.permissions.network.length > 0
                            ? `${selected.permissions.network.length}\u00a0个域名`
                            : "无外联",
                        hint:
                          selected.permissions.network.length > 0
                            ? "只能连声明过的域名"
                            : "隔离运行，连不出去",
                      },
                    ].map((item) => (
                      <div key={item.label} className="min-w-0 bg-ds-surface px-4 py-3">
                        <dt className="text-[11.5px] font-medium text-ds-ink-faint">
                          {item.label}
                        </dt>
                        <dd className="mt-1 truncate text-[13.5px] font-semibold text-ds-ink" title={item.value}>
                          {item.value}
                        </dd>
                        <dd className="mt-0.5 text-[11.5px] leading-[1.5] text-ds-ink-secondary">
                          {item.hint}
                        </dd>
                      </div>
                    ))}
                  </dl>

                  <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
                    <div className="rounded-xl border border-ds-hairline bg-ds-surface-subtle/60 px-4 py-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-semibold text-ds-ink">
                          哈希摘要
                        </span>
                        <CopyButton
                          value={selected.sha256}
                          label={`复制插件 ${selected.id} 的哈希摘要`}
                        />
                      </div>
                      <code className="mt-1.5 block break-all font-mono text-[11px] leading-[1.55] text-ds-ink-secondary select-all">
                        {selected.sha256}
                      </code>
                    </div>
                    <div className="space-y-3 rounded-xl border border-ds-hairline bg-ds-surface-subtle/60 px-4 py-3">
                      <div>
                        <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-ds-ink">
                          <Globe className="size-3.5" aria-hidden="true" />
                          可连域名
                        </span>
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {selected.permissions.network.length > 0 ? (
                            selected.permissions.network.map((host) => (
                              <code
                                key={host}
                                className="rounded border border-ds-hairline bg-ds-surface px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary"
                              >
                                {host}
                              </code>
                            ))
                          ) : (
                            <span className="text-xs text-ds-ink-secondary">
                              没有声明，插件连不出去
                            </span>
                          )}
                        </div>
                      </div>
                      <div>
                        <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-ds-ink">
                          <KeyRound className="size-3.5" aria-hidden="true" />
                          密钥前缀
                        </span>
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {selected.permissions.secrets.length > 0 ? (
                            selected.permissions.secrets.map((prefix) => (
                              <code
                                key={prefix}
                                className="rounded border border-ds-hairline bg-ds-surface px-1.5 py-0.5 font-mono text-[11px] text-ds-ink"
                              >
                                {prefix}
                              </code>
                            ))
                          ) : (
                            <span className="text-xs text-ds-ink-secondary">
                              没有声明，拿不到任何密钥
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  <h3 className="mt-5 text-[13px] font-semibold tracking-[0.015em] text-ds-ink">
                    注册工具
                    <span className="ml-2 text-[11.5px] font-normal text-ds-ink-faint tabular-nums">
                      {selected.tools.length}&nbsp;个
                    </span>
                  </h3>
                  {selected.tools.length === 0 ? (
                    <p className="mt-2 rounded-xl border border-ds-hairline bg-ds-surface-subtle/60 px-4 py-4 text-center text-xs text-ds-ink-secondary">
                      这个插件没有注册任何可调用的工具。
                    </p>
                  ) : (
                    <div className="mt-2 overflow-hidden rounded-xl border border-ds-hairline">
                      <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-left text-xs">
                          <thead>
                            <tr className="border-b border-ds-hairline bg-ds-surface-subtle text-[11.5px] font-medium text-ds-ink-secondary">
                              <th scope="col" className="whitespace-nowrap px-4 py-2.5 font-medium">
                                工具
                              </th>
                              <th scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">
                                风险等级
                              </th>
                              <th scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">
                                入口
                              </th>
                              <th scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">
                                超时
                              </th>
                              <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium">
                                操作
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-ds-hairline">
                            {selected.tools.map((tool, index) => {
                              const toolKey = formatToolKey(selected.id, tool.name);
                              const isActiveTool = activeTool?.key === toolKey;
                              const colors = riskLevelColors(tool.risk_level);
                              return (
                                <tr
                                  key={tool.name}
                                  style={staggerStyle(index)}
                                  className={cn(
                                    "motion-row-in transition-colors duration-300 ease-[var(--ease-out)]",
                                    isActiveTool
                                      ? "bg-brand-soft/45"
                                      : "hover:bg-ds-surface-subtle/70",
                                  )}
                                >
                                  <td className="whitespace-nowrap px-4 py-3">
                                    <code className="font-mono text-[11.5px] font-medium text-ds-ink">
                                      {tool.name}
                                    </code>
                                  </td>
                                  <td className="whitespace-nowrap px-3 py-3">
                                    <Badge variant={colors.badgeVariant} title={tool.risk_level}>
                                      <span
                                        className={cn("size-1.5 rounded-full", colors.dotClass)}
                                        aria-hidden="true"
                                      />
                                      {riskLevelLabel(tool.risk_level)}
                                    </Badge>
                                  </td>
                                  <td className="whitespace-nowrap px-3 py-3">
                                    <code className="font-mono text-[11px] text-ds-ink-secondary">
                                      {tool.entrypoint}
                                    </code>
                                  </td>
                                  <td className="whitespace-nowrap px-3 py-3 tabular-nums text-ds-ink-secondary">
                                    {tool.timeout_sec}&nbsp;秒
                                  </td>
                                  <td className="whitespace-nowrap px-4 py-3 text-right">
                                    {isViewer ? (
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        disabled
                                        title="只读角色不能触发工具测试"
                                      >
                                        <Lock className="size-3" aria-hidden="true" />
                                        <span>只读</span>
                                      </Button>
                                    ) : isActiveTool ? (
                                      <Button
                                        variant="secondary"
                                        size="sm"
                                        disabled={inlineRunning}
                                        onClick={() => handleLoadToolForTest(toolKey)}
                                      >
                                        <Check className="size-3 text-brand" aria-hidden="true" />
                                        <span>当前已选</span>
                                      </Button>
                                    ) : (
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        disabled={inlineRunning}
                                        onClick={() => handleLoadToolForTest(toolKey)}
                                      >
                                        <span>载入测试</span>
                                      </Button>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  </div>

                  {plugins.length > 0 && (
                    <section
                      ref={runnerSectionRef}
                      aria-label="页内工具触发测试"
                      className="mt-5 overflow-hidden rounded-xl border border-ds-hairline bg-ds-surface"
                    >
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-ds-hairline bg-ds-surface-subtle px-4 py-3">
                        <Terminal className="size-4 text-brand" aria-hidden="true" />
                        <h3 className="text-[13.5px] font-semibold tracking-[-0.01em] text-ds-ink">
                          页内工具触发测试
                        </h3>
                        {activeTool && (
                          <code className="rounded border border-ds-hairline bg-ds-surface px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary">
                            {activeTool.key}
                          </code>
                        )}
                        <span className="ml-auto text-[11.5px] text-ds-ink-faint">
                          写工具会先送审批，不会直接执行
                        </span>
                      </div>
                      <div className="p-4">
                        <ToolTriggerPanel
                          session={session}
                          plugins={plugins}
                          onAuthExpired={onAuthExpired}
                          variant="inline"
                          selectedToolKey={selectedToolKey}
                          onSelectedToolKeyChange={setSelectedToolKey}
                          onRunningChange={setInlineRunning}
                          testIdPrefix=""
                        />
                      </div>
                    </section>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
