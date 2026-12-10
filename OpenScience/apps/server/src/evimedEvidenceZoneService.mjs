import { HttpError } from "./security.mjs";
import { EvimedAlreadyFollowedError } from "./evimedEvidenceZoneErrors.mjs";
import { assertEvidenceFactoryReview, evidenceFactoryReviewReferences, regenerateEvidenceCard } from "./evimedEvidenceFactory.mjs";
import { evidenceZoneLogoReferences, readEvidenceZoneLogo } from "./evimedEvidenceZoneMedia.mjs";

const ROOT = "news-api/evidenceWindowController/";
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const LOGO_OPERATIONS = new Set(["mine", "following", "recommend", "active", "like", "comment", "score", "search", "by-classification", "info"]);
const CREATION_FIELDS = ["institution", "jobTitle", "office", "school", "major", "unit", "dept", "teamField", "teamHonor"];
const SCORE_FIELDS = ["totalScore", "innovativeness", "rigor", "practicality", "academic"];
const REVIEW_FIELDS = ["text1", "text2", "text3", "text4"];
const SECRET_FIELD = /^(?:token|access_?token|refresh_?token|authorization|cookie|set-cookie|password|passwd|secret|api_?key|credential|credentials)$/i;

/** @param {string} [field] */
function invalid(field = "request") { return new HttpError(400, "evimed_evidence_zone_invalid_input", `Invalid evidence zone ${field}.`); }
/** @param {unknown} value @returns {value is Record<string, any>} */
function object(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
/** @param {unknown} value @param {string} field @param {number} limit @param {boolean} [optional] */
function text(value, field, limit, optional = false) {
  if (optional && value == null) return "";
  // eslint-disable-next-line no-control-regex -- reject control bytes while retaining normal paragraphs
  if (typeof value !== "string" || value.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) throw invalid(field);
  const result = value.trim();
  if (!optional && !result) throw invalid(field);
  return result;
}
/** @param {unknown} value @param {string} [field] */
function id(value, field = "id") { return text(typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value, field, 512); }
/** @param {unknown} value @param {string} field @param {Array<string|number>} choices @param {string|number} [fallback] */
function choice(value, field, choices, fallback) {
  const selected = value == null && fallback !== undefined ? fallback : value;
  const result = choices.find(item => String(item) === String(selected));
  if (result === undefined) throw invalid(field);
  return result;
}
/** @param {unknown} value @param {string} field @param {number} fallback @param {number} max */
function integer(value, field, fallback, max) {
  const result = value == null ? fallback : Number(value);
  if (!Number.isSafeInteger(result) || result < 1 || result > max) throw invalid(field);
  return result;
}
/** @param {Record<string, any>} value @param {string[]} allowed */
function fields(value, allowed) { if (Object.keys(value).some(key => !allowed.includes(key))) throw invalid("fields"); }
/** @param {Record<string, any>} body */
function page(body) { return { pageNum: integer(body.pageNum, "pageNum", 1, 100_000), pageSize: integer(body.pageSize, "pageSize", 20, 100) }; }

/** Decode only bounded PNG/JPEG uploads. The client filename never reaches the provider. @param {unknown} value */
function image(value) {
  if (!object(value)) throw invalid("image");
  fields(value, ["name", "type", "base64"]);
  const name = text(value.name, "image name", 200);
  const type = choice(value.type, "image type", ["image/png", "image/jpeg"]);
  const base64 = value.base64;
  if (typeof base64 !== "string" || base64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw invalid("image");
  const bytes = Buffer.from(base64, "base64");
  const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg = bytes.length > 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES || bytes.toString("base64") !== base64 || (type === "image/png" ? !png || !/\.png$/i.test(name) : !jpeg || !/\.jpe?g$/i.test(name))) throw invalid("image");
  return new Blob([bytes], { type: String(type) });
}

/** Preserve the legacy data contract, removing credentials from every nested field and string. @param {unknown} value @param {string} credential */
export function safeEvidenceZoneResponse(value, credential) {
  let bytes = 0;
  let nodes = 0;
  const secrets = [...new Set([credential, encodeURIComponent(credential)])].filter(Boolean);
  /** @param {any} item @param {number} depth @returns {any} */
  function visit(item, depth) {
    if (depth > 24 || ++nodes > 100_000) throw new HttpError(502, "evimed_evidence_zone_invalid_response", "The evidence zone response is too large.");
    if (item == null || typeof item === "boolean" || typeof item === "number") return item ?? null;
    if (typeof item === "string") {
      bytes += Buffer.byteLength(item);
      if (bytes > MAX_RESPONSE_BYTES) throw new HttpError(502, "evimed_evidence_zone_invalid_response", "The evidence zone response is too large.");
      return secrets.reduce((result, secret) => result.split(secret).join("[redacted]"), item);
    }
    if (Array.isArray(item)) return item.map(child => visit(child, depth + 1));
    if (!object(item)) return null;
    return Object.fromEntries(Object.entries(item).filter(([key]) => !SECRET_FIELD.test(key) && !["__proto__", "prototype", "constructor"].includes(key)).map(([key, child]) => [visit(key, depth + 1), visit(child, depth + 1)]));
  }
  return visit(value, 0);
}

/** Only references returned by the authenticated provider receive signed detail links.
 * @param {import('./evimedSearchService.mjs').EvimedSearchService} account @param {any} session @param {any} value */
export function linkReferences(account, session, value) {
  const referenceKeys = new Set(["reference", "references"]);
  const attachmentKeys = new Set(["files", "relatedDataList", "relatedData", "attachments"]);
  /** @param {any} item @param {boolean} attachment */
  const link = (item, attachment) => {
    if (!object(item)) return item;
    const row = { ...(object(item.fields) ? item.fields : {}), ...item };
    let type = String(row.referenceType ?? row.quote_type ?? row.quoteType ?? row.contentType ?? row.type ?? "").toLowerCase().replace(/[-_\s]/g, "");
    if (attachment) type = ({ 2: "paper", 3: "guide", 4: "instructions" })[type] ?? type;
    if (typeof row.instructionInfo === "string") {
      const query = new URLSearchParams(row.instructionInfo.split("?").at(-1).replace(/[{}]/g, ""));
      row.source = query.get("source") || "nmpa";
      row.pdfName = query.get("name") || query.get("pdfName") || "";
      type = "instructions";
    }
    // Older reference cards carried a first-party detail URL instead of typed fields.
    const sourceUrl = typeof row.url === "string" ? row.url : object(row.url) ? row.url.evimed : null;
    if (typeof sourceUrl === "string") {
      try {
        const url = new URL(sourceUrl, "https://second.evimed.com");
        const category = ({ "/details": "paper", "/literature-details": "paper", "/guide-details": "guide", "/drug-details": "instructions" })[url.pathname];
        if (["evimed.com", "www.evimed.com", "second.evimed.com"].includes(url.hostname) && category) {
          type = category;
          for (const key of ["id", "source", "pdfName", "name"]) if (url.searchParams.get(key)) row[key] = url.searchParams.get(key);
          if (url.searchParams.get("n")) row.name = url.searchParams.get("n");
        }
      } catch { /* Non-URL reference text is preserved without a link. */ }
    }
    const category = /^(?:paper|literature|article|文献)$/.test(type) ? "literature"
      : /^(?:guide|guideline|consensus|指南|共识)$/.test(type) ? "guidelines"
        : /^(?:instructions?|druglabel|drug|manual|说明书|药品说明书|药品)$/.test(type) ? "drugs"
          : !type && !attachment ? (row.pdfName || row.genericNames ? "drugs" : row.ysar || row.zdz ? "guidelines" : "literature") : "";
    if (!category) return item;
    if (!row.id && row.referenceId) row.id = row.referenceId;
    const referenced = account.linkedRecord(session, category, row);
    return referenced.detailRef ? { ...item, searchCategory: category, detailRef: referenced.detailRef } : item;
  };
  /** @param {any} item @returns {any} */
  function visit(item) {
    if (Array.isArray(item)) return item.map(visit);
    if (!object(item)) return item;
    return Object.fromEntries(Object.entries(item).map(([key, child]) => [key,
      Array.isArray(child) && (referenceKeys.has(key) || attachmentKeys.has(key)) ? child.map(row => link(visit(row), attachmentKeys.has(key))) : visit(child)]));
  }
  return visit(value);
}

/** Local platform ids are never compared with upstream comment authors. @param {any} value @param {string|null} subject @returns {any} */
function commentOwnership(value, subject) {
  if (Array.isArray(value)) return value.map(item => commentOwnership(item, subject));
  if (!object(value)) return value;
  const result = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, commentOwnership(item, subject)]));
  if (value.id != null && (value.content != null || value.userId != null)) {
    const on = flag => flag === true || flag === 1 || flag === "1";
    result.canDelete = [value.canDelete, value.isMine, value.isSelf].some(on) || Boolean(subject && String(value.userId) === String(subject));
  }
  return result;
}

