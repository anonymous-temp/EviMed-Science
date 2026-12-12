import { createHash } from "node:crypto";
import { HttpError } from "./security.mjs";
import { validateEvimedAccountSettings } from "./evimedAccountService.mjs";
import { membershipAlipayForm, membershipMoney, membershipMoneyText, membershipOrderAmount, membershipReturnUrl, membershipWechatImage } from "./evimedMembershipPayment.mjs";
import { MEMBERSHIP_PROFILE_ENDPOINTS, MEMBERSHIP_PROFILE_OPERATIONS, executeMembershipProfile, membershipProfileInput, membershipProfileResponse, readMembershipAvatar } from "./evimedMembershipProfile.mjs";

/** This adapter reads the original EviMed membership and Lingdou ledgers. It never changes DSH billing. */
export const EVIMED_MEMBERSHIP_OPERATIONS = Object.freeze([
  "overview", "vip-products", "bean-products", "bean-balance", "bean-records", "profile", "quota",
  "orders", "order", "create-order", "wechat", "alipay", "invoice", "invoice-companies",
  ...MEMBERSHIP_PROFILE_OPERATIONS,
]);
const PATHS = Object.freeze({
  membership: "system/v2/membership/info", myself: "system/user/myself", profile: "system/v2/profile/info",
  freeCount: "system/v2/pay/agent/free-count", quota: "system/v2/membership/download/remaining",
  "vip-products": "pay/goods/vip/list", "bean-products": "system/balance/lingdou/get",
  "bean-balance": "system/v2/membership/bean/balance", "bean-records": "system/balance/lingdou/detailed",
  orders: "pay/order/list", order: "pay/order/get", "create-order": "pay/order/generate",
  wechat: "pay/wechat/orcode/create", alipay: "pay/alipay/getAlipayHtml",
  invoice: "system/balance/fillOut/invoice", "invoice-companies": "system/business/background",
});
const MUTATIONS = new Set(["create-order", "wechat", "alipay", "invoice"]);
const MAX_RESPONSE = 2 * 1024 * 1024;
const RECEIPT_TTL = 30 * 60_000;
// Vue auth.js appends this documented legacy purchase operation after a successful catalogue read.
// It is not a priced catalogue product and makes no claim about the resulting Lingdou quantity.
const CUSTOM_BEAN_PRODUCT = Object.freeze({ id: 9999, num: 1, customize: "", customAmount: true,
  legumes: null, legumesDeliver: null, originalPrice: null, presentPrice: null });
const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const invalid = () => new HttpError(400, "evimed_membership_invalid_input", "Check the membership request.");
const malformed = () => new HttpError(502, "evimed_membership_response_invalid", "The membership response could not be read.");
const conflict = () => new HttpError(409, "evimed_membership_order_changed", "The order changed. Refresh the order list before continuing.");
const notOwned = () => new HttpError(404, "evimed_membership_order_not_found", "The order is not available to this account.");

/** @param {unknown} value @param {number} [max] @param {boolean} [optional] */
function text(value, max = 200, optional = false) {
  if (optional && (value === undefined || value === null || value === "")) return "";
  if (typeof value !== "string" || !value.trim() || value.length > max || [...value].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) throw invalid();
  return value.trim();
}
/** @param {unknown} value */
function id(value) { const result = text(typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value, 160); if (!/^[A-Za-z0-9_.:-]+$/.test(result)) throw invalid(); return result; }
/** @param {any} value @param {number} max @param {number} fallback */
function integer(value, max, fallback) { if (value === undefined) return fallback; if (!Number.isInteger(value) || value < 1 || value > max) throw invalid(); return value; }
/** @param {any} body @param {string[]} keys */
function fields(body, keys) { if (!object(body) || Object.keys(body).some(key => !keys.includes(key))) throw invalid(); }
/** @param {any} body */
const page = body => ({ pageNum: integer(body.pageNum, 1000, 1), pageSize: integer(body.pageSize, 50, 10) });

/** Browser parameters cannot choose an origin, path, token, account or a charge amount.
 * @param {string} operation @param {unknown} body @returns {Record<string,any>} */
