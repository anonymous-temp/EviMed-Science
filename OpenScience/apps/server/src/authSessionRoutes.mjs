import { AUTH_SESSION_REFERENCE, authSessionPageOptions } from "./authSessionRecords.mjs";
import { HttpError, clearSessionCookie, readJson, sendJson } from "./security.mjs";

export const AUTH_SESSIONS_PATH = "/api/account/sessions";
const OTHERS_PATH = `${AUTH_SESSIONS_PATH}/revoke-others`;
const HEADERS = { "Cache-Control": "private, no-store" };

/** @param {string} pathname */
export function authSessionRoutePattern(pathname) {
  return pathname === AUTH_SESSIONS_PATH || pathname === OTHERS_PATH ? pathname : `${AUTH_SESSIONS_PATH}/:id`;
}

/** Browser login management is separate from the App's scoped device tokens.
 * No project selection or kernel is needed to recover control of an account.
 * @param {{store:any, cookieName:string,
 * audit:(action:string,status:string,details:Record<string,any>)=>Promise<any>,
 * onCurrentRevoked?:(userId:string)=>Promise<any>}} dependencies */
export function createAuthSessionRoutes({ store, cookieName, audit, onCurrentRevoked }) {
  return async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== AUTH_SESSIONS_PATH && !url.pathname.startsWith(`${AUTH_SESSIONS_PATH}/`)) return false;
    res.setHeader("Cache-Control", HEADERS["Cache-Control"]);
    const { user, session } = await store.ensureSessionUser(req, res, { allowDevAuth: false });
    // Defense in depth for standalone composition; device authentication also
    // refuses these paths before routing. Never accept a device token + cookie.
    if (session.device || typeof session.csrfToken !== "string") {
      throw new HttpError(403, "browser_session_required", "A browser login is required to manage login sessions.");
    }
    const method = req.method ?? "GET";
    if (url.pathname === AUTH_SESSIONS_PATH && method === "GET") {
      sendJson(res, 200, { data: await store.listAuthSessions(user.id, req, authSessionPageOptions(url)) }, HEADERS);
      return true;
    }
    const others = url.pathname === OTHERS_PATH;
    const id = url.pathname.slice(AUTH_SESSIONS_PATH.length + 1);
    if (!others && !AUTH_SESSION_REFERENCE.test(id)) {
      if (url.pathname !== AUTH_SESSIONS_PATH) throw new HttpError(404, "auth_session_not_found", "No such login session.");
    }
    const expectedMethod = others ? "POST" : "DELETE";
    if (method !== expectedMethod || url.pathname === AUTH_SESSIONS_PATH) {
      res.setHeader("Allow", url.pathname === AUTH_SESSIONS_PATH ? "GET" : expectedMethod);
      throw new HttpError(405, "method_not_allowed", "This method is not supported for login sessions.");
    }
    if (req.headers["x-open-science-csrf"] !== session.csrfToken) {
      throw new HttpError(403, "csrf_required", "A valid CSRF token is required.");
    }
    // Identity and revocation scope never come from a body or query parameter.
    if (url.search) throw new HttpError(400, "auth_session_request_invalid", "Login-session changes accept no query parameters.");
    const body = await readJson(req, 1024);
    if (Object.keys(body).length) throw new HttpError(400, "auth_session_request_invalid", "Login-session changes accept no fields.");
    const action = others ? "auth.sessions.revoke_others" : "auth.sessions.revoke";
    let data;
    try {
      data = others ? await store.revokeOtherAuthSessions(user.id, req) : await store.revokeAuthSession(user.id, req, id);
    } catch (error) {
      await audit(action, "failed", { userId: user.id, code: error instanceof HttpError ? error.code : "internal_error" });
      throw error;
    }
    if (data.current) clearSessionCookie(res, cookieName);
    await audit(action, "completed", { userId: user.id, revoked: data.revoked, current: data.current === true });
    if (data.current && onCurrentRevoked) await onCurrentRevoked(user.id);
    sendJson(res, 200, { data }, HEADERS);
    return true;
  };
}
