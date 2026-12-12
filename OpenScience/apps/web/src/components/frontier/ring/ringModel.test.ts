import { describe, expect, it } from "vitest";
import { buildRingModel, hitTest, polar, RING_RADII, ringRadius, type RingSignal } from "./ringModel";

function signal(id: string, group: string, order: number, trend: RingSignal["trend"] = []): RingSignal {
  return { id, title: id, group, order, trend, reports: order, heat: null };
}

describe("frontier polar geometry", () => {
  it("keeps the layout stable across re-ranking and heat updates and orders tied arrivals by ID", () => {
    const first = signal("A", "paper", 2), later = signal("B", "paper", 2), other = signal("C", "official", 1);
    const before = buildRingModel([later, other, first]);
    expect(before).toEqual(buildRingModel([first, later, other]));
    expect(before.sectors.map(sector => sector.signal.id)).toEqual(["A", "B", "C"]);
    const after = buildRingModel([other, { ...first, heat: 390 }, later]);
    expect(after.sectors[0].start).toBe(before.sectors[0].start);
    expect(after.sectors[2].end).toBe(before.sectors[2].end);
  });

  it("spreads an all-other ranking around the full circumference", () => {
    const model = buildRingModel(Array.from({ length: 5 }, (_, i) => signal(String(i), "other", i)));
    expect(model.sectors).toHaveLength(5);
    const occupied = model.sectors.reduce((sum, sector) => sum + sector.end - sector.start, 0);
    expect(occupied).toBeGreaterThan(0.95 * Math.PI * 2);
    for (const sector of model.sectors) {
      const point = polar(80, sector.angle);
      expect(hitTest(model, point.x, point.y, 0, 0, 100)).toBe(sector.signal.id);
    }
  });

  it("leaves missing measurements unconnected and keeps all actual links attached to their own signal", () => {
    const model = buildRingModel([signal("A", "other", 2, [0, null, 23]), signal("B", "label", 7)]);
    const nodes = model.nodes.filter(node => node.signalId === "A");
    expect(nodes.map(node => node.id)).toEqual(["A:event", "A:sample:0", "A:sample:2"]);
    expect(nodes.every(node => node.radius < RING_RADII.core)).toBe(true);
    for (const link of model.links) {
      expect(model.nodes.some(node => node === link.from && node.signalId === link.signalId)).toBe(true);
    }
  });

  it.each([72, 200])("hits each occupied region with a 14 CSS pixel margin at radius %i", radius => {
    const model = buildRingModel([signal("A", "paper", 3, [5]), signal("B", "official", 2)]);
    const sector = model.sectors[0];
    const pick = (r: number, angle: number) => {
      const point = polar(r * radius, angle);
      return hitTest(model, 220 + point.x, 180 + point.y, 220, 180, radius);
    };
    expect(pick(0.80, sector.start + 0.01)).toBe("A");
    expect(pick(sector.tickRadius + 13 / radius, sector.angle)).toBe("A");
    expect(pick(sector.tickRadius + 15 / radius, sector.angle)).toBeNull();
    const node = model.nodes.find(point => point.id === "A:sample:0")!;
    expect(pick(node.radius, node.angle)).toBe("A");
    expect(pick(1.26, Math.PI / 2)).toBeNull();
    expect(hitTest(model, 220, 180, 220, 180, radius)).toBeNull();
  });

  it("fits the outer ruler and leaves a blank or collapsed canvas unselectable", () => {
    const model = buildRingModel([]);
    const radius = ringRadius(300, 160);
    expect(radius * RING_RADII.ruler).toBeCloseTo(74);
    expect(hitTest(model, 100, 80, 150, 80, radius)).toBeNull();
    expect(hitTest(buildRingModel([signal("A", "other", 1)]), 0, 0, 0, 0, ringRadius(0, 0))).toBeNull();
  });
});
