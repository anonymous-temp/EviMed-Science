import { rgbCss, type RingPalette } from "@/components/charts/ring/ringPalette";
import { SLOT_SCALE } from "@/components/charts/ring/ringTelemetry";
import { RING_RADII, type RingModel, type RingSector } from "./ringModel";

const TAU = 2 * Math.PI;
const MONO = '"JetBrains Mono", ui-monospace, monospace';

export function buffer(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(width));
  canvas.height = Math.max(1, Math.ceil(height));
  return canvas;
}

export function radial(ctx: CanvasRenderingContext2D | Path2D, angle: number, start: number, end: number) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  ctx.moveTo(c * start, s * start);
  ctx.lineTo(c * end, s * end);
}

function circle(ctx: CanvasRenderingContext2D, radius: number) {
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, TAU);
  ctx.stroke();
}

/** The plate contains only fixed drafting marks and the supplied nodes and links. */
export function buildPlate(radius: number, dpr: number, model: RingModel, palette: RingPalette) {
  const extent = Math.ceil(radius * RING_RADII.ruler + 3);
  const canvas = buffer(extent * 2 * dpr, extent * 2 * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) return { canvas, extent };
  ctx.scale(canvas.width / (2 * extent), canvas.height / (2 * extent));
  ctx.translate(extent, extent);
  ctx.scale(radius, radius);
  const stroke = (alpha: number, px: number) => {
    ctx.strokeStyle = rgbCss(palette.mono, alpha);
    ctx.lineWidth = px / radius;
  };

  // An engraved quadratic rosette establishes the optical mesh independently of event counts.
  // Its anchored filaments are unpickable; only the model's event relationships can light up.
  stroke(.30, .5);
  for (let winding = 0; winding < 2; winding++) {
    ctx.beginPath();
    for (let i = 0; i < 72; i++) {
      const a = TAU * i / 72;
      const b = a + (winding ? -1 : 1) * (1.95 + .12 * Math.cos(5 * a));
      ctx.moveTo(.647 * Math.cos(a), .647 * Math.sin(a));
      ctx.quadraticCurveTo(.29 * Math.cos(a - .64), .29 * Math.sin(a - .64), .647 * Math.cos(b), .647 * Math.sin(b));
    }
    ctx.stroke();
  }

  stroke(.23, .65);
  [.15, .32, .49, .627, RING_RADII.core, .673, .689, .928, .943, RING_RADII.band, 1.004, 1.25, RING_RADII.ruler].forEach(r => circle(ctx, r));
  stroke(.54, .67);
  [.656, .703, .922, .969].forEach(r => circle(ctx, r));

  ctx.beginPath();
  for (let i = 0; i < 240; i++) {
    const a = i * TAU / 240;
    radial(ctx, a, .941, i % 5 === 0 ? .966 : .954);
    radial(ctx, a, RING_RADII.ruler - (i % 15 === 0 ? .043 : i % 5 === 0 ? .022 : .009), RING_RADII.ruler);
    if (i % 15 === 0) radial(ctx, a, .065, .12);
  }
  ctx.stroke();

  // Four short fiducials leave the centre open for intersecting paths.
  stroke(.7, .9);
  ctx.beginPath();
  for (let i = 0; i < 4; i++) radial(ctx, i * TAU / 4, .017, .063);
  ctx.stroke();
  ctx.fillStyle = rgbCss(palette.mono, .73);
  ctx.beginPath();
  ctx.arc(0, 0, 1.1 / radius, 0, TAU);
  ctx.fill();

  for (const link of model.links) {
    stroke(.56, .85);
    ctx.beginPath();
    ctx.moveTo(link.from.x, link.from.y);
    ctx.quadraticCurveTo(link.control.x, link.control.y, link.to.x, link.to.y);
    ctx.stroke();
  }
  for (const node of model.nodes) {
    ctx.fillStyle = rgbCss(palette.ground);
    ctx.strokeStyle = rgbCss(palette.monoBright, .9);
    ctx.beginPath();
    ctx.arc(node.x, node.y, 1.65 / radius, 0, TAU);
    ctx.fill();
    ctx.stroke();
  }
  for (const sector of model.sectors) {
    stroke(.85, 1.1);
    ctx.beginPath();
    radial(ctx, sector.angle, RING_RADII.band, sector.tickRadius);
    ctx.stroke();
    ctx.save();
    ctx.rotate(sector.angle);
    ctx.fillStyle = rgbCss(palette.monoBright);
    ctx.fillRect(sector.tickRadius - .022, -1.3 / radius, .022, 2.6 / radius);
    ctx.restore();
  }
  return { canvas, extent };
}

/** Independent normalized paths let the three machined beam layers turn at different speeds. */
export function buildBeamLayers() {
  return [120, 84, 54].map((count, layer) => {
    const path = new Path2D();
    for (let i = 0; i < count; i++) {
      const angle = TAU * i / count;
      const staircase = ((i % 9) + Math.floor(i / 9) % 3) % 9;
      const start = RING_RADII.band + layer * .011;
      const end = 1.025 + .035 * staircase + layer * .013;
      radial(path, angle, start, end);
      if (i % 3 === 0) {
        const shoulder = angle + .009;
        path.lineTo(end * Math.cos(shoulder), end * Math.sin(shoulder));
        path.lineTo((end + .013) * Math.cos(shoulder), (end + .013) * Math.sin(shoulder));
      }
    }
    return path;
  });
}

