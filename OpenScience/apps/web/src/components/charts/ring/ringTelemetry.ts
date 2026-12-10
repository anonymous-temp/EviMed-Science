import type { RingCell, RingSegment } from "./ringModel";
import { clamp, hash01, lerpRgb, rgbCss, type Rgb, type RingPalette } from "./ringPalette";

/**
 * High-DPI offscreen micro-telemetry slot renderer for the wide architectural ring band (inspired by HALOFLUX's curved
 * data-matrix band, fed directly by real memory / research segments and cells).
 *
 * Every slot is pre-rendered once at `SLOT_SCALE` (2.4x) and composited tangentially around the ring, giving razor-sharp
 * miniature dot-matrices, radial gauges, bar meters, sparklines, glyph strips and index columns at 60fps in both themes.
 */

export const SLOT_SCALE = 2.4;
const MONO_FONT = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
const SANS_FONT = 'Inter, "PingFang SC", system-ui, sans-serif';

export type TelemetryBlockKind = "gauge" | "matrix" | "bars" | "prog" | "spark" | "kv" | "glyph" | "wave";

export interface TelemetrySlot {
  /** Segment this slot belongs to (determines real metrics & hover/focus highlight). */
  segmentId: string;
  segmentLabel: string;
  segmentCode?: string;
  segmentTone: string;
  /** Angle clockwise from +Y (ringModel convention). */
  angle: number;
  /** Angular width of the slot in radians. */
  span: number;
  /** Tangential height in CSS pixels at the band midline. */
  heightPx: number;
  /** Deterministic seed for micro-layout variety. */
  seed: number;
  /** Primary block kind chosen for this slot. */
  kind: TelemetryBlockKind;
  /** Summary statistics computed from the real cells in this segment. */
  cellCount: number;
  shareRatio: number;
  avgBright: number;
  avgWeight: number;
  sparkCount: number;
  /** Up to 12 real cell weights/freshness pairs sampled from this segment. */
  samples: ReadonlyArray<{ len: number; bright: number; spark: boolean }>;
  /** Cached offscreen bitmap; set to null to redraw on subtle telemetry flicker. */
  canvas: HTMLCanvasElement | null;
  /** Transient flash intensity [0, 1] when a comet strikes this sector. */
  flash: number;
}

const METRIC_KEYS = ["WGT", "FRS", "REC", "LNK", "ACT", "DEN", "IDX", "SYN"];

/** Build the ring of curved telemetry slots partitioned cleanly across all placed segments. */
export function buildTelemetrySlots(
  segments: ReadonlyArray<{ id: string; a0: number; a1: number; cells: readonly string[] }>,
  specSegments: readonly RingSegment[],
  cellsById: ReadonlyMap<string, RingCell>,
  bandMidPx: number,
  totalCells: number,
): TelemetrySlot[] {
  const segInfo = new Map(specSegments.map((s) => [s.id, s]));
  const slots: TelemetrySlot[] = [];
  const safeMid = Math.max(40, bandMidPx);
  const kinds: readonly TelemetryBlockKind[] = ["matrix", "bars", "prog", "kv", "spark", "glyph", "wave"];

  segments.forEach((placed, segIdx) => {
    const info = segInfo.get(placed.id);
    const segCells = placed.cells.map((id) => cellsById.get(id)).filter((c): c is RingCell => Boolean(c));
    const count = info?.count ?? segCells.length;
    const shareRatio = totalCells > 0 ? clamp(segCells.length / totalCells, 0.04, 1) : 1 / Math.max(1, segments.length);
    const avgBright = segCells.length ? segCells.reduce((s, c) => s + c.bright, 0) / segCells.length : 0.45;
    const avgWeight = segCells.length ? segCells.reduce((s, c) => s + c.length, 0) / segCells.length : 0.4;
    const sparkCount = segCells.filter((c) => c.spark).length;
    const samples = segCells.slice(0, 12).map((c) => ({ len: c.length, bright: c.bright, spark: Boolean(c.spark) }));

    const arcPx = Math.max(18, (placed.a1 - placed.a0) * safeMid);
    const gapPx = 4;
    let cursor = placed.a0 + (gapPx * 0.5) / safeMid;
    const end = placed.a1 - (gapPx * 0.5) / safeMid;
    let localIndex = 0;

    while (cursor < end - 14 / safeMid) {
      const seed = segIdx * 131 + localIndex * 19 + 7;
      const remainPx = (end - cursor) * safeMid;
      const targetPx = localIndex === 0 ? clamp(arcPx * 0.42, 24, 44) : 18 + hash01(seed + 1) * 28;
      const hPx = remainPx < targetPx + 18 ? remainPx : Math.min(remainPx, targetPx);
      const da = hPx / safeMid;
      const kind: TelemetryBlockKind = localIndex === 0 && hPx >= 24 ? "gauge" : kinds[Math.floor(hash01(seed + 2) * kinds.length)];
      slots.push({
        segmentId: placed.id,
        segmentLabel: info?.label ?? placed.id,
        segmentCode: info?.code,
        segmentTone: info?.tone ?? "hub",
        angle: cursor + da / 2,
        span: da,
        heightPx: hPx,
        seed,
        kind,
        cellCount: count,
        shareRatio,
        avgBright,
        avgWeight,
        sparkCount,
        samples,
        canvas: null,
        flash: 0,
      });
      cursor += da + gapPx / safeMid;
      localIndex += 1;
    }
  });

  return slots;
}

