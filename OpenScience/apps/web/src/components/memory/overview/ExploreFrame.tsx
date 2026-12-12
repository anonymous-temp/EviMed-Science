import type { ReactNode } from "react";
import { Toolbar } from "@/components/ui/Toolbar";
import { cn } from "@/lib/cn";

/** The views of 总览's picture the reader can switch between, as the head row's tabs. */
export interface ExploreSwitch {
  items: ReadonlyArray<{ value: string; label: string }>;
  value: string;
  onChange: (value: string) => void;
}

/**
 * The one row over 总览's picture (owner, 2026-11-30: one place for the tabs and the buttons, nothing written beside them): the views
 * on the left, the open view's own few controls at the right end, on one hairline across the column. Every view — 星环, 关系, 主题 — draws
 * this same row, so the switch never moves when the view changes.
 *
 * Anatomy: view tabs and trailing controls.
 * Variants: with or without views (a single view shows only its controls), with or without controls.
 * States: the selected view is the tab's; controls own theirs.
 * Hit area: the Toolbar's tabs and the IconButton targets.
 * Keyboard: the tabs' arrows, Home and End; controls in document order.
 * Long content: the tab list scrolls; the controls stay whole.
 * Theme: semantic border and text roles, so it reads on the night ring and on paper.
 * Responsive: the Toolbar's views row: the tabs scroll and the controls stay whole at its end.
 * Verification: ExplorePanel, StarMapView, GraphView and TopicsView tests; the rendered overview in both schemes.
 */
export function ExploreHead({ views, controls, className }: { views?: ExploreSwitch; controls?: ReactNode; className?: string }) {
  if (!views && !controls) return null;
  const end = controls ? <div className="flex items-center gap-1">{controls}</div> : undefined;
  if (!views) return <div data-memory-stage-head="" className={cn("flex h-11 shrink-0 items-center justify-end border-b border-border px-4", className)}>{end}</div>;
  return (
    <Toolbar
      label="记忆的视图" className={cn("memory-stage-head shrink-0", className)} actions={end}
      views={{ label: "记忆的视图", items: views.items.map((item) => ({ value: item.value, label: item.label })), value: views.value, onChange: views.onChange }}
    />
  );
}

/**
 * Where the relation graph and the topics stand: the views row, then the view, on the page itself — no card around a picture (owner,
 * 2026-11-30). The ring draws the same row over its own canvas.
 */
export function ExploreFrame({ label, views, controls, footer, fullscreen = false, children }: {
  /** The card's accessible name: the view it shows. */
  label: string;
  views?: ExploreSwitch;
  controls?: ReactNode;
  footer?: ReactNode;
  fullscreen?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      data-memory-stage=""
      data-theme="dark"
      data-fullscreen={fullscreen ? "true" : undefined}
      aria-label={label}
      className="flex min-w-0 flex-1 flex-col text-text"
    >
      <ExploreHead views={views} controls={controls} />
      <div className="min-w-0 flex-1 px-4 pb-4 pt-4">{children}</div>
      {!fullscreen && footer && <div data-memory-stage-hud="" className="shrink-0">{footer}</div>}
    </section>
  );
}
