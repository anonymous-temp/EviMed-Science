import { HttpError, readJson, sendJson } from "./security.mjs";
import { evidenceZoneLinkRef } from "./evidenceZoneLinks.mjs";

export const EVIDENCE_ZONE_LINKS_PATH = "/api/evidence-zone-links";

/** @param {{store:any,service:import('./evidenceZoneLinks.mjs').EvidenceZoneLinks|null,allows:(user:any)=>boolean,maxJsonBytes:number}} dependencies */
export function createEvidenceZoneLinkRoutes({ store, service, allows, maxJsonBytes }) {
  return async (/** @type {any} */ req, /** @type {any} */ res) => {
    const url = new URL(req.url ?? "/", "http://evimed.local");
    if (url.pathname !== EVIDENCE_ZONE_LINKS_PATH && !url.pathname.startsWith(`${EVIDENCE_ZONE_LINKS_PATH}/`)) return false;
    res.setHeader("Cache-Control", "private, no-store");
    if (!service) throw new HttpError(404, "frontier_not_enabled", "Evidence topic links are not enabled.");
    const expected = await store.ensureSessionUser(req, res, { allowDevAuth: false });
    await store.assertCsrf(req, url.pathname);
    if (!allows(expected.user)) throw new HttpError(404, "frontier_not_enabled", "Evidence topic links are not available to this account.");
    const guard = async () => {
      const current = await store.ensureSessionUser(req, res, { allowDevAuth: false });
      if (current.user.id !== expected.user.id || current.session?.csrfToken !== expected.session?.csrfToken) {
        throw new HttpError(401, "unauthorized", "The signed-in session changed.");
      }
      if (!allows(current.user)) throw new HttpError(404, "frontier_not_enabled", "Evidence topic links are not available to this account.");
    };
    let ref = "";
    if (url.pathname !== EVIDENCE_ZONE_LINKS_PATH) {
      try { ref = evidenceZoneLinkRef(decodeURIComponent(url.pathname.slice(EVIDENCE_ZONE_LINKS_PATH.length + 1))); }
      catch { throw new HttpError(400, "evidence_invalid", "Invalid native topic reference."); }
    }
    if (url.search) throw new HttpError(400, "evidence_invalid", "Evidence topic links do not accept query parameters.");
    const method = req.method ?? "GET";
    let data;
    if (method === "GET") data = ref ? { link: await service.get(expected.user, ref, guard) } : { links: await service.list(expected.user, guard) };
    else if (method === "DELETE" && ref) {
      await service.remove(expected.user, ref, guard);
      data = { link: null };
    } else if (method === "PUT" && ref) {
      if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers["content-type"] ?? ""))) throw new HttpError(400, "invalid_json", "Evidence topic links require JSON.");
      const body = await readJson(req, Math.min(maxJsonBytes, 4096));
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, "topicId")) {
        throw new HttpError(400, "evidence_invalid", "Only topicId may be supplied.");
      }
      data = { link: await service.put(expected.user, ref, body.topicId, { req, res, guard }) };
    } else throw new HttpError(405, "method_not_allowed", "Use GET, or PUT and DELETE for a topic link.");
    await guard();
    sendJson(res, 200, { data }, { "Cache-Control": "private, no-store" });
    return true;
  };
}
