import { afterEach, describe, expect, it } from "vitest";
import { knowledgeNodeAddress, knowledgePath, legacySourceParam, listPath, readKnowledgeAddress, readListState, readReaderView, readerPath, recallListPosition, rememberListPosition, stateForView, viewOf } from "./knowledgeNav";

const params = (search: string) => new URLSearchParams(search);
const none = { scope: null, kind: null, q: "" } as const;

describe("the knowledge base's address", () => {
  it("round-trips the scope, the type and the search, and writes nothing for the defaults", () => {
    expect(listPath(none)).toBe("/app/files");
    expect(listPath({ scope: "paper-1", kind: "table", q: "疳证" })).toBe("/app/files?scope=paper-1&kind=table&q=%E7%96%B3%E8%AF%81");
    expect(readListState(params("scope=paper-1&kind=table&q=%E7%96%B3%E8%AF%81"))).toEqual({ scope: "paper-1", kind: "table", q: "疳证" });
    // An address from before the page listed every document may say `shared`: the documents are the account's now, so it names no project.
    expect(readListState(params("scope=shared"))).toEqual(none);
    expect(readListState(params(""))).toEqual(none);
  });

  it("reads an address as untrusted: an unknown type, an empty or oversized scope or search is not taken", () => {
    expect(readListState(params("kind=nonsense&scope=%20&q=%20%20"))).toEqual(none);
    expect(readListState(params(`scope=${"p".repeat(201)}&q=${"x".repeat(500)}`))).toEqual({ scope: null, kind: null, q: "x".repeat(200) });
    expect(readListState(params("kind=literature&kind=table")).kind).toBe("literature");
  });

  it("writes the list of delivered files as a view of its own, which is not a type", () => {
    expect(listPath({ scope: "paper-1", kind: null, q: "", view: "outputs" })).toBe("/app/files?scope=paper-1&view=outputs");
    expect(listPath({ scope: "default", kind: "table", q: "疳证", view: "outputs" })).toBe("/app/files?scope=default&view=outputs&q=%E7%96%B3%E8%AF%81");
    expect(readListState(params("scope=default&view=outputs&q=a"))).toEqual({ scope: "default", kind: null, q: "a", view: "outputs" });
    // A type beside the view is not read; a project left out is the sidebar's, which the page resolves.
    expect(readListState(params("scope=default&view=outputs&kind=table")).kind).toBeNull();
    expect(readListState(params("view=outputs"))).toEqual({ scope: null, kind: null, q: "", view: "outputs" });
    expect(readListState(params("view=elsewhere"))).toEqual(none);
    expect(readerPath("src_abc", { scope: "paper-1", kind: null, q: "", view: "outputs" })).toBe("/app/files/src_abc?scope=paper-1&view=outputs");
  });

  it("writes the graph as a view of the 知识页, with the mark in focus and how far it reaches, and reads it back as untrusted", () => {
    expect(listPath({ scope: "paper-1", kind: "wiki", q: "", view: "graph" })).toBe("/app/files?scope=paper-1&kind=wiki&view=graph");
    expect(listPath({ scope: "default", kind: "wiki", q: "", view: "graph", graph: "kg", focus: "trial-rocket-af", depth: 2 }))
      .toBe("/app/files?scope=default&kind=wiki&view=graph&graph=kg&focus=trial-rocket-af&depth=2");
    expect(readListState(params("scope=default&view=graph&graph=kg&focus=trial-rocket-af&depth=2")))
      .toEqual({ scope: "default", kind: "wiki", q: "", view: "graph", graph: "kg", focus: "trial-rocket-af", depth: 2 });
    // The graph is always of the 知识页, wiki unless said otherwise, and a depth means something only beside a focus.
    expect(readListState(params("scope=default&view=graph&kind=table&graph=odd&depth=2"))).toEqual({ scope: "default", kind: "wiki", q: "", view: "graph" });
    expect(readListState(params("scope=default&view=graph&focus=a&depth=9"))).toEqual({ scope: "default", kind: "wiki", q: "", view: "graph", focus: "a" });
    expect(readListState(params("view=graph"))).toEqual({ scope: null, kind: "wiki", q: "", view: "graph" });
    expect(readerPath("src_abc", { scope: "default", kind: "wiki", q: "", view: "graph", graph: "kg", focus: "x", depth: 3 })).toBe("/app/files/src_abc?scope=default&kind=wiki&view=graph&graph=kg&focus=x&depth=3");
  });

  it("addresses account collections without inheriting a project, document type, search or graph state", () => {
    const collections = { ...none, view: "collections" } as const;
    expect(listPath(collections)).toBe("/app/files?view=collections");
    expect(readListState(params("view=collections"))).toEqual(collections);
    expect(readListState(params("scope=paper-1&kind=wiki&q=aspirin&view=collections&graph=kg&focus=mark&depth=3&category=drugs&page=4&detail=record&detailRef=signed-reference"))).toEqual(collections);
    const graph = { scope: "paper-1", kind: "wiki", q: "aspirin", view: "graph", graph: "kg", focus: "mark", depth: 3 } as const;
    expect(stateForView(graph, "collections")).toEqual(collections);
    expect(listPath({ ...graph, view: "collections" })).toBe("/app/files?view=collections");
    expect(viewOf({ ...graph, view: "collections" })).toBe("collections");
  });

  it("drops collection pagination and detail state when switching to any other knowledge view", () => {
    // Collection-specific parameters belong to that view and never become a document's search or original-page address.
    const collections = { scope: "stale-project", kind: "table", q: "stale-search", view: "collections", category: "drugs", page: 4, detail: "record", detailRef: "signed-reference" } as const;
    expect(listPath(stateForView(collections, "documents"))).toBe("/app/files");
    expect(listPath(stateForView(collections, "pages"))).toBe("/app/files?kind=wiki");
    expect(listPath(stateForView(collections, "graph"))).toBe("/app/files?kind=wiki&view=graph");
    expect(listPath(stateForView(collections, "outputs"))).toBe("/app/files?view=outputs");
    expect(readerPath("src_abc", stateForView(collections, "documents"))).toBe("/app/files/src_abc");
  });

  it("puts a document at its own address, carrying the list it was opened from and what it shows", () => {
    expect(readerPath("src_abc", none)).toBe("/app/files/src_abc");
    expect(readerPath("src_abc", { scope: null, kind: "literature", q: "共识" }, { tab: "original", page: 5 }))
      .toBe("/app/files/src_abc?kind=literature&q=%E5%85%B1%E8%AF%86&tab=original&page=5");
    // An id is one path segment: it cannot carry a path, however it is spelled.
    expect(readerPath("../etc/passwd", none)).toBe("/app/files/..%2Fetc%2Fpasswd");
  });

  it("reads the tab and the page of a document's address, and ignores what is not one", () => {
    expect(readReaderView(params("tab=original&page=12"))).toEqual({ tab: "original", page: 12 });
    expect(readReaderView(params("tab=content"))).toEqual({ tab: "content", page: null });
    expect(readReaderView(params("tab=elsewhere&page=-3"))).toEqual({ tab: null, page: null });
    expect(readReaderView(params("page=2.5"))).toEqual({ tab: null, page: null });
    expect(readReaderView(params("page=0"))).toEqual({ tab: null, page: null });
    expect(readReaderView(params("page=1000000"))).toEqual({ tab: null, page: null });
    expect(readReaderView(params("page=abc"))).toEqual({ tab: null, page: null });
  });

  it("reads a legacy ?source= only when it is a document's id", () => {
    expect(legacySourceParam(params("source=src_1a2b3c"))).toBe("src_1a2b3c");
    expect(legacySourceParam(params("source=..%2F..%2Fetc"))).toBeNull();
    expect(legacySourceParam(params("source=%3Cscript%3E"))).toBeNull();
    expect(legacySourceParam(params("source="))).toBeNull();
    expect(legacySourceParam(params("tab=sources"))).toBeNull();
  });

  it("names the view an address is at, and moves between views keeping the project only where the view is a project's", () => {
    expect(viewOf(none)).toBe("documents");
    expect(viewOf({ ...none, kind: "table" })).toBe("documents");
    expect(viewOf({ ...none, kind: "wiki" })).toBe("pages");
    expect(viewOf({ ...none, kind: "wiki", view: "graph" })).toBe("graph");
    expect(viewOf({ ...none, view: "outputs" })).toBe("outputs");
    const inProject = { scope: "paper-1", kind: "wiki", q: "疳证" } as const;
    expect(stateForView(inProject, "documents")).toEqual({ scope: null, kind: null, q: "疳证" });
    expect(stateForView({ ...none, q: "a" }, "pages")).toEqual({ scope: null, kind: "wiki", q: "a" });
    expect(stateForView(inProject, "graph")).toEqual({ scope: "paper-1", kind: "wiki", q: "疳证", view: "graph" });
    expect(stateForView(inProject, "outputs")).toEqual({ scope: "paper-1", kind: null, q: "疳证", view: "outputs" });
  });
});

