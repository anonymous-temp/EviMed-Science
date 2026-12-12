/**
 * Curated official Chinese healthcare & market-access regulatory agency directory
 * for ⑧ 政策情报台 (11 agency categories + global dual-hit search).
 */

export type AgencyCategory =
  | "医保局"
  | "药监局"
  | "卫健委"
  | "采购中心"
  | "审评中心"
  | "发改与工信"
  | "财政与税务"
  | "商保与金融"
  | "疾控与公卫"
  | "行业协会"
  | "科研与标准";

export type AgencyLevel = "国家级" | "省级" | "专业机构";

export interface PolicyAgency {
  id: string;
  name: string;
  category: AgencyCategory;
  level: AgencyLevel;
  region: string;
  url: string;
  focus: string;
}

export const AGENCY_CATEGORY_COUNTS: ReadonlyArray<{ category: AgencyCategory; totalInDirectory: number }> = [
  { category: "卫健委", totalInDirectory: 218 },
  { category: "采购中心", totalInDirectory: 37 },
  { category: "医保局", totalInDirectory: 34 },
  { category: "药监局", totalInDirectory: 34 },
  { category: "审评中心", totalInDirectory: 32 },
  { category: "发改与工信", totalInDirectory: 46 },
  { category: "财政与税务", totalInDirectory: 35 },
  { category: "商保与金融", totalInDirectory: 28 },
  { category: "疾控与公卫", totalInDirectory: 38 },
  { category: "行业协会", totalInDirectory: 42 },
  { category: "科研与标准", totalInDirectory: 32 },
];

export const OFFICIAL_POLICY_AGENCIES: readonly PolicyAgency[] = [
  { id: "nhsa", name: "国家医疗保障局（NHSA）", category: "医保局", level: "国家级", region: "全国", url: "https://www.nhsa.gov.cn/", focus: "国家医保药品目录调整、国谈续约、支付方式改革（DRG/DIP）" },
  { id: "nmpa", name: "国家药品监督管理局（NMPA）", category: "药监局", level: "国家级", region: "全国", url: "https://www.nmpa.gov.cn/", focus: "创新药审批上市、适应证变更、说明书修订与药物警戒" },
  { id: "cde", name: "国家药监局药品审评中心（CDE）", category: "审评中心", level: "专业机构", region: "全国", url: "https://www.cde.org.cn/", focus: "突破性治疗、优先审评公示、临床试验默示许可与技术指导原则" },
  { id: "nhc", name: "国家卫生健康委员会（NHC）", category: "卫健委", level: "国家级", region: "全国", url: "https://www.nhc.gov.cn/", focus: "诊疗规范、基本药物目录、公立医院绩效考核与临床合理用药" },
  { id: "smpaa", name: "上海阳光医药采购网（国家联采办）", category: "采购中心", level: "专业机构", region: "全国 / 上海", url: "https://www.smpaa.cn/", focus: "国家组织药品集中带量采购公告、中选结果与接续采购" },
  { id: "bj-nhsa", name: "北京市医疗保障局", category: "医保局", level: "省级", region: "北京", url: "https://ybj.beijing.gov.cn/", focus: "北京医保目录落地、国谈药双通道与 CHS-DRG 除外支付" },
  { id: "sh-nhsa", name: "上海市医疗保障局", category: "医保局", level: "省级", region: "上海", url: "https://ybj.sh.gov.cn/", focus: "上海医保支付、创新药械多元支付与商保衔接" },
  { id: "gd-nhsa", name: "广东省医疗保障局", category: "医保局", level: "省级", region: "广东", url: "https://hsa.gd.gov.cn/", focus: "广东联盟集采、国谈药落地与挂网价格联动" },
  { id: "js-nhsa", name: "江苏省医疗保障局", category: "医保局", level: "省级", region: "江苏", url: "https://ybj.jiangsu.gov.cn/", focus: "江苏双通道管理、阳光挂网与药品价格监测" },
  { id: "zj-nhsa", name: "浙江省医疗保障局", category: "医保局", level: "省级", region: "浙江", url: "https://ybj.zj.gov.cn/", focus: "浙江智慧医保、惠民保特药目录与集中采购" },
  { id: "nfra", name: "国家金融监督管理总局", category: "商保与金融", level: "国家级", region: "全国", url: "https://www.nfra.gov.cn/", focus: "商业健康保险创新药目录与惠民保监管政策" },
  { id: "ndrc", name: "国家发展和改革委员会", category: "发改与工信", level: "国家级", region: "全国", url: "https://www.ndrc.gov.cn/", focus: "医药产业政策、生物医药高质量发展与价格指导" },
  { id: "chinacdc", name: "中国疾病预防控制中心", category: "疾控与公卫", level: "专业机构", region: "全国", url: "https://www.chinacdc.cn/", focus: "慢病与传染病流行病学监测及防控指南" },
  { id: "cma", name: "中华医学会（CMA）", category: "行业协会", level: "专业机构", region: "全国", url: "https://www.cma.org.cn/", focus: "各专科临床诊疗指南、专家共识与全国学术年会" },
  { id: "chp", name: "国家药典委员会", category: "科研与标准", level: "专业机构", region: "全国", url: "https://www.chp.org.cn/", focus: "《中国药典》标准修订与通用名核准" },
  { id: "mof", name: "中华人民共和国财政部", category: "财政与税务", level: "国家级", region: "全国", url: "https://www.mof.gov.cn/", focus: "抗癌药与罕见病药品增值税优惠及医保财政补助" },
];
