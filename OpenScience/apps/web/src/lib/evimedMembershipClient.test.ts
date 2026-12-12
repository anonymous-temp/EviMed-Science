import { beforeEach, expect, it, vi } from "vitest";
import {
  createAlipayPayment, createMembershipOrder, createWechatPayment, fetchInvoiceCompanies, fetchMembershipOrder, formatMembershipAmount,
  membershipRequest, normalizeBeanProducts, normalizeBeanRecords, normalizeDownloadQuota, normalizeMembershipOrders,
  normalizeMembershipOverview, normalizeMembershipPlans, paymentStatus, pickMembershipAmount, submitMembershipInvoice,
  normalizeMembershipProfile, updateMembershipProfile, normalizeMembershipInstitution, validMembershipInstitution, membershipAvatarUrl,
  searchMembershipInstitutions, fetchMembershipProvinces, fetchMembershipCities, uploadMembershipAvatar,
} from "./evimedMembershipClient";
import { WEB_SESSION_ENDED_EVENT } from "./sessionLifecycle";

const authenticatedFetch = vi.hoisted(() => vi.fn());
vi.mock("./apiClient", async original => ({ ...await original<typeof import("./apiClient")>(), webApiBase: "/api", fetchWithWebAuth: authenticatedFetch }));
beforeEach(() => authenticatedFetch.mockReset());
const reply = (data: unknown) => new Response(JSON.stringify({ data }));

it("uses the hosted authenticated boundary, unwraps once and forwards cancellation", async () => {
  const data = { records: [], data: { domainField: "retained" } };
  authenticatedFetch.mockResolvedValue(reply(data));
  const signal = new AbortController().signal;
  await expect(membershipRequest("orders", { pageNum: 1 }, signal)).resolves.toEqual(data);
  expect(authenticatedFetch).toHaveBeenCalledWith("/api/evimed-membership/orders", expect.objectContaining({ method: "POST", body: '{"pageNum":1}', signal }));
});

it("rejects old account responses even if transport did not honor cancellation", async () => {
  let resolve!: (response: Response) => void;
  authenticatedFetch.mockReturnValue(new Promise<Response>(done => { resolve = done; }));
  const rejected = expect(membershipRequest("overview")).rejects.toMatchObject({ name: "StaleSessionError" });
  window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT));
  resolve(reply({ membership: { version: "pro", balance: 100 } }));
  await rejected;
});

it("preserves absent rights and invalid numeric data as unknown rather than free or zero", () => {
  expect(normalizeMembershipOverview({ membership: null, user: null, freeCount: null })).toMatchObject({ version: null, balance: null, expired: false, freeCount: {}, quota: null });
  expect(normalizeMembershipOverview({ membership: { version: "free", balance: 0 }, user: { vip: 0 }, freeCount: { common: "0", meta: false, other: "" } })).toMatchObject({ version: "free", balance: 0, identity: "普通会员", freeCount: { common: 0, meta: null, other: null } });
  expect(normalizeDownloadQuota({ unlimited: "true" })).toEqual({ unlimited: true, daily: null, permanent: null });
});

it("keeps legacy identity independent of an expired subscription and retains named grants", () => {
  const result = normalizeMembershipOverview({ membership: { version: "pro", endTime: "2020-01-01" }, user: { vip: 102, functionInfo: [{ vipName: "证据卡片" }] }, quota: { unlimited: false, daily: 0, permanent: 2 } }, Date.parse("2026-11-09"));
  expect(result).toMatchObject({ identity: "超级会员", expired: true, planName: "专业版", functions: [{ name: "证据卡片" }], quota: { daily: 0, permanent: 2 } });
  expect(normalizeMembershipOverview({ membership: { version: "pro", endTime: 1_577_836_800_000 } }, Date.parse("2026-11-09"))).toMatchObject({ expired: true, expiresAt: "2020-01-01T00:00:00.000Z" });
});

it("adapts both original catalogue shapes without inventing a price or using commercial copy as live rights", () => {
  const flat = normalizeMembershipPlans([
    { name: "专业版（月付）", goodsId: 7, presentPrice: "29.90", originalPrice: "35.00", days: 30, num: 1 },
    { name: "专业版（年付）", goodsId: 8, price: "299", days: 365, num: 1, average: "24.92" },
    { name: "基础版（月付）", goodsId: 9, days: 30 },
  ]);
  expect(flat[0]).toMatchObject({ key: "pro", featuresSource: "legacy-description", tiers: [{ goodsId: "7", interval: "monthly", price: 29.9 }, { goodsId: "8", interval: "yearly", price: 299, average: 24.92 }] });
  expect(flat[1].tiers[0].price).toBeNull();
  const nested = normalizeMembershipPlans({ pro: { tag: "专业方案", tiers: [{ goodsId: "pro-year", interval: "yearly", price: 0, num: 2 }], features: [{ text: "A benefit", available: false }] } });
  expect(nested[0]).toMatchObject({ name: "专业方案", featuresSource: "catalogue", features: [{ label: "A benefit", available: false }], tiers: [{ quantity: 2, price: 0 }] });
  expect(normalizeMembershipPlans({ pro: { tiers: [], features: [] } })[0].features).toEqual([]);
});

