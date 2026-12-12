import { beforeEach, expect, it, vi } from "vitest";
import { approveFactoryReview, canProcessFactoryReview, canRegenerateFactoryReview, factoryReviewPage, normalizeFactoryReview, regenerateFactoryReview } from "./evimedEvidenceFactoryClient";
const request = vi.hoisted(() => vi.fn());
vi.mock("./evimedEvidenceZoneClient", async original => ({ ...await original<typeof import("./evimedEvidenceZoneClient")>(), evidenceZoneRequest: request }));
beforeEach(() => request.mockReset().mockResolvedValue({ accepted: true }));
const row = () => normalizeFactoryReview({ infoId: "review-7", evidenceId: "evidence-info-12", reviewUserId: "reviewer-3", reviewRef: "session-proof", name: "A card", topicName: "A topic" })!;

it("keeps review identity distinct from the evidence detail and uses provider aliases", () => {
  const item = normalizeFactoryReview({ evidenceInfoId: 7, dataId: 12, title: "A card", zoneId: "zone", zoneName: "A topic", userName: "A reviewer", summary: "<b>Summary</b>", infoStatus: 3 })!;
  expect(item).toMatchObject({ infoId: "7", evidenceId: "12", topicId: "zone", topicName: "A topic", author: "A reviewer", summary: "Summary", regenerating: true });
  expect(item.card).toMatchObject({ id: "12", kind: "knowledge" });
  expect(canProcessFactoryReview(item)).toBe(false);
  expect(canRegenerateFactoryReview(item)).toBe(false);
});

it("preserves unknown counts, accepts documented envelopes and rejects unavailable lists", () => {
  expect(factoryReviewPage({ pendingList: [{ id: 1 }] }, 1, 10)).toMatchObject({ total: null, hasMore: false });
  expect(factoryReviewPage({ list: [{ id: 1 }], total: 11, pages: 2 }, 1, 10)).toMatchObject({ total: 11, hasMore: true });
  expect(factoryReviewPage({ records: [] }, 2, 10)).toMatchObject({ total: null, hasMore: false });
  expect(() => factoryReviewPage({ status: "failed" }, 1, 10)).toThrow();
});

it("submits the original review identities and session proof for publication", async () => {
  await approveFactoryReview(row());
  expect(request).toHaveBeenCalledWith("process-review", { infoId: "review-7", action: "approve", reviewUserId: "reviewer-3", reviewRef: "session-proof" }, undefined);
});

it("permits regeneration without a reviewer id but never publication", async () => {
  const review = { ...row(), reviewUserId: "" };
  expect(canProcessFactoryReview(review)).toBe(false);
  expect(canRegenerateFactoryReview(review)).toBe(true);
  await expect(approveFactoryReview(review)).rejects.toThrow();
  await regenerateFactoryReview(review, "  Add the comparison group.  ");
  expect(request).toHaveBeenCalledWith("regenerate-card", { card_id: "evidence-info-12", evidence_focus: "Add the comparison group.", reviewRef: "session-proof" }, undefined);
});

it("rejects empty or oversized suggestions and missing authority before a request", async () => {
  for (const suggestion of ["  ", "x".repeat(301)]) await expect(regenerateFactoryReview(row(), suggestion)).rejects.toThrow();
  await expect(regenerateFactoryReview({ ...row(), reviewRef: "" }, "A suggestion")).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
