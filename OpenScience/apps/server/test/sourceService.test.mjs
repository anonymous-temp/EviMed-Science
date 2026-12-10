import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { HttpError } from "../src/security.mjs";
import { createKnowledgeBaseEntries } from "../src/knowledgeBaseEntries.mjs";
import { normalizeSourceText, projectSourceUnderstandingOutput, sourceUnderstandingAuditSample, sourceUnderstandingSchema,
  validateSourceUnderstanding, SOURCE_TYPES as DOMAIN_SOURCE_TYPES } from "@evimed/domain";
import { projectSourceDerivedRecord, projectSourceManifestRecord, readCopyOf, sourceIdFor, sourceIndexDocument, sourceOmissionRecord, sourceReadable, sourceStateOf, understandingPending, SOURCE_DEPTHS, SOURCE_STATES, SOURCE_TYPES,
  SourceService } from "../src/sourceService.mjs";

// The lease, replay and account-generation fences need a real database, so they
// live in `sourceFolderSync.integration.test.mjs` — the only shape the durable
// step (`scripts/ops/test-product-state.mjs`) collects.

class MemoryDocuments {
  constructor() { this.rows = new Map(); }
  key(userId, kind, id) { return `${userId}:${kind}:${id}`; }
  async get(userId, kind, id) { return this.rows.get(this.key(userId, kind, id)) ?? null; }
  async list(userId, kind, { projectId, filter = {}, limit = 50 } = {}) {
    const items = [...this.rows.values()].filter((row) => row.userId === userId && row.kind === kind
      && (projectId === undefined || row.projectId === projectId)
      && Object.entries(filter).every(([key, value]) => row.payload[key] === value));
    return { items: items.slice(0, limit), nextCursor: items.length > limit ? "next" : null };
  }
  async put(userId, kind, id, payload, { expectedRevision, projectId = null, restoreDeleted = false }) {
    const key = this.key(userId, kind, id);
    const current = this.rows.get(key);
    if ((current?.revision ?? 0) !== expectedRevision) {
      const error = new Error("revision conflict");
      error.code = "product_revision_conflict";
      throw error;
    }
    const row = { id, kind, userId, projectId, payload, ...(restoreDeleted ? { deletedAt: null } : {}), revision: expectedRevision + 1,
      createdAt: current?.createdAt ?? "2026-09-06T00:00:00.000Z", updatedAt: "2026-09-06T00:00:00.000Z" };
    this.rows.set(key, row);
    return row;
  }
  async remove(userId, kind, id, expectedRevision) {
    const current = await this.get(userId, kind, id);
    if (!current || current.revision !== expectedRevision) throw new Error("revision conflict");
    this.rows.delete(this.key(userId, kind, id));
    return { ...current, revision: expectedRevision + 1, deletedAt: "2026-09-06T01:00:00.000Z" };
  }
}

class MemoryJobs {
  constructor() { this.enqueued = []; this.leaseHeld = true; this.leaseChecks = 0; this.leaseDepth = 0; }
  async enqueue(userId, kind, payload, options) {
    const existing = this.enqueued.find((job) => job.userId === userId && job.options.idempotencyKey === options.idempotencyKey);
    if (existing) return existing;
    // Whether this enqueue rode the same transaction as the write that made it
    // necessary. Postgres decides that for real; here the call stack does.
    const job = { id: `job-${this.enqueued.length + 1}`, userId, kind, payload, options, status: "queued",
      enqueuedInLease: this.leaseDepth > 0 };
    this.enqueued.push(job);
    return job;
  }
  async withLease(_userId, _id, _leaseToken, operation) {
    this.leaseChecks += 1;
    if (!this.leaseHeld) return null;
    this.leaseDepth += 1;
    try { return await operation({ query: async () => ({ rows: [], rowCount: 0 }) }); }
    finally { this.leaseDepth -= 1; }
  }
}

/** The parts of `ProductJobs` this file needs to observe a run's whole life:
 * an idempotent enqueue that re-arms only a `failed` row (productJobs.mjs:31-38)
 * and a claim that picks only a `queued` one (productJobs.mjs:69-81). Modelling
 * those two rules is what makes a job finished at a key the service will
 * recompute visible here instead of only in production. */
class LedgerJobs {
  constructor() { this.rows = []; }
  async enqueue(userId, kind, payload, options) {
    const existing = this.rows.find((row) => row.userId === userId && row.options.idempotencyKey === options.idempotencyKey);
    if (existing) {
      if (options.rearmFailed && existing.status === "failed") { existing.status = "queued"; existing.payload = payload; }
      return existing;
    }
    const row = { id: `job-${this.rows.length + 1}`, userId, kind, projectId: options.projectId ?? null,
      payload, options, status: "queued", leaseToken: `lease-${this.rows.length + 1}` };
    this.rows.push(row);
    return row;
  }
  /** @param {string[]} kinds */
  async claim(kinds) {
    const row = this.rows.find((item) => kinds.includes(item.kind) && item.status === "queued");
    if (row) row.status = "running";
    return row ?? null;
  }
  async withLease(userId, id, leaseToken, operation) {
    const row = this.rows.find((item) => item.id === id && item.userId === userId
      && item.leaseToken === leaseToken && item.status === "running");
    if (!row) return null;
    return operation({ query: async () => ({ rows: [], rowCount: 0 }) });
  }
  async finish(userId, id, leaseToken, result) {
    const row = this.rows.find((item) => item.id === id && item.userId === userId && item.leaseToken === leaseToken);
    if (!row || row.status !== "running") throw new HttpError(409, "product_job_lease_lost", "This worker no longer owns the job.");
    row.status = "succeeded";
    row.result = result;
    return row;
  }
  /** The ingest queue also carries registration jobs, so claim until it hands
   * over a folder sync rather than assuming the order. */
  async claimFolderSync() {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const next = await this.claim(["ingest"]);
      if (!next) return null;
      if (next.payload.action === "source-folder-sync") return next;
    }
    return null;
  }
}

/** A directory whose pages and provider hashes the test controls outright. */
class FakeOpenList {
  constructor(pages = [[]]) { this.pages = pages; this.calls = []; }
  async list(userId, remotePath, { page = 1, perPage = 100 } = {}) {
    this.calls.push({ userId, remotePath, page, perPage });
    const entries = this.pages[page - 1] ?? [];
    return { entries, nextCursor: page < this.pages.length ? String(page + 1) : null };
  }
}

const remoteFile = (name, hash, overrides = {}) => ({ path: `/papers/${name}`, name, size: 2048,
  mtime: "2026-09-06T00:00:00.000Z", entryType: "file", providerHash: `sha256:${hash.repeat(64).slice(0, 64)}`, ...overrides });

const syncJob = (folder, job) => ({ id: job.id, kind: "ingest", userId: "user-one", projectId: folder.projectId,
  leaseToken: "lease-one", payload: job.payload });

function fixture() {
  const documents = new MemoryDocuments();
  const jobs = new MemoryJobs();
  const service = new SourceService(documents, jobs, {
    extractorVersion: "evimed-analysis-1.0.0",
    now: () => new Date("2026-09-06T01:00:00.000Z"),
  });
  return { documents, jobs, service };
}

test("trusted record notes reuse unchanged intake and publish changed text at the same logical path without changing ordinary note creation", async () => {
  const { documents, service } = fixture();
  const user = { id: "reader" }; const project = { id: "evimed-library" };
  const entries = createKnowledgeBaseEntries({ sources: service,
    write: async ({ rel, buffer, meta }) => service.register(user.id, { projectId: project.id, path: rel, logicalPath: meta.logicalPath,
      connector: { type: "upload", id: "personal-library" }, title: meta.title,
      sha256: createHash("sha256").update(buffer).digest("hex"), size: buffer.length,
      mimeType: "text/markdown", mtime: "2026-11-03T00:00:00.000Z" }),
    readWeb: async () => { throw new Error("A readable-record snapshot never fetches full text."); }, readFile: async () => Buffer.alloc(0),
  });
  const input = { user, project, title: "Original title", body: "Current abstract.", stableKey: "evimed-search:literature:one" };
  const first = await entries.addNote(input);
  const again = await entries.addNote(input);
  assert.equal(again.source.id, first.source.id); assert.equal(again.duplicate, true);
  const changed = await entries.addNote({ ...input, title: "Updated title", body: "Updated abstract." });
  assert.notEqual(changed.source.id, first.source.id); assert.equal(changed.duplicate, false);
  assert.equal(changed.source.payload.logicalPath ?? changed.source.payload.paths[0], first.source.payload.logicalPath ?? first.source.payload.paths[0]);
  assert.equal(changed.source.payload.familyId, first.source.payload.familyId);
  assert.equal(changed.source.payload.version, 2);
  assert.equal((await documents.get(user.id, "source", first.source.id)).payload.publication.current, false);
  const distinct = await entries.addNote({ ...input, stableKey: "evimed-search:literature:two" });
  assert.notEqual(distinct.source.id, first.source.id);
  const ordinary = { user, project, title: "Original title", body: "Current abstract." };
  assert.notEqual((await entries.addNote(ordinary)).source.id, (await entries.addNote(ordinary)).source.id);
  const longTitle = `${"Long original title ".repeat(23)}ending`;
  const long = await entries.addNote({ ...input, title: longTitle });
  assert.equal(long.source.payload.title, longTitle);
  assert.equal(projectSourceManifestRecord(long.source).display.title, longTitle);
  await assert.rejects(entries.addNote({ ...ordinary, title: longTitle }), { code: "source_note_invalid" });
  await assert.rejects(entries.addNote({ ...input, title: "x".repeat(2001) }), { code: "source_note_invalid" });
});

const upload = (overrides = {}) => ({
  projectId: "project-one",
  connector: { type: "upload", id: "project-one-library" },
  path: "knowledge-base/我的研究方案.docx",
  size: 4096,
  mtime: "2026-09-06T00:00:00.000Z",
  mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  sha256: "a".repeat(64),
  ...overrides,
});

