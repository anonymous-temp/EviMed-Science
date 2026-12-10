import assert from "node:assert/strict";
import test from "node:test";
import { createEvidenceZoneTrials } from "../src/evidenceZoneTrials.mjs";
import { createTrialRegistryClient, ctgovPrecedent } from "../src/trialRegistryClient.mjs";
import { FLAURA } from "./vcrEvidenceFixtures.mjs";

const AT = "2026-11-18T12:00:00.000Z";
const now = () => new Date(AT);
const zone = { id: "zone-egfr", title: "EGFR 突变肺癌" };
const keywordGroups = [["EGFR", "Epidermal Growth Factor Receptor"], ["Lung Cancer", "NSCLC"]];
const scope = '("EGFR" OR "Epidermal Growth Factor Receptor") AND ("Lung Cancer" OR "NSCLC")';
const wire = (id = "NCT02296125") => {
  const value = structuredClone(FLAURA);
  value.protocolSection.identificationModule.nctId = id;
  value.protocolSection.statusModule.lastUpdatePostDateStruct = { date: "2026-10-05" };
  return value;
};
const record = id => ({ status: "ok", ...ctgovPrecedent(wire(id), { retrievedAt: AT }) });

test("queries the title scope and retains registry fields and source identity", async () => {
  const seen = [];
  const client = createTrialRegistryClient({ now, maxAttempts: 1, fetchImpl: async url => {
    seen.push(String(url));
    const body = new URL(url).pathname.endsWith("/studies") ? { studies: [wire()], totalCount: 1 } : wire();
    return new Response(JSON.stringify(body), { status: 200 });
  } });
  const result = await createEvidenceZoneTrials({ client, now }).analyze({ zone, keywordGroups });
  assert.equal(result.status, "ready");
  assert.equal(seen.length, 2);
  assert.equal(new URL(seen[0]).searchParams.get("query.term"), scope);
  assert.match(seen[1], /\/studies\/NCT02296125\?format=json$/);
  assert.equal(result.totalMatches, 1);
  assert.equal(result.records.length, 1);
  const trial = result.records[0];
  assert.equal(trial.id, "NCT02296125");
  assert.equal(trial.phase, "PHASE3");
  assert.equal(trial.status, "COMPLETED");
  assert.equal(trial.studyType, "INTERVENTIONAL");
  assert.deepEqual(trial.conditions, FLAURA.protocolSection.conditionsModule.conditions);
  assert.equal(trial.enrollment.count, FLAURA.protocolSection.designModule.enrollmentInfo.count);
  assert.equal(trial.enrollment.type, FLAURA.protocolSection.designModule.enrollmentInfo.type);
  assert.equal(trial.population.eligibilityCriteria, FLAURA.protocolSection.eligibilityModule.eligibilityCriteria);
  assert.equal(trial.outcomes[0].measure, FLAURA.protocolSection.outcomesModule.primaryOutcomes[0].measure);
  assert.equal(trial.arms[0].label, FLAURA.protocolSection.armsInterventionsModule.armGroups[0].label);
  assert.equal(trial.lastUpdated, "2026-10-05");
  assert.equal(trial.resultsAvailable, FLAURA.hasResults);
  assert.deepEqual(result.phaseCounts, [{ label: "PHASE3", count: 1 }]);
  assert.deepEqual(result.statusCounts, [{ label: "COMPLETED", count: 1 }]);
  assert.equal(trial.source.id, "ctgov:NCT02296125");
  assert.equal(trial.source.retrievedAt, AT);
  assert.match(trial.source.recordHash, /^[a-f0-9]{64}$/);
  assert.equal(trial.source.url, trial.url);
});

test("does not silently turn Chinese or mixed clinical keywords into a broad English query", async () => {
  let calls = 0;
  const client = { search: async () => { calls++; }, record: async () => { calls++; } };
  const service = createEvidenceZoneTrials({ client, now });
  for (const input of [
    { zone },
    { zone, keywordGroups: [["GLP-1"], ["肥胖"]] },
    { zone, keywordGroups: [["GLP-1"], ["therapy"]] },
    { zone, query: "NCT02296125" },
    { zone, keywordGroups, query: "肺癌" },
    { zone, keywordGroups, query: 'lung) OR ("cancer' },
    { zone, keywordGroups, query: "a".repeat(201) },
  ]) {
    assert.equal((await service.analyze(input)).status, "needs-query");
  }
  assert.equal(calls, 0);
});

test("an explicit refinement is added to the title scope and search/detail bounds remain separate", async () => {
  const calls = { searches: [], ids: [] };
  const ids = Array.from({ length: 30 }, (_, index) => `NCT${String(index + 1).padStart(8, "0")}`);
  const client = {
    search: async query => { calls.searches.push(query); return { status: "ok", total: 90, nextPageToken: "more", items: ids.map(registryId => ({ registryId })) }; },
    record: async id => { calls.ids.push(id); return record(id); },
  };
  const result = await createEvidenceZoneTrials({ client, now }).analyze({ zone, keywordGroups, query: "osimertinib metastatic" });
  assert.deepEqual(calls.searches, [{ term: `${scope} AND "osimertinib" AND "metastatic"`, limit: 30 }]);
  assert.deepEqual(calls.ids.sort(), ids.slice(0, 12));
  assert.equal(result.records.length, 12);
  assert.equal(result.totalMatches, 90);
  assert.equal(result.truncated, true);
  assert.deepEqual(result.phaseCounts, [{ label: "PHASE3", count: 12 }]);
  assert.ok(result.limitations.some(value => value.includes("未读取")));
});

