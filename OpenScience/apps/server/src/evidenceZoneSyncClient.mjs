/**
 * Official service-account HTTP client for invoking the legacy Java `topic/create` API from the
 * background evidence-zone sync worker (where no browser session cookie exists).
 *
 * Strictly enforces the legacy API's pre-write gates (`topic/auth`, `sensitive/text`, `sensitive/img`)
 * and separates safe pre-write rejections (`retryable`) from uncertain post-send failures (`uncertain`)
 * so the worker never replays a non-idempotent legacy creation blindly.
 *
 * @module evidenceZoneSyncClient
 */

import { readFileSync } from "node:fs";
import { readEvidenceZoneSyncAccountSecret, validateEvidenceZoneSyncAccountConfig } from "./config.mjs";
import { sanitizeLegacyTopicTitle } from "./evidenceZoneDedup.mjs";
import { normalizeEvidenceZoneLogoUrl } from "./evimedEvidenceZoneMedia.mjs";
import { normalizeMysqlTopicId } from "./evidenceZoneSyncStore.mjs";
import { nodeWebTransport, validatedWebUrl } from "./webReadNetwork.mjs";

const ROOT = "news-api/evidenceWindowController/";
const DEFAULT_GENERATE_PIC_PATH = "news-api/knowledge-card/createPicture";
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_CREATE_PIC_TIMEOUT_MS = 40_000;
const DEFAULT_CREATE_TOPIC_TIMEOUT_MS = 60_000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const CREATION_FIELDS = ["institution", "jobTitle", "office", "school", "major", "unit", "dept", "teamField", "teamHonor"];

// Minimal valid 1x1 solid-color PNG fallback when no custom defaultImagePath is configured.
const DEFAULT_ZONE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** @param {unknown} value @returns {value is Record<string, any>} */
const isObject = (value) => Boolean(value && typeof value === "object" && !Array.isArray(value));

/**
 * Inspect PNG/JPEG magic bytes so uploaded multipart blobs always carry an accurate MIME type and filename.
 * @param {Buffer} bytes
 * @returns {"image/png" | "image/jpeg" | null}
 */
function detectImageMime(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 8) return null;
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  return null;
}

/**
 * Parse the 512x512 image URL returned by `news-api/knowledge-card/createPicture`
 * (supports plain-text URL responses as well as JSON envelopes `{ data: url }` / `{ data: { url } }`).
 * @param {string} rawText
 * @returns {string | null}
 */
function extractPictureUrl(rawText) {
  let candidate = String(rawText ?? "").trim();
  if (!candidate) return null;
  if (candidate.startsWith("{")) {
    try {
      const parsed = JSON.parse(candidate);
      if (isObject(parsed)) {
        const inner = isObject(parsed.data) ? (parsed.data.url ?? parsed.data.imageUrl) : parsed.data;
        candidate = String(inner ?? parsed.url ?? "").trim();
      }
    } catch { return null; }
  }
  candidate = candidate.replace(/^"+|"+$/g, "").trim();
  try {
    const parsed = new URL(candidate);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export class EvidenceZoneSyncApiError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ retryable?: boolean, uncertain?: boolean }} [options]
   */
  constructor(code, message, { retryable = false, uncertain = false } = {}) {
    super(message);
    this.name = "EvidenceZoneSyncApiError";
    this.code = code;
    this.retryable = retryable;
    this.uncertain = uncertain;
  }
}

/** @param {{ bytes: Uint8Array, mime: "image/png" | "image/jpeg" }} img */
function toImageBlob(img) {
  return new Blob([new Uint8Array(img.bytes)], { type: img.mime });
}

