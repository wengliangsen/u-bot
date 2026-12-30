import { useCallback, useEffect, useRef, useState } from "react";
import NumberFlow from "@number-flow/react";
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  FileText,
  RefreshCw,
  Tag,
} from "lucide-react";
import {
  type AuthSession,
  type SkillDetail,
  type SkillIndexItem,
  type SkillReferenceContent,
  fetchSkillDetail,
  fetchSkillReference,
  fetchSkills,
  formatApiError,
} from "@/api/client";
import { useConsole } from "@/components/ConsoleContext";
import { CopyButton } from "@/components/CopyButton";
import { RefreshButton, staggerStyle } from "@/components/RefreshButton";
import { SegmentedFilter } from "@/components/SegmentedFilter";
import { TraceLink } from "@/components/TraceLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SkillDetailSkeleton, SkillListSkeleton } from "@/components/ui/skeleton";
import { skillRoleLabel } from "@/lib/enumLabels";
import {
  SKILL_ROLE_FILTER_OPTIONS,
  type SkillRoleFilterValue,
  createKeyedRequestManager,
  formatSkillSourceLabel,
  getSkillSourceMeta,
  skillRoleFilterToApi,
} from "@/lib/skills";
import { cn } from "@/lib/utils";

interface SkillsPageProps {
  session: AuthSession;
  onAuthExpired: () => void;
}

interface ExpandedSkillState {
  loading: boolean;
  detail: SkillDetail | null;
  error: string | null;
  activeRefPath: string | null;
  refLoading: boolean;
  refContent: SkillReferenceContent | null;
  refError: string | null;
}

interface SkillErrorBannerProps {
  message: string;
  onRetry: () => void;
  className?: string;
}