test("keeps each title concept required even when the registry finds no study", async () => {
  let searched;
  const client = { search: async query => { searched = query; return { status: "ok", items: [], total: 0 }; }, record: async () => { throw new Error("No records"); } };
  const result = await createEvidenceZoneTrials({ client, now }).analyze({ zone, keywordGroups });
  assert.deepEqual(searched, { term: scope, limit: 30 });
  assert.equal(result.status, "empty");
  assert.equal(result.totalMatches, 0);
});

test("absent registry fields stay unknown, including results availability and enrollment", async () => {
  const minimal = { protocolSection: { identificationModule: { nctId: "NCT00000001", briefTitle: "EGFR in lung cancer" } } };
  const client = {
    search: async ({ term }) => {
      assert.equal(term, `${scope} AND AREA[NCTId]NCT00000001`);
      return { status: "ok", total: 1, items: [{ registryId: "NCT00000001" }, { registryId: "NCT00000002" }] };
    },
    record: async id => {
      assert.equal(id, "NCT00000001");
      return { status: "ok", ...ctgovPrecedent(minimal, { retrievedAt: AT }) };
    },
  };
  const result = await createEvidenceZoneTrials({ client, now }).analyze({ zone, keywordGroups, query: "nct00000001" });
  const trial = result.records[0];
  for (const key of ["phase", "status", "conditions", "interventions", "studyType", "enrollment", "outcomes", "arms", "lastUpdated", "resultsAvailable"]) assert.equal(trial[key], null, key);
  assert.deepEqual(result.phaseCounts, [{ label: "未明确", count: 1 }]);
  assert.deepEqual(result.statusCounts, [{ label: "未明确", count: 1 }]);
  assert.equal(result.totalMatches, 1);
});

test("filters a matching registration number out if the registry details are off topic", async () => {
  const offTopic = { protocolSection: {
    identificationModule: { nctId: "NCT00000001", briefTitle: "Interventions for obesity" },
    descriptionModule: { briefSummary: "EGFR lung cancer is mentioned as background." },
  } };
  const client = {
    search: async () => ({ status: "ok", total: 1, items: [{ registryId: "NCT00000001" }] }),
    record: async () => ({ status: "ok", ...ctgovPrecedent(offTopic, { retrievedAt: AT }) }),
  };
  const result = await createEvidenceZoneTrials({ client, now }).analyze({ zone, keywordGroups, query: "NCT00000001" });
  assert.equal(result.status, "empty");
  assert.deepEqual(result.records, []);
  assert.deepEqual(result.phaseCounts, []);
  assert.ok(result.limitations.some(value => value.includes("主题与当前专区标题不符")));
});

test("deduplicates candidate IDs and rejects a detail response for a different trial", async () => {
  const requested = [];
  const client = {
    search: async () => ({ status: "ok", total: 2, items: [{ registryId: "NCT00000001" }, { registryId: "NCT00000001" }, { registryId: "NCT00000002" }] }),
    record: async id => { requested.push(id); return record("NCT00000001"); },
  };
  const result = await createEvidenceZoneTrials({ client, now }).analyze({ zone, keywordGroups });
  assert.deepEqual(requested.sort(), ["NCT00000001", "NCT00000002"]);
  assert.equal(result.records.length, 1);
  assert.equal(result.status, "ready");
  assert.ok(result.limitations.some(value => value.includes("1 项登记详情未能读取")));
});

test("unavailable and missing registry records do not become a successful zero-trial claim", async () => {
  const unavailable = createEvidenceZoneTrials({ now, client: { search: async () => ({ status: "registry_unavailable", reason: "timeout" }), record: async () => null } });
  const failed = await unavailable.analyze({ zone, keywordGroups });
  assert.equal(failed.status, "unavailable");
  assert.equal(failed.totalMatches, null);
  const missing = createEvidenceZoneTrials({ now, client: {
    search: async () => ({ status: "ok", total: 1, items: [{ registryId: "NCT00000000" }] }),
    record: async () => ({ status: "registry_not_found" }),
  } });
  const absent = await missing.analyze({ zone, keywordGroups, query: "NCT00000000" });
  assert.equal(absent.status, "empty");
  assert.equal(absent.totalMatches, 1);
  assert.ok(absent.limitations.some(value => value.includes("未据此推断研究不存在")));
});

test("the enclosing deadline bounds stalled detail reads and starts no later requests", async () => {
  const requested = [];
  const client = {
    search: async () => ({ status: "ok", total: 4, items: [1, 2, 3, 4].map(number => ({ registryId: `NCT0000000${number}` })) }),
    record: async id => { requested.push(id); if (id === "NCT00000001") return record(id); return new Promise(() => {}); },
  };
  const started = Date.now();
  const result = await createEvidenceZoneTrials({ client, now, deadlineMs: 25 }).analyze({ zone, keywordGroups });
  assert.ok(Date.now() - started < 1_000);
  assert.equal(result.status, "ready");
  assert.equal(result.records.length, 1);
  assert.ok(requested.length <= 3);
  assert.ok(result.limitations.some(value => value.includes("时间上限")));
});
