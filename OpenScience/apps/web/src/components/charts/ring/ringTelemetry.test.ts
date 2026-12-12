import { describe, expect, it } from "vitest";
import { layoutRing, type RingCell, type RingSpec } from "./ringModel";
import { hash01, lerpRgb, rgbCss } from "./ringPalette";
import { buildTelemetrySlots } from "./ringTelemetry";

const makeCell = (id: string, segment: string, order: number, extra: Partial<RingCell> = {}): RingCell => ({
  id, segment, order, at: order, length: 0.6, bright: 0.8, tone: "fact", state: "current", ...extra,
});

describe("ring palette helpers", () => {
  it("formats RGB tuples cleanly with optional alpha and interpolates deterministically", () => {
    expect(rgbCss([10, 93, 193])).toBe("#0a5dc1");
    expect(rgbCss([10, 93, 193], 0.5)).toBe("#0a5dc180");
    expect(lerpRgb([0, 0, 0], [100, 200, 50], 0.5)).toEqual([50, 100, 25]);
    expect(hash01(42)).toBe(hash01(42));
    expect(hash01(42)).toBeGreaterThanOrEqual(0);
    expect(hash01(42)).toBeLessThan(1);
  });
});

describe("ring telemetry slot partitioning", () => {
  it("fills every segment arc with real-data-backed slots, leading each wide segment with a gauge", () => {
    const spec: RingSpec = {
      segments: [
        { id: "about", label: "关于你", tone: "about" },
        { id: "fact", label: "项目事实", tone: "fact" },
        { id: "decision", label: "决定", tone: "decision" },
      ],
      cells: [
        makeCell("a1", "about", 1, { length: 0.8, bright: 0.9, spark: true }),
        makeCell("a2", "about", 2, { length: 0.4, bright: 0.6 }),
        makeCell("f1", "fact", 1, { length: 0.7, bright: 0.85 }),
        makeCell("f2", "fact", 2, { length: 0.5, bright: 0.5 }),
        makeCell("f3", "fact", 3, { length: 0.9, bright: 1.0, spark: true }),
        makeCell("d1", "decision", 1, { length: 0.6, bright: 0.7 }),
      ],
      clusters: [],
      links: [],
      particlesPerCell: 6,
      centre: { label: "你", tone: "you" },
    };
    const layout = layoutRing(spec);
    const byId = new Map(spec.cells.map((c) => [c.id, c]));
    const slots = buildTelemetrySlots(layout.segments, spec.segments, byId, 160, spec.cells.length);

    expect(slots.length).toBeGreaterThan(9);
    for (const seg of layout.segments) {
      const segSlots = slots.filter((s) => s.segmentId === seg.id);
      expect(segSlots.length, `segment ${seg.id}`).toBeGreaterThan(0);
      expect(segSlots[0].kind).toBe("gauge");
      for (const s of segSlots) {
        expect(s.angle).toBeGreaterThanOrEqual(seg.a0);
        expect(s.angle).toBeLessThanOrEqual(seg.a1);
      }
    }
    const factSlot = slots.find((s) => s.segmentId === "fact");
    expect(factSlot?.cellCount).toBe(3);
    expect(factSlot?.sparkCount).toBe(1);
    expect(factSlot?.samples).toHaveLength(3);
  });
});
