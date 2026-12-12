import { Activity, BookOpen, CalendarDays, ClipboardList, FileArchive, GitCompareArrows, LayoutDashboard, Landmark } from "lucide-react";
import type { ZoneRole } from "@/lib/evidenceTopicClient";

/** Colour follows the subject. Selection and links keep the shared action colour. */
export const ZONE_CORE_GROUPS = {
  research: { label: "研究与比较", ink: "text-category-research", surface: "bg-category-research-soft" },
  policy: { label: "医保与政策", ink: "text-category-work", surface: "bg-category-work-soft" },
  evidence: { label: "证据与会议", ink: "text-category-resources", surface: "bg-category-resources-soft" },
} as const;

type ZoneCoreGroup = keyof typeof ZONE_CORE_GROUPS;

/** V3's business destinations, distinct from the optional editorial modules. */
export const ZONE_CORE_FUNCTIONS = [
  {
    key: "pipeline", group: "research", label: "管线总览", icon: Activity, summary: "研发进展与在研试验",
    available: "按专区主题检索 ClinicalTrials.gov，查看试验分期、状态、申办方及登记日期。", sourceTitle: "研究与研发动态", role: "research",
    missing: "当前可查看本次登记快照；历史阶段变化与中国、欧洲登记库尚未接入。",
    requirements: ["可核对的试验注册号", "产品与适应证对应关系", "公开阶段、状态及前后记录"],
  },
  {
    key: "product", group: "research", label: "产品 360°", icon: LayoutDashboard, summary: "研究、获批与指南全景",
    available: "查询本专区已确认的产品及适应证，汇集对应的研究、监管、指南和医保资料。", sourceTitle: "产品与适应证档案", role: null,
    missing: "当前未取得可确认的产品和适应证记录。",
    requirements: ["产品、适应证及适用人群", "监管、研究与医保状态的独立来源", "地区、发生日期及生效日期"],
  },
  {
    key: "directory", group: "policy", label: "医保目录调整", wrapAt: 4, icon: ClipboardList, summary: "目录版本与支付范围",
    available: "对比两版正式医保目录，查看本专区相关的新增、调出与条目变化。", sourceTitle: "目录与政策资料", role: "policy",
    missing: "正式目录发布和生效的日期分别列出。",
    requirements: ["两个指定的正式目录版本", "完整性、版本与生效日期", "稳定条目标识及支付范围原文"],
  },
  {
    key: "comparison", group: "research", label: "竞品分析", icon: GitCompareArrows, summary: "同临床问题的研究证据",
    available: "按研究对照设计、人群和终点，查看登记库已公开的各组结局数值。", sourceTitle: "研究资料", role: "research",
    missing: "分组数值来自各试验公开的结果，跨研究差异需结合人群、终点和时间窗解读。",
    requirements: ["一致的疾病、人群与治疗阶段", "研究身份、设计及干预对照", "终点、随访时间和原始结果"],
  },
  {
    key: "access", group: "policy", label: "医保准入分析", wrapAt: 4, icon: Landmark, summary: "准入要件与证据材料",
    available: "查看与本专区主题相关的正式目录条目、协议期限及支付条件。", sourceTitle: "准入相关政策资料", role: "policy",
    missing: "企业申报资格需按正式规则和具体材料核对。",
    requirements: ["指定年度公开准入规则", "观察对象与要件适用条件", "逐项证据、出处及核对状态"],
  },
  {
    key: "package", group: "evidence", label: "证据包", icon: FileArchive, summary: "证据卡片与来源材料",
    available: "选择本专题资讯和证据卡片，保存独立版本并下载 Markdown 或 JSON 来源摘要。", sourceTitle: "已收录证据卡片", role: null,
    missing: "导出所选资料的来源、摘要和检索范围；不包含未经授权的全文，也不代表完整文献检索。",
    requirements: ["明确的专题问题和纳入排除范围", "选定研究与原始来源", "数据截止日、方法与结果版本"],
  },
  {
    key: "congress", group: "evidence", label: "学术会议动态", wrapAt: 4, icon: CalendarDays, summary: "会议进展与研究更新",
    available: "查看与本专区主题相关的会议、报道和摘要。", sourceTitle: "专题会议动态", role: "conference",
    missing: "摘要、试验和后续论文的完整关联尚未建立。",
    requirements: ["会议及摘要身份", "相关试验注册号", "后续论文、更新日期与来源"],
  },
  {
    key: "policy", group: "policy", label: "政策情报站", wrapAt: 2, icon: BookOpen, summary: "政策原文与适用条件",
    available: "查看本专区已关联的政策，按标题或关键词进一步筛选。", sourceTitle: "专题政策动态", role: "policy",
    missing: "产品适用条件以政策原文为准。",
    requirements: ["文号、地区及生效时间", "条款原文和前一版本", "产品、适应证及适用限制"],
  },
] as const satisfies readonly { key: string; group: ZoneCoreGroup; label: string; wrapAt?: number; icon: typeof Activity; summary: string; available: string; sourceTitle: string; role: ZoneRole | null; missing: string; requirements: readonly string[] }[];

export type ZoneCoreFunctionKey = typeof ZONE_CORE_FUNCTIONS[number]["key"];
export function zoneCoreFunction(value: string | null) {
  return ZONE_CORE_FUNCTIONS.find(item => item.key === value);
}
export const zoneCoreHref = (path: string, key: ZoneCoreFunctionKey) => `${path}?tab=functions&function=${key}`;
