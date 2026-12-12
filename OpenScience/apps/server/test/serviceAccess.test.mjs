/**
 * Unified service access: the policy, the token and its binding to the login
 * session, and the credential a service presents to the control plane.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";

import {
  DEFAULT_SERVICE_POLICY,
  PERMISSION_CATALOG,
  SERVICE_TOKEN_AUDIENCE,
  SERVICE_TOKEN_ISSUER,
  ServiceAccess,
  loadServiceSigningKey,
  openSessionReference,
  parseServiceClients,
  parseServicePolicy,
  resolveServiceAccess,
  sealSessionReference,
  serviceSecretDigest,
  signServiceToken,
  verifyServiceToken,
} from "../src/serviceAccess.mjs";

const pem = () => generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const SESSION = "a".repeat(64);

function fakeStore({ sessions = { [SESSION]: "alice" }, users = ["alice", "bob"] } = {}) {
  return {
    sessions: new Map(Object.entries(sessions)),
    users: new Set(users),
    async sessionUserId(reference) { return this.sessions.get(reference) ?? null; },
    async userById(id) { return this.users.has(id) ? { id } : null; },
  };
}

function access(options = {}) {
  let now = Date.parse("2026-12-04T05:00:00Z");
  const store = options.store ?? fakeStore();
  const instance = new ServiceAccess({
    signingKey: options.signingKey ?? pem(),
    clients: JSON.stringify({ "peer-review": serviceSecretDigest("peer-secret") }),
    operatorUsers: ["bob"],
    store,
    now: () => now,
    ...options.extra,
  });
  return { instance, store, advance: (ms) => { now += ms; }, now: () => now };
}

test("the default policy gives researchers every service on their own work and operators everything", () => {
  const policy = parseServicePolicy(DEFAULT_SERVICE_POLICY);
  const researcher = resolveServiceAccess(policy, { id: "alice" }, ["bob"]);
  assert.deepEqual(researcher.roles, ["researcher"]);
  assert.ok(researcher.scope.includes("peer-review.submit"));
  assert.ok(researcher.scope.includes("audit.read.own"));
  assert.ok(!researcher.scope.includes("audit.read.all"));
  assert.ok(!researcher.scope.includes("jobs.read.any"));
  const operator = resolveServiceAccess(policy, { id: "bob" }, ["bob"]);
  assert.deepEqual(operator.roles, ["operator", "researcher"]);
  assert.deepEqual(operator.scope, [...PERMISSION_CATALOG]);
});

test("a policy file is checked against the closed vocabulary", () => {
  assert.throws(() => parseServicePolicy({ roles: { viewer: ["peer-review.fly"] } }), /unknown permission/);
  assert.throws(() => parseServicePolicy({ roles: { viewer: [] }, defaultRoles: ["ghost"] }), /defaultRoles/);
  assert.throws(() => parseServicePolicy({ roles: { viewer: [] }, defaultRoles: ["viewer"], userRoles: { alice: ["admin"] } }), /userRoles/);
  assert.throws(() => parseServicePolicy({ extra: true }), /unknown keys/);
  const policy = parseServicePolicy({
    defaultRoles: ["viewer"],
    roles: { viewer: ["peer-review.read"], reviewer: ["peer-review.submit", "peer-review.read"] },
    userRoles: { carol: ["reviewer"] },
  });
  assert.deepEqual(resolveServiceAccess(policy, { id: "dave" }).scope, ["peer-review.read"]);
  assert.deepEqual(resolveServiceAccess(policy, { id: "carol" }).scope, ["peer-review.submit", "peer-review.read"]);
});

test("a token verifies with its key and fails on any change, another key, a wrong algorithm or expiry", () => {
  const key = loadServiceSigningKey(pem());
  const now = Date.parse("2026-12-04T05:00:00Z");
  const seconds = Math.floor(now / 1000);
  const claims = { iss: SERVICE_TOKEN_ISSUER, aud: SERVICE_TOKEN_AUDIENCE, sub: "alice", jti: "t1", scope: "peer-review.read", iat: seconds, nbf: seconds, exp: seconds + 60 };
  const token = signServiceToken(key, claims);
  assert.equal(verifyServiceToken(key, token, { now }).sub, "alice");

  const [header, payload, signature] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ ...claims, sub: "bob" })).toString("base64url");
  assert.throws(() => verifyServiceToken(key, `${header}.${forged}.${signature}`, { now }), { code: "service_token_invalid" });
  const none = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT", kid: key.kid })).toString("base64url");
  assert.throws(() => verifyServiceToken(key, `${none}.${payload}.`, { now }), { code: "service_token_invalid" });
  assert.throws(() => verifyServiceToken(loadServiceSigningKey(pem()), token, { now }), { code: "service_token_invalid" });
  assert.throws(() => verifyServiceToken(key, token, { now: now + 61_000 }), { code: "service_token_invalid" });
  assert.throws(() => verifyServiceToken(key, signServiceToken(key, { ...claims, aud: "elsewhere" }), { now }), { code: "service_token_invalid" });
  assert.throws(() => verifyServiceToken(key, "a.b", { now }), { code: "service_token_invalid" });
  assert.throws(() => verifyServiceToken(key, "x".repeat(9000), { now }), { code: "service_token_invalid" });
});

test("the session reference inside a token is sealed: services cannot read it, nobody can change it", () => {
  const key = loadServiceSigningKey(pem());
  const sealed = sealSessionReference(key, `s:${SESSION}`);
  assert.ok(!sealed.includes(SESSION));
  assert.equal(openSessionReference(key, sealed), `s:${SESSION}`);
  const bytes = Buffer.from(sealed, "base64url");
  bytes[14] ^= 1;
  assert.equal(openSessionReference(key, bytes.toString("base64url")), null);
  assert.equal(openSessionReference(loadServiceSigningKey(pem()), sealed), null);
  assert.equal(openSessionReference(key, 42), null);
});

test("a token is live while the login that minted it is, and ends with it", async () => {
  const { instance, store, advance } = access();
  const issued = instance.issue({ id: "alice" }, { sessionReference: SESSION });
  assert.equal(issued.tokenType, "Bearer");
  assert.equal(issued.expiresIn, 900);
  const live = await instance.introspect(issued.token);
  assert.equal(live.active, true);
  assert.equal(live.sub, "alice");
  assert.ok(live.scope.includes("peer-review.submit"));

  store.sessions.delete(SESSION); // signed out
  assert.deepEqual(await instance.introspect(issued.token), { active: false });

  store.sessions.set(SESSION, "alice");
  advance(901_000); // expired
  assert.deepEqual(await instance.introspect(issued.token), { active: false });
});

test("a session that now belongs to someone else, or a user who is gone, ends the token", async () => {
  const { instance, store } = access();
  const issued = instance.issue({ id: "alice" }, { sessionReference: SESSION });
  store.sessions.set(SESSION, "bob");
  assert.equal((await instance.introspect(issued.token)).active, false);
  store.sessions.set(SESSION, "alice");
  store.users.delete("alice");
  assert.equal((await instance.introspect(issued.token)).active, false);
  assert.equal((await instance.introspect("garbage")).active, false);
});

test("the EviMed identity is a lossless positive BIGINT string, not a caller-supplied number", () => {
  const { instance } = access();
  const token = instance.issue({ id: "alice" }, { sessionReference: SESSION, evimedUserId: "5666564418381549568" }).token;
  const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
  assert.equal(payload.evimed_user_id, "5666564418381549568");
  for (const invalid of [5666564418381549568, "0", "01", "-1", "9223372036854775808", "abc"]) {
    assert.throws(() => instance.issue({ id: "alice" }, { sessionReference: SESSION, evimedUserId: /** @type {any} */ (invalid) }),
      { code: "service_evimed_identity_invalid" });
  }
});

