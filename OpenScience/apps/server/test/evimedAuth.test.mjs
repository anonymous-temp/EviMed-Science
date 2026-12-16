// The `evimed` login mode (fusion plan 2026-09-26 §9.2, step one): the EviMed
// shell's signed-in user becomes a Science session without signing in twice.
//
// What these tests hold:
//
// - first sight provisions an account with a personal tenant, every sight after
//   resolves to the same one, and which credential was presented does not
//   change the answer;
// - a credential EviMed refuses mints nothing — including the shape that
//   actually happens, HTTP 200 carrying `code: 401`, which a status-only check
//   would have read as a signed-in user called "认证失败";
// - with the mode off the route is not there and `/api/auth/methods` answers
//   exactly what it answered before;
// - the EviMed credential is never written down: not in a user row, a session,
//   the security ledger or the error ledger;
// - EviMed's sign-out revokes the Science session.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import { createWebApiApp } from "../src/server.mjs";
import { EvimedAuthService, evimedIdentityOf, evimedUserId, validateEvimedAuthSettings } from "../src/evimedAuthService.mjs";
import { createEvimedAuthRoutes } from "../src/evimedAuthRoutes.mjs";

/** Obviously not a key: the platform credential only has to be present and
 *  observable on the wire for these tests. */
const platformKey = "evimed-platform-key-for-tests";
/** The shell's own credential. Every stored byte is searched for this string. */
const shellCredential = "evimed-shell-credential-0e1f2a3b4c5d6e7f";
const introspectPath = "/system/v2/profile/info";

test("existing-account optimization only follows an accepted EviMed identity; changed accounts use the original path", async () => {
  const settings = { evimedAuthEnabled: true, evimedUserIntrospectUrl: "https://issuer.example/profile",
    evimedIntrospectCacheTtlMs: 0, evimedIntrospectTimeoutMs: 3000 };
  let admitted = 0, upserts = 0, outcome = "valid";
  const store = {
    async createExistingEvimedSession(_id, _name, _subject, _req, _res, _credential, onCreate) {
      admitted++;
      if (outcome === "changed") return null;
      onCreate();
      return { user: { id: "verified" }, session: { csrfToken: "csrf" } };
    },
    async upsertEvimedUser() { upserts++; return { id: "changed" }; },
    async createSession() { return { csrfToken: "legacy" }; },
    publicUser: user => user,
  };
  const service = new EvimedAuthService(settings, store, { fetchImpl: async () => outcome === "rejected"
    ? Response.json({ code: 401 }, { status: 401 })
    : Response.json({ code: 200, data: { userId: "12345", nickName: "Doctor" } }) });
  const signin = () => service.createSession({ headers: {} }, {}, { token: shellCredential });
  assert.equal((await signin()).user.id, "verified");
  assert.equal(admitted, 1);
  outcome = "changed";
  assert.equal((await signin()).user.id, "changed");
  assert.equal(upserts, 1);
  outcome = "rejected";
  await assert.rejects(signin, { code: "evimed_credential_rejected" });
  assert.equal(admitted, 2, "a rejected upstream credential reaches neither session path");
});

test("the session audit adds only monotonic phase durations to slow successes and failures", async () => {
  const settings = { evimedAuthEnabled: true, evimedUserIntrospectUrl: "https://issuer.example/profile",
    evimedIntrospectCacheTtlMs: 0, evimedIntrospectTimeoutMs: 3000 };
  for (const { upstreamMs, rejected, createFails, detail } of [
    { upstreamMs: 15 },
    { upstreamMs: 15, rejected: true },
    { upstreamMs: 4900, detail: "preAuditMs=5000 entryMs=20 introspectMs=4900 upsertMs=65 createMs=15" },
    { upstreamMs: 98000, rejected: true, detail: "preAuditMs=98020 entryMs=20 introspectMs=98000 upsertMs=0 createMs=0" },
    { upstreamMs: 4900, createFails: true, detail: "preAuditMs=5000 entryMs=20 introspectMs=4900 upsertMs=65 createMs=15" },
  ]) {
    let ms = 20;
    const logs = [];
    const store = {
      upsertEvimedUser: async () => { ms += 65; return { id: "existing-audit-user" }; },
      createSession: async () => {
        ms += 15;
        if (createFails) throw new Error("private upstream error text");
        return { csrfToken: "private-csrf" };
      },
      publicUser: user => user,
    };
    const service = new EvimedAuthService(settings, store, { fetchImpl: async () => {
      ms += upstreamMs;
      return Response.json({ code: 200, data: { userId: "private-id", nickName: "private-name" } }, { status: rejected ? 401 : 200 });
    } });
    const route = createEvimedAuthRoutes({ store, service, maxJsonBytes: 1024, now: () => BigInt(ms) * 1_000_000n,
      audit: async (action, status, fields) => { logs.push({ action, status, fields }); } });
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ token: shellCredential }))]),
      { method: "POST", url: "/api/auth/evimed/session", headers: { "content-type": "application/json" } });
    const res = { writeHead() {}, end() {} };
    const handled = route(req, res, 0n);
    if (rejected || createFails) await assert.rejects(handled);
    else assert.equal(await handled, true);
    const fields = rejected || createFails ? { code: rejected ? "evimed_credential_rejected" : "internal_error" } : { userId: "existing-audit-user" };
    assert.deepEqual(logs, [{ action: "auth.evimed.session", status: rejected || createFails ? "failed" : "completed",
      fields: { ...fields, ...(detail ? { detail } : {}) } }]);
  }
});

