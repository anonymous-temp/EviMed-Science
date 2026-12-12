import type { EvimedSearchCategory, EvimedSearchFacets, EvimedSearchFilters } from "./evimedSearchClient";

export interface EvimedAppliedSearchFilter {
  key: string;
  label: string;
  clear: Record<string, string | null>;
}

const FACET_LABELS = {
  articleType: "研究类型", keyWords: "关键词", p: "研究对象（P）", ic: "干预 / 对照（I/C）",
  jcrPartition: "期刊分区（JCR）", journalPartition: "核心期刊", zdzs: "制定者", keywords: "关键词",
  sType: "类型", firstLevelDepartment: "科室", secondLevelDepartment: "科室", studyType: "研究类型",
  testPhase: "试验阶段", recruitmentStatus: "招募状态", associatedArticles: "关联文章", clinicalSourceDb: "来源",
} as const;
type FacetKey = keyof typeof FACET_LABELS;

function selectedFacetKeys(category: EvimedSearchCategory, filters: EvimedSearchFilters): FacetKey[] {
  if (category === "literature") return ["articleType", "keyWords", "p", "ic", ...(filters.language === "en" ? ["jcrPartition" as const] : []), "journalPartition"];
  if (category === "guidelines") return ["zdzs", "keywords", "sType", filters.secondLevelDepartment?.length ? "secondLevelDepartment" : "firstLevelDepartment"];
  if (category === "trials") return filters.source === "2" ? ["clinicalSourceDb"]
    : filters.source === "1" ? ["testPhase", "recruitmentStatus", "associatedArticles"] : ["studyType", "testPhase"];
  return [];
}

function rangeLabel(min: number | undefined, max: number | undefined): string {
  return min === undefined ? `≤ ${max}` : max === undefined ? `≥ ${min}` : `${min}–${max}`;
}

/** Summarize applied constraints without counting ordering or the default trial registry. */
export function evimedAppliedSearchFilters(category: EvimedSearchCategory, filters: EvimedSearchFilters, facets?: EvimedSearchFacets): EvimedAppliedSearchFilter[] {
  const applied: EvimedAppliedSearchFilter[] = [];
  const group = (key: keyof EvimedSearchFilters) => facets?.groups.find((item) => item.key === key);
  const optionLabel = (key: keyof EvimedSearchFilters, value: string) => {
    const label = group(key)?.options.find((item) => item.value === value)?.label;
    if (label) return label;
    if (key === "language" && value === "zh") return "中文";
    if (key === "language" && value === "en") return "英文";
    return value;
  };
  const add = (key: string, label: string, clear: Record<string, string | null>) => applied.push({ key, label, clear: { ...clear, page: null } });
  const scholarly = category === "literature" || category === "guidelines";

  if (filters.words) add("words", `结果中搜索：${filters.words}`, { words: null });
  if (scholarly && filters.language) add("language", `${group("language")?.label || "语言"}：${optionLabel("language", filters.language)}`, {
    language: null, jcrPartition: null,
    ...(["impact-high", "impact-low"].includes(filters.sort ?? "") ? { sort: null } : {}),
  });
  if (!scholarly && filters.source && !(category === "trials" && filters.source === "0")) {
    add("source", `${group("source")?.label || (category === "drugs" ? "药品来源" : "试验来源")}：${optionLabel("source", filters.source)}`, {
      source: null,
      ...(category === "trials" ? { minSampleSize: null, maxSampleSize: null, studyType: null, testPhase: null,
        recruitmentStatus: null, associatedArticles: null, clinicalSourceDb: null } : {}),
    });
  }
  if (category !== "drugs" && (filters.startYear !== undefined || filters.endYear !== undefined)) {
    const label = category === "trials" && filters.source !== "2" ? "注册年份" : "发表年份";
    add("years", `${label}：${rangeLabel(filters.startYear, filters.endYear)}`, { startYear: null, endYear: null, years: null });
  }
  if (category === "literature" && (filters.smallJcr !== undefined || filters.bidJcr !== undefined)) {
    add("impact", `影响因子：${rangeLabel(filters.smallJcr, filters.bidJcr)}`, { smallJcr: null, bidJcr: null });
  }
  if (category === "trials" && filters.source !== "2" && (filters.minSampleSize !== undefined || filters.maxSampleSize !== undefined)) {
    add("sample", `样本量：${rangeLabel(filters.minSampleSize, filters.maxSampleSize)}`, { minSampleSize: null, maxSampleSize: null });
  }
  for (const key of selectedFacetKeys(category, filters)) {
    const raw = filters[key];
    const values = Array.isArray(raw) ? raw : raw ? [raw] : [];
    if (!values.length) continue;
    add(key, `${group(key)?.label || FACET_LABELS[key]}：${values.map((value) => optionLabel(key, value)).join("、")}`,
      key === "firstLevelDepartment" || key === "secondLevelDepartment"
        ? { firstLevelDepartment: null, secondLevelDepartment: null } : { [key]: null });
  }
  return applied;
}
