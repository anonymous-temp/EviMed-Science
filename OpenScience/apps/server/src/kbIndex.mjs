import { ownedSourceProjectSql } from "./internalProjects.mjs";
import path from "node:path";
import { sourceOriginOf, workspaceLayout } from "@evimed/domain";
import { KB_INDEX_METHOD, chunkDocument, embeddingInputReceipt, embeddingText, estimateTokens, passageQuery, trigramTerms, tsqueryLiteral, tsvectorLiteral } from "./kbChunker.mjs";
import { migrateKnowledgeBaseIndex } from "./kbPersistence.mjs";
import { searchTokens } from "./searchTokens.mjs";
import { HttpError } from "./security.mjs";
import { SOURCE_READABLE_SQL, sourceParserRevision, sourceReadable } from "./sourceService.mjs";

/**
 * Knowledge-base search: the index a run's `kb_search` reads, and the worker
 * that keeps it equal to the sources.
 *
 * Hidden knowledge, and the rulings it follows (plan §3.2):
 *
 * - It is a tool the model chooses, never a retrieval forced into every turn
 *   (principle 12). A library small enough to read whole is answered with the
 *   list of files to read, and that advice lives in the result, not in control
 *   flow (principle 7): Anthropic's guidance is not to retrieve under ~200K
 *   tokens, and with a 1M context and a 98% cache hit rate reading is cheaper
 *   than being wrong about what retrieval missed.
 * - Past that it is hybrid: CJK-pair and word terms in a `tsvector` (the same
 *   tokenizer recall uses), trigram similarity for drug names and misspellings,
 *   and cosine similarity over embeddings, fused by reciprocal rank (k = 60 —
 *   the constant the RRF paper settled on and memory recall uses) and then
 *   reranked by `qwen3-rerank` with an instruction about this kind of question.
 *   A leg whose extension or key is missing is skipped and the result says
 *   which ran; a reranker that fails keeps the fused order.
 * - Every hit carries UTF-16 offsets into the captured text — the text a
 *   quotation is checked against — and the snippet is exactly that slice.
 * - The index is derived. The worker indexes any searchable source whose text
 *   it does not hold, fills vectors in bounded batches so a long document is
 *   keyword-searchable at once, and drops index documents no live source still
 *   names. `pnpm rebuild:kb-index` empties and refills it.
 * - It reads no memory: notes and records are the memory port's (principle 18).
 */

/** The rank-fusion constant (Cormack et al., 2009), as memory recall uses. */
export const KB_RRF_K = 60;
/** How many candidates each leg contributes, and how many the reranker sees. */
const LEG_LIMIT = 50;
const RERANK_CANDIDATES = 30;
/** How much text one hit quotes: a passage, not a page. */
const SNIPPET_CHARS = 700;
/** Chunks embedded per worker pass: ten requests of ten. */
const EMBED_BATCH = 100;
/** How many chunk rows one insert statement carries. */
const INSERT_BATCH = 200;
/** A source whose indexing failed is not retried before this. */
const FAILURE_BACKOFF_MS = 5 * 60_000;
// What may be searched is what the page calls usable (`sourceReadable`): a
// document is indexed as soon as its text is written out, not once its
// understanding is in (2026-09-24).

/** What the reranker is asked to rank for (English, per qwen3-rerank's docs). */
export const KB_RERANK_INSTRUCT = "Given a question from a clinical pharmacist or medical researcher, rank passages from their own documents by how directly each answers it; exact drug names, doses and abbreviations matter";

/** The SQL twin of `sourceParserRevision`: the key a source's text is indexed
 *  under, read from its stored analysis. */
const REVISION_SQL = `coalesce(d.payload->'analysis'->>'parserRevision',
  (d.payload->'analysis'->'extractor'->>'name') || '@' || (d.payload->'analysis'->'extractor'->>'version'))`;

/** An index document some live source can re-derive. */
const DERIVABLE_SQL = `EXISTS (SELECT 1 FROM evimed_product.documents d WHERE d.user_id=k.user_id AND d.kind='source' AND d.deleted_at IS NULL AND ${SOURCE_READABLE_SQL}
  AND d.payload->'fingerprint'->>'sha256'=k.sha256 AND d.payload->'analysis'->>'textSha256'=k.text_sha256
  AND ${REVISION_SQL}=k.parser_revision)`;

/** An index document the personal library's copy of a document is searched
 *  through; $2–$5 are the held keys' user, sha256, revision and text digest. */
const HELD_SQL = `EXISTS (SELECT 1 FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS h(user_id, sha256, parser_revision, text_sha256)
  WHERE h.user_id=k.user_id AND h.sha256=k.sha256 AND h.parser_revision=k.parser_revision AND h.text_sha256=k.text_sha256)`;

/** Every indexed read re-proves the parent and the input selected by readiness. */
const PROVEN_JOIN = `JOIN evimed_kb.documents d ON d.user_id=c.user_id AND d.sha256=c.sha256
  AND d.parser_revision=c.parser_revision AND d.text_sha256=c.text_sha256
  AND d.index_method='${KB_INDEX_METHOD}' AND d.embedding_input_sha256=scope.expected_input_sha256`;
const SCOPE_CTE = "WITH scope AS (SELECT * FROM unnest($2::text[],$3::text[],$4::text[],$5::text[]) AS s(sha256,parser_revision,text_sha256,expected_input_sha256))";
/** @param {any} row */
function candidateOf(row) { return `${keyOf(row)}\u0000${row.ordinal}\u0000${row.embedding_input_sha256}`; }

/** How much of a chunk the line of a page's search result quotes around the match, before and after it. */
const PASSAGE_BEFORE = 40;
const PASSAGE_AFTER = 80;
/** How many chunks one page search reads back, how many passages a document shows, and how many documents answer. */
const PASSAGE_CHUNKS = 200;
const PASSAGE_PER_DOCUMENT = 3;
const PASSAGE_DOCUMENTS = 40;

/** One index document's identity, the same whichever side names it.
 * @param {{ sha256: string, parser_revision?: string, parserRevision?: string, text_sha256?: string, textSha256?: string }} row */
function keyOf(row) {
  return `${row.sha256}\u0000${row.parser_revision ?? row.parserRevision}\u0000${row.text_sha256 ?? row.textSha256}`;
}