/** A stand-in for EviMed's user endpoint that records what it was asked. */
async function startEvimedUserEndpoint(answer) {
  const requests = [];
  let reply = answer;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    // Only introspections are counted. Anything else that reaches this port —
    // this machine's own port scanner does, which is why `localhostProbeGuard`
    // exists — is answered and ignored, so "EviMed was asked once" stays a
    // statement about EviMed rather than about the port.
    if (url.pathname !== introspectPath) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end("{}");
      return;
    }
    requests.push({
      method: req.method,
      pathname: url.pathname,
      token: req.headers.token ?? null,
      authorization: req.headers.authorization ?? null,
    });
    const { status = 200, body = {} } = reply;
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(reply.raw ?? JSON.stringify(body));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = /** @type {any} */ (server.address());
  return {
    url: `http://127.0.0.1:${address.port}${introspectPath}`,
    requests,
    /** @param {{ status?: number, body?: any, raw?: string }} next */
    answerWith: (next) => { reply = next; },
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve(undefined))),
  };
}

/** The overrides a deployment running the EviMed login mode has. The key file
 *  is pinned empty so the ambient environment cannot decide it. */
function evimedOverrides(introspectUrl, extra = {}) {
  return {
    authMode: "evimed",
    runtimeMode: "mock",
    // Https so the session cookie carries Secure, as it does behind the
    // deployment's own ingress.
    publicUrl: "https://www.evimed.com",
    evimedUserIntrospectUrl: introspectUrl,
    evimedApiKeyFile: "",
    evimedApiKey: platformKey,
    ...extra,
  };
}

async function withApp(overrides, body) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "evimed-auth-"));
  const app = createWebApiApp({ dataDir, port: 0, ...overrides });
  try {
    const address = await app.listen(0, "127.0.0.1");
    await body({ app, dataDir, base: `http://127.0.0.1:${address.port}`, store: /** @type {any} */ (app).store });
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

/** @param {Response} response @param {string} name */
function cookieValue(response, name) {
  const header = response.headers.get("set-cookie") ?? "";
  const match = header.match(new RegExp(`(?:^|,\\s*)${name}=([^;,]*)`));
  return match ? `${name}=${match[1]}` : "";
}

/** @param {string} base @param {{ token?: string, cookie?: string }} presented */
function exchange(base, { token, cookie } = {}) {
  return fetch(`${base}/api/auth/evimed/session`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(token === undefined ? {} : { token }),
  });
}

/** Every byte this deployment wrote down, one entry per file. */
async function storedFiles(dataDir) {
  const parts = [];
  const walk = async (/** @type {string} */ dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if ((await stat(full)).size > 4 * 1024 * 1024) continue;
      parts.push({ file: path.relative(dataDir, full), text: `${full}\n${await readFile(full, "utf8").catch(() => "")}` });
    }
  };
  await walk(dataDir);
  // The walk must prove it walked: an empty read passes every search below.
  assert.ok(parts.length >= 2, `walked ${parts.length} files under the data directory; the walk is broken`);
  return parts;
}

