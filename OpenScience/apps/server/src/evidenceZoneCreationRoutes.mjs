import { HttpError, readJson, sendJson } from "./security.mjs";
import { evidenceZoneCreationId } from "./evidenceZoneCreation.mjs";

export const EVIDENCE_ZONE_CREATION_PATH = "/api/evidence-zone-create";

/** @param {{store:any,service:import('./evidenceZoneCreation.mjs').EvidenceZoneCreation|null,allows:(user:any)=>boolean,maxJsonBytes:number}} options */
export function createEvidenceZoneCreationRoutes({ store, service, allows, maxJsonBytes }) {
  return async (/** @type {any} */ req, /** @type {any} */ res) => {
    const url = new URL(req.url ?? "/", "http://evimed.local");
    if (url.pathname !== EVIDENCE_ZONE_CREATION_PATH && !url.pathname.startsWith(`${EVIDENCE_ZONE_CREATION_PATH}/`)) return false;
    res.setHeader("Cache-Control", "private, no-store");
    if (!service) throw new HttpError(404, "frontier_not_enabled", "Evidence zone creation is not enabled.");
    const expected = await store.ensureSessionUser(req, res, { allowDevAuth: false });
    await store.assertCsrf(req, url.pathname);
    const guard = async () => {
      const current = await store.ensureSessionUser(req, res, { allowDevAuth: false });
      if (current.user.id !== expected.user.id || current.session?.csrfToken !== expected.session?.csrfToken) throw new HttpError(401, "unauthorized", "The signed-in session changed.");
      if (!allows(current.user)) throw new HttpError(404, "frontier_not_enabled", "Evidence zone creation is not available to this account.");
    };
    await guard();
    if (url.search) throw new HttpError(400, "evidence_invalid", "Creation requests do not accept query parameters.");
    const path = url.pathname.slice(EVIDENCE_ZONE_CREATION_PATH.length), method = req.method ?? "GET";
    let data;
    if (!path && method === "POST") {
      if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers["content-type"] ?? ""))) throw new HttpError(400, "invalid_json", "Creation requires JSON.");
      const body = await readJson(req, Math.min(maxJsonBytes, 7 * 1024 * 1024));
      data = await service.create(expected.user, body, { req, res, guard });
    } else {
      const match = /^\/([A-Za-z0-9_-]+)(\/(?:resume|publication))?$/.exec(path);
      if (!match) throw new HttpError(404, "not_found", "The creation request was not found.");
      const requestId = evidenceZoneCreationId(match[1]);
      if (method === "GET" && !match[2]) data = await service.get(expected.user, requestId, guard);
      else if (method === "POST" && match[2] === "/resume") data = await service.resume(expected.user, requestId, { req, res, guard });
      else if (method === "POST" && match[2] === "/publication") {
        if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers["content-type"] ?? ""))) throw new HttpError(400, "invalid_json", "Publication requires JSON.");
        const body = await readJson(req, Math.min(maxJsonBytes, 7 * 1024 * 1024));
        data = await service.retryPublication(expected.user, requestId, body, { req, res, guard });
      }
      else throw new HttpError(405, "method_not_allowed", "Use GET for status or POST to resume association.");
    }
    await guard();
    sendJson(res, 200, { data }, { "Cache-Control": "private, no-store" });
    return true;
  };
}
