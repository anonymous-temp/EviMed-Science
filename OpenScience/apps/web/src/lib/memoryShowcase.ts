/**
 * Curated cardiovascular and endocrinology evidence-based medicine dataset for the Memory Capsule observatory.
 *
 * Kept dormant under automated test runs (`MODE === "test"`) and when `?memorySource=live` is present in the URL.
 * Every record, relation, method, source, and pack stays mutually consistent across the Star Ring, Relation Constellation,
 * Topic Nebula, detail drawers, and list tabs, with in-memory mutation handling so interactive edits never error out.
 */
import type { WebMemoryProfile, WebMemorySearch, WebStructuredMemory, WebStructuredMemoryKind } from "./apiClient";
import type { MemorySourceLink, MyCapsule, ReceivedCapsule } from "./memoryClient";
import type { MapDay, MapEdge, MapEvent, MapNode, MapQuery, MapTopic, MemoryMap, RecordLinks, RecordNeighbour, TopicEdit, TopicsState } from "./memoryMapClient";
import type { ConversationSource, MethodVersion, WebMethod } from "./methodsClient";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** Active in browser runtime (both dev and hosted builds), dormant in unit tests or when `?memorySource=live` is set. */
export function isMemoryShowcaseActive(): boolean {
  if (import.meta.env.MODE === "test") return false;
  if (typeof window === "undefined") return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get("memorySource") === "live") return false;
  } catch {
    // Ignore malformed location search in non-standard environments.
  }
  return true;
}

interface SeedMemory {
  id: string;
  kind: WebStructuredMemoryKind;
  scope: "user" | "project";
  projectId: string | null;
  key: string;
  label: string;
  value: string;
  weight: number;
  daysAgo: number;
  recalledHoursAgo?: number;
  state?: "current" | "check" | "replaced";
  reason?: "source-changed" | "conflict" | null;
  untilDaysAgo?: number;
  supersededBy?: string | null;
  topics: string[];
  convId: string;
  sources?: Array<{ type: "doi" | "knowledge_source"; id: string; state: string; title: string; href: string }>;
}

interface SeedDoc {
  id: string;
  projectId: string;
  label: string;
  group: string;
  description: string;
  daysAgo: number;
  weight: number;
  href: string;
}

interface SeedEntity {
  id: string;
  label: string;
  description: string;
  weight: number;
  daysAgo: number;
}

const PROJECTS = [
  { id: "proj_sglt2_hfpef", name: "SGLT2i 心肾结局循证队列", kind: "research", memories: 18, documents: 10 },
  { id: "proj_glp1_t2dm", name: "GLP-1RA 周制剂减重 Meta 分析", kind: "research", memories: 14, documents: 8 },
  { id: "proj_af_anticoag", name: "高龄房颤合并 CKD 抗凝安全", kind: "research", memories: 10, documents: 6 },
] as const;

const CONVERSATIONS: Record<string, { title: string; projectId: string; daysAgo: number }> = {
  sess_hfpef_pool: { title: "DAPA-HF 与 DELIVER 汇总终点核对", projectId: "proj_sglt2_hfpef", daysAgo: 2 },
  sess_egfr_dip: { title: "CKD 合并 HFpEF 启药期 eGFR 波动解读", projectId: "proj_sglt2_hfpef", daysAgo: 4 },
  sess_rwd_psm: { title: "华东三中心 HFpEF 随访队列重叠加权方案", projectId: "proj_sglt2_hfpef", daysAgo: 6 },
  sess_glp1_nma: { title: "替尔泊肽与司美格鲁肽网状 Meta 异质性分层", projectId: "proj_glp1_t2dm", daysAgo: 3 },
  sess_glp1_screen: { title: "STEP 与 SURMOUNT 检索式及纳排标准定稿", projectId: "proj_glp1_t2dm", daysAgo: 11 },
  sess_af_bleed: { title: "高龄 CKD 3b–4 期房颤抗凝 ISTH 大出血复算", projectId: "proj_af_anticoag", daysAgo: 1 },
  sess_af_sap: { title: "抗凝安全性研究统计分析计划 SAP v2.1 定稿", projectId: "proj_af_anticoag", daysAgo: 9 },
  sess_profile_init: { title: "临床循证写作规范与图表口径确认", projectId: "proj_sglt2_hfpef", daysAgo: 28 },
};

