import { readStatus, withReadStatus } from './memoryReadStatus.mjs';
import { historyTokens, historyLexicalScorer, fuseHistoryChannels } from './memoryHistoryRetrieval.mjs';
import { createHash } from "node:crypto";
import {
  OPENVIKING_SKILL_NAMES, libraryResourcesUri, nativeMemoryRoot, openVikingUserId, projectGraphUri, projectResourcesRoot, projectSourcesUri, projectWikiUri,
  resourcesRoot, skillUri,
} from "./openVikingLayout.mjs";
import { COMPILE_LEASE_MS, WRITE_LEASE_MS, createTargetLeases } from "./knowledgeTargetLeases.mjs";
import { HttpError } from "./security.mjs";

/**
 * A project's documents, pages and graph in OpenViking: the Resources half of the engine, and its Compile.
 *
 * Layout (`openVikingLayout.mjs`; measured on v0.5.0, lab/knowledge RESULTS 1.4):
 *
 *     viking://user/<uidHash>/resources/
 *     ├── library/<srcId>.md              the account's cross-project library
 *     ├── staging/<token>/…               a file being read by the engine's own parsers, removed when it has been
 *     └── p/<pidHash>/
 *         ├── sources/<srcId>.md          what the control plane pushed: the text it captured from each document
 *         ├── wiki/                       the `llm-wiki` target
 *         └── kg/                         the `knowledge-graph` target
 *
 * Hidden knowledge:
 *
 * - **What is under `sources/` and `library/` is derived.** It is the text PostgreSQL already holds (the capture the
 *   knowledge-base search indexes and every quotation is checked against), pushed so the engine's Compile can read
 *   it. It can be dropped and rebuilt at any time (`scripts/ops/rebuild-ov-resources.mjs`). What is under `wiki/` and
 *   `kg/` is the engine's own work; the product ledger mirrors it, and the mirror is what the product reads.
 * - **A source is pushed with `processing_mode: "vectors_only"`.** A second of work, one embedding call, no model
 *   call. The default mode writes L0/L1 summaries for the file and every directory above it — 76 model calls for eight
 *   abstracts — and a compile does not need them.
 * - **`create` only takes `.md .txt .json .yaml .yml .toml .py .js .ts`**, which is why every source is `<srcId>.md`
 *   whatever the document was. The name is also the join: a page's source link ends in it, and the reader maps it
 *   back to the document.
 * - **Every find, grep and compile names its roots.** Isolation between projects is the path prefix; a `find` with no
 *   target searches everything the user can see. Between users it is the engine's own (another user's subtree answers
 *   403), and the acting user is set by `OpenVikingClient.request` and nowhere else.
 * - **A compile is always submitted with an `Idempotency-Key` and never with `args`** — but for the one argument a v0.5.2 engine
 *   reads, `mode` (2026-10-25). The same key and body answer the same task; a non-empty `args` fails the task at submission on v0.5.0.
 *   From v0.5.2 a compile is incremental by default, so a retry with the same instruction over the same sources is a no-op that
 *   writes nothing: the one retry the knowledge pages make, of a wiki that came out as its index alone, asks `mode: "full"`
 *   (`compileRetryMode`) on an engine that is v0.5.2 or later and sends no `args` on any other. Every root it names is inside the acting
 *   user's own resources: the engine refuses another user's root (403 at submission) but takes a target under the
 *   account-shared `viking://resources/…` or `viking://agent/…` roots, which the identity shim of the v0.5.0 pin used to
 *   refuse, so `submitCompile` refuses them itself.
 * - **`result.updated` of a finished compile lists every file of the target, changed or not.** A mirror compares
 *   content hashes; nothing here interprets that list.
 * - **A task's record expires** (24 h after it ended, 7 d after it failed) and then answers 404, the same answer as a
 *   task that never existed. `task()` returns null for both; a caller must not need the record.
 * - **A compile that `completed` can be partial.** v0.5.1 runs a map/reduce pipeline; a job of it that fails leaves the
 *   task `completed` with `meta.pipeline.errors` and a "Partial output" warning in `result.warnings`. `compileTask`
 *   reports them as `warnings`, so a caller can say so.
 *
 * Built on `OpenVikingClient.request` — the one place the credential and the identity headers are written — except
 * the multipart upload of `temp_upload`, which that primitive (JSON bodies only) cannot carry: `#upload` below writes
 * the same three headers for that one route.
 *
 * @module openVikingResources
 */

/** What `fs/ls` and `fs/tree` hide unless asked: the L0/L1 sidecars the engine writes beside pages. */
const HIDDEN = /(?:^|\/)\.[^/]*$/;
const SOURCE_FILE = /^(src_[a-f0-9]{32})\.md$/;
const LIST_PAGE = 500;
const LIST_MAX = 20_000;
/** A page of the wiki is a few kilobytes; a pushed document may be megabytes. */
const WRITE_TIMEOUT_MS = 120_000;
const READ_TIMEOUT_MS = 30_000;
const PARSE_TIMEOUT_MS = 300_000;

/** The task states after which a compile will not change. */
export const COMPILE_TERMINAL_STATES = Object.freeze(["completed", "failed", "cancelled"]);

/** @param {string | Buffer} text */
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** A tag list as a record: `["src=…","sha=…"]` → `{ src, sha }`. Tags that are not `k=v` are left out. @param {unknown} tags */
export function resourceTags(tags) {
  /** @type {Record<string, string>} */
  const found = {};
  for (const tag of Array.isArray(tags) ? tags : []) {
    const at = String(tag).indexOf("=");
    if (at > 0) found[String(tag).slice(0, at)] = String(tag).slice(at + 1);
  }
  return found;
}

