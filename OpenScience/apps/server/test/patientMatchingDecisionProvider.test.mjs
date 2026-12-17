import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { callJev } from '../src/jevModel.mjs';
import { createPatientMatchingModelPorts, patientMatchingDecisionSettings } from '../src/patientMatchingModels.mjs';

/**
 * The patient-matching typed fit follows the platform's decision provider (owner, 2026-12-16): Bailian's decision model on DashScope by
 * default, TypeSafe's Jev only when the provider is typesafe. The requests are read off an injected fetch behind the real callJev; no network.
 */
const pins = JSON.parse(readFileSync(new URL('../../../deps-version.json', import.meta.url), 'utf8'));
const BAILIAN = pins.dashscope.decision;
const JEV_MODEL = pins.patientMatching.modelProfile.triageModel;
const TYPESAFE_BASE = String(pins.typesafe.review.apiBase).replace(/\/+$/, '');
const KEYS = { dashscope: 'dashscope-test-key', typesafe: 'typesafe-test-key' };
const scope = { tenantId: 'user-a', actorId: 'user-a', projectId: 'project-a', conversationId: 'root-a' };
const candidates = count => Array.from({ length: count }, (_, at) => ({ registryId: `NCT${String(at).padStart(8, '0')}`, text: `Trial ${at}` }));

/** The answer shape the 2026-12-16 production probe got from Bailian for a `score` question. @param {string} model */
const probeAnswer = model => Response.json({ model, usage: { input_tokens: 120 }, answers: {
  fit: { type: 'score', score: 3.82, confidence: 0.85, legend: { 0: 'fails', 4: 'strong' }, probabilities: { 0: 0.01, 1: 0.02, 2: 0.05, 3: 0.1, 4: 0.82 } },
  graded: { type: 'score', score: 3.6, confidence: 0.7, probabilities: { 0: 0.05, 3: 0.25, 4: 0.7 } } } });

/**
 * What one request must look like for a configuration: the oracle the property holds every captured request to. Written from the
 * pin file and the provider rule, not from the implementation's helper.
 * @param {any} config
 */
function expectedRoute(config) {
  const provider = config.decisionProvider ?? 'dashscope';
  if (provider === 'typesafe') return { provider, url: `${TYPESAFE_BASE}/systemone`, model: JEV_MODEL, key: KEYS.typesafe };
  const base = (config.decisionProvider === 'dashscope' && config.reviewJevApiBase) || BAILIAN.apiBase;
  return { provider, url: `${String(base).replace(/\/+$/, '')}/systemone`, model: BAILIAN.model, key: KEYS.dashscope };
}

/** @param {any} config @param {{ url: string, model: string, key: string }} request */
function routedCorrectly(config, request) {
  const expected = expectedRoute(config);
  return request.url === expected.url && request.model === expected.model && request.key === expected.key;
}

/** @param {any} config @param {{ callJevImpl?: any, fetchImpl?: any }} [overrides] */
function ports(config, overrides = {}) {
  /** @type {Array<{url:string,model:string,key:string,questions:string[],destination?:string}>} */ const requests = [];
  /** @type {string[]} */ const destinations = [];
  const fetchImpl = overrides.fetchImpl ?? (async (/** @type {string} */ url, /** @type {any} */ init) => {
    const body = JSON.parse(init.body);
    requests.push({ url: String(url), model: body.model, key: init.headers.authorization.replace(/^Bearer /, ''), questions: Object.keys(body.questions) });
    return probeAnswer(body.model);
  });
  const built = createPatientMatchingModelPorts({ config, fetchImpl: async (url, init) => fetchImpl(url, init, requests),
    authorize: async (_envelope, action) => { destinations.push(action.destination); return { userId: 'user-a', projectId: 'project-a', runId: 'run-a' }; },
    ...(overrides.callJevImpl ? { callJevImpl: overrides.callJevImpl } : {}) });
  return { ports: built, requests, destinations };
}

