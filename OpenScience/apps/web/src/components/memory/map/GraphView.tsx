import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { EChartsType } from "echarts/core";
import { GitFork, List as ListIcon, LocateFixed, Maximize, Minimize, Minus, Pause, Play, Plus, RotateCcw } from "lucide-react";
import { EmptyState } from "@/components/cards/EmptyState";
import { Button } from "@/components/ui/Button";
import { FilterChip } from "@/components/ui/FilterChips";
import { IconButton } from "@/components/ui/IconButton";
import { List, ListRow } from "@/components/ui/ListRow";
import { ShowMore, useShowMore } from "@/components/ui/ShowMore";
import { ExploreHead, type ExploreSwitch } from "@/components/memory/overview/ExploreFrame";
import { useColorScheme } from "@/lib/colorScheme";
import { formatNumber } from "@/lib/format";
import type { MapEdge, MapNode, MemoryMap } from "@/lib/memoryMapClient";
import { MapChart } from "@/components/charts/MapChart";
import { canPaintChart } from "@/components/charts/echartsBase";
import { ConstellationCanvas, type ConstellationHandle } from "@/components/charts/map/ConstellationCanvas";
import { edgeWords, graphOption, isHideableEdge } from "@/components/charts/map/graphOption";
import { layoutGraph } from "@/components/charts/map/layout";
import { mapPalette } from "@/components/charts/map/palette";
import { markKindWord, type NarrowedMap } from "./mapModel";

/** What the reader can press on the canvas, in one place: a mark is opened, a double press centres the map on it. */
export interface GraphActions {
  onOpen: (node: MapNode) => void;
  onFocus: (node: MapNode) => void;
}

const GRAPH_HEIGHT = 432;

/** Whether the page is a phone's width, kept current: the picture is drawn in smaller marks there. */
function useCompact(): boolean {
  const query = "(max-width: 639px)";
  const read = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;
  const [compact, setCompact] = useState(read);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const media = window.matchMedia(query);
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return compact;
}

const decided = (node: MapNode) => node.type === "memory" && (node.subtype === "decision" || node.subtype === "correction");
/** The shapes of the picture, what each is called and which marks it is. The structure holds the picture together and cannot be pressed away. */
const LEGEND_SHAPES: ReadonlyArray<{ word: string; mark: string; test: (node: MapNode) => boolean; structure?: boolean }> = [
  { word: "记忆", mark: "●", test: (node) => node.type === "memory" && !decided(node) },
  { word: "决定与纠正", mark: "◆", test: decided },
  { word: "资料与知识页", mark: "■", test: (node) => node.type === "document" || node.type === "page" },
  { word: "做法", mark: "▲", test: (node) => node.type === "method" },
  { word: "来源", mark: "▢", test: (node) => node.type === "reference" },
  { word: "知识概念", mark: "○", test: (node) => node.type === "entity" },
  { word: "你、项目与分组", mark: "⬢", test: (node) => node.type === "you" || node.type === "project" || node.type === "cluster", structure: true },
];

/** The filter is also the shape legend. Counts include hidden marks so a category remains available to restore. */
function NodeFilters({ nodes, hidden, onToggle }: {
  nodes: readonly MapNode[];
  /** The shapes pressed away. */
  hidden: ReadonlySet<string>;
  onToggle: (shape: string) => void;
}) {
  const count = (test: (node: MapNode) => boolean) => nodes.filter(test).length;
  const shapes = LEGEND_SHAPES.map((shape) => ({ ...shape, count: count(shape.test) })).filter((shape) => shape.count > 0);
  return (
    <div role="group" aria-label="显示的节点类型" className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1.5">
      {shapes.map((shape) => (
        shape.structure
          ? <span key={shape.word} className="inline-flex items-center gap-1 px-1.5 text-caption text-text-3"><span aria-hidden="true">{shape.mark}</span>{shape.word}</span>
          : <FilterChip key={shape.word} pressed={!hidden.has(shape.word)} onClick={() => onToggle(shape.word)}>
              <span aria-hidden="true">{shape.mark}</span>{shape.word}<span className="tabular-nums text-text-3">{formatNumber(shape.count)}</span>
            </FilterChip>
      ))}
    </div>
  );
}

