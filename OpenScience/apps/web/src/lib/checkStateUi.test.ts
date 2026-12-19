import { describe, expect, it } from "vitest";
import { runOdometer, runVerdictLabel } from "../../../../packages/harness-port/src/runtimeUiPanels.mjs";
import { RUN_ACTIVITY_PHASE_LABELS_ZH } from "@evimed/domain";
import { CHECK_STATES, CHECK_STATE_WORDS, reportCheckNotice, runVerdict, type ReportChecksRead, type ReportMatrixRead } from "./checkStateUi";
import { currentPhaseLabel, parseRunProgress, progressCountsLine } from "./runProgress";

const MARKS = ["clean", "unverified", "unchecked", "not_reached", null, undefined, "something-new"] as const;
const SUMMARIES = [
  null, undefined, {},
  { total: 0, verified: 0, unverified: 0 },
  { total: 12, verified: 12, unverified: 0 },
  { total: 12, verified: 9, unverified: 3 },
  { total: 12, verified: 12 },
  { total: 12, verified: 5 },
  { total: 12, verified: 99 },
  { total: -3, verified: 1 },
  { total: "12", verified: "12" },
  { total: Number.NaN, verified: 1 },
] as const;

describe("the four check states and the run verdict", () => {
  it("names exactly four states with a word each", () => {
    expect([...CHECK_STATES]).toEqual(["checked_clean", "empty", "unchecked", "unavailable"]);
    expect(CHECK_STATE_WORDS).toEqual({ checked_clean: "已检查未发现问题", empty: "暂无数据", unchecked: "未检查", unavailable: "服务暂不可用" });
  });

  it("never says a run was checked when nothing was: a clean mark over no claims is 未核对, over N of N it is 引文已核对 N/N", () => {
    for (const none of [null, undefined, {}, { total: 0, verified: 0, unverified: 0 }, { total: Number.NaN }]) {
      expect(runVerdict("clean", none)).toEqual({ state: "unchecked", label: "未核对" });
    }
    expect(runVerdict("clean", { total: 12, verified: 12, unverified: 0 })).toEqual({ state: "checked_clean", label: "引文已核对 12/12" });
    expect(runVerdict("clean", { total: 12, verified: 12 })).toEqual({ state: "checked_clean", label: "引文已核对 12/12" });
    // Partly checked is a fraction, never green.
    expect(runVerdict("clean", { total: 12, verified: 9, unverified: 3 })).toEqual({ state: "unchecked", label: "引文已核对 9/12" });
    // A summary that says more verified than there are claims is read as all of them, not as more.
    expect(runVerdict("clean", { total: 12, verified: 99 }).label).toBe("引文已核对 12/12");
  });

  it("gives each other mark its own words and none the word 已核验", () => {
    expect(runVerdict("unverified")).toEqual({ state: "issues", label: "引文核对未通过" });
    expect(runVerdict("unchecked")).toEqual({ state: "unavailable", label: "引文核对未完成" });
    expect(runVerdict("not_reached")).toEqual({ state: "unchecked", label: "未核对" });
    expect(runVerdict(null)).toEqual({ state: "unchecked", label: "" });
    for (const mark of MARKS) for (const summary of SUMMARIES) expect(runVerdict(mark, summary).label).not.toMatch(/已核验|核验/);
  });

  it("is the same sentence in the frame and in the app over the whole grid (the frame cannot import this module)", () => {
    let cases = 0;
    for (const mark of MARKS) {
      for (const summary of SUMMARIES) {
        cases += 1;
        expect(runVerdictLabel(mark, summary), `${String(mark)} ${JSON.stringify(summary)}`).toEqual(runVerdict(mark, summary));
      }
    }
    expect(cases).toBe(MARKS.length * SUMMARIES.length);
    expect(cases).toBeGreaterThan(50);
  });
});

describe("the run odometer, in the frame and in the app", () => {
  const PROGRESS = [
    { phaseCounts: { search: 3, screen: 0, fulltext: 2, claims: 5, write: 1, deliver: 0 }, currentPhase: "write", sources: { searched: 40, included: 9, fullText: 2 }, claims: { total: 12, verified: 10 } },
    { phaseCounts: { search: 6 }, currentPhase: "search", sources: { included: 0 }, claims: {} },
    { phaseCounts: { search: 6, fulltext: 2 }, currentPhase: "fulltext", sources: { included: 4, fullText: 0 }, claims: {} },
    { phaseCounts: { search: 6, claims: 3 }, currentPhase: "claims", sources: { included: 4 }, claims: { total: 0, verified: 0 } },
    { phaseCounts: {}, currentPhase: null, sources: {}, claims: {} },
    { phaseCounts: { write: 2 }, currentPhase: "write", sources: {}, claims: { total: 4, verified: 9 } },
  ];

  it("draws the same counts and phase in both places, zeros included", () => {
    let cases = 0;
    for (const raw of PROGRESS) {
      cases += 1;
      const parsed = parseRunProgress({ deliverables: [], ...raw });
      const frame = runOdometer({ deliverables: [], ...raw }, RUN_ACTIVITY_PHASE_LABELS_ZH);
      expect(frame.counts, JSON.stringify(raw)).toBe(progressCountsLine(parsed));
      expect(frame.phase).toBe(currentPhaseLabel(parsed));
    }
    expect(cases).toBe(PROGRESS.length);
    expect(runOdometer({ phaseCounts: { search: 6 }, sources: { included: 0 } }, RUN_ACTIVITY_PHASE_LABELS_ZH).counts).toBe("检索 6 次 · 纳入 0 篇");
  });

  it("says nothing for a run with nothing observed, and never a percentage", () => {
    expect(runOdometer(null, RUN_ACTIVITY_PHASE_LABELS_ZH)).toEqual({ phase: null, counts: "" });
    expect(runOdometer({ phaseCounts: {}, sources: {}, claims: {}, currentPhase: "nonsense" }, RUN_ACTIVITY_PHASE_LABELS_ZH)).toEqual({ phase: null, counts: "" });
    for (const raw of PROGRESS) expect(runOdometer(raw, RUN_ACTIVITY_PHASE_LABELS_ZH).counts).not.toMatch(/%|剩余|预计/);
  });
});

describe("the notice above a report whose checks are not there", () => {
  it("is silent only while reading and when the checks were read; every other way of there being nothing has its own words and state", () => {
    const matrices: ReportMatrixRead[] = ["loading", "read", "absent", "empty", "failed"];
    const checks: ReportChecksRead[] = ["loading", "ready", "unavailable", "failed"];
    const seen = new Map<string, string>();
    let cases = 0;
    for (const matrix of matrices) {
      for (const check of checks) {
        cases += 1;
        const notice = reportCheckNotice(matrix, check);
        const silent = matrix === "loading" || (matrix === "read" && (check === "loading" || check === "ready"));
        expect(notice === null, `${matrix}/${check}`).toBe(silent);
        if (notice) {
          expect(CHECK_STATES).toContain(notice.state);
          expect(notice.text).not.toMatch(/已核验|通过|✓ 已/);
          // Only a read that failed may be asked again.
          expect(notice.retry).toBe(notice.state === "unavailable");
          seen.set(notice.text, notice.state);
        }
      }
    }
    expect(cases).toBe(20);
    // Four distinct reasons and three distinct states are told apart.
    expect(seen.size).toBe(5);
    expect(new Set(seen.values())).toEqual(new Set(["unavailable", "unchecked", "empty"]));
  });
});
