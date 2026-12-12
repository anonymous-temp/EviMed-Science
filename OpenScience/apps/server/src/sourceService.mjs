import { LIBRARY_PROJECT_ID, ownedSourceProjectSql } from "./internalProjects.mjs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { HttpError } from "./security.mjs";
import { effectiveProjects, libraryRecordCovers, libraryRecordProjects, ordinaryHolderProjects } from "./libraryScope.mjs";
import { withdrawDerivedMemory, withdrawOrphanedDerivedMemory } from "./derivedMemory.mjs";
import { migrateProductStore, productInteger, productPayload, productTime } from "./productPersistence.mjs";
import { normalizeSourceText, sourceUnderstandingSchema, validateSourceUnderstanding, projectSourceUnderstandingOutput,
  sourceUnderstandingAuditSample, sourceUnderstandingOmissionNotice } from "@evimed/domain";
// What a document is, said once (`sourceVocabulary.mjs`): the types the judge chooses among, the chip each is counted
// under, and the format-only first guess made before anyone has read a word.
import { SOURCE_CHOICE_TYPES, SOURCE_DOC_TYPES, SOURCE_KINDS, SOURCE_TYPES, sourceDocTypeIsDeep, sourceFirstPassType, sourceOriginOf } from "@evimed/domain";
import { sourceDisplayOf } from "./sourceDisplay.mjs";
// The page arithmetic, and the reasons a document is kept as an original with no text (`sourceDocuments.mjs`).
import { SOURCE_ORIGINAL_CODES, normalizeSourcePageMap, renderSourcePageMarkers } from "@evimed/domain";
import { openListSourceInput } from "./openListSourceConnector.mjs";
import { estimateTokens } from "./kbChunker.mjs";
import { materialsRecordIds, materialsRecords } from "./sourceMaterials.mjs";

/**
 * Whether a document can be used — searched by `kb_search`, named with
 * 「@知识库」, read by a conversation — which is the one question the
 * knowledge base page answers about it.
 *
 * Hidden knowledge: the document's outcome is decided when its text is
 * captured, and by nothing after. Until 2026-09-24 a PDF stayed `parsing` for
 * the whole understanding run that follows its parse (one to four minutes, one
 * document at a time per account); from then its text was written out at once
 * (`analysis.readAt`), but `status` went on describing the understanding —
 * `parsing` while it ran or waited for room or budget, `failed` when it could
 * not run or did not succeed — so a document that could be searched read as
 * unfinished or failed wherever the status was read. Since 2026-10-13 the
 * record says what is true (`recordReadable`): `complete` (or
 * `needs_attention`, for a text the parser read only in part) from the moment
 * the text is in, and the understanding is a background enhancement with a
 * state of its own (`payload.understanding`) that holds nothing back.
 *
 * The last clause reads the records written before that: text in, status
 * still the understanding's. The repair cycle moves them over
 * (`reconcileJobs`). A generation the source has moved past (retry, override,
 * cancel) is not readable until it is read again.
 *
 * A document kept as an original (`payload.original`, `SOURCE_ORIGINAL_CODES`)
 * is finished and is not readable: it is listed and opened, and there is no
 * text of it to search, to name with 「@知识库」, to push or to compile.
 * @param {any} payload a source record's payload
 */
/** Legacy aliases are adopted only when their logical identity is unambiguous.
 * @param {any} source @returns {Record<string, any>} */
export function sourcePublicationBindings(source) {
  if (source.payload.publication?.bindings) return source.payload.publication.bindings;
  const payload = source.payload;
  const logicalPath = payload.logicalPath ?? (payload.paths?.length === 1 ? payload.paths[0] : null);
  if (!logicalPath || !payload.familyId) return {};
  return { [payload.familyId]: { logicalPath, current: payload.publication?.current !== false,
    publicationRevision: Number(payload.version) || 1 } };
}

export function sourceReadable(payload) {
  const status = payload?.status;
  if (payload?.publication?.current === false) return false;
  if (payload?.original && payload.original.generation === payload.generation) return false;
  if (status === "complete" || status === "needs_attention") return true;
  return (status === "parsing" || status === "failed") && typeof payload?.analysis?.readAt === "string"
    && payload.analysis.generation === payload.generation;
}

/**
 * Whether a source is a table imported from the researcher's own database (`knowledge-base/databases/`). It is data the
 * project's runs read -- `kb_search`, `kb_browse` and the dataset tools -- and it is kept OUT of the knowledge engine and
 * out of the compiled wiki and graph: rows of a patient table are not for retrieval across the account, and a wiki page
 * quoting them would carry them to where the table's access rules do not reach. Read off where the file lives, like a
 * compiled page (`isCompiledPage`), never off its name.
 * @param {any} source a source record
 */
export function isResearchDatabaseSource(source) {
  return (Array.isArray(source?.payload?.paths) ? source.payload.paths : []).some((/** @type {string} */ file) => sourceOriginOf({ path: file }) === "database");
}

/**
 * Whether a document's text is in and its understanding has not ended: the one
 * finished state an ingestion job still works on. The job's lease and the
 * source's generation are what fence that work, exactly as while the text was
 * being read; a retry, an override or a removal moves the generation on and
 * the job finds itself superseded.
 *
 * `payload.understanding` is `{ generation, state, at, code? }`, written for a
 * depth that asks for an understanding and null for one that does not:
 * `pending` — to come (waiting for room or budget, running, or about to be
 * tried again); `understood` — published; `failed` — it could not run or did
 * not succeed, `code` says which, and nothing tries again until the document
 * is read again. A fact about the understanding, never the document's state.
 * @param {any} payload a source record's payload
 */
export function understandingPending(payload) {
  return (payload?.status === "complete" || payload?.status === "needs_attention")
    && payload.understanding?.state === "pending" && payload.understanding.generation === payload.generation;
}

/** The SQL twin of `understandingPending`, over a source row aliased `d`. */
const UNDERSTANDING_PENDING_SQL = `(d.payload->>'status' IN ('complete','needs_attention') AND d.payload->'understanding'->>'state'='pending'
  AND coalesce(d.payload->'understanding'->'generation'=d.payload->'generation',false))`;

/**
 * A document's state in the page's three words, or `unavailable` for one that
 * cannot be used and is not going to be read (canceled, removed at its origin,
 * kept as an original with no text). The JS twin of `SOURCE_STATE_SQL` for a caller that already holds the record;
 * a document read in part is `attention`, as the page says it, even though its
 * text is usable.
 * @param {any} payload a source record's payload
 * @returns {"reading" | "ready" | "attention" | "unavailable"}
 */
export function sourceStateOf(payload) {
  const status = payload?.status;
  if (status === "needs_attention") return "attention";
  if (sourceReadable(payload)) return "ready";
  if (status === "queued" || status === "parsing") return "reading";
  if (status === "failed") return "attention";
  return "unavailable";
}

/** The SQL twin of `sourceReadable`, over a source row aliased `d`. A document that failed before its text was captured has
 *  no `analysis` at all, so each comparison is held to false rather than left unknown: an unknown under `NOT` is unknown,
 *  and that document was in none of the page's states. A record with no `original` (or a null one) is held the same way. */
export const SOURCE_READABLE_SQL = `((d.payload->>'status' IN ('complete','needs_attention')
  OR (d.payload->>'status' IN ('parsing','failed') AND coalesce(jsonb_typeof(d.payload->'analysis'->'readAt')='string',false)
    AND coalesce(d.payload->'analysis'->'generation'=d.payload->'generation',false)))
  AND coalesce(d.payload->'publication'->>'current','true') <> 'false'
  AND NOT coalesce(d.payload->'original'->'generation'=d.payload->'generation',false))`;

/**
 * What the knowledge base page filters by, in the words a row says it:
 * `reading` (「读取中」 — not usable yet), `ready` (usable), and `attention`
 * (「需要处理」 — not read, or read only in part). The pipeline's own statuses
 * stay filterable by `status`.
 */
export const SOURCE_STATES = Object.freeze(["reading", "ready", "attention"]);
/** @type {Readonly<Record<string, string>>} */
const SOURCE_STATE_SQL = Object.freeze({
  reading: `(d.payload->>'status' IN ('queued','parsing') AND NOT ${SOURCE_READABLE_SQL})`,
  ready: SOURCE_READABLE_SQL,
  attention: `(d.payload->>'status'='needs_attention' OR (d.payload->>'status'='failed' AND NOT ${SOURCE_READABLE_SQL}))`,
});

/** The chip a source is counted under, as SQL over a source row aliased `d`: the vocabulary's table, written out. */
const KIND_SQL = `(CASE d.payload->>'docType' ${SOURCE_DOC_TYPES.map((type) => `WHEN '${type.id}' THEN '${type.kind}'`).join(" ")} ELSE 'document' END)`;

/**
 * What a search looks in, as SQL over a source row aliased `d` and one placeholder holding the search: the title the
 * researcher or the page gave, the title the parser read, the authors, what the document says (its summary), the name
 * of its file and the address of a link. A plain substring match with no pattern characters in it, so a `%` or an
 * `_` the researcher types is what they typed.
 * @param {string} param @param {string | null} [bodyParam]
 */
function searchSql(param, bodyParam = null) {
  const terms = [
    "regexp_replace(coalesce(d.payload->'paths'->>0,''),'^.*/','')", "d.payload->>'title'", "d.payload->'metadata'->>'title'",
    "(d.payload->'metadata'->'authors')::text", "d.payload->'outputs'->>'summary'", "d.payload->'link'->>'url'",
  ].map((expression) => `strpos(lower(coalesce(${expression},'')),lower(${param}::text))>0`);
  // And the text of the document itself, where the knowledge-base index found the search in it (`bodyParam`: the SHA-256 of
  // each document the index matched). Content-addressed, so every row holding those bytes is a match.
  if (bodyParam) terms.push(`d.payload->'fingerprint'->>'sha256'=ANY(${bodyParam}::text[])`);
  return terms.join(" OR ");
}

function projectRun(run) { return run ? { id: run.id, sessionId: run.sessionId, dispatchId: run.dispatchId } : null; }
function projectUnit(unit) { return { id: unit.id, unitType: unit.unitType, start: unit.start, end: unit.end,
  ...(typeof unit.text === "string" ? { text: unit.text } : {}), status: unit.status,
  ...(Array.isArray(unit.itemIds) ? { itemIds: unit.itemIds.map(String) } : {}) }; }
export function projectSourceManifestRecord(row) {
  const { analysis, pendingRunCancellations: _pending, outputs, omissionAudit, ...payload } = row.payload;
  const { artifactPath: _path, ...publicOutputs } = outputs ?? {};
  if (outputs?.artifactPath != null) publicOutputs.artifactPath = sourcePath(outputs.artifactPath);
  // The audit's per-unit samples belong to the understanding record. A source
  // card states the verdict, and a page of fifty cards must not carry fifty
  // sample lists to say it.
  const verdict = omissionAudit ? { status: omissionAudit.status, reason: omissionAudit.reason, omissionRate: omissionAudit.omissionRate ?? null } : null;
  // `readable` is derived, never stored: the page says 「读取中」 until it is
  // true, whatever the pipeline is still doing behind it.
  // `display` is what a row says about its document (`sourceDisplayOf`), worked out here so the page computes nothing about
  // content. `shared` is the list query's own column (whether the account library holds the document), not part of the record.
  const { shared = null, ...record } = row;
  return { ...record, personal: row.projectId === LIBRARY_PROJECT_ID, readable: sourceReadable(row.payload), display: sourceDisplayOf(row, { shared }), payload: { ...payload, outputs: publicOutputs, ...(verdict ? { omissionAudit: verdict } : {}), ...(analysis ? { analysis: {
    generation: analysis.generation, phase: analysis.phase, schemaVersion: analysis.schemaVersion, unitCount: analysis.unitCount,
    ...(Number.isSafeInteger(analysis.pageCount) ? { pageCount: analysis.pageCount } : {}),
    run: projectRun(analysis.run),
  } } : {}) } };
}

/** Explicit source-derived projection shared by the API and account export. */
export function projectSourceDerivedRecord(row) {
  const p = row.payload;
  const base = { id: row.id, sourceId: p.sourceId, generation: p.generation, createdAt: row.createdAt };
  if (p.recordType === "source-understanding") return { ...base, ...projectSourceUnderstandingOutput(p.output), run: projectRun(p.run), usage: p.usage ? {
    currency: p.usage.currency, modelId: p.usage.modelId, providerId: p.usage.providerId, actualCost: p.usage.actualCost,
    inputTokens: p.usage.inputTokens, outputTokens: p.usage.outputTokens,
  } : null,
  // Present only when the run's delivery receipt did not vouch for the package
  // this was read from: a label, never a reason the understanding is withheld.
  ...(p.verification === "unverified" ? { verification: "unverified" } : {}), units: p.units.map(projectUnit) };
  if (p.recordType === "source-capture" || row.kind === "source-unit") return { ...base, recordType: p.recordType,
    ...(p.unit ? { unit: projectUnit(p.unit) } : { content: String(p.content ?? ""), status: p.status ?? null }) };
  if (p.recordType === "source-method") return { ...base, recordType: p.recordType, status: "draft", method: projectSourceUnderstandingOutput({
    slots: {}, claims: [], methods: [p.method], omissionAudit: { reason: "Not audited." },
  }).methods[0], run: projectRun(p.run) };
  return null;
}

async function insertSourceRecords(client, userId, projectId, records) {
  if (!records.length) return;
  const payload = records.map(item => ({ kind: item.kind, id: item.id, payload: JSON.parse(productPayload(item.payload)) }));
  const result = await client.query(`WITH inserted AS (
    INSERT INTO evimed_product.documents(user_id,project_id,kind,id,payload)
    SELECT $1,$2,kind,id,payload FROM jsonb_to_recordset($3::jsonb) AS x(kind text,id text,payload jsonb)
    RETURNING user_id,kind,id,revision,payload,deleted_at
  ) INSERT INTO evimed_product.revisions(user_id,kind,id,revision,payload,deleted_at) SELECT * FROM inserted`, [userId, projectId, JSON.stringify(payload)]);
  return result;
}

function sourceRecord(row) {
  return { id: row.id, kind: row.kind, projectId: row.project_id, payload: row.payload, revision: row.revision,
    createdAt: productTime(row.created_at), updatedAt: productTime(row.updated_at), deletedAt: productTime(row.deleted_at) };
}
async function recordRevision(client, row) {
  await client.query(`INSERT INTO evimed_product.revisions(user_id,kind,id,revision,payload,deleted_at)
    VALUES ($1,$2,$3,$4,$5,$6)`, [row.user_id, row.kind, row.id, row.revision, row.payload, row.deleted_at]);
}

/** The one list of document types (`@evimed/domain`'s `sourceVocabulary.mjs`); the judge and an override choose among them. */
export { SOURCE_TYPES };

export const SOURCE_DEPTHS = Object.freeze(["skip", "index_only", "structured", "deep"]);
// No local analysis agent ships today. Nothing registers a `local-agent`
// connector, and the ingestion worker refuses every connector outside the three
// it can actually read, so listing one here only produced sources that could
// never be parsed. Add the value back together with the agent that serves it.
const CONNECTOR_TYPES = Object.freeze(["upload", "openlist", "internal"]);
/** Connectors that can be paged as a folder, i.e. that support incremental sync. */
const FOLDER_CONNECTOR_TYPES = Object.freeze(["openlist"]);
const FOLDER_STATUSES = Object.freeze(["active", "paused"]);
/** One sync run is bounded work: at most five provider pages, fifty new or
 * changed registrations, and five hundred remembered entries per folder. */
const FOLDER_PAGE_SIZE = 100;
const FOLDER_MAX_PAGES_PER_RUN = 5;
const FOLDER_MAX_REGISTRATIONS_PER_RUN = 50;
const FOLDER_MAX_TRACKED_ENTRIES = 500;
/** The tracked map, the skipped list and the removed list all live in one 256 KiB
 * product record. Budget them so a folder of very long names cannot make its own
 * sync unwritable and then retry forever. */
const FOLDER_MAX_TRACKED_BYTES = 100_000;
const FOLDER_MAX_REPORTED_PATHS = 20;
const DUPLICATE_GROUP_KINDS = Object.freeze(["version-family", "shared-content", "similar-name"]);
const DUPLICATE_DECISIONS = Object.freeze(["linked", "dismissed"]);
const DUPLICATE_SCAN_PAGES = 5;
const DUPLICATE_MAX_GROUPS = 50;
/** The understanding contract owns the audit verdict. Extraction has not run
 * one at all, so it states that rather than inventing a rate. */
const UNAUDITED_OMISSION = Object.freeze({ status: "not_run", omissionRate: null, reason: "Question-based understanding audit has not run." });
/** How many disagreement lines the source record keeps. The full list is a
 * derivation of the stored output and can be recomputed; this is the metric. */
const OMISSION_NOTICE_MAX_LINES = 5;
const UNIT_TYPES = Object.freeze(["page", "slide", "segment", "column", "chunk", "row_group"]);
const UNIT_STATUSES = Object.freeze(["extracted", "indexed_only", "no_content", "failed"]);
const shaPattern = /^[a-f0-9]{64}$/;
const registrationLocks = new Map();
const publicationEffects = new AsyncLocalStorage();

/**
 * The materialized `index.md` a run reads: a bibliographic header, then the
 * captured text with a marker line where each page begins.
 *
 * The header carries only what the platform can stand behind. The title and
 * authors are the parser's model reading of the document, and say so by being
 * labelled as the document's metadata rather than asserted in prose; a DOI is
 * shown when Crossref confirmed it, marked when it could not be checked, and
 * absent when Crossref named a different work.
 *
 * @param {{ original: string, sha256: string, extractor: any, text: string,
 *   pageMap?: any[] | null, metadata?: Record<string, any> | null }} input
 */
export function sourceIndexDocument({ original, sha256, extractor, text: body, pageMap = null, metadata = null }) {
  const name = path.posix.basename(String(original));
  const title = typeof metadata?.title === "string" && metadata.title.trim() ? metadata.title.trim() : "";
  const authors = Array.isArray(metadata?.authors) ? metadata.authors.filter((item) => typeof item === "string" && item.trim()) : [];
  const published = [metadata?.source, metadata?.publicationDate].filter((item) => typeof item === "string" && item.trim()).join(", ");
  const doi = typeof metadata?.doi === "string" ? metadata.doi : "";
  const doiLine = doi ? `DOI: ${doi}${metadata?.doiCheck?.status === "verified" ? "" : " (not confirmed by Crossref)"}` : "";
  const pages = Array.isArray(pageMap) && pageMap.length ? pageMap : null;
  return [
    `# ${title || name}`,
    "",
    `Source: ${String(original)}`,
    ...(title ? [`Title: ${title}`] : []),
    ...(authors.length ? [`Authors: ${authors.slice(0, 20).join("; ")}${authors.length > 20 ? "; et al." : ""}`] : []),
    ...(published ? [`Published: ${published}`] : []),
    ...(doiLine ? [doiLine] : []),
    `SHA-256: ${sha256}`,
    `Extractor: ${extractor.name} ${extractor.version} (${extractor.parser})`,
    ...(pages ? [`Pages: ${pages.length}, each beginning at a line <!-- page N --> in the text below`] : []),
    "",
    renderSourcePageMarkers(String(body ?? ""), pages),
    "",
  ].join("\n");
}

/**
 * The key a source's text is indexed under, with its SHA-256 and text digest.
 * The in-house parser that read documents until 2026-12-12 was keyed by its
 * configured revision label itself (`evimed-extract@1.0.0`, extractor parser
 * `api`), and what it parsed keeps that key; every other reader is
 * `name@version` (`deepseek-ocr@2026-12-12`, `evimed-local-reader@1.1.0`).
 * @param {{ name?: string, version?: string, parser?: string } | null | undefined} extractor
 */
export function extractorRevision(extractor) {
  return extractor?.parser === "api" ? String(extractor.version ?? "") : `${extractor?.name ?? "unknown"}@${extractor?.version ?? "0"}`;
}

/** The parser revision a source's stored analysis was cut under: the label
 *  recorded at capture time, or — for a capture older than that field — the
 *  one its extractor implies. The knowledge-base index and the personal
 *  library key a document's text by it.
 * @param {{ parserRevision?: unknown, extractor?: any } | null | undefined} analysis */
export function sourceParserRevision(analysis) {
  return typeof analysis?.parserRevision === "string" && analysis.parserRevision ? analysis.parserRevision : extractorRevision(analysis?.extractor);
}

/** Where a source generation's page map is kept: one knowledge record beside
 *  its capture units, compact rows so a long scan still fits one record.
 * @param {string} sourceId @param {number} generation */
function pageMapRecordId(sourceId, generation) { return `page-map:${sourceId}:g${generation}`; }

/** @param {unknown} value @param {string} field @param {number} max */
function text(value, field, max = 512) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) {
    throw new HttpError(400, "source_payload_invalid", `${field} is invalid.`);
  }
  return value.trim();
}

/** @param {unknown} value @param {string} field */
function timestamp(value, field) {
  const result = text(value, field, 80);
  if (!Number.isFinite(Date.parse(result))) throw new HttpError(400, "source_payload_invalid", `${field} is invalid.`);
  return new Date(result).toISOString();
}

/** @param {string} value */
function digest(value) { return createHash("sha256").update(value).digest("hex"); }

/**
 * The id a project's source of these exact bytes has: content-addressed and
 * scoped by project, so the same file in two projects is two sources and a
 * caller that holds the bytes' digest can name the source without asking.
 * @param {string} projectId @param {string} sha256 lower-case hex
 */
