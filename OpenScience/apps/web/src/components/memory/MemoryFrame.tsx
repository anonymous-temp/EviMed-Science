import type { ComponentProps, ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { Link } from "react-router";
import { PageShell } from "@/components/layout/PageShell";
import type { HeadlineProps } from "@/components/ui/Headline";
import type { ToolbarProps } from "@/components/ui/Toolbar";
import { MemoryControls } from "./MemoryControls";
import { MEMORY_OVERVIEW_ADDRESS, MEMORY_TAB_NAMES, type MemoryPageTab } from "./memoryTabs";

/** What the frame takes: the capsule's own controls, which the pages answer — a drawer to open, or the page to read again. */
export type MemoryFrameControls = Omit<ComponentProps<typeof MemoryControls>, "children">;

/** Return pill shown on memory sub-pages (关于你 / 做法 / 收到的) to go back to 记忆胶囊 overview. */
function MemoryBackPill() {
  return (
    <nav aria-label="返回记忆胶囊" className="flex items-center">
      <Link
        to={MEMORY_OVERVIEW_ADDRESS}
        data-memory-back=""
        className="inline-flex h-8 items-center gap-1 rounded-full px-3 text-ui text-text-2 transition-colors duration-fast hover:text-text"
      >
        <ChevronLeft size={16} aria-hidden="true" />
        返回记忆胶囊
      </Link>
    </nav>
  );
}

/** Compact circular glass back button revealed inside the full-width sticky bar once scrolled. */
function MemoryBackIcon() {
  return (
    <Link
      to={MEMORY_OVERVIEW_ADDRESS}
      aria-label="返回记忆胶囊"
      data-memory-back-icon=""
      className="inline-flex size-8 items-center justify-center rounded-full text-text-2 transition-colors duration-fast hover:text-text"
    >
      <ChevronLeft size={16} aria-hidden="true" />
    </Link>
  );
}

/**
 * 「记忆胶囊」's frame: the lists and the overview are two routes and read as one page. Where the researcher is among them is the global
 * sidebar's nested directory (`MemoryWorkspaceNav`, 2026-11-08), so the page keeps no navigation of its own: each section is a page whose
 * heading is the section's name, with the capsule's controls (记住这一条, the menu, the 「记忆」 switch) in the header, the section's one
 * toolbar row in the sticky band and the overview's sentence over the body.
 *
 * Anatomy: the section's heading with the capsule controls, and the selected page.
 * Variants: overview (wide measure) and the three lists.
 * States: the capsule controls and child page own their loading and error states.
 * Hit area: shared capsule controls own their targets.
 * Keyboard: native controls retain their document order.
 * Long content: page content owns its reading width.
 * Theme: semantic page, border and text roles.
 * Responsive: PageShell owns the header's wrapping; the sidebar overlay holds the directory on a narrow screen.
 * Verification: MemoryHubPage and MemoryOverviewPage tests and browser reflow.
 */
export function MemoryFrame({ tab, controls, toolbar, headline, children }: {
  tab: MemoryPageTab;
  controls: MemoryFrameControls;
  /** The section's row of controls: the lists' search, 收到的's one action, the overview's range, filters and search. */
  toolbar: ToolbarProps;
  /** The overview's one sentence. */
  headline?: HeadlineProps;
  children: ReactNode;
}) {
  const name = MEMORY_TAB_NAMES[tab];
  const isSubpage = tab !== "overview";
  return (
    <div data-memory-frame={isSubpage ? "list" : "overview"} className="h-full min-h-0">
      <MemoryControls {...controls}>
        {({ remember, memorySwitch, menu }) => (
          <PageShell
            title={isSubpage ? name : "记忆胶囊"}
            documentTitle={`记忆胶囊 · ${name}`}
            width={isSubpage ? undefined : "wide"}
            spacing={isSubpage ? undefined : "compact"}
            fullWidthStickyChrome
            back={isSubpage ? <MemoryBackPill /> : undefined}
            stickyLeading={isSubpage ? <MemoryBackIcon /> : undefined}
            toolbar={toolbar}
            headline={headline}
            actions={<div data-memory-header-controls="" className="flex flex-wrap items-center justify-end gap-2">{remember}{menu}{memorySwitch}</div>}
          >
            {children}
          </PageShell>
        )}
      </MemoryControls>
    </div>
  );
}
