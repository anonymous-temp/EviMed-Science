import { EVIDENCE_ZONE_LIMITS } from "@evimed/domain";
import type { ZoneDefinition, ZoneDetail, ZoneSummary } from "@/lib/evidenceTopicClient";

export interface PlatformZoneDirectoryEntry {
  id: string;
  kind: "discipline" | "specialty" | "disease" | "extension";
  name: string;
  code: string | null;
  version: string;
  sourceUrl: string;
  sourceName: string;
  verified: boolean;
  matchKey: string;
  note: string;
}

const discipline = {
  kind: "discipline",
  version: "GB/T 13745—2009",
  sourceName: "国家标准《学科分类与代码》",
  sourceUrl: "https://std.samr.gov.cn/gb/search/gbDetailed?id=7a%2Bsull3JOA%3D&mode=p",
  verified: true,
} as const;

const specialty = {
  kind: "specialty",
  version: "1994 年公布，含 2010 年第四次修正",
  sourceName: "重庆市卫生健康委员会《医疗机构诊疗科目名录》",
  sourceUrl: "https://wsjkw.cq.gov.cn/ztzl_242/fzjs/gz/gwybmgz/202006/t20200601_7527761_wap.html",
  verified: true,
} as const;

const disease = {
  kind: "disease",
  version: "国家临床版 2.0（2022 汇总版）",
  sourceName: "国家卫生健康委《三级医院评审标准（2025 年版）》",
  sourceUrl: "https://www.nhc.gov.cn/yzygj/c100068/202506/25229edc80d34694b7debf54ddef9f9f.shtml",
  verified: false,
  code: null,
  note: "疾病主题按平台用名列出。评审标准已确认编码版本，对应条目名称与编码待原表核对。",
} as const;

// Names and codes below were checked against the original standard document and
// the health authority's published directory; this is a coverage set, not a full import.
const disciplineText = { ...discipline,
  sourceUrl: "https://kyy.njtech.edu.cn/__local/C/A6/D3/BCF7A81B9A2ADB3E6911A03218D_EF642747_1198AA.pdf?e=.pdf",
  sourceName: "GB/T 13745—2009 原文（南京工业大学科研院发布）",
} as const;
const specialtyText = { ...specialty,
  version: "1994 年公布条目",
  sourceUrl: "https://wjw.shanxi.gov.cn/zfxxgk/fdzdgknr/flfg/bmgz/202203/t20220310_5276217.shtml",
  sourceName: "山西省卫生健康委员会《关于下发医疗机构诊疗科目名录的通知》",
} as const;

