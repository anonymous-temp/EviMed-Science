import { FAMILY_TONE } from "@/components/memory/map/star/memoryRing";
import { familyOf } from "@/components/memory/map/star/starModel";
import type { MapEdge, MapNode } from "@/lib/memoryMapClient";
import { buildRingPalette, clamp, easeIO, hash01, lerpRgb, rgbCss, type Rgb, type RingPalette } from "../ring/ringPalette";
import { isHideableEdge } from "./graphOption";
import { LAYOUT_HEIGHT, LAYOUT_WIDTH, unitHash } from "./layout";

/**
 * High-density Retina Canvas2D cosmic constellation engine for the 「关系」 (Relation) observatory tab.
 *
 * Shares the exact same token-driven dual-theme optical palette (`ringPalette.ts`), parallax starfield / blueprint
 * drafting backdrop, semantic `--star-<tone>` focus reveal, logarithmic cinema camera push-in + orbital swoop, and
 * screen-space target lock + optical leader line as the 「星环」 (Star Ring), so switching between tabs feels like
 * changing optical lenses on one unified scientific instrument.
 */

const TAU = Math.PI * 2;
const GLOW_SCALE = 3;
const UI_FONT = '"Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif';
const MAX_LABEL_CHARS = 14;

const shortText = (text: string, max = MAX_LABEL_CHARS) => ([...text].length > max ? `${[...text].slice(0, max - 1).join("")}…` : text);

export interface ConstellationCallbacks {
  onHoverNode: (node: MapNode | null, x: number, y: number) => void;
  onHoverEdge: (edge: MapEdge | null, x: number, y: number) => void;
  onMove: (x: number, y: number) => void;
  onOpenNode: (node: MapNode) => void;
  onFocusNode: (node: MapNode) => void;
  onPickEdge: (edge: MapEdge | null) => void;
  onDismiss?: () => void;
}

export interface ConstellationData {
  nodes: readonly MapNode[];
  edges: readonly MapEdge[];
  positions: ReadonlyMap<string, readonly [number, number]>;
  hits: ReadonlySet<string>;
  selected: string | null;
  pickedEdgeId: string | null;
  /** Optional domain-specific tone resolver (returns a `ringPalette` tone key). */
  nodeTone?: (node: MapNode) => string | undefined;
}

interface NodeState {
  node: MapNode;
  wx: number;
  wy: number;
  radius: number;
  colour: Rgb;
  restColour: Rgb;
  degree: number;
  curLit: number;
  targetLit: number;
  curMix: number;
  targetMix: number;
  phase: number;
}

interface EdgeState {
  edge: MapEdge;
  from: NodeState;
  to: NodeState;
  cx: number;
  cy: number;
  colour: Rgb;
  restColour: Rgb;
  hideable: boolean;
  worried: boolean;
  isStruct: boolean;
  curLit: number;
  targetLit: number;
  curMix: number;
  targetMix: number;
  seed: number;
}

interface BgStar {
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

function makeBuffer(w: number, h: number, dpr: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(w * dpr));
  canvas.height = Math.max(1, Math.ceil(h * dpr));
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { canvas, ctx };
}

function quadPoint(p0x: number, p0y: number, cx: number, cy: number, p1x: number, p1y: number, t: number): [number, number] {
  const u = 1 - t;
  return [u * u * p0x + 2 * u * t * cx + t * t * p1x, u * u * p0y + 2 * u * t * cy + t * t * p1y];
}

function distToQuad(px: number, py: number, p0x: number, p0y: number, cx: number, cy: number, p1x: number, p1y: number): number {
  let best = Infinity;
  const steps = 12;
  let [ax, ay] = [p0x, p0y];
  for (let i = 1; i <= steps; i += 1) {
    const [bx, by] = quadPoint(p0x, p0y, cx, cy, p1x, p1y, i / steps);
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const k = l2 > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
    const d = Math.hypot(px - (ax + dx * k), py - (ay + dy * k));
    if (d < best) best = d;
    ax = bx;
    ay = by;
  }
  return best;
}

export class ConstellationScene {
  readonly #host: HTMLElement;
  readonly #ink: boolean;
  readonly #palette: RingPalette;
  readonly #on: ConstellationCallbacks;
  readonly #canvas: HTMLCanvasElement;
  readonly #ctx: CanvasRenderingContext2D;
  readonly #hasFilter: boolean;
  readonly #resize: ResizeObserver;
  readonly #sight: IntersectionObserver;

  #nodes: NodeState[] = [];
  #byId = new Map<string, NodeState>();
  #edges: EdgeState[] = [];
  #hits: ReadonlySet<string> = new Set();
  #selected: string | null = null;
  #pickedEdgeId: string | null = null;
  #nodeTone: ((node: MapNode) => string | undefined) | undefined;
  #hoverNode: NodeState | null = null;
  #hoverEdge: EdgeState | null = null;
  #bgStars: BgStar[] = [];
  #glowBuf: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null = null;

  #width = 0;
  #height = 0;
  #dpr = 1;
  #moving = true;
  #visible = true;
  #inView = true;
  #raf = 0;
  #time = 0;
  #lastFrameAt = 0;

  // World extent box and interactive camera state (world coords -> screen coords)
  #boxMinX = 0;
  #boxMinY = 0;
  #boxMaxX = LAYOUT_WIDTH;
  #boxMaxY = LAYOUT_HEIGHT;
  #baseScale = 1;
  #camX = LAYOUT_WIDTH / 2;
  #camY = LAYOUT_HEIGHT / 2;
  #camZ = 1;
  #camAnim: CameraAnim | null = null;
  #cameraSelected: string | null = null;

  // Pointer drag / pan / dblclick
  #down: { x: number; y: number; camX: number; camY: number; dragged: boolean } | null = null;
  #lastClickAt = 0;
  #lastClickId: string | null = null;

