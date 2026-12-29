import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronUp,
  FileText,
  FolderCheck,
  Loader2,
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
import { TraceLink } from "@/components/TraceLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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

export function SkillsPage({ session, onAuthExpired }: SkillsPageProps) {
  const { notifyDataChanged, refreshSidebarCounts } = useConsole();

  const [roleFilter, setRoleFilter] = useState<SkillRoleFilterValue>("ALL");
  const [skills, setSkills] = useState<SkillIndexItem[]>([]);
  const [loadedFilter, setLoadedFilter] = useState<SkillRoleFilterValue | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Map<string, ExpandedSkillState>>(() => new Map());

  const activeTokenRef = useRef<string | null>(session.accessToken);
  const onAuthExpiredRef = useRef(onAuthExpired);
  const listSeqRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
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

    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const seq = ++listSeqRef.current;

    abortAllDetailRequests();
    setExpanded(new Map());
    setSkills([]);
    setLoading(true);
    setError(null);
    try {
      const items = await fetchSkills(
        session.accessToken,
        skillRoleFilterToApi(roleFilter),
        controller.signal,
      );
      if (
        activeTokenRef.current === session.accessToken &&
        !controller.signal.aborted &&
        seq === listSeqRef.current
      ) {
        setSkills(items);
        setLoadedFilter(roleFilter);
      }
    } catch (err) {
      if (
        activeTokenRef.current !== session.accessToken ||
        controller.signal.aborted ||
        seq !== listSeqRef.current
      ) {
        return;
      }
      const msg = formatApiError(err, onAuthExpiredRef.current, "加载 Skill 索引失败");
      if (msg) {
        setError(msg);
      }
    } finally {
      if (
        activeTokenRef.current === session.accessToken &&
        !controller.signal.aborted &&
        seq === listSeqRef.current
      ) {
        setLoading(false);
      }
    }
  }, [session.accessToken, roleFilter, abortAllDetailRequests]);

  useEffect(() => {
    activeTokenRef.current = session.accessToken;
    setLoadedFilter(null);
    return () => {
      activeTokenRef.current = null;
      listSeqRef.current += 1;
      listAbortRef.current?.abort();
      abortAllDetailRequests();
    };
  }, [session.accessToken, abortAllDetailRequests]);

  useEffect(() => {
    void loadSkills();
    return () => {
      listSeqRef.current += 1;
      listAbortRef.current?.abort();
      abortAllDetailRequests();
    };
  }, [loadSkills, abortAllDetailRequests]);

  async function requestSkillDetail(skillId: string) {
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
      notifyDataChanged();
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
  }

  function handleToggleSkill(skillId: string) {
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
  }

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
      notifyDataChanged();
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

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[18px] font-semibold leading-tight tracking-[-0.02em] text-ds-ink text-balance">
            Skills 技能库
          </h1>
          <p className="mt-1.5 max-w-[44ic] text-xs leading-[1.6] text-ds-ink-faint text-pretty">
            渐进式按需加载（Progressive Disclosure）：列表仅读取 Frontmatter
            轻量索引，点击具体技能时才按需请求正文并记录{" "}
            <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
              AuditSpan
            </code>
            。
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={loading}
          onClick={handleManualRefresh}
        >
          <RefreshCw
            className={cn("size-3.5", loading && "motion-safe:animate-spin")}
            aria-hidden="true"
          />
          <span>刷新列表</span>
        </Button>
      </div>

      <section
        aria-label="技能索引概览"
        className="grid grid-cols-1 divide-y divide-ds-hairline overflow-hidden rounded-lg border border-ds-hairline bg-ds-surface sm:grid-cols-3 sm:divide-x sm:divide-y-0"
      >
        <div className="px-4 py-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-ds-ink-faint">
            <span
              className={cn(
                "size-2 rounded-full",
                visibleSkills.length > 0 ? "bg-brand" : "bg-ds-hairline-strong",
              )}
              aria-hidden="true"
            />
            <span>已索引技能</span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-[24px] font-semibold leading-none tracking-[-0.03em] text-ds-ink tabular-nums">
              {countUnavailable ? "—" : visibleSkills.length}
            </span>
            <span className="text-xs text-ds-ink-faint">个&nbsp;Skill</span>
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-[11px] font-medium text-ds-ink-faint">当前角色视图</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <Badge variant={roleFilter === "ALL" ? "neutral" : "brand"}>
              {roleFilter === "ALL" ? (
                "全部角色"
              ) : (
                <span className="font-mono text-[10.5px] uppercase tracking-[0.04em]">
                  {roleFilter}
                </span>
              )}
            </Badge>
            <span className="text-xs text-ds-ink-faint">
              按{" "}
              <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
                role
              </code>{" "}
              过滤索引
            </span>
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-[11px] font-medium text-ds-ink-faint">扫描边界与加载策略</div>
          <div className="mt-1.5 flex items-center gap-1.5 text-xs text-ds-ink-secondary">
            <FolderCheck className="size-3.5 shrink-0 text-brand" aria-hidden="true" />
            <span>仅扫描受控目录 · 展开正文按需读取</span>
          </div>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-text"
        >
          <div className="flex min-w-0 items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
            <span className="min-w-0 break-words">{error}</span>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void loadSkills()}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            <span>重试</span>
          </Button>
        </div>
      )}

      <Tabs
        value={roleFilter}
        onValueChange={(nextValue) => setRoleFilter(nextValue as SkillRoleFilterValue)}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-[11px] font-medium text-ds-ink-faint">按角色筛选</span>
          <TabsList aria-label="按技能角色筛选" className="h-auto flex-wrap">
            {SKILL_ROLE_FILTER_OPTIONS.map((item) => (
              <TabsTrigger
                key={item.value}
                value={item.value}
                className={cn(
                  "data-[state=active]:text-brand-soft-text",
                  item.value !== "ALL" && "font-mono text-[11.5px]",
                )}
              >
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        <TabsContent value={roleFilter} className="mt-4">
          {showLoading ? (
            <div className="rounded-lg border border-ds-hairline bg-ds-surface px-5 py-10 text-center text-xs text-ds-ink-faint">
              正在加载 Skill 轻量索引...
            </div>
          ) : error ? null : visibleSkills.length === 0 ? (
            <div className="rounded-lg border border-ds-hairline bg-ds-surface px-5 py-10 text-center">
              <BookOpen className="mx-auto size-5 text-ds-ink-faint" aria-hidden="true" />
              <p className="mt-2.5 text-[14px] font-semibold tracking-[-0.01em] text-ds-ink text-balance">
                当前筛选条件下暂无已索引的 Skill
              </p>
              <p className="mx-auto mt-1.5 max-w-[38ic] text-xs leading-[1.6] text-ds-ink-faint text-pretty">
                仅扫描受控{" "}
                <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
                  skills/
                </code>{" "}
                与已审核插件目录；可切换「全部角色」查看完整索引。
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {visibleSkills.map((skill) => {
                const state = expanded.get(skill.skill_id);
                const isOpen = state !== undefined;
                const sourceMeta = getSkillSourceMeta(skill.source);
                const detailPanelId = `skill-detail-panel-${skill.skill_id}`;

                return (
                  <section
                    key={skill.skill_id}
                    data-testid={`skill-card-${skill.skill_id}`}
                    className="overflow-hidden rounded-lg border border-ds-hairline bg-ds-surface"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-[15px] font-semibold leading-snug tracking-[-0.015em] text-ds-ink text-balance">
                            {skill.name}
                          </h2>
                          <code className="rounded border border-ds-hairline bg-ds-surface-subtle px-1.5 py-0.5 font-mono text-[11px] text-ds-ink-secondary">
                            {skill.skill_id}
                          </code>
                        </div>
                        <p className="mt-1 max-w-[44ic] text-xs leading-[1.6] text-ds-ink-faint text-pretty">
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
                      >
                        {isOpen ? (
                          <>
                            <ChevronUp className="size-3.5" aria-hidden="true" />
                            <span>收起正文</span>
                          </>
                        ) : (
                          <>
                            <ChevronDown className="size-3.5" aria-hidden="true" />
                            <span>展开正文（按需加载）</span>
                          </>
                        )}
                      </Button>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-ds-hairline bg-ds-surface-subtle/60 px-5 py-2.5 text-xs">
                      <div className="inline-flex items-center gap-1.5">
                        <span className="text-[11px] font-medium text-ds-ink-faint">角色</span>
                        <Badge variant="neutral">
                          <span className="font-mono text-[10.5px] uppercase tracking-[0.04em]">
                            {skill.role}
                          </span>
                        </Badge>
                      </div>

                      <div className="inline-flex items-center gap-1.5">
                        <span className="text-[11px] font-medium text-ds-ink-faint">来源</span>
                        <Badge variant={sourceMeta.badgeVariant}>
                          {formatSkillSourceLabel(skill.source, skill.plugin_id)}
                        </Badge>
                      </div>

                      <div className="inline-flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ds-ink-faint">
                          <Tag className="size-3" aria-hidden="true" />
                          <span>标签</span>
                        </span>
                        {skill.tags.length > 0 ? (
                          skill.tags.map((tag, index) => (
                            <span
                              key={`${tag}-${index}`}
                              className="rounded border border-ds-hairline bg-ds-surface px-1.5 py-0.5 font-mono text-[10.5px] text-ds-ink-secondary"
                            >
                              {tag}
                            </span>
                          ))
                        ) : (
                          <span className="text-[11px] text-ds-ink-faint">无</span>
                        )}
                      </div>
                    </div>

                    {state && (
                      <div
                        id={detailPanelId}
                        data-testid={`skill-detail-${skill.skill_id}`}
                        className="space-y-5 border-t border-ds-hairline px-5 py-4"
                      >
                        {state.loading && (
                          <div className="flex items-center gap-2 text-xs text-ds-ink-faint">
                            <Loader2
                              className="size-3.5 motion-safe:animate-spin"
                              aria-hidden="true"
                            />
                            <span>正在按需读取 Skill 正文并写入 AuditSpan...</span>
                          </div>
                        )}

                        {state.error && (
                          <div
                            role="alert"
                            className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-[1.6] text-danger-text"
                          >
                            <div className="flex min-w-0 items-start gap-2">
                              <AlertTriangle
                                className="mt-0.5 size-4 shrink-0 text-danger"
                                aria-hidden="true"
                              />
                              <span className="min-w-0 break-words">{state.error}</span>
                            </div>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void requestSkillDetail(skill.skill_id)}
                            >
                              <RefreshCw className="size-3.5" aria-hidden="true" />
                              <span>重试</span>
                            </Button>
                          </div>
                        )}

                        {state.detail && (
                          <>
                            <div className="space-y-2">
                              <div className="flex flex-wrap items-center gap-1.5 text-xs text-ds-ink-faint">
                                <span>已按需加载并审计</span>
                                <span>·</span>
                                <span className="font-mono text-[10.5px]">trace_id</span>
                                <TraceLink traceId={state.detail.trace_id} />
                              </div>
                              <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-ds-hairline bg-ds-surface-subtle p-4 font-mono text-[11.5px] leading-[1.65] text-ds-ink">
                                {state.detail.body}
                              </pre>
                            </div>

                            {state.detail.references.length > 0 && (
                              <div className="space-y-2.5">
                                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-ds-ink">
                                  <FileText
                                    className="size-3.5 text-ds-ink-faint"
                                    aria-hidden="true"
                                  />
                                  <span>
                                    附属参考文档（强制{" "}
                                    <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.92em] font-normal text-ds-ink-secondary">
                                      realpath
                                    </code>{" "}
                                    根目录边界校验，按需加载）
                                  </span>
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
                                        className="font-mono text-[11px]"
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
                                  <div className="flex items-center gap-2 text-xs text-ds-ink-faint">
                                    <Loader2
                                      className="size-3.5 motion-safe:animate-spin"
                                      aria-hidden="true"
                                    />
                                    <span>正在按需加载参考文档...</span>
                                  </div>
                                )}

                                {state.refError && state.activeRefPath && (
                                  <div
                                    role="alert"
                                    className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-[1.6] text-danger-text"
                                  >
                                    <div className="flex min-w-0 items-start gap-2">
                                      <AlertTriangle
                                        className="mt-0.5 size-4 shrink-0 text-danger"
                                        aria-hidden="true"
                                      />
                                      <span className="min-w-0 break-words">
                                        {state.refError}
                                      </span>
                                    </div>
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      onClick={() =>
                                        void requestSkillReference(
                                          skill.skill_id,
                                          state.activeRefPath!,
                                        )
                                      }
                                    >
                                      <RefreshCw className="size-3.5" aria-hidden="true" />
                                      <span>重试</span>
                                    </Button>
                                  </div>
                                )}

                                {state.refContent && (
                                  <div className="space-y-2 pt-1">
                                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-ds-ink-faint">
                                      <code className="font-mono text-[11.5px] font-medium text-ds-ink">
                                        {state.refContent.path}
                                      </code>
                                      <span>·</span>
                                      <span className="font-mono text-[10.5px]">trace_id</span>
                                      <TraceLink traceId={state.refContent.trace_id} />
                                    </div>
                                    <pre className="max-h-[380px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-ds-hairline bg-ds-surface-subtle p-4 font-mono text-[11.5px] leading-[1.65] text-ds-ink">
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
        </TabsContent>
      </Tabs>
    </div>
  );
}
