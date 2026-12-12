import assert from "node:assert/strict";
import test from "node:test";
import { regulatoryForProduct } from "../src/evidenceZoneRegulatory.mjs";

test("national regulatory evidence preserves the China label and excludes foreign brand decisions", () => {
  const diabetes = regulatoryForProduct({ product: "替尔泊肽", indication: "２ 型糖尿病" });
  assert.deepEqual(diabetes.map(({ region, date, eventType }) => [region, date, eventType]), [
    ["国内", "2024-05-15", "approval"],
  ]);
  assert.match(diabetes[0].referenceId, /HJ20240021/);
  assert.equal(diabetes[0].dateKind, "event");
  assert.equal(new URL(diabetes[0].url).hostname, "www.nmpa.gov.cn");
  assert.match(diabetes[0].indication, /成人2型糖尿病/);
  assert.deepEqual(regulatoryForProduct({ product: "Zepbound", indication: "Obesity" }), []);
  assert.deepEqual(regulatoryForProduct({ product: "Zepbound", indication: "2型糖尿病" }), []);
  assert.deepEqual(regulatoryForProduct({ product: "Mounjaro", indication: "肥胖" }), []);
  assert.deepEqual(regulatoryForProduct({ product: "替尔泊肽", indication: "青少年肥胖" }), []);
});

test("aumolertinib keeps the documented China conditional approval and its precise population", () => {
  const indication = "EGFR外显子19缺失或L858R突变的晚期非小细胞肺癌一线治疗，及EGFR T790M突变阳性晚期非小细胞肺癌治疗";
  const records = regulatoryForProduct({ product: "Aumseqa(阿美替尼)", indication });
  assert.deepEqual(records.map(({ eventType, region, date }) => [eventType, region, date]), [
    ["approval", "国内", "2020-05-14"],
  ]);
  assert.equal(records[0].eventLabel, "附条件获批");
  assert.equal(records[0].dateKind, "published");
  assert.match(records[0].indication, /EGFR-TKI治疗进展后的T790M/);
  assert.deepEqual(regulatoryForProduct({ product: "Aumseqa", indication: "EGFR外显子20插入突变非小细胞肺癌" }), []);
});

test("China's IM19 authorisation stays bound to the named product and approved population", () => {
  const indication = "成人复发或难治性大B细胞淋巴瘤(含弥漫性大B细胞淋巴瘤非特指型、3b级滤泡性淋巴瘤和高级别B细胞淋巴瘤)";
  const [record] = regulatoryForProduct({ product: "泊基奥仑赛注射液(赛泊华)", indication });
  assert.equal(record.agency, "国家药监局");
  assert.equal(record.dateKind, "published");
  assert.match(record.quote, /二线或以上系统性治疗/);
  assert.deepEqual(regulatoryForProduct({ product: "泊基奥仑赛注射液", indication: "多发性骨髓瘤" }), []);
  assert.deepEqual(regulatoryForProduct({ product: "Breyanzi", indication }), []);
});

test("the CDE review publication for dulaglutide stays distinct from its indication extension", () => {
  const records = regulatoryForProduct({ product: "Trulicity", indication: "成人2型糖尿病" });
  assert.deepEqual(records.map(({ eventLabel, date, dateKind }) => [eventLabel, date, dateKind]), [
    ["新增适应证", "2024-02-04", "published"],
    ["技术审评报告", "2019-08-02", "published"],
  ]);
  assert.match(records[0].quote, /联合胰岛素/);
  assert.equal(new URL(records[1].url).hostname, "www.cde.org.cn");
  assert.deepEqual(regulatoryForProduct({ product: "Trulicity", indication: "1型糖尿病" }), []);
});

test("the HER2 and SGLT2 reports match the documented formulation and indication", () => {
  const [oncology] = regulatoryForProduct({ product: "德曲妥珠单抗", indication: "HER2阳性转移性乳腺癌" });
  assert.match(oncology.url, /#page=106$/);
  assert.match(oncology.indication, /既往接受过一种或一种以上抗HER2药物/);
  assert.deepEqual(regulatoryForProduct({ product: "德曲妥珠单抗", indication: "HER2低表达转移性乳腺癌" }), []);

  const [henagliflozin] = regulatoryForProduct({ product: "恒格列净", indication: "Type 2 Diabetes" });
  assert.equal(henagliflozin.referenceId, "XZXK-2021-299");
  const [combination] = regulatoryForProduct({ product: "达格列净二甲双胍缓释片（Ⅲ）", indication: "2型糖尿病" });
  assert.match(combination.url, /#page=88$/);
  assert.deepEqual(regulatoryForProduct({ product: "达格列净", indication: "2型糖尿病" }), []);
});
