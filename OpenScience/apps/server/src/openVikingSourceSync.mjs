import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sourceOriginOf } from "@evimed/domain";
import { resourcesRoot } from "./openVikingLayout.mjs";
import { isResearchDatabaseSource, sourceIndexDocument, sourceReadable } from "./sourceService.mjs";
import { configureJobRetryPolicy } from "./productJobRetry.mjs";
import { HttpError } from "./security.mjs";

/**
 * Every readable document of the knowledge base, kept in OpenViking as the file its Compile reads.
 *
 * Hidden knowledge:
 *
 * - **The copy is derived and rebuildable.** PostgreSQL holds the document, its captured text and every fact about
 *   it; what is pushed is that text rendered the way a run reads it (`sourceIndexDocument`: a bibliographic header,
 *   then the text with a marker line where each page begins), so a quotation the engine copies out of its file is a
 *   quotation of the text the platform checks against. Losing the engine's copy loses nothing:
 *   `scripts/ops/rebuild-ov-resources.mjs` writes it again.
 * - **One job converges one document, whichever way it has to go.** A job carries a document id and nothing about
 *   what happened to it; the worker reads what PostgreSQL says now and makes the engine agree — pushed when the
 *   document is readable, removed when it is gone, withdrawn or no longer readable. So a job that arrives late, twice
 *   or out of order still ends in the right state, and the same function serves a new upload, a replacement, a
 *   removal and a retry. (The memory index learned this the hard way: a write-only publisher leaves what was deleted
 *   searchable for ever.)
 * - **The tags identify the expected copy.** `sha` is the captured text's digest; `rendition` also binds the rendered
 *   header, metadata and page markers. Reconciliation compares both with the readable documents PostgreSQL holds and
 *   repairs differences. A tag remains metadata: shared-generation readers must separately verify downloaded bytes.
 *   Reconciliation runs on a timer, before every compile, and as the backfill.
 * - **A compiled page is not a document to push.** The mirror of the wiki and of the graph lives in the same ledger
 *   (`knowledge-base/wiki/**`, `knowledge-base/kg/**`); pushing it back would feed the compile its own output.
 * - **The engine being down is a queue that waits.** Nothing here is on the path of an upload, a search or a
 *   conversation: a failed push is retried with a backoff, and the timer's reconciliation catches what a lost job
 *   missed.
 *
 * @module openVikingSourceSync
 */

export const SOURCE_SYNC_JOB_KIND = "ov-resource-sync";
const SCAN_LIMIT = 5000;
const renditionHash = text => createHash("sha256").update(text).digest("hex");

/** @param {unknown} error @returns {string} */
const codeOf = (error) => (typeof /** @type {any} */ (error)?.code === "string" ? /** @type {any} */ (error).code : "ov_resource_sync_failed");

/** Whether a source record is a mirrored page of a compiled tree. @param {any} source */
export function isCompiledPage(source) {
  return (Array.isArray(source?.payload?.paths) ? source.payload.paths : [])
    .some(file => sourceOriginOf({ path: file }) === "wiki");
}

/** The exact source rendition already used by sync, shared with generation receipts.
 * @param {any} source @param {any} capture */
export function sourceRendition(source, capture) {
  return sourceIndexDocument({ original: source.payload.paths?.[0] ?? source.id, sha256: source.payload.fingerprint?.sha256 ?? "", extractor: capture.extractor ?? {},
    text: capture.input.text, pageMap: capture.pageMap, metadata: capture.metadata });
}

/**
 * Scopes owed reconciliation, oldest attempt first. Tombstones and library-only owners must remain discoverable.
 * @param {any} database @param {{ limit?: number, includeLibrary?: boolean }} [options] @returns {Promise<Array<{ userId: string, projectId: string | null }>>}
 */
