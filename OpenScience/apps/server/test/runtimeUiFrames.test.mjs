import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createWebApiApp } from "../src/server.mjs";

const shellOrigin = "https://science.example";
const uiOrigin = `${shellOrigin}:8443`;
const config = { publicUrl: shellOrigin, runtimeUiPublicOrigin: uiOrigin, sessionCookieName: "session", modelGatewaySigningSecret: "test-frame-signing-material-32-bytes-long", sessionTtlMs: 3600000 };
const req = { headers: { cookie: "session=login-one" } };
const user = { id: "user-one" };
const project = { id: "project-one", userId: user.id };
const session = { expiresAt: 100000 };

test('delegated frame tickets preserve actor, owner, session and membership incarnation on renewal', async () => {
  const { issueRuntimeUiFrame, renewRuntimeUiFrame, validateRuntimeUiFrame } = await import('../src/runtimeUiFrames.mjs');
  const owned = { id: project.id, userId: 'owner' }, delegation = { kind: 'geo', actorId: user.id, ownerId: 'owner',
    controlProjectId: project.id, geoProjectId: 'geo-exact', rootSessionId: 'shared-session', actorCreatedAt: 'actor-time',
    ownerCreatedAt: 'owner-time', projectCreatedAt: 'project-time', geoCreatedAt: 'geo-time', membershipEpoch: 'a'.repeat(64) };
  assert.throws(() => issueRuntimeUiFrame({ config, req, user, session, project: owned, now: 1000 }));
  const frame = issueRuntimeUiFrame({ config, req, user, session, project: owned, delegation, now: 1000 });
  assert.equal(frame.claims.version, 2); assert.notEqual(frame.claims.version, 1);
  const cookieReq = { headers: { cookie: `${req.headers.cookie}; ${frame.cookie.split(';')[0]}` } };
  const parsed = validateRuntimeUiFrame({ config, req: cookieReq, user, session, frameId: frame.frameId, now: 1001 });
  assert.deepEqual(parsed.delegation, delegation);
  const renewal = renewRuntimeUiFrame({ config, req, user, session, frameId: frame.frameId, renewalToken: frame.renewalToken, now: 2000 });
  assert.deepEqual(renewal.claims.delegation, delegation); assert.equal(renewal.claims.version, 2);
  for (const change of [{ ownerId: 'foreign' }, { actorId: 'other' }, { membershipEpoch: null }, { rootSessionId: '../foreign' }, { extra: true }]) {
    assert.throws(() => issueRuntimeUiFrame({ config, req, user, session, project: owned, delegation: { ...delegation, ...change }, now: 1000 }));
  }
});

async function frameApi(t, overrides = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "evimed-frame-api-"));
  const app = createWebApiApp({ ...config, dataDir, devAuth: true, runtimeMode: "mock", runtimeUiProxyEnabled: true, ...overrides });
  const address = await app.listen(0, "127.0.0.1");
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const base = `http://127.0.0.1:${address.port}`;
  const me = await fetch(`${base}/api/me`);
  const cookie = me.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  const csrfToken = (await me.json()).data.csrfToken;
  return { app, base, cookie, csrfToken };
}

