import { HttpError, assertObject, readJson, sendJson } from "./security.mjs";

export const USER_FEEDBACK_PATH = "/api/user-feedback";
export const OPS_USER_FEEDBACK_PATH = "/api/ops/user-feedback";

const MAX_SUBMIT_JSON_BYTES = 18 * 1024 * 1024;
const SUBMIT_RATE_WINDOW_MS = 10 * 60_000;
const SUBMIT_RATE_MAX_REQUESTS = 10;

/**
 * @param {string} pathname
 * @returns {string | null}
 */
export function userFeedbackRoutePattern(pathname) {
  if (pathname === USER_FEEDBACK_PATH) return USER_FEEDBACK_PATH;
  if (pathname === `${USER_FEEDBACK_PATH}/mine`) return `${USER_FEEDBACK_PATH}/mine`;
  if (pathname.startsWith(`${USER_FEEDBACK_PATH}/`) && pathname.includes("/attachments/")) {
    return `${USER_FEEDBACK_PATH}/:id/attachments/:attachmentId`;
  }
  if (pathname === OPS_USER_FEEDBACK_PATH) return OPS_USER_FEEDBACK_PATH;
  if (pathname.startsWith(`${OPS_USER_FEEDBACK_PATH}/`) && pathname.endsWith("/resend-email")) {
    return `${OPS_USER_FEEDBACK_PATH}/:id/resend-email`;
  }
  if (pathname.startsWith(`${OPS_USER_FEEDBACK_PATH}/`)) return `${OPS_USER_FEEDBACK_PATH}/:id`;
  return null;
}

/**
 * @param {{
 *   service: import("./userFeedbackService.mjs").UserFeedbackService,
 *   context: (req: any, res: any) => Promise<any>,
 *   isOperator: (user: any) => boolean,
 *   audit?: (ctx: any, action: string, status: string, details?: any) => Promise<void>,
 *   businessRateLimitsEnabled?: boolean,
 *   maxJsonBytes?: number,
 * }} dependencies
 * @returns {(req: any, res: any) => Promise<boolean>}
 */
