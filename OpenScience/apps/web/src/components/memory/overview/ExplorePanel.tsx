import { GraphView, type GraphActions } from "@/components/memory/map/GraphView";
import type { NarrowedMap } from "@/components/memory/map/mapModel";
import { StarMapView } from "@/components/memory/map/star/StarMapView";
import { TopicsView } from "@/components/memory/map/TopicsView";
import type { MapEdge, MapTopic, MemoryMap } from "@/lib/memoryMapClient";
import type { ExploreSwitch } from "./ExploreFrame";
import type { ExploreView } from "./useOverviewSelection";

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
export function ExplorePanel({ explore, views, onExplore, doc, layoutDoc, narrowed, actions, selectedMark, topics, topic, grouping, topicsStatus, onChooseTopic, onHideEdge, onChanged, onStarUnavailable }: {
  explore: ExploreView;
  views: readonly ExploreView[];
  onExplore: (next: ExploreView) => void;
  doc: Pick<MemoryMap, "nodes" | "edges" | "truncated">;
  /** The whole document, so that narrowing never moves a cell; its events feed the full-screen log. */
  layoutDoc: Pick<MemoryMap, "nodes" | "edges" | "truncated"> & Partial<Pick<MemoryMap, "events">>;
  narrowed: NarrowedMap;
  actions: GraphActions;
  /** The mark whose drawer is open: it is lit in the picture. */
  selectedMark: string | null;
  topics: readonly MapTopic[];
  topic: string | null;
  grouping: boolean;
  topicsStatus: "ready" | "stale" | "empty" | "off";
  onChooseTopic: (id: string | null) => void;
  onHideEdge: (edge: MapEdge) => Promise<void>;
  onChanged: () => void;
  onStarUnavailable: () => void;
}) {
  const switcher: ExploreSwitch | undefined = views.length > 1
    ? { items: views.map((value) => ({ value, label: WORDS[value] })), value: explore, onChange: (next) => onExplore(next as ExploreView) }
    : undefined;
  if (explore === "star") return <StarMapView layoutDoc={layoutDoc} narrowed={narrowed} selected={selectedMark} actions={actions} views={switcher} onUnavailable={onStarUnavailable} onRefresh={onChanged} />;
  return explore === "graph"
    ? <GraphView doc={doc} narrowed={narrowed} selected={selectedMark} actions={actions} onHideEdge={onHideEdge} views={switcher} />
    : <TopicsView topics={topics} selected={topic} grouping={grouping} status={topicsStatus} onChoose={onChooseTopic} onChanged={onChanged} views={switcher} />;
}