export interface SectorTile {
  canvas: HTMLCanvasElement;
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
}

/** A tight bitmap, oriented along +X. Its plots follow the arc in local polar space.
 * Rebuild only for data, radius or theme changes. Gaps in the supplied trend remain gaps.
 */
export function buildSectorTile(sector: RingSector, radius: number, allReports: number, palette: RingPalette): SectorTile {
  const half = Math.min(Math.PI, Math.max(0, (sector.end - sector.start) / 2));
  const outer = radius * .92;
  const inner = radius * .706;
  const x = Math.floor(Math.cos(half) * (half < Math.PI / 2 ? inner : outer)) - 1;
  const y = -Math.ceil(outer * Math.sin(Math.min(half, Math.PI / 2))) - 1;
  const width = Math.ceil(outer - x) + 1;
  const height = -2 * y;
  const canvas = buffer(width * SLOT_SCALE, height * SLOT_SCALE);
  const tile = { canvas, x, y, width, height, angle: sector.angle };
  const ctx = canvas.getContext("2d");
  if (!ctx || half <= 0) return tile;
  ctx.scale(canvas.width / width, canvas.height / height);
  ctx.translate(-x, -y);
  ctx.beginPath();
  ctx.arc(0, 0, outer, -half, half);
  ctx.arc(0, 0, inner, half, -half, true);
  ctx.closePath();
  ctx.clip();
  ctx.fillStyle = rgbCss(palette.mono, .07);
  ctx.fill();

  const lead = -half * .94;
  const span = -2 * lead;
  const angleAt = (p: number) => lead + span * p;
  const signal = sector.signal;
  const mid = (inner + outer) / 2;
  const pitch = Math.max(2.1, radius * .015);
  const columns = Math.max(1, Math.floor(mid * span / pitch));
  const share = allReports ? signal.reports / allReports : 0;
  ctx.lineWidth = .55;
  ctx.strokeStyle = rgbCss(palette.mono, .87);
  ctx.beginPath();
  // A report-share scale etched into the outside of each sector.
  for (let i = 0; i < columns; i++) {
    radial(ctx, angleAt((i + .5) / columns), outer - (i / columns < share ? radius * .04 : radius * .012), outer);
  }
  ctx.stroke();

  ctx.fillStyle = rgbCss(palette.monoBright, .78);
  const matrixCols = Math.max(1, Math.floor(columns * .28));
  const rows = 3;
  for (let i = 0; i < Math.min(rows * matrixCols, signal.reports); i++) {
    const a = angleAt(.02 + .28 * (Math.floor(i / rows) + .5) / matrixCols);
    const r = inner + (outer - inner) * (.25 + .16 * (i % rows));
    ctx.fillRect(r * Math.cos(a), r * Math.sin(a), 1.2, 1.2);
  }

  const trend = signal.trend;
  const observed = trend.filter((n): n is number => n !== null && Number.isFinite(n));
  if (observed.length) {
    const min = Math.min(...observed, 0);
    const max = Math.max(...observed);
    const range = max - min || 1;
    ctx.beginPath();
    ctx.strokeStyle = rgbCss(palette.mono, .5);
    for (let i = 0; i < trend.length; i++) {
      const n = trend[i];
      if (n === null || !Number.isFinite(n)) continue;
      const a = angleAt(.36 + .59 * (i + .5) / trend.length);
      radial(ctx, a, inner + .03 * radius, inner + (.04 + .10 * (n - min) / range) * radius);
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.strokeStyle = rgbCss(palette.monoBright, .93);
    ctx.lineWidth = .85;
    let contiguous = false;
    for (let i = 0; i < trend.length; i++) {
      const n = trend[i];
      if (n === null || !Number.isFinite(n)) { contiguous = false; continue; }
      const a = angleAt(.36 + .59 * (i + .5) / trend.length);
      const r = inner + radius * (.06 + .10 * (n - min) / range);
      if (contiguous) ctx.lineTo(r * Math.cos(a), r * Math.sin(a));
      else ctx.moveTo(r * Math.cos(a), r * Math.sin(a));
      contiguous = true;
    }
    ctx.stroke();
  }
  // Values are deliberately omitted from extremely narrow slots and remain available in HTML.
  if (span * mid > 25) {
    ctx.save();
    const marker = angleAt(observed.length ? .22 : .64);
    ctx.rotate(marker);
    ctx.translate(mid, 0);
    ctx.rotate(Math.PI / 2);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `600 ${Math.max(4.5, Math.min(8, radius * .046))}px ${MONO}`;
    ctx.fillStyle = rgbCss(palette.monoBright);
    const label = signal.heat === null ? `N${signal.reports}` : `H${signal.heat}`;
    ctx.fillText(label, 0, 0, span * mid * .37);
    ctx.restore();
  }
  return tile;
}
