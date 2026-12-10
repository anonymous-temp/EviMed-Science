import { HttpError } from "./security.mjs";
import { openEvimedSearchReference, sealEvimedSearchReference } from "./evimedSessionCredentials.mjs";
import { headerValue, nodeWebTransport, validatedWebUrl } from "./webReadNetwork.mjs";

const REFERENCE_CATEGORY = "evidence-zone-logo";
const MAX_BYTES = 8 * 1024 * 1024;
const LOGO_PATH = /^\/(?:user\/evidence|oss\/knowledge\/evidence)\/logo\/[a-zA-Z0-9_-]+\.(?:png|jpe?g|gif|webp)$/;
const RASTER_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const DEFAULT_LOGO = "https://image.evimed.com/oss/knowledge/evidence/logo/logo.png";

/** Only the provider's two observed logo directories are readable, without URL credentials or queries. @param {unknown} value */
function logoUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "image.evimed.com" || url.search || url.hash || !LOGO_PATH.test(url.pathname)) return null;
    return validatedWebUrl(url);
  } catch { return null; }
}

/** Validate a stored legacy OSS evidence-zone logo URL against the same strict host/path whitelist. @param {unknown} value */
export function normalizeEvidenceZoneLogoUrl(value) {
  const parsed = logoUrl(value);
  return parsed ? parsed.href : "";
}

/** Fetch and validate a whitelisted OSS logo URL for same-origin proxying (no upstream credentials sent).
 * @param {unknown} rawUrl @param {{transport?:import('./webReadNetwork.mjs').WebTransport}} [options] */
export async function fetchValidatedEvidenceZoneLogo(rawUrl, { transport = nodeWebTransport() } = {}) {
  const url = logoUrl(rawUrl);
  if (!url) throw new HttpError(404, "not_found", "The evidence zone image was not found.");
  let response;
  try {
    response = await transport({ url, headers: { accept: "image/png, image/jpeg, image/gif, image/webp" }, maxBytes: MAX_BYTES, signal: AbortSignal.timeout(8_000) });
  } catch {
    throw new HttpError(502, "evimed_evidence_zone_invalid_response", "The evidence zone image could not be loaded.");
  }
  const declaredType = headerValue(response.headers, "content-type").split(";", 1)[0].trim().toLowerCase();
  const type = rasterType(response.body);
  if (response.status !== 200 || !response.body.length || response.body.length > MAX_BYTES || !RASTER_TYPES.has(declaredType) || !type) {
    throw new HttpError(502, "evimed_evidence_zone_invalid_response", "The evidence zone image is unavailable.");
  }
  return { body: response.body, type };
}

/** Add session-bound references only to records returned by the authenticated zone provider.
 * @param {any} config @param {any} session @param {any} value @returns {any} */
export function evidenceZoneLogoReferences(config, session, value) {
  if (Array.isArray(value)) return value.map(item => evidenceZoneLogoReferences(config, session, item));
  if (!value || typeof value !== "object") return value;
  // Provider-supplied references cannot grant our browser media route authority.
  const result = Object.fromEntries(Object.entries(value).filter(([key]) => key !== "logoRef")
    .map(([key, item]) => [key, evidenceZoneLogoReferences(config, session, item)]));
  const id = typeof value.id === "string" || typeof value.id === "number" ? String(value.id).trim() : "";
  const url = id && id.length <= 512 ? logoUrl(value.logo) : null;
  if (url) {
    const reference = sealEvimedSearchReference(config, session, REFERENCE_CATEGORY, { id, url: url.href });
    if (reference) result.logoRef = reference;
  }
  return result;
}

/** The provider sometimes labels JPEG bytes as PNG; serve the detected raster type. @param {Buffer} body */
function rasterType(body) {
  if (body.length >= 24 && body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && body.toString("ascii", 12, 16) === "IHDR") return "image/png";
  if (body.length >= 4 && body[0] === 255 && body[1] === 216 && body[2] === 255) return "image/jpeg";
  if (body.length >= 13 && ["GIF87a", "GIF89a"].includes(body.toString("ascii", 0, 6))) return "image/gif";
  if (body.length >= 16 && body.toString("ascii", 0, 4) === "RIFF" && body.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/** A logo reference belongs to this active account session; no credential is sent to the image host.
 * @param {import('./evimedSearchService.mjs').EvimedSearchService} account
 * @param {any} req @param {any} res @param {unknown} reference
 * @param {{transport?:import('./webReadNetwork.mjs').WebTransport}} [options] */
export async function readEvidenceZoneLogo(account, req, res, reference, { transport = nodeWebTransport() } = {}) {
  const session = await account.session(req, res);
  const parameters = openEvimedSearchReference(account.config, session, REFERENCE_CATEGORY, reference);
  const url = parameters?.id ? logoUrl(parameters.url) : null;
  if (!url) throw new HttpError(403, "evimed_search_reference_invalid", "The evidence zone image reference is invalid or expired.");
  await account.confirmSession(req, res, session);
  let response;
  try {
    response = await transport({ url, headers: { accept: "image/png, image/jpeg, image/gif, image/webp" }, maxBytes: MAX_BYTES, signal: AbortSignal.timeout(8_000) });
    if (response.status === 404) {
      const fallback = logoUrl(account.config.evidenceZoneSyncDefaultImagePath || DEFAULT_LOGO);
      if (fallback && fallback.href !== url.href) {
        response = await transport({ url: fallback, headers: { accept: "image/png, image/jpeg, image/gif, image/webp" }, maxBytes: MAX_BYTES, signal: AbortSignal.timeout(8_000) });
      }
    }
  } catch {
    throw new HttpError(502, "evimed_evidence_zone_invalid_response", "The evidence zone image could not be loaded.");
  }
  await account.confirmSession(req, res, session);
  const declaredType = headerValue(response.headers, "content-type").split(";", 1)[0].trim().toLowerCase();
  const type = rasterType(response.body);
  // The transport never follows redirects; a redirect, HTML/SVG response or oversized body is not an image.
  if (response.status !== 200 || !response.body.length || response.body.length > MAX_BYTES || !RASTER_TYPES.has(declaredType) || !type) {
    throw new HttpError(502, "evimed_evidence_zone_invalid_response", "The evidence zone image is unavailable.");
  }
  return { body: response.body, type };
}