/**
 * Anatomy: shared observatory head, full-bleed cosmic constellation canvas, floating glass HUD filters & zoom controls,
 * cosmic local preview overlay on node selection, and an optional accessible node list below.
 * Variants: all lines or content relations, with category visibility controlled independently.
 * States: empty filters let the reader restore the graph; a failed line correction stays selected.
 * Hit area: click a star to focus/preview it, a correctable filament to inspect it, or use the node list and zoom controls.
 * Keyboard: Escape returns to full constellation overview; the list and buttons give native access to every mark and control.
 * Long content: crisp haloed labels on canvas; tooltips, cosmic preview card and rows give the full labels.
 * Theme: shares the Star Ring's token-driven dual-theme optical palette and translucent glass panels.
 * Responsive: full-bleed observatory canvas on desktop; compact stage and default-open node list at phone widths.
 * Verification: GraphView.edge.test.tsx and graphOption.test.ts.
 */
export function GraphView({ doc, narrowed, selected, actions, onHideEdge, views, overlay, onDismiss, footer, fullscreen }: {
  doc: Pick<MemoryMap, "nodes" | "edges" | "truncated">;
  narrowed: NarrowedMap;
  selected: string | null;
  actions: GraphActions;
  /** 「这条关联不对」 on a line: it stays out of this person's map. Absent where the page cannot keep that word. */
  onHideEdge?: (edge: MapEdge) => Promise<void>;
  /** The views of 总览's picture, as the head row's tabs. */
  views?: ExploreSwitch;
  /** Floating cosmic preview card displayed inside the focused constellation stage. */
  overlay?: ReactNode;
  /** Dismissing the selected node zooms back out to the full constellation panorama. */
  onDismiss?: () => void;
  /** Optional dark-glass telemetry HUD anchored at the foot of the stage. */
  footer?: ReactNode;
  /** Shared fullscreen controller owned by ExplorePanel so view switches preserve fullscreen. */
  fullscreen?: { active: boolean; onToggle: () => void };
}) {
  const stage = useRef<HTMLElement>(null);
  const [localFull, setLocalFull] = useState(false);
  const full = fullscreen ? fullscreen.active : localFull;
  useEffect(() => {
    if (fullscreen) return undefined;
    const change = () => setLocalFull(document.fullscreenElement === stage.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, [fullscreen]);
  const toggleFull = () => {
    if (fullscreen) { fullscreen.onToggle(); return; }
    if (document.fullscreenElement) void document.exitFullscreen(); else void stage.current?.requestFullscreen?.();
  };
  const scheme = useColorScheme();
  const compact = useCompact();
  const positions = useMemo(() => layoutGraph(doc.nodes.map((node) => ({
    id: node.id, type: node.type, home: node.projectId ?? (node.type === "project" ? node.id.slice("project:".length) : null), weight: node.weight ?? 0,
  })), doc.edges), [doc.nodes, doc.edges]);

  // What the legend has pressed away is this view's own, and the rest of the page does not narrow with it.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [contentOnly, setContentOnly] = useState(false);
  const [moving, setMoving] = useState(true);
  const [listOpen, setListOpen] = useState<boolean>();
  const nodeListId = useId();
  const toggleShape = (word: string) => setHidden((held) => {
    const next = new Set(held);
    if (next.has(word)) next.delete(word); else next.add(word);
    return next;
  });

  const drawn = useMemo(() => {
    const away = LEGEND_SHAPES.filter((shape) => hidden.has(shape.word));
    const shown = narrowed.nodes.filter((node) => !away.some((shape) => shape.test(node)));
    const kept = new Set(shown.map((node) => node.id));
    const edges = narrowed.edges.filter((edge) => kept.has(edge.from) && kept.has(edge.to) && (!contentOnly || edge.type !== "belongs-to"));
    const connected = contentOnly ? new Set(edges.flatMap((edge) => [edge.from, edge.to])) : null;
    return { ...narrowed, nodes: connected ? shown.filter((node) => connected.has(node.id)) : shown, edges };
  }, [narrowed, hidden, contentOnly]);

  const hasContentEdges = narrowed.edges.some((edge) => edge.type !== "belongs-to");
  const hasNodes = drawn.nodes.some((node) => node.type !== "you" && node.type !== "project");
  const paintable = canPaintChart();

  // ECharts option stays intact for non-canvas test environments (`GraphView.edge.test.tsx`).
  const option = useMemo(() => (paintable ? null : graphOption({ nodes: drawn.nodes, edges: drawn.edges, positions, hits: drawn.hits, selected, palette: mapPalette(), compact })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paintable, drawn, positions, selected, scheme, compact]);
  const chart = useRef<EChartsType | null>(null);
  const constellation = useRef<ConstellationHandle>(null);

  const home = () => {
    if (paintable) constellation.current?.resetView();
    else if (option) chart.current?.setOption(option, { notMerge: true });
  };
  const zoom = (by: number) => {
    if (paintable) {
      constellation.current?.zoomBy(by);
      return;
    }
    const current = chart.current;
    if (current) current.dispatchAction({ type: "graphRoam", seriesIndex: 0, zoom: by, originX: current.getWidth() / 2, originY: current.getHeight() / 2 });
  };

  useEffect(() => {
    if (!selected || !onDismiss) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, onDismiss]);

  const byId = useMemo(() => new Map(doc.nodes.map((node) => [node.id, node])), [doc.nodes]);
  const edgeById = useMemo(() => new Map(drawn.edges.flatMap((edge) => (edge.id ? [[edge.id, edge] as const] : []))), [drawn.edges]);
  const listed = useMemo(() => {
    const counts = new Map<string, number>();
    const neighbours = new Set<string>();
    for (const edge of drawn.edges) {
      for (const key of [edge.from, edge.to]) counts.set(key, (counts.get(key) ?? 0) + 1);
      if (edge.from === selected) neighbours.add(edge.to);
      if (edge.to === selected) neighbours.add(edge.from);
    }
    const priority = (node: MapNode) => (node.id === selected ? 0 : neighbours.has(node.id) ? 1 : drawn.hits.has(node.id) ? 2 : 3);
    return drawn.nodes.filter((node) => node.open || ["project", "cluster", "entity", "page"].includes(node.type))
      .sort((left, right) => priority(left) - priority(right) || (counts.get(right.id) ?? 0) - (counts.get(left.id) ?? 0) || left.label.localeCompare(right.label, "zh-CN"))
      .map((node) => ({ node, count: counts.get(node.id) ?? 0 }));
  }, [drawn, selected]);
  const rows = useShowMore(listed, { first: 5, step: 8, resetKey: listed.map(({ node }) => node.id).join("|") });
  const [pickedEdge, setPickedEdge] = useState<string | null>(null);
  const [hiding, setHiding] = useState(false);
  const picked = pickedEdge ? edgeById.get(pickedEdge) ?? null : null;
  const showList = !paintable || (listOpen ?? compact);

  const nodeOf = (params: { name?: string; data?: { id?: string; name?: string } }) => byId.get(String(params?.data?.id ?? params?.name ?? params?.data?.name ?? ""));
  const openNode = useCallback((node: MapNode) => {
    if (!onDismiss && document.fullscreenElement) void document.exitFullscreen();
    setPickedEdge(null);
    actions.onOpen(node);
  }, [actions, onDismiss]);
  const pickEdge = useCallback((edge: MapEdge | null) => {
    if (!edge || !onHideEdge || !edge.id) { setPickedEdge(null); return; }
    setPickedEdge(edge.id);
  }, [onHideEdge]);

  const on = {
    click: (params: { name?: string; dataType?: string; data?: { id?: string; edgeId?: string | null } }) => {
      if (params?.dataType === "edge") {
        const edge = params.data?.edgeId ? edgeById.get(params.data.edgeId) : undefined;
        if (edge && onHideEdge) setPickedEdge(edge.id ?? null);
        return;
      }
      const node = nodeOf(params);
      if (node) openNode(node);
    },
    dblclick: (params: { name?: string; data?: { id?: string } }) => { const node = nodeOf(params); if (node) actions.onFocus(node); },
  };

  const hidePicked = async (edge: MapEdge) => {
    if (!onHideEdge || hiding) return;
    setHiding(true);
    try {
      await onHideEdge(edge);
      setPickedEdge((id) => (id === edge.id ? null : id));
    } catch {
      // The overview reports the failure and leaves the line available to retry.
    } finally {
      setHiding(false);
    }
  };
  const clearFilters = () => { setHidden(new Set()); setContentOnly(false); setPickedEdge(null); };
  const visibleStates = new Set(drawn.nodes.filter((node) => node.type !== "you" && node.type !== "project").map((node) => node.state ?? "current"));
  const states = ([
    { tone: "text-accent", word: "现行", value: "current" },
    { tone: "text-warn", word: "需要看一眼", value: "check" },
    { tone: "text-text-3", word: "已被替代", value: "replaced" },
  ] as const).filter((entry) => visibleStates.has(entry.value));

  const constellationData = useMemo(() => ({
    nodes: drawn.nodes,
    edges: drawn.edges,
    positions,
    hits: drawn.hits,
    selected,
    pickedEdgeId: pickedEdge,
  }), [drawn, positions, selected, pickedEdge]);

  const controls = (
    <>
      {hasNodes && paintable && selected && onDismiss && <IconButton size="sm" icon={RotateCcw} label="返回全景" onClick={onDismiss} />}
      {hasNodes && paintable && <IconButton size="sm" icon={moving ? Pause : Play} label={moving ? "暂停流动" : "继续流动"} aria-pressed={!moving} active={!moving} onClick={() => setMoving((value) => !value)} />}
      {hasNodes && paintable && <IconButton size="sm" icon={LocateFixed} label="回正" onClick={home} />}
      {hasNodes && paintable && listed.length > 0 && (
        <IconButton size="sm" icon={ListIcon} label="节点列表" active={showList} aria-expanded={showList} aria-controls={nodeListId} onClick={() => setListOpen(!showList)} />
      )}
      <IconButton size="sm" icon={full ? Minimize : Maximize} label={full ? "退出全屏" : "全屏"} onClick={toggleFull} />
    </>
  );

  const canvasLabel = `记忆、资料和项目之间的关系图，${formatNumber(drawn.nodes.length)} 个节点，${formatNumber(drawn.edges.length)} 条连线。${listed.length ? "可用下方的节点列表查看内容。" : ""}`;

  return (
    <section
      ref={stage}
      data-memory-stage=""
      data-theme="dark"
      data-fullscreen={full ? "true" : undefined}
      aria-label="记忆之间的关系"
      className={`flex min-w-0 flex-1 flex-col text-text ${full ? "px-4" : ""}`}
      style={full ? { height: fullscreen ? "100%" : "100vh" } : undefined}
    >
      <ExploreHead views={views} controls={controls} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 px-4 pb-4 pt-3">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <NodeFilters nodes={narrowed.nodes} hidden={hidden} onToggle={toggleShape} />
          {(hasContentEdges || contentOnly) && <FilterChip icon={GitFork} pressed={contentOnly} onClick={() => setContentOnly((value) => !value)}>只看内容关联</FilterChip>}
        </div>

        {hasNodes ? (
          <>
            <div className={paintable ? (full ? "relative isolate min-h-0 flex-1 overflow-hidden rounded-card" : "relative isolate h-[clamp(400px,calc(100svh-24rem),34rem)] overflow-hidden rounded-card xl:min-h-[26rem] xl:flex-1") : "sr-only"}>
              {paintable ? (
                <ConstellationCanvas
                  handle={constellation}
                  data={constellationData}
                  byId={byId}
                  moving={moving}
                  label={canvasLabel}
                  onOpenNode={openNode}
                  onFocusNode={actions.onFocus}
                  onPickEdge={pickEdge}
                  onDismiss={onDismiss}
                />
              ) : (
                <MapChart kind="relations" option={option} chart={chart} height={compact ? 320 : GRAPH_HEIGHT} on={on} label={canvasLabel} />
              )}

              {selected && overlay && paintable && (
                <div className="pointer-events-none absolute inset-y-4 right-4 z-sticky flex w-[min(22rem,46%)] items-center justify-end">
                  <div className="pointer-events-auto max-h-full w-full overflow-y-auto">{overlay}</div>
                </div>
              )}

              {paintable && (
                <div className="pointer-events-none absolute bottom-3 left-3 z-sticky flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-faint bg-star-panel px-3 py-1.5 text-caption text-text-3 backdrop-blur-md">
                  <span className="tabular-nums">{formatNumber(drawn.nodes.length)} 个节点 · {formatNumber(drawn.edges.length)} 条连线</span>
                  {states.map((entry) => <span key={entry.word}><span aria-hidden="true" className={entry.tone}>●</span> {entry.word}</span>)}
                </div>
              )}

              {paintable && !(selected && overlay) && (
                <div role="group" aria-label="缩放关系图" className="absolute bottom-3 right-3 z-sticky flex items-center gap-0.5 rounded-card border border-faint bg-star-panel p-0.5 shadow-e1 backdrop-blur-md">
                  <IconButton size="sm" icon={Minus} label="缩小关系图" onClick={() => zoom(1 / 1.25)} />
                  <IconButton size="sm" icon={Plus} label="放大关系图" onClick={() => zoom(1.25)} />
                </div>
              )}
            </div>

            {picked && isHideableEdge(picked, byId.get(picked.from), byId.get(picked.to)) && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-faint bg-star-panel px-3 py-2 shadow-e1 backdrop-blur-md">
                <p role="status" className="min-w-0 flex-1 basis-40 break-words text-ui text-text">
                  {edgeWords(picked, byId.get(picked.from)?.label ?? "", byId.get(picked.to)?.label ?? "")}
                </p>
                <div className="flex flex-wrap items-center gap-1">
                  <Button size="sm" variant="secondary" loading={hiding} onClick={() => void hidePicked(picked)}>这条关联不对</Button>
                  <Button size="sm" variant="text" data-text-action="view" onClick={() => setPickedEdge(null)}>知道了</Button>
                </div>
              </div>
            )}

            {listed.length > 0 && (
              <div id={nodeListId} hidden={!showList} className={full ? "max-h-60 shrink-0 overflow-y-auto" : undefined}>
                <List label="图中的节点" divided>
                  {rows.visible.map(({ node, count }) => (
                    <ListRow key={node.id} title={node.label} meta={markKindWord(node) || (node.type === "project" ? "项目" : undefined)}
                      selected={selected === node.id} trailing={count > 0 ? <span className="text-caption tabular-nums text-text-3">{formatNumber(count)} 条连线</span> : undefined}
                      onOpen={() => openNode(node)} />
                  ))}
                </List>
                <ShowMore remaining={rows.remaining} unit="个" onMore={rows.more} />
              </div>
            )}
          </>
        ) : (
          <div className="rounded-card border border-faint bg-star-panel backdrop-blur-md">
            <EmptyState
              icon={GitFork}
              title={contentOnly ? "当前没有内容关联" : "当前没有可显示的节点"}
              reason={!contentOnly && hidden.size === 0 ? "选择其他范围查看记忆和资料之间的关系。" : undefined}
              action={contentOnly || hidden.size > 0 ? <Button size="sm" variant="secondary" onClick={clearFilters}>显示全部节点</Button> : undefined}
            />
          </div>
        )}
      </div>
      {!full && footer && <div data-memory-stage-hud="" className="shrink-0">{footer}</div>}
    </section>
  );
}
