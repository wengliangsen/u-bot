import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import {
  type AuthSession,
  type PluginInfo,
  fetchPlugins,
  formatApiError,
} from "@/api/client";
import { useConsole } from "@/components/ConsoleContext";
import { ToolTriggerPanel } from "@/components/ToolTriggerPanel";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

interface GlobalToolDrawerProps {
  session: AuthSession;
  onAuthExpired: () => void;
}

export function GlobalToolDrawer({ session, onAuthExpired }: GlobalToolDrawerProps) {
  const { toolDrawerOpen, toolDrawerInitialToolKey, closeToolDrawer } = useConsole();
  const location = useLocation();

  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const onAuthExpiredRef = useRef(onAuthExpired);

  useEffect(() => {
    onAuthExpiredRef.current = onAuthExpired;
  }, [onAuthExpired]);

  const routeKey = `${location.pathname}${location.search}`;
  const prevRouteRef = useRef(routeKey);

  useEffect(() => {
    if (prevRouteRef.current !== routeKey) {
      prevRouteRef.current = routeKey;
      if (toolDrawerOpen) {
        closeToolDrawer();
      }
    }
  }, [routeKey, toolDrawerOpen, closeToolDrawer]);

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
      const msg = formatApiError(err, onAuthExpiredRef.current, "加载已验签插件清单失败");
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
    setPlugins([]);
    setLoadError(null);
  }, [session.accessToken]);

  useEffect(() => {
    if (!toolDrawerOpen) {
      abortRef.current?.abort();
      return;
    }
    void loadPlugins();
    return () => {
      abortRef.current?.abort();
    };
  }, [toolDrawerOpen, loadPlugins]);

  return (
    <Sheet
      open={toolDrawerOpen}
      onOpenChange={(open) => {
        if (!open) {
          closeToolDrawer();
        }
      }}
    >
      <SheetContent
        side="right"
        size="wide"
        data-testid="global-tool-drawer"
        className="max-w-xl p-0"
      >
        <SheetHeader className="shrink-0">
          <SheetTitle>触发工具测试</SheetTitle>
          <SheetDescription>
            选择经 PluginHost 白名单验签的插件工具并提交 ActionIntent，实时验证策略直通与人工审批闭环。
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {loading && plugins.length === 0 ? (
            <div className="flex items-center justify-center gap-2 rounded-md border border-ds-hairline bg-ds-surface-subtle py-10 text-xs text-ds-ink-faint">
              <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
              <span>正在加载已验签插件清单...</span>
            </div>
          ) : loadError && plugins.length === 0 ? (
            <div
              role="alert"
              className="space-y-3 rounded-md border border-danger-border bg-danger-soft p-4 text-xs text-danger-text"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
                <span className="min-w-0 break-words">{loadError}</span>
              </div>
              <Button variant="secondary" size="sm" onClick={() => void loadPlugins()}>
                <RefreshCw className="size-3.5" aria-hidden="true" />
                重试加载
              </Button>
            </div>
          ) : (
            <>
              {loadError && (
                <div
                  role="alert"
                  className="mb-4 flex items-center justify-between gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-text"
                >
                  <span className="min-w-0 break-words">刷新插件清单失败：{loadError}</span>
                  <Button variant="secondary" size="sm" onClick={() => void loadPlugins()}>
                    重试
                  </Button>
                </div>
              )}
              <ToolTriggerPanel
                session={session}
                plugins={plugins}
                onAuthExpired={onAuthExpired}
                variant="drawer"
                selectedToolKey={toolDrawerInitialToolKey ?? undefined}
                testIdPrefix="tool-drawer-"
                onNavigate={closeToolDrawer}
              />
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