/** The file a document is pushed as. @param {string} sourceId */
export function sourceFileName(sourceId) {
  if (!/^src_[a-f0-9]{32}$/.test(String(sourceId))) throw new HttpError(400, "source_id_invalid", "A source id is invalid.");
  return `${sourceId}.md`;
}

/**
 * The idempotency key of one compile submission: the same project, target, round and attempt always name the same
 * task, so a control plane that restarts between submitting and recording finds its task again instead of paying for
 * a second one.
 * @param {{ projectId: string, tree: string, round: number, attempt?: number, requestDigest?: string }} submission
 */
export function compileIdempotencyKey({ projectId, tree, round, attempt = 0, requestDigest = "" }) {
  return `evimed-${tree}-${sha256(`${projectId}\u0000${tree}\u0000${round}\u0000${attempt}${requestDigest ? `\u0000${requestDigest}` : ""}`).slice(0, 40)}`;
}

/** A write-back while a compile holds its tree, or a compile while a write-back holds one of its pages (E7 C-11). Retryable. */
function targetBusy() {
  return new HttpError(409, "knowledge_target_busy", "A compile and a write-back of the same pages do not run together; it is kept and tried again.");
}

export class OpenVikingResources {
  /**
   * @param {{ client: any, leases?: import("./knowledgeTargetLeases.mjs").TargetLeases | null, compileLeaseMs?: number }} dependencies
   *   `client`: an `OpenVikingClient`; `leases`: the per-target lease a write-back and a compile share (`knowledgeTargetLeases.mjs`; one
   *   in this process when none is given); `compileLeaseMs`: how long a compile holds its target when nothing reads its task
   */
  constructor({ client, leases = null, compileLeaseMs = COMPILE_LEASE_MS }) {
    this.client = client;
    this.leases = leases ?? createTargetLeases();
    this.compileLeaseMs = Math.max(60_000, Number(compileLeaseMs) || COMPILE_LEASE_MS);
    /** @type {Map<string, { target: string, token: string }>} the compile lease each submitted task holds, by user and task */
    this.compileLeases = new Map();
    /** Observable counters (principle 15). */
    this.counters = { pushes: 0, removals: 0, compiles: 0, engineParses: 0, failures: 0 };
  }

  get configured() { return Boolean(this.client?.configured); }

  // -------------------------------------------------------------------------------------------------------------------
  // Layout

  /** @param {string} userId @param {string} projectId */
  roots(userId, projectId) {
    return {
      project: projectResourcesRoot(userId, projectId), sources: projectSourcesUri(userId, projectId),
      wiki: projectWikiUri(userId, projectId), kg: projectGraphUri(userId, projectId), library: libraryResourcesUri(userId),
    };
  }

  /** @param {string} userId @param {string} projectId @param {string} sourceId */
  sourceUri(userId, projectId, sourceId) { return `${projectSourcesUri(userId, projectId)}/${sourceFileName(sourceId)}`; }

  /** @param {string} userId @param {string} sourceId */
  libraryUri(userId, sourceId) { return `${libraryResourcesUri(userId)}/${sourceFileName(sourceId)}`; }

  /** The root of a compiled tree. @param {string} userId @param {string} projectId @param {"wiki" | "kg"} tree */
  treeUri(userId, projectId, tree) { return tree === "kg" ? projectGraphUri(userId, projectId) : projectWikiUri(userId, projectId); }

  /**
   * Whether an address falls inside what one project of one account may read: the project's own subtree or the
   * account's library. The check the `kb_browse` gateway and every route that takes an address from outside rests on.
   * @param {string} userId @param {string} projectId @param {unknown} uri
   */
  inScope(userId, projectId, uri) {
    const value = String(uri ?? "");
    if (!value.startsWith("viking://") || [...value].some((char) => char.charCodeAt(0) < 32) || value.split("/").some((part) => part === "." || part === "..")) return false;
    const { project, library } = this.roots(userId, projectId);
    return [project, library].some((root) => value === root || value.startsWith(`${root}/`));
  }

  /** Private, non-compiled history resource roots. These are never source ids,
   * library entries, knowledge inputs or arbitrary filesystem addresses. */
  historyAddress(uri, { file = false } = {}) {
    const root = /^viking:\/\/user\/(?:u|gp)-[a-f0-9]{24}\/resources\/history\/[a-f0-9]{24}(?:\/[a-f0-9]{24})?$/;
    const leaf = /^viking:\/\/user\/(?:u|gp)-[a-f0-9]{24}\/resources\/history\/[a-f0-9]{24}\/[a-f0-9]{24}\/[a-f0-9]{24}\/[a-f0-9]{24}-[0-9]{1,3}\.md$/;
    if (!(file ? leaf : root).test(uri)) throw new HttpError(403, 'memory_history_scope_denied', 'The history resource address is invalid.');
    return uri;
  }

  async writeHistory(userId, uri, content) {
    this.historyAddress(uri, { file: true });
    return this.client.request({ method: 'POST', path: '/api/v1/content/write', userId, timeoutMs: WRITE_TIMEOUT_MS,
      body: { uri, content, mode: 'replace', wait: true, processing_mode: 'vectors_only', tags: ['private=history'], tag_mode: 'replace' } });
  }

  async readHistory(userId, uri) {
    this.historyAddress(uri, { file: true });
    const text = await this.read(userId, uri);
    return typeof text === 'string' ? text : null;
  }

