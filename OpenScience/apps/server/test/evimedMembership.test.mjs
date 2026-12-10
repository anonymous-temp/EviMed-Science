import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { EvimedSearchService } from "../src/evimedSearchService.mjs";
import { EvimedMembershipService, membershipInput } from "../src/evimedMembershipService.mjs";
import { membershipAlipayForm, membershipMoney, membershipReturnUrl, membershipWechatImage } from "../src/evimedMembershipPayment.mjs";
import { createEvimedMembershipRoutes } from "../src/evimedMembershipRoutes.mjs";
import { HttpError, sendJson } from "../src/security.mjs";

const credential = "synthetic-membership-private-credential";
const config = {
  evimedAuthEnabled: true, production: false, publicUrl: "http://localhost:5173", corsOrigins: ["http://192.168.20.193:5173"],
  evimedAccountApiBaseUrl: "https://accounts.example.test/api-evimed",
  evimedUserIntrospectUrl: "https://accounts.example.test/api-evimed/system/profile",
  evimedIntrospectTimeoutMs: 1000, evimedIntrospectCacheTtlMs: 0,
  modelGatewaySigningSecret: "synthetic-membership-encryption-secret-for-tests",
};
const json = (data, code = 200, extra = {}, status = 200) => new Response(JSON.stringify({ code, data, ...extra }), { status });
const order = { id: "order-id", orderNo: "order-1", userId: "upstream-reader", status: 0, amount: "19.90", remark: "Monthly membership" };
const png = `data:image/png;base64,${Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]).toString("base64")}`;
const requestId = "request_membership_0001";
const creation = { kind: "membership", goodsId: "member-month", quantity: 1, requestId };
const invoice = { ids: ["order-id"], invoiceHeader: "Example Institute", invoiceHeaderType: "企业抬头", taxpayerIdentificationNumber: "91310000TEST123456", mailAddress: "billing@example.test" };
const req = () => ({ headers: { origin: "http://localhost:5173", host: "localhost:5173" }, socket: {} });

function fixture() {
  let session = { userId: "reader", binding: "session-1", expiresAt: Date.now() + 60_000, credential, available: true };
  let answer = async ({ url }) => {
    if (url.pathname.endsWith("goods/vip/list")) return json([{ goodsId: "member-month", num: 1, presentPrice: "19.90" }]);
    if (url.pathname.endsWith("order/list")) return json({ records: [order], total: 1 });
    if (url.pathname.endsWith("order/get")) return json({ order });
    if (url.pathname.endsWith("order/generate")) return json({ orderNo: "order-1", amount: "19.90" });
    return json({});
  };
  const calls = [];
  const store = {
    evimedSearchSession: async () => ({ ...session }),
    clearEvimedSearchCredential: async () => { session = { ...session, credential: null }; },
    evimedUserIdOf: async () => "upstream-reader",
    ensureSessionUser: async request => { if (request.headers.cookie !== "session=reader") throw new HttpError(401, "unauthorized", "Sign in."); return { user: { id: "reader" } }; },
    assertCsrf: async request => { if (request.headers["x-open-science-csrf"] !== "csrf") throw new HttpError(403, "csrf_invalid", "Invalid CSRF."); },
  };
  const account = new EvimedSearchService(config, store, { fetchImpl: async (url, init) => {
    const request = { url: new URL(url), init, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body };
    calls.push(request);
    assert.equal(new Headers(init.headers).get("token"), credential);
    assert.equal(new Headers(init.headers).get("client"), "pc");
    assert.equal(new Headers(init.headers).get("cookie"), null);
    assert.equal(init.redirect, "error");
    return answer(request);
  } });
  const service = new EvimedMembershipService(account);
  return { service, store, account, calls, session: () => session, revoke: () => { session = { ...session, credential: null }; },
    switchUser: () => { session = { ...session, userId: "other", binding: "session-2" }; }, reply: fn => { answer = fn; } };
}

