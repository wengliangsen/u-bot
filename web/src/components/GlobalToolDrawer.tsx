import { type MouseEvent, type RefObject, useCallback, useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import type { AuthSession } from "@/api/client";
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
import { shouldCloseDrawerOnLinkClick } from "@/lib/toolTrigger";
import { usePluginsCatalog } from "@/lib/usePluginsCatalog";

interface GlobalToolDrawerProps {
  session: AuthSession;
  onAuthExpired: () => void;
  fallbackTriggerRef?: RefObject<HTMLButtonElement | null>;
}

export function GlobalToolDrawer({
  session,
  onAuthExpired,
  fallbackTriggerRef,
}: GlobalToolDrawerProps) {
  const { toolDrawerOpen, closeToolDrawer, consumeToolDrawerTrigger } = useConsole();
  const location = useLocation();
  const closingForNavigationRef = useRef(false);
  const drawerContentRef = useRef<HTMLDivElement | null>(null);
  const toolSelectRef = useRef<HTMLSelectElement | null>(null);
  const wasLoadingOnOpenRef = useRef(false);

  const { plugins, loading, loadError, reload } = usePluginsCatalog(
    session.accessToken,
    onAuthExpired,
    {
      enabled: toolDrawerOpen,
      fallbackError: "加载已验签插件清单失败",
    },
  );

  const routeKey = `${location.pathname}${location.search}`;
  const prevRouteRef = useRef(routeKey);

  useEffect(() => {
    if (toolDrawerOpen) {
      closingForNavigationRef.current = false;
    }
  }, [toolDrawerOpen]);

  useEffect(() => {
    if (prevRouteRef.current !== routeKey) {
      prevRouteRef.current = routeKey;
      if (toolDrawerOpen) {
        closingForNavigationRef.current = true;
        closeToolDrawer();
      }
    }
  }, [routeKey, toolDrawerOpen, closeToolDrawer]);

  useEffect(() => {
    if (!toolDrawerOpen) {
      wasLoadingOnOpenRef.current = false;
      return;
    }
    if (loading && plugins.length === 0) {
      wasLoadingOnOpenRef.current = true;
      return;
    }
    if (!loading && plugins.length > 0 && wasLoadingOnOpenRef.current) {
      wasLoadingOnOpenRef.current = false;
      const container = drawerContentRef.current;
      const selectEl = toolSelectRef.current;
      if (!container || !selectEl || selectEl.disabled) {
        return;
      }
      const activeEl = document.activeElement;
      if (activeEl === null || activeEl === document.body || activeEl === container) {
        selectEl.focus();
      }
    }
  }, [toolDrawerOpen, loading, plugins.length]);

  const handleNavigateClose = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (!shouldCloseDrawerOnLinkClick(event)) {
        return;
      }
      const targetUrl = new URL(event.currentTarget.href, window.location.origin);
      const targetRouteKey = `${targetUrl.pathname}${targetUrl.search}`;
      closingForNavigationRef.current = targetRouteKey !== routeKey;
      closeToolDrawer();
    },
    [closeToolDrawer, routeKey],
  );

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
        ref={drawerContentRef}
        side="right"
        size="wide"
        data-testid="global-tool-drawer"
        className="max-w-xl p-0"
        onOpenAutoFocus={(event) => {
          if (loading && plugins.length === 0) {
            event.preventDefault();
            drawerContentRef.current?.focus();
          }
        }}
        onCloseAutoFocus={(event) => {
          const capturedTrigger = consumeToolDrawerTrigger();
          if (closingForNavigationRef.current) {
            closingForNavigationRef.current = false;
            return;
          }
          const returnTarget = capturedTrigger?.isConnected
            ? capturedTrigger
            : fallbackTriggerRef?.current?.isConnected
              ? fallbackTriggerRef.current
              : null;
          if (returnTarget) {
            event.preventDefault();
            returnTarget.focus();
          }
        }}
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
              <Button variant="secondary" size="sm" onClick={() => void reload()}>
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
                  <Button variant="secondary" size="sm" onClick={() => void reload()}>
                    重试
                  </Button>
                </div>
              )}
              <ToolTriggerPanel
                session={session}
                plugins={plugins}
                onAuthExpired={onAuthExpired}
                variant="drawer"
                toolSelectRef={toolSelectRef}
                testIdPrefix="tool-drawer-"
                onNavigate={handleNavigateClose}
              />
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
