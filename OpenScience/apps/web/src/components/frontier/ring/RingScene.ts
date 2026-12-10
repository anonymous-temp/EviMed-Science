import { buildRingPalette, rgbCss, type RingPalette } from "@/components/charts/ring/ringPalette";
import { buildBeamLayers, buildPlate, buildSectorTile, buffer, radial, type SectorTile } from "./ringLayers";
import { buildRingModel, hitTest, RING_RADII, ringRadius, type RingLink, type RingModel, type RingSector } from "./ringModel";

const TAU = 2 * Math.PI;
const FIELD_SPEED = [.014, -.009, .005];
const FIELD_ALPHA = [.43, .31, .22];
const TONE: Readonly<Record<string, string>> = { paper: "document", official: "fact", guideline: "decision", label: "about", other: "correction" };
const PULSE_SECONDS = 1.35;
type Theme = "dark" | "light";

function trace(ctx: CanvasRenderingContext2D, link: RingLink) {
  ctx.moveTo(link.from.x, link.from.y);
  ctx.quadraticCurveTo(link.control.x, link.control.y, link.to.x, link.to.y);
}

/** An instrument in CSS coordinates. The host owns DOM events and text; the scene owns its clock
 * and all bitmap allocations. A stopped scene only repaints when its inputs change.
 */
