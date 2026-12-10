import { rgbCss, type Rgb } from "@/components/charts/ring/ringPalette";
import {
  buildObservatoryModel,
  starMatchesWaveband,
  type ObservatoryModel,
  type ObservatoryStar,
  type ObservatoryWaveband,
} from "./observatoryModel";

const TAU = Math.PI * 2;
const MONO = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
const SANS = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const LOUPE_MAG = 1.82;
const LOUPE_RADIUS = 84;

const VOID: Rgb = [5, 10, 22];
const SKY_MID: Rgb = [11, 24, 48];
const WHITE: Rgb = [255, 255, 255];
const ICE: Rgb = [224, 242, 254];
const SLATE_STAR: Rgb = [203, 213, 225];
const GRID_TINT: Rgb = [148, 184, 235];
const NEBULA_CYAN: Rgb = [14, 165, 233];
const NEBULA_INDIGO: Rgb = [99, 102, 241];
const CYAN_OPTIC: Rgb = [56, 189, 248];
const CHROMA_VIOLET: Rgb = [167, 139, 250];
const WARM_STAR: Rgb = [253, 230, 138];

const GROUP_RGB: Readonly<Record<ObservatoryStar["group"], Rgb>> = {
  paper: [52, 211, 153],
  official: [56, 189, 248],
  guideline: [167, 139, 250],
  label: [251, 191, 36],
  other: [244, 114, 182],
};

interface BgStar {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly depth: number;
  readonly phase: number;
  readonly tint: Rgb;
  readonly deepOnly: boolean;
}

function makeStarfield(count: number, deepOnly: boolean, seedOffset: number): BgStar[] {
  return Array.from({ length: count }, (_, idx) => {
    const i = idx + seedOffset;
    const h1 = Math.sin(i * 127.1 + 311.7) * 43758.5453;
    const h2 = Math.sin(i * 269.5 + 183.3) * 43758.5453;
    const h3 = Math.sin(i * 419.2 + 97.1) * 43758.5453;
    return {
      x: (h1 - Math.floor(h1) - 0.5) * 2.2,
      y: (h2 - Math.floor(h2) - 0.5) * 2.2,
      r: deepOnly ? 0.38 + (h3 - Math.floor(h3)) * 0.72 : 0.48 + (h3 - Math.floor(h3)) * 1.25,
      depth: deepOnly ? 0.45 + (idx % 3) * 0.25 : 0.24 + (idx % 4) * 0.22,
      phase: (i * 0.73) % TAU,
      tint: idx % 9 === 0 ? ICE : idx % 13 === 0 ? WARM_STAR : SLATE_STAR,
      deepOnly,
    };
  });
}

const BG_STARS = makeStarfield(165, false, 1);
const DEEP_STARS = makeStarfield(210, true, 500);

interface MeteorPulse {
  readonly targetId: string;
  readonly startedAt: number;
}

/**
 * Interactive 60fps Deep-Sky Observatory & Real Optical Magnifying Telescope Loupe engine.
 * All colours are generated from numeric RGB tuples via `rgbCss` so zero colour literals exist in source.
 */
export class ObservatoryScene {
  private readonly ctx: CanvasRenderingContext2D | null;
  private model: ObservatoryModel = buildObservatoryModel([]);
  private waveband: ObservatoryWaveband = "all";
  private selectedId: string | null = null;
  private hoveredId: string | null = null;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private camX = 0;
  private camY = 0;
  private targetCamX = 0;
  private targetCamY = 0;
  private zoom = 1;
  private targetZoom = 1;
  private pointerX = -999;
  private pointerY = -999;
  private loupeX = -999;
  private loupeY = -999;
  private pointerIn = false;
  private dragging = false;
  private loupeEnabled = true;
  private sweepAge = 1.6;
  private lockAnim = 1;
  private elapsed = 0;
  private moving = false;
  private disposed = false;
  private frame: number | null = null;
  private previous: number | null = null;
  private meteors: MeteorPulse[] = [];