function SkillErrorBanner({ message, onRetry, className }: SkillErrorBannerProps) {
  return (
    <div
      role="alert"
      className={cn(
        "motion-banner-in flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-danger-border bg-danger-soft px-4 py-3 text-xs leading-[1.6] text-danger-text",
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-2">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
        <span className="min-w-0 break-words">{message}</span>
      </div>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        <RefreshCw className="size-3.5" aria-hidden="true" />
        <span>重试</span>
      </Button>
    </div>
  );
}

export function SkillsPage({ session, onAuthExpired }: SkillsPageProps) {
  const { refreshSidebarCounts, killSwitch, toolDrawerOpen } = useConsole();

  const [roleFilter, setRoleFilter] = useState<SkillRoleFilterValue>("ALL");
  const [skills, setSkills] = useState<SkillIndexItem[]>([]);
  const [loadedFilter, setLoadedFilter] = useState<SkillRoleFilterValue | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Map<string, ExpandedSkillState>>(() => new Map());
  const [cursorIndex, setCursorIndex] = useState(-1);

  const activeTokenRef = useRef<string | null>(session.accessToken);
  const onAuthExpiredRef = useRef(onAuthExpired);
  const listRequestsRef = useRef(createKeyedRequestManager());
  const detailRequestsRef = useRef(createKeyedRequestManager());
  const refRequestsRef = useRef(createKeyedRequestManager());

  useEffect(() => {
    onAuthExpiredRef.current = onAuthExpired;
  }, [onAuthExpired]);

  const abortAllDetailRequests = useCallback(() => {
    detailRequestsRef.current.cancelAll();
    refRequestsRef.current.cancelAll();
  }, []);

  const loadSkills = useCallback(async () => {
    if (activeTokenRef.current !== session.accessToken) {
      return;
    }

    const req = listRequestsRef.current.begin("list");
    abortAllDetailRequests();
    setExpanded(new Map());
    setSkills([]);
    setLoading(true);
    setError(null);
    try {
      const items = await fetchSkills(
        session.accessToken,
        skillRoleFilterToApi(roleFilter),
        req.signal,
      );
      if (activeTokenRef.current === session.accessToken && req.isCurrent()) {
        setSkills(items);
        setLoadedFilter(roleFilter);
      }
    } catch (err) {
      if (activeTokenRef.current !== session.accessToken || !req.isCurrent()) {
        return;
      }
      const msg = formatApiError(err, onAuthExpiredRef.current, "加载技能索引失败");
      if (msg) {
        setError(msg);
      }
    } finally {
      listRequestsRef.current.finish("list", req.controller);
      if (activeTokenRef.current === session.accessToken && req.isCurrent()) {
        setLoading(false);
      }
    }
  }, [session.accessToken, roleFilter, abortAllDetailRequests]);

  useEffect(() => {
    activeTokenRef.current = session.accessToken;
    setLoadedFilter(null);
    setCursorIndex(-1);
    return () => {
      activeTokenRef.current = null;
      listRequestsRef.current.cancelAll();
      abortAllDetailRequests();
    };
  }, [session.accessToken, abortAllDetailRequests]);

  useEffect(() => {
    void loadSkills();
    return () => {
      listRequestsRef.current.cancelAll();
      abortAllDetailRequests();
    };
  }, [loadSkills, abortAllDetailRequests]);

  useEffect(() => {
    setCursorIndex(-1);
  }, [roleFilter]);

  const requestSkillDetail = useCallback(
    async (skillId: string) => {
      if (activeTokenRef.current !== session.accessToken) {
        return;
      }
      const req = detailRequestsRef.current.begin(skillId);
      refRequestsRef.current.cancel(skillId);

      setExpanded((prev) => {
        const next = new Map(prev);
        next.set(skillId, {
          loading: true,
          detail: null,
          error: null,
          activeRefPath: null,
          refLoading: false,
          refContent: null,
          refError: null,
        });
        return next;
      });

      try {
        const detail = await fetchSkillDetail(session.accessToken, skillId, req.signal);
        if (activeTokenRef.current !== session.accessToken || !req.isCurrent()) {
          return;
        }
        setExpanded((prev) => {
          const current = prev.get(skillId);
          if (!current) return prev;
          const next = new Map(prev);
          next.set(skillId, { ...current, loading: false, detail, error: null });
          return next;
        });
      } catch (err) {
        if (activeTokenRef.current !== session.accessToken || !req.isCurrent()) {
          return;
        }
        const msg = formatApiError(
          err,
          onAuthExpiredRef.current,
          `加载技能 ${skillId} 正文失败`,
        );
        if (!msg) return;
        setExpanded((prev) => {
          const current = prev.get(skillId);
          if (!current) return prev;
          const next = new Map(prev);
          next.set(skillId, { ...current, loading: false, error: msg });
          return next;
        });
      } finally {
        detailRequestsRef.current.finish(skillId, req.controller);
      }
    },
    [session.accessToken],
  );

  const handleToggleSkill = useCallback(
    (skillId: string) => {
      if (expanded.has(skillId)) {
        detailRequestsRef.current.cancel(skillId);
        refRequestsRef.current.cancel(skillId);
        setExpanded((prev) => {
          const next = new Map(prev);
          next.delete(skillId);
          return next;
        });
        return;
      }
      void requestSkillDetail(skillId);
    },
    [expanded, requestSkillDetail],
  );

  async function requestSkillReference(skillId: string, refPath: string) {
    if (activeTokenRef.current !== session.accessToken) {
      return;
    }
    const req = refRequestsRef.current.begin(skillId);

    setExpanded((prev) => {
      const cur = prev.get(skillId);
      if (!cur) return prev;
      const next = new Map(prev);
      next.set(skillId, {
        ...cur,
        activeRefPath: refPath,
        refLoading: true,
        refContent: null,
        refError: null,
      });
      return next;
    });

    try {
      const refDoc = await fetchSkillReference(
        session.accessToken,
        skillId,
        refPath,
        req.signal,
      );
      if (activeTokenRef.current !== session.accessToken || !req.isCurrent()) {
        return;
      }
      setExpanded((prev) => {
        const cur = prev.get(skillId);
        if (!cur || cur.activeRefPath !== refPath) return prev;
        const next = new Map(prev);
        next.set(skillId, { ...cur, refLoading: false, refContent: refDoc, refError: null });
        return next;
      });
    } catch (err) {
      if (activeTokenRef.current !== session.accessToken || !req.isCurrent()) {
        return;
      }
      const msg = formatApiError(
        err,
        onAuthExpiredRef.current,
        `加载参考文档 ${refPath} 失败`,
      );
      if (!msg) return;
      setExpanded((prev) => {
        const cur = prev.get(skillId);
        if (!cur || cur.activeRefPath !== refPath) return prev;
        const next = new Map(prev);
        next.set(skillId, { ...cur, refLoading: false, refError: msg });
        return next;
      });
    } finally {
      refRequestsRef.current.finish(skillId, req.controller);
    }
  }

  function handleToggleReference(skillId: string, refPath: string) {
    const currentSkill = expanded.get(skillId);
    if (!currentSkill) return;

    if (currentSkill.activeRefPath === refPath) {
      refRequestsRef.current.cancel(skillId);
      setExpanded((prev) => {
        const cur = prev.get(skillId);
        if (!cur) return prev;
        const next = new Map(prev);
        next.set(skillId, {
          ...cur,
          activeRefPath: null,
          refLoading: false,
          refContent: null,
          refError: null,
        });
        return next;
      });
      return;
    }

    void requestSkillReference(skillId, refPath);
  }

  function handleManualRefresh() {
    void loadSkills();
    refreshSidebarCounts();
  }

  const visibleSkills = loadedFilter === roleFilter ? skills : [];
  const showLoading = loading || (loadedFilter !== roleFilter && error === null);
  const countUnavailable = visibleSkills.length === 0 && (showLoading || error !== null);
  const statsErrorLabel = error !== null ? "数据加载失败" : "数据加载中";

  // 键盘流：J/K 移动光标、Enter 展开/收起；守卫与审批/审计页一致，
  // 弹窗、抽屉、菜单、输入态一律不穿透。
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
      if (visibleSkills.length === 0) return;
      const move = (next: number) => {
        e.preventDefault();
        setCursorIndex(next);
        requestAnimationFrame(() => {
          document
            .querySelector(`[data-testid="skill-card-${visibleSkills[next].skill_id}"]`)
            ?.scrollIntoView({ block: "nearest" });
        });
      };
      if (e.key === "j" || e.key === "J") {
        move(Math.min(cursorIndex + 1, visibleSkills.length - 1));
      } else if (e.key === "k" || e.key === "K") {
        move(Math.max(cursorIndex - 1, 0));
      } else if (e.key === "Enter" && cursorIndex >= 0 && visibleSkills[cursorIndex]) {
        if (t && t.closest("button, a")) return;
        e.preventDefault();
        handleToggleSkill(visibleSkills[cursorIndex].skill_id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    toolDrawerOpen,
    killSwitch.modalTargetActive,
    visibleSkills,
    cursorIndex,
    handleToggleSkill,
  ]);

  const total = visibleSkills.length;
  const sourceCount = (source: SkillIndexItem["source"]) =>
    visibleSkills.filter((skill) => skill.source === source).length;
  const activeRoleLabel =
    SKILL_ROLE_FILTER_OPTIONS.find((item) => item.value === roleFilter)?.label ?? "全部角色";
  const statCards = [
    {
      key: "total",
      label: "已索引技能",
      value: total,
      sub:
        roleFilter === "ALL"
          ? "全部角色的技能都在这张索引里"
          : `当前只看${activeRoleLabel}，切回全部角色看完整索引`,
      barClass: "bg-brand-cta",
      ratio: total > 0 ? 1 : 0,
      ratioText: activeRoleLabel,
    },
    {
      key: "project",
      label: "项目受控目录",
      value: sourceCount("project"),
      sub: "随项目仓库一起受控扫描，来源最可信",
      barClass: "bg-safe",
      ratio: total ? sourceCount("project") / total : 0,
      ratioText: `占当前 ${total ? Math.round((sourceCount("project") / total) * 100) : 0}\u00a0%`,
    },
    {
      key: "plugin",
      label: "已审核插件",
      value: sourceCount("plugin"),
      sub: "来自已通过哈希校验的插件",
      barClass: "bg-brand",
      ratio: total ? sourceCount("plugin") / total : 0,
      ratioText: `占当前 ${total ? Math.round((sourceCount("plugin") / total) * 100) : 0}\u00a0%`,
    },
    {
      key: "user_home",
      label: "本机开发目录",
      value: sourceCount("user_home"),
      sub: "仅本机开发时显式开启才会出现",
      barClass: "bg-caution",
      ratio: total ? sourceCount("user_home") / total : 0,
      ratioText: `占当前 ${total ? Math.round((sourceCount("user_home") / total) * 100) : 0}\u00a0%`,
    },
  ];

  return (
    <div className="flex min-h-full flex-1 flex-col bg-ds-surface-subtle">
      {/* 页眉：与运行总览、审批中心、全链路审计同一条白底栏 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-ds-hairline bg-ds-surface px-4 py-2.5 sm:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-[18px] font-semibold leading-tight tracking-[-0.02em] text-ds-ink">
            技能库
          </h1>
          <p className="text-xs leading-[1.6] text-ds-ink-secondary">
            列表只读技能的轻量索引，正文点开才加载；每次展开都会留一条审计记录，事后能查谁在什么时候读了什么。
          </p>
        </div>
        <RefreshButton
          loading={showLoading}
          error={error !== null}
          label="刷新列表"
          onRefresh={handleManualRefresh}
        />
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4 xl:gap-2.5 xl:p-3">
        {/* 四卡平铺：索引总数 + 三种来源，简单易懂、互不重叠 */}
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
                {card.key === "total" && (
                  <span className="hidden items-center gap-1.5 text-[11px] text-ds-ink-faint 2xl:inline-flex">
                    <kbd className="rounded border border-ds-hairline-strong bg-ds-surface-subtle px-1 font-mono text-[10px] leading-4">J</kbd>
                    <kbd className="rounded border border-ds-hairline-strong bg-ds-surface-subtle px-1 font-mono text-[10px] leading-4">K</kbd>
                    移动
                    <kbd className="rounded border border-ds-hairline-strong bg-ds-surface-subtle px-1 font-mono text-[10px] leading-4">Enter</kbd>
                    展开
                  </span>
                )}
              </div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-[30px] font-semibold leading-none tracking-[-0.03em] text-ds-ink tabular-nums">
                  {countUnavailable ? (
                    "—"
                  ) : (
                    <NumberFlow value={card.value} format={{ useGrouping: false }} />
                  )}
                </span>
                <span className="text-xs text-ds-ink-secondary">个</span>
                <span className="ml-auto text-[11.5px] text-ds-ink-faint tabular-nums">
                  {countUnavailable ? "—" : card.ratioText}
                </span>
              </div>
              <p className="mt-1.5 flex-1 text-xs leading-[1.55] text-ds-ink-secondary">
                {card.sub}
              </p>
              <div
                className="mt-3 h-1.5 overflow-hidden rounded-full bg-ds-surface-muted"
                role="img"
                aria-label={
                  countUnavailable
                    ? `${card.label}：${statsErrorLabel}`
                    : `${card.label} ${card.value}\u00a0个，${card.ratioText}`
                }
              >
                <span
                  className={cn(
                    "chart-bar-grow block h-full rounded-full transition-[width] duration-500 ease-[var(--ease-out)]",
                    card.barClass,
                  )}
                  style={{ width: `${countUnavailable ? 0 : card.ratio * 100}%` }}
                />
              </div>
            </section>
          ))}
        </div>

        {error && (
          <SkillErrorBanner message={error} onRetry={() => void loadSkills()} />
        )}

        {/* 主卡：角色筛选 + 技能列表内滚 */}
        <section
          aria-label="技能索引列表"
          aria-busy={showLoading}
          className="ds-card motion-card-in flex h-[72dvh] min-h-[520px] shrink-0 flex-col overflow-hidden overview-fit:h-[calc(100dvh-284px)] overview-fit:min-h-[520px]"
        >
          <div className="flex min-h-[60px] shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-ds-hairline px-5 py-2">
            <h2 className="shrink-0 text-[13.5px] font-semibold tracking-[0.015em] text-ds-ink">
              技能索引
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11.5px] font-medium text-ds-ink-secondary">角色</span>
              <SegmentedFilter
                ariaLabel="按技能角色筛选"
                options={SKILL_ROLE_FILTER_OPTIONS}
                value={roleFilter}
                onChange={(nextValue) => {
                  setRoleFilter(nextValue);
                  setError(null);
                  setLoading(true);
                }}
              />
            </div>
            <span className="ml-auto text-[11.5px] text-ds-ink-faint tabular-nums">
              {countUnavailable ? statsErrorLabel : `当前筛选 ${total}\u00a0个技能`}
            </span>
          </div>

          {showLoading ? (
            <SkillListSkeleton label="正在加载技能索引" />
          ) : error ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-5 py-10 text-center">
              <AlertTriangle className="size-5 text-danger" aria-hidden="true" />
              <p className="mt-2.5 text-[14px] font-semibold tracking-[-0.01em] text-ds-ink">
                技能索引没加载出来
              </p>
              <p className="mt-1.5 max-w-[38ic] text-xs leading-[1.6] text-ds-ink-secondary text-pretty">
                点上方横幅里的「重试」再试一次；一直失败就先看后端服务是不是正常。
              </p>
            </div>
          ) : visibleSkills.length === 0 ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-5 py-10 text-center">
              <BookOpen className="size-5 text-ds-ink-faint" aria-hidden="true" />
              <p className="mt-2.5 text-[14px] font-semibold tracking-[-0.01em] text-ds-ink">
                当前筛选下没有已索引的技能
              </p>
              <p className="mt-1.5 max-w-[38ic] text-xs leading-[1.6] text-ds-ink-secondary text-pretty">
                只扫描受控目录与已审核插件目录；切回「全部角色」能看完整索引。
              </p>
            </div>
          ) : (
            <div
              tabIndex={0}
              aria-label="技能列表，可滚动"
              className="overview-scroll min-h-0 flex-1 divide-y divide-ds-hairline overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--brand-ring)]"
            >
              {visibleSkills.map((skill, index) => {
                const state = expanded.get(skill.skill_id);
                const isOpen = state !== undefined;
                const isCursor = cursorIndex === index;
                const sourceMeta = getSkillSourceMeta(skill.source);
                const detailPanelId = `skill-detail-panel-${skill.skill_id}`;

                return (
                  <section
                    key={skill.skill_id}
                    data-testid={`skill-card-${skill.skill_id}`}
                    style={staggerStyle(index)}
                    className={cn(
                      "motion-row-in px-5 py-4 transition-colors duration-300 ease-[var(--ease-out)]",
                      isCursor && "bg-brand-soft/50 shadow-[inset_0_0_0_1px_var(--brand-ring)]",
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-[15px] font-semibold leading-snug tracking-[-0.015em] text-ds-ink text-balance">
                            {skill.name}
                          </h3>
                          <code
                            title="技能编号"
                            className="rounded border border-ds-hairline bg-ds-surface-subtle px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary"
                          >
                            {skill.skill_id}
                          </code>
                        </div>
                        <p className="mt-1 max-w-[44ic] text-xs leading-[1.6] text-ds-ink-secondary text-pretty">
                          {skill.description}
                        </p>
                      </div>

                      <Button
                        type="button"
                        variant={isOpen ? "secondary" : "primary"}
                        size="sm"
                        aria-expanded={isOpen}
                        aria-controls={isOpen ? detailPanelId : undefined}
                        onClick={() => handleToggleSkill(skill.skill_id)}
                        className="transition-transform duration-150 ease-[var(--ease-out)] active:scale-95"
                      >
                        <ChevronDown
                          className={cn(
                            "size-3.5 transition-transform duration-300 ease-[var(--ease-out)]",
                            isOpen && "rotate-180",
                          )}
                          aria-hidden="true"
                        />
                        <span>{isOpen ? "收起正文" : "展开正文"}</span>
                      </Button>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="text-[11.5px] font-medium text-ds-ink-secondary">角色</span>
                        <Badge variant="neutral" title={skill.role}>
                          <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
                          {skillRoleLabel(skill.role)}
                        </Badge>
                      </span>

                      <span className="inline-flex items-center gap-1.5">
                        <span className="text-[11.5px] font-medium text-ds-ink-secondary">来源</span>
                        <Badge variant={sourceMeta.badgeVariant} title={skill.source}>
                          {formatSkillSourceLabel(skill.source, skill.plugin_id)}
                        </Badge>
                      </span>

                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-ds-ink-secondary">
                          <Tag className="size-3" aria-hidden="true" />
                          标签
                        </span>
                        {skill.tags.length > 0 ? (
                          skill.tags.map((tag, tagIndex) => (
                            <span
                              key={`${tag}-${tagIndex}`}
                              className="rounded border border-ds-hairline bg-ds-surface px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary"
                            >
                              {tag}
                            </span>
                          ))
                        ) : (
                          <span className="text-[11.5px] text-ds-ink-faint">无</span>
                        )}
                      </span>
                    </div>

                    {state && (
                      <div
                        id={detailPanelId}
                        data-testid={`skill-detail-${skill.skill_id}`}
                        className="motion-detail-in mt-4 space-y-5 border-t border-ds-hairline pt-4"
                      >
                        {state.loading && (
                          <SkillDetailSkeleton label="正在读取技能正文" />
                        )}

                        {state.error && (
                          <SkillErrorBanner
                            message={state.error}
                            onRetry={() => void requestSkillDetail(skill.skill_id)}
                          />
                        )}

                        {state.detail && (
                          <>
                            <div className="overflow-hidden rounded-xl border border-ds-hairline">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-ds-hairline bg-ds-surface-subtle px-4 py-2 text-xs text-ds-ink-secondary">
                                <span className="font-semibold text-ds-ink">技能正文</span>
                                <span className="tabular-nums">
                                  共 {state.detail.body.length}&nbsp;字
                                </span>
                                <span aria-hidden="true">·</span>
                                <span>已按需加载并审计</span>
                                <TraceLink traceId={state.detail.trace_id} />
                                <span className="ml-auto">
                                  <CopyButton value={state.detail.body} label="复制技能正文" />
                                </span>
                              </div>
                              <pre className="overview-scroll max-h-[420px] overflow-auto whitespace-pre-wrap break-words bg-ds-surface-subtle/50 p-4 font-mono text-[11.5px] leading-[1.65] text-ds-ink">
                                {state.detail.body}
                              </pre>
                            </div>

                            {state.detail.references.length > 0 && (
                              <div className="space-y-2.5">
                                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-ds-ink">
                                  <FileText
                                    className="size-3.5 text-ds-ink-faint"
                                    aria-hidden="true"
                                  />
                                  <span>附属参考文档（点开才读，同样留审计记录）</span>
                                </div>

                                <div className="flex flex-wrap gap-2">
                                  {state.detail.references.map((refPath) => {
                                    const refActive = state.activeRefPath === refPath;
                                    return (
                                      <Button
                                        key={refPath}
                                        type="button"
                                        variant={refActive ? "primary" : "secondary"}
                                        size="sm"
                                        aria-pressed={refActive}
                                        className="h-auto min-h-8 max-w-full whitespace-normal break-all py-1.5 text-left font-mono text-[11px] leading-[1.45] transition-transform duration-150 ease-[var(--ease-out)] active:scale-95"
                                        onClick={() =>
                                          handleToggleReference(skill.skill_id, refPath)
                                        }
                                      >
                                        {refPath}
                                      </Button>
                                    );
                                  })}
                                </div>

                                {state.refLoading && (
                                  <SkillDetailSkeleton label="正在读取参考文档" />
                                )}

                                {state.refError && state.activeRefPath && (
                                  <SkillErrorBanner
                                    message={state.refError}
                                    onRetry={() =>
                                      void requestSkillReference(
                                        skill.skill_id,
                                        state.activeRefPath!,
                                      )
                                    }
                                  />
                                )}

                                {state.refContent && (
                                  <div className="motion-detail-in overflow-hidden rounded-xl border border-ds-hairline">
                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-ds-hairline bg-ds-surface-subtle px-4 py-2 text-xs text-ds-ink-secondary">
                                      <code className="min-w-0 break-all font-mono text-[11.5px] font-medium text-ds-ink">
                                        {state.refContent.path}
                                      </code>
                                      <span aria-hidden="true">·</span>
                                      <span>已按需加载并审计</span>
                                      <TraceLink traceId={state.refContent.trace_id} />
                                      <span className="ml-auto">
                                        <CopyButton
                                          value={state.refContent.content}
                                          label="复制参考文档"
                                        />
                                      </span>
                                    </div>
                                    <pre className="overview-scroll max-h-[380px] overflow-auto whitespace-pre-wrap break-words bg-ds-surface-subtle/50 p-4 font-mono text-[11.5px] leading-[1.65] text-ds-ink">
                                      {state.refContent.content}
                                    </pre>
                                  </div>
                                )}
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