test("membership reads only owned fixed endpoints and keeps DSH balances separate", async () => {
  const f = fixture();
  f.reply(async ({ url }) => json({ observed: url.pathname, token: "must not leak", nested: { content: credential } }));
  const result = await f.service.execute(req(), {}, "profile", {});
  assert.equal(f.calls[0].url.pathname, "/api-evimed/system/v2/profile/info");
  assert.equal(result.observed, "/api-evimed/system/v2/profile/info");
  assert.equal(result.token, undefined);
  assert.equal(JSON.stringify(result).includes(credential), false);
  assert.equal(f.calls[0].init.method, "GET");
  assert.equal(f.calls[0].init.body, undefined);
});

test("overview derives free counts from current identity and preserves unavailable versus free", async () => {
  const f = fixture();
  f.reply(async ({ url }) => {
    if (url.pathname.endsWith("membership/info")) return json(null, 503);
    if (url.pathname.endsWith("free-count")) { assert.equal(url.searchParams.get("userId"), "upstream-reader"); return json({ agent: 2 }); }
    return json({ vip: "101" });
  });
  const result = await f.service.execute(req(), {}, "overview", {});
  assert.equal(result.membership, null);
  assert.equal(result.availability.membership, "unavailable");
  assert.deepEqual(result.freeCount, { agent: 2 });
  assert.equal(result.availability.freeCount, "available");
  assert.equal(result.user.vip, "101");
});

test("foreign parameters, credentials, money, unknown routes and invalid pagination never reach upstream", async () => {
  const f = fixture();
  const cases = [
    ["overview", { userId: "other" }], ["profile", { url: "https://evil.example" }], ["../order", {}],
    ["orders", { pageSize: 10000 }], ["orders", { orderNo: "other" }], ["orders", { status: -1 }],
    ["alipay", { orderNo: "order-1", returnUrl: "https://evil.example" }],
    ["create-order", { ...creation, amount: 0.01 }], ["create-order", { ...creation, token: "client-token" }],
    ["create-order", { ...creation, requestId: "short" }], ["create-order", { ...creation, quantity: 0 }],
    ["invoice", { ...invoice, amountOfMoney: "0.01" }], ["invoice", { ...invoice, ids: ["order-id", "order-id"] }],
  ];
  for (const [operation, body] of cases) await assert.rejects(f.service.execute(req(), {}, operation, body), error => [400, 404].includes(error.status));
  assert.equal(f.calls.length, 0);
  assert.equal(membershipInput("orders", { status: 3 }).status, 3);
});

test("credential expiry at either wire layer revokes authorization without leaking provider errors", async () => {
  for (const response of [() => json(null, 401), () => json(null, 200, {}, 401)]) {
    const f = fixture(); f.reply(response);
    await assert.rejects(f.service.execute(req(), {}, "profile", {}), { code: "evimed_membership_login_required" });
    assert.equal(f.session().credential, null);
  }
  const f = fixture(); f.reply(async () => { f.revoke(); return json({ email: "private@example.test" }); });
  await assert.rejects(f.service.execute(req(), {}, "profile", {}), { code: "evimed_membership_login_required" });
});

test("order creation confirms catalogue identity/price and ignores browser pricing", async () => {
  const f = fixture();
  const result = await f.service.execute(req(), {}, "create-order", creation);
  assert.deepEqual(result, { orderNo: "order-1", kind: "membership", amount: "19.90", membershipPreview: null });
  assert.deepEqual(f.calls[1].body, { goodsId: "member-month", num: 1 });
  for (const product of [{ goodsId: "other", presentPrice: "19.90" }, { goodsId: "member-month", num: 1 }]) {
    const rejected = fixture(); rejected.reply(async () => json([product]));
    await assert.rejects(rejected.service.execute(req(), {}, "create-order", creation), { code: "evimed_membership_product_changed" });
    assert.equal(rejected.calls.length, 1);
  }
  const changed = fixture(); changed.reply(async () => json([{ goodsId: "member-month", presentPrice: "19.90", num: 12 }]));
  await assert.rejects(changed.service.execute(req(), {}, "create-order", creation), { code: "evimed_membership_invalid_input" });
});

