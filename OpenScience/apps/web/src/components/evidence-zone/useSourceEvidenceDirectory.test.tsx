import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { evidenceZoneRequest } from "@/lib/evimedEvidenceZoneClient";
import { fetchEvidenceZoneLinks } from "@/lib/evidenceZoneLinkClient";
import { WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";
import { useSourceEvidenceDirectory } from "./useSourceEvidenceDirectory";

vi.mock("@/lib/evimedEvidenceZoneClient", async original => ({
  ...await original<typeof import("@/lib/evimedEvidenceZoneClient")>(),
  evidenceZoneRequest: vi.fn(),
}));
vi.mock("@/lib/evidenceZoneLinkClient", () => ({ fetchEvidenceZoneLinks: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
  vi.mocked(fetchEvidenceZoneLinks).mockResolvedValue({ links: [] });
  vi.mocked(evidenceZoneRequest).mockImplementation(async () => []);
});

it("waits for ownership and excludes owned topics while retaining explicit unknown follow status", async () => {
  const owned = deferred<unknown>();
  vi.mocked(evidenceZoneRequest).mockImplementation(async operation => {
    if (operation === "mine") return owned.promise;
    if (operation === "following") throw new Error("Membership unavailable");
    return [{ id: "public", title: "Public" }, { id: "own", title: "Owned" }, { id: "flagged", isMyTopic: true }];
  });
  const hook = renderHook(() => useSourceEvidenceDirectory({ query: "" }));
  await waitFor(() => expect(hook.result.current.reads.directory.data).toHaveLength(3));
  expect(hook.result.current.rows).toEqual([]);
  expect(hook.result.current.ready).toBe(false);
  await act(async () => owned.resolve([{ id: "own" }]));
  expect(hook.result.current.rows.map(zone => zone.id)).toEqual(["public"]);
  expect(hook.result.current.rows[0].followStatus).toBeUndefined();
  expect(hook.result.current.reads.membership.error).toBeInstanceOf(Error);
  expect(hook.result.current.ready).toBe(true);
});

it("returns verified links and follow membership independently of directory row flags", async () => {
  const link = { zoneId: "native", zoneTitle: "Native", topicId: "public", topicTitle: "Public", updatedAt: "now" };
  vi.mocked(fetchEvidenceZoneLinks).mockResolvedValue({ links: [link] });
  vi.mocked(evidenceZoneRequest).mockImplementation(async operation => operation === "mine" ? []
    : operation === "following" ? [{ id: "public" }] : [{ id: "public", isFollow: false }, { id: "other", isFollow: true }]);
  const hook = renderHook(() => useSourceEvidenceDirectory({ query: "" }));
  await waitFor(() => expect(hook.result.current.rows).toHaveLength(2));
  expect(hook.result.current.rows.map(row => row.followStatus)).toEqual([true, false]);
  expect(hook.result.current.linkByTopic.get("public")).toEqual(link);
});

it("uses title search ahead of ranking, supports disabled reads and refreshes when enabled", async () => {
  const hook = renderHook(({ enabled, query }) => useSourceEvidenceDirectory({ query, rank: "active", enabled }),
    { initialProps: { enabled: false, query: "" } });
  expect(evidenceZoneRequest).not.toHaveBeenCalled();
  expect(fetchEvidenceZoneLinks).not.toHaveBeenCalled();
  hook.rerender({ enabled: true, query: " diabetes " });
  await waitFor(() => expect(hook.result.current.ready).toBe(true));
  expect(evidenceZoneRequest).toHaveBeenCalledWith("search", { title: "diabetes" }, expect.any(AbortSignal));
  expect(evidenceZoneRequest).not.toHaveBeenCalledWith("active", {}, expect.anything());
  hook.rerender({ enabled: true, query: "" });
  await waitFor(() => expect(evidenceZoneRequest).toHaveBeenCalledWith("active", {}, expect.any(AbortSignal)));
});

it("does not expose discovery rows when ownership returns a malformed response", async () => {
  vi.mocked(evidenceZoneRequest).mockImplementation(async operation => operation === "mine" ? {} : [{ id: "public" }]);
  const hook = renderHook(() => useSourceEvidenceDirectory({ query: "" }));
  await waitFor(() => expect(hook.result.current.reads.ownership.error).toBeInstanceOf(Error));
  expect(hook.result.current.rows).toEqual([]);
  expect(hook.result.current.ready).toBe(false);
});

it("clears account-specific rows, links and membership at a session boundary", async () => {
  const next = deferred<unknown>();
  vi.mocked(evidenceZoneRequest).mockImplementation(async operation => operation === "mine" ? [] : [{ id: "previous" }]);
  vi.mocked(fetchEvidenceZoneLinks).mockResolvedValue({ links: [{ zoneId: "native", zoneTitle: "Native", topicId: "previous", topicTitle: "Previous", updatedAt: "now" }] });
  const hook = renderHook(() => useSourceEvidenceDirectory({ query: "" }));
  await waitFor(() => expect(hook.result.current.rows).toHaveLength(1));
  vi.mocked(evidenceZoneRequest).mockImplementation(async () => next.promise);
  vi.mocked(fetchEvidenceZoneLinks).mockReturnValue(new Promise(() => {}));
  act(() => window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT)));
  expect(hook.result.current.rows).toEqual([]);
  expect(hook.result.current.links).toEqual([]);
  expect(hook.result.current.linkByTopic.size).toBe(0);
});
