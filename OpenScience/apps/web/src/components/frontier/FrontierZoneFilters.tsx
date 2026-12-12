import { useId, useRef, useState, type KeyboardEvent } from "react";
import { useLocation } from "react-router";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/Button";
import type { FilterOption } from "@/components/ui/FilterChips";
import { navItemClasses } from "@/components/ui/NavItem";
import { cn } from "@/lib/cn";

export type FrontierZoneFilter = {
  label: string;
  options: readonly FilterOption[];
  value: string;
  onChange: (value: string) => void;
  resetValue?: string;
};

/** Move focus between choices without changing the staged ranking. */
function focusOption(event: KeyboardEvent<HTMLButtonElement>) {
  const options = Array.from(event.currentTarget.parentElement?.querySelectorAll("button") ?? []);
  const index = options.indexOf(event.currentTarget);
  let next: number;
  switch (event.key) {
    case "ArrowDown": next = (index + 1) % options.length; break;
    case "ArrowUp": next = (index + options.length - 1) % options.length; break;
    case "Home": next = 0; break;
    case "End": next = options.length - 1; break;
    default: return;
  }
  event.preventDefault();
  options[next]?.focus();
}

/** The top navigation opens its filter choices below the trigger. */
export function FrontierZoneFilters({ filter, onNavigate }: { filter: FrontierZoneFilter; onNavigate?: () => void }) {
  const titleId = useId();
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const selectedOption = useRef<HTMLButtonElement>(null);
  const { search } = useLocation();
  const [open, setOpen] = useState(false);
  const drawer = trigger?.closest<HTMLElement>('[role="dialog"]') ?? null;
  const [draft, setDraft] = useState<{ search: string; value: string } | null>(null);
  const value = draft?.search === search ? draft.value : filter.value;
  const { resetValue } = filter;
  const hasMarkers = filter.options.some(option => option.marker);

  function changeOpen(next: boolean) {
    setDraft(null);
    setOpen(next);
  }

  function apply(next: string) {
    filter.onChange(next);
    changeOpen(false);
    onNavigate?.();
  }

  return <Popover.Root open={open} onOpenChange={changeOpen}>
    <Popover.Trigger asChild>
      <button ref={setTrigger} type="button"
        className={navItemClasses({ variant: "page", className: "frontier-filter-pill w-auto px-3.5 data-[state=open]:bg-home-hover data-[state=open]:text-text" })}>
        <SlidersHorizontal size={16} aria-hidden="true" className="text-text-3" />
        <span className="min-w-0 flex-1">分类筛选</span>
        <ChevronDown size={16} aria-hidden="true" className="text-text-3" />
      </button>
    </Popover.Trigger>
    {resetValue !== undefined && filter.value !== resetValue && !open && (
      <Button variant="text" aria-label="重置筛选" onClick={() => {
        trigger?.focus({ preventScroll: true });
        apply(resetValue);
      }}>重置</Button>
    )}
    <Popover.Portal container={drawer}>
      <Popover.Content side="bottom" align="start" sideOffset={6} collisionPadding={8}
        hideWhenDetached aria-labelledby={titleId}
        onEscapeKeyDown={event => event.stopPropagation()}
        onOpenAutoFocus={event => {
          if (!selectedOption.current) return;
          event.preventDefault();
          selectedOption.current.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={event => {
          if (trigger?.closest("[inert]")) event.preventDefault();
        }}
        className="z-popover flex max-h-[var(--radix-popover-content-available-height)] w-56 max-w-[var(--radix-popover-content-available-width)] flex-col overflow-hidden rounded-panel border border-home-edge bg-surface p-1.5 shadow-e2 outline-none animate-menu-in motion-reduce:animate-none">
        <h3 id={titleId} className="shrink-0 px-2.5 pb-1 pt-1.5 text-compact text-text-3">{filter.label}</h3>
        <div role="group" aria-labelledby={titleId} className="min-h-0 space-y-0.5 overflow-y-auto overscroll-contain">
          {filter.options.map(option => {
            const selected = option.value === value;
            return <button key={option.value} ref={selected ? selectedOption : undefined} type="button"
              aria-pressed={selected} onKeyDown={focusOption}
              onClick={() => resetValue === undefined ? apply(option.value) : setDraft({ search, value: option.value })}
              className={navItemClasses({ variant: "page", className: cn(
                "px-2.5 text-text focus-visible:bg-home-hover focus-visible:outline-offset-[-2px]",
                selected && "bg-surface-1",
              ) })}>
              {hasMarkers && <span aria-hidden="true" className="grid size-4 shrink-0 place-items-center">{option.marker}</span>}
              <span className="min-w-0 flex-1">{option.label}</span>
              {selected && <Check size={16} aria-hidden="true" className="shrink-0 text-text" />}
            </button>;
          })}
        </div>
        {resetValue !== undefined && <div className="mt-1.5 flex shrink-0 items-center justify-between border-t border-home-edge px-1 pb-0.5 pt-1.5">
          <Button variant="text" size="sm" disabled={value === resetValue} onClick={() => setDraft({ search, value: resetValue })}>重置</Button>
          <Button size="sm" className="rounded-full px-3" onClick={() => apply(value)}>查看结果</Button>
        </div>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