test("the shell's user is provisioned once and resolves to the same account after", async () => {
  const endpoint = await startEvimedUserEndpoint({
    body: { code: 200, msg: "success", data: { userId: 98_211, nickName: "王医生", phone: "13800000000" } },
  });
  try {
    await withApp(evimedOverrides(endpoint.url), async ({ base, dataDir, store }) => {
      const first = await exchange(base, { token: shellCredential });
      assert.equal(first.status, 200);
      const minted = await first.json();
      const expectedId = evimedUserId(
        { introspectUrl: new URL(endpoint.url) },
        "98211",
      );
      assert.equal(minted.data.user.id, expectedId);
      assert.match(minted.data.user.id, /^evimed_[a-f0-9]{40}$/);
      assert.equal(minted.data.user.name, "王医生");
      // A personal tenant of its own, which is what makes the account a tenant
      // boundary rather than a name.
      assert.equal(minted.data.user.tenantId, minted.data.user.id);
      assert.match(minted.data.csrfToken, /^csrf_/);

      // The session is this deployment's own cookie, with the attributes every
      // other login path mints.
      const setCookie = String(first.headers.get("set-cookie") ?? "");
      assert.match(setCookie, /^os_session=/);
      assert.match(setCookie, /HttpOnly/);
      assert.match(setCookie, /SameSite=Lax/);
      assert.match(setCookie, /Secure/);
      const cookie = cookieValue(first, "os_session");

      // The introspection happened server side, with the shell's credential in
      // EviMed's own header and this deployment's platform key as the caller.
      assert.equal(endpoint.requests.length, 1);
      assert.deepEqual(endpoint.requests[0], {
        method: "GET",
        pathname: introspectPath,
        token: shellCredential,
        authorization: `Bearer ${platformKey}`,
      });

      const me = await fetch(`${base}/api/me`, { headers: { Cookie: cookie } });
      assert.equal(me.status, 200);
      const account = (await me.json()).data;
      assert.equal(account.user.id, expectedId);
      assert.equal(account.tenant.id, expectedId);
      assert.equal(account.project.id, "default");

      // Second sight: the same credential is answered from the introspection
      // cache, and it is the same account with a new session.
      const second = await exchange(base, { token: shellCredential });
      assert.equal(second.status, 200);
      assert.equal((await second.json()).data.user.id, expectedId);
      assert.equal(endpoint.requests.length, 1, "the cache answered the repeat rather than asking EviMed again");
      assert.notEqual(cookieValue(second, "os_session"), cookie);

      // A different credential for the same EviMed user: introspected afresh,
      // and still the same Science account — the account follows the identity,
      // not the credential.
      const rotated = await exchange(base, { token: `${shellCredential}-rotated` });
      assert.equal(rotated.status, 200);
      assert.equal((await rotated.json()).data.user.id, expectedId);
      assert.equal(endpoint.requests.length, 2);

      // One account, recorded as an EviMed one so step two of §9.2 can find it,
      // keeping EviMed's own id for the credits client (§14) — on the account
      // record, and not on the user a request carries.
      const users = JSON.parse(await readFile(path.join(dataDir, "users.json"), "utf8"));
      assert.deepEqual(users.users.map((/** @type {any} */ user) => [user.id, user.authType, user.evimedUserId]),
        [[expectedId, "evimed", "98211"]]);
      assert.equal(Object.hasOwn(users.users[0], "passwordHash"), false);
      assert.equal(await store.evimedUserIdOf(expectedId), "98211");
      assert.equal(Object.hasOwn(await store.userById(expectedId), "evimedUserId"), false);
      assert.equal(JSON.stringify(account).includes("98211"), false, "the EviMed id reached a response");
    });
  } finally {
    await endpoint.close();
  }
});

test("EviMed's own id is filled in at the next sign-in and replaced when it changes", async () => {
  const endpoint = await startEvimedUserEndpoint({ body: { code: 200, data: { userId: "40017", nickName: "赵药师" } } });
  try {
    await withApp(evimedOverrides(endpoint.url), async ({ base, dataDir, store }) => {
      const accountId = evimedUserId({ introspectUrl: new URL(endpoint.url) }, "40017");
      // An account provisioned before the id was kept: it has none, so the
      // credits client has nobody to name.
      await store.upsertEvimedUser(accountId, "赵药师");
      assert.equal(await store.evimedUserIdOf(accountId), null);
      assert.equal(await exchange(base, { token: shellCredential }).then((response) => response.status), 200);
      assert.equal(await store.evimedUserIdOf(accountId), "40017");

      // Whatever the record holds, the introspection answer is what is kept.
      await store.upsertEvimedUser(accountId, "赵药师", "stale-40017");
      assert.equal(await store.evimedUserIdOf(accountId), "stale-40017");
      assert.equal(await exchange(base, { token: `${shellCredential}-next` }).then((response) => response.status), 200);
      assert.equal(await store.evimedUserIdOf(accountId), "40017");

      // It survives a restart of the store (the file store reads it back), and
      // an account of another kind never has one.
      const users = JSON.parse(await readFile(path.join(dataDir, "users.json"), "utf8"));
      assert.equal(users.users.find((/** @type {any} */ user) => user.id === accountId)?.evimedUserId, "40017");
      store.usersLoaded = false;
      assert.equal(await store.evimedUserIdOf(accountId), "40017");
      await store.createUser("local-pharmacist", "correct horse battery", "Local");
      assert.equal(await store.evimedUserIdOf("local-pharmacist"), null);
      assert.equal(await store.evimedUserIdOf("nobody"), null);
    });
  } finally {
    await endpoint.close();
  }
});

