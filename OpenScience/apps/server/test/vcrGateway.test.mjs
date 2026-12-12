// The runtime's channel into a 虚拟临床研究 study: the token decides the account
// and the study, the fields are closed, a write refuses item by item and never
// fails the batch, and a number is not writable at all.
//
// The last one is the whole of principle 1 at this seam: a model that could
// write a count or a measure could write a result nobody computed.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { VCR_EXPORT_KINDS as ALL_EXPORT_KINDS, VCR_EXPORT_KIND_LABELS_ZH, VCR_MODEL_DOCUMENT_KINDS, VCR_MODEL_DOCUMENT_SECTIONS, VCR_JOB_METHODS, VCR_ENGINE_METHODS } from "@evimed/domain";
import { projectResearchInvocation } from '@evimed/research-plugin-runtime/hosted-protocol';

/** The documents a run writes. A result record is the platform's own, from one result (D7): no run is sent out for it and none fills it. */
const VCR_EXPORT_KINDS = ALL_EXPORT_KINDS.filter((kind) => kind !== "result_record");
import {
  VCR_GATEWAY_OPERATIONS, VCR_GATEWAY_PATH, VCR_GATEWAY_WINDOW_LIMITS, createVcrGatewayHandler, vcrGatewayProviderUrl,
  vcrGatewayRoutePattern, vcrRuntimeWrite,
} from "../src/vcrGateway.mjs";
import { VCR_READ_WHATS, VCR_WRITE_WHATS, VcrService } from "../src/vcrService.mjs";
import { PENDING_RECHECK, SATISFIED, evaluateCriterion } from "../src/vcrMatching.mjs";
import { vcrReportModel } from "../src/vcrRender.mjs";
import { HttpError } from "../src/security.mjs";

/** The one saved result the fixture's study has. */
async function vcrStoreResults() {
  return [{ kind: "trial_scenario", id: "res_1", conclusion: "estimable",
    counts: { realPatients: null, events: 138, effectiveSampleSize: null, generatedRecords: 2000 },
    measures: [{ name: "power", value: 0.71, simulated: true, mcse: 0.003 }], diagnostics: {}, version: 1 }];
}

/** @param {string} url @param {unknown} body @param {Record<string, string>} [headers] */
function request(url, body, headers = { authorization: "Bearer token" }) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  return Object.assign(req, { method: "POST", url, headers });
}

function response() {
  return {
    status: 0, body: "",
    writeHead(/** @type {number} */ status) { this.status = status; return this; },
    end(/** @type {string} */ chunk = "") { this.body = String(chunk); },
    json() { return JSON.parse(this.body); },
  };
}

const study = { id: "std_1", userId: "u1", projectId: "prj_1", name: "EV-201", dataTier: "T0",
  intendedUse: "exploratory", status: "active", steps: {}, budget: {}, outcomeSeal: {} };
/** Three designs of one study, the way a conversation names them: 2:1 fixed, 1:1 fixed and 1:1 with an interim look. */
const DESIGN_A = { id: "scn_a", version: 1, label: "A 2:1 固定设计", design: "two_arm_fixed", endpointType: "time_to_event",
  configuration: { design: { nTreat: 120, nControl: 60, allocation: 0.6667 }, truth: { hazardRatio: 0.7 } } };
const DESIGN_B = { id: "scn_b", version: 2, label: "B 1:1 固定设计", design: "two_arm_fixed", endpointType: "time_to_event",
  configuration: { design: { nTreat: 90, nControl: 90, allocation: 0.5 }, truth: { hazardRatio: 0.7 } } };
const DESIGN_C = { id: "scn_c", version: 3, label: "C 1:1 序贯设计", design: "group_sequential", endpointType: "time_to_event",
  configuration: { design: { nTreat: 90, nControl: 90, allocation: 0.5, informationRates: [0.5, 1] }, truth: { hazardRatio: 0.7 } } };

const config = { vcrEnabled: true, vcrAudience: "all", modelGatewayInternalUrl: "http://127.0.0.1:8788/internal/models/v1" };
const runtimeManager = { boundedRuntimeScope: () => ({runId:'fixture-dispatch'}), assertActiveModelGatewayToken: (/** @type {string} */ token) => {
  if (token !== "token") throw new Error("bad token");
  return { userId: "u1", projectId: "prj_1" };
} };

/** @param {Record<string, any>} [overrides] */
function fixture(overrides = {}) {
  /** @type {any[]} */
  const calls = [];
  /** The definitions the store was asked to save, whole. @type {any[]} */
  const definitions = [];
  // What a run reads of a result passes the real service's boundary; a double that answered raw would hide the seam.
  const boundary = new VcrService({ store: /** @type {any} */ ({}), config: {} });
  const service = {
    allows: () => true,
    counters: { reads: 0, writes: 0, writeIssues: 0 },
    forModel: (/** @type {unknown} */ payload) => boundary.forModel(payload),
    async runtimeRead(target, what, filter) { calls.push(["read", what, filter]); return { what, studyId: target.id, items: [] }; },
    async reportModel(target) { return vcrReportModel({ study: target, results: await vcrStoreResults() }); },
    async adoptModel(_user, input) { calls.push(["adopt", input.name]); return { id: "mdl_1" }; },
  };
  const store = {
    async studyByRuntimeDispatch() { return study; },
    async studyByControlProject(userId, projectId) {
      return userId === "u1" && projectId === "prj_1" ? study : null;
    },
    async saveDefinition(input) { calls.push(["definition", input.reviewState]); definitions.push(input); return { id: "def_1", version: 1 }; },
    async saveAssumption(input) { calls.push(["assumption", input.key, input.reviewState]); return { id: "asm_1", version: 2 }; },
    async saveTrialScenario(input) { calls.push(["scenario", input.design]); return { id: "scn_1", version: 1 }; },
    async saveComparatorDesign(input) { calls.push(["comparator", input.route, input.conclusion]); return { id: "cmp_1", version: 1 }; },
    async savePopulation(input) { calls.push(["population", input.kind]); return { id: "pop_1", version: 1 }; },
    async savePatientSet() { return { id: "pts_1", version: 1 }; },
    async saveDesignGrid() { return { id: "grd_1", version: 1 }; },
    async saveProtocolVersion(input) { calls.push(["protocol", input.criteria.length]); return { id: "prt_1", version: 2, criteria: input.criteria }; },
    async addDecision() { return { id: "dec_1" }; },
    async registerForecast(input) { calls.push(["forecast", input.kind]); return { id: "fct_1", version: 1 }; },
    async setStep(studyId, step, fields) { calls.push(["step", step, JSON.stringify(fields)]); return study; },
    async latestProtocolVersion() { return { id: "prt_1", version: 1, title: "EV-201", usdm: {} }; },
    async latestDefinition() { return { id: "def_1", version: 1, pico: {}, estimand: {}, endpointType: "time_to_event" }; },
    async assumptions() { return []; },
    async results() { return [{ kind: "trial_scenario", id: "res_1", conclusion: "estimable",
      counts: { realPatients: null, events: 138, effectiveSampleSize: null, generatedRecords: 2000 },
      measures: [{ name: "power", value: 0.71, simulated: true, mcse: 0.003 }], diagnostics: {}, version: 1 }]; },
    async reviews() { return []; },
    async staleMarks() { return []; },
    async latestPopulation() { return null; },
    async latestComparatorDesign() { return null; },
    async trialScenarios() { return []; },
    // The objects a computation can be for: one comparator, no population, patient set, design or grid until a test gives some.
    async comparatorDesigns() { return [{ id: "cmp_1", version: 1, route: "external_control" }]; },
    async populations() { return []; },
    async patientSets() { return []; },
    async latestDesignGrid() { return null; },
    async models() { return [{ id: "mdl_ref", name: "reference-time-to-event", version: "1.0.0" }]; },
    async saveModelAssessment(input) { calls.push(["assessment", input.record.key, input.record.risk, input.record.influence]); return { id: "mia_1", version: 1 }; },
    async exports() { return []; },
    async createExport(input) { calls.push(["export", input.kind]); return { id: "exp_1", kind: input.kind, state: "queued", cover: {} }; },
    async updateExport(id, patch) { calls.push(["updateExport", id, Object.keys(patch).join(","), patch]); return { id, ...patch }; },
  };
  const jobs = {
    async enqueue(input) { calls.push(["enqueue", input.kind, input.idempotencyKey]); return { job: { id: "job_1", state: "queued", progress: {} }, created: true }; },
    async get(_studyId, id) { return id === "job_1" ? { id: "job_1", state: "running", progress: { done: 3, total: 10 }, cpuSecondsUsed: 4, error: null } : null; },
    async cancel() { return { job: { id: "job_1", state: "canceled" }, canceled: true }; },
  };
  const vcr = { service, store, jobs, orchestrator: null, ...overrides };
  return { calls, definitions, vcr, handler: createVcrGatewayHandler(config, runtimeManager, { vcr }) };
}

test("the gateway's address is derived from the model gateway's, and is empty when the module is off", () => {
  assert.equal(vcrGatewayProviderUrl(config), "http://127.0.0.1:8788/internal/vcr/v1");
  assert.equal(vcrGatewayProviderUrl({ ...config, vcrEnabled: false }), "");
  assert.equal(vcrGatewayProviderUrl({ vcrEnabled: true, modelGatewayInternalUrl: "not a url" }), "");
  assert.equal(VCR_GATEWAY_PATH, "/internal/vcr/v1");
  assert.deepEqual([...VCR_GATEWAY_OPERATIONS], ["read", "write", "simulate", "digitize"]);
});

test("a gateway path's metric label folds anything that is not an operation", () => {
  assert.equal(vcrGatewayRoutePattern("/internal/vcr/v1/read"), "/internal/vcr/v1/read");
  assert.equal(vcrGatewayRoutePattern("/internal/vcr/v1/whatever"), "/internal/vcr/v1/:operation");
});

test('each native domain can discover its real method schema without opening a task or running an engine job', async () => {
  const base = fixture();
  let opened = 0;
  base.vcr.store.taskContext = async () => { opened++; throw new Error('Shape must not create a task'); };
  const handler = createVcrGatewayHandler(config, runtimeManager, { vcr: base.vcr,
    resolveInvocation: async () => ({ userId: 'u1', projectId: 'prj_1', rootSessionId: 'root', sessionId: 'root', runId: 'run', callId: 'call' }) });
  for (const [prefix, method] of [['virtual_trial', 'design.analytic'], ['virtual_cohort', 'population.scenario'], ['virtual_patient', 'patients.binary'], ['synthetic_control', 'comparator.evalue']]) {
    const body = projectResearchInvocation(`${prefix}_describe`, { method }, { jobMethods: VCR_JOB_METHODS, methods: VCR_ENGINE_METHODS }).body;
    const res = response();
    await handler(request('/internal/vcr/v1/simulate', body, { authorization: 'Bearer token', 'x-evimed-execution-context': '{}' }), res);
    assert.equal(res.status, 200, res.body);
    assert.equal(res.json().data.method, method);
    assert.equal(res.json().data.version, VCR_ENGINE_METHODS[method].version);
    assert.ok(res.json().data.scenarioSchema);
    const malformed = response();
    await handler(request('/internal/vcr/v1/simulate', { ...body, scenario: {} }), malformed);
    assert.equal(malformed.status, 400);
  }
  assert.equal(opened, 0);
  assert.equal(base.calls.some(row => row[0] === 'enqueue'), false);
});

test("the token names the account and the study; there is no id parameter", async () => {
  const { calls, handler } = fixture();
  const res = response();
  await handler(request("/internal/vcr/v1/read", { what: "study" }), res);
  assert.equal(res.status, 200);
  assert.equal(res.json().data.studyId, "std_1");
  assert.deepEqual(calls[0], ["read", "study", {}]);

  // A body field naming another study is refused as an unknown field, not honoured.
  const other = response();
  await handler(request("/internal/vcr/v1/read", { what: "study", studyId: "std_2" }), other);
  assert.equal(other.status, 400);
  assert.equal(other.json().code, "vcr_request_invalid");
});

test("a missing or invalid token is 401; the module off is a named 503", async () => {
  const { vcr, handler } = fixture();
  const none = response();
  await handler(request("/internal/vcr/v1/read", { what: "study" }, {}), none);
  assert.equal(none.json().code, "vcr_gateway_token_missing");
  const bad = response();
  await handler(request("/internal/vcr/v1/read", { what: "study" }, { authorization: "Bearer nope" }), bad);
  assert.equal(bad.json().code, "vcr_gateway_token_invalid");

  const off = createVcrGatewayHandler({ ...config, vcrEnabled: false }, runtimeManager, { vcr });
  const res = response();
  await handler.call(null, request("/internal/vcr/v1/read", { what: "study" }), response());
  await off(request("/internal/vcr/v1/read", { what: "study" }), res);
  assert.equal(res.status, 503);
  assert.equal(res.json().code, "vcr_disabled");
});

test("a conversation without a study or native proof is a named refusal", async () => {
  const outside = createVcrGatewayHandler(config, {
    assertActiveModelGatewayToken: () => ({ userId: "u1", projectId: "other" }),
  }, { vcr: fixture().vcr });
  const res = response();
  await outside(request("/internal/vcr/v1/read", { what: "study" }), res);
  assert.equal(res.status, 403);
  assert.equal(res.json().code, "vcr_invocation_unavailable");
});

test("read and write vocabularies are closed, and the filter fields are too", async () => {
  const { handler } = fixture();
  for (const [operation, body, code] of [
    ["read", { what: "everything" }, "vcr_read_what_invalid"],
    ["read", { what: "study", filter: { secret: 1 } }, "vcr_read_filter_invalid"],
    ["read", { what: "study", filter: { limit: 500 } }, "vcr_read_filter_invalid"],
    ["write", { what: "results" }, "vcr_write_what_invalid"],
    ["write", { what: "definition", items: [{}], data: {} }, "vcr_write_payload_invalid"],
    ["simulate", { action: "compute" }, "vcr_simulate_action_invalid"],
    ["simulate", { action: "start", kind: "everything" }, "vcr_simulate_payload_invalid"],
    ["simulate", { action: "status" }, "vcr_simulate_payload_invalid"],
  ]) {
    const res = response();
    await handler(request(`/internal/vcr/v1/${operation}`, body), res);
    assert.equal(res.json().code, code, `${operation} ${JSON.stringify(body)}`);
  }
});

test("a job's row calls its state `state` and the filter that picks jobs by it `status`: the near-miss is read as the word it means, and the answer says so (live check 2026-11-04)", async () => {
  const { calls, handler } = fixture();
  const ask = async (body) => { const res = response(); await handler(request("/internal/vcr/v1/read", body), res); return res; };
  const state = await ask({ what: "jobs", filter: { state: "running", limit: 5 } });
  assert.equal(state.status, 200, JSON.stringify(state.json()));
  assert.deepEqual(calls.at(-1), ["read", "jobs", { status: "running", limit: 5 }], "the service reads the word it means");
  assert.deepEqual(state.json().data.filterRead, [{ from: "state", as: "status" }]);
  assert.match(state.json().data.note, /state 已按 status 读/);
  // the word itself is not a near-miss: nothing is said
  const plain = await ask({ what: "jobs", filter: { status: "succeeded" } });
  assert.equal(plain.status, 200);
  assert.deepEqual(calls.at(-1), ["read", "jobs", { status: "succeeded" }]);
  assert.equal(plain.json().data.filterRead, undefined);
  // a job state is one of the closed list; an unknown one is refused in words, and so is the filter on a read that has no states
  for (const bad of [{ what: "jobs", filter: { status: "finished" } }, { what: "jobs", filter: { state: "done" } }, { what: "results", filter: { state: "running" } }]) {
    const res = await ask(bad);
    assert.deepEqual([res.status, res.json().code], [400, "vcr_read_filter_invalid"], JSON.stringify(bad));
  }
  // both written: the call's own `status` stands and `state` stays an unknown key
  const both = await ask({ what: "jobs", filter: { state: "running", status: "queued" } });
  assert.deepEqual([both.status, both.json().code], [400, "vcr_read_filter_invalid"]);
});

test("the registry search keys belong to what: candidates, are checked in words, and reach the service bounded (M1)", async () => {
  const { calls, handler } = fixture();
  const ask = async (body) => { const res = response(); await handler(request("/internal/vcr/v1/read", body), res); return res; };
  const filter = { condition: "non-small cell lung cancer", terms: ["NSCLC", "非小细胞肺癌"], age: 63, sex: "female", region: "China", status: "open", limit: 10 };
  const ok = await ask({ what: "candidates", filter });
  assert.equal(ok.status, 200);
  assert.deepEqual(calls.at(-1), ["read", "candidates", filter]);
  // The keys are another read's to refuse.
  const stray = await ask({ what: "criteria", filter: { condition: "x" } });
  assert.deepEqual([stray.status, stray.json().code], [400, "vcr_read_filter_invalid"]);
  assert.match(stray.json().error, /candidates/);
  // And the request's own findings answer in words, before the service is reached.
  const before = calls.length;
  for (const bad of [{ condition: "x", age: 400 }, { condition: "x", sex: "unknown" }, { condition: "x", terms: Array.from({ length: 33 }, (_, at) => `phrase ${at}`) }, { condition: "x", summary: "s".repeat(2001) }, { age: 50 }, { condition: "x", status: "closed" }]) {
    const res = await ask({ what: "candidates", filter: bad });
    assert.deepEqual([res.status, res.json().code], [400, "vcr_read_filter_invalid"], JSON.stringify(bad));
    assert.match(res.json().error, /filter\./);
  }
  assert.equal(calls.length, before, "nothing was read for a request that was refused");
});

test("a search for a patient's trials takes 32 phrases and a summary, and its saved list is read again by searchId and offset; the id belongs to candidates only (G11)", async () => {
  const { calls, handler } = fixture();
  const ask = async (body) => { const res = response(); await handler(request("/internal/vcr/v1/read", body), res); return res; };
  const filter = { condition: "lung cancer", terms: Array.from({ length: 32 }, (_, at) => `phrase ${at}`), summary: "stage IV lung adenocarcinoma, EGFR positive", age: 58, limit: 20 };
  assert.equal((await ask({ what: "candidates", filter })).status, 200);
  assert.deepEqual(calls.at(-1), ["read", "candidates", filter]);
  const page = { searchId: "cns_0123456789abcdef012345", offset: 20, limit: 20 };
  assert.equal((await ask({ what: "candidates", filter: page })).status, 200);
  assert.deepEqual(calls.at(-1), ["read", "candidates", page]);
  for (const bad of [{ what: "criteria", filter: { searchId: "cns_1" } }, { what: "candidates", filter: { searchId: "has space" } }, { what: "study", filter: { summary: "x" } }]) {
    const res = await ask(bad);
    assert.deepEqual([res.status, res.json().code], [400, "vcr_read_filter_invalid"], JSON.stringify(bad));
  }
});

