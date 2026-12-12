import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createWebApiApp } from "../../../apps/server/src/server.mjs";
import { checkPlatformFoundation, foundationOrigin } from "../platform-foundation-smoke.mjs";

async function fixture(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "foundation-smoke-"));
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: false,
    authMode: "local", bootstrapUser: "foundation-fixture", bootstrapPassword: "test-only-foundation-password" });
  const address = await app.listen(0, "127.0.0.1");
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  return { app, baseUrl: `http://127.0.0.1:${address.port}`, username: "foundation-fixture", password: "test-only-foundation-password" };
}

test("foundation smoke uses real hosted login, context, project and allowance routes, and states what was not checked", async (t) => {
  const options = await fixture(t);
  const report = await checkPlatformFoundation({ ...options, requireSearch: false });
  assert.equal(report.ok, true);
  assert.equal(report.assessment, "control_plane_api_only");
  assert.equal(report.realModelVerified, false);
  assert.equal(report.automaticBillingVerified, false);
  assert.deepEqual(report.checks, [
    { name: "authentication", status: "passed" },
    { name: "login_sessions", status: "passed" },
    { name: "projects", status: "passed" },
    { name: "allowance", status: "passed", billingStatus: "disabled", simulated: false, membership: "not_provided" },
    { name: "knowledge_search", status: "skipped", code: "search_not_requested" },
  ]);
  assert.doesNotMatch(JSON.stringify(report), /foundation-fixture|test-only-foundation-password|os_session|csrfToken/);
  assert.equal(options.app.runtimeManager.runtimes.size, 0, "no runtime is started by any of these checks");
});

test("a deployment without a knowledge index fails a required search instead of claiming readiness", async (t) => {
  const options = await fixture(t);
  const report = await checkPlatformFoundation(options);
  assert.equal(report.ok, false);
  assert.deepEqual(report.checks.at(-1), { name: "knowledge_search", status: "failed", code: "foundation_knowledge_search_failed" });
});

test("a current OIDC or EviMed cookie can be checked without collecting another password", async (t) => {
  const options = await fixture(t);
  const login = await fetch(`${options.baseUrl}/api/auth/login`, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ username: options.username, password: options.password }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const report = await checkPlatformFoundation({ baseUrl: options.baseUrl, cookie, requireSearch: false });
  assert.equal(report.ok, true);
  assert.doesNotMatch(JSON.stringify(report), /os_session|foundation-fixture/);
});

test("failed credentials and transport errors never expose the supplied secret or the upstream error", async (t) => {
  const options = await fixture(t);
  const rejected = await checkPlatformFoundation({ ...options, password: "incorrect-test-password" });
  assert.equal(rejected.ok, false);
  assert.deepEqual(rejected.checks, [{ name: "authentication", status: "failed", code: "foundation_authentication_failed" }]);
  const unreachable = await checkPlatformFoundation({ ...options,
    fetchImpl: async () => { throw new Error("secret-private-provider-details"); } });
  assert.deepEqual(unreachable.checks, rejected.checks);
  assert.doesNotMatch(JSON.stringify(unreachable), /secret|private|incorrect-test/);
});

test("credential destinations must be a trusted HTTPS origin or local HTTP", () => {
  assert.equal(foundationOrigin("https://example.test"), "https://example.test");
  assert.equal(foundationOrigin("http://127.0.0.1:8787"), "http://127.0.0.1:8787");
  for (const value of ["http://example.test", "https://user:test-only-private@example.test", "https://example.test/app",
    "https://example.test?token=private", "https://example.test/#private", "file:///tmp/private"]) {
    assert.throws(() => foundationOrigin(value));
  }
});
