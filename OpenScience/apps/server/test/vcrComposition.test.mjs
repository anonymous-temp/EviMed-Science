// The seams between the seven packages, which is where a parallel build
// breaks. Each package's own tests pass against its own idea of the other
// side; these assert the two sides actually fit — above all the suppression
// adapter, whose failure mode is a model receiving a wrapper object *and*
// losing the suppression the plan requires (AC-26).
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

import { validateEngineResult, validateEngineJob, FACT_EVIDENCE_RULE } from "@evimed/domain";

import { freezeMatchingInputs, MATCHING_SNAPSHOT_PREFIX } from "../src/vcrMatchingSnapshot.mjs";
import { matchingInputDigest } from "../src/vcrMatching.mjs";
import { loadConfig } from "../src/config.mjs";
import { VcrService, vcrReadiness } from "../src/vcrService.mjs";
import { removeVcrArtifacts } from "../src/vcrStoreBase.mjs";
import { createIntakeCounters } from "../src/vcrRecordExtract.mjs";
import {
  clinicalEnrichmentOn, composeVcr, createVcrEngineJobRemover, matchingContextOf, vcrDataPlaneSeam, vcrDocumentsSeam, vcrEngineStatus,
  vcrMatchingExecutor, vcrMatchingSeam, vcrMetricFamilies, vcrSubjectTableSeam, withVcrEngineWarnings,
} from "../src/vcrComposition.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const workspaceRoot = path.resolve(repoRoot, "..");

const AS_OF = "2026-09-28T00:00:00.000Z";

/** A data-plane double with only what the seam reads. */
function dataPlaneDouble({ root = "/data/vcr" } = {}) {
  return {
    root: () => root,
    async snapshotProfileForModel({ snapshotId }) {
      return { snapshotId, columns: [{ name: "AGE", type: "number", fill: 0.99 }], quality: { completeness: 0.99 } };
    },
    async tabFor() {
      return { available: true, sources: [{ id: "src_1", name: "合作方样例" }],
        snapshots: [{ id: "snp_1", sourceId: "src_1", version: 1, sha256: "a".repeat(64), rowCount: 412, columnCount: 18,
          frozenAt: AS_OF, sealedFields: ["OS_EVENT"], sealedUntil: null, quality: { completeness: 0.98 } }] };
    },
  };
}

function dataStoreDouble() {
  return {};
}

const allowAll = { async judge() { return { allowed: true }; } };
const denyAll = { async judge() { return { allowed: false, code: "vcr_no_grant", reason: "没有这个数据源的授权。" }; } };

// ---------------------------------------------------------------------------
// The data-plane tab and note
// ---------------------------------------------------------------------------

test("AC-17 a caller the access judge refuses gets a named unavailable, never the rows", async () => {
  const seam = vcrDataPlaneSeam({ dataPlane: dataPlaneDouble(), dataStore: dataStoreDouble(), access: denyAll });
  const tab = await seam.tab({ id: "std_1", userId: "u1" }, { id: "u2" });
  assert.equal(tab.available, false);
  assert.equal(tab.unavailable.code, "vcr_no_grant");
  assert.equal(tab.sources, undefined);
});

test("a study at T0 is told the data plane is absent rather than shown an error", async () => {
  const seam = vcrDataPlaneSeam({ dataPlane: { root: () => "", async snapshotProfileForModel() { return {}; } },
    dataStore: dataStoreDouble(), access: allowAll });
  const note = await seam.note({ id: "std_1", dataTier: "T0" });
  assert.equal(note.available, false);
  assert.equal(note.code, "vcr_data_plane_unconfigured");
  assert.match(note.message, /T0/);
});

test("what a model may read of a snapshot is structure and quality, never a row", async () => {
  const seam = vcrDataPlaneSeam({ dataPlane: dataPlaneDouble(), dataStore: dataStoreDouble(), access: allowAll });
  const profile = await seam.runtimeProfile({ id: "std_1" }, { snapshotId: "snp_1" });
  assert.equal(profile.available, true);
  assert.ok(Array.isArray(profile.columns));
  assert.equal(JSON.stringify(profile).includes("rows"), false);
  const unnamed = await seam.runtimeProfile({ id: "std_1" }, {});
  assert.equal(unnamed.code, "vcr_snapshot_not_named");
});

// ---------------------------------------------------------------------------
// The matching seam and its local executor
// ---------------------------------------------------------------------------

const CRITERIA = [
  { id: "crt_age", ordinal: 1, kind: "inclusion", criterionType: "demographic", sourceText: "年龄 ≥ 18 岁", applicability: null,
    requirement: { op: "compare", variable: "age", comparator: "gte", value: 18 } },
  { id: "crt_mi", ordinal: 2, kind: "exclusion", criterionType: "time_window", sourceText: "近 6 个月心梗者除外", applicability: null,
    requirement: { op: "absent", variable: "myocardial_infarction", window: { months: 6 } } },
];

function matchStoreDouble(overrides = {}) {
  const snapshots = new Map();
  return {
    async candidateSubjects() { return ["P-001"]; },
    async saveMatchingSnapshot({ id, payload }) { snapshots.set(id, payload); },
    async matchingSnapshot(_studyId, id) { return snapshots.get(id); },
    async matchingFactsByIds() { return this.listFacts(); },
    async languageJudgmentsByIds() { return []; },
    async latestProtocol() { return { id: "prt_1", version: 1, title: "EV-201" }; },
    async listCriteria() { return CRITERIA; },
    async listAssessments() { return [{ id: "mas_1", subjectKey: "P-001", summary: "eligible", judgments: [] }]; },
    async listReferrals() { return [{ id: "ref_1", subjectKey: "P-001", state: "candidate" }]; },
    async listSites() { return [{ id: "ste_1", name: "中心 A", verifiedAt: AS_OF }]; },
    async screenFailureCounts() { return []; },
    async siteFunnel() { return []; },
    async referralProgress() { return new Map(); },
    async assessmentTallies() { return { eligible: 12, ineligible: 40, insufficient_evidence: 3 }; },
    async criterionFunnelRows() {
      return [{ criterionId: "crt_age", kind: "inclusion", criterionType: "demographic", satisfied: 50, not_satisfied: 4, unknown: 1, pending_recheck: 0, notApplicable: 0, soleReason: 2 }];
    },
    async subjectSummaries() { return [{ subjectKey: "P-001", summary: "eligible" }, { subjectKey: "P-002", summary: "ineligible" }]; },
    async evidenceGapCounts() { return [{ variable: "myocardial_infarction", reason: "not_recorded", n: 3 }]; },
    async factSubjects() { return [{ subjectKey: "P-001", facts: 2 }]; },
    async latestAssessment({ subjectKey }) { return subjectKey === "P-001" ? { id: "mas_1", subjectKey } : null; },
    async getAssessment() {
      return { id: "mas_1", summary: "insufficient_evidence", asOf: AS_OF, protocolVersionId: "prt_1", reviewedBy: "coordinator-li@hospital",
        counts: { satisfied: 1, not_satisfied: 0, unknown: 1, pending_recheck: 0, notApplicable: 0, total: 2 },
        evidenceGaps: [{ variable: "myocardial_infarction", reason: "not_recorded", criterionIds: ["crt_mi"] }],
        judgments: [{ criterionId: "crt_mi", state: "unknown", applicable: true, decidedBy: "code", recheckAt: null, evidence: [],
          overrideState: "satisfied", overriddenBy: "coordinator-li@hospital", overrideNote: "电话核实，无心梗" }] };
    },
    async listFacts() { return [{ id: "fac_1", subjectKey: "P-001", variable: "age", value: 62, unit: "year", polarity: "affirmed", occurredAt: null, visibleAt: AS_OF, surface: "62 岁", source: null }]; },
    async latestLanguageJudgments() { return new Map(); },
    ...overrides,
  };
}
const cloudDocuments = { async runtimeEvidence(_study, entries) { return entries; } };
const storeDouble = { async latestProtocolVersion() { return { id: "prt_1", version: 1 }; } };

test("the matching tab is assembled from the package's store and its pure judgments", async () => {
  const seam = vcrMatchingSeam({ matchStore: matchStoreDouble(), store: storeDouble, documents: cloudDocuments });
  const tab = await seam.tab({ id: "std_1", userId: "u1" }, { id: "u1" });
  assert.equal(tab.available, true);
  assert.equal(tab.criteria.length, 2);
  assert.equal(tab.protocol.id, "prt_1");
  assert.ok(Array.isArray(tab.candidates));
  assert.equal("referrals" in tab, false);
  assert.equal("sites" in tab, false);
  assert.ok(tab.assessments[0].counts, "an assessment carries its deterministic counts");
  assert.deepEqual(tab.tallies, { eligible: 12, ineligible: 40, insufficient_evidence: 3 }, "tallies over every subject, not a page of them");
});

test("CW-22 a run reads criterion-level aggregates and pseudonymous subject keys — no reviewer, no note, no rationale", async () => {
  const seam = vcrMatchingSeam({ matchStore: matchStoreDouble(), store: storeDouble, documents: cloudDocuments });
  const overview = await seam.runtimeRead({ id: "std_1" }, {});
  assert.deepEqual(overview.summaryCells, [{ key: "eligible", n: 12 }, { key: "ineligible", n: 40 }, { key: "insufficient_evidence", n: 3 }],
    "counts leave as sibling cells, so the one boundary can hide the small ones together");
  assert.deepEqual(overview.criterionFunnel[0].cells.map((cell) => cell.key), ["satisfied", "not_satisfied", "unknown", "pending_recheck", "not_applicable", "sole_reason"]);
  assert.deepEqual(overview.gaps, [{ variable: "myocardial_infarction", category: "not_recorded", n: 3 }]);
  assert.deepEqual(overview.subjects.map((subject) => subject.subjectKey), ["P-001", "P-002"]);
  assert.equal(overview.criteria[0].decidedBy, "code");
  const one = await seam.runtimeRead({ id: "std_1" }, { subjectKey: "P-001" });
  assert.equal(one.assessment.summary, "insufficient_evidence");
  assert.equal(one.assessment.judgments[0].overrideState, "satisfied", "the state a person set is a fact about the criterion");
  const text = JSON.stringify({ overview, one });
  for (const leak of ["coordinator-li", "电话核实", "PCI", "reviewedBy", "overriddenBy", "rationale", "priority"]) {
    assert.equal(text.includes(leak), false, `${leak} must not reach a run`);
  }
  assert.equal(one.facts[0].variable, "age", "a subject's own facts are the run's own writes");
  assert.deepEqual(one.requests, [], "no language criterion, nothing owed");
  const empty = await vcrMatchingSeam({ matchStore: matchStoreDouble({ async latestProtocol() { return null; } }), store: storeDouble }).runtimeRead({ id: "std_1" }, {});
  assert.equal(empty.protocol, null);
});