/** @type {Record<string, {path:string,method?:"POST",encoding?:"multipart"|"query"}>} */
const OPERATIONS = {
  mine: { path: "news-api/knowledge-card/self-topic" },
  following: { path: `${ROOT}topic/followingList` }, recommend: { path: `${ROOT}topic/recommendList` },
  active: { path: `${ROOT}topic/activeList` }, like: { path: `${ROOT}topic/likeList` },
  comment: { path: `${ROOT}topic/commentList` }, score: { path: `${ROOT}topic/scoreList` },
  classifications: { path: `${ROOT}topic/classificationList` }, "create-permission": { path: `${ROOT}topic/auth` },
  unread: { path: `${ROOT}msg/getUnReadCount` }, "by-classification": { path: `${ROOT}topic/searchTopicByClassification` },
  search: { path: `${ROOT}topic/searchTopicByTitle` }, info: { path: `${ROOT}topic/info` },
  cards: { path: `${ROOT}topic/evidenceList` }, followers: { path: `${ROOT}topic/followerList` },
  published: { path: `${ROOT}topic/evidenceListByUser` }, "common-following": { path: `${ROOT}topic/commonFollowingList` },
  expert: { path: `${ROOT}expert/info` }, follow: { path: `${ROOT}topic/following` }, unfollow: { path: `${ROOT}topic/disFollowing` },
  feedback: { path: `${ROOT}topic/feedback/create`, method: "POST" }, create: { path: `${ROOT}topic/create`, method: "POST", encoding: "multipart" },
  "generate-description": { path: `${ROOT}evidence/getDescribe` }, users: { path: `${ROOT}evidence/getUserByPhoneOrName` },
  "image-moderation": { path: "news-api/sensitive/img", method: "POST", encoding: "multipart" },
  "sensitive-text": { path: "news-api/sensitive/text" },
  "knowledge-detail": { path: "news-api/knowledge-card/info" }, "academic-detail": { path: `${ROOT}evidence/info` },
  metrics: { path: `${ROOT}evidence/likeInfo` }, comments: { path: `${ROOT}evidence/comment/list` }, review: { path: `${ROOT}evidence/getScore` },
  "create-comment": { path: `${ROOT}evidence/comment/create`, method: "POST" }, "delete-comment": { path: `${ROOT}evidence/comment/remove` },
  reaction: { path: `${ROOT}evidence/like` }, "cancel-reaction": { path: `${ROOT}evidence/like/cancel` },
  "submit-review": { path: `${ROOT}evidence/mark`, method: "POST" },
  "point-question": { path: "news-api/knowledge-card/select-point-question", method: "POST" },
  "guide-vote": { path: "news-api/knowledge-card/select-guide-question" },
  "pending-review": { path: `${ROOT}topic/pendingEvidenceList` },
  "process-review": { path: `${ROOT}topic/processContentReview`, method: "POST", encoding: "query" },
  "regenerate-card": { path: "process-batch", method: "POST" },
  "factory-moderation": { path: "medicine-api/questions/sensitive" },
  history: { path: `${ROOT}evidence/addHistory` },
};
export const EVIMED_EVIDENCE_ZONE_OPERATIONS = Object.freeze(Object.keys(OPERATIONS).filter(operation => operation !== "factory-moderation"));
const EMPTY_OPERATIONS = ["mine", "following", "recommend", "active", "like", "comment", "score", "classifications", "create-permission", "unread"];
const ID_OPERATIONS = ["info", "expert", "follow", "unfollow", "knowledge-detail", "academic-detail", "metrics", "comments", "review", "delete-comment"];

