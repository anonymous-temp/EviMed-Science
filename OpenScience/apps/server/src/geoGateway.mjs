// 「循证 GEO」 for the runtime's `geo_read`, `geo_write` and
// `social_posts_search` tools (build spec 2026-09-25 §4).
//
// The same shape as every internal gateway (layer 3): one path prefix, one
// handler, closed fields, and the runtime's own model-gateway token as the
// only credential. The token — never anything the runtime says — names the
// account and the project, and the project names the GEO project: there is no
// id parameter a run could point at another account's data.
//
//   POST /internal/geo/v1/read    {what, filter?}          → the page's shapes (geoService.runtimeRead)
//   POST /internal/geo/v1/write   {what, items? | data?}   → {ok, ids, issues[]} (geoWrites.mjs)
//   POST /internal/geo/v1/social  {query, platforms, sort?, limit?} → minimised posts (socialCrawlClient.mjs); `pending` carries a jobId
//   POST /internal/geo/v1/social_job {jobId}              → read on a job this user and project started (same shapes)
//
// Hidden knowledge:
//
// - Switched off, or not open to this account, answers `geo_disabled`; a read
//   or write from a conversation outside a GEO project answers
//   `geo_no_project` (the tool reports that as a warning: nothing is wrong,
//   there is simply no project data here). The social search reads no project
//   data and answers in any conversation of an account the module is open to.
//   The runtime is normally not even given the address when the module is off
//   (`runtimeManager.mjs`); `geo_disabled` is for a runtime started before the
//   switch moved. Either way the run goes on with its other tools.
// - A write refuses item by item: a 200 with `ok: false` and the issues is a
//   write that wrote nothing, not an error. An error code here means the call
//   itself could not be read — a `what` outside the vocabulary, a payload of
//   the wrong shape, a filter with an unknown engine — or could not be stored:
//   a constraint of the database's own that the write module did not check
//   (`geo_write_rejected`, 422) is this payload's fault and the run corrects
//   it; it is not an outage the run gives up on.
// - What failed underneath (a database's SQLSTATE) is the operator's to know
//   and never the run's: its code goes to `report`, the run hears
//   `geo_gateway_unavailable` — or, for the constraint above, the named
//   refusal without the code.
// - Only this file's error codes are double-quoted string literals starting
//   `geo_` or `social_posts_`: `agentRuns.test.mjs` scans them and holds every
//   one classified recoverable or terminal.

import {
  GEO_ENGINES, GEO_POOLS, GEO_READ_WHATS, GEO_SOCIAL_PLATFORMS, GEO_SOCIAL_SORTS, GEO_WRITE_WHATS, parseGeoActionKey,
} from "@evimed/domain";
import { geoRowIdShape, geoRuntimeWrite } from "./geoWrites.mjs";
import { GEO_SCOPE_FIELDS, GEO_ERROR_FILTER_FIELDS, GEO_SOURCE_PAGE_FIELDS, geoReadPage, normalizeGeoMember, normalizeGeoReadScope, geoReadScopeInput, geoErrorFilters, geoSourcePage } from "./geoReadScope.mjs";
import { GEO_ANALYSIS_FIELDS, normalizeGeoAnalysisView } from "./geoAnalysis.mjs";
import { GEO_ANALYSIS_DESCRIPTOR_FIELDS } from "./geoAnalysisRegistry.mjs";
import { HttpError } from "./security.mjs";
import { SOCIAL_DEFAULT_LIMIT, SOCIAL_MAX_LIMIT, SOCIAL_MAX_QUERY_LENGTH } from "./socialCrawlClient.mjs";

const gatewayPath = "/internal/geo/v1";
const operations = Object.freeze(["read", "write", "social", "social_job"]);
/** Calls one project may make per minute, per operation: the ceiling of a loop, not of a run. */
const windowLimits = Object.freeze({ read: 120, write: 60, social: 12, social_job: 12 });
const requestLimits = Object.freeze({ read: 16 * 1024, write: 300 * 1024, social: 8 * 1024, social_job: 1024 });
/** Reads and writes answer within ten seconds; a social crawl within the channel's own timeout. */
const answerBudgetMs = 10_000;
const readFilterFields = Object.freeze([...new Set([...GEO_ANALYSIS_FIELDS, ...GEO_SCOPE_FIELDS, ...GEO_ERROR_FILTER_FIELDS, ...GEO_SOURCE_PAGE_FIELDS, "audience", "questionId", "sourceId", "strategyVersion", "planContextRef", "targetKey", "url", "key", "limit", "offset", "member"])]);
/**
 * The write module's refusals of a whole call, which reach the run as they are; the last three are a diagnosis start's or
 * recovery's, each with its own next step (a new request key; a cell that has had its recovery; the person's acceptance of a
 * possible second charge), so folding them into an invalid payload hid the one that needs the person (2026-10-25).
 */
