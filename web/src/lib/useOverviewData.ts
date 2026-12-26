import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  type ApprovalInfo,
  type AuditTraceSummary,
  type PluginInfo,
  type SkillIndexItem,
  fetchApprovals,
  fetchAuditTraces,
  fetchPlugins,
  fetchSkills,
  formatApiError,
} from "@/api/client";
import {
  AUDIT_WINDOW_SIZE,
  type OverviewMetrics,
  buildOverviewMetrics,
} from "@/lib/overviewMetrics";
import { useVisibilityPolling } from "@/lib/useVisibilityPolling";

const OVERVIEW_POLL_INTERVAL_MS = 15_000;

export interface OverviewSourcesReady {
  audit: boolean;
  plugins: boolean;
  skills: boolean;
}

interface OverviewSnapshot {
  token: string;
  sourcesReady: OverviewSourcesReady;
  traces: AuditTraceSummary[];
  auditTotal: number;
  approvals: ApprovalInfo[];
  plugins: PluginInfo[];
  skills: SkillIndexItem[];
  lastUpdatedAt: Date | null;
}

function createEmptySnapshot(token: string): OverviewSnapshot {
  return {
    token,
    sourcesReady: {
      audit: false,
      plugins: false,
      skills: false,
    },
    traces: [],
    auditTotal: 0,
    approvals: [],
    plugins: [],
    skills: [],
    lastUpdatedAt: null,
  };
}

export interface UseOverviewDataResult {
  metrics: OverviewMetrics;
  sourcesReady: OverviewSourcesReady;
  loading: boolean;
  loadError: string | null;
  lastUpdatedAt: Date | null;
  reload: () => Promise<void>;
}

export function useOverviewData(
  accessToken: string,
  dataVersion: number,
  onAuthExpired: () => void,
): UseOverviewDataResult {
  const [snapshot, setSnapshot] = useState<OverviewSnapshot>(() =>
    createEmptySnapshot(accessToken),
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const activeTokenRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const onAuthExpiredRef = useRef(onAuthExpired);
  const lastDataVersionRef = useRef(dataVersion);

  useEffect(() => {
    onAuthExpiredRef.current = onAuthExpired;
  }, [onAuthExpired]);

  const effectiveSnapshot =
    snapshot.token === accessToken ? snapshot : createEmptySnapshot(accessToken);
  const effectiveLoading = snapshot.token !== accessToken ? true : loading;
  const effectiveError = snapshot.token !== accessToken ? null : loadError;

  const reload = useCallback(async () => {
    if (activeTokenRef.current !== accessToken) {
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setLoading(true);
    const [tracesRes, approvalsRes, pluginsRes, skillsRes] = await Promise.allSettled([
      fetchAuditTraces(accessToken, { page: 1, pageSize: AUDIT_WINDOW_SIZE }, controller.signal),
      fetchApprovals(accessToken, undefined, controller.signal),
      fetchPlugins(accessToken, controller.signal),
      fetchSkills(accessToken, undefined, controller.signal),
    ]);

    if (
      activeTokenRef.current !== accessToken ||
      controller.signal.aborted ||
      seq !== requestSeqRef.current
    ) {
      return;
    }

    const results = [tracesRes, approvalsRes, pluginsRes, skillsRes];
    const authExpired = results.some(
      (res) => res.status === "rejected" && res.reason instanceof ApiError && res.reason.status === 401,
    );
    if (authExpired) {
      onAuthExpiredRef.current();
      return;
    }

    const failedMessages: string[] = [];
    const labeled: Array<[string, PromiseSettledResult<unknown>]> = [
      ["审计轨迹", tracesRes],
      ["审批单", approvalsRes],
      ["插件清单", pluginsRes],
      ["技能索引", skillsRes],
    ];
    for (const [label, res] of labeled) {
      if (res.status === "rejected") {
        const msg = formatApiError(res.reason, onAuthExpiredRef.current, `${label}加载失败`);
        if (msg) {
          failedMessages.push(`${label}：${msg}`);
        }
      }
    }

    const auditPairReady = tracesRes.status === "fulfilled" && approvalsRes.status === "fulfilled";
    const hasCommit =
      auditPairReady ||
      pluginsRes.status === "fulfilled" ||
      skillsRes.status === "fulfilled";

    if (hasCommit) {
      setSnapshot((prev) => {
        const base = prev.token === accessToken ? prev : createEmptySnapshot(accessToken);
        return {
          token: accessToken,
          sourcesReady: {
            audit: base.sourcesReady.audit || auditPairReady,
            plugins: base.sourcesReady.plugins || pluginsRes.status === "fulfilled",
            skills: base.sourcesReady.skills || skillsRes.status === "fulfilled",
          },
          traces: auditPairReady ? tracesRes.value.traces : base.traces,
          auditTotal: auditPairReady ? tracesRes.value.total : base.auditTotal,
          approvals: auditPairReady ? approvalsRes.value : base.approvals,
          plugins: pluginsRes.status === "fulfilled" ? pluginsRes.value : base.plugins,
          skills: skillsRes.status === "fulfilled" ? skillsRes.value : base.skills,
          lastUpdatedAt: new Date(),
        };
      });
    }

    setLoadError(failedMessages.length > 0 ? failedMessages.join("；") : null);
    setLoading(false);
  }, [accessToken]);

  useEffect(() => {
    activeTokenRef.current = accessToken;
    setSnapshot(createEmptySnapshot(accessToken));
    setLoading(true);
    setLoadError(null);
    lastDataVersionRef.current = dataVersion;
    void reload();

    return () => {
      activeTokenRef.current = null;
      requestSeqRef.current += 1;
      abortRef.current?.abort();
    };
  }, [reload, accessToken]);

  useEffect(() => {
    if (dataVersion !== lastDataVersionRef.current) {
      lastDataVersionRef.current = dataVersion;
      void reload();
    }
  }, [dataVersion, reload]);

  const pollOverview = useCallback(() => {
    void reload();
  }, [reload]);

  useVisibilityPolling(pollOverview, OVERVIEW_POLL_INTERVAL_MS, accessToken);

  const metrics = useMemo(
    () =>
      buildOverviewMetrics({
        traces: effectiveSnapshot.traces,
        auditTotal: effectiveSnapshot.auditTotal,
        approvals: effectiveSnapshot.approvals,
        plugins: effectiveSnapshot.plugins,
        skills: effectiveSnapshot.skills,
      }),
    [effectiveSnapshot],
  );

  return {
    metrics,
    sourcesReady: effectiveSnapshot.sourcesReady,
    loading: effectiveLoading,
    loadError: effectiveError,
    lastUpdatedAt: effectiveSnapshot.lastUpdatedAt,
    reload,
  };
}