/** Explicit operation schemas keep the provider origin, paths and parameter names server-owned. @param {string} operation @param {unknown} value @returns {Record<string, any>} */
export function evidenceZoneInput(operation, value) {
  if (!EVIMED_EVIDENCE_ZONE_OPERATIONS.includes(operation)) throw new HttpError(404, "not_found", "The evidence zone route was not found.");
  if (!object(value)) throw invalid();
  if (EMPTY_OPERATIONS.includes(operation)) { fields(value, []); return {}; }
  if (ID_OPERATIONS.includes(operation)) { fields(value, ["id"]); return { id: id(value.id) }; }
  switch (operation) {
    case "by-classification": fields(value, ["classification"]); return { classification: id(value.classification, "classification") };
    case "search": fields(value, ["title"]); return { title: text(value.title, "title", 200) };
    case "cards": fields(value, ["id", "sort", "pageNum", "pageSize"]); return { id: id(value.id), sort: choice(value.sort, "sort", ["new", "score", "comment"], "new"), ...page(value) };
    case "followers": fields(value, ["id", "input"]); return { id: id(value.id), input: text(value.input, "input", 200, true) };
    case "published": case "common-following": fields(value, ["userId"]); return { userId: id(value.userId, "userId") };
    case "feedback": fields(value, ["topicId", "feedbackInfo"]); return { topicId: id(value.topicId, "topicId"), feedbackInfo: text(value.feedbackInfo, "feedbackInfo", 4000) };
    case "generate-description": fields(value, ["input"]); return { input: text(value.input, "input", 500) };
    case "users": fields(value, ["param"]); return { param: text(value.param, "param", 200) };
    case "image-moderation": fields(value, ["image"]); return { img: image(value.image) };
    case "sensitive-text": fields(value, ["text"]); return { text: text(value.text, "text", 20_000) };
    case "reaction": case "cancel-reaction": fields(value, ["dataId", "type"]); return { dataId: id(value.dataId, "dataId"), type: choice(value.type, "type", ["0", "2", "4"]) };
    case "guide-vote": fields(value, ["id", "selected"]); return { id: id(value.id), selected: choice(value.selected, "selected", [0, 1]) };
    case "point-question": {
      fields(value, ["id", "question", "answers"]);
      if (!Array.isArray(value.answers) || !value.answers.length || value.answers.length > 30) throw invalid("answers");
      return { id: id(value.id), question: text(value.question, "question", 4000), answers: [...new Set(value.answers.map(answer => text(answer, "answer", 2000)))] };
    }
    case "history": fields(value, ["input", "type"]); return { input: text(value.input, "input", 200), type: choice(value.type, "type", ["0"], "0") };
    case "pending-review": {
      fields(value, ["sort", "pageNum", "pageSize", "topicId", "topicName"]);
      return { sort: choice(value.sort, "sort", ["new"], "new"), ...page(value), ...(value.topicId ? { topicId: id(value.topicId, "topicId") } : {}), ...(value.topicName ? { topicName: text(value.topicName, "topicName", 200) } : {}) };
    }
    case "process-review": fields(value, ["infoId", "action", "reviewUserId", "reviewRef"]); return { infoId: id(value.infoId, "infoId"), action: choice(value.action, "action", ["approve", "reject"]), reviewUserId: id(value.reviewUserId, "reviewUserId"), reviewRef: text(value.reviewRef, "review reference", 20_000) };
    case "regenerate-card": fields(value, ["card_id", "evidence_focus", "reviewRef"]); return { card_id: id(value.card_id, "card id"), evidence_focus: text(value.evidence_focus, "suggestion", 300), reviewRef: text(value.reviewRef, "review reference", 20_000) };
    case "create-comment": {
      fields(value, ["evidenceId", "content", "type", "rootId", "toUserId", "toUserName", "toCommentId"]);
      const result = { evidenceId: id(value.evidenceId, "evidenceId"), content: text(value.content, "content", 5000), type: choice(value.type, "type", [0, 1], 0) };
      if (result.type === 1) return { ...result, rootId: id(value.rootId, "rootId"), toUserId: id(value.toUserId, "toUserId"), toUserName: text(value.toUserName, "toUserName", 200, true), toCommentId: id(value.toCommentId, "toCommentId") };
      if (["rootId", "toUserId", "toCommentId"].some(key => value[key])) throw invalid("reply");
      return result;
    }
    case "submit-review": {
      fields(value, ["evidenceId", ...SCORE_FIELDS, ...REVIEW_FIELDS]);
      const result = { evidenceId: id(value.evidenceId, "evidenceId") };
      for (const field of SCORE_FIELDS) { const score = Number(value[field]); if (!Number.isFinite(score) || score < 0.5 || score > 5 || !Number.isInteger(score * 2)) throw invalid(field); result[field] = score; }
      for (const field of REVIEW_FIELDS) result[field] = text(value[field], field, 5000, field === "text4");
      return result;
    }
    case "create": {
      fields(value, ["image", "title", "describe", "type", "isPub", "publishAuth", "cardCorrelation", "users", ...CREATION_FIELDS]);
      const type = Number(choice(value.type, "type", [0, 1, 2, 3, 4]));
      const title = text(value.title, "title", 32);
      if (!/^[\u4e00-\u9fa5a-zA-Z0-9_]+$/u.test(title)) throw invalid("title");
      const result = { title, describe: text(value.describe, "describe", 500), type, isPub: type === 2 ? choice(value.isPub, "isPub", [0, 1], 0) : 0, publishAuth: choice(value.publishAuth, "publishAuth", [0, 1], 0), cardCorrelation: choice(value.cardCorrelation, "cardCorrelation", [0, 1], 0), image: image(value.image) };
      const roleFields = { 0: ["unit", "dept"], 1: ["institution", "jobTitle", "teamField", "teamHonor"], 2: [], 3: ["institution", "jobTitle", "office"], 4: ["school", "major"] };
      for (const field of CREATION_FIELDS) result[field] = roleFields[type].includes(field) ? text(value[field], field, 500, true) : "";
      const required = { 0: ["unit"], 1: ["institution", "jobTitle", "teamField"], 2: [], 3: ["institution", "jobTitle"], 4: ["school", "major"] };
      if (required[type].some(field => !result[field])) throw invalid("identity");
      const users = text(value.users, "users", 12_000, true);
      if (users && !/^\d{5,20}(?:;\d{5,20}){0,199}$/.test(users)) throw invalid("users");
      return { ...result, users: type === 2 && result.isPub === 1 ? [...new Set(users.split(";").filter(Boolean))].join(";") : "" };
    }
    default: throw invalid();
  }
}

