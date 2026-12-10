import { parse } from "parse5";
import { HttpError, assertSameSiteBrowserRequest, shouldUseSecureCookies } from "./security.mjs";

const invalid = () => new HttpError(502, "evimed_membership_payment_invalid", "The payment provider returned an unsupported payment instruction.");

/** Parse currency without floating-point arithmetic. @param {unknown} value @returns {number|null} */
export function membershipMoney(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(String(value).trim());
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** @param {number} cents */
export const membershipMoneyText = cents => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

/** Only the upstream order owns the payable amount; a catalogue price is never a receipt.
 * @param {any} value @returns {number|null} */
export function membershipOrderAmount(value) {
  for (const row of [value, value?.data, value?.order, value?.data?.order]) {
    if (!row || typeof row !== "object") continue;
    for (const key of ["amount", "payAmount", "actualAmount", "totalAmount", "orderAmount"]) {
      const amount = membershipMoney(row[key]);
      if (amount !== null) return amount;
    }
  }
  return null;
}

/** A return URL comes from the authenticated site's origin, never a caller's destination.
 * @param {any} req @param {any} config @param {string} orderNo */
export function membershipReturnUrl(req, config, orderNo) {
  assertSameSiteBrowserRequest(req, config);
  let origin;
  try {
    origin = new URL(req.headers.origin || config.publicUrl || `${shouldUseSecureCookies(req, config) ? "https" : "http"}://${req.headers.host}`);
  } catch { throw invalid(); }
  if (!["http:", "https:"].includes(origin.protocol) || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== "/") throw invalid();
  if (config.production && origin.protocol !== "https:") throw invalid();
  const url = new URL("/app/membership", origin);
  url.searchParams.set("payType", "alipay");
  url.searchParams.set("orderNo", orderNo);
  return url.href;
}

/** Never relay executable provider HTML. The browser builds a native form from these fields.
 * @param {unknown} html @param {{orderNo:string,amount:number,returnUrl:string}} expected */
export function membershipAlipayForm(html, expected) {
  if (typeof html !== "string" || !html || Buffer.byteLength(html) > 256 * 1024) throw invalid();
  const document = parse(html);
  /** @type {any[]} */ const forms = [];
  /** @param {any} node */
  function find(node) { if (node.tagName === "form") forms.push(node); for (const child of node.childNodes ?? []) find(child); }
  find(document);
  if (forms.length !== 1) throw invalid();
  const attributes = node => Object.fromEntries((node.attrs ?? []).map(attribute => [attribute.name, attribute.value]));
  const form = attributes(forms[0]);
  let action;
  try { action = new URL(form.action); } catch { throw invalid(); }
  if (String(form.method).toLowerCase() !== "post" || action.origin !== "https://openapi.alipay.com" || action.pathname !== "/gateway.do" || action.username || action.password || action.hash) throw invalid();
  if ([...action.searchParams].some(([key, value]) => key !== "charset" || !/^utf-?8$/i.test(value))) throw invalid();
  const allowed = new Set(["app_id", "method", "format", "charset", "sign_type", "sign", "timestamp", "version", "notify_url", "return_url", "biz_content", "alipay_sdk"]);
  /** @type {Array<{name:string,value:string}>} */ const fields = [];
  const names = new Set();
  /** @param {any} node */
  function controls(node) {
    if (["button", "select", "textarea", "iframe", "object", "embed", "base"].includes(node.tagName)) throw invalid();
    if (node.tagName === "input") {
      const attribute = attributes(node);
      // The official SDK includes a hidden submit control; it is not a payment field.
      if (String(attribute.type).toLowerCase() === "submit" && !attribute.name) return;
      if (String(attribute.type).toLowerCase() !== "hidden" || !allowed.has(attribute.name) || names.has(attribute.name) || typeof attribute.value !== "string" || attribute.value.length > 32_768) throw invalid();
      names.add(attribute.name); fields.push({ name: attribute.name, value: attribute.value });
    }
    for (const child of node.childNodes ?? []) controls(child);
  }
  controls(forms[0]);
  const values = Object.fromEntries(fields.map(field => [field.name, field.value]));
  if (!/^[0-9]{8,32}$/.test(values.app_id ?? "") || !["alipay.trade.page.pay", "alipay.trade.wap.pay"].includes(values.method) || !values.sign || !["RSA", "RSA2"].includes(values.sign_type)) throw invalid();
  if (values.return_url !== expected.returnUrl) throw invalid();
  let business;
  try { business = JSON.parse(values.biz_content); } catch { throw invalid(); }
  if (business?.out_trade_no !== expected.orderNo || membershipMoney(business?.total_amount) !== expected.amount) throw invalid();
  return { orderNo: expected.orderNo, action: action.href, fields };
}

/** Payment QR images are inert bounded raster bytes. Remote URLs and SVG are not payment instructions.
 * @param {unknown} value */
export function membershipWechatImage(value) {
  if (typeof value !== "string" || value.length > 2 * 1024 * 1024) throw invalid();
  let image = value;
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(image)) {
    const bytes = Buffer.from(image, "base64");
    const type = bytes[0] === 137 && bytes[1] === 80 ? "png" : bytes[0] === 255 && bytes[1] === 216 ? "jpeg" : null;
    if (type) image = `data:image/${type};base64,${image}`;
  }
  const match = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(image);
  if (!match) throw invalid();
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length < 12 || bytes.toString("base64") !== match[2]) throw invalid();
  const type = match[1];
  const valid = type === "png" ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : type === "jpeg" ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      : type === "gif" ? /GIF8[79]a/.test(bytes.subarray(0, 6).toString("ascii"))
        : bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP";
  if (!valid) throw invalid();
  return image;
}