const passThroughCodes = new Set(["geo_write_what_invalid", "geo_write_payload_invalid", "geo_write_rejected", "geo_request_too_large", "geo_read_what_invalid", "geo_read_filter_invalid",
  "geo_request_key_conflict", "geo_recovery_exhausted", "geo_recovery_acknowledgment_required"]);

class GeoGatewayError extends Error {
  /** @param {number} status @param {string} code @param {string} message */
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** @param {number} status @param {string} code @param {string} message */
const gatewayError = (status, code, message) => new GeoGatewayError(status, code, message);

/** @param {any} res @param {number} status @param {unknown} payload */
function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": String(body.length), "cache-control": "no-store" });
  res.end(body);
}

/** Past this, a body is not drained but cut off. */
const drainLimit = 4 * 1024 * 1024;

/**
 * A request body as one JSON object. A body over the limit is drained (up to
 * four megabytes) before the 413 goes out: answering mid-upload resets the
 * connection, and the run would read a reset as an unreachable gateway — a
 * retry — instead of a write it has to make smaller.
 * @param {any} req @param {number} maxBytes
 */
async function readJsonBody(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > drainLimit) throw gatewayError(413, "geo_request_too_large", "The GEO request was too large.");
    if (total <= maxBytes) chunks.push(chunk);
  }
  if (total > maxBytes) throw gatewayError(413, "geo_request_too_large", "The GEO request was too large.");
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (value == null || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
    return /** @type {Record<string, any>} */ (value);
  } catch {
    throw gatewayError(400, "geo_request_invalid", "The GEO request was not a JSON object.");
  }
}

/** @param {Record<string, any>} body @param {readonly string[]} allowed */
function onlyFields(body, allowed) {
  if (Object.keys(body).some((key) => !allowed.includes(key))) {
    throw gatewayError(400, "geo_request_invalid", `The GEO request takes only: ${allowed.join(", ")}.`);
  }
}

