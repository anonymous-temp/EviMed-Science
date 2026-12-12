import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Menu } from "@/components/ui/Menu";
import { navItemClasses } from "@/components/ui/NavItem";

export interface PageNavigationProps {
  label: string;
  items: readonly { value: string; label: string }[];
  value: string;
  onChange(value: string): void;
}

/**
 * Component: PageNavigation; owner: H; rules: DS12, DS21, DS22.
 * Anatomy: Named column of destinations, or a selected-destination menu.
 * Variants: A rail at wide container sizes; a compact menu when the shell has less room.
 * States: Controlled current destination; the menu keeps every choice reachable.
 * Hit area: Shared navigation rows and Button/Menu controls, at least the control height.
 * Keyboard: Native buttons; the compact Menu owns arrows, Enter, Escape and focus return.
 * Long content: Rail labels wrap; compact labels retain their full accessible name.
 * Theme: Shared navigation, surface, text and focus roles.
 * Responsive: The shell chooses compact mode from its actual available width.
 * Verification: PageNavigation.test.tsx and PageShell.test.tsx; browser reflow remains page-specific.
 */
export function PageNavigation({ label, items, value, onChange, compact = false }: PageNavigationProps & { compact?: boolean }) {
  const selected = items.find(item => item.value === value);
  return <nav aria-label={label} data-page-navigation={compact ? "menu" : "rail"}>
    {compact ? <Menu label={label} align="start" className="w-[var(--radix-popover-trigger-width)]" items={items.map(item => ({
      label: item.label, checked: item.value === value, onSelect: () => onChange(item.value),
    }))}>
      <Button variant="secondary" className="w-full justify-between" aria-label={`${label}：${selected?.label ?? label}`}>
        <span className="min-w-0 truncate">{selected?.label ?? label}</span>
        <ChevronDown size={16} aria-hidden="true" className="shrink-0 text-text-3" />
      </Button>
    </Menu> : <div className="rounded-panel bg-home-rail p-2">
      <h2 className="px-2 pb-1 pt-2 text-compact text-text-3">{label}</h2>
      <ul className="flex flex-col gap-0.5">{items.map(item => (
        <li key={item.value}>
          <Button variant="text" aria-current={item.value === value ? "page" : undefined}
            className={navItemClasses({ current: item.value === value, variant: "page", className: "h-auto min-h-control max-lg:h-auto max-lg:min-h-11 justify-start whitespace-normal break-words py-1.5" })}
            onClick={() => onChange(item.value)}>{item.label}</Button>
        </li>
      ))}</ul>
    </div>}
  </nav>;
}
