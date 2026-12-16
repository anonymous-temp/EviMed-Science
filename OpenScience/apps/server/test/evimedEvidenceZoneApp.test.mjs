import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createWebApiApp } from "../src/server.mjs";

test("legacy evidence zones are wired to the authenticated account boundary independently of platform frontier zones", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "evimed-evidence-zone-app-"));
  const token = "synthetic-evidence-zone-account-credential";
  const json = data => new Response(JSON.stringify({ code: 200, data }));
  const calls = [];
  const app = createWebApiApp({
    dataDir, port: 0, localAutoConfig: false, runtimeMode: "mock", authMode: "local",
    evimedAuthEnabled: true, evimedAccountApiBaseUrl: "https://accounts.example.test/api-evimed",
    evimedUserIntrospectUrl: "https://accounts.example.test/api-evimed/system/v2/profile/info",
    evimedApiKey: "", evimedApiKeyFile: "",
    modelGatewaySigningSecret: "synthetic-session-encryption-secret-for-evidence-zones",
    evimedAccountFetch: async () => json({ token }),
    evimedIntrospectFetch: async () => json({ userId: "evidence-zone-reader", nickName: "Reader" }),
    evimedSearchFetch: async (url, init) => {
      calls.push(new URL(url).pathname);
      assert.equal(new Headers(init.headers).get("token"), token);
      assert.equal(init.method, "GET");
      return json([{ id: "topic-1", title: "Clinical evidence", describe: "Published research", token }]);
    },
  });
  try {
    const address = await app.listen(0, "127.0.0.1");
    const base = `http://127.0.0.1:${address.port}`;
    const endpoint = `${base}/api/evimed-evidence-zone/recommend`;
    assert.equal((await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
    const login = await fetch(`${base}/api/auth/evimed/password-login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "reader", password: "SyntheticPassword123" }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().find(value => value.startsWith("os_session="))?.split(";")[0];
    const signed = await login.json();
    const headers = { cookie, "content-type": "application/json", "X-Open-Science-CSRF": signed.data.csrfToken };
    const denied = await fetch(endpoint, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}" });
    assert.equal(denied.status, 403);
    assert.equal(calls.length, 0);
    const response = await fetch(endpoint, { method: "POST", headers, body: "{}" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const result = await response.json();
    assert.equal(result.data[0].title, "Clinical evidence");
    assert.equal(JSON.stringify(result).includes(token), false);
    assert.deepEqual(calls, ["/api-evimed/news-api/evidenceWindowController/topic/recommendList"]);
  } finally { await app.close(); await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("factory HTTP operations keep CSRF, session-bound reviews, fixed providers and the legacy publish query", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "evimed-evidence-factory-app-"));
  const token = "synthetic-evidence-factory-account-credential";
  const json = data => new Response(JSON.stringify({ code: 200, data }));
  const calls = [];
  const app = createWebApiApp({
    dataDir, port: 0, localAutoConfig: false, runtimeMode: "mock", authMode: "local",
    evimedAuthEnabled: true, evimedAccountApiBaseUrl: "https://accounts.example.test/api-evimed",
    evimedUserIntrospectUrl: "https://accounts.example.test/api-evimed/system/v2/profile/info",
    evimedEvidenceFactoryApiBaseUrl: "https://factory.example.test/api",
    evimedApiKey: "", evimedApiKeyFile: "",
    modelGatewaySigningSecret: "synthetic-session-encryption-secret-for-evidence-factory",
    evimedAccountFetch: async () => json({ token }),
    evimedIntrospectFetch: async () => json({ userId: "factory-reviewer", nickName: "Reviewer" }),
    evimedSearchFetch: async (url, init) => {
      const target = new URL(url); calls.push({ target, init });
      assert.equal(new Headers(init.headers).get("token"), token);
      if (target.pathname.endsWith("topic/auth")) return json(1);
      if (target.pathname.endsWith("pendingEvidenceList")) return json({ list: [{ infoId: "review-1", evidenceId: "evidence-1", reviewUserId: "upstream-reviewer", infoStatus: 1 }], total: 1, pages: 1 });
      if (target.pathname.endsWith("questions/sensitive")) return json({ outcome: true });
      if (target.pathname.endsWith("process-batch")) return new Response(JSON.stringify({ code: 202, token }), { status: 202 });
      return json({});
    },
  });
  try {
    const address = await app.listen(0, "127.0.0.1");
    const base = `http://127.0.0.1:${address.port}`;
    const login = async () => {
      const response = await fetch(`${base}/api/auth/evimed/password-login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "reviewer", password: "SyntheticPassword123" }) });
      assert.equal(response.status, 200);
      return { cookie: response.headers.getSetCookie().find(value => value.startsWith("os_session="))?.split(";")[0],
        "content-type": "application/json", "X-Open-Science-CSRF": (await response.json()).data.csrfToken };
    };
    const headers = await login();
    const request = (operation, body, suppliedHeaders = headers) => fetch(`${base}/api/evimed-evidence-zone/${operation}`, { method: "POST", headers: suppliedHeaders, body: JSON.stringify(body) });
    const list = await request("pending-review", {});
    assert.equal(list.status, 200);
    assert.equal(list.headers.get("cache-control"), "no-store");
    const { reviewRef } = (await list.json()).data.list[0];
    assert.ok(reviewRef);
    const suggestion = { card_id: "evidence-1", evidence_focus: "Clarify the evidence", reviewRef };
    const before = calls.length;
    assert.equal((await request("regenerate-card", suggestion, { cookie: headers.cookie, "content-type": "application/json" })).status, 403);
    assert.equal(calls.length, before);
    const accepted = await request("regenerate-card", suggestion);
    assert.equal(accepted.status, 200);
    assert.equal(accepted.headers.get("cache-control"), "no-store");
    assert.deepEqual(await accepted.json(), { data: { accepted: true } });
    const generated = calls.at(-1);
    assert.equal(generated.target.href, "https://factory.example.test/api/process-batch");
    assert.deepEqual(JSON.parse(generated.init.body), { card_id: "evidence-1", evidence_focus: "Clarify the evidence" });
    const published = await request("process-review", { infoId: "review-1", reviewUserId: "upstream-reviewer", action: "approve", reviewRef });
    assert.equal(published.status, 200);
    assert.equal(calls.at(-1).init.method, "POST");
    assert.equal(calls.at(-1).init.body, undefined);
    assert.deepEqual(Object.fromEntries(calls.at(-1).target.searchParams), { infoId: "review-1", action: "approve", reviewUserId: "upstream-reviewer" });
    const otherSession = await login();
    const changed = await request("regenerate-card", suggestion, otherSession);
    assert.equal(changed.status, 409);
    assert.equal((await changed.json()).code, "evimed_evidence_factory_review_expired");
  } finally { await app.close(); await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});
