import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchZoneDirectory, forgetZoneCreateAllowed } from "@/lib/evidenceTopicClient";
import { useZoneCreate } from "./useZoneCreate";
import { WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";

const request = vi.hoisted(() => vi.fn());
const permission = vi.hoisted(() => vi.fn());
vi.mock("@/lib/productClient", () => ({ productRequest: request }));
vi.mock("@/lib/evimedEvidenceZoneClient", () => ({ evidenceZoneRequest: permission }));

describe("whether 以此新建专区 is offered outside the directory", () => {
  beforeEach(() => { window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT)); request.mockReset(); permission.mockReset().mockResolvedValue(1); forgetZoneCreateAllowed(); });

  it("waits for publisher permission and then respects the native directory feature", async () => {
    const { result } = renderHook(() => useZoneCreate());
    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
    request.mockResolvedValue({ view: "recommended", groups: [], zones: [], total: 0, canCreate: false, userZones: { count: 0, max: 30 } });
    await act(async () => { await fetchZoneDirectory("recommended"); });
    expect(result.current).toBe(false);
    request.mockResolvedValue({ view: "recommended", groups: [], zones: [], total: 0, canCreate: true, userZones: { count: 0, max: 30 } });
    await act(async () => { await fetchZoneDirectory("recommended"); });
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("does not expose creation when the native directory permits it but the publisher denies it", async () => {
    permission.mockResolvedValue(0);
    const { result } = renderHook(() => useZoneCreate());
    request.mockResolvedValue({ view: "recommended", groups: [], zones: [], total: 0, canCreate: true, userZones: { count: 0, max: 30 } });
    await act(async () => { await fetchZoneDirectory("recommended"); });
    expect(result.current).toBe(false);
  });

  it("goes where the deployment does not serve the topic directory", async () => {
    const { result } = renderHook(() => useZoneCreate());
    request.mockResolvedValue({ items: [], total: 0, canCreate: true });
    await act(async () => { await fetchZoneDirectory("recommended"); });
    expect(result.current).toBe(false);
  });
});