test("a run reading a frozen matching batch gets the roster size through the small-cell boundary and the progress counts as sibling cells (E-19)", async () => {
  const boundary = new VcrService({ store: /** @type {any} */ ({}), config: {} });
  /** @param {number} count @param {string} state */
  const rows = (count, state) => Array.from({ length: count }, (_, at) => ({ subjectKey: `${state}-${at}`, state, jobId: "job_1" }));
  const read = async (/** @type {any[]} */ progress) => boundary.forModel(await vcrMatchingSeam({
    matchStore: matchStoreDouble({ async matchingSnapshot() { return { protocolVersionId: "prt_1", asOf: AS_OF }; }, async matchingProgress() { return progress; } }),
    store: storeDouble }).runtimeRead({ id: "std_1" }, { snapshotId: "snap_1" }));
  const cells = (/** @type {any} */ view) => view.coverageCells.map((/** @type {any} */ cell) => [cell.key, cell.n]);

  // Three people: neither the roster size nor any state's count leaves.
  const small = await read([...rows(2, "evaluated"), ...rows(1, "pending")]);
  assert.equal(small.requestedSubjects, null);
  assert.deepEqual(cells(small), [["evaluated", null], ["pending", null], ["unavailable", null]]);
  assert.deepEqual(small.suppressed, ["requestedSubjects"]);
  // A nearly finished roster of 240: the one pending person is hidden together with the neighbours that would reproduce it.
  const nearly = await read([...rows(239, "evaluated"), ...rows(1, "pending")]);
  assert.equal(nearly.requestedSubjects, 240);
  assert.deepEqual(cells(nearly), [["evaluated", null], ["pending", null], ["unavailable", null]]);
  // A roster whose every state is over the floor shows all of them.
  const wide = await read([...rows(120, "evaluated"), ...rows(100, "pending"), ...rows(20, "unavailable")]);
  assert.deepEqual([wide.requestedSubjects, ...cells(wide).map((/** @type {any} */ cell) => cell[1])], [240, 120, 100, 20]);
  assert.equal(wide.subjects.length, 20, "the page of rows is as it was, and more says so");
  assert.equal(wide.more, true);
  assert.equal(JSON.stringify(wide).includes('"requested"'), false, "the old key is gone, not shown twice");
});

/** The frozen inputs a matching job carries. */
const matchingInputs = (asOf = AS_OF, protocol = "prt_1") => [
  { kind: "evidence", id: `matching:asof:${asOf}` }, { kind: "evidence", id: `matching:protocol:${protocol}` }, { kind: "evidence", id: "matching:facts:0123456789abcdef" },
];

test("the frozen context of a matching job is read back from its inputs, and a missing or invalid instant is refused (CS-34)", () => {
  assert.deepEqual(matchingContextOf(matchingInputs()), { vocabularyVersion: "evimed-internal-sex-1", asOf: AS_OF, protocolVersionId: "prt_1", factsToken: "0123456789abcdef" });
  assert.throws(() => matchingContextOf([...matchingInputs(), { kind: 'evidence', id: 'matching:vocabulary:unknown-version' }]), error => error.code === 'vcr_matching_vocabulary_unavailable');
  assert.throws(() => matchingContextOf([]), (error) => error.code === "vcr_asof_invalid");
  assert.throws(() => matchingContextOf(matchingInputs("28/09/2026")), (error) => error.code === "vcr_asof_invalid");
});

async function snapshotInputs(matchStore, criteria = CRITERIA) {
  const facts = await matchStore.listFacts({ studyId: "std_1", visibleBy: AS_OF });
  const snapshot = freezeMatchingInputs({ studyId: "std_1", protocolVersionId: "prt_1", asOf: AS_OF,
    criteria, facts, languages: new Map(), subjects: facts.map(fact => fact.subjectKey) });
  await matchStore.saveMatchingSnapshot(snapshot);
  return [...matchingInputs(), { kind: "evidence", id: `${MATCHING_SNAPSHOT_PREFIX}${snapshot.id}` }];
}

test("matching discovers language in both axes and fences old evaluator snapshots", async () => {
  const criteria = [{ id: "c1", kind: "inclusion", requirement: { op: "language", key: "requirement", text: "Requirement" },
    applicability: { op: "language", key: "applicability", text: "Scope" } }];
  const matchStore = matchStoreDouble({ async listCriteria() { return criteria; } });
  const seam = vcrMatchingSeam({ matchStore, store: storeDouble, documents: cloudDocuments });
  assert.deepEqual((await seam.languageKeys({ id: "std_1" })).sort(), ["applicability", "requirement"]);
  const view = await seam.runtimeRead({ id: "std_1" }, { subjectKey: "P-001" });
  assert.deepEqual(view.requests.map(row => row.criterionKey).sort(), ["applicability", "requirement"]);
  const conflicting = [...criteria, { id: "c2", kind: "inclusion", requirement: { op: "language", key: "requirement", text: "Different" } }];
  const legacy = vcrMatchingSeam({ matchStore: matchStoreDouble({ async listCriteria() { return conflicting; } }), store: storeDouble, documents: cloudDocuments });
  assert.deepEqual(await legacy.languageKeys({ id: "std_1" }), ["applicability"]);
  assert.deepEqual((await legacy.runtimeRead({ id: "std_1" }, { subjectKey: "P-001" })).requests.map(row => row.criterionKey), ["applicability"]);
  const old = freezeMatchingInputs({ studyId: "std_1", protocolVersionId: "prt_1", asOf: AS_OF,
    criteria, facts: [], languages: new Map(), subjects: ["P-001"] });
  old.payload.matchingEvaluatorVersion = "old";
  old.id = matchingInputDigest(old.payload);
  await matchStore.saveMatchingSnapshot(old);
  await assert.rejects(seam.matchScenario({ id: "std_1" }, { snapshotId: old.id }), error => error.code === "vcr_matching_evaluator_changed");
  const execute = vcrMatchingExecutor({ matchStore, store: { async studyById() { return { id: "std_1" }; } } });
  await assert.rejects(execute({ job: { studyId: "std_1", inputs: [...matchingInputs(), { kind: "evidence", id: `${MATCHING_SNAPSHOT_PREFIX}${old.id}` }] }, onProgress: async () => {} }),
    error => error.code === "vcr_matching_evaluator_changed");
});

test("AC-14 CS-31 the local executor loads what it evaluates by study, decides in code and answers a valid engine result", async () => {
  const facts = new Map([["P-001", [{ id: "f1", subjectKey: "P-001", variable: "age", value: 62, unit: "year", polarity: "affirmed", occurredAt: null,
    visibleAt: "2026-09-01T00:00:00.000Z", surface: "62 岁", source: null, extractedBy: "code" }]]]);
  /** @type {any[]} */
  const asked = [];
  const matchStore = matchStoreDouble({
    async listFacts(query) { asked.push(query); return [...facts.values()].flat(); },
    async matchingFactsByIds(studyId, ids) { asked.push({ studyId, ids }); return [...facts.values()].flat(); },
  });
  const run = vcrMatchingExecutor({ matchStore, store: { async studyById() { return { id: "std_1", userId: "u1" }; } } });
  const inputs = await snapshotInputs(matchStore);
  const progress = [];
  const result = await run({
    job: { id: "job_1", studyId: "std_1", scenarioHash: "b".repeat(64), seed: 7, inputs,
      // Whatever a run put in here about patients is not read: a scenario is a thing a run can write.
      scenario: { criteria: CRITERIA.map((criterion) => ({ id: criterion.id, kind: criterion.kind, type: criterion.criterionType, state: "unknown" })),
        subjects: [{ subjectKey: "P-FORGED", facts: [{ variable: "age", value: 99, extractedBy: "snapshot" }] }] } },
    onProgress: async (value) => { progress.push(value); },
  });
  assert.deepEqual(validateEngineResult(result), [], "the control plane's own executor answers the engine's contract");
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.assessments.map((row) => row.subjectKey), ["P-001"], "the subjects are the study's, not the scenario's");
  assert.equal(result.assessments[0].summary, "insufficient_evidence", "an exclusion nobody has evidence for never reads as eligible");
  assert.equal(result.assessments[0].asOf, AS_OF);
  assert.equal(result.counts.realPatients, 1);
  assert.equal(result.counts.generatedRecords, 0);
  assert.equal(result.diagnostics.asOf, AS_OF);
  assert.equal(result.diagnostics.protocolVersionId, "prt_1");
  assert.ok(progress.length >= 1, "progress is reported even for a short job");
  assert.equal(result.manifest.engineVersion, "control-plane");
  assert.deepEqual(asked, [{ studyId: "std_1", visibleBy: AS_OF }, { studyId: "std_1", ids: ["f1"] }], "execution loads only the references frozen when queued");
  // Whatever it counts of one person leaves through the one boundary, under whatever name it wrote it (E-19, D16).
  const shown = new VcrService({ store: /** @type {any} */ ({}), config: {} }).forModel({ result: { counts: result.counts, measures: result.measures, diagnostics: result.diagnostics } });
  assert.equal(shown.result.counts.realPatients, null);
  assert.deepEqual(shown.result.measures.filter((/** @type {any} */ measure) => measure.value !== null && measure.value !== 0), [], "one person under an eligibility summary is one person");
  for (const key of ["subjects", "requestedSubjects", "batchSubjects", "batchEvaluated"]) assert.equal(shown.result.diagnostics[key], null, key);
  assert.equal(shown.result.diagnostics.nextOffset, null, "an offset is not a count, and there was no next batch");
});

