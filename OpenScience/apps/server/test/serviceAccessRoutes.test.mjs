/**
 * The HTTP surface of unified service access over a real socket: the public key
 * set, minting a token from a login, introspection and audit delivery with a
 * service credential, and reading the trail as a researcher and as an operator.
 */
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { after, before, test } from "node:test";

import { ServiceAccess, serviceSecretDigest } from "../src/serviceAccess.mjs";
import { createServiceAccessRoutes } from "../src/serviceAccessRoutes.mjs";
import { HttpError, parseCookies, sendError } from "../src/security.mjs";

const sessionKey = (cookie) => createHash("sha256").update(cookie).digest("hex");
const COOKIES = { "alice-cookie": "alice", "bob-cookie": "bob" };

const store = {
  sessions: new Map(Object.entries(COOKIES).map(([cookie, user]) => [sessionKey(cookie), user])),
  userFrom(req) {
    const cookie = parseCookies(req.headers.cookie ?? "").get("sid");
    const userId = cookie ? this.sessions.get(sessionKey(cookie)) : null;
    if (!userId) throw new HttpError(401, "unauthorized", "Authentication required.");
    return { id: userId };
  },
  async ensureSessionUser(req) { return { user: this.userFrom(req), session: { csrfToken: "csrf" } }; },
  async ensureUser(req) { return this.userFrom(req); },
  async sessionUserId(reference) { return this.sessions.get(reference) ?? null; },
  async userById(id) { return ["alice", "bob"].includes(id) ? { id } : null; },
  evimedIds: new Map([["alice", "5666564418381549568"]]),
  async evimedUserIdOf(id) { return this.evimedIds.get(id) ?? null; },
};

const recorded = [];
const listed = [];
const auditLog = {
  async record(service, event) { recorded.push({ service, ...event }); return true; },
  async ingest(service, events) { return { accepted: events.length, duplicates: 0, service }; },
  async list(filters) { listed.push(filters); return { events: [], nextCursor: null }; },
};

const access = new ServiceAccess({
  signingKey: generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  clients: JSON.stringify({ "drug-safety": serviceSecretDigest("drug-secret") }),
  operatorUsers: ["bob"],
  store,
});

const { gateway, routes } = createServiceAccessRoutes({
  store,
  access,
  auditLog,
  clientAddress: () => "203.0.113.5",
  requestId: () => "req_test",
  sessionReferenceOf: (req) => {
    const cookie = parseCookies(req.headers.cookie ?? "").get("sid");
    return cookie ? sessionKey(cookie) : null;
  },
});