export class RingScene {
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly beams: Path2D[];
  private model = buildRingModel([]);
  private palette: RingPalette | null = null;
  private theme: Theme = "light";
  private width = 0;
  private height = 0;
  private radius = 0;
  private dpr = 1;
  private plate: ReturnType<typeof buildPlate> | null = null;
  private tiles: SectorTile[] = [];
  private glow: CanvasRenderingContext2D | null = null;
  private readonly byId = new Map<string, RingSector>();
  private readonly links = new Map<string, RingLink[]>();
  private focus: string | null = null;
  private readonly reveals = new Map<string, number>();
  private readonly pulses = new Map<string, number>();
  private moving = false;
  private disposed = false;
  private frame: number | null = null;
  private previous: number | null = null;
  private elapsed = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    // Text controls and event links remain usable without the optional graphics surface.
    this.ctx = null;
    if (typeof Path2D !== "undefined") {
      try { this.ctx = canvas.getContext("2d"); } catch { /* Canvas disabled by the browser. */ }
    }
    this.beams = this.ctx ? buildBeamLayers() : [];
  }

  resize(width: number, height: number, dpr: number) {
    if (this.disposed || !(dpr > 0) || !Number.isFinite(dpr)) return;
    if (this.width === width && this.height === height && this.dpr === dpr) return;
    this.width = Math.max(0, width);
    this.height = Math.max(0, height);
    this.dpr = dpr;
    this.radius = ringRadius(this.width, this.height);
    this.canvas.width = Math.max(1, Math.round(this.width * dpr));
    this.canvas.height = Math.max(1, Math.round(this.height * dpr));
    this.rebuild();
    this.schedule();
  }

  setModel(model: RingModel) {
    if (this.disposed || model === this.model) return;
    this.model = model;
    this.byId.clear();
    this.links.clear();
    for (const sector of model.sectors) this.byId.set(sector.signal.id, sector);
    for (const link of model.links) {
      const series = this.links.get(link.signalId);
      if (series) series.push(link);
      else this.links.set(link.signalId, [link]);
    }
    if (this.focus && !this.byId.has(this.focus)) this.focus = null;
    for (const id of this.reveals.keys()) if (!this.byId.has(id)) this.reveals.delete(id);
    for (const id of this.pulses.keys()) if (!this.byId.has(id)) this.pulses.delete(id);
    this.rebuild();
  }

  setTheme(theme: Theme) {
    if (this.disposed || (theme === this.theme && this.palette)) return;
    this.theme = theme;
    this.palette = null;
    this.rebuild();
  }

  setFocus(id: string | null) {
    if (this.disposed || id === this.focus) return;
    this.focus = id && this.byId.has(id) ? id : null;
    if (this.focus && !this.reveals.has(this.focus)) this.reveals.set(this.focus, 0);
    if (!this.moving) {
      this.settleFocus();
      this.draw();
    }
  }

  pulse(id: string) {
    if (this.moving && this.byId.has(id)) this.pulses.set(id, this.elapsed);
  }

  pick(x: number, y: number) {
    return hitTest(this.model, x, y, this.width / 2, this.height / 2, this.radius);
  }

  setMoving(moving: boolean) {
    if (this.disposed || moving === this.moving) return;
    this.moving = moving;
    this.previous = null;
    if (moving) this.schedule();
    else {
      this.cancel();
      this.pulses.clear();
      this.settleFocus();
      this.draw();
    }
  }

  private settleFocus() {
    this.reveals.clear();
    if (this.focus) this.reveals.set(this.focus, 1);
  }

  private cancel() {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  private schedule() {
    if (!this.disposed && this.ctx && this.moving && this.radius > 0 && this.frame === null) this.frame = requestAnimationFrame(this.step);
  }

  private readonly step = (now: number) => {
    this.frame = null;
    if (!this.moving || this.disposed) return;
    const dt = this.previous === null ? 0 : Math.min(.08, Math.max(0, (now - this.previous) / 1000));
    this.previous = now;
    this.elapsed += dt;
    const approach = 1 - Math.exp(-dt / .11);
    for (const [id, amount] of this.reveals) {
      const goal = id === this.focus ? 1 : 0;
      const next = amount + (goal - amount) * approach;
      if (next < .003 && goal === 0) this.reveals.delete(id);
      else this.reveals.set(id, next);
    }
    for (const [id, since] of this.pulses) if (this.elapsed - since >= PULSE_SECONDS) this.pulses.delete(id);
    this.draw();
    this.schedule();
  };

  private rebuild() {
    if (!this.ctx || this.radius <= 0) return;
    this.palette ??= buildRingPalette(this.canvas, this.theme === "light");
    this.plate = buildPlate(this.radius, this.dpr, this.model, this.palette);
    const total = this.model.sectors.reduce((sum, sector) => sum + sector.signal.reports, 0);
    const palette = this.palette;
    this.tiles = this.model.sectors.map(sector => buildSectorTile(sector, this.radius, total, palette));
    if (this.theme === "dark") {
      const w = Math.ceil(this.canvas.width / 3);
      const h = Math.ceil(this.canvas.height / 3);
      if (!this.glow || this.glow.canvas.width !== w || this.glow.canvas.height !== h) {
        this.glow = buffer(w, h).getContext("2d");
      }
    } else this.glow = null;
    this.draw();
  }

  private draw() {
    const { ctx, palette, plate, radius: r } = this;
    if (!ctx || !plate || !palette || r <= 0) return;
    const cx = this.width / 2, cy = this.height / 2;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.translate(cx, cy);
    ctx.drawImage(plate.canvas, -plate.extent, -plate.extent, 2 * plate.extent, 2 * plate.extent);
    for (const tile of this.tiles) {
      ctx.save();
      ctx.rotate(tile.angle);
      ctx.drawImage(tile.canvas, tile.x, tile.y, tile.width, tile.height);
      ctx.restore();
    }

    ctx.scale(r, r);
    for (let i = 0; i < this.beams.length; i++) {
      ctx.save();
      ctx.rotate(this.elapsed * FIELD_SPEED[i]);
      ctx.lineWidth = .58 / r;
      ctx.strokeStyle = rgbCss(palette.mono, FIELD_ALPHA[i]);
      ctx.stroke(this.beams[i]);
      ctx.restore();
    }
    this.drawRunners(ctx, palette);
    const hasEnergy = this.reveals.size > 0 || this.pulses.size > 0;
    if (!hasEnergy) return;
    this.drawReveals(ctx, palette, false);

    const glow = this.glow;
    if (!glow) return;
    glow.resetTransform();
    glow.clearRect(0, 0, glow.canvas.width, glow.canvas.height);
    glow.translate(glow.canvas.width / 2, glow.canvas.height / 2);
    glow.scale(glow.canvas.width * r / this.width, glow.canvas.height * r / this.height);
    this.drawReveals(glow, palette, true);
    ctx.save();
    ctx.resetTransform();
    ctx.globalAlpha = .22;
    ctx.globalCompositeOperation = "screen";
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(glow.canvas, 0, 0, this.canvas.width, this.canvas.height);
    ctx.restore();
  }

  private drawRunners(ctx: CanvasRenderingContext2D, palette: RingPalette) {
    const links = this.model.links;
    ctx.fillStyle = rgbCss(palette.monoBright, .89);
    ctx.beginPath();
    const stride = Math.max(1, Math.ceil(links.length / 36));
    for (let i = 0; i < links.length; i += stride) {
      const link = links[i];
      const t = (i * .381966 + this.elapsed * (.13 + .017 * (i % 5))) % 1;
      const u = 1 - t;
      const x = u * u * link.from.x + 2 * t * u * link.control.x + t * t * link.to.x;
      const y = u * u * link.from.y + 2 * t * u * link.control.y + t * t * link.to.y;
      const width = 1.05 / this.radius;
      ctx.moveTo(x + width, y);
      ctx.arc(x, y, width, 0, TAU);
    }
    ctx.fill();
  }

  private drawReveals(ctx: CanvasRenderingContext2D, palette: RingPalette, bloom: boolean) {
    for (const sector of this.model.sectors) {
      const id = sector.signal.id;
      const since = this.pulses.get(id);
      const age = since === undefined ? null : (this.elapsed - since) / PULSE_SECONDS;
      let power = this.reveals.get(id) ?? 0;
      if (age !== null) {
        this.comets(ctx, sector, age, palette, bloom);
        const impact = Math.max(0, 1 - Math.abs(age - .64) / .36);
        power = Math.max(power, impact * impact);
      }
      if (power <= .001) continue;
      const tint = rgbCss(palette.tone(TONE[sector.signal.group] ?? "fact"));
      ctx.save();
      ctx.strokeStyle = tint;
      ctx.fillStyle = tint;
      ctx.globalAlpha = power * (bloom ? .75 : .86);
      ctx.lineWidth = (bloom ? 5.5 : 1.1) / this.radius;
      ctx.beginPath();
      radial(ctx, sector.angle, .14, sector.tickRadius);
      ctx.moveTo(Math.cos(sector.start) * RING_RADII.band, Math.sin(sector.start) * RING_RADII.band);
      ctx.arc(0, 0, RING_RADII.band, sector.start, sector.end);
      for (const link of this.links.get(id) ?? []) trace(ctx, link);
      ctx.stroke();
      if (!bloom) {
        ctx.globalAlpha = .13 * power;
        ctx.beginPath();
        ctx.arc(0, 0, RING_RADII.band, sector.start, sector.end);
        ctx.arc(0, 0, RING_RADII.core, sector.end, sector.start, true);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
  }

  private comets(ctx: CanvasRenderingContext2D, sector: RingSector, age: number, palette: RingPalette, bloom: boolean) {
    if (age >= .68) return;
    const t = Math.min(1, age / .64);
    const target = .94;
    ctx.save();
    ctx.rotate(sector.angle);
    ctx.strokeStyle = rgbCss(palette.tone(TONE[sector.signal.group] ?? "fact"));
    ctx.lineWidth = (bloom ? 4.8 : .98) / this.radius;
    ctx.globalAlpha = Math.min(1, t * 9, (1 - t) * 12);
    ctx.beginPath();
    for (let strand = -1; strand <= 1; strand++) {
      const phase = t * t;
      // Each strand starts in the core and shares one arrival point at the target sector.
      for (let j = 0; j <= 5; j++) {
        const s = Math.max(0, phase - (5 - j) * .025);
        const u = 1 - s;
        const x = -.27 * u * u + 2 * u * s * .31 + s * s * target;
        const y = strand * (.18 * u * u + .38 * u * s);
        if (j === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  dispose() {
    this.cancel();
    this.disposed = true;
    this.moving = false;
    this.glow = null;
    this.plate = null;
    this.tiles = [];
    this.byId.clear();
    this.links.clear();
    this.reveals.clear();
    this.pulses.clear();
  }
}
