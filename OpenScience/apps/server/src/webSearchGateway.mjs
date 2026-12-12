// Open-web search, through DeepSeek's search API (owner, 2026-12-12: 「能换的都换成 deepseek 全家桶」).
//
// Every other evidence channel is a bibliographic API: it answers about papers
// that are already indexed. This one answers about everything else — a funding
// call, a conference programme, a registry a field uses, a method described on
// a lab's own pages — which is what a scoping run needs to widen a direction
// before it narrows one.
//
// The engine is DeepSeek's own search (`POST /v1/tools/search`, deepseekTools.mjs),
// asked with the control plane's DeepSeek key: the runtime posts a query to the
// server's own route and never learns the engine, the key or its address. It knows
// each result's day and site, rates the site's authority (0–4) and ranks the rows
// itself (`rerank_score`). It is paid per request and metered like a model call
// (purpose `web-search`).
//
// Until 2026-12-12 it answered beside a self-hosted SearXNG and Qwen's search on
// Bailian, merged round by round. SearXNG answered 1 of 20 medical queries from the
// Beijing host (2026-09-22), and the owner moved the platform's search to DeepSeek
// alone; both were deleted with their settings and their container.
//
// What a request names beyond the words becomes DeepSeek's own query operators
// (recorded 2026-12-12 from the production host): a language is `lang:<code>`, a
// time range is `after:<day>`, counted back from today in Beijing, which is how
// DeepSeek dates a result. The engine takes at most 128 characters in all, so a
// filter that does not fit beside the words is left out and the answer says so.
import { DEEPSEEK_SEARCH_MAX_QUERY, DeepSeekToolError, createDeepSeekTools } from "./deepseekTools.mjs";
import { createProjectGatewayLimit } from "./projectGatewayLimit.mjs";

const gatewayPath = "/internal/search/v1/query";
const maxResults = 25;
const maxSnippetLength = 700;
// The SearXNG categories a runtime image of before 2026-12-12 may still send while it runs: accepted and not used, so
// a conversation that began before the switch does not fail its searches. Build to delete: once no runtime of an
// older image is left, the field goes with this list.
const retiredCategories = new Set(["general", "science", "news", "it", "files"]);
const allowedTimeRanges = new Map([["day", 1], ["week", 7], ["month", 30], ["year", 365]]);
const allowedLanguages = /^[a-z]{2}(?:-[A-Z]{2})?$/;

class WebSearchGatewayError extends Error {
  constructor(status, code, message, retryAfterSeconds = null) {
    super(message);
    this.status = status;
    this.code = code;
    /** When to ask again, for a refusal that is a pace and not a verdict (whole seconds). */
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** @param {number} status @param {string} code @param {string} message @param {number | null} [retryAfterSeconds] */
function gatewayError(status, code, message, retryAfterSeconds = null) {
  return new WebSearchGatewayError(status, code, message, Number.isSafeInteger(retryAfterSeconds) ? retryAfterSeconds : null);
}

function sendJson(res, status, payload, headers = {}) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(body.length),
    "cache-control": "no-store",
    ...headers,
  });
  res.end(body);
}

function sendError(res, error, onFailure) {
  const status = error instanceof WebSearchGatewayError ? error.status : 500;
  const code = error instanceof WebSearchGatewayError ? error.code : "web_search_gateway_failed";
  const message = error instanceof WebSearchGatewayError ? error.message : "Web search failed.";
  // See the note in modelGateway.sendError.
  if (typeof onFailure === "function") {
    onFailure({ code, status, truncated: res.headersSent && !res.writableEnded, upstream: error?.upstream ?? null });
  }
  // A pace the project was held to says when to come back, in the body and in the header, as the public-source gateway's does.
  const retryAfter = error instanceof WebSearchGatewayError && Number.isSafeInteger(error.retryAfterSeconds) ? error.retryAfterSeconds : null;
  sendJson(res, status, { error: message, code, ...(retryAfter !== null ? { retryAfterSeconds: retryAfter } : {}) },
    retryAfter !== null ? { "retry-after": String(retryAfter) } : {});
}

function bearerToken(req) {
  const header = String(req.headers?.authorization ?? "");
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) throw gatewayError(401, "web_search_gateway_token_missing", "Web search authentication failed.");
  return match[1].trim();
}

