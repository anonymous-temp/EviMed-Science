/** Shared knowledge retrieval for the runtime and authenticated app clients. */
const allowedFields = new Set(["query", "limit", "sourceIds", "sessionId"]);
const maxQueryLength = 512;
const maxLimit = 20;
const defaultLimit = 8;
const maxSourceIds = 50;
/** Searches one project may make per minute. A run searches a handful of
 *  times; this is the ceiling of a loop, not of a researcher. */
const windowLimit = 120;

export class KbSearchGatewayError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function gatewayError(status, code, message) {
  return new KbSearchGatewayError(status, code, message);
}

/** @param {Record<string, unknown>} body */
export function validatedRequest(body) {
  if (Object.keys(body).some((key) => !allowedFields.has(key))) {
    throw gatewayError(400, "kb_search_request_invalid", "The knowledge-base search request has unsupported fields.");
  }
  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query || query.length > maxQueryLength || /[\0]/.test(query)) {
    throw gatewayError(400, "kb_search_query_invalid", `A non-empty query of at most ${maxQueryLength} characters is required.`);
  }
  const limit = body.limit == null ? defaultLimit : Number(body.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
    throw gatewayError(400, "kb_search_limit_invalid", `limit must be an integer between 1 and ${maxLimit}.`);
  }
  let sourceIds = null;
  if (body.sourceIds != null) {
    if (!Array.isArray(body.sourceIds) || body.sourceIds.length > maxSourceIds
      || body.sourceIds.some((id) => typeof id !== "string" || !/^src_[a-f0-9]{32}$/.test(id))) {
      throw gatewayError(400, "kb_search_source_ids_invalid", `sourceIds must be at most ${maxSourceIds} source ids (src_…).`);
    }
    sourceIds = [...new Set(body.sourceIds)];
  }
  if (body.sessionId != null && (typeof body.sessionId !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(body.sessionId))) {
    throw gatewayError(400, "kb_search_request_invalid", "The conversation identity is invalid.");
  }
  return { query, limit, sourceIds, sessionId: typeof body.sessionId === "string" ? body.sessionId : null };
}


/**
 * One rate window, scope intersection and timeout for every search consumer.
 * Only the runtime prefers reading a small library whole; app clients need snippets.
 * @param {any} config
 * @param {{index:any,goalStatus?:((identity:any,sessionId:string,query:string,limit:number)=>Promise<any[]>)|null,sourceScope?:(identity:any,sessionId:string)=>Promise<readonly string[]|null>,contextFor?:((identity:any)=>Promise<any>)|null}} dependencies
 */
export function createKbSearchService(config, { index, goalStatus = null, sourceScope, contextFor = null }) {
  const windows = new Map();
  /** @param {{userId:string,projectId:string}} identity @param {Record<string,unknown>} body
   * @param {{preferWholeDocuments?:boolean}} [options] */
  return async function search(identity, body, { preferWholeDocuments = true } = {}) {
    if (!config.kbSearchEnabled || !index) {
      throw gatewayError(503, "kb_search_disabled", "Knowledge-base search is switched off for this deployment.");
    }
    const now = Date.now();
    for (const [key, window] of windows) if (window.until <= now) windows.delete(key);
    const key = `${identity.userId}\u0000${identity.projectId}`;
    const window = windows.get(key) ?? { until: now + 60_000, count: 0 };
    windows.set(key, window);
    if (config.businessRateLimitsEnabled !== false && ++window.count > windowLimit) throw gatewayError(429, "kb_search_rate_limited", "Too many knowledge-base searches in a minute.");
    const { sessionId, ...request } = validatedRequest(body);
    const policy = contextFor ? await contextFor(identity) : null;
    if (contextFor && (!policy || !['owned', 'geo-project'].includes(policy.kind))) throw new Error('Knowledge context unavailable');
    const shared = policy?.kind === 'geo-project';
    if (shared && (typeof policy.acceptSource !== 'function' || typeof policy.sourceScope !== 'function')) throw new Error('Knowledge context incomplete');
    // Intersect before the index chooses its small-library shortcut too. An empty intersection is empty,
    // never an invitation to read all documents. Failure to read a saved scope must not broaden it.
    // A project's shared context proves the session it is given. A call without one asks the project-wide check on both
    // paths (`resolveConversationSourceScope` refuses it while any conversation of the project holds a selection, 2026-10-23).
    const selectedScope = shared && sessionId ? (_identity, id) => policy.sourceScope(id) : sourceScope;
    if (selectedScope) {
      const selected = await selectedScope(identity, sessionId);
      if (selected) request.sourceIds = request.sourceIds
        ? request.sourceIds.filter(id => selected.includes(id)) : [...selected];
    }
    const timeoutMs = Math.max(1_000, Number(config.kbSearchTimeoutMs) || 20_000);
    let timer;
    const result = await Promise.race([
      index.search({ userId: identity.userId, projectId: identity.projectId, ...request,
        ...(preferWholeDocuments ? {} : { preferWholeDocuments: false }),
        ...(shared ? { includeLibrary: false, acceptSource: policy.acceptSource } : {}) }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(gatewayError(504, "kb_search_timeout", "Knowledge-base search timed out.")), timeoutMs);
        timer.unref?.();
      }),
    ]).finally(() => clearTimeout(timer));
    if (shared && typeof policy.current === "function") await policy.current();
    const goals = config.memoryGoalStatusEnabled && goalStatus && sessionId && !shared && request.sourceIds === null
      ? await goalStatus(identity, sessionId, request.query, request.limit).catch(() => []) : [];
    return goals.length ? { ...result, researchGoals: goals } : result;
  };
}

export const KB_SEARCH_MAX_LIMIT = maxLimit;
