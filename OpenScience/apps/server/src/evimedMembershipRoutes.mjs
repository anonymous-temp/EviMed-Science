import { HttpError, readJson, sendJson } from "./security.mjs";
import { EVIMED_MEMBERSHIP_OPERATIONS } from "./evimedMembershipService.mjs";

export const EVIMED_MEMBERSHIP_PATH = "/api/evimed-membership";

/** @param {{store:any,service:import('./evimedMembershipService.mjs').EvimedMembershipService,maxJsonBytes:number,audit?:(action:string,status:string,details:Record<string,any>)=>Promise<any>}} dependencies */
export function createEvimedMembershipRoutes({ store, service, maxJsonBytes, audit }) {
  return async (/** @type {any} */ req, /** @type {any} */ res) => {
    const url = new URL(req.url ?? "/", "http://evimed.local");
    if (url.pathname !== EVIMED_MEMBERSHIP_PATH && !url.pathname.startsWith(`${EVIMED_MEMBERSHIP_PATH}/`)) return false;
    res.setHeader("Cache-Control", "no-store");
    const operation = url.pathname.slice(EVIMED_MEMBERSHIP_PATH.length + 1);
    if (operation.startsWith("avatar/")) {
      const reference = operation.slice("avatar/".length);
      if (url.search || reference.length > 20_000 || !/^[A-Za-z0-9_-]+$/.test(reference)) throw new HttpError(404, "not_found", "The avatar was not found.");
      if (req.method !== "GET") throw new HttpError(405, "method_not_allowed", "Avatar images require GET.");
      await store.ensureSessionUser(req, res, { allowDevAuth: false });
      const image = await service.avatar(req, res, reference);
      res.setHeader("Content-Type", image.type); res.setHeader("Content-Length", image.body.length);
      res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
      res.end(image.body);
      return true;
    }
    if (!EVIMED_MEMBERSHIP_OPERATIONS.includes(operation) || url.search) throw new HttpError(404, "not_found", "The membership route was not found.");
    if (req.method !== "POST") throw new HttpError(405, "method_not_allowed", "Membership requests require POST.");
    if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers["content-type"] ?? ""))) throw new HttpError(400, "invalid_json", "Membership requests require JSON.");
    await store.ensureSessionUser(req, res, { allowDevAuth: false });
    await store.assertCsrf(req, url.pathname);
    const body = await readJson(req, Math.min(maxJsonBytes, operation === "profile-avatar" ? 7 * 1024 * 1024 : 64 * 1024));
    try { sendJson(res, 200, { data: await service.execute(req, res, operation, body) }); }
    catch (error) {
      await audit?.(`evimed_membership.${operation}`, "failed", { code: error instanceof HttpError ? error.code : "internal_error" });
      throw error;
    }
    return true;
  };
}