function drawHeader(
  ctx: CanvasRenderingContext2D,
  x0: number,
  x1: number,
  y: number,
  title: string,
  badge: string,
  tint: Rgb,
  alphaScale: number,
): number {
  ctx.font = `600 4.6px ${SANS_FONT}`;
  ctx.fillStyle = rgbCss(tint, 0.92 * alphaScale);
  ctx.textAlign = "left";
  ctx.fillText(title.slice(0, 6), x0, y);
  ctx.font = `600 4.2px ${MONO_FONT}`;
  ctx.fillStyle = rgbCss(tint, 0.58 * alphaScale);
  ctx.textAlign = "right";
  ctx.fillText(badge, x1, y + 0.3);
  ctx.textAlign = "left";
  ctx.fillStyle = rgbCss(tint, 0.28 * alphaScale);
  ctx.fillRect(x0, y + 5.8, Math.max(0, x1 - x0), 0.5);
  return y + 7.6;
}

function drawGlyphStrips(
  ctx: CanvasRenderingContext2D,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  seed: number,
  tint: Rgb,
  alphaScale: number,
) {
  const pitch = 2.6 + hash01(seed + 3) * 1.1;
  let colIdx = 0;
  for (let lx = x0; lx < x1 - 1.2; lx += pitch) {
    colIdx += 1;
    if (hash01(seed + colIdx * 7) < 0.14) continue;
    let y = y0 + hash01(seed + colIdx * 11) * Math.min(3, (y1 - y0) * 0.22);
    const maxY = y0 + (y1 - y0) * (0.65 + 0.35 * hash01(seed + colIdx * 13));
    const colAlpha = (0.42 + 0.52 * hash01(seed + colIdx * 17)) * alphaScale;
    let step = 0;
    while (y < Math.min(y1 - 0.6, maxY)) {
      step += 1;
      const cl = 1.0 + hash01(seed + colIdx * 31 + step * 5) * 3.2;
      if (hash01(seed + colIdx * 19 + step * 3) < 0.86) {
        ctx.fillStyle = rgbCss(tint, colAlpha * (0.65 + 0.35 * hash01(seed + step * 9)));
        ctx.fillRect(lx, y, 1.35, Math.min(cl, y1 - y));
      }
      y += cl + 0.65 + hash01(seed + colIdx * 23 + step) * 1.2;
    }
  }
}

