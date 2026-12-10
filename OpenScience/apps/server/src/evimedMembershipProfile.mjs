import { HttpError } from "./security.mjs";
import { openEvimedSearchReference, sealEvimedSearchReference } from "./evimedSessionCredentials.mjs";
import { headerValue, nodeWebTransport, validatedWebUrl } from "./webReadNetwork.mjs";

const PROFILE_ROOT = "system/v2/profile/";
/** Fixed profile operations retain the Vue PersonalCenter and institution-picker contracts. */
export const MEMBERSHIP_PROFILE_ENDPOINTS = Object.freeze({
  "profile-update": { path: `${PROFILE_ROOT}update`, method: "PUT" },
  "profile-avatar": { path: `${PROFILE_ROOT}avatar`, method: "POST", multipart: true },
  "profile-reminder-dismiss": { path: `${PROFILE_ROOT}reminder/dismiss`, method: "POST" },
  "institution-search": { path: `${PROFILE_ROOT}institution-catalog/search`, method: "GET" },
  "institution-provinces": { path: `${PROFILE_ROOT}institution-catalog/provinces`, method: "GET" },
  "institution-cities": { path: `${PROFILE_ROOT}institution-catalog/hospital/cities`, method: "GET" },
  "_profile-text": { path: "news-api/sensitive/text", method: "GET" },
  "_profile-image": { path: "news-api/sensitive/img", method: "POST", multipart: true },
});
export const MEMBERSHIP_PROFILE_OPERATIONS = Object.freeze(Object.keys(MEMBERSHIP_PROFILE_ENDPOINTS).filter(name => !name.startsWith("_")));
const MAX_IMAGE = 5 * 1024 * 1024;
const AVATAR_CATEGORY = "membership-profile-avatar";
const TITLES = ["未定级（含研究生在读）", "初级职称", "中级职称", "副高级职称", "高级职称"];
const invalid = () => new HttpError(400, "evimed_membership_invalid_input", "Check the profile fields.");
const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
/** @param {any} body @param {string[]} keys */
function fields(body, keys) { if (!object(body) || Object.keys(body).some(key => !keys.includes(key))) throw invalid(); }
/** @param {unknown} value @param {number} max @param {boolean} [optional] */
function text(value, max, optional = false) {
  if (optional && (value === undefined || value === null || value === "")) return "";
  if (typeof value !== "string" || !value.trim() || value.length > max || [...value].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) throw invalid();
  return value.trim();
}
/** @param {unknown} value @param {number} fallback @param {number} max */
function integer(value, fallback, max) { if (value === undefined) return fallback; if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > max) throw invalid(); return Number(value); }
/** @param {unknown} value */
function institutionType(value) { if (value !== "hospital" && value !== "school") throw invalid(); return value; }

/** Match the selected catalogue identity, or a complete manually supplied institution. @param {any} value */
function institution(value) {
  fields(value, ["name", "province", "city", "id", "type"]);
  if (value.type !== 1 && value.type !== 2) throw invalid();
  const result = { name: text(value.name, 200), province: text(value.province, 100, true), city: text(value.city, 100, true),
    id: value.id == null || value.id === "" ? "" : text(String(value.id), 160), type: value.type };
  if (result.id && !/^[A-Za-z0-9_.:-]+$/.test(result.id)) throw invalid();
  if (!result.id && (!result.province || result.type === 1 && !result.city)) throw invalid();
  return result;
}

/** Decode only bounded PNG/JPEG bytes; caller filenames and remote URLs never reach the provider.
 * @param {any} value */
function avatarImage(value) {
  fields(value, ["type", "base64"]);
  if (!["image/png", "image/jpeg"].includes(value.type) || typeof value.base64 !== "string" || value.base64.length > Math.ceil(MAX_IMAGE / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.base64)) throw invalid();
  const bytes = Buffer.from(value.base64, "base64");
  const type = rasterType(bytes);
  if (!bytes.length || bytes.length > MAX_IMAGE || bytes.toString("base64") !== value.base64 || type !== value.type) throw invalid();
  return new Blob([bytes], { type });
}

/** No userId, phone, password, email binding or caller-supplied avatar URL is an editable profile field.
 * @param {string} operation @param {unknown} body @returns {Record<string,any>} */
export function membershipProfileInput(operation, body) {
  const value = /** @type {Record<string,any>} */ (body);
  if (operation === "profile-update") {
    fields(value, ["accountName", "title", "hospital", "office", "career", "birthday", "userName", "weichatId"]);
    const accountName = text(value.accountName, 80);
    if (!/^[\u4e00-\u9fa5a-zA-Z·]+$/.test(accountName) || !TITLES.includes(value.title)) throw invalid();
    const birthday = text(value.birthday, 10, true);
    if (birthday && (!/^\d{4}-\d{2}-\d{2}$/.test(birthday) || !Number.isFinite(Date.parse(birthday)) || new Date(birthday).toISOString().slice(0, 10) !== birthday || Date.parse(birthday) > Date.now())) throw invalid();
    return { accountName, title: value.title, hospital: institution(value.hospital), office: text(value.office, 120),
      career: text(value.career, 120, true), birthday, userName: text(value.userName, 100, true), weichatId: text(value.weichatId, 100, true) };
  }
  if (operation === "profile-avatar") { fields(value, ["image"]); return { image: avatarImage(value.image) }; }
  if (operation === "profile-reminder-dismiss") { fields(value, []); return {}; }
  if (operation === "institution-search") { fields(value, ["type", "keyword", "pageNum", "pageSize"]); return { type: institutionType(value.type), keyword: text(value.keyword, 200), pageNum: integer(value.pageNum, 1, 1000), pageSize: integer(value.pageSize, 20, 50) }; }
  if (operation === "institution-provinces") { fields(value, ["type"]); return { type: institutionType(value.type) }; }
  if (operation === "institution-cities") { fields(value, ["province"]); return { province: text(value.province, 100) }; }
  throw invalid();
}

