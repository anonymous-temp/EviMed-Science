import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import type { FrontierItem } from "@/lib/frontierClient";
import type { ToolbarSearch } from "@/components/ui/Toolbar";
import { cn } from "@/lib/cn";
import { FrontierSearchBar } from "./FrontierSearchBar";
import { SafetyStrip, type SafetyAlerts } from "./SafetyStrip";

/**
 * Component: FrontierStickyHeader; owner: H; rules: DS12/DS22.
 * Anatomy: Persistent search, then either the full safety strip or its inline condensed entry.
 * Variants: The shell owns `stuck`; absent alerts reserve no space.
 * States: A 200ms height/fade transition condenses the strip while preserving its disclosure state.
 * Keyboard: The hidden full strip is inert; the condensed entry opens the same notices in a popover.
 * Long content: The safety list is bounded; search keeps its existing input and handlers.
 * Theme: Shared rounded safety surfaces without an added header rule or shadow.
 * Responsive: Phone safety entries show their icon/count; reduced motion skips transitions.
 * Verification: FrontierPage tests and composed browser scroll/focus checks.
 */
export function FrontierStickyHeader({ stuck, search, navigationControl, alerts, trailing, onRetry, onOpened }: {
  stuck: boolean;
  search?: ToolbarSearch;
  navigationControl?: ReactNode;
  alerts?: SafetyAlerts;
  trailing?: ReactNode;
  onRetry: () => void;
  onOpened: (item: FrontierItem) => void;
}) {
  const hasSafety = alerts === "failed" || (Array.isArray(alerts) && alerts.length > 0);
  const root = useRef<HTMLDivElement>(null);
  const previous = useRef(stuck);
  const focused = useRef<"full" | "compact" | null>(null);
  useEffect(() => {
    const remember = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      focused.current = target.closest("[data-frontier-safety-popover], [data-safety-compact]") ? "compact"
        : root.current?.querySelector("[data-safety-full]")?.contains(target) ? "full" : null;
    };
    document.addEventListener("focusin", remember);
    document.addEventListener("pointerdown", remember);
    return () => { document.removeEventListener("focusin", remember); document.removeEventListener("pointerdown", remember); };
  }, []);
  useLayoutEffect(() => {
    if (previous.current === stuck) return;
    previous.current = stuck;
    if (focused.current !== (stuck ? "full" : "compact")) return;
    const branch = root.current?.querySelector(stuck ? "[data-safety-compact]" : "[data-safety-full]");
    branch?.querySelector<HTMLElement>("button, a[href]")?.focus({ preventScroll: true });
  }, [stuck]);
  return <div ref={root} data-frontier-sticky-header="">
    <FrontierSearchBar expanded={stuck} search={search} navigationControl={navigationControl} after={<>
      {hasSafety && <div data-safety-compact="" aria-hidden={!stuck} inert={!stuck} className={cn("shrink-0 origin-left transition-[max-width,opacity,transform] duration-base ease-standard motion-reduce:transition-none", stuck ? "max-w-64 scale-100 overflow-visible opacity-100" : "max-w-0 scale-90 overflow-hidden opacity-0")}>
        {stuck && <SafetyStrip compact alerts={alerts!} onRetry={onRetry} onOpened={onOpened} />}
      </div>}
      {trailing}
    </>} />
    {hasSafety && <div data-safety-full="" aria-hidden={stuck} inert={stuck} className={cn("grid transition-[grid-template-rows,opacity,margin-top] duration-base ease-standard motion-reduce:transition-none", stuck ? "mt-0 grid-rows-[0fr] opacity-0" : "mt-3 grid-rows-[1fr] opacity-100")}>
      <div className="min-h-0 overflow-hidden"><div data-frontier-list="safety"><SafetyStrip alerts={alerts!} onRetry={onRetry} onOpened={onOpened} /></div></div>
    </div>}
  </div>;
}
