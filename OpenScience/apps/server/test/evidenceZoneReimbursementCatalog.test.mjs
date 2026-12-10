import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { lookupProductReimbursement } from "../src/evidenceZoneReimbursementCatalog.mjs";

const now = new Date("2026-11-19T10:00:00+08:00");

test("the bundled artifact preserves every numbered listing, dosage-variant row, and covered herbal slice", () => {
  const { catalogs } = JSON.parse(readFileSync(new URL("../src/evidenceZoneReimbursementCatalog.json", import.meta.url), "utf8"));
  assert.deepEqual(catalogs.map(({ year, type, counts, entries }) => [year, type, counts, entries.length]), [
    [2025, "basic", { numbered: 3253, variants: 662, herbal: 892, coldOtc: 47 }, 4854],
    [2025, "commercial", { numbered: 19, variants: 0, herbal: 0, coldOtc: 0 }, 19],
    [2026, "basic", { numbered: 3331, variants: 667, herbal: 885, coldOtc: 49 }, 4932],
    [2026, "commercial", { numbered: 28, variants: 0, herbal: 0, coldOtc: 0 }, 28],
  ]);
  assert.ok(catalogs.every(({ sha256, url }) => /^[a-f0-9]{64}$/u.test(sha256) && url.startsWith("https://www.nhsa.gov.cn/")));
});

test("dapagliflozin finds two official product rows while its indication remains unverified", () => {
  const result = lookupProductReimbursement({ product: "Dapagliflozin", indication: "心力衰竭" }, { now });
  assert.equal(result.status, "available");
  assert.deepEqual(result.facts.map((fact) => [fact.catalogItem, fact.catalogYear, fact.status]), [
    ["165", 2025, "effective"], ["163", 2026, "announced"],
  ]);
  assert.ok(result.facts.every((fact) => fact.catalogName === "达格列净片" && fact.coverageScope === "product"
    && fact.eventLabel === "目录药品条目" && fact.articleId === null && fact.url.endsWith("#page=16")));
});

test("the original deruxtecan limits and the China-time edition transition stay attached", () => {
  const query = { product: "Trastuzumab deruxtecan", indication: "HER2低表达乳腺癌" };
  const result = lookupProductReimbursement(query, { now });
  assert.deepEqual(result.facts.map((fact) => [fact.id, fact.catalogPage]), [
    ["nhsa-2025-basic-228", 157], ["nhsa-2026-basic-255", 142],
  ]);
  assert.match(result.facts[0].quote, /HER2/u);
  assert.equal(result.facts[0].coverageScope, "product");
  const { facts } = lookupProductReimbursement(query, { now: new Date("2026-12-31T16:00:00Z") });
  assert.deepEqual(facts.map((fact) => [fact.catalogYear, fact.status]), [[2026, "effective"]]);
});

test("lookups work outside alias examples without dropping salts or other active ingredients", () => {
  assert.ok(lookupProductReimbursement({ product: "恩格列净" }, { now }).facts.some((fact) => fact.catalogName === "恩格列净" && fact.dosageForm === "口服常释剂型"));
  assert.ok(lookupProductReimbursement({ product: "甲磺酸奥希替尼" }, { now }).facts.some((fact) => fact.catalogName === "甲磺酸奥希替尼片"));
  assert.ok(lookupProductReimbursement({ product: "阿莫西林" }, { now }).facts.some((fact) => fact.catalogName === "阿莫西林"));
  assert.ok(lookupProductReimbursement({ product: "达格列净" }, { now }).facts.every((fact) => !fact.catalogName.includes("二甲双胍")));
  assert.deepEqual(lookupProductReimbursement({ product: "泊基奥仑赛注射液(赛泊华)" }, { now }), { status: "available", facts: [] });
  assert.deepEqual(lookupProductReimbursement({ product: "  " }, { now }), { status: "unsupported", facts: [] });
});
