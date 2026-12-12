/**
 * The dataset-semantics contract (plan 2026-10-02 §11.3 N03): facts carry a
 * basis and a stronger basis is never overwritten by a weaker one; a write is
 * checked item by item; source versions rebind without losing the old one; a
 * transformation says what changed; a check report keeps names and counts and
 * nothing a person's record said.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  DATA_CHECK_FAMILIES,
  DATA_CHECK_NOT_CHECKED_REASON_IDS,
  DATA_CHECK_OUTCOMES,
  DATA_DRIFT_BOUNDS,
  DATA_FACET_LABELS_ZH,
  DATA_SEMANTICS_LIMITS,
  DATA_VALUE_SOURCES,
  DATA_VALUE_STATES,
  DATA_VALUE_STATE_LABELS_ZH,
  DATA_VARIABLE_FACETS,
  DATA_TABLE_FACETS,
  SEMANTIC_BASES,
  SEMANTIC_BASIS_LABELS_ZH,
  VCR_COLUMN_SOURCES,
  VCR_COLUMN_SOURCE_EXPORT,
  VCR_MISSING_REASONS,
  applyCheckReport,
  applySemanticsPatch,
  applyTransformation,
  confirmationPatch,
  emptySemanticsAsset,
  fitAsset,
  interpretationOf,
  joinId,
  mergeFact,
  normalizeBinding,
  normalizeCheckReport,
  normalizeTransformation,
  semanticFacts,
  semanticsListing,
  summarizeSemantics,
} from "../index.mjs";

const T0 = "2026-10-04T08:00:00.000Z";
const T1 = "2026-10-05T08:00:00.000Z";
const T2 = "2026-10-06T08:00:00.000Z";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

const inferred = { basis: "model_inferred", inferredFrom: ["column name creatinine_umol_l", "values 40-400 in data-profile.json"] };
const confirmed = (/** @type {string} */ statement) => ({ basis: "researcher_confirmed", statement });
/** The person typed every statement these cases confirm (the C-07 check is held by its own cases below). */
const SAID = () => true;

/** @param {any} asset @param {string} target */
const factAt = (asset, target) => semanticFacts(asset).find((item) => item.target === target)?.fact;

test("the value sources are the 虚拟临床研究 column sources, not a parallel list, and every one has an export spelling", () => {
  assert.equal(DATA_VALUE_SOURCES, VCR_COLUMN_SOURCES);
  for (const source of DATA_VALUE_SOURCES) assert.ok(/** @type {Record<string, unknown>} */ (VCR_COLUMN_SOURCE_EXPORT)[source], source);
  // The three bases answer who vouches for a meaning; none of them is a value source.
  for (const basis of SEMANTIC_BASES) assert.equal(DATA_VALUE_SOURCES.includes(basis), false, basis);
});

test("every check outcome belongs to a family, and every not-checked reason is spoken in Chinese", () => {
  for (const [id, meta] of Object.entries(DATA_CHECK_OUTCOMES)) {
    assert.ok(DATA_CHECK_FAMILIES.includes(meta.family), id);
    assert.ok(["attention", "information"].includes(meta.severity), id);
    assert.ok(meta.zh.length >= 4, id);
  }
  assert.equal(new Set(DATA_CHECK_NOT_CHECKED_REASON_IDS).size, DATA_CHECK_NOT_CHECKED_REASON_IDS.length);
  // Each of the named failure classes of the plan has an outcome of its own.
  for (const id of ["duplicate_exact", "duplicate_conflicting", "join_cardinality_violation", "denominator_changed", "temporal_leakage",
    "type_changed", "unit_changed", "column_renamed_candidate", "new_codes"]) assert.ok(id in DATA_CHECK_OUTCOMES, id);
});

test("the words a page uses for who vouches for a fact are plain, one to a basis, and say what it rests on (owner ruling 2026-10-10)", () => {
  // The contract is the order of SEMANTIC_BASES and the test below; the words are only what the fact's own line says after 「依据：」.
  assert.deepEqual(Object.keys(SEMANTIC_BASIS_LABELS_ZH), [...SEMANTIC_BASES]);
  assert.deepEqual({ ...SEMANTIC_BASIS_LABELS_ZH }, { researcher_confirmed: "你的说明", dictionary_stated: "数据字典", model_inferred: "AI 判断" });
  assert.equal(new Set(Object.values(SEMANTIC_BASIS_LABELS_ZH)).size, SEMANTIC_BASES.length);
});

