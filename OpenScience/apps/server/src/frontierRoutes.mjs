import { FRONTIER_HIDE_REASONS, FRONTIER_INTERACTION_BATCH } from "@evimed/domain";
import { FRONTIER_EVENTS_PATH } from "./frontierInteractions.mjs";
import { HttpError, readJson, sendJson } from "./security.mjs";

/**
 * The browser's routes for 「前沿动态」 (`/api/frontier/*`, plan §7.3).
 *
 * Hidden knowledge:
 *
 * - The published item list also accepts guests when the audience is `all`.
 * - Off is invisible. With the module off — or on for operators only and the
 *   caller not among them or the preview list — every path answers 404
 *   `frontier_not_enabled`, the same answer a URL that never existed gets. The
 *   dry-run week (plan §10.5.10) is exactly that: the pipeline runs in
 *   production and only its operators can see it.
 * - Writes arrive here already past the platform's CSRF check and maintenance
 *   admission (the dispatch in `server.mjs` runs both before any route
 *   factory); the CSRF check is repeated here like every other factory does,
 *   because a route that relies on its call site is one refactor from none.
 * - None of these routes goes through a per-request usage admission (plan
 *   §10.5.2): they spend no model money, and the page polls `/status` every two
 *   minutes — a quota walk per request once turned a thirty-request page open
 *   into a twenty-nine-second start.
 * - Lists, items and the status carry an `ETag` and `Cache-Control: private,
 *   no-cache`; a matching `If-None-Match` is answered 304 with no body. The tag
 *   includes a digest of the account, so two people signing in on one browser
 *   can never be handed each other's stars from its cache.
 * - Answers keep the platform's envelope, `{ data: <shape> }` — the one
 *   exception is a merged event's old id, which is a `308` to the survivor
 *   with a relative `Location` and `{ data: { redirect } }` (plan §14.8 #1):
 *   `fetch` follows it, and a client that does not still learns where to go.
 * - A route of the second wave whose module is not composed answers 404
 *   `not_found`, which the page reads as 「还在准备」 and `/status`
 *   `capabilities` already told it.
 * - `POST /api/frontier/events` takes a batch of what the reader's page saw and did (`frontierInteractions.mjs`), as
 *   `application/json` or as the `text/plain` a closing page's `navigator.sendBeacon` sends; a beacon cannot set the CSRF
 *   header, so its token rides in the body and `frontierEventsBeacon` — called by the dispatch before the one CSRF check —
 *   moves it into the header that check reads. `GET`/`PUT /api/frontier/prefs` is 与我相关's onboarding answer.
 *
 * @module frontierRoutes
 */

const NOT_ENABLED = () => new HttpError(404, "frontier_not_enabled", "The frontier feed is not enabled.");
const ITEMS_PATH = "/api/frontier/items";
export const MOBILE_FRONTIER_ITEMS_PREFIX = "/api-dsh";

/** @param {string} pathname */
export function isFrontierItemsPath(pathname) {
  return pathname === ITEMS_PATH || pathname === `${ITEMS_PATH}/`;
}
/** @param {string} pathname */
export function isFrontierItemDetailPath(pathname) {
  return /^\/api\/frontier\/items\/[^/]+\/?$/.test(pathname);
}
const ITEM_ACTIONS = Object.freeze(["star", "unstar", "hide", "unhide", "read"]);
const OPERATOR_ITEM_ACTIONS = Object.freeze(["withdraw", "pin", "unpin"]);
/** The one field a hide may carry. */
const HIDE_FIELDS = Object.freeze(["reason"]);

/**
 * The bounded metric label of a frontier path: ids are folded so a dashboard
 * row is a route, not an item.
 * @param {string} pathname
 */
