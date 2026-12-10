import { SOURCE_KINDS } from "@evimed/domain";
import type { KnowledgePageAddress, SourceKind } from "./sourceClient";

/**
 * Where the knowledge base is, said in its address (design reference §13.1, E-8 and E-19): which of its five views it is at, the
 * type filter and search, and — on a document — the tab and the page of its original. A bookmark, a reload, the back button and a
 * link from somewhere else all land on the same place, and the way back from a document restores the list as it was left.
 *
 * ```
 * /app/files?kind=<kind>&q=<text>                                                      the documents (every document, once each)
 * /app/files?scope=<project id>&kind=wiki&q=<text>                                     a project's 知识页
 * /app/files?scope=<project id>&kind=wiki&view=graph&graph=<wiki | kg>&focus=<mark>&depth=<1-3>   its 图谱
 * /app/files?scope=<project id>&view=outputs&q=<text>                                  the files its conversations delivered
 * /app/files?view=collections                                                        the account's saved search records
 * /app/files/<source id>?<the same>&tab=<content | original>&page=<n>                  one document, in the pane beside the list
 * ```
 *
 * The documents are the account's, whatever project the sidebar is in: where a document takes effect is its own choice (「生效项目」),
 * not a scope of the page, so the documents' address has no `scope`. Collections are also the account's, with their own category,
 * pagination and detail state owned by the collection view; they inherit no document type, search or project. The other three views are a project's — what the platform compiled
 * from its documents, and what its conversations delivered — and `scope` names the project; without one they are the project the
 * sidebar is in. `view=outputs` is not a type: when it is there `kind` is not. A document's address carries the list's own parameters so
 * that its way back (「知识库」) is the list it came from, and it reads the document by its own id, wherever that document lives.
 * An address from before the page had no picker may still say `scope=shared` or a project's id for the documents; both read as the
 * documents, which is a superset of either.
 */

/** What an address from before the page listed every document said for the account's shared documents; it now reads as no scope. */
export const SHARED_SCOPE = "shared";

/** Where an account's personal materials are stored (the server's reserved id): a place, never a project to choose or to open. */
export const LIBRARY_PROJECT_ID = "evimed-library";

export interface KnowledgeListState {
  /** A project's id: whose pages, graph or delivered files the page shows. Null for documents and collections, which are the account's. */
  scope: string | null;
  kind: SourceKind | null;
  q: string;
  /** `outputs`: the files the project's conversations delivered. `graph`: the 知识页 as a picture (always the 知识页 type).
   *  `collections`: the account's saved search records, with no project, document type or search. Absent for documents. */
  view?: "outputs" | "graph" | "collections" | null;
  /** The graph's kind: the pages and their links (`wiki`, the default) or the entities and their relations (`kg`). */
  graph?: "kg" | null;
  /** The mark the graph is centred on, and how many steps from it it shows. */
  focus?: string | null;
  depth?: number | null;
}

/** How far from the focused mark the graph reaches. */
export const GRAPH_DEPTHS = [1, 2, 3] as const;

const KIND_IDS: readonly string[] = SOURCE_KINDS.map((kind) => kind.id);
const MAX_SCOPE_CHARS = 200;
const MAX_QUERY_CHARS = 200;
/** A source id: `src_` and a hash today; wide enough for an older id, narrow enough that it cannot carry a path or a script. */
const SOURCE_ID = /^[A-Za-z0-9_:.-]{1,200}$/;

/** The list's state from an address, read as untrusted: a known type, a short scope, a bounded search. */
export function readListState(params: URLSearchParams): KnowledgeListState {
  if (params.get("view") === "collections") return { scope: null, kind: null, q: "", view: "collections" };
  const named = (params.get("scope") ?? "").trim();
  const scope = named === SHARED_SCOPE ? "" : named;
  const kind = params.get("kind") ?? "";
  const outputs = params.get("view") === "outputs";
  const graph = params.get("view") === "graph";
  const focus = (params.get("focus") ?? "").trim();
  const depth = Number(params.get("depth"));
  return {
    scope: scope && scope.length <= MAX_SCOPE_CHARS ? scope : null,
    kind: graph ? "wiki" : !outputs && KIND_IDS.includes(kind) ? (kind as SourceKind) : null,
    q: (params.get("q") ?? "").trim().slice(0, MAX_QUERY_CHARS),
    ...(outputs ? { view: "outputs" as const } : {}),
    ...(graph ? { view: "graph" as const } : {}),
    ...(graph && params.get("graph") === "kg" ? { graph: "kg" as const } : {}),
    ...(graph && focus && focus.length <= MAX_SCOPE_CHARS ? { focus } : {}),
    ...(graph && focus && GRAPH_DEPTHS.some((entry) => entry === depth) ? { depth } : {}),
  };
}

