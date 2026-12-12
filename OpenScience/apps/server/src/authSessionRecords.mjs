import { createHash } from "node:crypto";
import { HttpError } from "./security.mjs";

/** Public references are a second hash, never the cookie or its stored digest. */
export function authSessionReference(idHash) {
  return `login_${createHash("sha256").update(idHash).digest("hex")}`;
}

export const AUTH_SESSION_REFERENCE = /^login_[a-f0-9]{64}$/;

/** @typedef {{id:string, createdAt:number, expiresAt:number, current:boolean}} AuthSessionRecord */
/** @typedef {{limit:number, before:{createdAt:number, id:string}|null}} AuthSessionPageOptions */

/** Keyset pagination survives a session being revoked between pages.
 * @param {URL} url @returns {AuthSessionPageOptions} */
export function authSessionPageOptions(url) {
  const invalid = () => new HttpError(400, "auth_session_page_invalid", "The login-session page is invalid.");
  if ([...url.searchParams.keys()].some(key => !["limit", "cursor"].includes(key))
    || url.searchParams.getAll("limit").length > 1 || url.searchParams.getAll("cursor").length > 1) throw invalid();
  const rawLimit = url.searchParams.get("limit") ?? "25";
  if (!/^[1-9][0-9]{0,2}$/.test(rawLimit) || Number(rawLimit) > 100) throw invalid();
  const cursor = url.searchParams.get("cursor");
  if (cursor === null) return { limit: Number(rawLimit), before: null };
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(cursor)) throw invalid();
  let value;
  try { value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")); } catch { throw invalid(); }
  if (!Array.isArray(value) || value.length !== 2 || !Number.isSafeInteger(value[0])
    || value[0] < 0 || value[0] > 253402300799999 // RFC 3339's four-digit year, through 9999-12-31.
    || typeof value[1] !== "string" || value[1].length !== 70 || !AUTH_SESSION_REFERENCE.test(value[1])) throw invalid();
  return { limit: Number(rawLimit), before: { createdAt: value[0], id: value[1] } };
}

/** @param {AuthSessionRecord[]} records @param {number} limit */
export function authSessionPage(records, limit) {
  const page = records.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(record => ({ id: record.id, createdAt: new Date(record.createdAt).toISOString(),
      expiresAt: new Date(record.expiresAt).toISOString(), current: record.current })),
    nextCursor: records.length > limit && last
      ? Buffer.from(JSON.stringify([last.createdAt, last.id])).toString("base64url") : null,
  };
}
