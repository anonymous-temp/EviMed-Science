import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WEB_SESSION_ENDED_EVENT, WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";
import { invalidateEvidenceZoneData, useEvidenceZoneData } from "./useEvidenceZoneData";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

describe("account evidence-zone reads", () => {
  beforeEach(() => window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT)));

  it.each(["success", "failure"])("ignores a previous selection's late %s even if its transport ignores abort", async outcome => {
    const first = deferred<string[]>(), second = deferred<string[]>();
    const load = vi.fn<(signal: AbortSignal) => Promise<string[]>>()
      .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const hook = renderHook(({ key }) => useEvidenceZoneData(key, load), { initialProps: { key: "first" } });
    const firstSignal = load.mock.calls[0][0];
    hook.rerender({ key: "second" });
    expect(firstSignal.aborted).toBe(true);
    await act(async () => second.resolve(["Current zone"]));
    await act(async () => { if (outcome === "success") first.resolve(["Old zone"]); else first.reject(new Error("Old failure")); });
    expect(hook.result.current.data).toEqual(["Current zone"]);
    expect(hook.result.current.error).toBeUndefined();
    expect(hook.result.current.loading).toBe(false);
  });

  it("retains useful data through refresh and exposes its failure until a successful retry", async () => {
    const refresh = deferred<string[]>();
    const load = vi.fn<(signal: AbortSignal) => Promise<string[]>>()
      .mockResolvedValueOnce(["Existing evidence"]).mockReturnValueOnce(refresh.promise).mockResolvedValueOnce(["Updated evidence"]);
    const hook = renderHook(() => useEvidenceZoneData("zone", load));
    await waitFor(() => expect(hook.result.current.data).toEqual(["Existing evidence"]));
    act(() => hook.result.current.reload());
    expect(hook.result.current.loading).toBe(true);
    expect(hook.result.current.data).toEqual(["Existing evidence"]);
    const failure = new Error("Read unavailable");
    await act(async () => refresh.reject(failure));
    expect(hook.result.current.data).toEqual(["Existing evidence"]);
    expect(hook.result.current.error).toBe(failure);
    act(() => hook.result.current.reload());
    await waitFor(() => expect(hook.result.current.data).toEqual(["Updated evidence"]));
    expect(hook.result.current.error).toBeUndefined();
  });

  it("cancels a read started before a confirmed mutation refresh", async () => {
    const old = deferred<string[]>(), refreshed = deferred<string[]>();
    const load = vi.fn<(signal: AbortSignal) => Promise<string[]>>()
      .mockReturnValueOnce(old.promise).mockReturnValueOnce(refreshed.promise);
    const hook = renderHook(() => useEvidenceZoneData("following", load));
    const signal = load.mock.calls[0][0];
    act(() => hook.result.current.reload());
    expect(signal.aborted).toBe(true);
    await act(async () => refreshed.resolve(["Confirmed follow"]));
    await act(async () => old.resolve([]));
    expect(hook.result.current.data).toEqual(["Confirmed follow"]);
  });

  it("uses cached selection data while revalidating, without leaking another selection", async () => {
    const reread = deferred<string[]>();
    const load = vi.fn<(signal: AbortSignal) => Promise<string[]>>()
      .mockResolvedValueOnce(["A"]).mockResolvedValueOnce(["B"]).mockReturnValueOnce(reread.promise);
    const hook = renderHook(({ key }) => useEvidenceZoneData(key, load), { initialProps: { key: "a" } });
    await waitFor(() => expect(hook.result.current.data).toEqual(["A"]));
    hook.rerender({ key: "b" });
    await waitFor(() => expect(hook.result.current.data).toEqual(["B"]));
    hook.rerender({ key: "a" });
    expect(hook.result.current.data).toEqual(["A"]);
    expect(hook.result.current.loading).toBe(true);
    await act(async () => reread.resolve(["New A"]));
    expect(hook.result.current.data).toEqual(["New A"]);
  });

  it("clears cached and in-flight private records at an account boundary", async () => {
    const old = deferred<string[]>(), current = deferred<string[]>();
    const load = vi.fn<(signal: AbortSignal) => Promise<string[]>>()
      .mockResolvedValueOnce(["Private old account"]).mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const hook = renderHook(() => useEvidenceZoneData("following", load));
    await waitFor(() => expect(hook.result.current.data).toEqual(["Private old account"]));
    act(() => hook.result.current.reload());
    const oldSignal = load.mock.calls[1][0];
    act(() => window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT)));
    expect(oldSignal.aborted).toBe(true);
    expect(hook.result.current.data).toBeUndefined();
    await act(async () => old.resolve(["Late old account"]));
    expect(hook.result.current.data).toBeUndefined();
    await act(async () => current.resolve(["Current account"]));
    expect(hook.result.current.data).toEqual(["Current account"]);
  });

  it("aborts transport when its view unmounts", () => {
    const read = deferred<string[]>();
    const load = vi.fn<(signal: AbortSignal) => Promise<string[]>>().mockReturnValue(read.promise);
    const hook = renderHook(() => useEvidenceZoneData("zone", load));
    const signal = load.mock.calls[0][0];
    hook.unmount();
    expect(signal.aborted).toBe(true);
  });

  it("keeps callers without a shared scope mount-local", async () => {
    const first = renderHook(() => useEvidenceZoneData("zone", async () => ["Previous view"]));
    await waitFor(() => expect(first.result.current.data).toEqual(["Previous view"]));
    first.unmount();
    const pending = deferred<string[]>();
    const second = renderHook(() => useEvidenceZoneData("zone", () => pending.promise));
    expect(second.result.current.data).toBeUndefined();
  });

  it("paints shared rows on the first returning render and keeps them through a failed revalidation", async () => {
    const first = renderHook(() => useEvidenceZoneData("directory:owned", async () => ["Saved zone"], { sharedScope: "directory" }));
    await waitFor(() => expect(first.result.current.data).toEqual(["Saved zone"]));
    first.unmount();
    const refresh = deferred<string[]>();
    const renders: Array<string[] | undefined> = [];
    const second = renderHook(() => {
      const result = useEvidenceZoneData("directory:owned", () => refresh.promise, { sharedScope: "directory" });
      renders.push(result.data);
      return result;
    });
    expect(renders[0]).toEqual(["Saved zone"]);
    expect(second.result.current.loading).toBe(true);
    const failure = new Error("Refresh unavailable");
    await act(async () => refresh.reject(failure));
    expect(second.result.current.data).toEqual(["Saved zone"]);
    expect(second.result.current.error).toBe(failure);
    expect(second.result.current.loading).toBe(false);
  });

  it("isolates identical keys in distinct shared scopes", async () => {
    const first = renderHook(() => useEvidenceZoneData("zone", async () => ["Directory value"], { sharedScope: "directory" }));
    await waitFor(() => expect(first.result.current.data).toEqual(["Directory value"]));
    first.unmount();
    const pending = deferred<string[]>();
    const second = renderHook(() => useEvidenceZoneData("zone", () => pending.promise, { sharedScope: "detail" }));
    expect(second.result.current.data).toBeUndefined();
  });

  it.each(["success", "failure"])("invalidates matching reads eagerly without clearing display rows or accepting late %s", async outcome => {
    const old = deferred<string[]>(), refreshed = deferred<string[]>();
    const load = vi.fn<(signal: AbortSignal) => Promise<string[]>>()
      .mockResolvedValueOnce(["Visible zone"]).mockReturnValueOnce(old.promise).mockReturnValueOnce(refreshed.promise);
    const hook = renderHook(() => useEvidenceZoneData("directory:following", load, { sharedScope: "directory" }));
    await waitFor(() => expect(hook.result.current.data).toEqual(["Visible zone"]));
    act(() => hook.result.current.reload());
    const oldSignal = load.mock.calls[1][0];
    act(() => invalidateEvidenceZoneData("directory", "directory:"));
    expect(oldSignal.aborted).toBe(true);
    expect(load).toHaveBeenCalledTimes(3);
    expect(hook.result.current.data).toEqual(["Visible zone"]);
    expect(hook.result.current.loading).toBe(true);
    await act(async () => { if (outcome === "success") old.resolve(["Obsolete zone"]); else old.reject(new Error("Obsolete failure")); });
    expect(hook.result.current.data).toEqual(["Visible zone"]);
    expect(hook.result.current.error).toBeUndefined();
    await act(async () => refreshed.resolve(["Confirmed zone"]));
    hook.unmount();
    const pending = deferred<string[]>();
    const returned = renderHook(() => useEvidenceZoneData("directory:following", () => pending.promise, { sharedScope: "directory" }));
    expect(returned.result.current.data).toEqual(["Confirmed zone"]);
  });

  it("does not invalidate another key or scope and removes matching unmounted entries", async () => {
    const load = vi.fn(async () => ["Visible directory"]);
    const unrelated = renderHook(() => useEvidenceZoneData("cards:zone", load, { sharedScope: "directory" }));
    const otherScope = renderHook(() => useEvidenceZoneData("directory:owned", load, { sharedScope: "detail" }));
    const cached = renderHook(() => useEvidenceZoneData("directory:owned", load, { sharedScope: "directory" }));
    await waitFor(() => expect(cached.result.current.data).toEqual(["Visible directory"]));
    cached.unmount();
    act(() => invalidateEvidenceZoneData("directory", "directory:"));
    expect(load).toHaveBeenCalledTimes(3);
    expect(unrelated.result.current.loading).toBe(false);
    expect(otherScope.result.current.loading).toBe(false);
    const pending = deferred<string[]>();
    const returned = renderHook(() => useEvidenceZoneData("directory:owned", () => pending.promise, { sharedScope: "directory" }));
    expect(returned.result.current.data).toBeUndefined();
  });

  it.each([WEB_SESSION_ENDED_EVENT, WEB_SESSION_STARTED_EVENT])("clears shared rows and pending reads at %s", async event => {
    const old = deferred<string[]>(), current = deferred<string[]>();
    const load = vi.fn<(signal: AbortSignal) => Promise<string[]>>()
      .mockResolvedValueOnce(["Private old account"]).mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const hook = renderHook(() => useEvidenceZoneData("directory:following", load, { sharedScope: "directory" }));
    await waitFor(() => expect(hook.result.current.data).toEqual(["Private old account"]));
    act(() => hook.result.current.reload());
    const oldSignal = load.mock.calls[1][0];
    act(() => window.dispatchEvent(new Event(event)));
    expect(oldSignal.aborted).toBe(true);
    expect(hook.result.current.data).toBeUndefined();
    await act(async () => old.resolve(["Late old account"]));
    expect(hook.result.current.data).toBeUndefined();
    hook.unmount();
    const pending = deferred<string[]>();
    const returned = renderHook(() => useEvidenceZoneData("directory:following", () => pending.promise, { sharedScope: "directory" }));
    expect(returned.result.current.data).toBeUndefined();
  });

  it("does not read or reload disabled views, and aborts an active read when disabled", async () => {
    const old = deferred<string[]>(), current = deferred<string[]>();
    const load = vi.fn<(signal: AbortSignal) => Promise<string[]>>()
      .mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const hook = renderHook(({ enabled }) => useEvidenceZoneData("directory", load, { sharedScope: "directory", enabled }), { initialProps: { enabled: false } });
    act(() => { hook.result.current.reload(); invalidateEvidenceZoneData("directory"); });
    expect(load).not.toHaveBeenCalled();
    expect(hook.result.current.loading).toBe(false);
    expect(hook.result.current.data).toBeUndefined();
    hook.rerender({ enabled: true });
    expect(load).toHaveBeenCalledTimes(1);
    const signal = load.mock.calls[0][0];
    hook.rerender({ enabled: false });
    expect(signal.aborted).toBe(true);
    await act(async () => old.resolve(["Hidden stale zone"]));
    act(() => { hook.result.current.reload(); invalidateEvidenceZoneData("directory"); });
    expect(load).toHaveBeenCalledTimes(1);
    hook.rerender({ enabled: true });
    expect(hook.result.current.data).toBeUndefined();
    await act(async () => current.resolve(["Visible current zone"]));
    expect(hook.result.current.data).toEqual(["Visible current zone"]);
  });

  it("bounds reusable shared records across all scopes", async () => {
    const hook = renderHook(({ key }) => useEvidenceZoneData(key, async () => [key], { sharedScope: "bounded" }), { initialProps: { key: "zone:0" } });
    await waitFor(() => expect(hook.result.current.data).toEqual(["zone:0"]));
    for (let index = 1; index < 97; index++) {
      await act(async () => hook.rerender({ key: `zone:${index}` }));
    }
    hook.unmount();
    const pending = deferred<string[]>();
    const evicted = renderHook(() => useEvidenceZoneData("zone:0", () => pending.promise, { sharedScope: "bounded" }));
    const retained = renderHook(() => useEvidenceZoneData("zone:96", () => pending.promise, { sharedScope: "bounded" }));
    expect(evicted.result.current.data).toBeUndefined();
    expect(retained.result.current.data).toEqual(["zone:96"]);
  });
});