  /** Vector and literal keyword recall over this one proven root. Model text
   * never chooses a namespace. The ledger hydrates only registered exact URIs. */
  async searchHistory(userId, root, query, { limit = 40, retrievalV2 = false, literalFallback = false } = {}) {
    this.historyAddress(root);
    if (retrievalV2) return this.searchHistoryV2(userId,root,query);
    const bound = Math.max(1, Math.min(40, Number(limit) || 40));
    const pattern = (literalFallback ? [...new Set(historyTokens(query))].slice(0, 64) : String(query).split(/\s+/).filter(Boolean).slice(0, 8)).map(escapeGrepPattern).join('|');
    const results = await Promise.allSettled([
      this.client.request({ method: 'POST', path: '/api/v1/search/find', userId, timeoutMs: READ_TIMEOUT_MS,
        body: { query: String(query), target_uri: root, limit: bound } }),
      this.grep(userId, root, pattern, { limit: literalFallback ? 500 : bound, caseInsensitive: true }),
    ]);
    if (results.every(result => result.status === 'rejected')) throw /** @type {PromiseRejectedResult} */ (results[0]).reason;
    const found = new Map();
    const semantic = results[0].status === 'fulfilled' ? results[0].value?.result : null;
    const vector = Array.isArray(semantic?.resources) ? semantic.resources : [];
    const words = results[1].status === 'fulfilled' ? results[1].value.matches : [];
    // Literal words and numbers are ranked by their actual chunk text before the
    // existing fusion. This isolates lexical rescue; V2 hydration/budgets stay off.
    let lexical = words;
    if (literalFallback) {
      const records = words.flatMap(hit => {
        if (typeof hit.content !== 'string' || hit.content.length > 32_000) return [];
        try {
          const parsed = JSON.parse(hit.content);
          return Array.isArray(parsed.messages) && parsed.messages.every(m => typeof m.text === 'string')
            ? [{ ...hit, messages: parsed.messages }] : [];
        } catch { return []; }
      });
      const scorer = historyLexicalScorer(records, query);
      lexical = records.map(row => ({ ...row, lexicalScore: scorer.best(row.messages)?.score ?? 0 }))
        .filter(row => row.lexicalScore > 0).sort((a, b) => b.lexicalScore - a.lexicalScore || a.uri.localeCompare(b.uri));
    }
    // Reciprocal-rank fusion keeps either channel's first candidate near the
    // front; keyword matches are not buried by a full vector candidate page.
    for (const channel of [vector, lexical]) for (const [rank, hit] of channel.entries()) {
      if (typeof hit?.uri !== 'string' || !hit.uri.startsWith(`${root}/`)) continue;
      found.set(hit.uri, (found.get(hit.uri) ?? 0) + 1 / (60 + rank));
    }
    const hits = [...found].sort((a, b) => b[1] - a[1]).slice(0, bound * 2).map(([uri, score]) => ({ uri, score }));
    return withReadStatus(hits, Object.fromEntries(['semantic', 'literal'].map((name, index) => [name,
      results[index].status === 'rejected' ? readStatus('unavailable', 'source_failed')
        : readStatus((index ? words : vector).length ? 'searched' : 'empty', null, { candidates: (index ? words : vector).length,
          limitReached: (index ? words : vector).length >= (index && literalFallback ? 500 : bound) })])));
  }

  async searchHistoryAnchors(userId, root, anchors) {
    this.historyAddress(root);
    const { matches } = await this.grep(userId, root, anchors.map(escapeGrepPattern).join('|'), { limit: 80, caseInsensitive: true });
    return [...new Set(matches.map(hit => hit.uri).filter(uri => typeof uri === 'string' && uri.startsWith(root + '/')))]
      .map(uri => ({ uri }));
  }

