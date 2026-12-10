/**
 * @typedef {Object} GuidelineFact
 * @property {string} id
 * @property {string} title
 * @property {string} source
 * @property {string} url
 * @property {string | null} region
 * @property {null} agency
 * @property {string} date
 * @property {"published"} dateKind
 * @property {string} detail
 * @property {string | null} quote
 * @property {"guideline"} kind
 * @property {"product" | "indication"} recommendationScope
 */

const advancedEgfrSettings = "EGFR外显子19缺失或L858R突变的晚期非小细胞肺癌一线治疗,及EGFR T790M突变阳性晚期非小细胞肺癌治疗";
const adultRelapsedLbcl = "成人复发或难治性大B细胞淋巴瘤";

/**
 * Reviewed recommendations from publisher full text. Match named products and profile indications
 * explicitly. Each summary retains the recommendation's own population, setting, and scope.
 * @type {Array<{ products: string[], indications: string[], facts: Array<Omit<GuidelineFact, "kind" | "dateKind" | "agency">> }>}
 */
const recommendedSources = [
  {
    products: ["替尔泊肽", "tirzepatide"],
    indications: ["2型糖尿病", "type 2 diabetes", "type 2 diabetes mellitus"],
    facts: [
      {
        id: "guideline:10.1007/s00125-026-06855-7",
        title: "ADA/EASD 2型糖尿病管理共识（2026）",
        source: "ADA / EASD",
        url: "https://link.springer.com/article/10.1007/s00125-026-06855-7",
        region: "美国 / 欧洲",
        date: "2026-10-02",
        detail: "在合并肥胖及阻塞性睡眠呼吸暂停的2型糖尿病人群中，共识提出可优先考虑替尔泊肽或具有相应获益证据的 GLP-1 受体激动剂。见阻塞性睡眠呼吸暂停章节。",
        quote: "For people with obesity, type 2 diabetes and OSA, tirzepatide or a GLP-1 RA with proven benefit could be prioritised.",
        recommendationScope: "product",
      },
      {
        id: "guideline:10.2337/dc26-s008",
        title: "ADA 糖尿病诊疗标准（2026）第8章：肥胖和体重管理",
        source: "美国糖尿病协会（ADA）",
        url: "https://doi.org/10.2337/dc26-s008",
        region: "美国",
        date: "2025-12-08",
        detail: "第8.18条适用于合并超重或肥胖的糖尿病人群，将替尔泊肽与司美格鲁肽列为体重管理的优先药物选项（A级证据）。",
        quote: "with greater weight loss efficacy (i.e., semaglutide or tirzepatide)",
        recommendationScope: "product",
      },
    ],
  },
  {
    products: ["Aumseqa(阿美替尼)", "阿美替尼", "aumolertinib", "almonertinib"],
    indications: [advancedEgfrSettings],
    facts: [
      {
        id: "guideline:10.3760/cma.j.cn112137-20250511-01152",
        title: "中华医学会肺癌临床诊疗指南（2025版）",
        source: "中华医学会肿瘤学分会",
        url: "https://cs.medjournals.cn/article/en/doi/full/10.3760/cma.j.cn112137-20250511-01152",
        region: "中国",
        date: "2025-09-09",
        detail: "指南在Ⅳ期非小细胞肺癌治疗章节中，将阿美替尼列为 EGFR 敏感突变的一线治疗选项，并列为一代或二代 EGFR-TKI 耐药后发生广泛进展且 T790M 阳性时的治疗选项。",
        quote: null,
        recommendationScope: "product",
      },
    ],
  },
  {
    products: ["泊基奥仑赛注射液(赛泊华)", "泊基奥仑赛"],
    indications: [adultRelapsedLbcl, `${adultRelapsedLbcl}(含弥漫性大B细胞淋巴瘤非特指型、3b级滤泡性淋巴瘤和高级别B细胞淋巴瘤)`],
    facts: [
      {
        id: "guideline:10.1002/hem3.70207",
        title: "欧洲血液学协会大B细胞淋巴瘤临床实践指南（2025）",
        source: "欧洲血液学协会（EHA）",
        url: "https://onlinelibrary.wiley.com/doi/full/10.1002/hem3.70207",
        region: "欧洲",
        date: "2025-09-23",
        detail: "见三线及后线章节。对既往至少两线治疗且二线未接受抗 CD19 CAR-T 的复发或难治性大B细胞淋巴瘤，指南列出抗 CD19 CAR-T 治疗选项；文中点名的是其他产品。",
        quote: "if not treated with anti-CD19 CAR T-cells in the second line: offer CD19 CAR T-cell therapy",
        recommendationScope: "indication",
      },
    ],
  },
];

/** @param {string} value */
function normalizedLabel(value) {
  return value.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
}

/**
 * @param {{ product: string, indication: string }} profile
 * @returns {GuidelineFact[]}
 */
export function guidelinesForProduct(profile) {
  const product = normalizedLabel(profile.product);
  const indication = normalizedLabel(profile.indication);
  const match = recommendedSources.find((entry) => entry.products.some((name) => normalizedLabel(name) === product)
    && entry.indications.some((name) => normalizedLabel(name) === indication));
  return match?.facts.map((fact) => ({ ...fact, kind: "guideline", dateKind: "published", agency: null })) ?? [];
}