export const PLATFORM_ZONE_CATALOGUE: readonly PlatformZoneDirectoryEntry[] = [
  { ...discipline, id: "discipline-endocrinology", name: "内分泌病学与代谢病学", code: "3202440", matchKey: "endocrinology", note: "临床医学下的内科学分支。" },
  { ...discipline, id: "discipline-oncology", name: "肿瘤学", code: "32067", matchKey: "oncology", note: "临床医学下的二级学科。" },
  { ...discipline, id: "discipline-cardiology", name: "心血管病学", code: "3202410", matchKey: "cardiology", note: "临床医学下的内科学分支。" },
  { ...disciplineText, id: "discipline-neurology", name: "神经病学", code: "32054", matchKey: "neurology", note: "临床医学下的二级学科。" },
  { ...disciplineText, id: "discipline-respiratory", name: "呼吸病学", code: "3202415", matchKey: "respiratory", note: "内科学分支。" },
  { ...disciplineText, id: "discipline-hematology", name: "血液病学", code: "3202430", matchKey: "hematology", note: "内科学分支。" },
  { ...disciplineText, id: "discipline-nephrology", name: "肾脏病学", code: "3202435", matchKey: "nephrology", note: "内科学分支。" },
  { ...disciplineText, id: "discipline-dermatology", name: "皮肤病学", code: "32047", matchKey: "dermatology", note: "临床医学下的二级学科。" },
  { ...disciplineText, id: "discipline-infectious-disease", name: "感染性疾病学", code: "3202455", matchKey: "infectious-disease", note: "内科学分支，不与诊疗科目中的传染科混同。" },
  { ...disciplineText, id: "discipline-radiology", name: "临床诊断学", code: "32011", matchKey: "radiology", note: "影像相关主题关联其上位学科，不将影像标签当作独立诊疗资质。" },
  { ...disciplineText, id: "discipline-pharmacy", name: "药学", code: "350", matchKey: "pharmacy", note: "一级学科；不以药学标签虚构诊疗科目。" },
  { ...disciplineText, id: "discipline-rehabilitation", name: "康复医学", code: "3201410", matchKey: "rehabilitation", note: "保健医学下的分支。" },
  { ...disciplineText, id: "discipline-intensive-care", name: "重症医学", code: "32058", matchKey: "intensive-care", note: "临床医学下的二级学科；需明确重症主题。" },
  { ...disciplineText, id: "discipline-emergency-medicine", name: "急诊医学", code: "32061", matchKey: "emergency-medicine", note: "临床医学下的二级学科；需明确急诊主题。" },
  { ...specialty, id: "specialty-endocrinology", name: "内分泌专业", code: "03.07", matchKey: "endocrinology", note: "内科下的二级诊疗科目。" },
  { ...specialty, id: "specialty-oncology", name: "肿瘤科", code: "19", matchKey: "oncology", note: "一级诊疗科目。" },
  { ...specialty, id: "specialty-cardiology", name: "心血管内科专业", code: "03.04", matchKey: "cardiology", note: "内科下的二级诊疗科目。" },
  { ...specialtyText, id: "specialty-neurology", name: "神经内科专业", code: "03.03", matchKey: "neurology", note: "内科下的二级诊疗科目。" },
  { ...specialtyText, id: "specialty-respiratory", name: "呼吸内科专业", code: "03.01", matchKey: "respiratory", note: "内科下的二级诊疗科目。" },
  { ...specialtyText, id: "specialty-hematology", name: "血液内科专业", code: "03.05", matchKey: "hematology", note: "内科下的二级诊疗科目。" },
  { ...specialtyText, id: "specialty-nephrology", name: "肾病学专业", code: "03.06", matchKey: "nephrology", note: "内科下的二级诊疗科目。" },
  { ...specialtyText, id: "specialty-dermatology", name: "皮肤科", code: "13", matchKey: "dermatology", note: "一级诊疗科目。" },
  { ...specialtyText, id: "specialty-transmissible-disease", name: "传染科", code: "16", matchKey: "transmissible-disease", note: "一级诊疗科目；普通感染标签不能直接等同传染科。" },
  { ...specialtyText, id: "specialty-radiology", name: "医学影像科", code: "32", matchKey: "radiology", note: "一级诊疗科目。" },
  { ...specialtyText, id: "specialty-electrocardiography", name: "心电诊断专业", code: "32.06", matchKey: "electrocardiography", note: "医学影像科下的二级诊疗科目。" },
  { ...specialtyText, id: "specialty-rehabilitation", name: "康复医学科", code: "21", matchKey: "rehabilitation", note: "一级诊疗科目。" },
  { ...specialtyText, id: "specialty-emergency-medicine", name: "急诊医学科", code: "20", matchKey: "emergency-medicine", note: "一级诊疗科目；急诊与重症合并标签需进一步区分。" },
  { ...disease, id: "disease-diabetes", name: "2 型糖尿病", matchKey: "diabetes" },
  { ...disease, id: "disease-lung-cancer", name: "肺癌", matchKey: "lung-cancer" },
  { ...disease, id: "disease-heart-failure", name: "心力衰竭", matchKey: "heart-failure" },
  { ...disease, id: "disease-diabetes-general", name: "糖尿病", matchKey: "diabetes-general" },
  { ...disease, id: "disease-obesity-topic", name: "肥胖", matchKey: "obesity-topic" },
  { ...disease, id: "disease-cardiac-arrest", name: "心脏骤停", matchKey: "cardiac-arrest" },
  { ...disease, id: "disease-acute-coronary-syndrome", name: "急性冠脉综合征", matchKey: "acute-coronary-syndrome" },
  { ...disease, id: "disease-neurodegenerative", name: "神经退行性疾病", matchKey: "neurodegenerative" },
  { ...disease, id: "disease-stroke", name: "卒中", matchKey: "stroke" },
  { ...disease, id: "disease-coronary-disease", name: "冠心病", matchKey: "coronary-disease" },
  { ...disease, id: "disease-atherosclerosis", name: "动脉粥样硬化性心血管疾病", matchKey: "atherosclerosis" },
  { ...disease, id: "disease-atrial-fibrillation", name: "心房颤动", matchKey: "atrial-fibrillation" },
  { ...disease, id: "disease-hematologic-malignancy", name: "血液肿瘤", matchKey: "hematologic-malignancy" },
  { ...disease, id: "disease-chronic-kidney-disease", name: "慢性肾脏病", matchKey: "chronic-kidney-disease" },
  { ...disease, id: "disease-cardiogenic-shock", name: "心源性休克", matchKey: "cardiogenic-shock" },
  { ...disease, id: "disease-influenza", name: "流感", matchKey: "influenza" },
  { ...disease, id: "disease-breast-cancer", name: "乳腺癌", matchKey: "breast-cancer" },
  { ...disease, id: "disease-hypertrophic-cardiomyopathy", name: "肥厚型心肌病", matchKey: "hypertrophic-cardiomyopathy" },
  { ...disease, id: "disease-sepsis", name: "脓毒症", matchKey: "sepsis" },
  { ...disease, id: "disease-atopic-dermatitis", name: "特应性皮炎", matchKey: "atopic-dermatitis" },
  { ...disease, id: "disease-copd", name: "慢性阻塞性肺疾病", matchKey: "copd" },
  {
    id: "extension-glp1", kind: "extension", name: "GLP-1 受体激动剂与肥胖", code: null, matchKey: "obesity",
    version: "平台主题扩展", sourceName: specialty.sourceName,
    sourceUrl: specialty.sourceUrl, verified: false,
    note: "平台扩展主题。所属正式目录条目为内分泌专业（03.07）和内分泌病学与代谢病学（3202440），链接可核对诊疗科目。",
  },
  {
    id: "extension-critical-care", kind: "extension", name: "急诊与重症", code: null, matchKey: "critical-care",
    version: "平台主题扩展", sourceName: disciplineText.sourceName, sourceUrl: disciplineText.sourceUrl, verified: false,
    note: "现有合并标签。相关正式学科为急诊医学（32061）和重症医学（32058），不将合并标签直接当作任一诊疗科目。",
  },
];

