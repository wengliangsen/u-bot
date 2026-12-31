import { useCallback, useEffect, useRef, useState } from "react";
import NumberFlow from "@number-flow/react";
import {
  AlertTriangle,
  BookOpen,
  ChevronRight,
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

const SKILL_ROLE_HINTS: Record<SkillIndexItem["role"], string> = {
  executor: "负责执行工具调用",
  approver: "只给风险预审建议",
  verifier: "负责核对执行结果",
};

const SKILL_SOURCE_HINTS: Record<SkillIndexItem["source"], string> = {
  project: "随仓库受控扫描",
  plugin: "插件已通过哈希校验",
  user_home: "仅本机开发显式开启",
};

export function SkillsPage({ session, onAuthExpired }: SkillsPageProps) {
  const { refreshSidebarCounts, killSwitch, toolDrawerOpen } = useConsole();

  const [roleFilter, setRoleFilter] = useState<SkillRoleFilterValue>("ALL");
  const [skills, setSkills] = useState<SkillIndexItem[]>([]);
  const [loadedFilter, setLoadedFilter] = useState<SkillRoleFilterValue | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Map<string, ExpandedSkillState>>(() => new Map());
  const [selectedId, setSelectedId] = useState<string | null>(null);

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
    setSelectedId(null);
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
    setSelectedId(null);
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

  // 单一选中状态：selectedId 为唯一来源，索引从 selected 派生，避免双状态失步。
  const selected =
    visibleSkills.find((skill) => skill.skill_id === selectedId) ?? visibleSkills[0] ?? null;
  const selectedIndex = selected
    ? visibleSkills.findIndex((skill) => skill.skill_id === selected.skill_id)
    : -1;
  const sameRoleSkills = selected
    ? visibleSkills
        .filter((s) => s.role === selected.role && s.skill_id !== selected.skill_id)
        .slice(0, 6)
    : [];

  const selectSkill = useCallback((skillId: string, scrollIntoView = false) => {
    setSelectedId(skillId);
    if (scrollIntoView) {
      requestAnimationFrame(() => {
        document
          .querySelector(`[data-testid="skill-card-${skillId}"]`)
          ?.scrollIntoView({ block: "nearest" });
      });
    }
  }, []);

  // 键盘流：J/K 移动选中、Enter 展开/收起；守卫与审批/审计页一致，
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
        selectSkill(visibleSkills[next].skill_id, true);
      };
      if (e.key === "j" || e.key === "J") {
        move(Math.min(selectedIndex + 1, visibleSkills.length - 1));
      } else if (e.key === "k" || e.key === "K") {
        move(Math.max(selectedIndex - 1, 0));
      } else if (e.key === "Enter" && selected) {
        if (t && t.closest("button, a")) return;
        e.preventDefault();
        handleToggleSkill(selected.skill_id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    toolDrawerOpen,
    killSwitch.modalTargetActive,
    visibleSkills,
    selected,
    selectedIndex,
    selectSkill,
    handleToggleSkill,
  ]);

  const selectedState = selected ? expanded.get(selected.skill_id) : undefined;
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
      barClass: "bg-brand",
      ratio: total ? sourceCount("project") / total : 0,
      ratioText: `占当前 ${total ? Math.round((sourceCount("project") / total) * 100) : 0}\u00a0%`,
    },
    {
      key: "plugin",
      label: "已审核插件",
      value: sourceCount("plugin"),
      sub: "来自已通过哈希校验的插件",
      barClass: "bg-brand/55",
      ratio: total ? sourceCount("plugin") / total : 0,
      ratioText: `占当前 ${total ? Math.round((sourceCount("plugin") / total) * 100) : 0}\u00a0%`,
    },
    {
      key: "user_home",
      label: "本机开发目录",
      value: sourceCount("user_home"),
      sub: "仅本机开发时显式开启才会出现",
      barClass: "bg-caution bar-caution-striped",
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
                    读正文
                  </span>
                )}
              </div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-[30px] font-display font-semibold leading-none tracking-[-0.03em] text-ds-ink tabular-nums">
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

        {/* 主从区：左索引列表、右详情常驻（参考 affectUI Agent Inbox / Memory Panel 的列表+详情、Resizable 分栏） */}
        <div className="grid min-h-0 flex-1 grid-cols-1 items-stretch gap-3 xl:grid-cols-12 xl:gap-2.5 overview-fit:h-[calc(100dvh-284px)] overview-fit:min-h-[520px] overview-fit:flex-none">
          <section
            aria-label="技能索引列表"
            aria-busy={showLoading}
            className="ds-card motion-card-in flex min-h-0 flex-col overflow-hidden xl:col-span-5 2xl:col-span-4"
            style={staggerStyle(4)}
          >
            <div className="flex min-h-[60px] shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-ds-hairline px-5 py-2">
              <h2 className="shrink-0 text-[13.5px] font-semibold tracking-[0.015em] text-ds-ink">
                技能索引
              </h2>
              <SegmentedFilter
                ariaLabel="按技能角色筛选"
                options={SKILL_ROLE_FILTER_OPTIONS}
                value={roleFilter}
                onChange={(nextValue) => {
                  // 只在值真的变化时切换；重复点击已激活项不触发加载，
                  // 加载/错误态由 loadSkills 统一管理，不在这里手写。
                  if (nextValue !== roleFilter) setRoleFilter(nextValue);
                }}
              />
              <span className="ml-auto text-[11.5px] text-ds-ink-faint tabular-nums">
                {countUnavailable ? statsErrorLabel : `${total}\u00a0个`}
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
                className="overview-scroll max-h-[62dvh] min-h-0 flex-1 divide-y divide-ds-hairline overflow-y-auto overview-fit:max-h-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--brand-ring)]"
              >
                {visibleSkills.map((skill, index) => {
                  const isSelected = selected?.skill_id === skill.skill_id;
                  const sourceMeta = getSkillSourceMeta(skill.source);
                  return (
                    <button
                      key={skill.skill_id}
                      type="button"
                      data-testid={`skill-card-${skill.skill_id}`}
                      aria-pressed={isSelected}
                      style={staggerStyle(index)}
                      onClick={() => setSelectedId(skill.skill_id)}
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
                              {skill.name}
                            </span>
                            <code
                              title="技能编号"
                              className="rounded border border-ds-hairline bg-ds-surface-subtle px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary"
                            >
                              {skill.skill_id}
                            </code>
                          </span>
                          <span className="mt-1 line-clamp-2 block text-xs leading-[1.6] text-ds-ink-secondary text-pretty">
                            {skill.description}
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
                        <Badge variant="neutral" title={skill.role}>
                          <span className="size-1.5 rounded-full bg-current opacity-70" aria-hidden="true" />
                          {skillRoleLabel(skill.role)}
                        </Badge>
                        <Badge variant={sourceMeta.badgeVariant} title={skill.source}>
                          {formatSkillSourceLabel(skill.source, skill.plugin_id)}
                        </Badge>
                        {skill.tags.map((tag, tagIndex) => (
                          <span
                            key={`${tag}-${tagIndex}`}
                            className="inline-flex items-center gap-1 rounded border border-ds-hairline bg-ds-surface px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary"
                          >
                            <Tag className="size-3" aria-hidden="true" />
                            {tag}
                          </span>
                        ))}
                        {expanded.get(skill.skill_id)?.detail && (
                          <span className="text-[11px] font-medium text-brand-soft-text">
                            正文已加载
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* 详情常驻右栏：元数据多列排布填满，正文点开才加载并审计 */}
          <section
            aria-label="技能详情"
            className="ds-card motion-card-in flex min-h-[520px] flex-col overflow-hidden xl:col-span-7 xl:min-h-0 2xl:col-span-8"
            style={staggerStyle(5)}
          >
            {selected === null && showLoading ? (
              <div className="p-5">
                <SkillDetailSkeleton label="正在加载技能详情" />
              </div>
            ) : selected === null ? (
              <div className="grid flex-1 place-items-center px-5 py-16 text-center">
                <div>
                  <BookOpen className="mx-auto size-5 text-ds-ink-faint" aria-hidden="true" />
                  <p className="mt-2.5 text-[14px] font-semibold text-ds-ink">
                    左边选一个技能，这里看详情
                  </p>
                  <p className="mt-1.5 text-xs text-ds-ink-secondary">
                    元数据直接看，正文点开才加载并留审计记录。
                  </p>
                </div>
              </div>
            ) : (
              <div key={selected.skill_id} className="motion-detail-in flex min-h-0 flex-1 flex-col">
                <div className="flex min-h-[60px] shrink-0 flex-wrap items-center justify-between gap-3 border-b border-ds-hairline px-5 py-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <h2 className="text-[16px] font-semibold leading-snug tracking-[-0.015em] text-ds-ink">
                      {selected.name}
                    </h2>
                    <code
                      title="技能编号"
                      className="rounded border border-ds-hairline bg-ds-surface-subtle px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary"
                    >
                      {selected.skill_id}
                    </code>
                    <Badge variant="neutral" title={selected.role}>
                      <span className="size-1.5 rounded-full bg-current opacity-70" aria-hidden="true" />
                      {skillRoleLabel(selected.role)}
                    </Badge>
                    <Badge
                      variant={getSkillSourceMeta(selected.source).badgeVariant}
                      title={selected.source}
                    >
                      {formatSkillSourceLabel(selected.source, selected.plugin_id)}
                    </Badge>
                  </div>
                  <Button
                    type="button"
                    variant={selectedState ? "secondary" : "primary"}
                    size="sm"
                    aria-expanded={selectedState !== undefined}
                    aria-controls={
                      selectedState ? `skill-detail-panel-${selected.skill_id}` : undefined
                    }
                    onClick={() => handleToggleSkill(selected.skill_id)}
                    className="transition-transform duration-150 ease-[var(--ease-out)] active:scale-95"
                  >
                    <BookOpen className="size-3.5" aria-hidden="true" />
                    <span>{selectedState ? "收起正文" : "读取正文"}</span>
                  </Button>
                </div>

                <div className="overview-scroll min-h-0 flex-1 overflow-y-auto px-5 py-4">
                  <p className="max-w-[72ic] text-[13px] leading-[1.7] text-ds-ink text-pretty">
                    {selected.description}
                  </p>

                  <dl className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-ds-hairline bg-ds-hairline lg:grid-cols-4">
                    {[
                      {
                        label: "角色",
                        value: skillRoleLabel(selected.role),
                        hint: SKILL_ROLE_HINTS[selected.role],
                      },
                      {
                        label: "来源",
                        value: formatSkillSourceLabel(selected.source, selected.plugin_id),
                        hint: SKILL_SOURCE_HINTS[selected.source],
                      },
                      {
                        label: "标签",
                        value: selected.tags.length > 0 ? selected.tags.join("、") : "无",
                        hint: `共 ${selected.tags.length}\u00a0个标签`,
                      },
                      {
                        label: "正文加载",
                        value: selectedState?.detail
                          ? "已加载并审计"
                          : selectedState?.loading
                            ? "正在读取…"
                            : selectedState?.error
                              ? "读取失败"
                              : "按需加载",
                        hint: selectedState?.error
                          ? "点下方重试再读一次"
                          : "每次读取都留审计记录",
                      },
                    ].map((item) => (
                      <div key={item.label} className="bg-ds-surface-subtle px-4 py-3">
                        <dt className="text-[11.5px] font-medium text-ds-ink-secondary">
                          {item.label}
                        </dt>
                        <dd className="mt-1 break-words text-[13px] font-semibold leading-snug text-ds-ink">
                          {item.value}
                        </dd>
                        <dd className="mt-0.5 text-[11.5px] leading-[1.5] text-ds-ink-faint">
                          {item.hint}
                        </dd>
                      </div>
                    ))}
                  </dl>

                  {!selectedState && (
                    <div className="mt-4 rounded-xl border border-ds-hairline bg-ds-surface-subtle/60 px-4 py-3.5">
                      <p className="text-[13px] font-semibold text-ds-ink">正文还没读</p>
                      <p className="mt-1 max-w-[64ic] text-xs leading-[1.65] text-ds-ink-secondary text-pretty">
                        索引只带名称、描述和标签，正文按需加载，避免一次把全部技能塞进上下文。点「读取正文」后这里显示全文和附属参考文档，并留一条审计记录，事后能查谁在什么时候读了什么。
                      </p>
                    </div>
                  )}

                  {selectedState && (
                    <div
                      id={`skill-detail-panel-${selected.skill_id}`}
                      data-testid={`skill-detail-${selected.skill_id}`}
                      className="motion-detail-in mt-4 space-y-4"
                    >
                      {selectedState.loading && (
                        <SkillDetailSkeleton label="正在读取技能正文" />
                      )}
                      {selectedState.error && (
                        <SkillErrorBanner
                          message={selectedState.error}
                          onRetry={() => void requestSkillDetail(selected.skill_id)}
                        />
                      )}
                      {selectedState.detail && (
                        <>
                          <div className="overflow-hidden rounded-xl border border-ds-hairline">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-ds-hairline bg-ds-surface-subtle px-4 py-2 text-xs text-ds-ink-secondary">
                              <span className="font-semibold text-ds-ink">技能正文</span>
                              <span className="tabular-nums">
                                共 {selectedState.detail.body.length}&nbsp;字
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>已按需加载并审计</span>
                              <TraceLink traceId={selectedState.detail.trace_id} />
                              <span className="ml-auto">
                                <CopyButton
                                  value={selectedState.detail.body}
                                  label="复制技能正文"
                                />
                              </span>
                            </div>
                            <pre className="overview-scroll max-h-[46dvh] overflow-auto whitespace-pre-wrap break-words bg-ds-surface-subtle/50 p-4 font-mono text-[11.5px] leading-[1.65] text-ds-ink">
                              {selectedState.detail.body}
                            </pre>
                          </div>

                          {selectedState.detail.references.length > 0 && (
                            <div className="space-y-2.5">
                              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-ds-ink">
                                <FileText
                                  className="size-3.5 text-ds-ink-faint"
                                  aria-hidden="true"
                                />
                                <span>附属参考文档（点开才读，同样留审计记录）</span>
                              </div>
                              <div className="flex flex-wrap gap-2">
                                {selectedState.detail.references.map((refPath) => {
                                  const refActive = selectedState.activeRefPath === refPath;
                                  return (
                                    <Button
                                      key={refPath}
                                      type="button"
                                      variant={refActive ? "primary" : "secondary"}
                                      size="sm"
                                      aria-pressed={refActive}
                                      className="h-auto min-h-8 max-w-full whitespace-normal break-all py-1.5 text-left font-mono text-[11px] leading-[1.45] transition-transform duration-150 ease-[var(--ease-out)] active:scale-95"
                                      onClick={() =>
                                        handleToggleReference(selected.skill_id, refPath)
                                      }
                                    >
                                      {refPath}
                                    </Button>
                                  );
                                })}
                              </div>
                              {selectedState.refLoading && (
                                <SkillDetailSkeleton label="正在读取参考文档" />
                              )}
                              {selectedState.refError && selectedState.activeRefPath && (
                                <SkillErrorBanner
                                  message={selectedState.refError}
                                  onRetry={() =>
                                    void requestSkillReference(
                                      selected.skill_id,
                                      selectedState.activeRefPath!,
                                    )
                                  }
                                />
                              )}
                              {selectedState.refContent && (
                                <div className="motion-detail-in overflow-hidden rounded-xl border border-ds-hairline">
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-ds-hairline bg-ds-surface-subtle px-4 py-2 text-xs text-ds-ink-secondary">
                                    <code className="min-w-0 break-all font-mono text-[11.5px] font-medium text-ds-ink">
                                      {selectedState.refContent.path}
                                    </code>
                                    <span aria-hidden="true">·</span>
                                    <span>已按需加载并审计</span>
                                    <TraceLink traceId={selectedState.refContent.trace_id} />
                                    <span className="ml-auto">
                                      <CopyButton
                                        value={selectedState.refContent.content}
                                        label="复制参考文档"
                                      />
                                    </span>
                                  </div>
                                  <pre className="overview-scroll max-h-[40dvh] overflow-auto whitespace-pre-wrap break-words bg-ds-surface-subtle/50 p-4 font-mono text-[11.5px] leading-[1.65] text-ds-ink">
                                    {selectedState.refContent.content}
                                  </pre>
                                </div>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                  {/* 同角色技能：填满右栏下部，也方便横向对比切换 */}
                  {sameRoleSkills.length > 0 && (
                    <div className="mt-5 border-t border-ds-hairline pt-4">
                      <h3 className="text-[12px] font-semibold text-ds-ink">
                        同为{skillRoleLabel(selected.role)}的技能
                      </h3>
                      <div className="mt-2.5 grid grid-cols-1 gap-2 md:grid-cols-2">
                        {sameRoleSkills.map((s) => (
                            <button
                              key={s.skill_id}
                              type="button"
                              onClick={() => selectSkill(s.skill_id, true)}
                              className="group rounded-xl border border-ds-hairline bg-ds-surface px-3.5 py-3 text-left transition-[background-color,box-shadow] duration-300 ease-[var(--ease-out)] hover:bg-ds-surface-subtle/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--brand-ring)]"
                            >
                              <span className="flex items-center justify-between gap-2">
                                <span className="min-w-0 truncate text-[13px] font-semibold text-ds-ink">{s.name}</span>
                                <ChevronRight className="size-3.5 shrink-0 -translate-x-1 text-ds-ink-faint opacity-0 transition-[opacity,transform] duration-300 ease-[var(--ease-out)] group-hover:translate-x-0 group-hover:opacity-60" aria-hidden="true" />
                              </span>
                              <span className="mt-1 line-clamp-2 block text-[11.5px] leading-[1.55] text-ds-ink-secondary">{s.description}</span>
                              <span className="mt-2 flex flex-wrap items-center gap-1.5">
                                <Badge variant={getSkillSourceMeta(s.source).badgeVariant} title={s.source}>
                                  {formatSkillSourceLabel(s.source, s.plugin_id)}
                                </Badge>
                                {s.tags.map((tag, i) => (
                                  <span key={`${tag}-${i}`} className="rounded border border-ds-hairline bg-ds-surface px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary">{tag}</span>
                                ))}
                              </span>
                            </button>
                          ))}
                      </div>
                    </div>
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
