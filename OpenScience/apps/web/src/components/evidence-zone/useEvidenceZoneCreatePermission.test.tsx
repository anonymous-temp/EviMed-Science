import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";
import { useEvidenceZoneCreatePermission } from "./useEvidenceZoneCreatePermission";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/lib/evimedEvidenceZoneClient", () => ({ evidenceZoneRequest: request }));

beforeEach(() => {
  window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
  request.mockReset();
});

it.each([1, "1"])("exposes creation only after the publisher confirms %s", async value => {
  request.mockResolvedValue(value);
  const { result } = renderHook(() => useEvidenceZoneCreatePermission());
  expect(result.current.allowed).toBe(false);
  await waitFor(() => expect(result.current.allowed).toBe(true));
  expect(request).toHaveBeenCalledWith("create-permission", {}, expect.any(AbortSignal));
});

it.each([0, "0", true, null, { allowed: true }])("does not invent a publisher grant from %j", async value => {
  request.mockResolvedValue(value);
  const { result } = renderHook(() => useEvidenceZoneCreatePermission());
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.allowed).toBe(false);
});

it("does not read or expose creation while disabled", async () => {
  request.mockResolvedValue(1);
  const { result, rerender } = renderHook(({ enabled }) => useEvidenceZoneCreatePermission(enabled), { initialProps: { enabled: false } });
  expect(request).not.toHaveBeenCalled();
  expect(result.current.allowed).toBe(false);
  rerender({ enabled: true });
  await waitFor(() => expect(result.current.allowed).toBe(true));
  rerender({ enabled: false });
  expect(result.current.allowed).toBe(false);
});

it("hides an old grant during revalidation and failure, then permits an explicit retry", async () => {
  let reject!: (error: Error) => void;
  request.mockResolvedValueOnce(1).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; })).mockResolvedValueOnce(1);
  const { result } = renderHook(() => useEvidenceZoneCreatePermission());
  await waitFor(() => expect(result.current.allowed).toBe(true));
  act(() => result.current.reload());
  expect(result.current.allowed).toBe(false);
  await act(async () => reject(new Error("Permission unavailable")));
  expect(result.current.allowed).toBe(false);
  expect(result.current.error).toBeInstanceOf(Error);
  act(() => result.current.reload());
  await waitFor(() => expect(result.current.allowed).toBe(true));
});

it("ignores late grants from another account and clears the previous grant immediately", async () => {
  let finishOld!: (value: unknown) => void;
  request.mockResolvedValueOnce(1).mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; })).mockResolvedValueOnce(0);
  const { result } = renderHook(() => useEvidenceZoneCreatePermission());
  await waitFor(() => expect(result.current.allowed).toBe(true));
  act(() => result.current.reload());
  const previousSignal = request.mock.calls[1][2];
  act(() => window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT)));
  expect(result.current.allowed).toBe(false);
  expect(previousSignal.aborted).toBe(true);
  await act(async () => finishOld(1));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.allowed).toBe(false);
});

it("coalesces concurrent card reads and keeps the transport until the last reader leaves", async () => {
  request.mockReturnValue(new Promise(() => {}));
  const first = renderHook(() => useEvidenceZoneCreatePermission());
  const second = renderHook(() => useEvidenceZoneCreatePermission());
  expect(request).toHaveBeenCalledOnce();
  const signal = request.mock.calls[0][2];
  first.unmount();
  expect(signal.aborted).toBe(false);
  second.unmount();
  expect(signal.aborted).toBe(true);
});
