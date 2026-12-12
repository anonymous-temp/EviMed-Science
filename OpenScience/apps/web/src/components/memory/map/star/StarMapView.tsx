import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FolderKanban, History, Layers, Maximize, Minimize, Pause, Play, RotateCcw, Square } from "lucide-react";
import { IconButton } from "@/components/ui/IconButton";
import { ExploreHead, type ExploreSwitch } from "@/components/memory/overview/ExploreFrame";
import type { RingHandle, RingDescribe } from "@/components/charts/ring/RingCanvas";
import type { RingHit } from "@/components/charts/ring/ringModel";
import type { RingFrame, RingView } from "@/components/charts/ring/ringScene";
import { formatDate, formatDay, formatNumber } from "@/lib/format";
import type { MapNode, MemoryMap } from "@/lib/memoryMapClient";
import { markKindWord, relationTitle, STRUCTURE, type NarrowedMap } from "../mapModel";
import type { GraphActions } from "../GraphView";
import { MemoryRingPanels } from "./MemoryRingPanels";
import { StarBoundary } from "./StarBoundary";
import { freshSignals, memoryRingSpec, ringMarks, type RingBy } from "./memoryRing";
import { familyCounts, familyOf, replayStart, type StarFamily } from "./starModel";

const RingCanvas = lazy(() => import("@/components/charts/ring/RingCanvas"));

/** How often a full-screen ring reads the document again, so what happens in a conversation reaches it. */
const REFRESH_MS = 60_000;
/** Full screen, the instrument's two columns and its figures need this much width to leave the ring its room; under it the card keeps its column. */
const PANELS_FROM = 1100;
const NO_FRAME: RingFrame = { left: 0, right: 0, top: 0, bottom: 0 };
/** Full screen, the columns of the instrument stand over the canvas: the ring is centred between them. */
const PANEL_FRAME: RingFrame = { left: 308, right: 344, top: 12, bottom: 132 };

/**
 * 「记忆星环」: what the person's memory holds, as one ring — the page's one brand moment (DESIGN.md, owner 2026-10-31 and 2026-11-26). A cell for
 * each thing remembered, standing in its kind's segment (or, switched, its project's) in the order it was written: long when it weighs much,
 * bright when it is new or used, grey when it was replaced; the segments are named round the ring with their counts, so the ring is its own
 * legend; inside, each segment's cloud of its cells' own light; between them the relations the document holds, with light travelling along
 * them; and a spark from the centre to a memory a conversation was handed lately, or the moment one is written or recalled while the page is open.
 *
 * Part of the page, not a window in it (owner, 2026-11-30: 「又杂又乱…ai味很浓」, 「页面套星图…星图里边还一堆按钮」): the row every view of 总览
 * shares — the views on the left, pause and full screen at its end — and the ring drawn under it on the page's own ground. Nothing is written
 * over the picture: what a mark is says its tooltip, and a press opens it. Light at night, ink on the page's paper by day. Full screen,
 * it becomes the instrument the owner asked for: 类型 / 项目 and 回放成长 join the row, the kinds down the left (each a switch), the last
 * day's activity and the memory's log on the right, the figures along the bottom, the document read again each minute.
 *
 * Who does not see it (`useRingAllowed`, or a lost context through `onUnavailable`) gets the relation graph: the same document and the same
 * drawers. A keyboard walks the same cells in the list under the canvas (one tab stop, arrows, Enter), which is also what a screen reader reads;
 * the flow stops on one press, for WCAG 2.2.2 as much as for taste.
 *
 * Anatomy: views row (tabs, pause, full screen), animated ring, keyboard list; full screen adds segmentation, replay, the kinds, activity, log and figures.
 * Variants: embedded or full-screen, by kind or by project, with optional growth replay.
 * States: selected and hidden kinds follow the map data and the reader's controls.
 * Hit area: cells and segments on the ring; IconButton targets in the views row.
 * Keyboard: one listbox supports arrows, Home, End, Enter and Escape; the head row's controls in document order.
 * Long content: segment names are cut round the ring and whole in their tooltip; the log scrolls.
 * Theme: follows the page: night light in the dark scheme, ink on paper in the light one, the star palette per scheme and the page's roles.
 * Responsive: the embedded ring fits beneath the overview controls at typical desktop heights; full screen uses the viewport height, with panels from 1100 px.
 * Verification: StarMapView tests, memoryRing tests and browser checks of WebGL, controls and fallback in both schemes.
 */