export function sourceIdFor(projectId, sha256) { return `src_${digest(`${projectId}\0${sha256}`).slice(0, 32)}`; }

/**
 * The dispatch id of one source generation's understanding run.
 *
 * Fixed by the source and its generation, so a crash between the run ledger's
 * append and the source's binding finds the same run again instead of paying for
 * a second. It moves on only by `releaseYieldedUnderstanding`: a run the platform
 * stopped for a researcher's start is spent, and the next one is a new dispatch
 * of the same frozen capture, `-r<n>` after the first.
 * @param {string} sourceId @param {number | string} generation @param {number} [relaunches]
 */
export function understandingDispatchId(sourceId, generation, relaunches = 0) {
  const base = `source-understanding-${digest(`${sourceId}\0${generation}`).slice(0, 32)}`;
  return Number.isSafeInteger(relaunches) && relaunches > 0 ? `${base}-r${relaunches}` : base;
}

/** What a dispatch id of this generation may look like, whatever its relaunch
 *  count: the shape check made before the record is read, where the exact id
 *  is then compared. @param {string} sourceId @param {number | string} generation */
function understandingDispatchPattern(sourceId, generation) {
  return new RegExp(`^${understandingDispatchId(sourceId, generation)}(?:-r[1-9][0-9]*)?$`);
}

/** @param {unknown} value */
function sourcePath(value) {
  const result = text(value, "source path", 2048).replaceAll("\\", "/").replace(/^\.\//, "");
  if (path.posix.isAbsolute(result) || result.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new HttpError(400, "source_path_invalid", "Source path must be a safe relative path.");
  }
  return result;
}

/** @param {unknown} value */
function connector(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some((key) => !["type", "id"].includes(key))) {
    throw new HttpError(400, "source_connector_invalid", "Source connector is invalid.");
  }
  const candidate = /** @type {Record<string, unknown>} */ (value);
  const type = text(candidate.type, "connector type", 32);
  if (!CONNECTOR_TYPES.includes(type)) throw new HttpError(400, "source_connector_invalid", "Source connector type is unsupported.");
  return { type, id: text(candidate.id, "connector id", 160) };
}

/** A remote folder path inside one account namespace. The connector re-checks
 * it against the account prefix; this only rejects shapes we never send.
 * @param {unknown} value */
function folderPath(value) {
  const result = text(value, "folder path", 1024);
  if (!result.startsWith("/") || result.split("/").some((part) => part === "." || part === "..")) {
    throw new HttpError(400, "source_folder_invalid", "The folder path is invalid.");
  }
  return result.length > 1 ? result.replace(/\/+$/, "") : "/";
}

/** @param {Record<string,any>} payload */
function folderSyncState(payload) {
  const run = Number(payload?.sync?.run);
  const page = Number(payload?.sync?.page);
  return { run: Number.isSafeInteger(run) && run > 0 ? run : 1, page: Number.isSafeInteger(page) && page > 0 ? page : 1 };
}

/** Where a group's decision lives. Derived from the project and the group key
 * so the read path can name the record the write path created, instead of
 * searching for it. @param {string} projectId @param {string} groupKey */
function duplicateDecisionId(projectId, groupKey) {
  return `srcdup_${digest(`${projectId}\0${groupKey}`).slice(0, 32)}`;
}

/** Becoming active mints a new sync run, keeping the page so a folder paused
 * mid-walk resumes where it stopped. A folder sync's idempotency key is derived
 * from the run number, and a run can be retired without advancing it: a job
 * claimed while the folder was paused finishes `succeeded` having done no work.
 * Recomputing that key then lands on the finished row — the enqueue dedupes onto
 * it, `claim` never picks it up again, and the folder stops syncing for good
 * while the API keeps answering as though a sync were scheduled. Minting the run
 * at the moment the folder becomes syncable makes the property unconditional: a
 * folder that is active can always be synced again, whatever became of the run
 * before it. @param {Record<string,any>} payload @param {string} at */
function resumedFolderPayload(payload, at) {
  const { run, page } = folderSyncState(payload);
  return { ...payload, status: "active", sync: { run: run + 1, page }, updatedAt: at };
}

/** OS-generated copy suffixes. This is a closed list of file-manager markers,
 * not a similarity heuristic: filename shape is decidable, "same paper" is not. */
// Applied after separators collapse to spaces, so "-副本" and "_copy" reach here as
// " 副本" and " copy".
const COPY_MARKERS = Object.freeze([/\s*\(\d{1,3}\)$/, /\s+copy$/, /\s*副本$/]);

/** Deterministic filename key: extension dropped, width/case folded, separators
 * collapsed, one OS copy marker removed. Two files sharing it are a candidate,
 * never a conclusion. @param {string} file */
function normalizedName(file) {
  const base = path.posix.basename(String(file));
  const extension = path.posix.extname(base);
  let name = base.slice(0, base.length - extension.length).normalize("NFKC").toLowerCase()
    .replaceAll("_", " ").replaceAll("-", " ").replace(/\s+/g, " ").trim();
  for (const marker of COPY_MARKERS) {
    if (marker.test(name)) { name = name.replace(marker, "").trim(); break; }
  }
  return name;
}

/** The first pass: what the file's format says it is, and nothing else. A later judge names the type once the text is
 * read, and a source never waits for a model before it is indexed. Nothing in a file's name decides what it is
 * (development principle 5): a PDF called `Annual_review.pdf` or `营销方案.docx` is a document until it is read.
 * @param {string} file @returns {[string, string, string]} */
function classify(file) {
  const first = sourceFirstPassType(file);
  return [first.docType, first.depth, first.reason];
}

function defaultValueVector(docType) {
  const deep = sourceDocTypeIsDeep(docType) || ["medical-case", "patient-record"].includes(docType);
  const data = ["cohort-data", "dataset", "statistical-output", "medical-case", "patient-record"].includes(docType);
  return {
    profileValue: deep ? 0.7 : 0.2,
    methodValue: deep ? 0.9 : 0.3,
    knowledgeValue: data ? 0.8 : 0.6,
    evidenceValue: ["published-paper", "preprint-manuscript", "review-guideline"].includes(docType) ? 0.9 : 0.4,
    dataValue: data ? 0.9 : 0.1,
    risk: 0,
  };
}

/** What the source record keeps of the understanding contract's omission notice.
 *
 * A notice, not a gate: `sourceUnderstandingOmissionNotice` returns
 * `blocking:false` and appears in no issue list, so nothing here can refuse a
 * delivery. It is kept small on purpose — the plan and the per-unit samples
 * already live on the understanding record, and this one is read back on a page
 * of fifty source cards.
 * @param {{status:string,omissionRate:number|null,reportedRate:number|null,target:number,
 *   withinTarget:boolean,audited:number,plan:string[],disagreements:string[]}} notice */
function boundedOmissionNotice(notice) {
  return { status: notice.status, omissionRate: notice.omissionRate, reportedRate: notice.reportedRate,
    target: notice.target, withinTarget: notice.withinTarget, audited: notice.audited, planned: notice.plan.length,
    disagreements: notice.disagreements.slice(0, OMISSION_NOTICE_MAX_LINES).map(line => line.slice(0, 300)) };
}

/** Everything a delivered understanding contributes to its source row about the
 * omission audit: the verdict the contract projected, the metric the control
 * plane derives from the same output, and the one measured rate the source card
 * states.
 *
 * `notice` is a metric and nothing else. `sourceUnderstandingOmissionNotice`
 * returns `blocking:false`, appears in no issue list, and this function returns
 * a value for every input it is given — an over-target or self-contradictory
 * audit is recorded against a delivered package, never a reason to refuse one.
 *
 * @param {any} projected the output as `projectSourceUnderstandingOutput` stored it
 * @param {any} delivered the output the run delivered, unprojected
 * @param {any} input the immutable capture the run was cut against
 * @returns {{audit:any, notice:any, omissionRate:number|null}} */
export function sourceOmissionRecord(projected, delivered, input) {
  const audit = projected?.omissionAudit ?? { ...UNAUDITED_OMISSION };
  // Parser coverage answers which units were read; only the audit answers what
  // went unrepresented. When one ran, the source states its rate instead of
  // leaving the field permanently null.
  const omissionRate = audit.status === "audited" ? audit.omissionRate ?? null : null;
  const notice = projected && input ? boundedOmissionNotice(sourceUnderstandingOmissionNotice(delivered, input)) : null;
  return { audit, notice, omissionRate };
}

function isConflict(error) { return error?.code === "product_revision_conflict"; }

/** The text this generation of a source was already written out to, when it
 *  was (`recordReadable`); null while it has not been. @param {any} source */
export function readCopyOf(source) {
  const payload = source?.payload;
  return typeof payload?.analysis?.readAt === "string" && payload.analysis.generation === payload.generation
    && typeof payload.outputs?.artifactPath === "string" ? payload.outputs.artifactPath : null;
}

/**
 * What a record says from the moment its text is in, whatever its understanding goes on to do: usable, with what the
 * parse itself yielded. `needs_attention` is about the text — the parser read it only in part — and nothing else.
 * @param {any} payload a source record's payload, holding this generation's capture @param {string|null} artifactPath
 * @param {string} at
 */
function readablePayload(payload, artifactPath, at) {
  const analysis = payload.analysis;
  const coverage = analysis.parserCoverage ?? null;
  return { ...payload,
    status: coverage?.failed > 0 ? "needs_attention" : "complete", error: null, original: null,
    // An understanding of an earlier generation is not this one's: until this one is in, the document says what its parse says.
    currentUnderstandingId: null, coverage, omissionAudit: { ...UNAUDITED_OMISSION }, omissionNotice: null,
    analysis: { ...analysis, readAt: analysis.readAt ?? at },
    outputs: { summary: String(analysis.summary ?? ""), facts: 0, methods: 0, artifactPath: readCopyOf({ payload }) ?? artifactPath },
    extractor: analysis.extractor ?? null, updatedAt: at };
}

function retiredSourceRun(payload) {
  const pending = [...(payload.pendingRunCancellations ?? [])];
  const run = payload.analysis?.run?.id ? payload.analysis.run
    : payload.analysis?.launch ? { id: null, ...payload.analysis.launch } : null;
  if (run && !pending.some(item => item.dispatchId === run.dispatchId && item.sessionId === run.sessionId)) pending.push(run);
  return { pendingRunCancellations: pending };
}

/**
 * What a table imported from the researcher's own database says about how much of the table the file holds
 * (`researchDbImport.mjs`, `researchDbSourceFacts`): kept on the source as `payload.snapshot`, read by the knowledge base's
 * page, the study's material entry and the engine's exclusion (`isResearchDatabaseSource`). Bounded, and a plain copy.
 * @param {unknown} value @returns {Record<string, any>}
 */
function snapshotFacts(value) {
  const facts = /** @type {any} */ (value);
  if (!facts || typeof facts !== "object" || Array.isArray(facts) || facts.kind !== "research-database-snapshot" || Buffer.byteLength(JSON.stringify(facts)) > 16_384) {
    throw new HttpError(400, "source_payload_invalid", "Source import facts are invalid.");
  }
  return JSON.parse(JSON.stringify(facts));
}

/**
 * What a link or a note says about its source beyond the bytes: the title the researcher gave a note or the page gave
 * itself, and where a snapshot was read from and when. Stored on the source row, so a row can say 「网页 · nmpa.gov.cn · 链接」
 * and a refresh knows which address to read again; the bytes stay the snapshot's own.
 * @param {Record<string,any>} input
 * @returns {{ title: string | null, snapshot: Record<string, any> | null, link: null | { url: string, finalUrl: string, site: string, fetchedAt: string, rendered: boolean, original: string | null } }}
 */
function registrationFacts(input) {
  const title = input.title == null || input.title === "" ? null : text(input.title, "source title", 2000);
  const snapshot = input.snapshot == null ? null : snapshotFacts(input.snapshot);
  if (input.link == null) return { title, link: null, snapshot };
  const link = input.link;
  if (typeof link !== "object" || Array.isArray(link)) throw new HttpError(400, "source_payload_invalid", "Source link is invalid.");
  return { title, snapshot, link: {
    url: text(link.url, "link url", 2048),
    finalUrl: text(link.finalUrl ?? link.url, "link final url", 2048),
    site: text(link.site, "link site", 255),
    fetchedAt: timestamp(link.fetchedAt, "link fetch time"),
    rendered: link.rendered === true,
    original: link.original == null ? null : sourcePath(link.original),
  } };
}

/** Durable source manifests and coverage, built on the account-scoped product
 * document ledger and its leased job queue. */
export class SourceService {
  /**
   * `afterReplace` is told, once the new document is registered and its parse is queued, that a file the project already
   * held now has new bytes: the document it replaces and the one that replaces it (N15 — the work that rests on the old
   * one is labelled, `ResultImpactService.reconcileReplacement`). It records and never decides: whatever it does or fails
   * to do leaves the registration exactly as it is.
   * @param {any} documents @param {any} jobs
   * `afterRemove` is told once a document is recorded as going, so what rests on it can be labelled.
   * @param {{measurementAccounts?:string[],extractorVersion?:string,now?:()=>Date,beforeRemove?:((event:any)=>Promise<any>)|null,beforeReplace?:((event:any)=>Promise<any>)|null,afterReplace?:((event:{userId:string,projectId:string,logicalPath?:string,familyId?:string,sourceRetired?:boolean,replaced:{sourceId:string,sha256:string,version:number},by:{sourceId:string,version:number,at:string}})=>Promise<any>)|null,afterRemove?:((event:{userId:string,projectId:string,sourceId:string,source:any})=>Promise<any>)|null,report?:(code:string)=>void,evolutionSignals?:any,judgeService?:any,prepareRegistration?:((userId:string,input:any)=>Promise<any>)|null}} options */
  constructor(documents, jobs, { measurementAccounts = [], extractorVersion = "evimed-analysis-1.0.0", now = () => new Date(), afterReplace = null, afterRemove = null, beforeRemove = null, beforeReplace = null, report = () => {}, evolutionSignals = null, judgeService = null, prepareRegistration = null } = {}) {
    if (!documents || !jobs) throw new TypeError("SourceService requires product documents and jobs.");
    this.measurementAccounts = measurementAccounts;
    this.judgeService = judgeService;
    this.documents = documents;
    this.jobs = jobs;
    this.extractorVersion = text(extractorVersion, "extractor version", 80);
    this.now = now;
    this.afterReplace = afterReplace;
    this.afterRemove = afterRemove;
    this.beforeRemove = beforeRemove;
    this.beforeReplace = beforeReplace;
    this.prepareRegistration = prepareRegistration;
    this.report = report;
    this.evolutionSignals = evolutionSignals;
    /** @type {Map<string,any>} */
    this.connectors = new Map();
  }

  /** The hosted composition builds one provider client and hands it to the source
   * routes; the leased folder sync runs in the ingestion worker, which shares this
   * service instance and reads the client back from here. Registering it once at
   * boot is what lets a background sync page the same account namespace the
   * browser browses, without a second client or a second credential.
   * @param {string} type @param {any} client */
  useConnector(type, client) {
    if (!FOLDER_CONNECTOR_TYPES.includes(type) || !client || typeof client.list !== "function") {
      throw new TypeError("A folder connector must be a supported provider client.");
    }
    this.connectors.set(type, client);
    return this;
  }

  /** @param {string} type */
  connectorFor(type) {
    const found = this.connectors.get(type);
    if (!found) throw new HttpError(503, "source_folder_connector_unavailable", "This folder connector is not configured for this deployment.");
    return found;
  }

  /** @param {string} userId @param {Record<string,any>} input */
  async register(userId, input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "source_payload_invalid", "Source manifest is invalid.");
    if (this.prepareRegistration) input = await this.prepareRegistration(userId, input);
    const projectId = text(input.projectId, "project id", 160);
    const sourceConnector = connector(input.connector);
    // No format is refused (2026-10-13): what a file is decides who reads its text, never whether it is kept.
    const file = sourcePath(input.path);
    const sha256 = text(input.sha256, "sha256", 64).toLowerCase();
    if (!shaPattern.test(sha256)) throw new HttpError(400, "source_digest_invalid", "Source SHA-256 is invalid.");
    const size = Number(input.size);
    if (!Number.isSafeInteger(size) || size < 0 || size > 2 * 1024 * 1024 * 1024) throw new HttpError(400, "source_size_invalid", "Source size is invalid.");
    const mtime = timestamp(input.mtime, "source mtime");
    const mimeType = text(input.mimeType ?? "application/octet-stream", "MIME type", 160);
    const providerHash = input.providerHash == null ? null : text(input.providerHash, "provider hash", 256);
    const facts = registrationFacts(input);
    const logicalPath = input.logicalPath == null ? file : sourcePath(input.logicalPath);
    // Notes belong to the document the person created, even when another note has identical bytes.
    // Existing content-addressed identities remain readable and are reused for their original note.
    const note = sourceOriginOf({ connectorType: sourceConnector.type, path: logicalPath }) === "note";
    const legacyId = sourceIdFor(projectId, sha256);
    const legacy = note ? await this.documents.get(userId, "source", legacyId, { includeDeleted: true }) : null;
    const legacyPaths = legacy?.payload.paths ?? [];
    const unambiguousLegacy = legacy?.payload.logicalPath === logicalPath || (legacyPaths.includes(logicalPath)
      && legacyPaths.filter(entry => sourceOriginOf({ connectorType: sourceConnector.type, path: entry }) === "note").length === 1);
    const independentSnapshot = logicalPath.startsWith("knowledge-base/imports/");
    const sourceId = (note && !unambiguousLegacy) || independentSnapshot
      ? sourceIdFor(projectId, digest(`${logicalPath}\0${sha256}`)) : legacyId;
    const familyId = `fam_${digest(`${projectId}\0${sourceConnector.type}\0${sourceConnector.id}\0${logicalPath}`).slice(0, 32)}`;
    return this.withRegistrationLocks([`publication:${userId}:${projectId}`, `source:${userId}:${sourceId}`, `family:${userId}:${familyId}`], async () => {
      if (this.documents.database) await this.documents.database.query("SELECT 1 FROM evimed_control.users WHERE id=$1 FOR KEY SHARE", [userId]);
      const rows = [];
      let cursor = null;
      do {
        const page = await this.documents.list(userId, "source", { projectId, limit: 100, cursor });
        rows.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      const members = rows.filter(row => sourcePublicationBindings(row)[familyId]);
      const predecessors = members.filter(row => row.id !== sourceId && sourcePublicationBindings(row)[familyId].current);
      for (const id of [...new Set([sourceId, ...predecessors.map(row => row.id)])].sort()) await this.lockSourceMutation(userId, id);
      let exact = await this.documents.get(userId, "source", sourceId, { includeDeleted: true });
      if (exact && exact.projectId !== projectId) throw new HttpError(409, "source_scope_conflict", "Source digest belongs to another project.");
      const tombstone = exact?.deletedAt ? exact : null;
      const wasExisting = Boolean(exact && !tombstone);
      const bindings = exact && !tombstone ? sourcePublicationBindings(exact) : {};
      const unchanged = Boolean(bindings[familyId]?.current && !predecessors.length);
      const publicationRevision = unchanged ? Number(bindings[familyId].publicationRevision) || 1
        : Math.max(Number(tombstone && sourcePublicationBindings(tombstone)[familyId]?.publicationRevision) || 0,
          ...members.map(row => Number(sourcePublicationBindings(row)[familyId].publicationRevision) || 0)) + 1;
      const reactivated = wasExisting && exact.payload.publication?.current === false;
      if (wasExisting) {
        if (exact.projectId !== projectId) throw new HttpError(409, "source_scope_conflict", "Source digest belongs to another project.");
        const ambiguousLegacy = !exact.payload.publication?.bindings && !Object.keys(bindings).length;
        const capturedOriginal = sourceConnector.type === "openlist" && file.startsWith("knowledge-base/.evimed-revisions/");
        const paths = [...new Set([...exact.payload.paths, file])].sort();
        const payload = { ...exact.payload,
          paths: capturedOriginal ? [file, ...paths.filter(entry => entry !== file)] : paths,
          ...(capturedOriginal && !exact.payload.logicalPath && bindings[exact.payload.familyId]
            ? { logicalPath: bindings[exact.payload.familyId].logicalPath } : {}),
          ...(reactivated ? { generation: (Number(exact.payload.generation) || 1) + 1, status: "queued", ...retiredSourceRun(exact.payload) } : {}),
          publication: { ...exact.payload.publication, current: true,
            ...(ambiguousLegacy ? { legacyAmbiguous: true } : {}),
            bindings: { ...bindings, [familyId]: { logicalPath, current: true, publicationRevision } } },
          ...(exact.payload.familyId === familyId ? { version: publicationRevision } : {}), updatedAt: this.now().toISOString() };
        if (!unchanged || !exact.payload.paths.includes(file) || (capturedOriginal && exact.payload.paths[0] !== file)) exact = await this.documents.put(userId, "source", sourceId, payload,
          { expectedRevision: exact.revision, projectId });
        exact = await this.refreshFacts(userId, exact, facts);
      } else {
        const [docType, depth, reason] = classify(file);
        const now = this.now().toISOString();
        const payload = { schemaVersion: 1, connector: sourceConnector, paths: [file],
          ...(logicalPath !== file ? { logicalPath } : {}), fingerprint: { sha256, size, mtime, providerHash, mimeType },
          familyId, version: publicationRevision, generation: tombstone ? Number(tombstone.payload.generation) + 1 : 1,
          ...(tombstone ? { deletion: null } : {}), docType, depth, valueVector: defaultValueVector(docType), reasons: [reason],
          status: "queued", extractorVersion: this.extractorVersion, coverage: null, outputs: {}, override: null,
          ...(facts.title ? { title: facts.title } : {}), ...(facts.link ? { link: facts.link } : {}), ...(facts.snapshot ? { snapshot: facts.snapshot } : {}), createdAt: now, updatedAt: now,
          publication: { current: true, bindings: { [familyId]: { logicalPath, current: true, publicationRevision } } } };
        exact = await this.documents.put(userId, "source", sourceId, payload,
          { expectedRevision: tombstone?.revision ?? 0, projectId, restoreDeleted: Boolean(tombstone) });
      }
      for (const candidate of predecessors) {
        const previous = await this.documents.get(userId, "source", candidate.id);
        if (!previous) continue;
        const previousBindings = sourcePublicationBindings(previous);
        const nextBindings = { ...previousBindings, [familyId]: { ...previousBindings[familyId], current: false } };
        const current = previous.payload.publication?.legacyAmbiguous === true || Object.values(nextBindings).some(binding => binding.current);
        await this.beforeReplace?.({ userId, projectId });
        const previousPayload = { ...previous.payload, publication: { ...previous.payload.publication, current, bindings: nextBindings },
          ...(!current ? { generation: (Number(previous.payload.generation) || 1) + 1, ...retiredSourceRun(previous.payload) } : {}),
          updatedAt: this.now().toISOString() };
        const retired = await this.documents.put(userId, "source", previous.id, previousPayload,
          { expectedRevision: previous.revision, projectId });
        if (!current && this.documents.database) {
          await this.enqueueRunCancellations(userId, retired);
          await this.documents.database.transaction(async client => {
            await client.query(`WITH changed AS (
              UPDATE evimed_product.documents SET revision=revision+1,updated_at=clock_timestamp(),
                payload=payload || jsonb_build_object('status','retired','sourceSuperseded',jsonb_build_object('sourceId',$2::text,'at',clock_timestamp()))
              WHERE user_id=$1 AND kind=ANY($3::text[]) AND deleted_at IS NULL
                AND (payload->>'sourceId'=$2 OR payload @> jsonb_build_object('provenance',jsonb_build_array(jsonb_build_object('type','source','id',$2::text))))
              RETURNING user_id,kind,id,revision,payload,deleted_at
            ) INSERT INTO evimed_product.revisions(user_id,kind,id,revision,payload,deleted_at) SELECT * FROM changed`,
            [userId, previous.id, ["method", "knowledge", "profile"]]);
            await withdrawDerivedMemory(client, userId, { sourceIds: [previous.id], reason: "source_republished" });
          });
        }
        if (this.afterReplace && sourceOriginOf({ connectorType: sourceConnector.type, path: logicalPath }) !== "wiki") {
          const event = { userId, projectId, logicalPath, familyId, sourceRetired: !current, sourceGeneration: retired.payload.generation,
            replaced: { sourceId: previous.id, sha256: previous.payload.fingerprint.sha256,
              version: Number(previousBindings[familyId].publicationRevision) || 1 },
            by: { sourceId, version: publicationRevision, at: this.now().toISOString() } };
          const account = this.documents.database ? await this.documents.database.query("SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1", [userId]) : null;
          await this.jobs.enqueue(userId, "ingest", { action: "source-replace", event,
            ...(account?.rows[0]?.generation ? { accountCreatedAt: account.rows[0].generation } : {}) },
            { projectId, idempotencyKey: `source-replace:${projectId}:${familyId}:${publicationRevision}` });
        }
      }
      const job = ["queued", "parsing"].includes(exact.payload.status) ? await this.enqueue(exact, userId, { rearmFailed: reactivated }) : null;
      return { source: exact, duplicate: wasExisting && !reactivated && !predecessors.length, job };
    });
  }