  /** Request-local BM25 over grep's actual resource text, fused with vectors.
   * This deliberately retains no corpus cache: every result is reauthorized and
   * re-read by MemoryHistory, including after a reset, rejection or secret edit. */
  async searchHistoryV2(userId, root, query) {
    const terms = [...new Set(historyTokens(query))].slice(0,64);
    const channels = await Promise.allSettled([
      this.client.request({ method:'POST',path:'/api/v1/search/find',userId,timeoutMs:READ_TIMEOUT_MS,
        body:{ query:String(query),target_uri:root,limit:40 } }),
      terms.length ? this.grep(userId,root,terms.map(escapeGrepPattern).join('|'),{limit:500,caseInsensitive:true}) : Promise.resolve({matches:[]}),
    ]);
    if (channels.every(c=>c.status==='rejected')) throw /** @type {PromiseRejectedResult} */ (channels[0]).reason;
    const vector = channels[0].status==='fulfilled' ? channels[0].value?.result?.resources??[] : [];
    const matches = channels[1].status==='fulfilled' ? channels[1].value.matches : [];
    const records = new Map();
    const collect = rows => {
      for (const row of rows) {
        if (!row.uri?.startsWith(`${root}/`) || typeof row.content!=='string' || row.content.length>32_000) continue;
        let parsed; try { parsed=JSON.parse(row.content); } catch { continue; }
        if (!Array.isArray(parsed?.messages) || !parsed.messages.length || parsed.messages.length>6 ||
          !parsed.messages.every(m=>m && ['user','assistant'].includes(m.sourceRole) && typeof m.text==='string' && m.text.length<=1800 && (m.date===null || typeof m.date==='string'))) continue;
        records.set(row.uri,{uri:row.uri,messages:parsed.messages});
      }
    };
    collect(matches);
    // A full grep page may be dominated by common words. Rescue the four
    // rarest query terms separately, including terms absent from that page.
    if (matches.length>=500) {
      const sample = historyLexicalScorer([...records.values()],query);
      const salient = [...terms].sort((a,b)=>sample.rarity(b)-sample.rarity(a)||b.length-a.length).slice(0,4);
      const extra = await Promise.allSettled(salient.map(term=>this.grep(userId,root,escapeGrepPattern(term),{limit:200,caseInsensitive:true})));
      for (const result of extra) if (result.status==='fulfilled') collect(result.value.matches);
    }
    const corpus = [...records.values()], scorer = historyLexicalScorer(corpus,query);
    const lexical = corpus.map(record=>({uri:record.uri,lexical:scorer.best(record.messages)?.score??0}))
      .filter(record=>record.lexical>0).sort((a,b)=>b.lexical-a.lexical||a.uri.localeCompare(b.uri));
    return fuseHistoryChannels(lexical, Array.isArray(vector) ? vector : [], root);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Sources

  /**
   * Push one document's captured text: created, or replaced when it is already there. Tags carry the document id, the
   * digest of the captured text (what reconciliation compares) and the document type.
   * @param {string} userId @param {string} uri
   * @param {string} text @param {{ sourceId: string, sha: string, docType?: string | null, state?: string | null }} facts
   */
  async pushSource(userId, uri, text, { sourceId, sha, docType = null, state = null }) {
    const tags = [`src=${sourceId}`, `sha=${sha}`, `doctype=${docType || "other"}`, `rendition=${sha256(String(text ?? ""))}`, ...(state ? [`state=${state}`] : [])];
    const body = { uri, content: String(text ?? ""), mode: "replace", wait: true, processing_mode: "vectors_only", tags, tag_mode: "replace" };
    try {
      // One `replace`: from v0.5.1 it creates a file that is not there, parents included (measured on v0.5.1.1), and `create`
      // is only its alias (no 409 on an existing file), so the create-then-replace pair this used to be is one call.
      const written = await this.client.request({ method: "POST", path: "/api/v1/content/write", userId, body, timeoutMs: WRITE_TIMEOUT_MS });
      this.counters.pushes += 1;
      return { uri, bytes: Number(written?.result?.written_bytes) || Buffer.byteLength(body.content) };
    } catch (error) { this.counters.failures += 1; throw error; }
  }

  /** Remove one pushed document; one that is not there is already removed. @param {string} userId @param {string} uri */
  async removeSource(userId, uri) {
    const removed = await this.client.remove(userId, uri);
    if (removed) this.counters.removals += 1;
    return removed;
  }

  /**
   * The documents pushed under one directory (`sources/` of a project, or the library), each with what its tags say.
   * A directory that does not exist yet holds none.
   * @param {string} userId @param {string} directory
   * @returns {Promise<Array<{ uri: string, sourceId: string, size: number, sha: string | null, renditionSha: string | null, docType: string | null, state: string | null, modTime: string | null }>>}
   */
  async listSources(userId, directory) {
    const found = [];
    for (const entry of await this.listAll(userId, directory, { includeTags: true })) {
      const name = String(entry.uri).split("/").pop() ?? "";
      const match = SOURCE_FILE.exec(name);
      if (entry.isDir || !match) continue;
      const tags = resourceTags(entry.tags);
      found.push({ uri: entry.uri, sourceId: match[1], size: Number(entry.size) || 0, sha: tags.sha ?? null, renditionSha: tags.rendition ?? null,
        docType: tags.doctype ?? null, state: tags.state ?? null, modTime: entry.modTime ?? null });
    }
    return found;
  }

  /** Replace a file's tags. @param {string} userId @param {string} uri @param {string[]} tags */
  async setTags(userId, uri, tags) {
    return (await this.client.request({ method: "POST", path: "/api/v1/content/set_tags", userId, body: { uri, tags } }))?.result ?? null;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Reading

  /**
   * One page of a directory. `hasMore` is the engine's own word, read from beside `result`.
   * @param {string} userId @param {string} uri @param {{ limit?: number, offset?: number, includeTags?: boolean }} [options]
   * @returns {Promise<{ entries: any[], hasMore: boolean }>}
   */
  async ls(userId, uri, { limit = LIST_PAGE, offset = 0, includeTags = false } = {}) {
    const body = await this.client.request({ path: "/api/v1/fs/ls", userId, timeoutMs: READ_TIMEOUT_MS,
      query: { uri, limit: Math.max(1, Math.min(1000, limit)), ...(offset > 0 ? { offset } : {}), ...(includeTags ? { include_tags: "true" } : {}) } });
    return { entries: Array.isArray(body?.result) ? body.result : [], hasMore: body?.has_more === true };
  }

  /** Every entry of a directory; none for one that does not exist. @param {string} userId @param {string} uri @param {{ includeTags?: boolean }} [options] */
  async listAll(userId, uri, { includeTags = false } = {}) {
    /** @type {any[]} */
    const entries = [];
    for (let offset = 0; ;) {
      let page;
      try { page = await this.ls(userId, uri, { offset, includeTags }); }
      catch (error) {
        if (/** @type {any} */ (error)?.code === "memory_index_not_found") return entries;
        throw error;
      }
      entries.push(...page.entries);
      if (!page.hasMore || !page.entries.length) return entries;
      offset += page.entries.length;
      if (entries.length >= LIST_MAX) throw new HttpError(502, "memory_index_listing_too_large", `A resource directory exceeded ${LIST_MAX} entries.`);
    }
  }

  /**
   * A whole subtree, files and directories, as the engine lists it. `relPath` is the path under `uri`. An absent root
   * is an empty tree. Hidden sidecars are left out unless asked for.
   * @param {string} userId @param {string} uri @param {{ nodeLimit?: number, levelLimit?: number, showHidden?: boolean }} [options]
   * @returns {Promise<Array<{ uri: string, relPath: string, size: number, isDir: boolean, modTime: string | null, abstract: string }>>}
   */
  async tree(userId, uri, { nodeLimit = 1000, levelLimit = 6, showHidden = false } = {}) {
    let body;
    try {
      body = await this.client.request({ path: "/api/v1/fs/tree", userId, timeoutMs: READ_TIMEOUT_MS,
        query: { uri, node_limit: nodeLimit, level_limit: levelLimit, ...(showHidden ? { show_all_hidden: "true" } : {}) } });
    } catch (error) {
      if (/** @type {any} */ (error)?.code === "memory_index_not_found") return [];
      throw error;
    }
    return (Array.isArray(body?.result) ? body.result : [])
      .map((/** @type {any} */ entry) => ({ uri: String(entry.uri ?? ""), relPath: String(entry.rel_path ?? ""), size: Number(entry.size) || 0, isDir: entry.isDir === true,
        modTime: typeof entry.modTime === "string" ? entry.modTime : null, abstract: typeof entry.abstract === "string" ? entry.abstract : "" }))
      .filter((/** @type {{ relPath: string }} */ entry) => entry.relPath && (showHidden || !HIDDEN.test(entry.relPath)));
  }

  /** A file's text; `offset` and `limit` count lines from 0. Null for a file that is not there. @param {string} userId @param {string} uri @param {{ offset?: number, limit?: number }} [options] */
  async read(userId, uri, { offset = 0, limit = 0 } = {}) {
    try {
      const body = await this.client.request({ path: "/api/v1/content/read", userId, timeoutMs: READ_TIMEOUT_MS,
        query: { uri, ...(offset > 0 ? { offset } : {}), ...(limit > 0 ? { limit } : {}) } });
      return typeof body?.result === "string" ? body.result : "";
    } catch (error) {
      if (/** @type {any} */ (error)?.code === "memory_index_not_found") return null;
      throw error;
    }
  }

  /** A file's stored bytes, which is what a mirror hashes. Null for a file that is not there. @param {string} userId @param {string} uri @returns {Promise<Buffer | null>} */
  async download(userId, uri) {
    try {
      return (await this.client.request({ path: "/api/v1/content/download", userId, query: { uri }, responseType: "bytes", timeoutMs: READ_TIMEOUT_MS })).bytes;
    } catch (error) {
      if (/** @type {any} */ (error)?.code === "memory_index_not_found") return null;
      throw error;
    }
  }

  /** `{ name, size, modTime, isDir, uri, isLocked, id }`, or null. There is no content hash in it. @param {string} userId @param {string} uri */
  async stat(userId, uri) {
    try { return (await this.client.request({ path: "/api/v1/fs/stat", userId, query: { uri } }))?.result ?? null; }
    catch (error) {
      if (/** @type {any} */ (error)?.code === "memory_index_not_found") return null;
      throw error;
    }
  }

  /** A file's tags as a record, or null for a file that is not there. @param {string} userId @param {string} uri */
  async attrs(userId, uri) {
    try { return resourceTags((await this.client.request({ path: "/api/v1/fs/attrs", userId, query: { uri } }))?.result?.attrs?.tags); }
    catch (error) {
      if (/** @type {any} */ (error)?.code === "memory_index_not_found") return null;
      throw error;
    }
  }

  /**
   * Lines matching a pattern under one root: `{ line, uri, content }`. The pattern is a regular expression of the
   * engine's; `escapeGrepPattern` makes a literal of an address.
   * @param {string} userId @param {string} uri @param {string} pattern @param {{ limit?: number, caseInsensitive?: boolean }} [options]
   * @returns {Promise<{ matches: Array<{ line: number, uri: string, content: string }>, filesScanned: number }>}
   */
  async grep(userId, uri, pattern, { limit = 100, caseInsensitive = false } = {}) {
    let body;
    try {
      body = await this.client.request({ method: "POST", path: "/api/v1/search/grep", userId, timeoutMs: READ_TIMEOUT_MS,
        body: { uri, pattern: String(pattern), node_limit: Math.max(1, Math.min(500, limit)), ...(caseInsensitive ? { case_insensitive: true } : {}) } });
    } catch (error) {
      if (/** @type {any} */ (error)?.code === "memory_index_not_found") return { matches: [], filesScanned: 0 };
      throw error;
    }
    const result = body?.result ?? {};
    return {
      matches: (Array.isArray(result.matches) ? result.matches : []).map((/** @type {any} */ match) => ({ line: Number(match.line) || 0, uri: String(match.uri ?? ""), content: String(match.content ?? "") })),
      filesScanned: Number(result.files_scanned) || 0,
    };
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Writing a page back

  /**
   * Write one page of a compiled tree back — a person's edit, or their blocks put back after a compile — as a checked write:
   * the page is downloaded first and written only if its bytes still hash to `expectedSha256`, the digest of the bytes the caller
   * last read, so a page the engine's own Compile changed since is not overwritten. Unlike a source it is written in the engine's
   * default mode, so the page's summary and vector follow its new text; `wait` (the default) answers once that is done, which is
   * also what keeps the next write to the same directory from finding it busy. A page whose bytes are no longer the ones named (or
   * that is gone) answers `knowledge_page_engine_changed` (409) and is not written; a directory still being processed answers the
   * client's `memory_index_conflict` (retryable). The comparison is this side's since v0.5.3: v0.5.1 and v0.5.2 checked it inside
   * the engine's file locks with `expected_sha256` on the `batch-write` operation, and v0.5.3 removed the key (its operation model
   * forbids unknown keys, so sending it is a 4xx). The read and the write are two requests, so they are made under the page's lease
   * (`knowledgeTargetLeases.mjs`), which a compile of the tree also takes from its submission until its task is seen ended: a
   * write-back while a compile holds the tree, or a compile while a write-back holds one of its pages, answers
   * `knowledge_target_busy` (409, retryable — the save stays queued) and touches nothing (E7 C-11).
   * @param {string} userId @param {string} uri @param {string} content
   * @param {{ expectedSha256: string, wait?: boolean }} options `expectedSha256`: the hex digest of the file as last read
   */
  async writePage(userId, uri, content, { expectedSha256, wait = true }) {
    if (!/^[a-f0-9]{64}$/.test(String(expectedSha256 ?? ""))) throw new HttpError(500, "knowledge_write_back_invalid", "A write-back always names the hash of the page it replaces.");
    const changed = () => new HttpError(409, "knowledge_page_engine_changed", "The page in the engine is not the one this write was made against.");
    const target = String(uri);
    const token = await this.leases.acquire(String(userId), target, "write", WRITE_LEASE_MS);
    if (!token) throw targetBusy();
    try {
      const held = await this.download(userId, uri);
      if (!held || sha256(held) !== expectedSha256) throw changed();
      const parent = target.slice(0, target.lastIndexOf("/"));
      try {
        await this.client.request({ method: "POST", path: "/api/v1/content/batch-write", userId, timeoutMs: WRITE_TIMEOUT_MS,
          body: { root_uri: parent, wait: Boolean(wait), operations: [{ uri, content: String(content ?? ""), mode: "replace" }] } });
      } catch (error) {
        // 409 is two refusals: the directory is still being processed (`path_busy`, retryable), and anything else the engine refuses.
        if (/** @type {any} */ (error)?.code === "memory_index_conflict" && /** @type {any} */ (error)?.upstreamDetails?.conflict_type !== "path_busy") throw changed();
        throw error;
      }
      return { uri, bytes: Buffer.byteLength(String(content ?? "")) };
    } finally {
      await this.leases.release(String(userId), target, token).catch(() => {});
    }
  }

  /** Give back a task's compile lease once the task is seen ended or is cancelled. @param {string} userId @param {string} taskId */
  async #releaseCompileLease(userId, taskId) {
    const key = `${userId}\u0000${taskId}`;
    const held = this.compileLeases.get(key);
    if (!held) return;
    this.compileLeases.delete(key);
    await this.leases.release(String(userId), held.target, held.token).catch(() => {});
  }

  /** Remove a whole subtree (a project's resources, a staging directory). @param {string} userId @param {string} uri */
  async removeTree(userId, uri) { return this.client.remove(userId, uri, { recursive: true }); }

  // -------------------------------------------------------------------------------------------------------------------
  // Compile

  /**
   * Submit one compile. Answers the task as the engine reports it: `{ taskId, status, stage }`.
   * @param {string} userId
   * @param {{ from: string[], to: string, skill: string, instruction?: string | null, idempotencyKey: string, mode?: "full" | null }} submission
   *   `skill`: one of `OPENVIKING_SKILL_NAMES`; `mode`: `"full"` only, for an engine that reads it (`compileRetryMode`), else absent
   */
  async submitCompile(userId, { from, to, skill, instruction = null, idempotencyKey, mode = null }) {
    if (!OPENVIKING_SKILL_NAMES.includes(skill)) throw new HttpError(500, "knowledge_skill_unknown", "That compile skill is not one this deployment installs.");
    if (!Array.isArray(from) || !from.length || from.length > 16) throw new HttpError(500, "knowledge_compile_invalid", "A compile reads between one and sixteen roots.");
    if (!idempotencyKey) throw new HttpError(500, "knowledge_compile_invalid", "A compile is always submitted with an idempotency key.");
    // The rule the identity shim used to enforce in front of the engine: every root is inside the acting user's own resources.
    const own = resourcesRoot(userId);
    for (const root of [...from, to]) {
      const value = String(root ?? "");
      if (!(value === own || value.startsWith(`${own}/`)) || value.split("/").some((part) => part === "." || part === "..")) {
        throw new HttpError(500, "knowledge_compile_invalid", "A compile reads and writes inside the acting user's own resources.");
      }
    }
    // The target is held from here until a read of the task finds it ended (`task`), it is cancelled, or the lease expires: a write-back
    // of one of its pages meanwhile is refused and stays queued (E7 C-11). The idempotency key is the lease's token, so a re-submission of
    // the same compile after a restart takes its own lease again.
    const target = String(to);
    const token = await this.leases.acquire(String(userId), target, "compile", this.compileLeaseMs, String(idempotencyKey));
    if (!token) throw targetBusy();
    try {
      const body = await this.client.request({ method: "POST", path: "/api/v1/compile", userId, idempotencyKey, timeoutMs: READ_TIMEOUT_MS,
        body: { from, to, skill: skillUri(skill), ...(instruction ? { instruction: String(instruction) } : {}), ...(mode === "full" ? { args: { mode: "full" } } : {}) } });
      this.counters.compiles += 1;
      const task = compileTask(body?.result);
      if (task.taskId) this.compileLeases.set(`${userId}\u0000${task.taskId}`, { target, token });
      if (task.terminal || !task.taskId) await this.leases.release(String(userId), target, token).catch(() => {});
      return task;
    } catch (error) {
      this.counters.failures += 1;
      await this.leases.release(String(userId), target, token).catch(() => {});
      throw error;
    }
  }

  /**
   * Ask the engine to consolidate one account's memories in place (`ov compile --skill memory`, v0.5.0 `docs/en/context-compilation/06-memory-consolidation.md`):
   * deduplicate, merge, split and compact under each type's own schema, facts preserved, no external source — which is why there is no
   * `from`, and why the target is the account's own memories root. It runs inside the engine (no VikingBot) and its model calls go
   * through the model gateway as `memory-extraction`. Answers at once with the task.
   * @param {string} userId
   * @param {{ to: string, instruction?: string | null, idempotencyKey: string }} submission `to`: the account's `memories` root or one memory type's directory
   */
  async submitMemoryConsolidation(userId, { to, instruction = null, idempotencyKey }) {
    if (!(String(to ?? "") === nativeMemoryRoot(userId) || String(to ?? "").startsWith(`${nativeMemoryRoot(userId)}/`))) throw new HttpError(500, "knowledge_compile_invalid", "A memory consolidation targets the account's own memories.");
    if (!idempotencyKey) throw new HttpError(500, "knowledge_compile_invalid", "A compile is always submitted with an idempotency key.");
    try {
      const body = await this.client.request({ method: "POST", path: "/api/v1/compile", userId, idempotencyKey, timeoutMs: READ_TIMEOUT_MS,
        body: { to, skill: "memory", ...(instruction ? { instruction: String(instruction) } : {}) } });
      this.counters.compiles += 1;
      return memoryConsolidationTask(body?.result);
    } catch (error) { this.counters.failures += 1; throw error; }
  }

  /** A consolidation task as the engine reports it now, or null for one it no longer holds. @param {string} userId @param {string} taskId */
  async memoryConsolidationTask(userId, taskId) {
    try { return memoryConsolidationTask((await this.client.request({ path: `/api/v1/tasks/${taskSegment(taskId)}`, userId }))?.result); }
    catch (error) {
      if (/** @type {any} */ (error)?.code === "memory_index_not_found") return null;
      throw error;
    }
  }

  /** A task as the engine reports it now, or null for one it no longer holds (expired, or never there). @param {string} userId @param {string} taskId */
  async task(userId, taskId) {
    let task;
    try { task = compileTask((await this.client.request({ path: `/api/v1/tasks/${taskSegment(taskId)}`, userId }))?.result); }
    catch (error) {
      if (/** @type {any} */ (error)?.code !== "memory_index_not_found") throw error;
      task = null;
    }
    // An ended task, or one the engine no longer holds, gives its target back to write-backs.
    if (!task || task.terminal) await this.#releaseCompileLease(userId, taskId);
    return task;
  }

  /** Ask a task to stop. One that already ended answers its final state; one that is gone answers null. @param {string} userId @param {string} taskId */
  async cancelTask(userId, taskId) {
    let task;
    try { task = compileTask((await this.client.request({ method: "POST", path: `/api/v1/tasks/${taskSegment(taskId)}/cancel`, userId }))?.result); }
    catch (error) {
      if (/** @type {any} */ (error)?.code !== "memory_index_not_found") throw error;
      task = null;
    }
    if (!task || task.terminal) await this.#releaseCompileLease(userId, taskId);
    return task;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // The engine's own parsers

  /**
   * Hand a file neither the local reader nor the parsing API takes to the engine's parsers and read back what they
   * made of it: an archive, a repository, a format with no name. The file goes into a staging directory of this user,
   * is parsed there, read back as Markdown and removed; nothing of it stays in the engine.
   *
   * @param {string} userId @param {{ name: string, bytes: Buffer, token: string, signal?: AbortSignal | null }} file
   *   `token`: a segment unique to this read (the source's id), so two reads never share a staging directory
   * @returns {Promise<{ text: string, files: Array<{ path: string, chars: number }> }>} the parsed files joined in
   *   path order, each under a line naming it; empty text when the engine produced none
   */
  async parseWithEngine(userId, { name, bytes, token, signal = null }) {
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(String(token))) throw new HttpError(500, "knowledge_staging_invalid", "A staging token is invalid.");
    const staging = `${resourcesRoot(userId)}/staging/${token}`;
    this.counters.engineParses += 1;
    try {
      await this.client.remove(userId, staging, { recursive: true }).catch(() => false);
      const uploaded = await this.#upload(userId, { name, bytes, signal });
      await this.client.request({ method: "POST", path: "/api/v1/resources", userId, timeoutMs: PARSE_TIMEOUT_MS,
        body: { temp_file_id: uploaded, to: staging, wait: true, processing_mode: "vectors_only" } });
      const entries = (await this.tree(userId, staging, { nodeLimit: 2000, levelLimit: 12 })).filter((entry) => !entry.isDir)
        .sort((left, right) => (left.relPath < right.relPath ? -1 : 1));
      /** @type {string[]} */
      const parts = [];
      const files = [];
      for (const entry of entries) {
        if (signal?.aborted) throw signal.reason ?? new HttpError(499, "source_parse_aborted", "The read was stopped.");
        const text = await this.read(userId, entry.uri);
        if (!text?.trim()) continue;
        files.push({ path: entry.relPath, chars: text.length });
        parts.push(entries.length > 1 ? `<!-- file: ${entry.relPath} -->\n${text.trim()}` : text.trim());
      }
      return { text: parts.join("\n\n"), files };
    } catch (error) { this.counters.failures += 1; throw error; }
    finally {
      await this.client.remove(userId, staging, { recursive: true }).catch(() => false);
    }
  }

  /**
   * `POST /api/v1/resources/temp_upload`, multipart: the one request of this module that does not go through
   * `OpenVikingClient.request`, which carries JSON only. The same credential, the same asserted identity, no role.
   * @param {string} userId @param {{ name: string, bytes: Buffer, signal?: AbortSignal | null }} file @returns {Promise<string>} the temp file id
   */
  async #upload(userId, { name, bytes, signal = null }) {
    if (!this.client.configured) throw new HttpError(503, "memory_index_url_missing", "The memory index is not configured.");
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)]), String(name).split("/").pop() || "upload");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PARSE_TIMEOUT_MS);
    const stop = () => controller.abort();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      let response;
      try {
        response = await this.client.fetchImpl(`${this.client.baseUrl}/api/v1/resources/temp_upload`, {
          method: "POST", body: form, signal: controller.signal,
          headers: { Accept: "application/json", "X-API-Key": this.client.apiKey, "X-OpenViking-Account": this.client.account, "X-OpenViking-User": openVikingUserId(userId) },
        });
      } catch {
        throw new HttpError(503, controller.signal.aborted ? "memory_index_timeout" : "memory_index_unavailable", "The memory index is unavailable.");
      }
      const text = await response.text().catch(() => "");
      /** @type {any} */
      let parsed = null;
      try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
      if (!response.ok) {
        const code = response.status === 413 ? "memory_index_payload_too_large" : response.status === 401 || response.status === 403 ? "memory_index_auth_failed" : "memory_index_rejected";
        throw Object.assign(new HttpError(502, code, `POST /api/v1/resources/temp_upload -> ${response.status}`), { upstreamStatus: response.status, upstreamCode: parsed?.error?.code ?? null });
      }
      const id = parsed?.result?.temp_file_id;
      if (typeof id !== "string" || !id) throw new HttpError(502, "memory_index_response_invalid", "The upload answered without a file id.");
      return id;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }
  }

  status() { return { configured: this.configured, ...this.counters }; }
}

