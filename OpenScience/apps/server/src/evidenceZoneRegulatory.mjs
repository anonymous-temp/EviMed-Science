import { tagKey } from "./frontierTags.mjs";

const eventLabels = /** @type {const} */ ({
  approval: "正式获批",
  "review-report": "技术审评报告",
});

/**
 * @typedef {{ id: string, title: string, product: string, indication: string, sourceId: string, source: string,
 *   agency: string, region: "国内", referenceId: string, date: string, dateKind: "event" | "published",
 *   eventType: keyof typeof eventLabels, eventLabel?: string, url: string, scopeUrl?: string, detail: string, quote: string }} RegulatoryRecord
 * @typedef {{ products: string[], indications: string[], records: RegulatoryRecord[] }} RegulatoryPair
 */

const diabetes = ["2型糖尿病", "成人2型糖尿病", "Type 2 Diabetes", "Type 2 Diabetes Mellitus", "T2DM"];
const aumseqaIndication = "EGFR外显子19缺失或L858R突变的晚期非小细胞肺癌一线治疗，以及EGFR T790M突变阳性晚期非小细胞肺癌治疗";
const lymphomaIndication = "成人复发或难治性大B细胞淋巴瘤，经过二线或以上系统性治疗";
const cdeAnnual2023 = "https://www.nmpa.gov.cn/directory/web/nmpa/images/1707039824076019627.pdf";