it("takes real payable amounts from the provider and keeps absent money distinguishable", () => {
  expect(pickMembershipAmount({ amount: "", data: { order: { actualAmount: "14.50" } } })).toBe(14.5);
  expect(pickMembershipAmount({ amount: false, data: { payAmount: 0 } })).toBe(0);
  expect(pickMembershipAmount({ amount: -1 })).toBeNull();
  expect(formatMembershipAmount(null)).toBe("—");
  expect(formatMembershipAmount(0)).toBe("0.00");
  expect(normalizeBeanProducts([{ id: 3, legumes: "100", legumesDeliver: 0, presentPrice: "80", originalPrice: "100" }])[0]).toMatchObject({ beans: 100, bonus: 0, price: 80, originalPrice: 100 });
});

it("keeps paginated lists and signed bean changes while refusing unavailable list shapes", () => {
  expect(normalizeMembershipOrders({ records: [{ id: 5, orderNo: "O-5", remark: "A subscription", amount: "30.00", status: 1 }], total: 11 }, { pageNum: 1, pageSize: 10 })).toMatchObject({ total: 11, hasMore: true, items: [{ id: "5", title: "A subscription", amount: 30, status: 1 }] });
  expect(normalizeBeanRecords({ rows: [{ id: 2, changeNumber: "-10", balance: "0", ts: "2026-11-09" }] }, { pageNum: 1, pageSize: 10 })).toMatchObject({ total: null, items: [{ change: -10, balance: 0, createdAt: "2026-11-09" }] });
  expect(normalizeBeanRecords([{ createTime: 1_577_836_800 }], { pageNum: 1, pageSize: 10 }).items[0].createdAt).toBe("2020-01-01T00:00:00.000Z");
  expect(() => normalizeMembershipOrders(null, { pageNum: 1, pageSize: 10 })).toThrow();
});

it("recognizes only known order states and rejects a response for a different order", async () => {
  expect([0, 1, 2, 3, 9, null].map(status => paymentStatus({ status }))).toEqual(["pending", "paid", "closed", "invoiced", "unknown", "unknown"]);
  authenticatedFetch.mockResolvedValue(reply({ order: { orderNo: "another-order", status: 1 } }));
  await expect(fetchMembershipOrder("requested-order")).rejects.toThrow("订单信息不一致");
});

it("keeps one caller-owned idempotency key and never turns a missing create receipt into a new order", async () => {
  authenticatedFetch.mockResolvedValue(reply({ orderNo: "O-6", amount: "28.50", membershipPreview: { startDate: "2026-11-09", endDate: "2026-12-09" } }));
  const input = { kind: "membership" as const, goodsId: "p-1", requestId: "one-checkout-intent", quantity: 1 };
  const uiPurchase = { ...input, title: "Display only", displayAmount: 29.99 };
  await expect(createMembershipOrder(uiPurchase)).resolves.toMatchObject({ orderNo: "O-6", amount: 28.5, membershipPreview: { endDate: "2026-12-09" } });
  expect(JSON.parse(authenticatedFetch.mock.calls[0][1].body)).toEqual(input);
  authenticatedFetch.mockResolvedValue(reply({}));
  await expect(createMembershipOrder(input)).rejects.toThrow("避免重复提交");
  expect(authenticatedFetch).toHaveBeenCalledTimes(2);
});

it("accepts only server-adapted payment media and native form fields, never executable HTML", async () => {
  authenticatedFetch.mockResolvedValueOnce(reply({ orderNo: "O-7", qrCode: "data:image/png;base64,aGVsbG8=" }));
  await expect(createWechatPayment("O-7")).resolves.toMatchObject({ qrCode: "data:image/png;base64,aGVsbG8=" });
  authenticatedFetch.mockResolvedValueOnce(reply({ orderNo: "O-7", qrCode: "data:image/svg+xml,<svg onload='alert(1)'/>" }));
  await expect(createWechatPayment("O-7")).rejects.toThrow();
  authenticatedFetch.mockResolvedValueOnce(reply({ orderNo: "O-7", action: "https://openapi.alipay.com/gateway.do", fields: [{ name: "biz_content", value: '{"out_trade_no":"O-7"}' }] }));
  await expect(createAlipayPayment("O-7")).resolves.toMatchObject({ action: "https://openapi.alipay.com/gateway.do" });
  for (const action of ["javascript:alert(1)", "https://openapi.alipay.com.evil.example/gateway.do", "https://user@openapi.alipay.com/gateway.do"]) {
    authenticatedFetch.mockResolvedValueOnce(reply({ orderNo: "O-7", action, fields: [{ name: "a", value: "b" }] }));
    await expect(createAlipayPayment("O-7")).rejects.toThrow();
  }
});