const SEED_MEMORIES: readonly SeedMemory[] = [
  // ---- 关于你 (about: profile / behavior) ----
  {
    id: "rec_about_role",
    kind: "profile",
    scope: "user",
    projectId: null,
    key: "profile.role",
    label: "心内与内分泌联合循证主任医师，聚焦心肾代谢药物评价",
    value: "三甲医院心内科与内分泌联合循证门诊主任医师，重点开展 2 型糖尿病与射血分数保留心衰（HFpEF）的真实世界药物评价与系统综述研究。",
    weight: 0.94,
    daysAgo: 44,
    recalledHoursAgo: 5,
    topics: ["topic_hfpef", "topic_rwd"],
    convId: "sess_profile_init",
  },
  {
    id: "rec_about_schedule",
    kind: "profile",
    scope: "user",
    projectId: null,
    key: "profile.schedule",
    label: "周二上午心肾代谢专病门诊，周四下午固定做文献精读与复算",
    value: "每周二上午固定出心肾代谢专病门诊，周四下午与生物统计师及研究团队进行文献精读、数据清洗复算与投稿修改。",
    weight: 0.68,
    daysAgo: 42,
    topics: ["topic_writing"],
    convId: "sess_profile_init",
  },
  {
    id: "rec_about_reviewer",
    kind: "profile",
    scope: "user",
    projectId: null,
    key: "profile.reviewer",
    label: "长期担任心血管与代谢期刊审稿人，严查结局口径与亚组交互",
    value: "长期担任心血管与内分泌代谢领域核心期刊审稿人，重点审视随机对照试验的复合结局拆分、失访敏感性分析与亚组交互检验 P 值。",
    weight: 0.86,
    daysAgo: 39,
    recalledHoursAgo: 14,
    topics: ["topic_evidence", "topic_meta"],
    convId: "sess_profile_init",
  },
  {
    id: "rec_about_lang",
    kind: "profile",
    scope: "user",
    projectId: null,
    key: "profile.language",
    label: "中文交流写作，保留规范英文试验名、期刊原题与 PMID/DOI",
    value: "日常临床研究讨论与中文汇报采用简体中文，关键临床术语、试验简称（如 DAPA-HF、DELIVER、SURMOUNT-1）及文献引用保留英文原题与可检索标识。",
    weight: 0.64,
    daysAgo: 38,
    topics: ["topic_writing", "topic_evidence"],
    convId: "sess_profile_init",
  },
  {
    id: "rec_about_rwd_gap",
    kind: "behavior",
    scope: "user",
    projectId: null,
    key: "behavior.rwd_extrapolation",
    label: "惯于对照 RCT 入排标准与国内三甲真实世界基线差异",
    value: "评估任何国际多中心 III 期临床试验时，习惯先核查亚洲人群占比、高龄与低 eGFR 患者入组比例，再与本院真实世界队列的基线分布与停药率做对照。",
    weight: 0.78,
    daysAgo: 31,
    recalledHoursAgo: 20,
    topics: ["topic_rwd", "topic_elderly"],
    convId: "sess_rwd_psm",
  },
  {
    id: "rec_about_recalc",
    kind: "behavior",
    scope: "user",
    projectId: null,
    key: "behavior.source_recalc",
    label: "习惯用 R metafor/survival 回源验算关键发表数字",
    value: "引用关键效应量前习惯对照原文主表事件数，用 R（metafor、survival、rms）复算合并 HR、95% 置信区间及异质性指标，不直接摘抄二手综述里的转述数字。",
    weight: 0.88,
    daysAgo: 26,
    recalledHoursAgo: 8,
    topics: ["topic_evidence", "topic_meta"],
    convId: "sess_hfpef_pool",
  },

  // ---- 偏好 (preference) ----
  {
    id: "rec_pref_conclusion_first",
    kind: "preference",
    scope: "user",
    projectId: null,
    key: "preference.conclusion_first",
    label: "回答先给临床与统计核心结论，再列证据依据与 95% CI",
    value: "所有循证问答与研究简报一律先在首段给出明确结论，随后分条列出关键试验名称、样本量、效应量（HR/RR/MD）及 95% 置信区间。",
    weight: 0.9,
    daysAgo: 40,
    recalledHoursAgo: 3,
    topics: ["topic_writing", "topic_evidence"],
    convId: "sess_profile_init",
  },
  {
    id: "rec_pref_drug_table",
    kind: "preference",
    scope: "user",
    projectId: null,
    key: "preference.drug_table",
    label: "同类药物对比一律输出五栏结构化对照表",
    value: "比较同类降糖或心衰药物时采用结构化表格呈现，固定包含靶点与给药频次、主要终点效应量、肾功能启动/停药切点、核心不良事件及代表试验五栏。",
    weight: 0.84,
    daysAgo: 35,
    recalledHoursAgo: 11,
    topics: ["topic_writing", "topic_glp1"],
    convId: "sess_glp1_nma",
  },
  {
    id: "rec_pref_citation_id",
    kind: "preference",
    scope: "user",
    projectId: null,
    key: "preference.citation_id",
    label: "每条关键文献引用必附第一作者年份与 PMID/DOI",
    value: "涉及临床试验或指南引用时必须给出第一作者、发表年份、期刊简称以及可核对的 PMID 或 DOI，确保正文引文编号与文末参考文献表一一对应。",
    weight: 0.82,
    daysAgo: 34,
    recalledHoursAgo: 18,
    topics: ["topic_evidence", "topic_writing"],
    convId: "sess_profile_init",
  },
  {
    id: "rec_pref_dose_unit",
    kind: "preference",
    scope: "user",
    projectId: null,
    key: "preference.dose_unit",
    label: "剂量统一写 mg/d 或每周一次，不混用易歧义缩写",
    value: "药物给药方案统一使用“10 mg 每日一次”“2.4 mg 每周一次”等清晰中文表述，避免在正式方案与汇报表中混用 qd/qw/biw 等易混淆缩写。",
    weight: 0.62,
    daysAgo: 30,
    topics: ["topic_writing"],
    convId: "sess_profile_init",
  },
  {
    id: "rec_pref_three_pages",
    kind: "preference",
    scope: "user",
    projectId: null,
    key: "preference.three_pages",
    label: "科室汇报简报控制在三页内，原始提取表归入附录",
    value: "提交给心内科与多学科讨论的阶段性证据简报正文严格控制在三页以内，敏感性分析、偏倚风险评估明细及原始数据提取表统一收至文末附录。",
    weight: 0.58,
    daysAgo: 25,
    topics: ["topic_writing"],
    convId: "sess_profile_init",
  },
  {
    id: "rec_pref_forest_plot",
    kind: "preference",
    scope: "user",
    projectId: null,
    key: "preference.forest_plot",
    label: "森林图与生存曲线必标 n/N、I² 与 τ²，坐标轴不截断",
    value: "制作 Meta 分析森林图与 Kaplan-Meier 生存曲线时必须标明各组事件数/总人数（n/N）、异质性 I² 与 τ² 及随访中位数，纵轴范围遵循规范不截断夸大差异。",
    weight: 0.76,
    daysAgo: 21,
    recalledHoursAgo: 28,
    topics: ["topic_meta", "topic_writing"],
    convId: "sess_glp1_nma",
  },
  {
    id: "rec_pref_endpoint_hierarchy",
    kind: "preference",
    scope: "user",
    projectId: null,
    key: "preference.endpoint_hierarchy",
    label: "方法学明确区分主要终点、关键次要终点与探索性亚组",
    value: "撰写方案与论文方法部分时严格遵循终点层级，事后亚组与未经多重性校正的次要终点仅作为假设生成表述，不与主要确证终点并列下结论。",
    weight: 0.8,
    daysAgo: 17,
    recalledHoursAgo: 32,
    topics: ["topic_evidence", "topic_meta"],
    convId: "sess_hfpef_pool",
  },
  {
    id: "rec_pref_prisma_check",
    kind: "preference",
    scope: "user",
    projectId: null,
    key: "preference.prisma_check",
    label: "立项前先核对 PRISMA 2020 与方案注册号及检索截止日",
    value: "启动系统评价或网状 Meta 分析前，优先确认 PROSPERO 注册编号、检索截止日期以及 PubMed/Embase/CENTRAL 三库完整检索式留痕。",
    weight: 0.72,
    daysAgo: 14,
    topics: ["topic_meta", "topic_evidence"],
    convId: "sess_glp1_screen",
  },

  // ---- 纠正 (correction) ----
  {
    id: "rec_corr_egfr_dip",
    kind: "correction",
    scope: "user",
    projectId: "proj_sglt2_hfpef",
    key: "correction.egfr_dip",
    label: "SGLT2i 启药期 eGFR 一过性下降 <30% 不属停药指征",
    value: "合并慢性肾脏病（eGFR 20–45 mL/min/1.73m²）的 HFpEF 患者启动达格列净后 2–4 周内 eGFR 下降 <30% 属于肾小球入球小动脉收缩的血流动力学效应，不应写为急性肾损伤或立即停药指征。",
    weight: 0.92,
    daysAgo: 19,
    recalledHoursAgo: 6,
    topics: ["topic_hfpef", "topic_elderly"],
    convId: "sess_egfr_dip",
    sources: [{ type: "doi", id: "10.1056/NEJMoa2206286", state: "current", title: "DELIVER III 期临床试验主报告", href: "https://doi.org/10.1056/NEJMoa2206286" }],
  },
  {
    id: "rec_corr_hfpef_wording",
    kind: "correction",
    scope: "user",
    projectId: "proj_sglt2_hfpef",
    key: "correction.hfpef_wording",
    label: "SGLT2i 在 HFpEF 获益写降低复合终点，勿笼统写降全因死亡",
    value: "表述 SGLT2 抑制剂在 HFpEF 人群的疗效时，应准确写为“显著降低心血管死亡或心衰住院复合终点，主要由心衰住院显著减少驱动”，不得笼统写为“显著降低全因死亡率”。",
    weight: 0.9,
    daysAgo: 12,
    recalledHoursAgo: 4,
    topics: ["topic_hfpef", "topic_evidence"],
    convId: "sess_hfpef_pool",
    sources: [{ type: "doi", id: "10.1038/s41591-022-01971-4", state: "current", title: "DAPA-HF 与 DELIVER 个体水平汇总分析", href: "https://doi.org/10.1038/s41591-022-01971-4" }],
  },
  {
    id: "rec_corr_hba1c_elderly",
    kind: "correction",
    scope: "user",
    projectId: "proj_glp1_t2dm",
    key: "correction.hba1c_elderly",
    label: "高龄衰弱 2 型糖尿病患者 HbA1c 目标应个体化放宽至 7.5%–8.0%",
    value: "合并多种慢病、预期寿命有限或既往有严重低血糖史的老年 2 型糖尿病患者，糖化血红蛋白控制目标应按 ADA/中国老年指南个体化放宽至 7.5%–8.0%，不可一概套用 <7.0%。",
    weight: 0.85,
    daysAgo: 23,
    recalledHoursAgo: 22,
    topics: ["topic_elderly", "topic_glp1"],
    convId: "sess_glp1_nma",
  },
  {
    id: "rec_corr_naive_comparison",
    kind: "correction",
    scope: "user",
    projectId: "proj_glp1_t2dm",
    key: "correction.naive_comparison",
    label: "替尔泊肽与司美格鲁肽减重幅度禁止跨试验直接数值相减",
    value: "比较替尔泊肽（SURMOUNT-1）与司美格鲁肽（STEP 1）的减重效果时，禁止将两组发表均值直接相减，必须标明基线 BMI、随访周数与安慰剂组反应的异质性，并采用锚定间接比较或网状 Meta 分析。",
    weight: 0.87,
    daysAgo: 8,
    recalledHoursAgo: 9,
    topics: ["topic_glp1", "topic_meta"],
    convId: "sess_glp1_nma",
  },
  {
    id: "rec_corr_bleeding_scale",
    kind: "correction",
    scope: "user",
    projectId: "proj_af_anticoag",
    key: "correction.bleeding_scale",
    label: "大出血结局须区分 ISTH 与 BARC ≥3 型口径，不可混并统计",
    value: "整理房颤抗凝真实世界安全性数据时，必须逐研究核对“大出血”采用的是 ISTH 定义还是 BARC 3–5 型定义，两种口径的血红蛋白降幅与输血阈值不同，严禁直接合并发生率。",
    weight: 0.86,
    daysAgo: 5,
    recalledHoursAgo: 7,
    topics: ["topic_af", "topic_evidence"],
    convId: "sess_af_bleed",
  },

  // ---- 项目事实 (project_fact / analysis / follow_up) ----
  {
    id: "rec_fact_dapa_deliver_pool",
    kind: "project_fact",
    scope: "project",
    projectId: "proj_sglt2_hfpef",
    key: "fact.dapa_deliver_pool",
    label: "DAPA-HF+DELIVER 汇总（n=11,007）：心血管死亡 HR 0.86，心衰住院 RR 0.71",
    value: "Jhund 等 2022 年 Nature Medicine 个体水平汇总（n=11,007，覆盖全射血分数谱）：达格列净降低心血管死亡 HR 0.86（95% CI 0.76–0.97，P=0.01），降低总心衰住院率比 RR 0.71（0.65–0.78，P<0.001），未见按 LVEF 的交互异质性。",
    weight: 0.96,
    daysAgo: 18,
    recalledHoursAgo: 2,
    topics: ["topic_hfpef", "topic_evidence"],
    convId: "sess_hfpef_pool",
    sources: [{ type: "doi", id: "10.1038/s41591-022-01971-4", state: "current", title: "DAPA-HF 与 DELIVER 个体水平汇总分析", href: "https://doi.org/10.1038/s41591-022-01971-4" }],
  },
  {
    id: "rec_fact_emperor_preserved",
    kind: "project_fact",
    scope: "project",
    projectId: "proj_sglt2_hfpef",
    key: "fact.emperor_preserved",
    label: "EMPEROR-Preserved（n=5,988）：复合终点 HR 0.79，LVEF ≥65% 亚组趋缓",
    value: "EMPEROR-Preserved III 期试验（n=5,988，中位随访 26.2 个月）：恩格列净 10 mg/d 降低 HFpEF 心血管死亡或心衰住院复合终点 HR 0.79（95% CI 0.69–0.90，P<0.001），在 LVEF ≥65% 亚组点估计趋近 1.0 需结合 DELIVER 联合解读。",
    weight: 0.9,
    daysAgo: 16,
    recalledHoursAgo: 12,
    topics: ["topic_hfpef", "topic_evidence"],
    convId: "sess_hfpef_pool",
    sources: [{ type: "doi", id: "10.1056/NEJMoa2107038", state: "current", title: "EMPEROR-Preserved 主报告（NEJM 2021）", href: "https://doi.org/10.1056/NEJMoa2107038" }],
  },
  {
    id: "rec_fact_rwd_cohort",
    kind: "project_fact",
    scope: "project",
    projectId: "proj_sglt2_hfpef",
    key: "fact.rwd_cohort",
    label: "华东三中心 HFpEF 随访队列锁库 4,280 例，中位随访 26.4 月",
    value: "华东三家三甲医院 2019–2025 年 HFpEF 门诊与住院连续队列已完成数据清洗与锁库，共纳入 4,280 例（LVEF ≥50%），中位随访 26.4 个月，基线 NT-proBNP 中位数 1,140 pg/mL，合并 2 型糖尿病占 44.6%。",
    weight: 0.92,
    daysAgo: 9,
    recalledHoursAgo: 6,
    topics: ["topic_hfpef", "topic_rwd"],
    convId: "sess_rwd_psm",
    sources: [{ type: "knowledge_source", id: "src_rwd_dict", state: "current", title: "华东三中心 HFpEF 真实世界随访数据库字典（v3.4）", href: "/app/files/src_rwd_dict" }],
  },
  {
    id: "rec_fact_psm_balance",
    kind: "analysis",
    scope: "project",
    projectId: "proj_sglt2_hfpef",
    key: "analysis.psm_balance",
    label: "1:1 倾向性匹配每组 1,412 例，全基线协变量 SMD <0.08",
    value: "敏感性分析采用 1:1 无放回卡钳匹配（caliper=0.02），达格列净组与常规治疗组各保留 1,412 例；匹配后年龄、eGFR、NT-proBNP、心房颤动及利尿剂用量等 28 项协变量 SMD 均小于 0.08。",
    weight: 0.84,
    daysAgo: 6,
    recalledHoursAgo: 15,
    topics: ["topic_hfpef", "topic_rwd"],
    convId: "sess_rwd_psm",
  },
  {
    id: "rec_fact_glp1_screen",
    kind: "project_fact",
    scope: "project",
    projectId: "proj_glp1_t2dm",
    key: "fact.glp1_screen",
    label: "GLP-1RA 周制剂检索截至 2026-10，复筛最终纳入 19 项 RCT",
    value: "针对 2 型糖尿病合并超重/肥胖人群的 GLP-1RA 及双靶点周制剂检索截至 2026 年 10 月 15 日，三库初检 1,426 篇，去重及双人盲法全文筛选后最终纳入 19 项随机对照试验（合计 n=21,840）。",
    weight: 0.86,
    daysAgo: 15,
    recalledHoursAgo: 19,
    topics: ["topic_glp1", "topic_meta"],
    convId: "sess_glp1_screen",
  },
  {
    id: "rec_fact_glp1_weight",
    kind: "analysis",
    scope: "project",
    projectId: "proj_glp1_t2dm",
    key: "analysis.glp1_weight",
    label: "替尔泊肽 15 mg 72 周减重 20.9%，司美格鲁肽 2.4 mg 68 周减重 14.9%",
    value: "关键 III 期试验提取核对：替尔泊肽 15 mg 每周一次在 72 周实现平均体重下降 20.9%（胃肠道停药率 6.2%），司美格鲁肽 2.4 mg 每周一次在 68 周实现平均体重下降 14.9%（胃肠道停药率 4.5%）。",
    weight: 0.91,
    daysAgo: 7,
    recalledHoursAgo: 5,
    topics: ["topic_glp1", "topic_evidence"],
    convId: "sess_glp1_nma",
    sources: [{ type: "knowledge_source", id: "src_surmount_step", state: "current", title: "SURMOUNT-1 与 STEP 1 长期减重随访报告", href: "/app/files/src_surmount_step" }],
  },
  {
    id: "rec_fact_glp1_heterogeneity",
    kind: "analysis",
    scope: "project",
    projectId: "proj_glp1_t2dm",
    key: "analysis.glp1_heterogeneity",
    label: "52 周 HbA1c 网状 Meta 异质性 I²=54%，按基线 ≥8.5% 分层降至 28%",
    value: "2 型糖尿病患者 52 周 HbA1c 降幅的初步随机效应汇总异质性 I²=54%（τ²=0.09）；按基线 HbA1c（≥8.5% vs <8.5%）与背景胰岛素使用比例进行 Meta 回归分层后，残余异质性显著下降至 28%。",
    weight: 0.85,
    daysAgo: 4,
    recalledHoursAgo: 10,
    topics: ["topic_glp1", "topic_meta"],
    convId: "sess_glp1_nma",
  },
  {
    id: "rec_fact_af_cohort",
    kind: "project_fact",
    scope: "project",
    projectId: "proj_af_anticoag",
    key: "fact.af_cohort",
    label: "高龄房颤合并 CKD 3b–4 期队列纳入 1,864 例，均龄 78.6 岁",
    value: "高龄非瓣膜性房颤合并 CKD 3b–4 期（eGFR 15–44 mL/min/1.73m²）多中心住院与随访队列共纳入 1,864 例，平均年龄 78.6 岁，比较阿哌沙班减量方案（2.5 mg bid）与利伐沙班 15 mg qd 的 90 天及 1 年出血安全性。",
    weight: 0.89,
    daysAgo: 10,
    recalledHoursAgo: 4,
    topics: ["topic_af", "topic_elderly", "topic_rwd"],
    convId: "sess_af_bleed",
  },
  {
    id: "rec_fact_apixaban_bleed",
    kind: "analysis",
    scope: "project",
    projectId: "proj_af_anticoag",
    key: "analysis.apixaban_bleed",
    label: "阿哌沙班 2.5 mg bid 组 1 年 ISTH 大出血 3.1%，校正 HR 0.56",
    value: "经重叠加权与竞争风险模型校正后，阿哌沙班 2.5 mg bid 组 1 年 ISTH 大出血累积发生率为 3.1%，显著低于华法林对照组的 5.8%（校正 HR 0.56，95% CI 0.41–0.77），缺血性卒中发生率组间无统计学差异。",
    weight: 0.93,
    daysAgo: 2,
    recalledHoursAgo: 1,
    topics: ["topic_af", "topic_rwd"],
    convId: "sess_af_bleed",
  },
  {
    id: "rec_fact_sample_size",
    kind: "analysis",
    scope: "project",
    projectId: "proj_af_anticoag",
    key: "analysis.sample_size",
    label: "样本量终版复算：双侧 α=0.05、效能 90%，每组至少 680 例",
    value: "基于预试验年出血事件率 8.5%、预期 HR=0.72、双侧 α=0.05、检验效能 90% 及 12% 失访脱落率复算，每组至少需纳入 680 例方可满足竞争风险框架下的主要安全性终点检验效能。",
    weight: 0.77,
    daysAgo: 11,
    topics: ["topic_af", "topic_rwd"],
    convId: "sess_af_sap",
  },
  // 2 items with `state: "check"` (gives real clinical depth to 「需要看一眼」!)
  {
    id: "rec_check_esc_diuretic",
    kind: "follow_up",
    scope: "project",
    projectId: "proj_sglt2_hfpef",
    key: "follow_up.esc_diuretic_update",
    label: "ESC 指南更新对 HFpEF 联合利尿剂与 SGLT2i 阶梯调整措辞有修订",
    value: "2023/2024 ESC 心衰重点更新补遗对 HFpEF 合并轻度容量负荷患者的袢利尿剂减量时机与 SGLT2i 联用顺序作了表述修订，需在论文讨论段定稿前对照原文表 4 完成核对。",
    weight: 0.88,
    daysAgo: 3,
    recalledHoursAgo: 7,
    state: "check",
    reason: "source-changed",
    topics: ["topic_hfpef", "topic_evidence"],
    convId: "sess_hfpef_pool",
    sources: [{ type: "knowledge_source", id: "src_esc_hf", state: "changed", title: "2023 ESC 急慢性心衰指南重点更新", href: "/app/files/src_esc_hf" }],
  },
  {
    id: "rec_check_rivaroxaban_crcl",
    kind: "follow_up",
    scope: "project",
    projectId: "proj_af_anticoag",
    key: "follow_up.rivaroxaban_crcl_gap",
    label: "CrCl 15–29 mL/min 人群利伐沙班本院出血率高于 ROCKET-AF 亚组",
    value: "本院队列中 CrCl 15–29 mL/min 亚组接受利伐沙班 15 mg 的 1 年 ISTH 大出血率为 6.4%，显著高于既往随机试验亚组参考值，需进一步排查基线联用氯吡格雷/阿司匹林抗血小板比例的混杂影响。",
    weight: 0.9,
    daysAgo: 1,
    recalledHoursAgo: 2,
    state: "check",
    reason: "conflict",
    topics: ["topic_af", "topic_elderly"],
    convId: "sess_af_bleed",
  },

  // ---- 历史已被替代记忆 (replaced: shows authentic evolution via `replaces` arcs) ----
  {
    id: "rec_old_rwd_n",
    kind: "project_fact",
    scope: "project",
    projectId: "proj_sglt2_hfpef",
    key: "fact.rwd_cohort_v1",
    label: "早期双中心 HFpEF 队列初筛 2,640 例（2019–2023）",
    value: "早期阶段仅整合两家分院 2019–2023 年 HFpEF 随访记录 2,640 例，尚未并入第三中心 2024–2025 年随访补录。",
    weight: 0.35,
    daysAgo: 37,
    untilDaysAgo: 9,
    state: "replaced",
    supersededBy: "rec_fact_rwd_cohort",
    topics: ["topic_hfpef", "topic_rwd"],
    convId: "sess_rwd_psm",
  },
  {
    id: "rec_old_sample_size",
    kind: "analysis",
    scope: "project",
    projectId: "proj_af_anticoag",
    key: "analysis.sample_size_v1",
    label: "初版样本量估算每组 510 例（未计竞争风险与 12% 脱落）",
    value: "早期按常规 Cox 比例风险且未计入高龄非出血死亡竞争风险估算为每组 510 例，后续经统计评审修订为 680 例。",
    weight: 0.32,
    daysAgo: 32,
    untilDaysAgo: 11,
    state: "replaced",
    supersededBy: "rec_fact_sample_size",
    topics: ["topic_af"],
    convId: "sess_af_sap",
  },
  {
    id: "rec_old_glp1_screen",
    kind: "project_fact",
    scope: "project",
    projectId: "proj_glp1_t2dm",
    key: "fact.glp1_screen_v1",
    label: "初期检索纳入 14 项 GLP-1RA 试验（截至 2026-06）",
    value: "2026 年 6 月初筛阶段共纳入 14 项周制剂随机对照试验，未覆盖 2026 年下半年新发表的 5 项延长随访报告。",
    weight: 0.3,
    daysAgo: 41,
    untilDaysAgo: 15,
    state: "replaced",
    supersededBy: "rec_fact_glp1_screen",
    topics: ["topic_glp1", "topic_meta"],
    convId: "sess_glp1_screen",
  },

  // ---- 决策 (decision) ----
  {
    id: "rec_dec_overlap_weight",
    kind: "decision",
    scope: "project",
    projectId: "proj_sglt2_hfpef",
    key: "decision.overlap_weighting",
    label: "主分析锁定重叠加权 + Fine-Gray 竞争风险，PSM 作为敏感性分析",
    value: "三中心 HFpEF 队列主统计策略定为倾向性评分重叠加权（Overlap Weighting）结合 Fine-Gray 竞争风险模型，同步报告 1:1 卡钳匹配及 E-value 未测量混杂敏感性分析。",
    weight: 0.94,
    daysAgo: 13,
    recalledHoursAgo: 9,
    topics: ["topic_rwd", "topic_hfpef"],
    convId: "sess_rwd_psm",
  },
  {
    id: "rec_dec_reml_hk",
    kind: "decision",
    scope: "project",
    projectId: "proj_glp1_t2dm",
    key: "decision.reml_hk",
    label: "网状 Meta 统一采用 REML + Hartung-Knapp 校正并做节点劈裂检验",
    value: "GLP-1RA 网状 Meta 分析统一使用随机效应 REML 方差估计与 Hartung-Knapp-Sidik-Jonkman 置信区间校正，并补充节点劈裂法检验直接与间接证据一致性。",
    weight: 0.89,
    daysAgo: 11,
    recalledHoursAgo: 16,
    topics: ["topic_meta", "topic_glp1"],
    convId: "sess_glp1_nma",
  },
  {
    id: "rec_dec_egfr_twoslope",
    kind: "decision",
    scope: "project",
    projectId: "proj_sglt2_hfpef",
    key: "decision.egfr_twoslope",
    label: "肾功能纵向分析拆分为急性期（0–4 周）与慢性期（4–104 周）两段斜率",
    value: "为避免启药初期血流动力学下降掩盖长期肾保护获益，所有 eGFR 纵向混合效应模型均设定第 4 周为拐点，分别报告急性期变化与慢性期年斜率差（mL/min/1.73m²/年）。",
    weight: 0.86,
    daysAgo: 8,
    recalledHoursAgo: 13,
    topics: ["topic_hfpef", "topic_rwd"],
    convId: "sess_egfr_dip",
  },
  {
    id: "rec_dec_isth_primary",
    kind: "decision",
    scope: "project",
    projectId: "proj_af_anticoag",
    key: "decision.isth_primary",
    label: "房颤抗凝安全性主终点锁定 ISTH 大出血，拆分颅内与消化道出血",
    value: "高龄 CKD 房颤抗凝研究的主要安全性终点锁定为经独立终点委员会复核的 ISTH 大出血，并将颅内出血与上/下消化道大出血列为关键次要安全性终点。",
    weight: 0.88,
    daysAgo: 9,
    recalledHoursAgo: 11,
    topics: ["topic_af", "topic_elderly"],
    convId: "sess_af_sap",
  },
  {
    id: "rec_dec_sap_lock",
    kind: "decision",
    scope: "project",
    projectId: "proj_af_anticoag",
    key: "decision.sap_lock",
    label: "锁库前先完成 PROSPERO/ClinicalTrials 登记并固化 SAP v2.1",
    value: "在正式解锁三中心结局数据前，先完成方案公开注册并签署统计分析计划 SAP v2.1，任何后续新增亚组分析均须在论文方法段如实标明为探索性分析。",
    weight: 0.8,
    daysAgo: 14,
    topics: ["topic_af", "topic_rwd"],
    convId: "sess_af_sap",
  },
  {
    id: "rec_dec_mice_imputation",
    kind: "decision",
    scope: "project",
    projectId: "proj_sglt2_hfpef",
    key: "decision.mice_imputation",
    label: "缺失率 >5% 的基线 UACR 与糖化白蛋白采用 MICE（m=20）多重插补",
    value: "真实世界基线尿白蛋白肌酐比（UACR，缺失 9.4%）与糖化白蛋白采用链式方程多重插补（MICE, m=20，Rubin 规则合并），并保留完整病例分析结果做一致性交叉验证。",
    weight: 0.78,
    daysAgo: 7,
    topics: ["topic_rwd"],
    convId: "sess_rwd_psm",
  },
  {
    id: "rec_dec_target_journal",
    kind: "decision",
    scope: "project",
    projectId: "proj_sglt2_hfpef",
    key: "decision.target_journal",
    label: "HFpEF 队列初稿优先投递 EJHF，GLP-1RA 综述目标 Diabetes Care",
    value: "两项主研究投稿梯度确定：三中心 HFpEF 真实世界队列首投《European Journal of Heart Failure》，GLP-1RA 周制剂网状 Meta 优先投递《Diabetes Care》，图表按 300 dpi 矢量规范出图。",
    weight: 0.75,
    daysAgo: 5,
    recalledHoursAgo: 21,
    topics: ["topic_writing", "topic_hfpef", "topic_glp1"],
    convId: "sess_hfpef_pool",
  },
];