test("a credential EviMed refuses mints nothing, including the HTTP 200 refusal", async () => {
  const endpoint = await startEvimedUserEndpoint({ status: 401, body: { code: 401, msg: "认证失败" } });
  try {
    await withApp(evimedOverrides(endpoint.url), async ({ base, dataDir }) => {
      for (const reply of [
        { status: 401, body: { code: 401, msg: "认证失败" } },
        // The one that actually happens: HTTP 200 with the business code inside.
        { status: 200, body: { code: 401, msg: "认证失败", data: null } },
        // Answered, and with no user in it.
        { status: 200, body: { code: 200, data: {} } },
      ]) {
        endpoint.answerWith(reply);
        const refused = await exchange(base, { token: shellCredential });
        assert.equal(refused.status, 401, `${JSON.stringify(reply)} must not sign anyone in`);
        assert.equal((await refused.json()).code, "evimed_credential_rejected");
        assert.equal(cookieValue(refused, "os_session"), "", "a refused credential mints no session");
      }

      // No account was created, and no session exists to be used.
      await assert.rejects(
        () => readFile(path.join(dataDir, "users.json"), "utf8"),
        (/** @type {any} */ error) => error.code === "ENOENT",
      );
      const me = await fetch(`${base}/api/me`);
      assert.equal(me.status, 401);

      // A missing credential is refused before anything is asked upstream.
      const asked = endpoint.requests.length;
      const bare = await fetch(`${base}/api/auth/evimed/session`, { method: "POST" });
      assert.equal(bare.status, 400);
      assert.equal((await bare.json()).code, "evimed_credential_missing");
      assert.equal(endpoint.requests.length, asked);
    });
  } finally {
    await endpoint.close();
  }
});

test("with the mode off the route is not there and nothing else changes", async () => {
  const operator = { authMode: "local", runtimeMode: "mock", bootstrapUser: "operator", bootstrapPassword: "operator-account-password" };
  await withApp(operator, async ({ base }) => {
    const refused = await exchange(base, { token: shellCredential });
    assert.equal(refused.status, 404);
    assert.equal((await refused.json()).code, "auth_method_disabled");
    assert.equal(cookieValue(refused, "os_session"), "");

    // The logout route, asked by a caller who does hold a session of this
    // deployment: the route is absent, not unauthorized.
    const login = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: operator.bootstrapUser, password: operator.bootstrapPassword }),
    });
    assert.equal(login.status, 200);
    const cookie = cookieValue(login, "os_session");
    const { csrfToken } = (await login.json()).data;
    const absent = await fetch(`${base}/api/auth/evimed/logout`, {
      method: "POST",
      headers: { Cookie: cookie, "X-Open-Science-CSRF": csrfToken },
    });
    assert.equal(absent.status, 404);
    assert.equal((await absent.json()).code, "auth_method_disabled");
    // And the session it was asked about is untouched.
    assert.equal((await fetch(`${base}/api/me`, { headers: { Cookie: cookie } })).status, 200);

    // The local mode retains the approved open-registration default.
    const methods = await (await fetch(`${base}/api/auth/methods`)).json();
    assert.deepEqual(methods.data, { mode: "local", selfRegistration: true });
  });
});

test("the mode is reported and offered where it is on", async () => {
  const endpoint = await startEvimedUserEndpoint({ body: { code: 200, data: { userId: "42", name: "Reader" } } });
  try {
    await withApp(evimedOverrides(endpoint.url), async ({ base }) => {
      const methods = await (await fetch(`${base}/api/auth/methods`)).json();
      assert.deepEqual(methods.data, {
        mode: "evimed",
        evimed: { sessionUrl: "/api/auth/evimed/session", logoutUrl: "/api/auth/evimed/logout" },
      });
      const readiness = (await (await fetch(`${base}/api/ready`)).json()).data;
      assert.equal(readiness.checks.auth.ok, true);
      assert.equal(readiness.checks.auth.mode, "evimed");
      assert.equal(readiness.checks.auth.evimed.introspectHost, new URL(endpoint.url).host);
      assert.equal(readiness.checks.auth.evimed.platformKey, "configured");
      // Readiness never carries the key itself.
      assert.equal(JSON.stringify(readiness).includes(platformKey), false);
    });
  } finally {
    await endpoint.close();
  }
});

test("the mode fails closed when it is on with nowhere to introspect", async () => {
  await withApp({ authMode: "evimed", runtimeMode: "mock", evimedUserIntrospectUrl: "" }, async ({ base }) => {
    const readiness = (await (await fetch(`${base}/api/ready`)).json()).data;
    assert.equal(readiness.checks.auth.ok, false);
    assert.equal(readiness.checks.auth.code, "evimed_introspect_url_missing");
  });
});

