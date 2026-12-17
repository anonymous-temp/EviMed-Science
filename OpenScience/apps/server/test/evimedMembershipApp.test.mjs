import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createWebApiApp } from "../src/server.mjs";

/** Full HTTP integration uses synthetic account providers only; no real order or invoice is submitted. */
async function fixture() {
  const dataDir = await mkdtemp(path.join(tmpdir(), "evimed-membership-app-"));
  const token = "synthetic-membership-app-private-credential";
  const json = (data, code = 200) => new Response(JSON.stringify({ code, data }));
  const calls = [];
  let paid = false, expired = false;
  let profileData = { userId: "membership-reader", nickName: "Member" };
  const order = () => ({ id: 71, orderNo: "membership-order-1", status: paid ? 1 : 0, amount: "50.25", userId: "membership-reader" });
  const app = createWebApiApp({
    dataDir, port: 0, localAutoConfig: false, runtimeMode: "mock", authMode: "local", evimedCreditsEnabled: false,
    evimedAuthEnabled: true, evimedAccountApiBaseUrl: "https://accounts.example.test/api-evimed",
    evimedUserIntrospectUrl: "https://accounts.example.test/api-evimed/system/v2/profile/info",
    evimedApiKey: "", evimedApiKeyFile: "",
    modelGatewaySigningSecret: "synthetic-session-encryption-secret-for-membership-app",
    evimedAccountFetch: async () => json({ token }),
    evimedIntrospectFetch: async () => json({ userId: "membership-reader", nickName: "Member" }),
    evimedSearchFetch: async (url, init) => {
      const target = new URL(url), body = typeof init.body === "string" ? JSON.parse(init.body) : init.body ?? null;
      calls.push({ target, init, body });
      assert.equal(new Headers(init.headers).get("token"), token);
      assert.equal(new Headers(init.headers).get("cookie"), null);
      assert.equal(target.origin, "https://accounts.example.test");
      if (expired) return json(null, 401);
      if (target.pathname.endsWith("membership/info")) return json({ version: "pro", balance: 123, endTime: "2027-12-31", token });
      if (target.pathname.endsWith("user/myself")) return json({ vip: 101, functionInfo: [{ vipName: "Legacy medicine tools" }] });
      if (target.pathname.endsWith("profile/info")) return json(profileData);
      if (target.pathname.endsWith("sensitive/text")) return json({ outcome: true });
      if (target.pathname.endsWith("sensitive/img")) return json({ msg: "合规" });
      if (target.pathname.endsWith("profile/update")) { profileData = { ...profileData, ...body }; return json(null); }
      if (target.pathname.endsWith("profile/avatar")) return json("https://image.evimed.com/user/avatar/member.png");
      if (target.pathname.endsWith("institution-catalog/search")) return json({ list: [{ hospitalId: "hospital-1", hospitalName: "Hospital", province: "Province", city: "City" }], total: 1 });
      if (target.pathname.endsWith("agent/free-count")) { assert.equal(target.searchParams.get("userId"), "membership-reader"); return json({ common: 2 }); }
      if (target.pathname.endsWith("download/remaining")) return json({ unlimited: false, daily: 10, permanent: 3 });
      if (target.pathname.endsWith("balance/lingdou/get")) return json([{ id: 10, num: 1, presentPrice: "50.25", legumes: 50 }]);
      if (target.pathname.endsWith("order/generate")) return json({ orderNo: "membership-order-1", amount: "50.25" });
      if (target.pathname.endsWith("order/list")) return json({ records: [order()], total: 1 });
      if (target.pathname.endsWith("order/get")) return json({ order: order() });
      if (target.pathname.endsWith("fillOut/invoice")) return json({ accepted: true });
      throw new Error("Unexpected provider request in membership integration test.");
    },
  });
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  const login = async () => {
    const response = await fetch(`${base}/api/auth/evimed/password-login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "member", password: "SyntheticPassword123" }) });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(JSON.stringify(data).includes(token), false);
    return { cookie: response.headers.getSetCookie().find(value => value.startsWith("os_session="))?.split(";")[0],
      "content-type": "application/json", "X-Open-Science-CSRF": data.data.csrfToken };
  };
  const post = (operation, body, headers) => fetch(`${base}/api/evimed-membership/${operation}`, { method: "POST", headers, body: JSON.stringify(body) });
  return { base, token, calls, login, post, markPaid: () => { paid = true; }, expire: () => { expired = true; },
    close: async () => { await app.close(); await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } };
}

test("membership HTTP routes use the authenticated EviMed credential, CSRF and no-store while DSH billing stays independent", async () => {
  const f = await fixture();
  try {
    assert.equal((await f.post("overview", {}, { "content-type": "application/json" })).status, 401);
    const headers = await f.login();
    assert.equal((await f.post("overview", {}, { cookie: headers.cookie, "content-type": "application/json" })).status, 403);
    assert.equal(f.calls.length, 0);
    const response = await f.post("overview", {}, headers);
    assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.data.membership.version, "pro");
    assert.equal(body.data.membership.balance, 123);
    assert.deepEqual(body.data.quota, { unlimited: false, daily: 10, permanent: 3 });
    assert.equal(body.data.availability.membership, "available");
    assert.equal(JSON.stringify(body).includes(f.token), false);
    assert.equal(f.calls.length, 5);
    const allowance = await fetch(`${f.base}/api/account/allowance`, { headers });
    assert.equal(allowance.status, 200);
    const allowanceBody = await allowance.json();
    assert.equal(allowanceBody.data.enabled, false);
    assert.equal(allowanceBody.data.membership, null);
    assert.equal(f.calls.length, 5);
    const before = f.calls.length;
    assert.equal((await f.post("overview?userId=foreign", {}, headers)).status, 404);
    assert.equal((await f.post("profile", { userId: "foreign" }, headers)).status, 400);
    assert.equal((await fetch(`${f.base}/api/evimed-membership/profile`, { headers })).status, 405);
    assert.equal(f.calls.length, before);
  } finally { await f.close(); }
});

test("custom purchase and invoice HTTP adapters bind catalogue, intent, owned order and exact amount to the current session", async () => {
  const f = await fixture();
  try {
    const headers = await f.login();
    const products = await f.post("bean-products", {}, headers);
    const listed = (await products.json()).data;
    assert.equal(listed.length, 2);
    assert.equal(listed[1].id, 9999); assert.equal(listed[1].legumes, null); assert.equal(listed[1].presentPrice, null);
    const input = { kind: "lingdou", goodsId: "9999", customize: 50.25, requestId: "synthetic_intent_member_001" };
    assert.equal((await f.post("create-order", input, { cookie: headers.cookie, "content-type": "application/json" })).status, 403);
    assert.equal((await f.post("create-order", { ...input, price: 0.01 }, headers)).status, 400);
    assert.equal(f.calls.filter(call => call.target.pathname.endsWith("order/generate")).length, 0);
    const responses = await Promise.all([f.post("create-order", input, headers), f.post("create-order", input, headers)]);
    for (const response of responses) {
      assert.equal(response.status, 200);
      assert.equal((await response.json()).data.amount, "50.25");
    }
    const generates = f.calls.filter(call => call.target.pathname.endsWith("order/generate"));
    assert.equal(generates.length, 1);
    assert.deepEqual(generates[0].body, { goodsId: 9999, num: 1, customize: "50.25" });
    const invoice = { ids: ["71"], invoiceHeader: "Member", invoiceHeaderType: "个人/非企业", taxpayerIdentificationNumber: "", mailAddress: "member@example.test" };
    f.markPaid();
    const orders = await f.post("orders", { pageNum: 1, pageSize: 10, status: 1 }, headers);
    assert.equal(orders.status, 200);
    const otherSession = await f.login();
    const foreignReceipt = await f.post("invoice", invoice, otherSession);
    assert.equal(foreignReceipt.status, 409);
    assert.equal((await foreignReceipt.json()).code, "evimed_membership_order_changed");
    assert.equal(f.calls.filter(call => call.target.pathname.endsWith("fillOut/invoice")).length, 0);
    const accepted = await f.post("invoice", invoice, headers);
    assert.equal(accepted.status, 200);
    assert.equal((await accepted.json()).data.amount, "50.25");
    const invoiceCalls = f.calls.filter(call => call.target.pathname.endsWith("fillOut/invoice"));
    assert.equal(invoiceCalls.length, 1);
    assert.equal(invoiceCalls[0].body.amountOfMoney, "50.25");
    assert.deepEqual(invoiceCalls[0].body.ids, [71]);
    assert.equal(invoiceCalls[0].body.userId, undefined);
  } finally { await f.close(); }
});

test("upstream membership expiry invalidates the encrypted credential for subsequent authenticated requests", async () => {
  const f = await fixture();
  try {
    const headers = await f.login(); f.expire();
    const expired = await f.post("profile", {}, headers);
    assert.equal(expired.status, 403);
    assert.equal((await expired.json()).code, "evimed_membership_login_required");
    const before = f.calls.length;
    const again = await f.post("profile", {}, headers);
    assert.equal(again.status, 403);
    assert.equal((await again.json()).code, "evimed_membership_login_required");
    assert.equal(f.calls.length, before);
  } finally { await f.close(); }
});

test("profile editing and moderated avatar upload work through the full authenticated HTTP application", async () => {
  const f = await fixture();
  try {
    const headers = await f.login();
    const input = { accountName: "王猛", title: "中级职称", hospital: { id: "hospital-1", name: "Hospital", province: "Province", city: "City", type: 1 },
      office: "Cardiology", career: "Researcher", birthday: "1990-01-02", userName: "Member", weichatId: "member" };
    const noCsrf = { cookie: headers.cookie, "content-type": "application/json" };
    assert.equal((await f.post("profile-update", input, noCsrf)).status, 403);
    assert.equal((await f.post("profile-update", { ...input, phonenumber: "13800000000" }, headers)).status, 400);
    assert.equal(f.calls.length, 0);
    const search = await f.post("institution-search", { type: "hospital", keyword: "Hospital", pageNum: 1, pageSize: 20 }, headers);
    assert.equal(search.status, 200); assert.equal((await search.json()).data.list[0].hospitalId, "hospital-1");
    const saved = await f.post("profile-update", input, headers);
    assert.equal(saved.status, 200);
    const data = (await saved.json()).data;
    assert.equal(data.saved, true); assert.equal(data.refreshRequired, false); assert.equal(data.profile.accountName, "王猛");
    assert.equal(f.calls.filter(call => call.target.pathname.endsWith("sensitive/text")).length, 6);
    const writes = f.calls.filter(call => call.target.pathname.endsWith("profile/update"));
    assert.equal(writes.length, 1); assert.equal(writes[0].init.method, "PUT"); assert.deepEqual(writes[0].body, input);
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aYxkAAAAASUVORK5CYII=";
    const avatar = await f.post("profile-avatar", { image: { type: "image/png", base64: png } }, headers);
    assert.equal(avatar.status, 200);
    const uploaded = (await avatar.json()).data;
    assert.equal(uploaded.saved, true); assert.match(uploaded.avatarRef, /^[A-Za-z0-9_-]+$/);
    assert.equal(JSON.stringify(uploaded).includes("https://"), false);
    const upload = f.calls.find(call => call.target.pathname.endsWith("profile/avatar"));
    assert.deepEqual([...upload.body.keys()], ["file"]);
    assert.equal(upload.body.get("file").name, "avatar.png");
    assert.equal(upload.init.method, "POST");
  } finally { await f.close(); }
});