  /**
   * Bring an existing source's title and link facts up to what was just registered with the same bytes. Best effort:
   * a source that moved on meanwhile (the worker writes the same row) keeps what it has, and the registration is
   * complete either way.
   * @param {string} userId @param {any} source @param {ReturnType<typeof registrationFacts>} facts
   */
  async refreshFacts(userId, source, facts) {
    const stored = source.payload;
    const linkChanged = facts.link && (stored.link?.fetchedAt !== facts.link.fetchedAt || stored.link?.url !== facts.link.url);
    const titleChanged = facts.title && stored.title !== facts.title;
    const snapshotChanged = facts.snapshot && JSON.stringify(stored.snapshot ?? null) !== JSON.stringify(facts.snapshot);
    if (!linkChanged && !titleChanged && !snapshotChanged) return source;
    try {
      return await this.documents.put(userId, "source", source.id, { ...stored,
        ...(titleChanged ? { title: facts.title } : {}), ...(linkChanged ? { link: facts.link } : {}), ...(snapshotChanged ? { snapshot: facts.snapshot } : {}), updatedAt: this.now().toISOString() },
      { expectedRevision: source.revision, projectId: source.projectId });
    } catch (error) {
      if (!isConflict(error)) throw error;
      return (await this.documents.get(userId, "source", source.id)) ?? source;
    }
  }

  /** @param {string} userId @param {string} sourceId @param {Record<string,any>} input */
  async recordExtraction(userId, sourceId, input) {
    return this.mutateIngestion(userId, sourceId, input.job, current => {
      if (current.payload.status !== "parsing") throw new HttpError(409, "source_state_conflict", "The source is no longer being parsed.");
      if (input.generation != null) {
        if (input.generation !== current.payload.generation) throw new HttpError(409, "source_generation_stale", "A newer source analysis superseded this result.");
      } else if (input.expectedRevision !== current.revision) {
        throw new HttpError(409, "source_revision_conflict", "The source changed before extraction completed.");
      }
      if (!Array.isArray(input.units) || input.units.length < 1 || input.units.length > 100_000) {
        throw new HttpError(400, "source_coverage_invalid", "Extraction must account for every source unit.");
      }
      const seen = new Set();
      const units = input.units.map((unit) => {
        if (!unit || typeof unit !== "object" || Array.isArray(unit)) throw new HttpError(400, "source_coverage_invalid", "Source unit is invalid.");
        const id = text(unit.id, "unit id", 160);
        if (seen.has(id)) throw new HttpError(400, "source_coverage_invalid", "Source unit ids must be unique.");
        seen.add(id);
        const unitType = text(unit.unitType, "unit type", 32);
        const status = text(unit.status, "unit status", 32);
        if (!UNIT_TYPES.includes(unitType) || !UNIT_STATUSES.includes(status)) throw new HttpError(400, "source_coverage_invalid", "Source unit classification is invalid.");
        if (!Array.isArray(unit.itemIds) || unit.itemIds.length > 500 || unit.itemIds.some((value) => typeof value !== "string" || !value || value.length > 160)) {
          throw new HttpError(400, "source_coverage_invalid", "Source unit output ids are invalid.");
        }
        return { id, unitType, status, itemIds: [...new Set(unit.itemIds)] };
      });
      const failed = units.filter((unit) => unit.status === "failed").length;
      const parserFailureRate = Number((failed / units.length).toFixed(4));
      const threshold = current.payload.depth === "deep" ? 0.05 : current.payload.depth === "structured" ? 0.15 : 1;
      const status = parserFailureRate <= threshold ? "complete" : "needs_attention";
      const extractor = input.extractor;
      if (!extractor || typeof extractor !== "object" || Array.isArray(extractor)) throw new HttpError(400, "source_extractor_invalid", "Extractor identity is required.");
      const payload = {
        ...current.payload,
        status,
        extractor: {
          name: text(extractor.name, "extractor name", 80),
          version: text(extractor.version, "extractor version", 80),
          parser: text(extractor.parser, "parser type", 32),
          // Why a local read stands in for the parser (its refusal or time-out code): the label `local-fallback` says that it did, this says why.
          ...(typeof extractor.fallbackFor === "string" && extractor.fallbackFor.trim() ? { fallbackFor: text(extractor.fallbackFor, "fallback reason", 80) } : {}),
        },
        coverage: {
          total: units.length,
          accounted: units.length,
          accountedPercent: 100,
          extracted: units.filter((unit) => unit.status === "extracted").length,
          indexedOnly: units.filter((unit) => unit.status === "indexed_only").length,
          noContent: units.filter((unit) => unit.status === "no_content").length,
          failed,
          percent: Number((((units.length - failed) / units.length) * 100).toFixed(2)),
          omissionRate: null,
          parserFailureRate,
          units,
          parsedAt: this.now().toISOString(),
        },
        outputs: {
          summary: text(input.summary, "source summary", 16_000),
          facts: this.count(input.facts, "facts"),
          methods: this.count(input.methods, "methods"),
          ...(input.artifactPath == null ? {} : { artifactPath: sourcePath(input.artifactPath) }),
        },
        error: null,
        omissionAudit: { ...UNAUDITED_OMISSION },
        updatedAt: this.now().toISOString(),
      };
      return payload;
    });
  }

  /**
   * The type of a document from its name and opening text (the J7 judge), or null when the judge did not settle.
   * Null is an answer: the source keeps the type its format gave it. A judge that names 「其他」 says only that it
   * could not tell, which the format's own type already says better (a PDF is a 「文档」, not an 「其他」).
   * @param {any} job @param {any} source @param {unknown} parsedText
   * @returns {Promise<string | null>}
   */
  async judgeDocumentType(job, source, parsedText) {
    try {
      const result = await this.judgeService.judge("J7", { filename: source.payload.paths?.[0] ?? "", text: String(parsedText ?? "").slice(0, 1500), types: [...SOURCE_CHOICE_TYPES] },
        { userId: job.userId, projectId: job.projectId, taskId: job.id, module: "source", regexBaseline: { docType: source.payload.docType } });
      const docType = result?.value?.docType;
      if (!["settled", "escalated"].includes(result?.outcome) || !SOURCE_CHOICE_TYPES.includes(docType)) return null;
      return docType === "other" && source.payload.docType !== "other" ? null : docType;
    } catch { return null; }
  }

  /** The parser snapshot is immutable across retries and process recovery.
   * Pending capture records are not published source units or knowledge claims. */
  async freezeCapture(job, parsed) {
    // Ask outside the source transaction; the locked generation is rechecked before applying.
    const snapshot = this.judgeService ? await this.withSourceLease(job, async source => source) : null;
    // What the text says the document is (J7), decided once the text is read. The first pass only knew the format, so a
    // judge that fails, or does not settle, leaves the document what its format says — read with the general slots,
    // never as a paper. A note is the researcher's own writing and is not asked.
    const classification = snapshot && !snapshot.payload.override && snapshot.payload.analysis?.generation !== snapshot.payload.generation
      && !["note", "wiki"].includes(sourceOriginOf({ connectorType: snapshot.payload.connector?.type, path: snapshot.payload.paths?.[0] }))
      && /\.(?:pdf|docx?|odt|rtf|md|txt|html?|epub)$/i.test(snapshot.payload.paths?.[0] ?? "")
      ? await this.judgeDocumentType(job, snapshot, parsed.text) : null;
    return this.withSourceLease(job, async (source, client) => {
      if (source.payload.analysis?.generation === source.payload.generation) return this.loadCapture(job.userId, source, client);
      if (classification && snapshot?.payload.generation === source.payload.generation && !source.payload.override) {
        const depth = sourceDocTypeIsDeep(classification) ? "deep" : "structured";
        source = { ...source, payload: { ...source.payload, docType: classification, depth: SOURCE_DEPTHS.indexOf(depth) > SOURCE_DEPTHS.indexOf(source.payload.depth) ? depth : source.payload.depth,
          typeClassification: { origin: "judge", generation: source.payload.generation } } };
      }
      const input = normalizeSourceText({ sourceId: source.id, generation: source.payload.generation,
        docType: source.payload.docType, depth: source.payload.depth, text: parsed.text });
      // The parser's page offsets are into its own text; the capture's text has
      // a BOM and CRLF folded away, so the map is moved with it or it is not
      // kept at all. A dropped map costs page numbers, never the document.
      const pageMap = parsed.pageMap ? normalizeSourcePageMap(parsed.text, parsed.pageMap) : null;
      const metadata = parsed.metadata && typeof parsed.metadata === "object" && !Array.isArray(parsed.metadata) ? parsed.metadata : null;
      // The structure was derived from the parser's text, and is stored only for
      // the very text the capture holds: a digest that is not the capture's is not
      // this generation's and is dropped, the ledger saying so.
      const materials = parsed.materials && typeof parsed.materials === "object"
        && (!parsed.materials.structure || parsed.materials.structure.textSha256 === digest(input.text)) ? parsed.materials : null;
      const units = parsed.units ?? [];
      const failed = units.filter(unit => unit.status === "failed").length;
      const parserCoverage = { total: units.length, accounted: units.length, accountedPercent: 100,
        extracted: units.filter(unit => unit.status === "extracted").length,
        indexedOnly: units.filter(unit => unit.status === "indexed_only").length,
        noContent: units.filter(unit => unit.status === "no_content").length, failed,
        percent: units.length ? Number((100 * (units.length - failed) / units.length).toFixed(2)) : 0,
        parserFailureRate: units.length ? failed / units.length : null, omissionRate: null, parsedAt: this.now().toISOString(),
        // What was located, ambiguous, unlocated, unextracted or failed among the
        // tables, cells and values of this generation, with the extraction version
        // and the source hash (`sourceMaterials.mjs`). Absent for a capture cut
        // before the extraction existed: absent is "not extracted", never zero.
        ...(materials?.coverage ? { materials: materials.coverage } : {}) };
      const analysis = { generation: input.generation, phase: "indexed", schemaVersion: 1, unitCount: input.units.length,
        textSha256: digest(input.text),
        extractor: parsed.extractor, summary: String(parsed.summary).slice(0, 16000), parserCoverage,
        // What the knowledge-base index keys this text by, and how much of it
        // there is: the search decides "read it whole" from the sum of these.
        parserRevision: extractorRevision(parsed.extractor), charCount: input.text.length, tokenEstimate: estimateTokens(input.text),
        ...(pageMap ? { pageCount: pageMap.length } : parsed.pageMap ? { pageMapDropped: "pages_inconsistent" } : {}) };
      /** @type {{kind:string,id:string,payload:Record<string, any>}[]} */
      const records = input.units.map(unit => ({ kind: "knowledge", id: `capture:${unit.id}`,
        payload: { recordType: "source-capture", sourceId: source.id, generation: input.generation, status: "pending", unit } }));
      if (pageMap) records.push({ kind: "knowledge", id: pageMapRecordId(source.id, input.generation), payload: {
        recordType: "source-page-map", sourceId: source.id, generation: input.generation, textSha256: analysis.textSha256,
        pages: pageMap.map(entry => [entry.page, entry.start, entry.end, entry.status]) } });
      if (materials?.structure) records.push(...materialsRecords(materials, { sourceId: source.id, generation: input.generation }));
      await insertSourceRecords(client, job.userId, job.projectId, records);
      // Metadata belongs to the generation that parsed it: a re-parse that
      // found none clears what an earlier one found rather than keeping it.
      await this.documents.put(job.userId, "source", source.id, { ...source.payload, analysis, coverage: parserCoverage, metadata },
        { expectedRevision: source.revision, projectId: source.projectId, transactionClient: client });
      return { input, extractor: parsed.extractor, summary: parsed.summary, parserCoverage, pageMap, metadata };
    });
  }

  /**
   * The structured materials of the source's current capture: the ledger and the
   * summary of every table, figure and supplement reference. `materials: null`
   * with a reason is an answer — a capture cut before the extraction existed, or a
   * source still being read, has none, and that is not the same as a source with
   * no tables (which has a ledger of zeros).
   * @param {string} userId @param {string} sourceId
   */
  async getMaterials(userId, sourceId) {
    const source = await this.requireSource(userId, sourceId);
    const generation = source.payload.generation;
    const coverage = source.payload.coverage?.materials ?? null;
    const analysis = source.payload.analysis;
    if (!coverage || analysis?.generation !== generation) return { sourceId, generation, materials: null, reason: "not_extracted" };
    const row = coverage.unavailable ? null : await this.documents.get(userId, "knowledge", materialsRecordIds(sourceId, generation).summary);
    const payload = row?.payload;
    if (!row || row.projectId !== source.projectId || payload?.sourceId !== sourceId || payload.generation !== generation || payload.textSha256 !== analysis.textSha256) {
      return { sourceId, generation, materials: { coverage, structure: null } };
    }
    const { recordType: _type, sourceId: _source, generation: _generation, ...structure } = payload;
    return { sourceId, generation, materials: { coverage, structure } };
  }

  /**
   * One table (or sheet) of the current capture: its cells with their addresses,
   * spans, typed values and the page of each row.
   * @param {string} userId @param {string} sourceId @param {string} tableId
   */
  async getMaterialTable(userId, sourceId, tableId) {
    if (!/^(?:tbl|sheet)-[1-9]\d{0,3}$/.test(String(tableId))) throw new HttpError(404, "source_table_not_found", "The source has no such table.");
    const source = await this.requireSource(userId, sourceId);
    const generation = source.payload.generation;
    const row = source.payload.analysis?.generation === generation
      ? await this.documents.get(userId, "knowledge", materialsRecordIds(sourceId, generation).table(tableId)) : null;
    const payload = row?.payload;
    if (!row || row.projectId !== source.projectId || payload?.sourceId !== sourceId || payload.generation !== generation
      || payload.textSha256 !== source.payload.analysis.textSha256) throw new HttpError(404, "source_table_not_found", "The source has no such table.");
    return { sourceId, generation, table: payload.table };
  }

  async loadCapture(userId, source, client = this.documents.database) {
    const analysis = source.payload.analysis;
    // No capture for this generation yet, or none at all: a document kept as an original, or one nobody was asked to read.
    if (analysis?.generation !== source.payload.generation || typeof analysis.textSha256 !== "string") return null;
    const result = await client.query(`SELECT payload FROM evimed_product.documents WHERE user_id=$1 AND project_id=$2 AND kind='knowledge'
      AND deleted_at IS NULL AND payload->>'recordType'='source-capture' AND payload->>'sourceId'=$3 AND payload->>'generation'=$4
      ORDER BY (payload->'unit'->>'start')::integer`, [userId, source.projectId, source.id, String(source.payload.generation)]);
    const units = result.rows.map(row => row.payload.unit);
    if (units.length !== analysis.unitCount || units.some((unit, index) => unit.start !== (units[index - 1]?.end ?? 0) || unit.end - unit.start !== unit.text.length
      || unit.id !== `${source.id}:g${source.payload.generation}:u${index + 1}`)
      || digest(units.map(unit => unit.text).join("")) !== analysis.textSha256) {
      throw new HttpError(409, "source_capture_invalid", "The immutable source capture is incomplete.");
    }
    // `auditSample` names the units the omission audit must examine. The fresh
    // parse gets it from `normalizeSourceText`; a run recovered from a stored
    // capture must be handed the same plan, or every retry and every restart
    // would deliver `not_run` for a source whose first attempt could audit.
    return { input: { schemaVersion: 1, sourceId: source.id, generation: source.payload.generation,
      docType: source.payload.docType, depth: source.payload.depth, schema: sourceUnderstandingSchema(source.payload.docType), units, text: units.map(unit => unit.text).join(""),
      auditSample: sourceUnderstandingAuditSample({ sourceId: source.id, generation: source.payload.generation, units }) },
    extractor: analysis.extractor, summary: analysis.summary, parserCoverage: analysis.parserCoverage,
    pageMap: await this.loadPageMap(userId, source, client), metadata: source.payload.metadata ?? null };
  }

  /**
   * A source generation's page map in capture offsets, or null when its parse
   * returned none. A map whose text digest is not the capture's is not this
   * generation's and is not returned.
   * @param {string} userId @param {any} source @param {any} [client]
   */
  async loadPageMap(userId, source, client = this.documents.database) {
    const analysis = source.payload.analysis;
    if (!analysis?.pageCount || !client) return null;
    const result = await client.query(`SELECT payload FROM evimed_product.documents WHERE user_id=$1 AND project_id=$2 AND kind='knowledge'
      AND id=$3 AND deleted_at IS NULL`, [userId, source.projectId, pageMapRecordId(source.id, analysis.generation)]);
    const payload = result.rows[0]?.payload;
    if (!payload || payload.textSha256 !== analysis.textSha256 || !Array.isArray(payload.pages)) return null;
    return payload.pages.map(([page, start, end, status]) => ({ page, start, end, status }));
  }

  /**
   * The text is in, and that is the document's outcome: its captured text is
   * written out at `artifactPath` for the generation being read, and the record
   * says `complete` — or `needs_attention`, for a text the parser read only in
   * part — with what the parse itself yielded. Search, 「@知识库」, the
   * engine's copy and a conversation take the document from here.
   *
   * The understanding that follows is `pending` on the record
   * (`understandingPending`) and is a background enhancement: its waiting for
   * room or budget, its failing and its never running change nothing written
   * here. Recorded once per generation; a second call keeps what the first
   * wrote, and a record read before 2026-10-13 keeps the path it was read to
   * (`readCopyOf`).
   * @param {any} job @param {string} artifactPath
   */
  async recordReadable(job, artifactPath) {
    const file = sourcePath(artifactPath);
    return this.withSourceLease(job, async (source, client) => {
      if (understandingPending(source.payload)) return source;
      if (source.payload.status !== "parsing") throw new HttpError(409, "source_state_conflict", "The source is no longer being read.");
      const analysis = source.payload.analysis;
      const generation = source.payload.generation;
      if (analysis?.generation !== generation) throw new HttpError(409, "source_capture_invalid", "A readable source requires its frozen capture.");
      const at = this.now().toISOString();
      return this.documents.put(job.userId, "source", source.id,
        { ...readablePayload(source.payload, file, at), understanding: { generation, state: "pending", at } },
        { expectedRevision: source.revision, projectId: source.projectId, transactionClient: client });
    });
  }