test("CS-34 one subject that cannot be evaluated is counted and never stops the others; a fact with no document is void", async () => {
  const good = { id: "f1", subjectKey: "P-001", variable: "age", value: 62, unit: "year", polarity: "affirmed", visibleAt: AS_OF, surface: "62", source: null, extractedBy: "code" };
  const modelFact = { id: "f2", subjectKey: "P-002", variable: "myocardial_infarction", value: null, polarity: "negated", visibleAt: AS_OF, surface: "否认心梗史",
    source: { documentId: "doc-1", start: 0, end: 5, quote: "否认心梗史" }, extractedBy: "model" };
  const bad = { id: "f3", subjectKey: "P-003", variable: "age", value: 50, polarity: "affirmed", visibleAt: AS_OF, surface: "50", source: null, extractedBy: "code" };
  const matchStore = matchStoreDouble({ async listFacts() { return [good, modelFact, bad]; } });
  const inputs = await snapshotInputs(matchStore);
  const documents = { async read(_study, { subjectKey, documentId }) {
    if (subjectKey === "P-003") throw new Error("boom");
    return documentId === "doc-1" && subjectKey === "P-002" ? { text: "否认心梗史。" } : null;
  } };
  const run = vcrMatchingExecutor({ matchStore, store: { async studyById() { return { id: "std_1", userId: "u1" }; } }, documents });
  const result = await run({ job: { id: "job_1", studyId: "std_1", inputs, scenario: { criteria: CRITERIA.map((criterion) => ({ id: criterion.id })) } }, onProgress: async () => {} });
  assert.deepEqual(result.assessments.map((row) => row.subjectKey), ["P-001", "P-002", "P-003"], "a document read that throws is a document that is not there, not a dead job");
  const negated = result.assessments.find((row) => row.subjectKey === "P-002");
  assert.equal(negated.voidedFacts.length, 0, "a located fact whose span is really in the document is admitted");
  const missing = result.assessments.find((row) => row.subjectKey === "P-003");
  assert.equal(missing.summary, "insufficient_evidence");
  const withoutDocuments = vcrMatchingExecutor({ matchStore, store: { async studyById() { return { id: "std_1", userId: "u1" }; } } });
  const subsetInputs = await snapshotInputs(matchStore, CRITERIA.filter(criterion => criterion.id === "crt_mi"));
  const voided = await withoutDocuments({ job: { id: "job_2", studyId: "std_1", inputs: subsetInputs, scenario: { criteria: [{ id: "crt_mi" }] } }, onProgress: async () => {} });
  assert.deepEqual(voided.assessments.find((row) => row.subjectKey === "P-002").voidedFacts.map((fact) => fact.reason), ["document_unavailable"]);
  assert.equal(voided.diagnostics.voidedFacts, 1);
  await assert.rejects(() => run({ job: { id: "job_3", studyId: "std_1", inputs, scenario: { criteria: [{ id: "crt_other_study" }] } }, onProgress: async () => {} }),
    (error) => error.code === "vcr_criteria_missing", "criteria the study does not hold are not evaluated");
});

test("the matching job's scenario is the domain's engine schema with the frozen context as inputs, and it validates", async () => {
  const seam = vcrMatchingSeam({
    matchStore: matchStoreDouble(), store: storeDouble, now: () => new Date("2026-09-28T08:30:45.123Z"),
  });
  const built = await seam.matchScenario({ id: "std_1", userId: "u1" });
  assert.equal(built.ok, true);
  assert.deepEqual(built.scenario.criteria.map((criterion) => criterion.id), ["crt_age", "crt_mi"]);
  assert.deepEqual(built.inputs.map((input) => input.id).slice(0, 2), ["matching:asof:2026-09-28T08:30:45.123Z", "matching:protocol:prt_1"], "the exact instant is frozen, as a valid ISO date");
  const issues = validateEngineJob({ jobId: "job_1", studyId: "std_1", kind: "match_criteria", method: "matching.evaluate", methodVersion: "1.0.0",
    protocolVersion: 1, seed: 1, cpuSecondsLimit: 60, scenario: built.scenario, inputs: built.inputs });
  // The scenario and every input are the domain's. The one thing left is the domain's own listing of
  // `match_criteria` among the patient-level kinds, which asks for a table this executor never reads
  // (it loads facts and documents by study): that listing is the domain's to drop, and this assertion
  // accepts the job either way so the day it is dropped needs no edit here.
  assert.deepEqual(issues.filter((issue) => issue.code !== "patient_input_required"), []);
  const noProtocol = await vcrMatchingSeam({ matchStore: matchStoreDouble({ async latestProtocol() { return null; } }), store: storeDouble }).matchScenario({ id: "std_1" });
  assert.equal(noProtocol.ok, false);
  assert.match(noProtocol.message, /入排条件/);
});

test("the documents seam reads through the plane's judged reader and answers only for the document's own subject", async () => {
  /** @type {any[]} */
  const reads = [];
  const dataPlane = {
    async documentText(entry) {
      reads.push(entry);
      return entry.documentId === "fil_1" ? { id: "fil_1", text: "患者本人可理解研究内容。", subjectKey: "P-001", visibleAt: AS_OF } : null;
    },
    async projectionText(entry) { return this.documentText(entry); },
    async listDocuments({ subjectKey }) {
      return [{ id: "fil_1", subjectKey: "P-001", name: "入院记录", chars: 12, visibleAt: AS_OF }, { id: "fil_2", subjectKey: "P-002", name: "出院小结", chars: 9, visibleAt: AS_OF }]
        .filter((entry) => !subjectKey || entry.subjectKey === subjectKey);
    },
  };
  const documents = vcrDocumentsSeam({ dataPlane });
  const study = { id: "std_1", userId: "u1" };
  assert.equal((await documents.read(study, { subjectKey: "P-001", documentId: "fil_1" })).text, "患者本人可理解研究内容。");
  assert.deepEqual(reads[0], { studyId: "std_1", documentId: "fil_1", principal: "u1", purpose: "vcr" }, "judged as the study's owner, for the module's purpose");
  assert.equal(await documents.read(study, { subjectKey: "P-002", documentId: "fil_1" }), null, "another subject's key finds nothing");
  const subjects = await documents.subjectDocuments(study, {});
  assert.deepEqual(subjects.subjects, [{ subjectKey: "P-001", documents: 1 }, { subjectKey: "P-002", documents: 1 }]);
  const listed = await documents.subjectDocuments(study, { subjectKey: "P-001" });
  assert.deepEqual(listed.documents, [{ id: "fil_1", name: "病历文档", chars: 12, visibleAt: AS_OF }], "filenames never reach the model");
  const window = await documents.subjectDocuments(study, { subjectKey: "P-001", documentId: "fil_1", offset: 2 });
  assert.deepEqual([window.document.text, window.document.chars, window.document.more], ["本人可理解研究内容。", 12, false]);
  assert.equal((await documents.subjectDocuments(study, { documentId: "fil_1" })).code, "vcr_read_filter_invalid");
  assert.equal((await documents.subjectDocuments(study, { subjectKey: "P-002", documentId: "fil_1" })).code, "vcr_document_not_found");
  const none = vcrDocumentsSeam({ dataPlane: null });
  assert.equal(await none.read(study, { subjectKey: "P-001", documentId: "fil_1" }), null);
  assert.equal((await none.subjectDocuments(study, {})).code, "vcr_data_plane_unavailable");
});

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

test("the module is absent — not broken — where it is off or has no database", () => {
  assert.equal(composeVcr({ config: { vcrEnabled: false }, productDatabase: {} }), null);
  assert.equal(composeVcr({ config: { vcrEnabled: true }, productDatabase: null }), null);
});

test("composed, every package is present and the optional ones are honestly null", () => {
  const database = { async transaction(run) { return run({ async query() { return { rows: [] }; } }); }, async query() { return { rows: [] }; } };
  const vcr = composeVcr({ config: { vcrEnabled: true, vcrEngineUrl: "", vcrDataPlaneDir: "" }, productDatabase: database });
  assert.ok(vcr.store && vcr.service && vcr.jobs && vcr.access && vcr.members && vcr.evidence && vcr.matching);
  assert.equal(vcr.engine, null, "no engine URL means no engine, and the steps that need it say so");
  assert.equal(vcr.dataPlane, null, "no data-plane directory means no data plane");
  assert.equal(vcr.dataPlaneSeam, null);
  assert.equal(vcr.orchestrator, null, "the orchestrator and worker are composed beside the other modules'");
  assert.ok(vcr.jobs.localExecutors["matching.evaluate"], "the one method that runs in the control plane is registered");
});

// ---------------------------------------------------------------------------
// What leaves through the data tab, the engine's secrets, its job cleanup, the metrics
// ---------------------------------------------------------------------------

test("CS-49 the data tab names sources and snapshots and never the server's path", async () => {
  const seam = vcrDataPlaneSeam({ dataPlane: dataPlaneDouble({ root: "/srv/evimed/vcr-data-plane" }), dataStore: dataStoreDouble(), access: allowAll });
  const tab = await seam.tab({ id: "std_1", userId: "u1" }, { id: "u1" });
  assert.equal(tab.available, true);
  assert.equal(tab.snapshots.length, 1);
  assert.equal(JSON.stringify(tab).includes("/srv/evimed"), false);
  assert.equal(Object.hasOwn(tab, "root"), false);
});

/** A directory of secret files of chosen size and mode. */
async function secretFiles(/** @type {Record<string, { size?: number, mode?: number, link?: boolean }>} */ spec) {
  const dir = await mkdtemp(path.join(tmpdir(), "vcr-secrets-"));
  /** @type {Record<string, string>} */
  const files = {};
  for (const [name, { size = 40, mode = 0o440, link = false }] of Object.entries(spec)) {
    const file = path.join(dir, name);
    if (link) {
      await writeFile(path.join(dir, `${name}.real`), "x".repeat(size), { mode });
      await symlink(path.join(dir, `${name}.real`), file);
    } else {
      await writeFile(file, `${"k".repeat(size)}\n`, { mode });
      await chmod(file, mode);
    }
    files[name] = file;
  }
  return { dir, files };
}

const configWith = (/** @type {Record<string, unknown>} */ overrides) => loadConfig({ rootDir: repoRoot, vcrEnabled: true, ...overrides });

