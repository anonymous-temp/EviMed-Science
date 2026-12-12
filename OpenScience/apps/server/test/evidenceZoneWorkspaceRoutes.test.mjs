import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { createEvidenceZoneRoutes } from "../src/evidenceZoneRoutes.mjs";
import { HttpError } from "../src/security.mjs";

function request(method, url, body = undefined) {
  return Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method, url, headers: { "content-type": "application/json" },
  });
}
function response() {
  return { status: 0, headers: {}, body: "", writeHead(status, headers = {}) { this.status = status; this.headers = headers; return this; },
    end(chunk = "") { this.body = String(chunk); }, json() { return JSON.parse(this.body); } };
}
function fixture({ signedIn = true, csrf = true, allowed = true } = {}) {
  const calls = [];
  const store = {
    async ensureSessionUser(req, res, options) {
      calls.push(["session", options]);
      if (!signedIn) throw new HttpError(401, "unauthorized", "Sign in required");
      return { user: { id: "reader-a" } };
    },
    async assertCsrf(req) { calls.push(["csrf", req.method]); if (!csrf && req.method !== "GET") throw new HttpError(403, "csrf_invalid", "Invalid token"); },
  };
  const reads = { async resolveId(user, ref) { calls.push(["resolve", user.id, ref]); return ref === "lung-cancer" ? "zone-lung" : ref; } };
  const workspace = Object.fromEntries(["analyze", "materials", "listPackages", "createPackage", "readPackage"].map(method => [method, async (user, id, input) => {
    const value = input instanceof URLSearchParams ? Object.fromEntries(input) : input;
    calls.push([method, user.id, id, value]); return { method, zoneId: id, input: value };
  }]));
  const routes = createEvidenceZoneRoutes({ store, reads, workspace, service: {}, frontier: { allows: () => allowed },
    config: { frontierEnabled: true }, maxJsonBytes: 65_536 });
  return { routes, calls };
}

test("all workspace/package routes resolve the zone slug after session and CSRF checks", async () => {
  const cases = [
    ["GET", "workspace?function=comparison&q=lung+cancer", "analyze", undefined, { function: "comparison", q: "lung cancer" }],
    ["GET", "package-materials", "materials", undefined, undefined],
    ["GET", "packages", "listPackages", undefined, undefined],
    ["GET", "packages/package-1", "readPackage", undefined, "package-1"],
    ["POST", "packages", "createPackage", { question: "A scoped question", itemIds: ["item-1"] }, { question: "A scoped question", itemIds: ["item-1"] }],
  ];
  for (const [method, suffix, operation, body, expected] of cases) {
    const { routes, calls } = fixture();
    const res = response();
    assert.equal(await routes(request(method, `/api/frontier/zones/lung-cancer/${suffix}`, body), res), true);
    assert.equal(res.status, 200);
    assert.equal(res.headers["Cache-Control"], "private, no-store");
    assert.deepEqual(calls, [["session", { allowDevAuth: false }], ["csrf", method], ["resolve", "reader-a", "lung-cancer"],
      [operation, "reader-a", "zone-lung", expected]]);
    assert.equal(res.json().data.zoneId, "zone-lung");
  }
});

test("unauthenticated requests never resolve zones or invoke workspace operations", async () => {
  for (const [method, suffix] of [["GET", "workspace?function=pipeline"], ["GET", "package-materials"], ["GET", "packages"], ["GET", "packages/package-1"], ["POST", "packages"]]) {
    const { routes, calls } = fixture({ signedIn: false });
    await assert.rejects(routes(request(method, `/api/frontier/zones/zone-lung/${suffix}`, { itemIds: [] }), response()), error => error.status === 401);
    assert.deepEqual(calls, [["session", { allowDevAuth: false }]]);
  }
});

test("package creation requires CSRF before body processing, slug lookup or storage", async () => {
  const { routes, calls } = fixture({ csrf: false });
  await assert.rejects(routes(request("POST", "/api/frontier/zones/lung-cancer/packages", { itemIds: ["item-1"] }), response()), error => error.status === 403);
  assert.deepEqual(calls, [["session", { allowDevAuth: false }], ["csrf", "POST"]]);
});

test("feature access and invalid package paths fail before a workspace operation", async () => {
  const denied = fixture({ allowed: false });
  await assert.rejects(denied.routes(request("GET", "/api/frontier/zones/zone-lung/packages"), response()), error => error.code === "frontier_not_enabled");
  assert.equal(denied.calls.length, 2);
  const malformed = fixture();
  await assert.rejects(malformed.routes(request("GET", "/api/frontier/zones/zone-lung/packages/a%2Fb"), response()), error => error.status === 400);
  assert.equal(malformed.calls.length, 2);
  const unsupported = fixture();
  await assert.rejects(unsupported.routes(request("DELETE", "/api/frontier/zones/zone-lung/packages/package-1"), response()), error => error.status === 404);
  assert.ok(!unsupported.calls.some(call => ["readPackage", "createPackage", "listPackages"].includes(call[0])));
});