/** @param {Record<string, any>} body */
function readRequest(body) {
  onlyFields(body, ["what", "filter"]);
  if (typeof body.what !== "string" || !GEO_READ_WHATS.includes(body.what)) {
    throw gatewayError(400, "geo_read_what_invalid", `what must be one of: ${GEO_READ_WHATS.join(", ")}.`);
  }
  const raw = body.filter ?? {};
  if(body.what==="analysis"&&Object.keys(raw).some(key=>![...GEO_SCOPE_FIELDS,...GEO_ANALYSIS_FIELDS,"planContextRef"].includes(key)))throw gatewayError(400,"geo_read_filter_invalid","Use only the supported analysis selectors.");
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some((key) => !readFilterFields.includes(key))) {
    throw gatewayError(400, "geo_read_filter_invalid", `filter takes only: ${readFilterFields.join(", ")}.`);
  }
  if (body.what !== "analysis" && [...GEO_ANALYSIS_DESCRIPTOR_FIELDS.filter(key=>key!=="strategyVersion"), "rowKey", "columnKey", "expectedDigest"].some(key => raw[key] != null)) throw gatewayError(400, "geo_read_filter_invalid", "Analysis fields require what=analysis.");
  /** @type {Record<string, any>} */
  const filter = {};
  for (const key of ["round", "groupId", "questionId", "sourceId"]) {
    if (raw[key] == null) continue;
    if (!geoRowIdShape(raw[key])) throw gatewayError(400, "geo_read_filter_invalid", `filter.${key} is not an id.`);
    /** @type {any} */ (filter)[key] = raw[key];
  }
  for (const name of ["strategyVersion", "planContextRef", "url"]) if (raw[name] != null) filter[name] = raw[name];
  if (raw.strategyVersion != null && (!Number.isSafeInteger(raw.strategyVersion) || raw.strategyVersion < 1)) throw gatewayError(400, "geo_read_filter_invalid", "strategyVersion must be positive.");
  if (raw.planContextRef != null && !/^gpc_[a-f0-9]{64}$/.test(raw.planContextRef)) throw gatewayError(400, "geo_read_filter_invalid", "Invalid plan context.");
  if (raw.targetKey != null) {
    if (body.what !== "signal" || typeof raw.targetKey !== "string" || !raw.targetKey || raw.targetKey.length > 160) throw gatewayError(400, "geo_read_filter_invalid", "Choose an exact preserved signal target.");
    filter.targetKey = raw.targetKey;
  }
  if (body.what === "signal" && (!raw.planContextRef || Object.keys(raw).some(key => !["planContextRef", "targetKey", "limit", "offset"].includes(key)))) throw gatewayError(400, "geo_read_filter_invalid", "Read only the bound signal input.");
  if (raw.version != null) {
    if (!Number.isSafeInteger(raw.version) || raw.version < 1) throw gatewayError(400, "geo_read_filter_invalid", "version must be a positive integer.");
    filter.version = raw.version;
  }
  // An action is named by its key (`kind:group:ref`, as the list shows it), not by an id: a key of another shape is not one.
  if (raw.key != null) {
    if (!parseGeoActionKey(raw.key)) throw gatewayError(400, "geo_read_filter_invalid", "filter.key is not an action key: copy it from the list (kind:group:ref).");
    filter.key = raw.key;
  }
  if (typeof raw.audience === "string") filter.audience = raw.audience.slice(0, 120);
  if (raw.engine != null) {
    if (!GEO_ENGINES.includes(raw.engine)) throw gatewayError(400, "geo_read_filter_invalid", `filter.engine must be one of: ${GEO_ENGINES.join(", ")}.`);
    filter.engine = raw.engine;
  }
  if (raw.pool != null) {
    if (!GEO_POOLS.includes(raw.pool)) throw gatewayError(400, "geo_read_filter_invalid", `filter.pool must be one of: ${GEO_POOLS.join(", ")}.`);
    filter.pool = raw.pool;
  }
  geoReadPage(raw);
  if (raw.limit != null) filter.limit = raw.limit;
  if (raw.offset != null) filter.offset = raw.offset;
  normalizeGeoReadScope(geoReadScopeInput(raw));
  geoErrorFilters(raw);
  if(raw.errorFingerprint!=null&&body.what!=="diagnosis")throw gatewayError(400,"geo_read_filter_invalid","An exact error group belongs to diagnosis.");
  if(body.what==="analysis"&&GEO_ERROR_FILTER_FIELDS.some(key=>raw[key]!=null))throw gatewayError(400,"geo_read_filter_invalid","Error list filters do not apply to analysis.");
  geoSourcePage(raw);
  for (const name of GEO_SOURCE_PAGE_FIELDS) if (raw[name] != null) filter[name] = raw[name];
  for (const name of [...GEO_SCOPE_FIELDS, ...GEO_ERROR_FILTER_FIELDS]) if (raw[name] != null) filter[name] = raw[name];
  if (body.what === "analysis" && raw.planContextRef) {
    if (Object.keys(raw).some(key => !["planContextRef","limit","offset","rowKey","columnKey"].includes(key))
      || (raw.rowKey != null || raw.columnKey != null) && (typeof raw.rowKey !== "string" || !raw.rowKey || raw.rowKey.length > 160 || raw.columnKey !== "objects"))
      throw gatewayError(400, "geo_read_filter_invalid", "Read the frozen analysis without replacing its selection.");
    if (raw.rowKey != null) { filter.rowKey = raw.rowKey; filter.columnKey = "objects"; }
  }
  if (body.what === "analysis" && !raw.planContextRef) {
    Object.assign(filter, normalizeGeoAnalysisView(Object.fromEntries(GEO_ANALYSIS_DESCRIPTOR_FIELDS.filter(key => raw[key] != null).map(key => [key, raw[key]]))));
    for(const key of ["rowKey","columnKey"])if(raw[key]!=null){if(typeof raw[key]!=="string"||raw[key].length>160)throw gatewayError(400,"geo_read_filter_invalid","Invalid aggregate member.");filter[key]=raw[key];}
    if (raw.expectedDigest != null) {
      if (!/^[a-f0-9]{64}$/.test(raw.expectedDigest)) throw gatewayError(400, "geo_read_filter_invalid", "Invalid analysis digest.");
      filter.expectedDigest = raw.expectedDigest;
    }
  }
  if (raw.member != null) filter.member = normalizeGeoMember(raw.member);
  return { what: body.what, filter };
}

