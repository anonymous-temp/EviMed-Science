import { expect, it } from "vitest";
import { evidenceCardSourceLinks } from "./EvidenceCardPreviewDrawer";

it("only maps unambiguous provider URLs with a signed detail reference", () => {
  const links = evidenceCardSourceLinks([
    { url: { evimed: "https://example.org/paper", pubmed: "https://example.org/pubmed" }, searchCategory: "literature", detailRef: "paper+ref" },
    { fields: { url: "https://example.org/guide" }, searchCategory: "guidelines", detailRef: "guide-ref" },
    { url: "https://example.org/shared", searchCategory: "drugs", detailRef: "first" },
    { url: "https://example.org/shared", searchCategory: "literature", detailRef: "second" },
    { url: "https://example.org/unsigned", searchCategory: "literature" },
    { quote_type: "临床试验", registerNo: "NCT01234567", url: "https://example.org/trial" },
    { quote_type: "临床试验", id: "trial-id", url: "https://example.org/no-number" },
    { url: "/guide-details?id=relative", searchCategory: "guidelines", detailRef: "relative-ref" },
    { url: "javascript:alert(1)", searchCategory: "literature", detailRef: "signed" },
  ]);
  expect(links.get("https://example.org/paper")).toBe("/app/search/literature?detail=paper%2Bref");
  expect(links.get("https://example.org/pubmed")).toBe("/app/search/literature?detail=paper%2Bref");
  expect(links.get("https://www.evimed.com/guide-details?id=relative")).toBe("/app/search/guidelines?detail=relative-ref");
  expect(links.get("https://example.org/guide")).toBe("/app/search/guidelines?detail=guide-ref");
  expect(links.get("https://example.org/trial")).toBe("/app/search/trials?q=NCT01234567");
  expect(links.has("https://example.org/no-number")).toBe(false);
  expect(links.has("https://example.org/shared")).toBe(false);
  expect(links.has("https://example.org/unsigned")).toBe(false);
  expect(links.has("javascript:alert(1)")).toBe(false);
});