describe("where the list was left", () => {
  afterEach(() => window.sessionStorage.clear());

  it("is kept for the list state it was in, and for no other", () => {
    rememberListPosition({ scope: "paper-1", kind: null, q: "" }, { scroll: 420, count: 100 });
    expect(recallListPosition({ scope: "paper-1", kind: null, q: "" })).toEqual({ scroll: 420, count: 100 });
    expect(recallListPosition(none)).toBeNull();
    expect(recallListPosition({ scope: "paper-1", kind: "table", q: "" })).toBeNull();
  });

  it("is read as untrusted: what is not a position is not one, and an enormous list is bounded", () => {
    const key = (state: typeof none) => `evimed:knowledge-list-position:${new URLSearchParams(listPath(state).split("?")[1] ?? "")}`;
    for (const bad of ["not json", "null", "[]", JSON.stringify({ scroll: -1, count: 5 }), JSON.stringify({ scroll: 5, count: 0 }), JSON.stringify({ scroll: "5", count: 5 }), JSON.stringify({ scroll: 5, count: 2.5 })]) {
      window.sessionStorage.setItem(key(none), bad);
      expect(recallListPosition(none), bad).toBeNull();
    }
    window.sessionStorage.setItem(key(none), JSON.stringify({ scroll: 5, count: 50_000 }));
    expect(recallListPosition(none)).toEqual({ scroll: 5, count: 1000 });
  });

  it("is a convenience: a storage that refuses is a list that opens at the top, not an error", () => {
    const original = Object.getOwnPropertyDescriptor(window, "sessionStorage")!;
    Object.defineProperty(window, "sessionStorage", { configurable: true, get() { throw new Error("storage is disabled"); } });
    try {
      expect(() => rememberListPosition(none, { scroll: 1, count: 1 })).not.toThrow();
      expect(recallListPosition(none)).toBeNull();
    } finally {
      Object.defineProperty(window, "sessionStorage", original);
    }
  });

  it("names a compiled file by its place, and a mark of the memory map by the file it comes from", () => {
    expect(knowledgePath({ projectId: "p1", tree: "kg", path: "entities/trial-rocket-af.md" })).toBe("/app/files/open?project=p1&tree=kg&path=entities%2Ftrial-rocket-af.md");
    expect(readKnowledgeAddress(params("project=p1&tree=wiki&path=concept%2FA.md"))).toEqual({ projectId: "p1", tree: "wiki", path: "concept/A.md" });
    for (const bad of ["tree=kg&path=a.md", "project=p1&tree=other&path=a.md", "project=p1&tree=kg&path=..%2Fa.md", "project=p1&tree=kg&path=%2Fa.md", "project=p1&tree=kg&path="]) {
      expect(readKnowledgeAddress(params(bad))).toBeNull();
    }
    expect(knowledgeNodeAddress("entity:trial-rocket-af", "p1")).toBe("/app/files/open?project=p1&tree=kg&path=entities%2Ftrial-rocket-af.md");
    expect(knowledgeNodeAddress("page:concept/Alpha 协议.md", "p1")).toBe("/app/files/open?project=p1&tree=wiki&path=concept%2FAlpha+%E5%8D%8F%E8%AE%AE.md");
    expect(knowledgeNodeAddress("entity:x", null)).toBeNull();
    expect(knowledgeNodeAddress("memory:abc", "p1")).toBeNull();
    expect(knowledgeNodeAddress("page:../secret.md", "p1")).toBeNull();
  });
});

it("round trips an exact logical page receipt in the existing reader address", () => {
  const knowledge = { projectId: "p1", tree: "wiki" as const, path: "concept/zz-duplicate.md", generationId: `kg_${"a".repeat(32)}`, pageId: "alias-page", pageRevision: 4 };
  const url = new URL(readerPath("source", {scope:null,kind:"wiki",q:""}, {tab:null,page:null,knowledge}), "http://fixture");
  expect(readReaderView(url.searchParams)).toEqual({tab:null,page:null,knowledge});
  url.searchParams.set("kpRevision", "invalid");
  expect(readReaderView(url.searchParams).knowledge).toBeNull();
});