test("a stronger basis is never overwritten by a weaker one, and the disagreement stays visible", () => {
  /** @param {any} value @param {string} basis @param {string} at */
  const fact = (value, basis, at) => ({ value, basis, via: "conversation", at });
  // Nothing there yet.
  assert.equal(mergeFact(undefined, fact("mmol/L", "model_inferred", T0)).outcome, "applied");
  // The same value from a stronger basis upgrades it in place.
  const upgraded = mergeFact(fact("mmol/L", "model_inferred", T0), fact("mmol/L", "researcher_confirmed", T1));
  assert.equal(upgraded.outcome, "upgraded");
  assert.equal(upgraded.fact.basis, "researcher_confirmed");
  // The same value from a weaker one changes nothing.
  assert.equal(mergeFact(fact("mmol/L", "researcher_confirmed", T0), fact("mmol/L", "model_inferred", T1)).outcome, "unchanged");
  // A later inference that disagrees with a confirmed fact is kept beside it, not over it.
  const kept = mergeFact(fact("mmol/L", "researcher_confirmed", T0), { ...fact("mg/dL", "model_inferred", T1), inferredFrom: ["header text"] });
  assert.equal(kept.outcome, "kept_stronger");
  assert.equal(kept.keptBasis, "researcher_confirmed");
  assert.equal(kept.fact.value, "mmol/L");
  assert.deepEqual(kept.fact.contested?.map((entry) => entry.value), ["mg/dL"]);
  // A dictionary does not overrule the researcher either, but the researcher overrules a dictionary.
  assert.equal(mergeFact(fact("a", "researcher_confirmed", T0), fact("b", "dictionary_stated", T1)).outcome, "kept_stronger");
  const over = mergeFact(fact("a", "dictionary_stated", T0), fact("b", "researcher_confirmed", T1));
  assert.equal(over.outcome, "applied");
  assert.deepEqual(over.fact.supersedes, { value: "a", basis: "dictionary_stated", at: T0 });
  // A researcher's own correction replaces their earlier word, and says it was a correction.
  assert.equal(mergeFact(fact("a", "researcher_confirmed", T0), fact("b", "researcher_confirmed", T1)).outcome, "corrected");
  // A dictionary beats an inference; an inference replaces an inference.
  assert.equal(mergeFact(fact("a", "model_inferred", T0), fact("b", "dictionary_stated", T1)).outcome, "applied");
  assert.equal(mergeFact(fact("a", "model_inferred", T0), fact("b", "model_inferred", T1)).outcome, "applied");
  // The contested list keeps three, newest last, without duplicates.
  /** @type {any} */
  let current = fact("x", "researcher_confirmed", T0);
  for (const value of ["1", "2", "3", "4", "3"]) current = mergeFact(current, fact(value, "model_inferred", T1)).fact;
  assert.deepEqual(current.contested?.map((/** @type {any} */ entry) => entry.value), ["2", "4", "3"]);
});

test("a writer's correction becomes a confirmed fact, and a later inference does not overwrite it (acceptance 5)", () => {
  const first = applySemanticsPatch(null, {
    datasetId: "visits", ...inferred,
    variables: [{ table: "visits.csv", name: "creatinine", unit: "mg/dL", type: "number" }],
  }, { now: T0, via: "conversation" });
  assert.deepEqual(first.issues, []);
  assert.equal(factAt(first.asset, "variable:visits.csv/creatinine:unit")?.basis, "model_inferred");

  const corrected = applySemanticsPatch(first.asset, {
    ...confirmed("这一列的单位是 mmol/L"),
    variables: [{ table: "visits.csv", name: "creatinine", unit: "mmol/L" }],
  }, { now: T1, via: "conversation", humanSaid: SAID });
  const unit = factAt(corrected.asset, "variable:visits.csv/creatinine:unit");
  assert.equal(unit?.value, "mmol/L");
  assert.equal(unit?.basis, "researcher_confirmed");
  assert.equal(unit?.statement, "这一列的单位是 mmol/L");
  assert.deepEqual(unit?.supersedes, { value: "mg/dL", basis: "model_inferred", at: T0 });
  // The type the model inferred is still the model's, untouched by the correction of the unit.
  assert.equal(factAt(corrected.asset, "variable:visits.csv/creatinine:type")?.basis, "model_inferred");

  // Next week's run infers mg/dL again from a header: the confirmed fact stands and the outcome is named.
  const later = applySemanticsPatch(corrected.asset, {
    ...inferred, variables: [{ table: "visits.csv", name: "creatinine", unit: "mg/dL" }],
  }, { now: T2, via: "conversation" });
  assert.deepEqual(later.outcomes.map((outcome) => outcome.outcome), ["kept_stronger"]);
  assert.equal(factAt(later.asset, "variable:visits.csv/creatinine:unit")?.value, "mmol/L");
  assert.equal(factAt(later.asset, "variable:visits.csv/creatinine:unit")?.contested?.[0].value, "mg/dL");
  assert.equal(later.changed, true);
});

test("a write must say who vouches: the researcher's words, the dictionary file, or what an inference was read from", () => {
  const variables = [{ table: "visits.csv", name: "sbp", unit: "mmHg" }];
  /** @param {any} patch @param {string} [via] */
  const run = (patch, via = "conversation") => applySemanticsPatch(null, { datasetId: "visits", title: "Visits", variables, ...patch }, { now: T0, via });
  // No basis at all: the title still lands, the meaning does not, and the refusal names the field.
  const none = run({});
  assert.equal(none.asset.title, "Visits");
  assert.deepEqual(semanticFacts(none.asset), []);
  assert.equal(none.issues[0].code, "provenance_invalid");
  // A confirmation without the researcher's words is refused in the conversation, and fine from the page.
  assert.equal(run({ basis: "researcher_confirmed" }).issues[0].code, "provenance_invalid");
  assert.deepEqual(run({ basis: "researcher_confirmed" }, "page").issues, []);
  assert.equal(factAt(run({ basis: "researcher_confirmed" }, "page").asset, "variable:visits.csv/sbp:unit")?.via, "page");
  // A dictionary-stated fact names the file, with its hash when the tool computed one.
  assert.equal(run({ basis: "dictionary_stated" }).issues[0].code, "provenance_invalid");
  assert.equal(run({ basis: "dictionary_stated", statedIn: "../secret.csv" }).issues[0].code, "provenance_invalid");
  const stated = run({ basis: "dictionary_stated", statedIn: { path: "data/dictionary.csv", sha256: HASH_A } });
  assert.deepEqual(factAt(stated.asset, "variable:visits.csv/sbp:unit")?.statedIn, { path: "data/dictionary.csv", sha256: HASH_A });
  // An inference names what it was read from.
  assert.equal(run({ basis: "model_inferred" }).issues[0].code, "provenance_invalid");
  assert.equal(run({ basis: "model_inferred", inferredFrom: [] }).issues[0].code, "provenance_invalid");
  assert.deepEqual(run({ basis: "model_inferred", inferredFrom: "the column header" }).issues, []);
  assert.equal(run({ basis: "guessed", inferredFrom: "x" }).issues[0].code, "provenance_invalid");
});