test("the EviMed credential is never written down", async () => {
  const endpoint = await startEvimedUserEndpoint({
    body: { code: 200, data: { userId: "77-541", nickName: "李药师" } },
  });
  try {
    await withApp(evimedOverrides(endpoint.url), async ({ base, dataDir }) => {
      const minted = await exchange(base, { token: shellCredential });
      assert.equal(minted.status, 200);
      // And a failure, because a failure is the other thing that writes a line.
      endpoint.answerWith({ status: 401, body: { code: 401 } });
      const refused = await exchange(base, { token: `${shellCredential}-stale` });
      assert.equal(refused.status, 401);

      const files = await storedFiles(dataDir);
      const written = files.map((part) => part.text).join("\n");
      // The ledgers were written, so the search is looking at something.
      assert.match(written, /auth\.evimed\.session/);
      assert.match(written, /evimed_credential_rejected/);
      for (const secret of [shellCredential, `${shellCredential}-stale`, platformKey]) {
        assert.equal(written.includes(secret), false, `${secret.slice(0, 12)}… was written to disk`);
      }
      // EviMed's own user id is kept on the account record for the credits
      // client (§14), and in no other file: not a session, not a ledger line,
      // not a user's workspace.
      assert.deepEqual(files.filter((part) => part.text.includes("77-541")).map((part) => part.file), ["users.json"]);
    });
  } finally {
    await endpoint.close();
  }
});

test("EviMed's sign-out revokes the Science session", async () => {
  const endpoint = await startEvimedUserEndpoint({ body: { code: 200, data: { userId: "513", nickName: "张医生" } } });
  try {
    await withApp(evimedOverrides(endpoint.url), async ({ base }) => {
      const minted = await exchange(base, { token: shellCredential });
      const cookie = cookieValue(minted, "os_session");
      const { csrfToken } = (await minted.json()).data;
      assert.equal((await fetch(`${base}/api/me`, { headers: { Cookie: cookie } })).status, 200);

      // Without the session's CSRF token it is somebody else's request.
      const forged = await fetch(`${base}/api/auth/evimed/logout`, { method: "POST", headers: { Cookie: cookie } });
      assert.equal(forged.status, 403);
      assert.equal((await fetch(`${base}/api/me`, { headers: { Cookie: cookie } })).status, 200);

      const out = await fetch(`${base}/api/auth/evimed/logout`, {
        method: "POST",
        headers: { Cookie: cookie, "X-Open-Science-CSRF": csrfToken },
      });
      assert.equal(out.status, 200);
      assert.match(String(out.headers.get("set-cookie") ?? ""), /os_session=;[^,]*Max-Age=0/);
      assert.equal((await fetch(`${base}/api/me`, { headers: { Cookie: cookie } })).status, 401);
    });
  } finally {
    await endpoint.close();
  }
});

test("the identity reader accepts the envelope EviMed sends and refuses the rest", () => {
  assert.deepEqual(
    evimedIdentityOf({ code: 200, data: { userId: 4, nickName: " 王 医生 " } }),
    { userId: "4", name: "王 医生" },
  );
  // A bare identity document, which is what a purpose-built endpoint returns.
  assert.deepEqual(evimedIdentityOf({ sub: "abc", name: "Reader" }), { userId: "abc", name: "Reader" });
  // Named by nobody, but identified: the account is still resolvable.
  assert.deepEqual(evimedIdentityOf({ code: "0", data: { id: "9" } }), { userId: "9", name: "EviMed User" });
  // EviMed registers by phone, so its login fields are commonly the number
  // itself. An account name is written into a user row, every ledger line and
  // every export, so a phone-shaped nickname is not taken as one.
  assert.deepEqual(
    evimedIdentityOf({ code: 200, data: { userId: "9", userName: "13800000000", phone: "13800000000" } }),
    { userId: "9", name: "EviMed User" },
  );
  for (const refused of [
    null,
    "signed in",
    [],
    { code: 401, data: { userId: "9" } },
    { success: false, data: { userId: "9" } },
    { code: 200, data: { userId: "" } },
    { code: 200 },
  ]) {
    assert.equal(evimedIdentityOf(refused), null, `${JSON.stringify(refused)} is not an identity`);
  }
});

