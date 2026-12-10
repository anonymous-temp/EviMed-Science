import { unitHash } from "@/components/charts/map/layout";
import {
  RING, SEGMENT_GAP, TAU, along, angularDistance, cellReach, layoutRing, linkPath, neighbourhood, placeLabels, polar, replayStart,
  type Point, type RingCell, type RingHit, type RingLayout, type RingSpec,
} from "./ringModel";
import { buildRingPalette, clamp, easeIO, easeOut, hash01, lerpRgb, rgbCss, type Rgb, type RingPalette } from "./ringPalette";
import { buildTelemetrySlots, renderTelemetrySlot, type TelemetrySlot } from "./ringTelemetry";

/**
 * High-density full-ring optical engine for 记忆星环 and 主动科研's stage ring.
 *
 * Inspired by HALOFLUX's architectural visual density (dense inner neural filament web with streaming runners and
 * converging comet bundles, wide ring band etched with 2.4x pre-rendered micro-telemetry blocks and densely milled
 * hairline rims, multi-layered outer radial photonic beam field with staircase tips, flowing dashes and root flares),
 * adapted into a complete 360-degree interactive instrument fed 100% by real memory / research data in both schemes:
 *
 * - **Dark scheme**: deep obsidian cosmos with monochrome silver-white hairlines, whisper of lavender/ice-teal/rose
 *   highlights, and a downscaled blurred optical bloom pass (`glowC`).
 * - **Light scheme**: seamless porcelain-paper architectural blueprint (`--bg`) with deep sapphire-charcoal drafting
 *   filaments, frosted-silver telemetry ring band and crisp blue-slate radial rays — zero muddy blurs, zero rainbow blocks.
 * - **Restrained palette with semantic focus reveal**: at rest, monochrome starlight/blueprint dominates; hovering,
 *   selecting, searching or pulsing smoothly illuminates the focused memory, its curved sector telemetry, its real
 *   relation cables and a radial sighting beam in its live `--star-<tone>` semantic colour.
 * - **Honest pause & accessibility**: `setMoving(false)` warms up one populated still and halts RAF completely (WCAG 2.2.2).
 */

export interface RingView {
  /** The cells drawn: the rest stand where they stand, unseen. Null is every cell. */
  shown: ReadonlySet<string> | null;
  /** What a search lit: their names stand by them. */
  hits: ReadonlySet<string>;
  /** The cell whose drawer is open. */
  selected: string | null;
}

/** The parts of the canvas panels cover, in CSS pixels: the ring is centred in what is left. */
export interface RingFrame { left: number; right: number; top: number; bottom: number }

export interface RingCallbacks {
  /** The pointer came onto something or left it; x and y in the canvas's CSS pixels. */
  onHover: (hit: RingHit, x: number, y: number) => void;
  onMove: (x: number, y: number) => void;
  onOpen: (hit: Exclude<RingHit, null>) => void;
  /** Clicking empty space while zoomed in returns to the full ring panorama. */
  onDismiss?: () => void;
  /** The context is gone and did not come back. */
  onLost: () => void;
  /** A label's text for a cell a search lit. */
  nameOf?: (id: string) => string;
}

const R_IN_RATIO = 0.66;
const R_OUT_RATIO = 0.96;
const R_FIELD_RATIO = 1.35;
const R_RULER_RATIO = 1.365;
const GLOW_SCALE = 3;
const SLOW_FRAME_MS = 38;
const REPLAY_S = 9;
const PICK_PX = 14;
const SPARK_S = 1.15;
const MAX_COMETS = 28;
const MAX_RIPPLES = 16;
const NO_FRAME: RingFrame = { left: 0, right: 0, top: 0, bottom: 0 };
const BEAT_PATTERN = [0.55, 0.3, 0.3, 0.55, 0.6, 0.85, 0.35, 0.45, 0.95];
const MONO_FONT = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

const LABEL_CLASS = "pointer-events-none absolute left-0 top-0 inline-flex items-center whitespace-nowrap text-caption text-text transition-opacity duration-fast";
const HIT_LABEL_CLASS = "pointer-events-none absolute left-0 top-0 max-w-56 truncate rounded border border-faint bg-star-panel px-2 py-0.5 text-caption text-text shadow-e1";
const LABEL_CHARS = 10;
const shortLabel = (text: string) => ([...text].length > LABEL_CHARS ? `${[...text].slice(0, LABEL_CHARS - 1).join("")}…` : text);

function makeBuffer(w: number, h: number, dpr: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(w * dpr));
  canvas.height = Math.max(1, Math.ceil(h * dpr));
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { canvas, ctx };
}

function normAngle(a: number): number {
  return ((a + Math.PI) % TAU + TAU) % TAU - Math.PI;
}

/** Ring-model angle (clockwise from top) -> Canvas2D polar angle (clockwise from +X). */
const toCanvasAng = (angle: number) => angle - Math.PI / 2;

interface WebCurve {
  p0x: number;
  p0y: number;
  cx: number;
  cy: number;
  p1x: number;
  p1y: number;
}

interface WebRunner {
  curve: WebCurve;
  t: number;
  speed: number;
  mode: 0 | 1 | 2;
  px: number;
  py: number;
  accent: boolean;
}

interface CometLine {
  arc: boolean;
  r: number;
  a0: number;
  span: number;
  p0x: number;
  p0y: number;
  cx: number;
  cy: number;
  p1x: number;
  p1y: number;
}

interface CometBundle {
  lines: CometLine[];
  life: number;
  dur: number;
  win: number;
  hit: boolean;
  targetAngle: number;
  targetCellId: string | null;
  colour: Rgb;
  semantic: boolean;
}

interface OuterWedge {
  i0: number;
  n: number;
  base: number;
  len: number;
  kick: number;
  ph: number;
  ph2: number;
  f1: number;
  f2: number;
  lum: number;
  tint: 0 | 1 | 2;
  lwK: number;
  lenS: number;
  prof: number[];
  pf: number[];
  pp: number[];
  ds: number[];
  dsp: number;
  flow: number;
}

interface StrandLayer {
  step: number;
  rotK: number;
  lumK: number;
  lw: number;
  lenK: number;
  solidK: number;
  off: number;
  dyn: "soft" | "bounce";
  wedges: OuterWedge[];
}

interface OuterPulse {
  c: number;
  v: number;
  w: number;
  amp: number;
  life: number;
  maxLife: number;
}

interface OuterHaze {
  a: number;
  w: number;
  len: number;
  cur: number;
  age: number;
  life: number;
  alpha: number;
  tint: 0 | 1 | 2;
  seed: number;
}

interface OuterFlare {
  a: number;
  w: number;
  len: number;
  age: number;
  life: number;
  alpha: number;
  seed: number;
  colour: Rgb | null;
}

interface OuterFlyer {
  a: number;
  len: number;
  r: number;
  sp: number;
  lw: number;
  lv: 0 | 1 | 2;
  tint: 0 | 1;
  burst: boolean;
  colour: Rgb | null;
}

interface Ripple {
  x: number;
  y: number;
  start: number;
  colour: Rgb;
}

interface CellState {
  spec: RingCell;
  index: number;
  angle: number;
  /** Visual angular half-width of this cell's interactive wedge across the telemetry ring band. */
  wedgeHalf: number;
  reach: number;
  colour: Rgb;
  restColour: Rgb;
  targetLit: number;
  curLit: number;
  targetMix: number;
  curMix: number;
  flash: number;
  visible: boolean;
  period: number;
  phase: number;
}

interface LinkState {
  from: string;
  to: string;
  points: Point[];
  colour: Rgb;
  restColour: Rgb;
  strength: number;
  flow: boolean;
  seed: number;
  targetLit: number;
  curLit: number;
  targetMix: number;
  curMix: number;
}

interface LabelEntry {
  id: string;
  mid: number;
  el: HTMLDivElement;
  code: HTMLSpanElement | null;
  chars: { code: number; text: number };
  x: number;
  y: number;
  shown: boolean;
}

interface BgStar {
  /** Normalized [-0.7, 0.7] world coordinates so stars fill the viewport during cosmic zooms. */
  nx: number;
  ny: number;
  depth: number;
  size: number;
  alpha: number;
  phase: number;
  tint: 0 | 1 | 2;
}

interface CameraAnim {
  fromX: number;
  fromY: number;
  fromZ: number;
  toX: number;
  toY: number;
  toZ: number;
  t: number;
  dur: number;
  swoop: boolean;
}

export class RingScene {
  readonly #host: HTMLElement;
  readonly #ink: boolean;
  readonly #palette: RingPalette;
  readonly #on: RingCallbacks;
  readonly #canvas: HTMLCanvasElement;
  readonly #ctx: CanvasRenderingContext2D;
  readonly #labelsHost: HTMLDivElement;
  readonly #hasFilter: boolean;
  readonly #resize: ResizeObserver;
  readonly #sight: IntersectionObserver;

  #spec: RingSpec = { segments: [], cells: [], clusters: [], links: [], particlesPerCell: 0, centre: { label: "", tone: "you" } };
  #layout: RingLayout = layoutRing({ segments: [], cells: [], clusters: [] });
  #cells: CellState[] = [];
  #byId = new Map<string, CellState>();
  #links: LinkState[] = [];
  #slots: TelemetrySlot[] = [];
  #labels: LabelEntry[] = [];
  #clusterLabelEls: Array<{ id: string; el: HTMLDivElement; pos: Point }> = [];
  #hitLabelEls: HTMLDivElement[] = [];

  // Offscreen high-DPI caches (HALOFLUX architecture)
  #webBase: HTMLCanvasElement | null = null;
  #webLayers: HTMLCanvasElement[] = [];
  #layerEnv: [number, number, number] = [0.2, 0.1, 0.15];
  #trailBuf: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null = null;
  #glowBuf: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null = null;

  // Dynamic simulation state
  #curves: WebCurve[] = [];
  #runners: WebRunner[] = [];
  #comets: CometBundle[] = [];
  #strandLayers: StrandLayer[] = [];
  #pulses: OuterPulse[] = [];
  #hazes: OuterHaze[] = [];
  #flares: OuterFlare[] = [];
  #flyers: OuterFlyer[] = [];
  #ripples: Ripple[] = [];
  #bgStars: BgStar[] = [];

  #view: RingView = { shown: null, hits: new Set(), selected: null };
  #hover: RingHit = null;
  #peek: string | null = null;
  #moving = true;
  #frame: RingFrame = NO_FRAME;

  #width = 0;
  #height = 0;
  #cx = 0;
  #cy = 0;
  #radius = 140;
  #dpr = 1;
  #glowOn = true;
  #warmed = false;

  // Astrolabe rotation & cinematic cosmic camera (push-in zoom & swoop on cell selection)
  #ringRot = 0;
  #rotVel = 0.058;
  #camX = 0;
  #camY = 0;
  #camZ = 1;
  #camAnim: CameraAnim | null = null;
  #cameraSelected: string | null = null;

  #time = 0;
  #lastFrameAt = 0;
  #webRot = 0;
  #beatT = 0.45;
  #beatI = 0;
  #sinceBeat = 4;
  #beatN = 0;
  #env = 0;
  #flickerTick = 0;
  #lastSparkCheck = 0;
  #focusPresence = 0;
  #targetFocusPresence = 0;
  #sightAngle = 0;
  #sightCurLit = 0;
  #sightTargetLit = 0;
  #sightColour: Rgb = [120, 170, 255];

  #replay: { from: number; to: number; start: number; onDate: (at: number) => void; onEnd: () => void } | null = null;
  #cutoff: number | null = null;
  #raf = 0;
  #visible = true;
  #inView = true;
  #resizeTimer: ReturnType<typeof setTimeout> | null = null;
  #sampled = 0;
  #speedKnown = false;
  #sampleStart = 0;
  #down: [number, number] | null = null;

  constructor(host: HTMLElement, callbacks: RingCallbacks) {
    this.#host = host;
    this.#ink = !/dark/.test(getComputedStyle(host).colorScheme || "dark");
    this.#palette = buildRingPalette(host, this.#ink);
    this.#glowOn = !this.#ink;
    this.#on = callbacks;

    const canvas = document.createElement("canvas");
    Object.assign(canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%", display: "block" });
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2d canvas context unavailable");
    this.#canvas = canvas;
    this.#ctx = ctx;
    this.#hasFilter = "filter" in ctx;
    host.appendChild(canvas);

    const labelsHost = document.createElement("div");
    Object.assign(labelsHost.style, { position: "absolute", inset: "0", pointerEvents: "none", overflow: "hidden" });
    host.appendChild(labelsHost);
    this.#labelsHost = labelsHost;

    canvas.addEventListener("pointermove", this.#onPointerMove);
    canvas.addEventListener("pointerleave", this.#onPointerLeave);
    canvas.addEventListener("pointerdown", this.#onPointerDown);
    canvas.addEventListener("pointerup", this.#onPointerUp);
    document.addEventListener("visibilitychange", this.#onVisibility);

    this.#resize = new ResizeObserver(() => {
      if (this.#resizeTimer) clearTimeout(this.#resizeTimer);
      if (this.#width === 0) this.#fit();
      else this.#resizeTimer = setTimeout(() => { this.#resizeTimer = null; this.#fit(); }, 70);
    });
    this.#resize.observe(host);
    this.#sight = new IntersectionObserver((entries) => {
      this.#inView = entries.some((entry) => entry.isIntersecting);
      this.#schedule();
    });
    this.#sight.observe(host);

    this.#bgStars = Array.from({ length: 220 }, (_, i) => ({
      nx: (hash01(i * 17.3 + 1) - 0.5) * 1.45,
      ny: (hash01(i * 23.7 + 2) - 0.5) * 1.45,
      depth: 0.16 + hash01(i * 31.1 + 3) * 0.48,
      size: 0.9 + (hash01(i * 37.9 + 4) ** 2.2) * 2.1,
      alpha: 0.14 + (hash01(i * 41.3 + 5) ** 1.6) * 0.55,
      phase: hash01(i * 47.7 + 6) * TAU,
      tint: hash01(i * 53.3 + 7) < 0.65 ? 0 : hash01(i * 53.3 + 7) < 0.85 ? 1 : 2,
    }));

    this.#fit();
    this.#schedule();
  }

  // ------------------------------------------------------------------------------------------------- public RingScene API

  setData(spec: RingSpec) {
    this.#spec = spec;
    const layout = layoutRing(spec);
    this.#layout = layout;
    const clusterSegments = new Map(spec.clusters.map((cluster) => [cluster.id, cluster.segment]));

    const segById = new Map(layout.segments.map((seg) => [seg.id, seg]));
    this.#cells = spec.cells.filter((cell) => layout.angles.has(cell.id)).map((cell, index) => {
      const semantic = this.#palette.tone(cell.tone);
      const seg = segById.get(cell.segment);
      const count = seg ? Math.max(1, seg.cells.length) : 1;
      const segSpan = seg ? Math.max(0.04, seg.a1 - seg.a0) : TAU;
      return {
        spec: cell,
        index,
        angle: layout.angles.get(cell.id) as number,
        wedgeHalf: clamp((segSpan / count) * 0.48, 0.014, 0.095),
        reach: cellReach(cell.length),
        colour: semantic,
        restColour: this.#palette.restrained(semantic, this.#ink ? 0.28 : 0.24),
        targetLit: 1,
        curLit: 1,
        targetMix: 0,
        curMix: 0,
        flash: 0,
        visible: true,
        period: 4.2 + unitHash(cell.id, 21) * 3.8,
        phase: unitHash(cell.id, 22),
      };
    });
    this.#byId = new Map(this.#cells.map((cell) => [cell.spec.id, cell]));