export function membershipInput(operation, body) {
  if (!EVIMED_MEMBERSHIP_OPERATIONS.includes(operation)) throw new HttpError(404, "not_found", "The membership route was not found.");
  if (!object(body)) throw invalid();
  const value = /** @type {Record<string,any>} */ (body);
  if (MEMBERSHIP_PROFILE_OPERATIONS.includes(operation)) return membershipProfileInput(operation, value);
  if (["overview", "vip-products", "bean-products", "bean-balance", "profile", "quota"].includes(operation)) { fields(value, []); return {}; }
  if (["order", "wechat", "alipay"].includes(operation)) { fields(value, ["orderNo"]); return { orderNo: id(value.orderNo) }; }
  if (operation === "orders") {
    fields(value, ["pageNum", "pageSize", "status"]);
    if (value.status !== undefined && !["", 0, 1, 2, 3].includes(value.status)) throw invalid();
    return { orderNo: "", ...page(value), status: value.status ?? "" };
  }
  if (operation === "bean-records") { fields(value, ["pageNum", "pageSize"]); return page(value); }
  if (operation === "invoice-companies") { fields(value, ["keyword"]); return { keyword: text(value.keyword, 100), pageNum: 1, pageSize: 10 }; }
  if (operation === "create-order") {
    fields(value, ["kind", "goodsId", "quantity", "customize", "requestId"]);
    if (!["membership", "lingdou"].includes(value.kind)) throw invalid();
    const requestId = text(value.requestId, 80);
    if (!/^[A-Za-z0-9_-]{16,80}$/.test(requestId)) throw invalid();
    /** @type {Record<string,any>} */
    const result = { kind: value.kind, goodsId: id(value.goodsId), quantity: value.quantity === undefined ? undefined : integer(value.quantity, 10_000, 1), requestId, customize: undefined };
    if (value.customize !== undefined && value.customize !== "") {
      const cents = membershipMoney(value.customize);
      if (value.kind !== "lingdou" || cents === null || cents < 5000 || cents > 9_999_990) throw invalid();
      result.customize = membershipMoneyText(cents);
    }
    return result;
  }
  if (operation === "invoice") {
    fields(value, ["ids", "invoiceHeader", "invoiceHeaderType", "taxpayerIdentificationNumber", "mailAddress", "nameOfBank", "accountOpeningBankAccount", "companyAddress", "phoneNumber", "requestId"]);
    if (!Array.isArray(value.ids) || !value.ids.length || value.ids.length > 30) throw invalid();
    const ids = value.ids.map(id);
    if (new Set(ids).size !== ids.length || !["个人/非企业", "企业抬头"].includes(value.invoiceHeaderType)) throw invalid();
    const mailAddress = text(value.mailAddress, 254);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mailAddress)) throw invalid();
    const tax = text(value.taxpayerIdentificationNumber, 40, value.invoiceHeaderType === "个人/非企业");
    if (tax && !/^[A-Za-z0-9-]{6,40}$/.test(tax)) throw invalid();
    return { ids, invoiceHeader: text(value.invoiceHeader, 200), invoiceHeaderType: value.invoiceHeaderType, taxpayerIdentificationNumber: tax,
      mailAddress, nameOfBank: text(value.nameOfBank, 200, true), accountOpeningBankAccount: text(value.accountOpeningBankAccount, 100, true),
      companyAddress: text(value.companyAddress, 500, true), phoneNumber: text(value.phoneNumber, 40, true), requestId: value.requestId === undefined ? undefined : text(value.requestId, 80) };
  }
  throw invalid();
}

/** Keep only data, remove private credential fields, and never echo this session's token.
 * @param {any} value @param {string} credential @returns {any} */
