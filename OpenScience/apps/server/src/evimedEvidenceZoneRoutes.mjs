import { HttpError, readJson, sendJson } from "./security.mjs";
import { evimedSearchFailureDetail } from "./evimedSearchService.mjs";
import { EVIMED_EVIDENCE_ZONE_OPERATIONS } from "./evimedEvidenceZoneService.mjs";

export const EVIMED_EVIDENCE_ZONE_PATH = "/api/evimed-evidence-zone";

/** Browser operations use POST, including upstream GET mutations; session-bound images alone use GET.
 * @param {{store:any,service:import('./evimedEvidenceZoneService.mjs').EvimedEvidenceZoneService,maxJsonBytes:number,audit?:(action:string,status:string,details:Record<string,any>)=>Promise<any>}} dependencies */
export function createEvimedEvidenceZoneRoutes({ store, service, maxJsonBytes, audit }) {
  return async (/** @type {any} */ req, /** @type {any} */ res) => {
    const url = new URL(req.url ?? "/", "http://evimed.local");
    if (url.pathname !== EVIMED_EVIDENCE_ZONE_PATH && !url.pathname.startsWith(`${EVIMED_EVIDENCE_ZONE_PATH}/`)) return false;
    res.setHeader("Cache-Control", "no-store");
    const operation = url.pathname.slice(EVIMED_EVIDENCE_ZONE_PATH.length + 1);
    if (operation.startsWith("logo/")) {
      const reference = operation.slice("logo/".length);
      if (url.search || reference.length > 20_000 || !/^[A-Za-z0-9_-]+$/.test(reference)) throw new HttpError(404, "not_found", "The evidence zone image was not found.");
      if (req.method !== "GET") throw new HttpError(405, "method_not_allowed", "Evidence zone images require GET.");
      await store.ensureSessionUser(req, res, { allowDevAuth: false });
      const image = await service.logo(req, res, reference);
      res.setHeader("Content-Type", image.type);
      res.setHeader("Content-Length", image.body.length);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
      res.end(image.body);
      return true;
    }
    if (!EVIMED_EVIDENCE_ZONE_OPERATIONS.includes(operation) || url.search) throw new HttpError(404, "not_found", "The evidence zone route was not found.");
    if (req.method !== "POST") throw new HttpError(405, "method_not_allowed", "Evidence zone requests require POST.");
    if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers["content-type"] ?? ""))) throw new HttpError(400, "invalid_json", "Evidence zone requests require JSON.");
    await store.ensureSessionUser(req, res, { allowDevAuth: false });
    await store.assertCsrf(req, url.pathname);
    const limit = ["create", "image-moderation"].includes(operation) ? 7 * 1024 * 1024 : 128 * 1024;
    const body = await readJson(req, Math.min(maxJsonBytes, limit));
    try { sendJson(res, 200, { data: await service.execute(req, res, operation, body) }); }
    catch (error) {
      const detail = evimedSearchFailureDetail(error);
      await audit?.(`evimed_evidence_zone.${operation}`, "failed", { code: error instanceof HttpError ? error.code : "internal_error", ...(detail ? { detail } : {}) });
      throw error;
    }
    return true;
  };
}
