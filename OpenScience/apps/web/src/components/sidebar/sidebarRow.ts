import { navItemClasses } from "@/components/ui/NavItem";
import { cn } from "@/lib/cn";

/** A shared inset and icon column keep destinations aligned across the global sidebar. */
export function sidebarRowClasses(current = false) {
  return navItemClasses({
    current,
    className: cn("gap-2 rounded-card px-2 leading-5 focus-visible:outline-focus max-lg:h-11", current && "bg-surface-2 text-link"),
  });
}

export const sidebarIconSlot = "grid size-5 shrink-0 place-items-center [&>svg]:block";
