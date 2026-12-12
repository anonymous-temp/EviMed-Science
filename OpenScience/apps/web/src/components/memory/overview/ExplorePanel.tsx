import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { GraphView, type GraphActions } from "@/components/memory/map/GraphView";
import type { NarrowedMap } from "@/components/memory/map/mapModel";
import { StarMapView } from "@/components/memory/map/star/StarMapView";
import { TopicsView } from "@/components/memory/map/TopicsView";
import type { MapEdge, MapTopic, MemoryMap } from "@/lib/memoryMapClient";
import type { ExploreSwitch } from "./ExploreFrame";
import type { ExploreView } from "./useOverviewSelection";

export interface StageFullscreen {
  active: boolean;
  onToggle: () => void;
}

const WORDS: Readonly<Record<ExploreView, string>> = { star: "星环", graph: "关系", topics: "主题" };

/**
 * 「星环、关系与主题」: what is remembered as a ring (星环, where a real GPU and a wide screen are there, `useRingAllowed`), as the lines between the memories (关系) or as what they
 * are about (主题), one at a time over the same document and the same selection. Each view stands in a card whose head row is the same — the views as tabs on the left, the
 * open view's own controls at the right end (`ExploreHead`) — so the tabs never move when the view changes, and nothing else is written in the head (owner, 2026-11-30).
 * A mark selects the overview's preview where it fits and otherwise opens the drawer the table's rows open. A topic chosen narrows the chart and the table, and a press on it again lets go.
 *
 * Anatomy: the selected view's card, whose head row holds the view tabs and that view's controls.
 * Variants: animated ring, relationship graph and topic list.
 * States: the chosen view and selection come from the overview and current map data.
 * Hit area: each picture and the shared toolbar own their controls.
 * Keyboard: the ring's listbox, graph links and topic rows keep their own behavior.
 * Long content: each view handles its own labels and detail access.
 * Theme: the ring follows the page (night light or ink on paper); the other views use the shared semantic roles.
 * Responsive: the overview decides whether a mark opens a preview or a drawer.
 * Verification: overview, graph, topics and ring component tests.
 */
export function ExplorePanel({ explore, views, onExplore, doc, layoutDoc, narrowed, actions, selectedMark, starOverlay, onDismissPreview, topics, topic, grouping, topicsStatus, onChooseTopic, onViewTopicRelations, onHideEdge, onChanged, onStarUnavailable, footer }: {
  explore: ExploreView;
  views: readonly ExploreView[];
  onExplore: (next: ExploreView) => void;
  doc: Pick<MemoryMap, "nodes" | "edges" | "truncated">;
  /** The whole document, so that narrowing never moves a cell; its events feed the full-screen log. */
  layoutDoc: Pick<MemoryMap, "nodes" | "edges" | "truncated"> & Partial<Pick<MemoryMap, "events">>;
  narrowed: NarrowedMap;
  actions: GraphActions;
  /** The mark whose drawer or cosmic zoom is open: it is lit in the picture. */
  selectedMark: string | null;
  /** Floating cosmic preview card displayed inside the zoomed-in star ring stage. */
  starOverlay?: ReactNode;
  onDismissPreview?: () => void;
  topics: readonly MapTopic[];
  topic: string | null;
  grouping: boolean;
  topicsStatus: "ready" | "stale" | "empty" | "off";
  onChooseTopic: (id: string | null) => void;
  onViewTopicRelations?: (id: string) => void;
  onHideEdge: (edge: MapEdge) => Promise<void>;
  onChanged: () => void;
  onStarUnavailable: () => void;
  /** Optional dark-glass HUD telemetry strip anchored at the foot of the observatory card. */
  footer?: ReactNode;
}) {
  const stageHost = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  useEffect(() => {
    const sync = () => setFull(document.fullscreenElement === stageHost.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  const toggleFull = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageHost.current?.requestFullscreen?.();
  }, []);
  const fullscreen: StageFullscreen = { active: full, onToggle: toggleFull };
  const switcher: ExploreSwitch | undefined = views.length > 1
    ? { items: views.map((value) => ({ value, label: WORDS[value] })), value: explore, onChange: (next) => onExplore(next as ExploreView) }
    : undefined;
  const content = explore === "star" ? (
    <StarMapView
      layoutDoc={layoutDoc} narrowed={narrowed} selected={selectedMark} actions={actions} views={switcher}
      overlay={starOverlay} onDismiss={onDismissPreview} onUnavailable={onStarUnavailable} onRefresh={onChanged} footer={footer}
      fullscreen={fullscreen}
    />
  ) : explore === "graph" ? (
    <GraphView
      doc={doc} narrowed={narrowed} selected={selectedMark} actions={actions} onHideEdge={onHideEdge} views={switcher}
      overlay={starOverlay} onDismiss={onDismissPreview} footer={footer} fullscreen={fullscreen}
    />
  ) : (
    <TopicsView
      topics={topics} selected={topic} grouping={grouping} status={topicsStatus}
      onChoose={onChooseTopic} onChanged={onChanged} views={switcher}
      nodes={narrowed.nodes} onOpenNode={actions.onOpen} onViewRelations={views.includes("graph") ? onViewTopicRelations : undefined}
      footer={footer} fullscreen={fullscreen}
    />
  );
  return (
    <div
      ref={stageHost}
      data-memory-fullscreen-host=""
      data-fullscreen={full ? "true" : undefined}
      className={full ? "flex h-screen w-screen flex-col overflow-hidden" : "flex h-full min-w-0 flex-col"}
    >
      {content}
    </div>
  );
}
