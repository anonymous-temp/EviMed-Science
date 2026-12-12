import { beforeEach, expect, it, vi } from "vitest";
import { evidenceZoneRequest, evidenceCardsPage, normalizeEvidenceCards, normalizePublishedEvidence, readEvidenceZoneInfo, readEvidenceZoneRelationship, zoneNumber, normalizeEvidenceZone, normalizeEvidenceZones, normalizeZoneBackground, normalizeZoneClassifications, safeEvidenceUrl } from "./evimedEvidenceZoneClient";
import { WEB_SESSION_ENDED_EVENT } from "./sessionLifecycle";
const authenticatedFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/apiClient", async importOriginal => ({ ...await importOriginal<typeof import("./apiClient")>(), webApiBase: "/api", fetchWithWebAuth: authenticatedFetch }));
beforeEach(() => authenticatedFetch.mockReset());
it("unwraps the hosted envelope exactly once through actual productRequest and forwards cancellation", async () => {
  const payload = [{ id: 4, title: "Synthetic evidence zone" }];
  authenticatedFetch.mockResolvedValue(new Response(JSON.stringify({ data: payload })));
  const signal = new AbortController().signal;
  await expect(evidenceZoneRequest("recommend", {}, signal)).resolves.toEqual(payload);
  expect(authenticatedFetch).toHaveBeenCalledWith("/api/evimed-evidence-zone/recommend", expect.objectContaining({ method: "POST", body: "{}", signal }));
});
it("preserves false, zero, null and nested domain fields", async () => {
  for (const payload of [false, 0, null, { data: "domain field", list: [] }]) {
    authenticatedFetch.mockResolvedValueOnce(new Response(JSON.stringify({ data: payload })));
    await expect(evidenceZoneRequest("create-permission")).resolves.toEqual(payload);
  }
});
it("rejects an old account response when transport cancellation was ignored", async () => {
  let resolve!: (response: Response) => void;
  authenticatedFetch.mockReturnValue(new Promise<Response>(done => { resolve = done; }));
  const rejected = expect(evidenceZoneRequest("following")).rejects.toMatchObject({ name: "StaleSessionError" });
  window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT));
  resolve(new Response(JSON.stringify({ data: [{ id: "private-old-account" }] })));
  await rejected;
});
it("keeps missing metrics unknown, retains real zeroes and source ownership", () => {
  expect(normalizeEvidenceZone({ id: 1, name: "Zone", followers: 0, evidenceCount: "0", isMyTopic: "1" })).toMatchObject({ id: "1", title: "Zone", followers: 0, evidenceCount: 0, mine: true, followed: true });
  expect(normalizeEvidenceZone({ id: 2 })).toMatchObject({ followers: null, evidenceCount: null });
  expect(normalizeEvidenceZones({ list: [{ id: 1, title: "valid" }, { title: "missing-id" }] })).toHaveLength(1);
});
it("renders only session-bound logo references without fetching provider URLs directly", () => {
  expect(normalizeEvidenceZone({ id: 1, logo: "https://image.evimed.com/a.png", logoRef: "signed_image-ref" }).logo).toBe("/api/evimed-evidence-zone/logo/signed_image-ref");
  for (const logoRef of [undefined, "", "../image", "https://example.com/a", "bad?key=value", "a".repeat(20_001)]) {
    expect(normalizeEvidenceZone({ id: 1, logo: "https://image.evimed.com/a.png", logoRef }).logo).toBe("");
  }
});
it("accepts flat/nested pagination and explicit bounds before guessed lengths", () => {
  const rows = [{ id: 1, name: "A", card: "证据卡片" }, { id: 2, cardName: "B", score: "4.5", commentCount: 0 }];
  expect(evidenceCardsPage({ list: { list: rows, pages: 2, total: 100 } }, 2, 20)).toMatchObject({ hasMore: false, total: 100 });
  expect(evidenceCardsPage({ list: rows, total: 2 }, 1, 20)).toMatchObject({ hasMore: false, total: 2 });
  expect(evidenceCardsPage({ list: rows }, 1, 2)).toMatchObject({ hasMore: true, total: null });
  expect(normalizeEvidenceCards({ list: { list: rows } })).toMatchObject([{ kind: "knowledge", score: null }, { kind: "academic", score: 4.5, commentCount: 0 }]);
});
it("keeps pagination usable when the provider returns a zero alongside records", () => {
  const rows = [{ id: 1 }, { id: 2 }];
  expect(evidenceCardsPage({ list: { list: rows, pages: 0, total: 0 } }, 1, 2)).toMatchObject({ hasMore: true, total: null });
  expect(evidenceCardsPage({ list: { list: rows, pages: 2, total: 0 }, total: 3 }, 1, 2)).toMatchObject({ hasMore: true, total: 3 });
  expect(evidenceCardsPage({ list: [], total: 0, pages: 0 }, 1, 2)).toMatchObject({ items: [], hasMore: false, total: 0 });
});
it("retains classification hierarchy and parses wrapped background as data", () => {
  expect(normalizeZoneClassifications([{ id: 1, title: "疾病领域", children: [{ id: 2, name: "心血管" }] }])).toEqual([{ id: "1", title: "疾病领域", parentId: "" }, { id: "2", title: "心血管", parentId: "1" }]);
  const background = { zones: [{ zone_id: 9, app_background: { title: "背景", lead: "Overview [1]", sections: [{ title: "Evidence", content: "<script>alert(1)</script>" }], references: [{ num: 1, title: "Source" }] } }] };
  expect(normalizeZoneBackground(JSON.stringify(JSON.stringify(background)), "9")).toMatchObject({ title: "背景", lead: "Overview [1]", sections: [{ title: "Evidence", text: "<script>alert(1)</script>" }], references: [{ num: 1, title: "Source" }] });
  expect(normalizeZoneBackground("not JSON", "9").sections).toEqual([]);
});
it("allows only credential-free HTTP links", () => {
  expect(safeEvidenceUrl("https://example.com/a")).toBe("https://example.com/a");
  expect(safeEvidenceUrl("javascript:alert(1)")).toBeUndefined();
  expect(safeEvidenceUrl("https://name:test-only-password@example.com/")).toBeUndefined();
});