export interface PlatformZoneTerm {
  name: string;
  aliases: string[];
  parent: string | null;
}

export const PLATFORM_ZONE_TERMS: PlatformZoneTerm[] = [
  { name: "2 型糖尿病", aliases: ["T2DM", "T2D", "二型糖尿病", "type 2 diabetes"], parent: null },
  { name: "GLP-1 受体激动剂", aliases: ["GLP-1RA", "GLP-1 RA", "胰高糖素样肽-1 受体激动剂"], parent: null },
  { name: "肺癌", aliases: ["lung cancer"], parent: null },
  { name: "非小细胞肺癌", aliases: ["NSCLC", "non-small cell lung cancer"], parent: "肺癌" },
  { name: "心力衰竭", aliases: ["心衰", "heart failure"], parent: null },
  { name: "射血分数降低型心力衰竭", aliases: ["HFrEF"], parent: "心力衰竭" },
  { name: "糖尿病", aliases: ["diabetes mellitus"], parent: null },
  { name: "肥胖", aliases: ["obesity"], parent: null },
  { name: "心脏骤停", aliases: ["cardiac arrest"], parent: null },
  { name: "急性冠脉综合征", aliases: ["急性冠状动脉综合征", "ACS", "acute coronary syndrome"], parent: null },
  { name: "神经退行性疾病", aliases: ["neurodegenerative disease"], parent: null },
  { name: "卒中", aliases: ["脑卒中", "脑中风", "stroke"], parent: null },
  { name: "冠心病", aliases: ["冠状动脉粥样硬化性心脏病", "coronary heart disease"], parent: null },
  { name: "动脉粥样硬化性心血管疾病", aliases: ["动脉粥样硬化", "ASCVD"], parent: null },
  { name: "心房颤动", aliases: ["房颤", "atrial fibrillation"], parent: null },
  { name: "血液肿瘤", aliases: ["血液恶性肿瘤", "hematologic malignancy"], parent: null },
  { name: "慢性肾脏病", aliases: ["慢性肾病", "CKD", "chronic kidney disease"], parent: null },
  { name: "心源性休克", aliases: ["cardiogenic shock"], parent: null },
  { name: "流感", aliases: ["流行性感冒", "influenza"], parent: null },
  { name: "乳腺癌", aliases: ["breast cancer"], parent: null },
  { name: "肥厚型心肌病", aliases: ["HCM", "hypertrophic cardiomyopathy"], parent: null },
  { name: "脓毒症", aliases: ["sepsis"], parent: null },
  { name: "特应性皮炎", aliases: ["atopic dermatitis"], parent: null },
  { name: "慢性阻塞性肺疾病", aliases: ["慢阻肺", "COPD", "chronic obstructive pulmonary disease"], parent: null },
];