  /** Waiting for a bounded runtime is not a failed parse or a retry attempt — and, the text being in before any
   *  understanding is asked for, it is not the document waiting either: only its job does. */
  async deferIngestion(job, run = null, delayMs = 5000) {
    return this.withSourceLease(job, async (source, client) => {
      const bound = source.payload.analysis?.run;
      if (run && (!bound || bound.id !== run.runId || bound.sessionId !== run.sessionId || bound.dispatchId !== run.dispatchId)) {
        throw new HttpError(409, "source_run_binding_conflict", "A waiting source must already own its run binding.");
      }
      if (run) await this.documents.put(job.userId, "source", source.id, { ...source.payload,
        analysis: { ...source.payload.analysis, phase: "understanding", run: { ...source.payload.analysis?.run, id: run.runId, sessionId: run.sessionId, dispatchId: run.dispatchId } } },
      { expectedRevision: source.revision, projectId: source.projectId, transactionClient: client });
      // Validate the lease after source-row waits; the final update both checks
      // and relinquishes it. withSourceLease's normal post-operation test cannot
      // apply after deliberate release, so it is handled outside that wrapper.
      return { deferred: true, delayMs };
    }).then(async result => {
      // Given back through the ledger (`ProductJobs.fail`, productJobRetry.mjs), which counts the deferral, makes the wait grow and ends a job
      // deferred past its bound with a named code: a constant wait with no bound left a source waiting for ever on a slot that never came.
      // It throws `product_job_lease_lost` when this worker no longer owns the job.
      await this.jobs.fail(job.userId, job.id, job.leaseToken, { code: "source_ingestion_waiting", message: "The source is waiting for a runtime or its understanding run." },
        { retry: true, refundAttempt: true, delayMs });
      return result;
    });
  }

  /**
   * A researcher's start took the runtime this source's understanding run was
   * using (`RUNTIME_YIELDED_CODE`). The run is spent: it is never adopted and
   * never read, its binding is released, and the next claim launches a new run
   * for the same frozen capture under the next dispatch id
   * (`understandingDispatchId`). Not a failed attempt, and not the second paid
   * request the launch protocol forbids — the first one never finished, and the
   * platform is what stopped it. Releasing an already released run is a no-op.
   * @param {any} job @param {{ dispatchId: string }} run
   */
  async releaseYieldedUnderstanding(job, run) {
    return this.mutateIngestion(job.userId, job.payload.sourceId, job, current => {
      const analysis = current.payload.analysis;
      if (!analysis || (analysis.run?.dispatchId ?? analysis.launch?.dispatchId) !== run.dispatchId) return current.payload;
      const { run: _run, launch: _launch, ...rest } = analysis;
      return { ...current.payload, analysis: { ...rest, relaunches: (Number(analysis.relaunches) || 0) + 1 } };
    });
  }

  /** Persist reservation scope before the run ledger can append or prompt.
   * Recovery may bind the same ledger entry; it must not infer a new scope. */
  async bindUnderstandingLaunch(job, launch) {
    const generation = job.payload.sourceGeneration ?? job.payload.sourceRevision;
    if (!launch || !understandingDispatchPattern(job.payload.sourceId, generation).test(String(launch.dispatchId))
      || typeof launch.sessionId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(launch.sessionId)) {
      throw new HttpError(400, "source_run_binding_invalid", "Invalid source understanding launch identity.");
    }
    const identity = { sessionId: launch.sessionId, dispatchId: launch.dispatchId,
      workspaceName: launch.workspaceName === "" ? "" : text(launch.workspaceName, "workspace name", 160),
      artifactDirectory: sourcePath(launch.artifactDirectory) };
    return this.mutateIngestion(job.userId, job.payload.sourceId, job, current => {
      if (current.payload.analysis?.generation !== current.payload.generation) throw new HttpError(409, "source_capture_invalid", "A source launch requires its frozen capture.");
      if (launch.dispatchId !== understandingDispatchId(job.payload.sourceId, generation, Number(current.payload.analysis.relaunches) || 0)) {
        throw new HttpError(400, "source_run_binding_invalid", "Invalid source understanding launch identity.");
      }
      const previous = current.payload.analysis.launch ?? current.payload.analysis.run;
      if (previous && Object.keys(identity).some(key => identity[key] !== previous[key])) {
        throw new HttpError(409, "source_run_binding_conflict", "This source generation already owns another launch scope.");
      }
      if (current.payload.analysis.launch) return current.payload;
      return { ...current.payload, analysis: { ...current.payload.analysis, launch: identity } };
    });
  }

  async bindUnderstandingRun(job, run) {
    const generation = job.payload.sourceGeneration ?? job.payload.sourceRevision;
    if (!run || !understandingDispatchPattern(job.payload.sourceId, generation).test(String(run.dispatchId)) || typeof run.runId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(run.runId)
      || typeof run.sessionId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(run.sessionId)) throw new HttpError(400, "source_run_binding_invalid", "Invalid source understanding run binding.");
    return this.mutateIngestion(job.userId, job.payload.sourceId, job, current => {
      if (run.dispatchId !== understandingDispatchId(job.payload.sourceId, generation, Number(current.payload.analysis?.relaunches) || 0)) {
        throw new HttpError(400, "source_run_binding_invalid", "Invalid source understanding run binding.");
      }
      const bound = current.payload.analysis?.run;
      if (bound && (bound.id !== run.runId || bound.sessionId !== run.sessionId || bound.dispatchId !== run.dispatchId)) {
        throw new HttpError(409, "source_run_binding_conflict", "This source generation is already bound to a run.");
      }
      const launch = current.payload.analysis?.launch;
      if ((!bound && !launch) || (launch && ["sessionId", "dispatchId", "workspaceName", "artifactDirectory"].some(key => launch[key] !== run[key]))) {
        throw new HttpError(409, "source_run_binding_conflict", "The run must match its protected pre-dispatch launch intent.");
      }
      if (bound) return current.payload;
      return { ...current.payload, analysis: { ...current.payload.analysis, phase: "understanding",
        run: { id: run.runId, sessionId: run.sessionId, dispatchId: run.dispatchId,
          ...(run.workspaceName != null ? { workspaceName: run.workspaceName === "" ? "" : text(run.workspaceName, "workspace name", 160) } : {}),
          ...(run.artifactDirectory ? { artifactDirectory: sourcePath(run.artifactDirectory) } : {}),
        } } };
    });
  }

  /** Resolve the durable owner rather than trusting run route labels. Includes
   * tombstoned sources until their owned runtime and bytes are cleaned up. */
  async understandingRunForRun(userId, projectId, runId) {
    // A null project asks across the account: an understanding run lives in the
    // account's sources project, never in the project its source belongs to.
    const result = await this.documents.database.query(`SELECT payload,deleted_at FROM evimed_product.documents
      WHERE user_id=$1 AND ($2::text IS NULL OR project_id=$2) AND kind='source' AND
        (payload->'analysis'->'run'->>'id'=$3 OR payload @> jsonb_build_object('pendingRunCancellations',jsonb_build_array(jsonb_build_object('id',$3::text))))`,
    [userId, projectId, runId]);
    const matches = result.rows.flatMap(row => [row.payload.analysis?.run, ...(row.payload.pendingRunCancellations ?? [])].filter(Boolean)
      .map(run => ({ ...run, sourceStatus: row.payload.status, sourceDeleted: Boolean(row.deleted_at),
        recoverable: !row.deleted_at && (["queued", "parsing", "failed"].includes(row.payload.status) || understandingPending(row.payload))
          && row.payload.analysis?.generation === row.payload.generation && row.payload.analysis?.run?.id === run.id
          && !(row.payload.pendingRunCancellations ?? []).some(pending => pending.id === run.id),
      })))
      .filter(run => run?.id === runId);
    if (!matches.length) return null;
    if (matches.some(run => run.sessionId !== matches[0].sessionId || run.dispatchId !== matches[0].dispatchId)) {
      throw new HttpError(409, "source_run_binding_conflict", "The source run has ambiguous durable ownership.");
    }
    return matches[0];
  }

  async understandingLaunchForDispatch(userId, projectId, dispatchId) {
    const result = await this.documents.database.query(`SELECT payload,deleted_at FROM evimed_product.documents
      WHERE user_id=$1 AND ($2::text IS NULL OR project_id=$2) AND kind='source' AND
        (payload->'analysis'->'launch'->>'dispatchId'=$3 OR payload @> jsonb_build_object('pendingRunCancellations',jsonb_build_array(jsonb_build_object('dispatchId',$3::text))))`,
    [userId, projectId, dispatchId]);
    const matches = result.rows.flatMap(row => [row.payload.analysis?.launch, ...(row.payload.pendingRunCancellations ?? []).filter(item => item.id == null)]
      .filter(launch => launch?.dispatchId === dispatchId).map(launch => ({ sessionId: launch.sessionId, dispatchId: launch.dispatchId,
        workspaceName: launch.workspaceName, artifactDirectory: launch.artifactDirectory,
        sourceStatus: row.payload.status, sourceDeleted: Boolean(row.deleted_at),
        recoverable: !row.deleted_at && (["queued", "parsing", "failed"].includes(row.payload.status) || understandingPending(row.payload))
          && row.payload.analysis?.generation === row.payload.generation && row.payload.analysis?.launch?.dispatchId === dispatchId
          && !(row.payload.pendingRunCancellations ?? []).some(pending => pending.dispatchId === dispatchId),
      })));
    if (!matches.length) return null;
    if (matches.some(launch => ["sessionId", "dispatchId", "workspaceName", "artifactDirectory"].some(key => launch[key] !== matches[0][key]))) {
      throw new HttpError(409, "source_run_binding_conflict", "The source launch has ambiguous durable ownership.");
    }
    return matches[0];
  }

  async enqueueRunCancellations(userId, source) {
    for (const run of source.payload.pendingRunCancellations ?? []) {
      const account = await this.documents.database.query("SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1", [userId]);
      // The run being canceled stays the same across later source corrections.
      // Its queue identity cannot include the source's changing generation.
      await this.jobs.enqueue(userId, "ingest", { action: "source-run-cancel", sourceId: source.id,
        accountCreatedAt: account.rows[0]?.generation, run },
      { projectId: source.projectId, idempotencyKey: `source-run-cancel:${source.id}:${run.id ?? run.dispatchId}`, rearmFailed: true });
    }
  }

  async consumeRunCancellation(job, cancel) {
    const matches = (/** @type {any} */ source) => (source.payload.pendingRunCancellations ?? []).find((/** @type {any} */ item) => item.id === job.payload.run?.id
      && item.sessionId === job.payload.run?.sessionId && item.dispatchId === job.payload.run?.dispatchId);
    // The runtime is told outside any lease transaction; the pending entry is removed in a second lease that checks again.
    const run = await this.withSourceLease(job, async source => matches(source) ?? null);
    if (run) {
      await cancel({ userId: job.userId, projectId: job.projectId, runId: run.id, sessionId: run.sessionId, dispatchId: run.dispatchId,
        workspaceName: run.workspaceName, artifactDirectory: run.artifactDirectory });
    }
    return this.withSourceLease(job, async (source, client) => {
      const pending = matches(source);
      if (!pending) return run ? { sourceId: source.id, canceled: true, runId: run.id } : { sourceId: source.id, canceled: false, reason: "already_canceled" };
      await this.documents.put(job.userId, "source", source.id, { ...source.payload,
        pendingRunCancellations: source.payload.pendingRunCancellations.filter((/** @type {any} */ item) => item.sessionId !== pending.sessionId || item.dispatchId !== pending.dispatchId) },
      { expectedRevision: source.revision, projectId: source.projectId, transactionClient: client });
      return { sourceId: source.id, canceled: true, runId: pending.id };
    }, false, true);
  }

  /** Units, structured knowledge, method drafts and current pointer are one
   * account/project/generation/lease-checked publication transaction.
   *
   * It is where an ingestion job ends, and every end it has is a finished
   * document. With an understanding: published. With `understandingError` —
   * the understanding could not run, or did not succeed, after the text was in
   * — the text's units are published as an indexed document's are, and the
   * record says what became of the understanding (`payload.understanding`:
   * `failed`, the code, when) without the document's state moving. With
   * `original` (`SOURCE_ORIGINAL_CODES`) no text was read at all: the document
   * is kept as an original — `complete`, nothing captured, the reason on
   * `payload.original` — the way a depth of `skip` has always finished, and its
   * depth stays what it was so that reading it again tries again.
   * @param {any} job @param {any} parsed @param {any} [completed] @param {string|null} [artifactPath]
   * @param {{original?:string|null,understandingError?:string|null}} [outcome] */
  async publishUnderstanding(job, parsed, completed = null, artifactPath = null, { original = null, understandingError = null } = {}) {
    if (original !== null && !SOURCE_ORIGINAL_CODES.includes(original)) throw new HttpError(400, "source_payload_invalid", "The reason a source has no text is invalid.");
    let hasOmission=false;
    const published=await this.withSourceLease(job, async (source, client) => {
      const generation = source.payload.generation;
      const isSkip = source.payload.depth === "skip" || original !== null;
      const input = isSkip ? null : (await this.loadCapture(job.userId, source, client))?.input;
      if (!isSkip && !input) throw new HttpError(409, "source_capture_invalid", "Source capture is missing.");
      const deep = !isSkip && ["structured", "deep"].includes(source.payload.depth);
      if (deep && !completed?.output && !understandingError) throw new HttpError(409, "source_understanding_missing", "Structured depth requires its bounded understanding result.");
      if (completed) {
        const bound = source.payload.analysis?.run;
        if (!bound || bound.id !== completed.runId || bound.sessionId !== completed.sessionId || bound.dispatchId !== completed.dispatchId) {
          throw new HttpError(409, "source_run_binding_conflict", "The result belongs to a different source run.");
        }
        const issues = validateSourceUnderstanding(completed.output, input);
        if (issues.length) throw new HttpError(422, "source_understanding_invalid", issues[0]);
      }
      const id = `understanding:${source.id}:g${generation}`;
      // With the input, the stored audit is the control plane's own reading of
      // the delivered anchors rather than the run's self-report of them.
      const output = completed ? projectSourceUnderstandingOutput(completed.output, input) : null;
      // A notice, never a gate: it is recorded against a delivered package and
      // can refuse nothing. The targets it compares against have no observed
      // real-world distribution yet, which is exactly why it does not block.
      const omission = sourceOmissionRecord(output, completed?.output, input);
      const run = completed ? { id: completed.runId, sessionId: completed.sessionId, dispatchId: completed.dispatchId } : null;
      const units = input?.units ?? [];
      const cited = new Set(output ? [...Object.values(output.slots).flatMap(slot => slot.evidence ?? []), ...output.claims.flatMap(claim => claim.evidence), ...output.methods.flatMap(method => method.evidence)].map(anchor => anchor.unitId) : []);
      const links = output ? [
        ...Object.entries(output.slots).filter(([, slot]) => slot.state === "known").map(([key, slot]) => ({ id: `${id}:slot:${key}`, evidence: slot.evidence })),
        ...output.claims.map(claim => ({ id: `${id}:claim:${claim.id}`, evidence: claim.evidence })),
        ...output.methods.map(method => ({ id: `method:${source.id}:g${generation}:${method.id}`, evidence: method.evidence })),
      ] : [];
      const publishedUnits = units.map(unit => ({ ...unit, status: cited.has(unit.id) ? "extracted" : unit.status,
        itemIds: links.filter(link => link.evidence.some(anchor => anchor.unitId === unit.id)).map(link => link.id) }));
      const records = publishedUnits.map(unit => ({ kind: "source-unit", id: unit.id,
        payload: { recordType: "source-unit", sourceId: source.id, generation, unit, status: "indexed", provenance: [{ type: "source", id: source.id }] } }));
      if (output) {
        records.push({ kind: "knowledge", id, payload: { recordType: "source-understanding", sourceId: source.id, generation,
          status: "current", output, run, usage: completed.usage ?? null, ...(completed.verification === "unverified" ? { verification: "unverified" } : {}),
          units: publishedUnits.filter(unit => cited.has(unit.id)).map(({ text: _text, ...unit }) => unit) } });
        for (const method of output.methods) records.push({ kind: "method", id: `method:${source.id}:g${generation}:${method.id}`,
          payload: { recordType: "source-method", sourceId: source.id, generation, status: "draft", method, run } });
      }
      await insertSourceRecords(client, job.userId, job.projectId, records);
      const parserCoverage = isSkip ? null : source.payload.analysis.parserCoverage;
      const coverage = parserCoverage ? { ...parserCoverage, omissionRate: omission.omissionRate } : null;
      const status = coverage?.failed > 0 ? "needs_attention" : "complete";
      hasOmission=Number(omission.omissionRate??0)>0 || Number(coverage?.failed??0)>0;
      const at = this.now().toISOString();
      // Where the text was written out: handed in, or what the record already says for this generation.
      const copy = isSkip ? null : artifactPath ?? readCopyOf(source);
      // The audit verdict belongs to the understanding contract; carry through
      // whatever it declared instead of restating a fixed "not run" here.
      const payload = { ...source.payload, status, currentUnderstandingId: output ? id : null, coverage,
        omissionAudit: omission.audit, omissionNotice: omission.notice,
        // What became of the understanding, for a depth that asks for one: a fact beside the document's state, never part of it.
        understanding: deep ? { generation, state: output ? "understood" : "failed",
          ...(output ? {} : { code: text(understandingError, "understanding error code", 100) }), at } : null,
        original: original ? { generation, code: original, at } : null,
        // Nothing was read for this generation: what an earlier one captured is not this one's to carry.
        analysis: isSkip ? { generation, phase: "skipped", run: null }
          : { ...(source.payload.analysis ?? {}), generation, phase: output ? "understood" : "indexed", run: run ? { ...source.payload.analysis?.run, ...run } : null },
        outputs: { summary: output?.summary ?? (original ? "Kept as an original; no text was read." : isSkip ? "Skipped by the selected analysis depth." : parsed.summary),
          facts: output?.claims.length ?? 0, methods: output?.methods.length ?? 0,
          ...(copy ? { artifactPath: sourcePath(copy) } : {}) },
        extractor: isSkip ? null : parsed.extractor, error: null, updatedAt: at };
      const updated = await this.documents.put(job.userId, "source", source.id, payload, { expectedRevision: source.revision, projectId: source.projectId, transactionClient: client });
      return { sourceId: source.id, sourceRevision: updated.revision, status, understandingId: output ? id : null,
        ...(original ? { original } : {}), ...(deep && !output ? { understandingError } : {}) };
    }, false, true);
    // `withSourceLease(..., finish)` hands back the finished job, and what the publication returned is its `result`: the revision was read
    // off the job itself, where it is never, so no signal of either kind was ever recorded from here (review D-E18).
    const publication=published?.result;
    // Only a revision with something missing from it is a signal. A clean one used to be recorded as `availability`, which the growth
    // loop reads as new data and, once five accounts had one, turns into an opportunity for this module: a success counted as a lead.
    if(publication?.sourceRevision&&hasOmission){try{await this.evolutionSignals?.record({userId:job.userId,projectId:job.projectId,eventId:`source:${publication.sourceId}:${publication.sourceRevision}`,moduleId:"sources",kind:"source-omission",capability:"source-understanding",operation:"extract",dataShape:"text",version:publication.sourceRevision});}catch{/* publication remains complete */}}
    return published;
  }

  /**
   * What the current generation of a source was understood to say, with its page map: the pages of the text the
   * understanding's anchors are offsets into, so a claim can say 「第 5 页」. The map is null when the parse returned none
   * (a plain text file has no pages) or a map the capture does not vouch for.
   * @param {string} userId @param {string} sourceId
   */
  async getUnderstanding(userId, sourceId) {
    const source = await this.requireSource(userId, sourceId);
    const row = source.payload.currentUnderstandingId ? await this.documents.get(userId, "knowledge", source.payload.currentUnderstandingId) : null;
    const current = row?.projectId === source.projectId && row.payload.sourceId === sourceId && row.payload.generation === source.payload.generation
      ? projectSourceDerivedRecord(await this.hydrateUnderstanding(userId, row)) : null;
    const pageMap = current && this.documents.database ? await this.loadPageMap(userId, source).catch(() => null) : null;
    return { sourceId, generation: source.payload.generation, depth: source.payload.depth, status: source.payload.status, current,
      pageMap: pageMap?.length ? pageMap.map(({ page, start, end }) => ({ page, start, end })) : null };
  }