test("a real zero-priced catalogue item can create an order but never produces a positive-payment instruction", async () => {
  const f = fixture();
  f.reply(async ({ url }) => {
    if (url.pathname.endsWith("vip/list")) return json([{ goodsId: "member-month", num: 1, presentPrice: "0.00" }]);
    if (url.pathname.endsWith("order/generate")) return json({ orderNo: "order-1", amount: "0.00" });
    if (url.pathname.endsWith("order/list")) return json({ records: [{ ...order, amount: "0.00" }] });
    return json({ order: { ...order, amount: "0.00" } });
  });
  assert.equal((await f.service.execute(req(), {}, "create-order", creation)).amount, "0.00");
  for (const method of ["wechat", "alipay"]) await assert.rejects(f.service.execute(req(), {}, method, { orderNo: "order-1" }), { code: "evimed_membership_order_changed" });
  assert.equal(f.calls.filter(call => call.url.pathname.includes("wechat") || call.url.pathname.includes("alipay")).length, 0);
});

test("concurrent and repeated order submissions reuse one result; changed payload cannot reuse an intent", async () => {
  const f = fixture();
  const results = await Promise.all(Array.from({ length: 8 }, () => f.service.execute(req(), {}, "create-order", creation)));
  assert.equal(new Set(results.map(result => result.orderNo)).size, 1);
  assert.equal(f.calls.filter(call => call.url.pathname.endsWith("order/generate")).length, 1);
  await assert.rejects(f.service.execute(req(), {}, "create-order", { ...creation, goodsId: "other" }), { code: "evimed_membership_order_changed" });
});

test("an unconfirmed mutation is not retried, and no catalogue price is invented as the payable amount", async () => {
  const f = fixture(); f.reply(async ({ url }) => {
    if (url.pathname.endsWith("vip/list")) return json([{ goodsId: "member-month", num: 1, presentPrice: "19.90" }]);
    throw new TypeError("network disappeared");
  });
  for (let i = 0; i < 2; i++) await assert.rejects(f.service.execute(req(), {}, "create-order", creation), { code: "evimed_membership_mutation_unknown" });
  assert.equal(f.calls.filter(call => call.url.pathname.endsWith("order/generate")).length, 1);
  const unknownAmount = fixture(); unknownAmount.reply(async ({ url }) => url.pathname.endsWith("vip/list")
    ? json({ pro: { tiers: [{ goodsId: "member-month", price: "19.90", num: 1 }] } }) : json({ orderNo: "order-1" }));
  assert.equal((await unknownAmount.service.execute(req(), {}, "create-order", creation)).amount, null);
});

test("legacy custom Lingdou purchase works without a catalogue row and never invents an exchange rate", async () => {
  const f = fixture(); f.reply(async ({ url }) => url.pathname.endsWith("lingdou/get") ? json([{ id: 10, num: 1, presentPrice: "100.00", legumes: 90 }]) : json({ orderNo: "bean-1", amount: "50.01" }));
  const products = await f.service.execute(req(), {}, "bean-products", {});
  assert.equal(products.length, 2);
  assert.equal(products[0].legumes, 90);
  assert.deepEqual(products[1], { id: 9999, num: 1, customize: "", customAmount: true, legumes: null, legumesDeliver: null, originalPrice: null, presentPrice: null });
  const result = await f.service.execute(req(), {}, "create-order", { kind: "lingdou", goodsId: "9999", customize: "50.01", requestId });
  assert.equal(result.amount, "50.01");
  assert.deepEqual(f.calls.at(-1).body, { goodsId: 9999, num: 1, customize: "50.01" });
  for (const customize of ["49.99", "100000", "99999.91", "50.001", "1e3", -50]) assert.throws(() => membershipInput("create-order", { kind: "lingdou", goodsId: "9999", customize, requestId }));
  assert.doesNotThrow(() => membershipInput("create-order", { kind: "lingdou", goodsId: "9999", customize: "99999.90", requestId }));
  assert.equal(membershipMoney("0.29"), 29);
  const unavailable = fixture(); unavailable.reply(async () => json(null, 503));
  await assert.rejects(unavailable.service.execute(req(), {}, "create-order", { kind: "lingdou", goodsId: "9999", customize: "50.01", requestId }));
  assert.equal(unavailable.calls.length, 1);
});