export function createUserFeedbackRoutes({ service, context, isOperator, audit, businessRateLimitsEnabled = true, maxJsonBytes = 12 * 1024 * 1024 }) {
  /** @type {Map<string, { count: number, resetAt: number }>} */
  const submitBuckets = new Map();

  /** @param {string} userId */
  function checkSubmitRate(userId) {
    if (!businessRateLimitsEnabled) return;
    const now = Date.now();
    const bucket = submitBuckets.get(userId);
    if (!bucket || bucket.resetAt <= now) {
      submitBuckets.set(userId, { count: 1, resetAt: now + SUBMIT_RATE_WINDOW_MS });
      if (submitBuckets.size > 2_000) {
        for (const [key, entry] of submitBuckets) {
          if (entry.resetAt <= now) submitBuckets.delete(key);
        }
      }
      return;
    }
    if (bucket.count >= SUBMIT_RATE_MAX_REQUESTS) {
      throw new HttpError(429, "user_feedback_rate_limited", "Too many feedback submissions; please try again later.");
    }
    bucket.count += 1;
  }

  return async function userFeedbackRoutes(req, res) {
    const url = new URL(req.url ?? "/", "http://evimed.local");
    const pathname = url.pathname;
    const method = req.method ?? "GET";

    if (pathname === USER_FEEDBACK_PATH && method === "POST") {
      const ctx = await context(req, res);
      checkSubmitRate(ctx.user.id);
      const body = assertObject(await readJson(req, Math.max(maxJsonBytes, MAX_SUBMIT_JSON_BYTES)), "user feedback");
      const allowed = new Set(["category", "content", "contact", "pagePath", "attachments"]);
      const unknown = Object.keys(body).filter((key) => !allowed.has(key));
      if (unknown.length > 0) {
        throw new HttpError(400, "user_feedback_invalid", `Unsupported field(s): ${unknown.sort().join(", ")}.`);
      }
      const created = await service.submit(ctx.user, body);
      await audit?.(ctx, "user-feedback.submit", "completed", { target: created.id, category: created.category });
      sendJson(res, 201, { data: created });
      return true;
    }

    if (pathname === `${USER_FEEDBACK_PATH}/mine` && method === "GET") {
      const ctx = await context(req, res);
      const limit = Number(url.searchParams.get("limit") ?? 50);
      sendJson(res, 200, { data: await service.listMine(ctx.user.id, { limit }) });
      return true;
    }

    const attachmentMatch = /^\/api\/user-feedback\/([^/]+)\/attachments\/([^/]+)$/.exec(pathname);
    if (attachmentMatch && method === "GET") {
      const ctx = await context(req, res);
      const feedbackId = decodeURIComponent(attachmentMatch[1]);
      const attachmentId = decodeURIComponent(attachmentMatch[2]);
      const file = await service.readAttachment(feedbackId, attachmentId, ctx.user, { isOperator: isOperator(ctx.user) });
      // HTTP headers are Latin-1 only. Keep an ASCII fallback and carry the
      // original UTF-8 name in filename*, including names from Chinese clients.
      const name = Buffer.from(file.name, "utf8").toString("utf8");
      const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, "_") || "screenshot";
      const encoded = encodeURIComponent(name).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
      res.writeHead(200, {
        "Content-Type": file.mime,
        "Content-Length": String(file.bytes.length),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=3600",
        "Content-Disposition": `inline; filename="${fallback}"; filename*=UTF-8''${encoded}`,
      });
      res.end(file.bytes);
      return true;
    }

    if (pathname === OPS_USER_FEEDBACK_PATH && method === "GET") {
      const ctx = await context(req, res);
      if (!isOperator(ctx.user)) {
        throw new HttpError(403, "user_feedback_forbidden", "Operator access is required to view all user feedback.");
      }
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const data = await service.listAll({
        status: url.searchParams.get("status"),
        category: url.searchParams.get("category"),
        q: url.searchParams.get("q"),
        limit,
      });
      sendJson(res, 200, { data });
      return true;
    }

    const opsResendMatch = /^\/api\/ops\/user-feedback\/([^/]+)\/resend-email$/.exec(pathname);
    if (opsResendMatch && method === "POST") {
      const ctx = await context(req, res);
      if (!isOperator(ctx.user)) {
        throw new HttpError(403, "user_feedback_forbidden", "Operator access is required to resend user feedback emails.");
      }
      const updated = await service.resendEmail(decodeURIComponent(opsResendMatch[1]));
      await audit?.(ctx, "user-feedback.resend-email", "completed", { target: updated.id, emailStatus: updated.emailStatus });
      sendJson(res, 200, { data: updated });
      return true;
    }

    const opsItemMatch = /^\/api\/ops\/user-feedback\/([^/]+)$/.exec(pathname);
    if (opsItemMatch && method === "PATCH") {
      const ctx = await context(req, res);
      if (!isOperator(ctx.user)) {
        throw new HttpError(403, "user_feedback_forbidden", "Operator access is required to update user feedback.");
      }
      const body = assertObject(await readJson(req, maxJsonBytes), "user feedback update");
      const allowed = new Set(["status", "operatorNote"]);
      const unknown = Object.keys(body).filter((key) => !allowed.has(key));
      if (unknown.length > 0) {
        throw new HttpError(400, "user_feedback_invalid", `Unsupported field(s): ${unknown.sort().join(", ")}.`);
      }
      const updated = await service.updateStatus(decodeURIComponent(opsItemMatch[1]), ctx.user, body);
      await audit?.(ctx, "user-feedback.update", "completed", { target: updated.id, status: updated.status });
      sendJson(res, 200, { data: updated });
      return true;
    }

    return false;
  };
}