/** A seeded generator, so a failing case names its seed. @param {number} seed */
function prng(seed) {
  let state = seed >>> 0;
  return () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** A configuration the way loadConfig or a hand-written caller could give it, with a Jev review model as bait for a mix. @param {() => number} next */
function randomConfig(next) {
  const provider = [undefined, 'dashscope', 'typesafe'][Math.floor(next() * 3)];
  const config = /** @type {any} */ ({ dashscopeApiKey: KEYS.dashscope, typesafeApiKey: KEYS.typesafe, typesafeApiBase: TYPESAFE_BASE });
  if (provider) config.decisionProvider = provider;
  // loadConfig fills the judge port's own fields from the chosen provider's pin; a workspace host may replace Bailian's endpoint.
  if (provider === 'dashscope') { config.reviewJevModel = BAILIAN.model; config.reviewJevApiBase = next() < 0.5 ? BAILIAN.apiBase : 'https://workspace-a.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/'; config.decisionApiKey = KEYS.dashscope; }
  if (provider === 'typesafe') { config.reviewJevModel = 'jev-1.13.0'; config.reviewJevApiBase = TYPESAFE_BASE; config.decisionApiKey = KEYS.typesafe; }
  if (!provider && next() < 0.5) { config.reviewJevModel = 'jev-1.13.0'; config.reviewJevApiBase = TYPESAFE_BASE; }
  return config;
}

test('the Bailian pin is a decision model on the DashScope endpoint, and the fit asks two questions, within its ceiling', () => {
  assert.match(BAILIAN.model, /^decision-model/);
  assert.ok(new URL(BAILIAN.apiBase).hostname.endsWith('.maas.aliyuncs.com'));
  assert.ok(Number(BAILIAN.maxQuestions) >= 2);
  const settings = patientMatchingDecisionSettings({ dashscopeApiKey: KEYS.dashscope, typesafeApiKey: KEYS.typesafe }, { triageModel: JEV_MODEL });
  assert.deepEqual(settings, { provider: 'dashscope', model: BAILIAN.model, apiBase: BAILIAN.apiBase.replace(/\/+$/, ''), apiKey: KEYS.dashscope, maxQuestions: BAILIAN.maxQuestions });
});

test('property: every fit request goes to the configured provider with its own model and key, and the reply names both (200 configurations)', async () => {
  const seen = { dashscope: 0, typesafe: 0 };
  for (let seed = 1; seed <= 200; seed += 1) {
    const next = prng(seed);
    const config = randomConfig(next);
    const count = 1 + Math.floor(next() * 5);
    const f = ports(config);
    const result = await f.ports.jevFit({ scope, input: { query: 'patient summary', candidates: candidates(count) } });
    const expected = expectedRoute(config);
    seen[expected.provider] += 1;
    assert.equal(result.status, 'complete', `seed ${seed}`);
    assert.equal(f.requests.length, count, `seed ${seed}: one request per candidate`);
    for (const request of f.requests) {
      assert.ok(routedCorrectly(config, request), `seed ${seed}: ${JSON.stringify({ ...request, key: request.key === KEYS.dashscope ? 'dashscope' : request.key === KEYS.typesafe ? 'typesafe' : 'other' })} for ${config.decisionProvider ?? '(default)'}`);
      assert.deepEqual(request.questions.sort(), ['fit', 'graded'], `seed ${seed}: the five-level fit and graded reading ride in one request`);
    }
    assert.ok(f.destinations.every(origin => origin === new URL(expected.url).origin), `seed ${seed}: the permission is asked for the origin that is called`);
    assert.equal(result.data.provider, expected.provider, `seed ${seed}`);
    assert.equal(result.data.model, expected.model, `seed ${seed}`);
    assert.equal(result.data.rubric, 'jev-fit-graded-5-v2');
    assert.ok(result.data.scores.every(row => row.score === 3.82 && row.confidence === 0.85 && row.gradedGain > 1.5), `seed ${seed}: the probe-shaped answer is read`);
  }
  assert.ok(seen.dashscope >= 50 && seen.typesafe >= 30, `both providers drawn: ${JSON.stringify(seen)}`);
});

test('counterexample: the pre-2026-12-16 routing (TypeSafe whatever the provider) is caught by the routing oracle; the current path is the positive control', async () => {
  const config = { decisionProvider: 'dashscope', dashscopeApiKey: KEYS.dashscope, typesafeApiKey: KEYS.typesafe, typesafeApiBase: TYPESAFE_BASE, reviewJevModel: BAILIAN.model, reviewJevApiBase: BAILIAN.apiBase };
  // The old jevFit: the judge settings replaced by TypeSafe's, whatever the configured provider.
  const legacy = ports(config, { callJevImpl: (/** @type {any} */ deps, /** @type {any} */ call) => callJev({ ...deps, config: { ...deps.config, decisionProvider: 'typesafe', decisionApiKey: config.typesafeApiKey, reviewJevMaxQuestions: null, reviewJevModel: JEV_MODEL, reviewJevApiBase: TYPESAFE_BASE } }, call) });
  await legacy.ports.jevFit({ scope, input: { query: 'p', candidates: candidates(2) } });
  assert.equal(legacy.requests.length, 2);
  assert.ok(legacy.requests.every(request => !routedCorrectly(config, request)), 'a dashscope configuration whose requests reach TypeSafe fails the oracle');
  assert.ok(legacy.requests.every(request => request.url.startsWith(TYPESAFE_BASE) && request.model === JEV_MODEL));

  const current = ports(config);
  const result = await current.ports.jevFit({ scope, input: { query: 'p', candidates: candidates(2) } });
  assert.equal(current.requests.length, 2);
  assert.ok(current.requests.every(request => routedCorrectly(config, request)));
  assert.ok(current.requests.every(request => request.url === `${BAILIAN.apiBase.replace(/\/+$/, '')}/systemone` && request.model === BAILIAN.model && request.key === KEYS.dashscope));
  assert.equal(result.data.model, BAILIAN.model);
});

test('Bailian selected with no DashScope key asks no one: the TypeSafe key is never borrowed, and the fan-out stops as unconfigured', async () => {
  const f = ports({ decisionProvider: 'dashscope', dashscopeApiKey: '', typesafeApiKey: KEYS.typesafe, typesafeApiBase: TYPESAFE_BASE });
  const result = await f.ports.jevFit({ scope, input: { query: 'p', candidates: candidates(20) } });
  assert.equal(f.requests.length, 0);
  assert.equal(result.status, 'failed');
  assert.equal(result.data.code, 'jev_unconfigured');
  assert.equal(result.data.scores.length, 20);
  assert.ok(result.data.scores.every(row => row.score === null));
});

test('an unknown provider value fails the fit before any request', async () => {
  const f = ports({ decisionProvider: 'other', dashscopeApiKey: KEYS.dashscope });
  const result = await f.ports.jevFit({ scope, input: { query: 'p', candidates: candidates(2) } });
  assert.equal(f.requests.length, 0);
  assert.equal(result.status, 'failed');
  assert.equal(result.data.code, 'patient_matching_decision_provider_invalid');
});

const BAILIAN_CONFIG = { dashscopeApiKey: KEYS.dashscope, reviewJevTimeoutMs: 1000 };

test('stand-down on Bailian 404 model_not_found: a provider refusal, every candidate unscored, the fan-out stops', async () => {
  let calls = 0;
  const f = ports(BAILIAN_CONFIG, { fetchImpl: async () => { calls += 1; return new Response('{"error":{"code":"model_not_found","message":"The model does not exist."}}', { status: 404 }); } });
  const result = await f.ports.jevFit({ scope, input: { query: 'p', candidates: candidates(40) } });
  assert.ok(calls >= 1 && calls <= 8, `only the requests already in flight: ${calls}`);
  assert.equal(result.status, 'failed');
  assert.equal(result.data.code, 'jev_model_unknown');
  assert.equal(result.data.stopped.skipped, 40 - calls);
  assert.ok(result.data.scores.every(row => row.score === null));
  assert.equal(result.data.provider, 'dashscope');
});

test('stand-down on Bailian 429: retried once, then that candidate is unscored and the others are still asked', async () => {
  /** @type {Map<string, number>} */ const tries = new Map();
  const f = ports(BAILIAN_CONFIG, { fetchImpl: async (/** @type {any} */ _url, /** @type {any} */ init) => {
    const body = JSON.parse(init.body);
    const trial = body.state.trial_record;
    tries.set(trial, (tries.get(trial) ?? 0) + 1);
    return trial === 'Trial 0' ? new Response('{"error":{"code":"Throttling"}}', { status: 429 }) : probeAnswer(body.model);
  } });
  const result = await f.ports.jevFit({ scope, input: { query: 'p', candidates: candidates(3) } });
  assert.equal(tries.get('Trial 0'), 2, 'one retry of a transient refusal');
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.data.scores.map(row => [row.registryId, row.score, row.code ?? null]), [['NCT00000000', null, 'jev_rate_limited'], ['NCT00000001', 3.82, null], ['NCT00000002', 3.82, null]]);
  assert.equal(result.data.stopped, undefined, 'a rate limit is about this request, not the provider');
});

test('stand-down on a Bailian timeout: the request is abandoned at the deadline and the rerank order stands', async () => {
  let calls = 0;
  const f = ports(BAILIAN_CONFIG, { fetchImpl: (/** @type {any} */ _url, /** @type {any} */ init) => { calls += 1; return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })); } });
  const started = Date.now();
  const result = await f.ports.jevFit({ scope, input: { query: 'p', candidates: candidates(2) } });
  assert.ok(Date.now() - started < 5000, 'bounded by the 1 s deadline, not left waiting');
  assert.equal(calls, 2, 'a timeout is not retried');
  assert.equal(result.status, 'failed');
  assert.equal(result.summary, 'Typed fit scores are unavailable; the rerank order stands.');
  assert.ok(result.data.scores.every(row => row.score === null && row.code === 'jev_timeout'));
  assert.equal(result.data.stopped, undefined);
});