export async function readableSourceProjects(database, { limit = 200, includeLibrary = false } = {}) {
  if (!database) return [];
  const result = await database.query(`WITH scopes AS (
      SELECT DISTINCT user_id, project_id FROM evimed_product.documents WHERE kind='source' AND project_id IS NOT NULL
      UNION SELECT DISTINCT user_id, NULL::text AS project_id FROM evimed_product.documents
        WHERE $2::boolean AND kind='preferences' AND payload->>'recordType'='library-item'
    ) SELECT scopes.user_id, scopes.project_id FROM scopes
    LEFT JOIN evimed_product.documents checked ON checked.user_id=scopes.user_id AND checked.kind='preferences'
      AND checked.id='ov-resource-check:' || coalesce(scopes.project_id, 'library') AND checked.deleted_at IS NULL
    ORDER BY checked.payload->>'checkedAt' NULLS FIRST, scopes.user_id, scopes.project_id NULLS FIRST LIMIT $1`, [limit, includeLibrary]);
  return result.rows.map((/** @type {any} */ row) => ({ userId: row.user_id, projectId: row.project_id }));
}

/** How many times a document that changed under a pass is converged again before the next event is trusted to. */
const CONVERGE_RECHECKS = 3;

export class OpenVikingSourceSync {
  /**
   * @param {{ config: any, sources: any, resources: any, jobs: any, library?: any, engine?: any, lifecycle?: ((job: any) => Promise<any>) | null, now?: () => Date, report?: (code: string) => void }} dependencies
   *   `library`: the account library (`LibraryService`), or null where there is none
   */
  constructor({ config, sources, resources, jobs, library = null, engine = null, lifecycle = null, now = () => new Date(), report = () => {} }) {
    this.config = config; this.sources = sources; this.resources = resources; this.jobs = jobs; this.library = library; this.engine = engine;
    this.now = now; this.report = report; this.lifecycle = lifecycle;
    this.counters = { queued: 0, pushed: 0, removed: 0, unchanged: 0, reconciled: 0, failed: 0 };
    /** @type {{ at: string, projects: number, pushed: number, removed: number, error: string | null } | null} */
    this.lastReconcile = null;
  }

  get enabled() { return this.config.ovKnowledgeEnabled === true && Boolean(this.resources?.configured); }

  /**
   * Something happened to a document (it became readable, was replaced, was removed): queue its convergence. Never throws.
   * @param {string} userId @param {string | null | undefined} projectId @param {string | null | undefined} sourceId @param {{ library?: boolean }} [options]
   */
  async note(userId, projectId, sourceId, { library = false } = {}) {
    if (!this.enabled || !userId || !sourceId) return null;
    try {
      // A mirrored page of a compiled tree is never pushed, so its versions ask for nothing (a compile mirrors a hundred).
      if (!library) {
        const current = await this.#current(userId, sourceId).catch(() => null);
        if (isCompiledPage(current) || isResearchDatabaseSource(current)) return null;
      }
      // A key of its own per event: a job that already ran read the state as it was then, and this event is later.
      const job = await this.jobs.enqueue(userId, SOURCE_SYNC_JOB_KIND, { action: library ? "library" : "source", sourceId, projectId: projectId ?? null }, {
        idempotencyKey: `${library ? "ov-library" : "ov-source"}:${sourceId}:${this.now().getTime().toString(36)}-${randomUUID().slice(0, 8)}`,
        projectId: library ? null : projectId ?? null, maxAttempts: 8,
      });
      this.counters.queued += 1;
      return job;
    } catch (error) { this.report(codeOf(error)); return null; }
  }

  /**
   * A project was deleted: everything of it in the engine — its documents, its wiki, its graph — is owed a removal. A job of
   * the account's (the project is gone, so the job names it in its payload), retried until the engine has answered. Never throws.
   * @param {string} userId @param {string} projectId
   */
  async forgetProject(userId, projectId) {
    if (!this.enabled || !userId || !projectId) return null;
    try {
      return await this.jobs.enqueue(userId, SOURCE_SYNC_JOB_KIND, { action: "forget-project", forgottenProjectId: projectId }, { idempotencyKey: `ov-forget:${projectId}`, maxAttempts: 10, rearmFailed: true });
    } catch (error) { this.report(codeOf(error)); return null; }
  }

