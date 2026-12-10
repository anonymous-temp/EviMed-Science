import assert from "node:assert/strict";
import test from "node:test";
import { completeEvidenceZoneProducts, projectEvidenceZoneProducts, selectedEvidenceZoneProduct } from "../src/evidenceZoneProducts.mjs";
import { FrontierTagVocabulary, tagKey } from "../src/frontierTags.mjs";

const word = (id, slug, kind, name, nameEn, broaderId = null) => ({
  id, slug, kind, name, nameEn, broaderId, specialties: [], meshUi: null, mergedInto: null, state: "active",
});
const vocabulary = new FrontierTagVocabulary([
  word(1, "semaglutide", "drug", "司美格鲁肽", "Semaglutide"),
  word(2, "diabetes", "disease", "糖尿病", "Diabetes Mellitus"),
  word(3, "type2", "disease", "2型糖尿病", "Type 2 Diabetes", 2),
  word(4, "type1", "disease", "1型糖尿病", "Type 1 Diabetes", 2),
  word(5, "glp1", "drug-class", "GLP-1 受体激动剂", "GLP-1 Receptor Agonist"),
], [
  { alias: "Ozempic", key: tagKey("Ozempic"), tagId: 1 },
  { alias: "成人2型糖尿病", key: tagKey("成人2型糖尿病"), tagId: 3 },
]);
const project = (rows, truncated = false) => projectEvidenceZoneProducts(rows, { vocabulary, timeZone: "Asia/Shanghai", truncated });
const research = (public_id, drugs, diseases, title_raw) => ({
  public_id, role: "research", entities: { drugs, diseases }, title_raw,
  primary_source_id: "journal-1", source_name: "Journal name", canonical_url: "https://example.org/source",
  published_at: "2026-11-13T08:00:00Z", date_precision: "day",
});
const field = (text, quote = text) => ({ text, quote });
const regulatory = (public_id, product, indication, title, extra = {}) => ({
  ...research(public_id, [], [], title), role: "approval", canonical_url: `https://www.nmpa.gov.cn/yaopin/${public_id}.html`,
  track_facts: { kind: "approval", approval: "new-drug", drug: field(product), indication: field(indication),
    agency: { key: "nmpa" }, date: { value: "2026-11-12", quote: "12 November 2026" }, ...extra },
});

test("only exact bilingual names share a profile; a branded product and a qualified population keep their own labels", () => {
  const english = research("a", ["Semaglutide"], ["Type 2 Diabetes"], "Semaglutide in Type 2 Diabetes");
  const chinese = research("b", ["司美格鲁肽"], ["2 型糖尿病"], "司美格鲁肽治疗2型糖尿病的研究");
  const brand = regulatory("c", "Ozempic", "2型糖尿病", "Regulatory report on Ozempic");
  const adults = regulatory("d", "司美格鲁肽", "成人2型糖尿病", "Regulatory report on adult indications");
  const result = project([english, chinese, brand, adults]);
  const core = result.profiles.find((profile) => profile.product === "司美格鲁肽" && profile.indication === "2型糖尿病");
  assert.equal(result.profiles.length, 3);
  assert.deepEqual(core.research.map((fact) => fact.id), ["a", "b"]);
  assert.equal(project([chinese, english]).profiles[0].id, core.id);
  assert.equal(result.profiles.find((profile) => profile.product === "Ozempic").approvals[0].id, "c");
  assert.equal(result.profiles.find((profile) => profile.indication === "成人2型糖尿病").approvals[0].id, "d");
});

test("ambiguous co-occurrence, unnamed conditions, a class, and a disease subtype cannot produce incorrect research pairs", () => {
  const items = [
    research("ambiguous", ["司美格鲁肽", "替尔泊肽"], ["2型糖尿病"], "司美格鲁肽和替尔泊肽治疗2型糖尿病比较"),
    research("mentions-only", ["司美格鲁肽"], ["2型糖尿病"], "司美格鲁肽减重研究"),
    research("class", ["GLP-1 受体激动剂"], ["2型糖尿病"], "GLP-1受体激动剂和2型糖尿病"),
    research("subtype", ["司美格鲁肽"], ["糖尿病"], "司美格鲁肽在1型糖尿病的研究"),
    research("missing", ["司美格鲁肽"], [], "司美格鲁肽"),
  ];
  assert.deepEqual(project(items, true), { profiles: [], coverage: { itemsReviewed: 5, unassigned: 5, truncated: true } });
});

