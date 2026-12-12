import { KbSearchGatewayError } from "./kbSearchService.mjs";
import { HttpError, readJson, sendJson } from "./security.mjs";

export const KB_SEARCH_API_PATH = "/api/kb/search";

/** Public clients read documents by id, never by a runtime's filesystem path.
 * @param {any} result */
export function publicKnowledgeSearch(result) {
  return {
    mode: result.mode,
    query: result.query,
    library: { documents: result.library.documents, searchable: result.library.searchable },
    hits: (result.hits ?? []).map((hit) => ({
      sourceId: hit.sourceId, title: hit.title, snippet: hit.snippet,
      start: hit.start, end: hit.end, score: hit.score, origin: hit.origin,
      ...(hit.page != null ? { page: hit.page } : {}),
      ...(hit.section ? { section: hit.section } : {}),
      ...(hit.compiled === true ? { compiled: true } : {}),
    })),
    waiting: (result.waiting ?? []).map(({ sourceId, title, status }) => ({ sourceId, title, status })),
    ...(typeof result.reranked === "boolean" ? { reranked: result.reranked } : {}),
  };
}

/** The same retrieval used by the runtime, authenticated with the app's session.
 * Project ownership comes from the store, not the payload. No gateway token is
 * issued to the browser or App, and no runtime starts for a search.
 * @param {{store:any,search:ReturnType<typeof import("./kbSearchService.mjs").createKbSearchService>}} dependencies */
export function createKbSearchRoutes({ store, search }) {
  /** @param {any} req @param {any} res */
  return async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== KB_SEARCH_API_PATH) return false;
    const { user } = await store.ensureSessionUser(req, res, { allowDevAuth: false });
    await store.assertCsrf(req, url.pathname);
    if (req.method !== "POST") throw new HttpError(405, "method_not_allowed", "Knowledge-base search accepts POST.");
    const project = await store.selectedProject(req, user);
    const body = await readJson(req, 16 * 1024);
    try {
      const result = await search({ userId: user.id, projectId: project.id }, body, { preferWholeDocuments: false });
      sendJson(res, 200, { data: { projectId: project.id, ...publicKnowledgeSearch(result) } },
        { "Cache-Control": "private, no-store" });
    } catch (error) {
      if (error instanceof KbSearchGatewayError) throw new HttpError(error.status, error.code, error.message);
      throw new HttpError(503, "kb_search_unavailable", "Knowledge-base search is temporarily unavailable.");
    }
    return true;
  };
}