  /**
   * An account is being erased: one attempt at its whole resources subtree, never waited on. Its jobs go with the account, so
   * there is no queue to leave this in; what an unreachable engine keeps is unreadable by anyone else (the subtree is the
   * account's own) and is found by the operator's listing of `viking://user/`.
   * @param {string} userId
   */
  async forgetAccount(userId) {
    if (!this.enabled || !userId) return false;
    try { return await this.resources.removeTree(userId, resourcesRoot(userId)); }
    catch (error) { this.report(codeOf(error)); return false; }
  }

  /** What a readable document is pushed as. @param {string} userId @param {any} source the full record @returns {Promise<{ text: string, sha: string } | null>} */
  async #rendition(userId, source) {
    const capture = await this.sources.loadCapture(userId, source);
    if (!capture) return null;
    return {
      text: sourceRendition(source, capture),
      sha: String(source.payload.analysis.textSha256),
    };
  }

  /** The source as PostgreSQL holds it now, or null when it is gone. @param {string} userId @param {string} sourceId */
  async #current(userId, sourceId) {
    try {
      const source = await this.sources.get(userId, sourceId);
      return source && !source.deletedAt ? source : null;
    } catch (error) {
      if (/** @type {any} */ (error)?.status === 404 || codeOf(error) === "source_not_found") return null;
      throw error;
    }
  }

  /**
   * Whether a document belongs under `sources/`: readable, of a project, not a page of a compiled tree, and not a table
   * imported from the researcher's own database (`isResearchDatabaseSource`: its rows are for the project's runs to read
   * as a file, not for the engine to index across the account or the Compile to write into wiki pages).
   * @param {any} source
   */
  static pushable(source) {
    return Boolean(source && !source.deletedAt && source.projectId && sourceReadable(source.payload) && !isCompiledPage(source) && !isResearchDatabaseSource(source)
      && source.payload.analysis?.textSha256 && source.payload.analysis.generation === source.payload.generation);
  }

  /**
   * Make the engine agree with PostgreSQL about one document of a project.
   * @param {string} userId @param {string} sourceId @param {string | null} [projectId] where the document was, for one that is gone
   * @returns {Promise<{ action: "pushed" | "removed" | "unchanged" | "absent", sourceId: string }>}
   */
  async convergeSource(userId, sourceId, projectId = null) {
    // No registration lock and no transaction: the engine answers in seconds to minutes, and a lock or a transaction held
    // that long froze ingestion's publication and emptied the connection pool (2026-11-05). What the lock guarded is
    // checked afterwards instead: a document that changed while it was being pushed is converged again, and a push of a
    // stale rendition is replaced by the next one (the push is idempotent and keyed by content).
    let outcome = await this.convergeSourceCurrent(userId, sourceId, projectId);
    for (let again = 0; again < CONVERGE_RECHECKS; again += 1) {
      const settled = outcome.stamp;
      if (settled === (await this.#stamp(userId, sourceId))) break;
      outcome = await this.convergeSourceCurrent(userId, sourceId, projectId);
    }
    return { action: outcome.action, sourceId: outcome.sourceId };
  }

  /** What identifies the state of a document a pass read: its revision, or that it is gone. @param {string} userId @param {string} sourceId */
  async #stamp(userId, sourceId) {
    const source = await this.#current(userId, sourceId);
    return source ? `${source.revision}:${source.payload?.generation ?? ""}` : "gone";
  }

  /** @param {string} userId @param {string} sourceId @param {string | null} projectId
   * @returns {Promise<{ action: "pushed" | "removed" | "unchanged" | "absent", sourceId: string, stamp: string }>} */
  async convergeSourceCurrent(userId, sourceId, projectId) {
    const source = await this.#current(userId, sourceId);
    const stamp = source ? `${source.revision}:${source.payload?.generation ?? ""}` : "gone";
    const project = source?.projectId ?? projectId;
    if (!project) return { action: "absent", sourceId, stamp };
    const uri = this.resources.sourceUri(userId, project, sourceId);
    if (!OpenVikingSourceSync.pushable(source)) {
      const removed = await this.resources.removeSource(userId, uri);
      if (removed) this.counters.removed += 1;
      return { action: removed ? "removed" : "absent", sourceId, stamp };
    }
    const rendition = await this.#rendition(userId, source);
    if (!rendition) return { action: "absent", sourceId, stamp };
    const attrs = await this.resources.attrs(userId, uri);
    if (attrs?.sha === rendition.sha && attrs.rendition === renditionHash(rendition.text)) {
      this.counters.unchanged += 1; return { action: "unchanged", sourceId, stamp };
    }
    await this.resources.pushSource(userId, uri, rendition.text, { sourceId, sha: rendition.sha, docType: source.payload.docType ?? null });
    this.counters.pushed += 1;
    return { action: "pushed", sourceId, stamp };
  }

  /** The complete readable inventory and its text/rendered digests; a partial scan cannot authorize removals.
   * @param {string} userId @param {string} projectId */
  async expected(userId, projectId) {
    /** @type {Map<string, { sha: string, renditionSha: string, docType: string | null }>} */
    const expected = new Map();
    let cursor = null;
    for (let scanned = 0; scanned < SCAN_LIMIT;) {
      const page = await this.sources.list(userId, { projectId, state: "ready", limit: 100, cursor });
      for (const item of page.items) {
        scanned += 1;
        if (isCompiledPage(item) || isResearchDatabaseSource(item) || item.deletedAt) continue;
        // The list's projection leaves the text digest out; the record itself has it.
        const source = await this.#current(userId, item.id);
        if (OpenVikingSourceSync.pushable(source)) {
          const rendition = await this.#rendition(userId, source);
          if (!rendition) throw new HttpError(409, "source_capture_invalid", "The current source capture is unavailable for reconciliation.");
          expected.set(item.id, { sha: rendition.sha, renditionSha: renditionHash(rendition.text), docType: source.payload.docType ?? null });
        }
      }
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    if (cursor) throw new HttpError(422, "ov_resource_scan_incomplete", "The source reconciliation inventory exceeded its scan bound.");
    return expected;
  }

  /**
   * Compare a project's readable documents with the files under its `sources/` and repair what differs, both ways.
   * `apply: false` only reports. Empty differences certify matching expected tags, not an independent byte readback.
   * @param {string} userId @param {string} projectId @param {{ apply?: boolean }} [options]
   */
  async reconcileProject(userId, projectId, { apply = true } = {}) {
    const expected = await this.expected(userId, projectId);
    const present = new Map((await this.resources.listSources(userId, this.resources.roots(userId, projectId).sources)).map((/** @type {any} */ entry) => [entry.sourceId, entry]));
    const missing = [...expected.keys()].filter((id) => !present.has(id));
    const stale = [...expected.keys()].filter((id) => present.has(id)
      && (present.get(id).sha !== expected.get(id)?.sha || present.get(id).renditionSha !== expected.get(id)?.renditionSha));
    const extra = [...present.keys()].filter((id) => !expected.has(id));
    const report = { projectId, expected: expected.size, present: present.size, missing, stale, extra, pushed: 0, removed: 0, failed: /** @type {{ sourceId: string, code: string }[]} */ ([]) };
    if (!apply) return report;
    for (const sourceId of [...missing, ...stale, ...extra]) {
      try {
        const outcome = await this.convergeSource(userId, sourceId, projectId);
        if (outcome.action === "pushed") report.pushed += 1;
        if (outcome.action === "removed") report.removed += 1;
      } catch (error) { report.failed.push({ sourceId, code: codeOf(error) }); this.counters.failed += 1; }
    }
    this.counters.reconciled += 1;
    return report;
  }

  /** Strict shared convergence uses the complete canonical receipt inventory
   * supplied by the policy facade and verifies actual bytes after writing.
   * It never invokes library reconciliation or trusts text-only tags.
   * @param {string} userId @param {string} projectId @param {any[]} inputs */
  async reconcileInputs(userId, projectId, inputs) {
    const expected = new Map(inputs.map(input => [input.receipt.sourceId, input]));
    const root = this.resources.roots(userId, projectId).sources;
    for (const present of await this.resources.listSources(userId, root)) {
      if (!expected.has(present.sourceId)) await this.resources.removeSource(userId, present.uri);
    }
    for (const input of inputs) {
      const uri = this.resources.sourceUri(userId, projectId, input.receipt.sourceId);
      const bytes = await this.resources.download(userId, uri);
      if (!bytes || renditionHash(bytes) !== input.receipt.renditionSha256) {
        await this.resources.pushSource(userId, uri, input.text, { sourceId: input.receipt.sourceId, sha: input.receipt.textSha256 });
      }
      const verified = await this.resources.download(userId, uri);
      if (!verified || renditionHash(verified) !== input.receipt.renditionSha256) {
        throw new HttpError(409, "knowledge_source_sync_unverified", "The source rendition readback differs from the canonical receipt.");
      }
    }
    return { expected: expected.size, verified: expected.size };
  }

  /**
   * Make the engine agree with the account's library: one file per document whose read-only copy exists, the copy's own text.
   * @param {string} userId @param {{ apply?: boolean }} [options]
   */
  async reconcileLibrary(userId, { apply = true } = {}) {
    // No library lock or transaction around the engine calls (see `convergeSource`): a pass reads the account's library,
    // then pushes; a document that changed meanwhile is corrected by the next pass, which the change itself queues.
    return this.reconcileLibraryCurrent(userId, { apply });
  }

  /** @param {string} userId @param {{ apply?: boolean }} [options] */
  async reconcileLibraryCurrent(userId, { apply = true } = {}) {
    const report = { expected: 0, present: 0, missing: /** @type {string[]} */ ([]), stale: /** @type {string[]} */ ([]), extra: /** @type {string[]} */ ([]), pushed: 0, removed: 0, failed: /** @type {{ sourceId: string, code: string }[]} */ ([]) };
    if (!this.library) return report;
    // The engine holds the account's whole library under one root, whatever each document applies to: what a project may see of
    // it is decided where the project asks (`kb_browse`), never by what is pushed here.
    const entries = (await this.library.accountScope(userId)).filter((/** @type {any} */ entry) => entry.status === "ready" && entry.textSha256);
    const expected = new Map(entries.map((/** @type {any} */ entry) => [entry.sourceId, entry]));
    const present = new Map((await this.resources.listSources(userId, this.resources.roots(userId, "-").library)).map((/** @type {any} */ entry) => [entry.sourceId, entry]));
    report.expected = expected.size; report.present = present.size;
    report.missing = [...expected.keys()].filter((id) => !present.has(id));
    report.stale = [...expected.keys()].filter((id) => present.has(id) && present.get(id).sha !== expected.get(id).textSha256);
    report.extra = [...present.keys()].filter((id) => !expected.has(id));
    if (!apply) return report;
    for (const sourceId of [...report.missing, ...report.stale]) {
      try {
        const text = await readFile(path.join(this.library.libraryDir(userId), sourceId, "index.md"), "utf8");
        await this.resources.pushSource(userId, this.resources.libraryUri(userId, sourceId), text, { sourceId, sha: expected.get(sourceId).textSha256, docType: "library" });
        report.pushed += 1; this.counters.pushed += 1;
      } catch (error) { report.failed.push({ sourceId, code: codeOf(error) }); this.counters.failed += 1; }
    }
    for (const sourceId of report.extra) {
      try { if (await this.resources.removeSource(userId, this.resources.libraryUri(userId, sourceId))) { report.removed += 1; this.counters.removed += 1; } }
      catch (error) { report.failed.push({ sourceId, code: codeOf(error) }); this.counters.failed += 1; }
    }
    return report;
  }

  /** Run one queued job. @param {{ userId: string, projectId?: string | null, payload: any }} job */
  async runJob(job) {
    if (job.payload?.action === "lifecycle") return this.runLifecycleJob(job);
    if (!this.enabled) return { skipped: "disabled" };
    const ready = this.engine?.ready?.("knowledge");
    // Pushing needs the engine to answer, not its Compile: only "no answer" postpones a push.
    if (ready && !ready.ok && /^memory_index_|_api_key_/.test(String(ready.code))) throw Object.assign(new Error("The engine is not answering."), { code: ready.code });
    if (job.payload?.action === "library") {
      const result = await this.reconcileLibrary(job.userId);
      if (result.failed.length) throw Object.assign(new Error("Some library resources could not be synchronised."), { code: "ov_resource_sync_partial" });
      return result;
    }
    if (job.payload?.action === "forget-project") {
      const removed = await this.resources.removeTree(job.userId, this.resources.roots(job.userId, String(job.payload.forgottenProjectId)).project);
      return { action: removed ? "removed" : "absent", projectId: job.payload.forgottenProjectId };
    }
    return this.convergeSource(job.userId, String(job.payload?.sourceId ?? ""), job.payload?.projectId ?? job.projectId ?? null);
  }

  /** The validated account epoch owns the SQL changes of a lifecycle event; the engine is reached after it has committed.
   * @param {{ userId: string, payload: any }} job */
  async runLifecycleJob(job) {
    // Phase 1, inside the database: the account fence and the lifecycle's own SQL (a short transaction, under the
    // registration guards in their fixed order). Phase 2, outside it: the engine requests, which may take minutes.
    const sql = async () => {
      const lifecycle = await this.lifecycle?.(job);
      if (lifecycle === false) return { skipped: "obsolete-account" };
      return { runtimeReplica: lifecycle?.runtimeReplica };
    };
    const database = this.sources.documents?.database;
    /** @type {any} */
    let phase;
    if (!database) phase = await sql();
    else {
      const epoch = () => database.transaction((/** @type {any} */ client) => database.withTransactionClient(client, async () => {
        if (!(await this.#accountCurrent(client, job))) return { skipped: "obsolete-account" };
        return sql();
      }));
      if (job.payload.scope !== "source" || typeof this.sources.withRegistrationLocks !== "function") phase = await epoch();
      else {
        const current = await this.sources.documents.get(job.userId, "source", job.payload.sourceId, { includeDeleted: true });
        // Own every JS/advisory guard before the account -> jobs -> source row fences.
        const keys = [`library:${job.userId}`, `source:${job.userId}:${job.payload.sourceId}`];
        if (current?.payload.familyId) keys.push(`family:${job.userId}:${current.payload.familyId}`);
        phase = await this.sources.withRegistrationLocks(keys, epoch);
      }
    }
    if (phase.skipped) return phase;
    const runtimeReplica = phase.runtimeReplica;
    if (!this.enabled) return { lifecycle: true, skipped: "engine-disabled", ...(runtimeReplica ? { runtimeReplica } : {}) };
    const sourceScope = job.payload.scope === "source";
    if (sourceScope) await this.convergeSource(job.userId, job.payload.sourceId, job.payload.projectId);
    let library = await this.reconcileLibrary(job.userId);
    // The fence of the first phase held while the SQL ran; the engine work after it can overlap an account's deletion or
    // re-creation. Looked at again, and if the account is no longer the one the event named, the engine is made to agree
    // with what PostgreSQL holds now (the account's documents are gone, so the pass removes what it just wrote).
    if (database && !(await this.#accountCurrent(database, job))) {
      if (sourceScope) await this.convergeSource(job.userId, job.payload.sourceId, job.payload.projectId);
      library = await this.reconcileLibrary(job.userId);
    }
    if (library.failed.length) throw Object.assign(new Error("Some library resources could not be synchronised."), { code: "ov_resource_sync_partial" });
    return { lifecycle: true, library, ...(runtimeReplica ? { runtimeReplica } : {}) };
  }

  /** Whether the account is still the incarnation the event was written for. `runner` is a client (shared lock) or the database.
   * @param {any} runner @param {{ userId: string, payload: any }} job */
  async #accountCurrent(runner, job) {
    const shared = typeof runner.release === "function" ? " FOR SHARE" : "";
    const account = await runner.query(`SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1${shared}`, [job.userId]);
    return Boolean(job.payload.accountCreatedAt) && account.rows[0]?.generation === job.payload.accountCreatedAt;
  }

  /**
   * The timer's pass: every project that has readable documents, a bounded number per pass, oldest check first.
   * @param {{ projects: () => Promise<Array<{ userId: string, projectId: string | null }>>, limit?: number }} options
   */
  async reconcileAll({ projects, limit = 50 }) {
    if (!this.enabled) return null;
    const summary = { at: this.now().toISOString(), projects: 0, pushed: 0, removed: 0, error: /** @type {string | null} */ (null) };
    try {
      const users = new Set();
      for (const { userId, projectId } of (await projects()).slice(0, limit)) {
        users.add(userId);
        let errorCode = null;
        try {
          if (projectId) {
            const report = await this.reconcileProject(userId, projectId);
            summary.projects += 1; summary.pushed += report.pushed; summary.removed += report.removed;
            if (report.failed.length) errorCode = "ov_resource_sync_partial";
          } else {
            const report = await this.reconcileLibrary(userId);
            summary.pushed += report.pushed; summary.removed += report.removed;
            users.delete(userId);
            if (report.failed.length) errorCode = "ov_resource_sync_partial";
          }
        } catch (error) { errorCode = codeOf(error); }
        if (errorCode) { summary.error = errorCode; this.report(errorCode); }
        await this.recordReconciliation(userId, projectId, errorCode);
      }
      for (const userId of users) {
        const report = await this.reconcileLibrary(userId);
        summary.pushed += report.pushed; summary.removed += report.removed;
      }
    } catch (error) { summary.error = codeOf(error); this.report(summary.error); }
    this.lastReconcile = summary;
    return summary;
  }

  /** Persist attempts, including failures, so one unavailable scope cannot starve the rest after a restart.
   * @param {string} userId @param {string | null} projectId @param {string | null} error */
  async recordReconciliation(userId, projectId, error) {
    const documents = this.sources.documents;
    if (!documents) return;
    const id = `ov-resource-check:${projectId ?? "library"}`;
    const current = await documents.get(userId, "preferences", id);
    await documents.put(userId, "preferences", id, { recordType: "ov-resource-check", checkedAt: this.now().toISOString(), error },
      { expectedRevision: current?.revision ?? 0, projectId, telemetry: Boolean(current) });
  }

  status() { return { enabled: this.enabled, ...this.counters, lastReconcile: this.lastReconcile }; }
}

/** The leased worker of `ov-resource-sync` jobs, and the timer of the reconciliation. */
export class OpenVikingSourceSyncWorker {
  /** @param {{ jobs: any, service: OpenVikingSourceSync, projects?: (() => Promise<Array<{ userId: string, projectId: string }>>) | null, pollMs?: number, leaseMs?: number, reconcileMs?: number }} dependencies */
  constructor({ jobs, service, projects = null, pollMs = 2000, leaseMs = 300_000, reconcileMs = 900_000 }) {
    if (!jobs || !service) throw new TypeError("OpenVikingSourceSyncWorker dependencies are required.");
    this.jobs = jobs; this.service = service; this.projects = projects; this.pollMs = pollMs; this.leaseMs = leaseMs; this.reconcileMs = reconcileMs;
    this.workerId = `ov-resource-sync-${randomUUID()}`;
    // A replica that waits for its project's runtime is a deferral of the job ledger, bounded by the deployment's configuration.
    const config = service.config ?? {};
    configureJobRetryPolicy(SOURCE_SYNC_JOB_KIND, { capMs: config.knowledgeSourceReplicaDeferCapMs, maxDeferrals: config.knowledgeSourceReplicaMaxDeferrals });
    /** @type {Promise<number> | null} */ this.legacyReplicaAdoption = null;
    /** @type {any} */ this.timer = null;
    /** @type {any} */ this.reconcileTimer = null;
    /** @type {Promise<any> | null} */ this.running = null;
    /** @type {Promise<any> | null} */ this.reconciling = null;
    /** @type {string | null} */ this.lastError = null;
    /** @type {string | null} */ this.lastCompletedAt = null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.pollMs);
    this.timer.unref();
    if (this.projects) {
      this.reconcileTimer = setInterval(() => { void this.reconcile(); }, this.reconcileMs);
      this.reconcileTimer.unref();
    }
    void this.tick();
  }

  reconcile() {
    if (this.reconciling || !this.projects) return this.reconciling;
    this.reconciling = this.service.reconcileAll({ projects: this.projects }).catch(() => null).finally(() => { this.reconciling = null; });
    return this.reconciling;
  }

  async tick() {
    if (this.running) return this.running;
    this.running = this.#tick().catch((/** @type {any} */ error) => { this.lastError = codeOf(error); return null; }).finally(() => { this.running = null; });
    return this.running;
  }

  /**
   * Once per worker, before its first claim: the source jobs an earlier build ended `failed` with `source_runtime_replica_pending`
   * are given back to the queue with one attempt left, so they continue as deferrals. That build re-armed them every fifteen minutes
   * with a fresh attempt budget (E7 C-14); this build never ends a job with that code (a waiting replica is a deferral, and the
   * deferrals end in `product_job_deferrals_exhausted`), so no row can return to the state this reads and running it again finds
   * nothing. The attempt count is not reset: the job keeps the attempts it spent, less the one it is given.
   * @returns {Promise<number>} how many were given back
   */
  async adoptLegacyReplicaFailures() {
    if (!this.jobs.database) return 0;
    const result = await this.jobs.database.query(`UPDATE evimed_product.jobs SET status='queued',attempts=LEAST(attempts,max_attempts-1),
        run_after=clock_timestamp(),finished_at=NULL,updated_at=clock_timestamp(),lease_token=NULL,lease_expires_at=NULL
      WHERE kind=$1 AND status='failed' AND payload->>'action'='lifecycle' AND payload->>'scope'='source'
        AND error->>'code'='source_runtime_replica_pending'`, [SOURCE_SYNC_JOB_KIND]);
    return result?.rowCount ?? 0;
  }

  async #tick() {
    if (!this.service.enabled && !this.service.lifecycle) return null;
    this.legacyReplicaAdoption ??= this.adoptLegacyReplicaFailures().catch(() => 0);
    await this.legacyReplicaAdoption;
    const job = await this.jobs.claim([SOURCE_SYNC_JOB_KIND], this.workerId, { leaseMs: this.leaseMs });
    if (!job) return null;
    try {
      const result = await this.service.runJob(job);
      if (["deferred", "retryable-failure"].includes(result?.runtimeReplica?.state)) {
        throw Object.assign(new Error("The committed source is waiting for its runtime replica."), { code: "source_runtime_replica_pending" });
      }
      await this.jobs.finish(job.userId, job.id, job.leaseToken, result);
      this.lastError = null;
      this.lastCompletedAt = new Date().toISOString();
      return result;
    } catch (error) {
      const code = codeOf(error);
      this.lastError = code;
      this.service.counters.failed += 1;
      // A document id that cannot be a path will not become one by waiting.
      const terminal = code === "source_id_invalid";
      // A committed source waiting for its project's runtime never started the work this attempt was for: a deferral, which spends
      // no attempt and is bounded by its own count with a growing wait (the ledger's `decideJobFailure`).
      const waiting = code === "source_runtime_replica_pending";
      try {
        await this.jobs.fail(job.userId, job.id, job.leaseToken, { code, message: "The document could not be synchronised with the engine." },
          waiting ? { retry: true, refundAttempt: true, delayMs: 5000 }
            : { retry: !terminal, delayMs: terminal ? 0 : Math.min(600_000, 5000 * 2 ** Math.min(job.attempts, 7)) });
      } catch (/** @type {any} */ failure) {
        if (failure?.code !== "product_job_lease_lost") throw failure;
      }
      return null;
    }
  }

  status() { return { running: Boolean(this.running), lastError: this.lastError, lastCompletedAt: this.lastCompletedAt }; }

  pause() {
    if (this.timer) clearInterval(this.timer);
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    this.timer = null; this.reconcileTimer = null;
  }

  async close() {
    this.pause();
    await Promise.all([this.running, this.reconciling].filter(Boolean));
  }}
