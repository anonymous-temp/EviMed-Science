/**
 * Internal cross-system deduplication check endpoint for the legacy Java service.
 * Route: `POST /internal/evidence-zone/check-duplicate`
 *
 * Protected by a static Bearer token (`OPEN_SCIENCE_EVIDENCE_ZONE_SYNC_INTERNAL_TOKEN`).
 * Returns 404 when unconfigured so the endpoint stays invisible unless explicitly enabled.
 *
 * @module evidenceZoneDedupRoutes
 */

import { timingSafeEqual } from "node:crypto";
import { HttpError, readJson, sendJson } from "./security.mjs";

export const EVIDENCE_ZONE_DEDUP_INTERNAL_PATH = "/internal/evidence-zone/check-duplicate";

/** @param {string} expected @param {string} supplied */
function tokenMatches(expected, supplied) {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(supplied, "utf8");
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

/**
 * @param {{
 *   dedup: ReturnType<import("./evidenceZoneDedup.mjs").createEvidenceZoneDedup> | null,
 *   token?: string,
 *   maxJsonBytes?: number,
 * }} options
 */
export function createEvidenceZoneDedupRoutes({ dedup, token = "", maxJsonBytes = 64 * 1024 }) {
  const expectedToken = typeof token === "string" ? token.trim() : "";
  return async (/** @type {any} */ req, /** @type {any} */ res) => {
    const url = new URL(req.url ?? "/", "http://evimed.local");
    if (url.pathname !== EVIDENCE_ZONE_DEDUP_INTERNAL_PATH) return false;
    res.setHeader("Cache-Control", "private, no-store");
    if (!dedup || !expectedToken) {
      throw new HttpError(404, "not_found", "Internal evidence zone deduplication is not enabled.");
    }
    if ((req.method ?? "GET") !== "POST") {
      throw new HttpError(405, "method_not_allowed", "Use POST for duplicate checks.");
    }
    const authHeader = String(req.headers?.authorization ?? "");
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);
    if (!match || !tokenMatches(expectedToken, match[1].trim())) {
      throw new HttpError(401, "unauthorized", "Invalid internal deduplication token.");
    }
    const body = await readJson(req, Math.min(maxJsonBytes, 64 * 1024));
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.title !== "string" || !body.title.trim()) {
      throw new HttpError(400, "evidence_invalid", "A non-empty title is required.");
    }
    const result = await dedup.check({
      title: body.title,
      keywords: Array.isArray(body.keywords) ? body.keywords : [],
      excludePgZoneId: typeof body.excludePgZoneId === "string" ? body.excludePgZoneId : null,
      excludeMysqlTopicId: body.excludeMysqlTopicId ?? null,
    });
    sendJson(res, 200, { data: result }, { "Cache-Control": "private, no-store" });
    return true;
  };
}