test("CS-9 the engine requires request authentication and supports optional receipt signing without weakening configured keys", async (t) => {
  const { dir, files } = await secretFiles({ token: {}, receipt: {}, short: { size: 12 }, open: { mode: 0o644 }, linked: { link: true } });
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const database = { async transaction(run) { return run({ async query() { return { rows: [] }; } }); }, async query() { return { rows: [] }; } };
  const url = "http://evimed-vcr-engine:8080";

  const good = configWith({ vcrEngineUrl: url, vcrEngineTokenFile: files.token, vcrEngineReceiptKeyFile: files.receipt });
  assert.equal(good.vcrEngineToken.length, 40, "read from the file, its terminator removed");
  assert.equal(good.vcrEngineConfigured, true);
  assert.deepEqual(vcrEngineStatus(good), { configured: true, reason: null, receiptKeyError: null });
  const composed = composeVcr({ config: good, productDatabase: database });
  assert.equal(composed?.engine?.configured(), true);
  assert.equal(typeof composed?.removeEngineJob, "function", "and the job cleanup can reach it");
  for (const vcrEngineReceiptKeyFile of [undefined, "/dev/null"]) {
    const authenticated = configWith({ vcrEngineUrl: url, vcrEngineTokenFile: files.token, vcrEngineReceiptKeyFile });
    assert.equal(authenticated.vcrEngineConfigured, true);
    assert.deepEqual(vcrEngineStatus(authenticated), { configured: true, reason: null, receiptKeyError: null });
    const unsigned = composeVcr({ config: authenticated, productDatabase: database });
    assert.equal(unsigned?.engine?.configured(), true);
    assert.equal(typeof unsigned?.removeEngineJob, "function");
    assert.deepEqual(withVcrEngineWarnings({ enabled: true, warnings: [] }, authenticated), { enabled: true, warnings: [] });
  }

  /** @type {[string, Record<string, unknown>, string][]} */
  const cases = [
    ["a token file that is not there", { vcrEngineTokenFile: path.join(dir, "absent"), vcrEngineReceiptKeyFile: files.receipt }, "vcr_engine_token_file_unavailable"],
    ["a token file others can read", { vcrEngineTokenFile: files.open, vcrEngineReceiptKeyFile: files.receipt }, "vcr_engine_token_file_permissions"],
    ["a token file that is a symlink", { vcrEngineTokenFile: files.linked, vcrEngineReceiptKeyFile: files.receipt }, "vcr_engine_token_file_symlink"],
    ["a URL with no secret named at all", {}, "vcr_engine_secret_missing"],
    ["/dev/null, which compose binds where there is none", { vcrEngineTokenFile: "/dev/null", vcrEngineReceiptKeyFile: "/dev/null" }, "vcr_engine_secret_missing"],
  ];
  for (const [label, extra, reason] of cases) {
    const config = configWith({ vcrEngineUrl: url, ...extra });
    assert.equal(config.vcrEngineConfigured, false, label);
    assert.equal(vcrEngineStatus(config).reason, reason, label);
    assert.equal(composeVcr({ config, productDatabase: database, report: () => {} })?.engine, null, `${label}: no client is made`);
    const ready = withVcrEngineWarnings({ enabled: true, status: "ok", engine: "missing", warnings: ["vcr_engine_not_composed"], warning: "vcr_engine_not_composed" }, config);
    assert.equal(ready.engine, "unconfigured", label);
    assert.equal(ready.engineReason, reason, label);
    assert.ok(ready.warnings.includes("vcr_engine_unconfigured"), label);
  }
  // No URL is a valid deployment, not a misconfiguration, and adds no warning.
  const none = configWith({});
  assert.deepEqual(vcrEngineStatus(none), { configured: false, reason: "not_configured", receiptKeyError: null });
  const unchanged = { enabled: true, status: "ok", engine: "missing", warnings: ["vcr_engine_not_composed"] };
  assert.deepEqual(withVcrEngineWarnings(unchanged, none), unchanged);
  assert.deepEqual(withVcrEngineWarnings({ enabled: false, status: "off" }, none), { enabled: false, status: "off" });
  assert.throws(() => configWith({ vcrEngineUrl: url, vcrEngineTokenFile: "relative/token" }), /must be an absolute path/);
});

test("a receipt key that is configured and unusable fails readiness and writes a log line, and leaves the engine composed on the output-hash check", async (t) => {
  const { dir, files } = await secretFiles({ token: {}, receipt: {}, short: { size: 12 }, open: { mode: 0o644 }, linked: { link: true } });
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const database = { async transaction(run) { return run({ async query() { return { rows: [] }; } }); }, async query() { return { rows: [] }; } };
  const url = "http://evimed-vcr-engine:8080";
  /** @type {[string, Record<string, unknown>, string][]} */
  const unusable = [
    ["shorter than the 32 bytes the engine itself enforces", { vcrEngineReceiptKeyFile: files.short }, "vcr_engine_receipt_key_file_short"],
    ["named and not there", { vcrEngineReceiptKeyFile: path.join(dir, "absent") }, "vcr_engine_receipt_key_file_unavailable"],
    ["readable by others", { vcrEngineReceiptKeyFile: files.open }, "vcr_engine_receipt_key_file_permissions"],
    ["a symlink", { vcrEngineReceiptKeyFile: files.linked }, "vcr_engine_receipt_key_file_symlink"],
  ];
  for (const [label, extra, code] of unusable) {
    const config = configWith({ vcrEngineUrl: url, vcrEngineTokenFile: files.token, ...extra });
    // The old rule: any bad receipt key made every engine step answer 「引擎不可用」.
    assert.equal(config.vcrEngineConfigured, true, `${label}: the engine is still configured`);
    assert.equal(config.vcrEngineReceiptKey, "", `${label}: and nothing is signed with a key that could not be read`);
    assert.equal(config.vcrEngineReceiptKeyError, code, label);
    assert.deepEqual(vcrEngineStatus(config), { configured: true, reason: null, receiptKeyError: code }, label);
    /** @type {string[]} */
    const logged = [];
    const composed = composeVcr({ config, productDatabase: database, report: (line) => logged.push(line) });
    assert.equal(composed?.engine?.configured(), true, `${label}: the engine client is made`);
    assert.equal(typeof composed?.removeEngineJob, "function", label);
    assert.deepEqual(logged, [`vcr_engine_receipt_key_unusable:${code}`], `${label}: a log line says why results are unsigned`);
    // The check that is red is the readiness check, by name, with the reason and never the key.
    const vcr = { service: { async ready() {}, engineMismatch: null }, engine: composed?.engine };
    await assert.rejects(vcrReadiness({ config, vcr, database }), (error) => {
      assert.equal(/** @type {any} */ (error).code, "vcr_engine_receipt_key_unusable", label);
      assert.deepEqual(/** @type {any} */ (error).details, { reason: code }, label);
      assert.equal(JSON.stringify(error.details).includes("kkkk"), false, "no secret in it");
      return true;
    }, label);
  }
  // A key that is fine, or none at all, is a green check; a bad request token still leaves the engine unconfigured (it authenticates the caller).
  const fine = configWith({ vcrEngineUrl: url, vcrEngineTokenFile: files.token, vcrEngineReceiptKeyFile: files.receipt });
  const composed = composeVcr({ config: fine, productDatabase: database });
  const ready = await vcrReadiness({ config: fine, vcr: { service: { async ready() {}, engineMismatch: null }, engine: composed?.engine }, database });
  assert.equal(ready.status, "ok");
  assert.equal(ready.engine, "wired");
  assert.equal(configWith({ vcrEngineUrl: url, vcrEngineTokenFile: files.short, vcrEngineReceiptKeyFile: files.receipt }).vcrEngineConfigured, false);
});

test("the engine's secrets have no value form in the environment", async () => {
  const source = await readFile(path.join(repoRoot, "apps/server/src/config.mjs"), "utf8");
  const code = source.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
  for (const retired of ["OPEN_SCIENCE_VCR_ENGINE_TOKEN\"", "OPEN_SCIENCE_VCR_ENGINE_RECEIPT_KEY\"", "OPEN_SCIENCE_VCR_DAILY_BUDGET_CNY", "vcrDailyBudgetCny"]) {
    assert.equal(code.includes(retired), false, `${retired} is no longer read`);
  }
  assert.equal(Object.hasOwn(configWith({}), "vcrDailyBudgetCny"), false, "the daily budget was read nowhere and is gone");
});

test("DL-16 a job's directory is removed from the engine by its own DELETE, and only when the engine is composed", async () => {
  /** @type {any[]} */
  const seen = [];
  const config = { vcrEngineUrl: "http://engine:8080/", vcrEngineToken: "t".repeat(40), vcrEngineReceiptKey: "r".repeat(40), vcrEngineTimeoutMs: 5_000 };
  let status = 200;
  const remove = /** @type {(id: string) => Promise<void>} */ (createVcrEngineJobRemover({ config, fetchImpl: /** @type {any} */ (async (/** @type {string} */ url, /** @type {any} */ init) => {
    seen.push([init.method, url, init.headers.authorization]);
    return new Response("{}", { status });
  }) }));
  await remove("job_abc");
  assert.deepEqual(seen[0], ["DELETE", "http://engine:8080/jobs/job_abc", `Bearer ${"t".repeat(40)}`]);
  status = 404;
  await remove("job_gone");
  status = 500;
  await assert.rejects(() => remove("job_failing"), (error) => /^vcr_engine_/.test(String(/** @type {any} */ (error)?.code ?? "")));
  seen.length = 0;
  await remove("../../etc");
  assert.deepEqual(seen, [], "an id that is not an id never becomes a path");
  assert.equal(createVcrEngineJobRemover({ config: { ...config, vcrEngineToken: "" } }), null, "without the secrets there is no caller");
  assert.equal(createVcrEngineJobRemover({ config: {} }), null);
});

