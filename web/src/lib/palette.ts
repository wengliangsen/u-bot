export const PALETTE_STORAGE_KEY = "ubot.palette";

export const PALETTE_IDS = ["emerald", "dragon", "fig", "lemon"] as const;

export type PaletteId = (typeof PALETTE_IDS)[number];

export const DEFAULT_PALETTE: PaletteId = "emerald";

export interface PaletteOption {
  id: PaletteId;
  name: string;
  brand: string;
  secondary: string;
  ctaBg: string;
}

export const PALETTE_OPTIONS: readonly PaletteOption[] = [
  {
    id: "emerald",
    name: "翡翠绿",
    brand: "#22C55E",
    secondary: "#F59E0B",
    ctaBg: "#16A34A",
  },
  {
    id: "dragon",
    name: "火龙果 + 绣球蓝",
    brand: "#7088C0",
    secondary: "#D94C86",
    ctaBg: "#455D96",
  },
  {
    id: "fig",
    name: "无花果 + 海蓝青",
    brand: "#3FC2C4",
    secondary: "#8C566B",
    ctaBg: "#5E3545",
  },
  {
    id: "lemon",
    name: "柠檬黄 + 钴蓝",
    brand: "#22579A",
    secondary: "#EEC643",
    ctaBg: "#22579A",
  },
] as const;

export function isPaletteId(value: unknown): value is PaletteId {
  return typeof value === "string" && (PALETTE_IDS as readonly string[]).includes(value);
}

export function resolvePalette(value: unknown): PaletteId {
  return isPaletteId(value) ? value : DEFAULT_PALETTE;
}

export function readStoredPalette(): PaletteId {
  if (typeof window === "undefined") {
    return DEFAULT_PALETTE;
  }
  try {
    return resolvePalette(window.localStorage.getItem(PALETTE_STORAGE_KEY));
  } catch {
    return DEFAULT_PALETTE;
  }
}

export function getActivePalette(): PaletteId {
  if (typeof document === "undefined") {
    return DEFAULT_PALETTE;
  }
  return resolvePalette(document.documentElement.dataset.palette);
}

export function applyPalette(
  palette: PaletteId,
  options?: { persist?: boolean },
): PaletteId {
  const resolved = resolvePalette(palette);
  if (typeof document !== "undefined" && document.documentElement.dataset.palette !== resolved) {
    document.documentElement.dataset.palette = resolved;
  }
  if (options?.persist !== false && typeof window !== "undefined") {
    try {
      window.localStorage.setItem(PALETTE_STORAGE_KEY, resolved);
    } catch {
      // Ignore storage quota or restricted-mode errors; DOM theme still updates.
    }
  }
  return resolved;
}

export function initPalette(): PaletteId {
  const stored = readStoredPalette();
  return applyPalette(stored, { persist: false });
}