test("frame creation requires explicit authentication, CSRF and owned project, and returns a path cookie", async (t) => {
  const f = await frameApi(t);
  const create = (body, headers) => fetch(`${f.base}/api/runtime-ui/frames`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  assert.equal((await create({ projectId: "default" }, {})).status, 401);
  assert.equal((await create({ projectId: "default" }, { cookie: f.cookie })).status, 403);
  const headers = { cookie: f.cookie, "x-open-science-csrf": f.csrfToken };
  assert.equal((await create({}, headers)).status, 400);
  assert.equal((await create({ projectId: "foreign" }, headers)).status, 404);
  const response = await create({ projectId: "default" }, headers);
  assert.equal(response.status, 201);
  const { data } = await response.json();
  assert.match(data.frameId, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(data.frameUrl, `${uiOrigin}/__evimed/f/${data.frameId}/`);
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, new RegExp(`^evimed_ui_frame=.+; Path=/__evimed/f/${data.frameId}/; HttpOnly; SameSite=Lax`));
  assert.equal(data.token, undefined);
});

test("signed frame claims bind the login fingerprint and reject tampering, expiry, audience and path substitution", async () => {
  const { issueRuntimeUiFrame, validateRuntimeUiFrame, parseRuntimeUiFramePath } = await import("../src/runtimeUiFrames.mjs");
  const issued = issueRuntimeUiFrame({ config, req, user, session, project, now: 1000 });
  const frameReq = { headers: { cookie: `${req.headers.cookie}; ${issued.cookie.split(";")[0]}` } };
  const claims = validateRuntimeUiFrame({ config, req: frameReq, user, session, frameId: issued.frameId, now: 2000 });
  assert.equal(claims.projectId, project.id);
  assert.equal(claims.expiresAt, session.expiresAt);
  assert.equal(claims.authSessionHash.includes("login-one"), false);
  assert.deepEqual(parseRuntimeUiFramePath(`${issued.prefix}plugins/??bundle&rev=r&a=1&a=2`), { frameId: issued.frameId, prefix: issued.prefix, suffix: "/plugins/??bundle&rev=r&a=1&a=2" });
  for (const [change, code] of [
    [{ now: 100000 }, "runtime_ui_frame_expired"],
    [{ frameId: "a".repeat(32) }, "runtime_ui_frame_invalid"],
    [{ user: { id: "user-two" } }, "runtime_ui_frame_invalid"],
    [{ config: { ...config, runtimeUiPublicOrigin: "https://science.example:9443" } }, "runtime_ui_frame_invalid"],
    [{ req: { headers: { cookie: frameReq.headers.cookie.replace("login-one", "login-two") } } }, "runtime_ui_frame_invalid"],
    [{ req: { headers: { cookie: `${frameReq.headers.cookie}x` } } }, "runtime_ui_frame_invalid"],
    [{ req: { headers: { cookie: req.headers.cookie } } }, "runtime_ui_frame_required"],
    [{ req: { headers: { cookie: `${frameReq.headers.cookie}; ${issued.cookie.split(";")[0]}` } } }, "runtime_ui_frame_invalid"],
  ]) {
    assert.throws(() => validateRuntimeUiFrame({ config, req: frameReq, user, session, frameId: issued.frameId, now: 2000, ...change }), (error) => error.code === code);
  }
  for (const target of ["/", "/api/remote.mux", "/?project=second", "/__evimed/f/bad/api/session/page", `${issued.prefix}../assets/a.js`, `${issued.prefix}%2e%2e/assets/a.js`, `${issued.prefix}%2fapi`]) {
    assert.throws(() => parseRuntimeUiFramePath(target), /frame|path/i);
  }
});

test("a renewal proof restores only the same binding after its short cookie expires", async () => {
  const { issueRuntimeUiFrame, renewRuntimeUiFrame, validateRuntimeUiFrame } = await import("../src/runtimeUiFrames.mjs");
  const limited = { ...config, runtimeUiFrameTtlMs: 5_000 };
  const issued = issueRuntimeUiFrame({ config: limited, req, user, session, project, now: 1000 });
  assert.equal(typeof issued.renewalToken, "string");
  const renewed = renewRuntimeUiFrame({ config: limited, req, user, session, frameId: issued.frameId, renewalToken: issued.renewalToken, now: 7000 });
  assert.equal(renewed.frameId, issued.frameId);
  assert.equal(renewed.frameUrl, issued.frameUrl);
  assert.equal(renewed.expiresAt, 12000);
  const renewedReq = { headers: { cookie: `${req.headers.cookie}; ${renewed.cookie.split(";")[0]}` } };
  assert.equal(validateRuntimeUiFrame({ config: limited, req: renewedReq, user, session, frameId: issued.frameId, now: 7001 }).projectId, project.id);
  assert.throws(() => validateRuntimeUiFrame({ config: limited, req: { headers: { cookie: `${req.headers.cookie}; evimed_ui_frame=${issued.renewalToken}` } }, user, session, frameId: issued.frameId, now: 7001 }));
  for (const change of [
    { frameId: "a".repeat(32) }, { user: { id: "another-user" } },
    { req: { headers: { cookie: "session=another-login" } } },
    { config: { ...limited, runtimeUiPublicOrigin: "https://science.example:9443" } },
    { renewalToken: issued.cookie.split(";")[0].split("=")[1] }, { now: session.expiresAt },
  ]) assert.throws(() => renewRuntimeUiFrame({ config: limited, req, user, session, frameId: issued.frameId, renewalToken: issued.renewalToken, now: 7000, ...change }));
});

test("frame renewal requires the original proof plus live authentication, CSRF and project access", async (t) => {
  const f = await frameApi(t);
  const headers = { cookie: f.cookie, "content-type": "application/json", "x-open-science-csrf": f.csrfToken };
  const created = await fetch(`${f.base}/api/runtime-ui/frames`, { method: "POST", headers, body: JSON.stringify({ projectId: "default" }) });
  const frame = (await created.json()).data;
  const renew = (requestHeaders, body, id = frame.frameId) => fetch(`${f.base}/api/runtime-ui/frames/${id}/renew`, { method: "POST", headers: requestHeaders, body: JSON.stringify(body) });
  const proof = { renewalToken: frame.renewalToken };
  assert.equal((await renew({}, proof)).status, 401);
  assert.equal((await renew({ cookie: f.cookie, "content-type": "application/json" }, proof)).status, 403);
  assert.notEqual((await renew(headers, { projectId: "default" })).status, 200);
  const response = await renew(headers, proof);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data.frameId, frame.frameId);
  assert.match(response.headers.get("set-cookie"), new RegExp(`Path=/__evimed/f/${frame.frameId}/;`));
  assert.notEqual((await renew(headers, proof, "a".repeat(32))).status, 200);
  await f.app.store.logout({ headers: { cookie: f.cookie } });
  assert.equal((await renew(headers, proof)).status, 401);
});

