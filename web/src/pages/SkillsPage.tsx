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
  type SkillRole,
  type SkillSource,
  fetchSkillDetail,
  fetchSkillReference,
  fetchSkills,
  formatApiError,
} from "@/api/client";
import { TraceLink } from "@/components/TraceLink";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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

const ROLE_FILTERS: Array<{ label: string; value?: SkillRole }> = [
  { label: "全部角色" },
  { label: "executor", value: "executor" },
  { label: "approver", value: "approver" },
  { label: "verifier", value: "verifier" },
];

const SKILL_SOURCE_META: Record<
  SkillSource,
  { label: string; badgeVariant: NonNullable<BadgeProps["variant"]> }
> = {
  project: { label: "项目受控 (skills/)", badgeVariant: "safe" },
  plugin: { label: "已审核插件", badgeVariant: "brand" },
  user_home: { label: "本机开发 (~/.agents/skills/)", badgeVariant: "caution" },
};

function formatSourceLabel(source: SkillSource, pluginId: string | null): string {
  const base = SKILL_SOURCE_META[source].label;
  return source === "plugin" && pluginId ? `${base} (${pluginId})` : base;
}

function beginKeyedRequest(
  controllers: Map<string, AbortController>,
  seqs: Map<string, number>,
  key: string,
): { controller: AbortController; seq: number } {
  controllers.get(key)?.abort();
  const controller = new AbortController();
  controllers.set(key, controller);
  const seq = (seqs.get(key) ?? 0) + 1;
  seqs.set(key, seq);
  return { controller, seq };
}

function cancelKeyedRequest(
  controllers: Map<string, AbortController>,
  seqs: Map<string, number>,
  key: string,
): void {
  controllers.get(key)?.abort();
  controllers.delete(key);
  seqs.set(key, (seqs.get(key) ?? 0) + 1);
}

function cancelAllKeyedRequests(
  controllers: Map<string, AbortController>,
  seqs: Map<string, number>,
): void {
  for (const [key, controller] of controllers.entries()) {
    controller.abort();
    seqs.set(key, (seqs.get(key) ?? 0) + 1);
  }
  controllers.clear();
}