const SEED_DOCS: readonly SeedDoc[] = [
  {
    id: "src_deliver_2022",
    projectId: "proj_sglt2_hfpef",
    label: "DELIVER III 期临床试验全文（NEJM 2022）",
    group: "临床试验",
    description: "Solomon SD et al. Dapagliflozin in Heart Failure with Mildly Reduced or Preserved Ejection Fraction. N Engl J Med. 2022;387:1089-1098.",
    daysAgo: 29,
    weight: 0.9,
    href: "/app/files/src_deliver_2022",
  },
  {
    id: "src_dapa_pool_2022",
    projectId: "proj_sglt2_hfpef",
    label: "DAPA-HF 与 DELIVER 个体水平汇总（Nat Med 2022）",
    group: "系统综述",
    description: "Jhund PS et al. Dapagliflozin across the range of ejection fraction in patients with heart failure: pooled meta-analysis of DAPA-HF and DELIVER.",
    daysAgo: 24,
    weight: 0.88,
    href: "/app/files/src_dapa_pool_2022",
  },
  {
    id: "src_emperor_2021",
    projectId: "proj_sglt2_hfpef",
    label: "EMPEROR-Preserved 主报告与肾脏亚组（NEJM 2021）",
    group: "临床试验",
    description: "Anker SD et al. Empagliflozin in Heart Failure with a Preserved Ejection Fraction. N Engl J Med. 2021;385:1451-1461.",
    daysAgo: 22,
    weight: 0.82,
    href: "/app/files/src_emperor_2021",
  },
  {
    id: "src_esc_hf",
    projectId: "proj_sglt2_hfpef",
    label: "2023 ESC 急慢性心衰指南重点更新",
    group: "诊疗指南",
    description: "McDonagh TA et al. 2023 Focused Update of the 2021 ESC Guidelines for the diagnosis and treatment of acute and chronic heart failure.",
    daysAgo: 20,
    weight: 0.85,
    href: "/app/files/src_esc_hf",
  },
  {
    id: "src_ada_2026",
    projectId: "proj_glp1_t2dm",
    label: "2026 ADA 糖尿病医学诊疗标准（心肾管理篇）",
    group: "诊疗指南",
    description: "American Diabetes Association Standards of Care in Diabetes — Cardiovascular Disease, Chronic Kidney Disease and Weight Management.",
    daysAgo: 18,
    weight: 0.8,
    href: "/app/files/src_ada_2026",
  },
  {
    id: "src_surmount_step",
    projectId: "proj_glp1_t2dm",
    label: "SURMOUNT-1 与 STEP 1 长期减重随访报告",
    group: "临床试验",
    description: "替尔泊肽 72 周与司美格鲁肽 68 周体重、糖代谢及停药后体重回弹关键终点主表汇编。",
    daysAgo: 14,
    weight: 0.83,
    href: "/app/files/src_surmount_step",
  },
  {
    id: "src_rwd_dict",
    projectId: "proj_sglt2_hfpef",
    label: "华东三中心 HFpEF 真实世界随访数据库字典（v3.4）",
    group: "研究数据",
    description: "涵盖 4,280 例入排逻辑、检验指标单位标准化规则、随访删失编码及主要终点复核字段。",
    daysAgo: 10,
    weight: 0.78,
    href: "/app/files/src_rwd_dict",
  },
  {
    id: "src_af_sap",
    projectId: "proj_af_anticoag",
    label: "高龄房颤合并 CKD 抗凝安全性统计分析计划（SAP v2.1）",
    group: "研究方案",
    description: "明确 ISTH 大出血判定标准、重叠加权协变量清单、竞争风险模型及多重插补参数。",
    daysAgo: 9,
    weight: 0.76,
    href: "/app/files/src_af_sap",
  },
];

