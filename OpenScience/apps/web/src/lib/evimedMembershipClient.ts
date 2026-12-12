import { productRequest } from "./productClient";
import { assertSessionGeneration, sessionGeneration } from "./sessionLifecycle";
import { webApiBase } from "./apiClient";

export type MembershipRecord = Record<string, unknown>;
export type MembershipOperation = "overview" | "vip-products" | "bean-products" | "bean-balance" | "orders" | "bean-records" | "create-order" | "wechat" | "alipay" | "order" | "invoice" | "invoice-companies" | "profile" | "quota" | "profile-update" | "profile-avatar" | "profile-reminder-dismiss" | "institution-search" | "institution-provinces" | "institution-cities";
export const membershipRecord = (value: unknown): MembershipRecord => value && typeof value === "object" && !Array.isArray(value) ? value as MembershipRecord : {};
export function membershipText(...values: unknown[]): string {
  for (const value of values) if ((typeof value === "string" || typeof value === "number") && String(value).trim()) return String(value).trim();
  return "";
}
function membershipDate(...values: unknown[]): string {
  const value = membershipText(...values);
  if (!/^(?:\d{10}|\d{13})$/.test(value)) return value;
  const date = new Date(Number(value) * (value.length === 10 ? 1000 : 1));
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}
export function membershipNumber(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string" || typeof value === "string" && !value.trim()) return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}
const nonNegative = (value: unknown) => { const number = membershipNumber(value); return number !== null && number >= 0 ? number : null; };
const positiveInteger = (value: unknown) => { const number = membershipNumber(value); return number !== null && Number.isSafeInteger(number) && number > 0 ? number : null; };
const firstNumber = (...values: unknown[]) => { for (const value of values) { const number = nonNegative(value); if (number !== null) return number; } return null; };

/** The hosted session owns the upstream credential. No membership token is read or retained here. */
export async function membershipRequest<T = unknown>(operation: MembershipOperation, body: MembershipRecord = {}, signal?: AbortSignal): Promise<T> {
  const generation = sessionGeneration();
  signal?.throwIfAborted();
  try {
    const result = await productRequest<T>(`/evimed-membership/${operation}`, "POST", body, { signal });
    signal?.throwIfAborted();
    assertSessionGeneration(generation);
    return result;
  } catch (error) {
    assertSessionGeneration(generation);
    throw error;
  }
}

export interface MembershipFunction { name: string; expiresAt: string; raw: MembershipRecord }
export interface MembershipOverview {
  version: string | null; planName: string; identity: string; balance: number | null; expiresAt: string;
  expired: boolean; functions: MembershipFunction[]; freeCount: Record<string, number | null>;
  membership: MembershipRecord; user: MembershipRecord; profile: MembershipRecord; quota: DownloadQuota | null;
  availability: Record<string, "available" | "unavailable">;
}
const PLAN_NAMES: Record<string, string> = { free: "免费版", base: "基础版", pro: "专业版", proMax: "旗舰版", enterprise: "企业版" };
export function normalizeMembershipOverview(value: unknown, now = Date.now()): MembershipOverview {
  const source = membershipRecord(value), membership = membershipRecord(source.membership), user = membershipRecord(source.user);
  const version = membershipText(membership.version) || null;
  const expiresAt = membershipDate(membership.endTime, membership.currentPeriodEnd);
  const expiry = expiresAt ? Date.parse(expiresAt) : NaN;
  const expired = version !== null && version !== "free" && Number.isFinite(expiry) && expiry <= now;
  const legacyVip = membershipNumber(user.vip);
  const activeSubscription = Boolean(version && version !== "free" && !expired);
  const identity = legacyVip === 102 || activeSubscription ? "超级会员" : legacyVip === 101 ? "会员" : Object.keys(user).length ? "普通会员" : "会员身份暂不可用";
  const functions = (Array.isArray(user.functionInfo) ? user.functionInfo : []).map(item => {
    const raw = membershipRecord(item);
    return { name: membershipText(raw.vipName, raw.name), expiresAt: membershipDate(raw.vipEndTime, raw.endTime), raw };
  }).filter(item => item.name);
  return { version, planName: version ? PLAN_NAMES[version] ?? version : "会员方案暂不可用", identity,
    balance: nonNegative(membership.balance), expiresAt, expired, functions,
    freeCount: Object.fromEntries(Object.entries(membershipRecord(source.freeCount)).map(([key, count]) => [key, nonNegative(count)])), membership, user,
    profile: membershipRecord(source.profile), quota: source.quota == null ? null : normalizeDownloadQuota(source.quota),
    availability: Object.fromEntries(Object.entries(membershipRecord(source.availability)).map(([key, status]) => [key, status === "available" ? "available" : "unavailable"])) };
}
export async function fetchMembershipOverview(signal?: AbortSignal): Promise<MembershipOverview> {
  return normalizeMembershipOverview(await membershipRequest("overview", {}, signal));
}

export interface MembershipFeature { label: string; available: boolean | null; description?: string }
/** Commercial copy migrated from Vue src/stores/modules/auth.js PLAN_STATIC; never an authorization source. */
export const LEGACY_MEMBERSHIP_FEATURES: Record<string, MembershipFeature[]> = {
  free: [
    { label: "AI 搜索：多轮问答", available: true }, { label: "医疗领域智能体使用：每日 1 次", available: true },
    { label: "每月赠送灵豆", available: false }, { label: "每日免费原文下载", available: false },
    { label: "智能体任务优先排队", available: false }, { label: "专属模型库调用权", available: false },
  ],
  base: [
    { label: "每月赠送 300 灵豆", available: true }, { label: "每日免费原文下载 10 次", available: true },
    { label: "AI 搜索：多轮对话", available: true }, { label: "医疗领域智能体使用：无限制", available: true },
    { label: "智能体任务优先排队", available: false }, { label: "专属模型库调用权", available: false },
  ],
  pro: [
    { label: "每月赠送 1500 灵豆", available: true }, { label: "每日免费原文下载 10 次", available: true },
    { label: "AI 搜索：多轮对话", available: true }, { label: "医疗领域智能体使用：无限制", available: true },
    { label: "智能体任务优先排队", available: false }, { label: "专属模型库调用权", available: false },
  ],
  proMax: [
    { label: "每月赠送 4500 灵豆", available: true }, { label: "每日免费原文下载 20 次", available: true },
    { label: "AI 搜索：多轮对话", available: true }, { label: "医疗领域智能体使用：无限制", available: true },
    { label: "智能体任务优先排队", available: true }, { label: "专属模型库调用权（联系商务定制）", available: true },
  ],
  enterprise: [
    { label: "获取全部权益", available: true }, { label: "定制化开发", available: true },
    { label: "AI 搜索：多轮对话", available: true }, { label: "医疗领域智能体使用：无限制", available: true },
    { label: "智能体任务优先排队", available: true }, { label: "专属模型库调用权（联系商务定制）", available: true },
  ],
};
export const MEMBERSHIP_AGENT_NAMES: Record<string, string> = {
  common: "深度研究", "drug-safety-analysis": "药品安全评估", "project-application-form": "申报书撰写", "quantitative-analysis": "文献计量分析",
  "research-topic-selection": "科研选题", "evidence-based-comprehensive-evaluation": "循证综合评价", "paper-review": "论文智能预审",
  "statistical-analysis": "统计分析", "meta-analysis": "Meta 分析", "mendelian-randomization": "孟德尔随机化",
};
export interface MembershipTier {
  goodsId: string; name: string; interval: "monthly" | "yearly" | "unknown"; quantity: number;
  price: number | null; originalPrice: number | null; average: number | null; days: number | null; raw: MembershipRecord;
}
export interface MembershipPlan { key: string; name: string; description: string; tiers: MembershipTier[]; features: MembershipFeature[]; featuresSource: "catalogue" | "legacy-description"; raw: MembershipRecord }
const planKey = (raw: MembershipRecord) => {
  const explicit = membershipText(raw.version, raw.planType);
  if (explicit) return explicit;
  const name = membershipText(raw.name, raw.goodsName, raw.tag);
  return Object.entries(PLAN_NAMES).find(([, label]) => name.startsWith(label))?.[0] ?? membershipText(raw.id, raw.goodsId, raw.name);
};
function normalizeTier(value: unknown): MembershipTier {
  const raw = membershipRecord(value), days = nonNegative(raw.days);
  const cycle = membershipText(raw.interval).toLowerCase();
  const interval = cycle === "yearly" || cycle === "annual" ? "yearly" : cycle === "monthly" ? "monthly" : days !== null && days >= 365 ? "yearly" : days !== null && days > 0 ? "monthly" : "unknown";
  return { goodsId: membershipText(raw.goodsId, raw.id), name: membershipText(raw.name, raw.goodsName), interval, quantity: positiveInteger(raw.num) ?? 1,
    price: firstNumber(raw.presentPrice, raw.price), originalPrice: nonNegative(raw.originalPrice), average: nonNegative(raw.average), days, raw };
}
function normalizeFeatures(value: unknown): MembershipFeature[] {
  if (!Array.isArray(value)) return [];
  return value.map(item => {
    const raw = membershipRecord(item), available = raw.available ?? raw.enabled;
    return { label: typeof item === "string" ? item.trim() : membershipText(raw.label, raw.name, raw.text, raw.title),
      available: typeof available === "boolean" ? available : null };
  }).filter(item => item.label);
}
function planFeatures(raw: MembershipRecord, key: string): Pick<MembershipPlan, "features" | "featuresSource"> {
  return Array.isArray(raw.features) ? { features: normalizeFeatures(raw.features), featuresSource: "catalogue" }
    : { features: (LEGACY_MEMBERSHIP_FEATURES[key] ?? []).map(item => ({ ...item })), featuresSource: "legacy-description" };
}
/** Prices always come from the catalogue. Legacy commercial copy is identified separately from live rights. */
export function normalizeMembershipPlans(value: unknown): MembershipPlan[] {
  if (Array.isArray(value)) {
    const plans = new Map<string, MembershipPlan>();
    for (const item of value) {
      const raw = membershipRecord(item), key = planKey(raw);
      if (!key) continue;
      const plan = plans.get(key) ?? { key, name: PLAN_NAMES[key] ?? membershipText(raw.name, raw.goodsName), description: membershipText(raw.description, raw.notes, raw.remark), tiers: [], ...planFeatures(raw, key), raw };
      plan.tiers.push(normalizeTier(raw));
      plans.set(key, plan);
    }
    return [...plans.values()];
  }
  return Object.entries(membershipRecord(value)).flatMap(([key, value]) => {
    const raw = membershipRecord(value);
    if (!Object.keys(raw).length) return [];
    return [{ key, name: membershipText(raw.tag, raw.name, raw.goodsName) || PLAN_NAMES[key] || key, description: membershipText(raw.description, raw.notes, raw.remark),
      tiers: (Array.isArray(raw.tiers) ? raw.tiers : []).map(normalizeTier), ...planFeatures(raw, key), raw }];
  });
}
export async function fetchMembershipPlans(signal?: AbortSignal) { return normalizeMembershipPlans(await membershipRequest("vip-products", {}, signal)); }

export interface BeanProduct { id: string; title: string; beans: number | null; bonus: number | null; price: number | null; originalPrice: number | null; quantity: number; description: string; raw: MembershipRecord }
export function normalizeBeanProducts(value: unknown): BeanProduct[] {
  if (!Array.isArray(value)) throw new Error("灵豆套餐暂时无法读取，请重试。");
  return value.map(value => {
    const raw = membershipRecord(value);
    return { id: membershipText(raw.id, raw.goodsId), title: membershipText(raw.name, raw.goodsName, raw.title), beans: nonNegative(raw.legumes), bonus: nonNegative(raw.legumesDeliver),
      price: firstNumber(raw.presentPrice, raw.price), originalPrice: nonNegative(raw.originalPrice), quantity: positiveInteger(raw.num) ?? 1, description: membershipText(raw.notes, raw.description, raw.remark), raw };
  }).filter(item => item.id);
}
export async function fetchBeanProducts(signal?: AbortSignal) { return normalizeBeanProducts(await membershipRequest("bean-products", {}, signal)); }
export async function fetchBeanBalance(signal?: AbortSignal) { return nonNegative(await membershipRequest("bean-balance", {}, signal)); }
export interface DownloadQuota { unlimited: boolean; daily: number | null; permanent: number | null }
export function normalizeDownloadQuota(value: unknown): DownloadQuota {
  const raw = membershipRecord(value);
  return { unlimited: [true, 1, "1", "true"].includes(raw.unlimited as string | number | boolean), daily: nonNegative(raw.daily), permanent: nonNegative(raw.permanent) };
}
export async function fetchMembershipDownloadQuota(signal?: AbortSignal): Promise<DownloadQuota> { return normalizeDownloadQuota(await membershipRequest("quota", {}, signal)); }

export interface MembershipOrder { id: string; orderNo: string; title: string; createdAt: string; paidAt: string; amount: number | null; status: number | null; raw: MembershipRecord }
export interface MembershipPage<T> { items: T[]; total: number | null; hasMore: boolean; page: number; pageSize: number }
export interface MembershipPageInput { pageNum: number; pageSize: number }
export interface MembershipOrderInput extends MembershipPageInput { status?: number | "" }
export function pickMembershipAmount(value: unknown): number | null {
  const source = membershipRecord(value), data = membershipRecord(source.data);
  for (const container of [source, data, membershipRecord(source.order), membershipRecord(data.order)]) {
    for (const field of ["amount", "payAmount", "actualAmount", "totalAmount", "orderAmount"]) {
      const number = nonNegative(container[field]);
      if (number !== null) return number;
    }
  }
  return null;
}
export function formatMembershipAmount(value: number | null): string {
  return value !== null && Number.isFinite(value) ? value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—";
}
export function normalizeMembershipOrder(value: unknown): MembershipOrder {
  const outer = membershipRecord(value), raw = outer.order && typeof outer.order === "object" ? membershipRecord(outer.order) : outer;
  return { id: membershipText(raw.id), orderNo: membershipText(raw.orderNo), title: membershipText(raw.remark, raw.goodsName, raw.name),
    createdAt: membershipDate(raw.createTime), paidAt: membershipDate(raw.paymentTime), amount: pickMembershipAmount(outer), status: nonNegative(raw.status), raw };
}
export function paymentStatus(order: Pick<MembershipOrder, "status">): "pending" | "paid" | "closed" | "invoiced" | "unknown" {
  return order.status === 0 ? "pending" : order.status === 1 ? "paid" : order.status === 2 ? "closed" : order.status === 3 ? "invoiced" : "unknown";
}
function normalizePage<T>(value: unknown, input: MembershipPageInput, normalize: (value: unknown) => T): MembershipPage<T> {
  const outer = membershipRecord(value), data = membershipRecord(outer.data);
  const rows = [value, outer.records, outer.rows, outer.list, outer.data, data.records, data.rows, data.list].find(Array.isArray);
  if (!rows) throw new Error("记录暂时无法读取，请重新加载。");
  const total = firstNumber(outer.total, outer.totalCount, outer.count, membershipRecord(outer.page).total, membershipRecord(outer.pageInfo).total, data.total, data.totalCount, data.count);
  return { items: rows.map(normalize), total, page: input.pageNum, pageSize: input.pageSize,
    hasMore: rows.length > 0 && (total !== null ? input.pageNum * input.pageSize < total : rows.length >= input.pageSize) };
}
export function normalizeMembershipOrders(value: unknown, input: MembershipPageInput) { return normalizePage(value, input, normalizeMembershipOrder); }
export async function fetchMembershipOrders(input: MembershipOrderInput, signal?: AbortSignal) { return normalizeMembershipOrders(await membershipRequest("orders", { ...input }, signal), input); }
export interface BeanRecord { id: string; title: string; createdAt: string; change: number | null; balance: number | null; raw: MembershipRecord }
export function normalizeBeanRecord(value: unknown): BeanRecord {
  const raw = membershipRecord(value);
  return { id: membershipText(raw.id), title: membershipText(raw.remark), createdAt: membershipDate(raw.ts, raw.createTime), change: membershipNumber(raw.changeNumber), balance: nonNegative(raw.balance), raw };
}
export function normalizeBeanRecords(value: unknown, input: MembershipPageInput) { return normalizePage(value, input, normalizeBeanRecord); }
export async function fetchBeanRecords(input: MembershipPageInput, signal?: AbortSignal) { return normalizeBeanRecords(await membershipRequest("bean-records", { ...input }, signal), input); }

export interface InvoiceCompany { name: string; taxNumber: string }
export async function fetchInvoiceCompanies(keyword: string, signal?: AbortSignal): Promise<InvoiceCompany[]> {
  const source = await membershipRequest("invoice-companies", { keyword: keyword.trim() }, signal);
  const raw = membershipRecord(source), rows = [source, raw.data, raw.records, raw.list].find(Array.isArray);
  if (!rows) throw new Error("发票抬头查询暂时不可用。");
  return rows.map(item => { const value = membershipRecord(item); return { name: membershipText(value.companyName), taxNumber: membershipText(value.creditNo) }; }).filter(item => item.name);
}
export interface MembershipInvoiceInput {
  ids: string[]; invoiceHeader: string; invoiceHeaderType: "个人/非企业" | "企业抬头"; taxpayerIdentificationNumber: string; mailAddress: string;
  nameOfBank?: string; accountOpeningBankAccount?: string; companyAddress?: string; phoneNumber?: string;
}
export async function submitMembershipInvoice(input: MembershipInvoiceInput, signal?: AbortSignal) { return membershipRequest("invoice", { ...input }, signal); }

export interface CreateMembershipOrderInput { kind: "membership" | "lingdou"; goodsId: string; requestId: string; quantity?: number; customize?: number }
export interface CreatedMembershipOrder { orderNo: string; kind: "membership" | "lingdou"; amount: number | null; membershipPreview: { startDate: string; endDate: string } | null }
export async function createMembershipOrder(input: CreateMembershipOrderInput, signal?: AbortSignal): Promise<CreatedMembershipOrder> {
  const body = { kind: input.kind, goodsId: input.goodsId, requestId: input.requestId,
    ...(input.quantity !== undefined ? { quantity: input.quantity } : {}), ...(input.customize !== undefined ? { customize: input.customize } : {}) };
  const raw = membershipRecord(await membershipRequest("create-order", body, signal)), orderNo = membershipText(raw.orderNo);
  if (!orderNo) throw new Error("订单创建结果暂未确认，请先到订单记录查询，避免重复提交。");
  const preview = membershipRecord(raw.membershipPreview);
  return { orderNo, kind: input.kind, amount: pickMembershipAmount(raw), membershipPreview: Object.keys(preview).length ? { startDate: membershipText(preview.startDate), endDate: membershipText(preview.endDate) } : null };
}
export async function fetchMembershipOrder(orderNo: string, signal?: AbortSignal): Promise<MembershipOrder> {
  const order = normalizeMembershipOrder(await membershipRequest("order", { orderNo }, signal));
  if (order.orderNo && order.orderNo !== orderNo) throw new Error("订单信息不一致，请重新查询。");
  return { ...order, orderNo: order.orderNo || orderNo };
}
export interface WechatMembershipPayment { orderNo: string; qrCode: string; expiresAt?: string }
export async function createWechatPayment(orderNo: string, signal?: AbortSignal): Promise<WechatMembershipPayment> {
  const raw = membershipRecord(await membershipRequest("wechat", { orderNo }, signal));
  const qrCode = membershipText(raw.qrCode);
  if (membershipText(raw.orderNo) !== orderNo || !/^data:image\/(?:png|jpe?g|gif|webp);base64,[a-zA-Z0-9+/=\r\n]+$/.test(qrCode)) throw new Error("支付二维码暂时不可用，请重新获取。");
  return { orderNo, qrCode, ...(membershipText(raw.expiresAt) ? { expiresAt: membershipText(raw.expiresAt) } : {}) };
}
export interface AlipayMembershipPayment { orderNo: string; action: string; fields: Array<{ name: string; value: string }> }
export async function createAlipayPayment(orderNo: string, signal?: AbortSignal): Promise<AlipayMembershipPayment> {
  const raw = membershipRecord(await membershipRequest("alipay", { orderNo }, signal));
  const action = membershipText(raw.action);
  let url: URL;
  try { url = new URL(action); } catch { throw new Error("支付宝付款地址暂时不可用。"); }
  if (membershipText(raw.orderNo) !== orderNo || url.protocol !== "https:" || url.username || url.password || url.hostname !== "openapi.alipay.com" || !Array.isArray(raw.fields)) throw new Error("支付宝付款信息暂时不可用。");
  const fields = raw.fields.map(field => { const item = membershipRecord(field); return { name: membershipText(item.name), value: typeof item.value === "string" ? item.value : "" }; });
  if (!fields.length || fields.some(field => !field.name)) throw new Error("支付宝付款信息不完整，请重试。");
  return { orderNo, action, fields };
}

export const MEMBERSHIP_PROFILE_TITLES = ["未定级（含研究生在读）", "初级职称", "中级职称", "副高级职称", "高级职称"] as const;
export interface MembershipInstitution { id: string; type: 1 | 2; name: string; province: string; city: string }
export interface MembershipProfileUpdate {
  userName: string; accountName: string; hospital: MembershipInstitution; office: string; title: string; career: string; birthday: string; weichatId: string;
}
export interface MembershipProfile extends MembershipProfileUpdate { phone: string; email: string; avatar: string; progress: number | null; raw: MembershipRecord }
export function normalizeMembershipInstitution(value: unknown, type: 1 | 2 = 1): MembershipInstitution {
  const raw = membershipRecord(value);
  return { id: membershipText(raw.hospitalId, raw.schoolId, raw.id), type: Number(raw.type) === 2 ? 2 : Number(raw.type) === 1 ? 1 : type,
    name: membershipText(raw.hospitalName, raw.schoolName, raw.name, typeof value === "string" ? value : ""), province: membershipText(raw.province), city: membershipText(raw.city) };
}
export function validMembershipInstitution(value: MembershipInstitution): boolean {
  return Boolean(value.name.trim() && [1, 2].includes(value.type) && (value.id || value.province && (value.type === 2 || value.city)));
}
export function membershipAvatarUrl(reference: unknown): string {
  const root = webApiBase.endsWith("/api") ? webApiBase : `${webApiBase}/api`;
  return typeof reference === "string" && reference.length <= 20_000 && /^[A-Za-z0-9_-]+$/.test(reference) ? `${root}/evimed-membership/avatar/${reference}` : "";
}
export function normalizeMembershipProfile(value: unknown): MembershipProfile {
  const raw = membershipRecord(value);
  if (!Object.keys(raw).length) throw new Error("个人资料暂时无法读取，请重试。");
  return { userName: membershipText(raw.userName, raw.nickName, raw.name), accountName: membershipText(raw.accountName), phone: membershipText(raw.phonenumber, raw.phone), email: membershipText(raw.email),
    hospital: normalizeMembershipInstitution(raw.hospital ?? raw.orgName ?? raw.organization), office: membershipText(raw.office, raw.department, raw.deptName), title: membershipText(raw.title, raw.professionalTitle),
    career: membershipText(raw.career), birthday: membershipDate(raw.birthday).slice(0, 10), weichatId: membershipText(raw.weichatId), avatar: membershipAvatarUrl(raw.avatarRef), progress: nonNegative(raw.profileProgress), raw };
}
export async function fetchMembershipProfile(signal?: AbortSignal): Promise<MembershipProfile> { return normalizeMembershipProfile(await membershipRequest("profile", {}, signal)); }
export async function updateMembershipProfile(input: MembershipProfileUpdate, signal?: AbortSignal) {
  const body = { userName: input.userName.trim(), accountName: input.accountName.trim(), hospital: normalizeMembershipInstitution(input.hospital), office: input.office.trim(),
    title: input.title.trim(), career: input.career.trim(), birthday: input.birthday.trim(), weichatId: input.weichatId.trim() };
  return membershipRequest("profile-update", body, signal);
}
export async function dismissMembershipProfileReminder(signal?: AbortSignal) { return membershipRequest("profile-reminder-dismiss", {}, signal); }
export async function searchMembershipInstitutions(input: { type: 1 | 2; keyword: string; pageNum: number }, signal?: AbortSignal): Promise<MembershipPage<MembershipInstitution>> {
  const page = { pageNum: input.pageNum, pageSize: 20 };
  const result = await membershipRequest("institution-search", { ...page, type: input.type === 1 ? "hospital" : "school", keyword: input.keyword.trim() }, signal);
  return normalizePage(result, page, item => normalizeMembershipInstitution(item, input.type));
}
const institutionLocations = (value: unknown) => {
  if (!Array.isArray(value) || value.some(item => typeof item !== "string")) throw new Error("机构所在地暂时无法读取，请重试。");
  return value.filter(item => item.trim());
};
export async function fetchMembershipProvinces(type: 1 | 2, signal?: AbortSignal): Promise<string[]> {
  return institutionLocations(await membershipRequest("institution-provinces", { type: type === 1 ? "hospital" : "school" }, signal));
}
export async function fetchMembershipCities(province: string, signal?: AbortSignal): Promise<string[]> {
  return institutionLocations(await membershipRequest("institution-cities", { province }, signal));
}
export async function uploadMembershipAvatar(image: { type: "image/png" | "image/jpeg"; base64: string }, signal?: AbortSignal) {
  return membershipRequest<{ avatarRef: string | null; saved: boolean }>("profile-avatar", { image }, signal);
}
