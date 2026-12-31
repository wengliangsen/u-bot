import { type Ref, useCallback, useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import {
  Blocks,
  BookOpen,
  ChevronRight,
  LayoutDashboard,
  type LucideIcon,
  Menu,
  ScrollText,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import type { AuthSession } from "@/api/client";
import {
  ConsoleProvider,
  type SidebarCounts,
  useConsole,
} from "@/components/ConsoleContext";
import { GlobalToolDrawer } from "@/components/GlobalToolDrawer";
import {
  KillSwitchAlertBanner,
  KillSwitchConfirmDialog,
  KillSwitchSidebarCard,
} from "@/components/KillSwitchControl";
import { ActorMenu, PaletteSwitcher } from "@/components/TopbarMenus";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { canTriggerTools } from "@/lib/toolTrigger";
import { cn } from "@/lib/utils";

const DESKTOP_MEDIA_QUERY = "(min-width: 769px)";

interface NavItemConfig {
  to: string;
  label: string;
  icon: LucideIcon;
  countKey?: keyof SidebarCounts;
  highlightPositive?: boolean;
}

interface NavGroupConfig {
  id: string;
  label: string;
  items: readonly NavItemConfig[];
}

const CONSOLE_NAV_GROUPS: readonly NavGroupConfig[] = [
  {
    id: "core",
    label: "核心视图",
    items: [
      { to: "/overview", label: "运行总览", icon: LayoutDashboard },
      {
        to: "/approvals",
        label: "审批中心",
        icon: ShieldCheck,
        countKey: "pendingApprovals",
        highlightPositive: true,
      },
      { to: "/audit-traces", label: "审计回放", icon: ScrollText },
    ],
  },
  {
    id: "assets",
    label: "资产与能力",
    items: [
      {
        to: "/plugins",
        label: "插件中心",
        icon: Blocks,
        countKey: "verifiedPlugins",
      },
      {
        to: "/skills",
        label: "技能库",
        icon: BookOpen,
        countKey: "indexedSkills",
      },
    ],
  },
] as const;

function resolveBreadcrumb(pathname: string): { groupLabel: string; pageLabel: string } {
  for (const group of CONSOLE_NAV_GROUPS) {
    for (const item of group.items) {
      if (pathname === item.to || pathname.startsWith(`${item.to}/`)) {
        return { groupLabel: group.label, pageLabel: item.label };
      }
    }
  }
  return { groupLabel: "控制台", pageLabel: "运维工作台" };
}

function useIsDesktopViewport(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return true;
    }
    return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia(DESKTOP_MEDIA_QUERY);
    setIsDesktop(mq.matches);
    const handleChange = (event: MediaQueryListEvent) => {
      setIsDesktop(event.matches);
    };
    mq.addEventListener("change", handleChange);
    return () => {
      mq.removeEventListener("change", handleChange);
    };
  }, []);

  return isDesktop;
}

interface SidebarBodyProps {
  inSheet?: boolean;
  onNavigate?: () => void;
  onRequestKillSwitchToggle?: (targetActive: boolean) => void;
  toggleButtonRef?: Ref<HTMLButtonElement>;
}

function SidebarBrand({ inSheet = false }: { inSheet?: boolean }) {
  return (
    <div
      className={cn(
        "flex h-[46px] shrink-0 items-center justify-between border-b border-ds-hairline px-4",
        inSheet && "pr-12",
      )}
    >
      <div className="flex items-center gap-2">
        <span
          className="size-2.5 shrink-0 rounded-sm bg-brand transition-colors"
          aria-hidden="true"
        />
        <span className="text-sm font-display font-semibold tracking-tight text-ds-ink">u-bot</span>
        <span className="rounded bg-brand-soft px-1.5 py-0.5 text-[10px] font-semibold leading-none text-brand-soft-text transition-colors">
          M0
        </span>
      </div>
      {!inSheet && <span className="text-[10px] font-medium text-ds-ink-faint">Ops Core</span>}
    </div>
  );
}