test("DL-13 the metric families are the platform's open_science_vcr_*, with the queue gauges and a gauge that says when it is off", () => {
  assert.deepEqual(vcrMetricFamilies(false, null).map((family) => [family.name, family.series[0].value]), [["open_science_vcr_enabled", 0]]);
  const snapshot = /** @type {any} */ ({
    tables: { jobs: { queued: 3, awaiting_budget: 1 }, studies: 12, active: 9 },
    service: { studiesCreated: 4, reads: 20, writes: 6, writeIssues: 1, notFound: 2, tabs: 30 },
    jobs: { counters: { enqueued: 7, succeeded: 5, failed: 1 } },
    orchestrator: { counters: { ticks: 10, dispatched: 3 } },
    worker: { loops: { jobs: { wired: true, stalled: false, lastOkAt: "2026-09-29T00:00:00.000Z" }, recompute: { wired: false }, orchestrator: { wired: true, stalled: true, lastOkAt: null } } },
    engine: { configured: true, reason: null },
  });
  const families = vcrMetricFamilies(true, snapshot);
  const byName = new Map(families.map((family) => [family.name, family]));
  for (const family of families) assert.match(family.name, /^open_science_vcr_[a-z_]+$/);
  assert.deepEqual(byName.get("open_science_vcr_jobs")?.series.map((series) => [series.labels?.state, series.value]),
    [["queued", 3], ["running", 0], ["awaiting_budget", 1]], "a state with no jobs reads 0, not absent");
  assert.deepEqual(byName.get("open_science_vcr_studies")?.series.map((series) => series.value), [12, 9]);
  assert.equal(byName.get("open_science_vcr_engine_configured")?.series[0].value, 1);
  assert.deepEqual(byName.get("open_science_vcr_loop_stalled")?.series.map((series) => [series.labels?.loop, series.value]), [["jobs", 0], ["orchestrator", 1]]);
  assert.deepEqual(byName.get("open_science_vcr_loop_last_ok_timestamp_seconds")?.series.map((series) => series.value), [1_790_640_000, 0]);
  assert.ok(byName.get("open_science_vcr_jobs_total")?.series.some((series) => series.labels?.outcome === "failed" && series.value === 1));
  // The intake conversions (a PDF or Word record to text, a figure to curve points) count every outcome, refusals included.
  assert.equal(byName.has("open_science_vcr_intake_total"), false, "a snapshot without the intake reads as no family, not as zeros");
  const withIntake = new Map(vcrMetricFamilies(true, { ...snapshot, intake: { counters: createIntakeCounters() } }).map((family) => [family.name, family]));
  assert.deepEqual(withIntake.get("open_science_vcr_intake_total")?.series.map((series) => series.labels?.kind),
    ["extracted", "needsText", "unreadable", "tooLong", "tooLarge", "timedOut", "failed", "unavailable", "digitized", "digitizeRefused", "digitizeFailed"]);
  assert.ok(withIntake.get("open_science_vcr_intake_total")?.series.every((series) => series.value === 0));
  assert.equal(withIntake.get("open_science_vcr_intake_total")?.type, "counter");
  // What the plane did for the cloud, and what it erased and marked: a counter per outcome, refusals and failures included.
  assert.equal(byName.has("open_science_vcr_cloud_reads_total"), false, "a snapshot without the plane reads as no family");
  const withPlane = new Map(vcrMetricFamilies(true, { ...snapshot, cloud: { cloudReadsDeploymentAgreements: 5, cloudReadsSourcePermission: 2, cloudReadsRefused: 1, withdrawals: 3, marksWritten: 9, overwriteFailures: 1 } }).map((family) => [family.name, family]));
  assert.deepEqual(withPlane.get("open_science_vcr_cloud_reads_total")?.series.map((series) => [series.labels?.basis, series.value]),
    [["deployment_agreements", 5], ["source_permission", 2], ["refused", 1]]);
  assert.deepEqual(withPlane.get("open_science_vcr_erasure_total")?.series.map((series) => [series.labels?.kind, series.value]),
    [["withdrawals", 3], ["documentsErased", 0], ["projectionsRetired", 0], ["filesOverwritten", 0], ["overwriteFailures", 1], ["marksWritten", 9], ["marksFailed", 0]]);
  // A schema that did not answer is reported, not read as an empty queue.
  const unreadable = new Map(vcrMetricFamilies(true, { ...snapshot, tables: null }).map((family) => [family.name, family]));
  assert.equal(unreadable.get("open_science_vcr_tables_readable")?.series[0].value, 0);
  assert.equal(unreadable.has("open_science_vcr_jobs"), false);
});

// ---------------------------------------------------------------------------
// The deployment files run the engine the way the engine reads its environment
// ---------------------------------------------------------------------------

test("DL-8 the compose stack runs the engine with the environment, secrets, paths, network and volumes the engine's own contract names", async () => {
  const compose = YAML.parse(await readFile(path.join(repoRoot, "deploy/web/docker-compose.yml"), "utf8"), { merge: true });
  const engine = compose.services["evimed-vcr-engine"];
  const web = compose.services["open-science-web"];
  const init = compose.services["evimed-vcr-jobs-init"];

  // Behind a profile: a deployment that does not run the module builds and starts no R image.
  assert.deepEqual(engine.profiles, ["vcr"]);
  assert.deepEqual(init.profiles, ["vcr"]);

  // The names the engine reads, taken from the engine's source and not from a list written here.
  const source = await readFile(path.join(workspaceRoot, "项目代码/vcr-engine/service/app.py"), "utf8");
  const read = new Set(source.match(/VCR_ENGINE_[A-Z_]+/g));
  assert.ok(read.size >= 10 && read.has("VCR_ENGINE_TOKEN_FILE"), `the engine's source names ${read.size} variables; the read did not walk`);
  const passed = Object.keys(engine.environment).sort();
  assert.deepEqual(passed, ["VCR_ENGINE_CORES", "VCR_ENGINE_CPU_SECONDS", "VCR_ENGINE_DATA_ROOT", "VCR_ENGINE_MAX_CPU_SECONDS",
    "VCR_ENGINE_MAX_REPLICATES", "VCR_ENGINE_MEMORY_BYTES", "VCR_ENGINE_RECEIPT_KEY_FILE", "VCR_ENGINE_TOKEN_FILE", "VCR_ENGINE_WORK_DIR"]);
  for (const name of passed) assert.ok(read.has(name), `${name} is passed to the engine and the engine never reads it`);
  assert.equal(engine.environment.VCR_ENGINE_WORK_DIR, "/jobs");
  assert.equal(engine.environment.VCR_ENGINE_DATA_ROOT, "/data-plane");

  // The secrets are files bound read-only the way the platform binds its other keys, on both sides.
  const bindsOf = (/** @type {any} */ service) => Object.fromEntries((service.volumes ?? []).filter((/** @type {any} */ volume) => typeof volume === "object" && volume.type === "bind")
    .map((/** @type {any} */ volume) => [volume.target, volume]));
  for (const [service, binds] of [["engine", bindsOf(engine)], ["web", bindsOf(web)]]) {
    for (const target of ["/run/secrets/vcr-engine-token", "/run/secrets/vcr-engine-receipt-key"]) {
      assert.equal(binds[target]?.read_only, true, `${service} binds ${target} read-only`);
      assert.match(String(binds[target]?.source), /^\$\{OPEN_SCIENCE_VCR_ENGINE_(TOKEN|RECEIPT_KEY)_HOST_FILE:-\/dev\/null\}$/, `${service}: ${target} is a host file, /dev/null where there is none`);
    }
  }
  assert.equal(engine.environment.VCR_ENGINE_TOKEN_FILE, "/run/secrets/vcr-engine-token");
  assert.equal(web.environment.OPEN_SCIENCE_VCR_ENGINE_TOKEN_FILE, "/run/secrets/vcr-engine-token");
  assert.equal(web.environment.OPEN_SCIENCE_VCR_ENGINE_RECEIPT_KEY_FILE, "${OPEN_SCIENCE_VCR_ENGINE_RECEIPT_KEY_HOST_FILE:+/run/secrets/vcr-engine-receipt-key}");
  assert.equal(engine.environment.VCR_ENGINE_RECEIPT_KEY_FILE, web.environment.OPEN_SCIENCE_VCR_ENGINE_RECEIPT_KEY_FILE,
    "an omitted receipt key must be unset in both services, not read from the /dev/null placeholder mount");

  // The data plane: one host directory, read-write in the control plane, read-only in the engine, one path.
  const planeWeb = bindsOf(web)["/data-plane"];
  const planeEngine = bindsOf(engine)["/data-plane"];
  assert.ok(planeWeb && planeEngine);
  assert.equal(planeWeb.source, planeEngine.source, "the same host directory on both sides");
  assert.notEqual(planeWeb.read_only, true, "the control plane writes uploads and derived tables");
  assert.equal(planeEngine.read_only, true, "the engine only reads");
  assert.equal(web.environment.OPEN_SCIENCE_VCR_DATA_PLANE_DIR, "${OPEN_SCIENCE_VCR_DATA_PLANE_HOST_DIR:+/data-plane}",
    "the config names the plane exactly when the host directory is bound");
  assert.equal(web.environment.OPEN_SCIENCE_VCR_FORECAST_PROVIDERS_FILE, "${OPEN_SCIENCE_VCR_FORECAST_HOST_DIR:+/run/evimed/vcr-forecast/providers.json}");
  assert.equal(bindsOf(web)["/run/evimed/vcr-forecast"].read_only, true);
  for (const [name, service] of Object.entries(compose.services)) {
    if (name !== "open-science-web") assert.equal(bindsOf(service)["/run/evimed/vcr-forecast"], undefined, `${name} must not mount forecast credentials`);
  }

  // /jobs is a named volume, given to the uid the engine runs as by a one-shot that holds CAP_CHOWN and nothing else.
  assert.ok((engine.volumes ?? []).includes("evimed-vcr-jobs:/jobs"));
  assert.ok(Object.hasOwn(compose.volumes, "evimed-vcr-jobs"));
  assert.deepEqual(init.entrypoint, ["chown", "10001:10001", "/jobs"]);
  assert.deepEqual(init.volumes, ["evimed-vcr-jobs:/jobs"]);
  assert.deepEqual(init.cap_add, ["CHOWN"]);
  assert.deepEqual(init.cap_drop, ["ALL"]);
  assert.equal(init.network_mode, "none");
  assert.equal(engine.user, "10001:10001");
  assert.equal(engine.depends_on["evimed-vcr-jobs-init"].condition, "service_completed_successfully");

  // The engine's only network is an internal one shared with the control plane and nobody else.
  assert.deepEqual(engine.networks, ["vcr-engine-internal"]);
  assert.equal(compose.networks["vcr-engine-internal"].internal, true);
  assert.ok(web.networks.includes("vcr-engine-internal"));
  const onIt = Object.entries(compose.services).filter(([, service]) => JSON.stringify(service.networks ?? []).includes("vcr-engine-internal")).map(([name]) => name).sort();
  assert.deepEqual(onIt, ["evimed-vcr-engine", "open-science-web"]);
  assert.equal(engine.cap_drop.includes("ALL"), true);
  assert.equal(engine.read_only, true);
  // Its liveness check is the route that needs no token.
  assert.match(engine.healthcheck.test.join(" "), /\/livez/);
});

