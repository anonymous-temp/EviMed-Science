import { useEffect, useRef, useState } from "react";
import { Compass, Eye, EyeOff, Radar, RotateCcw } from "lucide-react";
import {
  WAVEBAND_LABELS,
  starMatchesWaveband,
  type ObservatoryModel,
  type ObservatoryWaveband,
} from "./observatoryModel";
import { ObservatoryScene } from "./ObservatoryScene";

const WAVEBANDS: readonly ObservatoryWaveband[] = ["all", "paper", "official", "guideline", "label"];
const ZOOMS = [
  { value: 1, label: "1×" },
  { value: 1.65, label: "1.6×" },
  { value: 2.35, label: "2.4×" },
] as const;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export interface ObservatoryViewportProps {
  model: ObservatoryModel;
  waveband: ObservatoryWaveband;
  onWaveband: (band: ObservatoryWaveband) => void;
  selectedId: string | null;
  matchedId: string | null;
  pulse: { id: string; revision: number } | null;
  onSelect: (id: string) => void;
  onStepNext: () => void;
}

export function ObservatoryViewport({
  model,
  waveband,
  onWaveband,
  selectedId,
  matchedId,
  pulse,
  onSelect,
  onStepNext,
}: ObservatoryViewportProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<ObservatoryScene | null>(null);
  const dragRef = useRef({ active: false, moved: false, sx: 0, sy: 0, cx: 0, cy: 0 });
  const pulseRevisionRef = useRef<number | null>(null);

  const [zoom, setZoom] = useState(1);
  const [loupeOn, setLoupeOn] = useState(true);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [coordText, setCoordText] = useState("RA 14h20m · DEC +24°");
  const [inView, setInView] = useState(true);
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  const [reduced, setReduced] = useState(prefersReducedMotion);

  const activeId = matchedId ?? selectedId;

  // Mount Canvas 2D observatory engine
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const scene = new ObservatoryScene(canvas);
    sceneRef.current = scene;

    const fit = () => {
      const rect = wrap.getBoundingClientRect();
      scene.resize(rect.width, rect.height, window.devicePixelRatio || 1);
    };
    fit();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(fit);
      ro.observe(wrap);
    }
    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(entries => setInView(entries[0]?.isIntersecting ?? true));
      io.observe(wrap);
    }

    const onVis = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onVis);

    const media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    const onMotion = () => setReduced(Boolean(media?.matches));
    media?.addEventListener?.("change", onMotion);

    return () => {
      ro?.disconnect();
      io?.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      media?.removeEventListener?.("change", onMotion);
      scene.dispose();
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    sceneRef.current?.setModel(model);
  }, [model]);

  useEffect(() => {
    sceneRef.current?.setWaveband(waveband);
  }, [waveband]);

  useEffect(() => {
    sceneRef.current?.setSelected(activeId, true);
  }, [activeId]);

  useEffect(() => {
    sceneRef.current?.setHovered(hoveredId);
  }, [hoveredId]);

  useEffect(() => {
    sceneRef.current?.setZoom(zoom);
  }, [zoom]);

  useEffect(() => {
    sceneRef.current?.setLoupeEnabled(loupeOn);
  }, [loupeOn]);

  useEffect(() => {
    sceneRef.current?.setMoving(inView && visible && !reduced);
  }, [inView, visible, reduced]);

  useEffect(() => {
    if (!pulse || pulse.revision === pulseRevisionRef.current) return;
    pulseRevisionRef.current = pulse.revision;
    sceneRef.current?.pulseStar(pulse.id);
  }, [pulse]);

  const activeStar = model.stars.find(s => s.id === activeId) ?? null;
  const visibleCount = model.stars.filter(s => starMatchesWaveband(s, waveband)).length;

  function applyZoom(next: number) {
    const clamped = Math.max(1, Math.min(2.4, Number(next.toFixed(2))));
    setZoom(clamped);
  }

  return (
    <div ref={wrapRef} className="fo-dome" data-observatory-dome="">
      <canvas
        ref={canvasRef}
        className="fo-dome-canvas"
        aria-label="前沿热点天文观测视场"
        onPointerDown={event => {
          const cam = sceneRef.current?.getCamera() ?? { x: 0, y: 0, zoom: 1 };
          dragRef.current = { active: true, moved: false, sx: event.clientX, sy: event.clientY, cx: cam.x, cy: cam.y };
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }}
        onPointerMove={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          const px = event.clientX - rect.left;
          const py = event.clientY - rect.top;
          const scene = sceneRef.current;
          if (!scene) return;
          setCoordText(scene.formatPointerCelestial(px, py));

          if (dragRef.current.active) {
            const dx = event.clientX - dragRef.current.sx;
            const dy = event.clientY - dragRef.current.sy;
            if (Math.hypot(dx, dy) > 4) dragRef.current.moved = true;
            const scale = Math.max(120, scene.screenScale());
            scene.panTo(dragRef.current.cx + dx / scale, dragRef.current.cy + dy / scale);
            scene.setPointer(px, py, true, true);
          } else {
            scene.setPointer(px, py, true, false);
            const hit = scene.pick(px, py, 30);
            setHoveredId(hit?.id ?? null);
          }
        }}
        onPointerUp={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          const px = event.clientX - rect.left;
          const py = event.clientY - rect.top;
          const scene = sceneRef.current;
          if (dragRef.current.active && !dragRef.current.moved && scene) {
            const hit = scene.pick(px, py, 32);
            if (hit) onSelect(hit.id);
          }
          dragRef.current.active = false;
          scene?.setPointer(px, py, true, false);
        }}
        onPointerLeave={() => {
          dragRef.current.active = false;
          setHoveredId(null);
          sceneRef.current?.setPointer(-999, -999, false, false);
        }}
        onWheel={event => {
          if (!model.stars.length) return;
          event.preventDefault();
          applyZoom(zoom + (event.deltaY < 0 ? 0.25 : -0.25));
        }}
      />

      {/* Top HUD Overlay: Spectral Waveband Filter Bar + Live Celestial Coordinates */}
      <div className="fo-dome-top">
        <div className="fo-wavebands" role="group" aria-label="光谱滤光片">
          {WAVEBANDS.map(band => {
            const count = band === "all" ? model.stars.length : model.stars.filter(s => s.group === band).length;
            if (band !== "all" && count === 0 && waveband !== band) return null;
            return (
              <button
                key={band}
                type="button"
                className="fo-pill"
                data-band={band}
                aria-pressed={waveband === band}
                onClick={() => onWaveband(band)}
              >
                {WAVEBAND_LABELS[band]}
              </button>
            );
          })}
        </div>
        <span className="fo-coord-badge" aria-hidden="true">
          {activeStar && hoveredId === null ? `RA ${activeStar.raLabel} · DEC ${activeStar.decLabel}` : coordText}
        </span>
      </div>

      {/* Bottom HUD Overlay: Exploration Controls + Optical Zoom */}
      <div className="fo-dome-bottom">
        <div className="fo-explore-bar">
          <button
            type="button"
            className="fo-action-btn fo-action-btn--sweep"
            onClick={() => sceneRef.current?.triggerSweep()}
          >
            <Radar size={16} aria-hidden="true" />
            <span>巡天扫描</span>
          </button>
          {visibleCount > 1 && (
            <button type="button" className="fo-action-btn" onClick={onStepNext}>
              <Compass size={16} aria-hidden="true" />
              <span>下一星标</span>
            </button>
          )}
          <button
            type="button"
            className="fo-action-btn"
            aria-pressed={loupeOn}
            onClick={() => setLoupeOn(on => !on)}
          >
            {loupeOn ? <Eye size={16} aria-hidden="true" /> : <EyeOff size={16} aria-hidden="true" />}
            <span>光学镜</span>
          </button>
          <button
            type="button"
            className="fo-action-btn"
            aria-label="重置观测视角"
            onClick={() => {
              setZoom(1);
              sceneRef.current?.resetView();
            }}
          >
            <RotateCcw size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="fo-zoom-group" role="group" aria-label="望远镜倍率">
          {ZOOMS.map(item => (
            <button
              key={item.label}
              type="button"
              className="fo-zoom-btn"
              aria-pressed={Math.abs(zoom - item.value) < 0.2}
              onClick={() => applyZoom(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <p className="fo-dome-hint" aria-hidden="true">
        拖拽漫游星海 · 悬停光学放大镜精测 · 点击星体锁定档案
      </p>
    </div>
  );
}
