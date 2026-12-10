import { HttpError, readJson, sendJson } from "./security.mjs";
import { evimedSearchFailureDetail } from "./evimedSearchService.mjs";
import { EVIMED_EVIDENCE_CARD_OPERATIONS } from "./evimedEvidenceCardsService.mjs";

export const EVIMED_EVIDENCE_CARDS_PATH = "/api/evimed-evidence-cards";

/**
 * Authenticated control-plane routes for the Evidence Card creation & live-tracking workflow.
 * @param {{ store: any, service: import('./evimedEvidenceCardsService.mjs').EvimedEvidenceCardsService, maxJsonBytes: number, audit?: (action: string, status: string, details: Record<string, any>) => Promise<any> }} dependencies
 */
export function createEvimedEvidenceCardsRoutes({ store, service, maxJsonBytes, audit }) {
  return async (/** @type {any} */ req, /** @type {any} */ res) => {
    const url = new URL(req.url ?? "/", "http://evimed.local");
    if (url.pathname !== EVIMED_EVIDENCE_CARDS_PATH && !url.pathname.startsWith(`${EVIMED_EVIDENCE_CARDS_PATH}/`)) return false;
    const operation = url.pathname.slice(EVIMED_EVIDENCE_CARDS_PATH.length + 1);
    if (operation === "asset") {
      if (req.method !== "GET") throw new HttpError(405, "method_not_allowed", "Evidence card assets require GET.");
      const assetPath = url.searchParams.get("path") ?? "";
      if (!assetPath.trim()) throw new HttpError(400, "evimed_evidence_cards_invalid_input", "Missing asset path.");
      await store.ensureSessionUser(req, res, { allowDevAuth: false });
      const image = await service.asset(req, res, assetPath);
      res.setHeader("Cache-Control", "private, max-age=300");
      res.setHeader("Content-Type", image.type);
      res.setHeader("Content-Length", image.body.length);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
      res.end(image.body);
      return true;
    }
    res.setHeader("Cache-Control", "no-store");
    if (!EVIMED_EVIDENCE_CARD_OPERATIONS.includes(operation) || url.search) {
      throw new HttpError(404, "not_found", "The evidence cards route was not found.");
    }
    if (req.method !== "POST") throw new HttpError(405, "method_not_allowed", "Evidence card operations require POST.");
    if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers["content-type"] ?? ""))) {
      throw new HttpError(400, "invalid_json", "Evidence card operations require JSON.");
    }
    await store.ensureSessionUser(req, res, { allowDevAuth: false });
    await store.assertCsrf(req, url.pathname);
    const body = await readJson(req, Math.min(maxJsonBytes, 64 * 1024));
    try {
      sendJson(res, 200, { data: await service.execute(req, res, operation, body) });
    } catch (error) {
      const detail = evimedSearchFailureDetail(error);
      await audit?.(`evimed_evidence_cards.${operation}`, "failed", {
        code: error instanceof HttpError ? error.code : "internal_error",
        ...(detail ? { detail } : {}),
      });
      throw error;
    }
    return true;
  };
}
