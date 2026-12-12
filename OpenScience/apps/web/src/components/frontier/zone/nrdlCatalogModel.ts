/**
 * 2027 NRDL adjustment timeline, 22-item checklist, and catalog classification grouping
 * for ③ 医保目录及调整.
 */

export interface NrdlTimelineStage {
  id: string;
  monthLabel: string;
  title: string;
  targetDate: string; // YYYY-MM-DD
  summary: string;
  acceleratedNote?: string;
}

export interface NrdlTodoItem {
  id: string;
  stageId: string;
  category: "申报材料" | "数据截止" | "专家沟通" | "报价测算" | "合规复核";
  title: string;
  deliverable: string;
}

export const NRDL_2027_TIMELINE: readonly NrdlTimelineStage[] = [
  {
    id: "consult",
    monthLabel: "1 月",
    title: "调整方案征求意见",
    targetDate: "2027-01-15",
    summary: "跟踪国家医保局年度调整工作方案与申报条件征求意见稿，锁定申报资格与截止口径。",
  },
  {
    id: "apply",
    monthLabel: "4 月",
    title: "企业正式申报",
    targetDate: "2027-04-15",
    summary: "完成药品基本信息、临床价值摘要、药物经济学与基金影响测算材料线上提交。",
  },
  {
    id: "formal-review",
    monthLabel: "5 月",
    title: "形式审查与公示",
    targetDate: "2027-05-20",
    summary: "核对初审与复审公示名单，及时回应形式审查补正与社会公示异议。",
  },
  {
    id: "expert-review",
    monthLabel: "6 月",
    title: "综合组与专业组专家评审",
    targetDate: "2027-06-25",
    summary: "围绕临床必要性、参照药选择与创新价值完成评审沟通与证据回应。",
  },
  {
    id: "negotiate",
    monthLabel: "9 月",
    title: "现场谈判与竞价",
    targetDate: "2027-09-15",
    summary: "依据药物经济学测算与医保基金预算影响完成底价推演与现场谈判。",
    acceleratedNote: "年度提速：较往年 11 月提前至 9 月中旬，整体节奏压缩约 2 个月",
  },
  {
    id: "publish",
    monthLabel: "10 月",
    title: "新版目录公布与落地准备",
    targetDate: "2027-10-25",
    summary: "核对正式目录限定支付范围、协议有效期与各省挂网执行衔接。",
  },
];