/** @param {string} baseUrl */
function normalizeBaseUrl(baseUrl) {
  const trimmed = String(baseUrl || "").trim();
  if (!trimmed) return "";
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

/**
 * Create a legacy Java zone-creation client from config (0600 credentials file) or injected credentials (tests).
 *
 * @param {{
 *   config?: {
 *     evidenceZoneSyncAccountFile?: string,
 *     evidenceZoneSyncApiBaseUrl?: string,
 *     evidenceZoneSyncToken?: string,
 *     evidenceZoneSyncLoginUrl?: string,
 *     evidenceZoneSyncUsername?: string,
 *     evidenceZoneSyncPassword?: string,
 *     evidenceZoneSyncDefaultImagePath?: string,
 *     evidenceZoneSyncGeneratePictureUrl?: string,
 *     evidenceZoneSyncGeneratePicture?: boolean,
 *     evimedAccountApiBaseUrl?: string,
 *   },
 *   credentials?: { apiBaseUrl?: string, token?: string, loginUrl?: string, username?: string, password?: string, defaultImagePath?: string, generatePictureUrl?: string, generatePicture?: boolean } | null,
 *   fetchImpl?: typeof fetch,
 *   imageTransport?: import('./webReadNetwork.mjs').WebTransport,
 *   timeoutMs?: number,
 * }} options
 */
export function createEvidenceZoneSyncClient({
  config = {},
  credentials = null,
  fetchImpl = globalThis.fetch,
  imageTransport = nodeWebTransport(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  /** @type {{ apiBaseUrl: string, token: string, loginUrl: string, username: string, password: string, defaultImagePath: string, generatePictureUrl: string, generatePicture: boolean } | null} */
  let resolved = null;
  /** @type {string | null} */
  let loadError = null;

  if (credentials) {
    resolved = {
      apiBaseUrl: normalizeBaseUrl(credentials.apiBaseUrl || config.evimedAccountApiBaseUrl || ""),
      token: String(credentials.token ?? "").trim(),
      loginUrl: String(credentials.loginUrl ?? "").trim(),
      username: String(credentials.username ?? "").trim(),
      password: String(credentials.password ?? ""),
      defaultImagePath: String(credentials.defaultImagePath ?? "").trim(),
      generatePictureUrl: String(credentials.generatePictureUrl ?? "").trim(),
      generatePicture: credentials.generatePicture !== false,
    };
  } else if (config.evidenceZoneSyncAccountFile) {
    const loaded = readEvidenceZoneSyncAccountSecret(config.evidenceZoneSyncAccountFile);
    if (loaded.value) {
      resolved = {
        ...loaded.value,
        apiBaseUrl: normalizeBaseUrl(loaded.value.apiBaseUrl || config.evimedAccountApiBaseUrl || ""),
      };
    } else {
      loadError = loaded.error;
    }
  } else if (config.evidenceZoneSyncToken || config.evidenceZoneSyncLoginUrl || config.evidenceZoneSyncUsername || config.evidenceZoneSyncPassword) {
    const loaded = validateEvidenceZoneSyncAccountConfig({
      apiBaseUrl: config.evidenceZoneSyncApiBaseUrl || config.evimedAccountApiBaseUrl || "",
      token: config.evidenceZoneSyncToken,
      loginUrl: config.evidenceZoneSyncLoginUrl,
      username: config.evidenceZoneSyncUsername,
      password: config.evidenceZoneSyncPassword,
      defaultImagePath: config.evidenceZoneSyncDefaultImagePath,
      generatePictureUrl: config.evidenceZoneSyncGeneratePictureUrl,
      generatePicture: config.evidenceZoneSyncGeneratePicture,
    });
    if (loaded.value) {
      resolved = {
        ...loaded.value,
        apiBaseUrl: normalizeBaseUrl(loaded.value.apiBaseUrl || config.evimedAccountApiBaseUrl || ""),
      };
    } else {
      loadError = loaded.error;
    }
  }

  if (!resolved || !resolved.apiBaseUrl) {
    return {
      configured: false,
      error: loadError ?? (resolved ? "evidence_zone_sync_api_base_missing" : null),
      createLegacyTopic: async () => {
        throw new EvidenceZoneSyncApiError("evidence_zone_sync_unconfigured", "Legacy Java sync client is not configured.", { retryable: false });
      },
    };
  }

  const creds = resolved;
  let cachedToken = creds.token;
  /** @type {{ bytes: Buffer, mime: "image/png" | "image/jpeg" }} */
  let defaultImage = { bytes: DEFAULT_ZONE_PNG, mime: "image/png" };
  /** @type {Promise<typeof defaultImage> | undefined} */
  let defaultImageRequest;
  if (creds.defaultImagePath && !/^https?:\/\//i.test(creds.defaultImagePath)) {
    try {
      const fileBytes = readFileSync(creds.defaultImagePath);
      const mime = detectImageMime(fileBytes);
      if (mime && fileBytes.length > 0 && fileBytes.length <= MAX_IMAGE_BYTES) {
        defaultImage = { bytes: fileBytes, mime };
      }
    } catch { /* fall back to embedded PNG */ }
  }

  /** @param {string} rawUrl @returns {Promise<{ bytes: Buffer, mime: "image/png" | "image/jpeg" } | null>} */
  async function downloadImage(rawUrl) {
    try {
      const response = await imageTransport({
        url: validatedWebUrl(rawUrl),
        headers: { accept: "image/jpeg, image/png" },
        maxBytes: MAX_IMAGE_BYTES,
        signal: AbortSignal.timeout(Math.min(timeoutMs, 20_000)),
      });
      if (response.status !== 200 || !response.body.length || response.body.length > MAX_IMAGE_BYTES) return null;
      const mime = detectImageMime(response.body);
      return mime ? { bytes: response.body, mime } : null;
    } catch {
      return null;
    }
  }

  /** @returns {Promise<string>} */
  async function login() {
    if (!creds.loginUrl) {
      if (cachedToken) return cachedToken;
      throw new EvidenceZoneSyncApiError("evidence_zone_sync_auth_missing", "No service account token or loginUrl configured.", { retryable: false });
    }
    let response;
    try {
      response = await fetchImpl(creds.loginUrl, {
        method: "POST",
        headers: { accept: "application/json", client: "pc", "content-type": "application/json" },
        body: JSON.stringify({ username: creds.username, password: creds.password }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new EvidenceZoneSyncApiError("evidence_zone_sync_login_unreachable", "Failed to reach legacy login endpoint.", { retryable: true });
    }
    if (!response.ok) {
      throw new EvidenceZoneSyncApiError("evidence_zone_sync_login_failed", `Legacy login HTTP ${response.status}.`, { retryable: response.status >= 500 });
    }
    const json = await response.json().catch(() => null);
    const token = isObject(json)
      ? String((isObject(json.data) ? (json.data.token ?? json.data.access_token ?? json.data.accessToken) : json.data) ?? json.token ?? "").trim()
      : "";
    if (!token) {
      throw new EvidenceZoneSyncApiError("evidence_zone_sync_login_invalid", "Legacy login response did not contain a token.", { retryable: false });
    }
    cachedToken = token;
    return token;
  }

  /**
   * @param {string} path
   * @param {Record<string, any>} params
   * @param {{ method?: "GET" | "POST", encoding?: "json" | "multipart" | "query", uncertainOnTransport?: boolean, requestTimeoutMs?: number }} [options]
   */
  async function callApi(path, params, { method = "GET", encoding = "json", uncertainOnTransport = false, requestTimeoutMs = timeoutMs } = {}) {
    const attempt = async (/** @type {string} */ token) => {
      const url = new URL(path, creds.apiBaseUrl);
      if (method === "GET" || encoding === "query") {
        for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
      }
      /** @type {FormData | string | undefined} */
      let body;
      if (method !== "GET" && encoding !== "query") {
        if (encoding === "multipart") {
          const form = new FormData();
          for (const [k, v] of Object.entries(params)) {
            if (v instanceof Blob) {
              const filename = v.type === "image/jpeg" ? "cover_image.jpg" : "cover_image.png";
              form.append(k, v, filename);
            } else {
              form.append(k, String(v));
            }
          }
          body = form;
        } else {
          body = JSON.stringify(params);
        }
      }
      /** @type {Record<string, string>} */
      const headers = { accept: "application/json", client: "pc", token };
      if (method !== "GET" && encoding === "json") headers["content-type"] = "application/json";
      let response;
      try {
        response = await fetchImpl(url, {
          method,
          headers,
          ...(body !== undefined ? { body } : {}),
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
      } catch {
        throw new EvidenceZoneSyncApiError(
          "evidence_zone_sync_upstream_timeout",
          `Legacy API request to ${path} failed or timed out.`,
          { retryable: !uncertainOnTransport, uncertain: uncertainOnTransport },
        );
      }
      if (response.status === 401) return { unauthorized: true, data: null };
      if (!response.ok) {
        const rawBody = await response.text().catch(() => "");
        const safeSnippet = rawBody
          .replace(/\s+/g, " ")
          .replace(/(?:token|password|secret)["'\s:=]+[^\s"',}]+/gi, "[redacted]")
          .trim()
          .slice(0, 240);
        if (safeSnippet) {
          process.stderr.write(`evidence zone sync: ${path} HTTP ${response.status}: ${safeSnippet}\n`);
        }
        throw new EvidenceZoneSyncApiError(
          `evidence_zone_sync_http_${response.status}`,
          `Legacy API ${path} returned HTTP ${response.status}.`,
          { retryable: !uncertainOnTransport && response.status >= 500, uncertain: uncertainOnTransport },
        );
      }
      const answer = await response.json().catch(() => null);
      if (!isObject(answer)) {
        throw new EvidenceZoneSyncApiError(
          "evidence_zone_sync_invalid_response",
          `Legacy API ${path} returned non-JSON response.`,
          { retryable: !uncertainOnTransport, uncertain: uncertainOnTransport },
        );
      }
      if (String(answer.code) === "401") return { unauthorized: true, data: null };
      const accepted = answer.code === undefined || ["0", "200"].includes(String(answer.code));
      if (!accepted || answer.success === false) {
        throw new EvidenceZoneSyncApiError(
          "evidence_zone_sync_upstream_refused",
          String(answer.msg ?? answer.message ?? `Legacy API ${path} refused request.`).slice(0, 300),
          { retryable: false, uncertain: uncertainOnTransport },
        );
      }
      return { unauthorized: false, data: answer.data };
    };

    let token = cachedToken || (await login());
    let result = await attempt(token);
    if (result.unauthorized && creds.loginUrl) {
      cachedToken = "";
      token = await login();
      result = await attempt(token);
    }
    if (result.unauthorized) {
      throw new EvidenceZoneSyncApiError("evidence_zone_sync_unauthorized", "Legacy service account token rejected.", { retryable: false });
    }
    return result.data;
  }

  /**
   * Best-effort AI cover generation via legacy `GET news-api/knowledge-card/createPicture?title=...`.
   * Returns validated PNG/JPEG bytes so `topic/create` can persist the image to OSS automatically,
   * or `null` on any failure so the caller falls back cleanly to `defaultImage`.
   *
   * @param {string} rawTitle
   * @returns {Promise<{ bytes: Buffer, mime: "image/png" | "image/jpeg" } | null>}
   */
  async function generateCoverImage(rawTitle) {
    if (!creds.generatePicture) return null;
    const cleanTitle = String(rawTitle ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 60);
    if (!cleanTitle) return null;
    try {
      const picUrl = creds.generatePictureUrl
        ? new URL(creds.generatePictureUrl)
        : new URL(DEFAULT_GENERATE_PIC_PATH, creds.apiBaseUrl);
      picUrl.searchParams.set("title", cleanTitle);
      /** @type {Record<string, string>} */
      const headers = { accept: "text/plain, application/json", client: "pc" };
      if (cachedToken) headers.token = cachedToken;
      const genRes = await fetchImpl(picUrl, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(Math.max(timeoutMs, DEFAULT_CREATE_PIC_TIMEOUT_MS)),
      });
      if (!genRes.ok) return null;
      const imageUrl = extractPictureUrl(await genRes.text());
      if (!imageUrl) return null;
      return await downloadImage(imageUrl);
    } catch {
      return null;
    }
  }

  /**
   * Create a public legacy evidence topic via Java API (`type=2, isPub=0`) using the official service account.
   *
   * @param {{ title: string, describe?: string }} input
   * @returns {Promise<{ mysqlTopicId: string, mysqlTitle: string, logoUrl?: string }>}
   */
  async function createLegacyTopic({ title, describe = "" }) {
    const legacyTitle = sanitizeLegacyTopicTitle(title);
    if (!legacyTitle) {
      throw new EvidenceZoneSyncApiError("evidence_zone_sync_invalid_title", "Title cannot be sanitized into a valid legacy topic name.", { retryable: false });
    }
    const cleanDescribe = String(describe || title || "").normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 500) || legacyTitle;

    // 1. Pre-write permission gate (safe to retry on transient error).
    const perm = await callApi(`${ROOT}topic/auth`, {}, { method: "GET", encoding: "query" });
    if (perm !== 1 && perm !== "1") {
      throw new EvidenceZoneSyncApiError("evidence_zone_sync_forbidden", "Official service account lacks legacy topic/create permission.", { retryable: false });
    }

    // 2. Pre-write text moderation gate.
    const textCheck = await callApi("news-api/sensitive/text", { text: `${legacyTitle}\n${cleanDescribe}` }, { method: "GET", encoding: "query" });
    if (!isObject(textCheck) || typeof textCheck.outcome !== "boolean") {
      throw new EvidenceZoneSyncApiError("evidence_zone_sync_moderation_unavailable", "Text moderation returned unexpected shape.", { retryable: true });
    }
    if (!textCheck.outcome) {
      throw new EvidenceZoneSyncApiError("evidence_zone_sync_content_rejected", "Legacy text moderation rejected title or description.", { retryable: false });
    }

    // 3. Cover image resolution & pre-write image moderation gate:
    //    try `createPicture?title=...` first; if unavailable or rejected by moderation, fall back to `defaultImage`.
    const generatedImage = await generateCoverImage(title);
    let chosenImage = defaultImage;
    let imageApproved = false;
    if (generatedImage) {
      try {
        const genCheck = await callApi("news-api/sensitive/img", {
          img: toImageBlob(generatedImage),
        }, { method: "POST", encoding: "multipart" });
        if (isObject(genCheck) && genCheck.msg === "合规") {
          chosenImage = generatedImage;
          imageApproved = true;
        }
      } catch { /* fall back to defaultImage */ }
    }
    if (!imageApproved) {
      if (!defaultImageRequest && /^https?:\/\//i.test(creds.defaultImagePath)) {
        defaultImageRequest = downloadImage(creds.defaultImagePath).then(image => {
          if (!image) defaultImageRequest = undefined;
          return image ?? defaultImage;
        });
      }
      const fallbackImage = await defaultImageRequest ?? defaultImage;
      const imgCheck = await callApi("news-api/sensitive/img", {
        img: toImageBlob(fallbackImage),
      }, { method: "POST", encoding: "multipart" });
      if (!isObject(imgCheck) || imgCheck.msg !== "合规") {
        throw new EvidenceZoneSyncApiError("evidence_zone_sync_image_rejected", "Legacy image moderation rejected default zone icon.", { retryable: false });
      }
      chosenImage = fallbackImage;
    }

    // 4. Non-idempotent legacy create call: Java persists the uploaded `image` to OSS and stores its path in MySQL.
    /** @type {Record<string, any>} */
    const payload = {
      title: legacyTitle,
      describe: cleanDescribe,
      type: 2,
      isPub: 0,
      publishAuth: 0,
      cardCorrelation: 0,
      users: "",
      image: toImageBlob(chosenImage),
    };
    for (const field of CREATION_FIELDS) payload[field] = "";

    const created = await callApi(`${ROOT}topic/create`, payload, {
      method: "POST",
      encoding: "multipart",
      uncertainOnTransport: true,
      requestTimeoutMs: Math.max(timeoutMs, DEFAULT_CREATE_TOPIC_TIMEOUT_MS),
    });
    const mysqlTopicId = normalizeMysqlTopicId(isObject(created) ? created.id : created);
    if (!mysqlTopicId) {
      throw new EvidenceZoneSyncApiError("evidence_zone_sync_unknown_id", "Legacy topic/create did not return a valid topic id.", { retryable: false, uncertain: true });
    }
    const logoUrl = normalizeEvidenceZoneLogoUrl(isObject(created) ? created.logo : "");
    return { mysqlTopicId, mysqlTitle: legacyTitle, ...(logoUrl ? { logoUrl } : {}) };
  }

  return {
    configured: true,
    error: null,
    createLegacyTopic,
  };
}
