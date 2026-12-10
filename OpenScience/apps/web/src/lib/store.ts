import { create } from "zustand";
import { SIDEBAR_DRAWER_QUERY } from "@/lib/sidebarLayout";

export type Theme = "light" | "dark" | "system";

const THEME_KEY = "ai4s.theme";
const SIDEBAR_WIDTH_KEY = "ai4s.sidebar.width";
const SIDEBAR_PINNED_KEY = "ai4s.sidebar.pinned.v2";
const INSPECTOR_WIDTH_KEY = "ai4s.inspector.width";
const SINGLE_KEY_SHORTCUTS_KEY = "ai4s.shortcuts.single";

function sidebarIsDrawer(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(SIDEBAR_DRAWER_QUERY).matches;
}

/** The rail is the default; a deliberate pin in this navigation generation keeps the full column open. */
function storedSidebarCollapsed(): boolean {
  return typeof window === "undefined" || window.localStorage.getItem(SIDEBAR_PINNED_KEY) !== "1";
}

export const SIDEBAR_MIN = 184;
export const SIDEBAR_MAX = 340;
const SIDEBAR_DEFAULT = 284;

export const INSPECTOR_MIN = 360;
export const INSPECTOR_MAX = 960;
const INSPECTOR_DEFAULT = 560;

/** Persisted preference. "system" defers to the OS color scheme — the live
 *  media-query listener lives in ThemeProvider, not here. Legacy saved values
 *  ("light"/"dark") stay valid; anything else falls back to "system". */
function initialTheme(): Theme {
  if (typeof window === "undefined") return "system";
  const saved = window.localStorage.getItem(THEME_KEY);
  if (saved === "light" || saved === "dark" || saved === "system") return saved;
  return "system";
}

/** On unless this browser's reader turned it off (an absent key is the default: on). */
function initialSingleKeyShortcuts(): boolean {
  if (typeof window === "undefined") return true;
  return window.localStorage.getItem(SINGLE_KEY_SHORTCUTS_KEY) !== "0";
}

function initialSidebarWidth(): number {
  if (typeof window === "undefined") return SIDEBAR_DEFAULT;
  const saved = Number(window.localStorage.getItem(SIDEBAR_WIDTH_KEY));
  if (!Number.isFinite(saved) || saved === 0) return SIDEBAR_DEFAULT;
  return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, saved));
}

function initialInspectorWidth(): number {
  if (typeof window === "undefined") return INSPECTOR_DEFAULT;
  const saved = Number(window.localStorage.getItem(INSPECTOR_WIDTH_KEY));
  if (!Number.isFinite(saved) || saved === 0) return INSPECTOR_DEFAULT;
  return Math.min(INSPECTOR_MAX, Math.max(INSPECTOR_MIN, saved));
}

interface UiState {
  theme: Theme;
  inspectorOpen: boolean;
  /** Right-pane width in px (persisted); the pane can also be maximized to
   *  cover the whole window (session-ephemeral, reset when the pane closes). */
  inspectorWidth: number;
  inspectorMaximized: boolean;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  /**
   * Whether the shell answers to a shortcut that is a single character key
   * (`?`). WCAG 2.2 SC 2.1.4 wants such a shortcut to be turned off, remapped
   * or active only on focus; this is the switch (设置 · 外观). Chords with a
   * modifier (⌘/Ctrl+B) are not character-key shortcuts and ignore it. This
   * browser's preference, kept like the theme.
   */
  singleKeyShortcuts: boolean;
  /** One-shot text placed into the composer by another surface (e.g. the
   *  provenance Reproduce action) — consumed on the next composer render. */
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  setInspectorOpen: (open: boolean) => void;
  setInspectorWidth: (width: number) => void;
  setInspectorMaximized: (maximized: boolean) => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebar: () => void;
  /** The sidebar as the layout wants it: a drawer is closed, a column is as the reader last left it. */
  settleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
  setSingleKeyShortcuts: (on: boolean) => void;
}

export const useUiStore = create<UiState>((set, get) => ({
  theme: initialTheme(),
  inspectorOpen: true,
  sidebarCollapsed: storedSidebarCollapsed(),
  sidebarWidth: initialSidebarWidth(),
  singleKeyShortcuts: initialSingleKeyShortcuts(),
  setSingleKeyShortcuts: (singleKeyShortcuts) => {
    if (typeof window !== "undefined") window.localStorage.setItem(SINGLE_KEY_SHORTCUTS_KEY, singleKeyShortcuts ? "1" : "0");
    set({ singleKeyShortcuts });
  },
  setTheme: (theme) => {
    if (typeof window !== "undefined") window.localStorage.setItem(THEME_KEY, theme);
    set({ theme });
  },
  /** Rotates light → dark → system → light. */
  toggleTheme: () => {
    const order: Theme[] = ["light", "dark", "system"];
    const next = order[(order.indexOf(get().theme) + 1) % order.length];
    get().setTheme(next);
  },
  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  inspectorWidth: initialInspectorWidth(),
  inspectorMaximized: false,
  setInspectorWidth: (width) => {
    const inspectorWidth = Math.min(INSPECTOR_MAX, Math.max(INSPECTOR_MIN, Math.round(width)));
    if (typeof window !== "undefined")
      window.localStorage.setItem(INSPECTOR_WIDTH_KEY, String(inspectorWidth));
    set({ inspectorWidth });
  },
  setInspectorMaximized: (inspectorMaximized) => set({ inspectorMaximized }),
  // From `lg` up the sidebar is a column and its state is the reader's preference, kept for the next visit. Below it, it is a drawer
  // over the page — closed on every visit and opened and shut as the page needs — and writing that down handed a phone's closed
  // drawer to the same browser at desktop width as a closed column (live walk 2026-10-10, L-13).
  setSidebarCollapsed: (sidebarCollapsed) => {
    if (typeof window !== "undefined" && !sidebarIsDrawer())
      window.localStorage.setItem(SIDEBAR_PINNED_KEY, sidebarCollapsed ? "0" : "1");
    set({ sidebarCollapsed });
  },
  toggleSidebar: () => get().setSidebarCollapsed(!get().sidebarCollapsed),
  settleSidebar: () => set({ sidebarCollapsed: sidebarIsDrawer() || storedSidebarCollapsed() }),
  setSidebarWidth: (width) => {
    const sidebarWidth = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(width)));
    if (typeof window !== "undefined")
      window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
    set({ sidebarWidth });
  },
}));
