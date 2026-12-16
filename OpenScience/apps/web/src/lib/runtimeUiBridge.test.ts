// The shell's half of the frame's run view: which run a conversation is
// bound to, how its stream folds into the state the frame draws, how often
// that state is sent, and what the evidence tab is told.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebAgentRun } from "./apiClient";
import type { RunStreamEvent } from "./runEvents";
import {
  boundRunFor, createThrottledSender, foldRunEvent, forgetKnowledgeSources, reportPathOf, runStateFromRecord,
  searchKnowledgeSources, useFrameRunBinding, type FrameRunState,
} from "./runtimeUiBridge";
import { frameEvidenceFrom } from "./frameEvidence";

const mocks = vi.hoisted(() => ({
  listRuns: vi.fn(),
  subscribe: vi.fn(),
  readArtifact: vi.fn(),
  readClaimVerification: vi.fn(),
  listSources: vi.fn(),
}));
vi.mock("./sourceClient", async (importOriginal) => ({ ...(await importOriginal<typeof import("./sourceClient")>()), listSources: mocks.listSources }));
vi.mock("./apiClient", async (importOriginal) => ({ ...(await importOriginal<typeof import("./apiClient")>()), listWebAgentRuns: mocks.listRuns }));
vi.mock("./runEvents", async (importOriginal) => ({ ...(await importOriginal<typeof import("./runEvents")>()), subscribeRunEvents: mocks.subscribe }));
vi.mock("./artifactFile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./artifactFile")>()), readArtifact: mocks.readArtifact, readClaimVerification: mocks.readClaimVerification,
}));

function run(overrides: Partial<WebAgentRun> = {}): WebAgentRun {
  return {
    id: "run-1", dispatchId: null, dispatchStatus: "accepted", sessionId: "session-a", mode: "specialist", agentId: null, agentVersion: null,
    runtimeAgent: null, model: "deepseek-flash", status: "running", createdAt: "2026-09-18T01:00:00.000Z", startedAt: "2026-09-18T01:00:00.000Z",
    finishedAt: null, durationMs: null, errorCode: null, artifacts: [], unverifiedArtifacts: [], question: "老年房颤抗凝的证据",
    planItems: [{ id: "evidence", title: "证据综述", status: "delegated", attempts: 0 }],
    ...overrides,
  };
}
const event = (type: string, fields: Record<string, unknown>, seq = 1): RunStreamEvent => ({ seq, time: `2026-09-18T01:0${seq}:00.000Z`, type, ...fields });

describe("which run a conversation shows", () => {
  it("is the latest run on the conversation's own session", () => {
    const runs = [run({ id: "old", startedAt: "2026-09-17T01:00:00.000Z" }), run({ id: "new" }), run({ id: "other", sessionId: "session-b", startedAt: "2026-09-19T01:00:00.000Z" })];
    expect(boundRunFor(runs, "session-a")?.id).toBe("new");
    expect(boundRunFor(runs, "session-c")).toBeNull();
    expect(boundRunFor(runs, null)).toBeNull();
  });

  it("starts from the ledger record: the plan items stand in until the stream speaks", () => {
    const state = runStateFromRecord(run());
    expect(state).toMatchObject({ runId: "run-1", sessionId: "session-a", state: "running", title: "老年房颤抗凝的证据" });
    expect(state.progress).toMatchObject({ deliverables: [{ id: "evidence", title: "证据综述", status: "delegated", attempts: 0 }] });
  });

  it("carries the files the run handed over with the kernel's present tool, so the run card does not draw them twice", () => {
    expect(runStateFromRecord(run({ artifacts: ["a.docx", "b.md"], presentedFiles: ["a.docx"] })).presentedFiles).toEqual(["a.docx"]);
    expect(runStateFromRecord(run({ artifacts: ["a.docx"] })).presentedFiles).toBeUndefined();
  });

  it("does not take a stopped run's chosen main document for a card the kernel drew, so the run card still lists it", () => {
    const stopped = run({ status: "canceled", unverifiedArtifacts: ["r/report.docx", "r/report.md", "r/parts/p1.md"], presentedFiles: ["r/report.docx", "r/report.md"] });
    expect(runStateFromRecord(stopped).presentedFiles).toBeUndefined();
    expect(runStateFromRecord(stopped).unverifiedArtifacts).toEqual(["r/report.docx", "r/report.md", "r/parts/p1.md"]);
    expect(runStateFromRecord({ ...stopped, status: "failed" }).presentedFiles).toBeUndefined();
  });
});

