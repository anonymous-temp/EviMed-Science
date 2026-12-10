import { describe, expect, it } from "vitest";
import type { FrontierHotEvent } from "@/lib/frontierClient";
import { buildObservatoryModel, starMatchesWaveband } from "./observatoryModel";

function makeEvent(rank: number, overrides: Partial<FrontierHotEvent> = {}): FrontierHotEvent {
  return {
    rank,
    id: `ev-${rank}`,
    title: `热点事件 ${rank}`,
    latest: null,
    sourceCount72h: 4,
    reportCount: 6,
    primary: "paper",
    hasPrimary: true,
    firstAt: null,
    lastAt: null,
    status: "developing",
    heat: 90 - rank * 5,
    rankChange: null,
    badge: null,
    trend: null,
    period: null,
    ...overrides,
  };
}

describe("observatoryModel", () => {
  it("keeps star coordinates deterministic across rerankings when first-seen order is preserved", () => {
    const a = makeEvent(1, { id: "alpha", primary: "paper" });
    const b = makeEvent(2, { id: "beta", primary: "official" });
    const order = new Map([["alpha", 1], ["beta", 2]]);
    const before = buildObservatoryModel([a, b], order);
    const after = buildObservatoryModel([{ ...b, rank: 1 }, { ...a, rank: 2, heat: 99 }], order);

    const alphaBefore = before.stars.find(s => s.id === "alpha")!;
    const alphaAfter = after.stars.find(s => s.id === "alpha")!;
    expect(alphaAfter.sx).toBe(alphaBefore.sx);
    expect(alphaAfter.sy).toBe(alphaBefore.sy);
    expect(after.stars[0].id).toBe("beta");
  });

  it("filters wavebands accurately and omits null trend points without inventing data", () => {
    const model = buildObservatoryModel([
      makeEvent(1, { primary: "paper", trend: [{ at: "2026-11-30T00:00:00Z", heat: 12 }, { at: "2026-11-30T06:00:00Z", heat: null }, { at: "2026-11-30T12:00:00Z", heat: 44 }] }),
      makeEvent(2, { primary: "official", sourceCount72h: 0, reportCount: 1 }),
    ]);

    expect(model.stars[0].trend).toEqual([12, 44]);
    expect(starMatchesWaveband(model.stars[0], "paper")).toBe(true);
    expect(starMatchesWaveband(model.stars[0], "official")).toBe(false);
    expect(starMatchesWaveband(model.stars[1], "all")).toBe(true);
    expect(model.stars[1].satelliteCount).toBe(0);
  });
});