export function safeMembershipResponse(value, credential) {
  let nodes = 0;
  /** @param {any} item @param {number} depth @returns {any} */
  function walk(item, depth) {
    if (++nodes > 100_000 || depth > 24) throw malformed();
    if (typeof item === "string") return credential ? item.split(credential).join("[redacted]").split(encodeURIComponent(credential)).join("[redacted]") : item;
    if (Array.isArray(item)) return item.map(child => walk(child, depth + 1));
    if (!object(item)) return item;
    return Object.fromEntries(Object.entries(item).filter(([key]) => !/(?:token|password|credential|secret|cookie|authorization)/i.test(key) && !["__proto__", "prototype", "constructor"].includes(key)).map(([key, child]) => [key, walk(child, depth + 1)]));
  }
  return walk(value, 0);
}

/** @param {any} data */
function rowsOf(data) { const rows = Array.isArray(data) ? data : data?.records ?? data?.rows ?? data?.list ?? data?.data; if (!Array.isArray(rows) || !rows.every(object)) throw malformed(); return rows; }
/** @param {unknown} value */
function orderStatus(value) { return [0, 1, 2, 3, "0", "1", "2", "3"].includes(/** @type {any} */ (value)) ? Number(value) : null; }
/** @param {any} data @param {string} kind */
function productsOf(data, kind) {
  if (Array.isArray(data)) return data.filter(object);
  if (kind === "lingdou") return rowsOf(data);
  if (!object(data)) throw malformed();
  return Object.values(data).flatMap(value => object(value) && Array.isArray(value.tiers) ? value.tiers.filter(object) : []);
}
/** A successful catalogue read enables the legacy custom-amount operation; no price or rate is invented.
 * @param {any} data */
function beanProducts(data) { return [...productsOf(data, "lingdou").filter(row => String(row.goodsId ?? row.id) !== "9999"), { ...CUSTOM_BEAN_PRODUCT }]; }

export class EvimedMembershipService {
  /** @param {import('./evimedSearchService.mjs').EvimedSearchService} account @param {{now?:()=>number,avatarTransport?:import('./webReadNetwork.mjs').WebTransport}} [options] */
  constructor(account, { now = Date.now, avatarTransport } = {}) {
    this.account = account; this.now = now; this.avatarTransport = avatarTransport;
    /** Short-lived replay protection, not a wallet/order database. The provider owns durable orders.
     * @type {Map<string,{expires:number,fingerprint:string,promise:Promise<any>}>} */
    this.requests = new Map();
    /** Same-session list receipts bind invoice ids to previously observed order numbers.
     * @type {Map<string,{expires:number,orderNo:string}>} */
    this.orderReceipts = new Map();
  }
  get enabled() { return this.account.enabled; }
  /** @param {any} req @param {any} res @param {unknown} reference */
  avatar(req, res, reference) { return readMembershipAvatar(this, req, res, reference, { transport: this.avatarTransport }); }
  /** @param {any} req @param {any} res @param {any} session */
  async confirmSession(req, res, session) {
    try { await this.account.confirmSession(req, res, session); }
    catch (error) {
      if (error?.code === "evimed_search_credential_expired") throw new HttpError(403, "evimed_membership_login_required", "The membership authorization changed. Sign in again.");
      throw error;
    }
  }
  /** @param {any} session */
  ownerKey(session) { return createHash("sha256").update(`${session.userId}\0${session.binding}`).digest("hex"); }
  prune() { for (const map of [this.requests, this.orderReceipts]) for (const [key, entry] of map) if (entry.expires <= this.now()) map.delete(key); }