/** Render one curved telemetry slot into a crisp `SLOT_SCALE` offscreen canvas. */
export function renderTelemetrySlot(
  slot: TelemetrySlot,
  bandPx: number,
  rimPx: number,
  palette: RingPalette,
  flickerTick: number,
): HTMLCanvasElement {
  const w = Math.max(24, bandPx);
  const h = Math.max(12, slot.heightPx);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(w * SLOT_SCALE));
  canvas.height = Math.max(1, Math.ceil((h + 2) * SLOT_SCALE));
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.scale(SLOT_SCALE, SLOT_SCALE);
  ctx.textBaseline = "top";

  const ink = palette.ink;
  const alphaScale = ink ? 0.86 : 0.94;
  const semantic = palette.tone(slot.segmentTone);
  // Restrained HALOFLUX palette: mostly crisp monochrome with rare cool/lavender/semantic whispers
  const tintPick = hash01(slot.seed + 41);
  const primaryTint: Rgb = tintPick < 0.64
    ? palette.mono
    : tintPick < 0.80
      ? lerpRgb(palette.mono, palette.accentLav, 0.55)
      : tintPick < 0.92
        ? lerpRgb(palette.mono, palette.accentCool, 0.52)
        : palette.restrained(semantic, 0.42);
  const accentHighlight = ink ? palette.spark : palette.accentRose;

  const dz0 = rimPx + 4.5;
  const dz1 = Math.max(dz0 + 14, w * 0.75);
  const oz0 = Math.min(w - rimPx - 6, w * 0.79);
  const oz1 = Math.max(oz0 + 2, w - rimPx - 3.5);
  const y0 = 1.2;
  const y1 = h + 0.8;
  const badge = slot.cellCount > 0 ? String(slot.cellCount).padStart(2, "0") : "--";
  const headText = slot.segmentCode ? `${slot.segmentCode} ${slot.segmentLabel}` : slot.segmentLabel;
  const s = slot.seed + flickerTick * 3;

  ctx.save();
  ctx.beginPath();
  ctx.rect(dz0, y0 - 0.5, dz1 - dz0, y1 - y0 + 1);
  ctx.clip();

  switch (slot.kind) {
    case "gauge": {
      const r = clamp((y1 - y0) * 0.38, 4.5, 8.5);
      const gx = dz0 + r + 1.2;
      const gy = (y0 + y1) * 0.5;
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = rgbCss(primaryTint, 0.18 * alphaScale);
      ctx.beginPath();
      ctx.arc(gx, gy, r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = rgbCss(palette.restrained(semantic, 0.65), 0.92 * alphaScale);
      ctx.beginPath();
      ctx.arc(gx, gy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clamp(slot.avgBright, 0.15, 0.96));
      ctx.stroke();

      ctx.font = `700 ${Math.max(3.6, r * 0.62)}px ${MONO_FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = rgbCss(palette.monoBright, 0.96 * alphaScale);
      ctx.fillText(badge, gx, gy + 0.3);
      ctx.textAlign = "left";
      ctx.textBaseline = "top";

      const kx0 = gx + r + 4;
      if (dz1 - kx0 > 18) {
        let yy = drawHeader(ctx, kx0, dz1, y0, headText, `${Math.round(slot.shareRatio * 100)}%`, primaryTint, alphaScale);
        const rows: ReadonlyArray<[string, number]> = [
          ["ACT", slot.avgBright],
          ["WGT", slot.avgWeight],
          ["REC", clamp(slot.sparkCount / Math.max(1, slot.cellCount) + 0.12, 0.08, 1)],
        ];
        ctx.font = `500 3.4px ${MONO_FONT}`;
        for (const [label, val] of rows) {
          if (yy > y1 - 3.6) break;
          ctx.fillStyle = rgbCss(primaryTint, 0.52 * alphaScale);
          ctx.fillText(label, kx0, yy);
          const bx = kx0 + 11;
          const bw = Math.max(4, dz1 - bx - 1);
          ctx.fillStyle = rgbCss(primaryTint, 0.16 * alphaScale);
          ctx.fillRect(bx, yy + 1.0, bw, 1.3);
          ctx.fillStyle = rgbCss(primaryTint, 0.78 * alphaScale);
          ctx.fillRect(bx, yy + 1.0, bw * clamp(val, 0.08, 1), 1.3);
          yy += 4.6;
        }
      }
      break;
    }

    case "matrix": {
      const startY = y1 - y0 > 22 ? drawHeader(ctx, dz0, dz1, y0, headText, badge, primaryTint, alphaScale) : y0 + 0.6;
      const pitch = 2.6;
      let idx = 0;
      for (let yy = startY; yy < y1 - pitch + 0.4; yy += pitch) {
        for (let xx = dz0; xx < dz1 - pitch + 0.4; xx += pitch) {
          const sample = slot.samples.length ? slot.samples[idx % slot.samples.length] : null;
          const v = sample ? sample.bright * (0.45 + 0.55 * hash01(s + idx * 13)) : hash01(s + idx * 13);
          const hot = sample?.spark && hash01(s + idx * 29) > 0.76;
          ctx.fillStyle = hot
            ? rgbCss(accentHighlight, 0.92 * alphaScale)
            : rgbCss(primaryTint, (0.08 + v * v * 0.78) * alphaScale);
          ctx.fillRect(xx, yy, pitch - 0.65, pitch - 0.65);
          idx += 1;
        }
      }
      break;
    }

    case "bars": {
      const startY = y1 - y0 > 20 ? drawHeader(ctx, dz0, dz1, y0, headText, badge, primaryTint, alphaScale) : y0 + 0.5;
      const count = clamp(Math.floor((y1 - startY) / 3.2), 3, 9);
      const bh = (y1 - startY - 0.8) / count;
      ctx.font = `500 3.0px ${MONO_FONT}`;
      for (let i = 0; i < count; i += 1) {
        const sample = slot.samples.length ? slot.samples[i % slot.samples.length] : null;
        const val = sample ? clamp(sample.len * 0.85 + 0.15, 0.12, 1) : 0.15 + 0.85 * hash01(s + i * 17);
        const yy = startY + i * bh;
        ctx.fillStyle = rgbCss(primaryTint, 0.38 * alphaScale);
        ctx.fillText(String(i + 1).padStart(2, "0"), dz0, yy);
        const barCol = sample?.spark ? accentHighlight : primaryTint;
        ctx.fillStyle = rgbCss(barCol, (val > 0.78 ? 0.92 : 0.62) * alphaScale);
        ctx.fillRect(dz0 + 7.5, yy + 0.35, Math.max(2, (dz1 - dz0 - 8) * val), Math.max(0.85, bh - 1.1));
      }
      break;
    }

    case "prog": {
      let yy = y1 - y0 > 20 ? drawHeader(ctx, dz0, dz1, y0, headText, badge, primaryTint, alphaScale) : y0 + 0.8;
      ctx.font = `500 3.2px ${MONO_FONT}`;
      let row = 0;
      while (yy < y1 - 4.4) {
        const sample = slot.samples.length ? slot.samples[row % slot.samples.length] : null;
        const p = sample ? clamp(sample.bright, 0.12, 0.98) : 0.2 + 0.75 * hash01(s + row * 23);
        const key = METRIC_KEYS[(slot.seed + row) % METRIC_KEYS.length];
        ctx.fillStyle = rgbCss(primaryTint, 0.55 * alphaScale);
        ctx.fillText(key, dz0, yy);
        ctx.fillStyle = rgbCss(primaryTint, 0.88 * alphaScale);
        ctx.textAlign = "right";
        ctx.fillText(`${Math.round(p * 100)}%`, dz1, yy);
        ctx.textAlign = "left";
        const bx = dz0 + 11.5;
        const bw = Math.max(8, dz1 - bx - 12);
        const segs = 10;
        for (let i = 0; i < segs; i += 1) {
          const lit = i / segs < p;
          ctx.fillStyle = rgbCss(primaryTint, (lit ? 0.84 : 0.14) * alphaScale);
          ctx.fillRect(bx + (i * bw) / segs, yy + 0.5, Math.max(0.8, bw / segs - 0.65), 2.0);
        }
        yy += 5.0;
        row += 1;
      }
      break;
    }

    case "spark": {
      const startY = y1 - y0 > 20 ? drawHeader(ctx, dz0, dz1, y0, headText, badge, primaryTint, alphaScale) : y0 + 0.8;
      const top = startY + 1;
      const bot = y1 - 1.8;
      const mid = (top + bot) * 0.5;
      ctx.fillStyle = rgbCss(primaryTint, 0.16 * alphaScale);
      ctx.fillRect(dz0, bot, dz1 - dz0, 0.45);
      ctx.fillRect(dz0, mid, dz1 - dz0, 0.3);
      ctx.strokeStyle = rgbCss(primaryTint, 0.9 * alphaScale);
      ctx.lineWidth = 0.65;
      ctx.beginPath();
      const steps = 28;
      let v = clamp(slot.avgBright, 0.2, 0.8);
      let lx = dz0;
      let ly = mid;
      for (let i = 0; i <= steps; i += 1) {
        const delta = (hash01(s + i * 19) - 0.5) * 0.36;
        v = clamp(v + delta, 0.08, 0.95);
        lx = dz0 + ((dz1 - dz0) * i) / steps;
        ly = bot - v * (bot - top);
        if (i === 0) ctx.moveTo(lx, ly);
        else ctx.lineTo(lx, ly);
      }
      ctx.stroke();
      ctx.fillStyle = rgbCss(accentHighlight, 0.95 * alphaScale);
      ctx.fillRect(lx - 1.0, ly - 1.0, 2.0, 2.0);
      break;
    }

    case "kv": {
      let yy = y1 - y0 > 20 ? drawHeader(ctx, dz0, dz1, y0, headText, badge, primaryTint, alphaScale) : y0 + 0.6;
      ctx.font = `500 3.3px ${MONO_FONT}`;
      let row = 0;
      while (yy < y1 - 4.0) {
        const key = METRIC_KEYS[(slot.seed + row * 3) % METRIC_KEYS.length];
        const sample = slot.samples.length ? slot.samples[row % slot.samples.length] : null;
        const val = sample ? sample.len : hash01(s + row * 31);
        const valText = val.toFixed(2);
        ctx.fillStyle = rgbCss(primaryTint, 0.52 * alphaScale);
        ctx.fillText(key, dz0, yy);
        ctx.fillStyle = rgbCss(primaryTint, 0.92 * alphaScale);
        ctx.textAlign = "right";
        ctx.fillText(valText, dz1, yy);
        ctx.textAlign = "left";
        const bx = dz0 + 12;
        const bw = Math.max(4, dz1 - bx - 12);
        ctx.fillStyle = rgbCss(primaryTint, 0.14 * alphaScale);
        ctx.fillRect(bx, yy + 1.0, bw, 1.15);
        ctx.fillStyle = rgbCss(primaryTint, 0.72 * alphaScale);
        ctx.fillRect(bx, yy + 1.0, bw * clamp(val, 0.08, 1), 1.15);
        yy += 4.8;
        row += 1;
      }
      break;
    }

    case "wave": {
      const startY = y1 - y0 > 20 ? drawHeader(ctx, dz0, dz1, y0, headText, badge, primaryTint, alphaScale) : y0 + 0.8;
      const mid = (startY + y1) * 0.5;
      const amp = Math.max(2, (y1 - startY) * 0.38);
      const f1 = 0.16 + hash01(s + 5) * 0.22;
      const f2 = 0.45 + hash01(s + 9) * 0.55;
      const ph = hash01(s + 13) * Math.PI * 2;
      for (const [al, scale] of [[0.88, 1], [0.36, -0.58]] as const) {
        ctx.strokeStyle = rgbCss(primaryTint, al * alphaScale);
        ctx.lineWidth = 0.55;
        ctx.beginPath();
        for (let xx = dz0; xx <= dz1; xx += 0.9) {
          const yy = mid + amp * scale * (Math.sin(xx * f1 + ph) * 0.7 + Math.sin(xx * f2) * 0.3);
          if (xx === dz0) ctx.moveTo(xx, yy);
          else ctx.lineTo(xx, yy);
        }
        ctx.stroke();
      }
      break;
    }

    case "glyph":
    default: {
      drawGlyphStrips(ctx, dz0, dz1, y0, y1, s, primaryTint, alphaScale);
      break;
    }
  }
  ctx.restore();

  // Outer index column along the ring's outer track: tiny 3-digit index codes + precision tick pips
  if (oz1 - oz0 > 3) {
    const pitch = 7.5 + hash01(slot.seed + 53) * 3.5;
    ctx.font = `600 3.0px ${MONO_FONT}`;
    let row = 0;
    for (let yy = 1.6; yy < h - 1.5; yy += pitch) {
      row += 1;
      if (hash01(s + row * 11) < 0.18) continue;
      let xx = oz0;
      if (oz1 - oz0 > 11 && hash01(s + row * 17) < 0.55) {
        const idxCode = String((slot.seed * 7 + row * 13) % 999).padStart(3, "0");
        ctx.fillStyle = rgbCss(palette.mono, 0.52 * alphaScale);
        ctx.fillText(idxCode, xx, yy - 0.6);
        xx += 7.5;
      }
      const pips = 1 + Math.floor(hash01(s + row * 23) * 3);
      for (let p = 0; p < pips && xx < oz1 - 1; p += 1) {
        ctx.fillStyle = rgbCss(palette.mono, (0.45 + 0.45 * hash01(s + row * 29 + p)) * alphaScale);
        ctx.fillRect(xx, yy, 1.5, 1.15);
        xx += 2.6;
      }
    }
  }

  // Subtle dotted bottom divider separating adjacent telemetry slots along the ring
  if (hash01(slot.seed + 71) < 0.55) {
    ctx.fillStyle = rgbCss(palette.mono, 0.38 * alphaScale);
    for (let xx = dz0; xx < oz1; xx += 3.2) {
      if (hash01(slot.seed + xx * 3) < 0.78) ctx.fillRect(xx, h + 0.4, 1.0, 0.9);
    }
  }

  return canvas;
}
