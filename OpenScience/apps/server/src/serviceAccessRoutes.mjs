/**
 * HTTP surface of unified service access (serviceAccess.mjs) and the central
 * audit trail (serviceAudit.mjs).
 *
 * Two handlers, because they sit on either side of the CSRF gate in server.mjs:
 *
 * - `gateway` runs before it. Its routes carry no cookie: the public key set
 *   (`GET /api/service-auth/keys`), and the two calls a service makes with its
 *   own credential, token introspection and audit delivery, both under
 *   `/internal/`, which the public proxies answer 404 for.
 * - `routes` runs after it, for a signed-in person: minting an access token,
 *   reading one's own permissions, and reading the audit trail.
 *
 * @module serviceAccessRoutes
 */
import { randomUUID } from "node:crypto";

import { PERMISSION_CATALOG, SERVICE_IDS, SERVICE_PERMISSIONS } from "./serviceAccess.mjs";
import { SERVICE_AUDIT_ACTION_PATTERN, SERVICE_AUDIT_OUTCOMES } from "./serviceAudit.mjs";
import { HttpError, readJson, sendJson } from "./security.mjs";

export const SERVICE_AUTH_KEYS_PATH = "/api/service-auth/keys";
export const SERVICE_AUTH_TOKEN_PATH = "/api/service-auth/token";
export const SERVICE_AUTH_PERMISSIONS_PATH = "/api/service-auth/permissions";
export const SERVICE_AUDIT_EVENTS_PATH = "/api/service-audit/events";
export const SERVICE_INTROSPECT_PATH = "/internal/service-auth/v1/introspect";
export const SERVICE_AUDIT_INGEST_PATH = "/internal/service-audit/v1/events";
/** What the control plane writes its own events under. */
export const CONTROL_PLANE_AUDIT_SERVICE = "control-plane";

const ALL_PATHS = Object.freeze([
  SERVICE_AUTH_KEYS_PATH,
  SERVICE_AUTH_TOKEN_PATH,
  SERVICE_AUTH_PERMISSIONS_PATH,
  SERVICE_AUDIT_EVENTS_PATH,
  SERVICE_INTROSPECT_PATH,
  SERVICE_AUDIT_INGEST_PATH,
]);
const NO_STORE = { "Cache-Control": "private, no-store" };

/** @param {string} pathname @returns {string | null} the metrics label for a path of this surface */
export function serviceAccessRoutePattern(pathname) {
  return ALL_PATHS.includes(pathname) ? pathname : null;
}

/** @param {any} res @param {string} allow */
function methodNotAllowed(res, allow) {
  res.setHeader("Allow", allow);
  return new HttpError(405, "method_not_allowed", "This method is not supported here.");
}

/** @param {any} req */
function userAgentOf(req) {
  const value = req.headers?.["user-agent"];
  return typeof value === "string" ? value.slice(0, 300) : null;
}

/**
 * @param {{
 *   store: any,
 *   access: import("./serviceAccess.mjs").ServiceAccess,
 *   auditLog: import("./serviceAudit.mjs").ServiceAuditLog,
 *   clientAddress: (req: any) => string,
 *   requestId: (req: any) => string,
 *   sessionReferenceOf: (req: any) => string | null,
 *   log?: (message: string, fields: Record<string, unknown>) => void,
 * }} dependencies
 */