test("source catalog is the one list of document types, and the four bounded depths", () => {
  assert.equal(new Set(SOURCE_TYPES).size, SOURCE_TYPES.length);
  assert.deepEqual(SOURCE_TYPES, [...DOMAIN_SOURCE_TYPES]);
  // Next to the research types: the documents a researcher hands over that are not research.
  for (const wanted of ["policy-document", "drug-label", "administrative-record", "webpage", "code", "document", "dataset", "published-paper"]) assert.ok(SOURCE_TYPES.includes(wanted), wanted);
  // The upload refuses recordings, so they are not types.
  assert.ok(!SOURCE_TYPES.includes("audio-recording") && !SOURCE_TYPES.includes("video-recording"));
  assert.deepEqual(SOURCE_DEPTHS, ["skip", "index_only", "structured", "deep"]);
});

test("registering an upload creates a traceable manifest and one idempotent ingest job", async () => {
  const { service, jobs } = fixture();
  const result = await service.register("user-one", upload());

  assert.equal(result.duplicate, false);
  assert.equal(result.source.projectId, "project-one");
  assert.equal(result.source.payload.status, "queued");
  // The first pass knows the format and nothing in the name: 「我的研究方案.docx」 is a document until it is read.
  assert.equal(result.source.payload.docType, "document");
  assert.equal(result.source.payload.depth, "structured");
  assert.equal(result.source.payload.extractorVersion, "evimed-analysis-1.0.0");
  assert.equal(result.source.payload.fingerprint.sha256, "a".repeat(64));
  assert.ok(result.source.payload.reasons.length > 0);
  assert.equal(jobs.enqueued.length, 1);
  assert.equal(jobs.enqueued[0].kind, "ingest");
  assert.equal(jobs.enqueued[0].options.projectId, "project-one");
});

test("a source's id is named by its project and its bytes' digest, which is how a caller that holds the bytes finds the source its upload became", async () => {
  const { service } = fixture();
  const sha256 = "c".repeat(64);
  const { source } = await service.register("user-one", upload({ sha256 }));
  assert.equal(source.id, sourceIdFor("project-one", sha256));
  assert.notEqual(sourceIdFor("project-two", sha256), source.id, "the same bytes in another project are another source");
  assert.match(source.id, /^src_[a-f0-9]{32}$/);
});

test("a source's state is the page's three words, and a document that cannot be used and will not be read is none of them", () => {
  assert.deepEqual(["queued", "parsing", "complete", "needs_attention", "failed", "missing", "canceled"].map((status) => sourceStateOf({ status })),
    ["reading", "reading", "ready", "attention", "attention", "unavailable", "unavailable"]);
  // Read as soon as the text is captured, while the understanding still runs; and a read generation the source moved past is not readable.
  assert.equal(sourceStateOf({ status: "parsing", generation: 2, analysis: { readAt: "2026-09-06T00:00:00Z", generation: 2 } }), "ready");
  assert.equal(sourceStateOf({ status: "parsing", generation: 3, analysis: { readAt: "2026-09-06T00:00:00Z", generation: 2 } }), "reading");
  assert.equal(sourceStateOf(null), "unavailable");
  for (const state of SOURCE_STATES) assert.ok(["reading", "ready", "attention"].includes(state));
});

test("exact content is deduplicated while a changed path remains in one version family", async () => {
  const { service, jobs } = fixture();
  const first = await service.register("user-one", upload());
  const duplicate = await service.register("user-one", upload({ path: "knowledge-base/copy.docx" }));
  const changed = await service.register("user-one", upload({ sha256: "b".repeat(64), size: 8192 }));

  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.source.id, first.source.id);
  assert.deepEqual(duplicate.source.payload.paths.sort(), ["knowledge-base/copy.docx", "knowledge-base/我的研究方案.docx"].sort());
  assert.equal(changed.duplicate, false);
  assert.equal(changed.source.payload.familyId, first.source.payload.familyId);
  assert.equal(changed.source.payload.version, 2);
  assert.equal(jobs.enqueued.length, 2, "an exact duplicate must not enqueue extraction twice");
});

test("a file that arrives with new bytes tells what rests on the document it replaces, once, and never costs the registration", async () => {
  const events = [];
  const reported = [];
  const documents = new MemoryDocuments();
  const jobs = new MemoryJobs();
  let failing = false;
  const service = new SourceService(documents, jobs, { now: () => new Date("2026-09-06T01:00:00.000Z"), report: (code) => reported.push(code),
    afterReplace: async (event) => { events.push(event); if (failing) throw Object.assign(new Error("impact store down"), { code: "product_state_unavailable" }); } });
  const first = await service.register("user-one", upload());
  assert.deepEqual(events, [], "a first document replaces nothing");
  await service.register("user-one", upload());
  assert.deepEqual(events, [], "the same bytes read again replace nothing");
  const second = await service.register("user-one", upload({ sha256: "b".repeat(64), size: 8192 }));
  const replacementJobs = () => jobs.enqueued.filter(job => job.payload.action === "source-replace");
  assert.equal(events.length, 0, "replacement is committed durably before callbacks");
  const replay = job => service.consumeReplacement({ ...job, projectId: job.options.projectId });
  await replay(replacementJobs()[0]);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], { userId: "user-one", projectId: "project-one",
    logicalPath: first.source.payload.paths[0], familyId: first.source.payload.familyId, sourceRetired: true, sourceGeneration: 2,
    replaced: { sourceId: first.source.id, sha256: "a".repeat(64), version: 1 },
    by: { sourceId: second.source.id, version: 2, at: "2026-09-06T01:00:00.000Z" } });
  assert.equal("replaces" in second, false, "the event is not part of what the caller is handed");
  await service.register("user-one", upload({ sha256: "b".repeat(64), size: 8192 }));
  assert.equal(events.length, 1, "the same replacement again is not a second one");
  failing = true;
  const third = await service.register("user-one", upload({ sha256: "d".repeat(64), size: 9000 }));
  assert.equal(third.duplicate, false);
  assert.equal(third.source.payload.version, 3);
  await assert.rejects(replay(replacementJobs()[1]), /impact store down/);
  failing = false;
  assert.equal(events[1].replaced.sourceId, second.source.id, "what rests on the newest earlier version is told, since older ones were told before");
  assert.deepEqual(reported, [], "callback failure propagates for durable worker retry");
  const other = await service.register("user-one", upload({ path: "knowledge-base/another-file.docx", sha256: "e".repeat(64) }));
  assert.equal(other.duplicate, false);
  assert.equal(events.length, 2, "a different file is not a replacement");
});

test("parser coverage is separate from the unperformed understanding omission audit", async () => {
  const { service } = fixture();
  const registered = await service.register("user-one", upload());
  // A protocol is read in depth, which is where the stricter failure threshold applies.
  const source = await service.override("user-one", registered.source.id, { expectedRevision: registered.source.revision,
    docType: "research-protocol", depth: "deep", reason: "The researcher says this is a protocol." });
  const processing = await service.beginIngestion("user-one", source.id, { generation: source.payload.generation });
  const units = Array.from({ length: 20 }, (_, index) => ({
    id: `page-${index + 1}`,
    unitType: "page",
    status: index === 0 ? "failed" : "extracted",
    itemIds: index === 0 ? [] : [`claim-${index + 1}`],
  }));
  const reviewed = await service.recordExtraction("user-one", source.id, {
    expectedRevision: processing.revision,
    extractor: { name: "evimed-extract", version: "evimed-extract@0.5.0", parser: "api" },
    units,
    summary: "A protocol about a randomized clinical study.",
    facts: 9,
    methods: 2,
  });
  assert.equal(reviewed.payload.coverage.total, 20);
  assert.equal(reviewed.payload.coverage.accounted, 20);
  assert.equal(reviewed.payload.coverage.accountedPercent, 100);
  assert.equal(reviewed.payload.coverage.percent, 95);
  assert.equal(reviewed.payload.coverage.parserFailureRate, 0.05);
  assert.equal(reviewed.payload.coverage.omissionRate, null);
  assert.equal(reviewed.payload.omissionAudit.status, "not_run");
  assert.equal(reviewed.payload.status, "complete");

  const queued = await service.retry("user-one", source.id, { expectedRevision: reviewed.revision });
  const reprocessing = await service.beginIngestion("user-one", source.id, { generation: queued.payload.generation });
  const incomplete = await service.recordExtraction("user-one", source.id, {
    expectedRevision: reprocessing.revision,
    extractor: { name: "evimed-extract", version: "evimed-extract@0.5.0", parser: "api" },
    units: units.map((unit, index) => index < 2 ? { ...unit, status: "failed", itemIds: [] } : unit),
    summary: "A protocol about a randomized clinical study.",
    facts: 8,
    methods: 2,
  });
  assert.equal(incomplete.payload.coverage.parserFailureRate, 0.1);
  assert.equal(incomplete.payload.coverage.omissionRate, null);
  assert.equal(incomplete.payload.status, "needs_attention");
});

test("a user override is versioned, explainable and schedules selective reprocessing", async () => {
  const { service, jobs } = fixture();
  const { source } = await service.register("user-one", upload());
  const updated = await service.override("user-one", source.id, {
    expectedRevision: source.revision,
    docType: "lecture-slides",
    depth: "structured",
    reason: "This folder contains teaching material.",
  });
  assert.equal(updated.payload.docType, "lecture-slides");
  assert.equal(updated.payload.depth, "structured");
  assert.equal(updated.payload.status, "queued");
  assert.equal(updated.payload.override.reason, "This folder contains teaching material.");
  assert.equal(jobs.enqueued.length, 2);
  assert.equal(jobs.enqueued[1].payload.sourceGeneration, updated.payload.generation);
});

test("a disappeared upstream source retains its derived understanding", async () => {
  const { service } = fixture();
  const { source } = await service.register("user-one", upload());
  const processing = await service.beginIngestion("user-one", source.id, { generation: source.payload.generation });
  const complete = await service.recordExtraction("user-one", source.id, {
    expectedRevision: processing.revision,
    extractor: { name: "plain-text", version: "1.0.0", parser: "local" },
    units: [{ id: "chunk-1", unitType: "chunk", status: "extracted", itemIds: ["fact-1"] }],
    summary: "Preserved derived summary.", facts: 1, methods: 0,
  });
  const missing = await service.markMissing("user-one", source.id, { expectedRevision: complete.revision });
  assert.equal(missing.payload.status, "missing");
  assert.equal(missing.payload.outputs.summary, "Preserved derived summary.");
  assert.ok(missing.payload.missingAt);
});