test("production frame signing fails closed without stable protected material and deployment origins must share host", async () => {
  const { issueRuntimeUiFrame } = await import("../src/runtimeUiFrames.mjs");
  for (const overrides of [
    { production: true, modelGatewaySigningSecret: "" },
    { production: true, modelGatewaySigningSecret: "short" },
    { publicUrl: "https://shell.example" },
    { runtimeUiPublicOrigin: shellOrigin },
  ]) assert.throws(() => issueRuntimeUiFrame({ config: { ...config, ...overrides }, req, user, project, session, now: 1000 }));
});

test("the authenticated external bootstrap installs the real browser hook without changing global fetch or starting a runtime", async (t) => {
  const { runInNewContext } = await import("node:vm");
  const f = await frameApi(t);
  let starts = 0;
  f.app.runtimeManager.start = async () => { starts++; throw new Error("bootstrap must not wake runtime"); };
  f.app.runtimeManager.runtimeWorkspaceRoot = () => "/workspace";
  const response = await fetch(`${f.base}/api/runtime-ui/frames`, { method: "POST", headers: { cookie: f.cookie, "content-type": "application/json", "x-open-science-csrf": f.csrfToken }, body: JSON.stringify({ projectId: "default" }) });
  const frame = (await response.json()).data;
  const cookie = `${f.cookie}; ${response.headers.get("set-cookie").split(";")[0]}`;
  const prefix = new URL(frame.frameUrl).pathname;
  const source = await fetch(`http://127.0.0.1:${f.app.runtimeUi.address().port}${prefix}__evimed_bootstrap.js`, { headers: { cookie } });
  assert.equal(source.status, 200);
  assert.match(source.headers.get("content-type"), /text\/javascript/);
  assert.equal(source.headers.get("cache-control"), "private, no-store");
  const requests = [];
  const nativeFetch = async (url, options) => { requests.push([url, options]); return new Response("ok"); };
  const sandbox = { location: { origin: uiOrigin }, URL, fetch: nativeFetch, addEventListener() {}, setTimeout, clearTimeout };
  runInNewContext(await source.text(), sandbox);
  assert.equal(sandbox.fetch, nativeFetch);
  assert.equal(sandbox.__EVIMED_FRAME__.frameId, frame.frameId);
  assert.equal(sandbox.__EVIMED_FRAME__.shellOrigin, shellOrigin);
  assert.equal(sandbox.__EVIMED_FRAME__.cwd, "/workspace", "native create must use the bound runtime workspace");
  assert.ok(Object.isFrozen(sandbox.__EVIMED_FRAME__));
  assert.ok(Object.isFrozen(sandbox.__DSH_TRANSPORT__));
  assert.notEqual(sandbox.__DSH_TRANSPORT__.ownsHost, true);
  const result = await sandbox.__DSH_TRANSPORT__.fetch(new URL("/api/session/page?cursor=a%2Fb", uiOrigin), { method: "POST", body: "native" });
  assert.equal(await result.text(), "ok");
  assert.equal(requests[0][0], `${uiOrigin}${prefix}api/session/page?cursor=a%2Fb`);
  assert.equal(requests[0][1].body, "native");
  assert.equal(starts, 0);
});

