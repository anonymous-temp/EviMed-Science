import { describe, expect, it } from "vitest";
import type { ZoneProductFact, ZoneProductProfile } from "@/lib/evidenceZoneWorkspaceClient";
import { buildProductCockpit, cockpitYearOf } from "./productCockpit";

function fact(over: Partial<ZoneProductFact> = {}): ZoneProductFact {
  return {
    id: "f-1",
    articleId: null,
    title: "示例记录",
    source: "国家药监局",
    date: "2026-06-15",
    dateKind: "published",
    url: "https://example.org/record",
    detail: null,
    region: "中国",
    quote: null,
    eventLabel: null,
    recommendationScope: null,
    reimbursementStatus: null,
    ...over,
  };
}

describe("productCockpit", () => {
  it("computes four-wing coverage, extracts years, and slices all wings by selected year", () => {
    const profile: ZoneProductProfile = {
      id: "p1",
      product: "司美格鲁肽",
      indication: "肥胖",
      approvals: [fact({ id: "a1", date: "2025-06-01", title: "NMPA 获批" })],
      guidelines: [fact({ id: "g1", date: "2025-11-10", title: "肥胖诊疗指南" })],
      research: [
        fact({ id: "r1", date: "2024-03-01", title: "STEP 1 试验" }),
        fact({ id: "r2", date: "2025-09-20", title: "STEP 延伸研究" }),
      ],
      reimbursement: [],
    };

    const full = buildProductCockpit(profile, { approvals: "available", guidelines: "available", reimbursement: "available" });
    expect(full.totalFacts).toBe(4);
    expect(full.filteredFacts).toBe(4);
    expect(full.coveredDimensions).toBe(3);
    expect(full.years).toEqual(["2025", "2024"]);

    const sliced = buildProductCockpit(profile, undefined, "2025");
    expect(sliced.filteredFacts).toBe(3);
    expect(sliced.wings.find((wing) => wing.dimension.key === "research")?.facts).toHaveLength(1);
    expect(sliced.wings.find((wing) => wing.dimension.key === "research")?.totalCount).toBe(2);
    expect(cockpitYearOf("2025-09-20")).toBe("2025");
  });

  it("preserves unavailable external source states without fabricating records", () => {
    const profile: ZoneProductProfile = {
      id: "p2",
      product: "替尔泊肽",
      indication: "肥胖",
      approvals: [],
      guidelines: [],
      research: [],
      reimbursement: [],
    };
    const model = buildProductCockpit(profile, {
      approvals: "available",
      guidelines: "unavailable",
      reimbursement: "unsupported",
    });

    expect(model.coveredDimensions).toBe(0);
    expect(model.wings.find((wing) => wing.dimension.key === "guidelines")?.status).toBe("unavailable");
    expect(model.wings.find((wing) => wing.dimension.key === "reimbursement")?.status).toBe("unsupported");
  });
});