export function frontierRoutePattern(pathname) {
  const parts = pathname.slice("/api/frontier".length).split("/").filter(Boolean);
  if (!parts.length) return "/api/frontier";
  if (parts[0] === "items") {
    if (parts.length === 1) return "/api/frontier/items";
    if (parts.length === 2) return "/api/frontier/items/:id";
    return "/api/frontier/items/:id/:action";
  }
  if (parts[0] === "follows") return parts.length === 1 ? "/api/frontier/follows" : parts.length === 2 ? "/api/frontier/follows/:id" : "/api/frontier/follows/:id/seen";
  if (parts[0] === "track") {
    if (parts.length === 3 && parts[1] === "congresses") return "/api/frontier/track/congresses/:id";
    // Only the three lists name themselves: anything else is one label, so a request cannot mint a metric series (before auth, too).
    return parts.length === 2 && ["approvals", "guidelines", "congresses"].includes(parts[1]) ? `/api/frontier/track/${parts[1]}` : "/api/frontier/track/:route";
  }
  if (parts[0] === "ops") return parts[1] === "sources" ? "/api/frontier/ops/sources/:id/enabled" : "/api/frontier/ops/items/:id/:action";
  if (["status", "sources", "for-you", "hot", "events", "dailies", "weeklies", "monthlies", "media", "prefs", "topics"].includes(parts[0])) return `/api/frontier/${parts[0]}${parts.length > 1 ? "/:id" : ""}`;
  return "/api/frontier/:route";
}

/** @param {any} req @param {number} limit @param {readonly string[]} allowed */
async function bodyOf(req, limit, allowed) {
  const body = await readJson(req, limit);
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !allowed.includes(key))) {
    throw new HttpError(400, "frontier_payload_invalid", "The frontier request has unsupported fields.");
  }
  return body;
}

/** The fields an events batch may carry: the events, and the CSRF token a beacon brings in its body. */
const EVENT_BATCH_FIELDS = Object.freeze(["events", "csrf"]);

/**
 * A closing page's beacon: before the dispatch's CSRF check, read the batch (at most the beacon's 64 KiB) and, when it carries
 * its token in the body, put it where the one CSRF check reads it. The parsed batch is kept on the request for the route, since
 * the body can be read once. A request with the header already set is left alone (the page's own `fetch` sends it).
 * @param {any} req
 * @returns {Promise<void>}
 */
export async function frontierEventsBeacon(req) {
  const url = new URL(req.url ?? "/", "http://evimed.local");
  if (url.pathname !== FRONTIER_EVENTS_PATH || (req.method ?? "GET") !== "POST" || req.headers["x-open-science-csrf"]) return;
  const body = await readJson(req, FRONTIER_INTERACTION_BATCH.maxBytes);
  req.frontierEventsBody = body;
  if (typeof body.csrf === "string" && body.csrf.length > 0 && body.csrf.length <= 200) req.headers["x-open-science-csrf"] = body.csrf;
}

/**
 * @param {{ store: any, service: any, config: Record<string, any>, maxJsonBytes: number,
 *   audit?: (event: string, status: string, details: Record<string, any>) => Promise<unknown> }} dependencies
 */