  async hydrateUnderstanding(userId, row) {
    const ids = row.payload.units.map(unit => unit.id);
    if (!ids.length) return row;
    const result = await this.documents.database.query(`SELECT payload->'unit' AS unit FROM evimed_product.documents
      WHERE user_id=$1 AND project_id=$2 AND kind='source-unit' AND id=ANY($3::text[]) AND deleted_at IS NULL
      AND payload->>'sourceId'=$4 AND payload->>'generation'=$5`, [userId, row.projectId, ids, row.payload.sourceId, String(row.payload.generation)]);
    if (result.rows.length !== ids.length) throw new HttpError(409, "source_capture_invalid", "Understanding source anchors are unavailable.");
    const byId = new Map(result.rows.map(item => [item.unit.id, item.unit]));
    return { ...row, payload: { ...row.payload, units: ids.map(id => byId.get(id)) } };
  }

  async understandingHistory(userId, sourceId, { limit = 20, cursor = null } = {}) {
    const source = await this.requireSource(userId, sourceId);
    const page = await this.documents.list(userId, "knowledge", { projectId: source.projectId, limit: Math.min(limit, 20), cursor,
      filter: { recordType: "source-understanding", sourceId } });
    // A bounded page never silently drops anchors or part of an understanding.
    // The cursor resumes from the last complete record returned.
    const items = [];
    let bytes = 0;
    let last = null;
    for (const row of page.items) {
      const item = projectSourceDerivedRecord(await this.hydrateUnderstanding(userId, row));
      const size = Buffer.byteLength(JSON.stringify(item));
      if (items.length && bytes + size > 2 * 1024 * 1024) return { items,
        nextCursor: Buffer.from(JSON.stringify([last.createdAt, last.id])).toString("base64url") };
      items.push(item); bytes += size; last = row;
    }
    return { items, nextCursor: page.nextCursor };
  }

  /** @param {string} userId @param {string} sourceId @param {Record<string,any>} input */
  async override(userId, sourceId, input) {
    const current = await this.requireSource(userId, sourceId);
    if (input.expectedRevision !== current.revision) throw new HttpError(409, "source_revision_conflict", "The source changed; reload before overriding it.");
    const docType = text(input.docType, "document type", 80);
    const depth = text(input.depth, "source depth", 32);
    if (!SOURCE_CHOICE_TYPES.includes(docType) || !SOURCE_DEPTHS.includes(depth)) throw new HttpError(400, "source_override_invalid", "Source type or depth is invalid.");
    const reason = text(input.reason, "override reason", 1000);
    const updated = await this.documents.put(userId, "source", sourceId, {
      ...current.payload, docType, depth, status: "queued", generation: (Number(current.payload.generation) || 1) + 1,
      ...retiredSourceRun(current.payload),
      reasons: [`User override: ${reason}`, ...current.payload.reasons].slice(0, 20),
      override: { docType, depth, reason, at: this.now().toISOString() },
      updatedAt: this.now().toISOString(),
    }, { expectedRevision: current.revision, projectId: current.projectId });
    await this.enqueue(updated, userId);
    if (this.documents.database) await this.enqueueRunCancellations(userId, updated);
    return updated;
  }

  /** @param {string} userId @param {string} sourceId @param {{expectedRevision:number}} input */
  async markMissing(userId, sourceId, input) {
    const current = await this.requireSource(userId, sourceId);
    if (input.expectedRevision !== current.revision) throw new HttpError(409, "source_revision_conflict", "The source changed; reload before updating it.");
    const at = this.now().toISOString();
    return this.documents.put(userId, "source", sourceId, {
      ...current.payload, status: "missing", generation: (Number(current.payload.generation) || 1) + 1,
      ...retiredSourceRun(current.payload),
      missingAt: at, updatedAt: at,
    }, { expectedRevision: current.revision, projectId: current.projectId });
  }

  /** Worker transition guarded by the user-visible processing generation.
   * @param {string} userId @param {string} sourceId @param {{generation:number,job?:any}} input */
  async beginIngestion(userId, sourceId, input) {
    return this.mutateIngestion(userId, sourceId, input.job, current => {
      if (input.generation !== current.payload.generation) throw new HttpError(409, "source_generation_stale", "A newer source analysis superseded this job.");
      // Being read, or read and waiting for its understanding: the job goes on from where the record is.
      if (current.payload.status === "parsing" || understandingPending(current.payload)) return current.payload;
      if (!["queued", "failed"].includes(current.payload.status)) throw new HttpError(409, "source_state_conflict", "This source is not ready for processing.");
      return {
        ...current.payload, status: "parsing", error: null, updatedAt: this.now().toISOString(),
      };
    });
  }

  /** @param {string} userId @param {string} sourceId @param {{expectedRevision:number,generation?:number,code:string,message?:string,job?:any}} input */
  async recordFailure(userId, sourceId, input) {
    return this.mutateIngestion(userId, sourceId, input.job, current => {
      if (current.payload.status !== "parsing") throw new HttpError(409, "source_state_conflict", "The source is no longer being parsed.");
      if (input.generation != null) {
        if (input.generation !== current.payload.generation) throw new HttpError(409, "source_generation_stale", "A newer source analysis superseded this failure.");
      } else if (input.expectedRevision !== current.revision) {
        throw new HttpError(409, "source_revision_conflict", "A newer source analysis superseded this failure.");
      }
      return {
        ...current.payload,
        status: "failed",
        error: { code: text(input.code, "source error code", 100), message: String(input.message ?? "Source analysis failed.").slice(0, 500) },
        updatedAt: this.now().toISOString(),
      };
    });
  }

  /**
   * One page of a project's documents — or of the documents the account made available to every project
   * (`shared`) — newest first, with what the knowledge base page asks of the server:
   *
   * - `state`: what the page says about a document (`SOURCE_STATES`); `status`: the pipeline's own word. One or the other.
   * - `kind`: the chip a document is counted under (`SOURCE_KINDS`); `q`: a search over the document's title, the title
   *   the parser read, its authors, the first line of what it says and its file name. Both run in the database, so a
   *   library of five hundred documents is searched as a whole, never as its first fifty.
   * - `cursor` / `limit`: the product store's page (`ProductDocuments.list`), so a page can ask for the next.
   *
   * What comes back carries `counts` — how many documents fall under each chip, for the whole scope and the search, not
   * for the page and not for the chosen chip — so the chips are an inventory that does not move as one is chosen.
   * Without a database (`status` or `familyId` asked, or none is configured) it is the plain list and has no counts.
   * `bodyShas` are the documents the knowledge-base index matched the search in, beside what the document is called and says.
   *
   * `all` is every document of the account once: one row per file hash, however many projects hold the bytes (the record's
   * own source stands for it while it lives, else the newest), each with `holders` (the ordinary projects that hold the file,
   * by id), `libraryProjects` (what its library record says — `"all"`, a list of project ids, or null for no record) and
   * `appliesTo` (`"all"`, or every project it is read in). With a `projectId` it is the documents that apply to that project,
   * each marked `viaLibrary` when the project does not hold the file itself.
   * @param {string} userId @param {{projectId?:string|null,shared?:boolean,all?:boolean,status?:string|null,state?:string|null,kind?:string|null,q?:string|null,bodyShas?:string[],familyId?:string|null,limit?:number,cursor?:string|null}} options
   */
  async list(userId, { projectId = null, shared = false, all = false, status = null, state = null, kind = null, q = null, bodyShas = [], familyId = null, limit = 50, cursor = null }) {
    const wantsState = state != null && state !== "";
    const wantsStatus = (status != null && status !== "") || (familyId != null && familyId !== "");
    if (wantsState) {
      if (!SOURCE_STATES.includes(String(state))) throw new HttpError(400, "source_payload_invalid", "source state is invalid.");
      if (wantsStatus) throw new HttpError(400, "source_payload_invalid", "A source list filters by state or by status, not both.");
    }
    const wantsKind = kind != null && kind !== "";
    if (wantsKind && !SOURCE_KINDS.some((entry) => entry.id === kind)) throw new HttpError(400, "source_payload_invalid", "source kind is invalid.");
    const needle = q == null ? "" : String(q).trim();
    if (needle.length > 200) throw new HttpError(400, "source_payload_invalid", "The search is too long.");
    if (shared && wantsStatus) throw new HttpError(400, "source_payload_invalid", "The shared documents are not filtered by status.");
    const selectedStatus = status == null || status === "" ? null : text(status, "source status", 40);
    const selectedFamily = familyId == null || familyId === "" ? null : text(familyId, "family id", 80);
    if (!wantsStatus || all) {
      if (!shared && !all) text(projectId, "project id", 160);
      if (all && projectId != null) text(projectId, "project id", 160);
      const bodies = [...new Set((Array.isArray(bodyShas) ? bodyShas : []).filter((sha) => typeof sha === "string" && /^[a-f0-9]{64}$/.test(sha)))].slice(0, 500);
      return this.listPage(userId, { projectId, shared, all, status: selectedStatus, familyId: selectedFamily, state: wantsState ? String(state) : null, kind: wantsKind ? String(kind) : null, q: needle, bodyShas: needle ? bodies : [], limit, cursor });
    }
    const page = await this.documents.list(userId, "source", {
      projectId: text(projectId, "project id", 160), limit, cursor,
      filter: { ...(selectedStatus ? { status: selectedStatus } : {}), ...(selectedFamily ? { familyId: selectedFamily } : {}) },
    });
    return selectedFamily ? page : { ...page, items: page.items.filter(row => row.payload.publication?.current !== false) };
  }

  /**
   * The database half of `list`: the scope (a project's sources, or one source per document the account library holds),
   * the filters as predicates over the record, the page with its cursor and the chip counts.
   * @param {string} userId @param {{projectId:string|null,shared:boolean,all?:boolean,status?:string|null,familyId?:string|null,state:string|null,kind:string|null,q:string,bodyShas?:string[],limit:number,cursor:string|null}} options
   */
  async listPage(userId, { projectId, shared, all = false, status = null, familyId = null, state, kind, q, bodyShas = [], limit, cursor }) {
    const database = this.documents.database;
    if (!database) throw new HttpError(503, "source_state_unavailable", "Listing sources requires durable shared storage.");
    const bounded = productInteger(limit, 1, 100);
    let after = null;
    if (cursor) {
      try {
        if (cursor.length > 1024) throw new Error("cursor too long");
        after = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
        if (!Array.isArray(after) || after.length !== 2 || typeof after[0] !== "string" || !Number.isFinite(Date.parse(after[0]))
          || typeof after[1] !== "string" || !after[1]) throw new Error("cursor shape");
      } catch { throw new HttpError(400, "product_cursor_invalid", "Invalid page cursor."); }
    }
    await migrateProductStore(database);
    // Placeholders are numbered as they are used, so a query never carries a value it does not read. Every other piece of
    // SQL is a literal this module wrote; nothing in it is built from a request.
    /** @param {boolean} withKind */
    const shape = (withKind) => {
      /** @type {any[]} */
      const values = [];
      const bind = (/** @type {any} */ value) => { values.push(value); return `$${values.length}`; };
      const user = bind(userId);
      // The shared scope is one source per document the account library holds: the one the entry was added from while it
      // lives, else any other project's copy of the same bytes.
      // The `all` scope is one source per document too, but over every current document the account holds (a project's, or
      // personal storage's), the record's own source standing for it while it lives, else the newest. A document with no
      // fingerprint is its own group.
      const from = shared
        ? `(SELECT DISTINCT ON (s.payload->'fingerprint'->>'sha256') s.* FROM evimed_product.documents s
            JOIN evimed_product.documents l ON l.user_id=s.user_id AND l.kind='preferences' AND l.deleted_at IS NULL
              AND l.id='library:'||(s.payload->'fingerprint'->>'sha256') AND l.payload->>'recordType'='library-item'
            WHERE s.user_id=${user} AND s.kind='source' AND s.deleted_at IS NULL
            ORDER BY s.payload->'fingerprint'->>'sha256', (s.id=l.payload->>'sourceId') DESC, s.created_at DESC, s.id DESC) d`
        : all
          ? `(SELECT DISTINCT ON (coalesce(s.payload->'fingerprint'->>'sha256', s.id)) s.* FROM evimed_product.documents s
              LEFT JOIN evimed_product.documents l ON l.user_id=s.user_id AND l.kind='preferences' AND l.deleted_at IS NULL
                AND l.id='library:'||(s.payload->'fingerprint'->>'sha256') AND l.payload->>'recordType'='library-item'
              WHERE s.user_id=${user} AND s.kind='source' AND s.deleted_at IS NULL AND ${ownedSourceProjectSql('s', this.measurementAccounts.includes(userId))}
                AND coalesce(s.payload->'publication'->>'current','true') <> 'false'
              ORDER BY coalesce(s.payload->'fingerprint'->>'sha256', s.id), (s.id=l.payload->>'sourceId') DESC, s.created_at DESC, s.id DESC) d`
          : "evimed_product.documents d";
      const where = [shared || all ? "TRUE" : "coalesce(d.payload->'publication'->>'current','true') <> 'false'", shared || all ? "TRUE" : `d.user_id=${user} AND d.kind='source' AND d.deleted_at IS NULL AND d.project_id=${bind(projectId)}`];
      // The documents that apply to one project: it holds the file, or its record says "all" (or has no `projects`, which is
      // what a record written before the field meant) or names it.
      if (all && projectId) {
        const project = bind(projectId);
        where.push(`(d.project_id=${project} OR EXISTS (SELECT 1 FROM evimed_product.documents h WHERE h.user_id=d.user_id AND h.kind='source'
            AND h.deleted_at IS NULL AND h.project_id=${project} AND coalesce(h.payload->'publication'->>'current','true') <> 'false'
            AND h.payload->'fingerprint'->>'sha256'=d.payload->'fingerprint'->>'sha256')
          OR EXISTS (SELECT 1 FROM evimed_product.documents l WHERE l.user_id=d.user_id AND l.kind='preferences' AND l.deleted_at IS NULL
            AND l.id='library:'||(d.payload->'fingerprint'->>'sha256') AND l.payload->>'recordType'='library-item'
            AND (NOT (l.payload ? 'projects') OR l.payload->'projects'='"all"'::jsonb
              OR (jsonb_typeof(l.payload->'projects')='array' AND l.payload->'projects' ? ${project}))))`);
      }
      if (status) where.push(`d.payload->>'status'=${bind(status)}`);
      if (familyId) where.push(`d.payload->>'familyId'=${bind(familyId)}`);
      if (state) where.push(SOURCE_STATE_SQL[state]);
      if (q) where.push(`(${searchSql(bind(q), bodyShas.length ? bind(bodyShas) : null)})`);
      if (withKind && kind) where.push(`${KIND_SQL}=${bind(kind)}`);
      return { values, bind, from, where };
    };
    const counting = shape(false);
    const counted = await database.query(`SELECT ${KIND_SQL} AS kind, count(*)::int AS n FROM ${counting.from} WHERE ${counting.where.join(" AND ")} GROUP BY 1`, counting.values);
    const counts = Object.fromEntries([["all", 0], ...SOURCE_KINDS.map((entry) => [entry.id, 0])]);
    for (const row of counted.rows) { counts[row.kind] = (counts[row.kind] ?? 0) + row.n; counts.all += row.n; }
    const paging = shape(true);
    const afterSql = after ? ` AND (d.created_at,d.id)<(${paging.bind(after[0])}::timestamptz,${paging.bind(after[1])}::text)` : "";
    const result = await database.query(`SELECT d.*, EXISTS (SELECT 1 FROM evimed_product.documents l WHERE l.user_id=d.user_id AND l.kind='preferences'
        AND l.deleted_at IS NULL AND l.id='library:'||(d.payload->'fingerprint'->>'sha256') AND l.payload->>'recordType'='library-item') AS shared
      FROM ${paging.from} WHERE ${paging.where.join(" AND ")}${afterSql}
      ORDER BY d.created_at DESC, d.id DESC LIMIT ${paging.bind(bounded + 1)}`, paging.values);
    let items = result.rows.slice(0, bounded).map((row) => ({ ...sourceRecord(row), shared: row.shared }));
    if (all) items = await this.withApplicability(userId, items, projectId);
    const last = items.at(-1);
    return { items, counts, nextCursor: result.rows.length > bounded && last
      ? Buffer.from(JSON.stringify([last.createdAt, last.id])).toString("base64url") : null };
  }

  /**
   * What each document of an `all` page says of where it applies (`list`): the ordinary projects holding its bytes, what its
   * library record says, and what that makes of it. Two reads for the whole page, keyed by file hash, after one that says which of
   * the items are the account's own: the answer is made from the account's own rows (their project, their bytes), never from the
   * item a caller holds, and an item that is not the account's gets no answer (`holders: []`, `appliesTo: []`).
   * @param {string} userId @param {any[]} items @param {string | null} [projectId] the project the page was asked for, when it was
   */
  async withApplicability(userId, items, projectId = null) {
    const database = this.documents.database;
    /** @type {Map<string, { projectId: string, sha: string | null }>} */
    const owned = new Map();
    if (!database) {
      for (const item of items) {
        const own = await this.#owned(userId, item);
        if (own) owned.set(own.id, { projectId: own.projectId, sha: null });
      }
    } else {
      const ids = [...new Set(items.map((item) => item?.id).filter((id) => typeof id === "string"))];
      if (ids.length) {
        for (const row of (await database.query(`SELECT id, project_id, payload->'fingerprint'->>'sha256' AS sha FROM evimed_product.documents
            WHERE user_id=$1 AND kind='source' AND deleted_at IS NULL AND id=ANY($2::text[])`, [userId, ids])).rows) {
          owned.set(row.id, { projectId: row.project_id, sha: row.sha ?? null });
        }
      }
    }
    const shas = [...new Set([...owned.values()].map((entry) => entry.sha).filter((sha) => typeof sha === "string" && sha))];
    /** @type {Map<string, string[]>} */
    const held = new Map();
    /** @type {Map<string, any>} */
    const records = new Map();
    if (shas.length) {
      for (const row of (await database.query(`SELECT h.payload->'fingerprint'->>'sha256' AS sha, array_agg(DISTINCT h.project_id) AS projects
          FROM evimed_product.documents h WHERE h.user_id=$1 AND h.kind='source' AND h.deleted_at IS NULL
            AND coalesce(h.payload->'publication'->>'current','true') <> 'false' AND ${ownedSourceProjectSql('h', this.measurementAccounts.includes(userId))}
            AND h.payload->'fingerprint'->>'sha256'=ANY($2::text[]) GROUP BY 1`, [userId, shas])).rows) held.set(row.sha, row.projects);
      for (const row of (await database.query(`SELECT l.id, l.payload FROM evimed_product.documents l WHERE l.user_id=$1 AND l.kind='preferences'
          AND l.deleted_at IS NULL AND l.payload->>'recordType'='library-item' AND l.id=ANY($2::text[])`,
      [userId, shas.map((sha) => `library:${sha}`)])).rows) records.set(String(row.id).slice("library:".length), row.payload);
    }
    return items.map((item) => {
      const own = owned.get(item?.id);
      if (!own) return { ...item, holders: [], libraryProjects: null, appliesTo: [] };
      const holders = ordinaryHolderProjects((own.sha ? held.get(own.sha) : null) ?? [own.projectId]);
      const record = own.sha ? records.get(own.sha) ?? null : null;
      return { ...item, holders, libraryProjects: record ? libraryRecordProjects(record) : null,
        appliesTo: effectiveProjects({ holders, record }),
        ...(projectId ? { viaLibrary: !holders.includes(projectId) } : {}) };
    });
  }

  /**
   * One page of a project's sources in one page state, newest first. Kept for the callers that ask by state alone
   * (`kb_search`'s readiness check); the page uses `list`.
   * @param {string} userId @param {{projectId:string,state:string,limit?:number,cursor?:string|null}} options
   */
  async listByState(userId, { projectId, state, limit = 50, cursor = null }) {
    const { items, nextCursor } = await this.listPage(userId, { projectId, shared: false, state, kind: null, q: "", limit, cursor });
    return { items, nextCursor };
  }

