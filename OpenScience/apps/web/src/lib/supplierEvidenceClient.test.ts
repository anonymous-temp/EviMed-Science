import { beforeEach, expect, it, vi } from "vitest";
import { WEB_SESSION_ENDED_EVENT } from "./sessionLifecycle";
import { fetchSupplierEvidenceCard, supplierSourceUrl } from "./supplierEvidenceClient";

const authenticatedFetch = vi.hoisted(() => vi.fn());
vi.mock("./apiClient", async original => ({ ...await original<typeof import("./apiClient")>(), fetchWithWebAuth: authenticatedFetch, webApiBase: "/api" }));
beforeEach(() => vi.resetAllMocks());

const response = () => ({
  zone: { id: "zone-1", slug: null, title: "治疗专题" },
  card: { id: "9007199254740993", title: "治疗证据", status: "current", sourceCount: 1, certainty: null },
  sections: [{ key: "result", title: "结果", paragraphs: [{ text: "原有结论", url: "javascript:alert(1)" }] }],
  sources: [{ url: "https://example.org/paper", label: "原文" }, { url: "data:text/html,unsafe", label: "无效链接" }],
});

it("uses the authenticated read boundary, keeps bigint ids exact and sanitizes source URLs", async () => {
  authenticatedFetch.mockResolvedValue(new Response(JSON.stringify({ data: response() })));
  const value = await fetchSupplierEvidenceCard("zone/with space", "9007199254740993");
  expect(authenticatedFetch).toHaveBeenCalledWith("/api/frontier/zones/zone%2Fwith%20space/source-cards/9007199254740993", { method: "GET" });
  expect(value.card.id).toBe("9007199254740993");
  expect(value.card.certainty).toBeNull();
  expect(value.sections[0].paragraphs[0]).toEqual({ text: "原有结论", url: null });
  expect(value.sources).toEqual([{ url: "https://example.org/paper", label: "原文" }]);
});

it("rejects malformed cards instead of silently displaying an empty successful read", async () => {
  authenticatedFetch.mockResolvedValue(new Response(JSON.stringify({ data: { ...response(), card: {} } })));
  await expect(fetchSupplierEvidenceCard("zone-1", "1")).rejects.toThrow("incomplete");
});

it("keeps the supplier's missing-body signal without making older responses claim full content", async () => {
  authenticatedFetch.mockResolvedValueOnce(new Response(JSON.stringify({ data: { ...response(), contentAvailable: false } })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ data: response() })));
  expect((await fetchSupplierEvidenceCard("zone-1", "9007199254740993")).contentAvailable).toBe(false);
  expect((await fetchSupplierEvidenceCard("zone-1", "9007199254740993")).contentAvailable).toBeUndefined();
});

it("retains an actual match reason without inventing one for older responses", async () => {
  authenticatedFetch.mockResolvedValueOnce(new Response(JSON.stringify({ data: { ...response(), matchReason: "  主要讨论本专区的治疗主题。  " } })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ data: response() })));
  expect((await fetchSupplierEvidenceCard("zone-1", "9007199254740993")).matchReason).toBe("主要讨论本专区的治疗主题。");
  expect((await fetchSupplierEvidenceCard("zone-1", "9007199254740993")).matchReason).toBeUndefined();
});

it("rejects a response belonging to an ended browser session", async () => {
  let resolve!: (value: Response) => void;
  authenticatedFetch.mockReturnValue(new Promise<Response>(done => { resolve = done; }));
  const pending = expect(fetchSupplierEvidenceCard("zone-1", "9007199254740993")).rejects.toMatchObject({ name: "StaleSessionError" });
  window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT));
  resolve(new Response(JSON.stringify({ data: response() })));
  await pending;
});

it("refuses executable, relative and credential-bearing links", () => {
  for (const value of ["javascript:alert(1)", "data:text/html,unsafe", "/app/private", "//example.org", "https://fixture-user:test-only-password@example.org/", "file:///tmp/source", null]) expect(supplierSourceUrl(value)).toBeNull();
  expect(supplierSourceUrl("https://example.org/paper")).toBe("https://example.org/paper");
});
