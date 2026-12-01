// Bailian's decision model's contract (dashscope.decision in deps-version.json): its own recorded answers, replayed to the control
// plane's real client (apps/server/src/jevModel.mjs, the judge port's provider by default). A fixture here is a body the wire produced
// (fixtures/decision/record.mjs), never a hand-written reading of the documentation.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { callJev } from "../../../apps/server/src/jevModel.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, "fixtures", "decision");
const pin = JSON.parse(await readFile(path.join(here, "../../../deps-version.json"), "utf8")).dashscope.decision;
const provenance = JSON.parse(await readFile(path.join(fixtures, "provenance.json"), "utf8"));

/** A local Bailian answering with the recording a request's body names. @param {number[]} sizes questions per request, as received */
async function replay(sizes) {
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      sizes.push(Object.keys(body.questions).length);
      const name = body.model !== pin.model ? "model-not-found.json" : sizes.at(-1) > pin.maxQuestions ? "over-limit.json" : "answer.json";
      const recorded = provenance.fixtures[name];
      res.writeHead(recorded.status, { "content-type": recorded.contentType ?? "application/json" });
      res.end(await readFile(path.join(fixtures, name)));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const address = /** @type {import("node:net").AddressInfo} */ (server.address());
  return { apiBase: `http://127.0.0.1:${address.port}`, close: () => new Promise((resolve) => server.close(() => resolve(undefined))) };
}

const question = (/** @type {number} */ index) => ({ type: "choice", instructions: `Does memories[${index}] answer the query?`, criteria: { unrelated: "unrelated", related: "related" } });
const state = { query: "我对什么药过敏", memories: [{ id: "m0", text: "用户对青霉素过敏。" }, { id: "m1", text: "用户住在杭州。" }] };
const call = (/** @type {number} */ count) => ({ userId: "u", projectId: "p", state, questions: Object.fromEntries(Array.from({ length: count }, (_, i) => [`r${i}`, question(i % 2)])) });
const configFor = (/** @type {string} */ apiBase, extra = {}) => ({ decisionProvider: "dashscope", decisionApiKey: "contract-key", reviewJevModel: pin.model, reviewJevApiBase: apiBase,
  reviewJevMaxQuestions: pin.maxQuestions, reviewJevMaxRequestTokens: pin.maxRequestTokens, reviewJevMaxStateTokens: pin.maxStateTokens, reviewJevTimeoutMs: 5_000, ...extra });

test("the recorded answer is read as the judge port reads Jev's: the model echoed, a choice with its probabilities and confidence, input tokens billed", async () => {
  const sizes = [];
  const server = await replay(sizes);
  try {
    const result = await callJev({ config: configFor(server.apiBase), retryDelayMs: 0 }, call(2));
    assert.equal(result.model, pin.model);
    assert.equal(result.answers.r0.choice, "related");
    assert.ok(result.answers.r0.probabilities.related > 0.99 && result.answers.r1.probabilities.related < 0.01);
    assert.ok(Math.abs(result.answers.r0.confidence - (2 * result.answers.r0.probabilities.related - 1)) < 1e-6, "choice confidence is (k·p_max − 1)/(k − 1)");
    assert.ok(result.usage.inputTokens > 0 && result.usage.outputTokens === 0);
  } finally { await server.close(); }
});

test("a request past the provider's question limit is refused by it, so the client sends it in parts of the pinned limit", async () => {
  const sizes = [];
  const server = await replay(sizes);
  try {
    await callJev({ config: configFor(server.apiBase), retryDelayMs: 0 }, call(pin.maxQuestions + 1));
    assert.deepEqual(sizes.sort((a, b) => b - a), [pin.maxQuestions, 1]);
    sizes.length = 0;
    await assert.rejects(callJev({ config: configFor(server.apiBase, { reviewJevMaxQuestions: null }), retryDelayMs: 0 }, call(pin.maxQuestions + 1)),
      (/** @type {any} */ error) => error.code === "jev_request_invalid" && error.status === 400);
  } finally { await server.close(); }
});

test("a model the provider does not serve is named as such", async () => {
  const server = await replay([]);
  try {
    await assert.rejects(callJev({ config: configFor(server.apiBase, { reviewJevModel: "decision-model-not-served" }), retryDelayMs: 0 }, call(1)),
      (/** @type {any} */ error) => error.code === "jev_model_unknown" && error.status === 404);
  } finally { await server.close(); }
});
