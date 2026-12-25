import { type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, LogOut, User } from "lucide-react";
import type { ActorRole, AuthSession } from "@/api/client";
import { Badge } from "@/components/ui/badge";
import {
  PALETTE_OPTIONS,
  type PaletteId,
  applyPalette,
  getActivePalette,
} from "@/lib/palette";
import { cn } from "@/lib/utils";

const MENU_ITEM_SELECTOR = '[role="menuitem"]:not([disabled]), [role="menuitemradio"]:not([disabled])';

function useDropdownMenu() {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const close = useCallback((options?: { returnFocus?: boolean }) => {
    setOpen(false);
    if (options?.returnFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }

    const menuEl = menuRef.current;
    if (menuEl) {
      const checkedItem = menuEl.querySelector<HTMLElement>(
        '[role="menuitemradio"][aria-checked="true"]',
      );
      const firstItem = menuEl.querySelector<HTMLElement>(MENU_ITEM_SELECTOR);
      (checkedItem ?? firstItem)?.focus();
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        close({ returnFocus: false });
      }
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close({ returnFocus: true });
      } else if (event.key === "Tab") {
        // Restore focus to the trigger synchronously before letting native Tab advance.
        triggerRef.current?.focus();
        setOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, close]);

  const handleMenuKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      return;
    }
    const menuEl = menuRef.current;
    if (!menuEl) {
      return;
    }
    const items = Array.from(menuEl.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR));
    if (items.length === 0) {
      return;
    }
    event.preventDefault();

    const currentIndex = items.findIndex((item) => item === document.activeElement);
    if (event.key === "Home") {
      items[0]?.focus();
      return;
    }
    if (event.key === "End") {
      items[items.length - 1]?.focus();
      return;
    }
    const step = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex =
      currentIndex === -1 ? 0 : (currentIndex + step + items.length) % items.length;
    items[nextIndex]?.focus();
  }, []);

  const handleTriggerKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key === "ArrowDown" && !open) {
        event.preventDefault();
        setOpen(true);
      }
    },
    [open],
  );

  return {
    open,
    setOpen,
    menuId,
    containerRef,
    triggerRef,
    menuRef,
    close,
    handleMenuKeyDown,
    handleTriggerKeyDown,
  };
}

export function PaletteSwitcher() {
  const [activePalette, setActivePalette] = useState<PaletteId>(() => getActivePalette());
  const {
    open,
    setOpen,
    menuId,
    containerRef,
    triggerRef,
    menuRef,
    close,
    handleMenuKeyDown,
    handleTriggerKeyDown,
  } = useDropdownMenu();

  const currentOption =
    PALETTE_OPTIONS.find((item) => item.id === activePalette) ?? PALETTE_OPTIONS[0];

  function handleSelect(paletteId: PaletteId) {
    const resolved = applyPalette(paletteId);
    setActivePalette(resolved);
    close({ returnFocus: true });
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        data-testid="palette-switcher-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`切换主题色板，当前为 ${currentOption.name}`}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={handleTriggerKeyDown}
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-ds-hairline-strong bg-ds-surface px-2.5 text-xs font-medium text-ds-ink transition-colors cursor-pointer hover:bg-ds-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface"
      >
        <span className="inline-flex items-center -space-x-1" aria-hidden="true">
          <span
            className="size-3 rounded-full border border-white"
            style={{ backgroundColor: currentOption.brand }}
          />
          <span
            className="size-3 rounded-full border border-white"
            style={{ backgroundColor: currentOption.secondary }}
          />
        </span>
        <span className="hidden lg:inline">{currentOption.name}</span>
        <ChevronDown className="size-3.5 text-ds-ink-faint" aria-hidden="true" />
      </button>

      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="选择品牌色板"
          onKeyDown={handleMenuKeyDown}
          className="fixed right-3 top-[52px] z-40 w-56 max-w-[calc(100vw-1.5rem)] rounded-lg border border-ds-hairline bg-ds-surface p-1.5 shadow-lg sm:absolute sm:right-0 sm:top-full sm:mt-1.5"
        >
          <div className="px-2 py-1 text-[11px] font-medium text-ds-ink-faint">
            品牌色板（持久化至本地）
          </div>
          {PALETTE_OPTIONS.map((option) => {
            const checked = option.id === activePalette;
            return (
              <button
                key={option.id}
                type="button"
                role="menuitemradio"
                tabIndex={-1}
                aria-checked={checked}
                data-palette-option={option.id}
                onClick={() => handleSelect(option.id)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--brand-ring)]",
                  checked
                    ? "bg-brand-soft font-medium text-brand-soft-text"
                    : "text-ds-ink hover:bg-ds-surface-subtle",
                )}
              >
                <span className="flex items-center gap-2">
                  <span className="inline-flex items-center -space-x-1" aria-hidden="true">
                    <span
                      className="size-3.5 rounded-full border border-white"
                      style={{ backgroundColor: option.brand }}
                    />
                    <span
                      className="size-3.5 rounded-full border border-white"
                      style={{ backgroundColor: option.secondary }}
                    />
                  </span>
                  <span>{option.name}</span>
                </span>
                {checked && <Check className="size-3.5 shrink-0" aria-hidden="true" />}
              </button>
            );
          })}
          <div role="separator" className="my-1.5 h-px bg-ds-hairline" />
          <div className="flex items-center gap-1.5 px-2 py-1 text-[11px] text-ds-ink-faint">
            <span className="size-2 rounded-full bg-danger" aria-hidden="true" />
            <span>故障红 #DC2626 全主题锁定</span>
          </div>
        </div>
      )}
    </div>
  );
}