  /** Fixed, authenticated legacy requests retain the business envelope (WeChat puts QR bytes in msg).
   * No automatic retry is safe for create-order/invoice; a timed-out mutation has an unknown outcome.
   * @param {any} req @param {any} res @param {any} session @param {string} operation @param {Record<string,any>} parameters @param {number} deadline */
  async request(req, res, session, operation, parameters, deadline) {
    const profileOperation = MEMBERSHIP_PROFILE_ENDPOINTS[operation];
    const path = PATHS[operation] ?? profileOperation?.path; if (!path) throw invalid();
    await this.confirmSession(req, res, session);
    const { baseUrl } = validateEvimedAccountSettings(this.account.config);
    const url = new URL(path, baseUrl);
    const method = profileOperation?.method ?? (MUTATIONS.has(operation) ? "POST" : "GET");
    const mutation = method !== "GET";
    const uncertainCode = profileOperation ? "evimed_membership_profile_update_unknown" : "evimed_membership_mutation_unknown";
    if (!mutation) for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, String(value));
    const remaining = deadline - this.now();
    if (remaining <= 0) throw new HttpError(504, "evimed_membership_timeout", "The membership request timed out.");
    const signal = AbortSignal.timeout(remaining);
    let body;
    if (mutation) {
      if (profileOperation?.multipart) {
        body = new FormData();
        for (const [key, value] of Object.entries(parameters)) {
          if (!(value instanceof Blob)) throw invalid();
          body.append(key, value, value.type === "image/png" ? "avatar.png" : "avatar.jpg");
        }
      } else body = JSON.stringify(parameters);
    }
    let response;
    try {
      response = await this.account.fetch(url, { method, redirect: "error", signal,
        headers: { accept: "application/json", client: "pc", token: session.credential, ...(mutation && !profileOperation?.multipart ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body } : {}) });
    } catch {
      throw new HttpError(mutation ? 409 : signal.aborted ? 504 : 503, mutation ? uncertainCode : signal.aborted ? "evimed_membership_timeout" : "evimed_membership_unavailable", "The membership request could not be confirmed.");
    }
    const expired = async () => { await this.account.store.clearEvimedSearchCredential(req); throw new HttpError(403, "evimed_membership_login_required", "Sign in again to access membership."); };
    if (response.status === 401) return expired();
    if (response.status === 403) throw new HttpError(403, "evimed_membership_forbidden", "The membership request was refused.");
    if (response.status === 429) throw new HttpError(429, "evimed_membership_rate_limited", "Too many membership requests.");
    if (!response.ok) throw new HttpError(mutation ? 409 : 503, mutation ? uncertainCode : "evimed_membership_unavailable", "The membership request could not be confirmed.");
    let answer;
    try {
      const chunks = []; let length = 0;
      for await (const chunk of response.body ?? []) { length += chunk.length; if (length > MAX_RESPONSE) throw malformed(); chunks.push(Buffer.from(chunk)); }
      answer = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch { throw new HttpError(mutation ? 409 : 502, mutation ? uncertainCode : "evimed_membership_response_invalid", "The membership response could not be confirmed."); }
    if (!object(answer)) throw new HttpError(mutation ? 409 : 502, mutation ? uncertainCode : "evimed_membership_response_invalid", "The membership response could not be confirmed.");
    if (String(answer.code) === "401") return expired();
    if (String(answer.code) === "403") throw new HttpError(403, "evimed_membership_forbidden", "The membership request was refused.");
    if (String(answer.code) === "429") throw new HttpError(429, "evimed_membership_rate_limited", "Too many membership requests.");
    if (String(answer.code) !== "200" || answer.success === false) throw new HttpError(409, "evimed_membership_rejected", "The membership service refused the request.");
    await this.confirmSession(req, res, session);
    return answer;
  }

  /** @param {any} session @param {any[]} rows */
  rememberOrders(session, rows) {
    this.prune();
    const owner = this.ownerKey(session);
    for (const row of rows) {
      if (row.id == null || row.orderNo == null) continue;
      if (this.orderReceipts.size >= 10_000) this.orderReceipts.delete(this.orderReceipts.keys().next().value);
      this.orderReceipts.set(`${owner}:${String(row.id)}`, { expires: this.now() + RECEIPT_TTL, orderNo: String(row.orderNo) });
    }
  }

  /** An order/get response alone is not proof of ownership; the account-scoped list must name it.
   * @param {any} req @param {any} res @param {any} session @param {string} orderNo @param {number} deadline */
  async ownedOrder(req, res, session, orderNo, deadline) {
    const answer = await this.request(req, res, session, "orders", { orderNo, pageNum: 1, pageSize: 50, status: "" }, deadline);
    const matches = rowsOf(answer.data).filter(row => String(row.orderNo) === orderNo);
    if (matches.length !== 1) throw notOwned();
    const row = matches[0];
    const subject = await this.account.store.evimedUserIdOf(session.userId);
    if (row.userId != null && String(row.userId) !== String(subject)) throw notOwned();
    this.rememberOrders(session, [row]);
    return row;
  }