test("BIGINT identity tokens stay exact and adjacent original users never share an account", async () => {
  const first = "5773064745007712072";
  const second = "5773064745007712073";
  assert.equal(Number(first), Number(second), "the ordinary JSON Number conversion would collide");
  const endpoint = await startEvimedUserEndpoint({ raw: `{"code":200,"data":{"userId":${first}}}` });
  try {
    await withApp(evimedOverrides(endpoint.url, { evimedIntrospectCacheTtlMs: 0 }), async ({ base, store }) => {
      const one = await exchange(base, { token: `${shellCredential}-bigint-a` });
      assert.equal(one.status, 200);
      const user = (await one.json()).data.user;
      assert.equal(await store.evimedUserIdOf(user.id), first);
      endpoint.answerWith({ body: { code: 200, data: { userId: first } } });
      const quoted = await exchange(base, { token: `${shellCredential}-quoted` });
      assert.equal(quoted.status, 200);
      assert.equal((await quoted.json()).data.user.id, user.id);
      endpoint.answerWith({ raw: `{"code":200,"data":{"user_id":${second},"status":"0","del_flag":"0"}}` });
      const two = await exchange(base, { token: `${shellCredential}-bigint-b` });
      assert.equal(two.status, 200);
      const other = (await two.json()).data.user;
      assert.notEqual(other.id, user.id);
      assert.equal(await store.evimedUserIdOf(other.id), second);
      for (const flags of ['"status":"1"', '"del_flag":"2"', '"delFlag":2']) {
        endpoint.answerWith({ raw: `{"code":200,"data":{"userId":${first},${flags}}}` });
        const refused = await exchange(base, { token: `${shellCredential}-flags-${flags}` });
        assert.equal(refused.status, 401);
        assert.equal(cookieValue(refused, "os_session"), "");
      }
    });
  } finally { await endpoint.close(); }
});

test("an already rounded or malformed identity is refused rather than repaired from another field", () => {
  for (const userId of [Number("5773064745007712072"), 1.5, Infinity, "x".repeat(129), "user\0id"]) {
    assert.equal(evimedIdentityOf({ code: 200, data: { userId, id: "fallback-user" } }), null);
  }
  assert.deepEqual(evimedIdentityOf({ code: 200, data: { user_id: "5773064745007712072", status: "0", del_flag: "0" } }), {
    userId: "5773064745007712072", name: "EviMed User",
  });
});

test("UserProfileInfoVO uses its string id and nickname without importing contact, login or wallet fields", () => {
  const profile = {
    userId: "5773064745007712072", userName: "研究用户", loginName: "legacy-login",
    phonenumber: "13800000000", accountName: "Private account name", email: "private@example.test",
    balance: "123.45", isPay: 1, profileProgress: 80, isProfileCompleted: false,
  };
  assert.deepEqual(evimedIdentityOf({ code: 200, data: profile }), { userId: profile.userId, name: "研究用户" });
  for (const userName of ["", "13800000000", "+86 138-0000-0000", "(86)13800000000"]) {
    assert.deepEqual(evimedIdentityOf({ code: 200, data: { ...profile, userName } }), {
      userId: profile.userId, name: "EviMed User",
    });
  }
});

test("the settings refuse what cannot be used, and the account id is stable", () => {
  const base = {
    evimedAuthEnabled: true,
    evimedUserIntrospectUrl: "https://www.evimed.com/system/v2/profile/info",
    evimedIntrospectTimeoutMs: 5_000,
    evimedIntrospectCacheTtlMs: 60_000,
    publicSourceCredentials: { evimedEvidence: platformKey },
    publicSourceCredentialErrors: { evimedEvidence: null },
  };
  assert.equal(validateEvimedAuthSettings(base).introspectUrl.host, "www.evimed.com");
  for (const [override, code] of [
    [{ evimedAuthEnabled: false }, "evimed_auth_disabled"],
    [{ evimedUserIntrospectUrl: "" }, "evimed_introspect_url_missing"],
    [{ evimedUserIntrospectUrl: "not-a-url" }, "evimed_introspect_url_invalid"],
    [{ evimedUserIntrospectUrl: "https://someone:example@www.evimed.com/x" }, "evimed_introspect_url_invalid"],
    [{ production: true, evimedUserIntrospectUrl: "http://www.evimed.com/x" }, "evimed_introspect_https_required"],
    [{ evimedIntrospectTimeoutMs: 0 }, "evimed_introspect_timeout_invalid"],
    [{ evimedIntrospectCacheTtlMs: -1 }, "evimed_introspect_cache_ttl_invalid"],
    // A key file that cannot be read is a fault with a name of its own; no key
    // at all is not a fault.
    [{ publicSourceCredentialErrors: { evimedEvidence: "public_source_evimed_evidence_file_symlink" } },
      "public_source_evimed_evidence_file_symlink"],
  ]) {
    assert.throws(
      () => validateEvimedAuthSettings({ ...base, ...override }),
      (/** @type {any} */ error) => error?.code === code,
      `${JSON.stringify(override)} must fail with ${code}`,
    );
  }
  assert.equal(validateEvimedAuthSettings({ ...base, publicSourceCredentials: {} }).apiKey, "");

  // The id is the same every time, and different per EviMed installation.
  const here = { introspectUrl: new URL("https://www.evimed.com/system/v2/profile/info") };
  const elsewhere = { introspectUrl: new URL("https://staging.evimed.com/system/v2/profile/info") };
  assert.equal(evimedUserId(here, "98211"), evimedUserId(here, "98211"));
  assert.notEqual(evimedUserId(here, "98211"), evimedUserId(elsewhere, "98211"));
  assert.notEqual(evimedUserId(here, "98211"), evimedUserId(here, "98212"));
  // It carries nothing of EviMed's identifier into our filesystem or ledgers.
  assert.match(evimedUserId(here, "98211"), /^evimed_[a-f0-9]{40}$/);
});

