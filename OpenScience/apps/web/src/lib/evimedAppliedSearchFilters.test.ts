import { describe, expect, it } from "vitest";
import type { EvimedSearchCategory, EvimedSearchFacets, EvimedSearchFilters } from "./evimedSearchClient";
import { evimedAppliedSearchFilters } from "./evimedAppliedSearchFilters";
import { parseEvimedSearchFilters, writeEvimedSearchFilters } from "./evimedSearchFilters";

function clearFilter(category: EvimedSearchCategory, filters: EvimedSearchFilters, key: string) {
  const params = writeEvimedSearchFilters(category, new URLSearchParams({ q: "diabetes", page: "5" }), filters);
  const applied = evimedAppliedSearchFilters(category, filters).find((item) => item.key === key);
  if (!applied) throw new Error(`Missing applied filter: ${key}`);
  for (const [name, value] of Object.entries(applied.clear)) {
    if (value === null) params.delete(name); else params.set(name, value);
  }
  expect(params.get("q")).toBe("diabetes");
  expect(params.has("page")).toBe(false);
  return parseEvimedSearchFilters(category, params);
}

describe("applied catalogue filters", () => {
  it("does not count ordering or the default trial source as constraints", () => {
    expect(evimedAppliedSearchFilters("literature", { sort: "newest", language: "" })).toEqual([]);
    expect(evimedAppliedSearchFilters("guidelines", { sort: "oldest" })).toEqual([]);
    expect(evimedAppliedSearchFilters("drugs", { source: "" })).toEqual([]);
    expect(evimedAppliedSearchFilters("trials", { source: "0" })).toEqual([]);
    expect(evimedAppliedSearchFilters("trials", {})).toEqual([]);
  });

  it("uses facet names for all selected values and keeps unavailable options visible by their actual value", () => {
    const facets: EvimedSearchFacets = { timeline: [], unavailable: [], groups: [
      { key: "language", label: "语言", options: [{ value: "en", label: "英文" }] },
      { key: "articleType", label: "研究类型", options: [{ value: "3", label: "随机对照试验" }] },
      { key: "jcrPartition", label: "JCR 分区", options: [{ value: "1", label: "Q1" }] },
    ] };
    const filters: EvimedSearchFilters = { words: "insulin", language: "en", sort: "impact-high", articleType: ["3", "missing-type"],
      keyWords: ["糖尿病"], p: ["成人"], ic: ["标准治疗"], jcrPartition: ["1"], journalPartition: ["SCI"] };
    const applied = evimedAppliedSearchFilters("literature", filters, facets);
    expect(applied.map((item) => item.label)).toEqual(["结果中搜索：insulin", "语言：英文", "研究类型：随机对照试验、missing-type",
      "关键词：糖尿病", "研究对象（P）：成人", "干预 / 对照（I/C）：标准治疗", "JCR 分区：Q1", "核心期刊：SCI"]);
    expect(applied.every((item) => item.clear.page === null)).toBe(true);
    expect(clearFilter("literature", filters, "articleType")).toEqual({ ...filters, articleType: undefined });
  });

  it("keeps language names readable while facets are unavailable and retains unknown selected values", () => {
    expect(evimedAppliedSearchFilters("literature", { language: "en", articleType: ["missing-type"] }).map((item) => item.label))
      .toEqual(["语言：英文", "研究类型：missing-type"]);
    expect(evimedAppliedSearchFilters("guidelines", { language: "zh" }).map((item) => item.label)).toEqual(["语言：中文"]);
  });

  it.each([
    [{ startYear: 2020, endYear: 2026 }, "发表年份：2020–2026"],
    [{ startYear: 2020 }, "发表年份：≥ 2020"],
    [{ endYear: 2026 }, "发表年份：≤ 2026"],
  ] as const)("groups the year bounds into one removable constraint: %j", (years, label) => {
    const filters = { ...years, words: "insulin", language: "zh" as const, sort: "newest" as const };
    expect(evimedAppliedSearchFilters("literature", filters).find((item) => item.key === "years"))
      .toEqual({ key: "years", label, clear: { startYear: null, endYear: null, years: null, page: null } });
    expect(clearFilter("literature", filters, "years")).toEqual({ words: "insulin", language: "zh", sort: "newest" });
  });

  it("preserves zero and decimal impact bounds as one constraint", () => {
    const filters: EvimedSearchFilters = { smallJcr: 0, bidJcr: 5.5, language: "en", sort: "newest" };
    expect(evimedAppliedSearchFilters("literature", filters).find((item) => item.key === "impact")?.label).toBe("影响因子：0–5.5");
    expect(clearFilter("literature", filters, "impact")).toEqual({ language: "en", sort: "newest" });
    expect(evimedAppliedSearchFilters("literature", { smallJcr: 0 })[0].label).toBe("影响因子：≥ 0");
    expect(evimedAppliedSearchFilters("literature", { bidJcr: 5.5 })[0].label).toBe("影响因子：≤ 5.5");
  });

  it.each(["impact-high", "impact-low", "newest"] as const)("clears the language-dependent filters while preserving compatible ordering: %s", (sort) => {
    const filters: EvimedSearchFilters = { language: "en", sort, jcrPartition: ["Q1"], journalPartition: ["SCI"], smallJcr: 2 };
    expect(clearFilter("literature", filters, "language")).toEqual({ language: "", sort: "newest",
      journalPartition: ["SCI"], smallJcr: 2 });
    expect(evimedAppliedSearchFilters("literature", { ...filters, language: "zh" }).map((item) => item.key)).not.toContain("jcrPartition");
  });

  it("summarizes guideline groups without counting the parent department twice", () => {
    const filters: EvimedSearchFilters = { language: "zh", zdzs: ["组织"], keywords: ["糖尿病"], sType: ["1"],
      firstLevelDepartment: ["内科"], secondLevelDepartment: ["心内科", "内分泌科"] };
    const facets: EvimedSearchFacets = { timeline: [], unavailable: [], groups: [
      { key: "sType", label: "类型", options: [{ value: "1", label: "共识" }] },
      { key: "secondLevelDepartment", label: "科室", options: [{ value: "心内科", label: "心血管内科", parent: "内科" }] },
    ] };
    const applied = evimedAppliedSearchFilters("guidelines", filters, facets);
    expect(applied.map((item) => item.key)).toEqual(["language", "zdzs", "keywords", "sType", "secondLevelDepartment"]);
    expect(applied.at(-1)?.label).toBe("科室：心血管内科、内分泌科");
    expect(applied.find((item) => item.key === "sType")?.label).toBe("类型：共识");
    expect(clearFilter("guidelines", filters, "secondLevelDepartment")).toEqual({ language: "zh", sort: "newest",
      zdzs: ["组织"], keywords: ["糖尿病"], sType: ["1"] });
    const parentOnly = evimedAppliedSearchFilters("guidelines", { firstLevelDepartment: ["内科"] });
    expect(parentOnly).toEqual([{ key: "firstLevelDepartment", label: "科室：内科",
      clear: { firstLevelDepartment: null, secondLevelDepartment: null, page: null } }]);
  });

  it("keeps drug source and result words separately removable", () => {
    const filters = { source: "FDA", words: "insulin" };
    const facets: EvimedSearchFacets = { timeline: [], unavailable: [], groups: [
      { key: "source", label: "说明书来源", options: [{ value: "FDA", label: "美国 FDA" }] },
    ] };
    expect(evimedAppliedSearchFilters("drugs", filters, facets).map((item) => item.label)).toEqual(["结果中搜索：insulin", "说明书来源：美国 FDA"]);
    expect(clearFilter("drugs", filters, "source")).toEqual({ source: "", words: "insulin" });
    expect(clearFilter("drugs", filters, "words")).toEqual({ source: "FDA" });
    expect(evimedAppliedSearchFilters("drugs", filters).at(-1)?.label).toBe("药品来源：FDA");
  });

  it("clears registry-dependent fields together while retaining trial years and result words", () => {
    const filters: EvimedSearchFilters = { source: "1", words: "insulin", startYear: 2020, endYear: 2026, minSampleSize: 0,
      maxSampleSize: 500, testPhase: ["Phase 3"], recruitmentStatus: ["Active, not recruiting/活跃，但未招募"], associatedArticles: ["1"] };
    const facets: EvimedSearchFacets = { timeline: [], unavailable: [], groups: [
      { key: "source", label: "数据来源", options: [{ value: "1", label: "ClinicalTrials.gov" }] },
      { key: "associatedArticles", label: "关联文章", options: [{ value: "1", label: "有" }] },
    ] };
    const applied = evimedAppliedSearchFilters("trials", filters, facets);
    expect(applied.map((item) => item.key)).toEqual(["words", "source", "years", "sample", "testPhase", "recruitmentStatus", "associatedArticles"]);
    expect(applied.find((item) => item.key === "source")).toEqual({ key: "source", label: "数据来源：ClinicalTrials.gov", clear: {
      source: null, minSampleSize: null, maxSampleSize: null, studyType: null, testPhase: null, recruitmentStatus: null,
      associatedArticles: null, clinicalSourceDb: null, page: null,
    } });
    expect(applied.find((item) => item.key === "years")?.label).toBe("注册年份：2020–2026");
    expect(applied.find((item) => item.key === "sample")?.label).toBe("样本量：0–500");
    expect(applied.find((item) => item.key === "recruitmentStatus")?.label).toBe("招募状态：Active, not recruiting/活跃，但未招募");
    expect(applied.find((item) => item.key === "associatedArticles")?.label).toBe("关联文章：有");
    expect(clearFilter("trials", filters, "source")).toEqual({ source: "0", words: "insulin", startYear: 2020, endYear: 2026 });
    expect(clearFilter("trials", filters, "sample")).toEqual({ ...filters, minSampleSize: undefined, maxSampleSize: undefined });
  });

  it("shows CENTRAL database names without adding filters unsupported by that source", () => {
    const filters: EvimedSearchFilters = { source: "2", clinicalSourceDb: "db-1", endYear: 2026, minSampleSize: 10, testPhase: ["stale"] };
    const facets: EvimedSearchFacets = { timeline: [], unavailable: [], groups: [
      { key: "clinicalSourceDb", label: "来源", options: [{ value: "db-1", label: "PubMed" }] },
    ] };
    expect(evimedAppliedSearchFilters("trials", filters, facets).map((item) => item.label)).toEqual(["试验来源：2", "发表年份：≤ 2026", "来源：PubMed"]);
    expect(clearFilter("trials", filters, "source")).toEqual({ source: "0", endYear: 2026 });
    expect(clearFilter("trials", filters, "clinicalSourceDb")).toEqual({ source: "2", endYear: 2026 });
  });

  it("includes ChiCTR study type without a redundant source constraint", () => {
    const filters: EvimedSearchFilters = { source: "0", studyType: ["观察性研究"], testPhase: ["其他/N/A"], maxSampleSize: 100 };
    expect(evimedAppliedSearchFilters("trials", filters).map((item) => item.label)).toEqual(["样本量：≤ 100", "研究类型：观察性研究", "试验阶段：其他/N/A"]);
    expect(clearFilter("trials", filters, "studyType")).toEqual({ source: "0", testPhase: ["其他/N/A"], maxSampleSize: 100 });
  });
});