test("a bad item is refused by name and every other item is written", () => {
  const result = applySemanticsPatch(null, {
    datasetId: "visits", ...inferred, population: "Adults admitted with sepsis, 2022-2024",
    timeWindow: { start: "2022-01-01", end: "2024-12-31" },
    tables: [
      { name: "visits.csv", observationUnit: "one row per patient visit", subjectKey: ["patient_id"], observationKey: ["patient_id", "visit_no"] },
      { name: "bad", observationKey: "patient_id" },
      { name: "x.csv", surprise: 1 },
    ],
    variables: [
      { table: "visits.csv", name: "sbp", unit: "mmHg", type: "number", range: [40, 300], measuredAt: { column: "visit_date" }, valueSource: "observed" },
      { table: "visits.csv", name: "sex", allowedValues: ["M", { code: "F", label: "Female" }, "M"], missingness: { tokens: ["NA", "-"], reason: "not_recorded" } },
      { table: "visits.csv", name: "age", unit: "years", type: "decimal" },
      { table: "visits.csv", name: "bmi", valueSource: "synthetic" },
      { table: "visits.csv", name: "w", missingness: { tokens: [], reason: "forgot" } },
    ],
    joins: [{ left: { table: "visits.csv", columns: ["patient_id"] }, right: { table: "patients.csv", columns: ["patient_id"] }, cardinality: "many_to_one" },
      { left: { table: "visits.csv", columns: ["a", "b"] }, right: { table: "patients.csv", columns: ["a"] }, cardinality: "one_to_one" },
      { left: { table: "visits.csv", columns: ["patient_id"] }, right: { table: "patients.csv", columns: ["patient_id"] } }],
  }, { now: T0, via: "conversation" });
  const refused = result.issues.map((issue) => `${issue.path}:${issue.code}`).sort();
  assert.deepEqual(refused, [
    "joins:join_invalid",
    `join:${joinId({ table: "visits.csv", columns: ["patient_id"] }, { table: "patients.csv", columns: ["patient_id"] })}:cardinality:cardinality_invalid`,
    "table:bad:observationKey:observationKey_invalid",
    "tables.surprise:field_unknown",
    "variable:visits.csv/age:type:type_invalid",
    "variable:visits.csv/bmi:valueSource:valueSource_invalid",
    "variable:visits.csv/w:missingness:missingness_invalid",
  ].sort());
  // Nothing was created for an item whose every value was refused.
  assert.deepEqual(result.asset.tables.map((table) => table.name), ["visits.csv"]);
  const targets = new Set(semanticFacts(result.asset).map((item) => item.target));
  for (const written of ["population", "timeWindow", "table:visits.csv:observationUnit", "table:visits.csv:subjectKey", "table:visits.csv:observationKey",
    "variable:visits.csv/sbp:unit", "variable:visits.csv/sbp:range", "variable:visits.csv/sbp:measuredAt", "variable:visits.csv/sbp:valueSource",
    "variable:visits.csv/sex:allowedValues", "variable:visits.csv/sex:missingness", "variable:visits.csv/age:unit",
    `join:${joinId({ table: "visits.csv", columns: ["patient_id"] }, { table: "patients.csv", columns: ["patient_id"] })}:cardinality`]) {
    assert.ok(targets.has(written), written);
  }
  // A code list is a set: sorted, de-duplicated, so the same codes in another order are the same fact.
  assert.deepEqual(factAt(result.asset, "variable:visits.csv/sex:allowedValues")?.value, [{ code: "F", label: "Female" }, { code: "M" }]);
  assert.equal(factAt(result.asset, "variable:visits.csv/sbp:measuredAt")?.value.timeKind, "occurred_at");
  // The vocabularies of missing reasons and value sources are the 虚拟临床研究 ones.
  for (const reason of VCR_MISSING_REASONS) {
    assert.deepEqual(applySemanticsPatch(null, { datasetId: "d", ...inferred, variables: [{ table: "t", name: "c", missingness: { tokens: [], reason } }] }, { now: T0, via: "conversation" }).issues, []);
  }
  // `unit: null` is a statement (no unit), distinct from never having said.
  const noUnit = applySemanticsPatch(null, { datasetId: "d", ...inferred, variables: [{ table: "t", name: "c", unit: null }] }, { now: T0, via: "conversation" });
  assert.equal(factAt(noUnit.asset, "variable:t/c:unit")?.value, null);
  assert.equal(applySemanticsPatch(null, { datasetId: "Not A Slug", ...inferred }, { now: T0, via: "conversation" }).issues[0].code, "dataset_invalid");
});

test("rewriting the same meaning changes nothing, and the summary counts facts by who vouches for them", () => {
  const patch = { datasetId: "d", ...inferred, variables: [{ table: "t.csv", name: "c", unit: "mg", type: "number" }] };
  const once = applySemanticsPatch(null, patch, { now: T0, via: "conversation" });
  const twice = applySemanticsPatch(once.asset, patch, { now: T1, via: "conversation" });
  assert.equal(twice.changed, false);
  assert.equal(twice.asset.updatedAt, T0);
  assert.deepEqual(twice.outcomes.map((outcome) => outcome.outcome), ["unchanged", "unchanged"]);
  const mixed = applySemanticsPatch(twice.asset, { ...confirmed("单位是 mg"), variables: [{ table: "t.csv", name: "c", unit: "mg" }] }, { now: T2, via: "conversation", humanSaid: SAID });
  const summary = summarizeSemantics(mixed.asset);
  assert.deepEqual([summary.researcherConfirmed, summary.dictionaryStated, summary.modelInferred, summary.facts], [1, 0, 1, 2]);
  assert.equal(semanticsListing(mixed.asset).summary.variables, 1);
});

