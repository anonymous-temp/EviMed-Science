import { buildRingPalette, clamp, easeIO, hash01, lerpRgb, rgbCss, type Rgb, type RingPalette } from "../ring/ringPalette";
import type { CloudTopic } from "../wordCloudOption";

/**
 * Retina Canvas2D cosmic orbital nebula engine for the 「主题」 (Topics) observatory tab.
 *
 * Replaces the legacy flat tilted word cloud with an interactive celestial orbital system built on the exact
 * same token-driven dual-theme optical palette (`ringPalette.ts`), parallax starfield / porcelain blueprint
 * drafting ground, semantic `--star-<tone>` focus illumination, logarithmic focus camera, and screen-space
 * target lock + optical leader line used by the Star Ring and Relation Constellation.
 */

const TAU = Math.PI * 2;
const GLOW_SCALE = 3;
const UI_FONT = '"Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif';
const MONO_FONT = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
const TOPIC_TONES = ["fact", "method", "decision", "preference", "about", "document", "correction", "entity"] as const;

export interface TopicNebulaCallbacks {
  onHover: (id: string | null) => void;
  onChoose: (id: string) => void;
  onDismiss?: () => void;
}

interface OrbState {
  topic: CloudTopic;
  rank: number;
  /** Normalized world coords centered at (0, 0) in [-1, 1] space. */
  wx: number;
  wy: number;
  baseRadius: number;
  colour: Rgb;
  restColour: Rgb;
  satellites: number;
  phase: number;
  curLit: number;
  targetLit: number;
  curMix: number;
  targetMix: number;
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

/** Wrap a Chinese/mixed topic label into at most 2 crisp balanced lines for orbital center display. */
function wrapLabel(text: string): string[] {
  const chars = [...text];
  if (chars.length <= 7) return [text];
  const split = Math.ceil(chars.length / 2);
  const first = chars.slice(0, Math.min(8, split)).join("");
  const rest = chars.slice(Math.min(8, split));
  const second = rest.length > 8 ? `${rest.slice(0, 7).join("")}…` : rest.join("");
  return [first, second];
}

export class TopicNebulaScene {
  readonly #host: HTMLElement;
  readonly #ink: boolean;
  readonly #palette: RingPalette;
  readonly #on: TopicNebulaCallbacks;
  readonly #canvas: HTMLCanvasElement;
  readonly #ctx: CanvasRenderingContext2D;
  readonly #hasFilter: boolean;
  readonly #resize: ResizeObserver;
  readonly #sight: IntersectionObserver;

  #orbs: OrbState[] = [];
  #byId = new Map<string, OrbState>();
  #bgStars: BgStar[] = [];
  #glowBuf: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null = null;

  #selected: string | null = null;
  #externalHover: string | null = null;
  #pointerHover: string | null = null;
  #hasOverlay = false;
  #moving = true;

  #width = 0;
  #height = 0;
  #dpr = 1;
  #visible = true;
  #inView = true;
  #raf = 0;
  #time = 0;
  #lastFrameAt = 0;

  // Camera state in canvas-centered pixel space
  #camX = 0;
  #camY = 0;
  #camZ = 1;
  #camAnim: CameraAnim | null = null;
  #down: [number, number] | null = null;