/** @param {unknown} value */
function avatarUrl(value) {
  if (typeof value !== "string" || value.length > 2048 || value.includes("..")) return null;
  try {
    const url = new URL(value);
    if (url.origin !== "https://image.evimed.com" || url.username || url.password || url.search || url.hash || !/^\/[A-Za-z0-9_./-]+\.(?:png|jpe?g|gif|webp)$/i.test(url.pathname)) return null;
    return validatedWebUrl(url);
  } catch { return null; }
}

/** Replace untrusted external avatar fields with a purpose- and session-bound media reference.
 * @param {any} config @param {any} session @param {any} value */
export function membershipProfileResponse(config, session, value) {
  if (!object(value)) return value;
  const { avatar: _avatar, avatarRef: _avatarRef, ...profile } = value;
  const url = avatarUrl(value.avatar);
  const avatarRef = url ? sealEvimedSearchReference(config, session, AVATAR_CATEGORY, { url: url.href }) : null;
  return { ...profile, avatarRef };
}

/** @param {Buffer} body */
function rasterType(body) {
  if (body.length >= 24 && body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && body.toString("ascii", 12, 16) === "IHDR") return "image/png";
  if (body.length >= 4 && body[0] === 255 && body[1] === 216 && body[2] === 255) return "image/jpeg";
  if (body.length >= 13 && ["GIF87a", "GIF89a"].includes(body.toString("ascii", 0, 6))) return "image/gif";
  if (body.length >= 16 && body.toString("ascii", 0, 4) === "RIFF" && body.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/** Media uses public DNS-checked, pinned transport without an account credential or redirects.
 * @param {import('./evimedMembershipService.mjs').EvimedMembershipService} service
 * @param {any} req @param {any} res @param {unknown} reference
 * @param {{transport?:import('./webReadNetwork.mjs').WebTransport}} [options] */
export async function readMembershipAvatar(service, req, res, reference, { transport = nodeWebTransport() } = {}) {
  const session = await service.account.session(req, res);
  if (typeof reference !== "string" || reference.length > 20_000 || !/^[A-Za-z0-9_-]+$/.test(reference) || Buffer.from(reference, "base64url").toString("base64url") !== reference) throw new HttpError(403, "evimed_membership_avatar_invalid", "The avatar reference is invalid or expired.");
  const parameters = openEvimedSearchReference(service.account.config, session, AVATAR_CATEGORY, reference);
  const url = avatarUrl(parameters?.url);
  if (!url) throw new HttpError(403, "evimed_membership_avatar_invalid", "The avatar reference is invalid or expired.");
  await service.confirmSession(req, res, session);
  let response;
  try { response = await transport({ url, headers: { accept: "image/png, image/jpeg, image/gif, image/webp" }, maxBytes: MAX_IMAGE, signal: AbortSignal.timeout(8_000) }); }
  catch { throw new HttpError(502, "evimed_membership_avatar_invalid", "The avatar could not be loaded."); }
  await service.confirmSession(req, res, session);
  const declared = headerValue(response.headers, "content-type").split(";", 1)[0].trim().toLowerCase();
  const type = rasterType(response.body);
  if (response.status !== 200 || !type || response.body.length > MAX_IMAGE || !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(declared)) throw new HttpError(502, "evimed_membership_avatar_invalid", "The avatar image is unavailable.");
  return { body: response.body, type };
}

/** Moderation and persistence use the same validated snapshot; an unsupported verdict cannot save.
 * @param {import('./evimedMembershipService.mjs').EvimedMembershipService} service @param {any} session
 * @param {string} operation @param {Record<string,any>} input
 * @param {(operation:string,parameters?:Record<string,any>)=>Promise<any>} call */
export async function executeMembershipProfile(service, session, operation, input, call) {
  const moderate = async (name, parameters) => {
    try { return await call(name, parameters); }
    catch (error) {
      if (error?.status === 401 || error?.status === 403) throw error;
      throw new HttpError(502, "evimed_membership_profile_moderation_unavailable", "The profile content could not be checked.");
    }
  };
  if (operation === "profile-update") {
    const values = [input.userName, input.accountName, input.weichatId, input.career, input.hospital.name, input.office].filter(Boolean);
    const answers = await Promise.all(values.map(value => moderate("_profile-text", { text: value })));
    if (answers.some(answer => typeof answer.data?.outcome !== "boolean")) throw new HttpError(502, "evimed_membership_profile_moderation_unavailable", "The profile content could not be checked.");
    if (answers.some(answer => answer.data.outcome !== true)) throw new HttpError(422, "evimed_membership_profile_content_rejected", "The profile content was refused.");
    await call("profile-update", input);
    try {
      const profile = (await call("profile")).data;
      if (!object(profile)) throw new Error("Profile response missing.");
      return { saved: true, profile: membershipProfileResponse(service.account.config, session, profile), refreshRequired: false };
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) throw error;
      return { saved: true, profile: null, refreshRequired: true };
    }
  }
  if (operation === "profile-avatar") {
    const moderation = await moderate("_profile-image", { img: input.image });
    if (moderation.data?.msg !== "合规") throw new HttpError(422, "evimed_membership_profile_content_rejected", "The avatar content was refused.");
    const answer = await call("profile-avatar", { file: input.image });
    const profile = membershipProfileResponse(service.account.config, session, { avatar: answer.data });
    return { saved: true, avatarRef: profile.avatarRef };
  }
  const answer = await call(operation, input);
  return operation === "profile-reminder-dismiss" ? { dismissed: true } : answer.data ?? null;
}