test("cancel and retry preserve lifecycle while deletion requires a durable transaction", async () => {
  const { service, jobs } = fixture();
  const { source } = await service.register("user-one", upload());
  const canceled = await service.cancel("user-one", source.id, { expectedRevision: source.revision });
  assert.equal(canceled.payload.status, "canceled");

  const retried = await service.retry("user-one", source.id, { expectedRevision: canceled.revision });
  assert.equal(retried.payload.status, "queued");
  assert.equal(jobs.enqueued.at(-1).options.rearmFailed, true);

  await assert.rejects(service.remove("user-one", source.id, { expectedRevision: retried.revision }), { code: "source_state_unavailable" });
});

test("the connector vocabulary no longer names a local agent that does not ship", async () => {
  const { service } = fixture();
  await assert.rejects(service.register("user-one", upload({ connector: { type: "local-agent", id: "desktop" } })),
    { code: "source_connector_invalid" }, "a connector nothing can read must not be registrable");
  const accepted = await service.register("user-one", upload({ connector: { type: "openlist", id: "/papers/a.pdf" } }));
  assert.equal(accepted.source.payload.connector.type, "openlist");
});

test("no file is refused for what it is called: every one is registered and queued to be read", async () => {
  // GA07 / GA23, 2026-10-12: a closed list of twenty-nine extensions answered 415 here, for a project's source code, a
  // notebook, an archive, a recording and a name with no extension alike.
  const { service, jobs } = fixture();
  const names = ["指南.pdf", "说明书.docx", "讲课.pptx", "数据.xlsx", "扫描.jpg", "书.epub", "页面.html", "笔记.md", "剂量.csv",
    "app.ts", "analysis.ipynb", "pyproject.toml", "paper.tex", "letter.eml", "Makefile", "LICENSE", "src.zip", "cohort.sav", "查房录音.m4a", "visit.mp4"];
  for (const [index, name] of names.entries()) {
    const registered = await service.register("user-one", upload({ path: `knowledge-base/${name}`, sha256: index.toString(16).padStart(2, "0").repeat(32) }));
    assert.equal(registered.source.payload.status, "queued", name);
  }
  assert.equal(jobs.enqueued.length, names.length, "each has a job that reads it, or keeps it as it is");
  const typed = async (name) => {
    const { payload } = (await service.register("user-one", upload({ path: `knowledge-base/${name}`, sha256: names.indexOf(name).toString(16).padStart(2, "0").repeat(32) }))).source;
    return [payload.docType, payload.depth];
  };
  assert.deepEqual(await typed("app.ts"), ["code", "structured"]);
  assert.deepEqual(await typed("letter.eml"), ["message-export", "structured"]);
  assert.deepEqual(await typed("Makefile"), ["document", "structured"], "a name nobody listed is a document until it is read");
  assert.deepEqual(await typed("src.zip"), ["document", "structured"]);
  assert.deepEqual(await typed("查房录音.m4a"), ["other", "skip"], "nothing reads a recording: it is kept as an original");
  // What registration still refuses is not about the format.
  await assert.rejects(service.register("user-one", upload({ path: "../outside.md" })), { code: "source_path_invalid" });
  await assert.rejects(service.register("user-one", upload({ path: "knowledge-base/big.zip", size: 3 * 1024 * 1024 * 1024 })), { code: "source_size_invalid" });
});

test("index.md carries the document's own bibliographic header and a marker where each page begins", () => {
  const text = "第一页正文。\n第二页正文。";
  const document = sourceIndexDocument({
    original: "knowledge-base/指南/房颤指南.pdf",
    sha256: "a".repeat(64),
    extractor: { name: "evimed-extract", version: "evimed-extract@0.5.0", parser: "api" },
    text,
    pageMap: [{ page: 1, start: 0, end: 7, status: "ok" }, { page: 2, start: 7, end: text.length, status: "ok" }],
    metadata: { title: "2023 房颤管理指南", authors: ["张三", "李四"], source: "中华心血管病杂志", publicationDate: "2023-06",
      doi: "10.3760/cma.j.cn112148-20230101-00001", doiCheck: { status: "unconfirmed", reason: "not_registered_with_crossref" } },
  });
  assert.equal(document, [
    "# 2023 房颤管理指南",
    "",
    "Source: knowledge-base/指南/房颤指南.pdf",
    "Title: 2023 房颤管理指南",
    "Authors: 张三; 李四",
    "Published: 中华心血管病杂志, 2023-06",
    "DOI: 10.3760/cma.j.cn112148-20230101-00001 (not confirmed by Crossref)",
    `SHA-256: ${"a".repeat(64)}`,
    "Extractor: evimed-extract evimed-extract@0.5.0 (api)",
    "Pages: 2, each beginning at a line <!-- page N --> in the text below",
    "",
    "<!-- page 1 -->",
    "第一页正文。",
    "<!-- page 2 -->",
    "第二页正文。",
    "",
  ].join("\n"));
  // A confirmed DOI is stated plainly; with no metadata and no pages the file
  // is the header it always was, around the untouched text.
  const verified = sourceIndexDocument({ original: "a.pdf", sha256: "b".repeat(64), extractor: { name: "x", version: "1", parser: "api" },
    text: "t", metadata: { doi: "10.1/x", doiCheck: { status: "verified" } } });
  assert.match(verified, /^DOI: 10\.1\/x$/m);
  const plain = sourceIndexDocument({ original: "notes/b.txt", sha256: "c".repeat(64), extractor: { name: "plain-text", version: "1.0.0", parser: "local" }, text: "原文\r\n" });
  assert.equal(plain, `# b.txt\n\nSource: notes/b.txt\nSHA-256: ${"c".repeat(64)}\nExtractor: plain-text 1.0.0 (local)\n\n原文\r\n\n`);
});

test("a registered folder syncs incrementally: new, changed and unchanged entries are told apart", async () => {
  const { service, jobs, documents } = fixture();
  const drive = new FakeOpenList([[remoteFile("one.pdf", "1"), remoteFile("two.pdf", "2")]]);
  service.useConnector("openlist", drive);
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  assert.equal(registered.created, true);
  assert.equal(registered.job.payload.action, "source-folder-sync");
  assert.equal(registered.job.options.idempotencyKey, `source-folder-sync:${registered.folder.id}:1`);

  const first = await service.consumeFolderSync(syncJob(registered.folder, registered.job));
  assert.equal(first.registered, 2, "both entries are new on the first pass");
  assert.equal(first.unchanged, 0);
  assert.equal(first.complete, true);
  assert.equal(first.continuedAs, null);
  assert.deepEqual(drive.calls.map(call => call.remotePath), ["/papers"], "only the registered folder is walked");
  const ingested = jobs.enqueued.filter(job => job.payload.action == null);
  assert.equal(ingested.length, 2, "each new entry gets exactly one ingest job");

  // A second run over the same bytes registers nothing and enqueues nothing.
  const afterFirst = await documents.get("user-one", "preferences", registered.folder.id);
  const second = await service.syncFolder("user-one", registered.folder.id, { expectedRevision: afterFirst.revision });
  const secondResult = await service.consumeFolderSync(syncJob(afterFirst, second.job));
  assert.equal(secondResult.unchanged, 2);
  assert.equal(secondResult.registered, 0);
  assert.equal(jobs.enqueued.filter(job => job.payload.action == null).length, 2, "an unchanged folder must not re-enqueue extraction");

  // One entry's provider hash changes: that file, and only that file, is re-registered.
  drive.pages = [[remoteFile("one.pdf", "1"), remoteFile("two.pdf", "9")]];
  const afterSecond = await documents.get("user-one", "preferences", registered.folder.id);
  const third = await service.syncFolder("user-one", registered.folder.id, { expectedRevision: afterSecond.revision });
  const thirdResult = await service.consumeFolderSync(syncJob(afterSecond, third.job));
  assert.equal(thirdResult.updated, 1);
  assert.equal(thirdResult.unchanged, 1);
  const family = await service.family("user-one", (await documents.get("user-one", "preferences", registered.folder.id)).payload.entries["/papers/two.pdf"].sourceId);
  assert.deepEqual(family.items.map(item => item.payload.version), [2, 1], "the changed file becomes version 2 of the same family");
});

test("a folder sync is bounded per run and resumes on a follow-up job", async () => {
  const { service, jobs, documents } = fixture();
  const page = Array.from({ length: 60 }, (_, index) => remoteFile(`paper-${index}.pdf`, String(index % 10)));
  const drive = new FakeOpenList([page.slice(0, 55), page.slice(55)]);
  service.useConnector("openlist", drive);
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  const first = await service.consumeFolderSync(syncJob(registered.folder, registered.job));
  assert.equal(first.registered, 50, "one run registers at most fifty entries");
  assert.equal(first.complete, false);
  assert.equal(first.removalCheck, "partial", "a partial run claims nothing about what it did not read");
  assert.deepEqual(first.removedPaths, []);
  assert.ok(first.continuedAs, "an unfinished folder continues on a follow-up job");
  const follow = jobs.enqueued.find(job => job.id === first.continuedAs);
  assert.equal(follow.options.idempotencyKey, `source-folder-sync:${registered.folder.id}:2`);
  // The folder record and its continuation are one write. Enqueued afterwards,
  // a failed enqueue would leave a folder whose run has already advanced: the
  // retry reads a superseded run, succeeds, and nothing names the next page.
  assert.equal(follow.enqueuedInLease, true, "the continuation rides the transaction that advanced the run");

  const stored = await documents.get("user-one", "preferences", registered.folder.id);
  const second = await service.consumeFolderSync(syncJob(stored, follow));
  assert.equal(second.complete, true);
  assert.equal(second.unchanged, 50, "the finished half is recognised, not registered again");
  assert.equal(Object.keys((await documents.get("user-one", "preferences", registered.folder.id)).payload.entries).length, 60);
});