export function SkillsPage({ session, onAuthExpired }: SkillsPageProps) {
  const [roleFilter, setRoleFilter] = useState<SkillRole | undefined>(undefined);
  const [skills, setSkills] = useState<SkillIndexItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Map<string, ExpandedSkillState>>(() => new Map());

  const listSeqRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const detailControllersRef = useRef<Map<string, AbortController>>(new Map());
  const detailSeqRef = useRef<Map<string, number>>(new Map());
  const refControllersRef = useRef<Map<string, AbortController>>(new Map());
  const refSeqRef = useRef<Map<string, number>>(new Map());

  const abortAllDetailRequests = useCallback(() => {
    cancelAllKeyedRequests(detailControllersRef.current, detailSeqRef.current);
    cancelAllKeyedRequests(refControllersRef.current, refSeqRef.current);
  }, []);

  const loadSkills = useCallback(async () => {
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
      const items = await fetchSkills(session.accessToken, roleFilter, controller.signal);
      if (!controller.signal.aborted && seq === listSeqRef.current) {
        setSkills(items);
      }
    } catch (err) {
      if (controller.signal.aborted || seq !== listSeqRef.current) {
        return;
      }
      const msg = formatApiError(err, onAuthExpired, "加载 Skill 索引失败");
      if (msg) {
        setError(msg);
      }
    } finally {
      if (!controller.signal.aborted && seq === listSeqRef.current) {
        setLoading(false);
      }
    }
  }, [session.accessToken, roleFilter, onAuthExpired, abortAllDetailRequests]);

  useEffect(() => {
    void loadSkills();
    return () => {
      listSeqRef.current += 1;
      listAbortRef.current?.abort();
      abortAllDetailRequests();
    };
  }, [loadSkills, abortAllDetailRequests]);

  async function handleToggleSkill(skillId: string) {
    if (expanded.has(skillId)) {
      cancelKeyedRequest(detailControllersRef.current, detailSeqRef.current, skillId);
      cancelKeyedRequest(refControllersRef.current, refSeqRef.current, skillId);
      setExpanded((prev) => {
        const next = new Map(prev);
        next.delete(skillId);
        return next;
      });
      return;
    }

    const { controller, seq } = beginKeyedRequest(
      detailControllersRef.current,
      detailSeqRef.current,
      skillId,
    );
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
      const detail = await fetchSkillDetail(session.accessToken, skillId, controller.signal);
      if (controller.signal.aborted || detailSeqRef.current.get(skillId) !== seq) {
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
      if (controller.signal.aborted || detailSeqRef.current.get(skillId) !== seq) {
        return;
      }
      const msg = formatApiError(err, onAuthExpired, `加载技能 ${skillId} 正文失败`);
      if (!msg) return;
      setExpanded((prev) => {
        const current = prev.get(skillId);
        if (!current) return prev;
        const next = new Map(prev);
        next.set(skillId, { ...current, loading: false, error: msg });
        return next;
      });
    } finally {
      if (detailControllersRef.current.get(skillId) === controller) {
        detailControllersRef.current.delete(skillId);
      }
    }
  }

  async function handleToggleReference(skillId: string, refPath: string) {
    const currentSkill = expanded.get(skillId);
    if (!currentSkill) return;

    if (currentSkill.activeRefPath === refPath) {
      cancelKeyedRequest(refControllersRef.current, refSeqRef.current, skillId);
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

    const { controller, seq } = beginKeyedRequest(
      refControllersRef.current,
      refSeqRef.current,
      skillId,
    );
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
        controller.signal,
      );
      if (controller.signal.aborted || refSeqRef.current.get(skillId) !== seq) {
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
      if (controller.signal.aborted || refSeqRef.current.get(skillId) !== seq) {
        return;
      }
      const msg = formatApiError(err, onAuthExpired, `加载参考文档 ${refPath} 失败`);
      if (!msg) return;
      setExpanded((prev) => {
        const cur = prev.get(skillId);
        if (!cur || cur.activeRefPath !== refPath) return prev;
        const next = new Map(prev);
        next.set(skillId, { ...cur, refLoading: false, refError: msg });
        return next;
      });
    } finally {
      if (refControllersRef.current.get(skillId) === controller) {
        refControllersRef.current.delete(skillId);
      }
    }
  }

  const countUnavailable = skills.length === 0 && (loading || error !== null);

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
          onClick={() => void loadSkills()}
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
                skills.length > 0 ? "bg-brand" : "bg-ds-hairline-strong",
              )}
              aria-hidden="true"
            />
            <span>已索引技能</span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-[24px] font-semibold leading-none tracking-[-0.03em] text-ds-ink tabular-nums">
              {countUnavailable ? "—" : skills.length}
            </span>
            <span className="text-xs text-ds-ink-faint">个&nbsp;Skill</span>
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-[11px] font-medium text-ds-ink-faint">当前角色视图</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <Badge variant={roleFilter ? "brand" : "neutral"}>
              {roleFilter ? (
                <span className="font-mono text-[10.5px] uppercase tracking-[0.04em]">
                  {roleFilter}
                </span>
              ) : (
                "全部角色"
              )}
            </Badge>
            <span className="text-xs text-ds-ink-faint">
              按 <span className="font-mono text-[0.92em]">role</span> 过滤索引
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

      <div className="flex flex-wrap items-center gap-2.5">
        <span className="text-[11px] font-medium text-ds-ink-faint">按角色筛选</span>
        <div
          role="tablist"
          aria-label="按技能角色筛选"
          className="inline-flex flex-wrap items-center gap-1 rounded-md border border-ds-hairline bg-ds-surface-subtle p-1"
        >
          {ROLE_FILTERS.map((item) => {
            const isActive = roleFilter === item.value;
            return (
              <button
                key={item.label}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setRoleFilter(item.value)}
                className={cn(
                  "inline-flex cursor-pointer select-none items-center justify-center whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface",
                  item.value && "font-mono text-[11.5px]",
                  isActive
                    ? "bg-ds-surface text-brand-soft-text shadow-xs"
                    : "text-ds-ink-faint hover:text-ds-ink",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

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

      {loading ? (
        <div className="rounded-lg border border-ds-hairline bg-ds-surface px-5 py-10 text-center text-xs text-ds-ink-faint">
          正在加载 Skill 轻量索引...
        </div>
      ) : error ? null : skills.length === 0 ? (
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
          {skills.map((skill) => {
            const state = expanded.get(skill.skill_id);
            const isOpen = state !== undefined;
            const sourceMeta = SKILL_SOURCE_META[skill.source];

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
                    onClick={() => void handleToggleSkill(skill.skill_id)}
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
                      {formatSourceLabel(skill.source, skill.plugin_id)}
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
                        className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-[1.6] text-danger-text"
                      >
                        <AlertTriangle
                          className="mt-0.5 size-4 shrink-0 text-danger"
                          aria-hidden="true"
                        />
                        <span className="min-w-0 break-words">{state.error}</span>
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
                                    className="font-mono text-[11px]"
                                    onClick={() =>
                                      void handleToggleReference(skill.skill_id, refPath)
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

                            {state.refError && (
                              <div
                                role="alert"
                                className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-[1.6] text-danger-text"
                              >
                                <AlertTriangle
                                  className="mt-0.5 size-4 shrink-0 text-danger"
                                  aria-hidden="true"
                                />
                                <span className="min-w-0 break-words">{state.refError}</span>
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
    </div>
  );
}