export function createServiceAccessRoutes({ store, access, auditLog, clientAddress, requestId, sessionReferenceOf, log = () => {} }) {
  /** The control plane's own events: never allowed to fail the request they describe. */
  const recordOwn = async (/** @type {Record<string, any>} */ event) => {
    try {
      await auditLog.record(CONTROL_PLANE_AUDIT_SERVICE, { id: randomUUID(), occurredAt: new Date().toISOString(), ...event });
    } catch (error) {
      log("service audit write failed", { action: event.action, code: /** @type {any} */ (error)?.code ?? "audit_write_failed" });
    }
  };

  /** Routes before the CSRF gate. @param {any} req @param {any} res */
  async function gateway(req, res) {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    const method = req.method ?? "GET";
    if (pathname === SERVICE_AUTH_KEYS_PATH) {
      if (method !== "GET" && method !== "HEAD") throw methodNotAllowed(res, "GET");
      sendJson(res, 200, access.keySet(), { "Cache-Control": "public, max-age=300" });
      return true;
    }
    if (pathname === SERVICE_INTROSPECT_PATH) {
      if (method !== "POST") throw methodNotAllowed(res, "POST");
      access.authenticateService(req);
      const body = await readJson(req, 16 * 1024);
      if (typeof body.token !== "string" || Object.keys(body).length !== 1) {
        throw new HttpError(400, "service_introspection_invalid", "Send exactly { token }.");
      }
      sendJson(res, 200, { data: await access.introspect(body.token) }, NO_STORE);
      return true;
    }
    if (pathname === SERVICE_AUDIT_INGEST_PATH) {
      if (method !== "POST") throw methodNotAllowed(res, "POST");
      const service = access.authenticateService(req);
      const body = await readJson(req, 1024 * 1024);
      sendJson(res, 200, { data: await auditLog.ingest(service, body.events) }, NO_STORE);
      return true;
    }
    return false;
  }

  /** Routes after the CSRF gate, for a signed-in person. @param {any} req @param {any} res */
  async function routes(req, res) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname;
    const method = req.method ?? "GET";
    if (pathname === SERVICE_AUTH_TOKEN_PATH) {
      if (method !== "POST") throw methodNotAllowed(res, "POST");
      const { user, session } = await store.ensureSessionUser(req, res);
      const body = await readJson(req, 4096);
      const unknown = Object.keys(body).filter((key) => key !== "scope");
      if (unknown.length) throw new HttpError(400, "service_token_request_invalid", "Only scope may be sent.");
      const sessionReference = session?.device ? null : sessionReferenceOf(req);
      let issued;
      try {
        // The original EviMed identity comes only from the authenticated
        // account record, never from the request or a rounded JSON number.
        // It is optional: a missing, unavailable, or non-BIGINT mapping must
        // not stop existing services from obtaining their ordinary token.
        let evimedUserId = null;
        let identityIssue = null;
        try {
          const candidate = await store.evimedUserIdOf(user.id);
          if (candidate != null) {
            if (typeof candidate === "string" && /^[1-9][0-9]{0,18}$/.test(candidate)
              && BigInt(candidate) <= 9223372036854775807n) evimedUserId = candidate;
            else identityIssue = "service_evimed_identity_invalid";
          }
        } catch {
          identityIssue = "service_evimed_identity_unavailable";
        }
        if (identityIssue) await recordOwn({ action: "service-auth.identity.lookup", outcome: "failed", actorKind: "user",
          userId: user.id, statusCode: 200, requestId: requestId(req), clientIp: clientAddress(req),
          userAgent: userAgentOf(req), detail: { code: identityIssue } });
        issued = access.issue(user, { sessionReference, requestedScope: body.scope, evimedUserId });
      } catch (error) {
        await recordOwn({ action: "service-auth.token.issue", outcome: "denied", actorKind: "user", userId: user.id,
          statusCode: error instanceof HttpError ? error.status : 500, requestId: requestId(req),
          clientIp: clientAddress(req), userAgent: userAgentOf(req), detail: { code: error instanceof HttpError ? error.code : "internal_error" } });
        throw error;
      }
      await recordOwn({ action: "service-auth.token.issue", outcome: "success", actorKind: "user", userId: user.id,
        tokenId: issued.tokenId, statusCode: 200, requestId: requestId(req), clientIp: clientAddress(req), userAgent: userAgentOf(req),
        detail: { scope: issued.scope.length, expiresIn: issued.expiresIn } });
      sendJson(res, 200, { data: issued }, NO_STORE);
      return true;
    }
    if (pathname === SERVICE_AUTH_PERMISSIONS_PATH) {
      if (method !== "GET") throw methodNotAllowed(res, "GET");
      const user = await store.ensureUser(req, res);
      sendJson(res, 200, { data: { userId: user.id, ...access.access(user), services: SERVICE_PERMISSIONS, catalog: PERMISSION_CATALOG } }, NO_STORE);
      return true;
    }
    if (pathname === SERVICE_AUDIT_EVENTS_PATH) {
      if (method !== "GET") throw methodNotAllowed(res, "GET");
      const user = await store.ensureUser(req, res);
      const { scope } = access.access(user);
      const readAll = scope.includes("audit.read.all");
      if (!readAll && !scope.includes("audit.read.own")) throw new HttpError(403, "service_audit_forbidden", "This account may not read the audit trail.");
      const query = url.searchParams;
      const requested = query.get("userId");
      if (requested && requested !== user.id && !readAll) {
        throw new HttpError(403, "service_audit_forbidden", "Only operators may read another account's audit trail.");
      }
      const service = query.get("service");
      if (service && service !== CONTROL_PLANE_AUDIT_SERVICE && !SERVICE_IDS.includes(service)) {
        throw new HttpError(400, "service_audit_filter_invalid", "Unknown service.");
      }
      const action = query.get("action");
      if (action && !SERVICE_AUDIT_ACTION_PATTERN.test(action)) throw new HttpError(400, "service_audit_filter_invalid", "Invalid action filter.");
      const outcome = query.get("outcome");
      if (outcome && !SERVICE_AUDIT_OUTCOMES.includes(outcome)) throw new HttpError(400, "service_audit_filter_invalid", "Invalid outcome filter.");
      /** @param {string} name */
      const instant = (name) => {
        const value = query.get(name);
        if (!value) return null;
        if (!Number.isFinite(Date.parse(value))) throw new HttpError(400, "service_audit_filter_invalid", `Invalid ${name}.`);
        return new Date(value).toISOString();
      };
      const limit = query.has("limit") ? Number(query.get("limit")) : 50;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new HttpError(400, "service_audit_filter_invalid", "limit must be 1–200.");
      const page = await auditLog.list({
        userId: readAll ? requested || null : user.id,
        service: service || null,
        action: action || null,
        outcome: outcome || null,
        since: instant("since"),
        until: instant("until"),
        cursor: query.get("cursor"),
        limit,
      });
      sendJson(res, 200, { data: page }, NO_STORE);
      return true;
    }
    return false;
  }

  return { gateway, routes };
}