/** An adapter to the same account credential and provider as medical search; never the platform's separate frontier store. */
export class EvimedEvidenceZoneService {
  /** @param {import('./evimedSearchService.mjs').EvimedSearchService} account @param {{logoTransport?:import('./webReadNetwork.mjs').WebTransport}} [options] */
  constructor(account, { logoTransport } = {}) { this.account = account; this.logoTransport = logoTransport; }

  /** @param {any} req @param {any} res @param {unknown} reference */
  async logo(req, res, reference) { return readEvidenceZoneLogo(this.account, req, res, reference, { transport: this.logoTransport }); }

  /** @param {any} req @param {any} res @param {string} operation @param {unknown} body */
  async execute(req, res, operation, body) {
    const parameters = evidenceZoneInput(operation, body);
    const session = await this.account.session(req, res);
    const deadline = Date.now() + 60_000;
    /** @param {string} name @param {Record<string, any>} input */
    const call = async (name, input) => {
      const spec = OPERATIONS[name];
      // Revocation during moderation or permission checks also prevents the next write.
      await this.account.confirmSession(req, res, session);
      return this.account.call(req, session, spec.path, input, spec.method !== "POST", true, deadline, false, spec.encoding ?? "json");
    };
    /** @param {string} value */
    const moderate = async value => {
      if (!value) return;
      const result = await call("sensitive-text", { text: value });
      if (!object(result) || typeof result.outcome !== "boolean") throw new HttpError(503, "evimed_evidence_zone_moderation_unavailable", "Content validation is unavailable.");
      if (!result.outcome) throw new HttpError(422, "evimed_evidence_zone_content_rejected", "Please revise the content before submitting.");
    };
    if (["create", "users", "generate-description", "image-moderation"].includes(operation)) {
      const permission = await call("create-permission", {});
      if (permission !== 1 && permission !== "1") throw new HttpError(403, "evimed_evidence_zone_creation_forbidden", "This account cannot create evidence zones.");
    }
    if (["pending-review", "process-review", "regenerate-card"].includes(operation)) {
      if (operation !== "pending-review") assertEvidenceFactoryReview(this.account.config, session, operation, parameters);
      const permission = await call("create-permission", {});
      if (permission !== 1 && permission !== "1") throw new HttpError(403, "evimed_search_forbidden", "This account cannot review evidence cards.");
    }
    if (operation === "regenerate-card") {
      const checked = await call("factory-moderation", { input: parameters.evidence_focus });
      if (!object(checked) || typeof checked.outcome !== "boolean") throw new HttpError(503, "evimed_evidence_zone_moderation_unavailable", "Content validation is unavailable.");
      if (!checked.outcome) throw new HttpError(422, "evimed_evidence_zone_content_rejected", "Please revise the content before submitting.");
      return regenerateEvidenceCard(this.account, req, res, session, { card_id: parameters.card_id, evidence_focus: parameters.evidence_focus }, deadline);
    }
    if (operation === "process-review") delete parameters.reviewRef;
    if (operation === "create") {
      await moderate([parameters.title, parameters.describe, ...CREATION_FIELDS.map(field => parameters[field])].filter(Boolean).join("\n"));
      const checked = await call("image-moderation", { img: parameters.image });
      if (!object(checked) || checked.msg !== "合规") throw new HttpError(422, "evimed_evidence_zone_image_rejected", "Please select another zone image.");
    }
    if (operation === "generate-description") await moderate(parameters.input);
    if (operation === "create-comment") await moderate(parameters.content);
    if (operation === "submit-review") for (const field of REVIEW_FIELDS) await moderate(parameters[field]);
    let data;
    try { data = await call(operation, parameters); }
    catch (error) {
      if (operation !== "follow" || !(error instanceof EvimedAlreadyFollowedError)) throw error;
      const current = await call("info", { id: parameters.id });
      const on = value => value === true || value === 1 || value === "1";
      const followed = object(current) && String(current.id) === parameters.id
        && [current.isFollow, current.isFollowing, current.follow, current.followStatus, current.following, current.isMyTopic, current.isSelf, current.selfOwned, current.isMine].some(on);
      if (!followed) throw error;
      data = { alreadyFollowed: true };
    }
    await this.account.confirmSession(req, res, session);
    const safe = safeEvidenceZoneResponse(data, session.credential);
    if (LOGO_OPERATIONS.has(operation)) return evidenceZoneLogoReferences(this.account.config, session, safe);
    if (operation === "pending-review") return evidenceFactoryReviewReferences(this.account.config, session, safe);
    if (operation === "comments") {
      const subject = await this.account.store.evimedUserIdOf(session.userId);
      await this.account.confirmSession(req, res, session);
      return commentOwnership(safe, subject);
    }
    return ["knowledge-detail", "academic-detail"].includes(operation) ? linkReferences(this.account, session, safe) : safe;
  }
}
