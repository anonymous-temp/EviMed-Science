import { HttpError } from "./security.mjs";
import { linkReferences, safeEvidenceZoneResponse } from "./evimedEvidenceZoneService.mjs";

const MAX_JSON_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_ASSET_BYTES = 10 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 25_000;
const ASSET_TIMEOUT_MS = 20_000;
const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"]);

/** @param {unknown} value @returns {value is Record<string, any>} */
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** @param {unknown} value @param {number} max */
function cleanText(value, max = 500) {
  const normalized = String(value ?? "")
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "")
    .replace(/\u3000/g, " ")
    .trim();
  // eslint-disable-next-line no-control-regex -- reject control characters while preserving printable prose
  if (!normalized || normalized.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(normalized)) {
    throw new HttpError(400, "evimed_evidence_cards_invalid_input", "Invalid evidence card request.");
  }
  return normalized;
}

/** @param {unknown} value @param {string} field */
function cleanId(value, field = "id") {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : String(value ?? "").trim();
  // eslint-disable-next-line no-control-regex -- reject path separators and control characters in upstream identifiers
  if (!text || text.length > 200 || /[\s/\\?#\u0000-\u001f\u007f]/.test(text)) {
    throw new HttpError(400, "evimed_evidence_cards_invalid_input", `Invalid evidence card ${field}.`);
  }
  return text;
}

/** @param {any} config @param {string} relativePath */
export function evidenceCardsEndpoint(config, relativePath) {
  let base;
  try { base = new URL(String(config.evimedEvidenceFactoryApiBaseUrl ?? "")); } catch { /* Unconfigured is unavailable. */ }
  if (!base || !["https:", "http:"].includes(base.protocol) || base.username || base.password || base.search || base.hash
    || (config.production && base.protocol !== "https:")) {
    throw new HttpError(503, "evimed_evidence_factory_unavailable", "证据卡片生成服务暂未配置。");
  }
  base.pathname = `${base.pathname.replace(/\/+$/, "")}/`;
  return new URL(relativePath.replace(/^\/+/, ""), base);
}

/** Rewrite upstream `/api/card/asset?path=...` links to same-origin control-plane proxy URLs.
 * @param {any} value @returns {any} */
export function rewriteEvidenceCardAssetUrls(value) {
  if (Array.isArray(value)) return value.map(rewriteEvidenceCardAssetUrls);
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return value;
    try {
      const parsed = new URL(trimmed, "https://evimed.local");
      if (["http:", "https:"].includes(parsed.protocol) && /\/api\/card\/asset$/i.test(parsed.pathname) && parsed.searchParams.has("path")) {
        const assetPath = parsed.searchParams.get("path") ?? "";
        if (assetPath.trim()) {
          return `/api/evimed-evidence-cards/asset?path=${encodeURIComponent(assetPath)}`;
        }
      }
    } catch { /* Non-URL strings remain untouched. */ }
    return value;
  }
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, rewriteEvidenceCardAssetUrls(child)]));
}

/** Issue references only for first-party detail links actually returned in card prose.
 * @param {any} account @param {any} session @param {any} value @returns {any} */
export function linkCardMarkdownSources(account, session, value) {
  if (Array.isArray(value)) return value.map(item => linkCardMarkdownSources(account, session, item));
  if (!isObject(value)) return value;
  const result = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, linkCardMarkdownSources(account, session, item)]));
  const urls = new Set();
  for (const key of ["markdown", "knowledge_markdown", "wechat", "xiaohongshu", "baijiahao", "toutiao", "zsxq", "zhihu"]) {
    if (typeof value[key] !== "string") continue;
    // Markdown destinations are bounded by whitespace or closing parenthesis. Legacy links use URL-encoded query values.
    for (const match of value[key].matchAll(/\]\((<?[^\s)>]+>?)\)/g)) {
      if (urls.size >= 512) break;
      const raw = match[1].replace(/^<|>$/g, "");
      if (raw.length > 4096 || (!/^https?:\/\//i.test(raw) && !/^\/(?!\/)/.test(raw))) continue;
      try {
        const url = new URL(raw, "https://www.evimed.com");
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
          || !['evimed.com', 'www.evimed.com', 'second.evimed.com'].includes(url.hostname)
          || !['/details', '/literature-details', '/guide-details', '/drug-details'].includes(url.pathname)) continue;
        urls.add(raw);
      } catch { /* Invalid source links remain unchanged. */ }
    }
  }
  if (urls.size) {
    const linked = linkReferences(account, session, { references: [...urls].map(url => ({ url })) });
    result.sourceLinks = linked.references.filter(row => row.detailRef).map(({ url, searchCategory, detailRef }) => ({ url, searchCategory, detailRef }));
  }
  return result;
}