// ───────────────────────── rev-1101: a page on another site cannot sign a visitor in ─────────────────────────

test("the session exchange refuses a cross-site browser request and a body that is not JSON, and asks EviMed nothing", async () => {
  const endpoint = await startEvimedUserEndpoint({ status: 200, body: { code: 200, data: { userId: "40017", nickName: "Dr. Li" } } });
  try {
    await withApp(evimedOverrides(endpoint.url), async ({ base, dataDir }) => {
      const post = (/** @type {Record<string, string>} */ headers, /** @type {string} */ body = JSON.stringify({ token: shellCredential })) =>
        fetch(`${base}/api/auth/evimed/session`, { method: "POST", headers, body });
      // A cross-site page: its Origin is its own, or the browser says cross-site; either way the visitor is not signed in as the attacker.
      for (const headers of [
        { "Content-Type": "application/json", Origin: "https://attacker.example" },
        { "Content-Type": "application/json", Origin: "null" },
        { "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" },
        { "Content-Type": "application/json", Origin: "https://www.evimed.com.attacker.example" },
      ]) {
        const refused = await post(headers);
        assert.equal(refused.status, 403, JSON.stringify(headers));
        assert.equal((await refused.json()).code, "csrf_required");
        assert.equal(cookieValue(refused, "os_session"), "");
      }
      // A cross-site form can only send text: a JSON-looking text/plain body is not a JSON request.
      for (const type of ["text/plain", "application/x-www-form-urlencoded", ""]) {
        const refused = await post(type ? { "Content-Type": type } : {});
        assert.equal(refused.status, 400, type);
        assert.equal((await refused.json()).code, "invalid_json");
      }
      assert.equal(endpoint.requests.length, 0, "no credential was introspected");
      await assert.rejects(() => readFile(path.join(dataDir, "users.json"), "utf8"), (/** @type {any} */ error) => error.code === "ENOENT");

      // The shell on our own origin, the same page by the host it was reached at, and a script with no browser headers all sign in.
      for (const headers of [
        { "Content-Type": "application/json", Origin: "https://www.evimed.com", "Sec-Fetch-Site": "same-origin" },
        { "Content-Type": "application/json", Origin: base },
        { "Content-Type": "application/json" },
      ]) {
        const accepted = await post(headers);
        assert.equal(accepted.status, 200, JSON.stringify(headers));
        assert.match(cookieValue(accepted, "os_session"), /^os_session=.+/);
      }
      // No body at all (the credential is the cookie the browser attached) needs no content type.
      const bare = await fetch(`${base}/api/auth/evimed/session`, { method: "POST", headers: { Origin: "https://www.evimed.com" } });
      assert.equal(bare.status, 400);
      assert.equal((await bare.json()).code, "evimed_credential_missing");
    });
  } finally {
    await endpoint.close();
  }
});