  /** The version chain a source belongs to: same project, same connector, same
   * path, newest version first. `familyId` and `version` were written on every
   * source since intake shipped; this is the read path that makes them visible.
   * @param {string} userId @param {string} sourceId @param {{limit?:number,familyId?:string|null}} options */
  async family(userId, sourceId, { limit = 50, familyId: requestedFamily = null } = {}) {
    const source = await this.requireSource(userId, sourceId);
    const bindings = sourcePublicationBindings(source);
    const familyId = requestedFamily ?? source.payload.familyId;
    if (requestedFamily && !bindings[requestedFamily]) throw new HttpError(404, "source_family_not_found", "The source does not belong to that document family.");
    if (!familyId) return { sourceId, familyId: null, currentVersion: null, items: [], nextCursor: null };
    const bounded = Math.min(Math.max(Number(limit) || 50, 1), 100);
    if (!this.documents.database) {
      const page = await this.documents.list(userId, "source", { projectId: source.projectId, filter: { familyId }, limit: bounded });
      const items = [...page.items].sort((a, b) => Number(b.payload.version) - Number(a.payload.version));
      return { sourceId, familyId, currentVersion: Math.max(0, ...items.map(row => Number(row.payload.version) || 0)), items, nextCursor: page.nextCursor };
    }
    const history = await this.documents.database.query(`WITH snapshots AS (
      SELECT r.*,d.project_id,d.created_at,d.updated_at,d.payload AS live_payload,
        CASE WHEN r.payload->'publication'->'bindings' ? $3 THEN r.payload->'publication'->'bindings'->$3
          WHEN r.payload->>'familyId'=$3 AND (r.payload ? 'logicalPath' OR jsonb_array_length(r.payload->'paths')=1)
            THEN jsonb_build_object('current',coalesce(r.payload->'publication'->>'current','true') <> 'false',
              'publicationRevision',coalesce(r.payload->'version','1'::jsonb)) END AS binding
      FROM evimed_product.revisions r JOIN evimed_product.documents d
        ON d.user_id=r.user_id AND d.kind=r.kind AND d.id=r.id
      WHERE r.user_id=$1 AND r.kind='source' AND d.project_id=$2 AND d.deleted_at IS NULL AND r.deleted_at IS NULL
        AND (r.payload->'publication'->'bindings' ? $3 OR r.payload->>'familyId'=$3)
    ), occurrences AS (
      SELECT DISTINCT ON (id,(binding->>'publicationRevision')::bigint) *,
        min(recorded_at) OVER (PARTITION BY id,(binding->>'publicationRevision')::bigint) AS published_at
      FROM snapshots WHERE binding->>'current'='true'
      ORDER BY id,(binding->>'publicationRevision')::bigint,revision DESC
    ) SELECT * FROM occurrences ORDER BY (binding->>'publicationRevision')::bigint DESC,id LIMIT $4`,
    [userId, source.projectId, familyId, bounded]);
    const occurrences = new Map();
    let currentVersion = 0;
    for (const row of history.rows) {
      const binding = sourcePublicationBindings({ payload: row.payload })[familyId];
      if (!binding || !binding.current) continue;
      const version = Number(binding.publicationRevision) || 1;
      const key = `${row.id}:${version}`;
      if (occurrences.has(key)) continue;
      const live = { id: row.id, userId, projectId: row.project_id, kind: "source", payload: row.live_payload,
        createdAt: productTime(row.published_at), updatedAt: productTime(row.updated_at), deletedAt: null };
      const liveBinding = sourcePublicationBindings(live)[familyId];
      const current = liveBinding?.current && Number(liveBinding.publicationRevision) === version;
      if (current) currentVersion = Math.max(currentVersion, version);
      occurrences.set(key, { ...live, payload: { ...row.payload, familyId, version,
        publication: { ...row.payload.publication, current: Boolean(current) } }, revision: row.revision });
    }
    const items = [...occurrences.values()].sort((a, b) => Number(b.payload.version) - Number(a.payload.version)).slice(0, bounded);
    return { sourceId, familyId, currentVersion: currentVersion || null, items, nextCursor: null };
  }

  /** @param {string} userId @param {string} sourceId */
  async get(userId, sourceId, options = {}) { return this.requireSource(userId, sourceId, options); }