test("a table's exact source version rebinds without losing the one it replaced", () => {
  const column = { name: "sbp", type: "number", missing: 2, distinct: 40, numeric: { n: 98, min: 70, p25: 110, median: 125, p75: 140, max: 220, mean: 126 } };
  const bind = (/** @type {string} */ sha256, /** @type {string} */ now, /** @type {string} */ path = "data/visits.csv", rows = 100) =>
    ({ bindings: [{ table: "visits.csv", path, sha256, bytes: 2048, rows, columns: [column] }] });
  const first = applySemanticsPatch(null, { datasetId: "visits", ...bind(HASH_A, T0) }, { now: T0, via: "conversation" });
  assert.deepEqual(first.outcomes, [{ target: "binding:visits.csv", outcome: "bound" }]);
  assert.equal(first.asset.tables[0].name, "visits.csv");
  const same = applySemanticsPatch(first.asset, bind(HASH_A, T1), { now: T1, via: "conversation" });
  assert.deepEqual(same.outcomes, [{ target: "binding:visits.csv", outcome: "unchanged" }]);
  assert.equal(same.changed, false);
  const moved = applySemanticsPatch(first.asset, bind(HASH_A, T1, "knowledge-base/visits.csv"), { now: T1, via: "conversation" });
  assert.equal(moved.asset.bindings[0].path, "knowledge-base/visits.csv");
  const second = applySemanticsPatch(first.asset, bind(HASH_B, T1, "data/visits.csv", 120), { now: T1, via: "conversation" });
  assert.deepEqual(second.outcomes, [{ target: "binding:visits.csv", outcome: "rebound" }]);
  assert.equal(second.asset.bindings[0].sha256, HASH_B);
  assert.deepEqual(second.asset.bindingHistory, [{ table: "visits.csv", sha256: HASH_A, rows: 100, boundAt: T0, supersededAt: T1 }]);
  // The page may state meaning; it may not state which bytes a meaning came from.
  const fromPage = applySemanticsPatch(first.asset, bind(HASH_B, T2), { now: T2, via: "page" });
  assert.equal(fromPage.issues[0].code, "bindings_not_allowed");
  assert.equal(fromPage.asset.bindings[0].sha256, HASH_A);
});

test("a binding keeps aggregates only: no summary under the small-cell floor, no values, no malformed hash", () => {
  /** The one column profile a binding of this shape keeps. @param {any} extra @returns {any} */
  const profile = (extra) => {
    const result = normalizeBinding({ table: "t.csv", path: "t.csv", sha256: HASH_A, bytes: 1, rows: 5, columns: [{ name: "c", type: "number", missing: 0, distinct: 5, ...extra }] }, T0);
    assert.ok("binding" in result, JSON.stringify(result));
    return result.binding.columns[0];
  };
  assert.equal(profile({ numeric: { n: DATA_DRIFT_BOUNDS.minCell - 1, min: 1, p25: 2, median: 3, p75: 4, max: 5, mean: 3 } }).numeric, undefined);
  assert.equal(profile({ numeric: { n: DATA_DRIFT_BOUNDS.minCell, min: 1, p25: 2, median: 3, p75: 4, max: 5, mean: 3 } }).numeric.n, DATA_DRIFT_BOUNDS.minCell);
  // A column profile holds no value and no code list; a code list is an allowedValues fact with a basis.
  assert.ok("problem" in normalizeBinding({ table: "t.csv", path: "t.csv", sha256: HASH_A, bytes: 1, rows: 1, columns: [{ name: "c", type: "text", missing: 0, codes: ["M", "F"] }] }, T0));
  assert.ok("problem" in normalizeBinding({ table: "t.csv", path: "../t.csv", sha256: HASH_A, bytes: 1, rows: 1, columns: [] }, T0));
  assert.ok("problem" in normalizeBinding({ table: "t.csv", path: "t.csv", sha256: "xyz", bytes: 1, rows: 1, columns: [] }, T0));
  assert.ok("problem" in normalizeBinding({ table: "t.csv", path: "t.csv", sha256: HASH_A, bytes: 1, rows: 1, columns: [{ name: "c", type: "number", missing: 0, row: [1, 2] }] }, T0));
});

test("an asset too big for a ledger document loses its profiles first and is refused by name after that", () => {
  const asset = emptySemanticsAsset("big", T0);
  const columns = Array.from({ length: 300 }, (_, index) => ({ name: `column_${index}`, type: "number", missing: 1, distinct: 9,
    numeric: { n: 500, min: 1.123456789, p25: 2.123456789, median: 3.123456789, p75: 4.123456789, max: 5.123456789, mean: 3.123456789 } }));
  asset.bindings = Array.from({ length: 12 }, (_, index) => ({ table: `t${index}.csv`, path: `t${index}.csv`, sha256: HASH_A, bytes: 1, rows: 1, boundAt: T0, columns }));
  const fitted = fitAsset(asset);
  assert.ok(fitted);
  assert.equal(fitted.trimmed, true);
  assert.equal(fitted.asset.bindings[0].profileTrimmed, true);
  assert.equal(fitted.asset.bindings[0].columns[0].numeric, undefined);
  const hopeless = emptySemanticsAsset("huge", T0);
  hopeless.title = "x".repeat(DATA_SEMANTICS_LIMITS.assetBytes + 1);
  assert.equal(fitAsset(hopeless), null);
});