describe("folding the run's stream", () => {
  it("reads the state, the progress aggregate and each deliverable, and keeps what a later frame leaves out", () => {
    let state: FrameRunState = runStateFromRecord(run());
    state = foldRunEvent(state, event("run/state", { state: "running", phase: "repairing", verification: null }));
    expect(state.phase).toBe("repairing");
    state = foldRunEvent(state, event("deliverable/update", { id: "evidence", title: "老年房颤抗凝证据综述", capability: "clinical-evidence-synthesis", status: "rejected", childSessionId: "child-1", issues: [] }, 2));
    expect(state.progress?.deliverables).toEqual([{ id: "evidence", title: "老年房颤抗凝证据综述", capability: "clinical-evidence-synthesis", status: "rejected", attempts: 0, childSessionId: "child-1" }]);
    // A progress frame without deliverables does not erase the item frames' ones.
    state = foldRunEvent(state, event("run/progress", { phaseCounts: { search: 3 }, currentPhase: "search", sources: { searched: 10, included: 2, fullText: 0 }, children: [] }, 3));
    expect(state.progress).toMatchObject({ currentPhase: "search", deliverables: [{ id: "evidence", status: "rejected" }] });
    expect(state.progress).not.toHaveProperty("seq");
    // An accepted item's receipt names files the gate took: artifacts already.
    state = foldRunEvent(state, event("deliverable/update", { id: "evidence", status: "accepted", receipt: {
      attempt: 3, files: [{ path: "deliverables/evidence/clinical-evidence-report.md" }, { path: "deliverables/evidence/clinical-evidence-matrix.json" }],
    } }, 4));
    expect(state.artifacts).toEqual(["deliverables/evidence/clinical-evidence-report.md", "deliverables/evidence/clinical-evidence-matrix.json"]);
    expect(state.progress?.deliverables).toEqual([expect.objectContaining({ status: "accepted", attempts: 3, title: "老年房颤抗凝证据综述" })]);
    expect(reportPathOf(state)).toBe("deliverables/evidence/clinical-evidence-report.md");
    // Events it does not read leave the state alone.
    expect(foldRunEvent(state, event("tool/call", { tool: "grep" }, 5))).toBe(state);
  });

  it("shows nothing for a kernel record nobody classified, even from a server that still publishes one", () => {
    // The stream carries these no more (`dshEventPump.mjs` counts them for
    // operators), but a page open across a release can still meet one, and a
    // card drawn for it was a blank card (2026-10-04, 30 in one conversation).
    const state: FrameRunState = runStateFromRecord(run());
    for (const raw of ["compaction/prune", "request/header", "request/context", "session/title-llm-request"]) {
      expect(foldRunEvent(state, event("run/event", { event: { type: "unknown", seq: 9, rawType: raw }, sessionId: "s-1" }, 6))).toBe(state);
    }
    // A title the kernel wrote is the conversation's name, not the run's state.
    expect(foldRunEvent(state, event("run/event", { event: { type: "session/title", seq: 10, title: "二甲双胍的肾功能界限", source: "provider" }, sessionId: "s-1" }, 7))).toBe(state);
  });
});