  constructor(host: HTMLElement, callbacks: TopicNebulaCallbacks) {
    this.#host = host;
    this.#on = callbacks;
    this.#ink = document.documentElement.dataset.theme !== "dark" && host.closest("[data-theme='dark']") === null;
    this.#palette = buildRingPalette(host, this.#ink);

    const canvas = document.createElement("canvas");
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;";
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas context unavailable");
    this.#canvas = canvas;
    this.#ctx = ctx;
    this.#hasFilter = typeof ctx.filter === "string";

    host.appendChild(canvas);

    this.#bgStars = Array.from({ length: 140 }, (_, i) => ({
      nx: (hash01(i * 19.1 + 3) - 0.5) * 1.4,
      ny: (hash01(i * 31.3 + 11) - 0.5) * 1.4,
      depth: 0.1 + hash01(i * 43.7 + 7) * 0.4,
      size: 0.7 + (hash01(i * 59.9 + 2) ** 2.2) * 1.8,
      alpha: 0.16 + hash01(i * 73.1 + 17) * 0.56,
      phase: hash01(i * 97.3 + 5) * TAU,
      tint: hash01(i * 103.7) < 0.62 ? 0 : hash01(i * 103.7) < 0.85 ? 1 : 2,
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
    document.addEventListener("visibilitychange", this.#onVisibility);

    this.#fit();
  }

  setTopics(topics: readonly CloudTopic[], selected: string | null, hoveredId: string | null, hasOverlay: boolean) {
    const prevSelected = this.#selected;
    const prevOverlay = this.#hasOverlay;
    this.#selected = selected;
    this.#externalHover = hoveredId;
    this.#hasOverlay = hasOverlay;

    const ranked = [...topics].sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
    const maxW = Math.max(1, ...ranked.map((t) => t.weight));
    const minW = Math.min(maxW, ...ranked.map((t) => t.weight));
    const span = Math.max(1, maxW - minW);

    const prevById = this.#byId;
    const placed: Array<{ x: number; y: number; r: number }> = [];

    // Arrange topic orbital systems in a balanced non-overlapping golden-angle cosmic constellation
    this.#orbs = ranked.map((topic, index) => {
      const norm = (topic.weight - minW) / span;
      const baseRadius = 30 + norm * 22;
      const tone = TOPIC_TONES[index % TOPIC_TONES.length];
      const semantic = this.#palette.tone(tone);
      const prev = prevById.get(topic.id);

      // Compute balanced elliptical coordinates with repulsion so clusters never collide
      let wx = 0;
      let wy = 0;
      if (index === 0) {
        wx = -0.04;
        wy = -0.02;
      } else {
        const ring = index <= 4 ? 1 : 2;
        const idxInRing = ring === 1 ? index - 1 : index - 5;
        const ringCount = ring === 1 ? Math.min(4, ranked.length - 1) : Math.max(1, ranked.length - 5);
        const angle = (ring === 1 ? -0.42 : 0.25) + (idxInRing / ringCount) * TAU;
        const rx = ring === 1 ? 0.44 : 0.72;
        const ry = ring === 1 ? 0.48 : 0.74;
        wx = Math.cos(angle) * rx;
        wy = Math.sin(angle) * ry;
      }

      // Light deterministic separation pass in normalized space
      const nr = baseRadius / 220;
      for (let iter = 0; iter < 18; iter += 1) {
        let moved = false;
        for (const other of placed) {
          const dx = wx - other.x;
          const dy = wy - other.y;
          const dist = Math.hypot(dx, dy) || 0.001;
          const minD = nr + other.r + 0.14;
          if (dist < minD) {
            const push = (minD - dist) * 0.55;
            wx += (dx / dist) * push;
            wy += (dy / dist) * push;
            moved = true;
          }
        }
        wx = clamp(wx, -0.78, 0.78);
        wy = clamp(wy, -0.74, 0.74);
        if (!moved) break;
      }
      placed.push({ x: wx, y: wy, r: nr });

      return {
        topic,
        rank: index,
        wx,
        wy,
        baseRadius,
        colour: semantic,
        restColour: this.#palette.restrained(semantic, this.#ink ? 0.58 : 0.52),
        satellites: clamp(Math.round(topic.weight), 3, 16),
        phase: hash01(index * 23.7 + 5) * TAU,
        curLit: prev?.curLit ?? 1,
        targetLit: 1,
        curMix: prev?.curMix ?? 0.35,
        targetMix: 0.35,
      };
    });