test("a folder sync records what it could not use and never fails the whole folder for one entry", async () => {
  const { service } = fixture();
  const drive = new FakeOpenList([[
    remoteFile("good.pdf", "a"),
    remoteFile("legacy.pdf", "b", { providerHash: `md5:${"c".repeat(32)}` }),
    { path: "/papers/sub", name: "sub", size: 0, mtime: null, entryType: "dir", providerHash: null },
  ]]);
  service.useConnector("openlist", drive);
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  const result = await service.consumeFolderSync(syncJob(registered.folder, registered.job));
  assert.equal(result.registered, 1);
  assert.equal(result.directories, 1, "sub-directories are counted, never walked");
  assert.deepEqual(result.skipped, [{ path: "/papers/legacy.pdf", reason: "provider_hash_unsupported" }]);
});

test("a completed pass reports files that disappeared without deleting their analysis", async () => {
  const { service, documents } = fixture();
  const drive = new FakeOpenList([[remoteFile("one.pdf", "1"), remoteFile("two.pdf", "2")]]);
  service.useConnector("openlist", drive);
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  await service.consumeFolderSync(syncJob(registered.folder, registered.job));
  const removedSourceId = (await documents.get("user-one", "preferences", registered.folder.id)).payload.entries["/papers/two.pdf"].sourceId;

  drive.pages = [[remoteFile("one.pdf", "1")]];
  const stored = await documents.get("user-one", "preferences", registered.folder.id);
  const next = await service.syncFolder("user-one", registered.folder.id, { expectedRevision: stored.revision });
  const result = await service.consumeFolderSync(syncJob(stored, next.job));
  assert.equal(result.removalCheck, "full");
  assert.deepEqual(result.removedPaths, ["/papers/two.pdf"]);
  assert.equal(result.tracked, 1);
  assert.ok(await documents.get("user-one", "source", removedSourceId), "a vanished remote file keeps its registered analysis");
});

test("a paused folder is not walked and a superseded run is not repeated", async () => {
  const { service } = fixture();
  const drive = new FakeOpenList([[remoteFile("one.pdf", "1")]]);
  service.useConnector("openlist", drive);
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  const paused = await service.setFolderStatus("user-one", registered.folder.id, { expectedRevision: registered.folder.revision, status: "paused" });
  assert.equal(paused.job, null);
  const skipped = await service.consumeFolderSync(syncJob(registered.folder, registered.job));
  assert.equal(skipped.skippedRun, "folder_paused");
  assert.equal(drive.calls.length, 0, "a paused folder is never listed");

  const resumed = await service.setFolderStatus("user-one", registered.folder.id, { expectedRevision: paused.folder.revision, status: "active" });
  await service.consumeFolderSync(syncJob(resumed.folder, resumed.job));
  const stale = await service.consumeFolderSync(syncJob(resumed.folder, resumed.job));
  assert.equal(stale.skippedRun, "sync_superseded", "a finished run cannot be replayed");
  assert.equal(drive.calls.length, 1);
});

test("a folder resumed after a no-op run can still be synced, run after run", async () => {
  const documents = new MemoryDocuments();
  const jobs = new LedgerJobs();
  const service = new SourceService(documents, jobs, { extractorVersion: "evimed-analysis-1.0.0",
    now: () => new Date("2026-09-06T01:00:00.000Z") });
  const drive = new FakeOpenList([[remoteFile("one.pdf", "1")]]);
  service.useConnector("openlist", drive);

  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  const paused = await service.setFolderStatus("user-one", registered.folder.id,
    { expectedRevision: registered.folder.revision, status: "paused" });

  // The worker claims the queued run while the folder is paused. It does no
  // work, and the run is retired `succeeded` all the same — which is exactly
  // what makes the key that named it unusable for every later sync.
  const noop = await jobs.claimFolderSync();
  assert.equal(noop.id, registered.job.id);
  assert.equal((await service.consumeFolderSync(noop)).skippedRun, "folder_paused");
  await jobs.finish(noop.userId, noop.id, noop.leaseToken, { skippedRun: "folder_paused" });
  assert.equal(drive.calls.length, 0);

  const resumed = await service.setFolderStatus("user-one", registered.folder.id,
    { expectedRevision: paused.folder.revision, status: "active" });
  assert.notEqual(resumed.job.id, noop.id, "resuming queues a run of its own, never the finished one");
  assert.equal(resumed.job.status, "queued");
  const asked = await service.syncFolder("user-one", registered.folder.id, { expectedRevision: resumed.folder.revision });
  assert.equal(asked.job.status, "queued", "and a manual sync request lands on a job that can still be claimed");

  const claimed = await jobs.claimFolderSync();
  assert.ok(claimed, "a folder that is active always has a sync run a worker can claim");
  const ran = await service.consumeFolderSync(claimed);
  assert.equal(ran.skippedRun, undefined, "the run the researcher asked for is neither paused nor superseded");
  assert.equal(ran.registered, 1);
  assert.equal(drive.calls.length, 1, "the folder was walked, not only reported as scheduled");

  // Re-registering a paused folder is the second way it becomes active, and it
  // has to mint a run for the same reason the first way does.
  const active = await service.getFolder("user-one", registered.folder.id);
  const queued = await service.syncFolder("user-one", active.id, { expectedRevision: active.revision });
  await service.setFolderStatus("user-one", active.id, { expectedRevision: active.revision, status: "paused" });
  const secondNoop = await jobs.claimFolderSync();
  assert.equal(secondNoop.id, queued.job.id);
  assert.equal((await service.consumeFolderSync(secondNoop)).skippedRun, "folder_paused");
  await jobs.finish(secondNoop.userId, secondNoop.id, secondNoop.leaseToken, { skippedRun: "folder_paused" });

  const reregistered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  assert.equal(reregistered.folder.payload.status, "active");
  assert.notEqual(reregistered.job.id, secondNoop.id, "re-registration resumes with a run of its own too");
  const lastClaim = await jobs.claimFolderSync();
  assert.ok(lastClaim, "a folder resumed by re-registration is claimable as well");
  assert.equal((await service.consumeFolderSync(lastClaim)).skippedRun, undefined);
  assert.equal(drive.calls.length, 2, "and the second walk happened");
});

test("a folder paused mid-walk resumes at the page it stopped on, under a new run", async () => {
  const { service, jobs, documents } = fixture();
  // Six pages of one entry each: one run reads five and leaves the sixth.
  const drive = new FakeOpenList(Array.from({ length: 6 }, (_, index) => [remoteFile(`paper-${index}.pdf`, String(index))]));
  service.useConnector("openlist", drive);
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  const first = await service.consumeFolderSync(syncJob(registered.folder, registered.job));
  assert.equal(first.complete, false);
  assert.equal((await documents.get("user-one", "preferences", registered.folder.id)).payload.sync.page, 6);

  const stopped = await documents.get("user-one", "preferences", registered.folder.id);
  const paused = await service.setFolderStatus("user-one", stopped.id, { expectedRevision: stopped.revision, status: "paused" });
  const resumed = await service.setFolderStatus("user-one", stopped.id, { expectedRevision: paused.folder.revision, status: "active" });
  // Minting a run is what keeps the folder syncable; it must not also throw away
  // the walk, or a paused folder would re-read every page it had already read.
  assert.deepEqual(resumed.folder.payload.sync, { run: 3, page: 6 }, "a new run, the same page");
  assert.equal(resumed.job.payload.page, 6, "and the queued run is told where to start");
  assert.equal(resumed.job.options.idempotencyKey, `source-folder-sync:${stopped.id}:3`);
  const ran = await service.consumeFolderSync(syncJob(resumed.folder, resumed.job));
  assert.equal(ran.startPage, 6);
  assert.equal(ran.complete, true);
  assert.equal(jobs.enqueued.filter((job) => job.payload.action === "source-folder-sync").length, 3,
    "the register, the continuation and the resume — no run is queued twice");
});

test("a lost lease leaves the folder record untouched and its registrations replayable", async () => {
  const { service, jobs, documents } = fixture();
  const drive = new FakeOpenList([[remoteFile("one.pdf", "1"), remoteFile("two.pdf", "2")]]);
  service.useConnector("openlist", drive);
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  jobs.leaseHeld = false;
  await assert.rejects(service.consumeFolderSync(syncJob(registered.folder, registered.job)), { code: "product_job_lease_lost" });
  assert.ok(jobs.leaseChecks > 0, "the sync must actually check its lease before writing");
  assert.equal((await documents.get("user-one", "preferences", registered.folder.id)).payload.lastSync, null,
    "the folder record is what the lease fences");
  // The lease does not fence the registrations, and claiming it did was false.
  // The entries the fenced run reached are already in the ledger with their
  // ingest jobs; this asserts that, so the real contract is written down.
  const written = jobs.enqueued.filter((job) => job.payload.action == null).map((job) => job.payload.sourceId);
  assert.equal(written.length, 2, "a lost lease still wrote the registrations it had already made");
  for (const sourceId of written) assert.ok(await documents.get("user-one", "source", sourceId));

  // That is safe only because the replay observes those same rows: a source id
  // is the digest of its project and content, and its ingest job is keyed by
  // source and generation, so nothing is registered or extracted twice.
  jobs.leaseHeld = true;
  const replay = await service.consumeFolderSync(syncJob(registered.folder, registered.job));
  assert.equal(replay.registered, 2, "the replay adopts the fenced attempt's sources");
  assert.deepEqual(jobs.enqueued.filter((job) => job.payload.action == null).map((job) => job.payload.sourceId), written,
    "and enqueues no second extraction for them");
});

test("one run reads at most five provider pages and asks for the page size it budgets for", async () => {
  const { service, documents } = fixture();
  // Six pages the folder already tracks: nothing is new, so the registration
  // budget can never be what stops this walk. Only the page cap can.
  const pages = Array.from({ length: 6 }, (_, page) => Array.from({ length: 3 },
    (_, index) => remoteFile(`page-${page}-${index}.pdf`, String(index))));
  const drive = new FakeOpenList(pages);
  service.useConnector("openlist", drive);
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  const entries = Object.fromEntries(pages.flat().map((entry, index) => [entry.path,
    { providerHash: entry.providerHash, sourceId: `src_${index}`, version: 1, size: entry.size }]));
  const primed = await documents.put("user-one", "preferences", registered.folder.id,
    { ...registered.folder.payload, entries }, { expectedRevision: registered.folder.revision, projectId: "project-one" });

  const result = await service.consumeFolderSync(syncJob(primed, registered.job));
  assert.deepEqual(drive.calls.map((call) => call.page), [1, 2, 3, 4, 5], "one lease makes at most five provider list calls");
  assert.deepEqual([...new Set(drive.calls.map((call) => call.perPage))], [100], "and asks for the page size the budgets assume");
  assert.equal(result.unchanged, 15);
  assert.equal(result.registered, 0);
  assert.equal(result.complete, false, "a folder longer than one run's page budget is not reported as fully read");
  assert.equal(result.endPage, 6);
  assert.ok(result.continuedAs, "the sixth page continues on a follow-up job");
});