test("a transformation says whether it is new, the same, or what changed — and a rebound is not a change", () => {
  const asset = emptySemanticsAsset("visits", T0);
  /** @param {any} extra */
  const record = (extra = {}) => {
    const normalized = normalizeTransformation({
      name: "egfr", kind: "derive", description: "CKD-EPI 2021", inputs: [{ table: "visits.csv", columns: ["creatinine", "age", "sex"] }],
      output: { table: "visits.csv", column: "egfr" }, code: { path: "analysis/egfr.py", sha256: HASH_A }, parameters: { equation: "ckd-epi-2021" },
      boundTo: [{ table: "visits.csv", sha256: HASH_A }], ...extra,
    });
    assert.ok("transformation" in normalized, JSON.stringify(normalized));
    return normalized.transformation;
  };
  assert.deepEqual(applyTransformation(asset, record(), T0), { status: "new", version: 1, changed: [], rebound: false });
  assert.deepEqual(applyTransformation(asset, record(), T1), { status: "same", version: 1, changed: [], rebound: false });
  // The same transformation over a new delivery of the data: the definition did not change.
  assert.deepEqual(applyTransformation(asset, record({ boundTo: [{ table: "visits.csv", sha256: HASH_B }] }), T1), { status: "same", version: 1, changed: [], rebound: true });
  assert.equal(asset.transformations[0].boundTo?.[0].sha256, HASH_B);
  // New code, new parameters: the next version, and the fields that moved.
  const changed = applyTransformation(asset, record({ code: { path: "analysis/egfr.py", sha256: HASH_B }, parameters: { equation: "mdrd" }, boundTo: [{ table: "visits.csv", sha256: HASH_B }] }), T2);
  assert.deepEqual(changed, { status: "changed", version: 2, changed: ["code", "parameters"], rebound: false });
  assert.equal(asset.transformations[0].history.length, 2);
  assert.equal(asset.transformations.length, 1);
  assert.ok("problem" in normalizeTransformation({ name: "bad name", kind: "derive", inputs: [{ table: "t" }] }));
  assert.ok("problem" in normalizeTransformation({ name: "x", kind: "magic", inputs: [{ table: "t" }] }));
  assert.ok("problem" in normalizeTransformation({ name: "x", kind: "filter", inputs: [] }));
  assert.ok("problem" in normalizeTransformation({ name: "x", kind: "filter", inputs: [{ table: "t" }], code: { path: "/etc/passwd", sha256: HASH_A } }));
  assert.ok("problem" in normalizeTransformation({ name: "x", kind: "filter", inputs: [{ table: "t" }], extra: 1 }));
});

test("a check report keeps outcome names, counts and row numbers — never a value, a key or an unknown outcome", () => {
  const report = normalizeCheckReport({
    checkedAt: T0, bindings: [{ table: "visits.csv", sha256: HASH_A }, { table: "bad", sha256: "nope" }], interpretation: HASH_B,
    findings: [
      { outcome: "duplicate_exact", subject: { table: "visits.csv", column: "patient_id,visit_no", secret: "x" }, count: 3,
        rows: [4, 5, 0, -2, 1.5, ...Array.from({ length: 40 }, (_, index) => index + 10)], detail: { groups: 3, extraRows: 3, row: { patient: "P-001" }, key: "k".repeat(200), list: [1, 2, 3] } },
      { outcome: "temporal_leakage", subject: { table: "visits.csv", predictor: "sbp" }, count: 7, severity: "information" },
      { outcome: "made_up_outcome", count: 1 },
      "not an object",
    ],
    notChecked: [{ family: "joins", reason: "join_table_unavailable", subject: { join: "a->b" } }, { family: "joins", reason: "because" }],
    clean: [{ family: "drift", subject: { table: "visits.csv" } }, { family: "nonsense" }],
  });
  assert.ok(report);
  assert.equal(report.findings.length, 2);
  const [duplicates, leakage] = report.findings;
  assert.deepEqual(duplicates.subject, { table: "visits.csv", column: "patient_id,visit_no" });
  assert.equal(duplicates.rows.length, DATA_DRIFT_BOUNDS.sampleRows);
  assert.deepEqual(duplicates.rows.slice(0, 3), [4, 5, 10]);
  assert.deepEqual(duplicates.detail, { groups: 3, extraRows: 3, list: [1, 2, 3] });
  assert.equal(duplicates.family, "duplicates");
  assert.equal(leakage.severity, "information");
  assert.deepEqual(report.bindings, [{ table: "visits.csv", sha256: HASH_A }]);
  assert.deepEqual(report.notChecked, [{ family: "joins", reason: "join_table_unavailable", subject: { join: "a->b" } }]);
  assert.deepEqual(report.clean, [{ family: "drift", subject: { table: "visits.csv" } }]);
  assert.deepEqual(report.summary, { attention: 1, information: 1, notChecked: 1, clean: 1 });
  assert.equal(report.interpretation, HASH_B);
  assert.equal(normalizeCheckReport({ findings: [] }), null);
  assert.equal(normalizeCheckReport("x"), null);
});

test("a stored report and its denominators replace the last ones, oldest labels falling away first", () => {
  const asset = emptySemanticsAsset("d", T0);
  const report = { checkedAt: T0, bindings: [], findings: [], notChecked: [], clean: [] };
  assert.deepEqual(applyCheckReport(asset, report, { cohort: { rows: 120, subjects: 40 }, analysed: { rows: 100, subjects: 35, source: "reported" }, "": { rows: 1 }, bad: { rows: -1 } }, T0), { ok: true });
  assert.deepEqual(Object.keys(asset.denominators).sort(), ["analysed", "cohort"]);
  assert.equal(asset.denominators.analysed.source, "reported");
  assert.equal(asset.denominators.cohort.source, "measured");
  const many = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`step${index}`, { rows: index }]));
  applyCheckReport(asset, report, many, T1);
  assert.equal(Object.keys(asset.denominators).length, DATA_SEMANTICS_LIMITS.denominators);
  assert.equal(applyCheckReport(asset, { nope: 1 }, {}, T2).ok, false);
});

