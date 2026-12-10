import { describe, expect, it } from "vitest";
import type { ZoneTrialRecord } from "@/lib/evidenceZoneWorkspaceClient";
import { buildPipelineGraph, pipelineNodeTone, pipelinePhaseSortKey, pipelineStatusTone } from "./pipelineGraphModel";

const LABELS: Record<string, string> = {
  EARLY_PHASE1: "早期 I 期",
  PHASE1: "I 期",
  PHASE2: "II 期",
  PHASE3: "III 期",
  PHASE4: "IV 期",
};
const formatLabel = (value: string | null) => (value ? value.split(" / ").map((p) => LABELS[p] ?? p).join(" / ") : "未报告");

const makeTrial = (over: Partial<ZoneTrialRecord>): ZoneTrialRecord => ({
  id: "NCT00000001",
  title: "Sample clinical trial",
  url: "https://clinicaltrials.gov/study/NCT00000001",
  phase: "PHASE3",
  status: "RECRUITING",
  studyType: "INTERVENTIONAL",
  conditions: ["Obesity"],
  interventions: ["Semaglutide", "Placebo"],
  enrollment: { count: 500, type: "ACTUAL" },
  population: null,
  outcomes: null,
  arms: null,
  lastUpdated: "2026-11-01",
  resultsAvailable: false,
  leadSponsor: "Novo Nordisk",
  milestones: { firstPosted: null, start: null, completion: { date: "2027-06-01", type: "ESTIMATED" } },
  source: { id: "ctgov:NCT00000001", url: "https://clinicaltrials.gov/study/NCT00000001", retrievedAt: "2026-11-18T00:00:00Z", recordHash: null },
  ...over,
});

describe("pipelineGraphModel", () => {
  it("builds a deterministic constellation of zone, phases, trials, interventions and sponsors", () => {
    const records = [
      makeTrial({ id: "NCT00000001", phase: "PHASE3", status: "COMPLETED", resultsAvailable: true, enrollment: { count: 1200, type: "ACTUAL" } }),
      makeTrial({ id: "NCT00000002", phase: "PHASE1", status: "RECRUITING", interventions: ["Semaglutide", "Tirzepatide"], leadSponsor: "Eli Lilly" }),
      makeTrial({ id: "NCT00000003", phase: null, status: "TERMINATED", interventions: ["Placebo"], leadSponsor: null }),
    ];

    const first = buildPipelineGraph({ zoneTitle: "GLP-1 肥胖管线", records, formatLabel });
    const second = buildPipelineGraph({ zoneTitle: "GLP-1 肥胖管线", records, formatLabel });

    expect(first.counts).toEqual({ trials: 3, phases: 3, interventions: 2, sponsors: 2 });
    expect([...first.positions.entries()]).toEqual([...second.positions.entries()]);

    // Zone core + 3 phases + 3 trials + 2 interventions (Placebo filtered) + 2 sponsors
    expect(first.nodes).toHaveLength(11);
    expect(first.byId.get("you:zone")?.type).toBe("you");
    expect(first.byId.get("intervention:placebo")).toBeUndefined();

    // Results-available trial gets diamond subtype; terminated trial gets check alert state
    const completedTrial = first.byId.get("trial:NCT00000001")!;
    const terminatedTrial = first.byId.get("trial:NCT00000003")!;
    expect(completedTrial.subtype).toBe("decision");
    expect(terminatedTrial.state).toBe("check");
    expect(pipelineNodeTone(completedTrial)).toBe("fact");
    expect(pipelineNodeTone(terminatedTrial)).toBe("correction");
    expect(pipelineNodeTone(first.byId.get("trial:NCT00000002")!)).toBe("method");
    expect(pipelineNodeTone(first.byId.get("phase:PHASE3")!)).toBe("hub");
    expect(pipelineNodeTone(first.byId.get("intervention:semaglutide")!)).toBe("entity");
    expect(pipelineNodeTone(first.byId.get("sponsor:novo nordisk")!)).toBe("document");
  });

  it("orders phases from early clinical stages to late stages and missing phase last", () => {
    const ordered = ["未明确", "PHASE4", "PHASE1", "PHASE3", "EARLY_PHASE1", "PHASE2"].sort(
      (a, b) => pipelinePhaseSortKey(a) - pipelinePhaseSortKey(b),
    );
    expect(ordered).toEqual(["EARLY_PHASE1", "PHASE1", "PHASE2", "PHASE3", "PHASE4", "未明确"]);
    expect(pipelineStatusTone("RECRUITING")).toBe("live");
    expect(pipelineStatusTone("COMPLETED")).toBe("done");
    expect(pipelineStatusTone("NOT_YET_RECRUITING")).toBe("pending");
    expect(pipelineStatusTone("SUSPENDED")).toBe("stop");
    expect(pipelineStatusTone(null)).toBe("neutral");
  });
});