/** The account's documents and saved search records, and — of one project — its compiled pages, their graph and delivered files. */
export type KnowledgeView = "documents" | "pages" | "graph" | "outputs" | "collections";

/** Explicit graph, output and collection views take precedence; otherwise the 知识页 type names pages and anything else names documents. */
export function viewOf(state: Pick<KnowledgeListState, "kind" | "view">): KnowledgeView {
  if (state.view === "collections") return "collections";
  if (state.view === "graph") return "graph";
  if (state.view === "outputs") return "outputs";
  return state.kind === "wiki" ? "pages" : "documents";
}

/** Documents and collections drop the project. Collection navigation also drops search and collection-only state; other views retain their search. */
export function stateForView(state: KnowledgeListState, view: KnowledgeView): KnowledgeListState {
  if (view === "collections") return { scope: null, kind: null, q: "", view: "collections" };
  const scope = state.view === "collections" ? null : state.scope;
  const q = state.view === "collections" ? "" : state.q;
  if (view === "documents") return { scope: null, kind: null, q };
  if (view === "pages") return { scope, kind: "wiki", q };
  if (view === "graph") return { scope, kind: "wiki", q, view: "graph" };
  return { scope, kind: null, q, view: "outputs" };
}

/** The list's state as query parameters, in one order, with nothing in them that is the default. */
export function listParams(state: KnowledgeListState): URLSearchParams {
  if (state.view === "collections") return new URLSearchParams({ view: "collections" });
  const params = new URLSearchParams();
  if (state.scope) params.set("scope", state.scope);
  if (state.view === "outputs") params.set("view", "outputs");
  else if (state.view === "graph") {
    params.set("kind", "wiki");
    params.set("view", "graph");
    if (state.graph === "kg") params.set("graph", "kg");
    if (state.focus) {
      params.set("focus", state.focus);
      if (state.depth) params.set("depth", String(state.depth));
    }
  } else if (state.kind) params.set("kind", state.kind);
  if (state.q) params.set("q", state.q);
  return params;
}

const withSearch = (path: string, params: URLSearchParams) => {
  const search = params.toString();
  return search ? `${path}?${search}` : path;
};

/** The list, as it was: 「知识库」 with the scope, the type and the search. */
export function listPath(state: KnowledgeListState): string {
  return withSearch("/app/files", listParams(state));
}

export type ReaderTab = "content" | "original";

/** What a document page shows beyond the document: which tab (when there is no room for both columns) and which page of the original. */
export interface ReaderView {
  knowledge?: KnowledgePageAddress | null;
  tab: ReaderTab | null;
  page: number | null;
}

/** The tab and the page of a document page's address; anything else is ignored. */
export function readReaderView(params: URLSearchParams): ReaderView {
  const tab = params.get("tab");
  const page = Number(params.get("page"));
  return {
    tab: tab === "content" || tab === "original" ? tab : null,
    page: Number.isInteger(page) && page > 0 && page <= 100_000 ? page : null,
    ...(["kpProject", "kpTree", "kpPath", "kpGeneration", "kpId", "kpRevision"].some(key => params.has(key)) ? { knowledge: readReaderKnowledgeAddress(params) } : {}),
  };
}

/** A document's own page, carrying the list it was opened from. */
export function readerPath(sourceId: string, state: KnowledgeListState, view: ReaderView = { tab: null, page: null }): string {
  const params = listParams(state);
  if (view.tab) params.set("tab", view.tab);
  if (view.page) params.set("page", String(view.page));
  if (view.knowledge) {
    params.set("kpProject", view.knowledge.projectId); params.set("kpTree", view.knowledge.tree); params.set("kpPath", view.knowledge.path);
    params.set("kpGeneration", view.knowledge.generationId ?? ""); params.set("kpId", view.knowledge.pageId); params.set("kpRevision", String(view.knowledge.pageRevision));
  }
  return withSearch(`/app/files/${encodeURIComponent(sourceId)}`, params);
}

/**
 * The document a legacy address names: `/app/files?source=<id>`. Nothing in this product wrote such a link, but the
 * drawer a document used to open in had no address, and a hand-made or remembered one is read as a document's page
 * rather than as a list with a stray parameter.
 */
export function legacySourceParam(params: URLSearchParams): string | null {
  const id = params.get("source");
  return id && SOURCE_ID.test(id) ? id : null;
}