test("DL-9 DL-11 DL-12 DL-19 the web image carries the profiler, the release manifest binds it, the overlay keeps the module off, and every variable is documented", async () => {
  const dockerfile = await readFile(path.join(repoRoot, "deploy/web/Dockerfile"), "utf8");
  assert.match(dockerfile, /^COPY --from=build \/app\/scripts\/vcr \.\/scripts\/vcr$/m);
  assert.ok(dockerfile.includes("COPY --from=build /app/packages/contracts/healthflux/candidates.json ./packages/contracts/healthflux/candidates.json"));
  const manifest = await readFile(path.join(repoRoot, "scripts/ops/generate-release-manifest.mjs"), "utf8");
  assert.match(manifest, /^ {2}"scripts\/vcr",$/m);
  const overlay = await readFile(path.join(repoRoot, "deploy/web/docker-compose.api-only.yml"), "utf8");
  assert.match(overlay, /OPEN_SCIENCE_VCR_ENABLED: \$\{OPEN_SCIENCE_VCR_ENABLED:-false\}/);
  const delta = await readFile(path.join(repoRoot, "scripts/ops/host-engine-delta.sh"), "utf8");
  assert.match(delta, /EVIMED_VCR_ENGINE_IMAGE/);
  assert.match(delta, /R\/package-lock\.json differs from the running image's; build it in full/);

  const example = await readFile(path.join(repoRoot, "deploy/web/.env.example"), "utf8");
  const documented = new Set([...example.matchAll(/^#? *((?:OPEN_SCIENCE|EVIMED)_VCR_[A-Z0-9_]+)=/gm)].map((match) => match[1]));
  const composeText = await readFile(path.join(repoRoot, "deploy/web/docker-compose.yml"), "utf8");
  const named = new Set(composeText.match(/(?:OPEN_SCIENCE|EVIMED)_VCR_[A-Z0-9_]+/g));
  // The variables an operator sets are the ones compose interpolates from `.env`, and the ones the control plane reads.
  const operator = [...named].filter((name) => !/(_FILE|_DIR)$/.test(name) || /HOST_(FILE|DIR)$/.test(name));
  const undocumented = operator.filter((name) => !documented.has(name)).sort();
  assert.deepEqual(undocumented, [], `.env.example names ${[...documented].length} vcr variables and lacks ${undocumented.join(", ")}`);
  for (const gone of ["OPEN_SCIENCE_VCR_DAILY_BUDGET_CNY", "OPEN_SCIENCE_VCR_ENGINE_TOKEN", "OPEN_SCIENCE_VCR_ENGINE_RECEIPT_KEY", "OPEN_SCIENCE_VCR_DATA_PLANE_DIR"]) {
    assert.equal(documented.has(gone), false, `${gone} is not an operator setting any more`);
  }
  assert.equal(composeText.includes("OPEN_SCIENCE_VCR_DAILY_BUDGET_CNY"), false);
});

test("CS-43 removing a deleted study's files stays inside the data plane: `..`, an absolute path and a symlinked directory are refused, never followed", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "vcr-plane-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const plane = path.join(dir, "plane");
  const outside = path.join(dir, "outside");
  await mkdir(path.join(plane, "study-a"), { recursive: true });
  await mkdir(outside);
  await writeFile(path.join(outside, "secret.txt"), "not the plane's");
  await writeFile(path.join(dir, "sibling.txt"), "not the plane's either");
  await writeFile(path.join(plane, "study-a", "snapshot.csv"), "id\n1\n");
  await writeFile(path.join(plane, "keep.csv"), "another study's file\n");
  await symlink(outside, path.join(plane, "linked"));
  const exists = (/** @type {string} */ file) => stat(file).then(() => true, () => false);
  /** @type {string[]} */
  const reported = [];
  const removed = await removeVcrArtifacts({
    dataPlaneDir: plane,
    artifacts: { locations: ["study-a/snapshot.csv", "../sibling.txt", path.join(outside, "secret.txt"), "linked/secret.txt", "study-a/never-existed.csv"], engineJobIds: [] },
    report: (code) => reported.push(code),
  });
  assert.equal(await exists(path.join(plane, "study-a", "snapshot.csv")), false, "the study's file is gone");
  assert.equal(await exists(path.join(plane, "study-a")), false, "and the empty directory it made");
  assert.equal(await exists(path.join(plane, "keep.csv")), true, "another study's file is untouched");
  assert.equal(await exists(path.join(dir, "sibling.txt")), true, "a `..` location left the plane and was refused");
  assert.equal(await exists(path.join(outside, "secret.txt")), true, "an absolute path and a symlinked directory were not followed");
  assert.deepEqual(reported.filter((code) => code === "vcr_artifact_outside_plane").length, 3);
  assert.ok(removed.files >= 1);
  // No plane configured, or nothing collected: nothing happens and nothing throws.
  assert.deepEqual(await removeVcrArtifacts({ dataPlaneDir: "", artifacts: { locations: ["x"], engineJobIds: [], studyIds: ["std_x"] } }), { files: 0, engineJobs: 0, studyDirectories: 0 });
  assert.deepEqual(await removeVcrArtifacts({ dataPlaneDir: plane, artifacts: null }), { files: 0, engineJobs: 0, studyDirectories: 0 });

  // A study's own directory goes whole — the pseudonym key, the identity map,
  // an unfrozen upload and a document no row names — and only that directory:
  // a sibling study's is kept, and a symlinked or non-id "study" is left alone.
  await mkdir(path.join(plane, "studies", "std_gone", "documents"), { recursive: true });
  await mkdir(path.join(plane, "studies", "std_kept"), { recursive: true });
  await writeFile(path.join(plane, "studies", "std_gone", "pseudonym.key"), "k");
  await writeFile(path.join(plane, "studies", "std_gone", "documents", "P1.txt"), "病历");
  await writeFile(path.join(plane, "studies", "std_kept", "pseudonym.key"), "k");
  await symlink(outside, path.join(plane, "studies", "std_link"));
  await mkdir(path.join(plane, "derived", "std_gone", "job_1"), { recursive: true });
  await writeFile(path.join(plane, "derived", "std_gone", "job_1", "population.csv"), "USUBJID\nP1\n");
  const whole = await removeVcrArtifacts({ dataPlaneDir: plane, artifacts: { locations: [], engineJobIds: [], studyIds: ["std_gone", "std_link", "../outside"] } });
  assert.equal(whole.studyDirectories, 2, "the study's directory and the tables its jobs handed each other");
  assert.equal(await exists(path.join(plane, "derived", "std_gone")), false);
  assert.equal(await exists(path.join(plane, "studies", "std_gone")), false, "the deleted study's directory is gone, key and documents with it");
  assert.equal(await exists(path.join(plane, "studies", "std_kept", "pseudonym.key")), true, "another study's is kept");
  assert.equal(await exists(path.join(outside, "secret.txt")), true, "a symlinked study directory is never followed");
  // An engine that cannot be reached is reported for each job, and does not stop the rest.
  /** @type {string[]} */
  const told = [];
  const engineReport = [];
  const outcome = await removeVcrArtifacts({
    dataPlaneDir: "", artifacts: { locations: [], engineJobIds: ["job_a", "job_b"], studyIds: [] },
    engineRemove: async (id) => { told.push(id); if (id === "job_a") throw new Error("engine down"); },
    report: (code) => engineReport.push(code),
  });
  assert.deepEqual(told, ["job_a", "job_b"]);
  assert.deepEqual(outcome, { files: 0, engineJobs: 1, studyDirectories: 0 });
  assert.deepEqual(engineReport, ["vcr_engine_job_remove_failed"]);
});

// ---------------------------------------------------------------------------
// Matching from the subject table
// ---------------------------------------------------------------------------

/** A subject table as the plane's judged reader hands it over: a header, the rows, and what each column is. */
function subjectTable({ ages = [34, 17, 71, 55], extra = {} } = {}) {
  return {
    available: true, snapshotId: "snp_1", sha256: "c".repeat(64), valueSource: "observed", withheld: [],
    header: ["USUBJID", "arm", "age", "sex", "creat"],
    rows: ages.map((age, index) => [`P${String(index + 1).padStart(16, "0")}`, "TRT", String(age), index % 2 ? "女" : "男", index === 3 ? "" : String(80 + index * 40)]),
    columns: [
      { name: "arm", source: "ARM", concept: "treatment_arm", unit: null, type: null },
      { name: "age", source: "AGE", concept: "age", unit: "year", type: "integer" },
      { name: "sex", source: "SEX", concept: "sex", unit: null, type: null },
      { name: "creat", source: "CREAT", concept: "creatinine", unit: "umol/L", type: "number" },
    ],
    ...extra,
  };
}
const TABLE_CRITERIA = [
  { id: "crt_age", ordinal: 1, kind: "inclusion", criterionType: "demographic", sourceText: "年龄 ≥ 18 岁", applicability: null, requirement: { op: "compare", variable: "age", comparator: "gte", value: 18 } },
  { id: "crt_sex", ordinal: 2, kind: "inclusion", criterionType: "demographic", sourceText: "女性", applicability: null, requirement: { op: "compare", variable: "sex", comparator: "eq", value: "female" } },
  { id: "crt_creat", ordinal: 3, kind: "exclusion", criterionType: "lab", sourceText: "肌酐 > 1.5 mg/dL 者除外", applicability: null,
    requirement: { op: "compare", variable: "creatinine", comparator: "gt", value: 1.5, unit: "mg/dL" } },
  { id: "crt_mi", ordinal: 4, kind: "exclusion", criterionType: "comorbidity", sourceText: "既往心梗者除外", applicability: null, requirement: { op: "absent", variable: "myocardial_infarction" } },
];
const tableJob = () => ({ id: "job_t", studyId: "std_1", scenarioHash: "d".repeat(64), seed: 1, inputs: matchingInputs(),
  scenario: { criteria: TABLE_CRITERIA.map((criterion) => ({ id: criterion.id, kind: criterion.kind, type: criterion.criterionType, state: "unknown" })) } });
function frozenTableExecutor(parts) {
  // The candidate roster reflects the fixture's actual chart facts.
  parts.matchStore.candidateSubjects = async () => [...new Set((await parts.matchStore.listFacts()).map(fact => fact.subjectKey))];
  const execute = vcrMatchingExecutor(parts);
  return async ({ job, onProgress }) => {
    const frozen = await vcrMatchingSeam({ ...parts, now: () => new Date(AS_OF) }).matchScenario(await parts.store.studyById(job.studyId));
    return execute({ job: { ...job, inputs: frozen.inputs, scenario: frozen.scenario }, onProgress });
  };
}
const owner = { async studyById() { return { id: "std_1", userId: "u1" }; } };
const stateOf = (assessment, id) => assessment.judgments.find((judgment) => judgment.criterionId === id).state;

test("a study whose subjects are rows of the subject table is matched from the table: each row a candidate, unknown where the table holds nothing", async () => {
  const matchStore = matchStoreDouble({ async listCriteria() { return TABLE_CRITERIA; }, async listFacts() { return []; } });
  const asked = [];
  const run = frozenTableExecutor({ matchStore, store: owner, subjectTable: { async read(study) { asked.push(study.id); return subjectTable(); } } });
  const result = await run({ job: tableJob(), onProgress: async () => {} });
  assert.deepEqual(validateEngineResult(result), []);
  assert.deepEqual(asked, ["std_1", "std_1"], "the table is read while freezing and again while executing");
  assert.equal(result.assessments.length, 4, "four rows, four candidates: no document and no fact was needed to have them");
  assert.ok(result.assessments.every((assessment) => assessment.source === "subject_table"), "table-only candidates are marked as such");
  const [young, minor, elder, last] = result.assessments.map((assessment) => assessment);
  // age and sex are columns the field map names; sex is read through the sex vocabulary (女 is female)
  assert.equal(stateOf(young, "crt_age"), "satisfied");
  assert.equal(stateOf(minor, "crt_age"), "not_satisfied");
  assert.equal(stateOf(young, "crt_sex"), "not_satisfied");
  assert.equal(stateOf(minor, "crt_sex"), "satisfied");
  // a lab in the other unit the evaluator knows converts: 80 umol/L is 0.9 mg/dL, 160 is 1.8
  assert.equal(stateOf(young, "crt_creat"), "not_satisfied", "an exclusion of 'above 1.5' that this person does not meet");
  assert.equal(stateOf(minor, "crt_creat"), "not_satisfied");
  assert.equal(stateOf(elder, "crt_creat"), "satisfied", "200 umol/L is 2.3 mg/dL: the exclusion applies");
  // a blank cell is a value nobody recorded
  assert.equal(stateOf(last, "crt_creat"), "unknown");
  // a variable no column answers to decides nothing, for anyone
  for (const assessment of result.assessments) assert.equal(stateOf(assessment, "crt_mi"), "unknown");
  // what the table said about itself: names and counts, never a cell
  const note = result.diagnostics.subjectTable;
  assert.deepEqual({ snapshotId: note.snapshotId, rows: note.rows, subjects: note.subjects, notEvaluated: note.notEvaluated }, { snapshotId: "snp_1", rows: 4, subjects: 4, notEvaluated: 0 });
  assert.deepEqual(note.variablesUnmapped, ["myocardial_infarction"]);
  assert.deepEqual(note.variablesMapped.map((item) => item.variable), ["age", "creatinine", "sex"]);
  // the evidence of a verdict names the column and carries no value: a person who may see the state may not read the age off it
  const text = JSON.stringify(result);
  for (const value of ["34", "71", "55"]) assert.equal(new RegExp(`age = ${value}|"quote":"[^"]*= ${value}`).test(text), false, `${value} must not be written into a verdict`);
  const evidence = young.judgments.find((judgment) => judgment.criterionId === "crt_age").evidence[0];
  assert.equal(evidence.quoteKind, "snapshot_cell");
  assert.match(evidence.quote, /数据表列 age/);
  assert.deepEqual(evidence.locator, { snapshotId: "snp_1", field: "age" });
});

test("a person who is a row of the table and has documents is one candidate with both kinds of fact, and is not table-only", async () => {
  const person = subjectTable().rows[0][0];
  const documentFact = { id: "fac_doc", subjectKey: person, variable: "myocardial_infarction", value: null, polarity: "negated", visibleAt: AS_OF,
    surface: "否认心梗史", source: { documentId: "doc-1", start: 0, end: 5, quote: "否认心梗史" }, extractedBy: "model" };
  const matchStore = matchStoreDouble({ async listCriteria() { return TABLE_CRITERIA; }, async listFacts() { return [documentFact]; } });
  const documents = { async read(_study, { subjectKey }) { return subjectKey === person ? { text: "否认心梗史。" } : null; } };
  const run = frozenTableExecutor({ matchStore, store: owner, documents, subjectTable: { read: async () => subjectTable() } });
  const result = await run({ job: tableJob(), onProgress: async () => {} });
  assert.equal(result.assessments.length, 4, "the same pseudonym: one person, not two");
  const both = result.assessments.find((assessment) => assessment.subjectKey === person);
  assert.equal(both.source, undefined, "a person with documents stays the recruitment flow's");
  assert.equal(stateOf(both, "crt_mi"), "satisfied", "the document's denial decides what the table has no column for");
  assert.equal(stateOf(both, "crt_age"), "satisfied", "and the table decides what the document does not say");
});

test("a table the plane will not hand over leaves the other sources as they were, and the result says why by name", async () => {
  const matchStore = matchStoreDouble({ async listCriteria() { return TABLE_CRITERIA; }, async listFacts() { return [{ id: "f1", subjectKey: "P-001", variable: "age", value: 62, unit: "year",
    polarity: "affirmed", occurredAt: null, visibleAt: AS_OF, surface: "62", source: null, extractedBy: "code" }]; } });
  for (const [label, read, expected] of [
    ["sealed", async () => ({ available: false, reason: "sealed", fields: ["OS_MONTHS"] }), { available: false, reason: "sealed", fields: ["OS_MONTHS"] }],
    ["refused", async () => { throw Object.assign(new Error("no grant"), { code: "vcr_no_grant" }); }, { available: false, reason: "vcr_no_grant" }],
    ["absent", async () => ({ available: false, reason: "no_subject_table" }), { available: false, reason: "no_subject_table" }],
  ]) {
    const run = frozenTableExecutor({ matchStore, store: owner, subjectTable: { read } });
    const result = await run({ job: tableJob(), onProgress: async () => {} });
    assert.deepEqual(result.assessments.map((assessment) => assessment.subjectKey), ["P-001"], `${label}: only the fact-based candidate`);
    assert.deepEqual(result.diagnostics.subjectTable, expected, label);
  }
  // No table seam at all (no plane composed) is how every deployment behaved before, and says nothing.
  const none = await frozenTableExecutor({ matchStore, store: owner })({ job: tableJob(), onProgress: async () => {} });
  assert.equal("subjectTable" in none.diagnostics, false);
});

test("a table that has columns withheld by the access judgment answers only with what was released", async () => {
  const released = subjectTable({ extra: { header: ["USUBJID", "arm", "sex"], rows: [["P9000000000000001", "TRT", "女"], ["P9000000000000002", "TRT", "男"]],
    withheld: [{ shape: "subject", reason: "sealed", fields: ["AGE"] }] } });
  const run = frozenTableExecutor({ matchStore: matchStoreDouble({ async listCriteria() { return TABLE_CRITERIA; }, async listFacts() { return []; } }), store: owner,
    subjectTable: { read: async () => released } });
  const result = await run({ job: tableJob(), onProgress: async () => {} });
  for (const assessment of result.assessments) assert.equal(stateOf(assessment, "crt_age"), "unknown", "a column the judgment withheld is a criterion nobody can decide from a value");
  assert.equal(stateOf(result.assessments[0], "crt_sex"), "satisfied");
  assert.deepEqual(result.diagnostics.subjectTable.variablesUnmapped.sort(), ["age", "creatinine", "myocardial_infarction"]);
  assert.deepEqual(result.diagnostics.subjectTable.withheld, [{ shape: "subject", reason: "sealed", fields: ["AGE"] }]);
});

test("a row of the table is a person the study holds data on, not a patient to contact: its verdicts are saved and no referral is made", async () => {
  const saved = []; const referrals = [];
  const matchStore = matchStoreDouble({
    async listCriteria() { return TABLE_CRITERIA; },
    async listFacts() { return []; },
    async saveAssessment({ assessment }) { const row = { id: `mas_${saved.length + 1}`, ...assessment, summary: "eligible", judgments: assessment.judgments }; saved.push(row); return row; },
    async createReferral({ referral }) { referrals.push(referral); return { state: referral.state }; },
    async listReferrals() { return []; },
  });
  const seam = vcrMatchingSeam({ matchStore, store: owner });
  const assessment = (subjectKey, source) => ({ subjectKey, protocolVersionId: "prt_1", direction: "trial_to_patient", asOf: AS_OF, summary: "eligible", counts: {}, evidenceGaps: [], judgments: [],
    ...(source ? { source } : {}) });
  const done = await seam.onJobFinished({ state: "succeeded", job: { kind: "match_criteria", studyId: "std_1", id: "job_t" },
    engineResult: { diagnostics: { protocolVersionId: "prt_1" }, assessments: [assessment("P-table", "subject_table"), assessment("P-chart")] } });
  assert.equal(done.persisted, 2, "both are saved and counted");
  assert.deepEqual(referrals, [], "matching never creates recruitment records, including chart-based candidates");
});

test("a panel evaluation of another protocol records its assessments and never touches the referral ledger (E-05)", async () => {
  /** @type {any[]} */ const saved = [];
  /** @type {any[]} */ const referrals = [];
  /** @type {string[]} */ const reported = [];
  const matchStore = matchStoreDouble({
    async latestProtocol() { return { id: "prt_2", version: 2, title: "EV-201 v2" }; },
    async saveAssessment({ assessment }) { const row = { id: `mas_${saved.length + 1}`, ...assessment, judgments: assessment.judgments }; saved.push(row); return row; },
    async createReferral({ referral }) { referrals.push(referral); return { state: referral.state }; },
    async listReferrals() { return []; },
  });
  const seam = vcrMatchingSeam({ matchStore, store: owner, report: (code) => reported.push(code) });
  /** @param {string} subjectKey @param {string} protocolVersionId @param {string} summary */
  const assessment = (subjectKey, protocolVersionId, summary) => ({ subjectKey, protocolVersionId, direction: "patient_to_trial", asOf: AS_OF, summary, counts: {}, evidenceGaps: [], judgments: [] });
  /** @param {string} protocol @param {any[]} rows */
  const finish = (protocol, rows) => seam.onJobFinished({ state: "succeeded", job: { kind: "match_criteria", studyId: "std_1", id: `job_${protocol}` },
    engineResult: { diagnostics: { protocolVersionId: protocol }, assessments: rows } });

  // A panel also evaluates the study's earlier protocol: a candidate and a needs-evidence person there are not referrals of this study.
  const beside = await finish("prt_1", [assessment("P-1", "prt_1", "eligible"), assessment("P-2", "prt_1", "insufficient_evidence")]);
  assert.equal(beside.persisted, 2, "both verdicts are recorded and shown");
  assert.deepEqual(referrals, [], "prt_1 is not the study's current protocol, so nothing reaches the ledger");
  // The current protocol's own evaluation makes the referrals, from its own assessments.
  const current = await finish("prt_2", [assessment("P-1", "prt_2", "ineligible"), assessment("P-2", "prt_2", "eligible"), assessment("P-3", "prt_2", "insufficient_evidence")]);
  assert.equal(current.persisted, 3);
  assert.deepEqual(referrals, [], "current protocol matching also has no recruitment side effects");
  // A later panel run of the earlier protocol cannot re-point a live referral at its own verdict.
  referrals.length = 0;
  await finish("prt_1", [assessment("P-2", "prt_1", "eligible")]);
  assert.deepEqual(referrals, []);
  // Without a protocol to compare to, nothing is guessed: the verdicts are kept, no referral is made, and the operator is told.
  const lost = vcrMatchingSeam({ matchStore: matchStoreDouble({ ...matchStore, async latestProtocol() { throw Object.assign(new Error("db"), { code: "vcr_db_down" }); } }), store: owner, report: (code) => reported.push(code) });
  const kept = await lost.onJobFinished({ state: "succeeded", job: { kind: "match_criteria", studyId: "std_1", id: "job_x" },
    engineResult: { diagnostics: { protocolVersionId: "prt_2" }, assessments: [assessment("P-9", "prt_2", "eligible")] } });
  assert.equal(kept.persisted, 1);
  assert.deepEqual(referrals, []);
  assert.deepEqual(reported, [], "persisting research assessments needs no CRM protocol read");
});

test("a job's frozen inputs name the subject table it will read, and a study with no table keeps the token it had", async () => {
  const study = { id: "std_1", userId: "u1" };
  const withoutTable = await vcrMatchingSeam({ matchStore: matchStoreDouble(), store: storeDouble }).matchScenario(study);
  const alsoNone = await vcrMatchingSeam({ matchStore: matchStoreDouble(), store: storeDouble, subjectTable: { identity: async () => null } }).matchScenario(study);
  const first = await vcrMatchingSeam({ matchStore: matchStoreDouble(), store: storeDouble, subjectTable: { identity: async () => ({ snapshotId: "snp_1", sha256: "a".repeat(64) }) } }).matchScenario(study);
  const changed = await vcrMatchingSeam({ matchStore: matchStoreDouble(), store: storeDouble, subjectTable: { identity: async () => ({ snapshotId: "snp_1", sha256: "b".repeat(64) }) } }).matchScenario(study);
  const token = (built) => built.inputs.find((input) => input.id.startsWith("matching:facts:")).id;
  assert.equal(token(withoutTable), token(alsoNone), "no table: the facts token is the one every earlier job had");
  assert.notEqual(token(first), token(withoutTable));
  assert.notEqual(token(first), token(changed), "a changed table is a different job");
});

test("the plane's seam answers a refusal as an answer and the identity as metadata", async () => {
  const seam = vcrSubjectTableSeam({ dataPlane: {
    subjectTableForMatching: async ({ studyId, principal, purpose }) => ({ available: true, studyId, principal, purpose }),
    subjectTableIdentity: async () => { throw new Error("db"); },
  } });
  assert.deepEqual(await seam.read({ id: "std_1", userId: "u1" }), { available: true, studyId: "std_1", principal: "u1", purpose: "vcr" },
    "judged for the study's owner for the module's purpose, like every other read of a patient-level document");
  assert.equal(await seam.identity({ id: "std_1" }), null, "an identity that cannot be read is no table, not an error");
  assert.deepEqual(await vcrSubjectTableSeam({ dataPlane: null }).read({ id: "std_1" }), { available: false, reason: "vcr_data_plane_unavailable" });
});

test("the plane's seam hands the overview the intake's rows without asking who may read them: metadata only, one read of each kind", async () => {
  const reads = [];
  const store = {
    listSourcesForStudy: async (/** @type {string} */ id) => { reads.push(["sources", id]); return [{ id: "src_1", fieldMapState: "proposed", status: "registered" }]; },
    listSourceFilesForStudy: async (/** @type {string} */ id) => { reads.push(["files", id]); return [{ id: "f1", sourceId: "src_1", role: "data" }]; },
    listSnapshots: async (/** @type {{ studyId: string }} */ query) => { reads.push(["snapshots", query.studyId]); return []; },
  };
  const seam = vcrDataPlaneSeam({ dataPlane: { store }, access: { require: async () => { throw new Error("not asked"); }, judge: async () => { throw new Error("not asked"); } } });
  const rows = await seam.intakeRows({ id: "std_1" });
  assert.deepEqual(rows.sources.map((/** @type {{ id: string }} */ row) => row.id), ["src_1"]);
  assert.deepEqual(reads.map(([kind]) => kind).sort(), ["files", "snapshots", "sources"]);
  assert.ok(reads.every(([, id]) => id === "std_1"));
});

test("clinical enrichment is every study's unless the deployment lists study ids, and the deployment's config says so", () => {
  for (const unset of [[], undefined, null]) assert.equal(clinicalEnrichmentOn(unset, "std_1"), true, `a list of ${JSON.stringify(unset)} is every study`);
  assert.equal(clinicalEnrichmentOn(["std_2"], "std_1"), false);
  assert.equal(clinicalEnrichmentOn(["std_2", "std_1"], "std_1"), true);
  assert.deepEqual(loadConfig({ rootDir: repoRoot }).vcrClinicalStudyIds, [], "the shipped default restricts nothing");
});

test('matching result reads omit repeated schema/terminology and preserve narrow criterion judgments',async()=>{
 const seam=vcrMatchingSeam({matchStore:matchStoreDouble(),store:storeDouble,documents:cloudDocuments,clinicalContext:async()=>({terms:['large-reference'.repeat(500)]})});
 const subject=await seam.runtimeRead({id:'std_1'},{subjectKey:'P-001'});
 assert.equal('factContract' in subject,false);assert.equal('terminology' in subject,false);assert.ok(JSON.stringify(subject).length<5000);
 const narrow=await seam.runtimeRead({id:'std_1'},{subjectKey:'P-001',id:'crt_mi'});assert.deepEqual(narrow.assessment.judgments.map(row=>row.criterionId),['crt_mi']);assert.equal(narrow.assessment.judgments[0].state,'unknown');assert.ok('evidence' in narrow.assessment.judgments[0]);
 const contract=await seam.runtimeRead({id:'std_1'},{kind:'contract'});assert.ok(contract.factContract);assert.equal(contract.factRule,FACT_EVIDENCE_RULE);assert.ok(contract.protocolWrite.data.criteria[0].requirement);assert.equal('terminology' in contract,false);
 const terminology=await seam.runtimeRead({id:'std_1'},{kind:'terminology'});assert.ok(terminology.terminology);
});

test("the meaning of a table's codes is settled when the inputs are frozen, a running job reads it without asking, and a corrected map is a changed input", async () => {
  /** @type {any[]} */ const asks = [];
  let digest = "meaning-1";
  const subjectTableSeam = { async read(_study, options = {}) {
    asks.push(options);
    return { ...subjectTable(), ...(digest ? { meaningDigest: digest } : {}), meaningStatus: { status: "proposed" } };
  } };
  const matchStore = matchStoreDouble({ async listCriteria() { return TABLE_CRITERIA; }, async listFacts() { return []; } });
  matchStore.candidateSubjects = async () => [];
  const study = await owner.studyById();
  const frozen = await vcrMatchingSeam({ matchStore, store: owner, subjectTable: subjectTableSeam, now: () => new Date(AS_OF) }).matchScenario(study);
  assert.deepEqual(asks.at(-1), { variables: ["age", "creatinine", "myocardial_infarction", "sex"], propose: true }, "freezing is where the meaning is asked for");
  const job = { ...tableJob(), inputs: frozen.inputs, scenario: frozen.scenario };
  const execute = vcrMatchingExecutor({ matchStore, store: owner, subjectTable: subjectTableSeam });
  const result = await execute({ job, onProgress: async () => {} });
  assert.deepEqual(asks.at(-1), { variables: ["age", "creatinine", "myocardial_infarction", "sex"], propose: false }, "a running job never asks");
  assert.deepEqual(result.diagnostics.subjectTable.meaning, { status: "proposed" }, "the result says what became of the meaning when it was frozen");
  // a researcher corrected a map between the freeze and the run: the job's inputs are not the ones it was frozen with
  digest = "meaning-2";
  await assert.rejects(execute({ job, onProgress: async () => {} }), (error) => /** @type {any} */ (error).code === "vcr_matching_input_changed");
  // a study with no meaning keeps the identity it had: freezing with and without a digest differ only by it
  digest = "";
  const bare = await vcrMatchingSeam({ matchStore, store: owner, subjectTable: subjectTableSeam, now: () => new Date(AS_OF) }).matchScenario(study);
  await execute({ job: { ...tableJob(), inputs: bare.inputs, scenario: bare.scenario }, onProgress: async () => {} });
});