function SidebarBody({
  inSheet = false,
  onNavigate,
  onRequestKillSwitchToggle,
  toggleButtonRef,
}: SidebarBodyProps) {
  const { killSwitch, counts } = useConsole();

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-ds-surface">
      <SidebarBrand inSheet={inSheet} />
      <nav aria-label="主导航" className="min-h-0 flex-1 space-y-5 overflow-y-auto px-2.5 py-3">
        {CONSOLE_NAV_GROUPS.map((group) => (
          <div key={group.id}>
            <div className="mb-1.5 px-2.5 text-[11px] font-semibold tracking-wide text-ds-ink-faint">
              {group.label}
            </div>
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const count = item.countKey ? counts[item.countKey] : undefined;
                return (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      onClick={onNavigate}
                      className={({ isActive }) =>
                        cn(
                          "group relative flex items-center justify-between gap-2 rounded-md px-2.5 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface",
                          isActive
                            ? "bg-brand-soft font-medium text-brand-soft-text"
                            : "text-ds-ink-secondary hover:bg-ds-surface-subtle hover:text-ds-ink",
                        )
                      }
                    >
                      {({ isActive }) => (
                        <>
                          {isActive && (
                            <span
                              className="absolute inset-y-1.5 left-0 w-0.5 rounded-r bg-brand"
                              aria-hidden="true"
                            />
                          )}
                          <span className="flex min-w-0 items-center gap-2">
                            <Icon
                              className={cn(
                                "size-4 shrink-0",
                                isActive
                                  ? "text-brand-soft-text"
                                  : "text-ds-ink-faint group-hover:text-ds-ink-secondary",
                              )}
                              aria-hidden="true"
                            />
                            <span className="truncate">{item.label}</span>
                          </span>
                          {item.countKey && (
                            <span
                              data-testid={`nav-count-${item.countKey}`}
                              className={cn(
                                "inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none tabular-nums",
                                count !== null &&
                                  count !== undefined &&
                                  count > 0 &&
                                  item.highlightPositive
                                  ? "border border-caution-border bg-caution-soft text-caution-text"
                                  : isActive
                                    ? "bg-white/75 text-brand-soft-text"
                                    : "bg-ds-surface-muted text-ds-ink-secondary",
                              )}
                            >
                              {count ?? "—"}
                            </span>
                          )}
                        </>
                      )}
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="mt-auto shrink-0 border-t border-ds-hairline p-3">
        <KillSwitchSidebarCard
          ks={killSwitch}
          onRequestToggle={onRequestKillSwitchToggle}
          toggleButtonRef={toggleButtonRef}
        />
      </div>
    </div>
  );
}

interface LayoutProps {
  session: AuthSession;
  onLogout: () => void;
}

function ConsoleShell({ session, onLogout }: LayoutProps) {
  const { killSwitch, toolDrawerOpen, openToolDrawer } = useConsole();
  const location = useLocation();
  const isDesktop = useIsDesktopViewport();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const mobileTriggerRef = useRef<HTMLButtonElement | null>(null);
  const sidebarToggleRef = useRef<HTMLButtonElement | null>(null);
  const toolTriggerRef = useRef<HTMLButtonElement | null>(null);
  const suppressSheetAutoFocusRef = useRef(false);
  const openedDialogFromSheetRef = useRef(false);
  const openDialogRafRef = useRef<number | null>(null);

  const breadcrumb = resolveBreadcrumb(location.pathname);
  const isViewer = !canTriggerTools(session.role);
  const isFullBleed =
    location.pathname === "/overview" ||
    location.pathname === "/approvals" ||
    location.pathname === "/audit-traces" ||
    location.pathname === "/skills" ||
    location.pathname === "/plugins";

  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (isDesktop) {
      setMobileNavOpen(false);
    }
  }, [isDesktop]);

  useEffect(() => {
    return () => {
      if (openDialogRafRef.current !== null) {
        window.cancelAnimationFrame(openDialogRafRef.current);
      }
    };
  }, []);

  const handleMobileKillSwitchRequest = useCallback(
    (targetActive: boolean) => {
      suppressSheetAutoFocusRef.current = true;
      openedDialogFromSheetRef.current = true;
      setMobileNavOpen(false);
      if (openDialogRafRef.current !== null) {
        window.cancelAnimationFrame(openDialogRafRef.current);
      }
      openDialogRafRef.current = window.requestAnimationFrame(() => {
        openDialogRafRef.current = null;
        killSwitch.openModal(targetActive);
      });
    },
    [killSwitch.openModal],
  );

  const handleDialogCloseFallbackFocus = useCallback(() => {
    const getDesktopSidebarToggle = () => {
      if (sidebarToggleRef.current?.isConnected) {
        return sidebarToggleRef.current;
      }
      const queried = document.querySelector<HTMLElement>(
        '[data-testid="kill-switch-card"] button',
      );
      return queried?.isConnected ? queried : null;
    };

    const capturedTrigger = killSwitch.consumeLastTrigger();

    if (openedDialogFromSheetRef.current) {
      openedDialogFromSheetRef.current = false;
      if (mobileTriggerRef.current?.isConnected) {
        return mobileTriggerRef.current;
      }
      return getDesktopSidebarToggle();
    }

    if (capturedTrigger?.isConnected) {
      return capturedTrigger;
    }

    return (
      getDesktopSidebarToggle() ??
      (mobileTriggerRef.current?.isConnected ? mobileTriggerRef.current : null)
    );
  }, [killSwitch.consumeLastTrigger]);

  return (
    <div className="flex min-h-screen w-full overflow-x-clip bg-ds-bg text-ds-ink">
      {/* Desktop single-column 216px sidebar (>768px) */}
      {isDesktop && (
        <aside
          aria-label="侧边导航栏"
          className="sticky top-0 flex h-dvh w-[216px] shrink-0 flex-col self-start border-r border-ds-hairline bg-ds-surface"
        >
          <SidebarBody toggleButtonRef={sidebarToggleRef} />
        </aside>
      )}

      {/* Mobile navigation drawer (<=768px) */}
      {!isDesktop && (
        <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
          <SheetContent
            side="left"
            className="w-[260px] max-w-[85vw] p-0"
            onCloseAutoFocus={(event) => {
              if (suppressSheetAutoFocusRef.current) {
                suppressSheetAutoFocusRef.current = false;
                event.preventDefault();
              }
            }}
          >
            <SheetHeader className="sr-only">
              <SheetTitle>导航菜单</SheetTitle>
              <SheetDescription>切换控制台视图或查看 KillSwitch 状态</SheetDescription>
            </SheetHeader>
            <SidebarBody
              inSheet
              onNavigate={() => setMobileNavOpen(false)}
              onRequestKillSwitchToggle={handleMobileKillSwitchRequest}
            />
          </SheetContent>
        </Sheet>
      )}

      <div className={cn("flex min-w-0 flex-1 flex-col", isFullBleed && "overview-fit:min-h-dvh overview-fit:min-h-0")}>
        <div className="sticky top-0 z-30 shrink-0">
          <header className="flex h-[46px] shrink-0 items-center justify-between gap-2 border-b border-ds-hairline bg-ds-surface px-3 sm:px-4">
            <div className="flex min-w-0 items-center gap-2">
              {!isDesktop && (
                <Button
                  ref={mobileTriggerRef}
                  variant="ghost"
                  size="icon"
                  aria-label="打开导航菜单"
                  aria-expanded={mobileNavOpen}
                  data-testid="mobile-nav-trigger"
                  onClick={() => setMobileNavOpen(true)}
                >
                  <Menu className="size-4" aria-hidden="true" />
                </Button>
              )}

              <nav aria-label="面包屑" className="flex min-w-0 items-center gap-1 text-xs">
                <span className="hidden shrink-0 whitespace-nowrap font-medium text-ds-ink-faint md:inline">
                  u-bot
                </span>
                <ChevronRight
                  className="hidden size-3.5 shrink-0 text-ds-ink-faint md:inline"
                  aria-hidden="true"
                />
                <span className="hidden truncate text-ds-ink-faint lg:inline">
                  {breadcrumb.groupLabel}
                </span>
                <ChevronRight
                  className="hidden size-3.5 shrink-0 text-ds-ink-faint lg:inline"
                  aria-hidden="true"
                />
                <span className="truncate font-semibold text-ds-ink">{breadcrumb.pageLabel}</span>
              </nav>
            </div>

            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              <PaletteSwitcher />

              <span
                className="inline-flex"
                title={
                  isViewer
                    ? "当前角色为 viewer（只读），不可触发工具测试"
                    : "打开右侧抽屉触发工具测试"
                }
              >
                <Button
                  ref={toolTriggerRef}
                  variant="primary"
                  size="sm"
                  disabled={isViewer}
                  data-testid="global-tool-trigger"
                  aria-haspopup="dialog"
                  aria-expanded={toolDrawerOpen}
                  aria-label={
                    isViewer ? "触发工具测试（viewer 只读角色已禁用）" : "触发工具测试"
                  }
                  onClick={openToolDrawer}
                  className="px-2 lg:px-2.5"
                >
                  <Terminal className="size-3.5" aria-hidden="true" />
                  <span className="hidden lg:inline">
                    {isViewer ? "触发工具测试（只读）" : "触发工具测试"}
                  </span>
                </Button>
              </span>

              <ActorMenu session={session} onLogout={onLogout} />
            </div>
          </header>

          <KillSwitchAlertBanner ks={killSwitch} />
        </div>

        <KillSwitchConfirmDialog
          ks={killSwitch}
          onCloseFallbackFocus={handleDialogCloseFallbackFocus}
        />

        <GlobalToolDrawer
          session={session}
          onAuthExpired={onLogout}
          fallbackTriggerRef={toolTriggerRef}
        />

        <main
          className={cn(
            "flex min-w-0 flex-1 flex-col",
            isFullBleed ? "bg-ds-surface-subtle overview-fit:min-h-0" : "p-4 sm:p-6",
          )}
        >
          <div
            className={cn(
              "flex w-full min-w-0 flex-1 flex-col",
              isFullBleed ? "overview-fit:min-h-0" : "mx-auto max-w-[1160px]",
            )}
          >
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}

export function Layout({ session, onLogout }: LayoutProps) {
  return (
    <ConsoleProvider session={session} onLogout={onLogout}>
      <ConsoleShell session={session} onLogout={onLogout} />
    </ConsoleProvider>
  );
}
