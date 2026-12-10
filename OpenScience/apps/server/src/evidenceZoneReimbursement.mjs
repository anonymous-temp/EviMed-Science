import { frontierDayIn } from "@evimed/domain";

/**
 * @typedef {"basic" | "commercial"} CoverageType
 * @typedef {{ year: number, type: CoverageType, publishedOn: string, effectiveOn: string, attachment: string }} Catalog
 * @typedef {{ catalog: Catalog, item: number, page: number, agreementFrom: string, agreementThrough: string, scope: string }} Entry
 */

const agency = "国家医疗保障局";
const download = "https://www.nhsa.gov.cn/module/download/downfile.jsp?classid=0&filename=";

// The joint notices establish each version's publication and commencement dates.
// 2025: https://www.nhsa.gov.cn/art/2025/12/7/art_53_18971.html
// 2026: https://www.nhsa.gov.cn/art/2026/11/14/art_53_23387.html
/** @type {Catalog} */
const basic2025 = {
  year: 2025, type: "basic", publishedOn: "2025-12-07", effectiveOn: "2026-01-01",
  attachment: "a32f9f2f3fc046afaf08471f87456ce3.pdf",
};
/** @type {Catalog} */
const commercial2025 = {
  year: 2025, type: "commercial", publishedOn: "2025-12-07", effectiveOn: "2026-01-01",
  attachment: "da298734646c4a4ca1b5ca612ee23fb1.pdf",
};
/** @type {Catalog} */
const basic2026 = {
  year: 2026, type: "basic", publishedOn: "2026-11-14", effectiveOn: "2027-01-01",
  attachment: "9d2d8daed97e442a8c42f1eb67193c4e.pdf",
};
/** @type {Catalog} */
const commercial2026 = {
  year: 2026, type: "commercial", publishedOn: "2026-11-14", effectiveOn: "2027-01-01",
  attachment: "445afaff508d4c77b04b3593011a8841.pdf",
};

// Each series is ordered by effective date. A new official version retires the previous version,
// even for a product with no verified row in the new version.
const catalogs = [[basic2025, basic2026], [commercial2025, commercial2026]];
const diabetes = ["2型糖尿病", "成人2型糖尿病", "Type 2 diabetes", "Type 2 diabetes mellitus", "T2DM"];
const tirzepatideScope = "限成人2型糖尿病患者的血糖控制：在饮食控制和运动基础上，接受二甲双胍和/或磺脲类药物治疗血糖仍控制不佳的成人2型糖尿病患者。";
const semaglutideScope = "限：1.接受二甲双胍和/或磺脲类药物治疗血糖仍控制不佳的成人2型糖尿病患者；2.降低伴有心血管疾病的2型糖尿病成人患者的主要心血管不良事件(心血管死亡、非致死性心肌梗死或非致死性卒中)风险。";
const aumolertinibFirstLine = "表皮生长因子受体(EGFR)外显子19缺失或外显子21(L858R)置换突变的局部晚期或转移性非小细胞肺癌(NSCLC)成人患者的一线治疗";
const aumolertinibAfterTki = "既往经EGFR酪氨酸激酶抑制剂(TKI)治疗时或治疗后出现疾病进展，并且经检测确认存在EGFR T790M突变阳性的局部晚期或转移性非小细胞肺癌成人患者的治疗";