describe("sending the state", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("goes at once, then at most twice a second, and the latest always arrives", () => {
    const sent: number[] = [];
    const sender = createThrottledSender<number>((value) => sent.push(value), 500);
    sender.push(1);
    expect(sent).toEqual([1]);
    sender.push(2); sender.push(3); sender.push(4);
    expect(sent).toEqual([1]);
    vi.advanceTimersByTime(499);
    expect(sent).toEqual([1]);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([1, 4]);
    vi.advanceTimersByTime(2000);
    sender.push(5);
    expect(sent).toEqual([1, 4, 5]);
    sender.push(6);
    sender.cancel();
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([1, 4, 5]);
  });
});

describe("the evidence the frame is told", () => {
  it("is each claim with what the check found, and each cited source with how many claims stand on it", () => {
    const matrix = JSON.stringify({ claims: [
      { claimId: "CLM-001", claim: "利伐沙班降低卒中风险。", claimType: "direct", sourceTitle: "ROCKET AF", identifier: "PMID:21830957", sourceUrl: "https://pubmed.ncbi.nlm.nih.gov/21830957/", supportQuote: "q", sourceType: "rct" },
      { claimId: "CLM-002", claim: "x".repeat(400), claimType: "synthesized", supportingSources: [{ sourceTitle: "ROCKET AF", identifier: "PMID:21830957" }, { sourceTitle: "ARISTOTLE", identifier: "PMID:21870978" }] },
    ] });
    const evidence = frameEvidenceFrom("run-1", "deliverables/e/clinical-evidence-report.md", "deliverables/e/clinical-evidence-matrix.json", matrix, {
      claims: [{ claimId: "CLM-001", claimType: "direct", status: "verified", sources: [] }], counts: { verified: 1 },
    });
    expect(evidence.claims.map((claim) => [claim.claimId, claim.status, claim.sourceType ?? null])).toEqual([["CLM-001", "verified", "rct"], ["CLM-002", "unchecked", null]]);
    expect(evidence.claims[1].claim.length).toBe(300);
    expect(evidence.sources).toEqual([
      { title: "ROCKET AF", identifier: "PMID:21830957", url: "https://pubmed.ncbi.nlm.nih.gov/21830957/", sourceType: "rct", quote: "q", claimId: "CLM-001", claims: 2 },
      // `other` is the source-type table saying it cannot tell from this
      // record; it wears no badge but it is still counted in the composition.
      { title: "ARISTOTLE", identifier: "PMID:21870978", sourceType: "other", claimId: "CLM-002", claims: 1 },
    ]);
  });

  // What a source card draws (融合方案 §8.3): the quotation and the verdict
  // `claim_verification` reached on it, the retraction notice Crossref
  // returned, and the identifier a reader copies. Each rides with the source
  // it belongs to, by the index the verification reports its verdicts in.
  it("carries each source's quotation, its ✓/⚠ verdict and its retraction notice, and grades the body in code", () => {
    const matrix = JSON.stringify({ claims: [
      { claimId: "CLM-001", claim: "a", claimType: "direct", sourceTitle: "UKPDS 34", identifier: "PMID 9742977", supportQuote: "36% for all-cause mortality",
        artifactPath: ".evimed-sources/a/page.txt", sourceType: "rct", journal: "The Lancet", year: "1998", funding: "industry" },
      { claimId: "CLM-002", claim: "b", claimType: "direct", sourceTitle: "A meta-analysis", artifactPath: ".evimed-sources/b/page.txt", sourceType: "meta-analysis" },
    ] });
    const evidence = frameEvidenceFrom("run-1", "deliverables/e/clinical-evidence-report.md", "deliverables/e/clinical-evidence-matrix.json", matrix, {
      claims: [
        { claimId: "CLM-001", claimType: "direct", status: "quote_not_found", sources: [{ artifactPath: ".evimed-sources/a/page.txt", status: "quote_not_found", sourceType: "rct" }] },
        { claimId: "CLM-002", claimType: "direct", status: "verified", sources: [{ artifactPath: ".evimed-sources/b/page.txt", status: "verified", sourceType: "meta-analysis",
          doi: "10.1000/meta", updates: [{ kind: "retraction", noticeDoi: "10.1000/notice", date: "2024-03-01", source: "retraction-watch" }] }] },
      ],
      counts: { verified: 1, quote_not_found: 1 },
    });
    expect(evidence.sources[0]).toMatchObject({
      title: "UKPDS 34", identifier: "PMID 9742977", sourceType: "rct", journal: "The Lancet", year: "1998", funding: "industry",
      quote: "36% for all-cause mortality", status: "quote_not_found", claimId: "CLM-001",
    });
    expect(evidence.sources[0].updates).toBeUndefined();
    expect(evidence.sources[1]).toMatchObject({ title: "A meta-analysis", identifier: "DOI 10.1000/meta", status: "verified" });
    expect(evidence.sources[1].updates).toEqual([{ kind: "retraction", noticeDoi: "10.1000/notice", date: "2024-03-01", source: "retraction-watch" }]);
    // Two designs, no participant count and no interval: the grade is the one
    // the decidable items give, and its reasons are the facts behind it.
    expect(evidence.grade?.letter).toMatch(/^[ABCDU]$/);
    expect(evidence.grade?.reasons.length).toBeGreaterThan(0);
    // Nothing writes the applicability premises yet, and none are invented.
    expect(evidence.premises).toBeUndefined();
  });
});