it("retains invoice company tax numbers and sends no user-calculated invoice amount", async () => {
  authenticatedFetch.mockResolvedValueOnce(reply({ data: [{ companyName: "A company", creditNo: "TAX-1" }] }));
  await expect(fetchInvoiceCompanies(" A ")).resolves.toEqual([{ name: "A company", taxNumber: "TAX-1" }]);
  authenticatedFetch.mockResolvedValueOnce(reply({ accepted: true }));
  await submitMembershipInvoice({ ids: ["5"], invoiceHeader: "A company", invoiceHeaderType: "企业抬头", taxpayerIdentificationNumber: "TAX-1", mailAddress: "a@example.test" });
  const body = JSON.parse(authenticatedFetch.mock.calls[1][1].body);
  expect(body).not.toHaveProperty("amountOfMoney");
  expect(body.ids).toEqual(["5"]);
});

it("normalizes legacy profile aliases without rendering arbitrary remote avatar URLs", () => {
  const profile = normalizeMembershipProfile({ nickName: "A researcher", phone: "123", email: "a@example.test", organization: "Hospital", deptName: "Cardiology", professionalTitle: "高级职称", avatar: "https://untrusted.example/avatar.jpg", avatarRef: "trusted_session-ref", birthday: 1_577_836_800_000 });
  expect(profile).toMatchObject({ userName: "A researcher", phone: "123", hospital: { name: "Hospital" }, office: "Cardiology", title: "高级职称", birthday: "2020-01-01", avatar: "/api/evimed-membership/avatar/trusted_session-ref" });
  for (const invalid of ["../avatar", "https://example.test/avatar", "data:image/png;base64,AA==", "a".repeat(20_001)]) expect(membershipAvatarUrl(invalid)).toBe("");
  expect(normalizeMembershipProfile({ avatar: "https://untrusted.example/a.png", userName: "User" }).avatar).toBe("");
});

it("retains catalogue institution ids and requires location when manually entering an institution", () => {
  expect(normalizeMembershipInstitution({ hospitalId: 12, hospitalName: "Hospital", province: "Province", city: "City" })).toEqual({ id: "12", name: "Hospital", province: "Province", city: "City", type: 1 });
  expect(validMembershipInstitution(normalizeMembershipInstitution({ id: 12, name: "Hospital" }))).toBe(true);
  expect(validMembershipInstitution(normalizeMembershipInstitution({ name: "Hospital", province: "Province" }))).toBe(false);
  expect(validMembershipInstitution(normalizeMembershipInstitution({ name: "Hospital", province: "Province", city: "City" }))).toBe(true);
  expect(validMembershipInstitution(normalizeMembershipInstitution({ name: "University", province: "Province" }, 2))).toBe(true);
});

it("sends only editable profile fields, never account binding or client-selected identity", async () => {
  const profile = normalizeMembershipProfile({ userId: "victim", userName: " Name ", accountName: "Person", phonenumber: "123", email: "a@example.test", avatarRef: "some-image", hospital: { id: 1, name: "Hospital", type: 1 }, office: "Office", title: "初级职称" });
  authenticatedFetch.mockResolvedValue(reply({ saved: true, refreshRequired: false }));
  await updateMembershipProfile(profile);
  const body = JSON.parse(authenticatedFetch.mock.calls[0][1].body);
  expect(Object.keys(body).sort()).toEqual(["accountName", "birthday", "career", "hospital", "office", "title", "userName", "weichatId"]);
  expect(body).toMatchObject({ userName: "Name", hospital: { id: "1", name: "Hospital", type: 1 } });
});

it("uses fixed institution search and location operations with original type names", async () => {
  authenticatedFetch.mockResolvedValueOnce(reply({ list: [{ schoolId: 2, schoolName: "University" }], total: 21 }));
  await expect(searchMembershipInstitutions({ type: 2, keyword: " University ", pageNum: 1 })).resolves.toMatchObject({ hasMore: true, total: 21, items: [{ id: "2", type: 2, name: "University" }] });
  expect(JSON.parse(authenticatedFetch.mock.calls[0][1].body)).toEqual({ type: "school", keyword: "University", pageNum: 1, pageSize: 20 });
  authenticatedFetch.mockResolvedValueOnce(reply(["Province"])).mockResolvedValueOnce(reply(["City"]));
  await expect(fetchMembershipProvinces(1)).resolves.toEqual(["Province"]);
  await expect(fetchMembershipCities("Province")).resolves.toEqual(["City"]);
  expect(JSON.parse(authenticatedFetch.mock.calls[1][1].body)).toEqual({ type: "hospital" });
  expect(JSON.parse(authenticatedFetch.mock.calls[2][1].body)).toEqual({ province: "Province" });
});

it("sends cropped raster bytes to the authenticated avatar operation, without provider URLs", async () => {
  authenticatedFetch.mockResolvedValue(reply({ saved: true, avatarRef: "session-avatar" }));
  await expect(uploadMembershipAvatar({ type: "image/png", base64: "aGVsbG8=" })).resolves.toMatchObject({ saved: true, avatarRef: "session-avatar" });
  expect(authenticatedFetch).toHaveBeenCalledWith("/api/evimed-membership/profile-avatar", expect.objectContaining({ body: JSON.stringify({ image: { type: "image/png", base64: "aGVsbG8=" } }) }));
});
