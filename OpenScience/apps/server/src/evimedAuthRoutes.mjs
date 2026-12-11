import { assertSameSiteBrowserRequest, HttpError, readJsonWithSize, readJson, sendJson } from "./security.mjs";
import { EVIMED_LOGOUT_PATH, EVIMED_SESSION_PATH } from "./evimedAuthService.mjs";
import { evimedAccountFailureDetail, isEvimedAccountPath } from "./evimedAccountService.mjs";

/**
 * The EviMed shell's session bridge (fusion plan 2026-09-26 §9.2), with the
 * team's optional, separately configured account-form adapter beside it.
 *
 *   POST /api/auth/evimed/session   the shell's credential → a session of ours
 *   POST /api/auth/evimed/logout    EviMed signed out → revoke that session
 *
 * Hidden knowledge:
 *
 * - The session route is reached before there is a session, so it is one of the
 *   paths `store.assertCsrf` exempts (`SESSIONLESS_AUTH_PATHS` in `store.mjs`);
 *   it is bounded by the auth rate limiter instead, and the only account it can
 *   produce is the visitor's own. The logout route is not exempt: it needs the
 *   session it revokes and that session's CSRF token, like `/api/auth/logout`.
 * - Off is 404 `auth_method_disabled` — the same answer `/api/auth/login` gives
 *   in a deployment that does not accept passwords, because "this deployment
 *   does not offer that way in" is one fact with one name.
 * - The audit line records the account and the failure code, never the
 *   credential: the ledger is forever and the credential is not ours.
 *
 * @module evimedAuthRoutes
 */

/** The bounded metric label of an EviMed auth path. @param {string} pathname */
export function evimedAuthRoutePattern(pathname) {
  if (pathname === EVIMED_SESSION_PATH || pathname === EVIMED_LOGOUT_PATH || isEvimedAccountPath(pathname)) return pathname;
  return "/api/auth/evimed/:action";
}

const SLOW_SESSION_MS = 5000;

/** Monotonic intervals through the handoff to the existing security audit write.
 * @param {bigint} startedAt @param {() => bigint} now */
function sessionTiming(startedAt, now) {
  const elapsed = { entry: 0, introspect: 0, upsert: 0, create: 0 };
  let current = "entry", since = startedAt;
  /** @param {bigint} start @param {bigint} end */
  const milliseconds = (start, end) => Number((end - start) / 1_000_000n);
  return {
    enter(next) {
      const at = now();
      elapsed[current] = milliseconds(since, at);
      current = next;
      since = at;
    },
    auditFields() {
      const at = now(), total = milliseconds(startedAt, at);
      if (total < SLOW_SESSION_MS) return {};
      elapsed[current] = milliseconds(since, at);
      return { detail: `preAuditMs=${total} entryMs=${elapsed.entry} introspectMs=${elapsed.introspect} upsertMs=${elapsed.upsert} createMs=${elapsed.create}` };
    },
  };
}

/**
 * @param {{
 *   store: any,
 *   service: any,
 *   accountService?: any,
 *   maxJsonBytes: number,
 *   audit?: (action: string, status: string, details: Record<string, any>) => Promise<any>,
 *   onSignIn?: (userId: string) => void,
 *   now?: () => bigint,
 * }} dependencies
 */
export function createEvimedAuthRoutes({ store, service, accountService, maxJsonBytes, audit, onSignIn, now = process.hrtime.bigint }) {
  /** @param {string} action @param {string} status @param {Record<string, any>} details */
  const record = (action, status, details) => audit ? audit(action, status, details) : Promise.resolve();
  /** @param {unknown} error */
  const codeOf = (error) => error instanceof HttpError ? error.code : "internal_error";

  /** @param {any} req @param {any} res @param {bigint} [requestStartedAt] @returns {Promise<boolean>} */
  return async (req, res, requestStartedAt) => {
    const url = new URL(req.url ?? "/", "http://evimed.local");
    if (url.pathname !== "/api/auth/evimed" && !url.pathname.startsWith("/api/auth/evimed/")) return false;
    if (!service?.enabled) {
      throw new HttpError(404, "auth_method_disabled", "EviMed authentication is disabled.");
    }
    if (isEvimedAccountPath(url.pathname)) {
      res.setHeader("Cache-Control", "no-store");
      if (!accountService?.enabled) throw new HttpError(404, "auth_method_disabled", "EviMed account authentication is disabled.");
      // Every account route is a POST, the captcha's too: a GET would carry the phone number in the URL, which proxies and access logs keep.
      if ((req.method ?? "GET").toUpperCase() !== "POST") throw new HttpError(405, "method_not_allowed", "The account route does not accept this method.");
      const action = `auth.evimed.${url.pathname.slice("/api/auth/evimed/".length)}`;
      try {
        accountService.assertOrigin(req);
        const body = await readJson(req, Math.min(maxJsonBytes, 16 * 1024));
        const result = await accountService.execute(req, res, url, body);
        await record(action, "completed", result.userId ? { userId: result.userId } : {});
        sendJson(res, 200, { data: result.data });
        if (result.userId) onSignIn?.(result.userId);
      } catch (error) {
        const detail = evimedAccountFailureDetail(error);
        await record(action, "failed", { code: codeOf(error), ...(detail ? { detail } : {}) });
        throw error;
      }
      return true;
    }
    if ((req.method ?? "GET").toUpperCase() !== "POST") {
      throw new HttpError(405, "method_not_allowed", "EviMed authentication accepts POST.");
    }

    if (url.pathname === EVIMED_SESSION_PATH) {
      const timing = sessionTiming(requestStartedAt ?? now(), now);
      // A body is optional — an empty one reads as `{}` — because the
      // credential may be the platform's session cookie, which the browser
      // attached instead.
      try {
        // The route is reached before there is a session, so a page on another site could post here with its own credential and sign the
        // visitor in as someone else (a login CSRF): the browser's origin is checked, and a body must be JSON (a cross-site form can only
        // send text, urlencoded or multipart without a preflight).
        assertSameSiteBrowserRequest(req, service.config);
        const { body, bytes } = await readJsonWithSize(req, maxJsonBytes);
        if (bytes > 0 && !/^application\/json(?:\s*;|$)/i.test(String(req.headers["content-type"] ?? ""))) {
          throw new HttpError(400, "invalid_json", "Session requests require a JSON object.");
        }
        const session = await service.createSession(req, res, body, timing.enter);
        await record("auth.evimed.session", "completed", { userId: session.user.id, ...timing.auditFields() });
        sendJson(res, 200, { data: session });
        onSignIn?.(session.user.id);
      } catch (error) {
        await record("auth.evimed.session", "failed", { code: codeOf(error), ...timing.auditFields() });
        throw error;
      }
      return true;
    }

    if (url.pathname === EVIMED_LOGOUT_PATH) {
      const { user } = await store.ensureSessionUser(req, res, { allowDevAuth: false });
      await service.endSession(req, res);
      await record("auth.evimed.logout", "completed", { userId: user.id });
      sendJson(res, 200, { data: true });
      return true;
    }

    throw new HttpError(404, "not_found", "EviMed authentication route not found.");
  };
}