export function StarMapView({ layoutDoc, narrowed, selected, actions, views, overlay, onDismiss, onUnavailable, onRefresh, footer, fullscreen }: {
  /** The whole document, which is where a cell's place comes from. */
  layoutDoc: Pick<MemoryMap, "nodes" | "edges" | "truncated"> & Partial<Pick<MemoryMap, "events" | "missing" | "facets">>;
  narrowed: NarrowedMap;
  selected: string | null;
  actions: GraphActions;
  /** The views of 总览's picture, as the head row's tabs. */
  views?: ExploreSwitch;
  /** Cosmic local preview card shown inside the zoomed-in star ring when a cell is focused. */
  overlay?: ReactNode;
  /** Return from local zoom to the full rotating ring panorama. */
  onDismiss?: () => void;
  onUnavailable: () => void;
  /** Read the document again: asked each minute while the ring is full screen. */
  onRefresh?: () => void;
  /** Optional dark-glass telemetry HUD anchored at the foot of the embedded stage. */
  footer?: ReactNode;
  /** Shared fullscreen controller owned by ExplorePanel so view switches preserve fullscreen. */
  fullscreen?: { active: boolean; onToggle: () => void };
}) {
  const card = useRef<HTMLElement>(null);
  const ring = useRef<RingHandle>(null);
  const [moving, setMoving] = useState(true);
  const [replaying, setReplaying] = useState<number | null>(null);
  const [localFull, setLocalFull] = useState(false);
  const full = fullscreen ? fullscreen.active : localFull;
  const [by, setBy] = useState<RingBy>("kind");
  const [hidden, setHidden] = useState<ReadonlySet<StarFamily>>(new Set());
  const [active, setActive] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const events = useMemo(() => layoutDoc.events ?? [], [layoutDoc.events]);
  // The moment the document was read: a recall's three days and the log's hours are counted from it, and a new reading moves it.
  const [read, setRead] = useState(() => ({ doc: layoutDoc, at: Date.now() }));
  if (read.doc !== layoutDoc) setRead({ doc: layoutDoc, at: Date.now() });
  const now = read.at;

  useEffect(() => {
    if (fullscreen) return undefined;
    const change = () => setLocalFull(document.fullscreenElement === card.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, [fullscreen]);
  useLayoutEffect(() => {
    if (!card.current || typeof ResizeObserver === "undefined") return undefined;
    const watch = new ResizeObserver(() => setWidth(card.current?.clientWidth ?? 0));
    watch.observe(card.current);
    setWidth(card.current.clientWidth);
    return () => watch.disconnect();
  }, []);
  const toggleFull = () => {
    if (fullscreen) { fullscreen.onToggle(); return; }
    if (document.fullscreenElement) void document.exitFullscreen(); else void card.current?.requestFullscreen?.();
  };
  // When cosmic local preview is available, keep full screen open while zooming in; otherwise exit full screen for the drawer.
  const open = useCallback((node: MapNode) => {
    if (!onDismiss && document.fullscreenElement) void document.exitFullscreen();
    actions.onOpen(node);
  }, [actions, onDismiss]);

  // Escape returns cleanly from zoomed-in cosmic close-up back to the full rotating ring.
  useEffect(() => {
    if (!selected || !onDismiss) return undefined;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onDismiss(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, onDismiss]);

  // Full screen reads the document again each minute while the tab is seen: a memory written or recalled in a conversation arrives as a spark.
  useEffect(() => {
    if (!full || !onRefresh) return undefined;
    const timer = setInterval(() => { if (!document.hidden) onRefresh(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [full, onRefresh]);
  const before = useRef<{ nodes: MapNode[]; events: typeof events } | null>(null);
  useEffect(() => {
    const next = { nodes: layoutDoc.nodes, events };
    for (const cell of freshSignals(before.current, next)) ring.current?.pulse(cell);
    before.current = next;
  }, [layoutDoc.nodes, events]);

  const spec = useMemo(() => memoryRingSpec(layoutDoc.nodes, layoutDoc.edges, { by, now }), [layoutDoc.nodes, layoutDoc.edges, by, now]);
  const nodeOf = useMemo(() => new Map(layoutDoc.nodes.map((node) => [node.id, node])), [layoutDoc.nodes]);
  const shown = useMemo(() => new Set(narrowed.nodes.filter((node) => familyOf(node) && !hidden.has(familyOf(node) as StarFamily)).map((node) => node.id)), [narrowed.nodes, hidden]);
  const view = useMemo<RingView>(() => ({ shown, hits: narrowed.hits, selected }), [shown, narrowed.hits, selected]);
  const counts = useMemo(() => familyCounts(narrowed.nodes), [narrowed.nodes]);
  const canReplay = useMemo(() => replayStart(narrowed.nodes) !== null, [narrowed.nodes]);
  const toggleFamily = useCallback((family: StarFamily) => setHidden((held) => {
    const next = new Set(held);
    if (next.has(family)) next.delete(family); else next.add(family);
    return next;
  }), []);
  const replay = () => {
    if (replaying !== null) { ring.current?.stopReplay(); return; }
    const started = ring.current?.replay((at) => setReplaying(at), () => setReplaying(null));
    if (started) setMoving(true);
  };

  // ---- where the ring stands: the whole card under its head row, or between the panels full screen ----
  const panels = full && width >= PANELS_FROM;
  const frame = panels ? PANEL_FRAME : NO_FRAME;

  const title = relationTitle(narrowed.nodes);
  const describe = useCallback<RingDescribe>((hit) => {
    if (hit.kind === "cell") {
      const node = nodeOf.get(hit.id);
      if (!node) return null;
      return { title: node.label, facts: [markKindWord(node), node.at ? formatDay(node.at) : "", node.description ?? ""].filter(Boolean) };
    }
    if (hit.kind === "segment") {
      const segment = spec.segments.find((item) => item.id === hit.id);
      if (!segment) return null;
      const held = spec.cells.filter((cell) => cell.segment === segment.id && shown.has(cell.id)).length;
      return { title: segment.label, facts: [`${formatNumber(held)} 条`] };
    }
    if (hit.kind === "centre") return { title: spec.centre.label, facts: [title] };
    return null;
  }, [nodeOf, spec, shown, title]);
  const pressed = useCallback((hit: Exclude<RingHit, null>) => {
    if (hit.kind !== "cell") return;
    const node = nodeOf.get(hit.id);
    if (node) open(node);
  }, [nodeOf, open]);

  // ---- the same cells for a keyboard and a screen reader: one tab stop, the active one lit on the picture ----
  const listed = useMemo(() => ringMarks(narrowed.nodes)
    .filter((node) => !STRUCTURE.has(node.type) && !hidden.has(familyOf(node) as StarFamily))
    .slice().sort((left, right) => (right.weight ?? 0) - (left.weight ?? 0)), [narrowed.nodes, hidden]);
  const walk = (event: React.KeyboardEvent) => {
    const at = listed.findIndex((node) => node.id === active);
    const move = (index: number) => {
      event.preventDefault();
      const next = listed[(index + listed.length) % listed.length];
      if (!next) return;
      setActive(next.id);
      ring.current?.peek(next.id);
    };
    if (event.key === "ArrowDown" || event.key === "ArrowRight") move(at + 1);
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") move(at < 0 ? -1 : at - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(listed.length - 1);
    else if (event.key === "Enter" && at >= 0) { event.preventDefault(); open(listed[at]); }
    else if (event.key === "Escape") { setActive(null); ring.current?.peek(null); }
  };

  // In the page: pause, return-to-overview when zoomed, and full screen at the end of the views' row. Full screen adds segmentation and replay.
  const controls = (
    <>
      {selected && onDismiss && <IconButton size="sm" icon={RotateCcw} label="返回全景" onClick={onDismiss} />}
      {full && <IconButton size="sm" icon={by === "kind" ? FolderKanban : Layers} label={by === "kind" ? "按项目分段" : "按类型分段"} active={by === "project"} aria-pressed={by === "project"} onClick={() => setBy((value) => (value === "kind" ? "project" : "kind"))} />}
      {full && canReplay && <IconButton size="sm" icon={replaying !== null ? Square : History} label={replaying !== null ? "停止回放" : "回放成长"} active={replaying !== null} onClick={replay} />}
      <IconButton size="sm" icon={moving ? Pause : Play} label={moving ? "暂停流动" : "继续流动"} aria-pressed={!moving} active={!moving} onClick={() => setMoving((value) => !value)} />
      <IconButton size="sm" icon={full ? Minimize : Maximize} label={full ? "退出全屏" : "全屏"} onClick={toggleFull} />
    </>
  );

  return (
    <section
      ref={card}
      data-chart="stars"
      data-memory-stage=""
      data-theme="dark"
      data-fullscreen={full ? "true" : undefined}
      aria-label="记忆星环"
      className={`flex min-w-0 flex-1 flex-col text-text ${full ? "px-4" : ""}`}
      style={full ? { height: fullscreen ? "100%" : "100vh" } : undefined}
    >
      <ExploreHead views={views} controls={controls} />
      <div className={`relative isolate overflow-hidden ${full ? "min-h-0 flex-1" : "h-[clamp(460px,calc(100svh-21.5rem),38rem)] xl:min-h-[30rem] xl:flex-1"}`}>
        <StarBoundary onFailed={onUnavailable}>
          <Suspense fallback={<div role="img" aria-label={title} className="absolute inset-0" />}>
            <RingCanvas
              handle={ring} spec={spec} view={view} moving={moving} frame={selected && overlay ? NO_FRAME : frame} label={`记忆星环：${title}。同样的内容在下面的列表里。`}
              describe={describe} onOpen={pressed} onDismiss={onDismiss} onLost={onUnavailable}
            />
          </Suspense>
        </StarBoundary>

        {selected && overlay && (
          <div className="pointer-events-none absolute inset-y-4 right-4 z-sticky flex w-[min(22rem,46%)] items-center justify-end">
            <div className="pointer-events-auto max-h-full w-full overflow-y-auto">{overlay}</div>
          </div>
        )}

        {panels && !(selected && overlay) && (
          <MemoryRingPanels
            nodes={layoutDoc.nodes} edges={layoutDoc.edges} events={events} missing={layoutDoc.missing} documentTypes={layoutDoc.facets?.documentTypes}
            now={now} counts={counts} hidden={hidden} onToggle={toggleFamily}
            onOpen={(id) => { const node = nodeOf.get(id); if (node) open(node); }}
          />
        )}

        {replaying !== null && <div aria-hidden="true" className="pointer-events-none absolute bottom-4 right-1 text-metric tabular-nums text-star-you">{formatDate(replaying, "iso")}</div>}

        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role -- a listbox over the same cells: the one tab stop of the picture */}
        <ul
          role="listbox" tabIndex={0} aria-label="星环里的记忆，用方向键选择，回车打开" aria-activedescendant={active ? `star-mark-${active}` : undefined} onKeyDown={walk}
          onBlur={() => { setActive(null); ring.current?.peek(null); }}
          className="peer absolute bottom-3 left-4 size-px overflow-hidden opacity-0"
        >
          {listed.map((node) => <li key={node.id} id={`star-mark-${node.id}`} role="option" aria-selected={node.id === active}>{[markKindWord(node), node.label].filter(Boolean).join("：")}</li>)}
        </ul>
        {/* Where the keyboard is: the list above is invisible, so the picture shows it is focused. */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:-outline-offset-2 peer-focus-visible:outline-focus-input" />
      </div>
      {!full && footer && <div data-memory-stage-hud="" className="shrink-0">{footer}</div>}
    </section>
  );
}
