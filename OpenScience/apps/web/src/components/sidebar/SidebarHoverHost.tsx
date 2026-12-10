import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useLocation } from "react-router";
import { Sidebar } from "./Sidebar";
import { SidebarRail } from "./SidebarRail";
import { useUiStore } from "@/lib/store";
import { isComposingKey } from "@/lib/compositionKeys";
import { SIDEBAR_PREVIEW_CLOSED, SIDEBAR_SEARCH_REQUESTED } from "@/lib/sidebarLayout";
import { sidebarCategoryForPath, type SidebarCategory } from "@/lib/sidebarNavigation";
import { cn } from "@/lib/cn";

const CLOSE_DELAY = 220;
const OWNED_OVERLAY = "[data-sidebar-overlay]";
const ACCOUNT_TRIGGER = '[data-sidebar-category="account"]';
const ACCOUNT_MENU = "[data-sidebar-account-menu]";

/**
 * Component: SidebarHoverHost; owner: H; rules: DS21, DS22 navigation.
 * Anatomy: Persistent icon rail and one retained Sidebar, including its owned portal layers.
 * Variants: Desktop category preview, compact account menu and pinned column; mobile drawer delegates to AppShell.
 * States: Pointer preview is transient and never writes the pinned preference.
 * Hit area: The rail, expanded panel and sidebar-owned portals share one hover boundary.
 * Keyboard: ArrowRight enters the preview; Escape closes it after nested menus and sidebar-owned dialogs.
 * Long content: Sidebar owns one internal scroll flow, including conversations and account.
 * Theme: Uses the rail and Sidebar semantic surfaces without additional color roles.
 * Responsive: Only desktop gets hover; the same Sidebar stays mounted across layout changes.
 * Verification: SidebarHoverHost.test.tsx; AppShell.sidebarFocus.test.tsx covers the mobile boundary.
 */
