import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Menu } from "@/components/ui/Menu";

/**
 * Component: MenuSelect; owner: H; rules: DS04, DS08, DS21, DESIGN.md component adoption.
 * Anatomy: Visible field label, full-width value trigger and portalled single-choice menu.
 * Variants: String or numeric values; optional initial dialog-focus target.
 * States: Controlled value; chosen row has a checkmark and accent ground.
 * Hit area: Shared 36px Button and menu rows.
 * Keyboard: Shared Menu owns arrows/Home/End, Enter, Escape and trigger focus return.
 * Long content: Current value truncates; complete labels remain accessible; options scroll within the viewport.
 * Theme: Shared surface, type and accent tokens; popover tier stays above dialogs.
 * Responsive: Menu follows trigger width and available viewport bounds.
 * Verification: Citation action tests and browser checks cover all choices, focus, layers and narrow reflow; AT remains separate.
 */
export function MenuSelect<V extends string | number>({ label, value, options, onChange, initialFocus = false, overlayOwner }: {
  label: string;
  value: V;
  options: readonly { value: V; label: string; marker?: ReactNode }[];
  onChange(value: V): void;
  /** Marks the trigger for FormDialog's initial-focus selection. */
  initialFocus?: boolean;
  /** Sidebar dialogs retain their portalled options and use 44px touch targets. */
  overlayOwner?: "sidebar";
}) {
  const chosen = options.find(option => option.value === value);
  return <div className="min-w-0 space-y-2">
    <div className="text-ui font-normal text-text-2">{label}</div>
    <Menu label={label} align="start" overlayOwner={overlayOwner}
      className={cn("w-[var(--radix-popover-trigger-width)] [&_[role=menuitemradio]]:h-control [&_[role=menuitemradio][aria-checked=true]]:bg-accent-soft [&_[role=menuitemradio][aria-checked=true]]:text-accent", overlayOwner === "sidebar" && "max-h-[min(20rem,var(--radix-popover-content-available-height))] min-w-0 overscroll-contain max-lg:[&_[role=menuitemradio]]:h-11")}
      items={options.map(option => ({ label: option.label, marker: option.marker, checked: option.value === value, onSelect: () => onChange(option.value) }))}>
      <Button variant="secondary" className={cn("group w-full justify-between gap-3 text-left", overlayOwner === "sidebar" && "font-normal max-lg:h-11")} aria-label={`${label}：${chosen?.label ?? ""}`}
        data-autofocus={initialFocus ? "" : undefined}>
        {chosen?.marker && <span aria-hidden="true" className="inline-flex shrink-0">{chosen.marker}</span>}
        <span className="min-w-0 flex-1 truncate">{chosen?.label ?? label}</span>
        <ChevronDown size={16} aria-hidden="true" className="shrink-0 text-text-3 transition-transform duration-fast group-data-[state=open]:rotate-180 motion-reduce:transition-none" />
      </Button>
    </Menu>
  </div>;
}