test("a folder stops tracking at the entry cap, before its byte budget can bite", async () => {
  const { service, documents } = fixture();
  const tracked = {};
  const listed = [];
  for (let index = 0; index < 500; index += 1) {
    const entry = remoteFile(`${index}.pdf`, String(index % 10));
    tracked[entry.path] = { providerHash: entry.providerHash, sourceId: `src_${index}`, version: 1, size: entry.size };
    listed.push(entry);
  }
  assert.equal(Object.keys(tracked).length, 500, "the published per-folder entry cap");
  assert.ok(Buffer.byteLength(JSON.stringify(tracked)) < 95_000,
    "these names are short on purpose: the 100 KB byte budget must not be what stops this run");
  const drive = new FakeOpenList([[...listed, remoteFile("brand-new.pdf", "3")]]);
  service.useConnector("openlist", drive);
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  const primed = await documents.put("user-one", "preferences", registered.folder.id,
    { ...registered.folder.payload, entries: tracked }, { expectedRevision: registered.folder.revision, projectId: "project-one" });

  const result = await service.consumeFolderSync(syncJob(primed, registered.job));
  assert.equal(result.unchanged, 500);
  assert.equal(result.registered, 0, "a folder that already tracks its cap takes on no more entries");
  assert.deepEqual(result.skipped, [{ path: "/papers/brand-new.pdf", reason: "entry_budget_exhausted" }]);
  assert.equal(result.tracked, 500);
});

test("a storage failure fails the folder run instead of passing as one skipped file", async () => {
  const { service, documents } = fixture();
  const drive = new FakeOpenList([[remoteFile("one.pdf", "1"), remoteFile("two.pdf", "2")]]);
  service.useConnector("openlist", drive);
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  service.register = async () => { throw new HttpError(503, "source_state_unavailable", "Source storage is temporarily unavailable."); };
  await assert.rejects(service.consumeFolderSync(syncJob(registered.folder, registered.job)),
    { code: "source_state_unavailable" }, "a 5xx is not the entry's fault and must not be swallowed into the skip list");
  assert.equal((await documents.get("user-one", "preferences", registered.folder.id)).payload.lastSync, null,
    "a run that hit a storage outage never records a finished pass");
});

test("the sync reports how many entries it skipped and lost, not how many it named", async () => {
  const { service, documents } = fixture();
  const unusable = Array.from({ length: 25 }, (_, index) =>
    remoteFile(`legacy-${index}.pdf`, "b", { providerHash: `md5:${"c".repeat(32)}` }));
  const drive = new FakeOpenList([unusable]);
  service.useConnector("openlist", drive);
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  const vanished = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`/papers/gone-${index}.pdf`,
    { providerHash: `sha256:${"e".repeat(64)}`, sourceId: `src_gone_${index}`, version: 1, size: 2048 }]));
  const primed = await documents.put("user-one", "preferences", registered.folder.id,
    { ...registered.folder.payload, entries: vanished }, { expectedRevision: registered.folder.revision, projectId: "project-one" });

  const result = await service.consumeFolderSync(syncJob(primed, registered.job));
  assert.equal(result.skipped.length, 20, "the named examples stay bounded so the record stays writable");
  assert.equal(result.skippedCount, 25, "the count is the whole truth, and it is what the researcher is shown");
  assert.equal(result.removedPaths.length, 20);
  assert.equal(result.removedCount, 25, "the same for files that disappeared from the drive");
});

test("folder sync and status changes refuse a stale revision, and re-registering a paused folder resumes it", async () => {
  const { service, documents } = fixture();
  const drive = new FakeOpenList([[remoteFile("one.pdf", "1")]]);
  service.useConnector("openlist", drive);
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  const stale = registered.folder.revision - 1;
  await assert.rejects(service.syncFolder("user-one", registered.folder.id, { expectedRevision: stale }),
    { code: "source_folder_conflict" }, "a sync taken against a stale view of the folder is refused");
  await assert.rejects(service.setFolderStatus("user-one", registered.folder.id, { expectedRevision: stale, status: "paused" }),
    { code: "source_folder_conflict" });
  assert.equal((await documents.get("user-one", "preferences", registered.folder.id)).payload.status, "active",
    "a refused status change changed nothing");

  const paused = await service.setFolderStatus("user-one", registered.folder.id, { expectedRevision: registered.folder.revision, status: "paused" });
  assert.equal(paused.folder.payload.status, "paused");
  await assert.rejects(service.syncFolder("user-one", registered.folder.id, { expectedRevision: paused.folder.revision }),
    { code: "source_folder_conflict" }, "a paused folder has no sync to run");

  const again = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  assert.equal(again.created, false);
  assert.equal(again.folder.payload.status, "active", "registering a paused folder again resumes it");
  assert.ok(again.job, "and queues a run");
  const resumed = await service.consumeFolderSync(syncJob(again.folder, again.job));
  assert.equal(resumed.skippedRun, undefined, "a run queued by re-registration must not be skipped as paused");
  assert.equal(resumed.registered, 1);
});

test("a duplicate scan reads at most five source pages and says when it stopped early", async () => {
  const { service, documents } = fixture();
  const cursors = [];
  const inner = documents.list.bind(documents);
  documents.list = async (userId, kind, options = {}) => {
    if (kind !== "source") return inner(userId, kind, options);
    cursors.push(options.cursor ?? null);
    return { items: [], nextCursor: `page-${cursors.length + 1}` };
  };
  const result = await service.duplicateCandidates("user-one", { projectId: "project-one" });
  assert.deepEqual(cursors, [null, "page-2", "page-3", "page-4", "page-5"],
    "five pages, each resuming from the cursor the last one returned");
  assert.equal(result.truncated, true, "a scan that stopped early says so instead of implying it saw everything");
});

test("a similar-name group is keyed by its members, so another path cannot reopen a decision", async () => {
  const { service } = fixture();
  const mine = await service.register("user-one", upload());
  const other = await service.register("user-one", upload({ path: "archive/我的研究方案.docx", sha256: "b".repeat(64) }));
  const before = (await service.duplicateCandidates("user-one", { projectId: "project-one" }))
    .items.find((group) => group.kind === "similar-name");
  assert.deepEqual(before.sourceIds.sort(), [mine.source.id, other.source.id].sort());
  await service.decideDuplicate("user-one", { projectId: "project-one", groupKey: before.groupKey,
    sourceIds: before.sourceIds, decision: "dismissed" });

  // A second, alphabetically earlier path for the same bytes used to rewrite the
  // name the group was keyed by, which silently reopened the dismissal.
  await service.register("user-one", upload({ path: "archive/AAA 备份.docx", sha256: "b".repeat(64) }));
  const after = (await service.duplicateCandidates("user-one", { projectId: "project-one" }))
    .items.filter((group) => group.kind === "similar-name");
  assert.equal(after.length, 1, "the same two sources are one group, offered once");
  assert.equal(after[0].groupKey, before.groupKey, "and keep the identity the decision was taken against");
  assert.equal(after[0].decision.decision, "dismissed");
});


test("a folder sync cut against one account generation refuses to run against another", async () => {
  const { service, documents } = fixture();
  // The fence needs an account row to read, so give the in-memory store the one
  // query it makes. Deleting and recreating an account reuses the user id; the
  // generation is what tells a queued job that its owner is gone.
  const account = { generation: "2026-09-06T00:00:00.000Z" };
  documents.database = { query: async () => ({ rows: [{ generation: account.generation }] }) };
  const drive = new FakeOpenList([[remoteFile("one.pdf", "1")]]);
  service.useConnector("openlist", drive);
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  assert.equal(registered.job.payload.accountCreatedAt, "2026-09-06T00:00:00.000Z", "the job is cut against the generation it saw");

  account.generation = "2026-09-07T00:00:00.000Z";
  await assert.rejects(service.consumeFolderSync(syncJob(registered.folder, registered.job)), { code: "source_account_changed" });
  assert.equal(drive.calls.length, 0, "a fenced run never reaches the provider");
  assert.equal((await documents.get("user-one", "preferences", registered.folder.id)).payload.lastSync, null);
});

test("two names over the same two sources are one group, not the same decision asked twice", async () => {
  const { service } = fixture();
  // Both sources carry both names. Keyed by a name, this is two groups with two
  // identities over one member set, so dismissing one leaves the other open.
  const mine = await service.register("user-one", upload());
  await service.register("user-one", upload({ path: "archive/共同名字.docx" }));
  const other = await service.register("user-one", upload({ path: "archive/我的研究方案.docx", sha256: "b".repeat(64) }));
  await service.register("user-one", upload({ path: "backup/共同名字.docx", sha256: "b".repeat(64) }));
  const groups = (await service.duplicateCandidates("user-one", { projectId: "project-one" }))
    .items.filter((group) => group.kind === "similar-name");
  assert.equal(groups.length, 1, "one member set is offered once, however many names it shares");
  assert.deepEqual(groups[0].sourceIds.slice().sort(), [mine.source.id, other.source.id].sort());

  await service.decideDuplicate("user-one", { projectId: "project-one", groupKey: groups[0].groupKey,
    sourceIds: groups[0].sourceIds, decision: "linked" });
  const after = (await service.duplicateCandidates("user-one", { projectId: "project-one" }))
    .items.filter((group) => group.kind === "similar-name");
  assert.equal(after.length, 1);
  assert.equal(after[0].decision.decision, "linked", "and one decision settles it");
});

test("a folder sync refuses a connector the deployment never configured", async () => {
  const { service } = fixture();
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  await assert.rejects(service.consumeFolderSync(syncJob(registered.folder, registered.job)),
    { code: "source_folder_connector_unavailable" });
});