  constructor(host: HTMLElement, callbacks: ConstellationCallbacks) {
    this.#host = host;
    this.#on = callbacks;
    this.#ink = document.documentElement.dataset.theme !== "dark" && host.closest("[data-theme='dark']") === null;
    this.#palette = buildRingPalette(host, this.#ink);

    const canvas = document.createElement("canvas");
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;";
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas context unavailable");
    this.#canvas = canvas;
    this.#ctx = ctx;
    this.#hasFilter = typeof ctx.filter === "string";

    host.appendChild(canvas);

    this.#bgStars = Array.from({ length: 180 }, (_, i) => ({
      nx: (hash01(i * 17.3 + 5) - 0.5) * 1.45,
      ny: (hash01(i * 29.7 + 13) - 0.5) * 1.45,
      depth: 0.1 + hash01(i * 41.1 + 7) * 0.42,
      size: 0.7 + (hash01(i * 53.9 + 2) ** 2.2) * 1.9,
      alpha: 0.16 + hash01(i * 71.3 + 19) * 0.58,
      phase: hash01(i * 89.1 + 3) * TAU,
      tint: hash01(i * 101.7) < 0.64 ? 0 : hash01(i * 101.7) < 0.86 ? 1 : 2,
    }));

    this.#resize = new ResizeObserver(() => this.#fit());
    this.#resize.observe(host);
    this.#sight = new IntersectionObserver((entries) => {
      this.#inView = entries.some((e) => e.isIntersecting);
      if (this.#inView) this.#schedule(); else this.#stop();
    });
    this.#sight.observe(host);

    canvas.addEventListener("pointermove", this.#onPointerMove);
    canvas.addEventListener("pointerleave", this.#onPointerLeave);
    canvas.addEventListener("pointerdown", this.#onPointerDown);
    window.addEventListener("pointerup", this.#onPointerUp);
    canvas.addEventListener("wheel", this.#onWheel, { passive: false });
    document.addEventListener("visibilitychange", this.#onVisibility);

    this.#fit();
  }

  setData(data: ConstellationData) {
    const prevSelected = this.#selected;
    const prevCount = this.#nodes.length;
    this.#hits = data.hits;
    this.#selected = data.selected;
    this.#pickedEdgeId = data.pickedEdgeId;
    this.#nodeTone = data.nodeTone;

    const degree = new Map<string, number>();
    for (const edge of data.edges) {
      if (edge.type === "belongs-to") continue;
      degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
      degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
    }

    const oldById = this.#byId;
    this.#nodes = data.nodes.map((node) => {
      const [wx, wy] = data.positions.get(node.id) ?? [LAYOUT_WIDTH / 2, LAYOUT_HEIGHT / 2];
      const tone = this.#toneOf(node);
      const semantic = this.#palette.tone(tone);
      const deg = degree.get(node.id) ?? 0;
      const prev = oldById.get(node.id);
      return {
        node,
        wx,
        wy,
        radius: this.#radiusOf(node, deg),
        colour: semantic,
        restColour: node.state === "replaced" ? this.#palette.replaced : this.#palette.restrained(semantic, this.#ink ? 0.45 : 0.42),
        degree: deg,
        curLit: prev?.curLit ?? 1,
        targetLit: 1,
        curMix: prev?.curMix ?? 0,
        targetMix: 0,
        phase: unitHash(node.id, 13) * TAU,
      };
    });
    this.#byId = new Map(this.#nodes.map((n) => [n.node.id, n]));

    this.#edges = data.edges.flatMap((edge, idx) => {
      const from = this.#byId.get(edge.from);
      const to = this.#byId.get(edge.to);
      if (!from || !to) return [];
      const isStruct = edge.type === "belongs-to";
      const worried = edge.type === "conflicts" || (edge.type === "rests-on" && edge.state !== undefined && !["current", "unknown"].includes(edge.state));
      const mx = (from.wx + to.wx) * 0.5;
      const my = (from.wy + to.wy) * 0.5;
      const dx = to.wx - from.wx;
      const dy = to.wy - from.wy;
      const sign = hash01(idx * 19.7 + from.phase) < 0.5 ? 1 : -1;
      const bend = isStruct ? 0.06 * sign : (edge.type === "replaces" ? 0.2 : 0.13) * sign;
      const col = worried
        ? this.#palette.tone("correction")
        : edge.type === "replaces"
          ? this.#palette.tone("decision")
          : edge.type === "rests-on"
            ? this.#palette.tone("document")
            : from.colour;
      return [{
        edge,
        from,
        to,
        cx: mx - dy * bend,
        cy: my + dx * bend,
        colour: col,
        restColour: this.#palette.restrained(col, this.#ink ? 0.25 : 0.28),
        hideable: isHideableEdge(edge, from.node, to.node),
        worried,
        isStruct,
        curLit: isStruct ? 0.35 : 0.72,
        targetLit: isStruct ? 0.35 : 0.72,
        curMix: worried ? 0.85 : 0,
        targetMix: worried ? 0.85 : 0,
        seed: unitHash(edge.id ?? `${edge.from}>${edge.to}`, 7),
      }];
    });

    this.#computeBounds();
    this.#recomputeTargets(!this.#moving);

    if (prevCount === 0 && !this.#selected) {
      this.#snapToOverview();
    } else if (this.#selected !== prevSelected) {
      this.#syncCameraToSelection(!this.#moving);
    }
    this.#schedule();
  }

  setMoving(moving: boolean) {
    this.#moving = moving;
    this.#recomputeTargets(!moving);
    this.#schedule();
  }

  zoomBy(factor: number) {
    this.#camAnim = null;
    this.#camZ = clamp(this.#camZ * factor, 0.6, 4.2);
    this.#schedule();
  }

  resetView() {
    this.#cameraSelected = null;
    const toX = (this.#boxMinX + this.#boxMaxX) * 0.5;
    const toY = (this.#boxMinY + this.#boxMaxY) * 0.5;
    if (!this.#moving) {
      this.#camX = toX;
      this.#camY = toY;
      this.#camZ = 1;
      this.#camAnim = null;
      this.#schedule();
      return;
    }
    this.#camAnim = {
      fromX: this.#camX,
      fromY: this.#camY,
      fromZ: this.#camZ,
      toX,
      toY,
      toZ: 1,
      t: 0,
      dur: 0.65,
      swoop: false,
    };
    this.#schedule();
  }

  dispose() {
    this.#stop();
    this.#resize.disconnect();
    this.#sight.disconnect();
    this.#canvas.removeEventListener("pointermove", this.#onPointerMove);
    this.#canvas.removeEventListener("pointerleave", this.#onPointerLeave);
    this.#canvas.removeEventListener("pointerdown", this.#onPointerDown);
    window.removeEventListener("pointerup", this.#onPointerUp);
    this.#canvas.removeEventListener("wheel", this.#onWheel);
    document.removeEventListener("visibilitychange", this.#onVisibility);
    this.#canvas.remove();
  }

  // ------------------------------------------------------------------------------------------------- geometry & camera

  #toneOf(node: MapNode): string {
    const custom = this.#nodeTone?.(node);
    if (custom) return custom;
    if (node.state === "check") return "correction";
    if (node.type === "you") return "you";
    if (node.type === "project" || node.type === "cluster") return "hub";
    const fam = familyOf(node);
    return fam ? FAMILY_TONE[fam] : "fact";
  }

  #radiusOf(node: MapNode, deg: number): number {
    const w = node.weight ?? 0.5;
    switch (node.type) {
      case "you": return 15;
      case "project": return 13.5;
      case "cluster": return clamp(12 + Math.sqrt(node.count ?? 1) * 1.4, 12, 20);
      case "document":
      case "page": return 6.2 + w * 2.4;
      case "method": return 7 + w * 2.2;
      case "entity": return 7.5 + w * 2;
      default: return 4.6 + w * 3.8 + Math.min(2.5, deg * 0.45);
    }
  }

  #computeBounds() {
    if (this.#nodes.length === 0) {
      this.#boxMinX = 0;
      this.#boxMinY = 0;
      this.#boxMaxX = LAYOUT_WIDTH;
      this.#boxMaxY = LAYOUT_HEIGHT;
    } else {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const n of this.#nodes) {
        if (n.wx < minX) minX = n.wx;
        if (n.wy < minY) minY = n.wy;
        if (n.wx > maxX) maxX = n.wx;
        if (n.wy > maxY) maxY = n.wy;
      }
      const padX = Math.max(90, (maxX - minX) * 0.14);
      const padY = Math.max(70, (maxY - minY) * 0.16);
      this.#boxMinX = minX - padX;
      this.#boxMinY = minY - padY;
      this.#boxMaxX = maxX + padX;
      this.#boxMaxY = maxY + padY;
    }
    this.#updateBaseScale();
  }

  #updateBaseScale() {
    const bw = Math.max(120, this.#boxMaxX - this.#boxMinX);
    const bh = Math.max(120, this.#boxMaxY - this.#boxMinY);
    const availW = Math.max(200, this.#width - 64);
    const availH = Math.max(200, this.#height - 96);
    this.#baseScale = Math.min(availW / bw, availH / bh);
  }

  #snapToOverview() {
    this.#camX = (this.#boxMinX + this.#boxMaxX) * 0.5;
    this.#camY = (this.#boxMinY + this.#boxMaxY) * 0.5;
    this.#camZ = 1;
    this.#camAnim = null;
  }

  #fit() {
    const w = Math.max(1, this.#host.clientWidth);
    const h = Math.max(1, this.#host.clientHeight);
    if (!w || !h) return;
    const first = this.#width === 0;
    this.#width = w;
    this.#height = h;
    this.#dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.#canvas.width = Math.ceil(w * this.#dpr);
    this.#canvas.height = Math.ceil(h * this.#dpr);

    this.#glowBuf = !this.#ink
      ? makeBuffer(Math.max(1, Math.ceil(w / GLOW_SCALE)), Math.max(1, Math.ceil(h / GLOW_SCALE)), 1)
      : null;

    this.#updateBaseScale();
    if (first && !this.#selected) this.#snapToOverview();
    else if (this.#selected) this.#syncCameraToSelection(true);
    this.#schedule();
  }

  #toScreen(wx: number, wy: number): { x: number; y: number } {
    const s = this.#baseScale * this.#camZ;
    return {
      x: (wx - this.#camX) * s + this.#width * 0.5,
      y: (wy - this.#camY) * s + this.#height * 0.5,
    };
  }

  #toWorld(sx: number, sy: number): [number, number] {
    const s = Math.max(0.0001, this.#baseScale * this.#camZ);
    return [
      (sx - this.#width * 0.5) / s + this.#camX,
      (sy - this.#height * 0.5) / s + this.#camY,
    ];
  }

  #syncCameraToSelection(instant: boolean) {
    const target = this.#selected ? this.#byId.get(this.#selected) ?? null : null;
    this.#cameraSelected = target ? target.node.id : null;
    if (!this.#width || !this.#height) return;

    let toX = (this.#boxMinX + this.#boxMaxX) * 0.5;
    let toY = (this.#boxMinY + this.#boxMaxY) * 0.5;
    let toZ = 1;

    if (target) {
      toZ = this.#width >= 760 ? 2.1 : 1.75;
      // Frame the locked star and its glowing neighborhood in the left third beside the floating glass MemoryPreview card
      const anchorX = this.#width * (this.#width >= 760 ? 0.32 : 0.29);
      const anchorY = this.#height * 0.5;
      const s = this.#baseScale * toZ;
      toX = target.wx + (this.#width * 0.5 - anchorX) / s;
      toY = target.wy + (this.#height * 0.5 - anchorY) / s;
    }

    if (instant || !this.#moving) {
      this.#camX = toX;
      this.#camY = toY;
      this.#camZ = toZ;
      this.#camAnim = null;
      this.#schedule();
      return;
    }

    const swoop = this.#camZ > 1.3 && toZ > 1.3;
    this.#camAnim = {
      fromX: this.#camX,
      fromY: this.#camY,
      fromZ: this.#camZ,
      toX,
      toY,
      toZ,
      t: 0,
      dur: swoop ? 0.92 : toZ > 1.2 ? 0.78 : 0.68,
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
    let z = Math.exp(Math.log(anim.fromZ) + (Math.log(anim.toZ) - Math.log(anim.fromZ)) * e);
    if (anim.swoop) z *= 1 - 0.32 * Math.sin(Math.PI * e);
    this.#camZ = Math.max(0.75, z);
    this.#camX = anim.fromX + (anim.toX - anim.fromX) * e;
    this.#camY = anim.fromY + (anim.toY - anim.fromY) * e;
    if (p >= 1) {
      this.#camX = anim.toX;
      this.#camY = anim.toY;
      this.#camZ = anim.toZ;
      this.#camAnim = null;
    }
  }

  // ------------------------------------------------------------------------------------------------- focus & picking

  #focusNeighbours(): { primary: string | null; set: Set<string> | null } {
    const primary = this.#hoverNode?.node.id ?? this.#selected;
    if (primary) {
      const set = new Set<string>([primary]);
      for (const e of this.#edges) {
        if (e.from.node.id === primary) set.add(e.to.node.id);
        if (e.to.node.id === primary) set.add(e.from.node.id);
      }
      return { primary, set };
    }
    if (this.#hoverEdge || this.#pickedEdgeId) {
      const edge = this.#hoverEdge ?? this.#edges.find((e) => e.edge.id === this.#pickedEdgeId) ?? null;
      if (edge) return { primary: null, set: new Set([edge.from.node.id, edge.to.node.id]) };
    }
    if (this.#hits.size > 0) return { primary: null, set: new Set(this.#hits) };
    return { primary: null, set: null };
  }

  #recomputeTargets(snap: boolean) {
    const { primary, set } = this.#focusNeighbours();
    const activeEdgeId = this.#hoverEdge?.edge.id ?? this.#pickedEdgeId;

    for (const n of this.#nodes) {
      const isPrimary = n.node.id === primary;
      const inSet = set !== null && set.has(n.node.id);
      const isStruct = n.node.type === "you" || n.node.type === "project";
      n.targetLit = isPrimary ? 1.8 : !set ? 1 : inSet ? 1.35 : isStruct ? 0.38 : 0.18;
      n.targetMix = isPrimary || inSet || n.node.state === "check" || this.#hits.has(n.node.id) ? 1 : isStruct ? 0.55 : 0.3;
      if (snap) {
        n.curLit = n.targetLit;
        n.curMix = n.targetMix;
      }
    }

    for (const e of this.#edges) {
      const exactEdge = activeEdgeId !== null && e.edge.id === activeEdgeId;
      const touched = primary
        ? e.from.node.id === primary || e.to.node.id === primary
        : set !== null && set.has(e.from.node.id) && set.has(e.to.node.id);
      if (exactEdge) {
        e.targetLit = 1.65;
        e.targetMix = 1;
      } else if (touched) {
        e.targetLit = e.isStruct ? 0.72 : 1.3;
        e.targetMix = 1;
      } else if (set) {
        e.targetLit = e.isStruct ? 0.08 : 0.14;
        e.targetMix = e.worried ? 0.5 : 0.1;
      } else {
        e.targetLit = e.isStruct ? 0.28 : 0.76;
        e.targetMix = e.worried ? 0.92 : 0.35;
      }
      if (snap) {
        e.curLit = e.targetLit;
        e.curMix = e.targetMix;
      }
    }
    this.#schedule();
  }

  #pickNode(sx: number, sy: number): NodeState | null {
    let best: NodeState | null = null;
    let bestD = Infinity;
    for (const n of this.#nodes) {
      const p = this.#toScreen(n.wx, n.wy);
      const hitR = Math.max(13, n.radius * Math.min(1.45, Math.sqrt(this.#camZ)) + 6);
      const d = Math.hypot(sx - p.x, sy - p.y);
      if (d <= hitR && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  }

  #pickEdge(sx: number, sy: number): EdgeState | null {
    const [wx, wy] = this.#toWorld(sx, sy);
    const tolWorld = 10 / Math.max(0.1, this.#baseScale * this.#camZ);
    let best: EdgeState | null = null;
    let bestD = Infinity;
    for (const e of this.#edges) {
      if (!e.hideable) continue;
      const d = distToQuad(wx, wy, e.from.wx, e.from.wy, e.cx, e.cy, e.to.wx, e.to.wy);
      if (d <= tolWorld && d < bestD) {
        best = e;
        bestD = d;
      }
    }
    return best;
  }

  #at(event: PointerEvent | WheelEvent): [number, number] {
    const box = this.#canvas.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  }

  #onPointerMove = (event: PointerEvent) => {
    const [x, y] = this.#at(event);
    if (this.#down) {
      const dx = event.clientX - this.#down.x;
      const dy = event.clientY - this.#down.y;
      if (Math.hypot(dx, dy) > 4) {
        this.#down.dragged = true;
        this.#camAnim = null;
        const s = Math.max(0.0001, this.#baseScale * this.#camZ);
        this.#camX = this.#down.camX - dx / s;
        this.#camY = this.#down.camY - dy / s;
        this.#canvas.style.cursor = "grabbing";
        this.#schedule();
      }
      return;
    }

    const hitNode = this.#pickNode(x, y);
    const hitEdge = hitNode ? null : this.#pickEdge(x, y);
    this.#canvas.style.cursor = hitNode || hitEdge ? "pointer" : this.#selected ? "zoom-out" : "grab";

    const nodeChanged = hitNode?.node.id !== this.#hoverNode?.node.id;
    const edgeChanged = hitEdge?.edge.id !== this.#hoverEdge?.edge.id;
    if (!nodeChanged && !edgeChanged) {
      if (hitNode || hitEdge) this.#on.onMove(x, y);
      return;
    }
    this.#hoverNode = hitNode;
    this.#hoverEdge = hitEdge;
    this.#recomputeTargets(!this.#moving);
    this.#on.onHoverNode(hitNode?.node ?? null, x, y);
    this.#on.onHoverEdge(hitEdge?.edge ?? null, x, y);
  };

  #onPointerLeave = () => {
    if (!this.#hoverNode && !this.#hoverEdge) return;
    this.#hoverNode = null;
    this.#hoverEdge = null;
    this.#recomputeTargets(!this.#moving);
    this.#on.onHoverNode(null, 0, 0);
    this.#on.onHoverEdge(null, 0, 0);
  };

  #onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    this.#down = { x: event.clientX, y: event.clientY, camX: this.#camX, camY: this.#camY, dragged: false };
  };

  #onPointerUp = (event: PointerEvent) => {
    const down = this.#down;
    this.#down = null;
    if (!down) return;
    this.#canvas.style.cursor = "grab";
    if (down.dragged) return;
    const [x, y] = this.#at(event);
    if (x < 0 || y < 0 || x > this.#width || y > this.#height) return;

    const hitNode = this.#pickNode(x, y);
    if (hitNode) {
      const now = performance.now();
      if (this.#lastClickId === hitNode.node.id && now - this.#lastClickAt < 340) {
        this.#lastClickId = null;
        this.#on.onFocusNode(hitNode.node);
        return;
      }
      this.#lastClickId = hitNode.node.id;
      this.#lastClickAt = now;
      this.#on.onPickEdge(null);
      this.#on.onOpenNode(hitNode.node);
      return;
    }

    const hitEdge = this.#pickEdge(x, y);
    if (hitEdge) {
      this.#on.onPickEdge(hitEdge.edge);
      return;
    }

    this.#on.onPickEdge(null);
    if (this.#selected) this.#on.onDismiss?.();
  };

  #onWheel = (event: WheelEvent) => {
    event.preventDefault();
    const [sx, sy] = this.#at(event);
    const [wxBefore, wyBefore] = this.#toWorld(sx, sy);
    this.#camAnim = null;
    const factor = event.deltaY < 0 ? 1.14 : 1 / 1.14;
    this.#camZ = clamp(this.#camZ * factor, 0.6, 4.2);
    const s = this.#baseScale * this.#camZ;
    this.#camX = wxBefore - (sx - this.#width * 0.5) / s;
    this.#camY = wyBefore - (sy - this.#height * 0.5) / s;
    this.#schedule();
  };

  #onVisibility = () => {
    this.#visible = document.visibilityState !== "hidden";
    if (this.#visible) this.#schedule(); else this.#stop();
  };

  // ------------------------------------------------------------------------------------------------- animation & rendering

  #stop() {
    cancelAnimationFrame(this.#raf);
    this.#raf = 0;
    this.#lastFrameAt = 0;
  }

  #schedule() {
    if (!this.#visible || !this.#inView || !this.#width || !this.#height) { this.#stop(); return; }
    if (!this.#raf) this.#raf = requestAnimationFrame(this.#tick);
  }

  #tick = (now: number) => {
    this.#raf = 0;
    const dt = this.#lastFrameAt ? Math.min(0.05, (now - this.#lastFrameAt) / 1000) : 1 / 60;
    this.#lastFrameAt = now;

    if (this.#moving) {
      this.#time += dt;
      this.#stepCamera(dt);
    }

    const k = !this.#moving ? 1 : 1 - Math.exp(-dt * 11);
    for (const n of this.#nodes) {
      n.curLit += (n.targetLit - n.curLit) * k;
      n.curMix += (n.targetMix - n.curMix) * k;
    }
    for (const e of this.#edges) {
      e.curLit += (e.targetLit - e.curLit) * k;
      e.curMix += (e.targetMix - e.curMix) * k;
    }

    this.#renderFrame();
    if (this.#moving || this.#camAnim) this.#schedule();
  };

  #renderFrame() {
    const ctx = this.#ctx;
    const w = this.#width;
    const h = this.#height;
    const ink = this.#ink;
    const blendLight: GlobalCompositeOperation = ink ? "source-over" : "lighter";
    const glow = !ink ? this.#glowBuf : null;

    if (glow) {
      glow.ctx.setTransform(1, 0, 0, 1, 0, 0);
      glow.ctx.clearRect(0, 0, glow.canvas.width, glow.canvas.height);
      glow.ctx.globalCompositeOperation = "lighter";
    }

    // ---- Layer 0: Seamless page ground + parallax starfield / blueprint drafting coordinates ----
    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = rgbCss(this.#palette.ground);
    ctx.fillRect(0, 0, w, h);
    this.#drawCosmicField(ctx, w, h);

    // ---- Layer 1: Curved luminous relation filaments + live photon pulses ----
    this.#drawEdges(ctx, glow?.ctx ?? null, blendLight);

    // ---- Layer 2: Celestial star nodes with distinctive architectural glyphs ----
    this.#drawNodes(ctx, glow?.ctx ?? null, blendLight);

    // ---- Layer 3: Soft dark-mode optical bloom composite ----
    if (glow) {
      ctx.save();
      ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
      ctx.globalCompositeOperation = "lighter";
      if (this.#hasFilter) ctx.filter = "blur(5px)";
      ctx.globalAlpha = 0.78;
      ctx.drawImage(glow.canvas, 0, 0, glow.canvas.width * GLOW_SCALE, glow.canvas.height * GLOW_SCALE);
      if (this.#hasFilter) ctx.filter = "none";
      ctx.restore();
    }

    // ---- Layer 4: Crisp frameless labels (anti-overlap budget, zero solid boxes) ----
    this.#drawLabels(ctx, w, h);

    // ---- Layer 5: Precision 4-corner target lock + optical leader line to the floating preview card ----
    this.#drawZoomCallout(ctx, w, h);
  }

  #drawCosmicField(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const ink = this.#ink;
    const midX = (this.#boxMinX + this.#boxMaxX) * 0.5;
    const midY = (this.#boxMinY + this.#boxMaxY) * 0.5;
    const dx = (this.#camX - midX) * this.#baseScale;
    const dy = (this.#camY - midY) * this.#baseScale;
    const zoomShift = this.#camZ - 1;
    const cols: readonly Rgb[] = [this.#palette.monoBright, this.#palette.accentLav, this.#palette.accentCool];

    ctx.save();
    ctx.globalCompositeOperation = ink ? "source-over" : "lighter";
    for (const s of this.#bgStars) {
      const z = 1 + zoomShift * s.depth;
      const sx = w * 0.5 + (s.nx * w - dx * s.depth) * z;
      const sy = h * 0.5 + (s.ny * h - dy * s.depth) * z;
      if (sx < -6 || sx > w + 6 || sy < -6 || sy > h + 6) continue;
      const twinkle = 0.72 + 0.28 * Math.sin(this.#time * (0.75 + s.depth * 1.2) + s.phase);
      ctx.fillStyle = rgbCss(cols[s.tint], s.alpha * twinkle * (ink ? 0.2 : 0.65));
      if (ink) {
        if (s.size > 1.7) {
          ctx.fillRect(sx - 2, sy - 0.35, 4, 0.7);
          ctx.fillRect(sx - 0.35, sy - 2, 0.7, 4);
        } else {
          ctx.fillRect(sx - 0.6, sy - 0.6, 1.2, 1.2);
        }
      } else {
        const sz = s.size * (0.85 + 0.28 * z);
        ctx.fillRect(sx - sz * 0.5, sy - sz * 0.5, sz, sz);
      }
    }

    // Subtle concentric astronomical coordinate rings anchored on the central hub
    const origin = this.#byId.get("you:account") ?? this.#nodes.find((n) => n.node.type === "you");
    const c = origin ? this.#toScreen(origin.wx, origin.wy) : { x: w * 0.5, y: h * 0.5 };
    const baseR = Math.min(w, h) * 0.24 * this.#camZ;
    ctx.strokeStyle = rgbCss(this.#palette.mono, ink ? 0.1 : 0.11);
    ctx.lineWidth = 0.65;
    for (const mul of [0.95, 1.85, 2.75]) {
      ctx.beginPath();
      ctx.arc(c.x, c.y, baseR * mul, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
  }

  #drawEdges(ctx: CanvasRenderingContext2D, gCtx: CanvasRenderingContext2D | null, blendLight: GlobalCompositeOperation) {
    const ink = this.#ink;
    ctx.save();
    ctx.lineCap = "round";

    for (const e of this.#edges) {
      if (e.curLit <= 0.02) continue;
      const p0 = this.#toScreen(e.from.wx, e.from.wy);
      const pc = this.#toScreen(e.cx, e.cy);
      const p1 = this.#toScreen(e.to.wx, e.to.wy);
      const col = lerpRgb(e.restColour, e.colour, e.curMix);
      const alpha = clamp(e.curLit * (e.isStruct ? (ink ? 0.32 : 0.26) : (ink ? 0.64 : 0.66)), 0.04, 0.96);
      const lw = e.isStruct ? 0.65 : e.worried ? 1.55 : 0.95 + e.curMix * 0.75;

      ctx.globalCompositeOperation = e.isStruct ? "source-over" : blendLight;
      ctx.strokeStyle = rgbCss(col, alpha);
      ctx.lineWidth = lw;
      if (e.edge.type === "replaces") ctx.setLineDash([5, 4]);
      else if (e.edge.type === "conflicts") ctx.setLineDash([2.5, 3.5]);
      else ctx.setLineDash([]);

      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.quadraticCurveTo(pc.x, pc.y, p1.x, p1.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Travelling photon bead along active content filaments
      if (!e.isStruct && e.curLit > 0.45) {
        const phase = (this.#time * (0.24 + e.seed * 0.14) + e.seed) % 1;
        const [bx, by] = quadPoint(p0.x, p0.y, pc.x, pc.y, p1.x, p1.y, phase);
        const beadA = Math.sin(Math.PI * phase) * clamp(e.curLit, 0, 1) * (ink ? 0.75 : 0.95);
        ctx.fillStyle = rgbCss(ink ? col : this.#palette.monoBright, beadA);
        ctx.beginPath();
        ctx.arc(bx, by, 1.55 + e.curMix * 0.65, 0, TAU);
        ctx.fill();
      }

      if (gCtx && !e.isStruct && e.curMix > 0.55) {
        gCtx.strokeStyle = rgbCss(col, clamp(e.curLit * 0.38, 0, 0.6));
        gCtx.lineWidth = 2.6;
        gCtx.beginPath();
        gCtx.moveTo(p0.x / GLOW_SCALE, p0.y / GLOW_SCALE);
        gCtx.quadraticCurveTo(pc.x / GLOW_SCALE, pc.y / GLOW_SCALE, p1.x / GLOW_SCALE, p1.y / GLOW_SCALE);
        gCtx.stroke();
      }
    }
    ctx.restore();
  }

  #drawNodes(ctx: CanvasRenderingContext2D, gCtx: CanvasRenderingContext2D | null, blendLight: GlobalCompositeOperation) {
    const ink = this.#ink;
    const t = this.#time;

    ctx.save();
    for (const n of this.#nodes) {
      const p = this.#toScreen(n.wx, n.wy);
      if (p.x < -40 || p.x > this.#width + 40 || p.y < -40 || p.y > this.#height + 40) continue;

      const col = lerpRgb(n.restColour, n.colour, n.curMix);
      const scaleK = Math.min(1.38, Math.sqrt(Math.max(0.8, this.#camZ)));
      const r = n.radius * scaleK * (1 + clamp((n.curLit - 1) * 0.25, 0, 0.24));
      const alpha = clamp(n.curLit, 0.16, 1);
      const active = n.node.id === this.#selected || n.node.id === this.#hoverNode?.node.id;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.globalCompositeOperation = "source-over";

      if (n.node.type === "you") {
        // Weightless cosmic gravitational core matching the Star Ring centre
        ctx.globalCompositeOperation = blendLight;
        ctx.strokeStyle = rgbCss(this.#palette.monoBright, 0.32 * alpha);
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.18, 0, TAU);
        ctx.stroke();

        const a0 = -t * 0.22;
        ctx.strokeStyle = rgbCss(col, 0.72 * alpha);
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.18, a0, a0 + 1.4);
        ctx.stroke();

        const ray = r * 1.05;
        const drawRay = (x1: number, y1: number, x2: number, y2: number) => {
          const g = ctx.createLinearGradient(x1, y1, x2, y2);
          g.addColorStop(0, rgbCss(this.#palette.monoBright, 0));
          g.addColorStop(0.5, rgbCss(this.#palette.monoBright, (ink ? 0.65 : 0.9) * alpha));
          g.addColorStop(1, rgbCss(this.#palette.monoBright, 0));
          ctx.strokeStyle = g;
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        };
        drawRay(-ray, 0, ray, 0);
        drawRay(0, -ray, 0, ray);

        ctx.fillStyle = rgbCss(ink ? col : this.#palette.monoBright, alpha);
        ctx.beginPath();
        ctx.arc(0, 0, 2.8, 0, TAU);
        ctx.fill();
      } else if (n.node.type === "project" || n.node.type === "cluster") {
        // Architectural hexagonal orbital beacon
        ctx.fillStyle = rgbCss(this.#palette.ground, 0.88);
        this.#tracePolygon(ctx, 6, r);
        ctx.fill();
        ctx.strokeStyle = rgbCss(col, 0.88 * alpha);
        ctx.lineWidth = active ? 1.8 : 1.25;
        this.#tracePolygon(ctx, 6, r);
        ctx.stroke();
        ctx.strokeStyle = rgbCss(this.#palette.mono, 0.36 * alpha);
        ctx.lineWidth = 0.65;
        this.#tracePolygon(ctx, 6, r * 0.68);
        ctx.stroke();
        ctx.fillStyle = rgbCss(col, 0.95 * alpha);
        ctx.beginPath();
        ctx.arc(0, 0, 2.3, 0, TAU);
        ctx.fill();
      } else if (n.node.type === "document" || n.node.type === "page") {
        // Chamfered architectural dossier beacon
        ctx.fillStyle = rgbCss(this.#palette.ground, 0.9);
        ctx.fillRect(-r * 0.78, -r * 0.78, r * 1.56, r * 1.56);
        ctx.strokeStyle = rgbCss(col, 0.92 * alpha);
        ctx.lineWidth = active ? 1.7 : 1.15;
        ctx.strokeRect(-r * 0.78, -r * 0.78, r * 1.56, r * 1.56);
        ctx.fillStyle = rgbCss(col, 0.82 * alpha);
        ctx.fillRect(-r * 0.32, -r * 0.32, r * 0.64, r * 0.64);
      } else if (n.node.type === "method") {
        // Precision equilateral triangle glyph
        ctx.fillStyle = rgbCss(this.#palette.ground, 0.9);
        this.#tracePolygon(ctx, 3, r * 1.05, -Math.PI / 2);
        ctx.fill();
        ctx.strokeStyle = rgbCss(col, 0.94 * alpha);
        ctx.lineWidth = active ? 1.7 : 1.2;
        this.#tracePolygon(ctx, 3, r * 1.05, -Math.PI / 2);
        ctx.stroke();
        ctx.fillStyle = rgbCss(col, 0.88 * alpha);
        ctx.beginPath();
        ctx.arc(0, 0.8, 1.8, 0, TAU);
        ctx.fill();
      } else if (n.node.type === "entity") {
        // Double-ring orbital concept node
        ctx.strokeStyle = rgbCss(col, 0.88 * alpha);
        ctx.lineWidth = active ? 1.65 : 1.15;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.92, 0, TAU);
        ctx.stroke();
        ctx.strokeStyle = rgbCss(col, 0.38 * alpha);
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.38, 0, TAU);
        ctx.stroke();
      } else if (n.node.subtype === "decision" || n.node.subtype === "correction") {
        // Precision rotated diamond star jewel
        const d = r * 1.05;
        ctx.fillStyle = rgbCss(col, (ink ? 0.88 : 0.95) * alpha);
        ctx.beginPath();
        ctx.moveTo(0, -d);
        ctx.lineTo(d, 0);
        ctx.lineTo(0, d);
        ctx.lineTo(-d, 0);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = rgbCss(ink ? col : this.#palette.monoBright, 0.55 * alpha);
        ctx.lineWidth = 0.75;
        ctx.beginPath();
        ctx.arc(0, 0, d + 3.2, 0, TAU);
        ctx.stroke();
      } else {
        // Standard memory star orb + outer calibration ring
        ctx.fillStyle = rgbCss(col, (ink ? 0.85 : 0.94) * alpha);
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.72, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = rgbCss(col, (active ? 0.82 : 0.34) * alpha);
        ctx.lineWidth = active ? 1.25 : 0.7;
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.25, 0, TAU);
        ctx.stroke();
      }

      // Pulsing outer alert ring for `check` memories
      if (n.node.state === "check") {
        const pulse = 1 + 0.16 * Math.sin(t * 2.6 + n.phase);
        ctx.strokeStyle = rgbCss(this.#palette.tone("correction"), 0.82 * alpha);
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(0, 0, (r + 5.5) * pulse, 0, TAU);
        ctx.stroke();
      }

      // Crisp 4-point diffraction star glint on active or bright high-weight stars
      if (active || n.curLit > 1.25) {
        const sp = r + 7;
        ctx.globalCompositeOperation = blendLight;
        ctx.strokeStyle = rgbCss(ink ? col : this.#palette.monoBright, 0.68 * alpha);
        ctx.lineWidth = 0.75;
        ctx.beginPath();
        ctx.moveTo(-sp, 0); ctx.lineTo(sp, 0);
        ctx.moveTo(0, -sp); ctx.lineTo(0, sp);
        ctx.stroke();
      }

      ctx.restore();

      if (gCtx && (active || n.curLit > 1.1 || n.node.type === "project" || n.node.type === "you" || n.node.state === "check")) {
        gCtx.fillStyle = rgbCss(col, active ? 0.72 : 0.36);
        gCtx.beginPath();
        gCtx.arc(p.x / GLOW_SCALE, p.y / GLOW_SCALE, Math.max(3, (r + 4) / GLOW_SCALE), 0, TAU);
        gCtx.fill();
      }
    }
    ctx.restore();
  }

  #tracePolygon(ctx: CanvasRenderingContext2D, sides: number, r: number, offset = -Math.PI / 6) {
    ctx.beginPath();
    for (let i = 0; i < sides; i += 1) {
      const a = offset + (i * TAU) / sides;
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  #drawLabels(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const { primary, set } = this.#focusNeighbours();
    const ink = this.#ink;
    const placed: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
    const overlaps = (b: { x0: number; y0: number; x1: number; y1: number }) =>
      placed.some((o) => b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0);

    // Priority queue: selected/hovered -> check -> search hits -> projects -> 1-hop neighbors -> high-degree hubs
    const candidates = [...this.#nodes]
      .filter((n) => n.node.type !== "you")
      .sort((a, b) => {
        const score = (n: NodeState) => (
          n.node.id === primary ? 1000
            : n.node.state === "check" ? 800
              : this.#hits.has(n.node.id) ? 750
                : n.node.type === "project" ? 700
                  : set?.has(n.node.id) ? 620 + n.degree * 10
                    : n.degree * 14 + (n.node.weight ?? 0) * 10
        );
        return score(b) - score(a);
      });

    const maxLabels = primary ? 14 : 11;
    let shown = 0;

    ctx.save();
    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";

    for (const n of candidates) {
      if (shown >= maxLabels) break;
      const mustShow = n.node.id === primary || n.node.type === "project" || n.node.state === "check" || this.#hits.has(n.node.id) || (set?.has(n.node.id) && shown < 10);
      if (!mustShow && n.degree < 2 && (n.node.weight ?? 0) < 0.82) continue;

      const p = this.#toScreen(n.wx, n.wy);
      // Avoid painting labels underneath the floating right-hand glass preview card while locked
      const rightLimit = this.#selected && w >= 640 ? w - Math.min(368, w * 0.48) : w - 16;
      if (p.x < 20 || p.x > rightLimit || p.y < 24 || p.y > h - 24) continue;

      const isPrimary = n.node.id === primary;
      const isProj = n.node.type === "project";
      const text = shortText(n.node.label, isPrimary ? 22 : isProj ? 16 : 13);
      ctx.font = `${isPrimary || isProj ? 600 : 400} ${isPrimary || isProj ? 12 : 11}px ${UI_FONT}`;
      const tw = ctx.measureText(text).width;
      const lx = p.x;
      const ly = p.y + n.radius * Math.min(1.35, Math.sqrt(Math.max(0.8, this.#camZ))) + 13;
      const box = { x0: lx - tw * 0.5 - 6, y0: ly - 9, x1: lx + tw * 0.5 + 6, y1: ly + 9 };
      if (!isPrimary && overlaps(box)) continue;
      placed.push(box);
      shown += 1;

      const al = clamp(n.curLit, 0.25, 1);
      ctx.textAlign = "center";
      // Subtle ground halo makes text effortlessly legible over luminous filaments without ugly solid rectangles
      ctx.strokeStyle = rgbCss(this.#palette.ground, 0.92);
      ctx.lineWidth = 3.5;
      ctx.strokeText(text, lx, ly);

      ctx.fillStyle = rgbCss(
        isPrimary ? (ink ? n.colour : this.#palette.monoBright) : isProj ? this.#palette.monoBright : this.#palette.mono,
        (isPrimary ? 1 : isProj ? 0.92 : 0.82) * al,
      );
      ctx.fillText(text, lx, ly);
    }
    ctx.restore();
  }

  /** Precision 4-corner target lock + elbowed optical leader beam linking the locked star to the right-side glass preview card. */
  #drawZoomCallout(ctx: CanvasRenderingContext2D, w: number, h: number) {
    if (!this.#cameraSelected || this.#camZ <= 1.1) return;
    const node = this.#byId.get(this.#cameraSelected);
    if (!node) return;

    const lockK = clamp((this.#camZ - 1.1) / 0.7, 0, 1);
    const p = this.#toScreen(node.wx, node.wy);
    const sx = p.x;
    const sy = p.y;
    const col = node.colour;
    const ink = this.#ink;

    ctx.save();
    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";

    const br = Math.max(18, node.radius * 1.7) + (1 - lockK) * 14;
    const arm = 6;
    ctx.strokeStyle = rgbCss(col, 0.92 * lockK);
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(sx - br, sy - br + arm); ctx.lineTo(sx - br, sy - br); ctx.lineTo(sx - br + arm, sy - br);
    ctx.moveTo(sx + br - arm, sy - br); ctx.lineTo(sx + br, sy - br); ctx.lineTo(sx + br, sy - br + arm);
    ctx.moveTo(sx + br, sy + br - arm); ctx.lineTo(sx + br, sy + br); ctx.lineTo(sx + br - arm, sy + br);
    ctx.moveTo(sx - br + arm, sy + br); ctx.lineTo(sx - br, sy + br); ctx.lineTo(sx - br, sy + br - arm);
    ctx.stroke();

    ctx.strokeStyle = rgbCss(ink ? col : this.#palette.monoBright, 0.45 * lockK);
    ctx.lineWidth = 0.8;
    const rot = this.#time * 0.5;
    for (let i = 0; i < 3; i += 1) {
      const a0 = rot + (i * TAU) / 3;
      ctx.beginPath();
      ctx.arc(sx, sy, br + 6, a0, a0 + 0.65);
      ctx.stroke();
    }

    const cardW = Math.min(352, w * 0.46);
    const cardLeft = w - cardW - 18;
    if (cardLeft > sx + 48 && w >= 640) {
      const x0 = sx + br + 8;
      const y0 = sy;
      const elbowX = Math.min(cardLeft - 24, x0 + 34);
      const elbowY = clamp(sy - 16, 48, h - 48);
      const xEnd = cardLeft;

      ctx.strokeStyle = rgbCss(col, 0.72 * lockK);
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(elbowX, elbowY);
      ctx.lineTo(xEnd, elbowY);
      ctx.stroke();

      ctx.fillStyle = rgbCss(ink ? col : this.#palette.monoBright, 0.95 * lockK);
      ctx.fillRect(x0 - 1.8, y0 - 1.8, 3.6, 3.6);
      ctx.fillRect(xEnd - 2, elbowY - 2, 4, 4);

      const phase = (this.#time * 0.85) % 1;
      const px = elbowX + (xEnd - elbowX) * phase;
      ctx.fillStyle = rgbCss(ink ? col : this.#palette.monoBright, 0.9 * lockK * Math.sin(Math.PI * phase));
      ctx.fillRect(px - 2.2, elbowY - 1.2, 4.4, 2.4);
    }

    ctx.restore();
  }
}
