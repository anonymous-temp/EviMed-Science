/**
 * NRDL four access pathways and six-step assessment model for ⑤ 医保准入分析.
 */

export type NrdlPathwayKey = "negotiate-new" | "bid-new" | "renew-expired" | "renew-in-term";

export interface NrdlPathway {
  key: NrdlPathwayKey;
  label: string;
  badge: string;
  summary: string;
  pricingRule: string;
  requiredDocs: readonly string[];
}

export const NRDL_PATHWAYS: readonly NrdlPathway[] = [
  {
    key: "negotiate-new",
    label: "谈判新增",
    badge: "独家创新药",
    summary: "适用于独家创新药、新获批适应证或专利保护期内品种，通过药物经济学与基金测算进入现场谈判。",
    pricingRule: "测算医保支付意愿阈值（1–3 倍人均 GDP/QALY）与参照药年治疗费用溢价空间。",
    requiredDocs: [
      "国家医保药品目录调整申报摘要（含创新性与临床价值）",
      "药品注册批件与最新版中文说明书全文",
      "关键临床试验（RCT）及国内外权威指南推荐原文",
      "药物经济学评估报告（CEA / CUA）与模型文件",
      "医保基金预算影响分析（BIA）测算表",
      "国内各省挂网价与国际参考价格证明",
    ],
  },
  {
    key: "bid-new",
    label: "竞价新增",
    badge: "非独家品种",
    summary: "适用于非独家通用名或同通用名已有多家企业获批的品种，通过企业一次性报价与医保支付意愿对比确定纳入。",
    pricingRule: "以医保方测算支付意愿为上限，报价不高于支付意愿即可纳入乙类目录（支付标准取最低有效报价）。",
    requiredDocs: [
      "非独家药品竞价申报表与通用名剂型核对单",
      "同通用名市场竞争格局与现行挂网价清单",
      "一致性评价或原研参比制剂证明文件",
      "生产产能保障与全国供应承诺书",
      "企业一次性竞价报价密封授权书",
    ],
  },
  {
    key: "renew-expired",
    label: "协议到期续约",
    badge: "两年期满",
    summary: "适用于谈判协议到期品种，按《谈判药品续约规则》依据基金实际支出与预算比值确定简易续约降幅或重新谈判。",
    pricingRule: "依据基金实际支出 / 预算比值（≤110%、110%–140%、140%–170%、170%–200% 及 >200%）分档核算降幅，或满足条件转入常规目录。",
    requiredDocs: [
      "协议期内医保基金实际支出与患者覆盖情况汇总",
      "简易续约降幅测算表（含 4 年/8 年降幅减半规则核对）",
      "真实世界临床使用与安全性监测摘要",
      "是否申请调整限定支付范围的补充临床证据",
      "续约确认函与企业报价授权书",
    ],
  },
  {
    key: "renew-in-term",
    label: "协议期内续约",
    badge: "新增适应证",
    summary: "适用于协议期内新增获批适应证或申请扩大限定支付范围的品种，合并测算新增基金支出后确定续约降幅。",
    pricingRule: "按新增适应证预计增加的医保基金支出占原预算比例核算梯度降幅，重新签署两年协议。",
    requiredDocs: [
      "新增适应证国家药监局补充申请批件与更新说明书",
      "新适应证关键临床研究与对照组疗效/安全性对比",
      "新适应证目标患者人群与基金增量测算（BIA）",
      "合并原协议支出的简易续约降幅复核表",
      "协议期内重新续约申请与谈判授权书",
    ],
  },
];

export type AssessmentStepKey = "risk" | "comparator" | "value" | "expert" | "submission" | "pricing";

export const NRDL_ASSESSMENT_STEPS: ReadonlyArray<{
  key: AssessmentStepKey;
  index: number;
  label: string;
  shortDesc: string;
}> = [
  { key: "risk", index: 1, label: "准入风险评估", shortDesc: "资格、竞争、基金冲击与支付限定风险" },
  { key: "comparator", index: 2, label: "参照药建议", shortDesc: "从专区现行目录锁定参照药与证据" },
  { key: "value", index: 3, label: "准入价值挖掘", shortDesc: "临床、经济、创新与公平性四维提炼" },
  { key: "expert", index: 4, label: "专家覆盖", shortDesc: "临床与药学评审关键覆盖动作" },
  { key: "submission", index: 5, label: "材料递交", shortDesc: "按准入方式逐项核对申报附件" },
  { key: "pricing", index: 6, label: "谈判报价", shortDesc: "参照药年费比值与谈判底价区间测算" },
];

export interface PricingDraft {
  listAnnualCost: string; // 当前年治疗费用（元）
  comparatorAnnualCost: string; // 参照药年治疗费用（元）
  targetDiscountPct: string; // 预计降幅（%）
  floorDiscountPct: string; // 底线降幅（%）
}

export const DEFAULT_PRICING_DRAFT: PricingDraft = {
  listAnnualCost: "18000",
  comparatorAnnualCost: "6500",
  targetDiscountPct: "45",
  floorDiscountPct: "60",
};

export function computePricingSummary(draft: PricingDraft) {
  const listCost = Number(draft.listAnnualCost);
  const compCost = Number(draft.comparatorAnnualCost);
  const targetDisc = Number(draft.targetDiscountPct);
  const floorDisc = Number(draft.floorDiscountPct);
  const validList = Number.isFinite(listCost) && listCost > 0;
  const validComp = Number.isFinite(compCost) && compCost > 0;
  const targetCost = validList && Number.isFinite(targetDisc) ? Math.max(0, Math.round(listCost * (1 - targetDisc / 100))) : null;
  const floorCost = validList && Number.isFinite(floorDisc) ? Math.max(0, Math.round(listCost * (1 - floorDisc / 100))) : null;
  const ratioVsComp = targetCost !== null && validComp ? Number((targetCost / compCost).toFixed(2)) : null;
  return { targetCost, floorCost, ratioVsComp };
}