test("the version chain reads back the family every source has been writing", async () => {
  const { service } = fixture();
  const first = await service.register("user-one", upload());
  const second = await service.register("user-one", upload({ sha256: "b".repeat(64) }));
  const other = await service.register("user-one", upload({ path: "knowledge-base/其他.docx", sha256: "c".repeat(64) }));
  const chain = await service.family("user-one", first.source.id);
  assert.equal(chain.familyId, first.source.payload.familyId);
  assert.equal(chain.currentVersion, 2);
  assert.deepEqual(chain.items.map(item => item.id), [second.source.id, first.source.id], "newest version first");
  assert.equal(chain.items.some(item => item.id === other.source.id), false, "another path is another family");
  const filtered = await service.list("user-one", { projectId: "project-one", familyId: first.source.payload.familyId });
  assert.deepEqual(filtered.items.map(item => item.id).sort(), [first.source.id, second.source.id].sort());
});

test("duplicate candidates are deterministic groups a researcher can link or dismiss", async () => {
  const { service } = fixture();
  const v1 = await service.register("user-one", upload());
  const v2 = await service.register("user-one", upload({ sha256: "b".repeat(64) }));
  await service.register("user-one", upload({ path: "knowledge-base/我的研究方案 (1).docx", sha256: "d".repeat(64) }));
  await service.register("user-one", upload({ path: "knowledge-base/copy.docx", sha256: "b".repeat(64) }));

  const first = await service.duplicateCandidates("user-one", { projectId: "project-one" });
  const kinds = first.items.map(group => group.kind);
  assert.ok(kinds.includes("version-family"), "two versions of one path are a candidate");
  assert.ok(kinds.includes("similar-name"), "the same normalised name in another family is a candidate");
  assert.ok(kinds.includes("shared-content"), "identical bytes under two paths are a candidate");
  const versions = first.items.find(group => group.kind === "version-family");
  assert.deepEqual(versions.sourceIds.sort(), [v1.source.id, v2.source.id].sort());
  assert.equal(versions.decision, null);

  await service.decideDuplicate("user-one", { projectId: "project-one", groupKey: versions.groupKey,
    sourceIds: versions.sourceIds, decision: "dismissed" });
  const decided = await service.duplicateCandidates("user-one", { projectId: "project-one" });
  assert.equal(decided.items.find(group => group.groupKey === versions.groupKey).decision.decision, "dismissed");

  // A new version is new information: the dismissal no longer covers the group.
  await service.register("user-one", upload({ sha256: "e".repeat(64) }));
  const reopened = await service.duplicateCandidates("user-one", { projectId: "project-one" });
  assert.equal(reopened.items.find(group => group.groupKey === versions.groupKey).decision, null);
});

test("a dismissal is honoured however many other decisions the project has taken", async () => {
  const { service, documents } = fixture();
  const listed = [];
  const inner = documents.list.bind(documents);
  documents.list = async (userId, kind, options = {}) => {
    listed.push(kind);
    if (kind !== "preferences") return inner(userId, kind, options);
    // Production reads preferences `ORDER BY created_at DESC,id DESC`, so a
    // fixed window holds the newest decisions and the oldest fall out of it.
    const limit = options.limit ?? 50;
    const rows = (await inner(userId, kind, { ...options, limit: Number.MAX_SAFE_INTEGER })).items.reverse();
    return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? "next" : null };
  };

  const mine = await service.register("user-one", upload());
  const mineV2 = await service.register("user-one", upload({ sha256: "b".repeat(64) }));
  await service.register("user-one", upload({ path: "knowledge-base/其他.docx", sha256: "c".repeat(64) }));
  await service.register("user-one", upload({ path: "knowledge-base/其他.docx", sha256: "d".repeat(64) }));
  const groups = (await service.duplicateCandidates("user-one", { projectId: "project-one" })).items;
  assert.equal(groups.length, 2, "two families, each with two versions, are two candidate groups");
  const dismissed = groups.find((group) => group.sourceIds.includes(mine.source.id));
  assert.deepEqual(dismissed.sourceIds.slice().sort(), [mine.source.id, mineV2.source.id].sort());
  await service.decideDuplicate("user-one", { projectId: "project-one", groupKey: dismissed.groupKey,
    sourceIds: dismissed.sourceIds, decision: "dismissed" });

  // A desk that has been in use has more decisions than any one page holds, and
  // the ones outside the window are the oldest — settled longest ago, and the
  // least deserving of being asked again.
  for (let index = 0; index < 120; index += 1) {
    const key = createHash("sha256").update(`filler-${index}`).digest("hex").slice(0, 32);
    await documents.put("user-one", "preferences", `srcdup_${key}`, { recordType: "source-duplicate-decision",
      schemaVersion: 1, groupKey: `version-family:${key}`, kind: "version-family", sourceIds: [`src_${key}`],
      decision: "dismissed", note: "", at: "2026-09-07T00:00:00.000Z" }, { expectedRevision: 0, projectId: "project-one" });
  }

  listed.length = 0;
  const after = await service.duplicateCandidates("user-one", { projectId: "project-one" });
  assert.equal(after.items.length, 2);
  assert.equal(after.items.find((group) => group.groupKey === dismissed.groupKey)?.decision?.decision, "dismissed",
    "a decision the researcher took is not forgotten because later ones were taken");
  assert.equal(after.items[0].decision, null, "the undecided group is the one at the top of the desk");
  assert.notEqual(after.items[0].groupKey, dismissed.groupKey);
  assert.equal(listed.filter((kind) => kind === "preferences").length, 0,
    "decisions are looked up by the keys the scan computed, never paged as a set");
});

test("a duplicate decision cannot name a source from another project", async () => {
  const { service } = fixture();
  const mine = await service.register("user-one", upload());
  const other = await service.register("user-one", upload({ projectId: "project-two", sha256: "f".repeat(64) }));
  await assert.rejects(service.decideDuplicate("user-one", { projectId: "project-one",
    groupKey: `version-family:${"a".repeat(32)}`, sourceIds: [mine.source.id, other.source.id], decision: "linked" }),
  { code: "source_scope_conflict" });
  await assert.rejects(service.decideDuplicate("user-one", { projectId: "project-one",
    groupKey: "made-up:zzz", sourceIds: [mine.source.id], decision: "linked" }), { code: "source_duplicate_invalid" });
  await assert.rejects(service.decideDuplicate("user-one", { projectId: "project-one",
    groupKey: `version-family:${"a".repeat(32)}`, sourceIds: [mine.source.id], decision: "merge" }), { code: "source_duplicate_invalid" });
});

test("a folder stops tracking new entries before its own record becomes unwritable", async () => {
  const { service, documents } = fixture();
  const drive = new FakeOpenList([[]]);
  service.useConnector("openlist", drive);
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  // Fill the folder's remembered entries to just under the byte budget, then
  // offer it one more file. The budget is what keeps the 256 KiB product record
  // writable, so exceeding it must skip an entry, not fail the folder forever.
  const seeded = {};
  const seededEntries = [];
  let index = 0;
  while (Buffer.byteLength(JSON.stringify(seeded)) < 99_900) {
    const name = `${String(index).padStart(4, "0")}-${"n".repeat(100)}.pdf`;
    const entry = remoteFile(name, "7");
    seeded[entry.path] = { providerHash: entry.providerHash, sourceId: `src_${String(index).padStart(32, "0")}`, version: 1, size: entry.size };
    seededEntries.push(entry);
    index += 1;
  }
  const stored = await documents.get("user-one", "preferences", registered.folder.id);
  const primed = await documents.put("user-one", "preferences", registered.folder.id, { ...stored.payload, entries: seeded },
    { expectedRevision: stored.revision, projectId: "project-one" });
  drive.pages = [[...seededEntries, remoteFile("brand-new.pdf", "3")]];

  const result = await service.consumeFolderSync(syncJob(primed, registered.job));
  assert.equal(result.unchanged, seededEntries.length, "everything already tracked is recognised, not re-registered");
  assert.equal(result.registered, 0, "the one new file does not fit the folder's budget");
  assert.deepEqual(result.skipped, [{ path: "/papers/brand-new.pdf", reason: "entry_budget_exhausted" }]);
  assert.deepEqual(result.removedPaths, [], "nothing was removed; the folder still lists all of it");
  const after = await documents.get("user-one", "preferences", registered.folder.id);
  assert.ok(Buffer.byteLength(JSON.stringify(after.payload)) < 262_144, "the folder record stays inside the product-document limit");
});

test("one entry the ledger refuses is recorded and the rest of the folder still syncs", async () => {
  const { service } = fixture();
  // A remote path longer than the manifest's connector-id limit is a 400 from
  // register. The folder must record it and carry on, not stop on it.
  const drive = new FakeOpenList([[remoteFile(`${"long-name-".repeat(20)}.pdf`, "9"), remoteFile("fine.pdf", "4")]]);
  service.useConnector("openlist", drive);
  const registered = await service.registerFolder("user-one", { projectId: "project-one", path: "/papers" });
  const result = await service.consumeFolderSync(syncJob(registered.folder, registered.job));
  assert.equal(result.registered, 1, "the usable file is still registered");
  assert.deepEqual(result.skipped, [{ path: `/papers/${"long-name-".repeat(20)}.pdf`, reason: "source_payload_invalid" }]);
  assert.equal(result.complete, true);
});

// --- what a delivered omission audit contributes to the source row -----------
//
// `publishUnderstanding` writes inside a real transaction, so its durable half
// is Postgres-gated. The decision it makes about the audit is a pure function,
// and it is the decision the understanding contract's hand-off names: keep what
// the run delivered, measure it against the frozen capture rather than trusting
// the run's arithmetic, state the measured rate on the source, and let none of
// it refuse a delivery. These cases run on every push.

/** Ten quotable units, the shape a real capture has. */
function auditCapture(sourceId = "src_fix", generation = 4, depth = "structured") {
  const text = Array.from({ length: 10 }, (_, index) => `unit${index + 1} body `.padEnd(8000, ".")).join("");
  return normalizeSourceText({ sourceId, generation, docType: "note-memo", depth, text });
}

/** An output whose claims anchor exactly the named units, carrying the audit a
 * run would deliver for them.
 * @param {any} input @param {string[]} anchoredUnitIds @param {any} auditOverrides */
