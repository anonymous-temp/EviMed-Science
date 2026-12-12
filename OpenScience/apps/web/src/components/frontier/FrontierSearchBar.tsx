import type { ReactNode } from "react";
import { ToolbarSearchField, type ToolbarSearch } from "@/components/ui/Toolbar";
import { cn } from "@/lib/cn";

/**
 * Component: FrontierSearchBar; owner: H; rules: DS21/DS22 shared search.
 * Anatomy: optional navigation control beside one shared search field.
 * Variants: optional search; the parent owns sticky placement and safety notices.
 * States: sticky placement or focus expands the mounted field without replacing its input.
 * Hit area: the shared search field and supplied navigation control keep their own targets.
 * Keyboard: shared search owns suggestions, submission, IME and the slash shortcut.
 * Long content: the field remains bounded by the available row width.
 * Theme: shared search tokens; width transition uses the base motion duration.
 * Responsive: 320px resting and up to 640px sticky/focused on desktop; fluid on phones/touch.
 * Verification: shared search tests; route integration and browser geometry are checked separately.
 */
export function FrontierSearchBar({ search, navigationControl, after, expanded = false }: {
  search?: ToolbarSearch;
  navigationControl?: ReactNode;
  after?: ReactNode;
  expanded?: boolean;
}) {
  if (!search && !navigationControl) return null;
  return (
    <div data-frontier-search-bar="" className={cn("flex min-w-0 flex-wrap gap-1.5 sm:flex-nowrap sm:gap-3", navigationControl ? "items-start sm:items-baseline" : "items-center")}>
      {navigationControl && <div className="w-full min-w-0 sm:w-auto sm:flex-1">{navigationControl}</div>}
      {search && (
        <div className={cn(
          "ml-auto min-w-0 flex-1 transition-[max-width] duration-base ease-standard motion-reduce:transition-none coarse:!max-w-full",
          navigationControl
            ? "sm:max-w-52 lg:max-w-64 sm:focus-within:max-w-sm"
            : expanded ? "sm:max-w-measure-body" : "sm:max-w-xs sm:focus-within:max-w-measure-body",
        )}>
          <ToolbarSearchField search={search} shortcut className="w-full min-w-0 sm:w-full" />
        </div>
      )}
      {after && <div className="flex shrink-0 items-center">{after}</div>}
    </div>
  );
}
