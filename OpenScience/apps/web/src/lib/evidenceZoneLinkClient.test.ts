import { beforeEach, expect, it, vi } from "vitest";
import { fetchEvidenceZoneLink, fetchEvidenceZoneLinks, removeEvidenceZoneLink, setEvidenceZoneLink } from "./evidenceZoneLinkClient";
import { WEB_SESSION_ENDED_EVENT } from "./sessionLifecycle";

const authenticatedFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/apiClient", async original => ({ ...await original<typeof import("./apiClient")>(), webApiBase: "/api", fetchWithWebAuth: authenticatedFetch }));
const link = { zoneId: "native", zoneTitle: "主题", topicId: "external", topicTitle: "原专区", updatedAt: "2026-11-04T00:00:00Z" };
beforeEach(() => authenticatedFetch.mockReset());

it("unwraps each hosted envelope exactly once and scopes writes to explicit source IDs", async () => {
  for (const data of [{ links: [link] }, { link }, { link }, { link: null }]) authenticatedFetch.mockResolvedValueOnce(new Response(JSON.stringify({ data })));
  await expect(fetchEvidenceZoneLinks()).resolves.toEqual({ links: [link] });
  await expect(fetchEvidenceZoneLink("native/id")).resolves.toEqual({ link });
  await expect(setEvidenceZoneLink("native/id", "external")).resolves.toEqual({ link });
  await expect(removeEvidenceZoneLink("native/id")).resolves.toEqual({ link: null });
  expect(authenticatedFetch).toHaveBeenNthCalledWith(2, "/api/evidence-zone-links/native%2Fid", expect.objectContaining({ method: "GET" }));
  expect(authenticatedFetch).toHaveBeenNthCalledWith(3, "/api/evidence-zone-links/native%2Fid", expect.objectContaining({ method: "PUT", body: JSON.stringify({ topicId: "external" }) }));
  expect(authenticatedFetch).toHaveBeenNthCalledWith(4, "/api/evidence-zone-links/native%2Fid", expect.objectContaining({ method: "DELETE" }));
});

it("rejects a late account response even when the transport ignores cancellation", async () => {
  let resolve!: (value: Response) => void;
  authenticatedFetch.mockReturnValue(new Promise<Response>(done => { resolve = done; }));
  const rejected = expect(fetchEvidenceZoneLinks()).rejects.toMatchObject({ name: "StaleSessionError" });
  window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT));
  resolve(new Response(JSON.stringify({ data: { links: [link] } })));
  await rejected;
});

it("forwards cancellation and refuses a completed response after its owner unmounts", async () => {
  const controller = new AbortController();
  let resolve!: (value: Response) => void;
  authenticatedFetch.mockReturnValue(new Promise<Response>(done => { resolve = done; }));
  const rejected = expect(setEvidenceZoneLink("native", "external", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  resolve(new Response(JSON.stringify({ data: { link } })));
  await rejected;
  expect(authenticatedFetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ signal: controller.signal }));
});