function normalize(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[‐‑–−]/g, "-")
    .replace(/\s+/gu, " ").replace(/(?<=[a-z0-9]) (?=\p{Script=Han})/gu, "").trim();
}

function containsTerm(field: string, term: string): boolean {
  const value = normalize(term);
  const literal = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const start = /^[a-z0-9]/.test(value) ? "(?<![a-z0-9_])" : "";
  const end = /[a-z0-9]$/.test(value) ? "(?![a-z0-9_])" : "";
  return new RegExp(start + literal + end, "u").test(normalize(field));
}

const SPECIALTY_TOPICS: Record<string, string[]> = {
  endocrinology: ["内分泌代谢", "内分泌", "endocrinology"],
  oncology: ["肿瘤学", "肿瘤科", "肿瘤", "oncology"],
  cardiology: ["心血管内科", "心血管病学", "心血管", "cardiology"],
  neurology: ["神经内科", "神经病学", "neurology"],
  respiratory: ["呼吸内科", "呼吸病学", "respiratory medicine"],
  hematology: ["血液内科", "血液病学", "hematology"],
  nephrology: ["肾脏病学", "肾病学", "nephrology"],
  dermatology: ["皮肤科", "皮肤病学", "dermatology"],
  "infectious-disease": ["感染性疾病学", "感染科", "infectious diseases"],
  "transmissible-disease": ["传染科", "传染病学"],
  radiology: ["医学影像", "影像诊断", "radiology"],
  electrocardiography: ["心电图", "心电诊断", "electrocardiography", "ECG"],
  pharmacy: ["药学", "pharmacy"],
  rehabilitation: ["康复医学", "康复", "rehabilitation"],
  "critical-care": ["急诊与重症"],
  "intensive-care": ["重症医学", "重症监护", "intensive care"],
  "emergency-medicine": ["急诊医学", "emergency medicine"],
};

const DISEASE_TOPIC: Record<string, { matchKey: string; specialty: string }> = {
  "2 型糖尿病": { matchKey: "diabetes", specialty: "endocrinology" },
  "肺癌": { matchKey: "lung-cancer", specialty: "oncology" },
  "心力衰竭": { matchKey: "heart-failure", specialty: "cardiology" },
  "糖尿病": { matchKey: "diabetes-general", specialty: "endocrinology" },
  "肥胖": { matchKey: "obesity-topic", specialty: "endocrinology" },
  "心脏骤停": { matchKey: "cardiac-arrest", specialty: "cardiology" },
  "急性冠脉综合征": { matchKey: "acute-coronary-syndrome", specialty: "cardiology" },
  "神经退行性疾病": { matchKey: "neurodegenerative", specialty: "neurology" },
  "卒中": { matchKey: "stroke", specialty: "neurology" },
  "冠心病": { matchKey: "coronary-disease", specialty: "cardiology" },
  "动脉粥样硬化性心血管疾病": { matchKey: "atherosclerosis", specialty: "cardiology" },
  "心房颤动": { matchKey: "atrial-fibrillation", specialty: "cardiology" },
  "血液肿瘤": { matchKey: "hematologic-malignancy", specialty: "hematology" },
  "慢性肾脏病": { matchKey: "chronic-kidney-disease", specialty: "nephrology" },
  "心源性休克": { matchKey: "cardiogenic-shock", specialty: "cardiology" },
  "流感": { matchKey: "influenza", specialty: "respiratory" },
  "乳腺癌": { matchKey: "breast-cancer", specialty: "oncology" },
  "肥厚型心肌病": { matchKey: "hypertrophic-cardiomyopathy", specialty: "cardiology" },
  "脓毒症": { matchKey: "sepsis", specialty: "infectious-disease" },
  "特应性皮炎": { matchKey: "atopic-dermatitis", specialty: "dermatology" },
  "慢性阻塞性肺疾病": { matchKey: "copd", specialty: "respiratory" },
};