/** A task id as one path segment. @param {unknown} taskId */
function taskSegment(taskId) {
  const id = String(taskId ?? "");
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw new HttpError(500, "knowledge_task_invalid", "A compile task id is invalid.");
  return id;
}

/**
 * A compile task, in the few fields the scheduler reads. `usage` is the engine's own count for the task's compile
 * rounds (input and output tokens, cache hits not told apart); the summaries written after it are not in it.
 * @param {any} task
 */
export function compileTask(task) {
  if (!task || typeof task !== "object" || typeof task.task_id !== "string") throw new HttpError(502, "memory_index_response_invalid", "The engine answered without a task.");
  // v0.5.1 moved the token counts to `meta.pipeline.tokens` (`{ input, output, cached }`; v0.5.0 had `meta.token_usage`).
  const tokens = task.meta?.pipeline?.tokens;
  const inputTokens = Number(tokens?.input) || 0;
  const outputTokens = Number(tokens?.output) || 0;
  const result = task.result && typeof task.result === "object" ? task.result : null;
  const lines = (/** @type {unknown} */ list) => (Array.isArray(list) ? list.map(value => String(value).slice(0, 2000)).slice(0, 20) : []);
  const paths = (list) => {
    const all = Array.isArray(list) ? list : [], kept = [];
    let bytes = 0, truncated = false;
    for (const value of all) {
      const raw = String(typeof value === "string" ? value : value?.uri ?? value?.path ?? "");
      const text = raw.slice(0, 1000);
      if (kept.length >= 2000 || bytes + Buffer.byteLength(text) > 16384) { truncated = true; break; }
      kept.push(text); bytes += Buffer.byteLength(text);
      if (text !== raw || typeof value !== "string") truncated = true;
    }
    return { paths: kept, count: all.length, truncated };
  };
  const updated = paths(result?.updated), created = paths(result?.created), unchanged = paths(result?.unchanged);
  return {
    taskId: task.task_id,
    status: String(task.status ?? ""),
    stage: typeof task.stage === "string" ? task.stage : null,
    terminal: COMPILE_TERMINAL_STATES.includes(String(task.status ?? "")),
    error: typeof task.error === "string" && task.error ? task.error.slice(0, 500) : null,
    processingSeconds: Number.isFinite(Number(task.processing_seconds)) ? Number(task.processing_seconds) : null,
    usage: tokens && typeof tokens === "object" ? { inputTokens, outputTokens, cachedTokens: Number(tokens.cached) || 0, totalTokens: inputTokens + outputTokens } : null,
    result: result ? { pageCount: Number(result.page_count) || 0, linkCount: Number(result.link_count) || 0, conflicts: Array.isArray(result.conflicts) ? result.conflicts.length : 0,
      updated: updated.paths, updatedCount: updated.count, updatedTruncated: updated.truncated,
      created: created.paths, createdCount: created.count, createdTruncated: created.truncated,
      unchanged: unchanged.paths, unchangedCount: unchanged.count, unchangedTruncated: unchanged.truncated,
      // What a task that says `completed` still reports: the warnings of its result and the errors of the jobs that failed.
      warnings: [...lines(result.warnings), ...lines(task.meta?.pipeline?.errors).filter((line) => !lines(result.warnings).includes(line))].slice(0, 20) } : null,
  };
}