test("order details and payment require account-scoped list ownership before querying an order number", async () => {
  for (const rows of [[], [{ ...order, userId: "other" }], [{ ...order, orderNo: "different" }]]) {
    const f = fixture(); f.reply(async () => json({ records: rows, total: rows.length }));
    for (const operation of ["order", "wechat", "alipay"]) await assert.rejects(f.service.execute(req(), {}, operation, { orderNo: "order-1" }), { code: "evimed_membership_order_not_found" });
    assert.ok(f.calls.every(call => call.url.pathname.endsWith("order/list")));
  }
  const f = fixture();
  const result = await f.service.execute(req(), {}, "order", { orderNo: "order-1" });
  assert.equal(result.order.orderNo, "order-1");
  assert.equal(result.order.status, 0);
});

test("WeChat accepts a provider QR raster from msg and refuses paid or mismatched orders", async () => {
  const f = fixture(); f.reply(async ({ url }) => url.pathname.endsWith("order/list") ? json({ records: [order] })
    : url.pathname.endsWith("order/get") ? json({ order }) : json(null, 200, { msg: png }));
  assert.equal((await f.service.execute(req(), {}, "wechat", { orderNo: "order-1" })).qrCode, png);
  for (const value of ["https://evil.example/track", "data:image/svg+xml;base64,PHN2Zz4=", "javascript:alert(1)", "data:image/png;base64,PHN2Zz48L3N2Zz4="]) assert.throws(() => membershipWechatImage(value), { code: "evimed_membership_payment_invalid" });
  const paid = fixture(); paid.reply(async ({ url }) => url.pathname.endsWith("order/list") ? json({ records: [{ ...order, status: 1 }] }) : json({ order: { ...order, status: 1 } }));
  await assert.rejects(paid.service.execute(req(), {}, "wechat", { orderNo: "order-1" }), { code: "evimed_membership_order_changed" });
  assert.equal(paid.calls.length, 2);
});

function alipayHtml({ action = "https://openapi.alipay.com/gateway.do?charset=utf-8", orderNo = "order-1", amount = "19.90", returnUrl = "http://localhost:5173/app/membership?payType=alipay&orderNo=order-1" } = {}) {
  const values = { app_id: "2026000000000001", method: "alipay.trade.page.pay", sign_type: "RSA2", sign: "synthetic-signature", return_url: returnUrl, biz_content: JSON.stringify({ out_trade_no: orderNo, total_amount: amount }) };
  const escaped = value => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return `<form action="${action}" method="post">${Object.entries(values).map(([name, value]) => `<input type="hidden" name="${name}" value="${escaped(value)}">`).join("")}<input type="submit" value="Pay" style="display:none"></form><script>document.forms[0].submit()</script>`;
}

test("Alipay becomes inert allowlisted form fields, binding order, amount and return destination", async () => {
  const expected = { orderNo: "order-1", amount: 1990, returnUrl: "http://localhost:5173/app/membership?payType=alipay&orderNo=order-1" };
  const result = membershipAlipayForm(alipayHtml(), expected);
  assert.equal(result.action, "https://openapi.alipay.com/gateway.do?charset=utf-8");
  assert.equal(JSON.stringify(result).includes("<script"), false);
  assert.equal(result.fields.length, 6);
  for (const options of [{ action: "https://evil.example/gateway.do" }, { action: "https://openapi.alipay.com.evil.example/gateway.do" }, { action: "https://openapi.alipay.com/gateway.do?target=evil" }, { amount: "0.01" }, { orderNo: "other" }, { returnUrl: "https://evil.example" }]) assert.throws(() => membershipAlipayForm(alipayHtml(options), expected), { code: "evimed_membership_payment_invalid" });
  assert.throws(() => membershipAlipayForm(alipayHtml().replace("</form>", '<input type="hidden" name="app_id" value="duplicate"></form>'), expected));
  const f = fixture(); f.reply(async ({ url }) => url.pathname.endsWith("order/list") ? json({ records: [order] }) : url.pathname.endsWith("order/get") ? json({ order }) : json(alipayHtml()));
  const payment = await f.service.execute(req(), {}, "alipay", { orderNo: "order-1" });
  assert.equal(payment.amount, "19.90");
  assert.equal(f.calls.at(-1).body.returnUrl, expected.returnUrl);
});