function roleBadgeVariant(role: ActorRole): "brand" | "neutral" | "outline" {
  if (role === "admin") {
    return "brand";
  }
  if (role === "operator") {
    return "neutral";
  }
  return "outline";
}

interface ActorMenuProps {
  session: AuthSession;
  onLogout: () => void;
}

export function ActorMenu({ session, onLogout }: ActorMenuProps) {
  const actorInfoId = useId();
  const {
    open,
    setOpen,
    menuId,
    containerRef,
    triggerRef,
    menuRef,
    close,
    handleMenuKeyDown,
    handleTriggerKeyDown,
  } = useDropdownMenu();

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        data-testid="actor-pill"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`主体身份菜单：${session.actorId}（${session.role}）`}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={handleTriggerKeyDown}
        className="inline-flex h-8 max-w-[100px] items-center gap-1.5 rounded-full border border-ds-hairline-strong bg-ds-surface pl-2 pr-2.5 text-xs font-medium text-ds-ink transition-colors cursor-pointer hover:bg-ds-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface sm:max-w-[140px] lg:max-w-[180px]"
      >
        <span
          className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-brand-soft text-brand-soft-text"
          aria-hidden="true"
        >
          <User className="size-3" />
        </span>
        <span className="truncate">{session.username}</span>
        <span className="hidden rounded bg-ds-surface-muted px-1.5 py-0.5 text-[10px] font-semibold text-ds-ink-secondary lg:inline">
          {session.role}
        </span>
        <ChevronDown className="size-3.5 shrink-0 text-ds-ink-faint" aria-hidden="true" />
      </button>

      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="当前主体身份信息"
          aria-describedby={actorInfoId}
          onKeyDown={handleMenuKeyDown}
          className="absolute right-0 top-full z-40 mt-1.5 w-72 max-w-[calc(100vw-1.5rem)] rounded-lg border border-ds-hairline bg-ds-surface p-2 shadow-lg"
        >
          <div id={actorInfoId} className="space-y-2 rounded-md bg-ds-surface-subtle p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-ds-ink-faint">当前 Actor 标识</span>
              <Badge variant={roleBadgeVariant(session.role)}>{session.role}</Badge>
            </div>
            <code
              data-testid="actor-menu-full-id"
              className="block break-all rounded border border-ds-hairline bg-ds-surface px-2 py-1 text-xs text-ds-ink select-all"
            >
              {session.actorId}
            </code>
            <div className="text-[11px] text-ds-ink-faint">
              登录用户：
              <span className="font-medium text-ds-ink-secondary">{session.username}</span>
            </div>
          </div>

          <div role="separator" className="my-2 h-px bg-ds-hairline" />

          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              close({ returnFocus: false });
              onLogout();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-danger transition-colors cursor-pointer hover:bg-danger-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-danger/35"
          >
            <LogOut className="size-3.5 shrink-0" aria-hidden="true" />
            退出登录
          </button>
        </div>
      )}
    </div>
  );
}
