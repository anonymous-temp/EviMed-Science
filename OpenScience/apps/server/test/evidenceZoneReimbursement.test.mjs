import assert from "node:assert/strict";
import test from "node:test";
import { reimbursementForProduct } from "../src/evidenceZoneReimbursement.mjs";

const tirzepatide = { product: "替尔泊肽", indication: "2型糖尿病" };
const aumolertinib = {
  product: "Aumseqa（阿美替尼）",
  indication: "EGFR外显子19缺失或L858R突变的晚期非小细胞肺癌一线治疗，及EGFR T790M突变阳性晚期非小细胞肺癌治疗",
};
const asOf = new Date("2026-11-19T00:00:00+08:00");

test("the published and effective national catalog versions keep independent dates and scope", () => {
  const [current, next] = reimbursementForProduct(tirzepatide, asOf);
  assert.equal(current.id, "nhsa-2025-basic-35");
  assert.equal(current.status, "effective");
  assert.equal(current.effectiveFrom, "2026-01-01");
  assert.match(current.url, /a32f9f2f3fc046afaf08471f87456ce3\.pdf#page=128$/u);
  assert.equal(next.id, "nhsa-2026-basic-37");
  assert.equal(next.status, "announced");
  assert.equal(next.effectiveFrom, "2027-01-01");
  assert.equal(next.agreementFrom, "2026-01-01");
  assert.match(next.quote, /二甲双胍和\/或磺脲类药物治疗血糖仍控制不佳/u);
  assert.deepEqual(reimbursementForProduct(tirzepatide, new Date("2026-11-13T23:59:59+08:00")).map(row => row.id), [current.id]);
  const [effective] = reimbursementForProduct(tirzepatide, new Date("2026-12-31T16:00:00Z"));
  assert.equal(effective.id, next.id);
  assert.equal(effective.status, "effective");
  assert.equal(reimbursementForProduct(tirzepatide, new Date("2026-12-31T16:00:00Z")).length, 1);
  assert.deepEqual(reimbursementForProduct(tirzepatide, new Date("2028-01-01T00:00:00+08:00")), []);
});

test("aumolertinib retains the mutation and prior treatment requirements on the matching dossier", () => {
  const [current, next] = reimbursementForProduct(aumolertinib, asOf);
  assert.equal(current.id, "nhsa-2025-basic-161");
  assert.equal(current.agreementThrough, "2026-12-31");
  assert.equal(next.id, "nhsa-2026-basic-175");
  assert.match(next.quote, /外显子19缺失或外显子21\(L858R\).*一线治疗/u);
  assert.match(next.quote, /治疗时或治疗后出现疾病进展.*EGFR T790M突变阳性/u);
  assert.deepEqual(reimbursementForProduct({ ...aumolertinib, indication: "非小细胞肺癌" }, asOf), []);
});

test("commercial rows do not become basic coverage or transfer to a similar CAR-T product", () => {
  const indication = "成人复发或难治性大B细胞淋巴瘤";
  const [current, next] = reimbursementForProduct({ product: "瑞基奥仑赛注射液（倍诺达）", indication }, asOf);
  assert.equal(current.coverageType, "commercial");
  assert.equal(current.status, "effective");
  assert.match(current.detail, /以商业保险合同为准/u);
  assert.equal(next.coverageType, "basic");
  assert.equal(next.status, "announced");
  assert.match(next.quote, /经过二线或以上系统性治疗/u);
  assert.equal(reimbursementForProduct({ product: "瑞基奥仑赛", indication }, new Date("2027-01-01T00:00:00+08:00")).length, 1);
  assert.deepEqual(reimbursementForProduct({ product: "泊基奥仑赛注射液(赛泊华)", indication }, asOf), []);
  assert.deepEqual(reimbursementForProduct({ product: "替尔泊肽", indication: "肥胖" }, asOf), []);
  assert.deepEqual(reimbursementForProduct({ product: "司美格鲁肽片", indication: "2型糖尿病" }, asOf), []);
});