test("the interpretation digest input moves with what the data is said to mean and with nothing else", () => {
  const first = applySemanticsPatch(null, { datasetId: "d", ...inferred, variables: [{ table: "t.csv", name: "c", unit: "mg" }] }, { now: T0, via: "conversation" }).asset;
  const base = interpretationOf(first);
  // A new delivery, a new check and a transformation are not a new interpretation.
  const rebound = applySemanticsPatch(first, { bindings: [{ table: "t.csv", path: "t.csv", sha256: HASH_B, bytes: 1, rows: 1, columns: [] }] }, { now: T1, via: "conversation" }).asset;
  applyCheckReport(rebound, { checkedAt: T1, bindings: [], findings: [], notChecked: [], clean: [] }, {}, T1);
  assert.equal(interpretationOf(rebound), base);
  // The same words at another time are not one either.
  assert.equal(interpretationOf(applySemanticsPatch(first, { ...inferred, variables: [{ table: "t.csv", name: "c", unit: "mg" }] }, { now: T2, via: "conversation" }).asset), base);
  // A changed value, or the same value with a stronger basis, is.
  assert.notEqual(interpretationOf(applySemanticsPatch(first, { ...inferred, variables: [{ table: "t.csv", name: "c", unit: "g" }] }, { now: T1, via: "conversation" }).asset), base);
  assert.notEqual(interpretationOf(applySemanticsPatch(first, { ...confirmed("单位是 mg"), variables: [{ table: "t.csv", name: "c", unit: "mg" }] }, { now: T1, via: "conversation", humanSaid: SAID }).asset), base);
});

test("the files page confirms facts exactly as stored: same values, the researcher's basis, no statement needed", () => {
  const written = applySemanticsPatch(null, {
    datasetId: "d", ...inferred, population: "Adults with sepsis",
    tables: [{ name: "t.csv", observationKey: ["id", "visit"] }],
    variables: [{ table: "t.csv", name: "c", unit: "mg", type: "number" }],
    joins: [{ left: { table: "t.csv", columns: ["id"] }, right: { table: "p.csv", columns: ["id"] }, cardinality: "many_to_one" }],
  }, { now: T0, via: "conversation" });
  const targets = semanticFacts(written.asset).map((item) => item.target);
  const { patch, unknown } = confirmationPatch(written.asset, [...targets, "variable:t.csv/c:nope", "join:gone:cardinality"]);
  assert.deepEqual(unknown, ["variable:t.csv/c:nope", "join:gone:cardinality"]);
  const confirmedByPage = applySemanticsPatch(written.asset, patch, { now: T1, via: "page" });
  assert.deepEqual(confirmedByPage.issues, []);
  assert.ok(confirmedByPage.outcomes.length === targets.length && confirmedByPage.outcomes.every((outcome) => outcome.outcome === "upgraded"), JSON.stringify(confirmedByPage.outcomes));
  const summary = summarizeSemantics(confirmedByPage.asset);
  assert.deepEqual([summary.researcherConfirmed, summary.modelInferred, summary.facts], [targets.length, 0, targets.length]);
  assert.equal(factAt(confirmedByPage.asset, "variable:t.csv/c:unit")?.via, "page");
  // The values did not move: the interpretation changed in who vouches for it, and in nothing it says.
  assert.equal(JSON.parse(interpretationOf(confirmedByPage.asset)).tables[0].variables[0].facts.unit.value, "mg");
});

test("a renamed column keeps its meaning: the variable that lists a former name absorbs what was known under it", () => {
  const before = applySemanticsPatch(null, {
    datasetId: "d", ...inferred,
    variables: [{ table: "v.csv", name: "sbp", unit: "mmHg", type: "integer", role: "covariate" }, { table: "v.csv", name: "other", unit: "x" }],
  }, { now: T0, via: "conversation" });
  const confirmedUnit = applySemanticsPatch(before.asset, { ...confirmed("单位是 mmHg"), variables: [{ table: "v.csv", name: "sbp", unit: "mmHg" }] }, { now: T0, via: "conversation", humanSaid: SAID });
  const renamed = applySemanticsPatch(confirmedUnit.asset, {
    ...inferred, variables: [{ table: "v.csv", name: "systolic_bp", aliases: ["sbp"], type: "number" }],
  }, { now: T1, via: "conversation" });
  assert.deepEqual(renamed.outcomes.at(-1), { target: "variable:v.csv/systolic_bp", outcome: "renamed_from", from: "sbp" });
  assert.deepEqual(renamed.asset.tables[0].variables.map((variable) => variable.name), ["other", "systolic_bp"]);
  // The researcher's confirmation of the unit travelled with the column; the model's newer type won over the model's older one only where it said something.
  assert.equal(factAt(renamed.asset, "variable:v.csv/systolic_bp:unit")?.basis, "researcher_confirmed");
  assert.equal(factAt(renamed.asset, "variable:v.csv/systolic_bp:role")?.value, "covariate");
  assert.equal(factAt(renamed.asset, "variable:v.csv/systolic_bp:type")?.value, "number");
  assert.deepEqual(factAt(renamed.asset, "variable:v.csv/systolic_bp:aliases")?.value, ["sbp"]);
  assert.equal(factAt(renamed.asset, "variable:v.csv/sbp:unit"), undefined);
});

test("the same code list written in another order, or the same missing tokens, is the same fact", () => {
  const first = applySemanticsPatch(null, { datasetId: "d", ...confirmed("编码就是 M、F、U"), variables: [{ table: "t.csv", name: "sex", allowedValues: ["U", "M", "F"], missingness: { tokens: ["NA", "-"], reason: "not_recorded" } }] }, { now: T0, via: "conversation", humanSaid: SAID });
  const again = applySemanticsPatch(first.asset, { ...inferred, variables: [{ table: "t.csv", name: "sex", allowedValues: ["F", "M", "U"], missingness: { tokens: ["-", "NA"], reason: "not_recorded" } }] }, { now: T1, via: "conversation" });
  // Not a disagreement with the researcher's statement, so nothing is "kept_stronger" and nothing is contested.
  assert.deepEqual(again.outcomes.map((outcome) => outcome.outcome), ["unchanged", "unchanged"]);
  assert.equal(again.changed, false);
});