it("maps profile published-evidence keys without losing academic records", () => {
  expect(normalizePublishedEvidence({ list: [{ evidenceId: 42, evidenceName: "Published evidence", createTime: "2026-11-03" }] })).toMatchObject([{ id: "42", title: "Published evidence", kind: "academic" }]);
});

it("rejects missing page data, mismatched info and non-numeric count values", () => {
  expect(() => evidenceCardsPage(null, 1, 20)).toThrow();
  expect(() => evidenceCardsPage({}, 1, 20)).toThrow();
  expect(() => readEvidenceZoneInfo({ id: 2 }, "1")).toThrow();
  expect(zoneNumber([], {}, " ", false)).toBeNull();
  expect(normalizeEvidenceZone({ id: 1, evidence: [] }).evidenceCount).toBeNull();
});

it("keeps raw full-page continuation when malformed records are filtered", () => {
  expect(evidenceCardsPage({ list: [{ id: 1 }, { name: "Missing id" }] }, 1, 2)).toMatchObject({ hasMore: true, total: null });
});

it("reads account relationship from complete membership lists without trusting description flags", () => {
  expect(readEvidenceZoneRelationship("1", [], { list: [{ id: 1, isFollow: 0 }] })).toEqual({ mine: false, followed: true });
  expect(readEvidenceZoneRelationship("1", { records: [{ id: 1 }] }, [])).toEqual({ mine: true, followed: true });
  expect(readEvidenceZoneRelationship("1", [], { rows: [{ id: "2" }] })).toEqual({ mine: false, followed: false });
  for (const invalid of [null, {}, false, [{ title: "Missing identity" }]]) {
    expect(() => readEvidenceZoneRelationship("1", [], invalid)).toThrow("membership list is unavailable");
    expect(() => readEvidenceZoneRelationship("1", invalid, [])).toThrow("membership list is unavailable");
  }
});
