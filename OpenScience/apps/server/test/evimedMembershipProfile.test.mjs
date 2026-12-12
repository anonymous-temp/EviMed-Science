import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { EvimedSearchService } from "../src/evimedSearchService.mjs";
import { EvimedMembershipService, membershipInput } from "../src/evimedMembershipService.mjs";
import { membershipProfileResponse, readMembershipAvatar } from "../src/evimedMembershipProfile.mjs";
import { createEvimedMembershipRoutes } from "../src/evimedMembershipRoutes.mjs";
import { openEvimedSearchReference, sealEvimedSearchReference } from "../src/evimedSessionCredentials.mjs";
import { nodeWebTransport } from "../src/webReadNetwork.mjs";
import { HttpError, sendJson } from "../src/security.mjs";

const config = { evimedAuthEnabled: true, production: false,
  evimedAccountApiBaseUrl: "https://accounts.example.test/api-evimed", evimedUserIntrospectUrl: "https://accounts.example.test/api-evimed/system/profile",
  evimedIntrospectTimeoutMs: 1000, evimedIntrospectCacheTtlMs: 0, modelGatewaySigningSecret: "synthetic-membership-profile-encryption-secret" };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aYxkAAAAASUVORK5CYII=", "base64");
const avatarUrl = "https://image.evimed.com/user/avatar/member.png";
const profile = { accountName: "王猛", title: "中级职称", hospital: { id: "hospital-1", name: "Research Hospital", province: "Province", city: "City", type: 1 },
  office: "Cardiology", career: "Researcher", birthday: "1990-01-02", userName: "ResearchMember", weichatId: "member_wechat" };
const json = (data, code = 200) => new Response(JSON.stringify({ code, data }));

function fixture() {
  let session = { binding: "profile-session", userId: "member", credential: "synthetic-profile-credential", available: true, expiresAt: Date.now() + 60_000 };
  const calls = [], images = [];
  let answer = async ({ url }) => url.pathname.endsWith("sensitive/text") ? json({ outcome: true })
    : url.pathname.endsWith("sensitive/img") ? json({ msg: "合规" })
      : url.pathname.endsWith("profile/avatar") ? json(avatarUrl)
        : url.pathname.endsWith("profile/info") ? json({ ...profile, avatar: avatarUrl, profileProgress: 100 }) : json(null);
  let image = async () => ({ status: 200, headers: { "content-type": "image/png" }, body: png });
  const store = {
    evimedSearchSession: async () => ({ ...session }), evimedUserIdOf: async () => "upstream-member",
    clearEvimedSearchCredential: async () => { session = { ...session, credential: null }; },
    ensureSessionUser: async req => { if (req.headers.cookie !== "session=member") throw new HttpError(401, "unauthorized", "Sign in."); },
    assertCsrf: async req => { if (req.headers["x-open-science-csrf"] !== "csrf") throw new HttpError(403, "csrf_invalid", "Invalid CSRF."); },
  };
  const account = new EvimedSearchService(config, store, { fetchImpl: async (url, init) => {
    const request = { url: new URL(url), init, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body };
    assert.equal(new Headers(init.headers).get("token"), "synthetic-profile-credential");
    calls.push(request); return answer(request);
  } });
  const service = new EvimedMembershipService(account, { avatarTransport: async request => { images.push(request); return image(); } });
  return { service, store, calls, images, session: () => session, reply: value => { answer = value; }, image: value => { image = value; },
    change: value => { session = { ...session, ...value }; }, reference: () => membershipProfileResponse(config, session, { avatar: avatarUrl }).avatarRef };
}

test("profile save checks every visible text and sends exactly the validated eight-field PUT snapshot", async () => {
  const f = fixture(), input = structuredClone(profile);
  const request = f.service.execute({}, {}, "profile-update", input);
  input.office = "Changed while saving"; input.hospital.name = "Changed hospital";
  const result = await request;
  const validations = f.calls.filter(call => call.url.pathname.endsWith("sensitive/text"));
  assert.deepEqual(validations.map(call => call.url.searchParams.get("text")), [profile.userName, profile.accountName, profile.weichatId, profile.career, profile.hospital.name, profile.office]);
  assert.ok(validations.every(call => call.init.method === "GET"));
  const write = f.calls.find(call => call.url.pathname.endsWith("profile/update"));
  assert.equal(write.init.method, "PUT");
  assert.deepEqual(write.body, profile);
  assert.equal(result.saved, true); assert.equal(result.refreshRequired, false);
  assert.equal(result.profile.profileProgress, 100); assert.ok(result.profile.avatarRef);
  assert.equal(result.profile.avatar, undefined);
});

test("unknown or refused moderation cannot save profile fields", async () => {
  for (const [data, code, expected] of [[{ outcome: false }, 200, "evimed_membership_profile_content_rejected"], [{ outcome: "true" }, 200, "evimed_membership_profile_moderation_unavailable"], [{}, 503, "evimed_membership_profile_moderation_unavailable"]]) {
    const f = fixture(); f.reply(async () => json(data, code));
    await assert.rejects(f.service.execute({}, {}, "profile-update", profile), { code: expected });
    assert.ok(f.calls.every(call => call.init.method === "GET"));
  }
});

