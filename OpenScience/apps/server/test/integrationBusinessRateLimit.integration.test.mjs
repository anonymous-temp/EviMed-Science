import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentApiKeyStore } from "../src/agentApiKeys.mjs";
import { createWebApiApp } from "../src/server.mjs";

const databaseUrl = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (databaseUrl) {
  const url = new URL(databaseUrl);
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(url.hostname));
  assert.match(url.pathname, /evimed_test/);
}
const options = { timeout: 60_000, skip: !databaseUrl && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };

for (const [route, expected] of [["/api/agent-memory/v1", 200], ["/api/data-analysis/v1/analyses/missing", 404]]) {
  for (const enabled of [true, false]) {
    test(`${route}: the IP boundary ${enabled ? "counts" : "exempts"} valid integration keys`, options, async t => {
      const dataDir = await mkdtemp(path.join(os.tmpdir(), "evimed-rate-integration-"));
      const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: false, authMode: "local",
        bootstrapUser: "", bootstrapPassword: "", stateStore: "postgres", requireSharedStateStore: true, databaseUrl,
        agentMemoryApiEnabled: true, dataAnalysisApiEnabled: true, businessRateLimitsEnabled: enabled,
        rateLimitMaxRequests: 1, rateLimitWindowMs: 60_000 });
      const username = `rate${randomUUID().replaceAll("-", "").slice(0, 16)}`;
      const user = await app.store.createUser(username, "test-only-integration-password", "Rate fixture");
      const keys = new AgentApiKeyStore(app.store.database);
      const key = await keys.create(user.id, { name: "Valid", scopes: ["memory.read", "analysis.read"] });
      const revoked = await keys.create(user.id, { name: "Revoked", scopes: ["memory.read", "analysis.read"] });
      await keys.revoke(user.id, revoked.id);
      const address = await app.listen(0, "127.0.0.1");
      t.after(async () => { await app.store.database.query("DELETE FROM evimed_control.users WHERE id=$1", [user.id]); await app.close(); await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
      const call = token => fetch(`http://127.0.0.1:${address.port}${route}`, { headers: { authorization: `Bearer ${token}`, cookie: "unrelated=browser" } });
      if (enabled) {
        assert.equal((await call(key.key)).status, expected);
        assert.equal((await call(key.key)).status, 429);
      } else {
        assert.equal((await call(revoked.key)).status, 401);
        assert.equal((await call("invalid")).status, 429, "a browser cookie and invalid key cannot bypass the IP guard");
        assert.equal((await call(key.key)).status, expected, "a valid key passes even after the IP budget is exhausted");
        assert.equal((await call(key.key)).status, expected);
        assert.equal((await call(revoked.key)).status, 429, "revocation cannot grant exemption");
      }
    });
  }
}