test("a judging selection can name a saved search: the platform takes the trials from it in its order, cut to candidateLimit, and a search that is not this study's is a named refusal (G11)", async () => {
  /** @type {any[]} */
  const started = [];
  const matchJudge = { async start(/** @type {any} */ _study, /** @type {any} */ selection) {
    started.push(selection);
    return { action: "start", kind: "match_judge", state: "queued", jobId: "job_7", statement: "这一批判定 2 对", estimate: { basis: "estimate", pairs: 2, calls: 3, cost: 0.1 }, direction: selection.direction };
  } };
  const asked = [];
  const candidateSearches = { async resolveSelection(/** @type {any} */ _study, /** @type {string} */ id, /** @type {number | null} */ limit) {
    asked.push([id, limit]);
    if (id === "cns_other") return null;
    return id === "cns_frozen" ? { registryIds: ["NCT00000001"], collection: "snapshot-1", collectionRevision: "a".repeat(64), available: 1 }
      : { registryIds: ["NCT00000003", "ChiCTR2400000001"].slice(0, limit ?? 2), collection: null, collectionRevision: null, available: 2 };
  } };
  const { handler } = fixture({ matchJudge, candidateSearches });
  const start = async (/** @type {Record<string, any>} */ selection) => { const res = response(); await handler(request("/internal/vcr/v1/simulate", { action: "start", kind: "match_judge", selection }), res); return res; };
  const best = await start({ subjectKey: "P-1", searchId: "cns_1", candidateLimit: 1, topK: 3 });
  assert.equal(best.status, 200, best.body);
  assert.deepEqual(started.at(-1), { direction: "patient_to_trial", subjectKey: "P-1", topK: 3, registryIds: ["NCT00000003"] }, "the search and the limit are consumed; the job sees ids");
  assert.deepEqual(asked.at(-1), ["cns_1", 1]);
  await start({ subjectKey: "P-1", searchId: "cns_frozen" });
  assert.deepEqual(started.at(-1), { direction: "patient_to_trial", subjectKey: "P-1", registryIds: ["NCT00000001"], collection: "snapshot-1", collectionRevision: "a".repeat(64) });
  const before = started.length;
  const foreign = await start({ subjectKey: "P-1", searchId: "cns_other" });
  assert.deepEqual([foreign.status, foreign.json().code], [400, "vcr_matching_selection_invalid"]);
  for (const bad of [{ subjectKey: "P-1", searchId: "cns_1", registryIds: ["NCT00000001"] }, { subjectKey: "P-1", registryIds: ["NCT00000001"], candidateLimit: 0 }, { protocolVersionId: "pv_1", searchId: "cns_1" }]) {
    assert.equal((await start(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(started.length, before, "nothing refused reached the job");
  // A list of ids is cut by the limit before the job sees it.
  await start({ subjectKey: "P-1", registryIds: ["NCT00000001", "NCT00000002", "NCT00000003"], candidateLimit: 2 });
  assert.deepEqual(started.at(-1).registryIds, ["NCT00000001", "NCT00000002"]);
  assert.equal("candidateLimit" in started.at(-1), false);
});

test("frozen candidate pagination and exact reads carry the collection through the gateway", async () => {
  const { calls, handler } = fixture();
  const ask = async (what, filter) => {
    const res = response();
    await handler(request("/internal/vcr/v1/read", { what, filter }), res);
    return res;
  };
  const filter = { collection: "snapshot-1", condition: "lung cancer", terms: ["nsclc", "egfr", "alk", "adenocarcinoma"], limit: 500, cursor: "opaque-cursor" };
  assert.equal((await ask("candidates", filter)).status, 200);
  assert.deepEqual(calls.at(-1), ["read", "candidates", filter]);
  const exact = { collection: filter.collection, collectionRevision: "a".repeat(64), registry: "clinicaltrials.gov", registryId: "NCT00000001" };
  assert.equal((await ask("trial_registry_record", exact)).status, 200);
  assert.deepEqual(calls.at(-1), ["read", "trial_registry_record", exact]);
  assert.equal((await ask("trial_registry_record", { ...exact, collectionRevision: undefined })).status, 400);
  assert.equal((await ask("candidates", { ...filter, offset: 50 })).status, 400);
  assert.equal((await ask("candidates", { ...filter, limit: 501 })).status, 400);
  assert.equal((await ask("candidates", { condition: "lung cancer", limit: 500 })).status, 400);
});

test("disconnecting a frozen candidate read aborts the runtime request", async () => {
  const { handler, vcr } = fixture();
  const res = Object.assign(new EventEmitter(), response());
  let observed = false;
  vcr.service.runtimeRead = async (_study, _what, _filter, { signal }) => {
    res.emit("close");
    observed = signal.aborted;
    return { available: false };
  };
  await handler(request("/internal/vcr/v1/read", { what: "candidates", filter: { collection: "snapshot-1", condition: "diabetes" } }), res);
  assert.equal(observed, true);
  assert.equal(res.listenerCount("close"), 0);
});

test("a runtime write may not write a number, a count or an execution record", async () => {
  const { calls, handler } = fixture();
  const res = response();
  await handler(request("/internal/vcr/v1/write", {
    what: "population",
    items: [
      { kind: "literature", name: "文献人群", counts: { realPatients: 400 } },
      { kind: "literature", name: "另一个", measures: [{ name: "orr", value: 0.4 }] },
      { kind: "literature", name: "第三个" },
    ],
  }), res);
  assert.equal(res.status, 200);
  const data = res.json().data;
  assert.equal(data.ok, true, "a refused item never fails the batch");
  assert.deepEqual(data.ids, ["pop_1"], "only the item that wrote no number was written");
  assert.deepEqual(data.issues.map((/** @type {any} */ issue) => [issue.index, issue.field, issue.code]), [
    [0, "counts", "vcr_write_field_forbidden"],
    [1, "measures", "vcr_write_field_forbidden"],
  ]);
  assert.equal(calls.filter((call) => call[0] === "population").length, 1);
});

test("a definition that states nothing is refused in place: the step reads done from the row, so an empty card must not stand for the question", async () => {
  const { calls, handler } = fixture();
  /** @param {Record<string, any>} data */
  const write = async (data) => {
    const res = response();
    await handler(request("/internal/vcr/v1/write", { what: "definition", data }), res);
    return res.json().data;
  };
  for (const empty of [{}, { pico: {}, estimand: {} }, { pico: { population: "  ", intervention: "" }, estimand: { intercurrentEvents: [] }, fieldSources: { endpointType: "AI 设定" } }]) {
    const refused = await write(empty);
    assert.deepEqual(refused.ids, [], JSON.stringify(empty));
    assert.deepEqual(refused.issues.map((/** @type {any} */ issue) => [issue.field, issue.code]), [["pico", "vcr_write_value_invalid"]], JSON.stringify(empty));
    assert.match(refused.issues[0].message, /pico\.population/, "it says what to write, and when to ask instead");
  }
  assert.equal(calls.some((call) => call[0] === "definition"), false, "nothing was saved");
  // Any one stated part is a definition: who is studied, what is given, or an estimand attribute.
  for (const stated of [{ pico: { population: "二线 NSCLC" } }, { pico: { intervention: "EV 单药" } }, { estimand: { summary: "风险比" } }, { endpointType: "binary", pico: { outcome: "PFS" } }]) {
    assert.equal((await write(stated)).ids.length, 1, JSON.stringify(stated));
  }
});

test("a definition carries the study's name and question to the store, which is what names a draft study", async () => {
  const { definitions, handler } = fixture();
  const res = response();
  await handler(request("/internal/vcr/v1/write", { what: "definition", data: { title: "二线 NSCLC 单臂", question: "单臂 II 期加外部对照行不行？", pico: { population: "二线 NSCLC" } } }), res);
  assert.equal(res.json().data.ids.length, 1);
  assert.equal(definitions.at(-1).title, "二线 NSCLC 单臂");
  assert.equal(definitions.at(-1).question, "单臂 II 期加外部对照行不行？");
  // Neither is required: a definition without them leaves the naming to the store's fallback.
  await handler(request("/internal/vcr/v1/write", { what: "definition", data: { pico: { population: "二线 NSCLC" } } }), response());
  assert.equal(definitions.at(-1).title, null);
  assert.equal(definitions.at(-1).question, null);
});

test("a definition's name and question are held to their length and to being text; a definition with neither is as before", async () => {
  /** @type {any[]} */
  const saved = [];
  const { handler } = fixture({ store: { ...fixture().vcr.store, async saveDefinition(/** @type {any} */ input) { saved.push(input); return { id: "def_1", version: saved.length }; } } });
  const write = async (/** @type {Record<string, any>} */ data) => { const res = response(); await handler(request("/internal/vcr/v1/write", { what: "definition", data }), res); return res.json().data; };
  const pico = { population: "二线 NSCLC", intervention: "EV 单药" };
  const named = await write({ pico, title: "二线肺癌 EV 的样本量", question: "单臂 II 期加外部对照行不行，还是必须做随机？" });
  assert.equal(named.ok, true);
  assert.deepEqual([saved[0].title, saved[0].question], ["二线肺癌 EV 的样本量", "单臂 II 期加外部对照行不行，还是必须做随机？"]);
  assert.equal((await write({ pico })).ok, true, "a definition with neither is as before");
  assert.deepEqual([saved[1].title, saved[1].question], [null, null]);
  const long = await write({ pico, title: "字".repeat(61) });
  assert.equal(long.ok, false);
  assert.equal(long.issues[0].field, "title");
  assert.equal(saved.length, 2, "a title past its length is refused in place and nothing is saved");
  const sentence = await write({ pico, question: "问".repeat(2001) });
  assert.equal(sentence.issues[0].field, "question");
  assert.equal((await write({ pico, title: 7 })).issues[0].field, "title");
});

test("「从方案出发查覆盖」: a real population written from the protocol takes the criteria the snapshot can answer as its rules, says which it could not, and the cohort is then asked for with no scenario of its own", async () => {
  /** @type {any[]} */
  const saved = [];
  /** @type {any[]} */
  const queued = [];
  const criteria = [
    { id: "c1", ordinal: 1, kind: "inclusion", requirement: { op: "compare", variable: "age", comparator: "gte", value: 18 }, applicability: null },
    { id: "c2", ordinal: 2, kind: "inclusion", requirement: { op: "compare", variable: "ecog", comparator: "lte", value: 1 }, applicability: null },
    { id: "c3", ordinal: 3, kind: "exclusion", requirement: { op: "absent", variable: "brain_metastases" }, applicability: null },
  ];
  const store = { ...fixture().vcr.store,
    async one() { return { 1: 1 }; },
    async criteria() { return criteria; },
    async savePopulation(/** @type {any} */ input) { saved.push(input); return { id: "pop_cov", version: 1 }; },
    async populations() { return saved.length ? [{ id: "pop_cov", version: 1, kind: "real", name: "按方案条件查覆盖", snapshotId: "snp_1", definition: saved[0].definition }] : []; },
  };
  const jobs = { async enqueue(/** @type {any} */ input) { queued.push(input); return { job: { id: "job_cov", state: "queued", progress: {} }, created: true }; },
    async get() { return null; }, async cancel() { return { job: { id: "job_cov", state: "canceled" }, canceled: true }; } };
  const dataPlaneSeam = { async runtimeProfile() { return { available: true, fieldMap: [
    { column: "AGE", alias: "age", parameter: null, concept: "Age", unit: "years", identifier: false },
    { column: "ECOGBL", alias: "ecog", parameter: null, concept: "ECOG", unit: null, identifier: false },
    { column: "USUBJID", alias: null, parameter: null, concept: "Subject", unit: null, identifier: true }] }; } };
  const { handler } = fixture({ store, jobs, dataPlaneSeam });
  const write = async (/** @type {Record<string, any>} */ data) => { const res = response(); await handler(request("/internal/vcr/v1/write", { what: "population", data }), res); return res.json().data; };

  const written = await write({ kind: "real", fromProtocol: true, snapshotId: "snp_1" });
  assert.equal(written.ok, true, JSON.stringify(written));
  assert.deepEqual(saved[0].definition, { rules: [
    { name: "I1", rule: { op: "compare", column: "age", comparator: "gte", value: 18 }, unknownAs: "exclude" },
    { name: "I2", rule: { op: "compare", column: "ecog", comparator: "lte", value: 1 }, unknownAs: "exclude" }] });
  assert.equal(saved[0].name, "按方案条件查覆盖");
  assert.deepEqual(saved[0].profile.coverage.notEvaluated, [{ code: "E1", why: "要看有没有这类事件或诊断的记录，受试者级的列判断不了" }], "kept with the population for the page");
  assert.equal(saved[0].snapshotId, "snp_1");
  assert.deepEqual(saved[0].allowedUses, []);
  assert.deepEqual(written.results[0].coverage, { evaluated: ["I1", "I2"], notEvaluated: [{ code: "E1", why: "要看有没有这类事件或诊断的记录，受试者级的列判断不了" }] });

  // the cohort is asked for with nothing but the population: its rules and its snapshot are its own
  const start = response();
  await handler(request("/internal/vcr/v1/simulate", { action: "start", kind: "build_cohort", subjectId: "pop_cov" }), start);
  assert.equal(start.status, 200, start.body);
  assert.deepEqual(queued[0].scenario, saved[0].definition);
  assert.deepEqual(queued[0].inputs, [{ kind: "snapshot", id: "snp_1" }]);
  assert.equal(queued[0].detail.subjectId, "pop_cov");
  assert.equal(queued[0].detail.resultKind, "population");

  // refusals, each by name and each writing nothing
  const before = saved.length;
  assert.equal((await write({ kind: "real", fromProtocol: true })).issues[0].field, "snapshotId");
  assert.equal((await write({ kind: "scenario", fromProtocol: true, snapshotId: "snp_1" })).issues[0].field, "fromProtocol");
  assert.equal((await write({ fromProtocol: true, snapshotId: "snp_1", definition: { rules: [] } })).issues[0].field, "fromProtocol");
  assert.equal((await write({ fromProtocol: "yes", snapshotId: "snp_1" })).issues[0].field, "fromProtocol");
  const noneAnswerable = fixture({ store: { ...store, async criteria() { return [criteria[2]]; } }, dataPlaneSeam });
  const refused = response();
  await noneAnswerable.handler(request("/internal/vcr/v1/write", { what: "population", data: { fromProtocol: true, snapshotId: "snp_1" } }), refused);
  assert.match(refused.json().data.issues[0].message, /方案里没有一条条件能在这份数据上按列判断：E1（/);
  const noProtocol = fixture({ store: { ...store, async criteria() { return []; } }, dataPlaneSeam });
  const none = response();
  await noProtocol.handler(request("/internal/vcr/v1/write", { what: "population", data: { fromProtocol: true, snapshotId: "snp_1" } }), none);
  assert.match(none.json().data.issues[0].message, /还没有结构化的入排条件/);
  assert.equal(saved.length, before, "nothing was saved by a refusal");
  // a cohort for the population on snp_1 that names another snapshot, or other rules, is refused with the way out and queues nothing
  const queuedBefore = queued.length;
  for (const body of [{ inputs: [{ kind: "snapshot", id: "snp_2" }] },
    { inputs: [{ kind: "snapshot", id: "snp_1" }, { kind: "snapshot", id: "snp_2" }, { kind: "snapshot", id: "snp_3" }] },
    { scenario: { rules: [{ name: "I1", rule: { op: "compare", column: "age", comparator: "gte", value: 65 } }] } }]) {
    const wrong = response();
    await handler(request("/internal/vcr/v1/simulate", { action: "start", kind: "build_cohort", subjectId: "pop_cov", ...body }), wrong);
    assert.equal(wrong.status, 400, wrong.body);
    // the service's 400 reaches the run as a request that was wrong, with the sentence that says how to go on
    assert.equal(wrong.json().code, "vcr_request_invalid");
    assert.match(wrong.body, /新(的)?人群版本/, wrong.body);
  }
  assert.equal(queued.length, queuedBefore, "nothing was queued for a cohort that is not the population's");
  // a real population is written with its snapshot
  assert.equal((await write({ kind: "real", name: "no data yet", definition: { rules: [] } })).issues[0].field, "snapshotId");
  // a cohort with no scenario and no real population behind it says what to write
  const lonely = fixture({ jobs });
  const answer = response();
  await lonely.handler(request("/internal/vcr/v1/simulate", { action: "start", kind: "build_cohort", subjectId: "pop_none" }), answer);
  assert.equal(answer.status, 400);
});

test("AC-33 everything a run writes is labelled ai_set; nothing it writes is labelled reviewed", async () => {
  const { calls, handler } = fixture();
  await handler(request("/internal/vcr/v1/write", { what: "definition", data: { pico: { population: "二线 NSCLC" }, endpointType: "binary" } }), response());
  await handler(request("/internal/vcr/v1/write", { what: "assumption", items: [{ key: "dropout_rate", pointValue: 0.15 }] }), response());
  const states = calls.filter((call) => ["definition", "assumption"].includes(call[0])).map((call) => call[call.length - 1]);
  assert.deepEqual(states, ["ai_set", "ai_set"]);

  const text = await readFile(new URL("../src/vcrGateway.mjs", import.meta.url), "utf8");
  assert.ok(text.includes('reviewState: "ai_set"'), "the scan found the write path it is asserting about");
  assert.equal(text.includes('reviewState: "reviewed"'), false, "a run cannot countersign its own work");
});

test("a write refuses item by item, with the field named, and writes the rest", async () => {
  const { calls, handler } = fixture();
  const res = response();
  await handler(request("/internal/vcr/v1/write", {
    what: "trial_scenario",
    items: [
      { label: "A", design: "two_arm_fixed", endpointType: "time_to_event" },
      { label: "B", design: "platform", endpointType: "time_to_event" },
      { label: "C", design: "single_arm", endpointType: "ordinal" },
    ],
  }), res);
  const data = res.json().data;
  assert.equal(data.ok, true);
  assert.equal(data.ids.length, 1);
  assert.deepEqual(data.issues.map((/** @type {any} */ issue) => [issue.index, issue.field]), [[1, "design"], [2, "endpointType"]]);
  assert.deepEqual(calls.filter((call) => call[0] === "scenario"), [["scenario", "two_arm_fixed"]]);
});

test("an assumption from the literature has to point at an extracted value with a locator", async () => {
  const { handler } = fixture();
  const res = response();
  await handler(request("/internal/vcr/v1/write", {
    what: "assumption",
    items: [{ key: "control_median_pfs", pointValue: 4.1, sourceKind: "external_evidence" }],
  }), res);
  const data = res.json().data;
  assert.equal(data.ok, false);
  assert.equal(data.issues[0].code, "vcr_write_value_invalid");
  assert.match(data.issues[0].message, /evidenceIds/);
  assert.equal(/AC-\d+|方案 §/.test(JSON.stringify(data.issues)), false, "what a run is told carries no plan or acceptance identifiers");
});

test("a comparator is a route and an estimand; whether it is estimable is the engine's answer, never the run's", async () => {
  const { calls, handler } = fixture();
  const res = response();
  await handler(request("/internal/vcr/v1/write", {
    what: "comparator",
    items: [
      { route: "external_control", estimand: "ATT" },
      { route: "external_control", estimand: "ATT", conclusion: "not_estimable", gapList: [{ field: "concomitant_therapy", missingFor: 0.62 }] },
    ],
  }), res);
  const data = res.json().data;
  assert.equal(data.ok, true);
  assert.deepEqual(calls.filter((call) => call[0] === "comparator"), [["comparator", "external_control", null]]);
  const refused = data.issues.filter((/** @type {any} */ issue) => issue.code !== "vcr_comparator_record_incomplete");
  assert.deepEqual(refused.map((/** @type {any} */ issue) => [issue.index, issue.field, issue.code]), [[1, "conclusion", "vcr_write_field_forbidden"]],
    "a conclusion is not a field of the write at all, and the gap list beside it is a result field");
  // the saved comparator has no target-trial record and no applicability record: both come back as reminders, and it was saved all the same
  assert.deepEqual(data.issues.filter((/** @type {any} */ issue) => issue.index === 0).map((/** @type {any} */ issue) => [issue.field, issue.code]),
    [["targetTrial", "vcr_comparator_record_incomplete"], ["configuration.applicability", "vcr_comparator_record_incomplete"]]);
});

test("a run may ask for a step and leave a note; it cannot declare one finished, and says so by being refused", async () => {
  const { calls, handler } = fixture();
  const res = response();
  await handler(request("/internal/vcr/v1/write", { what: "step", items: [
    { step: "trial", requested: true, note: "在等作业" },
    { step: "trial", requested: true, status: "done" },
  ] }), res);
  const written = calls.filter((call) => call[0] === "step");
  assert.equal(written.length, 1);
  assert.equal(written[0][1], "trial");
  assert.deepEqual(Object.keys(JSON.parse(written[0][2])).sort(), ["note", "requested"]);
  assert.deepEqual(res.json().data.issues.map((/** @type {any} */ issue) => [issue.index, issue.field]), [[1, "status"]],
    "status is read from the data, and a run that sends one is told, not quietly ignored");
});

test("AC-20 a report the run writes is rendered by the platform, and its typed numbers come back as issues", async () => {
  const { calls, handler } = fixture();
  const res = response();
  await handler(request("/internal/vcr/v1/write", {
    what: "report",
    data: { kind: "study_package", template: "功效为 {{n:results.trial_scenario.measures[0].value|pct1}}，事件 999 起。" },
  }), res);
  const data = res.json().data;
  assert.equal(data.ok, true);
  assert.ok(calls.some((call) => call[0] === "export" && call[1] === "study_package"));
  assert.ok(calls.some((call) => call[0] === "updateExport"));
  assert.deepEqual(data.issues.map((/** @type {any} */ issue) => issue.code), ["vcr_number_typed"]);
  const stored = calls.find((call) => call[0] === "updateExport");
  assert.ok(stored, "the rendered report is kept on the export row");
  assert.equal(/2\.4|71\.0%|0\.71/.test(JSON.stringify(data)), false, "what the run is told carries no rendered number");
  // The typed number is not in the report a reader gets: the words say 「未计算」 where the run typed it.
  const report = stored[3].cover.report;
  assert.equal(report.rendered.includes("999"), false, "the typed number was removed from the stored report");
  assert.match(report.rendered, /事件 未计算 起/);
  assert.equal(report.rendered.includes("{{n:"), false);
});

test("C2-10 a reference the renderer cannot parse is an issue and never reaches the stored report raw", async () => {
  const { calls, handler } = fixture();
  const res = response();
  await handler(request("/internal/vcr/v1/write", {
    what: "report",
    data: { kind: "study_package", template: "功效为 {{n:results.trial_scenario.measures[0].value|PCT1}}，把握 {{N:measure(power)}}。" },
  }), res);
  const data = res.json().data;
  assert.deepEqual(data.issues.map((/** @type {any} */ issue) => issue.code), ["vcr_number_unparsed", "vcr_number_unparsed"]);
  const rendered = calls.find((call) => call[0] === "updateExport")?.[3].cover.report.rendered;
  assert.equal(rendered, "功效为 未计算，把握 未计算。");
});

/**
 * A study with one run out for one export: the orchestrator's answer to "which
 * export is this run for", and the export rows the store holds.
 * @param {{ kind: string, rows?: Array<Record<string, any>>, manager?: Record<string, any> }} input
 */
function exportRunFixture({ kind, rows = [], manager = runtimeManager }) {
  /** @type {Array<[string, any]>} */
  const asked = [];
  const held = new Map([{ id: "exp_wanted", kind, state: "queued", cover: {} }, ...rows].map((row) => [row.id, row]));
  const made = fixture({
    orchestrator: {
      async exportDispatch(/** @type {string} */ studyId, /** @type {any} */ caller) {
        asked.push([studyId, caller]);
        return { key: "run:export:exp_wanted", exportId: "exp_wanted", dispatchId: "vcr-run-export-exp_wanted-1", runId: "run_1" };
      },
    },
  });
  made.vcr.store.exportRow = async (/** @type {string} */ _studyId, /** @type {string} */ id) => held.get(id) ?? null;
  made.vcr.store.exports = async () => [...held.values()];
  return { ...made, asked, held, handler: createVcrGatewayHandler(config, manager, { vcr: made.vcr }) };
}

/** @param {(request: any, response: any) => Promise<unknown>} handler @param {Record<string, any>} data */
async function writeReport(handler, data) {
  const res = response();
  await handler(request("/internal/vcr/v1/write", { what: "report", data }), res);
  assert.equal(res.status, 200, res.body);
  return res.json().data;
}

test("a run sent out for an export fills that export and no other, whichever of the six documents it is", async () => {
  for (const kind of VCR_EXPORT_KINDS) {
    const { calls, handler } = exportRunFixture({ kind });
    // The two model documents take their words by named section; every other document takes one body.
    const section = VCR_MODEL_DOCUMENT_KINDS.includes(kind) ? { section: VCR_MODEL_DOCUMENT_SECTIONS[kind].prose[0] } : {};
    const written = await writeReport(handler, { kind, template: "方法与局限。", ...section });
    assert.deepEqual([written.ok, written.ids], [true, ["exp_wanted"]], kind);
    // No kind typed is the same export: the dispatch says which, the run does not have to.
    const unnamed = await writeReport(handler, { template: "方法与局限。", ...section });
    assert.deepEqual([unnamed.ok, unnamed.ids], [true, ["exp_wanted"]], kind);
    assert.deepEqual(calls.filter((call) => call[0] === "export"), [], `no export is made for a run that already has one (${kind})`);
    assert.deepEqual(calls.filter((call) => call[0] === "updateExport").map((call) => call[1]), ["exp_wanted", "exp_wanted"]);
  }
});

test("a report that names another document than the one its run was sent for is refused by name, and nothing is made or saved", async () => {
  for (const kind of VCR_EXPORT_KINDS) {
    for (const typed of VCR_EXPORT_KINDS.filter((other) => other !== kind)) {
      // An open export of the typed kind is what the write used to land in; with none, it used to make one.
      const { calls, handler } = exportRunFixture({ kind, rows: [{ id: "exp_other", kind: typed, state: "queued", cover: {} }] });
      const refused = await writeReport(handler, { kind: typed, template: "方法与局限。" });
      assert.deepEqual([refused.ok, refused.ids], [false, []], `${typed} into a run for ${kind}`);
      assert.deepEqual(refused.issues.map((/** @type {any} */ issue) => [issue.field, issue.code]), [["kind", "vcr_write_value_invalid"]]);
      const labels = /** @type {Record<string, string>} */ (VCR_EXPORT_KIND_LABELS_ZH);
      const message = refused.issues[0].message;
      assert.ok(message.includes(`「${labels[kind]}」`) && message.includes(`「${labels[typed]}」`), "both documents are named in words");
      assert.ok(message.includes(`kind 写 ${kind}`), "and the message says what to write instead");
      assert.deepEqual(calls.filter((call) => ["export", "updateExport"].includes(call[0])), [], "no row is made and no row is written");
    }
  }
});

test("which run is calling is the runtime's reservation, never a field of the request; with no export run out a report opens its own row", async () => {
  /** @type {any[]} */
  const projects = [];
  const reserved = { ...runtimeManager, boundedRuntimeScope: (/** @type {any} */ project) => { projects.push(project); return { runId: "vcr-run-export-exp_wanted-1" }; } };
  const bounded = exportRunFixture({ kind: "simulation_report", manager: reserved });
  await writeReport(bounded.handler, { template: "方法与局限。" });
  assert.deepEqual(projects, [{ userId: "u1", id: "prj_1" }], "the scope asked for is the token's project");
  assert.deepEqual(bounded.asked, [["std_1", { runtimeRunId: "vcr-run-export-exp_wanted-1" }]]);

  // The researcher's own open runtime is reserved for nothing: the study's run slot alone says which export.
  const open = exportRunFixture({ kind: "simulation_report" });
  await writeReport(open.handler, { template: "方法与局限。" });
  assert.deepEqual(open.asked, [["std_1", { runtimeRunId: "fixture-dispatch" }]]);

  // A field of the request cannot say it: the item's fields are closed.
  const forged = await writeReport(open.handler, { template: "方法与局限。", exportId: "exp_other" });
  assert.deepEqual(forged.issues.map((/** @type {any} */ issue) => issue.field), ["exportId"]);

  // No export run out (the researcher's conversation): the write opens a row of the kind it names, as before.
  const { calls, vcr, handler } = fixture({ orchestrator: { exportDispatch: async () => null } });
  vcr.store.exportRow = async () => { throw new Error("an unbound write reads no dispatched export"); };
  const own = await writeReport(handler, { kind: "validation_pack", template: "方法与局限。" });
  assert.deepEqual([own.ok, own.ids], [true, ["exp_1"]]);
  assert.deepEqual(calls.filter((call) => call[0] === "export").map((call) => call[1]), ["validation_pack"]);
});

test("a run whose export is gone is told so, and its report is not filed anywhere else", async () => {
  const { calls, held, handler } = exportRunFixture({ kind: "study_package" });
  held.delete("exp_wanted");
  const refused = await writeReport(handler, { kind: "study_package", template: "方法与局限。" });
  assert.deepEqual([refused.ok, refused.ids], [false, []]);
  assert.deepEqual(refused.issues.map((/** @type {any} */ issue) => [issue.field, issue.code]), [["kind", "vcr_write_refused"]]);
  assert.deepEqual(calls.filter((call) => ["export", "updateExport"].includes(call[0])), []);
});

test("C2-7 a design grid's comparison goal names the measures it compares; a result-shaped `measures` is still refused", async () => {
  const grid = { dimensions: { designs: [{ label: "A", kind: "two_arm_fixed", nTreat: 100, nControl: 100 }] }, truthScenarios: [{ label: "零效应" }] };
  const { handler } = fixture();
  const named = response();
  await handler(request("/internal/vcr/v1/write", { what: "design_grid", data: { ...grid,
    comparisonGoal: { text: "功效尽量高", measures: [{ name: "power", direction: "higher" }, "type_one_error"] } } }), named);
  assert.equal(named.json().data.ok, true, JSON.stringify(named.json().data.issues));
  assert.deepEqual(named.json().data.ids, ["grd_1"], "the grid was written");
  // Anything that carries a number is a result, at that path as anywhere.
  for (const measures of [[{ name: "power", value: 0.9 }], [{ name: "power", direction: "higher", mcse: 0.01 }], { power: 0.9 }, [{ name: "power", interval: { low: 1, high: 2 } }]]) {
    const refused = response();
    await handler(request("/internal/vcr/v1/write", { what: "design_grid", data: { ...grid, comparisonGoal: { text: "x", measures } } }), refused);
    assert.equal(refused.json().data.ok, false, JSON.stringify(measures));
    assert.equal(refused.json().data.issues[0].code, "vcr_write_field_forbidden");
    assert.equal(refused.json().data.issues[0].field, "comparisonGoal.measures");
  }
  // And a `measures` anywhere else in the object is as forbidden as ever.
  const elsewhere = response();
  await handler(request("/internal/vcr/v1/write", { what: "design_grid", data: { ...grid, dimensions: { ...grid.dimensions, measures: [{ name: "power", direction: "higher" }] } } }), elsewhere);
  assert.equal(elsewhere.json().data.ok, false);
  assert.equal(elsewhere.json().data.issues[0].field, "dimensions.measures");
});

test("a pooling start tells the run every study it left out, not the first twenty", async () => {
  const refused = Array.from({ length: 45 }, (_, at) => ({ id: `evd_${at}`, reasons: ["quote_not_verified"] }));
  const { handler } = fixture({ evidence: { async poolParameter() { return { status: "no_evidence", parameter: "median_time", jobs: [], refused }; } } });
  const res = response();
  await handler(request("/internal/vcr/v1/simulate", { action: "start", kind: "pool_evidence", scenario: { parameter: "median_time", endpointKey: "pfs" } }), res);
  const data = res.json().data;
  assert.equal(data.state, "not_started");
  assert.equal(data.refused.length, 45, "the whole list, with each study's reason");
  assert.equal(data.refusedCount, 45);
  assert.deepEqual(data.refused[44], { id: "evd_44", reasons: ["quote_not_verified"] });
});

test("D4: the retired batch reading of records is refused by name and starts nothing", async () => {
  const started = [];
  const { handler } = fixture({ matchBatch: { async start(/** @type {any} */ _study, /** @type {any} */ selection) { started.push(selection); return {}; } } });
  const res = response();
  await handler(request("/internal/vcr/v1/simulate", { action: "start", kind: "match_extract", selection: { protocolVersionId: "pv_1" } }), res);
  assert.equal(res.status, 400, res.body);
  assert.deepEqual(started, []);
  assert.doesNotMatch(res.body, /match_extract/);
});

test("a judging job starts with a selection and no scenario, in either direction, and answers what it will do", async () => {
  /** @type {any[]} */
  const started = [];
  const matchJudge = { async start(/** @type {any} */ _study, /** @type {any} */ selection) {
    started.push(selection);
    return { action: "start", kind: "match_judge", state: "queued", jobId: "job_6", statement: "这一批判定 2 对", estimate: { basis: "estimate", pairs: 2, calls: 3, cost: 0.1 }, direction: selection.direction };
  } };
  const { handler } = fixture({ matchJudge });
  const start = async (/** @type {Record<string, any>} */ body) => { const res = response(); await handler(request("/internal/vcr/v1/simulate", { action: "start", kind: "match_judge", ...body }), res); return res; };
  const one = await start({ selection: { subjectKey: "P-1", registryIds: ["NCT00000001", "NCT00000002"], topK: "all", thinking: "off" } });
  assert.equal(one.status, 200, one.body);
  assert.deepEqual([one.json().data.jobId, one.json().data.estimate.pairs], ["job_6", 2], "a count of pairs is not a head count, and it reaches the answer");
  assert.equal(started.at(-1).direction, "patient_to_trial");
  const many = await start({ selection: { protocolVersionId: "pv_1", subjectKeys: ["P-1"] } });
  assert.equal(many.status, 200);
  assert.equal(started.at(-1).direction, "trial_to_patient");
  const before = started.length;
  for (const body of [{}, { scenario: { subjects: ["P-1"] }, selection: { protocolVersionId: "pv_1" } }, { inputs: [{ kind: "snapshot", id: "snp_1" }], selection: { protocolVersionId: "pv_1" } }, { selection: { snapshotId: "a".repeat(64) } }, { selection: { subjectKey: "P-1" } }]) {
    const refused = await start(body);
    assert.equal(refused.status, 400, JSON.stringify(body));
  }
  assert.equal(started.length, before, "nothing refused reached the job");
  const none = fixture({ matchJudge: null });
  const res = response();
  await none.handler(request("/internal/vcr/v1/simulate", { action: "start", kind: "match_judge", selection: { protocolVersionId: "pv_1" } }), res);
  assert.equal(res.status, 503);
});

test("a conversation's judgment is written item by item: a shape problem is one item's notice, the rest are saved, and nothing clinical refuses", async () => {
  /** @type {any[]} */
  const written = [];
  const matchJudgmentReads = { async writeConversation(/** @type {any} */ _study, /** @type {any} */ item) {
    written.push(item);
    if (item.registryId === "NCT00000009") throw Object.assign(new Error("登记平台没有这个登记号的记录。"), { code: "registry_not_found" });
    return { id: `mjd_${written.length}`, verdict: "ineligible", verdictLabel: "不符合", target: { kind: "candidate_trial", id: item.registryId }, notices: item.criteria ? [{ code: "sentence_ids_dropped", count: 1 }] : [] };
  } };
  const { handler } = fixture({ matchJudgmentReads });
  const res = response();
  await handler(request("/internal/vcr/v1/write", { what: "trial_judgment", items: [
    { subjectKey: "P-1", registryId: "NCT00000001", fit: 3, confidence: 0.9, reasons: { ineligible: ["妊娠"] }, criteria: [{ number: 1, reason: "r", sentenceIds: [0, 9], label: "excluded" }] },
    { subjectKey: "P-1", registryId: "NCT00000002" },
    { subjectKey: "P-1", registryId: "NCT00000003", fit: 300 },
    { subjectKey: "P-1", registryId: "NCT00000004", protocolVersionId: "pv_1", fit: 1 },
    { subjectKey: "P-1", registryId: "NCT00000009", fit: 50 },
    { subjectKey: "P-1", protocolVersionId: "pv_1", fit: 60, nonsense: 1 },
    { subjectKey: "P-1", protocolVersionId: "pv_1", fit: 60 },
  ] }), res);
  assert.equal(res.status, 200, res.body);
  const { data } = res.json();
  assert.deepEqual(data.ids, ["mjd_1", "mjd_3"], "the two whose shape was right and whose target answered");
  assert.deepEqual(data.issues.map((entry) => [entry.index, entry.code]).sort((a, b) => a[0] - b[0]), [[1, "vcr_write_value_invalid"], [2, "vcr_write_value_invalid"], [3, "vcr_write_value_invalid"], [4, "registry_not_found"], [5, "vcr_write_field_forbidden"]]);
  assert.deepEqual(data.results[0], { index: 0, id: "mjd_1", verdict: "ineligible", verdictLabel: "不符合", target: { kind: "candidate_trial", id: "NCT00000001" }, notices: [{ code: "sentence_ids_dropped", count: 1 }] });
  assert.equal(written[0].fit, 3, "a low score and a stated exclusion are saved like anything else");
  const off = fixture({ matchJudgmentReads: null });
  const refused = response();
  await off.handler(request("/internal/vcr/v1/write", { what: "trial_judgment", data: { subjectKey: "P-1", registryId: "NCT00000001", fit: 3 } }), refused);
  assert.deepEqual(refused.json().data.issues.map((entry) => entry.code), ["vcr_write_refused"]);
});

test("a network, a dose-response and a shrinkage start through the gateway, filed under the label the call gave them; a pooled reference for the spread is a table, never typed numbers", async () => {
  /** @type {any[]} */
  const queued = [];
  const jobs = {
    async enqueue(/** @type {any} */ input) { queued.push(input); return { job: { id: "job_n", state: "queued", progress: {} }, created: true }; },
    async get() { return null; }, async cancel() { return { job: { id: "job_n", state: "canceled" }, canceled: true }; },
  };
  const { handler } = fixture({ jobs });
  const start = async (/** @type {Record<string, any>} */ body) => { const res = response(); await handler(request("/internal/vcr/v1/simulate", { action: "start", ...body }), res); return res; };
  const network = { label: "response", measure: "log_ratio", direction: "lower_better", studies: [
    { studyId: "H1", contrasts: [{ treatment: "B", comparator: "A", effect: -0.3, se: 0.12 }] }, { studyId: "H2", contrasts: [{ treatment: "C", comparator: "B", effect: -0.15, se: 0.18 }] }] };
  for (const [kind, scenario, subject] of /** @type {Array<[string, any, RegExp]>} */ ([
    ["network_meta", network, /^nm:response:[0-9a-f]{10}$/],
    ["effect_shrinkage", { label: "phase 2", scale: "log", values: [{ estimate: -0.4, se: 0.19 }] }, /^es:phase 2:[0-9a-f]{10}$/],
    ["dose_response_meta", { studies: [{ studyId: "K1", type: "ir", rows: [{ dose: 0, effect: 0 }, { dose: 10, effect: 0.1, se: 0.1 }] }], model: { kind: "linear" } }, /^dr:default:[0-9a-f]{10}$/],
  ])) {
    const res = await start({ kind, scenario });
    assert.equal(res.status, 200, `${kind}: ${res.body}`);
    assert.equal(queued.at(-1).kind, kind);
    assert.match(queued.at(-1).detail.subjectId, subject, `${kind} is filed under what it is about`);
  }
  // the pooled reference: a table kind reaches the pooling; a prior typed in is refused, and a number is never the run's
  /** @type {any[]} */
  const pooledCalls = [];
  const pooling = fixture({ evidence: { async poolParameter(/** @type {any} */ input) { pooledCalls.push(input); return { status: "queued", jobs: [{ jobId: "job_p", status: "queued" }], refused: [] }; } } });
  const call = async (/** @type {any} */ tauPrior) => { const res = response(); await pooling.handler(request("/internal/vcr/v1/simulate", { action: "start", kind: "pool_evidence", scenario: { parameter: "median_time", endpointKey: "pfs", tauPrior } }), res); return res; };
  const pooled = await call({ kind: "turner_2015_generic" });
  assert.equal(pooled.status, 200, pooled.body);
  assert.deepEqual(pooledCalls.at(-1).tauPrior, { kind: "turner_2015_generic" });
  const typed = await call({ kind: "log_normal", meanLog: -3, sdLog: 1 });
  assert.equal(typed.status, 400, typed.body);
  assert.match(typed.body, /先验来自文献里的表/);
  assert.equal(pooledCalls.length, 1, "a prior typed in never reaches the pooling");
});

test("a design started in a conversation freezes which of its numbers the person typed; a conversation whose messages cannot be read freezes that, and a job outside a conversation freezes nothing (2026-11-04)", async () => {
  /** @type {any[]} */
  const queued = [];
  const jobs = {
    async enqueue(/** @type {any} */ input) { queued.push(input); return { job: { id: "job_s", state: "queued", progress: {}, checkpoint: input.detail }, created: true }; },
    async get() { return null; }, async cancel() { return { job: { id: "job_s", state: "canceled" }, canceled: true }; },
  };
  const made = fixture({ jobs });
  made.vcr.store.taskContext = async (/** @type {any} */ origin) => ({ id: "std_task", userId: "u1", projectId: "prj_1", scope: "conversation", purpose: "task", conversationSessionId: origin.rootSessionId });
  /** @type {string[]} */
  const asked = [];
  const handlerWith = (/** @type {() => Promise<import("../src/vcrPersonStated.mjs").HumanParameterMessage[] | null>} */ read) => createVcrGatewayHandler(config, runtimeManager, { vcr: made.vcr,
    resolveInvocation: async () => ({ userId: "u1", projectId: "prj_1", runId: "run_1", rootSessionId: "sess_1", callId: "call_1" }),
    readPersonMessages: async (_study, sessionId) => { asked.push(sessionId); return read(); } });
  const start = async (/** @type {any} */ handler, /** @type {Record<string, any>} */ body) => {
    const res = response();
    await handler(request("/internal/vcr/v1/simulate", { action: "start", ...body }, { authorization: "Bearer token", "x-evimed-execution-context": "{}" }), res);
    assert.equal(res.status, 200, res.body);
    assert.deepEqual(res.json().data.parameterProvenance, queued.at(-1).detail.personStated);
    return queued.at(-1).detail.personStated;
  };
  const winRatio = { design: { nTreat: 250, followup: 24, dropoutAnnual: 0.05 }, truth: { death: { controlRisk: 0.15, hazardRatio: 0.75 }, score: { shift: 4, sd: 20 }, correlation: 0.3 } };
  // the person said 24 months, 5% and a hazard ratio of 0.75; the model chose the rest
  const said = await start(handlerWith(async () => [{sessionId:"sess_1",messageSeq:10,text:"心衰试验，随访 24 个月，年脱落率 5%，死亡风险比 0.75，三层比较要多少人？"}]), { kind: "design_win_ratio", scenario: winRatio, sources:[{origin:"user",field:"design.followup",value:24,quote:"随访 24 个月",unit:"month",context:"follow-up duration"}] });
  assert.deepEqual(asked.at(-1), "sess_1", "the conversation the call came from");
  assert.equal(said.schema,2);
  assert.deepEqual(said.paths,["design.followup"],"only the explicitly bound parameter is human-provided");
  const originalKey = queued.at(-1).idempotencyKey;
  const originalRecord = structuredClone(said);
  await start(handlerWith(async () => [{sessionId:"sess_1",messageSeq:20,text:"仍随访 24 个月，这是另一次参数确认"}]), {
    kind:"design_win_ratio",scenario:winRatio,sources:[{origin:"user",field:"design.followup",value:24,quote:"仍随访 24 个月",unit:"month",context:"follow-up duration reaffirmed"}],
  });
  assert.notEqual(queued.at(-1).idempotencyKey,originalKey,"changed original source cannot reuse an older result's provenance");
  assert.deepEqual(said,originalRecord,"earlier evidence remains immutable after follow-up");
  // a conversation that cannot be read, or has no message of the person's: the strong word is never given on no evidence
  for (const read of [async () => null, async () => [], async () => { throw new Error("ledger unreadable"); }]) {
    assert.deepEqual(await start(handlerWith(/** @type {any} */ (read)), { kind: "design_win_ratio", scenario: winRatio }), { schema: 2, readable: false, paths: [], bindings: [] });
  }
  // a kind that is not a design is not asked, and a job started outside a conversation has no record (it reads as it read)
  const network = { label: "response", measure: "log_ratio", direction: "lower_better", studies: [{ studyId: "H1", contrasts: [{ treatment: "B", comparator: "A", effect: -0.3, se: 0.12 }] }] };
  const res = response();
  await handlerWith(async () => [{sessionId:"sess_1",messageSeq:10,text:"effect -0.3"}])(request("/internal/vcr/v1/simulate", { action: "start", kind: "network_meta", scenario: network }, { authorization: "Bearer token", "x-evimed-execution-context": "{}" }), res);
  assert.equal(queued.at(-1).detail.personStated, undefined, "a network meta-analysis is not a design");
  const outside = fixture({ jobs });
  const plain = response();
  await outside.handler(request("/internal/vcr/v1/simulate", { action: "start", kind: "design_win_ratio", scenario: winRatio }), plain);
  assert.deepEqual(queued.at(-1).detail.personStated,{schema:2,readable:false,paths:[],bindings:[]}, "new designs without evidence remain assumed");
});

test("a dose-finding design and a Bayesian design start through the gateway, filed under what they are about", async () => {
  /** @type {any[]} */
  const queued = [];
  const jobs = {
    async enqueue(/** @type {any} */ input) { queued.push(input); return { job: { id: "job_d", state: "queued", progress: {} }, created: true }; },
    async get() { return null; }, async cancel() { return { job: { id: "job_d", state: "canceled" }, canceled: true }; },
  };
  const { handler } = fixture({ jobs });
  const start = async (/** @type {Record<string, any>} */ body) => { const res = response(); await handler(request("/internal/vcr/v1/simulate", { action: "start", ...body }), res); return res; };
  const curve = [0.05, 0.1, 0.2, 0.3, 0.45, 0.6];
  const first = await start({ kind: "design_dose", scenario: { design: { kind: "boin", compare: ["three_plus_three"] }, truth: { toxicity: curve } } });
  assert.equal(first.status, 200, first.body);
  assert.equal(queued.at(-1).kind, "design_dose");
  assert.match(queued.at(-1).detail.subjectId, /^dose:boin\+three_plus_three:[0-9a-f]{10}$/);
  const again = await start({ kind: "design_dose", scenario: { design: { kind: "three_plus_three", compare: ["boin"] }, truth: { toxicity: curve } } });
  assert.equal(again.status, 200, again.body);
  assert.equal(queued.at(-1).detail.subjectId, queued.at(-2).detail.subjectId, "the same two designs on the same curve are one question, whichever is asked about");
  const bayes = await start({ kind: "design_bayesian", scenario: { design: { kind: "bop2", maxN: 40, lookEvery: 10 }, truth: { nullRate: 0.1, alternativeRate: 0.3 } } });
  assert.equal(bayes.status, 200, bayes.body);
  assert.match(queued.at(-1).detail.subjectId, /^bayes:bop2:[0-9a-f]{10}$/);
  const winRatio = { design: { nTreat: 250, followup: 24 }, truth: { death: { controlRisk: 0.15, hazardRatio: 0.75 }, score: { shift: 4, sd: 20 } } };
  const wr = await start({ kind: "design_win_ratio", scenario: winRatio });
  assert.equal(wr.status, 200, wr.body);
  assert.equal(queued.at(-1).kind, "design_win_ratio");
  assert.match(queued.at(-1).detail.subjectId, /^wr:[0-9a-f]{10}$/);
  await start({ kind: "design_win_ratio", scenario: { ...winRatio, design: { nTreat: 300, followup: 24 } } });
  assert.notEqual(queued.at(-1).detail.subjectId, queued.at(-2).detail.subjectId, "another size is another question");
});

test("the comparator-effect kinds start through the gateway; a time-to-event MAIC names its comparator by a reconstruction result, never by rows", async () => {
  /** @type {any[]} */
  const queued = [];
  const jobs = {
    async enqueue(/** @type {any} */ input) { queued.push(input); return { job: { id: "job_9", state: "queued", progress: {} }, created: true }; },
    async get() { return null; }, async cancel() { return { job: { id: "job_9", state: "canceled" }, canceled: true }; },
  };
  const { handler } = fixture({ jobs });
  const start = async (/** @type {Record<string, any>} */ body) => { const res = response(); await handler(request("/internal/vcr/v1/simulate", { action: "start", ...body }), res); return res; };
  // every kind the domain declares is accepted by name, with the snapshot as its only data input
  for (const kind of ["weighted_cox_comparator", "aipw_comparator", "covariate_set_comparator"]) {
    const res = await start({ kind, scenario: { covariates: ["age"] }, inputs: [{ kind: "snapshot", id: "snp_1" }] });
    assert.equal(res.status, 200, `${kind}: ${res.body}`);
    assert.equal(queued.at(-1).kind, kind);
    assert.equal(queued.at(-1).derived, undefined, `${kind} takes no reference`);
    assert.deepEqual(queued.at(-1).inputs, [{ kind: "snapshot", id: "snp_1" }]);
  }
  // a reference is accepted for the one kind that reads a reconstruction, and reaches the queue as a reference beside the scenario
  const ok = await start({ kind: "maic_time_to_event_comparator", scenario: { covariates: ["age"], targets: { age: 60 } }, inputs: [{ kind: "snapshot", id: "snp_1" }], reconstructionResultId: "res_7" });
  assert.equal(ok.status, 200, ok.body);
  const sent = queued.at(-1);
  assert.deepEqual(sent.derived, [{ resultId: "res_7", table: "reconstructed-ipd", bindTo: "pseudoIpdInputId" }]);
  assert.equal(sent.scenario.pseudoIpdInputId, undefined, "the input's name is written by the queue, not the gateway");
  assert.notEqual(sent.internal, true, "a runtime request is not the orchestrator's");
  // the same request is the same job; another reconstruction is another job
  const again = await start({ kind: "maic_time_to_event_comparator", scenario: { covariates: ["age"], targets: { age: 60 } }, inputs: [{ kind: "snapshot", id: "snp_1" }], reconstructionResultId: "res_7" });
  assert.equal(again.status, 200);
  const other = await start({ kind: "maic_time_to_event_comparator", scenario: { covariates: ["age"], targets: { age: 60 } }, inputs: [{ kind: "snapshot", id: "snp_1" }], reconstructionResultId: "res_8" });
  assert.equal(queued.at(-2).idempotencyKey, sent.idempotencyKey);
  assert.notEqual(queued.at(-1).idempotencyKey, sent.idempotencyKey);
  assert.equal(other.status, 200);
  const before = queued.length;
  // refused by name, and never queued: no reference for the MAIC, a reference for any other kind, a malformed id, rows typed into the inputs
  for (const [body, code] of /** @type {Array<[Record<string, any>, string]>} */ ([
    [{ kind: "maic_time_to_event_comparator", scenario: {}, inputs: [{ kind: "snapshot", id: "snp_1" }] }, "vcr_simulate_payload_invalid"],
    [{ kind: "weighted_cox_comparator", scenario: {}, reconstructionResultId: "res_7" }, "vcr_simulate_payload_invalid"],
    [{ kind: "maic_time_to_event_comparator", scenario: {}, reconstructionResultId: "../etc" }, "vcr_simulate_payload_invalid"],
    [{ kind: "maic_time_to_event_comparator", scenario: {}, reconstructionResultId: 7 }, "vcr_simulate_payload_invalid"],
    [{ kind: "maic_time_to_event_comparator", scenario: {}, reconstructionResultId: "res_7", pseudoRows: [{ time: 1, status: 1 }] }, "vcr_request_invalid"],
  ])) {
    const res = await start(body);
    assert.equal(res.status, 400, `${JSON.stringify(body)} -> ${res.body}`);
    assert.equal(res.json().code, code, res.body);
  }
  assert.equal(queued.length, before, "a refused request never reaches the queue");
});

// --- robustness methods ---
test("the robustness kinds start through the gateway; none of them takes a reconstruction reference, and a stated table is refused by name", async () => {
  /** @type {any[]} */
  const queued = [];
  const jobs = {
    async enqueue(/** @type {any} */ input) { queued.push(input); return { job: { id: "job_10", state: "queued", progress: {} }, created: true }; },
    async get() { return null; }, async cancel() { return { job: { id: "job_10", state: "canceled" }, canceled: true }; },
  };
  const { handler } = fixture({ jobs });
  const start = async (/** @type {Record<string, any>} */ body) => { const res = response(); await handler(request("/internal/vcr/v1/simulate", { action: "start", ...body }), res); return res; };
  // the data is named as the snapshot and nothing else: columns come by grant alone
  const tipping = { endpoint: { type: "binary" }, design: { kind: "two_arm" }, outcomeColumn: "response", analysis: { method: "fisher_exact" } };
  for (const [kind, scenario, inputs] of /** @type {Array<[string, Record<string, any>, any[]]>} */ ([
    ["tipping_point", tipping, [{ kind: "snapshot", id: "snp_1" }]],
    ["negative_control_comparator", { covariates: ["age"], controls: [{ name: "fracture", column: "nc_fracture" }] }, [{ kind: "snapshot", id: "snp_1" }]],
    ["prognostic_adjustment_comparator", { endpoint: { type: "binary" }, prognosticScoreColumn: "score", outcomeColumn: "y" }, [{ kind: "snapshot", id: "snp_1" }]],
  ])) {
    const res = await start({ kind, scenario, inputs });
    assert.equal(res.status, 200, `${kind}: ${res.body}`);
    assert.equal(queued.at(-1).kind, kind);
    assert.equal(queued.at(-1).derived, undefined, `${kind} takes no reference`);
    assert.deepEqual(queued.at(-1).inputs, inputs);
    assert.notEqual(queued.at(-1).internal, true, "a runtime request is not the orchestrator's");
  }
  const before = queued.length;
  for (const kind of ["tipping_point", "negative_control_comparator", "prognostic_adjustment_comparator"]) {
    const res = await start({ kind, scenario: {}, reconstructionResultId: "res_7" });
    assert.equal(res.status, 400, `${kind}: ${res.body}`);
    assert.equal(res.json().code, "vcr_simulate_payload_invalid");
  }
  assert.equal(queued.length, before, "a refused request never reaches the queue");
});
// --- end robustness methods ---

test("a refused scenario tells the run where it was refused as a code and a path, so its tool can name the keys read there — and nothing of the engine's own words", async () => {
  /** @param {Record<string, any>} [extra] */
  const refusing = (extra = {}) => {
    const error = Object.assign(new HttpError(400, "vcr_job_scenario_invalid", "作业不符合引擎协议：scenario.accrual.months（scenario_field_unknown）。"), {
      issues: [
        { code: "scenario_field_unknown", field: "scenario.accrual.months", detail: "The engine does not read \"months\" here." },
        { code: "scenario_field_missing", field: "scenario.accrual.duration", detail: "duration is required." },
        { code: "Not A Code", field: "scenario.x" }, { code: "scenario_value_invalid", field: "" }, { code: "scenario_value_invalid" }, "text",
      ], ...extra });
    return fixture({ jobs: { async enqueue() { throw error; } }, store: { ...fixture().vcr.store,
      async trialScenarios() { return [DESIGN_A]; }, async patientSets() { return [{ id: "pts_1", version: 1, name: "虚拟患者" }]; } } });
  };
  const send = async (/** @type {any} */ handler, /** @type {string} */ kind) => {
    const res = response();
    await handler(request("/internal/vcr/v1/simulate", { action: "start", kind, subjectId: kind === "design_analytic" ? "scn_a" : "pts_1", scenario: { accrual: { months: 24 } } }), res);
    return res;
  };
  const analytic = await send(refusing().handler, "design_analytic");
  assert.equal(analytic.status, 400);
  assert.equal(analytic.json().code, "vcr_request_invalid");
  assert.deepEqual(analytic.json().issues, [{ code: "scenario_field_unknown", field: "scenario.accrual.months" }, { code: "scenario_field_missing", field: "scenario.accrual.duration" }],
    "a code and a path each; the engine's sentences, malformed entries and anything that is not a finding are not passed on");
  assert.doesNotMatch(analytic.body, /does not read|is required/);
  // The generators answer in their own code, with the alternatives, and the findings ride along.
  const patients = await send(refusing().handler, "generate_patients");
  assert.equal(patients.json().code, "vcr_simulate_payload_invalid");
  assert.equal(patients.json().alternatives.length, 3);
  assert.deepEqual(patients.json().issues.map((/** @type {any} */ issue) => issue.field), ["scenario.accrual.months", "scenario.accrual.duration"]);
  // A refusal with no findings sends none, and a failure that is not a refusal never invents any.
  const plain = fixture({ jobs: { async enqueue() { throw new HttpError(400, "vcr_job_scenario_invalid", "no fields"); } },
    store: { ...fixture().vcr.store, async trialScenarios() { return [DESIGN_A]; } } });
  assert.equal("issues" in (await send(plain.handler, "design_analytic")).json(), false);
});

test("simulate validate asks the queue's own check and answers it: nothing is enqueued, no subject is resolved, a refusal is an answer (C1)", async () => {
  /** @type {any[]} */
  const asked = [];
  const base = fixture();
  const jobs = {
    ...base.vcr.jobs,
    async validate(/** @type {any} */ input) { asked.push(input); return input.kind === "design_simulation" ? { action: "validate", kind: input.kind, queued: false, checked: true, valid: true, issues: [], applied: [{ field: "analysis.alpha", value: 0.025 }] }
      : { action: "validate", kind: input.kind, queued: false, checked: true, valid: false, issues: [{ code: "scenario_value_invalid", field: "scenario.design", message: "x" }] }; },
    async enqueue() { throw new Error("validate must not queue"); },
  };
  const { handler, calls } = fixture({ jobs });
  const ok = response();
  await handler(request("/internal/vcr/v1/simulate", { action: "validate", kind: "design_simulation", scenario: { design: { kind: "two_arm_fixed" } }, replicates: 7000 }), ok);
  assert.equal(ok.status, 200, ok.body);
  assert.deepEqual(ok.json().data.applied, [{ field: "analysis.alpha", value: 0.025 }]);
  assert.equal(ok.json().data.queued, false);
  assert.equal(asked[0].studyId, "std_1");
  assert.deepEqual([asked[0].kind, asked[0].replicates, asked[0].scenario], ["design_simulation", 7000, { design: { kind: "two_arm_fixed" } }]);
  const refused = response();
  await handler(request("/internal/vcr/v1/simulate", { action: "validate", kind: "design_analytic", scenario: {} }), refused);
  assert.equal(refused.status, 200, "a refused scenario is the answer, not an error");
  assert.equal(refused.json().data.valid, false);
  // A model or a reconstruction named here is bound at start, and says so.
  const bound = response();
  await handler(request("/internal/vcr/v1/simulate", { action: "validate", kind: "weighted_cox_comparator", scenario: {}, reconstructionResultId: "res_7" }), bound);
  assert.equal(bound.status, 400, "the reconstruction is for the one kind that reads it, as in start");
  assert.equal(calls.filter((call) => call[0] === "enqueue").length, 0);
  // the same body is refused by the same rules: no kind, a malformed scenario
  for (const body of [{ action: "validate" }, { action: "validate", kind: "design_simulation", scenario: [] }]) {
    const bad = response();
    await handler(request("/internal/vcr/v1/simulate", body), bad);
    assert.equal(bad.json().code, "vcr_simulate_payload_invalid", JSON.stringify(body));
  }
});

test("a stage in flight is the answer only to the scenario the running job froze: another number is another job", async () => {
  const frozen = { design: { kind: "two_arm_fixed", nTreat: 150, nControl: 150 }, endpoint: { type: "time_to_event" }, truth: { hazardRatio: 0.7, controlMedian: 12 },
    analysis: { method: "logrank", alpha: 0.025, sided: 1 }, accrual: { kind: "uniform", duration: 12, followup: 12 } };
  const running = { id: "job_300", state: "running", progress: { done: 1, total: 5 }, scenario: { ...frozen, replicates: 2000 } };
  const held = { id: "scn_300", version: 1, label: "设计 1", design: "two_arm_fixed", endpointType: "time_to_event", configuration: frozen };
  const build = () => fixture({ store: { ...fixture().vcr.store, async trialScenarios() { return [held]; } },
    orchestrator: { async inFlightStage() { return running; }, async noteRuntimeJob() {} } });
  const ask = async (/** @type {Record<string, any>} */ scenario) => {
    const { handler, calls } = build();
    const res = response();
    await handler(request("/internal/vcr/v1/simulate", { action: "start", kind: "design_simulation", subjectId: "scn_300", scenario }), res);
    return { data: res.json().data, calls };
  };
  const same = await ask(frozen);
  assert.deepEqual([same.data.jobId, same.data.alreadyRunning], ["job_300", true], "the same scenario is the job that is running");
  assert.equal(same.calls.some((call) => call[0] === "enqueue"), false);
  const other = await ask({ ...frozen, design: { kind: "two_arm_fixed", nTreat: 250, nControl: 250 } });
  assert.equal(other.data.alreadyRunning, undefined, "n=500 is not answered with the n=300 job");
  assert.equal(other.data.jobId, "job_1");
  assert.ok(other.calls.some((call) => call[0] === "enqueue" && call[1] === "design_simulation"));
});

test("status returns the producing job's frozen inputs and source checks through the model boundary", async () => {
  const frozen = { id: 'job_1', state: 'running', kind: 'design_analytic', method: 'design.analytic', methodVersion: '1.4.0',
    seed: 2468, replicates: 5000, cpuSecondsLimit: 600,
    checkpoint: { bound: [{ key: 'effect', version: 2, path: 'truth.hazardRatio', value: 0.7 }],
      sourceAssertions: [{ field: 'truth.hazardRatio', publication: 'PMID 123', quote: 'hazard ratio 0.7' }],
      sourceReport: [{ field: 'truth.hazardRatio', state: 'carried', message: 'Quote checked.' }],
      personStated: { schema: 2, readable: false, paths: [], bindings: [] } } };
  const configuration = { scenario: { truth: { hazardRatio: 0.7 } }, inputRefs: [{ kind: 'snapshot', id: 'snapshot@2' }], unavailableInputs: 1, scenarioHash: 'frozen-hash' };
  // The real job summary intentionally has no scenario or engine input paths.
  const { handler } = fixture({ jobs: { async get() { return frozen; }, async configuration() { return configuration; } } });
  const status = response();
  await handler(request('/internal/vcr/v1/simulate', { action: 'status', jobId: 'job_1' }), status);
  assert.equal(status.status, 200);
  assert.deepEqual(status.json().data.request, { job: { method: frozen.method, methodVersion: frozen.methodVersion, kind: frozen.kind, scenarioHash: configuration.scenarioHash,
    seed: 2468, replicates: 5000, cpuSecondsLimit: 600, scenario: configuration.scenario, inputs: configuration.inputRefs }, configurationAvailable: true, configurationStatus: 'available', unavailableInputReferences: 1,
    sources: frozen.checkpoint.sourceAssertions, sourceChecks: frozen.checkpoint.sourceReport, bound: frozen.checkpoint.bound, parameterProvenance: frozen.checkpoint.personStated });
});

test('a missing reusable configuration is explicit and does not withhold the job state', async () => {
  const { handler } = fixture({ jobs: { async get() { return { id: 'job_1', method: 'design.analytic', state: 'running', seed: 42, progress: { done: 1 } }; }, async configuration() { throw new Error('unavailable'); } } });
  const status = response();
  await handler(request('/internal/vcr/v1/simulate', { action: 'status', jobId: 'job_1' }), status);
  assert.equal(status.status, 200);
  assert.equal(status.json().data.state, 'running');
  assert.equal(status.json().data.request.configurationAvailable, false);
  assert.equal(status.json().data.request.configurationStatus, 'unavailable');
  assert.equal(status.json().data.request.job.scenario, null);
  assert.equal(status.json().data.request.job.seed, 42);
});

test('model-facing reproduction withholds matching rosters and nested record-selection rules', async () => {
  const identifier = 'SYNTHETIC_RESTRICTED_SUBJECT';
  const rule = { op: 'compare', column: 'USUBJID', comparator: 'eq', value: identifier };
  for (const [method, scenario] of [
    ['matching.extract', { subjects: [identifier], prefiltered: { selected: [identifier] } }],
    ['matching.evaluate', { criteria: [{ patient: identifier }] }],
    ['cohort.build', { rules: [{ name: 'Selected', rule }] }],
    ['comparator.stc', { model: { cohortRules: [{ rule }] } }],
    ['population.synthpop', { constraints: [rule] }],
    ['population.check', { criteria: [rule] }],
  ]) {
    let projected = 0, configurationReads = 0;
    const base = fixture();
    const boundary = base.vcr.service.forModel;
    base.vcr.service.forModel = async value => { projected++; return boundary(value); };
    base.vcr.jobs = { async get() { return { id: 'job_1', method, state: 'running', seed: 42, scenarioHash: 'frozen' }; },
      async configuration() { configurationReads++; return { scenario, inputRefs: [], unavailableInputs: 0 }; } };
    const handler = createVcrGatewayHandler(config, runtimeManager, { vcr: base.vcr });
    const status = response();
    await handler(request('/internal/vcr/v1/simulate', { action: 'status', jobId: 'job_1' }), status);
    assert.equal(status.status, 200, method);
    assert.equal(status.json().data.state, 'running');
    assert.equal(status.json().data.request.configurationStatus, 'withheld');
    assert.equal(status.json().data.request.job.scenario, null);
    assert.equal(status.json().data.request.job.seed, 42);
    assert.doesNotMatch(status.body, new RegExp(identifier));
    assert.equal(projected, 1);
    if (method.startsWith('matching.')) assert.equal(configurationReads, 0);
  }
});

test("simulate is start / status / cancel, and a job over budget says so plainly", async () => {
  const { calls, handler, vcr } = fixture({ store: { ...fixture().vcr.store, async trialScenarios() { return [DESIGN_A]; } } });
  void vcr;
  const started = response();
  await handler(request("/internal/vcr/v1/simulate", { action: "start", kind: "design_simulation", scenario: { design: { kind: "two_arm_fixed" } } }), started);
  assert.deepEqual(started.json().data, { action: "start", jobId: "job_1", state: "queued", progress: {},
    subject: { kind: "trial_scenario", id: "scn_a", version: 1, name: "A 2:1 固定设计" } }, "the one design the scenario fits is the one it is about, with the name a reply calls it by");
  assert.ok(calls.some((call) => call[0] === "enqueue" && call[1] === "design_simulation"));

  const status = response();
  await handler(request("/internal/vcr/v1/simulate", { action: "status", jobId: "job_1" }), status);
  assert.equal(status.json().data.state, "running");
  assert.deepEqual(status.json().data.progress, { done: 3, total: 10 });

  const missing = response();
  await handler(request("/internal/vcr/v1/simulate", { action: "status", jobId: "job_absent" }), missing);
  assert.equal(missing.json().code, "vcr_job_not_found");

  const overBudget = createVcrGatewayHandler(config, runtimeManager, {
    vcr: { ...fixture().vcr, store: { ...fixture().vcr.store, async trialScenarios() { return [DESIGN_A]; } },
      jobs: { async enqueue() { return { job: { id: "job_2", state: "awaiting_budget", progress: {} }, created: true }; } } },
  });
  const waiting = response();
  await overBudget(request("/internal/vcr/v1/simulate", { action: "start", kind: "design_simulation" }), waiting);
  assert.equal(waiting.json().data.awaitingBudget, true);
  assert.match(waiting.json().data.message, /预算/);
  assert.match(waiting.json().data.message, /不必等它/, "a run is told the job is not coming, so it does not wait or poll");

  // A job the queue took with a notice (a synthesis its budget may not hold) hands the notice to the run beside the job id.
  const risky = createVcrGatewayHandler(config, runtimeManager, {
    vcr: { ...fixture().vcr, store: { ...fixture().vcr.store, async trialScenarios() { return [DESIGN_A]; } },
      jobs: { async enqueue() { return { job: { id: "job_3", state: "queued", progress: {} }, created: true, notice: { code: "vcr_synthesis_may_not_finish", message: "可能在预算内完不成" } }; } } },
  });
  const noticed = response();
  await risky(request("/internal/vcr/v1/simulate", { action: "start", kind: "design_simulation" }), noticed);
  assert.equal(noticed.json().data.jobId, "job_3");
  assert.deepEqual(noticed.json().data.notice, { code: "vcr_synthesis_may_not_finish", message: "可能在预算内完不成" });
  assert.equal("notice" in waiting.json().data, false, "a job queued without one carries none");

  // The status of a job that waits for a person says the same: a run that asks again is not left to read a bare state.
  const polled = createVcrGatewayHandler(config, runtimeManager, {
    vcr: { ...fixture().vcr, jobs: { ...fixture().vcr.jobs, async get() { return { id: "job_2", state: "awaiting_budget", progress: {}, cpuSecondsUsed: 0, error: null }; } } },
  });
  const again = response();
  await polled(request("/internal/vcr/v1/simulate", { action: "status", jobId: "job_2" }), again);
  assert.equal(again.json().data.state, "awaiting_budget");
  assert.equal(again.json().data.awaitingBudget, true);
  assert.match(again.json().data.message, /只有研究者确认后才会继续/);
});

test("a design's computation names the trial scenario it is for: its result is filed under it, the programme is told the stage is taken, and the scenario's earlier versions are replaced", async () => {
  /** @type {any[]} */
  const queued = [];
  /** @type {any[]} */
  const noted = [];
  const jobs = {
    async enqueue(/** @type {any} */ input) { queued.push(input); return { job: { id: `job_${queued.length}`, kind: input.kind, state: "queued", progress: {} }, created: true }; },
    async get() { return null; }, async cancel() { return { job: { id: "job_x", state: "canceled" }, canceled: true }; },
  };
  const olderB = { ...DESIGN_B, id: "scn_b0", version: 1 };
  const orchestrator = { async noteRuntimeJob(/** @type {any} */ studyRow, /** @type {any} */ subject, /** @type {any} */ job) { noted.push([studyRow.id, subject, job.id]); } };
  const { handler } = fixture({ jobs, orchestrator, store: { ...fixture().vcr.store, async trialScenarios() { return [DESIGN_C, DESIGN_B, DESIGN_A, olderB]; } } });
  const start = async (/** @type {Record<string, any>} */ body) => { const res = response(); await handler(request("/internal/vcr/v1/simulate", { action: "start", ...body }), res); return res; };

  const analytic = await start({ kind: "design_analytic", subjectId: "scn_b", scenario: { design: { kind: "two_arm_fixed", allocation: 0.5 } } });
  assert.equal(analytic.status, 200, analytic.body);
  assert.deepEqual(analytic.json().data.subject, { kind: "trial_scenario", id: "scn_b", version: 2, name: "B 1:1 固定设计" });
  assert.match(queued[0].detail.sourceIdentity,/^[a-f0-9]{64}$/);
  assert.deepEqual({...queued[0].detail, sourceIdentity:undefined}, { sourceIdentity:undefined, subjectId: "scn_b", origin: "runtime", resultKind: "trial_scenario", node: "trial_scenario:scn_b@2", step: "trial",
    stage: "analytic", supersedes: ["scn_b0"], personStated:{schema:2,readable:false,paths:[],bindings:[]} }, "the subject, where the result lands, the stage it is, and the earlier version of the same design it replaces");
  assert.match(queued[0].idempotencyKey, /design_analytic:scn_b:/, "the same scenario asked for another design is another job");
  assert.deepEqual(noted[0].slice(0, 1), ["std_1"]);
  assert.equal(noted[0][1].node, "trial_scenario:scn_b@2");
  assert.equal(noted[0][2], "job_1");

  // the simulation of the same design is the next stage of the same result, not another result
  await start({ kind: "design_simulation", subjectId: "scn_b", scenario: { design: { kind: "two_arm_fixed", allocation: 0.5 } } });
  assert.equal(queued[1].detail.stage, "simulation");
  assert.equal(queued[1].detail.subjectId, "scn_b");
  // and the other designs are other subjects
  await start({ kind: "design_simulation", subjectId: "scn_a", scenario: {} });
  assert.equal(queued[2].detail.subjectId, "scn_a");
  assert.deepEqual(queued[2].detail.supersedes, []);
});

test("a computation that names no object is attached to the one design its scenario fits, and refused by name when it fits several or none", async () => {
  /** @type {any[]} */
  const queued = [];
  const jobs = {
    async enqueue(/** @type {any} */ input) { queued.push(input); return { job: { id: `job_${queued.length}`, kind: input.kind, state: "queued", progress: {} }, created: true }; },
    async get() { return null; }, async cancel() { return { job: { id: "job_x", state: "canceled" }, canceled: true }; },
  };
  const { handler } = fixture({ jobs, store: { ...fixture().vcr.store, async trialScenarios() { return [DESIGN_C, DESIGN_B, DESIGN_A]; } } });
  const start = async (/** @type {Record<string, any>} */ body) => { const res = response(); await handler(request("/internal/vcr/v1/simulate", { action: "start", ...body }), res); return res; };

  // 1:1 allocation with a fixed design is B and only B
  const fitsOne = await start({ kind: "design_simulation", scenario: { design: { kind: "two_arm_fixed", nTreat: 100, nControl: 100 }, endpoint: { type: "time_to_event" } } });
  assert.equal(fitsOne.status, 200, fitsOne.body);
  assert.equal(queued.at(-1).detail.subjectId, "scn_b");
  // 2:1 is A
  await start({ kind: "design_analytic", scenario: { design: { kind: "two_arm_fixed", allocation: 0.6667 } } });
  assert.equal(queued.at(-1).detail.subjectId, "scn_a");

  const before = queued.length;
  // a scenario that fits B and C equally well is not a choice the gateway makes
  const several = await start({ kind: "design_simulation", scenario: { design: { allocation: 0.5 } } });
  assert.equal(several.status, 400);
  assert.equal(several.json().code, "vcr_simulate_subject_required");
  for (const id of ["scn_b", "scn_c"]) assert.match(several.json().error, new RegExp(id), "the answer lists the designs the study holds");
  assert.match(several.json().error, /不替你选/);
  // a scenario that fits none names what the study holds
  const none = await start({ kind: "design_simulation", scenario: { design: { kind: "single_arm" } } });
  assert.equal(none.json().code, "vcr_simulate_subject_required");
  assert.match(none.json().error, /scn_a/);
  assert.equal(queued.length, before, "a refused computation never reaches the queue");

  // an id that is not one of the study's designs
  const stranger = await start({ kind: "design_simulation", subjectId: "scn_of_another_study", scenario: {} });
  assert.equal(stranger.status, 400);
  assert.equal(stranger.json().code, "vcr_simulate_subject_unknown");
  assert.match(stranger.json().error, /scn_a/);
  // a study with no design at all is told to write one first
  const empty = fixture({ jobs });
  const nothing = response();
  await empty.handler(request("/internal/vcr/v1/simulate", { action: "start", kind: "design_simulation", scenario: {} }), nothing);
  assert.equal(nothing.json().code, "vcr_simulate_subject_required");
  assert.match(nothing.json().error, /vcr_write what="trial_scenario"/);
});

test("every kind of object a computation can be for is named the same way; a computation that is not about an object is not asked for one", async () => {
  /** @type {any[]} */
  const queued = [];
  const jobs = {
    async enqueue(/** @type {any} */ input) { queued.push(input); return { job: { id: `job_${queued.length}`, kind: input.kind, state: "queued", progress: {} }, created: true }; },
    async get() { return null; }, async cancel() { return { job: { id: "job_x", state: "canceled" }, canceled: true }; },
  };
  const store = { ...fixture().vcr.store,
    async populations() { return [{ id: "pop_2", version: 2, kind: "scenario", name: "情景人群" }, { id: "pop_1", version: 1, kind: "scenario", name: "情景人群" }]; },
    async patientSets() { return [{ id: "pts_1", version: 1, name: "虚拟患者" }]; },
    async latestDesignGrid() { return { id: "grd_1", version: 1 }; } };
  const { handler } = fixture({ jobs, store });
  const start = async (/** @type {Record<string, any>} */ body) => { const res = response(); await handler(request("/internal/vcr/v1/simulate", { action: "start", ...body }), res); return res; };
  const expected = /** @type {Array<[string, string, string, string[]]>} */ ([
    ["generate_population", "pop_2", "population", ["pop_1"]],
    ["generate_patients", "pts_1", "patient_set", []],
    ["design_grid", "grd_1", "design_grid", []],
    ["weighted_cox_comparator", "cmp_1", "comparator", []],
  ]);
  for (const [kind, subject, resultKind, supersedes] of expected) {
    const res = await start({ kind, scenario: {}, inputs: kind === "weighted_cox_comparator" ? [{ kind: "snapshot", id: "snp_1" }] : [] });
    assert.equal(res.status, 200, `${kind}: ${res.body}`);
    assert.equal(queued.at(-1).detail.subjectId, subject, `${kind} is attached to the one object of its kind that is current`);
    assert.equal(queued.at(-1).detail.resultKind, resultKind);
    assert.deepEqual(queued.at(-1).detail.supersedes, supersedes);
  }
  // What a generated table is kept for — the next computation and the researcher's download: the queue stores it in the data plane.
  assert.deepEqual(queued.find((job) => job.kind === "generate_population").detail.keepTables, ["population"]);
  assert.deepEqual(queued.find((job) => job.kind === "generate_patients").detail.keepTables, ["virtual-patients"]);
  assert.equal(queued.find((job) => job.kind === "design_grid").detail.keepTables, undefined);
  // A literature population is not the scenario population: the job's kind has to be the population's.
  const literature = await start({ kind: "literature_population", scenario: {} });
  assert.equal(literature.json().code, "vcr_simulate_subject_required");
  // Evidence pooling and an accrual forecast are about no object of these five.
  const accrual = await start({ kind: "accrual_forecast", scenario: {} });
  assert.notEqual(accrual.json().code, "vcr_simulate_subject_required");
});

test("digitize hands a calibration to the digitizer for the token's own study and answers a receipt, a refusal, or a named error", async () => {
  /** @type {any[]} */
  const seen = [];
  let answer = /** @type {any} */ ({ id: "crv_" + "a".repeat(32), origin: "digitizer", createdAt: "2026-10-04T00:00:00.000Z", digitization: { statedBy: "run", curves: [] } });
  const curves = { async recordDigitization(/** @type {any} */ input) { seen.push(input); if (answer instanceof Error) throw answer; return answer; } };
  const { vcr } = fixture();
  const handler = createVcrGatewayHandler(config, runtimeManager, { vcr: { ...vcr, evidence: { curves } } });
  const body = { imageArtifactId: "sources/fig.png", calibration: { x: { min: 0, max: 48, unit: "months" }, y: { min: 0, max: 1, scale: "fraction" } },
    arms: [{ riskTable: [{ time: 0, atRisk: 100 }, { time: 24, atRisk: 50 }] }] };

  const ok = response();
  await handler(request("/internal/vcr/v1/digitize", body), ok);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json().data, { state: "digitized", receiptId: "crv_" + "a".repeat(32), origin: "digitizer", createdAt: "2026-10-04T00:00:00.000Z", digitization: { statedBy: "run", curves: [] } });
  // The token decides the study and the account; the body names neither, and the whole body is the digitizer's to close.
  assert.deepEqual(seen[0], { studyId: "std_1", principal: "u1", request: body });

  answer = { refused: { reason: "plot_area_ambiguous", message: "two plot areas", candidates: [{ left: 1, top: 2, right: 300, bottom: 400 }] } };
  const refused = response();
  await handler(request("/internal/vcr/v1/digitize", body), refused);
  assert.equal(refused.status, 200);
  assert.equal(refused.json().data.state, "refused");
  assert.equal(refused.json().data.reason, "plot_area_ambiguous");
  assert.deepEqual(refused.json().data.candidates, [{ left: 1, top: 2, right: 300, bottom: 400 }]);

  const named = async (/** @type {number} */ status, /** @type {string} */ code) => {
    answer = Object.assign(new Error("x"), { status, code, name: "HttpError" });
    const { HttpError } = await import("../src/security.mjs");
    answer = new HttpError(status, code, "x");
    const res = response();
    await handler(request("/internal/vcr/v1/digitize", body), res);
    return [res.status, res.json().code];
  };
  assert.deepEqual(await named(400, "vcr_curve_calibration_invalid"), [400, "vcr_curve_calibration_invalid"]);
  assert.deepEqual(await named(503, "vcr_curve_digitizer_unavailable"), [503, "vcr_curve_digitizer_unavailable"]);
  assert.deepEqual(await named(409, "vcr_curve_source_changed"), [409, "vcr_curve_source_changed"]);
  assert.deepEqual(await named(504, "vcr_intake_timeout"), [504, "vcr_intake_timeout"]);
  assert.deepEqual(await named(400, "something_else"), [400, "vcr_request_invalid"]);
});

test("digitize without a digitizer composed is a named 503, and its rate limit is its own", async () => {
  const { handler } = fixture();
  const res = response();
  await handler(request("/internal/vcr/v1/digitize", { imageArtifactId: "a.png" }), res);
  assert.equal(res.status, 503);
  assert.equal(res.json().code, "vcr_curve_digitizer_unavailable");
  assert.equal(VCR_GATEWAY_WINDOW_LIMITS.digitize, 12);
  let limited = null;
  for (let call = 0; call <= VCR_GATEWAY_WINDOW_LIMITS.digitize; call += 1) {
    const next = response();
    await handler(request("/internal/vcr/v1/digitize", { imageArtifactId: "a.png" }), next);
    if (next.status === 429) { limited = next.json().code; break; }
  }
  assert.equal(limited, "vcr_gateway_rate_limited");
});

test("the business switch relaxes ordinary VCR writes but retains digitization limits", async () => {
  let saved = 0;
  const storage = { async proposeFieldMap(target, input) {
    assert.deepEqual([target.id, target.userId, input.sourceId], [study.id, study.userId, "src_1"]);
    saved++;
    return { source: { id: input.sourceId } };
  } };
  const { vcr } = fixture({ dataPlaneSeam: storage });
  const handler = createVcrGatewayHandler({ ...config, businessRateLimitsEnabled: false }, runtimeManager, { vcr });
  const propose = async (columns, headers = undefined) => {
    const result = response();
    await handler(request("/internal/vcr/v1/write", { what: "field_map", data: { sourceId: "src_1", columns } }, headers), result);
    return result;
  };
  for (let i = 0; i <= VCR_GATEWAY_WINDOW_LIMITS.write; i++) {
    const result = response();
    await handler(request("/internal/vcr/v1/write", { what: "definition", data: { title: "Study" } }), result);
    assert.equal(result.status, 200, result.body);
    const proposal = await propose([{ column: "age" }]);
    assert.equal(proposal.status, 200, proposal.body);
    assert.deepEqual(proposal.json().data.ids, ["src_1"]);
  }
  const oversized = await propose(Array(501).fill({ column: "age" }));
  assert.deepEqual(oversized.json().data.ids, []);
  assert.ok(oversized.json().data.issues.some(issue => issue.field === "columns"));
  assert.equal((await propose([{ column: "age" }], { authorization: "Bearer invalid" })).status, 401);
  assert.equal(saved, VCR_GATEWAY_WINDOW_LIMITS.write + 1);
  let last;
  for (let i = 0; i <= VCR_GATEWAY_WINDOW_LIMITS.digitize; i++) {
    last = response();
    await handler(request("/internal/vcr/v1/digitize", { imageArtifactId: "a.png" }), last);
  }
  assert.equal(last.status, 429);
});

test("a study whose account the module is not open to answers vcr_disabled", async () => {
  const { vcr } = fixture();
  const handler = createVcrGatewayHandler(config, runtimeManager, { vcr: { ...vcr, service: { ...vcr.service, allows: () => false } } });
  const res = response();
  await handler(request("/internal/vcr/v1/read", { what: "study" }), res);
  assert.equal(res.json().code, "vcr_disabled");
});

test("calls are counted per study, per operation, and too many in a minute is a named 429", async () => {
  const { handler } = fixture();
  assert.equal(VCR_GATEWAY_WINDOW_LIMITS.write, 60);
  let limited = null;
  for (let call = 0; call <= VCR_GATEWAY_WINDOW_LIMITS.write; call += 1) {
    const res = response();
    await handler(request("/internal/vcr/v1/write", { what: "definition", data: {} }), res);
    if (res.status === 429) { limited = res.json().code; break; }
  }
  assert.equal(limited, "vcr_gateway_rate_limited");
});

test("the runtime's copy of the read and write vocabularies is the server's", async () => {
  const python = await readFile(new URL("../../../runtime/mcp/evimed-research/vcr_platform.py", import.meta.url), "utf8");
  /** @param {string} name */
  const tuple = (name) => {
    const match = new RegExp(`${name} = \\(([\\s\\S]*?)\\)`).exec(python);
    assert.ok(match, `${name} is not in vcr_platform.py; the scan did not run`);
    return [...match[1].matchAll(/"([a-z_]+)"/g)].map((entry) => entry[1]);
  };
  assert.deepEqual(tuple("READ_WHATS"), [...VCR_READ_WHATS]);
  assert.deepEqual(tuple("WRITE_WHATS"), [...VCR_WRITE_WHATS]);
});

test("the write path cannot be reached without a study, and an empty write says so", async () => {
  const result = await vcrRuntimeWrite({ store: {}, service: {}, orchestrator: null, study, what: "definition", items: null, data: null });
  assert.equal(result.ok, false);
  assert.equal(result.issues[0].code, "vcr_write_empty");
});

test('deferred publication cannot be requested while private forecasts and ordinary study writes remain usable', async () => {
  const { handler, vcr } = fixture();
  const saved = [];
  vcr.store.result = async (_studyId, id) => ({ id, version: 1, measures: [{ name: 'power', value: 0.8 }], counts: {} });
  vcr.store.registerForecast = async value => { saved.push(value); return { id: 'fct_private' }; };
  const res = response();
  await handler(request('/internal/vcr/v1/write', { what: 'forecast', items: [
    { kind: 'trial', resultId: 'res_1', public: true }, { kind: 'trial', resultId: 'res_1' },
  ] }), res);
  assert.equal(res.json().data.ids.length, 1);
  assert.equal(res.json().data.issues[0].field, 'public');
  assert.equal(saved.length, 1); assert.notEqual(saved[0].public, true);
  // The schedule of activities and the regulatory log were deferred here until 2026-10-10 (`vcrSchedule.test.mjs` holds them now).
  for (const what of ['recruitment_material_publication']) {
    const deferred = response(); await handler(request('/internal/vcr/v1/write', { what, items: [{}] }), deferred);
    assert.equal(deferred.status, 400); assert.equal(deferred.json().code, 'vcr_write_what_invalid');
  }
  const normal = response(); await handler(request('/internal/vcr/v1/write', { what: 'definition', items: [{ pico: { population: '二线 NSCLC' }, estimand: {} }] }), normal);
  assert.equal(normal.json().data.ids.length, 1);
});

test('patient-set requests resolve exactly one registered model version before saving', async () => {
  const { handler, vcr } = fixture();
  const saved = [];
  vcr.store.models = async () => [{ id: 'mdl_v1', name: 'Restricted model', version: '1' }, { id: 'mdl_v2', name: 'Restricted model', version: '2' }];
  vcr.store.savePatientSet = async input => { saved.push(input); return { id: 'patients' }; };
  const res = response();
  await handler(request('/internal/vcr/v1/write', { what: 'patient_set', items: [
    { modelId: 'mdl_v1', modelVersion: '99' }, { modelVersion: '1' }, { modelId: 'Restricted model' },
    { modelId: 'Restricted model', modelVersion: '2' },
  ] }), res);
  assert.equal(res.json().data.ids.length, 1);
  assert.equal(res.json().data.issues.length, 3);
  assert.equal(saved.length, 1); assert.equal(saved[0].modelId, 'mdl_v2'); assert.equal(saved[0].modelVersion, '2');
});

/** A complete assessment record as a run writes one. @param {Record<string, any>} [more] */
const assessmentItem = (more = {}) => ({
  key: "survival_projection", modelName: "reference-time-to-event", modelVersion: "1.0.0",
  questionOfInterest: "外部对照的生存基准能否用", contextOfUse: "生成对照臂的事件时间分布",
  influence: "medium", influenceJustification: "与文献对照一起使用", consequence: "high", consequenceJustification: "错判会让无效疗法进入关键试验",
  riskJustification: "后果为高", impact: "low", impactJustification: "做法已有讨论",
  technicalCriteria: ["重建曲线通过质控", { criterion: "校准斜率落在预设区间", rationale: "与风险相称" }], appropriateness: "覆盖终点",
  ...more,
});

test("a model assessment is written as the next version of its key, with the risk derived by the platform and never typed", async () => {
  const { calls, handler } = fixture();
  const res = response();
  await handler(request("/internal/vcr/v1/write", { what: "model_assessment", data: assessmentItem() }), res);
  const done = res.json().data;
  assert.deepEqual([done.ok, done.ids, done.issues], [true, ["mia_1"], []], JSON.stringify(done));
  assert.deepEqual(calls.find((call) => call[0] === "assessment"), ["assessment", "survival_projection", undefined, "medium"],
    "the gateway carries the two ratings and no risk; the store derives it (the integration suite holds that half)");

  // The risk is not a field: a run that types one is told, and nothing is written.
  const typed = response();
  await handler(request("/internal/vcr/v1/write", { what: "model_assessment", data: assessmentItem({ risk: "low" }) }), typed);
  assert.deepEqual([typed.json().data.ok, typed.json().data.issues.map((/** @type {any} */ issue) => [issue.field, issue.code])], [false, [["risk", "vcr_write_field_forbidden"]]]);
  // A rating outside the three words, a key that is not a token and a model with no name are each refused by name.
  const bad = response();
  await handler(request("/internal/vcr/v1/write", { what: "model_assessment", items: [
    assessmentItem({ influence: "severe" }), assessmentItem({ key: "Not A Key" }), assessmentItem({ modelName: undefined }),
    assessmentItem({ technicalCriteria: [{ rationale: "没有标准" }] }),
  ] }), bad);
  assert.deepEqual(bad.json().data.issues.map((/** @type {any} */ issue) => issue.field), ["influence", "key", "modelName", "technicalCriteria[0]"]);
  assert.equal(calls.filter((call) => call[0] === "assessment").length, 1, "none of the four refused items was written");
});

test("a half-filled assessment record is stored as it stands, with every gap named as a notice and a missing model named, never refused", async () => {
  const { calls, handler } = fixture();
  const res = response();
  await handler(request("/internal/vcr/v1/write", { what: "model_assessment", data: assessmentItem({
    modelName: "private-model", influenceJustification: undefined, technicalCriteria: undefined, appropriateness: undefined } ) }), res);
  const done = res.json().data;
  assert.deepEqual([done.ok, done.ids], [true, ["mia_1"]], "stored");
  assert.ok(calls.some((call) => call[0] === "assessment"));
  assert.ok(done.issues.some((/** @type {any} */ issue) => issue.code === "vcr_model_not_found" && issue.field === "modelName"), "the library does not hold it, and the run is told");
  assert.deepEqual(done.issues.filter((/** @type {any} */ issue) => issue.code === "vcr_model_assessment_incomplete").map((/** @type {any} */ issue) => issue.field).sort(),
    ["appropriateness", "influence", "technicalCriteria"], "each gap, by the field it is in");
});

test("the two model documents take a run's words by named section only; the platform's tables cannot be written over, and every other kind is unchanged", async () => {
  for (const kind of VCR_MODEL_DOCUMENT_KINDS) {
    const { calls, handler } = exportRunFixture({ kind });
    const prose = VCR_MODEL_DOCUMENT_SECTIONS[kind].prose;
    for (const section of prose) {
      const written = await writeReport(handler, { kind, section, template: "一段文字。" });
      assert.deepEqual([written.ok, written.ids], [true, ["exp_wanted"]], `${kind}/${section}`);
    }
    const refused = [];
    // A section that is the platform's own, one nobody has, and a body with no section at all.
    for (const data of [{ section: "appendices" }, { section: "assessment_table" }, {}]) refused.push(await writeReport(handler, { kind, template: "改写表格。", ...data }));
    for (const one of refused) {
      assert.deepEqual([one.ok, one.ids], [false, []], kind);
      assert.deepEqual(one.issues.map((/** @type {any} */ issue) => [issue.field, issue.code]), [["section", "vcr_report_section_invalid"]]);
      assert.ok(one.issues[0].message.includes(prose[0]), "and the sections that are a run's are named");
    }
    assert.equal(calls.filter((call) => call[0] === "updateExport").length, prose.length, "only the allowed sections reached the export");
  }
  // The other four documents keep one free-form body, section or not.
  for (const kind of VCR_EXPORT_KINDS.filter((entry) => !VCR_MODEL_DOCUMENT_KINDS.includes(entry))) {
    const { handler } = exportRunFixture({ kind });
    const written = await writeReport(handler, { kind, section: "任何一节", template: "方法与局限。" });
    assert.deepEqual([written.ok, written.ids], [true, ["exp_wanted"]], kind);
  }
});

test("the report of a model document is rendered against the model built for that document, with the plan's block in it", async () => {
  /** @type {any[]} */
  const asked = [];
  const { vcr, handler } = exportRunFixture({ kind: "model_analysis_plan" });
  vcr.service.reportModel = async (/** @type {any} */ target, /** @type {any} */ options) => {
    asked.push(options);
    return { study: target, modelAnalysis: { results: [{ measures: [{ name: "power", value: 0.8, simulated: false }] }] } };
  };
  const written = await writeReport(handler, { kind: "model_analysis_plan", section: "methods", template: "功效 {{n:modelAnalysis.results[0].measures[0].value|f1}}。" });
  assert.equal(written.ok, true, JSON.stringify(written));
  assert.deepEqual(asked, [{ kind: "model_analysis_plan" }], "the model is built for the export's kind, which the dispatch names");
});

test("a model written by a run keeps the notices its card earned: the run hears what the contract of its call shape still lacks", async () => {
  const { handler, vcr } = fixture();
  vcr.service.adoptModel = async () => ({ id: "mdl_9", issues: [
    { code: "interface_field_missing", field: "applicability.horizon", text: "事件历史 → 未来轨迹接口的模型卡缺「最长推演时间（数值与单位）」" },
  ] });
  const res = response();
  await handler(request("/internal/vcr/v1/write", { what: "model", data: { name: "event-model", card: { interfaceShape: "event_history_to_trajectories" } } }), res);
  const done = res.json().data;
  assert.deepEqual([done.ok, done.ids], [true, ["mdl_9"]], "the model is kept");
  assert.deepEqual(done.issues.map((/** @type {any} */ issue) => [issue.field, issue.code]), [["applicability.horizon", "vcr_model_card_incomplete"]]);
});

// ---------------------------------------------------------------------------
// The clinical fact write: what its optional links and metadata may and may not do
// ---------------------------------------------------------------------------

/**
 * A fact write against doubles: one patient document, the facts the ledger already holds for the study, and whatever
 * the store was asked to keep. The real ledger and plane are exercised by the integration suites.
 * @param {{ text: string, known?: any[] }} input
 */
function factWriter({ text, known = [] }) {
  /** @type {any[]} */
  const saved = [];
  const documents = { async runtimeRead(/** @type {any} */ _study, /** @type {{ subjectKey: string, documentId: string }} */ { subjectKey, documentId }) {
    return subjectKey === "P-1" && documentId === "doc_1" ? { id: "doc_1", text, visibleAt: null, subjectKey } : null;
  } };
  const matchStore = {
    async matchingFactsByIds(/** @type {string} */ _studyId, /** @type {string[]} */ ids) { return known.filter((fact) => ids.includes(fact.id)); },
    async saveFact(/** @type {{ fact: any }} */ { fact }) { saved.push(fact); return { id: `fct_${saved.length}` }; },
  };
  return { saved, write: (/** @type {Record<string, any>} */ item) => vcrRuntimeWrite({ study, store: {}, service: {}, orchestrator: null, what: "fact", items: [item], documents, matchStore }) };
}
const PATIENT = { schema: 1, assertion: "affirmed", experiencer: "patient" };

test("a copiedFrom link is honoured only for a copy of the same variable at the same instant; any other is its own event, with a warning (E-07)", async () => {
  const text = "2026-08-01 多西他赛治疗。2026-09-25 多西他赛治疗。";
  const original = { id: "fct_orig", subjectKey: "P-1", variable: "docetaxel", polarity: "affirmed", occurredAt: "2026-08-01T00:00:00.000Z", clinical: { ...PATIENT, medication: { state: "administered" } } };
  const other = { ...original, id: "fct_other", variable: "paclitaxel" };
  /** @param {string} quote @param {string} occurredAt @param {string} copiedFrom */
  const copy = (quote, occurredAt, copiedFrom) => ({ subjectKey: "P-1", documentId: "doc_1", variable: "docetaxel", surface: "多西他赛", quote, occurredAt,
    clinical: { ...PATIENT, medication: { state: "administered" }, copiedFrom } });
  const washout = { id: "washout", kind: "exclusion", requirement: { op: "elapsed_since", variable: "docetaxel", days: 28 } };
  const asOf = Date.parse("2026-10-01T00:00:00Z");

  // The probe of the review: a genuine administration on 09-25 flagged as a copy of the 08-01 one.
  const probe = factWriter({ text, known: [original, other] });
  const flagged = await probe.write(copy("2026-09-25 多西他赛治疗", "2026-09-25", "fct_orig"));
  assert.equal(flagged.ok, true, "the fact is kept, not rejected");
  assert.deepEqual(flagged.issues, []);
  assert.equal(probe.saved[0].clinical.copiedFrom, undefined, "it is stored as its own event");
  assert.deepEqual(flagged.results[0].warnings.map((/** @type {any} */ warning) => [warning.field, warning.code]), [["clinical.copiedFrom", "clinical_copied_from_other_date"]]);
  assert.equal(evaluateCriterion(washout, { facts: [original, probe.saved[0]], asOf }).state, PENDING_RECHECK,
    "six days after the 09-25 administration the washout is still running; the link no longer hides it");

  // Another variable is not a copy either.
  const wrongVariable = factWriter({ text, known: [original, other] });
  const crossed = await wrongVariable.write(copy("2026-09-25 多西他赛治疗", "2026-09-25", "fct_other"));
  assert.equal(crossed.ok, true);
  assert.equal(wrongVariable.saved[0].clinical.copiedFrom, undefined);
  assert.equal(crossed.results[0].warnings[0].code, "clinical_copied_from_other_variable");

  // A copy that keeps the original's variable and instant keeps the link, in whichever form the instant is written.
  for (const occurredAt of ["2026-08-01", "2026-08-01T00:00:00Z", "2026-08-01T08:00:00+08:00"]) {
    const honest = factWriter({ text, known: [original] });
    const kept = await honest.write(copy("2026-08-01 多西他赛治疗", occurredAt, "fct_orig"));
    assert.equal(kept.ok, true, occurredAt);
    assert.equal(honest.saved[0].clinical.copiedFrom, "fct_orig", occurredAt);
    assert.equal(kept.results[0].warnings, undefined, occurredAt);
  }
  // A copy carried forward into a later record has no date of its own either: the date its record\'s header gives it is the record\'s, not the
  // event\'s, so it is not compared with the original\'s and the link stands (owner ruling 2026-11-02).
  const forward = "Record date: 2026-09-25\n多西他赛治疗。";
  const header = { ...original, occurredAt: "2026-08-01T00:00:00.000Z", source: { dateBasis: "record_header" } };
  const carried = factWriter({ text: forward, known: [header] });
  const kept = await carried.write({ subjectKey: "P-1", documentId: "doc_1", variable: "docetaxel", surface: "多西他赛", quote: "多西他赛治疗。", clinical: { ...PATIENT, medication: { state: "administered" }, copiedFrom: "fct_orig" } });
  assert.deepEqual([kept.ok, carried.saved[0].occurredAt, carried.saved[0].source.dateBasis, carried.saved[0].clinical.copiedFrom, kept.results[0].warnings], [true, "2026-09-25", "record_header", "fct_orig", undefined]);
  // The same copy, when the original had a date of its own, is still a different instant.
  const ownDate = factWriter({ text: forward, known: [original] });
  const flaggedForward = await ownDate.write({ subjectKey: "P-1", documentId: "doc_1", variable: "docetaxel", surface: "多西他赛", quote: "多西他赛治疗。", clinical: { ...PATIENT, medication: { state: "administered" }, copiedFrom: "fct_orig" } });
  assert.deepEqual([ownDate.saved[0].clinical.copiedFrom, flaggedForward.results[0].warnings[0].code], [undefined, "clinical_copied_from_other_date"]);
  // The fence is as before: a link to a fact that is not this patient's is refused whole.
  const foreign = factWriter({ text, known: [{ ...original, subjectKey: "P-2" }] });
  const refused = await foreign.write(copy("2026-08-01 多西他赛治疗", "2026-08-01", "fct_orig"));
  assert.equal(refused.ok, false);
  assert.equal(foreign.saved.length, 0);
});

test("P1-3 a value written as a numeric string is held to the quotation like a number, and kept as the number it was checked as", async () => {
  const text = "2026-09-01 HbA1c 8.5%。";
  const quote = "HbA1c 8.5%";
  const start = text.indexOf(quote);
  /** @param {string | number} value @param {Record<string, any>} [over] */
  const fact = (value, over = {}) => ({ subjectKey: "P-1", documentId: "doc_1", variable: "hba1c", value, unit: "%", surface: "HbA1c", quote, start, end: start + quote.length, ...over });
  // The probe of the review: the number the record never printed, as a string, was kept; as a number it was refused.
  for (const value of ["9.9", " 9.9 ", 9.9]) {
    const wrong = factWriter({ text });
    const refused = await wrong.write(fact(value));
    assert.equal(refused.ok, false, JSON.stringify(value));
    assert.equal(wrong.saved.length, 0, JSON.stringify(value));
    assert.equal(refused.issues[0].code, "vcr_evidence_unverified");
    assert.match(refused.issues[0].message, /value_not_in_span/);
  }
  // The number the record printed is kept, as a number, whether it came as a string or not.
  for (const value of ["8.5", 8.5]) {
    const right = factWriter({ text });
    const kept = await right.write(fact(value));
    assert.equal(kept.ok, true, JSON.stringify(kept.issues));
    assert.strictEqual(right.saved[0].value, 8.5, `${JSON.stringify(value)} is stored as the number`);
  }
  // A value with a word in it is text: nothing to hold to the numerals of the quotation, and nothing the evaluator reads as a number.
  const word = factWriter({ text });
  assert.equal((await word.write(fact("阳性", { unit: undefined }))).ok, true);
  assert.strictEqual(word.saved[0].value, "阳性");
});

test("a defect in the metadata no verdict reads costs that metadata, never the quote-verified fact; the metadata a verdict reads is still refused (E-18)", async () => {
  const text = "2026-09-01 血肌酐 1.1 mg/dL。";
  const quote = "2026-09-01 血肌酐 1.1 mg/dL";
  const start = text.indexOf(quote);
  /** @param {Record<string, any>} clinical */
  const fact = (clinical) => ({ subjectKey: "P-1", documentId: "doc_1", variable: "creatinine", value: 1.1, unit: "mg/dL", surface: "血肌酐", quote, start, end: start + quote.length,
    occurredAt: "2026-09-01", clinical: { ...PATIENT, ...clinical } });
  const codes = (/** @type {any} */ result) => (result.results?.[0]?.warnings ?? []).map((/** @type {any} */ warning) => [warning.field, warning.code]);

  // A section range that does not cover the evidence, as the write used to refuse.
  const section = factWriter({ text });
  const badSection = await section.write(fact({ section: { name: "检验", start: 0, end: 4 } }));
  assert.equal(badSection.ok, true, JSON.stringify(badSection.issues));
  assert.deepEqual(badSection.issues, []);
  assert.equal(section.saved.length, 1);
  assert.equal(section.saved[0].clinical.section, undefined, "the part that failed is not kept");
  assert.equal(section.saved[0].clinical.assertion, "affirmed", "the rest of the block is");
  assert.deepEqual(codes(badSection), [["clinical.section", "clinical_section_not_kept"]]);
  assert.match(badSection.results[0].warnings[0].message, /不需要重写/, "the run is told the fact is saved and need not be written again");

  // A section range that does cover it is kept, untouched.
  const goodSection = factWriter({ text });
  const covered = await goodSection.write(fact({ section: { name: "检验", start: 0, end: text.length } }));
  assert.equal(covered.results[0].warnings, undefined);
  assert.equal(goodSection.saved[0].clinical.section.name, "检验");

  // A terminology binding the model may not state (only model_inferred is its to write), a malformed one that used to throw, and a specialty with a number.
  const coding = factWriter({ text });
  const stated = await coding.write(fact({ coding: [{ system: "LOINC", edition: "2.77", method: "exact", basis: "dictionary_stated", reference: "r1" }] }));
  assert.equal(stated.ok, true);
  assert.equal(coding.saved[0].clinical.coding, undefined);
  assert.deepEqual(codes(stated), [["clinical.coding", "clinical_coding_not_kept"]]);
  const shapeless = factWriter({ text });
  const notAList = await shapeless.write(fact({ coding: "LOINC" }));
  assert.equal(notAList.ok, true, "a coding that is not a list is dropped like any other defective one, not a crash");
  assert.deepEqual(codes(notAList), [["clinical.coding", "clinical_coding_not_kept"]]);
  const specialty = factWriter({ text });
  const numeric = await specialty.write(fact({ specialty: { stage: 3 } }));
  assert.equal(numeric.ok, true);
  assert.equal(specialty.saved[0].clinical.specialty, undefined);
  assert.deepEqual(codes(numeric), [["clinical.specialty", "clinical_specialty_not_kept"]]);

  // A valid model-modelled terminology binding is kept.
  const fine = factWriter({ text });
  const kept = await fine.write(fact({ coding: [{ system: "LOINC", edition: "2.77", method: "model", basis: "model_inferred", reference: "r1" }] }));
  assert.equal(kept.results[0].warnings, undefined);
  assert.equal(fine.saved[0].clinical.coding.length, 1);

  // Relations: the entry that cannot be read goes, the one that can stays.
  const relations = factWriter({ text });
  const mixed = await relations.write(fact({ relations: [{ type: "caused_by", state: "unresolved", quote: "q" }, { type: "same_event", state: "unresolved", quote: "q" }] }));
  assert.equal(mixed.ok, true);
  assert.deepEqual(relations.saved[0].clinical.relations.map((/** @type {any} */ relation) => relation.type), ["same_event"]);
  assert.deepEqual(codes(mixed), [["clinical.relations[0]", "clinical_relations_not_kept"]]);

  // The platform assigns the locator from the verified quote, so one the model typed badly is not a reason to refuse.
  const located = factWriter({ text });
  const typed = await located.write(fact({ locator: { kind: "pdf", page: 0 } }));
  assert.equal(typed.ok, true);
  assert.deepEqual([located.saved[0].clinical.locator.kind, located.saved[0].clinical.locator.start], ["text", start]);

  // What a verdict reads stays refused when malformed: a fact stored without it would mean something else.
  for (const defect of [
    { medication: { state: "given" } }, { laboratory: { originalValue: "1.1" } }, { assertion: "denied" }, { temporality: "future" },
    { eventId: "visit:1" }, { occurredInterval: { start: "2026-09-02", end: "2026-09-01" } },
  ]) {
    const refused = factWriter({ text });
    const result = await refused.write(fact(defect));
    assert.equal(result.ok, false, JSON.stringify(defect));
    assert.equal(refused.saved.length, 0, JSON.stringify(defect));
    assert.equal(result.issues[0].field, "clinical", JSON.stringify(defect));
  }
});
test('native model calculations require the exact immutable string model version',async()=>{
 const base=fixture();const seen=[];
 base.vcr.service.modelScenario=async(_user,_id,_kind,scenario)=>scenario;base.vcr.service.modelExecution=async(_user,_study,id,kind,scenario)=>{seen.push({id,kind,scenario});return{id,version:'1.0.0'};};
 base.vcr.store.trialScenarios=async()=>[DESIGN_A];
 const handler=createVcrGatewayHandler(config,runtimeManager,{vcr:base.vcr});
 const body=projectResearchInvocation('virtual_trial_start',{method:'design.simulate',scenario:{design:{kind:'two_arm_fixed'}},modelId:'mdl_source',modelVersion:'1.0.0'}, {jobMethods:VCR_JOB_METHODS,methods:VCR_ENGINE_METHODS}).body;
 const success=response();await handler(request('/internal/vcr/v1/simulate',body),success);assert.equal(success.status,200);assert.equal(seen.length,1);
 const stale=response();await handler(request('/internal/vcr/v1/simulate',{...body,modelVersion:'1.0.1'}),stale);assert.equal(stale.status,409);assert.equal(stale.json().code,'vcr_model_version_changed');
 const invalid=response();await handler(request('/internal/vcr/v1/simulate',{...body,modelVersion:1}),invalid);assert.equal(invalid.status,400);
});

// ---------------------------------------------------------------------------
// A write refused on its shape creates nothing: no hidden task study for a probe of the syntax
// ---------------------------------------------------------------------------

/** A native call: the proof resolves to a conversation of the study's project that the study does not yet own, so a scope would be made. */
function nativeProbe() {
  /** @type {any[]} */
  const scopes = [];
  const made = fixture();
  made.vcr.store.taskContext = async (/** @type {any} */ origin, /** @type {any} */ options) => { scopes.push([origin.rootSessionId, options]); return { id: "std_task", userId: "u1", projectId: "prj_1", scope: "conversation", purpose: "task", conversationSessionId: origin.rootSessionId }; };
  const handler = createVcrGatewayHandler(config, runtimeManager, { vcr: made.vcr,
    resolveInvocation: async () => ({ userId: "u1", projectId: "prj_1", runId: "run_1", rootSessionId: "sess_1", callId: "call_1" }) });
  /** @param {string} operation @param {Record<string, any>} body */
  const call = async (operation, body) => {
    const res = response();
    await handler(request(`/internal/vcr/v1/${operation}`, body, { authorization: "Bearer token", "x-evimed-execution-context": "{}" }), res);
    return res;
  };
  return { scopes, call };
}

test("a conversation's judging job: the deployment sizes the clause stage, and a collection named alone is the one in force", async () => {
  /** @type {any[]} */
  const asked = [];
  const matchJudge = { async start(/** @type {any} */ _study, /** @type {any} */ selection) { asked.push(selection); return { action: "start", kind: "match_judge", state: "queued", jobId: "job_7", direction: "patient_to_trial" }; } };
  const REVISION = "a".repeat(64);
  const evidence = { collectionRevision: (/** @type {string} */ id) => (id === "trec2021" ? REVISION : null) };
  const { handler } = fixture({ matchJudge, evidence });
  const start = async (/** @type {Record<string, any>} */ selection) => { const res = response(); await handler(request("/internal/vcr/v1/simulate", { action: "start", kind: "match_judge", selection: { subjectKey: "P-1", registryIds: ["NCT00000001"], ...selection } }), res); return res; };
  for (const [given, sent] of [[{ topK: "all" }, 20], [{ topK: 500 }, 20], [{ topK: 3 }, 3], [{ topK: 0 }, 0], [{}, undefined]]) {
    assert.equal((await start(given)).status, 200);
    assert.equal(asked.at(-1).topK, sent, JSON.stringify(given));
  }
  assert.equal((await start({ collection: "trec2021" })).status, 200);
  assert.deepEqual([asked.at(-1).collection, asked.at(-1).collectionRevision], ["trec2021", REVISION]);
  assert.equal((await start({ collection: "trec2021", collectionRevision: "b".repeat(64) })).status, 200);
  assert.equal(asked.at(-1).collectionRevision, "b".repeat(64), "a revision named is the one that was read");
  const unknown = await start({ collection: "nothing" });
  assert.equal(asked.at(-1).collection === "nothing" && asked.at(-1).collectionRevision, undefined, "no revision is invented");
  assert.equal(unknown.status, 200);
});

test("a protocol needs only its words: clause text is enough, a pasted text is numbered by code, and the grammar stays for table screening", async () => {
  const made = fixture();
  /** @type {any[]} */
  const saved = [];
  made.vcr.store.saveProtocolVersion = async (input) => { saved.push(input); return { id: "prt_1", version: saved.length, criteria: input.criteria }; };
  const write = async (/** @type {Record<string, any>} */ data) => {
    const res = response();
    await made.handler(request("/internal/vcr/v1/write", { what: "protocol", data }), res);
    return res.json().data;
  };
  // Clause text alone: the text is what is asked of the model, in the grammar's own shape for a question only language can answer.
  const clauses = await write({ title: "t", criteria: [{ kind: "inclusion", sourceText: "Age >= 18 years" }, { kind: "exclusion", sourceText: "Pregnancy" }] });
  assert.equal(clauses.ok, true, JSON.stringify(clauses.issues));
  assert.deepEqual(saved.at(-1).criteria.map((/** @type {any} */ row) => [row.kind, row.sourceText, row.requirement.op]), [["inclusion", "Age >= 18 years", "language"], ["exclusion", "Pregnancy", "not"]]);
  assert.equal(saved.at(-1).criteria[0].requirement.text, "Age >= 18 years");
  assert.deepEqual(saved.at(-1).criteria[1].requirement.operand, { op: "language", text: "Pregnancy" }, "an exclusion's text is written as stated and stored as its negation, like any other");
  // A pasted protocol: the segmenter's clauses, on their own sides, words whole, each knowing where it stood.
  const text = "Inclusion Criteria:\n1. ECOG 0, 1, or 2.\n2. Adenocarcinoma, or\n3. Squamous cell carcinoma\nExclusion Criteria:\n- Pregnancy";
  const pasted = await write({ title: "EV-201", protocolText: text });
  assert.equal(pasted.ok, true, JSON.stringify(pasted.issues));
  const rows = saved.at(-1).criteria;
  assert.deepEqual(rows.map((/** @type {any} */ row) => [row.kind, row.sourceText]), [["inclusion", "ECOG 0, 1, or 2."], ["inclusion", "Adenocarcinoma, or 3. Squamous cell carcinoma"], ["exclusion", "Pregnancy"]]);
  assert.equal(text.slice(rows[0].sourceLocator.start, rows[0].sourceLocator.end), "ECOG 0, 1, or 2.");
  assert.equal(saved.at(-1).title, "EV-201");
  assert.equal(saved.at(-1).protocolText, undefined);
  assert.deepEqual(pasted.results?.find((/** @type {any} */ row) => row.clauses)?.clauses, { inclusion: 2, exclusion: 1, noSection: 0 });
  // A line that names no section is a requirement as written, and the answer says so for the run to look again.
  const none = await write({ protocolText: "Adults with asthma\n\nNo prior biologics" });
  assert.deepEqual(saved.at(-1).criteria.map((/** @type {any} */ row) => row.kind), ['unclassified','unclassified']);
  const said = none.results?.find((/** @type {any} */ row) => row.clauses);
  assert.deepEqual(said.clauses, { inclusion: 0, exclusion: 0, noSection: 2 });
  assert.match(said.note, /没有写明/);
  // A clause longer than a language node holds keeps all its words in the source text.
  const long = "x".repeat(6000);
  const longWrite = await write({ criteria: [{ kind: "inclusion", sourceText: long }] });
  assert.equal(longWrite.ok, true, JSON.stringify(longWrite.issues));
  assert.equal(saved.at(-1).criteria[0].sourceText, long);
  assert.equal(saved.at(-1).criteria[0].requirement.text.length, 4000);
  // What cannot be read is named and nothing is written: no words, both forms at once, a text with no clause in it.
  const before = saved.length;
  for (const [data, field] of [
    [{ criteria: [{ kind: "inclusion", requirement: { op: "present", variable: "nsclc" } }] }, "criteria[0].sourceText"],
    [{ criteria: [{ kind: "inclusion", sourceText: "   " }] }, "criteria[0].sourceText"],
    [{ protocolText: "x", criteria: [{ kind: "inclusion", sourceText: "y" }] }, "protocolText"],
    [{ protocolText: "Inclusion Criteria:\n\nExclusion Criteria:" }, "protocolText"],
    [{ protocolText: 5 }, "protocolText"],
  ]) {
    const refused = await write(/** @type {any} */ (data));
    assert.equal(refused.ok, false, JSON.stringify(data));
    assert.equal(refused.issues[0].field, field, JSON.stringify(data));
  }
  assert.equal(saved.length, before);
  // The grammar is kept where a table is screened, with the words beside it.
  const typed = await write({ criteria: [{ kind: "inclusion", sourceText: "Age >= 18", requirement: { op: "compare", variable: "age", comparator: "gte", value: 18, unit: "year" } }] });
  assert.equal(typed.ok, true);
  assert.equal(saved.at(-1).criteria[0].requirement.op, "compare");
});

test("whole language clauses survive the gateway and ambiguous language keys are refused", async () => {
  const made = fixture();
  const saved = [];
  made.vcr.store.saveProtocolVersion = async (input) => { saved.push(input.criteria[0]); return { id: "prt_1", version: 1, criteria: input.criteria }; };
  const write = async (criterion) => {
    const res = response();
    await made.handler(request("/internal/vcr/v1/write", { what: "protocol", data: { title: "t", criteria: [criterion] } }), res);
    return res.json().data;
  };
  for (const text of ["a".repeat(500), "a".repeat(4000), "🧬".repeat(4000)]) {
    const sourceText = text;
    const result = await write({ kind: "inclusion", sourceText, requirement: { op: "language", text } });
    assert.equal(result.ok, true);
    assert.equal(saved.at(-1).sourceText, sourceText);
    assert.equal(saved.at(-1).requirement.text, text);
  }
  const tooLong = "🧬".repeat(4001);
  assert.equal((await write({ kind: "inclusion", sourceText: tooLong, requirement: { op: "language", text: tooLong } })).ok, false);
  const clause = ` ${"🧬".repeat(3998)} `;
  assert.equal((await write({ kind: "inclusion", sourceText: clause, requirement: { op: "present", variable: "diagnosis" },
    applicability: { op: "language", key: "applies", text: clause } })).ok, true);
  assert.equal(saved.at(-1).sourceText, clause);
  assert.equal(saved.at(-1).applicability.text, clause);
  for (const [requirement, applicability] of [
    [{ op: "language", key: "same", text: "one" }, { op: "language", key: "same", text: "one" }],
    [{ op: "all", operands: [{ op: "language", key: "same", text: "one" }, { op: "language", key: "same", text: "two" }] }, undefined],
    [{ op: "language", text: "one" }, { op: "language", text: "two" }],
  ]) {
    assert.equal((await write({ kind: "inclusion", sourceText: "one", requirement, applicability })).ok, false);
  }
  assert.equal(saved.length, 4);
});

test("protocol writes reject cross-criterion key collisions as a whole set", async () => {
  const made = fixture({});
  const criterion = (text) => ({ kind: "inclusion", sourceText: text, requirement: { op: "language", key: "shared", text } });
  const call = async (body) => { const res = response(); await made.handler(request("/internal/vcr/v1/write", body), res); return res.json().data; };
  const conflicting = [criterion("First condition."), criterion("Second condition.")];
  for (const body of [
    { what: "protocol", data: { title: "t", criteria: conflicting } },
    { what: "criteria", items: conflicting },
  ]) {
    const result = await call(body);
    assert.equal(result.ok, false);
    assert.equal(result.ids.length, 0);
    assert.ok(result.issues.some(issue => issue.code === "vcr_criterion_malformed"));
  }
  const same = [criterion("First condition."), criterion("First condition.")];
  assert.equal((await call({ what: "protocol", data: { title: "t", criteria: same } })).ok, true);
});

test("a write that will be refused on its shape alone opens no scope; one that can be written still does", async () => {
  const probe = nativeProbe();
  const criterion = { kind: "inclusion", criterionType: "demographic", sourceText: "Age >= 18", requirement: { op: "compare", variable: "age", comparator: "gte", value: 18, unit: "year" } };
  for (const body of [
    { what: "trial_scenario", data: { label: "x", notAField: 1 } },
    { what: "history", data: { snapshotId: "a".repeat(64), mappings: [], bogus: true } },
    { what: "trial_benchmark", data: { unknown: 1 } },
    { what: "forecast_design", items: [{ predictionId: "p", extra: 1 }, "not an object"] },
    { what: "fact", items: [{ subjectKey: "P-1", engineOutput: 1 }] },
    { what: "protocol", data: { title: "t", criteria: [{ ...criterion, requirement: { op: "compare", variable: "age", comparator: "ge", value: 18 } }] } },
    { what: "criteria", items: [{ ...criterion, kind: "maybe" }] },
    { what: "criteria", data: { criteria: [] } },
  ]) {
    const res = await probe.call("write", body);
    assert.equal(res.status, 200, JSON.stringify(body));
    const data = res.json().data;
    assert.equal(data.ok, false, JSON.stringify(body));
    assert.deepEqual(data.ids, [], JSON.stringify(body));
    assert.ok(data.issues.length >= 1, `the refusal is named: ${JSON.stringify(body)}`);
  }
  // The refusals are the writers' own words: the closed list names the field it refused.
  const named = (await probe.call("write", { what: "trial_scenario", data: { label: "x", notAField: 1 } })).json().data.issues[0];
  assert.deepEqual([named.field, named.code], ["notAField", "vcr_write_field_forbidden"]);
  const grammar = (await probe.call("write", { what: "protocol", data: { criteria: [{ ...criterion, requirement: { op: "compare", variable: "age", comparator: "ge", value: 18 } }] } })).json().data.issues[0];
  assert.deepEqual([grammar.field, grammar.code], ["criteria[0].requirement", "vcr_criterion_malformed"]);
  // A data intake is one typed action: an unknown action, a field of another action, or a list is refused with its status, and nothing is opened.
  for (const body of [
    { what: "data_intake", data: { action: "teleport", sourceId: "src_1" } },
    { what: "data_intake", data: { action: "confirm_map", sourceId: "src_1", hash: "h", columns: [] } },
    { what: "data_intake", data: { action: "constructor", sourceId: "src_1" } },
    { what: "data_intake", data: {} },
    { what: "data_intake", items: [{ action: "freeze", sourceId: "src_1", hash: "h" }] },
  ]) {
    const res = await probe.call("write", body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match(res.json().code, /^vcr_(intake|write)_payload_invalid$/);
  }
  // A simulation that cannot be started on its shape opens none either.
  const refusedStart = await probe.call("simulate", { action: "start", kind: "not_a_kind" });
  assert.equal(refusedStart.status, 400);
  assert.deepEqual(probe.scopes, [], "none of the refused calls opened a hidden task");

  // Controls: a write with an item that can be written reaches the writer, and so the scope.
  const mixed = await probe.call("write", { what: "trial_scenario", items: [{ label: "x", notAField: 1 }, { label: "y", design: { kind: "two_arm_fixed" } }] });
  assert.equal(mixed.status, 200, mixed.body);
  assert.equal(probe.scopes.length, 1, "a batch with one writable item is written, so it has its scope");
  assert.ok(mixed.json().data.issues.some((/** @type {any} */ found) => found.index === 0 && found.code === "vcr_write_field_forbidden"), "and the refused item is still named");
});

// ---------------------------------------------------------------------------
// F3 (VCR remediation 2026-11-01): the answer to a call made in a conversation carries the entry to the page that holds what it
// produced, built by the server; the programme's quiet runs get none.
// ---------------------------------------------------------------------------

/** A native call from a conversation, on a deployment with (or without) a public address. @param {string} [publicUrl] */
function conversationCalls(publicUrl) {
  const made = fixture();
  made.vcr.store.taskContext = async (/** @type {any} */ origin) => ({ id: "std_task", userId: "u1", projectId: "prj_1", scope: "conversation", purpose: "task", conversationSessionId: origin.rootSessionId });
  made.vcr.patientContext = async () => ({ ok: true, subjectKey: "P-1", documentId: "doc_1" });
  made.vcr.jobs.get = async (/** @type {string} */ _studyId, /** @type {string} */ id) => id === "job_1"
    ? { id: "job_1", kind: "design_simulation", state: "running", progress: { done: 3, total: 10 }, cpuSecondsUsed: 4, error: null } : null;
  const handler = createVcrGatewayHandler({ ...config, ...(publicUrl === undefined ? {} : { publicUrl }) }, runtimeManager, { vcr: made.vcr,
    resolveInvocation: async () => ({ userId: "u1", projectId: "prj_1", runId: "run_1", rootSessionId: "sess_1", callId: "call_1" }) });
  /** @param {string} operation @param {Record<string, any>} body */
  const call = async (operation, body) => {
    const res = response();
    await handler(request(`/internal/vcr/v1/${operation}`, body, { authorization: "Bearer token", "x-evimed-execution-context": "{}" }), res);
    return res;
  };
  return { call, made };
}

test("a conversation's matching write and a job's status carry the entry to the page that holds them; the address is the server's", async () => {
  const { call } = conversationCalls("https://evimed.example");
  const write = await call("write", { what: "patient_context", data: { messageSeq: 1 } });
  assert.equal(write.status, 200);
  assert.deepEqual(write.json().data.resultEntry, { studyId: "std_task", tab: "matching", label: "在“匹配”页查看", object: "P-1", url: "https://evimed.example/app/virtual-research/std_task/matching?object=P-1" });
  const status = await call("simulate", { action: "status", jobId: "job_1" });
  assert.equal(status.status, 200);
  assert.equal(status.json().data.state, "running");
  assert.deepEqual(status.json().data.resultEntry, { studyId: "std_task", tab: "trial", label: "在“试验”页查看", url: "https://evimed.example/app/virtual-research/std_task/trial" });
});

test("a deployment with no public address still names the page; and a write that wrote nothing has no entry", async () => {
  const { call, made } = conversationCalls();
  const write = await call("write", { what: "patient_context", data: { messageSeq: 1 } });
  assert.deepEqual(write.json().data.resultEntry, { studyId: "std_task", tab: "matching", label: "在“匹配”页查看", object: "P-1" });
  made.vcr.patientContext = async () => ({ ok: false, issues: [{ code: "vcr_patient_context_invalid" }] });
  const refused = await call("write", { what: "patient_context", data: { messageSeq: 2 } });
  assert.equal(refused.json().data.resultEntry, undefined);
});

test("the programme's quiet run is given no entry: nobody reads its reply", async () => {
  const { handler } = fixture();
  const status = response();
  await handler(request("/internal/vcr/v1/simulate", { action: "status", jobId: "job_1" }), status);
  assert.equal(status.status, 200);
  assert.equal(status.json().data.jobId, "job_1");
  assert.equal(status.json().data.resultEntry, undefined);
});

test("D7: a run asks for a result record by the result's id and is told where the export is; it cannot write the record's words", async () => {
  /** @type {any[]} */ const asked = [];
  const orchestrator = { async requestExport(/** @type {any} */ user, /** @type {any} */ target, /** @type {string} */ kind, /** @type {any} */ options) {
    asked.push({ user, target: target.id, kind, options });
    if (options.resultId === "res_nobody") throw new HttpError(404, "vcr_result_not_found", "这条结果不在这个研究里。");
    return { export: { id: "exp_9", kind, state: "ready" } };
  } };
  const written = await vcrRuntimeWrite({ store: {}, service: { config: { publicUrl: "https://app.example.org" } }, orchestrator, study, what: "result_record", items: [{ resultId: "res_1" }], data: null });
  assert.equal(written.ok, true, JSON.stringify(written));
  assert.deepEqual(written.ids, ["exp_9"]);
  assert.deepEqual(asked, [{ user: { id: "u1" }, target: "std_1", kind: "result_record", options: { resultId: "res_1" } }]);
  assert.equal(written.results[0].state, "ready");
  assert.match(written.results[0].note, /假设、种子、版本、一个示例试验和回到哪里看/);
  assert.equal(written.results[0].resultEntry.url, "https://app.example.org/app/virtual-research/std_1/overview");
  // an unknown field, a missing id and a result that is not the study's are each refused by name, and nothing else is made
  const loose = await vcrRuntimeWrite({ store: {}, service: {}, orchestrator, study, what: "result_record", items: [{ resultId: "res_1", text: "我写的话" }], data: null });
  assert.equal(loose.ok, false);
  const none = await vcrRuntimeWrite({ store: {}, service: {}, orchestrator, study, what: "result_record", items: [{}], data: null });
  assert.equal(none.ok, false);
  const missing = await vcrRuntimeWrite({ store: {}, service: {}, orchestrator, study, what: "result_record", items: [{ resultId: "res_nobody" }], data: null });
  assert.equal(missing.ok, false);
  assert.ok(missing.issues.some((entry) => entry.code === "vcr_write_refused"));
  assert.equal(asked.length, 2, "only the two well-formed asks reached the orchestrator");
  // and a report cannot be of this kind: its words would be the record's
  const report = await vcrRuntimeWrite({ store: {}, service: {}, orchestrator, study, what: "report", items: null, data: { kind: "result_record", template: "写进去的话" } });
  assert.equal(report.ok, false);
  assert.ok(report.issues.some((entry) => /结果记录由平台从结果写成/.test(String(entry.message))), JSON.stringify(report.issues));
});

// ---------------------------------------------------------------------------
// A fact's date and unit: a second quotation for the date, the unit dropped and not the fact, a bare HbA1c read in percent
// ---------------------------------------------------------------------------

test("a date the quotation does not print is read from a second quotation of the same document and from nowhere else (dateQuote)", async () => {
  const text = "Record date: 2100-03-01\n\nTakes aspirin daily.\nSeen on 3/14 for a cough. Dataset year 2100. Patient age 19; prior MI.\n";
  /** @param {Record<string, any>} over */
  const item = (over) => ({ subjectKey: "P-1", documentId: "doc_1", variable: "aspirin", surface: "aspirin", quote: "Takes aspirin daily.", ...over });

  const honest = factWriter({ text });
  const done = await honest.write(item({ occurredAt: "2100-03-01", dateSurface: "2100-03-01", dateQuote: "Record date: 2100-03-01" }));
  assert.equal(done.ok, true, JSON.stringify(done.issues));
  assert.equal(honest.saved[0].occurredAt, "2100-03-01");
  assert.deepEqual(honest.saved[0].source.dateQuote, { start: 0, end: 23, quote: "Record date: 2100-03-01" }, "kept as a located quotation, like the first");
  assert.equal(text.slice(honest.saved[0].source.dateQuote.start, honest.saved[0].source.dateQuote.end), "Record date: 2100-03-01");
  assert.equal(done.results[0].warnings, undefined, "a date that is shown needs no notice");

  // The 10-29 counterexamples hold: a date nothing printed is never stored. The fact is kept without it, and the run is told; with a record
  // header above the fact it stands at the header\'s date (owner ruling 2026-11-02), and with none it is undated and a criterion that needs the
  // date stays unknown for want of it (the same cases below, in a document with no header).
  for (const [label, over] of /** @type {Array<[string, Record<string, any>]>} */ ([
    ["no second quotation at all", { occurredAt: "2100-03-01" }],
    ["an upload time or a file's date, which no quotation prints", { occurredAt: "2100-06-30", recordedAt: "2100-06-30" }],
    ["a second quotation the document does not hold", { occurredAt: "2100-04-01", dateQuote: "Record date: 2100-04-01" }],
    ["a second quotation that prints another date", { occurredAt: "2100-03-02", dateQuote: "Record date: 2100-03-01" }],
    ["a short form with no year", { occurredAt: "2100-03-14", dateQuote: "Seen on 3/14 for a cough." }],
    ["a dataset year", { occurredAt: "2100-01-01", dateQuote: "Dataset year 2100." }],
    ["a birth year worked out from an undated age", { occurredAt: "2081-01-01", dateQuote: "Patient age 19; prior MI." }],
    ["a second quotation too long to be a line", { occurredAt: "2100-03-01", dateQuote: `Record date: 2100-03-01${" ".repeat(200)}` }],
  ])) {
    const probe = factWriter({ text });
    const kept = await probe.write(item(over));
    assert.equal(kept.ok, true, `${label}: ${JSON.stringify(kept.issues)}`);
    assert.equal(probe.saved.length, 1, label);
    assert.deepEqual([probe.saved[0].occurredAt, probe.saved[0].recordedAt, probe.saved[0].dateSurface], ["2100-03-01", null, null], `${label}: the claimed date is not stored; the record header\'s is`);
    assert.deepEqual([probe.saved[0].source.dateBasis, probe.saved[0].source.dateQuote.quote], ["record_header", "Record date: 2100-03-01"], `${label}: the header line is its date quotation`);
    assert.equal(probe.saved[0].variable, "aspirin", label);
    assert.equal(kept.results[0].warnings.some((/** @type {any} */ warning) => ["date_not_shown", "date_quote_not_found", "date_quote_unusable"].includes(warning.code)), true, `${label}: the run is told`);
    // The same case in a document with no header above the fact: nothing is stored as a date, and a window is unknown for want of it.
    const bareText = text.replace("Record date: 2100-03-01\n\n", "");
    const bare = factWriter({ text: bareText });
    const bareKept = await bare.write(item({ ...over, dateQuote: over.dateQuote === "Record date: 2100-03-01" ? undefined : over.dateQuote }));
    assert.equal(bareKept.ok, true, `${label} (no header): ${JSON.stringify(bareKept.issues)}`);
    assert.deepEqual([bare.saved[0].occurredAt, bare.saved[0].recordedAt, bare.saved[0].dateSurface, bare.saved[0].source.dateQuote], [null, null, null, undefined], `${label} (no header): nothing is stored as a date`);
    const window = { id: "w", kind: "inclusion", requirement: { op: "present", variable: "aspirin", window: { months: 2 } } };
    assert.equal(evaluateCriterion(window, { facts: [bare.saved[0]], asOf: Date.parse("2100-03-05") }).missing[0].reason, "undated", `${label}: a window is unknown for want of the date`);
    assert.equal(evaluateCriterion(window, { facts: [probe.saved[0]], asOf: Date.parse("2100-03-05") }).state, SATISFIED, `${label}: with the header\'s date it is inside the window`);
    assert.equal(evaluateCriterion({ id: "p", kind: "inclusion", requirement: { op: "present", variable: "aspirin" } }, { facts: [bare.saved[0]], asOf: Date.parse("2100-03-05") }).state, SATISFIED, `${label}: where no date is asked for, the fact counts`);
  }
  const notFound = factWriter({ text });
  const told = await notFound.write(item({ occurredAt: "2100-04-01", dateQuote: "Record date: 2100-04-01" }));
  assert.deepEqual(told.results[0].warnings.map((/** @type {any} */ warning) => warning.code).sort(), ["date_not_shown", "date_quote_not_found"]);

  // Each date field stands or falls on its own: a date the quotations show is kept beside one they do not.
  const partly = factWriter({ text });
  const partlyResult = await partly.write(item({ occurredAt: "2100-03-01", recordedAt: "2100-06-30", dateSurface: "2100-03-02", dateQuote: "Record date: 2100-03-01" }));
  const partlyTold = () => partlyResult.results[0].warnings.find((/** @type {any} */ warning) => warning.code === "date_not_shown").message;
  assert.deepEqual([partly.saved[0].occurredAt, partly.saved[0].recordedAt, partly.saved[0].dateSurface, partly.saved[0].source.dateQuote.quote], ["2100-03-01", null, null, "Record date: 2100-03-01"]);
  // What the run is told follows what was lost (review P2-11): a date label alone that the quotations do not show leaves the date, and the run
  // is not told the fact has none; a date that was lost says so, and says which one stands.
  const label = factWriter({ text });
  const labelled = await label.write(item({ occurredAt: "2100-03-01", dateSurface: "March the first", dateQuote: "Record date: 2100-03-01" }));
  assert.deepEqual([label.saved[0].occurredAt, label.saved[0].dateSurface], ["2100-03-01", null], "the date stands on its quotation; the label that nothing showed goes");
  assert.deepEqual(labelled.results[0].warnings.map((/** @type {any} */ warning) => warning.code), ["date_label_not_shown"]);
  assert.match(labelled.results[0].warnings[0].message, /仍然保存着，事实没有变成无日期/);
  assert.doesNotMatch(labelled.results[0].warnings[0].message, /没有日期；/);
  assert.match(partlyTold(), /^recordedAt 没有整个印在 quote 里.*occurredAt 有依据，仍然保存着。$/);
  const none = factWriter({ text: text.replace("Record date: 2100-03-01\n\n", "") });
  const lost = await none.write(item({ occurredAt: "2100-06-30" }));
  assert.equal(lost.results[0].warnings[0].code, "date_not_shown");
  assert.match(lost.results[0].warnings[0].message, /^occurredAt 没有整个印在 quote 里.*事实现在没有日期；需要日期的时间窗类条件仍是“没有日期”的未知。$/);
  // With a header above the fact the run is told the fact has the header\'s date, not that it has none.
  const headed = factWriter({ text });
  const headedLost = await headed.write(item({ occurredAt: "2100-06-30" }));
  assert.match(headedLost.results[0].warnings[0].message, /^occurredAt 没有整个印在 quote 里.*事实取了所在病历抬头的日期（2100-03-01）作为 occurredAt，不需要重写。$/);
  // An item that claims no date needs no second quotation, and one that names it but claims no date is not refused for it. With a header
  // above it the fact is dated by it, silently: the run did nothing wrong and is not told anything.
  const plain = factWriter({ text });
  const plainResult = await plain.write(item({}));
  assert.equal(plainResult.ok, true);
  assert.deepEqual([plain.saved[0].occurredAt, plain.saved[0].source.dateBasis, plainResult.results[0].warnings], ["2100-03-01", "record_header", undefined]);
  const plainBare = factWriter({ text: text.replace("Record date: 2100-03-01\n\n", "") });
  assert.equal((await plainBare.write(item({}))).ok, true);
  assert.equal(plainBare.saved[0].occurredAt, null);
  // A past event the run marks historical is the header\'s date as the latest it could be.
  const past = factWriter({ text });
  assert.equal((await past.write(item({ clinical: { schema: 1, assertion: "affirmed", experiencer: "patient", temporality: "historical" } }))).ok, true);
  assert.deepEqual([past.saved[0].occurredAt, past.saved[0].source.dateBasis, past.saved[0].source.dateBound], ["2100-03-01", "record_header", "no_later_than"]);
  // What this does not touch: a number or a quotation the document does not hold is still refused whole.
  const invented = factWriter({ text });
  assert.equal((await invented.write(item({ quote: "Takes aspirin twice daily.", occurredAt: "2100-03-01", dateQuote: "Record date: 2100-03-01" }))).ok, false);
});

test("a unit the quotation does not print drops the unit and keeps the fact; a bare HbA1c is read in percent and says so", async () => {
  const text = "Creatinine 1.1 today. HgbA1c 7.4 last month. HbA1c 53 mmol/mol. HbA1c 53 in March. A1c 6.0 mmol/mol.";
  /** @param {Record<string, any>} over */
  const item = (over) => ({ subjectKey: "P-1", documentId: "doc_1", ...over });

  // The model's own unit, not in the quotation: the number stays, the unit goes, and the run is told.
  const creatinine = factWriter({ text });
  const kept = await creatinine.write(item({ variable: "creatinine", value: 1.1, unit: "mg/dL", surface: "1.1", quote: "Creatinine 1.1 today." }));
  assert.equal(kept.ok, true, JSON.stringify(kept.issues));
  assert.deepEqual([creatinine.saved[0].value, creatinine.saved[0].unit, creatinine.saved[0].source.unitBasis], [1.1, null, undefined]);
  assert.deepEqual(kept.results[0].warnings.map((/** @type {any} */ warning) => warning.code), ["unit_not_in_quote"]);
  assert.equal(evaluateCriterion({ id: "c", kind: "inclusion", requirement: { op: "compare", variable: "creatinine", comparator: "lt", value: 2, unit: "mg/dL" } },
    { facts: [creatinine.saved[0]], asOf: Date.parse("2100-01-01") }).missing[0].reason, "unit_missing", "a variable with more than one unit stays unknown");

  // HbA1c: one conventional unit in the domain's table, so a bare number beside it reads in percent, recorded as read and not printed.
  const bare = factWriter({ text });
  const read = await bare.write(item({ variable: "hba1c", value: 7.4, unit: "%", surface: "7.4", quote: "HgbA1c 7.4 last month." }));
  assert.equal(read.ok, true, JSON.stringify(read.issues));
  assert.deepEqual([bare.saved[0].unit, bare.saved[0].source.unitBasis], ["%", "conventional"]);
  assert.deepEqual(read.results[0].warnings.map((/** @type {any} */ warning) => warning.code), ["unit_read_by_convention"]);
  const between = { id: "a1c", kind: "inclusion", requirement: { op: "compare", variable: "hba1c", comparator: "between", value: 6.5, highValue: 9.5, unit: "%", aggregate: "any" } };
  const judged = evaluateCriterion(between, { facts: [bare.saved[0]], asOf: Date.parse("2100-01-01") });
  assert.equal(judged.state, SATISFIED);
  assert.equal(judged.evidence[0].unitBasis, "conventional", "the citation carries that the unit was read");
  const without = factWriter({ text });
  await without.write(item({ variable: "hba1c", value: 7.4, surface: "7.4", quote: "HgbA1c 7.4 last month." }));
  assert.deepEqual([without.saved[0].unit, without.saved[0].source.unitBasis], ["%", "conventional"], "the same when the run gave no unit");

  // The unit that is printed is kept as printed, and a number outside the printed range is not read in percent.
  const printed = factWriter({ text });
  await printed.write(item({ variable: "hba1c", value: 53, unit: "mmol/mol", surface: "53 mmol/mol", quote: "HbA1c 53 mmol/mol." }));
  assert.deepEqual([printed.saved[0].unit, printed.saved[0].source.unitBasis], ["mmol/mol", undefined]);
  const outside = factWriter({ text });
  await outside.write(item({ variable: "hba1c", value: 53, unit: "%", surface: "53", quote: "HbA1c 53 in March." }));
  assert.deepEqual([outside.saved[0].unit, outside.saved[0].source.unitBasis], [null, undefined]);
  assert.equal(evaluateCriterion(between, { facts: [outside.saved[0]], asOf: Date.parse("2100-01-01") }).missing[0].reason, "unit_missing");
  // A unit of the closed vocabulary printed beside the number is the number's, so a claimed percent is dropped and not substituted.
  const other = factWriter({ text });
  await other.write(item({ variable: "hba1c", value: 6, unit: "%", surface: "6.0", quote: "A1c 6.0 mmol/mol." }));
  assert.deepEqual([other.saved[0].unit, other.saved[0].source.unitBasis], [null, undefined]);
  // A number the quotation does not print is still refused whole.
  const invented = factWriter({ text });
  assert.equal((await invented.write(item({ variable: "hba1c", value: 7.9, unit: "%", surface: "7.9", quote: "HgbA1c 7.4 last month." }))).ok, false);
});

test("a changed read remains a retryable 409 at the gateway", async () => {
  const made = fixture();
  made.vcr.service.runtimeRead = async () => { throw new HttpError(409, "vcr_read_changed", "Trial assessments changed while reading; retry the list."); };
  const res = response();
  await made.handler(request("/internal/vcr/v1/read", { what: "candidate_trials", filter: { subjectKey: "P-1" } }), res);
  assert.equal(res.status, 409);
  assert.equal(res.json().code, "vcr_read_changed");
  assert.match(res.json().error, /retry the list/);
});

test("a write of several cards waits once for the second readings, and answers inside the gateway's budget with every card saved (review RF2 P1-6)", async () => {
  const evidenceRow = (/** @type {string} */ id) => ({ id, parameter: "hazard_ratio", arm_role: "contrast", value: 0.62, ci_low: 0.48, ci_high: 0.95, value_source: "extracted", detail: {}, locator: { verification: "verified" } });
  /** @type {any[]} */ const saved = [];
  const evidenceStore = {
    async citableEvidenceIds(/** @type {any} */ call) { return call.ids ?? ["ev1", "ev2", "ev3"]; },
    async citableItemsById(/** @type {any} */ call) { return (call.ids ?? ["ev1", "ev2", "ev3"]).map(evidenceRow); },
    async saveAssumption(/** @type {any} */ call) { saved.push(call); return { id: `a${saved.length}`, key: call.key, version: 1 }; },
  };
  /** @type {number[]} */ const waits = [];
  // a second reading that is slow: it waits as long as it is allowed to, the documented worst case
  const evidence = { async valueNotes(/** @type {any} */ call) {
    waits.push(call.wait);
    const limit = call.wait === true ? 5000 : Number(call.wait) || 0;
    if (limit > 0) await new Promise((resolve) => setTimeout(resolve, limit));
    return [];
  } };
  const { vcr } = fixture({ evidence, evidenceStore });
  vcr.store.assumptions = async () => saved.map((call, at) => ({ id: `a${at + 1}`, key: call.key, version: 1, evidenceIds: [`ev${at + 1}`] }));
  const budgetMs = 1200;
  const handler = createVcrGatewayHandler(config, runtimeManager, { vcr, budgetMs });
  const items = [1, 2, 3].map((n) => ({ key: `control_hr_${n}`, name: `对照风险比 ${n}`, parameter: "hazard_ratio", sourceKind: "external_evidence", evidenceIds: [`ev${n}`], effectRole: "realistic_expectation" }));
  const res = response();
  const started = Date.now();
  await handler(request("/internal/vcr/v1/write", { what: "assumption", items }), res);
  const took = Date.now() - started;
  assert.equal(res.status, 200, res.body);
  assert.equal(saved.length, 3, "every card is saved");
  assert.ok(took < budgetMs, `the answer came in ${took} ms, inside the ${budgetMs} ms budget (three cards waited one after another would be three times the limit)`);
  assert.equal(waits.length, 3);
  assert.ok(waits[0] > 0 && waits[0] <= budgetMs / 2, "the first card may wait up to half the budget");
  assert.ok(waits[1] < waits[0] && waits[2] <= waits[1], "and what it waited is gone from the next ones");
});

test('in-flight dedupe requires identical frozen human and publication sources, not just identical numbers', async () => {
  const frozen = {design:{kind:'two_arm_fixed',nTreat:150,nControl:150},endpoint:{type:'time_to_event'},truth:{hazardRatio:0.7,controlMedian:12},
    analysis:{method:'logrank',alpha:0.025,sided:1},accrual:{kind:'uniform',duration:12,followup:12}};
  const held = {id:'scn_source',version:1,label:'设计',design:'two_arm_fixed',endpointType:'time_to_event',configuration:frozen};
  let running = null;
  let queued = 0;
  let original = {sessionId:'sess_1',messageSeq:10,text:'随访12个月'};
  const made = fixture({store:{...fixture().vcr.store,async trialScenarios(){return [held];}},
    orchestrator:{async inFlightStage(){return running;},async noteRuntimeJob(){}},
    jobs:{async enqueue(input){queued++; running={id:`job_${queued}`,state:'running',scenario:input.scenario,checkpoint:structuredClone(input.detail)};return {job:running};}},
  });
  made.vcr.store.taskContext = async () => ({id:'std_1',userId:'u1',projectId:'prj_1',purpose:'task',scope:'conversation',conversationSessionId:'sess_1'});
  const handler = createVcrGatewayHandler(config,runtimeManager,{vcr:made.vcr,
    resolveInvocation:async()=>({userId:'u1',projectId:'prj_1',runId:'run_1',rootSessionId:'sess_1',callId:'call_1'}),
    readPersonMessages:async()=>[original]});
  const ask = async sources => {
    const res=response();
    await handler(request('/internal/vcr/v1/simulate',{action:'start',kind:'design_simulation',subjectId:'scn_source',scenario:frozen,sources},
      {authorization:'Bearer token','x-evimed-execution-context':'{}'}),res);
    assert.equal(res.status,200,res.body);return res.json().data;
  };
  const humanSource=[{origin:'user',field:'accrual.followup',value:12,quote:'随访12个月',unit:'month',context:'follow-up duration'}];
  assert.equal((await ask(humanSource)).jobId,'job_1');
  assert.equal((await ask(humanSource)).alreadyRunning,true);
  original={...original,messageSeq:20,text:'确认仍随访12个月'};
  assert.equal((await ask(humanSource)).jobId,'job_2','new original source is not the earlier in-flight job');
  const paper=id=>[{field:'truth.controlMedian',publication:`PMID ${id}`,quote:'Median survival 12 months'}];
  assert.equal((await ask(paper('123'))).jobId,'job_3');
  assert.equal((await ask(paper('123'))).alreadyRunning,true);
  assert.equal((await ask(paper('456'))).jobId,'job_4','new publication cannot borrow a previous job even with identical values');
  assert.equal(queued,4);
});

// ---------------------------------------------------------------------------
// The virtual lab (plan T09, T10): the trial plugin's search and compare reach the experiments package as simulate actions; the
// call's shape is checked before any study is opened, and the answer carries the entry to the trial page.
// ---------------------------------------------------------------------------

test("the run that started a campaign reading it after it stopped is its notice; a running read or another run's read is not (F4)", async () => {
  const { call, made } = conversationCalls("https://evimed.example");
  /** @type {any[]} */ const updates = [];
  made.vcr.store.query = async (/** @type {string} */ sql, /** @type {any[]} */ values) => { updates.push([sql.includes("originTerminalObservation"), values]); return { rowCount: 1 }; };
  let stop = /** @type {any} */ (null);
  made.vcr.experiments = { async view(/** @type {any} */ _study, /** @type {string} */ id) { return { id, kind: "campaign", status: stop ? "stopped" : "running", stop }; } };
  await call("simulate", { action: "search_status", campaignId: "cmp_1" });
  assert.equal(updates.length, 0, "a campaign still running is not observed");
  stop = { reason: "inconclusive_at_precision" };
  assert.equal((await call("simulate", { action: "search_status", campaignId: "cmp_1" })).status, 200);
  assert.equal(updates.length, 1);
  const [marked, values] = updates[0];
  assert.equal(marked, true);
  assert.equal(values[0], "cmp_1");
  assert.deepEqual(JSON.parse(values[3]), { runId: "run_1", rootSessionId: values[2], callId: JSON.parse(values[3]).callId, state: "succeeded", resultKey: "campaign" });
  assert.equal(values[4], "std_task", "the update names the study and the origin's run: another run's read does not match it");
});

test("the lab's actions reach the experiments package with the study and the origin; a malformed call is refused by shape", async () => {
  const { call, made } = conversationCalls("https://evimed.example");
  /** @type {any[]} */ const asked = [];
  made.vcr.experiments = {
    async startCampaign(/** @type {any} */ study, /** @type {any} */ manifest, /** @type {any} */ who) { asked.push(["search", study.id, manifest.question, who.origin?.runId]); return { id: "cmp_1", kind: "campaign", created: true }; },
    async startExperiment(/** @type {any} */ study, /** @type {any} */ experiment) { asked.push(["compare", study.id, experiment.arms.length]); return { id: "exp_1", kind: "experiment" }; },
    async view(/** @type {any} */ _study, /** @type {string} */ id) { asked.push(["view", id]); return { id }; },
    async cancel(/** @type {any} */ _study, /** @type {string} */ id) { asked.push(["cancel", id]); return { id, status: "stopped" }; },
  };
  const started = await call("simulate", { action: "search", manifest: { question: "最小样本量" } });
  assert.equal(started.status, 200);
  assert.equal(started.json().data.id, "cmp_1");
  assert.deepEqual(started.json().data.resultEntry, { studyId: "std_task", tab: "trial", label: "在“试验”页查看", url: "https://evimed.example/app/virtual-research/std_task/trial" });
  assert.equal((await call("simulate", { action: "search_status", campaignId: "cmp_1" })).status, 200);
  assert.equal((await call("simulate", { action: "search_cancel", campaignId: "cmp_1" })).status, 200);
  assert.equal((await call("simulate", { action: "compare", experiment: { arms: [{}, {}] } })).status, 200);
  assert.equal((await call("simulate", { action: "compare_status", experimentId: "exp_1" })).status, 200);
  assert.deepEqual(asked, [["search", "std_task", "最小样本量", "run_1"], ["view", "cmp_1"], ["cancel", "cmp_1"], ["compare", "std_task", 2], ["view", "exp_1"]]);
  for (const body of [{ action: "search", manifest: [] }, { action: "search", manifest: {}, kind: "design_simulation" }, { action: "search_status", campaignId: "../x" },
    { action: "compare" }, { action: "compare_status", experimentId: 7 }]) {
    const refused = await call("simulate", body);
    assert.equal(refused.status, 400, JSON.stringify(body));
  }
  assert.equal(asked.length, 5, "a refused call reaches nothing");
});

test("a lab answer passes the small-cell boundary: a compared people count is hidden by its name, the run's own manifest stays (review eng P0-1)", async () => {
  const { call, made } = conversationCalls("https://evimed.example");
  made.vcr.experiments = {
    async view(/** @type {any} */ _study, /** @type {string} */ id) {
      return id.startsWith("exp_")
        ? { id, kind: "experiment", comparison: [{ measure: "cohort_size", arms: [{ name: "A", value: { name: "cohort_size", value: 3 } }, { name: "B", value: { name: "cohort_size", value: 41 } }],
          contrasts: [{ arm: "B", against: "A", difference: { name: "cohort_size", value: 38 } }] }], arms: [{ name: "A", counts: { realPatients: 3 } }] }
        : { id, kind: "campaign", stages: { final: { count: 3, replicates: "floor" } }, budget: { declared: { maxCandidates: 4, cpuSeconds: 60 }, used: { units: 2 } } };
    },
  };
  const read = (await call("simulate", { action: "compare_status", experimentId: "exp_1" })).json().data;
  assert.equal(read.comparison[0].arms[0].value.value, null, "a cohort of three is not a number a model reads");
  assert.equal(read.arms[0].counts.realPatients, null);
  const campaign = (await call("simulate", { action: "search_status", campaignId: "cmp_1" })).json().data;
  assert.deepEqual(campaign.stages, { final: { count: 3, replicates: "floor" } }, "the number of finalists is the run's own setting, not people");
  assert.deepEqual(campaign.budget.declared, { maxCandidates: 4, cpuSeconds: 60 });
  assert.equal(campaign.resultEntry.tab, "trial");
});

test("a stored trial scenario may not carry a design search's precision block (review eng P1-1)", async () => {
  const { calls, handler } = fixture();
  const res = response();
  await handler(request("/internal/vcr/v1/write", { what: "trial_scenario", items: [
    { label: "A", design: "two_arm_fixed", endpointType: "continuous", configuration: { evaluation: { version: 1, screeningReplicates: 200 } } },
    { label: "B", design: "two_arm_fixed", endpointType: "continuous", configuration: { design: { kind: "two_arm_fixed" } } }] }), res);
  const data = res.json().data;
  assert.deepEqual(data.issues.map((/** @type {any} */ issue) => [issue.index, issue.field]), [[0, "configuration.evaluation"]]);
  assert.equal(calls.filter((call) => call[0] === "scenario").length, 1, "the other design is written");
});

test("live D8: a finished type I simulation is handed over with its verdict on the conservative bound, in the page's words", async () => {
  const done = { id: "job_1", state: "succeeded", kind: "design_simulation", method: "design.simulate", methodVersion: "1.9.0", progress: {}, cpuSecondsUsed: 27, error: null };
  /** @param {Record<string, any>} measure @param {Record<string, any>} scenario */
  const statusOf = async (measure, scenario) => {
    const base = fixture();
    const { handler } = fixture({
      jobs: { ...base.vcr.jobs, async get() { return done; }, async configuration() { return { scenario, inputRefs: [], scenarioHash: "h" }; } },
      store: { ...base.vcr.store, async one() { return { id: "exe_1" }; },
        async resultForExecution(_study, executionId) { return executionId === "exe_1" ? { id: "res_1", version: 1, kind: "trial_scenario", executionId: "exe_1", conclusion: "estimable", measures: [measure], diagnostics: {} } : null; } },
    });
    const res = response();
    await handler(request("/internal/vcr/v1/simulate", { action: "status", jobId: "job_1" }), res);
    assert.equal(res.status, 200);
    return res.json().data;
  };
  const atLevel = await statusOf({ name: "type_one_error", value: 0.0253, mcse: 0.0011, simulated: true }, { truth: { hazardRatio: 1 }, analysis: { alpha: 0.025, sided: 1 } });
  assert.deepEqual(atLevel.typeOneError, { verdict: "inconclusive", text: "I 类错误无法确定是否不超过 2.5%（模拟 2.53% ± 0.11%）" });
  const clear = await statusOf({ name: "type_one_error", value: 0.0228, mcse: 0.00105, simulated: true }, { analysis: { alpha: 0.025 } });
  assert.equal(clear.typeOneError.verdict, "pass");
  const power = await statusOf({ name: "power", value: 0.838, mcse: 0.0037, simulated: true }, { analysis: { alpha: 0.025 } });
  assert.equal("typeOneError" in power, false, "a result with no type I error carries no verdict");
});
