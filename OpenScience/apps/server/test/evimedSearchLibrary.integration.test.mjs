import assert from "node:assert/strict";
import test from "node:test";
import { databaseUrl, signedIn } from "./helpers/knowledgeBaseApp.mjs";
import { sourceReadable } from "../src/sourceService.mjs";

test("a saved medical record enters the account's ordinary source pipeline once, keeps versions and can be added again after removal", {
  skip: !databaseUrl && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured", timeout: 30_000,
}, async t => {
  const token = "synthetic-record-library-token"; let version = "A";
  const requests = [];
  const ctx = await signedIn({ evimedAuthEnabled: true, evimedAccountApiBaseUrl: "https://accounts.example.test/api-evimed",
    evimedUserIntrospectUrl: "https://accounts.example.test/api-evimed/system/v2/profile/info",
    modelGatewaySigningSecret: "synthetic-record-library-session-signing-secret",
    evimedSearchFetch: async (url, init) => {
      const pathname = new URL(url).pathname; requests.push(pathname);
      assert.equal(init.method, "GET"); assert.equal(new Headers(init.headers).get("token"), token);
      const data = pathname.endsWith("/getCollection") ? { list: [{ literatureId: "record-one", title: "Saved study" }], total: 1 }
        : pathname.endsWith("/selectLiteratureDetails") ? { title: `Saved study ${version}`, abstract: `Current abstract ${version}`, doi: "10.1234/current", url: "https://journal.example/current" }
          : assert.fail("A source import must not request or purchase full text.");
      return new Response(JSON.stringify({ code: 200, data }), { headers: { "content-type": "application/json" } });
    } });
  t.after(ctx.close);
  const sessionHeaders = new Map();
  const response = { setHeader: (key, value) => sessionHeaders.set(key, value), getHeader: key => sessionHeaders.get(key) };
  const user = await ctx.app.store.userById(ctx.user.id);
  const session = await ctx.app.store.createSession(user, { headers: { host: "localhost" }, socket: {} }, response, { evimedCredential: token });
  const cookie = String(sessionHeaders.get("Set-Cookie")).split(";", 1)[0];
  const headers = { "content-type": "application/json", cookie, "x-open-science-csrf": session.csrfToken };
  const api = async (route, method = "GET", body) => {
    const reply = await fetch(`${ctx.base}${route}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: reply.status, ...(await reply.json()) };
  };
  const list = await api("/api/evimed-search/literature/collections", "POST", {});
  assert.equal(list.status, 200);
  const detailRef = list.data.items[0].detailRef;
  const save = () => api("/api/evimed-search/literature/library", "POST", { detailRef });
  const first = await save(); assert.equal(first.status, 200);
  assert.equal(first.data.source.projectId, "evimed-library"); assert.equal(first.data.source.personal, true);
  assert.equal(first.data.source.display.origin, "note"); assert.equal(first.data.reused, false);
  const again = await save(); assert.equal(again.status, 200);
  assert.equal(again.data.source.id, first.data.source.id); assert.equal(again.data.reused, true);
  const note = await api(`/api/sources/${first.data.source.id}/note`);
  assert.match(note.data.body, /Current abstract A/); assert.match(note.data.body, /may not include the complete original/);
  assert.match(note.data.body, /10\.1234\/current/); assert.equal(note.data.body.includes(detailRef), false);
  assert.equal(note.data.body.includes(token), false);
  for (let attempt = 0; attempt < 10; attempt++) {
    await ctx.app.sourceWorker.tick();
    if (sourceReadable((await ctx.app.sourceService.get(user.id, first.data.source.id)).payload)) break;
  }
  assert.equal(sourceReadable((await ctx.app.sourceService.get(user.id, first.data.source.id)).payload), true);
  assert.equal((await api(`/api/library/${first.data.source.id}`, "DELETE")).status, 200);
  assert.equal((await api("/api/library")).data.items.length, 0);
  assert.equal((await save()).status, 200);
  assert.equal((await api("/api/library")).data.items.length, 1);
  version = "B";
  const changed = await save(); assert.equal(changed.status, 200); assert.equal(changed.data.changed, true);
  assert.notEqual(changed.data.source.id, first.data.source.id);
  assert.equal(changed.data.source.payload.familyId, first.data.source.payload.familyId);
  assert.equal(changed.data.source.payload.version, 2);
  const old = await ctx.app.sourceService.get(user.id, first.data.source.id);
  assert.equal(old.payload.publication.current, false);
  assert.match((await api(`/api/sources/${old.id}/note`)).data.body, /Current abstract A/);
  assert.ok(requests.every(path => path.endsWith("/getCollection") || path.endsWith("/selectLiteratureDetails")));
  assert.equal((await api("/api/library/notes", "POST", { title: "Forged", body: "text", stableKey: "forged" })).status, 400);
});