const SEED_ENTITIES: readonly SeedEntity[] = [
  { id: "hfpef", label: "射血分数保留心衰（HFpEF）", description: "左室射血分数 ≥50% 且伴利钠肽升高或心室舒张功能结构异常的心力衰竭表型。", weight: 0.84, daysAgo: 28 },
  { id: "sglt2i", label: "SGLT2 抑制剂（SGLT2i）", description: "钠-葡萄糖协同转运蛋白 2 抑制剂，在全射血分数心衰与慢性肾脏病中具有确证心肾保护作用。", weight: 0.82, daysAgo: 27 },
  { id: "glp1_gip", label: "GLP-1 / GIP 双受体激动剂", description: "兼顾强效降糖、显著减重及心血管代谢改善的新一代周制剂肠促胰素类药物。", weight: 0.78, daysAgo: 21 },
  { id: "ckd_3b_4", label: "慢性肾脏病（CKD 3b–4 期）", description: "eGFR 15–44 mL/min/1.73m² 的中重度肾功能不全人群，抗凝与降糖剂量调整的核心高危群体。", weight: 0.76, daysAgo: 17 },
  { id: "overlap_weight", label: "倾向性评分重叠加权", description: "赋予临床团队决策最均衡人群更高权重的无修剪混杂控制方法，实现协变量精确平衡。", weight: 0.74, daysAgo: 13 },
  { id: "isth_bleed", label: "ISTH 大出血标准", description: "国际血栓与止血学会定义的致死性出血、关键器官出血或血红蛋白下降 ≥20 g/L 及输血 ≥2 U 事件。", weight: 0.72, daysAgo: 10 },
];