export function SidebarHoverHost({ drawerLayout, expandRef, onCollapse, compact = true, homeActive }: {
  drawerLayout: boolean;
  expandRef: RefObject<HTMLButtonElement | null>;
  onCollapse?: () => void;
  compact?: boolean;
  homeActive?: boolean;
}) {
  const { sidebarCollapsed } = useUiStore();
  const flyout = !drawerLayout && sidebarCollapsed;
  const location = useLocation();
  const [category, setCategory] = useState<SidebarCategory>(() => sidebarCategoryForPath(location.pathname));
  const [previewCategory, setPreviewCategory] = useState<SidebarCategory | null>(null);
  const previewOpen = previewCategory !== null;
  const pinnedAccountPreview = !drawerLayout && !sidebarCollapsed && previewCategory === "account";
  const activeCategory = pinnedAccountPreview ? "account" : category;
  const host = useRef<HTMLDivElement>(null);
  const pointerInside = useRef(false);
  const pointerTarget = useRef<Element | null>(null);
  const keyboardEntry = useRef(false);
  const restoringFocus = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wasOpen = useRef(false);
  const previousCategory = useRef(category);
  const clear = useCallback(() => { if (timer.current) clearTimeout(timer.current); timer.current = null; }, []);
  const close = useCallback((restoreFocus = false) => {
    clear(); setPreviewCategory(null);
    if (restoreFocus) {
      const trigger = host.current?.querySelector<HTMLButtonElement>('[data-sidebar-category][aria-expanded="true"]') ?? expandRef.current;
      restoringFocus.current = true;
      trigger?.focus({ preventScroll: true });
      restoringFocus.current = false;
    }
  }, [clear, expandRef]);
  const insidePreview = useCallback((target: Element | null) => Boolean(target && (
    target.closest(OWNED_OVERLAY) || (previewCategory === "account"
      ? target.closest(`${ACCOUNT_TRIGGER}, ${ACCOUNT_MENU}`)
      : host.current?.contains(target))
  )), [previewCategory]);
  const focusInside = useCallback(() => insidePreview(document.activeElement), [insidePreview]);
  const scheduleClose = useCallback(() => {
    clear();
    timer.current = setTimeout(() => {
      timer.current = null;
      if (document.querySelector(`${OWNED_OVERLAY} [aria-modal="true"]`)) return;
      if (!pointerInside.current && !(keyboardEntry.current && focusInside())) close(focusInside());
    }, CLOSE_DELAY);
  }, [clear, close, focusInside]);

  const reveal = useCallback((nextCategory: SidebarCategory) => {
    clear();
    // A transient account menu floats over the pinned category without replacing it.
    if (flyout || nextCategory !== "account") setCategory(nextCategory);
    setPreviewCategory(flyout || nextCategory === "account" ? nextCategory : null);
  }, [clear, flyout]);

  const openForKeyboard = useCallback((nextCategory: SidebarCategory, search = false, opener?: HTMLElement) => {
    if (search) window.dispatchEvent(new CustomEvent(SIDEBAR_SEARCH_REQUESTED, { detail: opener }));
    reveal(nextCategory);
    keyboardEntry.current = true;
    // The search dialog takes focus and returns it to the invoking control.
    if (search) return;
    requestAnimationFrame(() => {
      const scope = nextCategory === "account" ? host.current?.querySelector(ACCOUNT_MENU) : host.current?.querySelector("[data-sidebar-body]");
      const candidates = scope?.querySelectorAll<HTMLElement>("a, button, input");
      const target = [...(candidates ?? [])].find(node => !node.closest("[hidden], [inert]"));
      const body = target?.closest<HTMLElement>(`${ACCOUNT_MENU}, [data-sidebar-body]`);
      if (target && body) {
        const item = target.getBoundingClientRect();
        const viewport = body.getBoundingClientRect();
        // Reveal the destination within the sidebar only; native scrollIntoView can also move the page.
        if (item.bottom > viewport.bottom) body.scrollTop += item.bottom - viewport.bottom + 16;
        else if (item.top < viewport.top) body.scrollTop += item.top - viewport.top - 16;
      }
      target?.focus({ preventScroll: true });
    });
  }, [reveal]);

  const showCategory = useCallback((nextCategory: SidebarCategory, origin: "pointer" | "focus" | "click") => {
    if (origin === "focus" && restoringFocus.current) return;
    reveal(nextCategory);
    keyboardEntry.current = origin !== "pointer";
    if (origin === "click" && nextCategory === "recent") openForKeyboard(nextCategory, true);
  }, [reveal, openForKeyboard]);

  useEffect(() => { setCategory(sidebarCategoryForPath(location.pathname)); }, [location.pathname]);

  useEffect(() => {
    if (previousCategory.current !== activeCategory || (wasOpen.current && !previewOpen)) {
      window.dispatchEvent(new Event(SIDEBAR_PREVIEW_CLOSED));
    }
    previousCategory.current = activeCategory;
    wasOpen.current = previewOpen;
  }, [activeCategory, previewOpen]);

  useEffect(() => {
    close();
    return clear;
  }, [drawerLayout, flyout, location.key, clear, close]);

  useEffect(() => {
    if (drawerLayout) return;
    const enterPreview = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight" && !isComposingKey(event) && event.target instanceof Element) {
        const entry = event.target.closest<HTMLElement>("[data-sidebar-category]");
        if (!entry) return;
        event.preventDefault(); openForKeyboard(entry.dataset.sidebarCategory as SidebarCategory);
      }
    };
    document.addEventListener("keydown", enterPreview);
    return () => document.removeEventListener("keydown", enterPreview);
  }, [drawerLayout, openForKeyboard]);

  useEffect(() => {
    if (drawerLayout || !previewOpen) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      pointerTarget.current = target;
      if (event.type === "pointermove") keyboardEntry.current = false;
      pointerInside.current = insidePreview(target);
      if (pointerInside.current) clear(); else scheduleClose();
    };
    const onFocus = () => {
      if (focusInside()) {
        // A dialog returns focus to its opener even when the pointer remains over the page.
        // Keep that focused menu available until the next pointer movement or keyboard exit.
        keyboardEntry.current = true;
        clear();
      } else if (!pointerInside.current) scheduleClose();
    };
    const onWindowExit = (event: PointerEvent) => {
      if (event.relatedTarget) return;
      pointerInside.current = false; keyboardEntry.current = false; scheduleClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (focusInside()) keyboardEntry.current = true;
      if (event.key !== "Escape" || event.defaultPrevented || isComposingKey(event) || document.querySelector(OWNED_OVERLAY) || document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault(); close(true);
    };
    // A dismissed portal may remove the last pointed-at node without a pointerleave event.
    // Other page updates must not keep resetting the close timer during a streamed reply.
    const observer = new MutationObserver(() => {
      if (pointerTarget.current && !pointerTarget.current.isConnected) {
        pointerTarget.current = null; pointerInside.current = false; scheduleClose();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("pointerover", onPointer);
    document.addEventListener("pointermove", onPointer);
    document.addEventListener("pointerout", onWindowExit);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("keydown", onKey);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerover", onPointer);
      document.removeEventListener("pointermove", onPointer);
      document.removeEventListener("pointerout", onWindowExit);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("keydown", onKey);
      clear();
    };
  }, [drawerLayout, previewOpen, clear, close, focusInside, insidePreview, scheduleClose]);

  return <div ref={host} data-sidebar-hover-host="" className={cn(drawerLayout ? "contents" : "relative flex h-full shrink-0", compact && !drawerLayout && "[--sidebar-rail-width:3.25rem]")}
    onPointerEnter={event => { if (event.pointerType !== "touch") { pointerInside.current = true; keyboardEntry.current = false; clear(); } }}
    onPointerLeave={() => { pointerInside.current = false; if (previewOpen) scheduleClose(); }}>
    {!drawerLayout && <SidebarRail expandRef={expandRef} category={activeCategory} expanded={!sidebarCollapsed || previewOpen}
      compact={compact} homeActive={homeActive} onSearch={opener => openForKeyboard("recent", true, opener)} onCategory={showCategory} onDirect={() => close()} />}
    <Sidebar presentation={flyout ? "flyout" : "docked"} previewOpen={previewOpen} pinnedAccountPreview={pinnedAccountPreview}
      onCollapse={onCollapse}
      category={drawerLayout ? undefined : category} />
  </div>;
}