test("local sign-in and registration refuse a cross-site browser request and still take a script that sends no browser headers", async () => {
  const operator = { authMode: "local", runtimeMode: "mock", bootstrapUser: "operator", bootstrapPassword: "operator-account-password", selfRegistrationEnabled: true, publicUrl: "https://www.evimed.com" };
  await withApp(operator, async ({ base }) => {
    const send = (/** @type {string} */ route, /** @type {Record<string, string>} */ headers, /** @type {Record<string, string>} */ body) =>
      fetch(`${base}${route}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    const login = { username: "operator", password: "operator-account-password" };
    for (const headers of [{ Origin: "https://attacker.example" }, { "Sec-Fetch-Site": "cross-site" }, { Origin: "null" }]) {
      for (const [route, body] of [["/api/auth/login", login], ["/api/auth/register", { username: "visitor-x", password: "visitor-password-1" }]]) {
        const refused = await send(route, headers, body);
        assert.equal(refused.status, 403, `${route} ${JSON.stringify(headers)}`);
        assert.equal((await refused.json()).code, "csrf_required");
        assert.equal(cookieValue(refused, "os_session"), "");
      }
    }
    // The page on our own origin, and the drivers, the smoke check and the walk that post with no Origin at all.
    for (const headers of [{ Origin: "https://www.evimed.com", "Sec-Fetch-Site": "same-origin" }, { Origin: base }, {}]) {
      const accepted = await send("/api/auth/login", headers, login);
      assert.equal(accepted.status, 200, JSON.stringify(headers));
      assert.match(cookieValue(accepted, "os_session"), /^os_session=.+/);
    }
    const registered = await send("/api/auth/register", {}, { username: "driver-account", password: "driver-password-1" });
    assert.equal(registered.status, 201);
  });
});

test("an id the EviMed sign-in derives cannot be registered by hand, and the EviMed sign-in itself still makes it", async () => {
  const endpoint = await startEvimedUserEndpoint({ status: 200, body: { code: 200, data: { userId: "98211", nickName: "Dr. Zhang" } } });
  try {
    await withApp(evimedOverrides(endpoint.url, { selfRegistrationEnabled: true, authMode: "local", evimedAuthEnabled: true }), async ({ base, store, dataDir }) => {
      // The id is a hash of the endpoint's origin and the person's EviMed id, which anyone who knows that id can compute.
      const settings = validateEvimedAuthSettings({ evimedUserIntrospectUrl: endpoint.url, evimedAuthEnabled: true, evimedIntrospectTimeoutMs: 5_000, evimedIntrospectCacheTtlMs: 0 });
      const derived = evimedUserId(settings, "98211");
      for (const username of [derived, derived.toUpperCase(), "evimed_anything-at-all"]) {
        const refused = await fetch(`${base}/api/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, password: "registered-password-1" }) });
        assert.equal(refused.status, 400, username);
        assert.equal((await refused.json()).code, "account_name_reserved");
      }
      await assert.rejects(store.createUser(derived, "registered-password-1", "Squatter"), { code: "account_name_reserved" });
      await assert.rejects(readFile(path.join(dataDir, "users.json"), "utf8"), (/** @type {any} */ error) => error.code === "ENOENT", "nothing was made");
      // The person themselves signs in through EviMed and gets the account that id names.
      const signedIn = await exchange(base, { token: shellCredential });
      assert.equal(signedIn.status, 200);
      assert.equal((await signedIn.json()).data.user.id, derived);
      // An ordinary name is still registrable.
      const ordinary = await fetch(`${base}/api/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "dr-zhang", password: "registered-password-1" }) });
      assert.equal(ordinary.status, 201);
    });
  } finally {
    await endpoint.close();
  }
});

test("a frontend on a configured CORS origin signs in even though the browser calls it cross-site, and no other site does", async () => {
  const operator = { authMode: "local", runtimeMode: "mock", bootstrapUser: "operator", bootstrapPassword: "operator-account-password", selfRegistrationEnabled: true,
    publicUrl: "https://www.evimed.com", corsOrigins: ["https://app.example.com"] };
  await withApp(operator, async ({ base }) => {
    const send = (/** @type {string} */ route, /** @type {Record<string, string>} */ headers, /** @type {Record<string, string>} */ body) =>
      fetch(`${base}${route}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    const login = { username: "operator", password: "operator-account-password" };
    // The configured frontend: another site, so the browser says cross-site; its Origin is on the list the CORS answers are given to.
    const accepted = await send("/api/auth/login", { Origin: "https://app.example.com", "Sec-Fetch-Site": "cross-site" }, login);
    assert.equal(accepted.status, 200);
    assert.match(cookieValue(accepted, "os_session"), /^os_session=.+/);
    const registered = await send("/api/auth/register", { Origin: "https://app.example.com", "Sec-Fetch-Site": "cross-site" }, { username: "visitor-cors", password: "visitor-password-1" });
    assert.equal(registered.status, 201);
    // A page of any other site, an origin that only starts like the configured one, and a cross-site request with no origin are still refused.
    for (const headers of [{ Origin: "https://attacker.example", "Sec-Fetch-Site": "cross-site" }, { Origin: "https://app.example.com.attacker.example" },
      { Origin: "http://app.example.com" }, { "Sec-Fetch-Site": "cross-site" }, { Origin: "null", "Sec-Fetch-Site": "cross-site" }]) {
      const refused = await send("/api/auth/login", headers, login);
      assert.equal(refused.status, 403, JSON.stringify(headers));
      assert.equal((await refused.json()).code, "csrf_required");
      assert.equal(cookieValue(refused, "os_session"), "");
    }
  });
});
