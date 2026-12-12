import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ChevronRight, Pause, Play, Search, X } from "lucide-react";
import { IconButton } from "@/components/ui/IconButton";
import { Input } from "@/components/ui/Input";
import { useColorScheme } from "@/lib/colorScheme";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { RingScene } from "./RingScene";
import { buildRingModel, polar, ringRadius, type RingSignal } from "./ringModel";
import "./ringCanvas.css";

const GROUP_NAMES: Readonly<Record<string, string>> = {
  paper: "论文", official: "官方信息", guideline: "指南", label: "药品说明书", other: "其他",
};

function signalFacts(signal: RingSignal) {
  const facts = [GROUP_NAMES[signal.group] ?? GROUP_NAMES.other, `${signal.reports} 篇报道`];
  if (signal.heat !== null) facts.push(`热度 ${signal.heat}`);
  return facts.join(" · ");
}

type Point = { x: number; y: number };
type Props = {
  signals: readonly RingSignal[];
  matchedId?: string | null;
  pulse?: { id: string; revision: string | number } | null;
};

function pointerPosition(event: PointerEvent<HTMLDivElement>): Point {
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

/** Prefer the pointer's lower right, flip near edges, then clamp for narrow surfaces. */
function positionTooltip(tip: HTMLElement, width: number, height: number, point: Point) {
  function place(at: number, extent: number, limit: number) {
    const position = at + 12 + extent > limit - 4 ? at - extent - 12 : at + 12;
    return Math.max(4, Math.min(position, limit - extent - 4));
  }
  const left = place(point.x, tip.offsetWidth, width);
  const top = place(point.y, tip.offsetHeight, height);
  tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}

/**
 * Anatomy: A canvas, an HTML tooltip, a hotspot finder and a motion toggle.
 * Variants: The resolved page theme supplies the instrument's palette.
 * States: Hover, search, pinned selection, system or manual pause.
 * Hit area: Scene geometry is picked in CSS pixels, independently of display density.
 * Keyboard: Arrows browse sectors; Enter or Space pins, Escape clears. The finder matches titles.
 * Long content: Titles wrap in the tooltip. Its position stays inside the stage.
 * Theme: Controls and tooltip use shared surface and ink colors.
 * Responsive: The scene follows the measured stage on resize, zoom and display changes.
 * Verification: Scene geometry tests and browser pointer, keyboard and reduced-motion checks.
 */
export function RingCanvas({ signals, matchedId, pulse }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const scene = useRef<RingScene | null>(null);
  const pointer = useRef<Point | null>(null);
  const press = useRef<Point | null>(null);
  const finder = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const uid = useId();
  const theme = useColorScheme();
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(true);
  const [inView, setInView] = useState(true);
  const [hovered, setHovered] = useState<string | null>(null);
  const [keyboard, setKeyboard] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const model = useMemo(() => buildRingModel(signals), [signals]);
  const sectors = model.sectors;
  const text = query.trim().toLocaleLowerCase();
  const matches = finding && text ? sectors.filter(({ signal }) => signal.title.toLocaleLowerCase().includes(text)) : [];
  const match = matches[matchIndex] ?? matches[0];
  const active = [match?.signal.id, hovered, matchedId, keyboard, pinned]
    .map(id => sectors.find(sector => sector.signal.id === id)).find(Boolean);
  const activeId = active?.signal.id;
  const moving = !paused && !reduced && visible && inView && sectors.length > 0;

  useLayoutEffect(() => {
    const box = stage.current;
    if (!canvas.current || !box) return;
    const instrument = new RingScene(canvas.current);
    scene.current = instrument;
    const resize = () => instrument.resize(box.clientWidth, box.clientHeight, window.devicePixelRatio || 1);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;
    observer?.observe(box);
    // Moving a window between displays can change density while its CSS size stays fixed.
    let density: MediaQueryList | undefined;
    const watchDensity = () => {
      density?.removeEventListener?.("change", watchDensity);
      resize();
      density = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      density?.addEventListener?.("change", watchDensity);
    };
    watchDensity();
    window.addEventListener("resize", resize);
    const visibility = () => setVisible(!document.hidden);
    visibility();
    document.addEventListener("visibilitychange", visibility);
    const intersection = typeof IntersectionObserver === "function"
      ? new IntersectionObserver(entries => { if (entries[0]) setInView(entries[0].isIntersecting); })
      : null;
    intersection?.observe(box);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("resize", resize);
      density?.removeEventListener?.("change", watchDensity);
      observer?.disconnect();
      intersection?.disconnect();
      instrument.dispose();
      scene.current = null;
    };
  }, []);

  useLayoutEffect(() => { scene.current?.setTheme(theme); }, [theme]);
  useLayoutEffect(() => { scene.current?.setModel(model); }, [model]);
  useLayoutEffect(() => { scene.current?.setMoving(moving); }, [moving]);
  useLayoutEffect(() => { scene.current?.setFocus(activeId ?? null); }, [activeId]);
  const pulseId = pulse?.id;
  useEffect(() => { if (pulseId) scene.current?.pulse(pulseId); }, [pulseId, pulse?.revision]);

  useLayoutEffect(() => {
    const box = stage.current, label = tip.current;
    if (!active || !box || !label) return;
    const place = () => {
      const offset = polar(0.81 * ringRadius(box.clientWidth, box.clientHeight), active.angle);
      const anchor = (hovered === active.signal.id && pointer.current) || {
        x: box.clientWidth / 2 + offset.x, y: box.clientHeight / 2 + offset.y,
      };
      positionTooltip(label, box.clientWidth, box.clientHeight, anchor);
    };
    place();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    observer?.observe(box);
    observer?.observe(label);
    return () => observer?.disconnect();
  }, [active, hovered, finding]);

  useEffect(() => { if (finding) input.current?.focus(); }, [finding]);
  const closeFinder = () => { setFinding(false); setQuery(""); setMatchIndex(0); finder.current?.focus(); };
  const togglePin = (id: string | null) => setPinned(previous => id === previous ? null : id);
  const clear = () => { setPinned(null); setKeyboard(null); setHovered(null); };
  function browse(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") { clear(); return; }
    if (!sectors.length) return;
    const index = Math.max(0, sectors.findIndex(({ signal }) => signal.id === activeId));
    let next = index;
    switch (event.key) {
      case "ArrowRight": case "ArrowDown": next = (index + 1) % sectors.length; break;
      case "ArrowLeft": case "ArrowUp": next = (index + sectors.length - 1) % sectors.length; break;
      case "Home": next = 0; break;
      case "End": next = sectors.length - 1; break;
      case "Enter": case " ": togglePin(sectors[index].signal.id); break;
      default: return;
    }
    event.preventDefault();
    setHovered(null);
    setKeyboard(sectors[next].signal.id);
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "touch") return;
    const point = pointerPosition(event);
    const id = scene.current?.pick(point.x, point.y) ?? null;
    pointer.current = point;
    setHovered(id);
    if (id && tip.current && activeId === id) {
      positionTooltip(tip.current, event.currentTarget.clientWidth, event.currentTarget.clientHeight, point);
    }
  }
  function release(event: PointerEvent<HTMLDivElement>) {
    const point = pointerPosition(event);
    const start = press.current;
    press.current = null;
    if (!start || Math.hypot(point.x - start.x, point.y - start.y) > 8) return;
    const id = scene.current?.pick(point.x, point.y) ?? null;
    setKeyboard(null);
    setHovered(null);
    togglePin(id);
  }
  const activeIndex = active ? sectors.indexOf(active) : -1;
  return <div className="frontier-ring">
    <div className="frontier-ring__stage" ref={stage} role="listbox" aria-label="热点星盘" tabIndex={sectors.length ? 0 : -1}
      aria-activedescendant={activeIndex >= 0 ? `${uid}-option-${activeIndex}` : undefined}
      aria-describedby={`${uid}-help`} onKeyDown={browse}
      onFocus={() => setKeyboard(pinned ?? sectors[0]?.signal.id ?? null)} onBlur={() => setKeyboard(null)}
      onPointerMove={move} onPointerLeave={() => setHovered(null)}
      onPointerDown={e => { press.current = e.isPrimary && e.button === 0 ? pointerPosition(e) : null; }}
      onPointerUp={release} onPointerCancel={() => { press.current = null; }}>
      <canvas ref={canvas} aria-hidden="true" />
      {sectors.map(({ signal }, index) => <span className="sr-only" role="option" key={signal.id}
        id={`${uid}-option-${index}`} aria-selected={pinned === signal.id}>
        {signal.title}，{signalFacts(signal)}
      </span>)}
    </div>
    <span id={`${uid}-help`} className="sr-only">用方向键浏览热点，回车选中，Esc 取消。</span>
    {active && !finding && <div ref={tip} role="tooltip" className="frontier-ring__tip">
      <strong>{active.signal.title}</strong><span>{signalFacts(active.signal)}</span>
    </div>}
    <div className="frontier-ring__controls">
      <IconButton size="sm" icon={finding ? X : Search} active={finding} ref={finder}
        label={finding ? "关闭星盘查找" : "查找星盘热点"} aria-expanded={finding}
        onClick={() => { if (finding) closeFinder(); else { setHovered(null); setFinding(true); } }} />
      <IconButton size="sm" icon={paused || reduced ? Play : Pause} disabled={reduced || !sectors.length}
        label={reduced ? "已按系统设置停止星盘动画" : paused ? "播放星盘动画" : "暂停星盘动画"}
        onClick={() => setPaused(value => !value)} />
    </div>
    {finding && <div className="frontier-ring__finder" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== finder.current) { setFinding(false); setQuery(""); }
    }}>
      <Input type="search" ref={input} aria-label="查找星盘热点" placeholder="查找热点" value={query}
        onChange={event => { setQuery(event.target.value); setMatchIndex(0); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") { event.preventDefault(); closeFinder(); }
          if (event.key === "Enter" && match) {
            event.preventDefault();
            setPinned(match.signal.id); closeFinder();
          }
        }} />
      {text && <div className="frontier-ring__result">
        <p role="status">{match ? match.signal.title : "没有匹配的热点"}</p>
        {matches.length > 1 && <IconButton size="sm" icon={ChevronRight} label="下一个匹配热点"
          onClick={() => { setMatchIndex((matches.indexOf(match) + 1) % matches.length); input.current?.focus(); }} />}
      </div>}
    </div>}
  </div>;
}