test("a token never grows: introspection narrows it to what the user still holds", async () => {
  const policy = { defaultRoles: ["researcher"], roles: { researcher: ["peer-review.read"], reviewer: ["peer-review.read", "peer-review.submit"] }, userRoles: { alice: ["reviewer"] } };
  const signingKey = pem();
  const store = fakeStore();
  const before = new ServiceAccess({ signingKey, store, policy });
  const issued = before.issue({ id: "alice" }, { sessionReference: SESSION });
  assert.deepEqual(issued.scope, ["peer-review.submit", "peer-review.read"]);
  // The same deployment after an operator took the reviewer role away.
  const after = new ServiceAccess({ signingKey, store, policy: { ...policy, userRoles: {} } });
  const result = await after.introspect(issued.token);
  assert.equal(result.active, true);
  assert.deepEqual(result.scope, ["peer-review.read"]);
});

test("a client may ask for less than it holds, never more", () => {
  const { instance } = access();
  const narrow = instance.issue({ id: "alice" }, { sessionReference: SESSION, requestedScope: ["peer-review.read"] });
  assert.deepEqual(narrow.scope, ["peer-review.read"]);
  assert.throws(() => instance.issue({ id: "alice" }, { sessionReference: SESSION, requestedScope: ["audit.read.all"] }), { code: "service_token_scope_denied" });
  assert.throws(() => instance.issue({ id: "alice" }, { sessionReference: SESSION, requestedScope: ["nope"] }), { code: "service_token_scope_invalid" });
  assert.throws(() => instance.issue({ id: "alice" }, { sessionReference: SESSION, requestedScope: "peer-review.read" }), { code: "service_token_scope_invalid" });
});