test("return URLs preserve the trusted LAN frontend and reject a foreign browser origin", () => {
  const request = { headers: { origin: "http://192.168.20.193:5173", host: "127.0.0.1:8798" }, socket: {} };
  assert.equal(new URL(membershipReturnUrl(request, config, "order-1")).origin, request.headers.origin);
  assert.throws(() => membershipReturnUrl({ ...request, headers: { ...request.headers, origin: "https://evil.example" } }, config, "order-1"), { code: "csrf_required" });
});

test("invoices recheck owned paid orders, sum exact cents and never accept a foreign list receipt", async () => {
  const f = fixture();
  const paid = [{ ...order, status: 1, amount: "0.10" }, { ...order, id: "second-id", orderNo: "order-2", status: 1, amount: "0.20" }];
  f.reply(async ({ url }) => {
    if (url.pathname.endsWith("order/list")) return json({ records: paid.filter(row => !url.searchParams.get("orderNo") || row.orderNo === url.searchParams.get("orderNo")), total: 2 });
    return json(null);
  });
  await f.service.execute(req(), {}, "orders", {});
  const result = await f.service.execute(req(), {}, "invoice", { ...invoice, ids: ["order-id", "second-id"] });
  assert.equal(result.amount, "0.30");
  assert.equal(f.calls.at(-1).body.amountOfMoney, "0.30");
  assert.equal(f.calls.at(-1).body.userId, undefined);
  const first = f.calls.length;
  await f.service.execute(req(), {}, "invoice", { ...invoice, ids: ["order-id", "second-id"] });
  assert.equal(f.calls.length, first);
  f.switchUser();
  await assert.rejects(f.service.execute(req(), {}, "invoice", invoice), { code: "evimed_membership_order_changed" });
});

test("an invoice cannot reuse an unpaid/invoiced/changed order or an arbitrary id", async () => {
  for (const status of [0, 2, 3]) {
    const f = fixture(); f.reply(async () => json({ records: [{ ...order, status }], total: 1 }));
    await f.service.execute(req(), {}, "orders", {});
    await assert.rejects(f.service.execute(req(), {}, "invoice", invoice), { code: "evimed_membership_order_changed" });
    assert.ok(f.calls.every(call => call.init.method === "GET"));
  }
  const f = fixture();
  await assert.rejects(f.service.execute(req(), {}, "invoice", invoice), { code: "evimed_membership_order_changed" });
  assert.equal(f.calls.length, 0);
  assert.doesNotThrow(() => membershipInput("invoice", { ...invoice, invoiceHeaderType: "个人/非企业", taxpayerIdentificationNumber: "" }));
  assert.throws(() => membershipInput("invoice", { ...invoice, taxpayerIdentificationNumber: "" }));
});

test("membership routes enforce session, CSRF, JSON, POST, no query and no-store", async t => {
  const f = fixture();
  const audit = [];
  const routes = createEvimedMembershipRoutes({ store: f.store, service: f.service, maxJsonBytes: 100_000, audit: async (...entry) => audit.push(entry) });
  const server = createServer(async (request, response) => {
    try { if (!await routes(request, response)) sendJson(response, 404, { code: "not_found" }); }
    catch (error) { sendJson(response, error.status ?? 500, { code: error.code }); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" ? address.port : 0}/api/evimed-membership/profile`;
  const headers = { cookie: "session=reader", "content-type": "application/json", "x-open-science-csrf": "csrf" };
  for (const [url, method, requestHeaders, status] of [[base, "GET", headers, 405], [base, "POST", { "content-type": "application/json" }, 401], [base, "POST", { cookie: headers.cookie, "content-type": headers["content-type"] }, 403], [base, "POST", { ...headers, "content-type": "text/plain" }, 400], [`${base}?userId=other`, "POST", headers, 404]]) {
    const result = await fetch(url, { method, headers: requestHeaders, ...(method === "POST" ? { body: "{}" } : {}) });
    assert.equal(result.status, status);
  }
  const result = await fetch(base, { method: "POST", headers, body: "{}" });
  assert.equal(result.status, 200); assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal((await result.json()).data !== undefined, true);
  assert.equal(f.calls.length, 1);
});
