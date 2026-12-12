import assert from "node:assert/strict";
import test from "node:test";
import { readEvidenceZoneCatalogChanges as read } from "../src/evidenceZoneCatalogChanges.mjs";

test("browse and paginate the two official versions without a typed query", () => {
  const first = read({ change: "added", limit: 7 });
  assert.equal(first.status, "ready");
  assert.equal(first.from.year, 2025);
  assert.equal(first.to.year, 2026);
  assert.equal(first.to.effectiveOn, "2027-01-01");
  assert.ok(first.total > 7);
  assert.equal(first.total, first.counts.added);
  assert.equal(first.changes.length, 7);
  assert.ok(first.changes.every(row => row.kind === "added" && row.before === null && row.after.url.includes("#page=")));
  const second = read({ change: "added", limit: 7, page: 2 });
  assert.ok(second.changes.every(row => !first.changes.some(item => item.id === row.id)));
  assert.equal(read({ from: 2024, to: 2026 }).status, "unsupported");
});

test("basic and commercial transitions are linked to the correct source catalogs", () => {
  const basic = read({ q: "瑞基奥仑赛注射液" }).changes.find(row => row.name === "瑞基奥仑赛注射液");
  assert.equal(basic?.kind, "added");
  assert.equal(basic.after.number, "297");
  assert.match(basic.after.url, /9d2d8daed97e442a8c42f1eb67193c4e\.pdf#page=149$/u);
  const commercial = read({ type: "commercial", q: "倍诺达" });
  assert.equal(commercial.total, 1);
  assert.equal(commercial.changes[0].kind, "removed");
  assert.match(commercial.changes[0].before.url, /da298734646c4a4ca1b5ca612ee23fb1\.pdf#page=4$/u);
});

test("section moves, printed name grouping and original eligibility changes are reconciled", () => {
  const upadacitinib = read({ q: "乌帕替尼缓释片" }).changes;
  assert.equal(upadacitinib.length, 1);
  assert.deepEqual([upadacitinib[0].kind, upadacitinib[0].before.section, upadacitinib[0].after.section], ["changed", "negotiated-western", "western"]);
  const sustained = read({ q: "西格列汀二甲双胍缓释片" }).changes;
  assert.equal(sustained.length, 1);
  assert.equal(sustained[0].kind, "changed");
  assert.match(sustained[0].name, /Ⅱ$/u);
  const aumolertinib = read({ q: "甲磺酸阿美替尼" }).changes[0];
  assert.ok(aumolertinib.fields.includes("scope"));
  assert.match(aumolertinib.after.scope, /联合培美曲塞和铂类化疗药物/u);
  assert.equal(read({ q: "达格列净" }).total, 0, "an edition's renumbering alone does not change coverage");
});

test("the 2026 herbal consolidated aliases are handled as renames without a false removal", () => {
  const result = read({ q: "紫草" });
  assert.equal(result.total, 2);
  assert.ok(result.changes.every(row => row.kind === "changed" && row.after.name === "紫草(内蒙紫草、新疆紫草)"));
  assert.equal(read({ q: "紫珠叶" }).total, 0);
  assert.equal(read({ q: "人高血糖素" }).changes[0].kind, "changed");
});