describe("keeping the frame's run view current", () => {
  beforeEach(() => {
    mocks.listRuns.mockReset(); mocks.subscribe.mockReset(); mocks.readArtifact.mockReset(); mocks.readClaimVerification.mockReset();
  });

  it("binds the conversation's run, follows its stream, reads its report's evidence and clears on a change of task", async () => {
    let onEvent: (event: RunStreamEvent) => void = () => {};
    const unsubscribe = vi.fn();
    mocks.subscribe.mockImplementation((_id: string, handler: (event: RunStreamEvent) => void) => { onEvent = handler; return unsubscribe; });
    mocks.listRuns.mockResolvedValue([run()]);
    mocks.readArtifact.mockResolvedValue({ path: "m", mime: "application/json", encoding: "utf8", data: JSON.stringify({ claims: [{ claimId: "CLM-001", claim: "c", claimType: "direct" }] }), size: 1 });
    mocks.readClaimVerification.mockResolvedValue({ claims: [{ claimId: "CLM-001", claimType: "direct", status: "verified", sources: [] }], counts: {} });
    const postRunState = vi.fn();
    const postEvidence = vi.fn();
    const { rerender } = renderHook((props: { sessionId: string | null }) => useFrameRunBinding({ sessionId: props.sessionId, enabled: true, postRunState, postEvidence }),
      { initialProps: { sessionId: "session-a" as string | null } });
    await vi.waitFor(() => expect(postRunState).toHaveBeenCalledWith(expect.objectContaining({ runId: "run-1", state: "running" })));
    expect(mocks.subscribe).toHaveBeenCalledWith("run-1", expect.any(Function));
    act(() => onEvent(event("deliverable/update", { id: "evidence", status: "accepted", receipt: { attempt: 1, files: [{ path: "deliverables/evidence/clinical-evidence-report.md" }] } })));
    await vi.waitFor(() => expect(postEvidence).toHaveBeenCalledWith(expect.objectContaining({ runId: "run-1", reportPath: "deliverables/evidence/clinical-evidence-report.md",
      claims: [expect.objectContaining({ claimId: "CLM-001", status: "verified" })] })));
    expect(mocks.readArtifact).toHaveBeenCalledWith("deliverables/evidence/clinical-evidence-matrix.json", "workspace");
    await vi.waitFor(() => expect(postRunState).toHaveBeenLastCalledWith(expect.objectContaining({ artifacts: ["deliverables/evidence/clinical-evidence-report.md"] })));
    postRunState.mockClear();
    rerender({ sessionId: null });
    expect(unsubscribe).toHaveBeenCalled();
    expect(postRunState).toHaveBeenCalledWith({ runId: null });
    expect(postEvidence).toHaveBeenLastCalledWith(null);
  });

  it("asks the ledger again when the run ends, for its final files", async () => {
    let onEvent: (event: RunStreamEvent) => void = () => {};
    mocks.subscribe.mockImplementation((_id: string, handler: (event: RunStreamEvent) => void) => { onEvent = handler; return () => {}; });
    mocks.listRuns.mockResolvedValueOnce([run()]).mockResolvedValue([run({
      status: "succeeded", artifacts: ["deliverables/evidence/brief.md"], finishedAt: "2026-09-18T02:00:00.000Z",
      verification: "unverified",
      qualityNotices: [{ code: "run_revision_copy", title: "需核对仍保留的修订前表述", detail: "摘要 · 第 2 行", severity: "must-fix", text: "internal" }],
    })]);
    const postRunState = vi.fn();
    renderHook(() => useFrameRunBinding({ sessionId: "session-a", enabled: true, postRunState, postEvidence: vi.fn() }));
    await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledTimes(1));
    act(() => onEvent(event("run/state", { state: "succeeded", phase: "accepted" })));
    await vi.waitFor(() => expect(mocks.listRuns).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(postRunState).toHaveBeenLastCalledWith(expect.objectContaining({
      state: "succeeded", artifacts: ["deliverables/evidence/brief.md"], verification: "unverified", mustFix: ["需核对仍保留的修订前表述 · 摘要 · 第 2 行"],
    })));
    expect(mocks.subscribe).toHaveBeenCalledTimes(1);
  });

  it("announces a short completed turn first observed in the ledger", async () => {
    mocks.subscribe.mockImplementation(() => () => {});
    mocks.listRuns.mockResolvedValue([run({ status: "succeeded", finishedAt: "2026-09-18T02:00:00.000Z" })]);
    const settled = vi.fn();
    window.addEventListener("evimed:conversation-settled", settled);
    const hook = renderHook(() => useFrameRunBinding({ sessionId: "session-a", enabled: true, postRunState: vi.fn(), postEvidence: vi.fn(), pollMs: 10 }));
    try {
      await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(mocks.listRuns.mock.calls.length).toBeGreaterThan(1));
      expect(settled).toHaveBeenCalledTimes(1);
      expect(settled.mock.calls[0][0].detail).toEqual({ sessionId: "session-a" });
    } finally {
      hook.unmount();
      window.removeEventListener("evimed:conversation-settled", settled);
    }
  });

  it("does nothing until the frame is listening", () => {
    const postRunState = vi.fn();
    renderHook(() => useFrameRunBinding({ sessionId: "session-a", enabled: false, postRunState, postEvidence: vi.fn() }));
    expect(mocks.listRuns).not.toHaveBeenCalled();
    expect(postRunState).not.toHaveBeenCalled();
  });

  it("hands the shell the run record itself each time the ledger is read, and null when the conversation has none", async () => {
    // The strip for a data source a run went without reads the record the frame
    // binding already reads, so it needs no second poll of the ledger.
    mocks.subscribe.mockImplementation(() => () => {});
    mocks.listRuns.mockResolvedValue([run({ status: "succeeded", connectorNeeds: ["umls"], finishedAt: "2026-09-18T02:00:00.000Z" })]);
    const onRun = vi.fn();
    const { rerender } = renderHook((props: { sessionId: string | null }) => useFrameRunBinding({ sessionId: props.sessionId, enabled: true, postRunState: vi.fn(), postEvidence: vi.fn(), onRun }),
      { initialProps: { sessionId: "session-a" as string | null } });
    await vi.waitFor(() => expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ id: "run-1", connectorNeeds: ["umls"] })));
    onRun.mockClear();
    mocks.listRuns.mockResolvedValue([]);
    rerender({ sessionId: "session-z" });
    await vi.waitFor(() => expect(onRun).toHaveBeenCalledWith(null));
    onRun.mockClear();
    rerender({ sessionId: null });
    expect(onRun).toHaveBeenCalledWith(null);
  });
});