export function directoryEntriesForZone(zone: Pick<ZoneSummary, "title" | "keywords" | "specialties">): { entry: PlatformZoneDirectoryEntry; reason: string }[] {
  const matches = new Map<string, string>();
  const note = (key: string, reason: string) => { if (!matches.has(key)) matches.set(key, reason); };
  for (const specialty of zone.specialties) {
    if (Object.hasOwn(SPECIALTY_TOPICS, specialty.key)) note(specialty.key, `按现有专科标签“${specialty.label}”推定关联。`);
  }

  // Scope prose can mention comorbidities, comparisons and exclusions. Only primary
  // identity fields and explicit specialty labels establish catalogue associations.
  const fields = [
    { source: "现有标题主题", text: zone.title },
    ...zone.keywords.map(text => ({ source: "现有关键词", text })),
  ].flatMap(({ source, text }) => text.split(/[；;。！？，,\n]/u)
    .filter(clause => !/排除|除外|不含|不包括|不纳入|不在|不涉及|未纳入|仅作背景/u.test(clause))
    .map(clause => ({ source, text: clause })));

  function topic(names: string[]) {
    for (const field of fields) {
      const term = names.find(name => containsTerm(field.text, name));
      if (term) return `${field.source}“${term}”`;
    }
    return null;
  }

  for (const [key, names] of Object.entries(SPECIALTY_TOPICS)) {
    const found = topic(names);
    if (found) note(key, `按${found}推定关联。`);
  }
  for (const term of PLATFORM_ZONE_TERMS) {
    const disease = DISEASE_TOPIC[term.parent ?? term.name];
    if (!disease) continue;
    const found = topic([term.name, ...term.aliases]);
    if (!found) continue;
    const reason = `按${found}推定关联。`;
    note(disease.matchKey, reason);
    note(disease.specialty, reason);
  }
  const glp = PLATFORM_ZONE_TERMS.find(term => term.name === "GLP-1 受体激动剂")!;
  const drug = topic([glp.name, ...glp.aliases, "GLP-1"]);
  const obesity = topic(["肥胖", "减重", "obesity", "weight loss"]);
  if (drug && obesity) {
    const reason = `按${drug}与${obesity}推定关联。`;
    note("obesity", reason);
    note("endocrinology", reason);
  }
  return PLATFORM_ZONE_CATALOGUE.flatMap(entry => {
    const reason = matches.get(entry.matchKey);
    return reason ? [{ entry, reason }] : [];
  });
}

/** Return a saved definition verbatim. Public metadata can reconstruct a preview only when all required fields are available. */
export function buildZoneDefinition(zone: ZoneDetail): ZoneDefinition | null {
  if (zone.definition) return zone.definition;
  const limits = EVIDENCE_ZONE_LIMITS;
  const labels = [...new Set(zone.keywords.map(label => label.trim()).filter(Boolean))];
  if (!zone.type || !labels.length || !zone.scope.trim()) return null;
  const keywords = labels.slice(0, limits.keywordsMax).map(value => {
    const label = value.slice(0, limits.termChars);
    const concept = PLATFORM_ZONE_TERMS.find(term => [term.name, ...term.aliases].some(name => normalize(name) === normalize(label)));
    const terms = concept ? [...new Set([label, concept.name, ...concept.aliases])] : [label];
    return { label, terms: terms.slice(0, limits.termsPerKeyword) };
  });
  const scope = zone.scope.trim().slice(0, limits.scopeChars);
  return {
    type: zone.type, keywords, perspective: null, scope,
    include: `以“${zone.title}”为主要讨论对象。公开范围：${scope}`.slice(0, limits.criteriaChars),
    exclude: "", excludeTerms: [], specialties: zone.specialties.slice(0, limits.specialties).map(s => s.key),
    group: zone.group.slice(0, limits.groupChars),
  };
}