let server;
let base;
before(async () => {
  server = createServer(async (req, res) => {
    try {
      if (await gateway(req, res)) return;
      if (await routes(req, res)) return;
      throw new HttpError(404, "not_found", "Route not found.");
    } catch (error) {
      sendError(res, error);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((resolve) => server.close(resolve)));

const asUser = (cookie) => ({ cookie: `sid=${cookie}` });
const asService = (secret, service = "drug-safety") => ({ authorization: `Bearer ${secret}`, "x-evimed-service": service, "content-type": "application/json" });

test("the public key set needs no login", async () => {
  const response = await fetch(`${base}/api/service-auth/keys`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /public/);
  assert.equal((await response.json()).keys[0].alg, "EdDSA");
  assert.equal((await fetch(`${base}/api/service-auth/keys`, { method: "POST" })).status, 405);
});

test("a signed-in person mints a token, introspected live by a service and recorded in the trail", async () => {
  const minted = await fetch(`${base}/api/service-auth/token`, { method: "POST", headers: asUser("alice-cookie") });
  assert.equal(minted.status, 200);
  assert.equal(minted.headers.get("cache-control"), "private, no-store");
  const { data } = await minted.json();
  assert.equal(data.tokenType, "Bearer");
  assert.equal(JSON.parse(Buffer.from(data.token.split(".")[1], "base64url").toString()).evimed_user_id, "5666564418381549568");
  const issue = recorded.find((event) => event.action === "service-auth.token.issue" && event.tokenId === data.tokenId);
  assert.ok(issue, "the issue is in the trail");
  assert.equal(issue.service, "control-plane");
  assert.equal(issue.userId, "alice");
  assert.equal(issue.clientIp, "203.0.113.5");

  const introspected = await fetch(`${base}/internal/service-auth/v1/introspect`, {
    method: "POST", headers: asService("drug-secret"), body: JSON.stringify({ token: data.token }),
  });
  assert.equal(introspected.status, 200);
  const live = (await introspected.json()).data;
  assert.equal(live.active, true);
  assert.equal(live.sub, "alice");

  store.sessions.delete(sessionKey("alice-cookie"));
  const afterLogout = await fetch(`${base}/internal/service-auth/v1/introspect`, {
    method: "POST", headers: asService("drug-secret"), body: JSON.stringify({ token: data.token }),
  });
  assert.equal((await afterLogout.json()).data.active, false, "signing out ends the token");
  store.sessions.set(sessionKey("alice-cookie"), "alice");
});

test("no login, no token; a scope beyond the account is refused and recorded as denied", async () => {
  assert.equal((await fetch(`${base}/api/service-auth/token`, { method: "POST" })).status, 401);
  const denied = await fetch(`${base}/api/service-auth/token`, {
    method: "POST", headers: { ...asUser("alice-cookie"), "content-type": "application/json" }, body: JSON.stringify({ scope: ["audit.read.all"] }),
  });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, "service_token_scope_denied");
  assert.ok(recorded.some((event) => event.action === "service-auth.token.issue" && event.outcome === "denied"));
  const extra = await fetch(`${base}/api/service-auth/token`, {
    method: "POST", headers: { ...asUser("alice-cookie"), "content-type": "application/json" }, body: JSON.stringify({ userId: "bob" }),
  });
  assert.equal(extra.status, 400, "identity never comes from the body");
  const forged = await fetch(`${base}/api/service-auth/token`, {
    method: "POST", headers: { ...asUser("alice-cookie"), "content-type": "application/json" },
    body: JSON.stringify({ evimed_user_id: "1" }),
  });
  assert.equal(forged.status, 400);
});

test("service tokens omit identities for other accounts and bind EviMed identity to the current mapping", async () => {
  const tokenFor = async (cookie) => {
    const response = await fetch(`${base}/api/service-auth/token`, { method: "POST", headers: asUser(cookie) });
    assert.equal(response.status, 200);
    return (await response.json()).data.token;
  };
  const bob = await tokenFor("bob-cookie");
  assert.equal(Object.hasOwn(JSON.parse(Buffer.from(bob.split(".")[1], "base64url").toString()), "evimed_user_id"), false);
  const alice = await tokenFor("alice-cookie");
  assert.equal((await access.introspect(alice)).active, true);
  store.evimedIds.set("alice", "5666564418381549569");
  assert.equal((await access.introspect(alice)).active, false);
  store.evimedIds.delete("alice");
  assert.equal((await access.introspect(alice)).active, false);
  store.evimedIds.set("alice", "5666564418381549568");
});

test("an invalid or unavailable optional EviMed mapping does not prevent issuing ordinary service tokens", async () => {
  const originalLookup = store.evimedUserIdOf;
  try {
    for (const [lookup, code] of [
      [async () => "legacy-opaque-id", "service_evimed_identity_invalid"],
      [async () => { throw new Error("sensitive database error"); }, "service_evimed_identity_unavailable"],
    ]) {
      store.evimedUserIdOf = lookup;
      const response = await fetch(`${base}/api/service-auth/token`, { method: "POST", headers: asUser("alice-cookie") });
      assert.equal(response.status, 200);
      const token = (await response.json()).data.token;
      const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
      assert.equal(Object.hasOwn(claims, "evimed_user_id"), false);
      assert.equal((await access.introspect(token)).active, true);
      const event = recorded.findLast((item) => item.action === "service-auth.identity.lookup");
      assert.equal(event.detail.code, code);
      assert.doesNotMatch(JSON.stringify(event), /legacy-opaque-id|sensitive database error/);
    }
  } finally {
    store.evimedUserIdOf = originalLookup;
  }
});

test("introspection and audit delivery need a service credential", async () => {
  const anonymous = await fetch(`${base}/internal/service-auth/v1/introspect`, { method: "POST", body: JSON.stringify({ token: "x" }) });
  assert.equal(anonymous.status, 401);
  const wrong = await fetch(`${base}/internal/service-audit/v1/events`, { method: "POST", headers: asService("guess"), body: JSON.stringify({ events: [] }) });
  assert.equal(wrong.status, 401);
  const delivered = await fetch(`${base}/internal/service-audit/v1/events`, {
    method: "POST", headers: asService("drug-secret"), body: JSON.stringify({ events: [{ id: randomUUID() }] }),
  });
  assert.equal(delivered.status, 200);
  assert.equal((await delivered.json()).data.service, "drug-safety", "events land under the authenticated service");
});

test("a researcher reads their own trail only; an operator may read anyone's", async () => {
  const own = await fetch(`${base}/api/service-audit/events?service=drug-safety&limit=10`, { headers: asUser("alice-cookie") });
  assert.equal(own.status, 200);
  assert.equal(listed.at(-1).userId, "alice");
  assert.equal(listed.at(-1).service, "drug-safety");
  const other = await fetch(`${base}/api/service-audit/events?userId=bob`, { headers: asUser("alice-cookie") });
  assert.equal(other.status, 403);
  const operatorAll = await fetch(`${base}/api/service-audit/events`, { headers: asUser("bob-cookie") });
  assert.equal(operatorAll.status, 200);
  assert.equal(listed.at(-1).userId, null);
  const operatorOne = await fetch(`${base}/api/service-audit/events?userId=alice&outcome=denied`, { headers: asUser("bob-cookie") });
  assert.equal(operatorOne.status, 200);
  assert.equal(listed.at(-1).userId, "alice");
  assert.equal(listed.at(-1).outcome, "denied");
  for (const query of ["service=unknown", "outcome=maybe", "since=yesterday", "limit=0", "action=Bad"]) {
    assert.equal((await fetch(`${base}/api/service-audit/events?${query}`, { headers: asUser("alice-cookie") })).status, 400, query);
  }
});

test("a person can see the roles and permissions their token will carry", async () => {
  const response = await fetch(`${base}/api/service-auth/permissions`, { headers: asUser("bob-cookie") });
  const { data } = await response.json();
  assert.deepEqual(data.roles, ["operator", "researcher"]);
  assert.ok(data.scope.includes("jobs.delete.any"));
  assert.ok(data.services["peer-review"].includes("peer-review.submit"));
});