/** A window of a chunk around where the question's terms occur, never cutting
 *  a surrogate pair. Offsets stay absolute.
 * @param {string} content @param {number} start @param {string[]} terms */
function snippetWindow(content, start, terms) {
  if (content.length <= SNIPPET_CHARS) return { start, end: start + content.length, snippet: content };
  const lower = content.toLowerCase();
  let at = -1;
  for (const term of [...terms].sort((left, right) => right.length - left.length)) {
    at = lower.indexOf(term);
    if (at !== -1) break;
  }
  let from = at === -1 ? 0 : Math.max(0, Math.min(content.length - SNIPPET_CHARS, at - Math.floor(SNIPPET_CHARS / 3)));
  let to = from + SNIPPET_CHARS;
  if (from > 0 && content.charCodeAt(from) >= 0xDC00 && content.charCodeAt(from) <= 0xDFFF) from += 1;
  if (to < content.length && content.charCodeAt(to - 1) >= 0xD800 && content.charCodeAt(to - 1) <= 0xDBFF) to -= 1;
  return { start: start + from, end: start + to, snippet: content.slice(from, to) };
}

/**
 * One line of a chunk around where the search matched: a few words before, the match, a few after, whitespace folded, an
 * ellipsis where it was cut. Offsets stay absolute (UTF-16, into the captured text), and the cut never lands inside a
 * surrogate pair.
 * @param {string} content @param {number} start the chunk's offset @param {number} at where the match is in the chunk @param {number} length
 */
function passageLine(content, start, at, length) {
  let from = Math.max(0, at - PASSAGE_BEFORE);
  let to = Math.min(content.length, at + length + PASSAGE_AFTER);
  if (from > 0 && content.charCodeAt(from) >= 0xDC00 && content.charCodeAt(from) <= 0xDFFF) from += 1;
  if (to < content.length && content.charCodeAt(to - 1) >= 0xD800 && content.charCodeAt(to - 1) <= 0xDBFF) to -= 1;
  const text = content.slice(from, to).replace(/\s+/g, " ").trim();
  return { start: start + from, end: start + to, snippet: `${from > 0 ? "…" : ""}${text}${to < content.length ? "…" : ""}` };
}

export class KnowledgeBaseIndex {
  /**
   * @param {{ database: any, sources: any, embedder?: any, rerank?: any, dimension: number,
   *   smallLibraryTokens?: number, reconcileMs?: number, canRun?: () => boolean, report?: (code: string) => void }} options
   */
  constructor({ database, sources, embedder = null, rerank = null, dimension, smallLibraryTokens = 150_000, reconcileMs = 60_000,
    canRun = () => true, report = () => {} }) {
    if (!database || !sources) throw new TypeError("The knowledge-base index needs the product database and the source service.");
    this.database = database;
    this.sources = sources;
    this.embedder = embedder;
    this.rerank = rerank;
    this.dimension = dimension;
    this.smallLibraryTokens = smallLibraryTokens;
    this.reconcileMs = reconcileMs;
    // Maintenance (a restore, an export) pauses background writers; the index
    // waits for it like every other worker rather than racing it.
    this.canRun = canRun;
    this.report = report;
    /** @type {any} */
    this.library = null;
    this.timer = null;
    this.wakeTimer = null;
    this.running = null;
    this.closed = false;
    this.lastError = null;
    this.capabilities = null;
    /** @type {Map<string, number>} source key → retry-after epoch ms */
    this.backoff = new Map();
    this.counters = { indexedDocuments: 0, indexFailures: 0, embeddedChunks: 0, searches: 0, searchFailures: 0, smallLibraryAnswers: 0 };
  }

  /**
   * The personal library joins the search scope (plan §3.2 #4). It answers
   * three questions, and the index asks it nothing else: which of its copies a
   * run may search (`searchScope`), which index documents those copies are
   * searched through (`heldIndexKeys` — kept when no project names them any
   * more), and a convergence pass over its copies (`syncCopies`).
   * @param {{ searchScope: (userId: string, projectId: string) => Promise<any[]>, accountScope: (userId: string) => Promise<any[]>, heldIndexKeys: (userId: string | null) => Promise<{ userId: string, sha256: string, parserRevision: string, textSha256: string }[]>, syncCopies: (options: { userId?: string | null }) => Promise<any> } | null} library
   */
  useLibrary(library) { this.library = library; return this; }

  async ready() {
    const capabilities = await migrateKnowledgeBaseIndex(this.database, { dimension: this.dimension });
    this.capabilities = capabilities;
    return capabilities;
  }

  status() {
    return {
      capabilities: this.capabilities,
      embeddings: Boolean(this.embedder?.configured),
      rerank: Boolean(this.rerank?.configured),
      lastError: this.lastError,
      counters: { ...this.counters, ...(this.embedder ? { embedding: { ...this.embedder.counters } } : {}) },
    };
  }

