// Knowledge-base search, for the runtime's `kb_search` tool.
//
// The same shape as every internal gateway (layer 3): one path, one handler,
// one allowlist of fields, and the runtime's own gateway token as the only
// credential. The token — not anything the runtime says — names the account
// and the project, so a run can only ever search the knowledge base of the
// project it runs in and its owner's personal library.
//
// Switched off, it answers `kb_search_disabled` and nothing else changes: the
// documents are still in the workspace for the run to read and grep, which is
// what a run did before this tool existed.

const gatewayPath = "/internal/kb/v1/search";
import { KbSearchGatewayError, createKbSearchService } from "./kbSearchService.mjs";

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": String(body.length), "cache-control": "no-store" });
  res.end(body);
}

async function readJsonBody(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new KbSearchGatewayError(413, "kb_search_request_too_large", "The knowledge-base search request was too large.");
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (value == null || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
    return value;
  } catch {
    throw new KbSearchGatewayError(400, "kb_search_request_invalid", "The knowledge-base search request was not a JSON object.");
  }
}

/**
 * The gateway's URL as the runtime may know it: empty when the switch is off,
 * so the tool answers "disabled" without a request, exactly as when the
 * gateway itself refuses.
 * @param {any} config @returns {string}
 */
export function kbSearchGatewayProviderUrl(config) {
  if (!config.kbSearchEnabled) return "";
  const value = String(config.kbSearchGatewayInternalUrl ?? "").trim();
  if (!value) return "";
  let url;
  try { url = new URL(value); } catch { return ""; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return "";
  return url.href;
}

/**
 * @param {any} config
 * @param {any} runtimeManager
 * @param {{ index: any, sourceScope?: (identity: any, sessionId: string) => Promise<readonly string[] | null>,
 * goalStatus?: ((identity:any,sessionId:string,query:string,limit:number)=>Promise<any[]>) | null,
 * contextFor?: ((identity:any)=>Promise<any>) | null, search?: ReturnType<typeof createKbSearchService> }} dependencies
 */
export function createKbSearchGatewayHandler(config, runtimeManager, {
  index, sourceScope, contextFor = null, goalStatus = null,
  search = createKbSearchService(config, { index, sourceScope, contextFor, goalStatus }),
}) {
  return async function kbSearchGatewayHandler(req, res, onFailure) {
    try {
      if (req.method !== "POST" || new URL(req.url ?? "/", "http://localhost").pathname !== gatewayPath) {
        throw new KbSearchGatewayError(404, "not_found", "Not found.");
      }
      const header = String(req.headers?.authorization ?? "").trim();
      const token = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim();
      if (!token) throw new KbSearchGatewayError(401, "kb_search_gateway_token_missing", "Knowledge-base search authentication failed.");
      let identity;
      try { identity = runtimeManager.assertActiveModelGatewayToken(token); } catch {
        throw new KbSearchGatewayError(401, "kb_search_gateway_token_invalid", "Knowledge-base search authentication failed.");
      }
      // Preserve the runtime's disabled result before parsing an unused body.
      if (!config.kbSearchEnabled || !index) {
        throw new KbSearchGatewayError(503, "kb_search_disabled", "Knowledge-base search is switched off for this deployment.");
      }
      const result = await search(identity, await readJsonBody(req, 16 * 1024));
      sendJson(res, 200, { data: result });
    } catch (error) {
      const known = error instanceof KbSearchGatewayError;
      const status = known ? error.status : 503;
      const code = known ? error.code : "kb_search_unavailable";
      onFailure?.({ code, status });
      sendJson(res, status, { error: known ? error.code === "kb_search_disabled"
        ? "Knowledge-base search is switched off for this deployment; read and grep the knowledge-base files instead."
        : error.message : "Knowledge-base search is unavailable; read and grep the knowledge-base files instead.", code });
    }
  };
}

export const KB_SEARCH_GATEWAY_PATH = gatewayPath;
export { KB_SEARCH_MAX_LIMIT } from "./kbSearchService.mjs";