async function readJsonBody(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw gatewayError(413, "web_search_request_too_large", "The web-search request was too large.");
    chunks.push(chunk);
  }
  if (total === 0) throw gatewayError(400, "web_search_request_invalid", "The web-search request body was empty.");
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (value == null || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
    return value;
  } catch {
    throw gatewayError(400, "web_search_request_invalid", "The web-search request body was not a JSON object.");
  }
}

function validatedRequest(body) {
  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query || /[\r\n\0]/.test(query)) {
    throw gatewayError(400, "web_search_query_invalid", "The web-search query is missing or malformed.");
  }
  if (query.length > DEEPSEEK_SEARCH_MAX_QUERY) {
    throw gatewayError(400, "web_search_query_invalid", `The search engine takes a query of at most ${DEEPSEEK_SEARCH_MAX_QUERY} characters; shorten it.`);
  }
  const limitValue = body.limit == null ? 10 : Number(body.limit);
  if (!Number.isInteger(limitValue) || limitValue < 1 || limitValue > maxResults) {
    throw gatewayError(400, "web_search_limit_invalid", `The web-search limit must be an integer between 1 and ${maxResults}.`);
  }
  if (body.categories != null) {
    const requested = Array.isArray(body.categories) ? body.categories : [body.categories];
    if (requested.some((value) => !retiredCategories.has(String(value).trim().toLowerCase()))) {
      throw gatewayError(400, "web_search_categories_invalid", "The web-search request names an unknown category.");
    }
  }
  let language = null;
  if (body.language != null) {
    language = String(body.language).trim();
    if (!allowedLanguages.test(language)) {
      throw gatewayError(400, "web_search_language_invalid", "The web-search language must be an IETF tag such as zh or en-US.");
    }
  }
  let timeRange = null;
  if (body.timeRange != null) {
    timeRange = String(body.timeRange).trim().toLowerCase();
    if (!allowedTimeRanges.has(timeRange)) {
      throw gatewayError(400, "web_search_time_range_invalid", `The web-search timeRange must be one of: ${[...allowedTimeRanges.keys()].join(", ")}.`);
    }
  }
  return { query, limit: limitValue, language, timeRange };
}

/**
 * The query DeepSeek is sent: the words, then the time range and the language as its own operators, each only where it
 * fits in the engine's 128 characters (the time range first: a recent result is what a range asks for). A filter that
 * does not fit is named in `dropped`, never applied some other way.
 * @param {{ query: string, language: string | null, timeRange: string | null }} request @param {Date} [now]
 * @returns {{ engineQuery: string, dropped: string[] }}
 */
export function deepseekQuery(request, now = new Date()) {
  /** @type {Array<[string, string]>} */
  const filters = [];
  if (request.timeRange) {
    const days = allowedTimeRanges.get(request.timeRange) ?? 0;
    // Beijing's day, as DeepSeek dates a result, counted back from today there.
    const day = new Date(now.getTime() + 8 * 3_600_000 - days * 86_400_000).toISOString().slice(0, 10);
    filters.push(["timeRange", `after:${day}`]);
  }
  if (request.language) filters.push(["language", `lang:${request.language.slice(0, 2).toLowerCase()}`]);
  let engineQuery = request.query;
  const dropped = [];
  for (const [name, operator] of filters) {
    if (engineQuery.length + 1 + operator.length <= DEEPSEEK_SEARCH_MAX_QUERY) engineQuery = `${engineQuery} ${operator}`;
    else dropped.push(name);
  }
  return { engineQuery, dropped };
}

/** Trim one result to what a reader of the report needs: the page, its words around the query, the day, and the site
 *  with DeepSeek's rating of its authority (0–4) where the engine gave them.
 *  @returns {{ title: string, url: string, snippet: string, engine: string | null, publishedDate: string | null, site?: string, authority?: number } | null} */