describe("the @ menu's knowledge-base answer", () => {
  beforeEach(() => { mocks.listSources.mockReset(); forgetKnowledgeSources(); });

  const source = (id: string, path: string, summary?: string, deletedAt: string | null = null) => ({
    id, revision: 1, projectId: "default", createdAt: "", updatedAt: "", deletedAt,
    payload: { paths: [path], status: "complete", outputs: summary ? { summary } : {} },
  });

  it("names the project's parsed sources by file, matches name or summary, and asks the ledger at most every 30 s", async () => {
    mocks.listSources.mockResolvedValue({ items: [
      source("src_a1", "文献/ROCKET-AF.pdf", "利伐沙班与华法林在非瓣膜性房颤中的比较"),
      source("src_b2", "指南/2023 房颤指南.pdf"),
      source("src_c3", "removed.pdf", undefined, "2026-09-01T00:00:00.000Z"),
      source("not-an-id", "odd.pdf"),
    ], nextCursor: null });
    expect(await searchKnowledgeSources("default", "rocket")).toEqual([{ id: "src_a1", title: "ROCKET-AF.pdf", detail: "利伐沙班与华法林在非瓣膜性房颤中的比较" }]);
    expect(await searchKnowledgeSources("default", "华法林")).toEqual([expect.objectContaining({ id: "src_a1" })]);
    expect((await searchKnowledgeSources("default", "")).map((item) => item.id)).toEqual(["src_a1", "src_b2"]);
    expect(mocks.listSources).toHaveBeenCalledTimes(1);
    // Readable, not understood: a document can be named once its text is read,
    // while its understanding still runs (2026-09-24).
    expect(mocks.listSources).toHaveBeenCalledWith("default", expect.objectContaining({ state: "ready" }));
  });
});