// Curated rows for current evidence zones. The PDF page is physical (one-based); the item
// number is printed in the corresponding table. Store only clauses relevant to the named
// indication and keep the original eligibility qualifiers. This is a positive-only lookup.
/** @type {Array<{ name: string, products: string[], indications: string[], entries: Entry[] }>} */
const verified = [
  {
    name: "替尔泊肽注射液", products: ["替尔泊肽", "替尔泊肽注射液", "Tirzepatide"], indications: diabetes,
    entries: [
      { catalog: basic2025, item: 35, page: 128, agreementFrom: "2026-01-01", agreementThrough: "2027-12-31", scope: tirzepatideScope },
      { catalog: basic2026, item: 37, page: 119, agreementFrom: "2026-01-01", agreementThrough: "2027-12-31", scope: tirzepatideScope },
    ],
  },
  {
    name: "司美格鲁肽注射液", products: ["司美格鲁肽", "司美格鲁肽注射液", "Semaglutide"], indications: diabetes,
    entries: [
      { catalog: basic2025, item: 29, page: 128, agreementFrom: "2026-01-01", agreementThrough: "2027-12-31", scope: semaglutideScope },
      { catalog: basic2026, item: 27, page: 119, agreementFrom: "2026-01-01", agreementThrough: "2027-12-31", scope: semaglutideScope },
    ],
  },
  {
    name: "甲磺酸阿美替尼片", products: ["阿美替尼", "甲磺酸阿美替尼片", "Aumseqa(阿美替尼)", "Aumolertinib"],
    indications: ["EGFR外显子19缺失或L858R突变的晚期非小细胞肺癌一线治疗,及EGFR T790M突变阳性晚期非小细胞肺癌治疗"],
    entries: [
      { catalog: basic2025, item: 161, page: 145, agreementFrom: "2026-01-01", agreementThrough: "2026-12-31",
        scope: `1.${aumolertinibFirstLine}；2.${aumolertinibAfterTki}` },
      { catalog: basic2026, item: 175, page: 132, agreementFrom: "2027-01-01", agreementThrough: "2028-12-31",
        scope: `1.${aumolertinibFirstLine}；2.${aumolertinibAfterTki}` },
    ],
  },
  {
    name: "瑞基奥仑赛注射液", products: ["瑞基奥仑赛", "瑞基奥仑赛注射液", "瑞基奥仑赛注射液(倍诺达)", "倍诺达"],
    indications: ["成人复发或难治性大B细胞淋巴瘤", "复发或难治性大B细胞淋巴瘤", "复发难治性大B细胞淋巴瘤"],
    entries: [
      { catalog: commercial2025, item: 12, page: 4, agreementFrom: "2026-01-01", agreementThrough: "2027-12-31",
        scope: "1.经过二线或以上系统性治疗后成人患者的复发或难治性大B细胞淋巴瘤，包括弥漫性大B细胞淋巴瘤非特指型、滤泡性淋巴瘤转化的弥漫性大B细胞淋巴瘤、3b级滤泡性淋巴瘤、原发纵隔大B细胞淋巴瘤、高级别B细胞淋巴瘤伴MYC和BCL-2和/或BCL-6重排(双打击/三打击淋巴瘤)。本品适应症为附条件批准上市，更多的有效性和安全性数据待上市后研究提供" },
      { catalog: basic2026, item: 297, page: 149, agreementFrom: "2027-01-01", agreementThrough: "2028-12-31",
        scope: "1.经过二线或以上系统性治疗后成人患者的复发或难治性大B细胞淋巴瘤，包括弥漫性大B细胞淋巴瘤非特指型、原发纵隔大B细胞淋巴瘤、高级别B细胞淋巴瘤伴MYC和BCL-2和/或BCL-6重排(双打击/三打击淋巴瘤)" },
    ],
  },
];

/** @param {string} label */
function labelKey(label) {
  return label.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
}

/**
 * Read the effective and publicly announced official listings for an exact product and
 * indication pair. An empty result indicates no verified match in this set of rows.
 * @param {{ product: string, indication: string }} profile
 * @param {Date} [now]
 */
export function reimbursementForProduct(profile, now = new Date()) {
  const product = labelKey(profile.product);
  const indication = labelKey(profile.indication);
  const match = verified.find((row) => row.products.some((name) => labelKey(name) === product)
    && row.indications.some((name) => labelKey(name) === indication));
  if (!match) return [];

  const today = frontierDayIn(now);
  const visibleCatalogs = new Set(catalogs.flatMap((versions) => {
    const released = versions.filter((catalog) => catalog.publishedOn <= today);
    const active = released.findLast((catalog) => catalog.effectiveOn <= today);
    const upcoming = released.filter((catalog) => catalog.effectiveOn > today);
    return active ? [active, ...upcoming] : upcoming;
  }));
  return match.entries.filter(({ catalog, agreementThrough }) => visibleCatalogs.has(catalog) && agreementThrough >= today)
    .map(({ catalog, item, page, agreementFrom, agreementThrough, scope }) => {
      const basic = catalog.type === "basic";
      const announced = today < catalog.effectiveOn || today < agreementFrom;
      const effectiveFrom = catalog.effectiveOn > agreementFrom ? catalog.effectiveOn : agreementFrom;
      const catalogName = basic ? "国家基本医保药品目录" : "商业健康保险创新药品目录";
      const position = basic ? `乙类第 ${item} 项` : `第 ${item} 项`;
      const period = `${basic ? "协议" : "条目"}有效期 ${agreementFrom} 至 ${agreementThrough}`;
      const payment = basic ? "仅适用于目录所列支付范围。" : "具体保障以商业保险合同为准。";
      return {
        id: `nhsa-${catalog.year}-${catalog.type}-${item}`,
        kind: /** @type {const} */ ("reimbursement"),
        title: `${match.name} · ${catalog.year} 年${catalogName}`,
        source: agency, agency, region: "中国",
        url: `${download}${catalog.attachment}#page=${page}`,
        date: effectiveFrom, dateKind: /** @type {const} */ ("effective"),
        detail: `${position} · ${announced ? "已公布，待生效" : "当前目录"} · ${period}。${payment}`,
        quote: scope,
        coverageType: catalog.type, catalogYear: catalog.year, effectiveFrom,
        agreementFrom, agreementThrough,
        status: announced ? /** @type {const} */ ("announced") : /** @type {const} */ ("effective"),
      };
    });
}