function normalizedRow(row) {
  const url = typeof row?.url === "string" ? row.url.trim() : "";
  if (!url || !/^https?:\/\//i.test(url)) return null;
  const snippet = String(row?.content ?? "").replace(/\s+/g, " ").trim();
  return {
    title: String(row?.title ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || url,
    url,
    snippet: snippet.length > maxSnippetLength ? `${snippet.slice(0, maxSnippetLength)}…` : snippet,
    engine: String(row?.engine ?? "").trim() || null,
    publishedDate: typeof row?.publishedDate === "string" ? row.publishedDate : null,
    ...(typeof row?.site === "string" && row.site ? { site: row.site } : {}),
    ...(Number.isInteger(row?.authority) ? { authority: row.authority } : {}),
  };
}

/** The engine's rows up to `limit`, its best first, and a page it returned twice (`#` or `?` variants) once.
 *  @param {any[]} rows @param {number} limit */
function resultRows(rows, limit) {
  const keyOf = (/** @type {{ url: string }} */ row) => row.url.replace(/[#?].*$/, "").toLowerCase();
  const seen = new Set();
  const results = [];
  for (const row of rows.map(normalizedRow)) {
    if (!row || seen.has(keyOf(row))) continue;
    seen.add(keyOf(row));
    results.push(row);
    if (results.length >= limit) break;
  }
  return results;
}

/**
 * Whether this deployment's gateway has an engine to ask: DeepSeek's search, switched on, with the control plane's
 * DeepSeek key. What decides whether a runtime is offered `web_search` at all (runtimeManager).
 * @param {any} config
 */
export function webSearchHasEngine(config) {
  return config.webSearchDeepseekEnabled !== false && Boolean(String(config.deepseekApiKey ?? "").trim());
}

/**
 * The search refused in DeepSeek's words. A content-policy refusal (403) is its own named code: rewording the query is
 * the one thing that can change it.
 * @param {unknown} error
 */
function deepseekSearchError(error) {
  if (!(error instanceof DeepSeekToolError)) return error;
  const upstream = error.upstream ? { upstream: error.upstream } : {};
  switch (error.outcome) {
    case "content_refused":
      return Object.assign(gatewayError(403, "web_search_content_refused", "The search engine declined this query under its content policy; reword it, or read a known page directly."), upstream);
    case "shed":
    case "rate_limited":
      return Object.assign(gatewayError(429, "web_search_rate_limited", "The search engine is at its request rate; retry in a moment."), upstream);
    case "timeout":
      return Object.assign(gatewayError(504, "web_search_timeout", "The web-search backend timed out."), upstream);
    case "budget":
    case "unrecordable":
      return gatewayError(503, "web_search_unavailable", error.message);
    case "unavailable":
      return gatewayError(502, "web_search_unavailable", "The web-search backend is temporarily unavailable.");
    case "response_invalid":
      return Object.assign(gatewayError(502, "web_search_response_invalid", "The web-search backend returned an unreadable response."), upstream);
    default:
      return Object.assign(gatewayError(502, "web_search_upstream_error", `The web-search backend returned HTTP ${error.status || "an error"}.`), upstream);
  }
}

/**
 * The search itself, for the gateway's HTTP door and for the control plane's own callers (ct-mix 2026-10-24: the frontier
 * feed's lead triggers search under the module's purpose and budget, in-process, never through a runtime token). `run`
 * takes a request already validated and the identity the engine's requests are booked to; `search` validates a body the
 * way the door does and holds the gateway's own deadline. Both answer the door's `{ data, warnings }` or throw its named
 * errors.
 * @param {any} config
 * @param {{ fetchImpl?: typeof fetch, usageLedger?: any, attributeRun?: ((input: { userId: string, projectId: string, sessionId: string | null }) => Promise<string | null>) | null, deepseekTools?: ReturnType<typeof createDeepSeekTools> | null, now?: () => Date }} [options]
 *   `usageLedger` / `attributeRun`: what the engine's requests are booked in
 *   and which run they are charged to, as for the model gateway.
 *   `deepseekTools`: the process's one DeepSeek tools client (its pacer is the
 *   account's rate); without one, a client of this handler's own is made.
 *   `now`: the clock a time range is counted back from (a test's).
 */
export function createWebSearch(config, { fetchImpl = fetch, usageLedger = null, attributeRun = null, deepseekTools = null, now = () => new Date() } = {}) {
  const deepseek = deepseekTools ?? createDeepSeekTools(config, { fetchImpl, usageLedger, attributeRun });
  /**
   * @param {{ query: string, limit: number, language: string | null, timeRange: string | null }} request
   * @param {any} caller @param {AbortController} controller
   */
  async function run(request, caller, controller) {
    if (!deepseek.searchEnabled) {
      throw gatewayError(
        503,
        "web_search_unconfigured",
        "Open-web search is not configured for this deployment. A page whose address is known can still be read; for published literature the bibliographic databases are one option.",
      );
    }
    const { engineQuery, dropped } = deepseekQuery(request, now());
    let rows;
    try {
      rows = await deepseek.search({ query: engineQuery, limit: request.limit }, { caller, signal: controller.signal });
    } catch (error) {
      if (controller.signal.reason?.name === "TimeoutError" && !(error instanceof DeepSeekToolError)) {
        throw gatewayError(504, "web_search_timeout", "The web-search backend timed out.");
      }
      throw deepseekSearchError(error);
    }
    const results = resultRows(rows ?? [], request.limit);
    return {
      data: {
        query: request.query,
        language: request.language,
        timeRange: request.timeRange,
        results,
        engines: results.length ? ["deepseek"] : [],
        unresponsiveEngines: [],
      },
      warnings: [
        // Neutral since 2026-10-12: it read "unreviewed pages, not indexed literature", which is how an evidence
        // review weighs a web page and wrong for a release schedule or a policy text, where the page is the source.
        "Results are search hits, not the pages themselves: read a page before relying on it, and cite the page's own address.",
        ...(results.length === 0
          ? ["The engine returned no result for this query; this is not evidence that the topic is unoccupied."]
          : []),
        ...(dropped.length
          ? [`The query left no room for the ${dropped.map((name) => (name === "timeRange" ? "time range" : "language")).join(" and ")} filter (the engine takes ${DEEPSEEK_SEARCH_MAX_QUERY} characters in all), so it was searched without it; a shorter query keeps it.`]
          : []),
      ],
    };
  }
  return {
    run,
    /** Whether this deployment has an engine to ask (`webSearchHasEngine`). */
    get hasEngine() { return webSearchHasEngine(config); },
    /**
     * One search for a control-plane caller: the body validated as the door validates it, under the gateway's deadline.
     * @param {Record<string, unknown>} body @param {{ caller: any }} context
     */
    async search(body, { caller }) {
      const request = validatedRequest(body);
      const controller = new AbortController();
      const timeoutMs = Math.max(1_000, Number(config.webSearchTimeoutMs) || 30_000);
      const timeout = setTimeout(() => controller.abort(new DOMException("Web search timed out.", "TimeoutError")), timeoutMs);
      timeout.unref?.();
      try {
        return await run(request, caller, controller);
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}

/**
 * @param {any} config @param {any} runtimeManager
 * @param {Parameters<typeof createWebSearch>[1] & { service?: ReturnType<typeof createWebSearch> | null }} [options]
 *   `service`: the process's one search (`createWebSearch`), shared with the control plane's own callers; without one, a
 *   search of this handler's own is made from the other options.
 */
export function createWebSearchGatewayHandler(config, runtimeManager, { service = null, ...options } = {}) {
  const search = service ?? createWebSearch(config, options);
  // Searches in one minute from one project's runtime: DeepSeek's rate and price are the account's and per request.
  const projectLimit = createProjectGatewayLimit({ gateway: "search", ratePerMinute: config.businessRateLimitsEnabled === false ? 0 : Number(config.webSearchProjectRatePerMinute ?? 300) });
  return async function webSearchGatewayHandler(req, res, onFailure) {
    if (req.method !== "POST" || new URL(req.url ?? "/", "http://localhost").pathname !== gatewayPath) {
      sendError(res, gatewayError(404, "not_found", "Not found."), onFailure);
      return;
    }
    const controller = new AbortController();
    const timeoutMs = Math.max(1_000, Number(config.webSearchTimeoutMs) || 30_000);
    const timeout = setTimeout(() => controller.abort(new DOMException("Web search timed out.", "TimeoutError")), timeoutMs);
    timeout.unref?.();
    try {
      const token = bearerToken(req);
      let caller;
      try {
        caller = runtimeManager.assertActiveModelGatewayToken(token);
      } catch {
        throw gatewayError(401, "web_search_gateway_token_invalid", "Web search authentication failed.");
      }
      const refused = projectLimit.admit(caller);
      if (refused) {
        throw gatewayError(429, "web_search_project_rate_limited", `This project may make ${projectLimit.ceiling} web searches a minute; ask again in ${refused.retryAfterSeconds} s.`, refused.retryAfterSeconds);
      }
      const request = validatedRequest(await readJsonBody(req, 8 * 1024));
      sendJson(res, 200, await search.run(request, caller, controller));
    } catch (error) {
      sendError(res, error, onFailure);
    } finally {
      clearTimeout(timeout);
    }
  };
}

export const WEB_SEARCH_GATEWAY_PATH = gatewayPath;
export const WEB_SEARCH_MAX_RESULTS = maxResults;