// ---------------------------------------------------------------------------
// What a code means, and which variable a column answers (G7, G21)
// ---------------------------------------------------------------------------

const yesNo = { values: { 1: "present", 0: "absent", "N/A": "unknown" }, measurement: false };

test("a value map is a fact of the variable: codes mapped to present, absent or unknown, and whether the column is a measurement", () => {
  const written = applySemanticsPatch(null, { datasetId: "d", ...inferred, variables: [{ table: "subjects", name: "DIABETES", concept: "diabetes", valueMap: yesNo }] }, { now: T0, via: "conversation" });
  assert.deepEqual(written.issues, []);
  assert.deepEqual(factAt(written.asset, "variable:subjects/DIABETES:valueMap")?.value, { values: { 0: "absent", 1: "present", "N/A": "unknown" }, measurement: false });
  assert.equal(factAt(written.asset, "variable:subjects/DIABETES:valueMap")?.basis, "model_inferred");
  assert.equal(factAt(written.asset, "variable:subjects/DIABETES:concept")?.value, "diabetes");
  assert.deepEqual([...DATA_VALUE_STATES], ["present", "absent", "unknown"]);
  for (const facet of ["concept", "valueMap", "askedConcepts"]) assert.ok(/** @type {Record<string, string>} */ (DATA_FACET_LABELS_ZH)[facet], facet);
  for (const state of DATA_VALUE_STATES) assert.ok(/** @type {Record<string, string>} */ (DATA_VALUE_STATE_LABELS_ZH)[state], state);
  assert.ok(DATA_VARIABLE_FACETS.includes("valueMap") && DATA_TABLE_FACETS.includes("askedConcepts"));
  // the same map in another order is the same fact; a measurement flag alone is a map
  const again = applySemanticsPatch(written.asset, { ...inferred, variables: [{ table: "subjects", name: "DIABETES", valueMap: { values: { "N/A": "unknown", 0: "absent", 1: "present" }, measurement: false } }] }, { now: T1, via: "conversation" });
  assert.equal(again.changed, false);
  const measure = applySemanticsPatch(null, { datasetId: "d", ...inferred, variables: [{ table: "subjects", name: "hb", valueMap: { measurement: true } }] }, { now: T0, via: "conversation" });
  assert.deepEqual(factAt(measure.asset, "variable:subjects/hb:valueMap")?.value, { values: {}, measurement: true });
});

test("a value map is refused, item by item, when it is not a vocabulary: too many codes, a state out of vocabulary, a code that means two things, a long code", () => {
  const many = Object.fromEntries(Array.from({ length: DATA_DRIFT_BOUNDS.vocabularyMax + 1 }, (_, index) => [`c${index}`, "present"]));
  const exactly = Object.fromEntries(Array.from({ length: DATA_DRIFT_BOUNDS.vocabularyMax }, (_, index) => [`c${index}`, "present"]));
  const refused = (/** @type {unknown} */ valueMap) => applySemanticsPatch(null, { datasetId: "d", ...inferred, variables: [{ table: "t", name: "x", valueMap }] }, { now: T0, via: "conversation" }).issues.map((issue) => issue.code);
  assert.deepEqual(refused({ values: many }), ["valueMap_invalid"], "a column with more distinct codes than a vocabulary may have gets no map");
  assert.deepEqual(refused({ values: exactly }), []);
  assert.deepEqual(refused(many), ["valueMap_invalid"], "codes are the map's values, not its keys");
  assert.deepEqual(refused({ values: { 1: "yes" } }), ["valueMap_invalid"]);
  assert.deepEqual(refused({ values: { a: "present", " a ": "absent" } }), ["valueMap_invalid"], "a code is one thing once it is trimmed");
  assert.deepEqual(refused({ values: { ["x".repeat(41)]: "present" } }), ["valueMap_invalid"]);
  assert.deepEqual(refused({ values: [] }), ["valueMap_invalid"]);
  assert.deepEqual(refused({ measurement: "yes" }), ["valueMap_invalid"]);
  assert.deepEqual(refused({ values: {}, label: "x" }), ["valueMap_invalid"]);
  assert.deepEqual(refused({ values: { constructor: "present", __proto__: "absent" } }), [], "codes named like properties are codes");
  // one bad item costs only itself
  const mixed = applySemanticsPatch(null, { datasetId: "d", ...inferred, variables: [{ table: "t", name: "x", valueMap: { values: many }, concept: "ok" }] }, { now: T0, via: "conversation" });
  assert.equal(factAt(mixed.asset, "variable:t/x:concept")?.value, "ok");
  assert.equal(factAt(mixed.asset, "variable:t/x:valueMap"), undefined);
});