function auditedDelivery(input, anchoredUnitIds, auditOverrides = {}) {
  const plan = sourceUnderstandingAuditSample(input);
  const anchored = new Set(anchoredUnitIds);
  const anchorFor = (unitId) => {
    const index = input.units.findIndex((unit) => unit.id === unitId);
    const unit = input.units[index];
    const quote = `unit${index + 1} body`;
    return { sourceId: input.sourceId, generation: input.generation, unitId, start: unit.start, end: unit.start + quote.length, quote };
  };
  return { plan, output: {
    schemaVersion: 1, sourceId: input.sourceId, generation: input.generation, docType: input.docType, depth: input.depth,
    summary: "A fixture source.",
    slots: Object.fromEntries(sourceUnderstandingSchema(input.docType).slots.map((key) => [key, { state: "unknown", reason: "Not stated in the source." }])),
    claims: anchoredUnitIds.map((unitId, index) => ({ id: `c${index}`, statement: `Anchored in ${unitId}.`, evidence: [anchorFor(unitId)] })),
    methods: [],
    omissionAudit: { status: "audited", reason: "Sampled units were checked.",
      omissionRate: Number((plan.filter((unitId) => !anchored.has(unitId)).length / plan.length).toFixed(4)),
      samples: plan.map((unitId) => (anchored.has(unitId) ? { unitId, represented: true }
        : { unitId, represented: false, note: "No claim or slot reaches this unit." })), ...auditOverrides } } };
}

test("a delivered omission audit reaches the source row with the rate the control plane measured", () => {
  const input = auditCapture();
  const { plan, output } = auditedDelivery(input, ["src_fix:g4:u8"]);
  assert.equal(plan.length, 2, "two of ten units are sampled");
  const record = sourceOmissionRecord(projectSourceUnderstandingOutput(output, input), output, input);
  assert.equal(record.audit.status, "audited", "a delivered verdict is kept, not overwritten with 'not run'");
  assert.equal(record.audit.omissionRate, 0.5, "one of the two sampled units is unrepresented");
  assert.equal(record.omissionRate, 0.5, "and that is the number the source card states");
  assert.deepEqual(record.audit.samples.map((sample) => sample.represented), [true, false]);
  assert.equal(record.notice.status, "audited");
  assert.equal(record.notice.planned, 2);
  assert.equal(record.notice.audited, 2);
  assert.equal(record.notice.target, 0.15);
  assert.equal(record.notice.withinTarget, false, "0.5 is over the structured target, and is recorded as such");
  assert.deepEqual(record.notice.disagreements, [], "the run and the control plane agree here");
});

test("an omission audit that contradicts its own output is a metric, never a refusal", () => {
  const input = auditCapture();
  // The run reports a perfect audit; its anchors reach one of the two sampled
  // units. Nothing here may throw, and the source must carry the measured rate.
  const { output } = auditedDelivery(input, ["src_fix:g4:u8"], { omissionRate: 0, samples: [
    { unitId: "src_fix:g4:u8", represented: true }, { unitId: "src_fix:g4:u9", represented: true }] });
  const record = sourceOmissionRecord(projectSourceUnderstandingOutput(output, input), output, input);
  assert.equal(record.omissionRate, 0.5, "the control plane's own reading is what the source states");
  assert.equal(record.notice.reportedRate, 0, "the run's self-report is kept beside it, not confused with it");
  assert.ok(record.notice.disagreements.length >= 1, "the disagreement is recorded");
  assert.ok(record.notice.disagreements.every((line) => line.length <= 300), "and bounded, because a source page reads it back");
  assert.equal(record.notice.blocking, undefined, "the source row keeps a metric, not a verdict to act on");
  // The delivery itself is still valid: this whole record exists to measure a
  // package, not to refuse one.
  assert.deepEqual(validateSourceUnderstanding(output, input), []);
});

test("an unaudited or absent understanding states that instead of inventing a rate", () => {
  const input = auditCapture();
  const { output } = auditedDelivery(input, ["src_fix:g4:u8"]);
  const notRun = { ...output, omissionAudit: { status: "not_run", reason: "Question audit did not run.", omissionRate: null } };
  const unaudited = sourceOmissionRecord(projectSourceUnderstandingOutput(notRun, input), notRun, input);
  assert.equal(unaudited.audit.status, "not_run");
  assert.equal(unaudited.omissionRate, null, "an audit that did not run is not an omission rate of zero");
  assert.equal(unaudited.notice.status, "not_run");
  const skipped = sourceOmissionRecord(null, null, null);
  assert.equal(skipped.audit.status, "not_run");
  assert.equal(skipped.omissionRate, null);
  assert.equal(skipped.notice, null, "a source with no understanding has nothing to measure");
});

test("a run recovered from a stored capture is handed the same sample plan as a fresh parse", async () => {
  // Every retry and every process restart reads the capture back instead of
  // reparsing. Without the plan the recovered run has nothing to audit and
  // correctly delivers `not_run`, so the audit would never survive one retry.
  const { service } = fixture();
  const fresh = auditCapture("src_recovered", 2);
  const source = { id: "src_recovered", projectId: "project-one", revision: 4, payload: {
    docType: fresh.docType, depth: fresh.depth, generation: 2,
    analysis: { generation: 2, unitCount: fresh.units.length, extractor: { name: "evimed-extract", version: "evimed-extract@0.5.0", parser: "api" },
      summary: "A fixture source.", parserCoverage: null,
      textSha256: createHash("sha256").update(fresh.text).digest("hex") } } };
  const client = { query: async () => ({ rows: fresh.units.map((unit) => ({ payload: { unit } })) }) };

  const recovered = await service.loadCapture("user-one", source, client);
  assert.deepEqual(recovered.input.auditSample, sourceUnderstandingAuditSample(fresh),
    "the recovered input names the same units the fresh capture would have audited");
  assert.deepEqual(recovered.input.auditSample, fresh.auditSample);
  assert.equal(recovered.input.auditSample.length, 2);
});

test("the source card carries the audit verdict without the units it sampled", () => {
  const input = auditCapture();
  const { output } = auditedDelivery(input, ["src_fix:g4:u8"]);
  const record = sourceOmissionRecord(projectSourceUnderstandingOutput(output, input), output, input);
  const card = projectSourceManifestRecord({ id: "src_one", revision: 2, payload: {
    paths: ["knowledge-base/note.md"], status: "complete", omissionAudit: record.audit, outputs: { summary: "s" } } });
  assert.deepEqual(card.payload.omissionAudit, { status: "audited", reason: "Sampled units were checked.", omissionRate: 0.5 });
  assert.equal(card.payload.omissionAudit.samples, undefined,
    "fifty cards on one page must not each carry a sample list to state one verdict");
});

test("a document is usable once its text is written out for the generation it is on, whatever its understanding does", () => {
  // 2026-09-24: a PDF stayed `parsing`, and unsearchable, for the whole
  // understanding run that follows its few-second parse.
  const artifactPath = "knowledge-base/.evimed-derived/src_one/read-2-job-one-abc/index.md";
  // 2026-10-13: the record itself says so. The text is in, the document is `complete`, and what its understanding is
  // doing is a field of its own that an ingestion job may still be working on.
  const finished = { status: "complete", generation: 2, analysis: { generation: 2, readAt: "2026-10-13T00:00:00.000Z" }, outputs: { artifactPath },
    understanding: { generation: 2, state: "pending", at: "2026-10-13T00:00:00.000Z" } };
  assert.deepEqual([sourceReadable(finished), sourceStateOf(finished), understandingPending(finished)], [true, "ready", true]);
  assert.equal(understandingPending({ ...finished, status: "needs_attention" }), true, "a text read only in part is still a text whose understanding is to come");
  for (const state of ["understood", "failed"]) {
    const ended = { ...finished, understanding: { generation: 2, state, at: "2026-10-13T00:01:00.000Z", ...(state === "failed" ? { code: "source_understanding_run_failed" } : {}) } };
    assert.deepEqual([sourceReadable(ended), sourceStateOf(ended), understandingPending(ended)], [true, "ready", false], `${state}: the understanding ended, the document did not move`);
  }
  assert.equal(understandingPending({ ...finished, generation: 3, status: "queued" }), false, "a generation the source moved past is nobody's to finish");
  assert.equal(understandingPending({ ...finished, generation: 3 }), false);
  assert.equal(understandingPending({ status: "complete", generation: 2 }), false, "a document nobody was asked to understand");
  assert.equal(understandingPending({ ...finished, status: "parsing" }), false);
  assert.equal(readCopyOf({ payload: finished }), artifactPath);
  // A record written before that day: text in, status still the understanding's. Read as what it is until the repair cycle rewrites it.
  const read = { status: "parsing", generation: 2, analysis: { generation: 2, readAt: "2026-09-24T00:00:00.000Z" }, outputs: { artifactPath } };
  assert.equal(sourceReadable(read), true, "read, while its understanding still runs");
  assert.equal(sourceReadable({ ...read, status: "failed" }), true, "an understanding that failed does not unread the text");
  assert.equal(sourceReadable({ ...read, status: "queued", generation: 3 }), false, "a retried generation is read again first");
  assert.equal(sourceReadable({ ...read, generation: 3 }), false);
  assert.equal(sourceReadable({ ...read, status: "canceled" }), false);
  assert.equal(sourceReadable({ status: "parsing", generation: 1, analysis: { generation: 1, phase: "indexed" } }), false, "captured, not yet written out");
  for (const status of ["complete", "needs_attention"]) assert.equal(sourceReadable({ status }), true, "an understood document, as before");
  assert.equal(readCopyOf({ payload: read }), artifactPath);
  assert.equal(readCopyOf({ payload: { ...read, generation: 3 } }), null, "another generation's copy is not this one's");
  const card = projectSourceManifestRecord({ id: "src_one", revision: 3, payload: { ...read, paths: ["knowledge-base/a.pdf"], reasons: [] } });
  assert.equal(card.readable, true, "what the page reads to say 「读取中」 or not");
  assert.equal(projectSourceManifestRecord({ id: "src_one", revision: 1, payload: { status: "queued", paths: [], reasons: [] } }).readable, false);
});