export const NRDL_2027_TODOS: readonly NrdlTodoItem[] = [
  // 1月 征求意见 (4)
  { id: "t01", stageId: "consult", category: "申报材料", title: "核对年度目录调整方案征求意见稿变动点", deliverable: "政策变动对照表" },
  { id: "t02", stageId: "consult", category: "合规复核", title: "确认本品种上市/适应证获批时间是否落在申报窗口内", deliverable: "申报资格确认单" },
  { id: "t03", stageId: "consult", category: "专家沟通", title: "梳理行业协会与学会渠道的意见反馈要点", deliverable: "征求意见反馈函" },
  { id: "t04", stageId: "consult", category: "数据截止", title: "锁定核心临床研究与真实世界证据检索截止日", deliverable: "证据检索基线" },
  // 4月 正式申报 (5)
  { id: "t05", stageId: "apply", category: "申报材料", title: "编制并复核《国家医保药品目录调整申报摘要》", deliverable: "申报摘要幻灯片" },
  { id: "t06", stageId: "apply", category: "数据截止", title: "完成关键 RCT、Meta 分析与指南推荐原文归档", deliverable: "临床证据附件包" },
  { id: "t07", stageId: "apply", category: "报价测算", title: "确定参照药并完成药物经济学（CEA/CUA）模型测算", deliverable: "药物经济学报告" },
  { id: "t08", stageId: "apply", category: "报价测算", title: "完成医保基金预算影响分析（BIA）三年测算", deliverable: "基金影响测算表" },
  { id: "t09", stageId: "apply", category: "合规复核", title: "完成说明书、专利状态、国际参考价与国内挂网价校对", deliverable: "价格与合规证明" },
  // 5月 形式审查 (3)
  { id: "t10", stageId: "formal-review", category: "合规复核", title: "跟踪形式审查初审名单并核对品种名称、剂型与适应证", deliverable: "形审公示核对记录" },
  { id: "t11", stageId: "formal-review", category: "申报材料", title: "针对形审反馈准备补充证明与说明函", deliverable: "形审补正材料" },
  { id: "t12", stageId: "formal-review", category: "专家沟通", title: "监测公示期竞品异议并准备事实回应口径", deliverable: "公示期应答预案" },
  // 6月 专家评审 (4)
  { id: "t13", stageId: "expert-review", category: "专家沟通", title: "按治疗领域梳理临床与药学评审核心关切问题", deliverable: "核心 Q&A 手册" },
  { id: "t14", stageId: "expert-review", category: "申报材料", title: "更新与参照药的头对头/间接比较疗效与安全性摘要", deliverable: "参照药对照卡片" },
  { id: "t15", stageId: "expert-review", category: "数据截止", title: "补充最新获批适应证或顶会（ASCO/ADA/ESC 等）数据更新", deliverable: "最新进展补充页" },
  { id: "t16", stageId: "expert-review", category: "专家沟通", title: "准备创新性、临床未满足需求与患者获益陈述材料", deliverable: "价值陈述要点" },
  // 9月 谈判与竞价 (4)
  { id: "t17", stageId: "negotiate", category: "报价测算", title: "测算医保底价区间与多轮报价策略（含信封价沙盘）", deliverable: "谈判报价方案" },
  { id: "t18", stageId: "negotiate", category: "报价测算", title: "评估谈判价格对医院准入、自费市场与国际参考价的影响", deliverable: "价格联动评估表" },
  { id: "t19", stageId: "negotiate", category: "合规复核", title: "完成企业内部价格授权审批与谈判代表授权书", deliverable: "内部授权审批单" },
  { id: "t20", stageId: "negotiate", category: "报价测算", title: "开展全流程模拟谈判演练与限定支付范围口径确认", deliverable: "模拟谈判纪要" },
  // 10月 公布与落地 (2)
  { id: "t21", stageId: "publish", category: "合规复核", title: "核对正式目录条款、限定支付范围与协议起止日期", deliverable: "目录条款核对单" },
  { id: "t22", stageId: "publish", category: "申报材料", title: "启动各省挂网、双通道申报与医院药事会准入资料包发放", deliverable: "省域落地执行包" },
];

export function stageCountdown(targetDate: string, now = new Date()): { label: string; days: number; state: "done" | "soon" | "upcoming" } {
  const target = new Date(`${targetDate}T00:00:00+08:00`).getTime();
  const diffDays = Math.ceil((target - now.getTime()) / 86_400_000);
  if (diffDays < 0) return { label: `已过 ${Math.abs(diffDays)} 天`, days: diffDays, state: "done" };
  if (diffDays <= 45) return { label: `剩余 ${diffDays} 天`, days: diffDays, state: "soon" };
  return { label: `还有 ${diffDays} 天`, days: diffDays, state: "upcoming" };
}

/** Infer a clean pharmacologic / ATC-style cluster label for catalog entries when formal ATC code is absent. */
export function inferCatalogCluster(name: string, sectionLabel: string): string {
  const text = name.normalize("NFKC");
  if (/胰岛素/.test(text)) return "A10A · 胰岛素及其类似物";
  if (/司美格鲁肽|利拉鲁肽|度拉糖肽|艾塞那肽|利司那肽|贝那鲁肽|洛塞那肽|替尔泊肽/.test(text)) return "A10BJ · GLP-1 / 双靶点受体激动剂";
  if (/列净/.test(text)) return "A10BK · SGLT2 抑制剂";
  if (/列汀/.test(text)) return "A10BH · DPP-4 抑制剂";
  if (/二甲双胍/.test(text)) return "A10BA · 双胍类降糖药";
  if (/阿卡波糖|伏格列波糖|米格列醇/.test(text)) return "A10BF · α-糖苷酶抑制剂";
  if (/替尼|塞尼|拉非尼/.test(text)) return "L01E · 蛋白激酶抑制剂 (TKI)";
  if (/单抗|珠单抗|利尤单抗|西单抗|妥单抗/.test(text)) return "L01F · 单克隆抗体 / ADC";
  if (/奥仑赛|基仑赛|细胞/.test(text)) return "L01X · 细胞治疗与创新生物制剂";
  if (/沙坦|普利|地平|洛尔|利尿/.test(text)) return "C09 / C07 · 心血管与降压用药";
  if (/他汀|依折麦布|依洛尤|阿利西尤/.test(text)) return "C10A · 调脂药物";
  return `${sectionLabel || "其他"} · 目录条目`;
}
