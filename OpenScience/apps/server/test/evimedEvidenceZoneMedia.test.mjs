import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { EvimedSearchService } from "../src/evimedSearchService.mjs";
import { EvimedEvidenceZoneService } from "../src/evimedEvidenceZoneService.mjs";
import { createEvimedEvidenceZoneRoutes } from "../src/evimedEvidenceZoneRoutes.mjs";
import { evidenceZoneLogoReferences, fetchValidatedEvidenceZoneLogo, readEvidenceZoneLogo } from "../src/evimedEvidenceZoneMedia.mjs";
import { openEvimedSearchReference, sealEvimedSearchReference } from "../src/evimedSessionCredentials.mjs";
import { nodeWebTransport } from "../src/webReadNetwork.mjs";
import { HttpError, sendJson } from "../src/security.mjs";

const config = {
  evimedAuthEnabled: true, production: false,
  evimedAccountApiBaseUrl: "https://accounts.example.test/api-evimed",
  evimedUserIntrospectUrl: "https://accounts.example.test/api-evimed/system/profile",
  evimedIntrospectTimeoutMs: 1000, evimedIntrospectCacheTtlMs: 0,
  modelGatewaySigningSecret: "synthetic-zone-media-encryption-secret-for-tests",
};
const logo = "https://image.evimed.com/user/evidence/logo/a1b2c3.jpg";
const pngLogo = "https://image.evimed.com/oss/knowledge/evidence/logo/d4e5f6.png";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aYxkAAAAASUVORK5CYII=", "base64");
const jpeg = Buffer.from("ffd8ffe000104a46494600010101012c", "hex");
const imageResponse = (body = png, type = "image/png", status = 200) => ({ status, headers: { "content-type": type }, body });

function fixture() {
  let session = { userId: "reader", binding: "session-1", expiresAt: Date.now() + 60_000, credential: "synthetic-zone-media-credential", available: true };
  let records = [{ id: "own", logo, isMyTopic: 1 }, { id: "other", logo: pngLogo }];
  let image = async () => imageResponse();
  const calls = [];
  const store = {
    evimedSearchSession: async () => ({ ...session }),
    ensureSessionUser: async req => { if (req.headers.cookie !== "session=reader") throw new HttpError(401, "unauthorized", "Sign in."); },
    assertCsrf: async () => { throw new Error("Image reads must not require a CSRF header."); },
  };
  const account = new EvimedSearchService(config, store, { fetchImpl: async () => new Response(JSON.stringify({ code: 200, data: records })) });
  const transport = async request => { calls.push(request); return image(request); };
  const service = new EvimedEvidenceZoneService(account, { logoTransport: transport });
  return { account, store, service, calls, transport, session: () => session,
    changeSession: value => { session = { ...session, ...value }; },
    records: value => { records = value; }, image: value => { image = value; },
    reference: () => evidenceZoneLogoReferences(config, session, { id: "own", logo }).logoRef };
}

test("authenticated directory and info records retain logos and ownership while adding only provider-owned image references", async () => {
  const f = fixture();
  const records = await f.service.execute({}, {}, "recommend", {});
  assert.equal(records[0].logo, logo);
  assert.equal(records[0].isMyTopic, 1);
  assert.equal(records[1].logo, pngLogo);
  for (const row of records) {
    const scope = openEvimedSearchReference(config, f.session(), "evidence-zone-logo", row.logoRef);
    assert.deepEqual(scope, { id: row.id, url: row.logo });
    assert.equal(row.logoRef.includes("image.evimed.com"), false);
    assert.ok(row.logoRef.length < 20_000);
  }
  assert.equal(f.calls.length, 0, "directory reads do not wait on image downloads");
  f.records({ id: "own", logo });
  assert.ok((await f.service.execute({}, {}, "info", { id: "own" })).logoRef);
  assert.deepEqual(evidenceZoneLogoReferences({}, f.session(), { id: "own", logo }), { id: "own", logo });
});

test("missing and disallowed logos cannot inject image authority or break directory results", async () => {
  const invalid = [undefined, "", "/relative.png", "http://image.evimed.com/user/evidence/logo/a.jpg",
    "https://other.example/user/evidence/logo/a.jpg", "https://image.evimed.com.evil.test/user/evidence/logo/a.jpg",
    "https://image.evimed.com:8443/user/evidence/logo/a.jpg", "https://image.evimed.com/private/a.jpg",
    "https://image.evimed.com/user/evidence/logo/a.svg", `${logo}?token=secret`, `${logo}#fragment`,
    "https://image.evimed.com/user/evidence/logo/../a.jpg", "https://image.evimed.com/user/evidence/logo/a%2fsecret.jpg",
    "https://127.0.0.1/user/evidence/logo/a.jpg", "data:image/png;base64,abc"];
  const f = fixture();
  f.records({ list: invalid.map((logo, id) => ({ id, logo, logoRef: "untrusted-provider-reference" })) });
  const result = await f.service.execute({}, {}, "recommend", {});
  assert.equal(result.list.length, invalid.length);
  for (const row of result.list) assert.equal(row.logoRef, undefined);
  assert.equal(f.calls.length, 0);
});