  start() {
    this.closed = false;
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.reconcileMs);
    this.timer.unref?.();
    this.wake();
  }

  /** Ask for a pass soon — after a source finishes, say — without stacking them. */
  wake() {
    if (this.wakeTimer || this.closed) return;
    this.wakeTimer = setTimeout(() => { this.wakeTimer = null; void this.tick(); }, 250);
    this.wakeTimer.unref?.();
  }

  async tick() {
    if (this.running) return this.running;
    if (!this.canRun()) return null;
    this.running = this.sync().catch((error) => {
      this.lastError = typeof error?.code === "string" ? error.code : "kb_index_failed";
      this.report(this.lastError);
      return null;
    }).finally(() => { this.running = null; });
    return this.running;
  }

  async close() {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.timer = null;
    this.wakeTimer = null;
    await this.running;
  }

  /**
   * One convergence pass: index what is missing, fill vectors, drop what no
   * source names any more, and bring the library's copies up to date.
   * @param {{ userId?: string | null, limit?: number }} [options]
   */
  async sync({ userId = null, limit = 10 } = {}) {
    const capabilities = await this.ready();
    limit = Number.isSafeInteger(limit) && limit > 0 ? limit : 10;
    const targetModel = this.embedder?.modelKey ?? null;
    const excluded = [...this.backoff].filter(([, until]) => until > Date.now()).map(([key]) => key);
    // Select old index rows directly: detached library copies have no capture.
    const maintenance = (await this.database.query(`SELECT * FROM evimed_kb.documents
      WHERE ($1::text IS NULL OR user_id=$1)
      AND (index_method IS DISTINCT FROM $2 OR embedding_input_sha256 IS NULL OR embedding_model IS DISTINCT FROM $3)
      AND NOT ((user_id || chr(1) || sha256 || chr(1) || parser_revision || chr(1) || text_sha256)=ANY($4::text[]))
      ORDER BY indexed_at,user_id,sha256,parser_revision,text_sha256 LIMIT $5`,
    [userId, KB_INDEX_METHOD, targetModel, excluded.map(key => key.replaceAll("\u0000", "\u0001")), limit])).rows;
    let repaired = 0;
    let modelReset = 0;
    let failed = 0;
    for (const row of maintenance) {
      const backoffKey = `${row.user_id}\u0000${keyOf(row)}`;
      try {
        const result = await this.#maintainDocument(row, capabilities.vector, targetModel);
        repaired += result.repaired;
        modelReset += result.modelReset;
        this.backoff.delete(backoffKey);
      } catch (error) {
        failed += 1;
        this.counters.indexFailures += 1;
        this.lastError = error?.code ?? "kb_index_repair_failed";
        this.report(this.lastError);
        this.backoff.set(backoffKey, Date.now() + FAILURE_BACKOFF_MS);
      }
    }
    const pending = await this.database.query(`SELECT d.user_id, d.id, d.project_id, d.payload, d.revision FROM evimed_product.documents d
      WHERE d.kind='source' AND d.deleted_at IS NULL AND ${SOURCE_READABLE_SQL}
        AND d.payload->'analysis'->>'textSha256' IS NOT NULL
        AND ($1::text IS NULL OR d.user_id=$1)
        AND NOT EXISTS (SELECT 1 FROM evimed_kb.documents k WHERE k.user_id=d.user_id AND k.sha256=d.payload->'fingerprint'->>'sha256'
          AND k.text_sha256=d.payload->'analysis'->>'textSha256' AND k.parser_revision=${REVISION_SQL})
      ORDER BY d.updated_at, d.id LIMIT $2`, [userId, Math.max(1, limit * 4)]);
    let indexed = 0;
    const seen = new Set();
    for (const row of pending.rows) {
      if (indexed + repaired + modelReset + failed >= limit) break;
      const key = keyOf({ sha256: row.payload.fingerprint?.sha256, parserRevision: sourceParserRevision(row.payload.analysis), textSha256: row.payload.analysis?.textSha256 });
      const backoffKey = `${row.user_id}\u0000${key}`;
      if (seen.has(backoffKey) || (this.backoff.get(backoffKey) ?? 0) > Date.now()) continue;
      seen.add(backoffKey);
      try {
        await this.indexSource(row);
        this.backoff.delete(backoffKey);
        indexed += 1;
      } catch (error) {
        failed += 1;
        this.counters.indexFailures += 1;
        this.lastError = typeof error?.code === "string" ? error.code : "kb_index_failed";
        this.backoff.set(backoffKey, Date.now() + FAILURE_BACKOFF_MS);
      }
    }
    const embedded = capabilities.vector && this.embedder?.configured ? await this.#embedMissing(userId) : 0;
    const removed = await this.#collect(userId);
    const library = this.library ? await this.library.syncCopies({ userId }).catch(() => null) : null;
    const remaining = await this.#remaining(userId, targetModel, capabilities.vector);
    if (!failed && !remaining.unproven && !remaining.pendingModelReset && !(remaining.pendingEmbedding && this.embedder?.configured)) this.lastError = null;
    return { indexed, repaired, modelReset, failed, embedded, removed, ...remaining, ...(library ? { library } : {}) };
  }

  /** Remaining unproven rows and pending target resets; neither means complete.
   * @param {string|null} userId @param {string|null} targetModel @param {boolean} vector */
  async #remaining(userId, targetModel, vector) {
    const row = (await this.database.query(`SELECT
      count(*) FILTER (WHERE index_method IS DISTINCT FROM $2 OR embedding_input_sha256 IS NULL)::integer AS unproven,
      count(*) FILTER (WHERE embedding_model IS DISTINCT FROM $3)::integer AS "pendingModelReset"
      FROM evimed_kb.documents WHERE ($1::text IS NULL OR user_id=$1)`, [userId, KB_INDEX_METHOD, targetModel])).rows[0];
    const pendingEmbedding = vector ? (await this.database.query(`SELECT count(*)::integer AS n FROM evimed_kb.chunks c
      JOIN evimed_kb.documents d USING (user_id,sha256,parser_revision,text_sha256)
      WHERE ($1::text IS NULL OR c.user_id=$1) AND d.index_method=$2 AND d.embedding_input_sha256 IS NOT NULL
      AND d.embedding_model IS NOT DISTINCT FROM $3 AND c.embedding IS NULL`, [userId,KB_INDEX_METHOD,targetModel])).rows[0].n : 0;
    return { unproven: row.unproven, pendingModelReset: row.pendingModelReset, pendingEmbedding };
  }

  /** Repair only from preserved chunk bodies, never from metadata-bearing library files.
   * The same lock serializes fresh indexing, repair, model reset and vector CAS.
   * @param {any} selected @param {boolean} vector @param {string|null} targetModel */
  async #maintainDocument(selected, vector, targetModel) {
    return this.database.transaction(async client => {
      const args = [selected.user_id, selected.sha256, selected.parser_revision, selected.text_sha256];
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`kb:${args.join(":")}`]);
      const document = (await client.query(`SELECT * FROM evimed_kb.documents
        WHERE user_id=$1 AND sha256=$2 AND parser_revision=$3 AND text_sha256=$4`, args)).rows[0];
      if (!document) return { repaired: 0, modelReset: 0 };
      const legacy = document.index_method !== KB_INDEX_METHOD || !document.embedding_input_sha256;
      const reset = document.embedding_model !== targetModel;
      if (!legacy && !reset) return { repaired: 0, modelReset: 0 };
      let receipt = document.embedding_input_sha256;
      if (legacy) {
        const chunks = (await client.query(`SELECT ordinal,start_offset,end_offset,content FROM evimed_kb.chunks
          WHERE user_id=$1 AND sha256=$2 AND parser_revision=$3 AND text_sha256=$4 ORDER BY ordinal`, args)).rows;
        let previousEnd = 0;
        if (chunks.length !== document.chunk_count || chunks.some((chunk, ordinal) => {
          const valid = chunk.ordinal === ordinal && Number.isSafeInteger(chunk.start_offset) && Number.isSafeInteger(chunk.end_offset)
            && chunk.start_offset >= previousEnd && chunk.end_offset >= chunk.start_offset && chunk.end_offset <= document.char_count
            && typeof chunk.content === "string" && chunk.content.length === chunk.end_offset - chunk.start_offset;
          previousEnd = chunk.end_offset;
          return !valid;
        })) throw new HttpError(409, "kb_legacy_chunks_invalid", "The preserved index chunks cannot prove their content offsets.");
        for (let at = 0; at < chunks.length; at += INSERT_BATCH) {
          const batch = chunks.slice(at, at + INSERT_BATCH);
          await client.query(`UPDATE evimed_kb.chunks c SET context_prefix='',heading_path='',lexemes=x.lexemes::tsvector
            FROM unnest($5::integer[],$6::text[]) AS x(ordinal,lexemes)
            WHERE c.user_id=$1 AND c.sha256=$2 AND c.parser_revision=$3 AND c.text_sha256=$4 AND c.ordinal=x.ordinal`,
          [...args, batch.map(chunk => chunk.ordinal), batch.map(chunk => tsvectorLiteral(chunk.content))]);
        }
        receipt = embeddingInputReceipt(chunks.map(chunk => ({ ordinal: chunk.ordinal, prefix: "", content: chunk.content })));
      }
      if (vector) await client.query(`UPDATE evimed_kb.chunks SET embedding=NULL
        WHERE user_id=$1 AND sha256=$2 AND parser_revision=$3 AND text_sha256=$4`, args);
      await client.query(`UPDATE evimed_kb.documents SET title='',index_method=$5,embedding_input_sha256=$6,embedding_model=$7
        WHERE user_id=$1 AND sha256=$2 AND parser_revision=$3 AND text_sha256=$4`, [...args, KB_INDEX_METHOD, receipt, targetModel]);
      return { repaired: legacy ? 1 : 0, modelReset: !legacy && reset ? 1 : 0 };
    });
  }

  /**
   * Index one source's captured text: chunks and terms in one transaction, so
   * a search never sees half a document. Vectors follow in bounded batches.
   * @param {{ user_id: string, id: string, project_id: string, payload: any, revision?: number }} row
   */
  async indexSource(row) {
    const source = { id: row.id, projectId: row.project_id, payload: row.payload, revision: row.revision };
    const capture = await this.sources.loadCapture(row.user_id, source);
    if (!capture) throw new HttpError(409, "kb_capture_unavailable", "The source has no current capture to index.");
    const text = capture.input.text;
    const chunks = chunkDocument({ text, pageMap: capture.pageMap }).map((chunk) => {
      const content = text.slice(chunk.start, chunk.end);
      return { ...chunk, content, lexemes: tsvectorLiteral(`${chunk.prefix}\n${content}`) };
    });
    const key = { sha256: row.payload.fingerprint.sha256, revision: sourceParserRevision(row.payload.analysis), textSha256: row.payload.analysis.textSha256 };
    await this.database.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`kb:${row.user_id}:${key.sha256}:${key.revision}:${key.textSha256}`]);
      await client.query("DELETE FROM evimed_kb.documents WHERE user_id=$1 AND sha256=$2 AND parser_revision=$3 AND text_sha256=$4",
        [row.user_id, key.sha256, key.revision, key.textSha256]);
      await client.query(`INSERT INTO evimed_kb.documents(user_id,sha256,parser_revision,text_sha256,title,char_count,token_estimate,chunk_count,index_method,embedding_input_sha256,embedding_model)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [row.user_id, key.sha256, key.revision, key.textSha256, "", text.length, estimateTokens(text), chunks.length, KB_INDEX_METHOD, embeddingInputReceipt(chunks), this.embedder?.modelKey ?? null]);
      for (let at = 0; at < chunks.length; at += INSERT_BATCH) {
        const batch = chunks.slice(at, at + INSERT_BATCH);
        await client.query(`INSERT INTO evimed_kb.chunks(user_id,sha256,parser_revision,text_sha256,ordinal,start_offset,end_offset,page,heading_path,context_prefix,content,lexemes)
          SELECT $1,$2,$3,$4,x.ordinal,x.start_offset,x.end_offset,x.page,x.heading_path,x.context_prefix,x.content,x.lexemes::tsvector
          FROM unnest($5::integer[],$6::integer[],$7::integer[],$8::integer[],$9::text[],$10::text[],$11::text[],$12::text[])
            AS x(ordinal,start_offset,end_offset,page,heading_path,context_prefix,content,lexemes)`,
        [row.user_id, key.sha256, key.revision, key.textSha256, batch.map((chunk) => chunk.ordinal), batch.map((chunk) => chunk.start),
          batch.map((chunk) => chunk.end), batch.map((chunk) => chunk.page), batch.map((chunk) => chunk.headingPath),
          batch.map((chunk) => chunk.prefix), batch.map((chunk) => chunk.content), batch.map((chunk) => chunk.lexemes)]);
      }
    });
    this.counters.indexedDocuments += 1;
    return { chunks: chunks.length };
  }

  /** Provider awaits happen outside transactions; the selected receipt and target
   * model must still match after the await. @param {string | null} userId */
  async #embedMissing(userId) {
    const embedder = this.embedder;
    const model = embedder.modelKey;
    const rows = (await this.database.query(`SELECT c.user_id,c.sha256,c.parser_revision,c.text_sha256,c.ordinal,c.context_prefix,c.content,
        d.index_method,d.embedding_input_sha256,d.embedding_model
      FROM evimed_kb.chunks c JOIN evimed_kb.documents d USING (user_id,sha256,parser_revision,text_sha256)
      WHERE c.embedding IS NULL AND d.index_method=$3 AND d.embedding_input_sha256 IS NOT NULL AND d.embedding_model=$4
      AND ($1::text IS NULL OR c.user_id=$1) ORDER BY d.indexed_at,c.ordinal LIMIT $2`,
    [userId, EMBED_BATCH, KB_INDEX_METHOD, model])).rows;
    if (!rows.length) return 0;
    let vectors;
    try { vectors = await embedder.embedDocuments(rows.map(row => embeddingText({ prefix: row.context_prefix }, row.content))); }
    catch (error) {
      this.lastError = error?.code ?? "kb_embedding_failed";
      return 0;
    }
    const embedded = await this.database.transaction(async client => {
      const locks = [...new Set(rows.map(row => `kb:${row.user_id}:${row.sha256}:${row.parser_revision}:${row.text_sha256}`))].sort();
      for (const lock of locks) await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [lock]);
      let affected = 0;
      for (const [index, row] of rows.entries()) {
        const result = await client.query(`UPDATE evimed_kb.chunks c SET embedding=$6::vector FROM evimed_kb.documents d
          WHERE c.user_id=$1 AND c.sha256=$2 AND c.parser_revision=$3 AND c.text_sha256=$4 AND c.ordinal=$5 AND c.embedding IS NULL
          AND d.user_id=c.user_id AND d.sha256=c.sha256 AND d.parser_revision=c.parser_revision AND d.text_sha256=c.text_sha256
          AND d.index_method=$7 AND d.embedding_input_sha256=$8 AND d.embedding_model=$9`,
        [row.user_id,row.sha256,row.parser_revision,row.text_sha256,row.ordinal,`[${vectors[index].join(",")}]`,
          row.index_method,row.embedding_input_sha256,row.embedding_model]);
        affected += result.rowCount ?? 0;
      }
      return affected;
    });
    this.counters.embeddedChunks += embedded;
    return embedded;
  }

  /** Drop index documents no live source names any more, except those the
   *  personal library still searches its copy of a document through.
   *  @param {string | null} userId */
  async #collect(userId) {
    const held = await this.#heldKeys(userId);
    const result = await this.database.query(`DELETE FROM evimed_kb.documents k WHERE ($1::text IS NULL OR k.user_id=$1)
      AND NOT ${DERIVABLE_SQL} AND NOT ${HELD_SQL}`, [userId, ...held]);
    return result.rowCount ?? 0;
  }

  /** The library's held index keys, as the four parallel arrays `HELD_SQL`
   *  reads. @param {string | null} userId */
  async #heldKeys(userId) {
    const keys = this.library ? await this.library.heldIndexKeys(userId) : [];
    return [keys.map((key) => key.userId), keys.map((key) => key.sha256), keys.map((key) => key.parserRevision), keys.map((key) => key.textSha256)];
  }

  /** Empty the index for these accounts (all when none are named) and refill
   *  it until nothing is pending. What no source can re-derive — the library's
   *  copy of a document whose every project copy is gone — is kept: emptying
   *  it would lose that document's search for good.
   *  @param {{ userIds?: string[] | null }} [options] */
  async rebuild({ userIds = null } = {}) {
    await this.ready();
    for (const scope of userIds ?? [null]) {
      const held = await this.#heldKeys(scope);
      await this.database.query(`DELETE FROM evimed_kb.documents k WHERE ($1::text IS NULL OR k.user_id=$1)
        AND (${DERIVABLE_SQL} OR NOT ${HELD_SQL})`, [scope, ...held]);
    }
    this.backoff.clear();
    const totals = { indexed: 0, repaired: 0, modelReset: 0, failed: 0, embedded: 0, unproven: 0, pendingModelReset: 0, pendingEmbedding: 0 };
    for (const scope of userIds ?? [null]) {
      let remaining = { unproven: 0, pendingModelReset: 0, pendingEmbedding: 0 };
      for (let pass = 0; pass < 10_000; pass += 1) {
        const result = await this.sync({ userId: scope, limit: 20 });
        totals.indexed += result.indexed;
        totals.failed += result.failed;
        totals.embedded += result.embedded;
        totals.repaired += result.repaired;
        totals.modelReset += result.modelReset;
        remaining = result;
        if (!result.indexed && !result.embedded && !result.repaired && !result.modelReset) break;
      }
      totals.unproven += remaining.unproven;
      totals.pendingModelReset += remaining.pendingModelReset;
      totals.pendingEmbedding += remaining.pendingEmbedding;
    }
    return totals;
  }

  /**
   * The documents a run may search: its project's sources and the user's
   * library, each with the path a run reads it at. The library answers for its
   * own entries — a copy it holds is searchable even once no project does.
   * @param {string} userId @param {string} projectId @param {string[] | null} sourceIds
   * @param {{ includeLibrary?: boolean, acceptSource?: ((source:any)=>Promise<boolean>) | null }} options
   */
  async #scope(userId, projectId, sourceIds, { includeLibrary = true, acceptSource = null } = {}) {
    const rows = (await this.database.query(`SELECT id, project_id, payload, revision FROM evimed_product.documents
      WHERE user_id=$1 AND project_id=$2 AND kind='source' AND deleted_at IS NULL
      ORDER BY created_at, id`, [userId, projectId])).rows;
    const admitted = [];
    for (const row of rows) if (!acceptSource || await acceptSource({ id: row.id, kind: 'source', userId, projectId: row.project_id,
      revision: row.revision, payload: row.payload, deletedAt: null }) === true) admitted.push(row);
    const project = admitted.map((row) => {
      const payload = row.payload;
      const artifact = typeof payload.outputs?.artifactPath === "string" ? payload.outputs.artifactPath : "";
      const readPath = artifact.startsWith("knowledge-base/") ? `${workspaceLayout.knowledgeDir}/${artifact.slice("knowledge-base/".length)}` : null;
      const analysis = payload.analysis ?? {};
      return {
        sourceId: row.id, origin: "project",
        // A page compiled from the project's documents (`knowledgePage.mjs`): an index into them, which the answer says.
        compiled: sourceOriginOf({ connectorType: payload.connector?.type, path: payload.paths?.[0] }) === "wiki",
        title: String(payload.metadata?.title || path.posix.basename(String(payload.paths?.[0] ?? row.id))),
        status: payload.status, path: readPath,
        searchable: sourceReadable(payload) && typeof analysis.textSha256 === "string" && Boolean(readPath),
        sha256: payload.fingerprint?.sha256, parserRevision: sourceParserRevision(analysis), textSha256: analysis.textSha256,
        tokens: Number.isSafeInteger(analysis.tokenEstimate) ? analysis.tokenEstimate : Math.round((Number(analysis.unitCount) || 0) * 8000 / 2),
        pages: analysis.pageCount ?? null,
      };
    });
    /** @type {any[]} */
    // The library answers for this project: only the entries that apply to it (`libraryScope.mjs`).
    const library = includeLibrary && this.library ? (await this.library.searchScope(userId, projectId)).map((/** @type {any} */ entry) => ({ ...entry, origin: "library" })) : [];
    const wanted = sourceIds === null ? null : new Set(sourceIds);
    /** @param {{ sourceId: string }} entry */
    const named = (entry) => !wanted || wanted.has(entry.sourceId);
    // One document, one entry: a document the project holds is read from the
    // project's own copy and the library's copy of it is left out — unless the
    // library's is the only one ready to read.
    /** @type {any[]} */
    const scope = project.filter(named);
    for (const entry of library.filter(named)) {
      const at = scope.findIndex((other) => other.origin === "project" && other.sha256 === entry.sha256);
      if (at === -1) scope.push(entry);
      else if (!scope[at].searchable && entry.searchable) scope[at] = entry;
    }
    return scope;
  }

  /**
   * Where a search of the knowledge-base page's box matches inside the text of the documents it lists (N-16, §13.1 「页面搜索也搜正文」).
   *
   * The same chunks `kb_search` reads, asked a plainer question: which of this scope's documents contain every word typed,
   * and where. No model is called (the box is searched as it is typed in), so nothing here is the embedding or the reranker;
   * a match is a chunk whose terms hold every word and whose text really contains it, and the line quoted is the text
   * around the first one, with its page. The scope is the page's: a project's documents, or the account's library; each
   * chunk is read through the account's own rows (`user_id`) and through the keys of the documents of that scope, so no
   * other account's text and no document outside the list is ever reached.
   *
   * What it returns is by document content (`sha256`): the list says which rows hold those bytes, and a document the index
   * has not indexed yet is simply not there — the list's own search still finds it by its name and summary.
   *
   * @param {{ userId: string, projectId: string | null, shared: boolean, all?: boolean, q: string, acceptSource?: ((source:any)=>Promise<boolean>) | null }} request
   * @returns {Promise<{ shas: string[], bySha: Record<string, { page: number | null, snippet: string, start: number, end: number }[]> } | null>}
   */
  async passages({ userId, projectId, shared, all = false, q, acceptSource = null }) {
    const query = passageQuery(q);
    if (!query || !userId) return null;
    await this.ready();
    /** @type {{ sha256: string, parserRevision: string, textSha256: string }[]} */
    let documents = [];
    if (shared) {
      // The page that lists the account's own library is the account's, not a run's: every entry.
      documents = (this.library ? await this.library.accountScope(userId) : [])
        .filter((/** @type {any} */ entry) => entry.searchable && entry.sha256 && entry.parserRevision && entry.textSha256);
    } else if (projectId || all) {
      const rows = (await this.database.query(`SELECT id, project_id, payload, revision FROM evimed_product.documents
        WHERE user_id=$1 AND ${all ? ownedSourceProjectSql('documents', this.sources?.measurementAccounts?.includes(userId) ?? false) : 'project_id=$2'} AND kind='source' AND deleted_at IS NULL
          AND coalesce(payload->'publication'->>'current','true') <> 'false'`, all ? [userId] : [userId, projectId])).rows;
      const admitted = [];
      for (const row of rows) if (!acceptSource || await acceptSource({ id: row.id, kind: 'source', userId, projectId,
        revision: row.revision, payload: row.payload, deletedAt: null }) === true) admitted.push(row);
      documents = admitted.map((/** @type {{ payload: any }} */ row) => ({ sha256: row.payload.fingerprint?.sha256, parserRevision: sourceParserRevision(row.payload.analysis),
        textSha256: row.payload.analysis?.textSha256, readable: sourceReadable(row.payload) }))
        .filter((/** @type {any} */ entry) => entry.readable && entry.sha256 && entry.parserRevision && entry.textSha256);
    }
    if (!documents.length) return null;
    const indexed = new Map((await this.database.query(`SELECT sha256,parser_revision,text_sha256,embedding_input_sha256 FROM evimed_kb.documents
      WHERE user_id=$1 AND sha256=ANY($2::text[]) AND index_method=$3 AND embedding_input_sha256 IS NOT NULL`,
    [userId, documents.map(entry => entry.sha256), KB_INDEX_METHOD])).rows.map(row => [keyOf(row), row.embedding_input_sha256]));
    /** @type {Map<string, { sha256: string, parserRevision: string, textSha256: string, embedding_input_sha256: string }>} */
    const ready = new Map();
    for (const entry of documents) if (indexed.has(keyOf(entry)) && !ready.has(keyOf(entry))) ready.set(keyOf(entry), { ...entry, embedding_input_sha256: indexed.get(keyOf(entry)) });
    if (!ready.size) return null;
    const scope = [...ready.values()];
    const rows = (await this.database.query(`${SCOPE_CTE}
      SELECT c.sha256, c.ordinal, c.start_offset, c.page, c.content FROM evimed_kb.chunks c JOIN scope USING (sha256, parser_revision, text_sha256) ${PROVEN_JOIN}
      WHERE c.user_id=$1 AND c.lexemes @@ $6::tsquery AND strpos(lower(c.content), $7::text) > 0
      ORDER BY ts_rank(c.lexemes, $6::tsquery, 1) DESC, c.sha256, c.ordinal LIMIT $8`,
    [userId, scope.map((entry) => entry.sha256), scope.map((entry) => entry.parserRevision), scope.map((entry) => entry.textSha256), scope.map(entry => entry.embedding_input_sha256),
      query.tsquery, query.needles[0], PASSAGE_CHUNKS])).rows;
    /** @type {Map<string, { ordinal: number, page: number | null, snippet: string, start: number, end: number }[]>} */
    const found = new Map();
    for (const row of rows) {
      const lower = String(row.content).toLowerCase();
      // Every word typed is in the text itself, not only among its terms (a prefix, a pair, a word near another).
      if (!query.needles.every((needle) => lower.includes(needle))) continue;
      const first = query.needles[0];
      const at = lower.length === row.content.length ? lower.indexOf(first) : 0;
      const line = passageLine(row.content, row.start_offset, Math.max(0, at), first.length);
      const list = found.get(row.sha256) ?? [];
      if (list.length >= PASSAGE_PER_DOCUMENT * 3) continue;
      list.push({ ordinal: row.ordinal, page: Number.isSafeInteger(row.page) ? row.page : null, ...line });
      found.set(row.sha256, list);
    }
    /** @type {Record<string, any[]>} */
    const bySha = {};
    const shas = [];
    for (const [sha, list] of found) {
      if (shas.length >= PASSAGE_DOCUMENTS) break;
      // A document's best chunks, shown in the order a reader meets them.
      bySha[sha] = list.slice(0, PASSAGE_PER_DOCUMENT).sort((left, right) => left.ordinal - right.ordinal)
        .map(({ page, snippet, start, end }) => ({ page, snippet, start, end }));
      shas.push(sha);
    }
    return shas.length ? { shas, bySha } : null;
  }

  /**
   * Answer one `kb_search`.
   * @param {{ userId: string, projectId: string, query: string, limit?: number, sourceIds?: string[] | null,
   * preferWholeDocuments?: boolean, includeLibrary?: boolean, acceptSource?: ((source:any)=>Promise<boolean>) | null }} request
   */
  async search({ userId, projectId, query, limit = 8, sourceIds = null, preferWholeDocuments = true, includeLibrary = true, acceptSource = null }) {
    this.counters.searches += 1;
    try {
      return await this.#search({ userId, projectId, query, limit, sourceIds, preferWholeDocuments, includeLibrary, acceptSource });
    } catch (error) {
      this.counters.searchFailures += 1;
      throw error;
    }
  }

  /** @param {{ userId: string, projectId: string, query: string, limit: number, sourceIds: string[] | null,
   * preferWholeDocuments: boolean, includeLibrary: boolean, acceptSource: ((source:any)=>Promise<boolean>) | null }} request */
  async #search({ userId, projectId, query, limit, sourceIds, preferWholeDocuments, includeLibrary, acceptSource }) {
    const capabilities = await this.ready();
    const scope = await this.#scope(userId, projectId, sourceIds, { includeLibrary, acceptSource });
    const searchable = scope.filter((entry) => entry.searchable);
    const waiting = scope.filter((entry) => !entry.searchable).map((entry) => ({ sourceId: entry.sourceId, title: entry.title, status: entry.status }));
    const tokens = searchable.reduce((sum, entry) => sum + entry.tokens, 0);
    const library = { documents: scope.length, searchable: searchable.length, tokens };
    if (!searchable.length) {
      return { mode: "empty", query, library, hits: [], waiting,
        note: waiting.length ? "No document in this knowledge base has finished parsing yet; the listed ones are still being processed." : "This knowledge base has no documents." };
    }
    if (preferWholeDocuments && tokens < this.smallLibraryTokens) {
      this.counters.smallLibraryAnswers += 1;
      return { mode: "small-library", query, library, hits: [], waiting,
        files: searchable.map((entry) => ({ sourceId: entry.sourceId, title: entry.title, path: entry.path, tokens: entry.tokens,
          ...(entry.pages ? { pages: entry.pages } : {}), origin: entry.origin })),
        note: `This knowledge base is small (about ${tokens} tokens in ${searchable.length} documents): read the listed files directly instead of searching — a search would only show fragments of what reading gives whole.` };
    }
    const indexed = new Map((await this.database.query(`SELECT sha256,parser_revision,text_sha256,embedding_input_sha256 FROM evimed_kb.documents
      WHERE user_id=$1 AND sha256=ANY($2::text[]) AND index_method=$3 AND embedding_input_sha256 IS NOT NULL`,
    [userId, searchable.map(entry => entry.sha256), KB_INDEX_METHOD])).rows.map(row => [keyOf(row), row.embedding_input_sha256]));
    const ready = searchable.filter(entry => indexed.has(keyOf(entry))).map(entry => ({ ...entry, embedding_input_sha256: indexed.get(keyOf(entry)) }));
    const indexing = searchable.filter((entry) => !indexed.has(keyOf(entry)))
      .map((entry) => ({ sourceId: entry.sourceId, title: entry.title, status: "indexing", path: entry.path }));
    if (!ready.length) {
      return { mode: "indexing", query, library, hits: [], waiting: [...waiting, ...indexing],
        note: "The index is still being built for these documents; read them directly at the listed paths for now." };
    }
    const scopeArrays = [ready.map(entry => entry.sha256),ready.map(entry => entry.parserRevision),ready.map(entry => entry.textSha256),ready.map(entry => entry.embedding_input_sha256)];
    /** @type {Record<string, string[]>} */
    const legs = {};
    const tsquery = tsqueryLiteral(query);
    if (tsquery) {
      legs.keyword = (await this.database.query(`${SCOPE_CTE}
        SELECT c.sha256,c.parser_revision,c.text_sha256,c.ordinal,d.embedding_input_sha256
        FROM evimed_kb.chunks c JOIN scope USING (sha256,parser_revision,text_sha256) ${PROVEN_JOIN}
        WHERE c.user_id=$1 AND c.lexemes @@ $6::tsquery
        ORDER BY ts_rank(c.lexemes,$6::tsquery,1) DESC,c.sha256,c.ordinal LIMIT $7`,
      [userId,...scopeArrays,tsquery,LEG_LIMIT])).rows.map(candidateOf);
    }
    const words = trigramTerms(query);
    if (capabilities.trigram && words.length) {
      legs.trigram = (await this.database.query(`${SCOPE_CTE}
        SELECT c.sha256,c.parser_revision,c.text_sha256,c.ordinal,d.embedding_input_sha256,max(word_similarity(t.term,c.content)) AS score
        FROM evimed_kb.chunks c JOIN scope USING (sha256,parser_revision,text_sha256) ${PROVEN_JOIN}
        JOIN unnest($6::text[]) AS t(term) ON t.term <% c.content
        WHERE c.user_id=$1 GROUP BY c.sha256,c.parser_revision,c.text_sha256,c.ordinal,d.embedding_input_sha256
        ORDER BY score DESC,c.sha256,c.ordinal LIMIT $7`, [userId,...scopeArrays,words,LEG_LIMIT])).rows.map(candidateOf);
    }
    let vectorNote = null;
    const embedder = this.embedder;
    if (capabilities.vector && embedder?.configured) {
      const model = embedder.modelKey;
      // Avoid a provider call when no proven vector of the target model exists.
      const available = await this.database.query(`${SCOPE_CTE} SELECT 1 FROM evimed_kb.chunks c
        JOIN scope USING (sha256,parser_revision,text_sha256) ${PROVEN_JOIN}
        WHERE c.user_id=$1 AND c.embedding IS NOT NULL AND d.embedding_model=$6 LIMIT 1`, [userId,...scopeArrays,model]);
      if (available.rowCount) try {
        const vector = await embedder.embedQuery(query);
        legs.vector = await this.database.transaction(async client => {
          if (capabilities.iterativeScan) await client.query("SET LOCAL hnsw.iterative_scan = relaxed_order");
          const rows = (await client.query(`${SCOPE_CTE}
            SELECT c.sha256,c.parser_revision,c.text_sha256,c.ordinal,d.embedding_input_sha256
            FROM evimed_kb.chunks c JOIN scope USING (sha256,parser_revision,text_sha256) ${PROVEN_JOIN}
            WHERE c.user_id=$1 AND c.embedding IS NOT NULL AND d.embedding_model=$8
            ORDER BY c.embedding <=> $6::vector LIMIT $7`, [userId,...scopeArrays,`[${vector.join(",")}]`,LEG_LIMIT,model])).rows;
          return rows.map(candidateOf);
        });
      } catch (error) { vectorNote = error?.code ?? "kb_embedding_failed"; }
    }
    /** @type {Map<string, { score: number, first: number }>} */
    const fused = new Map();
    for (const [name, ranked] of Object.entries(legs)) {
      ranked.forEach((candidate, index) => {
        const entry = fused.get(candidate) ?? { score: 0, first: Number.MAX_SAFE_INTEGER };
        entry.score += 1 / (KB_RRF_K + index + 1);
        if (name === "keyword") entry.first = Math.min(entry.first, index);
        fused.set(candidate, entry);
      });
    }
    const ordered = [...fused.entries()].sort((left, right) => right[1].score - left[1].score || left[1].first - right[1].first)
      .slice(0, RERANK_CANDIDATES);
    const legCounts = Object.fromEntries(Object.entries(legs).map(([name, ranked]) => [name, ranked.length]));
    const mode = legs.vector ? "hybrid" : "keyword";
    if (!ordered.length) {
      return { mode, query, library, legs: legCounts, reranked: false, hits: [], waiting: [...waiting, ...indexing],
        note: "Nothing in the searched documents matched; this is not evidence the documents are silent on it — read them if the question needs certainty." };
    }
    const keys = ordered.map(([candidate]) => candidate.split("\u0000"));
    const rows = (await this.database.query(`SELECT c.sha256,c.parser_revision,c.text_sha256,c.ordinal,c.start_offset,c.end_offset,c.page,c.context_prefix,c.content,d.embedding_input_sha256
      FROM evimed_kb.chunks c
      JOIN unnest($2::text[],$3::text[],$4::text[],$5::integer[],$6::text[]) AS scope(sha256,parser_revision,text_sha256,ordinal,expected_input_sha256)
        USING (sha256,parser_revision,text_sha256,ordinal) ${PROVEN_JOIN} WHERE c.user_id=$1`,
    [userId,keys.map(key => key[0]),keys.map(key => key[1]),keys.map(key => key[2]),keys.map(key => Number(key[3])),keys.map(key => key[4])])).rows;
    const byCandidate = new Map(rows.map(row => [candidateOf(row), row]));
    const candidates = ordered.map(([candidate, entry]) => ({ candidate, score: entry.score, row: byCandidate.get(candidate) })).filter((item) => item.row);
    let order = candidates.map((_, index) => index);
    let reranked = false;
    if (this.rerank?.configured && candidates.length > 1) {
      order = await this.rerank.order(query, candidates.map((item) => `${item.row.context_prefix}\n${item.row.content}`));
      reranked = !this.rerank.lastError;
    }
    // A document in both the project and the library is cited as the
    // project's: that is the copy the run's workspace already holds.
    /** @type {Map<string, any>} */
    const owners = new Map();
    for (const entry of ready) {
      const existing = owners.get(keyOf(entry));
      if (!existing || (existing.origin !== "project" && entry.origin === "project")) owners.set(keyOf(entry), entry);
    }
    const terms = searchTokens(query);
    const hits = [];
    for (const index of order) {
      if (hits.length >= limit) break;
      const { row, score } = candidates[index];
      const owner = owners.get(keyOf(row));
      if (!owner) continue;
      const window = snippetWindow(row.content, row.start_offset, terms);
      // A chunk never crosses a page (`chunkDocument`), so its page is the
      // page of every offset in it — the same answer `sourcePageForOffset`
      // gives for the snippet's start, without reading the page map again.
      const page = Number.isSafeInteger(row.page) ? row.page : null;
      hits.push({ sourceId: owner.sourceId, title: owner.title, ...(page ? { page } : {}), start: window.start, end: window.end,
        snippet: window.snippet, score: Math.round(score * 10_000) / 10_000, path: owner.path, origin: owner.origin,
        ...(owner.compiled ? { compiled: true } : {}),
        ...(row.context_prefix ? { section: row.context_prefix } : {}) });
    }
    return { mode, query, library, legs: legCounts, reranked, hits, waiting: [...waiting, ...indexing],
      ...(vectorNote ? { vectorSkipped: vectorNote } : {}),
      note: "Each snippet is the exact text at start–end (UTF-16 offsets) of the document's parsed text; quote it verbatim and read the document at `path` for context."
        // A compiled page is an index into the documents it quotes, never evidence of its own (`knowledgePage.mjs`).
        + (hits.some((hit) => hit.compiled === true)
          ? " A hit marked compiled is a page compiled from the documents: its claims link to the document they come from (the link's address ends in that document's id, src_…, and its title may carry the quoted sentence); cite that document, never the page." : "") };
  }
}