  /**
   * The account's own live record of a source, read under the account — never the object a caller holds. The scope helpers below
   * answer from this record's project and bytes: project ids repeat across accounts (every account has a "default"), so a document
   * is not this account's because its `projectId` looks right, and a document whose owner cannot be shown is nobody's.
   * @param {string} userId @param {{ id?: unknown } | null | undefined} source
   * @returns {Promise<any | null>}
   */
  async #owned(userId, source) {
    if (typeof userId !== "string" || !userId || typeof source?.id !== "string" || !/^src_[a-f0-9]{32}$/.test(source.id)) return null;
    const record = await this.documents.get(userId, "source", source.id);
    return record && record.kind === "source" && !record.deletedAt ? record : null;
  }

  /**
   * What the account library says of this document's bytes: `{ record: false }` where it holds none, else `{ record: true,
   * projects }` — `"all"` or the list of project ids (`libraryScope.mjs`). Null where there is nothing to look up: no durable
   * store, no fingerprint, or a document that is not this account's own (nothing of another account's library is answered).
   * What a list query answers per row (`shared`, `libraryProjects`) and a single read did not, so the reader page could not tell
   * 「所有项目可用」 from 「仅本项目」.
   * @param {string} userId @param {{ id?: unknown }} source
   * @returns {Promise<{ record: false } | { record: true, projects: "all" | string[] } | null>}
   */
  async libraryApplicability(userId, source) {
    const database = this.documents.database;
    const own = await this.#owned(userId, source);
    const sha256 = own?.payload?.fingerprint?.sha256;
    if (!database || typeof sha256 !== "string" || !sha256) return null;
    const result = await database.query(`SELECT l.payload FROM evimed_product.documents l WHERE l.user_id=$1 AND l.kind='preferences'
        AND l.deleted_at IS NULL AND l.id='library:'||$2::text AND l.payload->>'recordType'='library-item'`, [userId, sha256]);
    return result.rows[0] ? { record: true, projects: libraryRecordProjects(result.rows[0].payload) } : { record: false };
  }

  /**
   * Whether a document applies to a project — the one check every scope asks (`libraryScope.mjs`): the project holds it, or its
   * library record says "all" (or has no `projects`) or names the project. The document is read again under the account first:
   * what answers is the account's own record of it, and one that is not the account's, is gone, or cannot be read as the account's
   * applies to nothing. The caller's object is only a name for the document.
   * @param {string} userId @param {{ id?: unknown }} source @param {string} projectId
   */
  async appliesTo(userId, source, projectId) {
    if (typeof projectId !== "string" || !projectId) return false;
    const own = await this.#owned(userId, source);
    if (!own) return false;
    if (own.projectId === projectId) return true;
    const database = this.documents.database;
    const sha256 = own.payload?.fingerprint?.sha256;
    if (!database || typeof sha256 !== "string" || !sha256) return false;
    const result = await database.query(`SELECT l.payload FROM evimed_product.documents l WHERE l.user_id=$1 AND l.kind='preferences'
        AND l.deleted_at IS NULL AND l.id='library:'||$2::text AND l.payload->>'recordType'='library-item'`, [userId, sha256]);
    return result.rows[0] ? libraryRecordCovers(result.rows[0].payload, projectId) : false;
  }

  // ---------------------------------------------------------------------------
  // Synced folders. A folder the researcher named is the unit of sync; nothing
  // here ever walks a drive the researcher did not register.
  // ---------------------------------------------------------------------------

  /** @param {string} userId @param {Record<string,any>} input */
  async registerFolder(userId, input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "source_folder_invalid", "Folder registration is invalid.");
    const projectId = text(input.projectId, "project id", 160);
    const connectorType = text(input.connectorType ?? "openlist", "connector type", 32);
    if (!FOLDER_CONNECTOR_TYPES.includes(connectorType)) throw new HttpError(400, "source_folder_invalid", "This connector cannot be synced as a folder.");
    const remotePath = folderPath(input.path);
    const id = `srcdir_${digest(`${projectId}\0${connectorType}\0${remotePath}`).slice(0, 32)}`;
    const at = this.now().toISOString();
    const existing = await this.documents.get(userId, "preferences", id);
    if (existing) {
      const folder = this.requireFolderShape(existing, projectId);
      const active = folder.payload.status === "active" ? folder
        : await this.documents.put(userId, "preferences", id, resumedFolderPayload(folder.payload, at),
          { expectedRevision: folder.revision, projectId });
      return { folder: active, created: false, job: await this.enqueueFolderSync(userId, active) };
    }
    const folder = await this.documents.put(userId, "preferences", id, {
      recordType: "source-folder",
      schemaVersion: 1,
      connector: { type: connectorType, id: remotePath },
      status: "active",
      // Sub-directories are not walked. Each folder a researcher wants synced is
      // registered by name, so no registration ever widens itself.
      recursive: false,
      // `run` is the monotonic sync attempt this folder is waiting for and names
      // the queued job; `page` is where the next run resumes. A run that did
      // work advances `run`, and so does becoming active again, so a job
      // identity a worker already retired is never recomputed.
      sync: { run: 1, page: 1 },
      entries: {},
      lastSync: null,
      createdAt: at,
      updatedAt: at,
    }, { expectedRevision: 0, projectId });
    return { folder, created: true, job: await this.enqueueFolderSync(userId, folder) };
  }

  /** @param {any} row @param {string|null} projectId */
  requireFolderShape(row, projectId = null) {
    if (!row || row.payload?.recordType !== "source-folder") throw new HttpError(404, "source_folder_not_found", "The synced folder is unavailable.");
    if (projectId != null && row.projectId !== projectId) throw new HttpError(409, "source_folder_conflict", "The synced folder belongs to another project.");
    return row;
  }

  /** @param {string} userId @param {string} folderId */
  async getFolder(userId, folderId) {
    return this.requireFolderShape(await this.documents.get(userId, "preferences", text(folderId, "folder id", 200)));
  }

  /** @param {string} userId @param {{projectId:string,limit?:number,cursor?:string|null}} options */
  async listFolders(userId, { projectId, limit = 50, cursor = null }) {
    return this.documents.list(userId, "preferences", { projectId: text(projectId, "project id", 160), limit, cursor,
      filter: { recordType: "source-folder" } });
  }

  /** @param {string} userId @param {string} folderId @param {{expectedRevision:number,status:string}} input */
  async setFolderStatus(userId, folderId, input) {
    const folder = await this.getFolder(userId, folderId);
    if (input.expectedRevision !== folder.revision) throw new HttpError(409, "source_folder_conflict", "The folder changed; reload before updating it.");
    const status = text(input.status, "folder status", 32);
    if (!FOLDER_STATUSES.includes(status)) throw new HttpError(400, "source_folder_invalid", "The folder status is invalid.");
    const at = this.now().toISOString();
    const resuming = status === "active" && folder.payload.status !== "active";
    const updated = await this.documents.put(userId, "preferences", folder.id,
      resuming ? resumedFolderPayload(folder.payload, at) : { ...folder.payload, status, updatedAt: at },
      { expectedRevision: folder.revision, projectId: folder.projectId });
    return { folder: updated, job: status === "active" ? await this.enqueueFolderSync(userId, updated) : null };
  }

  /** @param {string} userId @param {string} folderId @param {{expectedRevision:number}} input */
  async syncFolder(userId, folderId, input) {
    const folder = await this.getFolder(userId, folderId);
    if (input.expectedRevision !== folder.revision) throw new HttpError(409, "source_folder_conflict", "The folder changed; reload before syncing it.");
    if (folder.payload.status !== "active") throw new HttpError(409, "source_folder_conflict", "This folder is not being synced.");
    return { folder, job: await this.enqueueFolderSync(userId, folder) };
  }

  /** @param {string} userId @param {any} folder @param {any} transactionClient */
  async enqueueFolderSync(userId, folder, transactionClient = null) {
    const { run, page } = folderSyncState(folder.payload);
    const reader = transactionClient ?? this.documents.database;
    const account = reader
      ? await reader.query("SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1", [userId]) : null;
    return this.jobs.enqueue(userId, "ingest", {
      action: "source-folder-sync", folderId: folder.id, run, page,
      ...(account?.rows[0]?.generation ? { accountCreatedAt: account.rows[0].generation } : {}),
    }, { idempotencyKey: `source-folder-sync:${folder.id}:${run}`, projectId: folder.projectId, rearmFailed: true, transactionClient });
  }

  /** Walk one registered folder, compare each entry's provider hash against what
   * the folder already tracks, register what is new or changed, and record what
   * was seen. Bounded per run; a folder larger than one run continues on a
   * follow-up job rather than holding a lease open.
   *
   * What the job lease fences is the folder record and its continuation, not the
   * registrations: a run that loses its lease has already written the source
   * manifests and ingest jobs for the entries it reached. That is safe rather
   * than tidy, and it is safe for a stated reason — a source id is the digest of
   * its project and content and its ingest job is keyed by source and
   * generation, so re-registering the same bytes returns the same source and the
   * same job. The fenced folder record is what makes the replay observe them
   * again instead of losing them. @param {any} job */
  async consumeFolderSync(job) {
    if (job.kind !== "ingest" || job.payload?.action !== "source-folder-sync") throw new HttpError(400, "source_job_invalid", "Invalid folder sync job identity.");
    const folderId = text(job.payload.folderId, "folder id", 200);
    await this.assertAccount(job.userId, job.payload.accountCreatedAt);
    const folder = this.requireFolderShape(await this.documents.get(job.userId, "preferences", folderId), job.projectId);
    if (folder.payload.status !== "active") return { folderId, scanned: 0, skippedRun: "folder_paused" };
    const state = folderSyncState(folder.payload);
    if ((Number(job.payload.run) || 0) !== state.run) return { folderId, scanned: 0, skippedRun: "sync_superseded" };
    const startPage = state.page;
    const provider = this.connectorFor(folder.payload.connector.type);
    const tracked = { ...(folder.payload.entries ?? {}) };
    let trackedBytes = Buffer.byteLength(JSON.stringify(tracked));
    // `skipped` is a bounded list of examples; `skippedCount` is the total. A
    // folder that skipped five hundred files must not report twenty.
    const summary = { scanned: 0, registered: 0, updated: 0, unchanged: 0, directories: 0, skipped: [], skippedCount: 0 };
    const seen = [];
    let page = startPage;
    let complete = false;
    let budgetReached = false;
    for (let visited = 0; visited < FOLDER_MAX_PAGES_PER_RUN && !budgetReached; visited += 1) {
      const listed = await provider.list(job.userId, folder.payload.connector.id, { page, perPage: FOLDER_PAGE_SIZE });
      for (const item of listed.entries ?? []) {
        summary.scanned += 1;
        if (item.entryType !== "file") { summary.directories += 1; continue; }
        if (!/^sha256:[a-f0-9]{64}$/i.test(String(item.providerHash ?? ""))) {
          this.noteSkipped(summary, item.path, "provider_hash_unsupported");
          continue;
        }
        seen.push(item.path);
        const known = tracked[item.path];
        if (known && known.providerHash === item.providerHash) { summary.unchanged += 1; continue; }
        if (summary.registered + summary.updated >= FOLDER_MAX_REGISTRATIONS_PER_RUN) { budgetReached = true; break; }
        const entryBytes = Buffer.byteLength(JSON.stringify({ [item.path]: { providerHash: item.providerHash, sourceId: "s".repeat(36), version: 999, size: item.size } }));
        if (!known && (Object.keys(tracked).length >= FOLDER_MAX_TRACKED_ENTRIES || trackedBytes + entryBytes > FOLDER_MAX_TRACKED_BYTES)) {
          this.noteSkipped(summary, item.path, "entry_budget_exhausted");
          continue;
        }
        let registered;
        try {
          registered = await this.register(job.userId, openListSourceInput(folder.projectId, item, { now: this.now }));
        } catch (error) {
          // One unusable entry never fails a folder. Storage, lease and account
          // failures still do: they are not the entry's fault.
          if (!(error instanceof HttpError) || error.status >= 500) throw error;
          this.noteSkipped(summary, item.path, String(error.code ?? "source_entry_rejected"));
          continue;
        }
        tracked[item.path] = { providerHash: item.providerHash, sourceId: registered.source.id,
          version: Number(registered.source.payload.version) || 1, size: Number(item.size) || 0 };
        if (!known) trackedBytes += entryBytes;
        if (known) summary.updated += 1; else summary.registered += 1;
      }
      if (budgetReached) break;
      if (!listed.nextCursor) { complete = true; break; }
      const next = Number(listed.nextCursor);
      if (!Number.isSafeInteger(next) || next <= page) throw new HttpError(502, "openlist_response_invalid", "OpenList returned an invalid page cursor.");
      page = next;
    }
    // Absence is only decidable when one run saw the whole folder. A partial run
    // reports what it read and claims nothing about what it did not.
    const fullPass = complete && startPage === 1;
    const removedPaths = fullPass ? Object.keys(tracked).filter((entryPath) => !seen.includes(entryPath)) : [];
    for (const entryPath of removedPaths) delete tracked[entryPath];
    const at = this.now().toISOString();
    const payload = { ...folder.payload, entries: tracked,
      sync: { run: state.run + 1, page: complete ? 1 : page },
      lastSync: { at, run: state.run, startPage, endPage: page, complete,
        scanned: summary.scanned, registered: summary.registered, updated: summary.updated, unchanged: summary.unchanged,
        directories: summary.directories, skipped: summary.skipped, skippedCount: summary.skippedCount, tracked: Object.keys(tracked).length,
        removedPaths: removedPaths.slice(0, FOLDER_MAX_REPORTED_PATHS).map((entryPath) => entryPath.slice(0, 300)),
        removedCount: removedPaths.length, removalCheck: fullPass ? "full" : "partial" },
      updatedAt: at };
    // The record and its continuation are one write. Enqueuing afterwards could
    // fail after the record advanced its run, and the retry would then see a
    // superseded run, finish successfully and leave a half-synced folder with no
    // job naming its next page.
    const result = await this.jobs.withLease(job.userId, job.id, job.leaseToken, async (client) => {
      const written = await this.documents.put(job.userId, "preferences", folder.id, payload,
        { expectedRevision: folder.revision, projectId: folder.projectId, transactionClient: client });
      return { written, nextJob: complete ? null : await this.enqueueFolderSync(job.userId, written, client) };
    });
    if (!result) throw new HttpError(409, "product_job_lease_lost", "The folder sync lease was lost.");
    return { folderId: folder.id, ...payload.lastSync, continuedAs: result.nextJob?.id ?? null };
  }

  /** Every skip is counted; the first few are also named. The count is what the
   * researcher is told, the names are the examples.
   * @param {{skipped:{path:string,reason:string}[],skippedCount:number}} summary
   * @param {string} entryPath @param {string} reason */
  noteSkipped(summary, entryPath, reason) {
    summary.skippedCount += 1;
    if (summary.skipped.length < FOLDER_MAX_REPORTED_PATHS) summary.skipped.push({ path: String(entryPath).slice(0, 300), reason });
  }

  /** @param {string} userId @param {string|undefined} accountCreatedAt */
  async assertAccount(userId, accountCreatedAt) {
    const database = this.documents.database;
    if (!database || !accountCreatedAt) return;
    const account = await database.query("SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1", [userId]);
    if (account.rows[0]?.generation !== accountCreatedAt) throw new HttpError(409, "source_account_changed", "The source account changed.");
  }

  // ---------------------------------------------------------------------------
  // Duplicate candidates. Identical bytes already collapse into one source id,
  // so every group here is decidable from hashes, family ids, sizes and
  // normalised filenames. No prose comparison, no model call.
  // ---------------------------------------------------------------------------

  /** @param {string} userId @param {{projectId:string,limit?:number}} options */
  async duplicateCandidates(userId, { projectId, limit = DUPLICATE_MAX_GROUPS }) {
    const scope = text(projectId, "project id", 160);
    const sources = [];
    let cursor = null;
    for (let page = 0; page < DUPLICATE_SCAN_PAGES; page += 1) {
      const listed = await this.documents.list(userId, "source", { projectId: scope, limit: 100, cursor });
      sources.push(...listed.items);
      cursor = listed.nextCursor;
      if (!cursor) break;
    }
    const member = (row) => ({ sourceId: row.id, version: Number(row.payload.version) || 1, familyId: row.payload.familyId ?? null,
      status: row.payload.status, docType: row.payload.docType, paths: [...(row.payload.paths ?? [])],
      size: Number(row.payload.fingerprint?.size) || 0, sha256: row.payload.fingerprint?.sha256 ?? null,
      connectorType: row.payload.connector?.type ?? null, updatedAt: row.updatedAt });
    /** @type {{kind:string,groupKey:string,label:string,members:any[]}[]} */
    const groups = [];
    const families = new Map();
    for (const row of sources) {
      if (typeof row.payload.familyId !== "string") continue;
      const list = families.get(row.payload.familyId) ?? [];
      list.push(row);
      families.set(row.payload.familyId, list);
    }
    for (const [familyId, rows] of families) {
      if (rows.length < 2) continue;
      groups.push({ kind: "version-family", groupKey: `version-family:${digest(familyId).slice(0, 32)}`,
        label: rows[0].payload.paths?.[0] ?? familyId,
        members: rows.map(member).sort((a, b) => b.version - a.version) });
    }
    for (const row of sources) {
      if ((row.payload.paths ?? []).length < 2) continue;
      groups.push({ kind: "shared-content", groupKey: `shared-content:${digest(row.id).slice(0, 32)}`,
        label: row.payload.paths[0], members: [member(row)] });
    }
    // Every path a source carries is a name it can be matched on. Keying on the
    // first path alone made both the grouping and the group's identity depend on
    // which path happened to sort first, so importing the same bytes under an
    // alphabetically earlier name silently regrouped sources and reopened a
    // dismissal that had already been made.
    const names = new Map();
    for (const row of sources) {
      for (const key of new Set((row.payload.paths ?? []).map((entryPath) => normalizedName(entryPath)))) {
        if (!key) continue;
        const bucket = names.get(key) ?? new Map();
        bucket.set(row.id, row);
        names.set(key, bucket);
      }
    }
    const namedKeys = new Set();
    for (const [key, bucket] of names) {
      const rows = [...bucket.values()];
      const distinctFamilies = new Set(rows.map((row) => row.payload.familyId));
      if (rows.length < 2 || distinctFamilies.size < 2) continue;
      const members = rows.map(member).sort((a, b) => (a.sourceId < b.sourceId ? -1 : 1));
      // The identity of a group is the set of sources in it, not one of their
      // names. Two names over the same set are one group, offered once.
      const groupKey = `similar-name:${digest(`${scope}\0${members.map((item) => item.sourceId).join("\0")}`).slice(0, 32)}`;
      if (namedKeys.has(groupKey)) continue;
      namedKeys.add(groupKey);
      groups.push({ kind: "similar-name", groupKey, label: key, members });
    }
    // A decision record's id is derived from its project and group key, so the
    // groups this scan just computed name the decisions that can cover them.
    // Reading one page of the project's decisions instead made every dismissal
    // past that page invisible, and an invisible dismissal is an undecided
    // group — sorted back to the top of the desk, asked again forever.
    const decided = new Map();
    for (const group of groups) {
      const row = await this.documents.get(userId, "preferences", duplicateDecisionId(scope, group.groupKey));
      if (row?.payload?.recordType === "source-duplicate-decision") decided.set(group.groupKey, row.payload);
    }
    const items = groups.map((group) => {
      const sourceIds = [...new Set(group.members.map((item) => item.sourceId))].sort();
      const decision = decided.get(group.groupKey);
      // A decision covers the members it was taken over. A new version in a
      // dismissed family is new information and comes back as undecided.
      const current = decision && JSON.stringify(decision.sourceIds) === JSON.stringify(sourceIds)
        ? { decision: decision.decision, note: decision.note ?? "", at: decision.at } : null;
      return { ...group, sourceIds, decision: current };
    }).sort((a, b) => (a.decision ? 1 : 0) - (b.decision ? 1 : 0));
    return { items: items.slice(0, Math.min(Math.max(Number(limit) || DUPLICATE_MAX_GROUPS, 1), DUPLICATE_MAX_GROUPS)),
      scanned: sources.length, truncated: Boolean(cursor) };
  }

  /** @param {string} userId @param {Record<string,any>} input */
  async decideDuplicate(userId, input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "source_duplicate_invalid", "The duplicate decision is invalid.");
    const projectId = text(input.projectId, "project id", 160);
    const groupKey = text(input.groupKey, "duplicate group", 120);
    const kind = groupKey.slice(0, groupKey.indexOf(":"));
    if (!DUPLICATE_GROUP_KINDS.includes(kind) || !/^[a-z-]+:[a-f0-9]{32}$/.test(groupKey)) {
      throw new HttpError(400, "source_duplicate_invalid", "The duplicate group is invalid.");
    }
    const decision = text(input.decision, "duplicate decision", 32);
    if (!DUPLICATE_DECISIONS.includes(decision)) throw new HttpError(400, "source_duplicate_invalid", "The duplicate decision is unsupported.");
    if (!Array.isArray(input.sourceIds) || input.sourceIds.length < 1 || input.sourceIds.length > 20) {
      throw new HttpError(400, "source_duplicate_invalid", "A duplicate decision names between one and twenty sources.");
    }
    const sourceIds = [...new Set(input.sourceIds.map((value) => text(value, "source id", 160)))].sort();
    for (const sourceId of sourceIds) {
      const source = await this.requireSource(userId, sourceId);
      if (source.projectId !== projectId) throw new HttpError(409, "source_scope_conflict", "A named source belongs to another project.");
    }
    const note = input.note == null || input.note === "" ? "" : text(input.note, "duplicate note", 1000);
    const id = duplicateDecisionId(projectId, groupKey);
    const at = this.now().toISOString();
    const payload = { recordType: "source-duplicate-decision", schemaVersion: 1, groupKey, kind, sourceIds, decision, note, at };
    const existing = await this.documents.get(userId, "preferences", id);
    if (existing && existing.payload.recordType !== "source-duplicate-decision") throw new HttpError(409, "source_duplicate_conflict", "This decision id is already used.");
    return this.documents.put(userId, "preferences", id, payload,
      { expectedRevision: existing?.revision ?? 0, projectId });
  }


  /** @param {string} userId @param {string} sourceId @param {{expectedRevision:number}} input */
  async cancel(userId, sourceId, input) {
    const current = await this.requireSource(userId, sourceId);
    if (input.expectedRevision !== current.revision) throw new HttpError(409, "source_revision_conflict", "The source changed; reload before canceling it.");
    if (["complete", "missing", "canceled"].includes(current.payload.status)) {
      if (current.payload.status === "canceled") return current;
      throw new HttpError(409, "source_state_conflict", "This source is no longer processing.");
    }
    const updated = await this.documents.put(userId, "source", sourceId, {
      ...current.payload, status: "canceled", generation: (Number(current.payload.generation) || 1) + 1,
      ...retiredSourceRun(current.payload),
      updatedAt: this.now().toISOString(),
    }, { expectedRevision: current.revision, projectId: current.projectId });
    if (this.documents.database) await this.enqueueRunCancellations(userId, updated);
    return updated;
  }

  /** @param {string} userId @param {string} sourceId @param {{expectedRevision:number}} input */
  async retry(userId, sourceId, input) {
    const current = await this.requireSource(userId, sourceId);
    if (current.payload.publication?.current === false) throw new HttpError(409, "source_revision_conflict", "Historical source versions cannot be read again.");
    if (input.expectedRevision !== current.revision) throw new HttpError(409, "source_revision_conflict", "The source changed; reload before retrying it.");
    if (!["canceled", "failed", "needs_attention", "complete"].includes(current.payload.status)) {
      throw new HttpError(409, "source_state_conflict", "This source is already processing.");
    }
    const updated = await this.documents.put(userId, "source", sourceId, {
      ...current.payload, status: "queued", error: null,
      ...retiredSourceRun(current.payload),
      generation: (Number(current.payload.generation) || 1) + 1,
      updatedAt: this.now().toISOString(),
    }, { expectedRevision: current.revision, projectId: current.projectId });
    await this.enqueue(updated, userId, { rearmFailed: true });
    if (this.documents.database) await this.enqueueRunCancellations(userId, updated);
    return updated;
  }

  /**
   * Remove a document. Once it is recorded as going, `afterRemove` is told (the knowledge pages that quote it are labelled): a
   * hand-off that fails is reported and is never a reason the removal did not happen.
   * @param {string} userId @param {string} sourceId @param {{expectedRevision:number,accountCreatedAt?:string}} input
   */
  async remove(userId, sourceId, input) {
    const source = await this.documents.get(userId, "source", sourceId);
    if (source) await this.beforeRemove?.({ userId, projectId: source.projectId });
    const removed = await this.#remove(userId, sourceId, input);
    if (this.afterRemove && removed?.projectId) {
      try { await this.afterRemove({ userId, projectId: removed.projectId, sourceId, source: removed }); }
      catch (error) { this.report(typeof /** @type {any} */ (error)?.code === "string" ? /** @type {any} */ (error).code : "source_removal_unrecorded"); }
    }
    return removed;
  }

  /**
   * Remove a document: this source and every other current copy the account holds of the same bytes — the same file in other
   * projects and in personal storage — which is what the knowledge base's one row per file stands for. The library entry of
   * those bytes goes with the last copy (`#remove`), so nothing is left that another project could still read or cite.
   *
   * The named source is removed first, against the revision the caller read: a stale row is refused before anything is
   * changed. The other copies are read fresh (the row never showed their revisions). Each removal is its own transaction, so a
   * failure part-way leaves some copies removed and the call repeatable — the named source, already removed, is taken as it is,
   * and the copies that remain are removed on the repeat. Copies in the platform's own projects and knowledge pages (a page
   * belongs to its project) are not the account's documents and are left alone; a document with no content digest is its own
   * and has no other copies.
   * @param {string} userId @param {string} sourceId @param {{expectedRevision:number,accountCreatedAt?:string}} input
   * @returns {Promise<{ source: any, copies: { id: string, projectId: string }[] }>} the named source's record, and every copy removed
   */
  async removeDocument(userId, sourceId, input) {
    const database = this.documents.database;
    if (!database) throw new HttpError(503, "source_state_unavailable", "Source deletion requires durable shared storage.");
    const target = await this.documents.get(userId, "source", sourceId, { includeDeleted: true });
    if (!target) throw new HttpError(404, "source_not_found", "The source is unavailable.");
    const isPage = (/** @type {any} */ row) => sourceOriginOf({ connectorType: row.payload.connector?.type, path: row.payload.paths?.[0] }) === "wiki";
    const sha256 = target.payload.fingerprint?.sha256;
    /** @type {{ id: string, revision: number, projectId: string }[]} */
    let others = [];
    if (typeof sha256 === "string" && sha256 && !isPage(target)) {
      await migrateProductStore(database);
      others = (await database.query(`SELECT s.id, s.revision, s.project_id, s.payload FROM evimed_product.documents s
          WHERE s.user_id=$1 AND s.kind='source' AND s.deleted_at IS NULL AND s.id<>$2 AND s.payload->'fingerprint'->>'sha256'=$3
            AND coalesce(s.payload->'publication'->>'current','true') <> 'false' AND ${ownedSourceProjectSql('s', this.measurementAccounts.includes(userId))}
          ORDER BY s.created_at, s.id`, [userId, sourceId, sha256])).rows
        .filter((/** @type {any} */ row) => !isPage({ payload: row.payload }))
        .map((/** @type {any} */ row) => ({ id: row.id, revision: row.revision, projectId: row.project_id }));
    }
    const source = await this.remove(userId, sourceId, input);
    /** @type {{ id: string, projectId: string }[]} */
    const copies = [{ id: sourceId, projectId: String(target.projectId) }];
    for (const other of others) {
      // Read again just before: a copy changed since the list above is removed at the revision it has now, and one that is
      // already gone (a concurrent delete) is done.
      const current = await this.documents.get(userId, "source", other.id).catch(() => null);
      if (!current) continue;
      await this.remove(userId, other.id, { expectedRevision: current.revision, accountCreatedAt: input.accountCreatedAt });
      copies.push({ id: other.id, projectId: other.projectId });
    }
    return { source, copies };
  }

  /** @param {string} userId @param {string} sourceId @param {{expectedRevision:number,accountCreatedAt?:string}} input */
  async #remove(userId, sourceId, input) {
    const database = this.documents.database;
    if (!database) throw new HttpError(503, "source_state_unavailable", "Source deletion requires durable shared storage.");
    productInteger(input.expectedRevision, 1, 2_147_483_646);
    await migrateProductStore(database);
    return database.transaction(async client => {
      const account = await client.query("SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1 FOR SHARE", [userId]);
      const generation = account.rows[0]?.generation;
      if (!generation || (input.accountCreatedAt && input.accountCreatedAt !== generation)) throw new HttpError(409, "source_account_changed", "The source account changed.");
      // Workers take job locks before source locks. Preserve that order while
      // invalidating every outstanding lease and publishing the deletion job.
      const jobs = await client.query(`SELECT * FROM evimed_product.jobs WHERE user_id=$1 AND payload->>'sourceId'=$2
        AND (kind='ingest' OR (kind='consolidate' AND payload->>'action'='source-delete')) ORDER BY id FOR UPDATE`, [userId, sourceId]);
      const found = await client.query("SELECT * FROM evimed_product.documents WHERE user_id=$1 AND kind='source' AND id=$2 FOR UPDATE", [userId, sourceId]);
      const current = found.rows[0];
      if (!current) throw new HttpError(404, "source_not_found", "The source is unavailable.");
      const previous = current.payload.deletion;
      if (input.expectedRevision !== current.revision && !(current.deleted_at && input.expectedRevision === previous?.requestedRevision)) {
        throw new HttpError(409, "source_revision_conflict", "The source changed; reload before deleting it.");
      }
      if (current.deleted_at && previous?.jobId) {
        const existing = jobs.rows.find(job => job.id === previous.jobId && job.kind === "ingest" && job.payload.action === "source-delete");
        if (existing && existing.status !== "failed") return sourceRecord(current);
        if (existing) {
          await client.query(`UPDATE evimed_product.jobs SET status='queued',attempts=0,error=NULL,result=NULL,finished_at=NULL,
            run_after=clock_timestamp(),updated_at=clock_timestamp(),lease_token=NULL,lease_expires_at=NULL WHERE id=$1 AND user_id=$2`, [existing.id, userId]);
          const payload = { ...current.payload, deletion: { ...previous, status: "pending", error: null } };
          const retried = await client.query(`UPDATE evimed_product.documents SET payload=$3::jsonb,revision=revision+1,updated_at=clock_timestamp()
            WHERE user_id=$1 AND kind='source' AND id=$2 RETURNING *`, [userId, sourceId, JSON.stringify(payload)]);
          await recordRevision(client, retried.rows[0]);
          return sourceRecord(retried.rows[0]);
        }
      }
      const deletionRevision = previous?.revision ?? (current.deleted_at ? current.revision : current.revision + 1);
      const key = `source-delete:${sourceId}:${deletionRevision}`;
      const legacy = jobs.rows.find(job => job.kind === "consolidate" && job.payload.action === "source-delete" && job.idempotency_key === key);
      const jobId = previous?.jobId ?? legacy?.id ?? randomUUID();
      const sourceGeneration = previous?.sourceGeneration ?? (Number(current.payload.generation) || 1) + 1;
      const payload = { ...current.payload,
        ...(!current.payload.analysis?.run && current.payload.analysis?.launch ? retiredSourceRun(current.payload) : {}),
        generation: sourceGeneration, updatedAt: this.now().toISOString(), deletion: {
        jobId, revision: deletionRevision, requestedRevision: previous?.requestedRevision ?? input.expectedRevision,
        sourceGeneration, status: "pending", requestedAt: previous?.requestedAt ?? this.now().toISOString(),
      } };
      const updated = await client.query(`UPDATE evimed_product.documents SET payload=$3::jsonb,deleted_at=coalesce(deleted_at,clock_timestamp()),
        revision=revision+1,updated_at=clock_timestamp() WHERE user_id=$1 AND kind='source' AND id=$2 RETURNING *`, [userId, sourceId, JSON.stringify(payload)]);
      await recordRevision(client, updated.rows[0]);
      if (current.project_id === LIBRARY_PROJECT_ID) {
        await client.query(`WITH removed AS (UPDATE evimed_product.documents SET
          payload=jsonb_set(payload,'{personalSourceIds}',coalesce(payload->'personalSourceIds','[]'::jsonb)-$3::text),
          deleted_at=CASE WHEN payload->>'explicitRetention'='false'
            AND jsonb_array_length(coalesce(payload->'personalSourceIds','[]'::jsonb)-$3::text)=0 THEN clock_timestamp() ELSE NULL END,
          updated_at=clock_timestamp(),revision=revision+1 WHERE user_id=$1 AND kind='preferences' AND deleted_at IS NULL
          AND id='library:'||$2::text AND payload->>'recordType'='library-item' RETURNING user_id,kind,id,revision,payload,deleted_at)
          INSERT INTO evimed_product.revisions(user_id,kind,id,revision,payload,deleted_at) SELECT * FROM removed`,
        [userId, current.payload.fingerprint?.sha256 ?? "", sourceId]);
      }
      // The library entry of a document goes with the last document that holds its bytes (2026-10-28): an entry no project and
      // no personal storage holds lists nowhere and could be neither seen nor changed, yet would go on putting its copy in
      // the projects it names. Another project's copy of the same bytes keeps it.
      await client.query(`WITH removed AS (UPDATE evimed_product.documents l SET deleted_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1
          WHERE l.user_id=$1 AND l.kind='preferences' AND l.deleted_at IS NULL AND l.id='library:'||$2::text AND l.payload->>'recordType'='library-item'
            AND NOT EXISTS (SELECT 1 FROM evimed_product.documents s WHERE s.user_id=l.user_id AND s.kind='source' AND s.deleted_at IS NULL
              AND s.id<>$3::text AND coalesce(s.payload->'publication'->>'current','true') <> 'false' AND s.payload->'fingerprint'->>'sha256'=$2::text)
          RETURNING user_id,kind,id,revision,payload,deleted_at)
        INSERT INTO evimed_product.revisions(user_id,kind,id,revision,payload,deleted_at) SELECT * FROM removed`,
      [userId, current.payload.fingerprint?.sha256 ?? "", sourceId]);
      await client.query(`UPDATE evimed_product.jobs SET status='canceled',finished_at=clock_timestamp(),updated_at=clock_timestamp(),lease_token=NULL,lease_expires_at=NULL
        WHERE user_id=$1 AND kind='ingest' AND payload->>'sourceId'=$2 AND payload->>'action' IS DISTINCT FROM 'source-delete' AND status IN ('queued','running')`, [userId, sourceId]);
      // Which conversations used the document is the account's record about a document that is going: it goes with it.
      await client.query("DELETE FROM evimed_product.source_uses WHERE user_id=$1 AND source_id=$2", [userId, sourceId]);
      // Keep audit content, but hide units and retire all explicitly linked
      // understanding.
      await client.query(`WITH changed AS (
        UPDATE evimed_product.documents SET revision=revision+1,updated_at=clock_timestamp(),
          deleted_at=CASE WHEN kind='source-unit' THEN clock_timestamp() ELSE deleted_at END,
          payload=payload || jsonb_build_object('sourceDeleted',jsonb_build_object('sourceId',$2::text,'at',clock_timestamp()))
            || CASE WHEN kind='source-unit' THEN '{}'::jsonb ELSE '{"status":"retired"}'::jsonb END
        WHERE user_id=$1 AND kind=ANY($3::text[]) AND deleted_at IS NULL
          AND (payload->>'sourceId'=$2 OR payload @> jsonb_build_object('provenance',jsonb_build_array(jsonb_build_object('type','source','id',$2::text))))
        RETURNING user_id,kind,id,revision,payload,deleted_at
      ) INSERT INTO evimed_product.revisions(user_id,kind,id,revision,payload,deleted_at) SELECT * FROM changed`,
      [userId, sourceId, ["source-unit", "method", "knowledge", "profile"]]);
      // The memories the document yielded — 「来自资料」 in the capsule — go in
      // this same transaction, keyed on the publication ledger and on the
      // anchors they carry (`derivedMemory.mjs`). The statement above matched
      // a capsule entry only by an exact `{type:"source",id}` that the library
      // never writes, so every one of them outlived its document. Their
      // revisions enqueue the memory-index outbox.
      await withdrawDerivedMemory(client, userId, { sourceIds: [sourceId], reason: "source_deleted" });
      const deletionPayload = JSON.stringify({ action: "source-delete", sourceId, sourceGeneration, deletionRevision, accountCreatedAt: generation });
      if (legacy) {
        await client.query(`UPDATE evimed_product.jobs SET kind='ingest',payload=$3::jsonb,status='queued',attempts=0,error=NULL,result=NULL,
          finished_at=NULL,run_after=clock_timestamp(),updated_at=clock_timestamp(),lease_token=NULL,lease_expires_at=NULL WHERE user_id=$1 AND id=$2`, [userId, jobId, deletionPayload]);
      } else {
        await client.query(`INSERT INTO evimed_product.jobs(id,user_id,project_id,kind,payload,idempotency_key)
          VALUES ($1,$2,$3,'ingest',$4::jsonb,$5)`, [jobId, userId, current.project_id, deletionPayload, key]);
      }
      return sourceRecord(updated.rows[0]);
    });
  }

  /** @param {any} job @param {(source:any,client:any)=>Promise<any>} operation @param {boolean} deleting @param {boolean} finish */
  async withSourceLease(job, operation, deleting = false, finish = false) {
    const database = this.documents.database;
    await migrateProductStore(database);
    const result = await database.transaction(async client => {
      // Account deletion locks this row before cascading to jobs and sources.
      // Take the same order, and check wall-clock lease validity after waiting.
      const account = await client.query("SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1 FOR SHARE", [job.userId]);
      await client.query("SELECT id FROM evimed_product.jobs WHERE user_id=$1 AND id=$2 FOR UPDATE", [job.userId, job.id]);
      const lease = await client.query(`SELECT 1 FROM evimed_product.jobs WHERE user_id=$1 AND id=$2 AND lease_token=$3
        AND status='running' AND lease_expires_at>clock_timestamp() AND kind='ingest' AND project_id=$4 AND payload=$5::jsonb`,
      [job.userId, job.id, job.leaseToken, job.projectId, JSON.stringify(job.payload)]);
      if (!lease.rowCount) throw new HttpError(409, "product_job_lease_lost", "The source job lease was lost.");
      const generation = account.rows[0]?.generation;
      if (!generation || (job.payload.accountCreatedAt && job.payload.accountCreatedAt !== generation)) throw new HttpError(409, "source_account_changed", "The source account changed.");
      const found = await client.query("SELECT * FROM evimed_product.documents WHERE user_id=$1 AND kind='source' AND id=$2 FOR UPDATE", [job.userId, job.payload.sourceId]);
      const row = found.rows[0];
      const cancelling = job.payload.action === "source-run-cancel";
      if (!row || row.project_id !== job.projectId || (!cancelling && Number(row.payload.generation) !== Number(job.payload.sourceGeneration ?? job.payload.sourceRevision))
        || (deleting ? !row.deleted_at || row.payload.deletion?.jobId !== job.id || row.payload.deletion?.revision !== job.payload.deletionRevision
          : row.deleted_at || (!cancelling && row.payload.publication?.current === false) || (!cancelling && !["queued", "parsing", "failed"].includes(row.payload.status) && !understandingPending(row.payload)))) throw new HttpError(409, "source_generation_stale", "This source job was superseded.");
      const output = await operation(sourceRecord(row), client);
      const live = await client.query("SELECT 1 FROM evimed_product.jobs WHERE id=$1 AND user_id=$2 AND lease_token=$3 AND status='running' AND lease_expires_at>clock_timestamp()", [job.id, job.userId, job.leaseToken]);
      if (!live.rowCount) throw new HttpError(409, "product_job_lease_lost", "The source job lease expired.");
      if (finish) {
        const completed = await client.query(`UPDATE evimed_product.jobs SET status='succeeded',result=$4::jsonb,error=NULL,finished_at=clock_timestamp(),
          updated_at=clock_timestamp(),lease_token=NULL,lease_expires_at=NULL WHERE id=$1 AND user_id=$2 AND lease_token=$3 AND status='running'
          AND lease_expires_at>clock_timestamp() RETURNING id`, [job.id, job.userId, job.leaseToken, JSON.stringify(output)]);
        if (!completed.rowCount) throw new HttpError(409, "product_job_lease_lost", "The source deletion lease expired before completion.");
      }
      return { output: finish ? { ...job, status: "succeeded", result: output, leaseToken: null } : output };
    });
    if (result == null) throw new HttpError(409, "product_job_lease_lost", "The source job lease was lost.");
    return result.output;
  }

  /** Under the job's lease, while the source is being read or its understanding is still to come.
   * The lease is checked in a short transaction before and again after `operation`; the operation itself runs with no
   * transaction open. It reserves runtimes, dispatches prompts and writes files, which take registration locks, pool
   * connections and the project's storage mutex: held inside the lease transaction (the job and source rows) those waits
   * formed a cycle PostgreSQL cannot see, with a registration that holds the lock and waits for the rows (2026-11-05).
   * A deletion or replacement that lands meanwhile fails the check after, and the worker's attempt cleanup owns the leftovers.
   * @param {any} job @param {()=>Promise<any>} operation */
  async withIngestionLease(job, operation) {
    const check = () => this.withSourceLease(job, source => {
      if (source.payload.status !== "parsing" && !understandingPending(source.payload)) throw new HttpError(409, "source_state_conflict", "The source is no longer being parsed.");
      return null;
    });
    await check();
    const result = await operation();
    await check();
    return result;
  }

  /** The worker's metadata and bytes share the same durable authority boundary.
   * @param {string} userId @param {string} sourceId @param {any} job
   * @param {(source:any)=>Record<string,any>} prepare */
  async mutateIngestion(userId, sourceId, job, prepare) {
    const mutate = async (current, client = null) => {
      const payload = prepare(current);
      if (payload === current.payload) return current;
      if (!client) return this.documents.put(userId, "source", sourceId, payload, { expectedRevision: current.revision, projectId: current.projectId });
      const changed = await client.query(`UPDATE evimed_product.documents SET payload=$3::jsonb,revision=revision+1,updated_at=clock_timestamp()
        WHERE user_id=$1 AND kind='source' AND id=$2 AND revision=$4 AND deleted_at IS NULL RETURNING *`,
      [userId, sourceId, productPayload(payload), current.revision]);
      if (!changed.rowCount) throw new HttpError(409, "source_revision_conflict", "The source changed during ingestion.");
      await recordRevision(client, changed.rows[0]);
      return sourceRecord(changed.rows[0]);
    };
    if (!job) return mutate(await this.requireSource(userId, sourceId));
    if (job.userId !== userId || job.payload?.sourceId !== sourceId || job.payload.action != null) throw new HttpError(400, "source_job_invalid", "Invalid ingestion job identity.");
    return this.withSourceLease(job, mutate);
  }

  /** Stale leases may clean their own immutable attempt, never a replacement
   * account or another job. Completion has already cleared the current lease.
   * @param {any} job @param {()=>Promise<any>} operation */
  async withAttemptCleanup(job, operation) {
    if (typeof job.leaseToken !== "string" || !job.leaseToken || job.payload?.action != null) throw new HttpError(400, "source_job_invalid", "Invalid source cleanup attempt.");
    await this.documents.database.transaction(async client => {
      const account = await client.query("SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1 FOR SHARE", [job.userId]);
      const generation = account.rows[0]?.generation;
      if (!generation || (job.payload.accountCreatedAt && job.payload.accountCreatedAt !== generation)) throw new HttpError(409, "source_account_changed", "The source cleanup account changed.");
      const owned = await client.query(`SELECT 1 FROM evimed_product.jobs WHERE user_id=$1 AND id=$2 AND kind='ingest' AND project_id=$3 AND payload=$4::jsonb FOR SHARE`,
      [job.userId, job.id, job.projectId, JSON.stringify(job.payload)]);
      if (!owned.rowCount) throw new HttpError(409, "product_job_lease_lost", "The source cleanup job is no longer owned.");
      const source = await client.query("SELECT 1 FROM evimed_product.documents WHERE user_id=$1 AND kind='source' AND id=$2 AND project_id=$3 FOR SHARE", [job.userId, job.payload.sourceId, job.projectId]);
      if (!source.rowCount) throw new HttpError(409, "source_generation_stale", "The source cleanup target no longer exists.");
      return null;
    });
    // Outside the transaction (the share locks above are released): the operation may end runtimes and take other locks.
    return operation();
  }

  /** @param {any} job @param {(job:any,source:any,jobIds:string[])=>Promise<void>} cleanup */
  async consumeDeletion(job, cleanup) {
    if (job.kind !== "ingest" || job.payload?.action !== "source-delete" || typeof job.payload.accountCreatedAt !== "string"
      || !job.payload.accountCreatedAt || !Number.isSafeInteger(job.payload.sourceGeneration) || !Number.isSafeInteger(job.payload.deletionRevision)) {
      throw new HttpError(400, "source_job_invalid", "Source deletion requires a complete owned job identity.");
    }
    // Read what the cleanup needs in one short lease, run it (it cancels runs and removes files) with nothing held, then
    // record the completion in a second lease that checks everything again.
    const owned = await this.withSourceLease(job, async (source, client) => {
      const associated = await client.query(`SELECT id FROM evimed_product.jobs WHERE user_id=$1 AND project_id=$2 AND kind='ingest'
        AND payload->>'sourceId'=$3 AND payload->>'action' IS DISTINCT FROM 'source-delete' ORDER BY id`, [job.userId, job.projectId, source.id]);
      return { source, ids: associated.rows.map(row => row.id) };
    }, true);
    await cleanup(job, owned.source, owned.ids);
    return this.withSourceLease(job, async (source, client) => {
      const payload = { ...source.payload, deletion: { ...source.payload.deletion, status: "complete", error: null, completedAt: this.now().toISOString() } };
      const updated = await client.query(`UPDATE evimed_product.documents SET payload=$3::jsonb,revision=revision+1,updated_at=clock_timestamp()
        WHERE user_id=$1 AND kind='source' AND id=$2 RETURNING *`, [job.userId, source.id, JSON.stringify(payload)]);
      await recordRevision(client, updated.rows[0]);
      return { sourceId: source.id, deleted: true };
    }, true, true);
  }

  /** @param {any} job @param {string} code */
  async recordDeletionFailure(job, code) {
    return this.withSourceLease(job, async (source, client) => {
      const payload = { ...source.payload, deletion: { ...source.payload.deletion, status: "failed", error: { code } } };
      const updated = await client.query(`UPDATE evimed_product.documents SET payload=$3::jsonb,revision=revision+1,updated_at=clock_timestamp()
        WHERE user_id=$1 AND kind='source' AND id=$2 RETURNING *`, [job.userId, source.id, JSON.stringify(payload)]);
      await recordRevision(client, updated.rows[0]);
    }, true);
  }

  /** @param {string} userId @param {string} sourceId @param {{includeDeleted?:boolean}} options */
  async requireSource(userId, sourceId, options = {}) {
    const source = await this.documents.get(userId, "source", text(sourceId, "source id", 160), options);
    if (!source) throw new HttpError(404, "source_not_found", "The source is unavailable.");
    return source;
  }

  /** @param {unknown} value @param {string} field */
  count(value, field) {
    const result = Number(value);
    if (!Number.isSafeInteger(result) || result < 0 || result > 1_000_000) throw new HttpError(400, "source_output_invalid", `${field} count is invalid.`);
    return result;
  }

  /** A historical binding change is durable; content-wide effects require current retirement. @param {any} job */
  async consumeReplacement(job) {
    const event = job.payload.event;
    if (!event || event.userId !== job.userId || event.projectId !== job.projectId) throw new HttpError(409, "source_replacement_scope_invalid", "Source replacement scope changed.");
    if (!this.afterReplace) throw new HttpError(503, "source_replacement_unconfigured", "Source replacement reconciliation is unavailable.");
    return this.withRegistrationLocks([`publication:${job.userId}:${job.projectId}`, `source:${job.userId}:${event.replaced.sourceId}`], async () => {
      if (this.documents.database && job.payload.accountCreatedAt) {
        const account = await this.documents.database.query("SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1 FOR KEY SHARE", [job.userId]);
        if (account.rows[0]?.generation !== job.payload.accountCreatedAt) throw new HttpError(409, "source_account_changed", "Source account changed.");
      }
      const live = await this.documents.get(job.userId, "source", event.replaced.sourceId);
      if (live && live.projectId !== job.projectId) throw new HttpError(409, "source_replacement_scope_invalid", "Source replacement project changed.");
      await this.afterReplace({ ...event, sourceRetired: event.sourceRetired && live?.payload.publication?.current === false && live.payload.generation === event.sourceGeneration });
      return { sourceId: event.replaced.sourceId, publicationRevision: event.by.version };
    });
  }

  async enqueue(source, userId, { rearmFailed = false } = {}) {
    const account = this.documents.database ? await this.documents.database.query("SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1", [userId]) : null;
    return this.jobs.enqueue(userId, "ingest", {
      sourceId: source.id, sourceGeneration: source.payload.generation,
      ...(account?.rows[0]?.generation ? { accountCreatedAt: account.rows[0].generation } : {}),
      extractorVersion: this.extractorVersion,
    }, { idempotencyKey: `ingest:${source.id}:generation:${source.payload.generation}`, projectId: source.projectId, rearmFailed });
  }

  /** Jobs precede source rows everywhere: registration, worker publication and deletion. */
  async lockSourceMutation(userId, sourceId) {
    if (!this.documents.database) return;
    await this.documents.database.query("SELECT id FROM evimed_control.users WHERE id=$1 FOR SHARE", [userId]);
    await this.documents.database.query(`SELECT id FROM evimed_product.jobs WHERE user_id=$1 AND payload->>'sourceId'=$2
      AND (kind='ingest' OR (kind='consolidate' AND payload->>'action'='source-delete')) ORDER BY id FOR UPDATE`, [userId, sourceId]);
    await this.documents.database.query("SELECT id FROM evimed_product.documents WHERE user_id=$1 AND kind='source' AND id=$2 FOR UPDATE", [userId, sourceId]);
  }

  publicationActive() { return Boolean(publicationEffects.getStore()); }

  /** Files and runtime replicas are published only after the owning ledger transaction commits. */
  async afterPublication(effect) {
    const effects = publicationEffects.getStore();
    if (effects) effects.push(effect);
    else await effect();
  }

  /** Freeze an already verified legacy original without changing identity or deletion state. */
  async freezePublicationPath(userId, source, logicalPath, immutablePath) {
    return this.withRegistrationLocks([`family:${userId}:${source.payload.familyId}`, `source:${userId}:${source.id}`],
      () => this.freezePublicationPathCurrent(userId, source, logicalPath, immutablePath));
  }

  /** The caller already owns the source registration/advisory guard. */
  async freezePublicationPathCurrent(userId, source, logicalPath, immutablePath) {
    await this.lockSourceMutation(userId, source.id);
    const database = this.documents.database;
    const current = await this.documents.get(userId, "source", source.id, { includeDeleted: true });
    if (!current?.payload.paths?.includes(logicalPath)) return current;
    const payload = { ...current.payload, logicalPath: current.payload.logicalPath ?? logicalPath,
      paths: current.payload.paths.map(rel => rel === logicalPath ? immutablePath : rel) };
    const changed = await database.query(`UPDATE evimed_product.documents SET payload=$3::jsonb,revision=revision+1,updated_at=clock_timestamp()
      WHERE user_id=$1 AND kind='source' AND id=$2 AND revision=$4 RETURNING *`, [userId, source.id, JSON.stringify(payload), current.revision]);
    if (!changed.rowCount) throw new HttpError(409, "source_revision_conflict", "The source changed during publication migration.");
    await recordRevision(database, changed.rows[0]);
    return sourceRecord(changed.rows[0]);
  }

  async withRegistrationLocks(keys, operation) {
    const held = [];
    for (const key of [...new Set(keys)].sort()) {
      const previous = registrationLocks.get(key) ?? Promise.resolve();
      /** @type {() => void} */
      let release = () => {};
      const gate = new Promise((resolve) => { release = () => resolve(undefined); });
      const tail = previous.then(() => gate);
      registrationLocks.set(key, tail);
      await previous;
      held.push({ key, tail, release });
    }
    try {
      const inherited = publicationEffects.getStore();
      const effects = inherited ?? [];
      const execute = async () => {
        if (!this.documents.database) return operation();
        await migrateProductStore(this.documents.database);
        // A transaction-scoped advisory guard coordinates separate server processes. The guarded
        // ledger operations share this transaction; immutable staged bytes need no rollback.
        return this.documents.database.transaction(async client => {
          for (const key of [...new Set(keys)].sort()) {
            await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [key]);
          }
          return this.documents.database.withTransactionClient(client, operation);
        });
      };
      const effectStart = effects.length;
      let result;
      try { result = await publicationEffects.run(effects, execute); }
      catch (error) { effects.splice(effectStart); throw error; }
      if (!inherited) for (const effect of effects) await effect();
      return result;
    }
    finally {
      for (const item of held.reverse()) {
        item.release();
        void item.tail.finally(() => { if (registrationLocks.get(item.key) === item.tail) registrationLocks.delete(item.key); });
      }
    }
  }

  /**
   * Withdraw the memories still derived from a document or a project that no
   * longer exists (`derivedMemory.mjs`): those left by deletions before the
   * withdrawal ran inside them, and those a publication wrote while its
   * document was being deleted. Idempotent and bounded; the worker runs it on
   * its repair cycle.
   * @param {{ limit?: number }} [options]
   * @returns {Promise<{ sources: number, projects: number, entries: number, ledgers: number }>}
   */
  async withdrawOrphanedMemory({ limit = 100 } = {}) {
    const database = this.documents.database;
    if (!database) return { sources: 0, projects: 0, entries: 0, ledgers: 0 };
    await migrateProductStore(database);
    const { sources, projects, entries, ledgers } = await withdrawOrphanedDerivedMemory(database, { limit });
    return { sources, projects, entries, ledgers };
  }

  /** Repair missing intake jobs; an exhausted generation remains stopped until
   * explicit retry advances it. Cancellation/deletion retain their own outbox. */
  async reconcileJobs() {
    const database = this.documents.database;
    if (!database) return { scanned: 0, enqueued: 0 };
    const cancellations = await database.query(`SELECT user_id,id,project_id,payload FROM evimed_product.documents
      WHERE kind='source' AND deleted_at IS NULL AND jsonb_array_length(coalesce(payload->'pendingRunCancellations','[]'::jsonb))>0 LIMIT 100`);
    for (const row of cancellations.rows) await this.enqueueRunCancellations(row.user_id, sourceRecord(row));
    const deleted = await database.query(`SELECT d.user_id,d.id,d.revision,u.created_at::text AS account_created_at
      FROM evimed_product.documents d JOIN evimed_control.users u ON u.id=d.user_id WHERE d.kind='source' AND d.deleted_at IS NOT NULL
      AND (payload->'deletion'->>'jobId' IS NULL OR NOT EXISTS (SELECT 1 FROM evimed_product.jobs j WHERE j.user_id=d.user_id AND j.id=d.payload->'deletion'->>'jobId'))
      ORDER BY d.updated_at,d.id LIMIT 100`);
    for (const row of deleted.rows) await this.remove(row.user_id, row.id, { expectedRevision: row.revision, accountCreatedAt: row.account_created_at });
    await database.query(`UPDATE evimed_product.jobs j SET status='canceled',finished_at=clock_timestamp(),updated_at=clock_timestamp(),
      lease_token=NULL,lease_expires_at=NULL WHERE kind='consolidate' AND payload->>'action'='source-delete' AND status IN ('queued','running')
      AND NOT EXISTS (SELECT 1 FROM evimed_product.documents d WHERE d.user_id=j.user_id AND d.kind='source' AND d.id=j.payload->>'sourceId'
        AND d.deleted_at IS NOT NULL AND (d.payload->'deletion'->>'jobId' IS NULL OR d.payload->'deletion'->>'jobId'=j.id))`);
    const stalled = await database.query(`SELECT d.user_id,d.id,d.project_id,d.payload,d.revision,u.created_at::text AS account_created_at
      FROM evimed_product.documents d JOIN evimed_control.users u ON u.id=d.user_id
      WHERE d.kind='source' AND d.deleted_at IS NULL AND (d.payload->>'status' IN ('queued','parsing') OR ${UNDERSTANDING_PENDING_SQL})
      AND EXISTS (SELECT 1 FROM evimed_product.jobs j WHERE j.user_id=d.user_id AND j.project_id=d.project_id
        AND j.kind='ingest' AND j.payload->>'action' IS NULL AND j.payload->>'sourceId'=d.id
        AND j.payload->>'sourceGeneration'=d.payload->>'generation' AND j.status='failed')
      AND NOT EXISTS (SELECT 1 FROM evimed_product.jobs j WHERE j.user_id=d.user_id AND j.project_id=d.project_id
        AND j.kind='ingest' AND j.payload->>'action' IS NULL AND j.payload->>'sourceId'=d.id
        AND j.payload->>'sourceGeneration'=d.payload->>'generation' AND j.status IN ('queued','running','succeeded'))
      ORDER BY d.updated_at,d.id LIMIT 100`);
    for (const row of stalled.rows) {
      try {
        await database.transaction(async client => {
          const account = await client.query("SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1 FOR SHARE", [row.user_id]);
          if (account.rows[0]?.generation !== row.account_created_at) return;
          // Preserve the account -> jobs -> source lock order. A still-queued
          // retry or a concurrent user correction must not be terminalized.
          const generationJobs = await client.query(`SELECT status,error FROM evimed_product.jobs
            WHERE user_id=$1 AND project_id=$2 AND kind='ingest' AND payload->>'action' IS NULL
              AND payload->>'sourceId'=$3 AND payload->>'sourceGeneration'=$4 ORDER BY updated_at DESC,id FOR SHARE`,
          [row.user_id, row.project_id, row.id, String(row.payload.generation)]);
          const failed = generationJobs.rows.find(job => job.status === "failed");
          if (!failed || generationJobs.rows.some(job => ["queued", "running", "succeeded"].includes(job.status))) return;
          const code = String(failed.error?.code ?? "product_job_attempts_exhausted").slice(0, 100);
          const at = this.now().toISOString();
          // The text is in: what stopped is the understanding, said where it belongs, and the document stays what it is.
          await this.documents.put(row.user_id, "source", row.id, understandingPending(row.payload)
            ? { ...row.payload, understanding: { generation: row.payload.generation, state: "failed", code, at }, updatedAt: at }
            : { ...row.payload, status: "failed",
              error: { code, message: "Source analysis stopped. Retry starts a new source generation." }, updatedAt: at },
          { expectedRevision: row.revision, projectId: row.project_id, transactionClient: client });
        });
      } catch (error) { if (!isConflict(error)) throw error; }
    }
    // Records from before 2026-10-13, and the ones the branch above just closed: the text was in (`sourceReadable`) and
    // the status went on to say what the understanding did. With no job left that would try again, the record says what
    // is true — the document was read, and its understanding is what failed.
    const misfiled = await database.query(`SELECT d.user_id,d.id,d.project_id,d.payload,d.revision FROM evimed_product.documents d
      WHERE d.kind='source' AND d.deleted_at IS NULL AND d.payload->>'status'='failed'
      AND coalesce(jsonb_typeof(d.payload->'analysis'->'readAt')='string',false)
      AND coalesce(d.payload->'analysis'->'generation'=d.payload->'generation',false)
      AND NOT EXISTS (SELECT 1 FROM evimed_product.jobs j WHERE j.user_id=d.user_id AND j.kind='ingest' AND j.payload->>'action' IS NULL
        AND j.payload->>'sourceId'=d.id AND j.payload->>'sourceGeneration'=d.payload->>'generation' AND j.status IN ('queued','running'))
      ORDER BY d.updated_at,d.id LIMIT 100`);
    for (const row of misfiled.rows) {
      const at = this.now().toISOString();
      try {
        await this.documents.put(row.user_id, "source", row.id, { ...readablePayload(row.payload, null, at),
          understanding: { generation: row.payload.generation, state: "failed", code: String(row.payload.error?.code ?? "source_understanding_run_failed").slice(0, 100), at } },
        { expectedRevision: row.revision, projectId: row.project_id });
      } catch (error) { if (!isConflict(error)) throw error; }
    }
    // A document being read, or read and waiting for its understanding, that no job of its generation names any more.
    const result = await database.query(`SELECT user_id,id,project_id,payload,revision FROM evimed_product.documents d
      WHERE kind='source' AND deleted_at IS NULL AND (payload->>'status'=ANY($1::text[]) OR ${UNDERSTANDING_PENDING_SQL})
      AND NOT EXISTS (SELECT 1 FROM evimed_product.jobs j WHERE j.user_id=d.user_id AND j.kind='ingest'
        AND j.payload->>'action' IS NULL
        AND j.payload->>'sourceId'=d.id AND j.payload->>'sourceGeneration'=d.payload->>'generation')
      ORDER BY updated_at,id LIMIT 100`, [["queued", "parsing"]]);
    let enqueued = deleted.rows.length;
    for (const row of result.rows) {
      await this.enqueue({ id: row.id, projectId: row.project_id, revision: row.revision, payload: row.payload }, row.user_id);
      enqueued += 1;
    }
    return { scanned: result.rows.length + stalled.rows.length + misfiled.rows.length + deleted.rows.length, enqueued };
  }
}