/**
 * A memory-consolidation task: its state, and the files it changed as the engine lists them (URIs only, never content), with what went
 * wrong in part. A task that changed nothing and says nothing is a completed no-op; `errors` are read whatever the status.
 * @param {any} task
 */
export function memoryConsolidationTask(task) {
  if (!task || typeof task !== "object" || typeof task.task_id !== "string") throw new HttpError(502, "memory_index_response_invalid", "The engine answered without a task.");
  const result = task.result && typeof task.result === "object" ? task.result : null;
  const uris = (/** @type {unknown} */ list) => (Array.isArray(list) ? list.map(String).filter((uri) => uri.startsWith("viking://")).slice(0, 2_000) : []);
  return {
    taskId: task.task_id,
    /** The directory it consolidates (`resource_id`): which memory type, for a pass that walks them. */
    target: typeof task.resource_id === "string" ? task.resource_id.slice(0, 600) : null,
    status: String(task.status ?? ""),
    terminal: COMPILE_TERMINAL_STATES.includes(String(task.status ?? "")),
    error: typeof task.error === "string" && task.error ? task.error.slice(0, 500) : null,
    result: result ? {
      adds: uris(result.adds), updates: uris(result.updates), deletes: uris(result.deletes),
      errors: Array.isArray(result.errors) ? result.errors.map((/** @type {any} */ item) => String(typeof item === "string" ? item : item?.message ?? item?.error ?? "error").slice(0, 300)).slice(0, 20) : [],
      traceId: typeof result.trace_id === "string" ? result.trace_id.slice(0, 120) : null,
    } : null,
  };
}

/** A literal as a pattern for `grep`: every character the engine's regular expressions give a meaning is escaped. @param {string} literal */
export function escapeGrepPattern(literal) {
  return String(literal).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