/** @param {Record<string, any>} body */
function writeRequest(body) {
  onlyFields(body, ["what", "items", "data", "planContextRef", "promptRequestId"]);
  if (typeof body.what !== "string" || !GEO_WRITE_WHATS.includes(body.what)) {
    throw gatewayError(400, "geo_write_what_invalid", `what must be one of: ${GEO_WRITE_WHATS.join(", ")}.`);
  }
  if (body.items != null && body.data != null) throw gatewayError(400, "geo_write_payload_invalid", "A write carries items or data, not both.");
  return { what: body.what, body: { items: body.items, data: body.data }, planContextRef: body.planContextRef, promptRequestId: body.promptRequestId };
}

/** @param {Record<string, any>} body @param {number} maxPlatforms the deployment's bound on platforms in one call (`geoSocialMaxPlatforms`) */
function socialRequest(body, maxPlatforms) {
  onlyFields(body, ["query", "platforms", "sort", "limit"]);
  const query = typeof body.query === "string" ? body.query.replace(/\s+/g, " ").trim() : "";
  if (!query || [...query].length > SOCIAL_MAX_QUERY_LENGTH || [...query].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
    throw gatewayError(400, "social_posts_query_invalid", `query must be text of 1 to ${SOCIAL_MAX_QUERY_LENGTH} characters.`);
  }
  // The collector serves a job's platforms one at a time (30-120 s each) and a call waits one deadline: the bound is what fits, and the
  // others are asked in another call, not dropped here.
  const most = Math.max(1, Math.min(GEO_SOCIAL_PLATFORMS.length, Number.isSafeInteger(maxPlatforms) ? maxPlatforms : GEO_SOCIAL_PLATFORMS.length));
  if (!Array.isArray(body.platforms) || body.platforms.length < 1 || new Set(body.platforms).size !== body.platforms.length
    || body.platforms.some((platform) => !GEO_SOCIAL_PLATFORMS.includes(platform))) {
    throw gatewayError(400, "social_posts_platform_invalid", `Name one to ${most} distinct platforms from: ${GEO_SOCIAL_PLATFORMS.join(", ")}.`);
  }
  if (body.platforms.length > most) {
    throw gatewayError(400, "social_posts_platform_invalid", `At most ${most} platform${most === 1 ? "" : "s"} per call (the collector serves them one at a time, 30-120 s each): ask the others in another call.`);
  }
  const platforms = body.platforms;
  if (body.sort != null && !GEO_SOCIAL_SORTS.includes(body.sort)) {
    throw gatewayError(400, "social_posts_sort_invalid", `sort must be one of: ${GEO_SOCIAL_SORTS.join(", ")}.`);
  }
  const limit = body.limit == null ? SOCIAL_DEFAULT_LIMIT : body.limit;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > SOCIAL_MAX_LIMIT) {
    throw gatewayError(400, "social_posts_limit_invalid", `limit must be a whole number from 1 to ${SOCIAL_MAX_LIMIT}.`);
  }
  return { query, platforms, sort: body.sort ?? "hot", limit };
}

/** What the job ledger's refusals say to the run; any other failure stays the gateway's own. @param {any} error */
function socialJobError(error) {
  switch (error?.code) {
    case "social_posts_job_unknown":
      return gatewayError(404, "social_posts_job_unknown", "This project started no social search with that jobId, or it is more than a day old: search again.");
    case "social_posts_job_invalid":
      return gatewayError(400, "social_posts_job_invalid", "jobId is the 32-character id a pending social_posts_search returned.");
    case "social_posts_job_unavailable":
      return gatewayError(503, "social_posts_job_unavailable", "The record of social searches could not be read; read the job again shortly.");
    default:
      return error;
  }
}

/** @param {Record<string, any>} body */
function socialJobRequest(body) {
  onlyFields(body, ["jobId"]);
  if (typeof body.jobId !== "string" || !/^[a-fA-F0-9]{32}$/.test(body.jobId)) {
    throw gatewayError(400, "social_posts_job_invalid", "jobId is the 32-character id a pending social_posts_search returned.");
  }
  return { jobId: body.jobId };
}

/**
 * The gateway's base address as the runtime may know it: empty when the
 * module is off, so the tools answer "disabled" without a request. Derived
 * from the model gateway's address, as the frontier gateway's is — the same
 * server at the same address.
 * @param {any} config @returns {string}
 */