test("a researcher's value map outranks the model's and a later model proposal is kept beside it, never over it", () => {
  const proposed = applySemanticsPatch(null, { datasetId: "d", ...inferred, variables: [{ table: "subjects", name: "DIABETES", valueMap: yesNo }] }, { now: T0, via: "conversation" });
  const corrected = applySemanticsPatch(proposed.asset, {
    ...confirmed("2 也是有"), variables: [{ table: "subjects", name: "DIABETES", valueMap: { values: { 0: "absent", 1: "present", 2: "present" }, measurement: false } }],
  }, { now: T1, via: "conversation", humanSaid: SAID });
  assert.equal(corrected.outcomes[0].outcome, "applied");
  assert.equal(factAt(corrected.asset, "variable:subjects/DIABETES:valueMap")?.basis, "researcher_confirmed");
  assert.deepEqual(factAt(corrected.asset, "variable:subjects/DIABETES:valueMap")?.supersedes?.value, { values: { 0: "absent", 1: "present", "N/A": "unknown" }, measurement: false });
  const later = applySemanticsPatch(corrected.asset, { ...inferred, variables: [{ table: "subjects", name: "DIABETES", valueMap: { values: { 0: "present", 1: "absent" }, measurement: false } }] }, { now: T2, via: "conversation" });
  assert.equal(later.outcomes[0].outcome, "kept_stronger");
  const kept = factAt(later.asset, "variable:subjects/DIABETES:valueMap");
  assert.deepEqual(kept?.value, { values: { 0: "absent", 1: "present", 2: "present" }, measurement: false });
  assert.equal(kept?.contested?.length, 1, "the disagreement is visible");
  // and the page's confirm button turns the model's own proposal into the researcher's, value unchanged
  const confirmedOnPage = applySemanticsPatch(proposed.asset, { datasetId: "d", ...confirmationPatch(proposed.asset, ["variable:subjects/DIABETES:valueMap"]).patch }, { now: T1, via: "page" });
  assert.equal(factAt(confirmedOnPage.asset, "variable:subjects/DIABETES:valueMap")?.basis, "researcher_confirmed");
  assert.deepEqual(factAt(confirmedOnPage.asset, "variable:subjects/DIABETES:valueMap")?.value, factAt(proposed.asset, "variable:subjects/DIABETES:valueMap")?.value);
});

test("the asked-concepts list is a set of names, and nothing in a value map or the list is a person's row", () => {
  const written = applySemanticsPatch(null, { datasetId: "d", ...inferred, tables: [{ name: "subjects", askedConcepts: ["pregnancy", "egfr", "pregnancy"] }], variables: [{ table: "subjects", name: "DIABETES", valueMap: yesNo }] }, { now: T0, via: "conversation" });
  assert.deepEqual(factAt(written.asset, "table:subjects:askedConcepts")?.value, ["egfr", "pregnancy"]);
  assert.deepEqual(applySemanticsPatch(null, { datasetId: "d", ...inferred, tables: [{ name: "subjects", askedConcepts: [] }] }, { now: T0, via: "conversation" }).issues.map((issue) => issue.code), ["askedConcepts_invalid"]);
  // the asset holds the codes of a column and what they mean: no key, no per-person value, no list the size of the table
  const text = JSON.stringify(written.asset);
  assert.equal(/USUBJID|subjectKey":"P/.test(text), false);
});

test("C-07 property: researcher_confirmed is never stored for a statement absent from the person's messages", async () => {
  const { default: fc } = await import("fast-check");
  const { statementTraceable } = await import("../src/dataSemantics.mjs");
  let confirmedCases = 0;
  let downgradedCases = 0;
  fc.assert(fc.property(
    fc.array(fc.string({ minLength: 1, maxLength: 40 }), { maxLength: 4 }),
    // One line of words: letters, CJK, digits, units and spaces (a statement is one line of at most 400 characters).
    fc.array(fc.constantFrom(..."abcxyz单位是毫克编码有无MFU0129%/ ".split("")), { minLength: 1, maxLength: 24 }).map((chars) => chars.join("")).filter((value) => value.trim().length > 0),
    fc.boolean(),
    fc.constantFrom("model_inferred", "dictionary_stated", "researcher_confirmed", null),
    (messages, statement, typed, existing) => {
      const said = typed ? [...messages, `前面的话 ${statement} 后面的话`] : messages;
      const humanSaid = (/** @type {string} */ words) => statementTraceable(words, said);
      const seed = existing === null ? null : applySemanticsPatch(null, {
        datasetId: "d",
        ...(existing === "researcher_confirmed" ? { basis: existing } : existing === "dictionary_stated" ? { basis: existing, statedIn: "dict.csv" } : inferred),
        variables: [{ table: "t.csv", name: "c", unit: "seed" }],
      }, { now: T0, via: existing === "researcher_confirmed" ? "page" : "conversation" }).asset;
      const result = applySemanticsPatch(seed, { datasetId: "d", basis: "researcher_confirmed", statement, variables: [{ table: "t.csv", name: "c", unit: "claimed" }] },
        { now: T1, via: "conversation", humanSaid });
      const unit = factAt(result.asset, "variable:t.csv/c:unit");
      const traceable = statementTraceable(statement, said);
      for (const fact of semanticFacts(result.asset)) {
        const stored = /** @type {any} */ (fact.fact);
        if (stored.basis === "researcher_confirmed" && stored.via === "conversation") {
          assert.ok(statementTraceable(stored.statement, said), "every conversation confirmation is in what the person typed");
        }
      }
      if (traceable) { confirmedCases += 1; assert.equal(unit?.value, "claimed"); assert.equal(unit?.basis, "researcher_confirmed"); }
      else {
        downgradedCases += 1;
        assert.ok(result.issues.some((issue) => issue.code === "researcher_words_not_found"));
        // Stored as an inference: it never overwrites a stronger fact and never reaches the top of the lattice.
        if (existing === "researcher_confirmed" || existing === "dictionary_stated") assert.equal(unit?.value, "seed");
        else assert.equal(unit?.basis, "model_inferred");
      }
    },
  ), { numRuns: 200 });
  assert.ok(confirmedCases > 0 && downgradedCases > 0, `both sides generated (${confirmedCases}/${downgradedCases})`);
});

test("C-07: no humanSaid means no conversation confirmation; the files page's own act still confirms", () => {
  const patch = { datasetId: "d", basis: "researcher_confirmed", statement: "单位是 mg", variables: [{ table: "t.csv", name: "c", unit: "mg" }] };
  const blind = applySemanticsPatch(null, patch, { now: T0, via: "conversation" });
  assert.equal(factAt(blind.asset, "variable:t.csv/c:unit")?.basis, "model_inferred");
  const page = applySemanticsPatch(null, patch, { now: T0, via: "page" });
  assert.equal(factAt(page.asset, "variable:t.csv/c:unit")?.basis, "researcher_confirmed");
});
