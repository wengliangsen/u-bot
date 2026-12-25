import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  type AuthSession,
  fetchApprovals,
  fetchPlugins,
  fetchSkills,
} from "@/api/client";
import {
  type KillSwitchController,
  useKillSwitchController,
} from "@/components/KillSwitchControl";
import { canTriggerTools } from "@/lib/toolTrigger";
import { useVisibilityPolling } from "@/lib/useVisibilityPolling";

const SHELL_POLL_INTERVAL_MS = 15_000;

export interface SidebarCounts {
  pendingApprovals: number | null;
  verifiedPlugins: number | null;
  indexedSkills: number | null;
}

export interface ConsoleContextValue {
  killSwitch: KillSwitchController;
  counts: SidebarCounts;
  dataVersion: number;
  notifyDataChanged: () => void;
  toolDrawerOpen: boolean;
  toolDrawerInitialToolKey: string | null;
  openToolDrawer: (initialToolKey?: string) => void;
  closeToolDrawer: () => void;
}

const ConsoleContext = createContext<ConsoleContextValue | null>(null);

interface ConsoleProviderProps {
  session: AuthSession;
  onLogout: () => void;
  children: ReactNode;
}

export function ConsoleProvider({ session, onLogout, children }: ConsoleProviderProps) {
  const [counts, setCounts] = useState<SidebarCounts>({
    pendingApprovals: null,
    verifiedPlugins: null,
    indexedSkills: null,
  });
  const [dataVersion, setDataVersion] = useState(0);
  const [toolDrawerOpen, setToolDrawerOpen] = useState(false);
  const [toolDrawerInitialToolKey, setToolDrawerInitialToolKey] = useState<string | null>(null);

  const countsSeqRef = useRef(0);
  const countsAbortRef = useRef<AbortController | null>(null);
  const onLogoutRef = useRef(onLogout);

  useEffect(() => {
    onLogoutRef.current = onLogout;
  }, [onLogout]);

  const refreshCounts = useCallback(async () => {
    countsAbortRef.current?.abort();
    const controller = new AbortController();
    countsAbortRef.current = controller;
    const seq = ++countsSeqRef.current;

    const [approvalsRes, pluginsRes, skillsRes] = await Promise.allSettled([
      fetchApprovals(session.accessToken, "PENDING", controller.signal),
      fetchPlugins(session.accessToken, controller.signal),
      fetchSkills(session.accessToken, undefined, controller.signal),
    ]);

    if (controller.signal.aborted || seq !== countsSeqRef.current) {
      return;
    }

    const authExpired = [approvalsRes, pluginsRes, skillsRes].some(
      (res) => res.status === "rejected" && res.reason instanceof ApiError && res.reason.status === 401,
    );
    if (authExpired) {
      onLogoutRef.current();
      return;
    }

    setCounts((prev) => ({
      pendingApprovals:
        approvalsRes.status === "fulfilled" ? approvalsRes.value.length : prev.pendingApprovals,
      verifiedPlugins:
        pluginsRes.status === "fulfilled"
          ? pluginsRes.value.filter((plugin) => plugin.verified).length
          : prev.verifiedPlugins,
      indexedSkills:
        skillsRes.status === "fulfilled" ? skillsRes.value.length : prev.indexedSkills,
    }));
  }, [session.accessToken]);

  const notifyDataChanged = useCallback(() => {
    setDataVersion((prev) => prev + 1);
    void refreshCounts();
  }, [refreshCounts]);

  const openToolDrawer = useCallback(
    (initialToolKey?: string) => {
      if (!canTriggerTools(session.role)) {
        return;
      }
      setToolDrawerInitialToolKey(initialToolKey ?? null);
      setToolDrawerOpen(true);
    },
    [session.role],
  );

  const closeToolDrawer = useCallback(() => {
    setToolDrawerOpen(false);
  }, []);

  const killSwitch = useKillSwitchController(session, onLogout, notifyDataChanged);

  useEffect(() => {
    setCounts({
      pendingApprovals: null,
      verifiedPlugins: null,
      indexedSkills: null,
    });
    setToolDrawerOpen(false);
    setToolDrawerInitialToolKey(null);
    void refreshCounts();

    return () => {
      countsSeqRef.current += 1;
      countsAbortRef.current?.abort();
    };
  }, [refreshCounts]);

  useEffect(() => {
    if (!canTriggerTools(session.role)) {
      setToolDrawerOpen(false);
    }
  }, [session.role]);

  const pollAll = useCallback(() => {
    killSwitch.refresh();
    void refreshCounts();
  }, [killSwitch.refresh, refreshCounts]);

  useVisibilityPolling(pollAll, SHELL_POLL_INTERVAL_MS, session.accessToken);

  const value = useMemo<ConsoleContextValue>(
    () => ({
      killSwitch,
      counts,
      dataVersion,
      notifyDataChanged,
      toolDrawerOpen,
      toolDrawerInitialToolKey,
      openToolDrawer,
      closeToolDrawer,
    }),
    [
      killSwitch,
      counts,
      dataVersion,
      notifyDataChanged,
      toolDrawerOpen,
      toolDrawerInitialToolKey,
      openToolDrawer,
      closeToolDrawer,
    ],
  );

  return <ConsoleContext.Provider value={value}>{children}</ConsoleContext.Provider>;
}

export function useConsole(): ConsoleContextValue {
  const ctx = useContext(ConsoleContext);
  if (!ctx) {
    throw new Error("useConsole must be used inside ConsoleProvider");
  }
  return ctx;
}