test('the clinical boundary alone enables paste-range capture in an authenticated native frame', async t => {
  const f = await frameApi(t, { memoryClinicalSegmentsEnabled:true, memorySourceEnvelopeEnabled:false });
  const response = await fetch(`${f.base}/api/runtime-ui/frames`, { method:'POST',
    headers:{ cookie:f.cookie, 'content-type':'application/json', 'x-open-science-csrf':f.csrfToken }, body:JSON.stringify({ projectId:'default' }) });
  assert.equal(response.status, 201);
  const { frameUrl } = (await response.json()).data;
  const cookie = `${f.cookie}; ${response.headers.get('set-cookie').split(';')[0]}`;
  const script = await fetch(`http://127.0.0.1:${f.app.runtimeUi.address().port}${new URL(frameUrl).pathname}__evimed_bootstrap.js`, { headers:{ cookie } });
  assert.equal(script.status, 200);
  assert.match(await script.text(), /"sourceEnvelope":true/);
});

test("frame release requires login and CSRF, and clears only the named frame cookie path", async (t) => {
  const f = await frameApi(t);
  const headers = { cookie: f.cookie, "content-type": "application/json", "x-open-science-csrf": f.csrfToken };
  const create = async () => {
    const response = await fetch(`${f.base}/api/runtime-ui/frames`, { method: "POST", headers, body: JSON.stringify({ projectId: "default" }) });
    return { ...(await response.json()).data, cookie: response.headers.get("set-cookie").split(";")[0] };
  };
  const a = await create();
  const b = await create();
  const release = (id, requestHeaders) => fetch(`${f.base}/api/runtime-ui/frames/${id}`, { method: "DELETE", headers: requestHeaders });
  assert.equal((await release(a.frameId, {})).status, 401);
  assert.equal((await release(a.frameId, { cookie: f.cookie })).status, 403);
  assert.equal((await release("bad-frame", headers)).status, 400);
  const response = await release(a.frameId, headers);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: true });
  const cleared = response.headers.getSetCookie();
  assert.equal(cleared.length, 1);
  assert.match(cleared[0], new RegExp(`^evimed_ui_frame=; Path=/__evimed/f/${a.frameId}/;`));
  assert.match(cleared[0], /Max-Age=0/);
  assert.ok(!cleared[0].includes(b.frameId));
  assert.equal((await release(a.frameId, headers)).status, 200, "cookie release is idempotent");
  const live = await fetch(`http://127.0.0.1:${f.app.runtimeUi.address().port}${new URL(b.frameUrl).pathname}__evimed_bootstrap.js`, { headers: { cookie: `${f.cookie}; ${b.cookie}` } });
  assert.equal(live.status, 200, "releasing A must not disturb B");
});

test("what a shell may fetch ahead of an opening needs a signed-in session, names the conversation's origin and starts nothing", async (t) => {
  const f = await frameApi(t);
  assert.equal((await fetch(`${f.base}/api/runtime-ui/preload`)).status, 401);
  const answer = async () => (await (await fetch(`${f.base}/api/runtime-ui/preload`, { headers: { cookie: f.cookie } })).json()).data;
  assert.deepEqual(await answer(), { origin: uiOrigin, paths: [] }, "nothing is cached until someone has opened a conversation");
  f.app.runtimeManager.sharedUiAssets.set("/assets/index-abc.js", { immutable: true, status: 200, body: Buffer.alloc(10), gzip: null, contentType: "text/javascript" });
  assert.deepEqual(await answer(), { origin: uiOrigin, paths: ["/__evimed/k/assets/index-abc.js"] });
});
