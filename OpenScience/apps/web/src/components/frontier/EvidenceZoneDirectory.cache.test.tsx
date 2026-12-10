import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { invalidateEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";
import { useZoneDirectory } from "./EvidenceZoneDirectory";
import { topicDirectory, topicZone } from "./__fixtures__/zoneDirectory";

const api = vi.hoisted(() => ({ fetchZoneDirectory: vi.fn(), followZoneSummary: vi.fn() }));
vi.mock("@/lib/evidenceTopicClient", async original => ({ ...await original<typeof import("@/lib/evidenceTopicClient")>(), ...api }));
const currentZone = topicZone({ following: false, revision: 1 });
const query = { view: "recommended" as const, specialty: "", query: "" };
const mount = () => renderHook(() => useZoneDirectory(query));
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => { invalidateEvidenceZoneData("native-zones"); vi.clearAllMocks(); api.fetchZoneDirectory.mockResolvedValue(topicDirectory("recommended", [currentZone])); });

it("shows the prior directory immediately on re-entry and retains it if refresh fails", async () => {
  const first = mount();
  await waitFor(() => expect(first.result.current.directory?.total).toBe(1));
  first.unmount();
  const refresh = deferred<ReturnType<typeof topicDirectory>>();
  api.fetchZoneDirectory.mockReturnValue(refresh.promise);
  const next = mount();
  expect(next.result.current.directory?.total).toBe(1);
  expect(next.result.current.loading).toBe(true);
  await act(async () => next.result.current.follow(currentZone));
  expect(api.followZoneSummary).not.toHaveBeenCalled();
  api.fetchZoneDirectory.mockRejectedValue(new Error("Unavailable"));
  act(() => next.result.current.retry());
  await waitFor(() => expect(next.result.current.error).toBeTruthy());
  expect(next.result.current.directory?.total).toBe(1);
  await act(async () => refresh.resolve(topicDirectory("recommended", [])));
  expect(next.result.current.directory?.total).toBe(1);
});

it("keeps a confirmed follow above an older response and invalidates the pre-write directory on re-entry", async () => {
  const first = mount();
  await waitFor(() => expect(first.result.current.directory?.total).toBe(1));
  const updated = { ...currentZone, following: true, revision: 2 };
  api.followZoneSummary.mockResolvedValue(updated);
  const refresh = deferred<ReturnType<typeof topicDirectory>>();
  api.fetchZoneDirectory.mockReturnValue(refresh.promise);
  await act(async () => first.result.current.follow(currentZone));
  expect(first.result.current.directory?.groups[0].sections[0].zones[0].following).toBe(true);
  first.unmount();
  const next = mount();
  expect(next.result.current.directory).toBeNull();
  await act(async () => refresh.resolve(topicDirectory("recommended", [updated])));
  await waitFor(() => expect(next.result.current.directory?.groups[0].sections[0].zones[0].following).toBe(true));
});

it("invalidates the prior directory when a follow succeeds after the originating view leaves", async () => {
  const first = mount();
  await waitFor(() => expect(first.result.current.loading).toBe(false));
  const write = deferred<{ following: boolean; revision: number }>();
  api.followZoneSummary.mockReturnValue(write.promise);
  let saved!: Promise<void>;
  act(() => { saved = first.result.current.follow(currentZone); });
  first.unmount();
  await act(async () => { write.resolve({ following: true, revision: 2 }); await saved; });
  api.fetchZoneDirectory.mockReturnValue(new Promise(() => {}));
  const next = mount();
  expect(next.result.current.directory).toBeNull();
  expect(next.result.current.loading).toBe(true);
});

it("does not let a former account's pending follow invalidate the new account's cache", async () => {
  const first = mount();
  await waitFor(() => expect(first.result.current.loading).toBe(false));
  const write = deferred<{ following: boolean; revision: number }>();
  api.followZoneSummary.mockReturnValue(write.promise);
  let saved!: Promise<void>;
  act(() => { saved = first.result.current.follow(currentZone); });
  first.unmount();
  act(() => window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT)));
  const next = mount();
  await waitFor(() => expect(next.result.current.loading).toBe(false));
  const reads = api.fetchZoneDirectory.mock.calls.length;
  await act(async () => { write.resolve({ following: true, revision: 2 }); await saved; });
  expect(api.fetchZoneDirectory).toHaveBeenCalledTimes(reads);
  expect(next.result.current.directory?.groups[0].sections[0].zones[0].following).toBe(false);
});