// Each historical record is pinned to a China source and its documented scope.
// Report publication is distinct from an approval date.
/** @type {RegulatoryPair[]} */
const pairs = [
  {
    products: ["替尔泊肽", "tirzepatide", "Mounjaro", "穆峰达", "替尔泊肽注射液", "Mounjaro (tirzepatide)"],
    indications: diabetes,
    records: [{
      id: "regulatory-nmpa-tirzepatide-original", eventType: "approval", date: "2024-05-15", dateKind: "event",
      title: "国家药监局首次批准替尔泊肽注射液用于成人 2 型糖尿病", product: "穆峰达（替尔泊肽注射液）", indication: "二甲双胍和/或磺脲类治疗后血糖仍控制不佳的成人2型糖尿病",
      sourceId: "nmpa-drug-approval-notices", source: "国家药监局 · 药品批准证明文件送达信息", agency: "国家药监局", region: "国内", referenceId: "JXHS2200076 · 国药准字HJ20240021",
      url: "https://www.nmpa.gov.cn/zwfw/sdxx/sdxxyp/yppjfb/20240521135345169.html?m=&type=pc",
      scopeUrl: "https://www.nhsa.gov.cn/attach/Ypsn2025/YPSW202500036/YPSW202500036.pdf#page=2",
      detail: "首次适应证用于改善在饮食控制和运动基础上，经二甲双胍和/或磺脲类治疗后血糖仍控制不佳的成人 2 型糖尿病患者的血糖控制。送达信息于 2024 年 5 月 21 日发布。",
      quote: "替尔泊肽注射液　礼来苏州制药有限公司　国药准字HJ20240021　2024年05月15日",
    }],
  },
  {
    products: ["度拉糖肽", "度拉糖肽注射液", "度易达", "Dulaglutide", "Trulicity"],
    indications: diabetes,
    records: [
      {
        id: "regulatory-cde-dulaglutide-insulin-extension", eventType: "approval", eventLabel: "新增适应证", date: "2024-02-04", dateKind: "published",
        title: "度拉糖肽注射液在中国新增成人 2 型糖尿病联合胰岛素治疗适应证", product: "度拉糖肽注射液", indication: "成人2型糖尿病，联合胰岛素治疗",
        sourceId: "nmpa-cde-annual-drug-review-2023", source: "国家药监局药审中心 · 2023 年度药品审评报告", agency: "国家药监局", region: "国内", referenceId: "2023 年度药品审评报告 · 附件 4 第 78 项",
        url: `${cdeAnnual2023}#page=102`, detail: "该记录收录在 2023 年审评报告，页面显示报告发布日期。适应证为在饮食控制和运动基础上联合胰岛素治疗。",
        quote: "在饮食控制和运动基础上，联合胰岛素治疗，改善成人2型糖尿病患者的血糖控制。",
      },
      {
        id: "regulatory-cde-dulaglutide-original-review", eventType: "review-report", date: "2019-08-02", dateKind: "published",
        title: "国家药监局药审中心公开度拉糖肽注射液上市技术审评报告", product: "度拉糖肽注射液（度易达）", indication: "成人2型糖尿病",
        sourceId: "nmpa-cde-postmarket-reports", source: "国家药监局药审中心 · 上市药品信息", agency: "国家药监局药审中心", region: "国内", referenceId: "JXSL1700046 · JXSL1700047",
        url: "https://www.cde.org.cn/main/xxgk/postmarketpage?acceptidCODE=44c5fa1745a6684d020d9bba576e72d9",
        scopeUrl: "https://www.nhsa.gov.cn/attach/Ypsn2024/YPSN202400006/YPSN202400006.pdf",
        detail: "药审中心公示了上市技术审评报告及说明书附件。显示日期为公示日期。",
        quote: "度拉糖肽注射液(JXSL1700046-47)申请上市技术审评报告.pdf",
      },
    ],
  },
  {
    products: ["恒格列净", "脯氨酸恒格列净", "脯氨酸恒格列净片", "瑞沁", "Henagliflozin"],
    indications: diabetes,
    records: [{
      id: "regulatory-nmpa-henagliflozin-original", eventType: "approval", date: "2021-12-31", dateKind: "published",
      title: "国家药监局批准脯氨酸恒格列净片上市", product: "脯氨酸恒格列净片（瑞沁）", indication: "成人2型糖尿病",
      sourceId: "nmpa-innovative-drug-announcements", source: "国家药监局 · 创新药品名录", agency: "国家药监局", region: "国内", referenceId: "XZXK-2021-299",
      url: "https://www.nmpa.gov.cn/directory/web/nmpa/zhuanti/cxylqx/cxypxx/20211231170018189.html",
      detail: "公告载明该药适用于改善成人 2 型糖尿病患者的血糖控制。显示日期为公告发布日期。",
      quote: "适用于改善成人2型糖尿病患者的血糖控制。",
    }],
  },
  {
    products: ["达格列净二甲双胍缓释片", "达格列净二甲双胍缓释片（Ⅰ）", "达格列净二甲双胍缓释片（Ⅱ）", "达格列净二甲双胍缓释片（Ⅲ）", "达格列净二甲双胍缓释片（Ⅳ）", "安达释"],
    indications: diabetes,
    records: [{
      id: "regulatory-nmpa-dapagliflozin-metformin-original", eventType: "approval", date: "2024-02-04", dateKind: "published",
      title: "达格列净二甲双胍缓释片在中国首次获批上市", product: "达格列净二甲双胍缓释片（Ⅰ）、（Ⅱ）、（Ⅲ）、（Ⅳ）", indication: "适合接受达格列净和盐酸二甲双胍治疗的成人2型糖尿病",
      sourceId: "nmpa-cde-annual-drug-review-2023", source: "国家药监局药审中心 · 2023 年度药品审评报告", agency: "国家药监局", region: "国内", referenceId: "2023 年度药品审评报告 · 附件 4 第 8 项",
      url: `${cdeAnnual2023}#page=88`,
      detail: "该记录涵盖四种规格的复方制剂，收录在 2023 年审评报告。显示日期为报告发布日期。",
      quote: "本品配合饮食控制和运动，适用于适合接受达格列净和盐酸二甲双胍治疗的 2 型糖尿病成人患者改善血糖控制。",
    }],
  },
  {
    products: ["德曲妥珠单抗", "注射用德曲妥珠单抗", "优赫得", "Trastuzumab deruxtecan", "Enhertu", "T-DXd"],
    indications: [
      "HER2阳性转移性乳腺癌", "HER2阳性不可切除或转移性乳腺癌", "不可切除或转移性HER2阳性成人乳腺癌",
      "HER2-positive metastatic breast cancer", "HER2-positive unresectable or metastatic breast cancer",
    ],
    records: [{
      id: "regulatory-nmpa-deruxtecan-her2-positive-original", eventType: "approval", date: "2024-02-04", dateKind: "published",
      title: "德曲妥珠单抗在中国首次批准上市", product: "注射用德曲妥珠单抗（优赫得）", indication: "既往接受过一种或一种以上抗HER2药物治疗的不可切除或转移性HER2阳性成人乳腺癌",
      sourceId: "nmpa-cde-annual-drug-review-2023", source: "国家药监局药审中心 · 2023 年度药品审评报告", agency: "国家药监局", region: "国内", referenceId: "2023 年度药品审评报告 · 附件 5 第 18 项",
      url: `${cdeAnnual2023}#page=106`,
      scopeUrl: "https://www.nhsa.gov.cn/attach/Ypsn2024/YPSW202400235/YPSW202400235%28PPT%29.pdf",
      detail: "2023 年审评报告收录该品种首次批准上市。适应证取自医保申报公示所列说明书，显示日期为审评报告发布日期。",
      quote: "注射用德曲妥珠单抗　Daiichi Sankyo Europe GmbH　首次批准上市",
    }],
  },
  {
    products: ["泊基奥仑赛", "泊基奥仑赛注射液", "泊基奥仑赛注射液（赛泊华）", "赛泊华", "IM19"],
    indications: [
      "成人复发或难治性大B细胞淋巴瘤", "复发或难治性大B细胞淋巴瘤", lymphomaIndication,
      "成人复发或难治性大B细胞淋巴瘤（含弥漫性大B细胞淋巴瘤非特指型、3b级滤泡性淋巴瘤和高级别B细胞淋巴瘤）",
    ],
    records: [{
      id: "regulatory-nmpa-im19-original", eventType: "approval", date: "2026-11-09", dateKind: "published",
      title: "国家药监局批准泊基奥仑赛注射液上市", product: "泊基奥仑赛注射液（赛泊华）", indication: lymphomaIndication,
      sourceId: "qinghai-mpa-nmpa-announcement", source: "青海省药监局 · 转载国家药监局公告", agency: "国家药监局", region: "国内", referenceId: "20261106163047100",
      url: "https://ypjgj.qinghai.gov.cn/Article/FormDetailsYJJ?Article_ID=69A73293-20D4-40F6-90F6-B7C4F39BBA33",
      detail: "限既往接受二线或以上系统治疗的成人，涵盖弥漫性大 B 细胞淋巴瘤非特指型、3b 级滤泡性淋巴瘤和高级别 B 细胞淋巴瘤。所示为转载发布日期。",
      quote: "用于治疗经过二线或以上系统性治疗后成人复发或难治性大B细胞淋巴瘤患者",
    }],
  },
  {
    products: ["阿美替尼", "甲磺酸阿美替尼", "Aumolertinib", "Aumseqa", "Aumseqa（阿美替尼）"],
    indications: [
      "非小细胞肺癌", "EGFR突变非小细胞肺癌", "Non-Small Cell Lung Cancer", "NSCLC", aumseqaIndication,
      "EGFR外显子19缺失或L858R突变的晚期非小细胞肺癌一线治疗，及EGFR T790M突变阳性晚期非小细胞肺癌治疗",
      "既往EGFR-TKI治疗进展后的T790M突变阳性局部晚期或转移性非小细胞肺癌",
    ],
    records: [{
      id: "regulatory-nmpa-aumolertinib-original", eventType: "approval", eventLabel: "附条件获批", date: "2020-05-14", dateKind: "published",
      title: "国家药监局首次附条件批准甲磺酸阿美替尼片上市", product: "甲磺酸阿美替尼片", indication: "既往EGFR-TKI治疗进展后的T790M突变阳性局部晚期或转移性非小细胞肺癌",
      sourceId: "most-nmpa-programme-notice", source: "科技部 · 国家药监局发布", agency: "国家药监局", region: "国内", referenceId: "科技部公开信息 6538",
      url: "https://www.most.gov.cn/ztzl/zdzx/gzxgz/zdxy/202005/t20200514_6538.html",
      detail: "首次适应证适用于既往 EGFR-TKI 治疗期间或治疗后疾病进展、经检测确认 EGFR T790M 突变阳性的局部晚期或转移性非小细胞肺癌成人患者。所示为公告发布日期。",
      quote: "并且经检测确认存在EGFR T790M突变阳性的局部晚期或转移性非小细胞肺癌成人患者。",
    }],
  },
];

/** @param {{ product: string, indication: string }} profile */
export function regulatoryForProduct(profile) {
  const product = tagKey(profile.product);
  const indication = tagKey(profile.indication);
  return pairs
    .filter((pair) => pair.products.some((alias) => tagKey(alias) === product) && pair.indications.some((alias) => tagKey(alias) === indication))
    .flatMap((pair) => pair.records)
    .sort((left, right) => right.date.localeCompare(left.date))
    .map((record) => ({ ...record, kind: /** @type {const} */ ("regulatory"), eventLabel: record.eventLabel ?? eventLabels[record.eventType] }));
}