test("profile credentials, phone/email binding and malformed institutions are refused before transport", async () => {
  const f = fixture();
  for (const value of [{ ...profile, userId: "other" }, { ...profile, phonenumber: "13800000000" }, { ...profile, email: "other@example.test" },
    { ...profile, password: "value" }, { ...profile, avatar: "https://evil.example/a.png" }, { ...profile, accountName: "123" },
    { ...profile, title: "Invented title" }, { ...profile, birthday: "2020-02-31" }, { ...profile, hospital: { name: "Manual", type: 1, province: "Province", city: "", id: "" } }]) {
    await assert.rejects(f.service.execute({}, {}, "profile-update", value), { code: "evimed_membership_invalid_input" });
  }
  assert.equal(f.calls.length, 0);
  assert.doesNotThrow(() => membershipInput("profile-update", { ...profile, hospital: { name: "School", province: "Province", city: "", id: "", type: 2 } }));
  assert.doesNotThrow(() => membershipInput("profile-update", { ...profile, hospital: { name: "Hospital", province: "", city: "", id: "catalogue-1", type: 1 } }));
});

test("a successful save with a failed reread remains saved, while an unconfirmed PUT asks for a refresh", async () => {
  const f = fixture(); f.reply(async ({ url }) => url.pathname.endsWith("sensitive/text") ? json({ outcome: true }) : url.pathname.endsWith("profile/update") ? json(null) : json(null, 503));
  assert.deepEqual(await f.service.execute({}, {}, "profile-update", profile), { saved: true, profile: null, refreshRequired: true });
  const unknown = fixture(); unknown.reply(async ({ url }) => { if (url.pathname.endsWith("sensitive/text")) return json({ outcome: true }); throw new Error("Network interrupted"); });
  await assert.rejects(unknown.service.execute({}, {}, "profile-update", profile), { code: "evimed_membership_profile_update_unknown" });
  assert.equal(unknown.calls.filter(call => call.init.method === "PUT").length, 1);
});

test("institution reads keep the original hospital/school queries and reminder dismissal stays authenticated POST", async () => {
  const f = fixture(); f.reply(async () => json({ list: [{ hospitalId: 1 }], total: 1 }));
  await f.service.execute({}, {}, "institution-search", { type: "hospital", keyword: "Research", pageNum: 2, pageSize: 20 });
  assert.equal(f.calls[0].url.pathname, "/api-evimed/system/v2/profile/institution-catalog/search");
  assert.deepEqual(Object.fromEntries(f.calls[0].url.searchParams), { type: "hospital", keyword: "Research", pageNum: "2", pageSize: "20" });
  await f.service.execute({}, {}, "institution-provinces", { type: "school" });
  assert.deepEqual(Object.fromEntries(f.calls.at(-1).url.searchParams), { type: "school" });
  await f.service.execute({}, {}, "institution-cities", { province: "Province" });
  assert.deepEqual(Object.fromEntries(f.calls.at(-1).url.searchParams), { province: "Province" });
  assert.deepEqual(await f.service.execute({}, {}, "profile-reminder-dismiss", {}), { dismissed: true });
  assert.equal(f.calls.at(-1).init.method, "POST");
  assert.equal(f.calls.at(-1).url.pathname, "/api-evimed/system/v2/profile/reminder/dismiss");
  await assert.rejects(f.service.execute({}, {}, "_profile-text", { text: "private internal operation" }), { code: "not_found" });
});

test("avatar upload moderates the exact bounded PNG bytes, then uses the documented multipart file field", async () => {
  const f = fixture();
  const result = await f.service.execute({}, {}, "profile-avatar", { image: { type: "image/png", base64: png.toString("base64") } });
  assert.equal(result.saved, true); assert.ok(result.avatarRef);
  assert.equal(f.calls.length, 2);
  for (const [index, key, suffix] of [[0, "img", "sensitive/img"], [1, "file", "profile/avatar"]]) {
    const call = f.calls[index]; assert.ok(call.url.pathname.endsWith(suffix)); assert.equal(call.init.method, "POST");
    assert.equal(new Headers(call.init.headers).get("content-type"), null);
    assert.deepEqual([...call.body.keys()], [key]);
    assert.deepEqual(Buffer.from(await call.body.get(key).arrayBuffer()), png);
    assert.equal(call.body.get(key).name, "avatar.png");
  }
  const scope = openEvimedSearchReference(config, f.session(), "membership-profile-avatar", result.avatarRef);
  assert.deepEqual(scope, { url: avatarUrl });
  const denied = fixture(); denied.reply(async () => json({ msg: "不合规" }));
  await assert.rejects(denied.service.execute({}, {}, "profile-avatar", { image: { type: "image/png", base64: png.toString("base64") } }), { code: "evimed_membership_profile_content_rejected" });
  assert.equal(denied.calls.length, 1);
});