export function createFrontierRoutes({ store, service, config, maxJsonBytes, audit = async () => {} }) {
  /** @param {any} req @param {any} res @returns {Promise<boolean>} */
  return async (req, res) => {
    const url = new URL(req.url ?? "/", "http://evimed.local");
    if (url.pathname !== "/api/frontier" && !url.pathname.startsWith("/api/frontier/")) return false;
    if (!config?.frontierEnabled || !service) throw NOT_ENABLED();
    const method = req.method ?? "GET";
    const reply = (/** @type {any} */ value, status = 200) => { sendJson(res, status, { data: value }); return true; };
    /** @param {{ status: number, etag: string, body?: any }} result */
    const conditional = (result, vary = "Cookie") => {
      const headers = { ETag: result.etag, "Cache-Control": "private, no-cache", Vary: vary };
      if (result.status === 304) {
        res.writeHead(304, headers);
        res.end();
        return true;
      }
      sendJson(res, 200, { data: result.body }, headers);
      return true;
    };
    if (method === "GET" && (isFrontierItemsPath(url.pathname) || isFrontierItemDetailPath(url.pathname))) {
      const { user } = await store.ensureSessionUser(req, res, { allowDevAuth: false }).catch((/** @type {unknown} */ error) => {
        if (!(error instanceof HttpError) || error.status !== 401 || error.code !== "unauthorized") throw error;
        return { user: null };
      });
      if (!service.allows(user)) throw NOT_ENABLED();
      if (isFrontierItemsPath(url.pathname)) {
        if (user) await service.markSeen?.(user);
        return conditional(await service.listItems(user, url.searchParams, req.headers["if-none-match"]), "Origin, Cookie, Authorization");
      }
      let itemId;
      try { itemId = decodeURIComponent(url.pathname.slice(`${ITEMS_PATH}/`.length).replace(/\/$/, "")); }
      catch { throw new HttpError(400, "frontier_path_invalid", "Invalid frontier path."); }
      return conditional(await service.getItem(user, itemId, req.headers["if-none-match"]), "Origin, Cookie, Authorization");
    }
    const { user } = await store.ensureSessionUser(req, res, { allowDevAuth: false });
    await store.assertCsrf(req, url.pathname);
    if (!service.allows(user)) throw NOT_ENABLED();
    let parts;
    try { parts = url.pathname.slice("/api/frontier".length).split("/").filter(Boolean).map(decodeURIComponent); }
    catch { throw new HttpError(400, "frontier_path_invalid", "Invalid frontier path."); }
    // What the reader's page saw and did (frontierInteractions.mjs): a batch of at most 50 events, idempotent on each event's id.
    if (parts.length === 1 && parts[0] === "events" && method === "POST") {
      if (!service.interactions) throw new HttpError(404, "not_found", "Frontier route not found.");
      const body = req.frontierEventsBody ?? await readJson(req, FRONTIER_INTERACTION_BATCH.maxBytes);
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !EVENT_BATCH_FIELDS.includes(key))) {
        throw new HttpError(400, "frontier_payload_invalid", "The frontier request has unsupported fields.");
      }
      return reply(await service.interactions.record(user, body));
    }
    // 与我相关's onboarding answer: the reader's role, specialties and interests, and whether they finished or skipped it.
    if (parts.length === 1 && parts[0] === "prefs") {
      if (method === "GET") return reply(await service.prefs(user));
      if (method === "PUT") return reply(await service.savePrefs(user, await bodyOf(req, maxJsonBytes, ["role", "specialties", "interests", "done", "skipped"])));
    }
    const requireOperator = () => {
      if (!service.isOperator(user)) throw new HttpError(403, "frontier_operator_required", "Only an operator may change what the feed shows.");
    };

    if (parts.length === 1 && parts[0] === "status" && method === "GET") {
      // Opening the page is what the daily's audience is made of (plan §10.5.5).
      await service.markSeen?.(user);
      return conditional(await service.statusAnswer(req.headers["if-none-match"]));
    }
    if (parts.length === 2 && parts[0] === "items" && method === "GET") {
      return conditional(await service.getItem(user, parts[1], req.headers["if-none-match"]));
    }
    // A picture of a published item (contract B): the plugin's bytes, cached a day by the reader's browser under the id they hash to.
    if (parts.length === 2 && parts[0] === "media" && method === "GET") {
      const result = await service.media(user, parts[1], req.headers["if-none-match"]);
      const headers = { ETag: result.etag, "Cache-Control": "private, max-age=86400", Vary: "Cookie", "X-Content-Type-Options": "nosniff" };
      if (result.status === 304) {
        res.writeHead(304, headers);
        res.end();
        return true;
      }
      res.writeHead(200, { ...headers, "Content-Type": result.contentType, "Content-Length": result.bytes.length });
      res.end(result.bytes);
      return true;
    }
    if (parts.length === 3 && parts[0] === "items" && method === "POST" && ITEM_ACTIONS.includes(parts[2])) {
      // A hide may say why (`reason`, one of `FRONTIER_HIDE_REASONS`; absent or null is no reason); no other action takes a body.
      const body = await bodyOf(req, maxJsonBytes, parts[2] === "hide" ? HIDE_FIELDS : []);
      if (body.reason !== undefined && body.reason !== null && !FRONTIER_HIDE_REASONS.includes(body.reason)) {
        throw new HttpError(400, "frontier_payload_invalid", "The hide reason is not one the feed knows.");
      }
      return reply(await service.setItemState(user, parts[1], parts[2], parts[2] === "hide" ? { reason: body.reason ?? null } : undefined));
    }
    if (parts.length === 3 && parts[0] === "items" && method === "POST" && parts[2] === "save-to-library") {
      const body = await bodyOf(req, maxJsonBytes, ["projectId"]);
      const result = await service.saveToLibrary(user, parts[1], body);
      await audit("frontier.item.save-to-library", "completed", { userId: user.id, code: parts[1], detail: `${result.saved.kind}:${body.projectId}` });
      return reply(result);
    }
    if (parts.length === 3 && parts[0] === "items" && method === "POST" && parts[2] === "abstract-zh") {
      await bodyOf(req, maxJsonBytes, []);
      return reply(await service.abstractZh(user, parts[1]));
    }
    // The second wave's readers (build spec D.7).
    if (parts.length === 1 && parts[0] === "for-you" && method === "GET") {
      await service.markSeen?.(user);
      return reply(await service.forYou(user));
    }
    if (parts.length === 1 && parts[0] === "hot" && method === "GET") {
      // `?window=week|month`: that window's ranking instead of the current list.
      return reply(await service.hot(url.searchParams, user));
    }
    // Hot-event topics (c2-leads 2026-10-25, contract §T): 热榜's 「热点话题」 (`?status=active|recent&limit=N`) and one topic page.
    if (parts.length === 1 && parts[0] === "topics" && method === "GET") return reply(await service.topicList(user, url.searchParams));
    if (parts.length === 2 && parts[0] === "topics" && method === "GET") return reply(await service.topic(user, parts[1]));
    if (parts.length === 3 && parts[0] === "events" && parts[2] === "read" && method === "POST") {
      const body = await bodyOf(req, maxJsonBytes, ["mark"]);
      sendJson(res, 200, { data: await service.markEventRead(user, parts[1], body.mark) });
      return true;
    }
    if (parts.length === 2 && parts[0] === "events" && method === "GET") {
      const answer = await service.event(user, parts[1], url.searchParams);
      if (answer.redirect) {
        // A merged event's old id, permanently: relative, so it resolves under
        // whatever prefix this API is served at, and `fetch` follows it — with the order asked for, which the service checked.
        const order = url.searchParams.get("order");
        res.writeHead(308, { Location: `${encodeURIComponent(answer.redirect)}${order ? `?order=${encodeURIComponent(order)}` : ""}`, "Cache-Control": "private, no-cache", "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ data: { redirect: answer.redirect } }));
        return true;
      }
      return reply(answer);
    }
    if (parts.length === 1 && parts[0] === "dailies" && method === "GET") {
      return reply(await service.dailies(url.searchParams));
    }
    if (parts.length === 2 && parts[0] === "dailies" && method === "GET") {
      return reply(await service.dailyIssue(user, parts[1]));
    }
    if (parts.length === 1 && parts[0] === "weeklies" && method === "GET") return reply(await service.weeklies(url.searchParams));
    if (parts.length === 2 && parts[0] === "weeklies" && method === "GET") return reply(await service.weeklyIssue(user, parts[1]));
    if (parts.length === 1 && parts[0] === "monthlies" && method === "GET") return reply(await service.monthlies(url.searchParams));
    if (parts.length === 2 && parts[0] === "monthlies" && method === "GET") return reply(await service.monthlyIssue(user, parts[1]));
    if (parts.length === 1 && parts[0] === "sources" && method === "GET") {
      return reply(await service.sources(user, url.searchParams));
    }
    // 追踪 (c3-track 2026-10-25): the approvals, the guideline updates and the congresses, and one congress's hub.
    if (parts.length === 2 && parts[0] === "track" && method === "GET") {
      if (parts[1] === "approvals") return reply(await service.trackApprovals(user, url.searchParams));
      if (parts[1] === "guidelines") return reply(await service.trackGuidelines(user, url.searchParams));
      if (parts[1] === "congresses") return reply(await service.trackCongresses());
    }
    if (parts.length === 3 && parts[0] === "track" && parts[1] === "congresses" && method === "GET") return reply(await service.trackCongress(user, parts[2]));
    // The tag tree (2026-10-23): a specialty's 热门标签 or the search box's suggestions, one tag, and the operators' view of the tree.
    if (parts.length === 1 && parts[0] === "tags" && method === "GET") return reply(await service.tagList(url.searchParams));
    if (parts.length === 2 && parts[0] === "tags" && method === "GET") return reply(await service.tagDetail(parts[1]));
    if (parts.length === 2 && parts[0] === "ops" && parts[1] === "tags" && method === "GET") {
      requireOperator();
      return reply(await service.tagOverview());
    }
    if (parts.length === 5 && parts[0] === "ops" && parts[1] === "tags" && parts[2] === "changes" && parts[4] === "undo" && method === "POST") {
      requireOperator();
      await bodyOf(req, maxJsonBytes, []);
      const result = await service.undoTagChange(parts[3]);
      await audit("frontier.tag.undo", "completed", { userId: user.id, code: parts[3], detail: "" });
      return reply(result);
    }
    if (parts.length === 1 && parts[0] === "follows") {
      if (method === "GET") return reply(await service.listFollows(user));
      if (method === "POST") return reply(await service.createFollow(user, await bodyOf(req, maxJsonBytes, ["kind", "key", "label", "muted"])));
    }
    if (parts.length === 2 && parts[0] === "follows" && method === "DELETE") {
      return reply(await service.deleteFollow(user, parts[1]));
    }
    // The reader opened a follow's feed: what arrived before now is no longer new (c3-watch).
    if (parts.length === 3 && parts[0] === "follows" && parts[2] === "seen" && method === "POST") {
      await bodyOf(req, maxJsonBytes, []);
      return reply(await service.markFollowSeen(user, parts[1]));
    }
    if (parts.length === 4 && parts[0] === "ops" && parts[1] === "items" && method === "POST" && OPERATOR_ITEM_ACTIONS.includes(parts[3])) {
      requireOperator();
      const body = await bodyOf(req, maxJsonBytes, ["reason"]);
      if (body.reason != null && typeof body.reason !== "string") throw new HttpError(400, "frontier_operation_invalid", "reason must be a string.");
      const result = await service.operateItem(parts[2], parts[3], { reason: body.reason ?? null });
      await audit(`frontier.item.${parts[3]}`, "completed", { userId: user.id, code: result.item.id, detail: body.reason ?? "" });
      return reply(result);
    }
    if (parts.length === 4 && parts[0] === "ops" && parts[1] === "sources" && parts[3] === "enabled" && method === "POST") {
      requireOperator();
      const body = await bodyOf(req, maxJsonBytes, ["enabled"]);
      const result = await service.setSourceEnabled(parts[2], body.enabled);
      await audit("frontier.source.enabled", "completed", { userId: user.id, code: result.source.id, detail: `enabled=${result.source.enabled}` });
      return reply(result);
    }
    throw new HttpError(404, "not_found", "Frontier route not found.");
  };
}