const SEED_METHODS_RAW: ReadonlyArray<{
  id: string;
  name: string;
  title: string;
  summary: string;
  whenToUse: string;
  steps: string;
  projectId: string | null;
  daysAgo: number;
  version: number;
  trajectories: number;
  invoked: number;
  convId: string;
  topics: string[];
}> = [
  {
    id: "mth_source_recheck",
    name: "verify-trial-numbers-at-source",
    title: "证据数字回源核对",
    summary: "引用临床试验效应量、样本量与 P 值前，逐项回溯原文主表与置信区间，消除转述误差。",
    whenToUse: "撰写循证综述、药物对比表、Meta 分析结果段或回复临床问题并引用发表数字时。",
    steps: "1. 定位原始试验主表与补充材料，提取各组事件数 n/N 与校正效应量。\n2. 核对 95% 置信区间上下限及检验 P 值，确认统计模型与亚组定义。\n3. 在正文与参考文献表同步标注试验简称、第一作者年份与 PMID/DOI。",
    projectId: null,
    daysAgo: 24,
    version: 3,
    trajectories: 14,
    invoked: 29,
    convId: "sess_hfpef_pool",
    topics: ["topic_evidence"],
  },
  {
    id: "mth_drug_comparison",
    name: "structured-five-column-drug-table",
    title: "药物头对头五栏对照表",
    summary: "比较同类药物时固定按靶点频次、关键终点效应量、肾功切点、不良事件与代表试验五栏输出。",
    whenToUse: "对比两种及以上降糖药、心衰药物或口服抗凝剂的临床疗效与安全性时。",
    steps: "1. 首句给出核心选药建议与适用人群边界。\n2. 按“靶点与频次 / 主要终点 HR 或 MD / 肾功能切点 / 核心不良事件 / 代表研究”五栏排布。\n3. 标明不同试验间基线人群与随访期差异，避免跨试验直接做数值相减。",
    projectId: null,
    daysAgo: 20,
    version: 2,
    trajectories: 11,
    invoked: 22,
    convId: "sess_glp1_nma",
    topics: ["topic_writing", "topic_glp1"],
  },
  {
    id: "mth_composite_split",
    name: "split-cardiorenal-composite-endpoints",
    title: "心肾复合终点驱动成分拆分",
    summary: "解读心衰或肾脏复合终点时，必须同步呈现各独立组分 HR，避免将住院获益外推为死亡获益。",
    whenToUse: "总结 SGLT2i、ARNI、GLP-1RA 等心血管结局试验（CVOT）主要复合终点时。",
    steps: "1. 先列主要复合终点 HR、95% CI 与绝对风险降幅（ARR/NNT）。\n2. 紧接拆列心血管死亡、心衰住院及全因死亡各自的点估计与置信区间。\n3. 明确指出主要驱动事件，规范临床获益表述口径。",
    projectId: "proj_sglt2_hfpef",
    daysAgo: 15,
    version: 2,
    trajectories: 8,
    invoked: 17,
    convId: "sess_hfpef_pool",
    topics: ["topic_hfpef", "topic_evidence"],
  },
  {
    id: "mth_meta_heterogeneity",
    name: "meta-heterogeneity-stratification",
    title: "Meta 分析异质性分层溯源",
    summary: "当汇总异质性 I² >50% 时，依次按基线严重度、随访时长、给药剂量与偏倚风险分层排查。",
    whenToUse: "开展系统综述或网状 Meta 分析发现中高度统计异质性（I² >50%）时。",
    steps: "1. 采用 REML 随机效应模型与 Hartung-Knapp 置信区间校正计算合并量。\n2. 围绕基线 HbA1c/LVEF、随访周期、剂量阶梯与背景用药预设亚组与 Meta 回归。\n3. 补充逐一剔除法敏感性分析与节点劈裂一致性检验。",
    projectId: "proj_glp1_t2dm",
    daysAgo: 12,
    version: 2,
    trajectories: 7,
    invoked: 14,
    convId: "sess_glp1_nma",
    topics: ["topic_meta", "topic_glp1"],
  },
  {
    id: "mth_prisma_audit",
    name: "prisma-2020-search-ledger",
    title: "PRISMA 2020 检索式三库留痕",
    summary: "同步记录 PubMed、Embase、CENTRAL 完整布尔检索式、截止日期与逐级筛选排除理由。",
    whenToUse: "启动系统评价、网状 Meta 分析或指南证据更新检索时。",
    steps: "1. 结合 MeSH/Emtree 主题词与自由词构建三库检索式并锁定检索截止日。\n2. 保存各库命中文献条数、去重记录与双人盲法全文排除理由表。\n3. 生成符合 PRISMA 2020 规范的流程图计数核对表。",
    projectId: "proj_glp1_t2dm",
    daysAgo: 10,
    version: 1,
    trajectories: 5,
    invoked: 9,
    convId: "sess_glp1_screen",
    topics: ["topic_meta", "topic_evidence"],
  },
  {
    id: "mth_rwd_confounding",
    name: "rwd-dag-overlap-weighting",
    title: "真实世界队列混杂控制清单",
    summary: "建模前先绘制临床因果有向无环图（DAG），采用重叠加权与竞争风险模型并核查 SMD <0.1。",
    whenToUse: "开展多中心真实世界药物疗效或安全性队列比较分析时。",
    steps: "1. 与临床专家共同绘制 DAG，剔除中介变量与碰撞变量后再确定倾向性评分协变量。\n2. 主分析采用重叠加权（Overlap Weighting）并检验全部协变量 SMD <0.1。\n3. 同步报告 1:1 匹配、多重插补（MICE）及 E-value 敏感性分析。",
    projectId: "proj_sglt2_hfpef",
    daysAgo: 8,
    version: 2,
    trajectories: 6,
    invoked: 13,
    convId: "sess_rwd_psm",
    topics: ["topic_rwd", "topic_hfpef"],
  },
  {
    id: "mth_power_dual_check",
    name: "competing-risk-power-recheck",
    title: "临床研究统计效能双路径复算",
    summary: "在高龄慢病研究中同时按 Cox 与 Fine-Gray 竞争风险框架交叉核对样本量与脱落冗余。",
    whenToUse: "高龄或合并重度肾损人群前瞻/回顾队列立项及 SAP 定稿前。",
    steps: "1. 基于本院预研基线与既往试验确定年事件率、非目标死亡率及目标 HR。\n2. 分别按传统 Cox 模型与竞争风险亚分布风险模型计算所需事件数与样本量。\n3. 叠加 10%–15% 随访脱落冗余，确保关键安全性次要终点具备足够统计把握度。",
    projectId: "proj_af_anticoag",
    daysAgo: 6,
    version: 1,
    trajectories: 4,
    invoked: 8,
    convId: "sess_af_sap",
    topics: ["topic_af", "topic_rwd"],
  },
  {
    id: "mth_guideline_evidence_split",
    name: "separate-guideline-and-evidence-body",
    title: "指南推荐级别与原始证据体分层",
    summary: "清晰区分指南推荐等级、随机对照试验核心证据与真实世界外推边界，不混同级别。",
    whenToUse: "撰写临床决策建议、专题汇报或核对新发布国际指南更新要点时。",
    steps: "1. 单独列出指南发布机构、年份、推荐类别（I/IIa/IIb）与证据水平（A/B/C）。\n2. 紧接回溯该条推荐背后的关键 RCT 与随访队列，注明亚洲与高龄人群代表性。\n3. 单独提示国内说明书适应症与医保支付边界。",
    projectId: null,
    daysAgo: 4,
    version: 1,
    trajectories: 5,
    invoked: 11,
    convId: "sess_hfpef_pool",
    topics: ["topic_evidence", "topic_elderly"],
  },
];

const SEED_TOPICS: ReadonlyArray<{ id: string; label: string; trend: number }> = [
  { id: "topic_hfpef", label: "HFpEF 与 SGLT2i 心肾结局", trend: 5 },
  { id: "topic_glp1", label: "GLP-1RA 周制剂与减重证据", trend: 4 },
  { id: "topic_af", label: "高龄房颤合并 CKD 抗凝安全", trend: 3 },
  { id: "topic_rwd", label: "真实世界队列与混杂控制", trend: 2 },
  { id: "topic_evidence", label: "循证数字回源与文献核对", trend: 2 },
  { id: "topic_meta", label: "Meta 分析与异质性分层", trend: 1 },
  { id: "topic_elderly", label: "高龄与肾损人群个体化目标", trend: 0 },
  { id: "topic_writing", label: "临床写作结构与图表规范", trend: -1 },
];