/* ----------------------------------------------- a compiled file by place -- */

/**
 * A compiled file named by its place rather than its document id — how an address from outside names it (a mark of the memory
 * map, a link someone shared): `/app/files/open?project=<id>&tree=<wiki | kg>&path=<path inside the tree>`. The page reads the
 * file and goes to the document's own page, so a version saved since does not break the link.
 */
export interface KnowledgeAddress { projectId: string; tree: "wiki" | "kg"; path: string }

const MAX_PATH_CHARS = 300;

/** The place an address names, read as untrusted. */
export function readKnowledgeAddress(params: URLSearchParams): KnowledgeAddress | null {
  const projectId = (params.get("project") ?? "").trim();
  const tree = params.get("tree");
  const path = (params.get("path") ?? "").trim();
  if (!projectId || projectId.length > MAX_SCOPE_CHARS || (tree !== "wiki" && tree !== "kg")) return null;
  if (!path || path.length > MAX_PATH_CHARS || path.startsWith("/") || path.split("/").some((part) => part === ".." || part === "")) return null;
  return { projectId, tree, path };
}

/** A reader retains the addressed output receipt across reload/navigation. A
 * malformed explicit receipt is null, never an instruction to use path zero. */
export function readReaderKnowledgeAddress(params: URLSearchParams): KnowledgePageAddress | null {
  const address = readKnowledgeAddress(new URLSearchParams({ project: params.get("kpProject") ?? "", tree: params.get("kpTree") ?? "", path: params.get("kpPath") ?? "" }));
  const generationId = params.get("kpGeneration"), pageId = params.get("kpId"), revision = params.get("kpRevision") ?? "";
  if (!address || generationId === null || generationId !== "" && !/^kg_[a-f0-9]{32}$/.test(generationId)
    || !pageId || pageId.length > 200 || !/^[1-9][0-9]*$/.test(revision) || !Number.isSafeInteger(Number(revision))) return null;
  return { ...address, generationId: generationId || null, pageId, pageRevision: Number(revision) };
}

/** The address of a compiled file. */
export function knowledgePath(address: KnowledgeAddress): string {
  return `/app/files/open?${new URLSearchParams({ project: address.projectId, tree: address.tree, path: address.path })}`;
}

/**
 * Where a mark of the memory map that comes from the knowledge graph opens: an entity (`entity:<id>`, the graph's file
 * `entities/<id>.md`) or a page (`page:<path>`), in the project the map is of. Null for any other mark, and for a map of no
 * one project, whose entities are not told apart.
 */
export function knowledgeNodeAddress(nodeId: string, projectId: string | null | undefined): string | null {
  if (!projectId) return null;
  const cut = nodeId.indexOf(":");
  const type = cut > 0 ? nodeId.slice(0, cut) : "";
  const rest = cut > 0 ? nodeId.slice(cut + 1) : "";
  const address: KnowledgeAddress | null = type === "entity" ? { projectId, tree: "kg", path: `entities/${rest}.md` }
    : type === "page" ? { projectId, tree: "wiki", path: rest } : null;
  return address && readKnowledgeAddress(new URLSearchParams({ project: address.projectId, tree: address.tree, path: address.path })) ? knowledgePath(address) : null;
}

/* ------------------------------------------------------------ position -- */

/** How far the list was scrolled and how many documents it had loaded, when a document was opened from it. */
export interface ListPosition {
  scroll: number;
  count: number;
}

const POSITION_KEY = "evimed:knowledge-list-position";
const MAX_RESTORED_DOCUMENTS = 1000;

const positionKey = (state: KnowledgeListState) => `${POSITION_KEY}:${listParams(state)}`;

/** Keeps where the list was, for the list state it was in; read again when the reader comes back to it. */
export function rememberListPosition(state: KnowledgeListState, position: ListPosition): void {
  try { window.sessionStorage.setItem(positionKey(state), JSON.stringify(position)); }
  catch { /* storage is a convenience: a list that cannot remember opens at the top */ }
}

/** The position kept for a list state, or null — read as untrusted, since storage is whatever was left in it. */
export function recallListPosition(state: KnowledgeListState): ListPosition | null {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(positionKey(state)) ?? "null") as Record<string, unknown> | null;
    if (!value || typeof value !== "object") return null;
    const { scroll, count } = value;
    if (typeof scroll !== "number" || !Number.isFinite(scroll) || scroll < 0 || scroll > 10_000_000) return null;
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1) return null;
    return { scroll, count: Math.min(count, MAX_RESTORED_DOCUMENTS) };
  } catch { return null; }
}
