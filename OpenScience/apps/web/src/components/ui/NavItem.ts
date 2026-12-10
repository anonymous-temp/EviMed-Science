import { cn } from "@/lib/cn";

/**
 * A navigation item (spec §20.6): 36 high (`h-control`), 8 px padding and
 * corner, a 16 px icon in `text-3` 8 px before 14 px text; `surface-2` under
 * the pointer, and the current one on `accent-soft` in the body colour — at the weight of the others: the ground says where the person is, and a
 * weight of its own would be a second kind of 36 px control beside the secondary buttons on every page (R19.2: 500 → 400).
 * The caller sets `aria-current` (or `aria-pressed` on a toggle) — the look
 * follows the state, it does not stand in for it.
 * Page menus use a neutral selected row with blue ink. Icons retain their
 * width when a label wraps or truncates.
 * `nested` keeps the same target height and gives a contextual destination a
 * neutral background with a narrow accent marker under its parent. Workspace parents may compose a native link and
 * disclosure button inside the shared row silhouette.
 *
 * One recipe for every column of places: the sidebar's destinations, its
 * projects and conversations, 设置's sections and the knowledge base's
 * project-and-type rail. They were 32, 32, 32 and 30 px, each a kind of
 * control of its own on every page (2026-09-27 walk).
 */
export function navItemClasses({ current = false, variant = "default", className }: { current?: boolean; variant?: "default" | "page" | "nested"; className?: string } = {}): string {
  return cn(
    "flex h-control w-full min-w-0 items-center gap-2 rounded px-2 text-left text-ui font-normal leading-5 outline-none transition-colors duration-fast motion-reduce:transition-none [&>svg]:block [&>svg]:shrink-0",
    variant === "nested"
      ? cn("relative rounded-card text-ui max-lg:h-11", current
        ? "bg-surface-2 text-accent before:absolute before:inset-y-2 before:-left-px before:w-0.5 before:rounded-full before:bg-accent"
        : "text-text-2 hover:bg-surface-2 hover:text-text")
      : current ? "bg-accent-soft text-text" : "text-text hover:bg-surface-2",
    variant === "page" && cn("gap-2.5 rounded focus-visible:outline-focus max-lg:h-11 coarse:min-h-11",
      current ? "bg-surface-2 text-link" : "text-text-2 hover:bg-home-hover hover:text-text"),
    className,
  );
}