const SEED_CONTENT_EDGES: ReadonlyArray<{
  id: string;
  from: string;
  to: string;
  type: MapEdge["type"];
  state?: MapEdge["state"];
  label?: string;
}> = [
  // HFpEF / SGLT2i cluster
  { id: "edg_01", from: "memory:rec_fact_dapa_deliver_pool", to: "document:src_dapa_pool_2022", type: "rests-on", state: "current" },
  { id: "edg_02", from: "memory:rec_fact_dapa_deliver_pool", to: "document:src_deliver_2022", type: "rests-on", state: "current" },
  { id: "edg_03", from: "memory:rec_fact_emperor_preserved", to: "document:src_emperor_2021", type: "rests-on", state: "current" },
  { id: "edg_04", from: "memory:rec_corr_hfpef_wording", to: "memory:rec_fact_dapa_deliver_pool", type: "relates", label: "口径依据" },
  { id: "edg_05", from: "memory:rec_corr_hfpef_wording", to: "memory:rec_fact_emperor_preserved", type: "relates", label: "复合终点对照" },
  { id: "edg_06", from: "memory:rec_corr_hfpef_wording", to: "method:mth_composite_split", type: "relates", label: "沉淀为做法" },
  { id: "edg_07", from: "memory:rec_corr_egfr_dip", to: "memory:rec_dec_egfr_twoslope", type: "relates", label: "促成两段斜率" },
  { id: "edg_08", from: "memory:rec_corr_egfr_dip", to: "document:src_deliver_2022", type: "rests-on", state: "current" },
  { id: "edg_09", from: "memory:rec_fact_rwd_cohort", to: "memory:rec_old_rwd_n", type: "replaces" },
  { id: "edg_10", from: "memory:rec_fact_rwd_cohort", to: "document:src_rwd_dict", type: "rests-on", state: "current" },
  { id: "edg_11", from: "memory:rec_fact_psm_balance", to: "memory:rec_fact_rwd_cohort", type: "relates", label: "同队列敏感性" },
  { id: "edg_12", from: "memory:rec_dec_overlap_weight", to: "memory:rec_fact_psm_balance", type: "relates", label: "主分析配对" },
  { id: "edg_13", from: "memory:rec_dec_overlap_weight", to: "method:mth_rwd_confounding", type: "relates", label: "遵循清单" },
  { id: "edg_14", from: "memory:rec_dec_overlap_weight", to: "entity:overlap_weight", type: "relates", label: "核心方法" },
  { id: "edg_15", from: "memory:rec_dec_mice_imputation", to: "memory:rec_fact_rwd_cohort", type: "relates", label: "缺失值处理" },
  { id: "edg_16", from: "memory:rec_check_esc_diuretic", to: "document:src_esc_hf", type: "rests-on", state: "changed" },
  { id: "edg_17", from: "memory:rec_check_esc_diuretic", to: "memory:rec_fact_dapa_deliver_pool", type: "relates", label: "需与主证据核对" },
  { id: "edg_18", from: "memory:rec_fact_dapa_deliver_pool", to: "entity:hfpef", type: "relates", label: "目标表型" },
  { id: "edg_19", from: "memory:rec_fact_dapa_deliver_pool", to: "entity:sglt2i", type: "relates", label: "干预类别" },
  { id: "edg_20", from: "memory:rec_dec_target_journal", to: "memory:rec_fact_rwd_cohort", type: "relates", label: "拟投期刊" },

  // GLP-1RA / Meta cluster
  { id: "edg_21", from: "memory:rec_fact_glp1_screen", to: "memory:rec_old_glp1_screen", type: "replaces" },
  { id: "edg_22", from: "memory:rec_fact_glp1_screen", to: "method:mth_prisma_audit", type: "relates", label: "检索规范" },
  { id: "edg_23", from: "memory:rec_fact_glp1_weight", to: "document:src_surmount_step", type: "rests-on", state: "current" },
  { id: "edg_24", from: "memory:rec_fact_glp1_weight", to: "entity:glp1_gip", type: "relates", label: "代表靶点" },
  { id: "edg_25", from: "memory:rec_corr_naive_comparison", to: "memory:rec_fact_glp1_weight", type: "relates", label: "比较边界" },
  { id: "edg_26", from: "memory:rec_corr_naive_comparison", to: "memory:rec_dec_reml_hk", type: "relates", label: "转入网状模型" },
  { id: "edg_27", from: "memory:rec_fact_glp1_heterogeneity", to: "memory:rec_dec_reml_hk", type: "relates", label: "异质性分层" },
  { id: "edg_28", from: "memory:rec_fact_glp1_heterogeneity", to: "method:mth_meta_heterogeneity", type: "relates", label: "排查流程" },
  { id: "edg_29", from: "memory:rec_corr_hba1c_elderly", to: "document:src_ada_2026", type: "rests-on", state: "current" },
  { id: "edg_30", from: "memory:rec_corr_hba1c_elderly", to: "memory:rec_about_rwd_gap", type: "relates", label: "高龄外推原则" },
  { id: "edg_31", from: "memory:rec_pref_drug_table", to: "method:mth_drug_comparison", type: "relates", label: "固化为模板" },
  { id: "edg_32", from: "memory:rec_pref_forest_plot", to: "memory:rec_fact_glp1_heterogeneity", type: "relates", label: "出图要求" },

  // AF + CKD anticoagulation cluster
  { id: "edg_33", from: "memory:rec_fact_af_cohort", to: "entity:ckd_3b_4", type: "relates", label: "核心人群" },
  { id: "edg_34", from: "memory:rec_fact_apixaban_bleed", to: "memory:rec_fact_af_cohort", type: "relates", label: "主终点结果" },
  { id: "edg_35", from: "memory:rec_fact_apixaban_bleed", to: "entity:isth_bleed", type: "relates", label: "判定标准" },
  { id: "edg_36", from: "memory:rec_corr_bleeding_scale", to: "memory:rec_dec_isth_primary", type: "relates", label: "口径锁定" },
  { id: "edg_37", from: "memory:rec_corr_bleeding_scale", to: "entity:isth_bleed", type: "relates", label: "标准定义" },
  { id: "edg_38", from: "memory:rec_fact_sample_size", to: "memory:rec_old_sample_size", type: "replaces" },
  { id: "edg_39", from: "memory:rec_fact_sample_size", to: "method:mth_power_dual_check", type: "relates", label: "双路径复算" },
  { id: "edg_40", from: "memory:rec_dec_sap_lock", to: "document:src_af_sap", type: "rests-on", state: "current" },
  { id: "edg_41", from: "memory:rec_dec_isth_primary", to: "document:src_af_sap", type: "rests-on", state: "current" },
  { id: "edg_42", from: "memory:rec_check_rivaroxaban_crcl", to: "memory:rec_fact_apixaban_bleed", type: "conflicts" },
  { id: "edg_43", from: "memory:rec_check_rivaroxaban_crcl", to: "memory:rec_fact_af_cohort", type: "relates", label: "高危亚组异常" },

  // Cross-cutting researcher habits & methods
  { id: "edg_44", from: "memory:rec_about_recalc", to: "method:mth_source_recheck", type: "relates", label: "核心习惯" },
  { id: "edg_45", from: "memory:rec_pref_citation_id", to: "method:mth_source_recheck", type: "relates", label: "引文核对" },
  { id: "edg_46", from: "memory:rec_pref_conclusion_first", to: "memory:rec_pref_three_pages", type: "relates", label: "简报结构" },
  { id: "edg_47", from: "memory:rec_about_reviewer", to: "memory:rec_pref_endpoint_hierarchy", type: "relates", label: "审稿视角" },
  { id: "edg_48", from: "memory:rec_pref_prisma_check", to: "method:mth_prisma_audit", type: "relates", label: "立项流程" },
  { id: "edg_49", from: "memory:rec_about_role", to: "entity:hfpef", type: "relates", label: "主攻方向" },
  { id: "edg_50", from: "memory:rec_about_role", to: "entity:sglt2i", type: "relates", label: "重点评价" },
  { id: "edg_51", from: "memory:rec_check_esc_diuretic", to: "method:mth_guideline_evidence_split", type: "relates", label: "指南分级" },
  { id: "edg_52", from: "memory:rec_dec_egfr_twoslope", to: "entity:ckd_3b_4", type: "relates", label: "肾功监测" },
];

const KIND_GROUP: Record<WebStructuredMemoryKind, string> = {
  profile: "关于你",
  preference: "偏好",
  behavior: "习惯",
  correction: "纠正",
  project_fact: "项目事实",
  analysis: "分析结果",
  decision: "决策",
  follow_up: "待办",
  person: "人物",
  note: "笔记",
  run_summary: "过程摘要",
};

interface ShowcaseState {
  anchorNow: number;
  records: WebStructuredMemory[];
  methods: WebMethod[];
  received: ReceivedCapsule[];
  topics: MapTopic[];
  hiddenEdges: Set<string>;
}

let cachedState: ShowcaseState | null = null;

function isoAgo(now: number, days: number, extraHours = 0): string {
  return new Date(now - days * DAY_MS - extraHours * HOUR_MS).toISOString();
}