test("a document kept as an original is finished, listed and opened, and not readable: there is no text of it to use", () => {
  const original = { status: "complete", generation: 2, depth: "skip", analysis: { generation: 2, phase: "skipped", run: null }, outputs: {},
    original: { generation: 2, code: "source_original_media", at: "2026-10-13T00:00:00.000Z" }, understanding: null };
  assert.deepEqual([sourceReadable(original), sourceStateOf(original), understandingPending(original)], [false, "unavailable", false],
    "not 「读取中」, not something to fix, and nothing for search, 「@知识库」, the engine or a compile to take");
  assert.equal(readCopyOf({ payload: original }), null);
  const card = projectSourceManifestRecord({ id: "src_one", revision: 4, payload: { ...original, paths: ["knowledge-base/查房录音.m4a"], reasons: [] } });
  assert.equal(card.readable, false);
  assert.deepEqual(card.payload.original, { generation: 2, code: "source_original_media", at: "2026-10-13T00:00:00.000Z" }, "the reason travels to the page");
  assert.equal(card.payload.error, undefined, "and it is not an error");
  // The reason belongs to the generation that was kept as it is: read again, the document is what that reading makes of it.
  assert.equal(sourceReadable({ ...original, generation: 3, status: "queued" }), false);
  assert.equal(sourceReadable({ ...original, generation: 3, analysis: { generation: 3, readAt: "2026-10-13T01:00:00.000Z" } }), true);
  assert.equal(sourceReadable({ ...original, original: null }), true, "a null reason is no reason");
});

test("a list filters by what the page says or by the pipeline's status, never both", async () => {
  const service = new SourceService(new MemoryDocuments(), new MemoryJobs());
  assert.deepEqual([...SOURCE_STATES], ["reading", "ready", "attention"]);
  await assert.rejects(service.list("user", { projectId: "project", state: "understanding" }), { code: "source_payload_invalid" });
  await assert.rejects(service.list("user", { projectId: "project", state: "reading", status: "parsing" }), { code: "source_payload_invalid" });
  // A state is a predicate over two fields; the durable store answers it.
  await assert.rejects(service.list("user", { projectId: "project", state: "reading" }), { code: "source_state_unavailable" });
});

test("a stored understanding projects the receipt label it was written with, and none when the receipt vouched for it", () => {
  // `publishUnderstanding` stores what the run's reader returned: an
  // understanding its delivery receipt did not vouch for is `verification:
  // "unverified"`, and one whose usage could not be settled has `usage: null`.
  // Both are labels on a stored record (2026-10-04); neither withholds it.
  const input = auditCapture();
  const { output } = auditedDelivery(input, [input.units[0].id]);
  const row = (extra) => ({ id: "understanding:src_fix:g4", createdAt: "2026-10-04T00:00:00.000Z", payload: {
    recordType: "source-understanding", sourceId: input.sourceId, generation: input.generation,
    output: projectSourceUnderstandingOutput(output, input), run: { id: "run_one", sessionId: "ses_one", dispatchId: "disp_one", extra: "dropped" },
    units: [], ...extra } });
  const unverified = projectSourceDerivedRecord(row({ usage: null, verification: "unverified" }));
  assert.equal(unverified.verification, "unverified");
  assert.equal(unverified.usage, null);
  assert.equal(unverified.summary, output.summary);
  assert.deepEqual(unverified.run, { id: "run_one", sessionId: "ses_one", dispatchId: "disp_one" });
  const graded = projectSourceDerivedRecord(row({ usage: { currency: "CNY", modelId: "m", providerId: "p", actualCost: 0.1, inputTokens: 1, outputTokens: 2, secret: "dropped" } }));
  assert.equal(Object.hasOwn(graded, "verification"), false, "a vouched-for understanding carries no label");
  assert.deepEqual(graded.usage, { currency: "CNY", modelId: "m", providerId: "p", actualCost: 0.1, inputTokens: 1, outputTokens: 2 });
  // Only the one label is ever projected, whatever the row holds.
  assert.equal(Object.hasOwn(projectSourceDerivedRecord(row({ usage: null, verification: "anything else" })), "verification"), false);
});

test("the source card carries the materials ledger beside the parser's coverage, and a source cut before the extraction carries none", () => {
  const materials = { version: 1, status: "partial", extraction: { materials: "evimed-materials@1", parser: "evimed-extract@0.5.0" }, sourceSha256: "a".repeat(64),
    values: { total: 10, located: 6, ambiguous: 1, unlocated: 2, unextracted: 1, failed: 0 }, pages: { status: "mapped", pageCount: 12 } };
  const card = projectSourceManifestRecord({ payload: { status: "complete", coverage: { total: 1, accounted: 1, failed: 0, materials }, analysis: { generation: 1, phase: "indexed", schemaVersion: 1, unitCount: 1 } } });
  assert.deepEqual(card.payload.coverage.materials, materials);
  const older = projectSourceManifestRecord({ payload: { status: "complete", coverage: { total: 1, accounted: 1, failed: 0 }, analysis: { generation: 1, phase: "indexed", schemaVersion: 1, unitCount: 1 } } });
  assert.equal(older.payload.coverage.materials, undefined, "absent is not extracted, never zero");
});

test("independent notes with identical bytes retain independent source identities", async () => {
  const { service } = fixture();
  const first = await service.register("user-one", upload({ path: "knowledge-base/notes/first.md" }));
  const second = await service.register("user-one", upload({ path: "knowledge-base/notes/second.md" }));
  assert.notEqual(first.source.id, second.source.id);
  assert.equal(second.duplicate, false);
});

test("a deleted content identity is restored with a fresh generation", async () => {
  const { service, documents } = fixture();
  const first = await service.register("user-one", upload());
  const tombstone = { ...first.source, deletedAt: "2026-09-07T00:00:00Z", revision: 2,
    payload: { ...first.source.payload, generation: 2, status: "canceled", deletion: { status: "pending" } } };
  documents.rows.set(documents.key("user-one", "source", first.source.id), tombstone);
  const get = documents.get.bind(documents);
  documents.get = async (userId, kind, id, options = {}) => {
    const row = await get(userId, kind, id);
    return row?.deletedAt && !options.includeDeleted ? null : row;
  };
  documents.restore = async (userId, kind, id, revision) => {
    const row = await get(userId, kind, id);
    assert.equal(row.revision, revision);
    const restored = { ...row, revision: revision + 1, deletedAt: null };
    documents.rows.set(documents.key(userId, kind, id), restored);
    return restored;
  };
  const again = await service.register("user-one", upload());
  assert.equal(again.source.id, first.source.id);
  assert.equal(again.source.deletedAt, null);
  assert.equal(again.source.payload.generation, 3);
  assert.equal(again.source.payload.status, "queued");
  assert.equal(again.source.payload.deletion, null);
});

test("an ambiguous legacy note merge is preserved for old references and never guessed as a new note identity", async () => {
  const { service, documents } = fixture();
  const legacyId = sourceIdFor("project-one", "a".repeat(64));
  const legacy = await documents.put("user-one", "source", legacyId, {
    paths: ["knowledge-base/notes/first.md", "knowledge-base/notes/second.md"], generation: 1,
    fingerprint: { sha256: "a".repeat(64) }, status: "complete",
  }, { expectedRevision: 0, projectId: "project-one" });
  const saved = await service.register("user-one", upload({ path: "knowledge-base/notes/first.md" }));
  assert.notEqual(saved.source.id, legacyId);
  assert.deepEqual(await documents.get("user-one", "source", legacyId), legacy);
});

test("alias changes persist distinct binding events and replay retirement only while the generation stays retired", async () => {
  const documents = new MemoryDocuments(), jobs = new MemoryJobs(), events = [];
  const service = new SourceService(documents, jobs, { afterReplace: async event => events.push(event) });
  const a = await service.register("user-one", upload());
  await service.register("user-one", upload({ path: "knowledge-base/copy.txt" }));
  await service.register("user-one", upload({ sha256: "b".repeat(64) }));
  let replacementJobs = jobs.enqueued.filter(job => job.payload.action === "source-replace");
  assert.equal(replacementJobs.length, 1);
  assert.equal(replacementJobs[0].payload.event.sourceRetired, false);
  const replay = job => service.consumeReplacement({ ...job, projectId: job.options.projectId });
  await replay(replacementJobs[0]);
  assert.equal(events[0].sourceRetired, false);
  await service.register("user-one", upload({ path: "knowledge-base/copy.txt", sha256: "b".repeat(64) }));
  replacementJobs = jobs.enqueued.filter(job => job.payload.action === "source-replace");
  const retirement = replacementJobs.at(-1);
  assert.equal(retirement.payload.event.sourceRetired, true);
  await replay(retirement);
  assert.equal(events.at(-1).sourceRetired, true);
  await service.register("user-one", upload());
  assert.equal((await service.get("user-one", a.source.id)).payload.publication.current, true);
  await replay(retirement);
  assert.equal(events.at(-1).sourceRetired, false, "delayed old retirement cannot revoke reintroduced bytes");
  await service.register("user-one", upload({ sha256: "b".repeat(64) }));
  replacementJobs = jobs.enqueued.filter(job => job.payload.action === "source-replace");
  const sameFamily = replacementJobs.filter(job => job.payload.event.familyId === a.source.payload.familyId);
  assert.deepEqual(sameFamily.map(job => job.payload.event.by.version), [2, 3, 4]);
  await replay(retirement);
  assert.equal(events.at(-1).sourceRetired, false, "an old retirement cannot revoke a later retired generation");
});

test("replacement replay refuses an account reincarnation before invoking dependencies", async () => {
  const documents = new MemoryDocuments(), jobs = new MemoryJobs();
  let called = false;
  const service = new SourceService(documents, jobs, { afterReplace: async () => { called = true; } });
  documents.database = { query: async () => ({ rows: [{ generation: "new-account" }] }) };
  service.withRegistrationLocks = async (_keys, operation) => operation();
  await assert.rejects(service.consumeReplacement({ userId: "user-one", projectId: "project-one", payload: {
    accountCreatedAt: "old-account", event: { userId: "user-one", projectId: "project-one", replaced: { sourceId: "old" } },
  } }), { code: "source_account_changed" });
  assert.equal(called, false);
});