export const EVIMED_EVIDENCE_CARD_OPERATIONS = Object.freeze([
  "submit",
  "running-tasks",
  "stop-task",
  "task-status",
  "trace-task",
  "list-task",
  "card-task",
  "regenerate",
]);

/**
 * Control-plane proxy for the Python evidence-card generation service (`evimed-web` geoCard contract).
 * Holds the upstream base URL and account credential on the server; never exposes upstream origins to the browser.
 */
export class EvimedEvidenceCardsService {
  /** @param {import('./evimedSearchService.mjs').EvimedSearchService} account */
  constructor(account) {
    this.account = account;
  }

  /** @param {any} req @param {any} res */
  async #session(req, res) {
    return this.account.session(req, res);
  }

  /** @param {any} req @param {any} res @param {any} session @param {{ method: "GET" | "POST", path: string, body?: Record<string, any> }} request */
  async #callJson(req, res, session, request) {
    const url = evidenceCardsEndpoint(this.account.config, request.path);
    await this.account.confirmSession(req, res, session);
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const timeout = () => new HttpError(504, "evimed_evidence_factory_timeout", "证据卡片服务响应超时，请稍后重试。");
    const failed = () => new HttpError(502, "evimed_evidence_factory_failed", "证据卡片服务暂时不可用，请稍后重试。");
    /** @type {Record<string, string>} */
    const headers = {
      accept: "application/json",
      client: "pc",
      token: session.credential,
    };
    const staticKey = String(this.account.config.geoContentApiKey ?? process.env.OPEN_SCIENCE_GEO_CONTENT_API_KEY ?? "").trim();
    if (staticKey) headers.authorization = `Bearer ${staticKey}`;
    if (request.method === "POST") headers["content-type"] = "application/json";

    let response;
    try {
      response = await this.account.fetch(url, {
        method: request.method,
        redirect: "error",
        signal,
        headers,
        ...(request.method === "POST" ? { body: JSON.stringify(request.body ?? {}) } : {}),
      });
    } catch {
      throw signal.aborted ? timeout() : failed();
    }

    const expired = async () => {
      await this.account.confirmSession(req, res, session);
      await this.account.store.clearEvimedSearchCredential(req);
      throw new HttpError(403, "evimed_search_credential_expired", "登录授权已失效，请重新登录。");
    };
    if (response.status === 401) return expired();
    if (response.status === 403) throw new HttpError(403, "evimed_search_forbidden", "当前账号暂无证据卡片制作权限。");
    if (response.status === 429) throw new HttpError(429, "evimed_search_rate_limited", "请求过于频繁，请稍后重试。");
    if (!response.ok) throw failed();

    let payload;
    try {
      const chunks = [];
      let length = 0;
      for await (const chunk of response.body ?? []) {
        length += chunk.length;
        if (length > MAX_JSON_RESPONSE_BYTES) throw failed();
        chunks.push(Buffer.from(chunk));
      }
      payload = !length && [202, 204].includes(response.status)
        ? { code: 200, status: "success", data: {} }
        : JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw signal.aborted ? timeout() : failed();
    }

    if (isObject(payload) && String(payload.code) === "401") return expired();
    if (isObject(payload) && String(payload.code) === "403") {
      throw new HttpError(403, "evimed_search_forbidden", "当前账号暂无证据卡片制作权限。");
    }
    await this.account.confirmSession(req, res, session);
    return safeEvidenceZoneResponse(payload, session.credential);
  }

  /** @param {any} req @param {any} res @param {string} operation @param {Record<string, any>} body */
  async execute(req, res, operation, body) {
    if (!isObject(body)) throw new HttpError(400, "evimed_evidence_cards_invalid_input", "Invalid evidence card payload.");
    const session = await this.#session(req, res);
    switch (operation) {
      case "submit": {
        const keyword = cleanText(body.keyword, 120);
        const taskId = body.task_id != null && String(body.task_id).trim() !== "" ? cleanId(body.task_id, "task_id") : undefined;
        const topicId = body.topic_id != null && String(body.topic_id).trim() !== "" ? cleanText(body.topic_id, 120) : undefined;
        return this.#callJson(req, res, session, {
          method: "POST",
          path: "search/submit",
          body: { keyword, ...(taskId ? { task_id: taskId } : {}), ...(topicId ? { topic_id: topicId } : {}) },
        });
      }
      case "running-tasks":
        return this.#callJson(req, res, session, { method: "GET", path: "running-tasks" });
      case "stop-task": {
        const taskId = cleanId(body.task_id, "task_id");
        return this.#callJson(req, res, session, { method: "POST", path: "stop-task", body: { task_id: taskId } });
      }
      case "task-status": {
        const taskId = cleanId(body.task_id, "task_id");
        return this.#callJson(req, res, session, { method: "GET", path: `task-status/${encodeURIComponent(taskId)}` });
      }
      case "trace-task": {
        const taskId = cleanId(body.task_id, "task_id");
        return this.#callJson(req, res, session, { method: "GET", path: `trace-task/${encodeURIComponent(taskId)}` });
      }
      case "list-task": {
        const taskId = cleanId(body.task_id, "task_id");
        return this.#callJson(req, res, session, { method: "GET", path: `list-task/${encodeURIComponent(taskId)}` });
      }
      case "card-task": {
        const cardId = cleanId(body.card_id, "card_id");
        const payload = await this.#callJson(req, res, session, { method: "GET", path: `card-task/${encodeURIComponent(cardId)}` });
        return rewriteEvidenceCardAssetUrls(linkCardMarkdownSources(this.account, session, linkReferences(this.account, session, payload)));
      }
      case "regenerate": {
        const cardId = cleanId(body.card_id, "card_id");
        const evidenceFocus = cleanText(body.evidence_focus, 300);
        return this.#callJson(req, res, session, {
          method: "POST",
          path: "process-batch",
          body: { card_id: cardId, evidence_focus: evidenceFocus },
        });
      }
      default:
        throw new HttpError(404, "not_found", "The evidence cards route was not found.");
    }
  }

  /** @param {any} req @param {any} res @param {string} assetPath */
  async asset(req, res, assetPath) {
    const cleanPath = cleanText(assetPath, 1024);
    const session = await this.#session(req, res);
    const url = evidenceCardsEndpoint(this.account.config, "card/asset");
    url.searchParams.set("path", cleanPath);
    await this.account.confirmSession(req, res, session);
    const signal = AbortSignal.timeout(ASSET_TIMEOUT_MS);
    /** @type {Record<string, string>} */
    const headers = { accept: "image/*", client: "pc", token: session.credential };
    const staticKey = String(this.account.config.geoContentApiKey ?? process.env.OPEN_SCIENCE_GEO_CONTENT_API_KEY ?? "").trim();
    if (staticKey) headers.authorization = `Bearer ${staticKey}`;
    let response;
    try {
      response = await this.account.fetch(url, { method: "GET", redirect: "error", signal, headers });
    } catch {
      throw new HttpError(signal.aborted ? 504 : 502, "evimed_evidence_factory_failed", "卡片图片加载失败。");
    }
    if (!response.ok) throw new HttpError(response.status === 404 ? 404 : 502, "evimed_evidence_factory_failed", "卡片图片加载失败。");
    const rawType = String(response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const type = ALLOWED_IMAGE_TYPES.has(rawType) ? rawType : "image/png";
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body ?? []) {
      length += chunk.length;
      if (length > MAX_ASSET_BYTES) throw new HttpError(502, "evimed_evidence_factory_failed", "卡片图片超出大小限制。");
      chunks.push(Buffer.from(chunk));
    }
    await this.account.confirmSession(req, res, session);
    return { type, body: Buffer.concat(chunks) };
  }
}