function createInitialState(): ShowcaseState {
  const now = Date.now();
  const records: WebStructuredMemory[] = SEED_MEMORIES.map((seed, index) => {
    const createdAt = isoAgo(now, seed.daysAgo, (index % 5) + 1);
    const updatedAt = seed.state === "replaced" && seed.untilDaysAgo !== undefined
      ? isoAgo(now, seed.untilDaysAgo)
      : isoAgo(now, Math.max(0, seed.daysAgo - 2), index % 4);
    const recalledAt = seed.recalledHoursAgo !== undefined ? new Date(now - seed.recalledHoursAgo * HOUR_MS).toISOString() : null;
    const freshness = recalledAt
      ? Math.max(0.74, 1 - (seed.recalledHoursAgo ?? 0) / 96)
      : Math.max(0.28, 0.9 - seed.daysAgo / 60);
    const conv = CONVERSATIONS[seed.convId];
    return {
      id: seed.id,
      scope: seed.scope,
      scopeId: seed.projectId ?? "user:linzhou",
      kind: seed.kind,
      key: seed.key,
      value: seed.value,
      summary: seed.label,
      origin: "explicit",
      status: seed.state === "replaced" ? "superseded" : "active",
      confidence: null,
      importance: seed.weight,
      sensitive: false,
      evidenceCount: (seed.sources?.length ?? 0) + 1,
      version: seed.state === "replaced" ? 2 : 1,
      createdAt,
      updatedAt,
      lastConfirmedAt: updatedAt,
      lastRecalledAt: recalledAt,
      freshness,
      expiresAt: null,
      supersededBy: seed.supersededBy ?? null,
      invalidSince: seed.untilDaysAgo !== undefined ? isoAgo(now, seed.untilDaysAgo) : null,
      evidence: [
        {
          sourceType: "session",
          sourceRef: `sessions/${seed.convId}/messages/${12 + (index % 9)}`,
          quote: seed.value,
          observedAt: createdAt,
          weight: 1,
          fingerprint: `fp_${seed.id}`,
          projectId: conv?.projectId ?? seed.projectId,
          sessionTitle: conv?.title ?? null,
        },
      ],
      revisions: [
        {
          version: 1,
          value: seed.value,
          summary: seed.label,
          status: seed.state === "replaced" ? "superseded" : "active",
          changedAt: createdAt,
          reason: "recorded",
          by: "user",
        },
      ],
    };
  });

  const methods: WebMethod[] = SEED_METHODS_RAW.map((item) => {
    const at = isoAgo(now, item.daysAgo);
    return {
      id: item.id,
      projectId: item.projectId,
      revision: item.version + 1,
      name: item.name,
      description: item.summary,
      whenToUse: item.whenToUse,
      title: item.title,
      summary: item.summary,
      status: "approved",
      statusReason: null,
      origin: "explicit",
      counts: { eligible: item.invoked + 6, loaded: item.invoked + 2, invoked: item.invoked, succeeded: item.invoked, read: item.invoked + 4 },
      promotion: { status: "approved", reasons: [], missing: [] },
      body: `# ${item.title}\n\n${item.summary}\n\n## 适用场景\n${item.whenToUse}\n\n## 执行步骤\n${item.steps}`,
      version: item.version,
      bodyUpdatedAt: at,
      steps: item.steps,
      statusChangedAt: at,
      trajectories: item.trajectories,
      scope: { applicability: item.whenToUse, counterexamples: ["纯概念科普或非临床研究闲聊场景"], current: true },
      createdAt: isoAgo(now, item.daysAgo + 8),
      updatedAt: at,
    };
  });

  const received: ReceivedCapsule[] = [
    {
      id: "pack_hfpef_collab",
      revision: 3,
      title: "心内科 HFpEF 临床研究规范包",
      description: "整理自心衰专病协作组的终点判定口径、NT-proBNP 分层切点与 SGLT2i 肾功能随访模板。",
      issuerTrust: "verified",
      importedAt: isoAgo(now, 16),
      enabled: true,
      counts: { method: 4, decision: 3, preference: 5 },
      methods: ["心肾复合终点驱动成分拆分", "利尿剂与 SGLT2i 联用容量评估流程", "HFpEF 随访队列基线表标准字段"],
      scanned: true,
      waiting: 0,
      scan: null,
      card: { title: "心内科 HFpEF 临床研究规范包", author: "陈明远 主任医师", summary: "覆盖 HFpEF 入排口径、复合终点拆分与随访指标核对规范。" },
      sharedFrom: { label: "来自 陈明远 主任 的分享", authorName: "陈明远", channel: "协作组" },
    },
    {
      id: "pack_endo_meta",
      revision: 2,
      title: "内分泌代谢科 GLP-1RA 评价方法包",
      description: "包含肠促胰素类周制剂减重与血糖终点提取表、停药反弹口径及网状 Meta 异质性排查步骤。",
      issuerTrust: "verified",
      importedAt: isoAgo(now, 11),
      enabled: true,
      counts: { method: 3, preference: 4, fact: 6 },
      methods: ["PRISMA 2020 检索式三库留痕", "网状 Meta 节点劈裂一致性核查", "减重试验安慰剂基线对齐检查"],
      scanned: true,
      waiting: 0,
      scan: null,
      card: { title: "内分泌代谢科 GLP-1RA 评价方法包", author: "周敏 副主任医师", summary: "用于 2 型糖尿病与肥胖药物系统综述和头对头证据汇总。" },
      sharedFrom: { label: "来自 周敏 医生 的分享", authorName: "周敏", channel: "科室共享" },
    },
    {
      id: "pack_rwd_qc",
      revision: 1,
      title: "多中心真实世界队列统计质控清单",
      description: "高龄慢病真实世界研究的 DAG 混杂筛查、重叠加权平衡诊断及竞争风险敏感性核查清单。",
      issuerTrust: "verified",
      importedAt: isoAgo(now, 6),
      enabled: true,
      counts: { method: 3, decision: 4 },
      methods: ["真实世界队列混杂控制清单", "多重插补与完整病例一致性核对"],
      scanned: true,
      waiting: 0,
      scan: null,
      card: { title: "多中心真实世界队列统计质控清单", author: "EviMed 循证方法组", summary: "多中心电子病历队列清洗、锁库与统计分析计划标准核对项。" },
      official: { packId: "official_rwd_qc" },
    },
  ];

  // Build topic membership cleanly from seed memories + methods
  const topics: MapTopic[] = SEED_TOPICS.map((seed) => {
    const members = SEED_MEMORIES
      .filter((m) => m.state !== "replaced" && m.topics.includes(seed.id))
      .map((m) => `memory:${m.id}`);
    return {
      id: seed.id,
      label: seed.label,
      weight: members.length,
      trend: seed.trend,
      members,
    };
  });

  return { anchorNow: now, records, methods, received, topics, hiddenEdges: new Set() };
}

function getState(): ShowcaseState {
  if (!cachedState) cachedState = createInitialState();
  return cachedState;
}

function buildGroups(records: readonly WebStructuredMemory[]): Record<WebStructuredMemoryKind, WebStructuredMemory[]> {
  const groups: Record<WebStructuredMemoryKind, WebStructuredMemory[]> = {
    profile: [], preference: [], behavior: [], project_fact: [], analysis: [], decision: [],
    correction: [], follow_up: [], person: [], note: [], run_summary: [],
  };
  for (const record of records) {
    if (record.status === "archived") continue;
    groups[record.kind].push(record);
  }
  return groups;
}

export function getShowcaseProfile(): WebMemoryProfile {
  const state = getState();
  const active = state.records.filter((r) => r.status === "active");
  const conversations: Record<string, string> = {};
  for (const [id, meta] of Object.entries(CONVERSATIONS)) conversations[id] = meta.title;
  return {
    holder: { id: "user:linzhou", name: "林舟" },
    records: state.records.map((r) => ({ ...r })),
    groups: buildGroups(state.records),
    activeCount: active.length,
    pendingCount: 0,
    conversations,
    pending: [],
    forgetRequests: [],
  };
}

export function searchShowcaseMemories(query: string): WebMemorySearch {
  const state = getState();
  const needle = query.trim().toLowerCase();
  const items = state.records.filter((r) => r.status !== "archived" && (
    !needle || r.value.toLowerCase().includes(needle) || r.summary.toLowerCase().includes(needle) || r.key.toLowerCase().includes(needle)
  ));
  const conversations: Record<string, string> = {};
  for (const [id, meta] of Object.entries(CONVERSATIONS)) conversations[id] = meta.title;
  return { items, query, semantic: 0, conversations };
}

export function getShowcaseMyCapsule(): MyCapsule {
  return { capsule: null, capsules: [], entries: [], candidates: [], forgotten: [] };
}

export function getShowcaseReceived(): ReceivedCapsule[] {
  return getState().received.map((pack) => ({ ...pack }));
}

export function toggleShowcaseReceived(id: string, enabled: boolean): ReceivedCapsule | null {
  const pack = getState().received.find((item) => item.id === id);
  if (!pack) return null;
  pack.enabled = enabled;
  return { ...pack };
}

export function getShowcaseMethods(status?: string): WebMethod[] {
  const list = getState().methods;
  return (status ? list.filter((item) => item.status === status) : list).map((item) => ({ ...item }));
}

export function getShowcaseMethodSources(methodId: string): ConversationSource[] {
  const seed = SEED_METHODS_RAW.find((item) => item.id === methodId);
  if (!seed) return [];
  const conv = CONVERSATIONS[seed.convId];
  if (!conv) return [];
  return [{
    projectId: conv.projectId,
    sessionId: seed.convId,
    title: conv.title,
    at: isoAgo(getState().anchorNow, conv.daysAgo),
  }];
}

export function getShowcaseMethodVersions(methodId: string): MethodVersion[] {
  const method = getState().methods.find((item) => item.id === methodId);
  if (!method) return [];
  const list: MethodVersion[] = [{
    version: method.version ?? 1,
    revision: method.revision,
    at: method.bodyUpdatedAt ?? method.updatedAt,
    title: method.title ?? method.name,
    summary: method.summary,
    whenToUse: method.whenToUse,
    steps: method.steps,
    body: method.body,
    current: true,
  }];
  if ((method.version ?? 1) > 1) {
    list.push({
      version: (method.version ?? 1) - 1,
      revision: Math.max(1, method.revision - 1),
      at: method.createdAt,
      title: method.title ?? method.name,
      summary: method.summary,
      whenToUse: method.whenToUse,
      steps: method.steps,
      body: method.body,
      current: false,
    });
  }
  return list;
}

export function retireShowcaseMethod(id: string): WebMethod | null {
  const method = getState().methods.find((item) => item.id === id);
  if (!method) return null;
  method.status = "retired";
  method.revision += 1;
  return { ...method };
}

export function updateShowcaseRecord(
  id: string,
  update: Partial<Pick<WebStructuredMemory, "value" | "status" | "sensitive">>,
): WebStructuredMemory | null {
  const record = getState().records.find((item) => item.id === id);
  if (!record) return null;
  if (typeof update.value === "string") {
    record.value = update.value;
    record.summary = update.value.slice(0, 48);
  }
  if (update.status) record.status = update.status;
  if (typeof update.sensitive === "boolean") record.sensitive = update.sensitive;
  record.version += 1;
  record.updatedAt = new Date().toISOString();
  return { ...record };
}

export function archiveShowcaseRecord(id: string): WebStructuredMemory | null {
  return updateShowcaseRecord(id, { status: "archived" });
}

export function getShowcaseMemorySources(recordId: string): MemorySourceLink[] {
  const seed = SEED_MEMORIES.find((item) => item.id === recordId);
  if (!seed?.sources) return [];
  return seed.sources.map((src) => ({ type: src.type, id: src.id, state: src.state }));
}

