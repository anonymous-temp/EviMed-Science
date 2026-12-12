import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebAgentRun } from "@/lib/apiClient";

const mocks = vi.hoisted(() => ({ listWebAgentRuns: vi.fn() }));
vi.mock("@/lib/apiClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/apiClient")>()),
  listWebAgentRuns: mocks.listWebAgentRuns,
}));

import { addPendingRun, removePendingRun } from "@/lib/pendingRuns";
import { RUNS_CHANGED_EVENT, runMetaLine } from "@/lib/runPresentation";
import { useProjectRuns } from "./useProjectRuns";

const run = (over: Partial<WebAgentRun>): WebAgentRun => ({
  id: "run_1", dispatchId: null, sessionId: "web-1", status: "succeeded", mode: "open-domain", agentId: null, errorCode: null,
  createdAt: "2026-12-11T01:00:00Z", startedAt: "2026-12-11T01:00:00Z", finishedAt: "2026-12-11T01:05:00Z", artifacts: [], ...over,
} as unknown as WebAgentRun);

beforeEach(() => { mocks.listWebAgentRuns.mockReset(); });
afterEach(() => { removePendingRun("web-d-test"); });

describe("UX-17 a list that failed to refresh says so", () => {
  it("is marked after two failed refreshes, keeps its rows, and the next success clears the mark", async () => {
    mocks.listWebAgentRuns.mockResolvedValueOnce([run({})]);
    const { result } = renderHook(() => useProjectRuns(["p1"], null));
    await waitFor(() => expect(result.current.byProject.p1?.status).toBe("ready"));
    mocks.listWebAgentRuns.mockRejectedValue(new Error("down"));
    act(() => { window.dispatchEvent(new Event(RUNS_CHANGED_EVENT)); });
    await waitFor(() => expect(mocks.listWebAgentRuns).toHaveBeenCalledTimes(2));
    await act(async () => { await Promise.resolve(); });
    expect(result.current.byProject.p1).toMatchObject({ status: "ready" });
    expect((result.current.byProject.p1 as { refreshFailed?: boolean }).refreshFailed).toBeUndefined();
    act(() => { window.dispatchEvent(new Event(RUNS_CHANGED_EVENT)); });
    await waitFor(() => expect((result.current.byProject.p1 as { refreshFailed?: boolean }).refreshFailed).toBe(true));
    const held = result.current.byProject.p1;
    expect(held.status === "ready" && held.runs).toHaveLength(1);
    mocks.listWebAgentRuns.mockResolvedValue([run({}), run({ id: "run_2", sessionId: "web-2" })]);
    act(() => { window.dispatchEvent(new Event(RUNS_CHANGED_EVENT)); });
    await waitFor(() => {
      const next = result.current.byProject.p1;
      expect(next.status === "ready" && next.runs.length).toBe(2);
      expect((next as { refreshFailed?: boolean }).refreshFailed).toBeUndefined();
    });
  });
});

describe("A2 a start is drawn at once, keyed on its dispatch id", () => {
  it("shows a running row 「正在启动环境」 before the ledger has it, and never twice once it does", async () => {
    mocks.listWebAgentRuns.mockResolvedValue([run({})]);
    const { result } = renderHook(() => useProjectRuns(["p1"], null));
    await waitFor(() => expect(result.current.byProject.p1?.status).toBe("ready"));
    act(() => { addPendingRun({ dispatchId: "web-d-test", projectId: "p1", sessionId: "web-1", question: "补做跳过的部分" }); });
    const drawn = result.current.byProject.p1;
    expect(drawn.status === "ready" && drawn.runs).toHaveLength(2);
    const placeholder = drawn.status === "ready" ? drawn.runs.find((item) => item.dispatchId === "web-d-test") : undefined;
    expect(placeholder?.status).toBe("running");
    expect(runMetaLine(placeholder!)).toMatch(/正在启动环境$/);
    // The ledger now holds the run under the same dispatch id: one row, the ledger's.
    mocks.listWebAgentRuns.mockResolvedValue([run({}), run({ id: "run_2", dispatchId: "web-d-test", status: "running", finishedAt: null })]);
    act(() => { window.dispatchEvent(new Event(RUNS_CHANGED_EVENT)); });
    await waitFor(() => {
      const next = result.current.byProject.p1;
      expect(next.status === "ready" && next.runs.filter((item) => item.dispatchId === "web-d-test")).toHaveLength(1);
      expect(next.status === "ready" && next.runs.some((item) => item.id.startsWith("pending:"))).toBe(false);
    });
  });

  it("rolls the row back when the request is withdrawn", async () => {
    mocks.listWebAgentRuns.mockResolvedValue([run({})]);
    const { result } = renderHook(() => useProjectRuns(["p1"], null));
    await waitFor(() => expect(result.current.byProject.p1?.status).toBe("ready"));
    act(() => { addPendingRun({ dispatchId: "web-d-test", projectId: "p1", sessionId: "web-1", question: "q" }); });
    expect(result.current.byProject.p1.status === "ready" && result.current.byProject.p1.runs).toHaveLength(2);
    act(() => { removePendingRun("web-d-test"); });
    await waitFor(() => expect(result.current.byProject.p1.status === "ready" && result.current.byProject.p1.runs).toHaveLength(1));
  });
});