test("image references are purpose-, account-, session- and expiry-bound, never browser-provided URLs", async () => {
  const f = fixture();
  const scope = { id: "own", url: logo };
  const invalid = [logo, "forged", `${f.reference()}x`,
    sealEvimedSearchReference(config, { ...f.session(), binding: "other" }, "evidence-zone-logo", scope),
    sealEvimedSearchReference(config, { ...f.session(), userId: "other" }, "evidence-zone-logo", scope),
    sealEvimedSearchReference(config, { ...f.session(), expiresAt: Date.now() - 1 }, "evidence-zone-logo", scope),
    sealEvimedSearchReference(config, f.session(), "literature", scope),
    sealEvimedSearchReference(config, f.session(), "evidence-zone-logo", { ...scope, url: "https://other.example/a.jpg" }),
  ];
  for (const reference of invalid) await assert.rejects(f.service.logo({}, {}, reference), { code: "evimed_search_reference_invalid" });
  assert.equal(f.calls.length, 0);
});

test("media fetches contain no account or browser credentials and revocation prevents delivery", async () => {
  const f = fixture();
  const reference = f.reference();
  const result = await f.service.logo({ headers: { cookie: "session=reader" } }, {}, reference);
  assert.deepEqual(result, { body: png, type: "image/png" });
  assert.equal(f.calls[0].url.href, logo);
  assert.deepEqual(Object.keys(f.calls[0].headers), ["accept"]);
  assert.equal(f.calls[0].maxBytes, 8 * 1024 * 1024);
  assert.ok(f.calls[0].signal instanceof AbortSignal);
  f.image(async () => { f.changeSession({ credential: null }); return imageResponse(); });
  await assert.rejects(f.service.logo({}, {}, reference), { code: "evimed_search_credential_expired" });
  const count = f.calls.length;
  await assert.rejects(f.service.logo({}, {}, reference), { code: "evimed_search_login_required" });
  assert.equal(f.calls.length, count);
});

test("provider PNG logos containing JPEG bytes return the detected raster type", async () => {
  const f = fixture();
  const reference = evidenceZoneLogoReferences(config, f.session(), { id: "provider-png", logo: pngLogo }).logoRef;
  f.image(async () => imageResponse(jpeg, "image/png"));
  assert.deepEqual(await f.service.logo({}, {}, reference), { body: jpeg, type: "image/jpeg" });
  assert.equal(f.calls[0].url.href, pngLogo);
  f.image(async () => imageResponse(png, "image/jpeg"));
  assert.deepEqual(await f.service.logo({}, {}, reference), { body: png, type: "image/png" });
});

test("only bounded, declared raster images with valid signatures are delivered; redirects are never followed", async () => {
  const f = fixture();
  for (const [body, type] of [[png, "image/png"], [Buffer.from([255, 216, 255, 224]), "image/jpeg"], [Buffer.from("GIF89a1234567"), "image/gif"], [Buffer.from("RIFF1234WEBPVP8 "), "image/webp"]]) {
    f.image(async () => imageResponse(body, type));
    assert.deepEqual((await f.service.logo({}, {}, f.reference())).body, body);
  }
  for (const response of [imageResponse(png, "image/png", 302),
    imageResponse(Buffer.from("<svg/>"), "image/svg+xml"), imageResponse(Buffer.from("<html>private</html>"), "image/png"),
    imageResponse(png, "text/html"), imageResponse(png, "image/svg+xml"), imageResponse(png, "application/octet-stream"), imageResponse(png, ""),
    imageResponse(Buffer.alloc(0)), imageResponse(Buffer.alloc(8 * 1024 * 1024 + 1))]) {
    const before = f.calls.length;
    f.image(async () => response);
    await assert.rejects(f.service.logo({}, {}, f.reference()), { code: "evimed_evidence_zone_invalid_response" });
    assert.equal(f.calls.length, before + 1);
  }
  f.image(async () => { throw new Error("Upstream failure containing private internals"); });
  await assert.rejects(f.service.logo({}, {}, f.reference()), error => error.code === "evimed_evidence_zone_invalid_response" && !error.message.includes("private internals"));
});