    this.#byId = new Map(this.#orbs.map((o) => [o.topic.id, o]));
    this.#recomputeTargets(!this.#moving);
    if (selected !== prevSelected || hasOverlay !== prevOverlay) {
      this.#syncCameraToSelection(!this.#moving);
    }
    this.#schedule();
  }

  setMoving(moving: boolean) {
    this.#moving = moving;
    this.#recomputeTargets(!moving);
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
    document.removeEventListener("visibilitychange", this.#onVisibility);
    this.#canvas.remove();
  }

  // ------------------------------------------------------------------------------------------------- coordinates & camera

  #fit() {
    const w = Math.max(1, this.#host.clientWidth);
    const h = Math.max(1, this.#host.clientHeight);
    if (!w || !h) return;
    this.#width = w;
    this.#height = h;
    this.#dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.#canvas.width = Math.ceil(w * this.#dpr);
    this.#canvas.height = Math.ceil(h * this.#dpr);
    this.#glowBuf = !this.#ink
      ? makeBuffer(Math.max(1, Math.ceil(w / GLOW_SCALE)), Math.max(1, Math.ceil(h / GLOW_SCALE)), 1)
      : null;
    this.#syncCameraToSelection(true);
    this.#schedule();
  }

  #worldToLocal(wx: number, wy: number): { lx: number; ly: number } {
    const padX = Math.min(72, this.#width * 0.14);
    const padY = Math.min(64, this.#height * 0.16);
    const spanX = Math.max(120, this.#width * 0.5 - padX);
    const spanY = Math.max(100, this.#height * 0.5 - padY);
    return { lx: wx * spanX, ly: wy * spanY };
  }

  #orbScreen(orb: OrbState): { x: number; y: number; r: number } {
    const { lx, ly } = this.#worldToLocal(orb.wx, orb.wy);
    const sizeK = clamp(Math.min(this.#width, this.#height) / 520, 0.72, 1.15);
    return {
      x: (lx - this.#camX) * this.#camZ + this.#width * 0.5,
      y: (ly - this.#camY) * this.#camZ + this.#height * 0.5,
      r: orb.baseRadius * sizeK * Math.min(1.42, Math.sqrt(this.#camZ)),
    };
  }

  #syncCameraToSelection(instant: boolean) {
    const target = this.#selected ? this.#byId.get(this.#selected) ?? null : null;
    if (!this.#width || !this.#height) return;

    let toX = 0;
    let toY = 0;
    let toZ = 1;

    if (target) {
      const { lx, ly } = this.#worldToLocal(target.wx, target.wy);
      toZ = this.#hasOverlay && this.#width >= 560 ? 1.52 : 1.32;
      const anchorX = this.#hasOverlay && this.#width >= 560 ? this.#width * 0.27 : this.#width * 0.5;
      const anchorY = this.#height * 0.5;
      toX = lx + (this.#width * 0.5 - anchorX) / toZ;
      toY = ly + (this.#height * 0.5 - anchorY) / toZ;
    }

    if (instant || !this.#moving) {
      this.#camX = toX;
      this.#camY = toY;
      this.#camZ = toZ;
      this.#camAnim = null;
      this.#schedule();
      return;
    }

    const swoop = this.#camZ > 1.15 && toZ > 1.15;
    this.#camAnim = {
      fromX: this.#camX,
      fromY: this.#camY,
      fromZ: this.#camZ,
      toX,
      toY,
      toZ,
      t: 0,
      dur: swoop ? 0.85 : 0.72,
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
    if (anim.swoop) z *= 1 - 0.26 * Math.sin(Math.PI * e);
    this.#camZ = Math.max(0.85, z);
    this.#camX = anim.fromX + (anim.toX - anim.fromX) * e;
    this.#camY = anim.fromY + (anim.toY - anim.fromY) * e;
    if (p >= 1) {
      this.#camX = anim.toX;
      this.#camY = anim.toY;
      this.#camZ = anim.toZ;
      this.#camAnim = null;
    }
  }

  #recomputeTargets(snap: boolean) {
    const focused = this.#pointerHover ?? this.#externalHover ?? this.#selected;
    for (const o of this.#orbs) {
      const isFocus = o.topic.id === focused;
      const isSelected = o.topic.id === this.#selected;
      o.targetLit = isFocus || isSelected ? 1.45 : focused ? 0.34 : 1;
      o.targetMix = isFocus || isSelected ? 1 : focused ? 0.25 : 0.52;
      if (snap) {
        o.curLit = o.targetLit;
        o.curMix = o.targetMix;
      }
    }
    this.#schedule();
  }

  #pick(sx: number, sy: number): OrbState | null {
    let best: OrbState | null = null;
    let bestD = Infinity;
    for (const o of this.#orbs) {
      const p = this.#orbScreen(o);
      const d = Math.hypot(sx - p.x, sy - p.y);
      if (d <= p.r + 12 && d < bestD) {
        best = o;
        bestD = d;
      }
    }
    return best;
  }

  #at(event: PointerEvent): [number, number] {
    const box = this.#canvas.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  }

  #onPointerMove = (event: PointerEvent) => {
    const [x, y] = this.#at(event);
    const hit = this.#pick(x, y);
    this.#canvas.style.cursor = hit ? "pointer" : this.#selected ? "zoom-out" : "default";
    const nextId = hit?.topic.id ?? null;
    if (nextId === this.#pointerHover) return;
    this.#pointerHover = nextId;
    this.#recomputeTargets(!this.#moving);
    this.#on.onHover(nextId);
  };

  #onPointerLeave = () => {
    if (!this.#pointerHover) return;
    this.#pointerHover = null;
    this.#recomputeTargets(!this.#moving);
    this.#on.onHover(null);
  };

  #onPointerDown = (event: PointerEvent) => {
    this.#down = [event.clientX, event.clientY];
  };

  #onPointerUp = (event: PointerEvent) => {
    const down = this.#down;
    this.#down = null;
    if (!down || Math.hypot(event.clientX - down[0], event.clientY - down[1]) > 5) return;
    const [x, y] = this.#at(event);
    if (x < 0 || y < 0 || x > this.#width || y > this.#height) return;
    const hit = this.#pick(x, y);
    if (hit) this.#on.onChoose(hit.topic.id);
    else if (this.#selected) this.#on.onDismiss?.();
  };

  #onVisibility = () => {
    this.#visible = document.visibilityState !== "hidden";
    if (this.#visible) this.#schedule(); else this.#stop();
  };

  // ------------------------------------------------------------------------------------------------- loop & draw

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
    const k = !this.#moving ? 1 : 1 - Math.exp(-dt * 10);
    for (const o of this.#orbs) {
      o.curLit += (o.targetLit - o.curLit) * k;
      o.curMix += (o.targetMix - o.curMix) * k;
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

    // ---- Layer 0: Seamless ground + parallax cosmic starfield / blueprint drafting lines ----
    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = rgbCss(this.#palette.ground);
    ctx.fillRect(0, 0, w, h);
    this.#drawBackdrop(ctx, w, h);

    // ---- Layer 1: Delicate gravitational constellation filaments linking neighboring topic orbs ----
    this.#drawConstellationWeb(ctx, blendLight);

    // ---- Layer 2: Celestial topic orbital systems + orbiting memory satellites + crisp labels ----
    this.#drawOrbs(ctx, glow?.ctx ?? null, blendLight);

    // ---- Layer 3: Optical bloom pass (dark mode) ----
    if (glow) {
      ctx.save();
      ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
      ctx.globalCompositeOperation = "lighter";
      if (this.#hasFilter) ctx.filter = "blur(6px)";
      ctx.globalAlpha = 0.74;
      ctx.drawImage(glow.canvas, 0, 0, glow.canvas.width * GLOW_SCALE, glow.canvas.height * GLOW_SCALE);
      if (this.#hasFilter) ctx.filter = "none";
      ctx.restore();
    }

    // ---- Layer 4: Target lock + optical leader line connecting the chosen topic orb to the right-side member card ----
    this.#drawSelectedLeader(ctx, w, h);
  }

  #drawBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const ink = this.#ink;
    const cols: readonly Rgb[] = [this.#palette.monoBright, this.#palette.accentLav, this.#palette.accentCool];
    const zoomShift = this.#camZ - 1;

    ctx.save();
    ctx.globalCompositeOperation = ink ? "source-over" : "lighter";
    for (const s of this.#bgStars) {
      const z = 1 + zoomShift * s.depth;
      const sx = w * 0.5 + (s.nx * w - this.#camX * s.depth) * z;
      const sy = h * 0.5 + (s.ny * h - this.#camY * s.depth) * z;
      if (sx < -6 || sx > w + 6 || sy < -6 || sy > h + 6) continue;
      const twinkle = 0.7 + 0.3 * Math.sin(this.#time * (0.7 + s.depth * 1.1) + s.phase);
      ctx.fillStyle = rgbCss(cols[s.tint], s.alpha * twinkle * (ink ? 0.2 : 0.62));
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

    // Subtle concentric astronomical reference circles
    const cx = (0 - this.#camX) * this.#camZ + w * 0.5;
    const cy = (0 - this.#camY) * this.#camZ + h * 0.5;
    const base = Math.min(w, h) * 0.24 * this.#camZ;
    ctx.strokeStyle = rgbCss(this.#palette.mono, ink ? 0.09 : 0.1);
    ctx.lineWidth = 0.6;
    for (const m of [0.9, 1.65, 2.4]) {
      ctx.beginPath();
      ctx.arc(cx, cy, base * m, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
  }

  #drawConstellationWeb(ctx: CanvasRenderingContext2D, blendLight: GlobalCompositeOperation) {
    if (this.#orbs.length < 2) return;
    const focused = this.#pointerHover ?? this.#externalHover ?? this.#selected;
    const ink = this.#ink;

    ctx.save();
    ctx.globalCompositeOperation = blendLight;
    for (let i = 0; i < this.#orbs.length; i += 1) {
      const a = this.#orbs[i];
      const pa = this.#orbScreen(a);
      // Connect each orb to its 2 nearest neighbors for a sleek astronomical constellation mesh
      const neighbours = this.#orbs
        .filter((b, j) => j > i && b !== a)
        .map((b) => ({ b, d: Math.hypot(a.wx - b.wx, a.wy - b.wy) }))
        .sort((l, r) => l.d - r.d)
        .slice(0, 2);

      for (const { b } of neighbours) {
        const pb = this.#orbScreen(b);
        const active = focused !== null && (a.topic.id === focused || b.topic.id === focused);
        const mx = (pa.x + pb.x) * 0.5;
        const my = (pa.y + pb.y) * 0.5;
        const dx = pb.x - pa.x;
        const dy = pb.y - pa.y;
        const cx = mx - dy * 0.1;
        const cy = my + dx * 0.1;

        const col = active ? (a.topic.id === focused ? a.colour : b.colour) : this.#palette.mono;
        const al = active ? (ink ? 0.42 : 0.52) : focused ? 0.08 : (ink ? 0.16 : 0.18);
        ctx.strokeStyle = rgbCss(col, al);
        ctx.lineWidth = active ? 1.05 : 0.65;
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.quadraticCurveTo(cx, cy, pb.x, pb.y);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  #drawOrbs(ctx: CanvasRenderingContext2D, gCtx: CanvasRenderingContext2D | null, blendLight: GlobalCompositeOperation) {
    const ink = this.#ink;
    const t = this.#time;
    const focused = this.#pointerHover ?? this.#externalHover ?? this.#selected;

    for (const o of this.#orbs) {
      const p = this.#orbScreen(o);
      const col = lerpRgb(o.restColour, o.colour, o.curMix);
      const alpha = clamp(o.curLit, 0.22, 1);
      const isFocused = o.topic.id === focused;
      const isSelected = o.topic.id === this.#selected;

      ctx.save();
      ctx.translate(p.x, p.y);

      // 1. Soft radial core body (subtle translucent cosmic sphere / frosted blueprint disc)
      ctx.globalCompositeOperation = "source-over";
      const fillGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, p.r);
      fillGrad.addColorStop(0, rgbCss(col, (ink ? 0.14 : 0.24) * alpha));
      fillGrad.addColorStop(0.72, rgbCss(col, (ink ? 0.06 : 0.1) * alpha));
      fillGrad.addColorStop(1, rgbCss(col, 0));
      ctx.fillStyle = fillGrad;
      ctx.beginPath();
      ctx.arc(0, 0, p.r, 0, TAU);
      ctx.fill();

      // 2. Outer calibrated orbital track + dashed inner ring + counter-rotating luminous arc
      ctx.globalCompositeOperation = blendLight;
      ctx.strokeStyle = rgbCss(col, (isFocused || isSelected ? 0.88 : 0.46) * alpha);
      ctx.lineWidth = isFocused || isSelected ? 1.4 : 0.85;
      ctx.beginPath();
      ctx.arc(0, 0, p.r, 0, TAU);
      ctx.stroke();

      ctx.save();
      ctx.setLineDash([2.5, 4]);
      ctx.strokeStyle = rgbCss(this.#palette.mono, (isFocused ? 0.42 : 0.22) * alpha);
      ctx.lineWidth = 0.65;
      ctx.beginPath();
      ctx.arc(0, 0, p.r * 0.74, 0, TAU);
      ctx.stroke();
      ctx.restore();

      const rot = t * (isFocused ? 0.42 : 0.16) * (o.rank % 2 === 0 ? 1 : -1) + o.phase;
      ctx.strokeStyle = rgbCss(ink ? col : this.#palette.monoBright, (isFocused || isSelected ? 0.92 : 0.48) * alpha);
      ctx.lineWidth = 1.65;
      ctx.beginPath();
      ctx.arc(0, 0, p.r + 3.5, rot, rot + 1.05);
      ctx.stroke();

      // 3. Orbiting memory satellite dots (one pinpoint per memory in this topic)
      const orbitR = p.r + 7.5;
      const satSpeed = isFocused ? 0.24 : 0.09;
      for (let k = 0; k < o.satellites; k += 1) {
        const a = (k / o.satellites) * TAU + t * satSpeed * (o.rank % 2 === 0 ? 1 : -1) + o.phase;
        const sx = Math.cos(a) * orbitR;
        const sy = Math.sin(a) * orbitR;
        ctx.fillStyle = rgbCss(k % 3 === 0 ? (ink ? col : this.#palette.monoBright) : col, (0.52 + 0.44 * (isFocused ? 1 : 0.6)) * alpha);
        ctx.beginPath();
        ctx.arc(sx, sy, k % 3 === 0 ? 1.8 : 1.25, 0, TAU);
        ctx.fill();
      }

      // 4. Precision 4-corner hover brackets on hovered/selected topic orb
      if (isFocused || isSelected) {
        const br = p.r + 13;
        const arm = 6;
        ctx.globalCompositeOperation = "source-over";
        ctx.strokeStyle = rgbCss(col, 0.9);
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(-br, -br + arm); ctx.lineTo(-br, -br); ctx.lineTo(-br + arm, -br);
        ctx.moveTo(br - arm, -br); ctx.lineTo(br, -br); ctx.lineTo(br, -br + arm);
        ctx.moveTo(br, br - arm); ctx.lineTo(br, br); ctx.lineTo(br - arm, br);
        ctx.moveTo(-br + arm, br); ctx.lineTo(-br, br); ctx.lineTo(-br, br - arm);
        ctx.stroke();
      }

      // 5. Crisp horizontal typography centered inside the orbital system
      ctx.globalCompositeOperation = "source-over";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";

      const lines = wrapLabel(o.topic.label);
      const fontSize = clamp(Math.round(11 + (o.baseRadius - 30) * 0.08), 11, 13);
      ctx.font = `${isFocused || isSelected ? 600 : 500} ${fontSize}px ${UI_FONT}`;
      const lineH = fontSize + 4;
      const startY = -(lines.length - 1) * lineH * 0.5 - 6;

      ctx.strokeStyle = rgbCss(this.#palette.ground, 0.92);
      ctx.lineWidth = 3.5;
      lines.forEach((line, idx) => {
        const y = startY + idx * lineH;
        ctx.strokeText(line, 0, y);
        ctx.fillStyle = rgbCss(isFocused || isSelected ? (ink ? col : this.#palette.monoBright) : this.#palette.monoBright, (isFocused || isSelected ? 1 : 0.9) * alpha);
        ctx.fillText(line, 0, y);
      });

      // Tabular memory count + trend micro-metric directly below title
      const trendStr = o.topic.trend > 0 ? ` ↑+${o.topic.trend}` : o.topic.trend < 0 ? ` ↓−${Math.abs(o.topic.trend)}` : "";
      const metric = `${o.topic.weight} 条${trendStr}`;
      const metricY = startY + lines.length * lineH + 3;
      ctx.font = `400 10px ${MONO_FONT}`;
      ctx.strokeText(metric, 0, metricY);
      ctx.fillStyle = rgbCss(col, (isFocused || isSelected ? 0.98 : 0.78) * alpha);
      ctx.fillText(metric, 0, metricY);

      ctx.restore();

      if (gCtx && (isFocused || isSelected || o.rank < 3)) {
        gCtx.fillStyle = rgbCss(col, isFocused || isSelected ? 0.55 : 0.22);
        gCtx.beginPath();
        gCtx.arc(p.x / GLOW_SCALE, p.y / GLOW_SCALE, (p.r * 0.95) / GLOW_SCALE, 0, TAU);
        gCtx.fill();
      }
    }
  }

  /** Optical leader line linking the locked topic orb to the right-side floating topic member list card. */
  #drawSelectedLeader(ctx: CanvasRenderingContext2D, w: number, h: number) {
    if (!this.#selected || !this.#hasOverlay || w < 560) return;
    const orb = this.#byId.get(this.#selected);
    if (!orb) return;

    const p = this.#orbScreen(orb);
    const cardW = Math.min(340, w * 0.5);
    const cardLeft = w - cardW - 18;
    const x0 = p.x + p.r + 16;
    if (cardLeft <= x0 + 24) return;

    const elbowX = Math.min(cardLeft - 20, x0 + 28);
    const elbowY = clamp(p.y - 14, 44, h - 44);

    ctx.save();
    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = rgbCss(orb.colour, 0.72);
    ctx.lineWidth = 1.05;
    ctx.beginPath();
    ctx.moveTo(x0, p.y);
    ctx.lineTo(elbowX, elbowY);
    ctx.lineTo(cardLeft, elbowY);
    ctx.stroke();

    const dotCol = this.#ink ? orb.colour : this.#palette.monoBright;
    ctx.fillStyle = rgbCss(dotCol, 0.94);
    ctx.fillRect(x0 - 1.8, p.y - 1.8, 3.6, 3.6);
    ctx.fillRect(cardLeft - 2, elbowY - 2, 4, 4);

    const phase = (this.#time * 0.85) % 1;
    const px = elbowX + (cardLeft - elbowX) * phase;
    ctx.fillStyle = rgbCss(dotCol, 0.9 * Math.sin(Math.PI * phase));
    ctx.fillRect(px - 2.2, elbowY - 1.2, 4.4, 2.4);
    ctx.restore();
  }
}