  /** Same request id coalesces concurrent clicks and retains uncertain outcomes, without retrying a charge.
   * @param {string} key @param {string} fingerprint @param {()=>Promise<any>} action */
  replay(key, fingerprint, action) {
    this.prune(); const previous = this.requests.get(key);
    if (previous) { if (previous.fingerprint !== fingerprint) throw conflict(); return previous.promise; }
    if (this.requests.size >= 2000) throw new HttpError(429, "evimed_membership_rate_limited", "Too many membership requests.");
    const promise = action().catch(error => {
      // A rejected precondition can be corrected. An uncertain upstream mutation must not repeat.
      if (error?.code !== "evimed_membership_mutation_unknown") this.requests.delete(key);
      throw error;
    });
    this.requests.set(key, { expires: this.now() + RECEIPT_TTL, fingerprint, promise });
    return promise;
  }

  /** @param {any} req @param {any} res @param {string} operation @param {unknown} body */
  async execute(req, res, operation, body) {
    const input = membershipInput(operation, body);
    let session;
    try { session = await this.account.session(req, res); }
    catch (error) {
      if (["evimed_search_login_required", "evimed_search_credential_expired"].includes(error?.code)) throw new HttpError(403, "evimed_membership_login_required", "Sign in again to access membership.");
      if (error?.code === "evimed_search_unavailable") throw new HttpError(503, "evimed_membership_unavailable", "Membership is unavailable on this deployment.");
      throw error;
    }
    const deadline = this.now() + 30_000;
    const call = (name, parameters = {}) => this.request(req, res, session, name, parameters, deadline);
    let result;
    if (MEMBERSHIP_PROFILE_OPERATIONS.includes(operation)) {
      result = await executeMembershipProfile(this, session, operation, input, call);
    } else if (operation === "overview") {
      const subject = await this.account.store.evimedUserIdOf(session.userId);
      const sources = { membership: "membership", user: "myself", profile: "profile", quota: "quota", freeCount: "freeCount" };
      const entries = await Promise.all(Object.entries(sources).map(async ([key, name]) => {
        try {
          if (name === "freeCount" && !subject) throw malformed();
          const data = (await call(name, name === "freeCount" ? { userId: subject } : {})).data;
          if (!object(data)) throw malformed();
          return [key, { data, status: "available" }];
        }
        catch (error) { if (error?.status === 401 || error?.status === 403) throw error; return [key, { data: null, status: "unavailable" }]; }
      }));
      result = /** @type {Record<string,any>} */ ({ availability: {} });
      for (const entry of entries) { const [key, source] = /** @type {[string,{data:any,status:string}]} */ (entry); result[key] = source.data; result.availability[key] = source.status; }
      result.profile = membershipProfileResponse(this.account.config, session, result.profile);
    } else if (operation === "create-order") {
      const fingerprint = JSON.stringify([input.kind, input.goodsId, input.quantity ?? null, input.customize ?? null]);
      result = await this.replay(`${this.ownerKey(session)}:create:${input.requestId}`, fingerprint, async () => {
        const catalogue = (await call(input.kind === "membership" ? "vip-products" : "bean-products")).data;
        const products = input.kind === "lingdou" ? beanProducts(catalogue) : productsOf(catalogue, input.kind);
        const matching = products.filter(row => String(row.goodsId ?? row.id) === input.goodsId);
        if (matching.length !== 1) throw new HttpError(409, "evimed_membership_product_changed", "This product is no longer available. Refresh the catalogue.");
        const product = matching[0];
        const quantity = Number(product.num ?? 1);
        if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10_000 || (input.quantity !== undefined && input.quantity !== quantity)) throw invalid();
        const custom = input.kind === "lingdou" && input.goodsId === "9999";
        if (custom !== (input.customize !== undefined)) throw invalid();
        const price = membershipMoney(product.presentPrice ?? product.price ?? product.originalPrice);
        if (!custom && price === null) throw new HttpError(409, "evimed_membership_product_changed", "The product price could not be confirmed.");
        const answer = await call("create-order", { goodsId: product.goodsId ?? product.id, num: quantity,
          ...(input.kind === "lingdou" ? { customize: custom ? input.customize : product.customize ?? "" } : {}) });
        let orderNo;
        try { orderNo = id(answer.data?.orderNo); }
        catch { throw new HttpError(409, "evimed_membership_mutation_unknown", "The new order could not be identified. Check the order list before continuing."); }
        const amount = membershipOrderAmount(answer);
        return { orderNo, kind: input.kind, amount: amount === null ? null : membershipMoneyText(amount), membershipPreview: answer.data?.membershipPreview ?? null };
      });
    } else if (["order", "wechat", "alipay"].includes(operation)) {
      const owned = await this.ownedOrder(req, res, session, input.orderNo, deadline);
      const response = await call("order", { orderNo: input.orderNo });
      const order = response.data?.order ?? response.data;
      if (!object(order) || order.orderNo != null && String(order.orderNo) !== input.orderNo) throw malformed();
      const subject = await this.account.store.evimedUserIdOf(session.userId);
      if (order.userId != null && String(order.userId) !== String(subject)) throw notOwned();
      if (operation === "order") result = { ...response.data, order: { ...owned, ...order, orderNo: input.orderNo } };
      else {
        if (orderStatus(order.status) !== 0 || orderStatus(owned.status) !== 0) throw conflict();
        const amount = membershipOrderAmount(order) ?? membershipOrderAmount(owned);
        if (amount === null || amount <= 0) throw conflict();
        if (operation === "wechat") {
          const answer = await call("wechat", { orderNo: input.orderNo });
          result = { orderNo: input.orderNo, amount: membershipMoneyText(amount), qrCode: membershipWechatImage(answer.msg || answer.data) };
        } else {
          const returnUrl = membershipReturnUrl(req, this.account.config, input.orderNo);
          const answer = await call("alipay", { orderNo: input.orderNo, returnUrl });
          result = { ...membershipAlipayForm(answer.data, { orderNo: input.orderNo, amount, returnUrl }), amount: membershipMoneyText(amount) };
        }
      }
    } else if (operation === "invoice") {
      const owner = this.ownerKey(session);
      const fingerprint = JSON.stringify({ ...input, requestId: undefined, ids: [...input.ids].sort() });
      const key = `${owner}:invoice:${createHash("sha256").update([...input.ids].sort().join("\0")).digest("hex")}`;
      result = await this.replay(key, fingerprint, async () => {
        let amount = 0;
        const ids = [];
        for (const orderId of input.ids) {
          const receipt = this.orderReceipts.get(`${owner}:${orderId}`);
          if (!receipt || receipt.expires <= this.now()) throw conflict();
          const order = await this.ownedOrder(req, res, session, receipt.orderNo, deadline);
          if (String(order.id) !== orderId || orderStatus(order.status) !== 1) throw conflict();
          const money = membershipOrderAmount(order); if (money === null || money <= 0) throw conflict();
          amount += money;
          ids.push(order.id);
        }
        if (!Number.isSafeInteger(amount)) throw conflict();
        const { requestId: _requestId, ...parameters } = input;
        const answer = await call("invoice", { ...parameters, ids, amountOfMoney: membershipMoneyText(amount) });
        return { submitted: true, amount: membershipMoneyText(amount), result: answer.data ?? null };
      });
    } else {
      const answer = await call(operation, input); result = answer.data ?? null;
      if (operation === "profile") result = membershipProfileResponse(this.account.config, session, result);
      if (operation === "bean-products") result = beanProducts(result);
      if (operation === "orders") this.rememberOrders(session, rowsOf(result));
      if (operation === "bean-records" && Array.isArray(result)) result = { records: result, total: answer.total ?? answer.count ?? null };
      else if (operation === "bean-records" && object(result) && result.total === undefined && (answer.total ?? answer.count) !== undefined) result = { ...result, total: answer.total ?? answer.count };
    }
    await this.confirmSession(req, res, session);
    return safeMembershipResponse(result, session.credential);
  }
}
