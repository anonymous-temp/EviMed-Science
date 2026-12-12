import { BookOpen, FlaskConical, Landmark, WalletCards } from "lucide-react";

export const PRODUCT_DIMENSIONS = [
  { key: "approvals", label: "监管审评与获批", shortLabel: "监管审评", icon: Landmark, ink: "text-category-work",
    provider: "国家药监局（NMPA）及药审中心（CDE）的已收录公示资料", empty: "当前未收录该产品与适应证的中国监管记录" },
  { key: "guidelines", label: "指南与共识", shortLabel: "指南共识", icon: BookOpen, ink: "text-category-resources",
    provider: "PubMed", empty: "当前未取得关联指南记录" },
  { key: "research", label: "研究与试验", shortLabel: "研究试验", icon: FlaskConical, ink: "text-category-research",
    provider: null, empty: "当前未取得关联研究记录" },
  { key: "reimbursement", label: "医保与支付", shortLabel: "医保支付", icon: WalletCards, ink: "text-category-work",
    provider: "国家医保目录", empty: "当前未取得可核对的目录条目" },
] as const;

export type ProductDimension = typeof PRODUCT_DIMENSIONS[number];