export function getShowcaseRecordLinks(recordId: string): RecordLinks {
  const state = getState();
  const seed = SEED_MEMORIES.find((item) => item.id === recordId);
  const fullId = `memory:${recordId}`;
  const toNeighbour = (rec: WebStructuredMemory): RecordNeighbour => ({
    id: rec.id,
    kind: rec.kind,
    status: rec.status,
    sensitive: rec.sensitive,
    text: rec.value,
    from: rec.createdAt,
    to: rec.invalidSince ?? null,
  });

  const rests = (seed?.sources ?? []).map((src) => ({
    type: src.type,
    id: src.id,
    state: src.state,
    title: src.title,
    href: src.href,
  }));

  const replaced: RecordNeighbour[] = [];
  let replacedBy: RecordNeighbour | null = null;
  const conflicts: RecordNeighbour[] = [];

  for (const edge of SEED_CONTENT_EDGES) {
    if (state.hiddenEdges.has(edge.id)) continue;
    if (edge.type === "replaces") {
      if (edge.from === fullId && edge.to.startsWith("memory:")) {
        const target = state.records.find((r) => r.id === edge.to.slice("memory:".length));
        if (target) replaced.push(toNeighbour(target));
      } else if (edge.to === fullId && edge.from.startsWith("memory:")) {
        const target = state.records.find((r) => r.id === edge.from.slice("memory:".length));
        if (target) replacedBy = toNeighbour(target);
      }
    } else if (edge.type === "conflicts" && (edge.from === fullId || edge.to === fullId)) {
      const other = edge.from === fullId ? edge.to : edge.from;
      if (other.startsWith("memory:")) {
        const target = state.records.find((r) => r.id === other.slice("memory:".length));
        if (target) conflicts.push(toNeighbour(target));
      }
    }
  }

  const conv = seed ? CONVERSATIONS[seed.convId] : null;
  const usedIn = conv ? [{
    sessionId: seed!.convId,
    projectId: conv.projectId,
    title: conv.title,
    at: isoAgo(state.anchorNow, conv.daysAgo),
  }] : [];

  return { rests, replaced, replacedBy, conflicts, usedIn };
}

export function hideShowcaseEdge(edgeId: string, hidden: boolean): { hidden: boolean } {
  const state = getState();
  if (hidden) state.hiddenEdges.add(edgeId);
  else state.hiddenEdges.delete(edgeId);
  return { hidden };
}

export function editShowcaseTopic(id: string, edit: TopicEdit): TopicsState {
  const state = getState();
  if ("label" in edit) {
    const found = state.topics.find((t) => t.id === id);
    if (found) found.label = edit.label;
  } else if ("dismiss" in edit) {
    state.topics = state.topics.filter((t) => t.id !== id);
  } else if ("mergeInto" in edit) {
    const source = state.topics.find((t) => t.id === id);
    const target = state.topics.find((t) => t.id === edit.mergeInto);
    if (source && target) {
      const merged = [...new Set([...target.members, ...source.members])];
      target.members = merged;
      target.weight = merged.length;
      state.topics = state.topics.filter((t) => t.id !== id);
    }
  } else if ("removeMember" in edit) {
    const found = state.topics.find((t) => t.id === id);
    if (found) {
      found.members = found.members.filter((m) => m !== edit.removeMember);
      found.weight = found.members.length;
    }
  }
  return {
    status: "ready",
    topics: state.topics.map((t) => ({ ...t, edited: true })),
  };
}

export function getShowcaseMemoryMap(query: MapQuery, timeZone = "Asia/Shanghai"): MemoryMap {
  const state = getState();
  const now = state.anchorNow;
  const seedById = new Map(SEED_MEMORIES.map((s) => [s.id, s]));
  const projectFilter = query.projectId;

  const nodes: MapNode[] = [
    { id: "you:account", type: "you", label: "林舟", weight: 1, state: "current" },
    ...PROJECTS
      .filter((p) => !projectFilter || p.id === projectFilter)
      .map((p): MapNode => ({
        id: `project:${p.id}`,
        type: "project",
        label: p.name,
        weight: 0.9,
        projectId: p.id,
        state: "current",
      })),
  ];

  // Live memories
  for (const record of state.records) {
    if (record.status === "archived") continue;
    const seed = seedById.get(record.id);
    const projId = record.scope === "project" ? record.scopeId : seed?.projectId ?? null;
    if (projectFilter && projId !== projectFilter) continue;
    const topicIds = state.topics.filter((t) => t.members.includes(`memory:${record.id}`)).map((t) => t.id);
    nodes.push({
      id: `memory:${record.id}`,
      type: "memory",
      subtype: record.kind,
      group: KIND_GROUP[record.kind],
      label: record.summary,
      description: record.value,
      weight: record.importance,
      at: record.createdAt,
      until: record.invalidSince ?? null,
      freshness: record.freshness ?? 0.65,
      recalledAt: record.lastRecalledAt ?? null,
      state: record.status === "superseded" ? "replaced" : seed?.state ?? "current",
      reason: seed?.reason ?? null,
      projectId: projId,
      topics: topicIds,
      open: { kind: "record", id: record.id },
    });
  }

  // Approved methods
  for (const method of state.methods) {
    if (method.status !== "approved") continue;
    if (projectFilter && method.projectId !== projectFilter) continue;
    const seed = SEED_METHODS_RAW.find((m) => m.id === method.id);
    nodes.push({
      id: `method:${method.id}`,
      type: "method",
      group: "做法",
      label: method.title ?? method.name,
      description: method.summary ?? method.description,
      weight: 0.78,
      at: method.updatedAt,
      freshness: 0.82,
      recalledAt: isoAgo(now, 1, 4),
      state: "current",
      projectId: method.projectId,
      topics: seed?.topics ?? [],
      open: { kind: "method", id: method.id },
    });
  }

  // Knowledge documents
  for (const doc of SEED_DOCS) {
    if (projectFilter && doc.projectId !== projectFilter) continue;
    nodes.push({
      id: `document:${doc.id}`,
      type: "document",
      group: doc.group,
      label: doc.label,
      description: doc.description,
      weight: doc.weight,
      at: isoAgo(now, doc.daysAgo),
      freshness: Math.max(0.45, 0.9 - doc.daysAgo / 50),
      state: "current",
      projectId: doc.projectId,
      open: { kind: "page", href: doc.href },
    });
  }

  // Clinical concepts
  if (!projectFilter) {
    for (const ent of SEED_ENTITIES) {
      nodes.push({
        id: `entity:${ent.id}`,
        type: "entity",
        group: "概念",
        label: ent.label,
        description: ent.description,
        weight: ent.weight,
        at: isoAgo(now, ent.daysAgo),
        freshness: 0.72,
        state: "current",
      });
    }
  }

  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges: MapEdge[] = [];

  // Structure `belongs-to` edges (projects -> account, memories/docs/methods -> project or account)
  for (const node of nodes) {
    if (node.type === "you") continue;
    if (node.type === "project") {
      edges.push({ from: node.id, to: "you:account", type: "belongs-to" });
      continue;
    }
    const home = node.projectId && nodeIds.has(`project:${node.projectId}`) ? `project:${node.projectId}` : "you:account";
    if (nodeIds.has(home)) edges.push({ from: node.id, to: home, type: "belongs-to" });
  }

  // Content relation edges
  for (const edge of SEED_CONTENT_EDGES) {
    if (state.hiddenEdges.has(edge.id)) continue;
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) continue;
    edges.push({ ...edge });
  }

  // 30-day organic document & event history for 「最近变化」
  const docDayPattern = [0, 1, 0, 2, 0, 1, 1, 0, 2, 1, 0, 0, 2, 1, 0, 1, 0, 2, 1, 0, 1, 1, 0, 2, 0, 1, 1, 0, 2, 1];
  const series: MapDay[] = docDayPattern.map((count, idx) => ({
    t: new Date(now - (29 - idx) * DAY_MS).toISOString().slice(0, 10),
    document: count,
  }));

  const events: MapEvent[] = [
    ...state.records
      .filter((r) => r.status !== "archived" && r.createdAt)
      .filter((r) => !projectFilter || r.scopeId === projectFilter)
      .map((r): MapEvent => ({
        id: `evt_rec_${r.id}`,
        at: r.createdAt!,
        type: "memory",
        change: r.status === "superseded" ? "superseded" : "created",
        ref: `memory:${r.id}`,
        text: r.summary,
      })),
    ...state.methods
      .filter((m) => m.status === "approved")
      .filter((m) => !projectFilter || m.projectId === projectFilter)
      .map((m): MapEvent => ({
        id: `evt_mth_${m.id}`,
        at: m.updatedAt,
        type: "method",
        change: "learned",
        ref: `method:${m.id}`,
        text: m.title ?? m.name,
      })),
  ].sort((left, right) => right.at.localeCompare(left.at));

  const activeMemories = state.records.filter((r) => r.status === "active" && (!projectFilter || r.scopeId === projectFilter));
  const checkCount = nodes.filter((n) => n.state === "check").length;

  const topics = state.topics.map((t) => {
    const kept = t.members.filter((m) => nodeIds.has(m));
    return { ...t, members: kept, weight: kept.length };
  }).filter((t) => t.weight > 0);

  return {
    version: 1,
    scope: {
      projectId: projectFilter,
      range: { from: null, to: new Date(now).toISOString(), unit: "day" },
      timeZone,
      focus: query.focus,
      depth: query.depth,
    },
    status: { topics: "ready" },
    summary: {
      memories: activeMemories.length,
      documents: projectFilter ? (PROJECTS.find((p) => p.id === projectFilter)?.documents ?? SEED_DOCS.length) : 24,
      needsLook: checkCount,
      since: isoAgo(now, 45),
    },
    facets: {
      projects: PROJECTS.map((p) => ({ ...p })),
      aboutYou: [
        { id: "profile", label: "关于你", count: activeMemories.filter((r) => r.kind === "profile" || r.kind === "behavior").length },
        { id: "preference", label: "偏好", count: activeMemories.filter((r) => r.kind === "preference").length },
        { id: "correction", label: "纠正", count: activeMemories.filter((r) => r.kind === "correction").length },
      ],
      documentTypes: [
        { id: "trial", label: "临床试验", count: 9 },
        { id: "guideline", label: "诊疗指南", count: 6 },
        { id: "review", label: "系统综述", count: 5 },
        { id: "dataset", label: "研究数据与方案", count: 4 },
      ],
      topics,
    },
    nodes,
    edges,
    buckets: { unit: "day", series },
    events,
    truncated: { nodes: 0, edges: 0 },
    missing: [],
  };
}
