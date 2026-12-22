import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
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
} from "../api/client";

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

const SKILL_SOURCE_META: Record<SkillSource, { label: string; badgeClass: string }> = {
  project: { label: "项目受控 (skills/)", badgeClass: "badge badge-ok" },
  plugin: { label: "已审核插件", badgeClass: "badge badge-info" },
  user_home: { label: "本机开发 (~/.agents/skills/)", badgeClass: "badge badge-warn" },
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

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Skills 技能库</h1>
          <p style={{ margin: "4px 0 0", color: "var(--muted)", fontSize: 13 }}>
            渐进式按需加载（Progressive Disclosure）：列表仅读取 Frontmatter
            轻量索引，点击具体技能时才按需请求正文并记录 <code>AuditSpan</code>。
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="badge badge-info">已索引 {skills.length} 个 Skill</span>
          <button type="button" className="btn btn-secondary" onClick={() => void loadSkills()}>
            刷新列表
          </button>
        </div>
      </div>

      <div className="filter-tabs" role="tablist">
        {ROLE_FILTERS.map((item) => {
          const isActive = roleFilter === item.value;
          return (
            <button
              key={item.label}
              type="button"
              className={isActive ? "btn btn-primary" : "btn btn-secondary"}
              onClick={() => setRoleFilter(item.value)}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="alert-error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="card">正在加载 Skill 轻量索引...</div>
      ) : error ? null : skills.length === 0 ? (
        <div className="card">当前筛选条件下暂无已索引的 Skill。</div>
      ) : (
        skills.map((skill) => {
          const state = expanded.get(skill.skill_id);
          const isOpen = state !== undefined;
          return (
            <section
              className="card"
              key={skill.skill_id}
              data-testid={`skill-card-${skill.skill_id}`}
            >
              <div className="plugin-header">
                <div>
                  <h2 className="plugin-title">
                    {skill.name} (<code>{skill.skill_id}</code>)
                  </h2>
                  <p style={{ margin: "4px 0 0", color: "var(--muted)", fontSize: 14 }}>
                    {skill.description}
                  </p>
                </div>
                <button
                  type="button"
                  className={isOpen ? "btn btn-secondary" : "btn btn-primary"}
                  onClick={() => void handleToggleSkill(skill.skill_id)}
                >
                  {isOpen ? "收起正文" : "展开正文（按需加载）"}
                </button>
              </div>

              <div className="meta-row" style={{ marginBottom: 0 }}>
                <span>
                  Role：<span className="badge badge-info">{skill.role}</span>
                </span>
                <span>
                  来源：
                  <span className={SKILL_SOURCE_META[skill.source].badgeClass}>
                    {formatSourceLabel(skill.source, skill.plugin_id)}
                  </span>
                </span>
                <span className="skill-tags">
                  标签：
                  {skill.tags.length > 0 ? (
                    skill.tags.map((tag, index) => (
                      <span className="skill-tag" key={`${tag}-${index}`}>
                        {tag}
                      </span>
                    ))
                  ) : (
                    <span style={{ color: "var(--muted)" }}>无</span>
                  )}
                </span>
              </div>

              {state && (
                <div className="skill-detail-box" data-testid={`skill-detail-${skill.skill_id}`}>
                  {state.loading && <div>正在按需读取 Skill 正文并写入 AuditSpan...</div>}
                  {state.error && (
                    <div className="alert-error" role="alert" style={{ marginBottom: 0 }}>
                      {state.error}
                    </div>
                  )}
                  {state.detail && (
                    <>
                      <div className="meta-row" style={{ marginBottom: 10 }}>
                        <span>
                          已按需加载并审计，<code>trace_id</code>：
                          <Link
                            to={`/audit-traces?trace_id=${encodeURIComponent(state.detail.trace_id)}`}
                            className="trace-link"
                          >
                            <code className="hash-code">{state.detail.trace_id}</code>
                          </Link>
                        </span>
                      </div>
                      <pre className="skill-body">{state.detail.body}</pre>

                      {state.detail.references.length > 0 && (
                        <div className="skill-refs">
                          <div className="result-label" style={{ marginBottom: 8 }}>
                            附属参考文档（强制 realpath 根目录边界校验，按需加载）
                          </div>
                          <div className="skill-ref-bar">
                            {state.detail.references.map((refPath) => {
                              const refActive = state.activeRefPath === refPath;
                              return (
                                <button
                                  key={refPath}
                                  type="button"
                                  className={
                                    refActive
                                      ? "btn btn-primary btn-sm"
                                      : "btn btn-secondary btn-sm"
                                  }
                                  onClick={() =>
                                    void handleToggleReference(skill.skill_id, refPath)
                                  }
                                >
                                  {refPath}
                                </button>
                              );
                            })}
                          </div>
                          {state.refLoading && (
                            <div style={{ marginTop: 10, fontSize: 13 }}>
                              正在按需加载参考文档...
                            </div>
                          )}
                          {state.refError && (
                            <div
                              className="alert-error"
                              role="alert"
                              style={{ marginTop: 10, marginBottom: 0 }}
                            >
                              {state.refError}
                            </div>
                          )}
                          {state.refContent && (
                            <div style={{ marginTop: 10 }}>
                              <div className="result-label" style={{ marginBottom: 6 }}>
                                {state.refContent.path}（<code>trace_id</code>：
                                <Link
                                  to={`/audit-traces?trace_id=${encodeURIComponent(state.refContent.trace_id)}`}
                                  className="trace-link"
                                >
                                  <code className="hash-code">{state.refContent.trace_id}</code>
                                </Link>
                                ）
                              </div>
                              <pre className="skill-body">{state.refContent.content}</pre>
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
        })
      )}
    </div>
  );
}