    this.#links = spec.links.flatMap((link) => {
      const points = linkPath(layout, link.from, link.to, clusterSegments, 36);
      if (!points) return [];
      const semantic = this.#palette.tone(link.tone);
      return [{
        from: link.from,
        to: link.to,
        points,
        colour: semantic,
        restColour: this.#palette.restrained(semantic, this.#ink ? 0.3 : 0.25),
        strength: link.strength,
        flow: link.flow,
        seed: unitHash(link.id, 31),
        targetLit: link.strength,
        curLit: link.strength,
        targetMix: 0,
        curMix: 0,
      }];
    });

    this.#rebuildLabels();
    this.#fit(false);
    this.#rebuildTelemetry();
    this.#rebuildOuterField();

    if (this.#hover && this.#hover.kind === "cell" && !this.#byId.has(this.#hover.id)) {
      this.#hover = null;
      this.#on.onHover(null, 0, 0);
    }
    if (this.#peek && !this.#byId.has(this.#peek)) {
      this.#peek = null;
      this.#on.onHover(null, 0, 0);
    }
    this.#recomputeTargets(true);
    this.#syncCameraToSelection(!this.#moving);
    this.#paintHitLabels();
  }

  setView(view: RingView) {
    const before = this.#view;
    this.#view = view;
    this.#recomputeTargets(!this.#moving);
    if (view.selected !== before.selected) this.#syncCameraToSelection(!this.#moving);
    if (view.hits !== before.hits || view.shown !== before.shown) this.#paintHitLabels();
  }

  setMoving(moving: boolean) {
    this.#moving = moving;
    this.#sampled = 0;
    if (!moving) {
      this.#comets = [];
      this.#ripples = [];
      for (const cell of this.#cells) cell.flash = 0;
    }
    this.#recomputeTargets(!moving);
  }

  setFrame(frame: RingFrame) {
    this.#frame = frame;
    this.#fit();
  }

  pulse(cellId: string, from: string = "centre") {
    const cell = this.#byId.get(cellId);
    if (!cell || !cell.visible || !this.#moving) return;
    this.#spawnCellComet(cell, from);
  }

  peek(id: string | null) {
    this.#peek = id;
    this.#recomputeTargets(!this.#moving);
    const cell = id ? this.#byId.get(id) : null;
    if (!cell) { this.#on.onHover(null, 0, 0); return; }
    const at = this.#toScreen(polar(cell.angle, RING.cell + cell.reach));
    this.#on.onHover({ kind: "cell", id: cell.spec.id }, at.x, at.y);
  }

  replay(onDate: (at: number) => void, onEnd: () => void): boolean {
    const from = replayStart(this.#cells.map((cell) => cell.spec));
    if (from === null) return false;
    const to = Math.max(Date.now(), ...this.#cells.map((cell) => cell.spec.at ?? 0));
    this.#replay = { from, to, start: this.#time, onDate, onEnd };
    this.#cutoff = from;
    this.#recomputeTargets(false);
    this.#paintHitLabels();
    this.#schedule();
    return true;
  }

  stopReplay() {
    if (!this.#replay) return;
    const { onEnd } = this.#replay;
    this.#replay = null;
    this.#cutoff = null;
    this.#recomputeTargets(!this.#moving);
    this.#paintHitLabels();
    onEnd();
  }

  dispose() {
    this.#stop();
    if (this.#resizeTimer) clearTimeout(this.#resizeTimer);
    this.#resize.disconnect();
    this.#sight.disconnect();
    document.removeEventListener("visibilitychange", this.#onVisibility);
    this.#canvas.removeEventListener("pointermove", this.#onPointerMove);
    this.#canvas.removeEventListener("pointerleave", this.#onPointerLeave);
    this.#canvas.removeEventListener("pointerdown", this.#onPointerDown);
    this.#canvas.removeEventListener("pointerup", this.#onPointerUp);
    this.#canvas.remove();
    this.#labelsHost.remove();
    this.#webBase = null;
    this.#webLayers = [];
    this.#trailBuf = null;
    this.#glowBuf = null;
    this.#slots = [];
  }

  // ------------------------------------------------------------------------------------------------- sizing & offscreen baking

  #fit(rebuildLayers = true) {
    const { clientWidth: width, clientHeight: height } = this.#host;
    if (!width || !height) return;
    const sizeChanged = width !== this.#width || height !== this.#height;
    this.#width = width;
    this.#height = height;
    this.#dpr = this.#speedKnown && !this.#glowOn ? 1 : Math.min(window.devicePixelRatio || 1, 2);

    this.#canvas.width = Math.max(1, Math.ceil(width * this.#dpr));
    this.#canvas.height = Math.max(1, Math.ceil(height * this.#dpr));

    const { left, right, top, bottom } = this.#frame;
    const across = Math.max(80, width - left - right);
    const down = Math.max(80, height - top - bottom);
    const widest = Math.max(0, ...this.#labels.map((label) => label.chars.code + label.chars.text));
    const byWidth = (across / 2 - widest * 0.9 - 10) / (RING.label + 0.12);
    const byHeight = down / 2 / RING.reach;
    const nextRadius = Math.max(48, Math.min(byWidth, byHeight));
    const radiusChanged = Math.abs(nextRadius - this.#radius) > 1.5;

    this.#radius = nextRadius;
    this.#cx = width / 2 + (left - right) / 2;
    this.#cy = height / 2 + (top - bottom) / 2;

    if (!this.#camAnim) {
      if (this.#cameraSelected) this.#syncCameraToSelection(true);
      else {
        this.#camX = width / 2;
        this.#camY = height / 2;
        this.#camZ = 1;
      }
    }

    if (rebuildLayers && (sizeChanged || radiusChanged || !this.#webBase)) {
      this.#buildInnerWeb();
      this.#glowBuf = makeBuffer(Math.max(1, Math.ceil(width / GLOW_SCALE)), Math.max(1, Math.ceil(height / GLOW_SCALE)), 1);
      this.#rebuildTelemetry();
      this.#rebuildOuterField();
      this.#warmed = false;
    }

    this.#placeDomLabels();
    this.#paintHitLabels();
    this.#schedule();
  }

  /** Pre-bake the HALOFLUX-inspired inner neural silk web (`webBase` + 3 pulsing shimmer layers + node rings + dotted chains). */
  #buildInnerWeb() {
    const rIn = Math.max(30, this.#radius * R_IN_RATIO);
    const size = Math.ceil(rIn * 2 + 6);
    const d = Math.min(this.#dpr, 1.5);
    const base = makeBuffer(size, size, d);
    const layers = [0, 1, 2].map(() => makeBuffer(size, size, d));
    const all = [base, ...layers];
    const center = size / 2;
    for (const buf of all) {
      buf.ctx.translate(center, center);
      buf.ctx.save();
      buf.ctx.beginPath();
      buf.ctx.arc(0, 0, rIn, 0, TAU);
      buf.ctx.clip();
    }

    // Subtle recessed inner disc fill
    const b = base.ctx;
    const bgGrad = b.createRadialGradient(0, 0, rIn * 0.12, 0, 0, rIn);
    bgGrad.addColorStop(0, rgbCss(this.#palette.webBgInner, this.#ink ? 0.55 : 0.95));
    bgGrad.addColorStop(1, rgbCss(this.#palette.webBgOuter, this.#ink ? 0.72 : 0.95));
    b.fillStyle = bgGrad;
    b.beginPath();
    b.arc(0, 0, rIn, 0, TAU);
    b.fill();

    // 700..1250 ultra-fine quadratic Bezier silk filaments woven across the interior disc
    const curveCount = clamp(Math.round(520 + rIn * 3.4), 560, 1250);
    const curves: WebCurve[] = [];
    const ink = this.#ink;
    for (let i = 0; i < curveCount; i += 1) {
      const a1 = hash01(i * 13.7 + 1) * TAU;
      const a2 = a1 + 0.55 + hash01(i * 17.3 + 2) * (Math.PI * 1.38);
      const p0x = Math.cos(a1) * rIn;
      const p0y = Math.sin(a1) * rIn;
      const p1x = Math.cos(a2) * rIn;
      const p1y = Math.sin(a2) * rIn;
      const cr = Math.sqrt(hash01(i * 19.1 + 3)) * rIn * 0.88;
      const ca = hash01(i * 23.9 + 4) * TAU;
      const cx = Math.cos(ca) * cr;
      const cy = Math.sin(ca) * cr;
      curves.push({ p0x, p0y, cx, cy, p1x, p1y });

      const pickLayer = hash01(i * 29.3 + 5);
      const layerIdx = pickLayer < 0.7 ? -1 : Math.floor(hash01(i * 31.7 + 6) * 3);
      const ctx = layerIdx < 0 ? b : layers[layerIdx].ctx;
      const u = hash01(i * 37.1 + 7);
      const baseA = layerIdx < 0 ? 0.025 + u * u * u * 0.24 : 0.06 + u * u * 0.30;
      const alpha = clamp(baseA * (ink ? 0.68 : 0.95), 0.015, 0.42);
      const huePick = hash01(i * 41.9 + 8);
      const col = huePick < 0.055
        ? this.#palette.accentRose
        : huePick < 0.14
          ? this.#palette.accentLav
          : huePick < 0.20
            ? this.#palette.accentCool
            : this.#palette.mono;

      ctx.strokeStyle = rgbCss(col, alpha);
      ctx.lineWidth = 0.4 + hash01(i * 43.3 + 9) * 0.65;
      ctx.beginPath();
      ctx.moveTo(p0x, p0y);
      ctx.quadraticCurveTo(cx, cy, p1x, p1y);
      ctx.stroke();
    }

    // Architectural micro-node circles & monospace coordinates scattered across the web (HALOFLUX signature)
    b.font = `500 5.5px ${MONO_FONT}`;
    b.textBaseline = "middle";
    const nodeCount = clamp(Math.round(rIn * 0.28), 28, 56);
    for (let i = 0; i < nodeCount; i += 1) {
      const rr = (0.24 + Math.sqrt(hash01(i * 53.1 + 11)) * 0.68) * rIn;
      const a = hash01(i * 59.7 + 12) * TAU;
      const px = Math.cos(a) * rr;
      const py = Math.sin(a) * rr;
      const sr = 1.6 + hash01(i * 61.3 + 13) * 2.4;
      b.strokeStyle = rgbCss(this.#palette.mono, (ink ? 0.26 : 0.42) + hash01(i * 67.1) * 0.28);
      b.lineWidth = 0.75;
      b.beginPath();
      b.arc(px, py, sr, 0, TAU);
      b.stroke();
      if (hash01(i * 71.3 + 14) < 0.38) {
        b.beginPath();
        b.arc(px + sr * 2.1, py, sr * 0.78, 0, TAU);
        b.stroke();
      }
      if (hash01(i * 73.9 + 15) < 0.34) {
        b.fillStyle = rgbCss(this.#palette.mono, ink ? 0.36 : 0.44);
        b.fillText(`m${String((i * 3 + 7) % 99).padStart(2, "0")}`, px + sr + 3.5, py);
      }
    }

    // Dotted chains of hollow micro-circles curving through the web
    b.strokeStyle = rgbCss(this.#palette.mono, ink ? 0.32 : 0.48);
    b.lineWidth = 0.75;
    for (let k = 0; k < 3; k += 1) {
      const rad = rIn * (0.42 + hash01(k * 83.1 + 21) * 0.42);
      const a0 = hash01(k * 89.3 + 22) * TAU;
      const cnt = 14 + Math.floor(hash01(k * 97.1 + 23) * 14);
      for (let i = 0; i < cnt; i += 1) {
        const a = a0 + i * 0.036;
        b.beginPath();
        b.arc(Math.cos(a) * rad, Math.sin(a) * rad, 1.8, 0, TAU);
        b.stroke();
      }
    }

    for (const buf of all) buf.ctx.restore();

    this.#webBase = base.canvas;
    this.#webLayers = layers.map((l) => l.canvas);
    this.#curves = curves;
    this.#trailBuf = makeBuffer(size, size, d);

    const runnerTarget = clamp(Math.round(140 + rIn * 0.75), 140, 260);
    this.#runners = Array.from({ length: runnerTarget }, (_, i) => this.#makeRunner(true, i));
  }

  #makeRunner(init: boolean, seedBias = 0): WebRunner {
    const idx = Math.floor(Math.random() * this.#curves.length);
    const curve = this.#curves[idx] ?? { p0x: 0, p0y: 0, cx: 0, cy: 0, p1x: 1, p1y: 0 };
    const t = init ? hash01(seedBias * 11.7 + Math.random() * 100) : 0;
    const u = 1 - t;
    const px = u * u * curve.p0x + 2 * u * t * curve.cx + t * t * curve.p1x;
    const py = u * u * curve.p0y + 2 * u * t * curve.cy + t * t * curve.p1y;
    const k = Math.random();
    let mode: 0 | 1 | 2 = 1;
    let speed = 0.14;
    if (k < 0.28) { mode = 0; speed = 0.12 + Math.random() * 0.14; }
    else if (k < 0.65) { mode = 1; speed = 0.09 + Math.random() * 0.18; }
    else if (k < 0.82) { mode = 0; speed = 0.04 + Math.random() * 0.05; }
    else if (k < 0.93) { mode = 0; speed = 0.34 + Math.random() * 0.28; }
    else { mode = 2; speed = 0.06 + Math.random() * 0.07; }
    return { curve, t, speed, mode, px, py, accent: Math.random() < 0.12 };
  }

  #rebuildTelemetry() {
    const rIn = this.#radius * R_IN_RATIO;
    const rOut = this.#radius * R_OUT_RATIO;
    const mid = (rIn + rOut) * 0.5;
    const byId = new Map(this.#spec.cells.map((c) => [c.id, c]));
    this.#slots = buildTelemetrySlots(this.#layout.segments, this.#spec.segments, byId, mid, this.#spec.cells.length);
  }

  /** Build HALOFLUX's multi-layered outer radial photonic beam strata, modulated around 360 deg by real memory density. */
  #rebuildOuterField() {
    const makeProfile = (n: number, seed: number) => {
      const prof: number[] = [];
      let v = 0.42 + hash01(seed) * 0.52;
      let run = 0;
      for (let k = 0; k < n; k += 1) {
        if (run <= 0) {
          v = clamp(v + (hash01(seed + k * 7.3) - 0.5) * 0.55, 0.22, 1);
          run = 2 + Math.floor(hash01(seed + k * 11.1) * 5);
        }
        run -= 1;
        prof.push(clamp(v + (hash01(seed + k * 13.7) - 0.5) * 0.12, 0.18, 1));
      }
      return prof;
    };

    // Sample local memory energy around 360 deg so denser / fresher memory sectors radiate richer beams
    const sectorWeight = (ang: number): number => {
      if (this.#cells.length === 0) return 0.65;
      let best = 0.42;
      for (const cell of this.#cells) {
        const d = Math.abs(normAngle(cell.angle - ang));
        if (d < 0.26) {
          const w = (0.48 + 0.52 * cell.spec.bright) * (1 - d / 0.26);
          if (w > best) best = w;
        }
      }
      return best;
    };

    const makeLayer = (
      stepDeg: number, rotK: number, lumK: number, lw: number, lenK: number, solidK: number,
      cover: number, nMin: number, nMax: number, brightP: number, dyn: "soft" | "bounce", seedOffset: number,
    ): StrandLayer => {
      const step = (stepDeg * Math.PI) / 180;
      const nb = Math.floor(TAU / step);
      const count = Math.max(8, Math.round((nb * cover) / ((nMin + nMax) / 2)));
      const wedges: OuterWedge[] = [];
      for (let j = 0; j < count; j += 1) {
        const sd = seedOffset + j * 47.3;
        const n = nMin + Math.floor(hash01(sd + 1) * (nMax - nMin));
        const i0 = Math.floor((j / count) * nb + (hash01(sd + 2) - 0.5) * (nb / count));
        const midAng = ((i0 + n / 2) * step) % TAU;
        const energy = sectorWeight(midAng);
        const bright = hash01(sd + 3) < brightP + energy * 0.18;
        const tintRoll = hash01(sd + 4);
        const tint: 0 | 1 | 2 = tintRoll < 0.62 ? 0 : tintRoll < 0.85 ? 1 : 2;
        wedges.push({
          i0,
          n,
          base: (0.34 + 0.58 * energy) * (0.72 + 0.28 * hash01(sd + 5)),
          len: 0.28 + hash01(sd + 6) * 0.42,
          kick: 0,
          ph: hash01(sd + 7) * TAU,
          ph2: hash01(sd + 8) * TAU,
          f1: 0.22 + hash01(sd + 9) * 0.36,
          f2: 0.7 + hash01(sd + 10) * 0.85,
          lum: bright ? 0.68 + hash01(sd + 11) * 0.32 : 0.18 + hash01(sd + 11) * 0.38,
          tint,
          lwK: hash01(sd + 12) < 0.18 ? 1.3 + hash01(sd + 13) * 0.55 : 0.65 + hash01(sd + 13) * 0.45,
          lenS: 0.65 + hash01(sd + 14) * 0.48,
          prof: makeProfile(n, sd + 20),
          pf: Array.from({ length: n }, (_, k) => 1 + hash01(sd + 60 + k) * 2.6),
          pp: Array.from({ length: n }, (_, k) => hash01(sd + 120 + k) * TAU),
          ds: Array.from({ length: n }, (_, k) => hash01(sd + 180 + k)),
          dsp: 0.55 + hash01(sd + 15) * 0.95,
          flow: hash01(sd + 16),
        });
      }
      return { step, rotK, lumK, lw, lenK, solidK, off: hash01(seedOffset + 99) * 0.04, dyn, wedges };
    };

    this.#strandLayers = [
      makeLayer(0.65, 0.3, 0.32, 0.55, 1.06, 0.86, 0.92, 10, 32, 0.18, "soft", 100),
      makeLayer(0.45, 0.6, 0.56, 0.78, 0.98, 0.68, 0.76, 8, 26, 0.26, "soft", 500),
      makeLayer(0.36, 1.0, 0.92, 0.95, 0.92, 0.52, 0.58, 7, 22, 0.32, "bounce", 900),
      makeLayer(1.20, 1.0, 0.48, 1.45, 0.74, 0.62, 0.28, 3, 9, 0.28, "soft", 1300),
    ];

    this.#hazes = Array.from({ length: 10 }, (_, i) => this.#makeHaze(true, i));
    this.#flares = [];
    this.#pulses = [];
    const flyerCount = clamp(Math.round(70 + this.#radius * 0.45), 70, 150);
    this.#flyers = Array.from({ length: flyerCount }, (_, i) => this.#makeFlyer(true, i));
  }

  #makeHaze(init: boolean, seedBias = 0): OuterHaze {
    const k = Math.random();
    return {
      a: (init ? hash01(seedBias * 19.3) : Math.random()) * TAU,
      w: Math.random() < 0.7 ? 0.04 + Math.random() * 0.11 : 0.14 + Math.random() * 0.18,
      len: 0.4 + Math.random() * 0.55,
      cur: init ? 0.3 + Math.random() * 0.5 : 0,
      age: init ? Math.random() * 0.7 : 0,
      life: 0.7 + Math.random() * 1.6,
      alpha: 0.12 + Math.random() * 0.24,
      tint: k < 0.5 ? 1 : k < 0.8 ? 0 : 2,
      seed: Math.random() * 1000,
    };
  }

  #makeFlyer(init: boolean, seedBias = 0): OuterFlyer {
    const r0 = this.#radius * R_OUT_RATIO + 2;
    const span = Math.max(24, this.#radius * (R_FIELD_RATIO - R_OUT_RATIO));
    return {
      a: (init ? hash01(seedBias * 27.1) : Math.random()) * TAU,
      len: 10 + (Math.random() ** 2) * (span * 0.55),
      r: init ? r0 + Math.random() * span : r0 + Math.random() * 8,
      sp: 48 + Math.random() * 135,
      lw: Math.random() < 0.12 ? 1.15 : 0.65,
      lv: Math.random() < 0.16 ? 1 : 0,
      tint: Math.random() < 0.28 ? 1 : 0,
      burst: false,
      colour: null,
    };
  }

  #spawnFlare(angle: number, colour: Rgb | null = null, boost = 1) {
    const span = Math.max(18, this.#radius * (R_FIELD_RATIO - R_OUT_RATIO));
    this.#flares.push({
      a: angle,
      w: 0.015 + Math.random() * 0.05,
      len: (10 + Math.random() * span * 0.55) * boost,
      age: 0,
      life: 0.28 + Math.random() * 0.45,
      alpha: clamp((0.55 + Math.random() * 0.45) * boost, 0.2, 1),
      seed: Math.random() * 1000,
      colour,
    });
  }

  #spawnFlyBurst(angle: number, colour: Rgb | null = null, count = 16) {
    const r0 = this.#radius * R_OUT_RATIO + 2;
    const span = Math.max(24, this.#radius * (R_FIELD_RATIO - R_OUT_RATIO));
    const spread = 0.025 + Math.random() * 0.045;
    const sp = 110 + Math.random() * 160;
    const len = 18 + Math.random() * span * 0.55;
    for (let i = 0; i < count; i += 1) {
      this.#flyers.push({
        a: angle + (i / count - 0.5) * spread + (Math.random() - 0.5) * 0.008,
        len: len * (0.65 + Math.random() * 0.45),
        r: r0 - Math.random() * 6,
        sp: sp * (0.88 + Math.random() * 0.24),
        lw: Math.random() < 0.25 ? 1.25 : 0.75,
        lv: Math.random() < 0.45 ? 2 : 1,
        tint: Math.random() < 0.35 ? 1 : 0,
        burst: true,
        colour,
      });
    }
  }

  // ------------------------------------------------------------------------------------------------- DOM labels

  #rebuildLabels() {
    this.#labelsHost.textContent = "";
    this.#labels = [];
    this.#clusterLabelEls = [];
    this.#hitLabelEls = [];

    const counts = new Map<string, number>();
    for (const cell of this.#cells) counts.set(cell.spec.segment, (counts.get(cell.spec.segment) ?? 0) + 1);
    const segTone = new Map(this.#spec.segments.map((s) => [s.id, s.tone]));

    for (const placed of this.#layout.segments) {
      const segment = this.#spec.segments.find((item) => item.id === placed.id);
      if (!segment) continue;
      const toneName = segTone.get(placed.id) ?? "hub";
      const held = segment.count ?? counts.get(placed.id) ?? 0;
      const number = held > 0 ? String(held) : "—";

      const el = document.createElement("div");
      el.className = LABEL_CLASS;
      el.dataset.ringLabel = "name";
      let code: HTMLSpanElement | null = null;
      if (segment.code) {
        code = document.createElement("span");
        code.className = "mr-1.5 font-mono text-text-3";
        code.dataset.ringLabel = "code";
        code.textContent = segment.code;
        el.appendChild(code);
      } else {
        const dot = document.createElement("span");
        dot.className = "mr-1.5 inline-block size-1.5 shrink-0 rounded-full";
        dot.setAttribute("aria-hidden", "true");
        dot.style.backgroundColor = `var(--star-${toneName})`;
        el.appendChild(dot);
      }
      el.appendChild(document.createTextNode(shortLabel(segment.label)));
      const countEl = document.createElement("span");
      countEl.className = "ml-1.5 tabular-nums text-text-2";
      countEl.dataset.ringLabel = "count";
      countEl.textContent = number;
      el.appendChild(countEl);
      this.#labelsHost.appendChild(el);

      const wide = (text: string) => [...text].reduce((sum, ch) => sum + (/[\u2e80-\uffff]/.test(ch) ? 12.5 : 7.2), 0);
      const dotW = segment.code ? 0 : 12;
      this.#labels.push({
        id: placed.id,
        mid: placed.mid,
        el,
        code,
        chars: { code: segment.code ? wide(segment.code) + 6 : 0, text: wide(`${shortLabel(segment.label)}${number}`) + 6 + dotW },
        x: 0,
        y: 0,
        shown: true,
      });
    }

    for (const cluster of this.#spec.clusters) {
      const at = this.#layout.clusters.get(cluster.id);
      if (!at || !cluster.label) continue;
      const el = document.createElement("div");
      el.className = LABEL_CLASS;
      el.dataset.ringLabel = "name";
      el.textContent = cluster.label;
      this.#labelsHost.appendChild(el);
      this.#clusterLabelEls.push({ id: cluster.id, el, pos: [at[0], at[1] - 0.08] });
    }
  }

  #placeDomLabels() {
    const unit = 1 / Math.max(1, this.#radius);
    const placed = placeLabels(this.#labels.map((item) => ({
      id: item.id,
      mid: (item.mid + this.#ringRot + TAU * 10) % TAU,
      width: (item.chars.code + item.chars.text) * unit,
      short: item.chars.text * unit,
      height: 18 * unit,
    })));
    const zoomFade = clamp(1 - (this.#camZ - 1.12) / 0.42, 0, 1);
    const focus = this.#focus();
    const segmentFocus = this.#hover?.kind === "segment" ? this.#hover.id : null;

    for (const p of placed) {
      const item = this.#labels.find((l) => l.id === p.id);
      if (!item) continue;
      item.shown = p.shown;
      item.x = p.x;
      item.y = p.y;
      item.el.style.display = p.shown && zoomFade > 0.02 ? "" : "none";
      if (item.code) item.code.style.display = p.full ? "" : "none";
      // Smooth continuous positioning along the rotating perimeter (zero horizontal snap!)
      const worldMid = item.mid + this.#ringRot;
      const rad = RING.label + 0.08 * Math.abs(Math.sin(worldMid));
      const [wx, wy] = polar(worldMid, rad);
      const sx = (this.#cx + wx * this.#radius - this.#camX) * this.#camZ + this.#width / 2;
      const sy = (this.#cy - wy * this.#radius - this.#camY) * this.#camZ + this.#height / 2;
      const shiftX = -50 + 38 * Math.sin(worldMid);
      item.el.style.transform = `translate(${shiftX.toFixed(1)}%, -50%) translate(${Math.round(sx)}px, ${Math.round(sy)}px)`;
      const on = segmentFocus === item.id || (focus !== null && Boolean(this.#layout.segments.find((s) => s.id === item.id)?.cells.some((id) => focus.has(id))));
      const baseOp = on || (!focus && !segmentFocus) ? 1 : 0.38;
      item.el.style.opacity = String(+(baseOp * zoomFade).toFixed(3));
    }
    for (const c of this.#clusterLabelEls) {
      const screen = this.#toScreen(c.pos);
      c.el.style.display = zoomFade > 0.02 ? "" : "none";
      c.el.style.opacity = String(+zoomFade.toFixed(3));
      c.el.style.transform = `translate(-50%, -50%) translate(${Math.round(screen.x)}px, ${Math.round(screen.y)}px)`;
    }
  }

  #paintHitLabels() {
    for (const el of this.#hitLabelEls) el.remove();
    if (this.#camZ > 1.3) { this.#hitLabelEls = []; return; }
    this.#hitLabelEls = [...this.#view.hits].slice(0, 12).flatMap((id) => {
      const cell = this.#byId.get(id);
      if (!cell || !cell.visible || this.#cutoff !== null) return [];
      const el = document.createElement("div");
      el.className = HIT_LABEL_CLASS;
      el.textContent = this.#on.nameOf?.(id) ?? id;
      const screen = this.#toScreen(polar(cell.angle, R_OUT_RATIO + 0.01 + cell.reach + 0.1));
      el.style.transform = `translate(-50%, -50%) translate(${Math.round(screen.x)}px, ${Math.round(screen.y)}px)`;
      this.#labelsHost.appendChild(el);
      return [el];
    });
  }

  // ------------------------------------------------------------------------------------------------- cosmic camera rig

  #cellWorldAnchor(cell: CellState): { wx: number; wy: number } {
    const ang = cell.angle + this.#ringRot;
    const r = R_OUT_RATIO + cell.reach * 0.45;
    return {
      wx: this.#cx + Math.sin(ang) * r * this.#radius,
      wy: this.#cy - Math.cos(ang) * r * this.#radius,
    };
  }

  #syncCameraToSelection(instant: boolean) {
    const targetId = this.#view.selected;
    const cell = targetId ? this.#byId.get(targetId) ?? null : null;
    this.#cameraSelected = cell && cell.visible ? cell.spec.id : null;
    if (!this.#width || !this.#height) return;

    let toX = this.#width / 2;
    let toY = this.#height / 2;
    let toZ = 1;

    if (cell && cell.visible) {
      // Lock rotation immediately when focusing a cell so the macro push-in hits the exact frame with zero drift
      this.#rotVel = 0;
      const { wx, wy } = this.#cellWorldAnchor(cell);
      toZ = this.#width >= 760 ? 2.45 : 2.05;
      // Frame the zoomed memory on the left photographic third so the floating detail card sits cleanly on the right
      const anchorX = this.#width * (this.#width >= 760 ? 0.31 : 0.28);
      const anchorY = this.#height * 0.50;
      toX = wx + (this.#width / 2 - anchorX) / toZ;
      toY = wy + (this.#height / 2 - anchorY) / toZ;
      this.#flashSlotAt(cell.angle, 0.92);
      if (!instant) {
        this.#spawnFlare(cell.angle, cell.colour, 1.2);
        this.#spawnFlyBurst(cell.angle, cell.colour, 16);
      }
    }

    if (instant || !this.#moving) {
      this.#camX = toX;
      this.#camY = toY;
      this.#camZ = toZ;
      this.#camAnim = null;
      this.#placeDomLabels();
      this.#schedule();
      return;
    }

    const swoop = this.#camZ > 1.35 && toZ > 1.35;
    this.#camAnim = {
      fromX: this.#camX,
      fromY: this.#camY,
      fromZ: this.#camZ,
      toX,
      toY,
      toZ,
      t: 0,
      dur: swoop ? 1.05 : toZ > 1.2 ? 0.85 : 0.72,
      swoop,
    };
    this.#schedule();
  }

  #stepCamera(dt: number) {
    const anim = this.#camAnim;
    if (!anim) return;
    anim.t += dt;
    const p = clamp(anim.t / anim.dur, 0, 1);
    const e = easeIO(p);
    // Logarithmic zoom for constant cinema lens speed + orbital pull-out swoop between two close-up memories
    let z = Math.exp(Math.log(anim.fromZ) + (Math.log(anim.toZ) - Math.log(anim.fromZ)) * e);
    if (anim.swoop) z *= 1 - 0.38 * Math.sin(Math.PI * e);
    this.#camZ = Math.max(1, z);
    this.#camX = anim.fromX + (anim.toX - anim.fromX) * e;
    this.#camY = anim.fromY + (anim.toY - anim.fromY) * e;
    if (p >= 1) {
      this.#camX = anim.toX;
      this.#camY = anim.toY;
      this.#camZ = anim.toZ;
      this.#camAnim = null;
    }
  }

  #applyCamera(ctx: CanvasRenderingContext2D, scale: number) {
    ctx.setTransform(
      scale * this.#camZ, 0, 0, scale * this.#camZ,
      scale * (this.#width / 2 - this.#camX * this.#camZ),
      scale * (this.#height / 2 - this.#camY * this.#camZ),
    );
  }

  // ------------------------------------------------------------------------------------------------- focus & hit-testing

  #focus(): Set<string> | null {
    const held: RingHit = this.#peek ? { kind: "cell", id: this.#peek } : this.#hover ?? (this.#view.selected ? { kind: "cell", id: this.#view.selected } : null);
    if (held) return neighbourhood(this.#spec, this.#layout, held);
    return this.#view.hits.size ? new Set(this.#view.hits) : null;
  }

  #recomputeTargets(snap: boolean) {
    const focus = this.#focus();
    const held = this.#peek ?? (this.#hover?.kind === "cell" ? this.#hover.id : null) ?? this.#view.selected;
    const heldCell = held ? this.#byId.get(held) ?? null : null;
    const segmentFocus = this.#hover?.kind === "segment" ? this.#hover.id : null;
    this.#targetFocusPresence = focus || segmentFocus ? 1 : 0;

    if (heldCell && heldCell.visible) {
      this.#sightAngle = heldCell.angle;
      this.#sightTargetLit = 1;
      this.#sightColour = heldCell.spec.state === "error" ? this.#palette.tone("correction") : heldCell.colour;
    } else {
      this.#sightTargetLit = 0;
    }

    for (const cell of this.#cells) {
      const shown = !this.#view.shown || this.#view.shown.has(cell.spec.id);
      const born = this.#cutoff === null || cell.spec.at === null || cell.spec.at <= this.#cutoff;
      cell.visible = shown && born;
      const isHeld = cell.spec.id === held;
      const inFocus = focus !== null && focus.has(cell.spec.id);
      const inSeg = segmentFocus !== null && cell.spec.segment === segmentFocus;
      cell.targetLit = isHeld ? 2.2 : !focus && !segmentFocus ? 1 : inFocus || inSeg ? 1.6 : 0.24;
      cell.targetMix = isHeld || inFocus || inSeg || this.#view.hits.has(cell.spec.id) || cell.spec.state === "error" ? 1 : 0;
      if (snap) {
        cell.curLit = cell.targetLit;
        cell.curMix = cell.targetMix;
      }
    }

    for (const link of this.#links) {
      const ends = [this.#byId.get(link.from), this.#byId.get(link.to)];
      const gone = ends.some((cell) => cell && !cell.visible);
      const touched = focus ? focus.has(link.from) && focus.has(link.to) && (link.from === held || link.to === held || !held) : false;
      const segTouched = segmentFocus ? ends.some((cell) => cell?.spec.segment === segmentFocus) : false;
      link.targetLit = gone ? 0 : touched || segTouched ? Math.min(1.4, link.strength * 2.1 + 0.45) : focus || segmentFocus ? link.strength * 0.16 : link.strength;
      link.targetMix = touched || segTouched ? 1 : 0;
      if (snap) {
        link.curLit = link.targetLit;
        link.curMix = link.targetMix;
      }
    }

    for (const label of this.#labels) {
      const on = segmentFocus === label.id || (focus !== null && Boolean(this.#layout.segments.find((s) => s.id === label.id)?.cells.some((id) => focus.has(id))));
      label.el.style.opacity = on || (!focus && !segmentFocus) ? "1" : "0.38";
    }

    if (snap) {
      this.#focusPresence = this.#targetFocusPresence;
      this.#sightCurLit = this.#sightTargetLit;
    }
    this.#schedule();
  }

  #toScreen([x, y]: Point) {
    const cosR = Math.cos(this.#ringRot);
    const sinR = Math.sin(this.#ringRot);
    const rx = x * cosR + y * sinR;
    const ry = -x * sinR + y * cosR;
    const wx = this.#cx + rx * this.#radius;
    const wy = this.#cy - ry * this.#radius;
    return {
      x: (wx - this.#camX) * this.#camZ + this.#width / 2,
      y: (wy - this.#camY) * this.#camZ + this.#height / 2,
    };
  }

  #toRing(px: number, py: number): Point {
    const wx = (px - this.#width / 2) / this.#camZ + this.#camX;
    const wy = (py - this.#height / 2) / this.#camZ + this.#camY;
    const rx = (wx - this.#cx) / this.#radius;
    const ry = (this.#cy - wy) / this.#radius;
    const cosR = Math.cos(this.#ringRot);
    const sinR = Math.sin(this.#ringRot);
    return [rx * cosR - ry * sinR, rx * sinR + ry * cosR];
  }

  #at(event: PointerEvent): [number, number] {
    const box = this.#canvas.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  }

  #segmentAt(ang: number) {
    return this.#layout.segments.find((segment) => {
      const from = segment.a0 - SEGMENT_GAP / 2;
      const span = segment.a1 - segment.a0 + SEGMENT_GAP;
      return ((ang - from) % TAU + TAU) % TAU <= span;
    }) ?? null;
  }

  #pick(px: number, py: number): RingHit {
    const [x, y] = this.#toRing(px, py);
    const r = Math.hypot(x, y);
    const ang = (Math.atan2(x, y) + TAU) % TAU;
    const slop = PICK_PX / Math.max(1, this.#radius * this.#camZ);
    const visible = this.#visibleCells();

    // 1. Inner collaborator clouds (used by ResearchRing)
    if (r < R_IN_RATIO - 0.06 && this.#layout.clusters.size > 0) {
      let bestCluster: string | null = null;
      let bestDist = Infinity;
      for (const [id, place] of this.#layout.clusters) {
        const d = Math.hypot(place[0] - x, place[1] - y);
        if (d < bestDist) { bestCluster = id; bestDist = d; }
      }
      if (bestCluster && bestDist <= Math.max(0.08, slop)) return { kind: "cluster", id: bestCluster };
    }

    // 2. Entire interactive ring surface: inner rim -> wide telemetry ring band -> memory rays -> outer photonic beam crown.
    //    Hovering or clicking ANYWHERE across this surface snaps directly onto the nearest visible memory in that sector!
    if (r >= R_IN_RATIO - 0.06 && r <= R_FIELD_RATIO + 0.04) {
      const seg = this.#segmentAt(ang);
      if (seg) {
        let bestCell: CellState | null = null;
        let bestAng = Infinity;
        for (const id of seg.cells) {
          if (!visible.has(id)) continue;
          const cell = this.#byId.get(id);
          if (!cell) continue;
          const d = angularDistance(ang, cell.angle);
          if (d < bestAng) { bestAng = d; bestCell = cell; }
        }
        if (bestCell) return { kind: "cell", id: bestCell.spec.id };
        return { kind: "segment", id: seg.id };
      }
      // Narrow inter-segment gap: catch the closest visible cell right beside the gap
      let nearest: CellState | null = null;
      let nearestAng = Infinity;
      for (const cell of this.#cells) {
        if (!cell.visible) continue;
        const d = angularDistance(ang, cell.angle);
        if (d < nearestAng) { nearestAng = d; nearest = cell; }
      }
      if (nearest && nearestAng <= Math.max(slop, SEGMENT_GAP)) return { kind: "cell", id: nearest.spec.id };
    }

    // 3. Outer category labels & centre core hover (in panorama only; while zoomed in, empty space cleanly dismisses)
    if (this.#camZ <= 1.18) {
      if (r > R_FIELD_RATIO + 0.04 && r <= RING.label + 0.24) {
        const seg = this.#segmentAt(ang);
        if (seg) return { kind: "segment", id: seg.id };
      }
      if (r <= RING.core * 0.75) return { kind: "centre" };
    }

    return null;
  }

  #visibleCells(): Set<string> {
    return new Set(this.#cells.filter((cell) => cell.visible).map((cell) => cell.spec.id));
  }

  #onPointerMove = (event: PointerEvent) => {
    const [x, y] = this.#at(event);
    const hit = event.buttons === 0 ? this.#pick(x, y) : null;
    this.#canvas.style.cursor = hit && (hit.kind === "cell" || hit.kind === "cluster")
      ? "pointer"
      : this.#view.selected && !hit
        ? "zoom-out"
        : "default";
    const same = JSON.stringify(hit) === JSON.stringify(this.#hover);
    if (same) { if (hit) this.#on.onMove(x, y); return; }
    this.#hover = hit;
    if (hit?.kind === "cell" && this.#moving) {
      const cell = this.#byId.get(hit.id);
      if (cell) {
        this.#flashSlotAt(cell.angle, 0.55);
        this.#spawnFlare(cell.angle, cell.colour, 0.85);
      }
    }
    this.#recomputeTargets(!this.#moving);
    this.#on.onHover(hit, x, y);
  };

  #onPointerLeave = () => {
    if (this.#hover === null) return;
    this.#hover = null;
    this.#recomputeTargets(!this.#moving);
    this.#on.onHover(null, 0, 0);
  };

  #onPointerDown = (event: PointerEvent) => {
    this.#down = [event.clientX, event.clientY];
  };

  #onPointerUp = (event: PointerEvent) => {
    const down = this.#down;
    this.#down = null;
    if (!down || Math.hypot(event.clientX - down[0], event.clientY - down[1]) > 4) return;
    const [x, y] = this.#at(event);
    const hit = this.#pick(x, y);
    if (hit && hit.kind !== "centre") this.#on.onOpen(hit);
    else if (this.#view.selected) this.#on.onDismiss?.();
  };

  #onVisibility = () => {
    this.#visible = document.visibilityState !== "hidden";
    this.#schedule();
  };

  // ------------------------------------------------------------------------------------------------- rhythm, comets & bursts

  #onBeat() {
    this.#layerEnv[Math.floor(Math.random() * 3)] = 1;
    if (this.#beatN % 4 === 0) {
      this.#layerEnv = [0.55 + Math.random() * 0.45, 0.55 + Math.random() * 0.45, 0.55 + Math.random() * 0.45];
    }
    // Travelling angular wave around the outer beam crown
    const dir = Math.random() < 0.5 ? 1 : -1;
    const big = this.#beatN % 6 === 0;
    const maxLife = 1.4 + Math.random() * 1.1;
    this.#pulses.push({
      c: Math.random() * TAU,
      v: dir * (0.75 + Math.random() * 1.2) * (big ? 0.72 : 1),
      w: big ? 0.36 + Math.random() * 0.24 : 0.14 + Math.random() * 0.16,
      amp: big ? 0.95 : 0.45 + Math.random() * 0.4,
      life: maxLife,
      maxLife,
    });
    // Kick a couple of outer beam wedges + subtle telemetry flicker
    for (const layer of [this.#strandLayers[1], this.#strandLayers[2]]) {
      if (!layer?.wedges.length) continue;
      for (let i = 0; i < 2; i += 1) {
        const w = layer.wedges[Math.floor(Math.random() * layer.wedges.length)];
        w.kick = 0.4 + Math.random() * 0.55;
      }
    }
    if (this.#slots.length > 0 && this.#beatN % 2 === 0) {
      this.#flickerTick += 1;
      const slot = this.#slots[Math.floor(Math.random() * this.#slots.length)];
      slot.canvas = null;
      slot.flash = Math.max(slot.flash, 0.32 + Math.random() * 0.25);
    }
    // Organic ambient multi-strand comet sweep on every third beat so the ring feels perpetually alive
    if (this.#beatN % 3 === 0 && this.#comets.length < MAX_COMETS) {
      this.#spawnAmbientComet();
    }
    if (this.#beatN % 2 === 0) {
      this.#spawnFlare(Math.random() * TAU, null, 0.8);
    }
  }

  #spawnAmbientComet() {
    const rIn = this.#radius * R_IN_RATIO;
    const targetAngle = Math.random() * TAU;
    const ca = toCanvasAng(targetAngle);
    const lines: CometLine[] = [];
    const n = 5 + Math.floor(Math.random() * 6);
    if (Math.random() < 0.52) {
      const rad = rIn * (0.48 + Math.random() * 0.36);
      const span = (0.4 + Math.random() * 0.75) * (Math.random() < 0.5 ? -1 : 1);
      const gap = 2.1 + Math.random() * 1.4;
      for (let k = 0; k < n; k += 1) {
        lines.push({ arc: true, r: Math.max(12, rad - k * gap), a0: ca - span, span, p0x: 0, p0y: 0, cx: 0, cy: 0, p1x: 0, p1y: 0 });
      }
    } else {
      const oa = ca + (Math.random() - 0.5) * 2.2;
      const orad = rIn * (0.18 + Math.random() * 0.48);
      const ox = Math.cos(oa) * orad;
      const oy = Math.sin(oa) * orad;
      const spread = 0.08 + Math.random() * 0.14;
      const bend = (0.18 + Math.random() * 0.28) * (Math.random() < 0.5 ? -1 : 1);
      for (let i = 0; i < n; i += 1) {
        const ta = ca + (i / n - 0.5) * spread;
        const p1x = Math.cos(ta) * (rIn - 1);
        const p1y = Math.sin(ta) * (rIn - 1);
        const p0x = ox + (Math.random() - 0.5) * 10;
        const p0y = oy + (Math.random() - 0.5) * 10;
        const mx = (p0x + p1x) * 0.5;
        const my = (p0y + p1y) * 0.5;
        const dx = p1x - p0x;
        const dy = p1y - p0y;
        lines.push({ arc: false, r: 0, a0: 0, span: 0, p0x, p0y, cx: mx - dy * bend, cy: my + dx * bend, p1x, p1y });
      }
    }
    const tint = Math.random() < 0.25 ? this.#palette.accentLav : this.#palette.monoBright;
    this.#comets.push({
      lines,
      life: 0,
      dur: 0.65 + Math.random() * 0.45,
      win: 0.28 + Math.random() * 0.16,
      hit: false,
      targetAngle,
      targetCellId: null,
      colour: tint,
      semantic: false,
    });
  }

  /** Converging multi-strand comet targeting a specific real memory cell (recall / live operation / replay birth). */
  #spawnCellComet(cell: CellState, from: string) {
    if (this.#comets.length >= MAX_COMETS) return;
    const rIn = this.#radius * R_IN_RATIO;
    const ca = toCanvasAng(cell.angle);
    const origin = this.#layout.clusters.get(from);
    const ox = origin ? origin[0] * this.#radius : 0;
    const oy = origin ? -origin[1] * this.#radius : 0;
    const lines: CometLine[] = [];
    const n = 7;
    const spread = 0.09;
    const bend = 0.24 * (cell.index % 2 === 0 ? 1 : -1);
    for (let i = 0; i < n; i += 1) {
      const ta = ca + (i / (n - 1) - 0.5) * spread;
      const p1x = Math.cos(ta) * (rIn - 1);
      const p1y = Math.sin(ta) * (rIn - 1);
      const p0x = ox + (i - 3) * 1.6;
      const p0y = oy + (i - 3) * 1.6;
      const mx = (p0x + p1x) * 0.5;
      const my = (p0y + p1y) * 0.5;
      const dx = p1x - p0x;
      const dy = p1y - p0y;
      lines.push({ arc: false, r: 0, a0: 0, span: 0, p0x, p0y, cx: mx - dy * bend, cy: my + dx * bend, p1x, p1y });
    }
    const col = lerpRgb(this.#palette.spark, cell.colour, 0.55);
    this.#comets.push({
      lines,
      life: 0,
      dur: SPARK_S,
      win: 0.34,
      hit: false,
      targetAngle: cell.angle,
      targetCellId: cell.spec.id,
      colour: col,
      semantic: true,
    });
    this.#schedule();
  }

  #flashSlotAt(angle: number, strength = 0.78) {
    let best: TelemetrySlot | null = null;
    let bestDist = Infinity;
    for (const slot of this.#slots) {
      const d = Math.abs(normAngle(slot.angle - angle));
      if (d < bestDist) { bestDist = d; best = slot; }
    }
    if (best && bestDist < 0.24) best.flash = Math.max(best.flash, strength);
  }

  #triggerRipple(cell: CellState) {
    if (this.#ripples.length >= MAX_RIPPLES) this.#ripples.shift();
    const [rx, ry] = polar(cell.angle, RING.cell + cell.reach);
    this.#ripples.push({ x: rx * this.#radius, y: -ry * this.#radius, start: this.#time, colour: cell.colour });
  }

  #scheduleCellSparks(t: number) {
    const before = this.#lastSparkCheck;
    this.#lastSparkCheck = t;
    if (this.#replay) return;
    for (const cell of this.#cells) {
      if (!cell.spec.spark || !cell.visible) continue;
      const beats = Math.floor((t + cell.phase * cell.period) / cell.period) - Math.floor((before + cell.phase * cell.period) / cell.period);
      if (beats > 0 && t > 0.4) this.#spawnCellComet(cell, "centre");
    }
  }

  #advanceReplay() {
    if (!this.#replay) return;
    const { from, to, start, onDate } = this.#replay;
    const k = Math.min(1, (this.#time - start) / REPLAY_S);
    const before = this.#cutoff ?? from;
    const cutoff = from + (to - from) * k;
    this.#cutoff = cutoff;
    for (const cell of this.#cells) {
      const at = cell.spec.at;
      const shown = !this.#view.shown || this.#view.shown.has(cell.spec.id);
      if (at !== null && at > before && at <= cutoff && shown) {
        cell.flash = 1;
        this.#spawnCellComet(cell, "centre");
      }
    }
    this.#recomputeTargets(false);
    onDate(cutoff);
    if (k >= 1) this.stopReplay();
  }

  // ------------------------------------------------------------------------------------------------- animation loop

  #stop() {
    cancelAnimationFrame(this.#raf);
    this.#raf = 0;
    this.#lastFrameAt = 0;
    this.#sampled = 0;
  }

  #schedule() {
    if (!this.#visible || !this.#inView || !this.#width || !this.#height) { this.#stop(); return; }
    if (!this.#raf) this.#raf = requestAnimationFrame(this.#tick);
  }

  #tick = (now: number) => {
    this.#raf = 0;
    const dt = this.#lastFrameAt ? Math.min(0.05, (now - this.#lastFrameAt) / 1000) : 1 / 60;
    this.#lastFrameAt = now;

    // Warm up a paused picture once so runners and beams are richly populated even in static mode (WCAG 2.2.2)
    if (!this.#warmed) {
      this.#warmed = true;
      for (let i = 0; i < 8; i += 1) this.#stepSimulation(0.08);
    }

    if (this.#moving) {
      this.#time += dt;
      this.#stepCamera(dt);
      this.#stepSimulation(dt);
      this.#advanceReplay();
      this.#scheduleCellSparks(this.#time);
    }
    this.#stepFocusEase(this.#moving ? dt : 1);
    this.#placeDomLabels();
    this.#renderFrame();

    if (this.#peek) {
      const cell = this.#byId.get(this.#peek);
      if (cell) {
        const at = this.#toScreen(polar(cell.angle, RING.cell + cell.reach));
        this.#on.onMove(at.x, at.y);
      }
    }

    this.#watchSpeed();
    if (this.#moving) this.#schedule();
  };

  #stepSimulation(dt: number) {
    const tempo = this.#spec.live ? 1.55 : 0.72;
    this.#beatT -= dt;
    this.#sinceBeat += dt;
    if (this.#beatT <= 0) {
      this.#beatT += (BEAT_PATTERN[this.#beatI % BEAT_PATTERN.length] * 1.1) / tempo;
      this.#beatI += 1;
      this.#sinceBeat = 0;
      this.#beatN += 1;
      this.#onBeat();
    }
    this.#env = Math.exp(-this.#sinceBeat * 4.2);

    // Majestic continuous astrolabe rotation: magnetically brakes to a steady stop when hovering a memory slice so clicking is effortless
    const zoomedOrLocked = Boolean(this.#cameraSelected || this.#peek || this.#camZ > 1.08);
    const hoverCell = this.#hover?.kind === "cell";
    const targetRotVel = zoomedOrLocked || hoverCell ? 0 : this.#hover ? 0.008 : (0.056 + this.#env * 0.022) * tempo;
    this.#rotVel += (targetRotVel - this.#rotVel) * Math.min(1, dt * (zoomedOrLocked || hoverCell ? 12 : 4.2));
    if (!zoomedOrLocked) this.#ringRot = (this.#ringRot + this.#rotVel * dt) % TAU;

    // Inner neural silk web counter-rotates gently against the telemetry ring for genuine cosmic parallax depth
    this.#webRot -= dt * (0.02 + this.#env * 0.04) * tempo;
    for (let k = 0; k < 3; k += 1) this.#layerEnv[k] *= Math.exp(-dt * 2.1);
    for (const cell of this.#cells) if (cell.flash > 0) cell.flash = Math.max(0, cell.flash - dt * 1.35);
    for (const slot of this.#slots) if (slot.flash > 0) slot.flash = Math.max(0, slot.flash - dt * 2.0);

    // Advance persistent neural web runners on trailC
    if (this.#trailBuf && this.#curves.length > 0) {
      const { ctx, canvas } = this.#trailBuf;
      const rIn = this.#radius * R_IN_RATIO;
      const size = rIn * 2 + 6;
      const center = size / 2;
      const surge = 0.55 + 1.9 * this.#env;
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = rgbCss([0, 0, 0], 0.055 + this.#env * 0.045);
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.globalCompositeOperation = "source-over";
      ctx.save();
      ctx.translate(center, center);
      ctx.lineCap = "round";
      const mainCol = this.#ink ? this.#palette.spark : this.#palette.monoBright;
      const accCol = this.#palette.accentRose;
      for (let i = 0; i < this.#runners.length; i += 1) {
        const r = this.#runners[i];
        const v = r.mode === 1 ? r.speed * surge : r.mode === 2 ? r.speed + 1.1 * r.t * r.t : r.speed;
        r.t += dt * 0.55 * tempo * v;
        if (r.t >= 1) { this.#runners[i] = this.#makeRunner(false); continue; }
        const u = 1 - r.t;
        const nx = u * u * r.curve.p0x + 2 * u * r.t * r.curve.cx + r.t * r.t * r.curve.p1x;
        const ny = u * u * r.curve.p0y + 2 * u * r.t * r.curve.cy + r.t * r.t * r.curve.p1y;
        ctx.strokeStyle = rgbCss(r.accent ? accCol : mainCol, r.accent ? (this.#ink ? 0.68 : 0.85) : (this.#ink ? 0.42 : 0.65));
        ctx.lineWidth = r.accent ? 1.25 : 0.85;
        ctx.beginPath();
        ctx.moveTo(r.px, r.py);
        ctx.lineTo(nx, ny);
        ctx.stroke();
        r.px = nx;
        r.py = ny;
      }
      ctx.restore();
    }

    // Advance outer pulses, beam wedges, hazes, flares & flyers
    for (let i = this.#pulses.length - 1; i >= 0; i -= 1) {
      const p = this.#pulses[i];
      p.c = (p.c + p.v * dt + TAU) % TAU;
      p.life -= dt;
      if (p.life <= 0) this.#pulses.splice(i, 1);
    }
    const t = this.#time;
    for (const layer of this.#strandLayers) {
      for (const w of layer.wedges) {
        const am = ((w.i0 + w.n * 0.5) * layer.step + layer.off) % TAU;
        w.flow += dt * w.dsp * (0.4 + 1.4 * this.#env);
        let pVal = 0;
        for (const pl of this.#pulses) {
          const envP = Math.min(1, pl.life / 0.45) * Math.min(1, (pl.maxLife - pl.life) / 0.16 + 0.3);
          const d = normAngle(am - pl.c) / pl.w;
          pVal += pl.amp * envP * Math.exp(-d * d);
        }
        if (layer.dyn === "bounce") {
          const idle = w.base * (0.36 + 0.14 * Math.sin(t * 0.85 + w.ph));
          const tgt = Math.min(1, idle + pVal * 0.65 + w.kick * 0.55);
          w.kick *= Math.exp(-dt * 2.4);
          w.len += (tgt - w.len) * Math.min(1, (tgt > w.len ? 12 : 2.2) * dt);
        } else {
          const n1 = 0.5 + 0.5 * Math.sin(t * w.f1 + w.ph);
          const n2 = 0.5 + 0.5 * Math.sin(t * w.f2 + w.ph2);
          const idle = w.base * (0.4 + 0.3 * n1 + 0.14 * n2);
          const tgt = Math.min(1.02, (idle + pVal * 0.55 + w.kick * 0.48) * w.lenS);
          w.kick *= Math.exp(-dt * 1.8);
          w.len += (tgt - w.len) * Math.min(1, (tgt > w.len ? 5 : 1.4) * dt);
        }
      }
    }
    for (let i = this.#hazes.length - 1; i >= 0; i -= 1) {
      const h = this.#hazes[i];
      h.age += dt;
      h.cur += (h.len - h.cur) * Math.min(1, 7 * dt);
      if (h.age > h.life + 0.65) this.#hazes.splice(i, 1);
    }
    if (this.#hazes.length < 10 && Math.random() < 0.18) this.#hazes.push(this.#makeHaze(false));

    for (let i = this.#flares.length - 1; i >= 0; i -= 1) {
      this.#flares[i].age += dt;
      if (this.#flares[i].age > this.#flares[i].life) this.#flares.splice(i, 1);
    }

    const rLimit = this.#radius * R_FIELD_RATIO;
    const flyK = 0.72 + 0.7 * this.#env;
    for (let i = this.#flyers.length - 1; i >= 0; i -= 1) {
      const f = this.#flyers[i];
      f.r += f.sp * dt * flyK;
      if (f.r - f.len > rLimit) {
        if (f.burst) this.#flyers.splice(i, 1);
        else this.#flyers[i] = this.#makeFlyer(false);
      }
    }

    // Advance comets and fire rim flash + outward burst on arrival
    for (let i = this.#comets.length - 1; i >= 0; i -= 1) {
      const c = this.#comets[i];
      c.life += dt;
      const p = easeIO(Math.min(1, c.life / c.dur));
      const head = Math.min(1, p * (1 + c.win));
      if (head >= 1 && !c.hit) {
        c.hit = true;
        this.#flashSlotAt(c.targetAngle, c.semantic ? 0.92 : 0.58);
        this.#spawnFlare(c.targetAngle, c.semantic ? c.colour : null, c.semantic ? 1.15 : 0.75);
        this.#spawnFlyBurst(c.targetAngle, c.semantic ? c.colour : null, c.semantic ? 14 : 8);
        if (c.targetCellId) {
          const cell = this.#byId.get(c.targetCellId);
          if (cell) {
            cell.flash = 1;
            this.#triggerRipple(cell);
          }
        }
      }
      if (c.life > c.dur + 0.25) this.#comets.splice(i, 1);
    }

    this.#ripples = this.#ripples.filter((r) => this.#time - r.start < 0.85);
  }

  #stepFocusEase(dt: number) {
    const k = dt >= 1 ? 1 : 1 - Math.exp(-dt * 11);
    this.#focusPresence += (this.#targetFocusPresence - this.#focusPresence) * k;
    this.#sightCurLit += (this.#sightTargetLit - this.#sightCurLit) * k;
    for (const cell of this.#cells) {
      cell.curLit += (cell.targetLit - cell.curLit) * k;
      cell.curMix += (cell.targetMix - cell.curMix) * k;
    }
    for (const link of this.#links) {
      link.curLit += (link.targetLit - link.curLit) * k;
      link.curMix += (link.targetMix - link.curMix) * k;
    }
  }

  // ------------------------------------------------------------------------------------------------- full-frame compositor

  #renderFrame() {
    const ctx = this.#ctx;
    const w = this.#width;
    const h = this.#height;
    const cx = this.#cx;
    const cy = this.#cy;
    const R = this.#radius;
    const rIn = R * R_IN_RATIO;
    const rOut = R * R_OUT_RATIO;
    const ink = this.#ink;
    const blendLight: GlobalCompositeOperation = ink ? "source-over" : "lighter";

    // Prepare downscaled optical glow buffer (dark mode only)
    const glow = !ink && this.#glowOn ? this.#glowBuf : null;
    if (glow) {
      glow.ctx.setTransform(1, 0, 0, 1, 0, 0);
      glow.ctx.clearRect(0, 0, glow.canvas.width, glow.canvas.height);
      this.#applyCamera(glow.ctx, 1 / GLOW_SCALE);
      glow.ctx.globalCompositeOperation = "lighter";
    }

    // ---- Layer 0: Seamless page ground + multi-depth cosmic parallax field ----
    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = rgbCss(this.#palette.ground);
    ctx.fillRect(0, 0, w, h);
    this.#drawCosmicBackdrop(ctx, w, h);

    // Enter cosmic cinema camera transform for the astrolabe universe
    this.#applyCamera(ctx, this.#dpr);

    // ---- Layer 1: Counter-rotating inner neural silk web + streaming runners + rim occlusion ----
    if (this.#webBase && this.#trailBuf) {
      const ws = rIn * 2 + 6;
      const half = ws / 2;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(this.#webRot);
      ctx.globalAlpha = 1 - this.#focusPresence * 0.34;
      ctx.drawImage(this.#webBase, -half, -half, ws, ws);
      ctx.globalCompositeOperation = blendLight;
      this.#webLayers.forEach((layer, k) => {
        ctx.globalAlpha = clamp((0.16 + 0.72 * this.#layerEnv[k]) * (1 - this.#focusPresence * 0.4), 0.04, 0.92);
        ctx.drawImage(layer, -half, -half, ws, ws);
      });
      ctx.globalAlpha = 1 - this.#focusPresence * 0.25;
      ctx.drawImage(this.#trailBuf.canvas, -half, -half, ws, ws);
      ctx.restore();

      // Inner rim occlusion gradient separates the neural web plane from the architectural ring band
      ctx.save();
      ctx.translate(cx, cy);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      const occl = ctx.createRadialGradient(0, 0, rIn * 0.68, 0, 0, rIn);
      occl.addColorStop(0, rgbCss(this.#palette.rimOcclude, 0));
      occl.addColorStop(1, rgbCss(this.#palette.rimOcclude, ink ? 0.55 : 0.82));
      ctx.fillStyle = occl;
      ctx.beginPath();
      ctx.arc(0, 0, rIn, 0, TAU);
      ctx.arc(0, 0, rIn * 0.68, 0, TAU, true);
      ctx.fill("evenodd");
      ctx.restore();
    }

    // ---- Layers 2..6: Rotating astrolabe coordinate frame (`#ringRot`) ----
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(this.#ringRot);
    if (glow) {
      glow.ctx.save();
      glow.ctx.translate(cx, cy);
      glow.ctx.rotate(this.#ringRot);
    }

    this.#drawRelations(ctx, glow?.ctx ?? null, 0, 0, R, blendLight);
    if (this.#spec.live) this.#drawLiveSweep(ctx, 0, 0, rIn, blendLight);
    this.#drawClusters(ctx, 0, 0, R, blendLight);
    this.#drawComets(ctx, glow?.ctx ?? null, 0, 0, rIn, blendLight);
    this.#drawOuterField(ctx, glow?.ctx ?? null, 0, 0, R, rOut, blendLight);
    this.#drawRingBand(ctx, glow?.ctx ?? null, 0, 0, rIn, rOut, blendLight);
    this.#drawSightBeam(ctx, glow?.ctx ?? null, 0, 0, R, blendLight);
    this.#drawCells(ctx, glow?.ctx ?? null, 0, 0, R, blendLight);
    this.#drawRipples(ctx, 0, 0, blendLight);

    ctx.restore();
    if (glow) glow.ctx.restore();

    // Upright centre reticle emblem at `(cx, cy)` in camera space
    if (glow) {
      glow.ctx.save();
      glow.ctx.translate(cx, cy);
    }
    this.#drawCentreEmblem(ctx, glow?.ctx ?? null, cx, cy, R, blendLight);
    if (glow) glow.ctx.restore();

    // ---- Layer 7: Soft optical bloom composite (dark mode) ----
    if (glow) {
      ctx.save();
      ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
      ctx.globalCompositeOperation = "lighter";
      if (this.#hasFilter) ctx.filter = "blur(5px)";
      ctx.globalAlpha = 0.82;
      ctx.drawImage(glow.canvas, 0, 0, glow.canvas.width * GLOW_SCALE, glow.canvas.height * GLOW_SCALE);
      if (this.#hasFilter) ctx.filter = "none";
      ctx.restore();
    }

    // ---- Layer 8: Screen-space macro target lock reticle + optical leader line to the floating preview card ----
    this.#drawZoomCallout(ctx, w, h);
  }

  /** Multi-depth cosmic starfield (dark) / subtle blueprint drafting crosses (light) with genuine camera parallax. */
  #drawCosmicBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const ink = this.#ink;
    const dx = this.#camX - w / 2;
    const dy = this.#camY - h / 2;
    const zoomShift = this.#camZ - 1;
    const t = this.#time;
    const cols: readonly Rgb[] = [this.#palette.monoBright, this.#palette.accentLav, this.#palette.accentCool];

    ctx.save();
    ctx.globalCompositeOperation = ink ? "source-over" : "lighter";
    for (const s of this.#bgStars) {
      const z = 1 + zoomShift * s.depth;
      const sx = w / 2 + (s.nx * w - dx * s.depth) * z;
      const sy = h / 2 + (s.ny * h - dy * s.depth) * z;
      if (sx < -6 || sx > w + 6 || sy < -6 || sy > h + 6) continue;
      const twinkle = 0.7 + 0.3 * Math.sin(t * (0.8 + s.depth * 1.4) + s.phase);
      const a = s.alpha * twinkle * (ink ? 0.22 : 0.72);
      ctx.fillStyle = rgbCss(cols[s.tint], a);
      if (ink) {
        // Ultra-delicate blueprint registration micro-crosses on porcelain paper
        if (s.size > 1.8) {
          ctx.fillRect(sx - 2.2, sy - 0.35, 4.4, 0.7);
          ctx.fillRect(sx - 0.35, sy - 2.2, 0.7, 4.4);
        } else {
          ctx.fillRect(sx - 0.6, sy - 0.6, 1.2, 1.2);
        }
      } else {
        const sz = s.size * (0.85 + 0.3 * z);
        ctx.fillRect(sx - sz * 0.5, sy - sz * 0.5, sz, sz);
      }
    }
    ctx.restore();
  }

  /** Screen-space precision target lock + elbowed HALOFLUX leader line pointing straight to the zoomed local preview card. */
  #drawZoomCallout(ctx: CanvasRenderingContext2D, w: number, h: number) {
    if (this.#camZ <= 1.12 || !this.#cameraSelected) return;
    const cell = this.#byId.get(this.#cameraSelected);
    if (!cell || !cell.visible) return;

    const lockK = clamp((this.#camZ - 1.12) / 0.85, 0, 1);
    const col = cell.spec.state === "error" ? this.#palette.tone("correction") : cell.colour;
    const tipR = R_OUT_RATIO + cell.reach * (1 + 0.24);
    const screen = this.#toScreen(polar(cell.angle, tipR));
    const sx = screen.x;
    const sy = screen.y;
    const ink = this.#ink;

    ctx.save();
    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";

    // 1. Animated closing corner brackets + rotating dashed rangefinder circle around the locked star
    const br = 18 + (1 - lockK) * 14;
    const arm = 6;
    ctx.strokeStyle = rgbCss(col, 0.92 * lockK);
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    // Top-left, top-right, bottom-right, bottom-left precision brackets
    ctx.moveTo(sx - br, sy - br + arm); ctx.lineTo(sx - br, sy - br); ctx.lineTo(sx - br + arm, sy - br);
    ctx.moveTo(sx + br - arm, sy - br); ctx.lineTo(sx + br, sy - br); ctx.lineTo(sx + br, sy - br + arm);
    ctx.moveTo(sx + br, sy + br - arm); ctx.lineTo(sx + br, sy + br); ctx.lineTo(sx + br - arm, sy + br);
    ctx.moveTo(sx - br + arm, sy + br); ctx.lineTo(sx - br, sy + br); ctx.lineTo(sx - br, sy + br - arm);
    ctx.stroke();

    ctx.strokeStyle = rgbCss(ink ? col : this.#palette.monoBright, 0.48 * lockK);
    ctx.lineWidth = 0.8;
    const rot = this.#time * 0.55;
    for (let i = 0; i < 3; i += 1) {
      const a0 = rot + (i * TAU) / 3;
      ctx.beginPath();
      ctx.arc(sx, sy, br + 6, a0, a0 + 0.65);
      ctx.stroke();
    }

    // 2. Crisp elbowed optical leader beam linking the locked star straight to the right-side floating preview card
    const cardW = Math.min(352, w * 0.46);
    const cardLeft = w - cardW - 18;
    if (cardLeft > sx + 48 && w >= 640) {
      const x0 = sx + br + 8;
      const y0 = sy;
      const elbowX = Math.min(cardLeft - 24, x0 + 34);
      const elbowY = clamp(sy - 18, 48, h - 48);
      const xEnd = cardLeft;

      ctx.strokeStyle = rgbCss(col, 0.72 * lockK);
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(elbowX, elbowY);
      ctx.lineTo(xEnd, elbowY);
      ctx.stroke();

      // Anchor nodes at both ends of the optical leader beam
      ctx.fillStyle = rgbCss(ink ? col : this.#palette.monoBright, 0.95 * lockK);
      ctx.fillRect(x0 - 1.8, y0 - 1.8, 3.6, 3.6);
      ctx.fillRect(xEnd - 2, elbowY - 2, 4, 4);

      // Subtle traveling light pulse gliding from the locked star into the card
      const phase = (this.#time * 0.85) % 1;
      const px = elbowX + (xEnd - elbowX) * phase;
      ctx.fillStyle = rgbCss(ink ? col : this.#palette.monoBright, 0.9 * lockK * Math.sin(Math.PI * phase));
      ctx.fillRect(px - 2.2, elbowY - 1.2, 4.4, 2.4);
    }

    ctx.restore();
  }

  #drawRelations(
    ctx: CanvasRenderingContext2D,
    gCtx: CanvasRenderingContext2D | null,
    cx: number,
    cy: number,
    R: number,
    blendLight: GlobalCompositeOperation,
  ) {
    if (!this.#links.length) return;
    const ink = this.#ink;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.globalCompositeOperation = blendLight;
    ctx.lineCap = "round";

    for (const link of this.#links) {
      if (link.curLit <= 0.015) continue;
      const col = lerpRgb(link.restColour, link.colour, link.curMix);
      const baseA = clamp(link.curLit * (ink ? 0.42 : 0.36), 0.03, 0.88);
      ctx.strokeStyle = rgbCss(col, baseA);
      ctx.lineWidth = 0.75 + link.curMix * 1.1;
      ctx.beginPath();
      link.points.forEach(([x, y], idx) => {
        const sx = x * R * (R_IN_RATIO / RING.foot);
        const sy = -y * R * (R_IN_RATIO / RING.foot);
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.stroke();

      if (gCtx && link.curMix > 0.35) {
        gCtx.strokeStyle = rgbCss(col, 0.42 * link.curMix);
        gCtx.lineWidth = 2.6;
        gCtx.beginPath();
        link.points.forEach(([x, y], idx) => {
          const sx = x * R * (R_IN_RATIO / RING.foot);
          const sy = -y * R * (R_IN_RATIO / RING.foot);
          if (idx === 0) gCtx.moveTo(sx, sy);
          else gCtx.lineTo(sx, sy);
        });
        gCtx.stroke();
      }

      if (link.flow) {
        const k = (((this.#time * 0.22 - link.seed) % 1) + 1) % 1;
        const [hx, hy] = along(link.points, k);
        const sx = hx * R * (R_IN_RATIO / RING.foot);
        const sy = -hy * R * (R_IN_RATIO / RING.foot);
        const envK = Math.sin(Math.PI * k);
        const beadCol = ink ? col : lerpRgb(col, this.#palette.monoBright, 0.55);
        ctx.fillStyle = rgbCss(beadCol, clamp(link.curLit * envK * (ink ? 0.9 : 1), 0, 1));
        const sz = 1.6 + link.curMix * 1.2;
        ctx.fillRect(sx - sz, sy - sz, sz * 2, sz * 2);
      }
    }
    ctx.restore();
  }

  #drawLiveSweep(ctx: CanvasRenderingContext2D, cx: number, cy: number, rIn: number, blendLight: GlobalCompositeOperation) {
    const head = toCanvasAng((this.#time * 0.85) % TAU);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.globalCompositeOperation = blendLight;
    const sweepSteps = 14;
    for (let i = 0; i < sweepSteps; i += 1) {
      const f0 = i / sweepSteps;
      const f1 = (i + 1) / sweepSteps;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, rIn, head - f1 * 0.52, head - f0 * 0.52);
      ctx.closePath();
      ctx.fillStyle = rgbCss(this.#palette.accentCool, (1 - f0) * (1 - f0) * (this.#ink ? 0.05 : 0.08));
      ctx.fill();
    }
    ctx.strokeStyle = rgbCss(this.#palette.accentCool, this.#ink ? 0.45 : 0.65);
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(head) * rIn, Math.sin(head) * rIn);
    ctx.stroke();
    ctx.restore();
  }

  #drawClusters(ctx: CanvasRenderingContext2D, cx: number, cy: number, R: number, blendLight: GlobalCompositeOperation) {
    if (!this.#spec.clusters.length) return;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.globalCompositeOperation = blendLight;
    for (const cluster of this.#spec.clusters) {
      const at = this.#layout.clusters.get(cluster.id);
      if (!at) continue;
      const x = at[0] * R;
      const y = -at[1] * R;
      const col = this.#palette.tone(cluster.tone);
      const pulse = cluster.live ? 1 + 0.2 * Math.sin(this.#time * 4.5) : 1;
      const r0 = 7 * pulse;
      ctx.strokeStyle = rgbCss(col, 0.75);
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.arc(x, y, r0, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = rgbCss(col, 0.35);
      ctx.beginPath();
      ctx.arc(x, y, r0 * 1.65, this.#time * 0.7, this.#time * 0.7 + Math.PI * 1.1);
      ctx.stroke();
      ctx.fillStyle = rgbCss(this.#ink ? col : this.#palette.monoBright, 0.95);
      ctx.fillRect(x - 1.8, y - 1.8, 3.6, 3.6);
    }
    ctx.restore();
  }

  #drawComets(
    ctx: CanvasRenderingContext2D,
    gCtx: CanvasRenderingContext2D | null,
    cx: number,
    cy: number,
    rIn: number,
    blendLight: GlobalCompositeOperation,
  ) {
    if (!this.#comets.length) return;
    const ink = this.#ink;
    const evalLine = (l: CometLine, t: number): [number, number] => {
      if (l.arc) {
        const r = l.r + (rIn - 1 - l.r) * t * t;
        const a = l.a0 + l.span * t;
        return [Math.cos(a) * r, Math.sin(a) * r];
      }
      const u = 1 - t;
      return [u * u * l.p0x + 2 * u * t * l.cx + t * t * l.p1x, u * u * l.p0y + 2 * u * t * l.cy + t * t * l.p1y];
    };
    const strokeBundle = (target: CanvasRenderingContext2D, c: CometBundle, t0: number, t1: number, steps: number) => {
      target.beginPath();
      for (const l of c.lines) {
        for (let s = 0; s <= steps; s += 1) {
          const [px, py] = evalLine(l, t0 + ((t1 - t0) * s) / steps);
          if (s === 0) target.moveTo(px, py);
          else target.lineTo(px, py);
        }
      }
      target.stroke();
    };

    ctx.save();
    ctx.translate(cx, cy);
    ctx.globalCompositeOperation = blendLight;
    ctx.lineCap = "round";

    for (const c of this.#comets) {
      const p = easeIO(Math.min(1, c.life / c.dur));
      const head = Math.min(1, p * (1 + c.win));
      const tail = Math.max(0, p * (1 + c.win) - c.win);
      const fade = c.life > c.dur ? Math.max(0, 1 - (c.life - c.dur) / 0.25) : 1;
      if (fade <= 0.01) continue;

      ctx.strokeStyle = rgbCss(c.colour, clamp((ink ? 0.38 : 0.48) * fade, 0, 1));
      ctx.lineWidth = 0.9;
      strokeBundle(ctx, c, tail, head, 14);

      const hs = head - (head - tail) * 0.36;
      ctx.strokeStyle = rgbCss(c.colour, clamp((ink ? 0.85 : 0.95) * fade, 0, 1));
      ctx.lineWidth = 1.55;
      strokeBundle(ctx, c, hs, head, 7);

      if (gCtx) {
        gCtx.strokeStyle = rgbCss(c.colour, 0.5 * fade);
        gCtx.lineWidth = 2.6;
        strokeBundle(gCtx, c, hs, head, 6);
      }
    }
    ctx.restore();
  }

  /** HALOFLUX's signature multi-layer outer photonic radiation field around the full 360-degree ring. */
  #drawOuterField(
    ctx: CanvasRenderingContext2D,
    gCtx: CanvasRenderingContext2D | null,
    cx: number,
    cy: number,
    R: number,
    rOut: number,
    blendLight: GlobalCompositeOperation,
  ) {
    const ink = this.#ink;
    const r0 = rOut + 2;
    const rMax = R * R_FIELD_RATIO;
    const span = Math.max(16, rMax - r0);
    const dim = 1 - this.#focusPresence * 0.48;

    const mkRadialGrad = (c0: Rgb, a0: number, c1: Rgb, a1: number, aEnd: number) => {
      const g = ctx.createRadialGradient(0, 0, r0, 0, 0, rMax);
      g.addColorStop(0, rgbCss(c0, a0));
      g.addColorStop(0.45, rgbCss(c1, a1));
      g.addColorStop(1, rgbCss(c1, aEnd));
      return g;
    };
    const gradMono = mkRadialGrad(this.#palette.monoBright, ink ? 0.72 : 0.95, this.#palette.mono, ink ? 0.42 : 0.55, 0);
    const gradLav = mkRadialGrad(this.#palette.accentLav, ink ? 0.68 : 0.92, this.#palette.accentLav, ink ? 0.36 : 0.5, 0);
    const gradCool = mkRadialGrad(this.#palette.accentCool, ink ? 0.68 : 0.9, this.#palette.accentCool, ink ? 0.34 : 0.48, 0);
    const grads = [gradMono, gradLav, gradCool];

    ctx.save();
    ctx.translate(cx, cy);
    ctx.globalCompositeOperation = blendLight;
    ctx.lineCap = "butt";

    // L0: Optical haze fan bundles (very dense faint hairlines forming soft radial light wedges)
    for (const h of this.#hazes) {
      const aIn = Math.min(1, h.age / 0.16);
      const aOut = h.age > h.life ? Math.max(0, 1 - (h.age - h.life) / 0.65) : 1;
      const envH = aIn * aOut * (0.88 + 0.12 * Math.sin(h.age * 16));
      if (envH <= 0.01) continue;
      const L = h.cur * span;
      ctx.beginPath();
      let k = 0;
      const step = 0.0085;
      for (let a = h.a - h.w * 0.5; a <= h.a + h.w * 0.5; a += step, k += 1) {
        const ca = Math.cos(toCanvasAng(a));
        const sa = Math.sin(toCanvasAng(a));
        const l = L * (0.45 + 0.55 * hash01(h.seed + k));
        ctx.moveTo(ca * r0, sa * r0);
        ctx.lineTo(ca * (r0 + l), sa * (r0 + l));
      }
      ctx.strokeStyle = grads[h.tint];
      ctx.globalAlpha = clamp(h.alpha * envH * (ink ? 0.32 : 0.48) * dim, 0, 1);
      ctx.lineWidth = 0.55;
      ctx.stroke();
    }

    // L1..L3: Stacked radial beam strata with staircase profiles, flowing dashes & crisp pinpoint tips
    const dashBuf: number[] = [];
    const tipBuf: number[] = [];
    const EDGE_A = [0.28, 0.62, 1];
    const t = this.#time;

    for (let li = 0; li < this.#strandLayers.length; li += 1) {
      const layer = this.#strandLayers[li];
      const collect = li === 2;
      for (const w of layer.wedges) {
        const L = w.len * span * layer.lenK;
        if (L < 3) continue;
        const alpha = clamp(w.lum * layer.lumK * (0.32 + 0.68 * Math.min(1, w.len * 1.7)) * (ink ? 0.62 : 0.88) * dim, 0, 1);
        if (alpha < 0.008) continue;

        const paths = [new Path2D(), new Path2D(), new Path2D()];
        for (let k = 0; k < w.n; k += 1) {
          const ang = toCanvasAng((w.i0 + k + 0.5) * layer.step + layer.off);
          const ca = Math.cos(ang);
          const sa = Math.sin(ang);
          const edge = Math.sin((Math.PI * (k + 0.5)) / w.n);
          const b = edge < 0.38 ? 0 : edge < 0.72 ? 1 : 2;
          const pr = w.prof[k];
          const l = L * pr * (0.48 + 0.52 * Math.sqrt(edge)) * (0.92 + 0.08 * Math.sin(t * w.pf[k] + w.pp[k]));
          const solid = l * (layer.solidK + 0.28 * pr * (1 - layer.solidK));
          paths[b].moveTo(ca * r0, sa * r0);
          paths[b].lineTo(ca * (r0 + solid), sa * (r0 + solid));
          if (collect) {
            const tail = l - solid;
            const da = alpha * EDGE_A[b];
            if (tail > 4) {
              for (let d = 0; d < 2; d += 1) {
                const ph = (w.flow + w.ds[k] + d * 0.5) % 1;
                const s0 = solid + tail * ph;
                const s1 = Math.min(l, s0 + 2.4 + tail * 0.2 * (1 - ph * 0.5));
                if (s1 > s0) dashBuf.push(ca, sa, s0, s1, da);
              }
            }
            if ((k + Math.floor(t * 10)) % 4 === 0) tipBuf.push(ca, sa, l, da);
          }
        }
        ctx.strokeStyle = grads[w.tint];
        ctx.lineWidth = layer.lw * w.lwK;
        for (let b = 0; b < 3; b += 1) {
          ctx.globalAlpha = alpha * EDGE_A[b];
          ctx.stroke(paths[b]);
        }
      }
    }

    // Detached outward-streaming dashes
    ctx.strokeStyle = rgbCss(this.#palette.monoBright, 1);
    ctx.lineWidth = 0.95;
    ctx.beginPath();
    for (let i = 0; i < dashBuf.length; i += 5) {
      ctx.moveTo(dashBuf[i] * (r0 + dashBuf[i + 2]), dashBuf[i + 1] * (r0 + dashBuf[i + 2]));
      ctx.lineTo(dashBuf[i] * (r0 + dashBuf[i + 3]), dashBuf[i + 1] * (r0 + dashBuf[i + 3]));
    }
    ctx.globalAlpha = (ink ? 0.55 : 0.78) * dim;
    ctx.stroke();

    // Crisp 1.6px pinpoint tip pixels
    ctx.fillStyle = rgbCss(this.#palette.monoBright, 1);
    for (let i = 0; i < tipBuf.length; i += 4) {
      ctx.globalAlpha = clamp(tipBuf[i + 3] * (ink ? 0.85 : 1.15), 0, 1);
      const rr = r0 + tipBuf[i + 2];
      ctx.fillRect(tipBuf[i] * rr - 0.8, tipBuf[i + 1] * rr - 0.8, 1.6, 1.6);
    }

    // Outward fly-out streaks & recall burst packets
    const FLY_A = [0.16, 0.36, 0.72];
    for (const f of this.#flyers) {
      const a0 = Math.max(r0, f.r - f.len);
      const a1 = Math.min(rMax, f.r);
      if (a1 <= a0) continue;
      const ca = Math.cos(toCanvasAng(f.a));
      const sa = Math.sin(toCanvasAng(f.a));
      const edgeFade = 1 - clamp((a1 - (rMax - 18)) / 18, 0, 1);
      const al = FLY_A[f.lv] * edgeFade * (ink ? 0.65 : 0.95) * (f.burst ? 1 : dim);
      ctx.globalAlpha = clamp(al, 0, 1);
      ctx.strokeStyle = f.colour ? rgbCss(f.colour, 1) : grads[f.tint];
      ctx.lineWidth = f.lw;
      ctx.beginPath();
      ctx.moveTo(ca * a0, sa * a0);
      ctx.lineTo(ca * a1, sa * a1);
      ctx.stroke();
    }

    // Short intense rim root flares
    for (const f of this.#flares) {
      const p = f.age / f.life;
      const envF = (p < 0.16 ? p / 0.16 : (1 - (p - 0.16) / 0.84) ** 2) * f.alpha;
      const L = f.len * (0.55 + 0.45 * easeOut(Math.min(1, p * 3)));
      const drawFlare = (target: CanvasRenderingContext2D, lw: number, aMul: number) => {
        target.beginPath();
        let k = 0;
        for (let a = f.a - f.w * 0.5; a <= f.a + f.w * 0.5; a += 0.006, k += 1) {
          const ca = Math.cos(toCanvasAng(a));
          const sa = Math.sin(toCanvasAng(a));
          const l = L * (0.4 + 0.6 * hash01(f.seed + k));
          target.moveTo(ca * r0, sa * r0);
          target.lineTo(ca * (r0 + l), sa * (r0 + l));
        }
        target.strokeStyle = f.colour ? rgbCss(f.colour, clamp(envF * aMul, 0, 1)) : rgbCss(this.#palette.monoBright, clamp(envF * aMul, 0, 1));
        target.lineWidth = lw;
        target.stroke();
      };
      ctx.globalAlpha = 1;
      drawFlare(ctx, 0.8, ink ? 0.72 : 0.95);
      if (gCtx) drawFlare(gCtx, 2.4, 0.45);
    }

    // Outer precision calibration ruler (`r = 1.365..1.395 R`) cleanly inside the segment labels (`RING.label = 1.42`)
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = (ink ? 0.38 : 0.46) * (1 - this.#focusPresence * 0.35);
    const rTick = R * R_RULER_RATIO;
    ctx.strokeStyle = rgbCss(this.#palette.mono, 0.58);
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    ctx.arc(0, 0, rTick, 0, TAU);
    ctx.stroke();

    ctx.beginPath();
    for (let deg = 0; deg < 360; deg += 2) {
      const ang = toCanvasAng((deg * Math.PI) / 180);
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const len = deg % 30 === 0 ? 6.5 : deg % 10 === 0 ? 3.8 : 1.9;
      ctx.moveTo(ca * rTick, sa * rTick);
      ctx.lineTo(ca * (rTick + len), sa * (rTick + len));
    }
    ctx.stroke();
    ctx.restore();
  }

  /** Wide architectural telemetry ring band: solid/frosted track + 2.4x micro-telemetry slots + HALOFLUX densely milled rims. */
  #drawRingBand(
    ctx: CanvasRenderingContext2D,
    gCtx: CanvasRenderingContext2D | null,
    cx: number,
    cy: number,
    rIn: number,
    rOut: number,
    blendLight: GlobalCompositeOperation,
  ) {
    const band = Math.max(16, rOut - rIn);
    const rimPx = clamp(band * 0.08, 3, 6.5);
    const ink = this.#ink;
    const focus = this.#focus();
    const segFocus = this.#hover?.kind === "segment" ? this.#hover.id : null;
    const activeSegs = new Set<string>();
    if (segFocus) activeSegs.add(segFocus);
    if (focus) {
      for (const seg of this.#layout.segments) {
        if (seg.cells.some((id) => focus.has(id))) activeSegs.add(seg.id);
      }
    }

    ctx.save();
    ctx.translate(cx, cy);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;

    // 1. Matte obsidian / frosted-blueprint ring body
    ctx.beginPath();
    ctx.arc(0, 0, rOut, 0, TAU);
    ctx.arc(0, 0, rIn, 0, TAU, true);
    ctx.fillStyle = rgbCss(this.#palette.bandFill, ink ? 0.94 : 0.96);
    ctx.fill("evenodd");

    // 2. Curved 2.4x pre-rendered micro-telemetry blocks all 360 deg around the ring
    for (const slot of this.#slots) {
      if (!slot.canvas) {
        slot.canvas = renderTelemetrySlot(slot, band, rimPx, this.#palette, this.#flickerTick);
      }
      const isActiveSeg = activeSegs.has(slot.segmentId);
      const dimmed = activeSegs.size > 0 && !isActiveSeg;
      const ca = toCanvasAng(slot.angle);
      const hh = slot.heightPx + 2;

      ctx.save();
      ctx.rotate(ca);
      ctx.globalAlpha = dimmed ? 0.34 : 1;
      ctx.drawImage(slot.canvas, rIn, -hh / 2, band, hh);
      if (slot.flash > 0.02 || isActiveSeg) {
        const boost = Math.max(slot.flash, isActiveSeg ? 0.32 : 0);
        if (!ink) {
          ctx.globalCompositeOperation = "lighter";
          ctx.globalAlpha = clamp(boost, 0, 0.9);
          ctx.drawImage(slot.canvas, rIn, -hh / 2, band, hh);
        } else {
          ctx.fillStyle = rgbCss(this.#palette.tone(slot.segmentTone), clamp(boost * 0.14, 0, 0.22));
          ctx.fillRect(rIn + rimPx + 2, -hh / 2, band - rimPx * 2 - 4, hh);
        }
      }
      ctx.restore();
    }

    // 3. Segment boundary dividers & focused semantic sector highlight arc
    for (const placed of this.#layout.segments) {
      const seg = this.#spec.segments.find((s) => s.id === placed.id);
      const toneCol = this.#palette.tone(seg?.tone ?? "hub");
      const isOn = activeSegs.has(placed.id);
      const a0 = toCanvasAng(placed.a0);
      const a1 = toCanvasAng(placed.a1);

      // Subtle sector divider ticks at a0
      if (this.#layout.segments.length > 1) {
        ctx.strokeStyle = rgbCss(this.#palette.mono, ink ? 0.38 : 0.45);
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a0) * rIn, Math.sin(a0) * rIn);
        ctx.lineTo(Math.cos(a0) * rOut, Math.sin(a0) * rOut);
        ctx.stroke();
      }

      // Restrained semantic indicator strip along outer bezel (delicate 1.4px at rest, vivid 2.6px when focused)
      ctx.strokeStyle = rgbCss(isOn ? toneCol : this.#palette.restrained(toneCol, ink ? 0.34 : 0.28), isOn ? 0.96 : activeSegs.size ? 0.22 : 0.65);
      ctx.lineWidth = isOn ? 2.4 : 1.15;
      ctx.beginPath();
      ctx.arc(0, 0, rOut - 0.8, a0, a1);
      ctx.stroke();

      if (gCtx && isOn) {
        gCtx.strokeStyle = rgbCss(toneCol, 0.55);
        gCtx.lineWidth = 4;
        gCtx.beginPath();
        gCtx.arc(0, 0, rOut - 0.8, a0, a1);
        gCtx.stroke();
      }
    }

    // 3b. Active hovered / locked memory wedge across the full ring band (tactile vernier cursor showing the clickable slice)
    const heldId = this.#peek ?? (this.#hover?.kind === "cell" ? this.#hover.id : null) ?? this.#view.selected;
    const heldCell = heldId ? this.#byId.get(heldId) ?? null : null;
    if (heldCell && heldCell.visible) {
      const a0 = toCanvasAng(heldCell.angle - heldCell.wedgeHalf);
      const a1 = toCanvasAng(heldCell.angle + heldCell.wedgeHalf);
      const col = heldCell.spec.state === "error" ? this.#palette.tone("correction") : heldCell.colour;
      const wGrad = ctx.createRadialGradient(0, 0, rIn, 0, 0, rOut);
      wGrad.addColorStop(0, rgbCss(col, ink ? 0.07 : 0.1));
      wGrad.addColorStop(1, rgbCss(col, ink ? 0.2 : 0.26));

      ctx.save();
      ctx.globalCompositeOperation = blendLight;
      ctx.fillStyle = wGrad;
      ctx.beginPath();
      ctx.arc(0, 0, rOut - 1, a0, a1);
      ctx.arc(0, 0, rIn + 1, a1, a0, true);
      ctx.closePath();
      ctx.fill();

      // Twin crisp radial side walls framing the active slice
      ctx.strokeStyle = rgbCss(col, ink ? 0.52 : 0.65);
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a0) * rIn, Math.sin(a0) * rIn);
      ctx.lineTo(Math.cos(a0) * rOut, Math.sin(a0) * rOut);
      ctx.moveTo(Math.cos(a1) * rIn, Math.sin(a1) * rIn);
      ctx.lineTo(Math.cos(a1) * rOut, Math.sin(a1) * rOut);
      ctx.stroke();

      // Luminous inner & outer bezel lock arcs on the active slice
      ctx.strokeStyle = rgbCss(ink ? col : this.#palette.monoBright, 0.94);
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      ctx.arc(0, 0, rOut - 0.8, a0, a1);
      ctx.stroke();
      ctx.strokeStyle = rgbCss(col, 0.85);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, rIn + 0.8, a0, a1);
      ctx.stroke();
      ctx.restore();

      if (gCtx) {
        gCtx.strokeStyle = rgbCss(col, 0.62);
        gCtx.lineWidth = 4.2;
        gCtx.beginPath();
        gCtx.arc(0, 0, rOut - 0.8, a0, a1);
        gCtx.stroke();
      }
    }

    // 4. HALOFLUX's signature densely milled inner & outer hairline rim bands
    const tickCount = clamp(Math.round(rOut * 2.6), 240, 560);
    ctx.beginPath();
    for (let i = 0; i < tickCount; i += 1) {
      const a = (i / tickCount) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const major = i % 6 === 0;
      const li = major ? rimPx : rimPx * (0.48 + 0.36 * hash01(i * 3.7));
      const lo = major ? rimPx : rimPx * (0.48 + 0.36 * hash01(i * 5.3 + 77));
      ctx.moveTo(ca * (rIn + 1.2), sa * (rIn + 1.2));
      ctx.lineTo(ca * (rIn + 1.2 + li), sa * (rIn + 1.2 + li));
      ctx.moveTo(ca * (rOut - 1.2), sa * (rOut - 1.2));
      ctx.lineTo(ca * (rOut - 1.2 - lo), sa * (rOut - 1.2 - lo));
    }
    if (!ink) {
      ctx.globalCompositeOperation = "lighter";
      ctx.strokeStyle = rgbCss(this.#palette.monoBright, 0.14);
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = rgbCss(this.#palette.monoBright, ink ? 0.68 : 0.86);
    ctx.lineWidth = 0.55;
    ctx.stroke();

    // Structural inner & outer rim hairlines
    const drawCircle = (rad: number, lw: number, al: number) => {
      ctx.strokeStyle = rgbCss(this.#palette.monoBright, al);
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.arc(0, 0, rad, 0, TAU);
      ctx.stroke();
    };
    drawCircle(rIn, 1.35, ink ? 0.78 : 0.94);
    drawCircle(rIn + rimPx + 2.2, 0.55, ink ? 0.36 : 0.52);
    drawCircle(rOut - rimPx - 2.2, 0.55, ink ? 0.34 : 0.48);
    drawCircle(rOut, 1.25, ink ? 0.76 : 0.92);

    if (gCtx) {
      gCtx.strokeStyle = rgbCss(this.#palette.monoBright, 0.14);
      gCtx.lineWidth = 3.2;
      gCtx.beginPath();
      gCtx.arc(0, 0, rOut, 0, TAU);
      gCtx.stroke();
    }

    // Fine degree graduation teeth just inside rIn & just outside rOut
    ctx.globalCompositeOperation = blendLight;
    ctx.strokeStyle = rgbCss(this.#palette.mono, ink ? 0.38 : 0.46);
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    for (let deg = 0; deg < 360; deg += 3) {
      const a = toCanvasAng((deg * Math.PI) / 180);
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      ctx.moveTo(ca * (rIn - 1.5), sa * (rIn - 1.5));
      ctx.lineTo(ca * (rIn - 4.5), sa * (rIn - 4.5));
    }
    ctx.stroke();

    ctx.restore();
  }

  /** Optical sighting beam locking from the core reticle straight to the hovered/selected memory cell. */
  #drawSightBeam(
    ctx: CanvasRenderingContext2D,
    gCtx: CanvasRenderingContext2D | null,
    cx: number,
    cy: number,
    R: number,
    blendLight: GlobalCompositeOperation,
  ) {
    if (this.#sightCurLit <= 0.015) return;
    const ca = Math.cos(toCanvasAng(this.#sightAngle));
    const sa = Math.sin(toCanvasAng(this.#sightAngle));
    const r0 = R * 0.15;
    const r1 = R * R_OUT_RATIO;
    const al = this.#sightCurLit;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.globalCompositeOperation = blendLight;
    const grad = ctx.createLinearGradient(ca * r0, sa * r0, ca * r1, sa * r1);
    grad.addColorStop(0, rgbCss(this.#sightColour, 0.15 * al));
    grad.addColorStop(0.5, rgbCss(this.#sightColour, 0.78 * al));
    grad.addColorStop(1, rgbCss(this.#sightColour, 0.96 * al));
    ctx.strokeStyle = grad;
    ctx.lineWidth = 1.45;
    ctx.beginPath();
    ctx.moveTo(ca * r0, sa * r0);
    ctx.lineTo(ca * r1, sa * r1);
    ctx.stroke();

    // Travelling pulse bead along the sighting beam
    const k = (this.#time * 0.9) % 1;
    const rk = r0 + (r1 - r0) * k;
    ctx.fillStyle = rgbCss(this.#ink ? this.#sightColour : this.#palette.monoBright, 0.95 * al * Math.sin(Math.PI * k));
    ctx.fillRect(ca * rk - 1.6, sa * rk - 1.6, 3.2, 3.2);
    ctx.restore();

    if (gCtx) {
      gCtx.strokeStyle = rgbCss(this.#sightColour, 0.45 * al);
      gCtx.lineWidth = 3.2;
      gCtx.beginPath();
      gCtx.moveTo(ca * r0, sa * r0);
      gCtx.lineTo(ca * r1, sa * r1);
      gCtx.stroke();
    }
  }

  /** Interactive calibrated memory needles standing on the outer rim (`r = 1.00 .. 1.20 R`). */
  #drawCells(
    ctx: CanvasRenderingContext2D,
    gCtx: CanvasRenderingContext2D | null,
    cx: number,
    cy: number,
    R: number,
    blendLight: GlobalCompositeOperation,
  ) {
    if (!this.#cells.length) return;
    const ink = this.#ink;
    const errCol = this.#palette.tone("correction");

    ctx.save();
    ctx.translate(cx, cy);
    ctx.lineCap = "round";

    for (const cell of this.#cells) {
      if (!cell.visible) continue;
      const old = cell.spec.state === "replaced";
      const err = cell.spec.state === "error";
      const focusPop = clamp((cell.curLit - 1) / 1.2, 0, 1);
      const flash = cell.flash;
      const mixK = clamp(cell.curMix + flash, 0, 1);
      const col = old ? this.#palette.replaced : err ? errCol : lerpRgb(cell.restColour, cell.colour, mixK);

      const ca = Math.cos(toCanvasAng(cell.angle));
      const sa = Math.sin(toCanvasAng(cell.angle));
      const r0 = R * R_OUT_RATIO;
      const reach = cell.reach * R * (1 + focusPop * 0.24 + flash * 0.32);
      const r1 = r0 + reach;

      const alpha = clamp((old ? 0.28 : 0.48 + 0.5 * cell.spec.bright) * Math.min(1.5, cell.curLit) * (1 + flash * 0.8), 0.14, 1);
      const lw = 1.2 + focusPop * 1.45 + flash * 1.1;

      ctx.globalCompositeOperation = mixK > 0.4 || !ink ? blendLight : "source-over";
      ctx.strokeStyle = rgbCss(col, alpha);
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(ca * (r0 - 2.5), sa * (r0 - 2.5));
      ctx.lineTo(ca * r1, sa * r1);
      ctx.stroke();

      // Subtle anchor pin on the inner ring rim so each memory visibly spans the ring band
      ctx.fillStyle = rgbCss(col, alpha * 0.68);
      const rPin = R * R_IN_RATIO + 2;
      ctx.fillRect(ca * rPin - 1, sa * rPin - 1, 2, 2);

      // Crisp precision terminal star jewel + delicate 4-point star glint when bright/focused
      const tipCol = old ? this.#palette.replaced : err ? errCol : lerpRgb(cell.restColour, cell.colour, clamp(0.45 + mixK * 0.55, 0, 1));
      const tx = ca * (r1 + 1.5);
      const ty = sa * (r1 + 1.5);
      const sz = (old ? 1.15 : 1.7 + cell.spec.bright * 0.9) * (1 + focusPop * 0.65 + flash * 0.8);
      ctx.fillStyle = rgbCss(!ink && (focusPop > 0.3 || flash > 0.2) ? this.#palette.monoBright : tipCol, alpha);
      ctx.fillRect(tx - sz, ty - sz, sz * 2, sz * 2);

      if (!old && (focusPop > 0.25 || flash > 0.15 || cell.spec.bright > 0.82)) {
        const spLen = (4.5 + focusPop * 7 + flash * 9) * (cell.spec.bright * 0.6 + 0.4);
        ctx.strokeStyle = rgbCss(!ink ? this.#palette.monoBright : tipCol, alpha * (0.45 + 0.5 * Math.max(focusPop, flash)));
        ctx.lineWidth = 0.75;
        ctx.beginPath();
        ctx.moveTo(tx - spLen, ty);
        ctx.lineTo(tx + spLen, ty);
        ctx.moveTo(tx, ty - spLen);
        ctx.lineTo(tx, ty + spLen);
        ctx.stroke();
      }

      if (gCtx && (focusPop > 0.2 || flash > 0.15)) {
        gCtx.strokeStyle = rgbCss(col, clamp(0.45 + flash * 0.5, 0, 1));
        gCtx.lineWidth = 3.2;
        gCtx.beginPath();
        gCtx.moveTo(ca * r0, sa * r0);
        gCtx.lineTo(ca * r1, sa * r1);
        gCtx.stroke();
      }
    }
    ctx.restore();
  }

  #drawRipples(ctx: CanvasRenderingContext2D, cx: number, cy: number, blendLight: GlobalCompositeOperation) {
    if (!this.#ripples.length) return;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.globalCompositeOperation = blendLight;
    for (const r of this.#ripples) {
      const p = clamp((this.#time - r.start) / 0.85, 0, 1);
      const eased = 1 - (1 - p) * (1 - p);
      const rad = 3 + eased * 24;
      ctx.strokeStyle = rgbCss(r.colour, (1 - p) * (1 - p) * 0.85);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(r.x, r.y, rad, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Weightless cosmic gravitational core: soft depth dissolve, delicate astrolabe equator hairline, and tapered 4-point star flare. */
  #drawCentreEmblem(
    ctx: CanvasRenderingContext2D,
    gCtx: CanvasRenderingContext2D | null,
    cx: number,
    cy: number,
    R: number,
    blendLight: GlobalCompositeOperation,
  ) {
    const rCore = R * RING.core;
    const t = this.#time;
    const ink = this.#ink;
    const mono = this.#palette.monoBright;
    const accent = ink ? this.#palette.accentGold : this.#palette.accentLav;
    const breathe = 0.88 + 0.12 * Math.sin(t * 1.45) + this.#env * 0.14;

    ctx.save();
    ctx.translate(cx, cy);

    // Subtle deep-space depth pocket in dark mode so converging inner silk filaments dissolve organically into void
    if (!ink) {
      ctx.globalCompositeOperation = "source-over";
      const pocket = ctx.createRadialGradient(0, 0, 0, 0, 0, rCore * 1.15);
      pocket.addColorStop(0, rgbCss(this.#palette.ground, 0.56));
      pocket.addColorStop(0.65, rgbCss(this.#palette.ground, 0.22));
      pocket.addColorStop(1, rgbCss(this.#palette.ground, 0));
      ctx.fillStyle = pocket;
      ctx.beginPath();
      ctx.arc(0, 0, rCore * 1.15, 0, TAU);
      ctx.fill();
    }

    // Whisper-thin astronomical equator ring + one graceful slow-orbiting micro-arc
    ctx.globalCompositeOperation = blendLight;
    ctx.strokeStyle = rgbCss(mono, 0.24);
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    ctx.arc(0, 0, rCore * 0.72, 0, TAU);
    ctx.stroke();

    const arcA = -t * 0.18;
    ctx.strokeStyle = rgbCss(accent, ink ? 0.42 : 0.46);
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.arc(0, 0, rCore * 0.72, arcA, arcA + 1.15);
    ctx.stroke();

    // Tapered optical 4-point diffraction star spikes (horizontal & vertical + fine diagonal glints)
    const ray = rCore * 0.64 * breathe;
    const drawRay = (x1: number, y1: number, x2: number, y2: number, lw: number, al: number, col: Rgb) => {
      const grad = ctx.createLinearGradient(x1, y1, x2, y2);
      grad.addColorStop(0, rgbCss(col, 0));
      grad.addColorStop(0.5, rgbCss(col, al));
      grad.addColorStop(1, rgbCss(col, 0));
      ctx.strokeStyle = grad;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };
    drawRay(-ray, 0, ray, 0, 0.85, ink ? 0.55 : 0.82, mono);
    drawRay(0, -ray, 0, ray, 0.85, ink ? 0.55 : 0.82, mono);
    const diag = ray * 0.42;
    drawRay(-diag, -diag, diag, diag, 0.55, ink ? 0.3 : 0.45, accent);
    drawRay(-diag, diag, diag, -diag, 0.55, ink ? 0.3 : 0.45, accent);

    // Pinpoint luminous singularity star nucleus
    const nRad = 1.65 * (0.9 + 0.1 * breathe);
    ctx.fillStyle = rgbCss(mono, ink ? 0.88 : 0.98);
    ctx.beginPath();
    ctx.arc(0, 0, nRad, 0, TAU);
    ctx.fill();
    ctx.restore();

    if (gCtx) {
      const halo = gCtx.createRadialGradient(0, 0, 0, 0, 0, rCore * 0.55);
      halo.addColorStop(0, rgbCss(mono, 0.62));
      halo.addColorStop(0.45, rgbCss(accent, 0.24));
      halo.addColorStop(1, rgbCss(accent, 0));
      gCtx.fillStyle = halo;
      gCtx.beginPath();
      gCtx.arc(0, 0, rCore * 0.55, 0, TAU);
      gCtx.fill();
    }
  }

  #watchSpeed() {
    if (this.#speedKnown || !this.#moving) return;
    if (this.#sampled === 0) this.#sampleStart = performance.now();
    this.#sampled += 1;
    if (this.#sampled < 60) return;
    this.#speedKnown = true;
    if ((performance.now() - this.#sampleStart) / this.#sampled <= SLOW_FRAME_MS) return;
    this.#glowOn = false;
    this.#fit();
  }
}
