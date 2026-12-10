import assert from "node:assert/strict";
import { test } from "node:test";

import { guidelinesForProduct } from "../src/evidenceZoneGuidelines.mjs";

test("reviewed guidelines match the current product dossiers and retain the recommendation population", () => {
  const diabetes = guidelinesForProduct({ product: "替尔泊肽", indication: "2型糖尿病" });
  assert.deepEqual(diabetes.map((fact) => [fact.date, fact.recommendationScope]), [
    ["2026-10-02", "product"],
    ["2025-12-08", "product"],
  ]);
  assert.match(diabetes[0].detail, /肥胖及阻塞性睡眠呼吸暂停/);
  assert.match(diabetes[1].detail, /超重或肥胖/);

  const egfr = guidelinesForProduct({
    product: "Aumseqa（阿美替尼）",
    indication: "EGFR外显子19缺失或L858R突变的晚期非小细胞肺癌一线治疗，及EGFR T790M突变阳性晚期非小细胞肺癌治疗",
  });
  assert.equal(egfr.length, 1);
  assert.equal(egfr[0].recommendationScope, "product");
  assert.match(egfr[0].detail, /一线治疗选项.*耐药后发生广泛进展且 T790M 阳性/);

  for (const indication of [
    "成人复发或难治性大B细胞淋巴瘤",
    "成人复发或难治性大B细胞淋巴瘤(含弥漫性大B细胞淋巴瘤非特指型、3b级滤泡性淋巴瘤和高级别B细胞淋巴瘤)",
  ]) {
    const lbcl = guidelinesForProduct({ product: "泊基奥仑赛注射液(赛泊华)", indication });
    assert.equal(lbcl.length, 1);
    assert.equal(lbcl[0].recommendationScope, "indication");
    assert.match(lbcl[0].detail, /至少两线治疗且二线未接受抗 CD19 CAR-T/);
  }

  for (const fact of [...diabetes, ...egfr]) {
    assert.equal(fact.kind, "guideline");
    assert.equal(fact.dateKind, "published");
    assert.equal(new URL(fact.url).protocol, "https:");
  }
});

test("reviewed recommendations do not spread to a different product, disease, or lung cancer setting", () => {
  for (const [product, indication] of [
    ["司美格鲁肽", "2型糖尿病"],
    ["替尔泊肽", "妊娠期糖尿病"],
    ["阿美替尼", "非小细胞肺癌"],
    ["阿美替尼", "EGFR突变阳性术后辅助治疗"],
    ["泊基奥仑赛", "复发或难治性多发性骨髓瘤"],
    ["雷尼基奥仑赛", "成人复发或难治性大B细胞淋巴瘤"],
  ]) {
    assert.deepEqual(guidelinesForProduct({ product, indication }), []);
  }
});