test("a missing provider logo falls back to the configured default with the same image checks", async () => {
  const f = fixture();
  f.account.config = { ...config, evidenceZoneSyncDefaultImagePath: pngLogo };
  f.image(async request => request.url.href === logo ? imageResponse(Buffer.from("missing"), "text/html", 404) : imageResponse());
  assert.deepEqual(await f.service.logo({}, {}, f.reference()), { body: png, type: "image/png" });
  assert.deepEqual(f.calls.map(call => call.url.href), [logo, pngLogo]);
  f.account.config = config;
  const defaultBefore = f.calls.length;
  assert.deepEqual(await f.service.logo({}, {}, f.reference()), { body: png, type: "image/png" });
  assert.equal(f.calls[defaultBefore + 1].url.href, "https://image.evimed.com/oss/knowledge/evidence/logo/logo.png");
  f.account.config = { ...config, evidenceZoneSyncDefaultImagePath: pngLogo };
  f.image(async request => request.url.href === logo ? imageResponse(Buffer.from("missing"), "text/html", 404) : imageResponse(Buffer.from("bad"), "image/png"));
  await assert.rejects(f.service.logo({}, {}, f.reference()), { code: "evimed_evidence_zone_invalid_response" });
  f.account.config = { ...config, evidenceZoneSyncDefaultImagePath: "https://private.example.test/default.png" };
  const before = f.calls.length;
  await assert.rejects(f.service.logo({}, {}, f.reference()), { code: "evimed_evidence_zone_invalid_response" });
  assert.equal(f.calls.length, before + 1, "an untrusted fallback is never fetched");
});

test("fetchValidatedEvidenceZoneLogo allows multi-megabyte legacy OSS covers up to 8 MB", async () => {
  const largeJpeg = Buffer.concat([jpeg, Buffer.alloc(3 * 1024 * 1024)]);
  const result = await fetchValidatedEvidenceZoneLogo(pngLogo, {
    transport: async ({ maxBytes }) => {
      assert.equal(maxBytes, 8 * 1024 * 1024);
      return imageResponse(largeJpeg, "image/png");
    },
  });
  assert.equal(result.type, "image/jpeg");
  assert.equal(result.body.length, largeJpeg.length);
});

test("the default pinned transport refuses private and mixed DNS answers for the admitted image host", async () => {
  for (const addresses of [["127.0.0.1"], ["169.254.169.254"], ["93.184.216.34", "10.0.0.1"]]) {
    const f = fixture();
    const resolved = [];
    const transport = nodeWebTransport({ resolveImpl: async host => { resolved.push(host); return addresses.map(address => ({ address, family: 4 })); } });
    await assert.rejects(readEvidenceZoneLogo(f.account, {}, {}, f.reference(), { transport }), { code: "evimed_evidence_zone_invalid_response" });
    assert.deepEqual(resolved, ["image.evimed.com"]);
  }
});

test("the same-origin image route requires a live session and signed GET, with no caching or MIME sniffing", async () => {
  const f = fixture();
  const handler = createEvimedEvidenceZoneRoutes({ store: f.store, service: f.service, maxJsonBytes: 128 * 1024 });
  const server = createServer(async (req, res) => {
    try { if (!await handler(req, res)) sendJson(res, 404, { code: "not_found" }); }
    catch (error) { sendJson(res, error.status ?? 500, { code: error.code }); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/evimed-evidence-zone/logo/`;
    const headers = { cookie: "session=reader" };
    const reference = f.reference();
    for (const [path, init, status] of [[reference, {}, 401], [reference, { method: "POST", headers }, 405],
      [`${reference}?url=elsewhere`, { headers }, 404], ["https://image.evimed.com/a.jpg", { headers }, 404], ["forged", { headers }, 403]]) {
      assert.equal((await fetch(base + path, init)).status, status);
    }
    assert.equal(f.calls.length, 0);
    const response = await fetch(base + reference, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("content-type"), "image/png");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
    f.image(async () => imageResponse(jpeg, "image/png"));
    const corrected = await fetch(base + reference, { headers });
    assert.equal(corrected.status, 200);
    assert.equal(corrected.headers.get("content-type"), "image/jpeg");
    assert.deepEqual(Buffer.from(await corrected.arrayBuffer()), jpeg);
    f.changeSession({ binding: "different-session" });
    assert.equal((await fetch(base + reference, { headers })).status, 403);
    assert.equal(f.calls.length, 2);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