  constructor(private readonly canvas: HTMLCanvasElement) {
    let ctx: CanvasRenderingContext2D | null = null;
    try { ctx = canvas.getContext("2d"); } catch { /* Canvas unavailable in headless/jsdom environments. */ }
    this.ctx = ctx;
  }

  resize(width: number, height: number, dpr: number) {
    if (this.disposed || !(dpr > 0) || !Number.isFinite(dpr)) return;
    if (this.width === width && this.height === height && this.dpr === dpr) return;
    this.width = Math.max(0, width);
    this.height = Math.max(0, height);
    this.dpr = Math.min(2, dpr);
    this.canvas.width = Math.max(1, Math.round(this.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(this.height * this.dpr));
    this.draw();
    this.schedule();
  }

  setModel(model: ObservatoryModel) {
    if (this.disposed || model === this.model) return;
    this.model = model;
    this.draw();
  }

  setWaveband(waveband: ObservatoryWaveband) {
    if (this.disposed || waveband === this.waveband) return;
    this.waveband = waveband;
    this.draw();
  }

  setSelected(id: string | null, slew = false) {
    if (this.disposed) return;
    const changed = id !== this.selectedId;
    this.selectedId = id;
    if (changed) this.lockAnim = this.moving ? 0 : 1;
    if (slew && id) {
      const star = this.model.stars.find(s => s.id === id);
      if (star) {
        this.targetCamX = Math.max(-0.52, Math.min(0.52, -star.sx * 0.45));
        this.targetCamY = Math.max(-0.42, Math.min(0.42, -star.sy * 0.45));
        if (!this.moving) {
          this.camX = this.targetCamX;
          this.camY = this.targetCamY;
        }
      }
    }
    this.draw();
  }

  setHovered(id: string | null) {
    if (this.disposed || id === this.hoveredId) return;
    this.hoveredId = id;
    this.draw();
  }

  setZoom(zoom: number) {
    if (this.disposed) return;
    this.targetZoom = Math.max(1, Math.min(2.4, zoom));
    if (!this.moving) this.zoom = this.targetZoom;
    this.draw();
  }

  setLoupeEnabled(enabled: boolean) {
    if (this.disposed || enabled === this.loupeEnabled) return;
    this.loupeEnabled = enabled;
    this.draw();
  }

  setPointer(x: number, y: number, inside: boolean, dragging: boolean) {
    if (this.disposed) return;
    const entered = inside && !this.pointerIn;
    this.pointerX = x;
    this.pointerY = y;
    this.pointerIn = inside;
    this.dragging = dragging;
    if (entered || !this.moving) {
      this.loupeX = x;
      this.loupeY = y;
    }
    if (!this.moving) this.draw();
  }

  getCamera() {
    return { x: this.targetCamX, y: this.targetCamY, zoom: this.targetZoom };
  }

  panTo(camX: number, camY: number) {
    if (this.disposed) return;
    this.targetCamX = Math.max(-0.56, Math.min(0.56, camX));
    this.targetCamY = Math.max(-0.44, Math.min(0.44, camY));
    if (!this.moving) {
      this.camX = this.targetCamX;
      this.camY = this.targetCamY;
      this.draw();
    }
  }

  resetView() {
    this.targetCamX = 0;
    this.targetCamY = 0;
    this.targetZoom = 1;
    if (!this.moving) {
      this.camX = 0;
      this.camY = 0;
      this.zoom = 1;
      this.draw();
    }
  }

  triggerSweep() {
    if (this.disposed) return;
    this.sweepAge = 0;
    if (!this.moving) this.draw();
  }

  pulseStar(id: string) {
    if (this.disposed || !this.moving) return;
    this.meteors.push({ targetId: id, startedAt: this.elapsed });
  }

  setMoving(moving: boolean) {
    if (this.disposed || moving === this.moving) return;
    this.moving = moving;
    this.previous = null;
    if (moving) this.schedule();
    else {
      this.cancel();
      this.camX = this.targetCamX;
      this.camY = this.targetCamY;
      this.zoom = this.targetZoom;
      this.lockAnim = 1;
      this.sweepAge = 1.6;
      this.meteors = [];
      this.draw();
    }
  }

  /** Pick the closest visible hotspot star within hitRadius CSS pixels of (px, py). */
  pick(px: number, py: number, hitRadius = 30): ObservatoryStar | null {
    let best: ObservatoryStar | null = null;
    let bestDist = hitRadius;
    for (const star of this.model.stars) {
      if (!starMatchesWaveband(star, this.waveband)) continue;
      const p = this.worldToScreen(star.sx, star.sy, 1);
      const dist = Math.hypot(p.x - px, p.y - py);
      if (dist < bestDist) {
        bestDist = dist;
        best = star;
      }
    }
    return best;
  }

  screenScale(): number {
    return Math.min(this.width, this.height) * 0.82 * this.zoom;
  }

  worldToScreen(wx: number, wy: number, parallax = 1) {
    const scale = this.screenScale();
    return {
      x: this.width * 0.5 + (wx + this.camX * parallax) * scale,
      y: this.height * 0.5 + (wy + this.camY * parallax) * scale,
    };
  }

  formatPointerCelestial(px: number, py: number): string {
    const nx = this.width > 0 ? (px / this.width - 0.5) * 2 : 0;
    const ny = this.height > 0 ? (py / this.height - 0.5) * 2 : 0;
    const raTotal = (((14 + nx * 3.2 - this.camX * 4.5) % 24) + 24) % 24;
    const raH = Math.floor(raTotal);
    const raM = Math.floor((raTotal - raH) * 60);
    const dec = Math.round(16 - ny * 38 + this.camY * 34);
    return `RA ${String(raH).padStart(2, "0")}h${String(raM).padStart(2, "0")}m · DEC ${dec >= 0 ? "+" : ""}${dec}°`;
  }

  private cancel() {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  private schedule() {
    if (!this.disposed && this.ctx && this.moving && this.width > 0 && this.frame === null) {
      this.frame = requestAnimationFrame(this.step);
    }
  }

  private readonly step = (now: number) => {
    this.frame = null;
    if (!this.moving || this.disposed) return;
    const dt = this.previous === null ? 0 : Math.min(0.05, Math.max(0, (now - this.previous) / 1000));
    this.previous = now;
    this.elapsed += dt;

    const easeCam = 1 - Math.exp(-dt * 7.5);
    this.camX += (this.targetCamX - this.camX) * easeCam;
    this.camY += (this.targetCamY - this.camY) * easeCam;
    this.zoom += (this.targetZoom - this.zoom) * easeCam;

    const easeLoupe = 1 - Math.exp(-dt * 20);
    this.loupeX += (this.pointerX - this.loupeX) * easeLoupe;
    this.loupeY += (this.pointerY - this.loupeY) * easeLoupe;

    this.lockAnim = Math.min(1, this.lockAnim + dt * 3.2);
    if (this.sweepAge < 1.5) this.sweepAge += dt * 0.58;
    if (this.meteors.length) {
      this.meteors = this.meteors.filter(m => this.elapsed - m.startedAt < 1.35);
    }

    this.draw();
    this.schedule();
  };

  private draw() {
    const { ctx, width: w, height: h } = this;
    if (!ctx || w <= 0 || h <= 0) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Pass 1: Full Deep-Sky Celestial Dome
    this.drawSkyField(ctx, false);

    // Subtle dome aperture edge vignette
    const cx = w * 0.5, cy = h * 0.5;
    const vig = ctx.createRadialGradient(cx, cy, Math.min(w, h) * 0.34, cx, cy, Math.max(w, h) * 0.68);
    vig.addColorStop(0, rgbCss(VOID, 0));
    vig.addColorStop(1, rgbCss(VOID, 0.56));
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);

    // Pass 2: Real Optical Magnifying Telescope Loupe
    if (this.loupeEnabled && this.pointerIn && !this.dragging && w >= 260) {
      this.drawOpticalLoupe(ctx);
    }
  }

  /** Renders the celestial sky dome. When `inLoupe` is true, deep-field stars and fine orbital details resolve into focus. */
  private drawSkyField(ctx: CanvasRenderingContext2D, inLoupe: boolean) {
    const { width: w, height: h } = this;
    const cx = w * 0.5, cy = h * 0.5;

    // Deep-space nebula glow
    const neb1 = ctx.createRadialGradient(
      cx - w * 0.18 + this.camX * 38, cy - h * 0.1 + this.camY * 38, 8,
      cx - w * 0.1, cy, w * 0.56,
    );
    neb1.addColorStop(0, rgbCss(NEBULA_CYAN, inLoupe ? 0.18 : 0.13));
    neb1.addColorStop(0.55, rgbCss(NEBULA_INDIGO, inLoupe ? 0.08 : 0.05));
    neb1.addColorStop(1, rgbCss(VOID, 0));
    ctx.fillStyle = neb1;
    ctx.fillRect(0, 0, w, h);

    const neb2 = ctx.createRadialGradient(
      cx + w * 0.24 + this.camX * 26, cy + h * 0.15 + this.camY * 26, 8,
      cx + w * 0.2, cy + h * 0.1, w * 0.46,
    );
    neb2.addColorStop(0, rgbCss(CHROMA_VIOLET, inLoupe ? 0.14 : 0.1));
    neb2.addColorStop(1, rgbCss(VOID, 0));
    ctx.fillStyle = neb2;
    ctx.fillRect(0, 0, w, h);

    // Celestial RA/DEC coordinate dome arcs
    ctx.save();
    ctx.strokeStyle = rgbCss(GRID_TINT, inLoupe ? 0.14 : 0.09);
    ctx.lineWidth = inLoupe ? 0.55 : 0.8;
    const gridX = cx + this.camX * 72;
    const gridY = cy + this.camY * 72;
    const baseR = Math.min(w, h) * 0.44 * this.zoom;
    for (const mult of [0.34, 0.64, 0.96, 1.28]) {
      ctx.beginPath();
      ctx.arc(gridX, gridY, baseR * mult, 0, TAU);
      ctx.stroke();
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU;
      ctx.beginPath();
      ctx.moveTo(gridX + Math.cos(a) * baseR * 0.16, gridY + Math.sin(a) * baseR * 0.16);
      ctx.lineTo(gridX + Math.cos(a) * baseR * 1.4, gridY + Math.sin(a) * baseR * 1.4);
      ctx.stroke();
    }
    ctx.restore();

    // Parallax starfield (+ deep-field faint stars visible only through the optical magnifying lens)
    const starsList = inLoupe ? [...BG_STARS, ...DEEP_STARS] : BG_STARS;
    for (const s of starsList) {
      const p = this.worldToScreen(s.x, s.y, s.depth);
      if (p.x < -8 || p.x > w + 8 || p.y < -8 || p.y > h + 8) continue;
      const twinkle = 0.45 + 0.45 * Math.sin(this.elapsed * 1.35 + s.phase);
      ctx.fillStyle = rgbCss(s.tint, twinkle * (s.deepOnly ? 0.65 : 0.42 + s.depth * 0.5));
      ctx.beginPath();
      ctx.arc(p.x, p.y, inLoupe ? s.r * 0.78 : s.r, 0, TAU);
      ctx.fill();
    }

    // Constellation links
    const visSet = new Set(this.model.stars.filter(s => starMatchesWaveband(s, this.waveband)).map(s => s.id));
    ctx.save();
    for (const link of this.model.links) {
      if (!visSet.has(link.fromId) || !visSet.has(link.toId)) continue;
      const pa = this.worldToScreen(link.fromX, link.fromY, 1);
      const pb = this.worldToScreen(link.toX, link.toY, 1);
      const active = link.fromId === this.selectedId || link.toId === this.selectedId;
      ctx.strokeStyle = rgbCss(active ? ICE : GRID_TINT, active ? 0.44 : inLoupe ? 0.22 : 0.13);
      ctx.lineWidth = (active ? 1.15 : 0.7) / (inLoupe ? 1.35 : 1);
      ctx.setLineDash(active ? [4, 4] : []);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }
    ctx.restore();

    // Radial laser sky-sweep pulse
    if (this.sweepAge < 1.35) {
      const r = this.sweepAge * Math.max(w, h) * 0.68;
      const fade = Math.max(0, 1 - this.sweepAge / 1.25);
      ctx.save();
      ctx.strokeStyle = rgbCss(CYAN_OPTIC, fade * 0.78);
      ctx.lineWidth = inLoupe ? 1.4 : 2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TAU);
      ctx.stroke();
      const grad = ctx.createRadialGradient(cx, cy, Math.max(0, r - 48), cx, cy, r);
      grad.addColorStop(0, rgbCss(CYAN_OPTIC, 0));
      grad.addColorStop(1, rgbCss(CYAN_OPTIC, fade * 0.18));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    // Meteor arrival streaks on live pulse events
    for (const m of this.meteors) {
      const star = this.model.stars.find(s => s.id === m.targetId);
      if (!star) continue;
      const age = (this.elapsed - m.startedAt) / 1.35;
      const p = this.worldToScreen(star.sx, star.sy, 1);
      const tint = GROUP_RGB[star.group];
      if (age < 0.55) {
        const t = age / 0.55;
        const startX = p.x - 130, startY = p.y - 88;
        const hx = startX + (p.x - startX) * t;
        const hy = startY + (p.y - startY) * t;
        const tx = startX + (p.x - startX) * Math.max(0, t - 0.25);
        const ty = startY + (p.y - startY) * Math.max(0, t - 0.25);
        const grad = ctx.createLinearGradient(tx, ty, hx, hy);
        grad.addColorStop(0, rgbCss(tint, 0));
        grad.addColorStop(1, rgbCss(WHITE, 0.95));
        ctx.save();
        ctx.strokeStyle = grad;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(hx, hy);
        ctx.stroke();
        ctx.restore();
      } else {
        const impact = (age - 0.55) / 0.8;
        ctx.save();
        ctx.strokeStyle = rgbCss(tint, (1 - impact) * 0.78);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 8 + impact * 42, 0, TAU);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Hotspot celestial bodies
    for (const star of this.model.stars) {
      const visible = visSet.has(star.id);
      const selected = star.id === this.selectedId;
      const hovered = star.id === this.hoveredId;
      const p = this.worldToScreen(star.sx, star.sy, 1);
      const tint = GROUP_RGB[star.group];
      const starR = star.radius * (0.86 + this.zoom * 0.16);
      const alpha = visible ? 1 : 0.16;

      // Nova shockwave pulse for NEW / Rank #1 / surging events
      if (visible && star.isNova) {
        const pulse = (this.elapsed * 0.52 + star.rank * 0.37) % 1;
        ctx.save();
        ctx.strokeStyle = rgbCss(tint, (1 - pulse) * (inLoupe ? 0.65 : 0.5));
        ctx.lineWidth = inLoupe ? 0.9 : 1.15;
        ctx.beginPath();
        ctx.arc(p.x, p.y, starR * (1.6 + pulse * 4.4), 0, TAU);
        ctx.stroke();
        ctx.restore();
      }

      // Orbiting source satellites (always resolved inside the magnifying loupe, or when zoomed/focused)
      if (visible && star.satelliteCount > 0 && (inLoupe || this.zoom > 1.2 || selected || hovered)) {
        const orbitR = starR * 2.8 + 7;
        ctx.save();
        ctx.strokeStyle = rgbCss(tint, inLoupe ? 0.36 : 0.24);
        ctx.lineWidth = inLoupe ? 0.6 : 0.8;
        ctx.beginPath();
        ctx.arc(p.x, p.y, orbitR, 0, TAU);
        ctx.stroke();
        ctx.fillStyle = rgbCss(ICE, 0.92);
        for (let i = 0; i < star.satelliteCount; i++) {
          const a = this.elapsed * (0.45 + (i % 2) * 0.22) + (i / star.satelliteCount) * TAU;
          ctx.beginPath();
          ctx.arc(p.x + Math.cos(a) * orbitR, p.y + Math.sin(a) * orbitR, inLoupe ? 1.25 : 1.5, 0, TAU);
          ctx.fill();
        }
        ctx.restore();
      }

      this.drawStarBody(ctx, p.x, p.y, starR, tint, selected || hovered || inLoupe ? 4.4 : 2.8, alpha, inLoupe);

      // Callout labels (wide view draws clean labels; suppress wide label if the star sits under the active optical loupe)
      const underLoupe = !inLoupe && this.loupeEnabled && this.pointerIn && !this.dragging
        && Math.hypot(p.x - this.loupeX, p.y - this.loupeY) < LOUPE_RADIUS * 0.96;
      if (visible && !underLoupe && (inLoupe ? (selected || hovered) : (star.rank <= 6 || selected || hovered))) {
        ctx.save();
        if (inLoupe) {
          ctx.font = `600 6.8px ${MONO}`;
          ctx.fillStyle = rgbCss(WHITE, 0.95);
          const tag = star.event.heat !== null ? `#${String(star.rank).padStart(2, "0")} · H${star.event.heat}` : `#${String(star.rank).padStart(2, "0")}`;
          ctx.fillText(tag, p.x + starR + 7, p.y - 3);
          ctx.font = `500 5.8px ${MONO}`;
          ctx.fillStyle = rgbCss(tint, 0.95);
          ctx.fillText(`${star.raLabel} ${star.decLabel}`, p.x + starR + 7, p.y + 5.5);
        } else {
          const fontPx = selected ? 11.2 : 10.2;
          ctx.font = `${selected ? 600 : 500} ${fontPx}px ${SANS}`;
          const shortTitle = star.event.title.length > 11
            ? `${star.event.title.slice(0, 11)}…`
            : star.event.title;
          const lx = p.x + starR + 10;
          const ly = p.y - 3;
          ctx.fillStyle = rgbCss(selected ? WHITE : ICE, selected ? 0.98 : 0.84);
          ctx.fillText(`#${String(star.rank).padStart(2, "0")} ${shortTitle}`, lx, ly);

          ctx.font = `600 9.2px ${MONO}`;
          ctx.fillStyle = rgbCss(tint, 0.95);
          const metric = star.event.heat !== null
            ? `H${star.event.heat} · ${star.event.reportCount}篇`
            : `${star.event.reportCount}篇报道`;
          ctx.fillText(metric, lx, ly + 12);
        }
        ctx.restore();
      }

      // Rotating lock-on reticle on selected target
      if (selected && visible) {
        const ease = 1 - Math.pow(1 - this.lockAnim, 3);
        const lockR = starR * 2.4 + 13 + (1 - ease) * 26;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(this.elapsed * 0.26);
        ctx.strokeStyle = rgbCss(tint, 0.92);
        ctx.lineWidth = inLoupe ? 1.15 : 1.55;
        for (let q = 0; q < 4; q++) {
          const a = q * (Math.PI / 2);
          ctx.beginPath();
          ctx.arc(0, 0, lockR, a - 0.34, a + 0.34);
          ctx.stroke();
        }
        ctx.restore();

        ctx.save();
        ctx.strokeStyle = rgbCss(ICE, 0.62);
        ctx.lineWidth = inLoupe ? 0.65 : 0.9;
        const g1 = lockR + 3, g2 = lockR + 9;
        ctx.beginPath();
        ctx.moveTo(p.x - g2, p.y); ctx.lineTo(p.x - g1, p.y);
        ctx.moveTo(p.x + g1, p.y); ctx.lineTo(p.x + g2, p.y);
        ctx.moveTo(p.x, p.y - g2); ctx.lineTo(p.x, p.y - g1);
        ctx.moveTo(p.x, p.y + g1); ctx.lineTo(p.x, p.y + g2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  private drawStarBody(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    radius: number,
    tint: Rgb,
    spikes: number,
    alpha: number,
    inLoupe: boolean,
  ) {
    ctx.save();
    ctx.globalAlpha = alpha;
    const glow = ctx.createRadialGradient(x, y, 0, x, y, radius * 4.2);
    glow.addColorStop(0, rgbCss(WHITE, 1));
    glow.addColorStop(0.22, rgbCss(tint, 0.92));
    glow.addColorStop(0.55, rgbCss(tint, 0.24));
    glow.addColorStop(1, rgbCss(tint, 0));
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, radius * 4.2, 0, TAU);
    ctx.fill();

    if (spikes > 0) {
      ctx.strokeStyle = rgbCss(tint, 0.85);
      ctx.lineWidth = inLoupe ? 0.65 : 0.95;
      const len = radius * spikes;
      ctx.beginPath();
      ctx.moveTo(x - len, y); ctx.lineTo(x + len, y);
      ctx.moveTo(x, y - len); ctx.lineTo(x, y + len);
      ctx.stroke();
      ctx.globalAlpha = alpha * 0.42;
      ctx.beginPath();
      ctx.moveTo(x - len * 0.52, y - len * 0.52); ctx.lineTo(x + len * 0.52, y + len * 0.52);
      ctx.moveTo(x + len * 0.52, y - len * 0.52); ctx.lineTo(x - len * 0.52, y + len * 0.52);
      ctx.stroke();
    }

    ctx.globalAlpha = alpha;
    ctx.fillStyle = rgbCss(WHITE, 1);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(1.7, radius * 0.52), 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  /**
   * True 2-pass optical magnifying telescope loupe:
   * Clips a circular objective lens around the cursor, scales the celestial dome by 1.82x,
   * reveals faint deep-field micro-stars and source orbits, and overlays apochromatic glass optics + reticle.
   */
  private drawOpticalLoupe(ctx: CanvasRenderingContext2D) {
    const mx = this.loupeX;
    const my = this.loupeY;
    const R = LOUPE_RADIUS;

    // Soft outer drop shadow cast by the optical eyepiece barrel
    ctx.save();
    const shadow = ctx.createRadialGradient(mx, my + 4, R * 0.85, mx, my + 4, R + 18);
    shadow.addColorStop(0, rgbCss(VOID, 0.72));
    shadow.addColorStop(1, rgbCss(VOID, 0));
    ctx.fillStyle = shadow;
    ctx.beginPath();
    ctx.arc(mx, my + 4, R + 18, 0, TAU);
    ctx.fill();
    ctx.restore();

    // Clipped magnified optical interior
    ctx.save();
    ctx.beginPath();
    ctx.arc(mx, my, R, 0, TAU);
    ctx.clip();

    // Optical glass deep-navy interior base
    const glassBg = ctx.createRadialGradient(mx - R * 0.22, my - R * 0.25, R * 0.1, mx, my, R);
    glassBg.addColorStop(0, rgbCss(SKY_MID, 0.98));
    glassBg.addColorStop(0.75, rgbCss(VOID, 0.99));
    glassBg.addColorStop(1, rgbCss(VOID, 1));
    ctx.fillStyle = glassBg;
    ctx.fillRect(mx - R, my - R, R * 2, R * 2);

    // Magnified sky transform centered strictly at the optical axis (mx, my)
    ctx.save();
    ctx.translate(mx, my);
    ctx.scale(LOUPE_MAG, LOUPE_MAG);
    ctx.translate(-mx, -my);
    this.drawSkyField(ctx, true);
    ctx.restore();

    // Convex apochromatic lens dome reflection & edge barrel vignette
    const sheen = ctx.createRadialGradient(mx - R * 0.34, my - R * 0.36, 2, mx - R * 0.18, my - R * 0.22, R * 0.9);
    sheen.addColorStop(0, rgbCss(WHITE, 0.18));
    sheen.addColorStop(0.38, rgbCss(CYAN_OPTIC, 0.06));
    sheen.addColorStop(1, rgbCss(VOID, 0));
    ctx.fillStyle = sheen;
    ctx.fillRect(mx - R, my - R, R * 2, R * 2);

    const rimVignette = ctx.createRadialGradient(mx, my, R * 0.68, mx, my, R);
    rimVignette.addColorStop(0, rgbCss(VOID, 0));
    rimVignette.addColorStop(0.84, rgbCss(VOID, 0.22));
    rimVignette.addColorStop(1, rgbCss(VOID, 0.68));
    ctx.fillStyle = rimVignette;
    ctx.fillRect(mx - R, my - R, R * 2, R * 2);

    // Precision eyepiece crosshair reticle & mil-dots
    ctx.strokeStyle = rgbCss(ICE, 0.34);
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(mx - R + 6, my); ctx.lineTo(mx - 12, my);
    ctx.moveTo(mx + 12, my); ctx.lineTo(mx + R - 6, my);
    ctx.moveTo(mx, my - R + 6); ctx.lineTo(mx, my - 12);
    ctx.moveTo(mx, my + 12); ctx.lineTo(mx, my + R - 6);
    ctx.stroke();

    ctx.fillStyle = rgbCss(CYAN_OPTIC, 0.58);
    for (const d of [22, 36, 50]) {
      for (const [dx, dy] of [[d, 0], [-d, 0], [0, d], [0, -d]] as const) {
        ctx.beginPath();
        ctx.arc(mx + dx, my + dy, 1.05, 0, TAU);
        ctx.fill();
      }
    }

    // Inner optical bezel calibration ticks (24 ticks around lens perimeter)
    ctx.strokeStyle = rgbCss(ICE, 0.32);
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * TAU;
      const major = i % 6 === 0;
      const r0 = R - (major ? 8 : 4.5);
      ctx.moveTo(mx + Math.cos(a) * r0, my + Math.sin(a) * r0);
      ctx.lineTo(mx + Math.cos(a) * (R - 1.5), my + Math.sin(a) * (R - 1.5));
    }
    ctx.stroke();

    // Magnetic capture filament to hovered hotspot inside lens
    if (this.hoveredId) {
      const target = this.model.stars.find(s => s.id === this.hoveredId);
      if (target) {
        const p = this.worldToScreen(target.sx, target.sy, 1);
        const magX = mx + (p.x - mx) * LOUPE_MAG;
        const magY = my + (p.y - my) * LOUPE_MAG;
        ctx.save();
        ctx.strokeStyle = rgbCss(GROUP_RGB[target.group], 0.85);
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(magX, magY);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Optical magnification engraving at bottom of eyepiece
    ctx.font = `600 8.5px ${MONO}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = rgbCss(ICE, 0.72);
    ctx.fillText(`${(this.zoom * LOUPE_MAG).toFixed(1)}× APO`, mx, my + R - 13);

    ctx.restore();

    // Multi-coated apochromatic chromatic-fringe optical housing rings
    ctx.save();
    ctx.strokeStyle = rgbCss(CHROMA_VIOLET, 0.34);
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(mx, my, R - 1.2, 0, TAU);
    ctx.stroke();

    ctx.strokeStyle = rgbCss(CYAN_OPTIC, 0.76);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(mx, my, R + 0.6, 0, TAU);
    ctx.stroke();

    ctx.strokeStyle = rgbCss(ICE, 0.28);
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.arc(mx, my, R + 4.5, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }

  dispose() {
    this.cancel();
    this.disposed = true;
    this.moving = false;
    this.meteors = [];
  }
}