test("dossier approvals show official Chinese sources and preserve quoted indications and separate dates", () => {
  const decision = regulatory("decision", "司美格鲁肽", "成人2型糖尿病", "国家药监局批准新增适应证");
  const noDecisionDate = regulatory("notice", "司美格鲁肽", "成人2型糖尿病", "国家药监局发布审批公告", { date: null });
  const uncertainDate = { ...noDecisionDate, public_id: "unmarked", date_precision: "inferred", canonical_url: "https://www.nmpa.gov.cn/yaopin/unmarked.html" };
  const foreign = regulatory("foreign", "司美格鲁肽", "成人2型糖尿病", "CHMP 建议批准一项适应证", { agency: { key: "ema" } });
  const media = { ...decision, public_id: "media", canonical_url: "https://www.nmpa.gov.cn.example.org/report" };
  const notAttributed = regulatory("unquoted", "司美格鲁肽", "成人2型糖尿病", "监管动态", { indication: field("成人2型糖尿病", "") });
  const result = project([decision, noDecisionDate, uncertainDate, foreign, media, notAttributed]);
  const [approval, notice, inferred] = result.profiles[0].approvals;
  assert.deepEqual(result.profiles[0].approvals.map(fact => fact.id), ["decision", "notice", "unmarked"]);
  assert.equal(approval.kind, "regulatory");
  assert.equal(approval.quote, "成人2型糖尿病");
  assert.equal(approval.agency, "国家药监局");
  assert.equal(approval.date, "2026-11-12");
  assert.equal(approval.dateKind, "event");
  assert.equal(notice.date, "2026-11-13");
  assert.equal(notice.dateKind, "published");
  assert.equal(inferred.date, null);
  assert.equal(inferred.dateKind, null);
  assert.equal(result.coverage.unassigned, 1);
});

test("guidelines require a quoted recommendation for both identities and generic policy does not become reimbursement evidence", () => {
  const article = {
    ...research("guideline", ["司美格鲁肽"], ["2型糖尿病"], "指南更新"),
    role: "guideline", track_facts: { kind: "guideline", scope: field("2型糖尿病"),
      recommendations: [field("另一条适应证的说明", "肥胖患者使用司美格鲁肽"), field("指南给出的产品比较", "2型糖尿病人群的司美格鲁肽比较")],
    },
  };
  const relatedOnly = { ...article, public_id: "related", track_facts: { ...article.track_facts,
    recommendations: [field("药物类别说明", "2型糖尿病人群的 GLP-1 受体激动剂比较")] } };
  const policy = { ...article, public_id: "policy", role: "policy", title_raw: "司美格鲁肽与2型糖尿病政策介绍" };
  const result = project([article, relatedOnly, policy]);
  const [profile] = result.profiles;
  assert.deepEqual(profile.guidelines.map((fact) => fact.id), ["guideline"]);
  assert.equal(profile.guidelines[0].quote, "2型糖尿病人群的司美格鲁肽比较");
  assert.deepEqual(profile.reimbursement, []);
  assert.equal(result.coverage.unassigned, 2);
});

test("a direct official record replaces its matching headline but keeps a separately dated decision", () => {
  const title = "国家药监局批准泊基奥仑赛注射液上市";
  const article = regulatory("duplicate", "泊基奥仑赛注射液(赛泊华)", "成人复发或难治性大B细胞淋巴瘤", title, {
    agency: { key: "nmpa" }, date: { value: "2026-11-06", quote: "2026-11-06" },
  });
  const older = { ...article, public_id: "separately-dated", canonical_url: "https://www.nmpa.gov.cn/yaopin/older-record.html",
    track_facts: { ...article.track_facts, date: { value: "2025-10-01", quote: "2025-10-01" } } };
  const { profiles } = project([article, older]);
  const [profile] = completeEvidenceZoneProducts(profiles, [article], { vocabulary, timeZone: "Asia/Shanghai", now: new Date("2026-11-19") });
  assert.deepEqual(profile.approvals.map(({ id, articleId }) => [id, articleId]), [
    ["regulatory-nmpa-im19-original", null], ["separately-dated", "separately-dated"],
  ]);
});

test("an exact bilingual glossary candidate helps look up the qualified indication without changing the profile", () => {
  const localVocabulary = new FrontierTagVocabulary([
    word(1, "drug", "drug", "德曲妥珠单抗", "Trastuzumab Deruxtecan"),
    { ...word(2, "her2-metastatic", "disease", "HER2阳性转移性乳腺癌", "HER2-Positive Metastatic Breast Cancer"), state: "candidate" },
  ], []);
  const pair = selectedEvidenceZoneProduct({ product: "德曲妥珠单抗", indication: "HER2阳性转移性乳腺癌" }, localVocabulary);
  assert.equal(pair.profile.indication, "HER2阳性转移性乳腺癌");
  assert.deepEqual(pair.sourceQuery.productTerms, ["德曲妥珠单抗", "Trastuzumab Deruxtecan"]);
  assert.deepEqual(pair.sourceQuery.indicationTerms, ["HER2阳性转移性乳腺癌", "HER2-Positive Metastatic Breast Cancer"]);
});