test("avatar uploads reject URLs, SVG, MIME mismatch, malformed bytes and oversized bodies before provider calls", async () => {
  const f = fixture();
  for (const image of [{ url: avatarUrl }, { type: "image/svg+xml", base64: Buffer.from("<svg/>").toString("base64") },
    { type: "image/jpeg", base64: png.toString("base64") }, { type: "image/png", base64: "invalid" },
    { type: "image/png", base64: Buffer.alloc(5 * 1024 * 1024 + 1).toString("base64") }]) await assert.rejects(f.service.execute({}, {}, "profile-avatar", { image }), { code: "evimed_membership_invalid_input" });
  assert.equal(f.calls.length, 0);
});

test("profile avatar authority is minted only from provider CDN records and is account/session/purpose bound", async () => {
  const f = fixture();
  const response = await f.service.execute({}, {}, "profile", {});
  assert.ok(response.avatarRef); assert.equal(response.avatar, undefined); assert.equal(f.images.length, 0);
  for (const avatar of ["https://evil.example/avatar.png", "http://image.evimed.com/avatar.png", "https://image.evimed.com:8443/avatar.png", "https://image.evimed.com/avatar.svg", `${avatarUrl}?token=secret`, "https://image.evimed.com/a/../avatar.png", "https://image.evimed.com/a%2fprivate.png"]) {
    const result = membershipProfileResponse(config, f.session(), { avatar, avatarRef: "forged", userName: "Member" });
    assert.equal(result.avatar, undefined); assert.equal(result.avatarRef, null);
  }
  const invalid = [avatarUrl, "forged", `${response.avatarRef}x`,
    sealEvimedSearchReference(config, { ...f.session(), binding: "other" }, "membership-profile-avatar", { url: avatarUrl }),
    sealEvimedSearchReference(config, { ...f.session(), userId: "other" }, "membership-profile-avatar", { url: avatarUrl }),
    sealEvimedSearchReference(config, f.session(), "evidence-zone-logo", { url: avatarUrl })];
  for (const reference of invalid) await assert.rejects(f.service.avatar({}, {}, reference), { code: "evimed_membership_avatar_invalid" });
  assert.equal(f.images.length, 0);
});

test("avatar proxy carries no credentials, refuses unsafe media and stops delivery after session change", async () => {
  const f = fixture(); const reference = f.reference();
  assert.deepEqual(await f.service.avatar({}, {}, reference), { body: png, type: "image/png" });
  assert.deepEqual(f.images[0].headers, { accept: "image/png, image/jpeg, image/gif, image/webp" });
  assert.equal(f.images[0].url.href, avatarUrl);
  for (const response of [{ status: 302, headers: { "content-type": "image/png", location: "https://elsewhere.example" }, body: png },
    { status: 200, headers: { "content-type": "text/html" }, body: png },
    { status: 200, headers: { "content-type": "image/png" }, body: Buffer.from("<script>alert(1)</script>") }]) {
    f.image(async () => response); await assert.rejects(f.service.avatar({}, {}, reference), { code: "evimed_membership_avatar_invalid" });
  }
  f.image(async () => { f.change({ binding: "changed" }); return { status: 200, headers: { "content-type": "image/png" }, body: png }; });
  await assert.rejects(f.service.avatar({}, {}, reference), { code: "evimed_membership_login_required" });
});

test("the avatar network transport rejects private or mixed DNS answers before connecting", async () => {
  const f = fixture();
  for (const addresses of [["127.0.0.1"], ["192.168.1.2"], ["93.184.216.34", "10.0.0.1"]]) {
    const resolved = [];
    const transport = nodeWebTransport({ resolveImpl: async host => { resolved.push(host); return addresses.map(address => ({ address, family: 4 })); } });
    await assert.rejects(readMembershipAvatar(f.service, {}, {}, f.reference(), { transport }), { code: "evimed_membership_avatar_invalid" });
    assert.deepEqual(resolved, ["image.evimed.com"]);
  }
});

test("avatar GET route is same-origin, authenticated, no-store and rejects unbound browser URLs", async () => {
  const f = fixture(), route = createEvimedMembershipRoutes({ store: f.store, service: f.service, maxJsonBytes: 8 * 1024 * 1024 });
  const server = createServer(async (req, res) => { try { if (!await route(req, res)) sendJson(res, 404, {}); } catch (error) { sendJson(res, error.status ?? 500, { code: error.code }); } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/evimed-membership/avatar/`, reference = f.reference(), headers = { cookie: "session=member" };
    assert.equal((await fetch(base + reference)).status, 401);
    assert.equal((await fetch(base + reference, { method: "POST", headers })).status, 405);
    assert.equal((await fetch(base + "forged", { headers })).status, 403);
    assert.equal((await fetch(base + reference + "?url=external", { headers })).status, 404);
    assert.equal(f.images.length, 0);
    const response = await fetch(base + reference, { headers });
    assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("content-type"), "image/png"); assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