it("reports partial completion and only a first file time inside the run", () => {
  const data = run({ status: "succeeded", startedAt: "2026-09-18T01:00:00Z", finishedAt: "2026-09-18T01:01:00Z",
    research: { completion: "partial", delivery: "partial", usefulFiles: 1, execution: "partial", verification: "unchecked" } });
  for (const seconds of [-1, 0, 10, 60, 61]) {
    const firstUsefulFileAt = new Date(Date.parse(data.startedAt!) + seconds * 1000).toISOString();
    const state = runStateFromRecord({ ...data, firstUsefulFileAt });
    expect(state.partialResearch).toBe(true);
    expect(state.firstFileSeconds).toBe(seconds >= 0 && seconds <= 60 ? seconds : undefined);
  }
});

it("keeps the terminal verification record and only the reader-facing must-fix items", () => {
  const mustFix = [1, 2, 3].map(index => ({
    code: "specialist_citation_invalid", severity: "must-fix" as const, title: "引用无法解析",
    detail: `第 ${index} 行`, text: "internal repair instruction",
  }));
  for (const verification of ["clean", "unchecked", "unverified", "not_reached"] as const) {
    for (const findings of [[], mustFix]) {
      const record = run({
        status: "succeeded", artifacts: ["report.md"],
        research: { completion: "complete", execution: "computed", delivery: "delivered", usefulFiles: 1, verification },
        qualityNotices: [...findings, { ...mustFix[0], severity: "advice" }, "legacy"],
      });
      const frame = runStateFromRecord(record);
      expect(frame.verification).toBe(verification === "clean" && findings.length ? "unverified" : verification);
      expect(frame.mustFix).toEqual(findings.map(item => `${item.title} · ${item.detail}`));
      expect(JSON.stringify(frame)).not.toContain("internal repair instruction");
      expect(frame.artifacts).toEqual(record.artifacts);
      expect(runStateFromRecord({ ...record, verification: "unverified" }).verification).toBe("unverified");
    }
  }
  expect(runStateFromRecord(run({ status: "succeeded" })).verification).toBeNull();
});
