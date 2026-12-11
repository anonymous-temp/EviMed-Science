import assert from "node:assert/strict";
import test from "node:test";
import { createRequestAgentKeyResolver } from "../src/requestAgentKeyResolver.mjs";
import { createDataAnalysisRoutes, DATA_ANALYSIS_PATH } from "../src/dataAnalysisRoutes.mjs";
import { createAgentMemoryRoutes, AGENT_MEMORY_PATH } from "../src/agentMemoryRoutes.mjs";

test("key results are reused only within the same request and token, and failures are not cached", async () => {
  let calls = 0;
  const resolve = createRequestAgentKeyResolver({ async resolve(token) {
    calls++;
    if (token === "bad") throw new Error("invalid");
    return { keyId: token };
  } });
  const request = {};
  const first = await resolve(request, "valid");
  assert.equal(await resolve(request, "valid"), first);
  assert.equal(calls, 1, "successful admission and the route make one store call");
  await resolve({}, "valid");
  assert.equal(calls, 2, "a later request verifies revocation again");
  await assert.rejects(() => resolve(request, "bad"), /invalid/);
  await assert.rejects(() => resolve(request, "bad"), /invalid/);
  assert.equal(calls, 4, "a failed key is never cached");
  await resolve(request, "other");
  assert.equal(calls, 5, "a different token cannot reuse the first identity");
});

test("both integration routes reuse admission's key lookup while retaining their account and scope checks", async () => {
  let calls = 0;
  let revoked = false;
  const apiKeys = { async resolve() {
    calls++;
    if (revoked) throw new Error("revoked");
    return { userId: "u", keyId: "k", projectId: null, scopes: ["analysis.read", "memory.read"] };
  } };
  const resolveAgentKey = createRequestAgentKeyResolver(apiKeys);
  const store = { async userById(id) { return { id }; } };
  const routes = [
    createDataAnalysisRoutes({ config: { dataAnalysisApiEnabled: true, businessRateLimitsEnabled: false }, apiKeys, store,
      service: { async get(_user, id) { return { id }; } }, mutation: operation => operation(), resolveAgentKey }),
    createAgentMemoryRoutes({ config: { agentMemoryApiEnabled: true, businessRateLimitsEnabled: false }, apiKeys, store,
      memorySettings: {}, capsules: {}, nativeMemory: { configured: true, async listRecords() { return []; } }, resolveAgentKey }),
  ];
  const paths = [`${DATA_ANALYSIS_PATH}/analyses/a`, `${AGENT_MEMORY_PATH}/records`];
  for (let index = 0; index < routes.length; index++) {
    const req = { url: paths[index], method: "GET", headers: { authorization: "Bearer key" } };
    let status;
    const res = { writeHead(value) { status = value; }, end() {}, setHeader() {} };
    await resolveAgentKey(req, "key");
    await routes[index](req, res);
    assert.equal(status, 200);
    assert.equal(calls, index + 1, "route does not call the store or write last-used a second time");
  }
  revoked = true;
  await assert.rejects(() => resolveAgentKey({}, "key"), /revoked/);
});