export function geoGatewayProviderUrl(config) {
  if (!config?.geoEnabled) return "";
  let url;
  try { url = new URL(String(config.modelGatewayInternalUrl ?? "")); } catch { return ""; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return "";
  url.pathname = gatewayPath;
  url.search = "";
  url.hash = "";
  return url.href;
}

/**
 * The bounded metric label of a gateway path.
 * @param {string} pathname
 */
export function geoGatewayRoutePattern(pathname) {
  const operation = pathname.slice(gatewayPath.length + 1);
  return operations.includes(operation) ? pathname : `${gatewayPath}/:operation`;
}

/**
 * @param {any} config
 * @param {any} runtimeManager
 * @param {{ geo: { service: any, store: any, social?: any, renameProject?: any, articleGate?: any, articleExists?: any } | null, report?: (code: string) => void, budgetMs?: number }} dependencies
 *   `geo` is the composed module or null when it is off; `report` hears the code of a failure the run is only told was one
 */
export function createGeoGatewayHandler(config, runtimeManager, { geo, report = () => {}, budgetMs = answerBudgetMs }) {
  /** @type {Map<string, { until: number, count: number }>} */
  const windows = new Map();
  return async function geoGatewayHandler(/** @type {any} */ req, /** @type {any} */ res, /** @type {any} */ onFailure) {
    let operation = "";
    try {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      operation = pathname.startsWith(`${gatewayPath}/`) ? pathname.slice(gatewayPath.length + 1) : "";
      if (req.method !== "POST" || !operations.includes(operation)) throw gatewayError(404, "not_found", "Not found.");
      const header = String(req.headers?.authorization ?? "").trim();
      const token = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim();
      if (!token) throw gatewayError(401, "geo_gateway_token_missing", "GEO gateway authentication failed.");
      let identity;
      try { identity = runtimeManager.assertActiveModelGatewayToken(token); } catch {
        throw gatewayError(401, "geo_gateway_token_invalid", "GEO gateway authentication failed.");
      }
      if (!config.geoEnabled || !geo?.service) {
        throw gatewayError(503, "geo_disabled", "循证 GEO is switched off for this deployment; answer without the platform's GEO data.");
      }
      const user = { id: String(identity.userId) };
      if (!geo.service.allows(user)) {
        throw gatewayError(503, "geo_disabled", "循证 GEO is not open to this account; answer without the platform's GEO data.");
      }
      const body = await readJsonBody(req, /** @type {Record<string, number>} */ (requestLimits)[operation]);
      // These writes only update this project's own records; research, diagnosis and social calls can launch external work.
      const ordinaryWrite = operation === "write" && ["value", "product", "claims", "preview_questions", "questions", "lock_questions", "journey", "strategy", "actions", "sources", "targets", "articles", "owned_links", "placement_plan", "step"].includes(String(body?.what));
      const now = Date.now();
      for (const [key, window] of windows) if (window.until <= now) windows.delete(key);
      const key = `${identity.userId}\u0000${identity.projectId}\u0000${operation}`;
      const window = windows.get(key) ?? { until: now + 60_000, count: 0 };
      windows.set(key, window);
      if ((config.businessRateLimitsEnabled !== false || (operation !== "read" && !ordinaryWrite)) && ++window.count > /** @type {Record<string, number>} */ (windowLimits)[operation]) {
        throw gatewayError(429, "geo_gateway_rate_limited", "Too many GEO calls in a minute.");
      }
      const social = operation === "social" || operation === "social_job";
      const project = social ? null : await geo.store.projectByControlProject(String(identity.userId), String(identity.projectId));
      if (!social && !project) {
        throw gatewayError(404, "geo_no_project", "This conversation is not in a 循证 GEO project; open the GEO project's conversation to read or write its data.");
      }
      let work;
      let budget = budgetMs;
      if (operation === "read") {
        const request = readRequest(body);
        work = async () => ({ what: request.what, ...(await geo.service.runtimeRead(project, request.what, request.filter)) });
      } else if (operation === "write") {
        const request = writeRequest(body);
        work = async () => {
          if (request.planContextRef || ["strategy", "actions", "targets"].includes(request.what) && await geo.service.planContexts?.activeScoped(project)) throw gatewayError(409, "geo_plan_file_required", "Scoped plan writes require the producing run's strategy.json deliverable. Preserve it in the normal deliverable folder; run-end import binds the actual request. A project token cannot attest a native tool call's origin.");
          const result = await geoRuntimeWrite({ inclusion: geo.service.inclusion ?? null, store: geo.store, project, what: request.what, body: request.body, renameProject: geo.renameProject ?? null,
            articleGate: geo.articleGate ?? null, articleExists: geo.articleExists ?? (async () => false),
            researchMaxOpen: Number.isSafeInteger(config.geoResearchMaxOpen) ? config.geoResearchMaxOpen : null });
          geo.service.counters.writes += 1;
          geo.service.counters.writeIssues += result.issues.length;
          // Counting what a write did not keep is not the write: a failure to count never fails it.
          try { geo.service.noteWriteFields(request.what, result); } catch { report("write_fields_uncounted"); }
          if (result.capped) geo.service.counters.researchCapped = (geo.service.counters.researchCapped ?? 0) + 1;
          return { what: request.what, ...result };
        };
      } else {
        const request = operation === "social_job" ? socialJobRequest(body) : socialRequest(body, Number(config.geoSocialMaxPlatforms));
        if (!geo.social?.configured) {
          throw gatewayError(503, "social_posts_unconfigured", "The social channel is not configured on this deployment; say “无信号” for real phrasings, never zero.");
        }
        budget = Math.max(budgetMs, Number(config.geoSocialTimeoutMs ?? 120_000) + 5_000);
        // The token, never the request, names whose search this is: the job ledger and the idempotency key are both under it.
        const scope = { userId: String(identity.userId), projectId: String(identity.projectId) };
        work = "jobId" in request
          ? async () => ({ jobId: request.jobId, ...(await geo.social.job({ jobId: request.jobId, scope }).catch((/** @type {any} */ error) => { throw socialJobError(error); })) })
          : async () => ({ query: request.query, sort: request.sort, ...(await geo.social.search({ ...request, scope })) });
      }
      /** @type {any} */
      let timer;
      const result = await Promise.race([
        work(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(gatewayError(504, "geo_gateway_timeout", "The GEO gateway timed out.")), budget);
          timer.unref?.();
        }),
      ]).finally(() => clearTimeout(timer));
      sendJson(res, 200, { data: result });
    } catch (caught) {
      let error = caught;
      // The service and the write module speak in HttpErrors. The ones about
      // the call's own shape pass through; a filter naming a round or a set
      // version the project does not have is the filter being wrong; any other
      // refusal of a write on its merits (an import, a diagnosis start or a
      // round that cannot be planned as sent: 400, 409, 422) is the payload's to
      // correct, with the module's own message — never an outage the run
      // would go on without. Nothing else of theirs is a code the run's verdict knows.
      if (error instanceof HttpError) {
        if (error.status === 404) error = gatewayError(400, "geo_read_filter_invalid", error.message);
        else if (passThroughCodes.has(error.code)) {
          // The run hears the refusal; which constraint of the database made it is the operator's.
          const underneath = /** @type {any} */ (error).cause?.code;
          if (typeof underneath === "string" && /^[A-Za-z0-9_]{1,64}$/.test(underneath)) report(underneath);
          error = gatewayError(error.status, error.code, error.message);
        } else if (operation === "write" && [400, 409, 422].includes(error.status)) error = gatewayError(error.status, "geo_write_payload_invalid", error.message);
        else if (operation === "write" && error.status === 413) error = gatewayError(413, "geo_request_too_large", error.message);
      }
      const known = error instanceof GeoGatewayError;
      const status = known ? /** @type {any} */ (error).status : 503;
      const code = known ? /** @type {any} */ (error).code : "geo_gateway_unavailable";
      if (!known) report(typeof /** @type {any} */ (error)?.code === "string" && /^[A-Za-z0-9_]{1,64}$/.test(/** @type {any} */ (error).code) ? /** @type {any} */ (error).code : /** @type {any} */ (error)?.name ?? "error");
      onFailure?.({ code, status });
      sendJson(res, status, { error: known ? /** @type {any} */ (error).message : "The GEO gateway is unavailable; go on without the platform's GEO data.", code });
    }
  };
}

/** The fields a read's filter takes: the tool's schema (`geo_platform.py`) offers exactly these, and a test holds the two equal. */
export const GEO_READ_FILTER_FIELDS = readFilterFields;
export const GEO_GATEWAY_PATH = gatewayPath;
export const GEO_GATEWAY_OPERATIONS = operations;
/** The service's and the write module's codes a run hears by name; every other refusal reaches it translated (above). */
export const GEO_GATEWAY_PASS_THROUGH_CODES = passThroughCodes;
export const GEO_GATEWAY_WINDOW_LIMITS = windowLimits;