test("a device login gets a token bound to the account rather than a session", async () => {
  const { instance } = access();
  const issued = instance.issue({ id: "alice" }, { sessionReference: null });
  assert.equal((await instance.introspect(issued.token)).active, true);
});

test("without a valid signing key nothing is issued and the reason is named", () => {
  const missing = new ServiceAccess({ store: fakeStore() });
  assert.equal(missing.enabled, false);
  assert.throws(() => missing.issue({ id: "alice" }, { sessionReference: SESSION }), { code: "service_auth_unconfigured" });
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const wrong = new ServiceAccess({ signingKey: rsa, store: fakeStore() });
  assert.deepEqual(wrong.status().problems, ["service_token_signing_key_invalid"]);
  const badPolicy = new ServiceAccess({ signingKey: pem(), store: fakeStore(), policy: { roles: { x: ["bogus"] } } });
  assert.deepEqual(badPolicy.status().problems, ["service_policy_invalid"]);
  assert.equal(badPolicy.enabled, false, "a policy that does not load never falls back to granting the default");
});

test("a service authenticates with its own secret, compared by digest", () => {
  const { instance } = access();
  const req = (secret, service = "peer-review") => ({ headers: { authorization: `Bearer ${secret}`, "x-evimed-service": service } });
  assert.equal(instance.authenticateService(req("peer-secret")), "peer-review");
  assert.throws(() => instance.authenticateService(req("wrong")), { code: "service_client_unauthorized" });
  assert.throws(() => instance.authenticateService(req("peer-secret", "drug-safety")), { code: "service_client_unauthorized" });
  assert.throws(() => instance.authenticateService({ headers: {} }), { code: "service_client_unauthorized" });
});

test("the credential file holds digests only, for known services", () => {
  assert.throws(() => parseServiceClients(JSON.stringify({ "peer-review": "plain-secret" })), /sha256/);
  assert.throws(() => parseServiceClients(JSON.stringify({ "mystery-service": serviceSecretDigest("x") })), /unknown service/);
  assert.deepEqual(Object.keys(parseServiceClients(JSON.stringify({ "drug-safety": serviceSecretDigest("x") }))), ["drug-safety"]);
});

test("the public key set carries the key id tokens name", () => {
  const { instance } = access();
  const { keys } = instance.keySet();
  assert.equal(keys.length, 1);
  assert.equal(keys[0].kty, "OKP");
  assert.equal(keys[0].crv, "Ed25519");
  const token = instance.issue({ id: "alice" }, { sessionReference: SESSION }).token;
  assert.equal(JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString()).kid, keys[0].kid);
});
