// The native memory engine wired into the real app: the page reads the engine's files, a deleted project and a deleted account
// take what the engine holds of them, the export carries the engine's pack, the map draws the engine's memories, and the
// readiness report says how many accounts it looked at when it says no account is on both paths.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { unzipSync } from "fflate";

import { nativeFileId } from "../src/nativeMemoryStore.mjs";
import { OpenVikingClient } from "../src/openVikingClient.mjs";
import { OpenVikingSessions } from "../src/openVikingSessions.mjs";
import { migrateMemorySettings } from "../src/memorySettingsPersistence.mjs";
import { createWebApiApp } from "../src/server.mjs";
import { startOpenVikingStub } from "./helpers/openVikingStub.mjs";

const databaseUrl = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (databaseUrl) {
  const url = new URL(databaseUrl);
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(url.hostname));
  assert.match(url.pathname, /evimed_test/);
}
const options = { timeout: 30_000, skip: !databaseUrl && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };
const PASSWORD = "test-only-native-password";

async function fixture(t, { native = true } = {}) {
  const stub = await startOpenVikingStub(t);
  const client = new OpenVikingClient({ openVikingUrl: stub.url, openVikingApiKey: stub.apiKey, openVikingAccount: "evimed" });
  const openVikingSessions = new OpenVikingSessions(client, { timeoutMs: 2_000, fastTimeoutMs: 1_000 });
  const dataDir = await mkdtemp(path.join("/tmp", "evimed-native-app-"));
  const app = createWebApiApp({
    dataDir, port: 0, runtimeMode: "mock", devAuth: false, authMode: "local", bootstrapUser: "", bootstrapPassword: "",
    stateStore: "postgres", requireSharedStateStore: true, databaseUrl,
    // A deployment without the engine has neither the flag nor a sessions client (OpenViking is not configured).
    ...(native ? { memoryEngineEnabled: true, openVikingSessions } : { memoryEngineEnabled: false }),
  });
  await migrateMemorySettings(app.store.database);
  const username = `native${randomUUID().replaceAll("-", "").slice(0, 10)}`;
  const user = await app.store.createUser(username, PASSWORD, "Native fixture");
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await app.store.database.query("DELETE FROM evimed_control.users WHERE id=$1", [user.id]);
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password: PASSWORD }) });
  const auth = await login.json();
  const headers = { "content-type": "application/json", cookie: login.headers.get("set-cookie").split(";")[0], "x-open-science-csrf": auth.data.csrfToken };
  const engineUser = openVikingSessions.engineUser(user.id);
  return { app, base, headers, user, stub, engineUser, sessions: openVikingSessions, seed: (rel, text, extra) => stub.seedMemory(engineUser, rel, text, extra) };
}

/** One entry's bytes out of an uncompressed tar. */
function tarEntry(buffer, wanted) {
  for (let offset = 0; offset + 512 <= buffer.length;) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.subarray(0, 100).toString().replace(/\0.*$/, "");
    const prefix = header.subarray(345, 500).toString().replace(/\0.*$/, "");
    const size = Number.parseInt(header.subarray(124, 136).toString().replace(/\0.*$/, "").trim() || "0", 8);
    if ((prefix ? `${prefix}/${name}` : name) === wanted) return buffer.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`no ${wanted} in the archive`);
}

test("the page reads the engine's files, and the dispatch hands nothing of memory that the engine does not", options, async (t) => {
  const { app, base, headers, user, seed } = await fixture(t);
  seed("preferences/tone.md", "Plain language, no flattery.", { type: "preferences" });
  const profile = await (await fetch(`${base}/api/memory/profile`, { headers })).json();
  assert.equal("engine" in profile.data, false, "one engine: the page says nothing of which");
  assert.equal(profile.data.groups.preference.length, 1);
  assert.equal("engine" in (await (await fetch(`${base}/api/memory/settings`, { headers })).json()).data, false);
  // The run-end extraction and the dispatch's profile give nothing of the engine's own files: the engine does both.
  const project = await app.store.createProject(await app.store.userById(user.id), "memory-profile", "Memory profile");
  assert.equal((await app.residentProfiles.forDispatch(user.id, { projectId: project.id, sessionId: null })).text, "");
});

test("the map draws a native account from the engine's files, with the same document", options, async (t) => {
  const { base, headers, seed } = await fixture(t);
  seed("preferences/tone.md", "Plain language, no flattery.", { type: "preferences" });
  seed("profile.md", "# User\n- A hospital pharmacist", { type: "profile" });
  const map = await (await fetch(`${base}/api/memory/map?include=summary,nodes`, { headers })).json();
  assert.equal(map.data.summary.memories, 2, JSON.stringify(map.data.summary));
  const page = await (await fetch(`${base}/api/memory/profile`, { headers })).json();
  const rows = page.data.records.filter(row => row.status === 'active');
  assert.equal(page.data.activeCount, rows.length);
  assert.equal(map.data.summary.memories, rows.length);
  assert.equal(map.data.nodes.filter(node => node.type === 'memory').length, rows.length);
  assert.equal(page.data.groups.profile.filter(row => row.status === 'active').length, 1);
  assert.ok(!rows.some(row => row.value === 'User'));

  seed('profile.md', '# Mara Santos\n- A hospital pharmacist', { type: 'profile' });
  const named = (await (await fetch(`${base}/api/memory/profile`, { headers })).json()).data;
  const namedMap = (await (await fetch(`${base}/api/memory/map?include=summary,nodes`, { headers })).json()).data;
  assert.equal(named.activeCount, 3, 'a supplied name is an additional personal fact');
  assert.equal(named.activeCount, named.records.filter(row => row.status === 'active').length);
  assert.equal(named.groups.profile.length, 2, 'About you counts the name and the profession');
  assert.equal(namedMap.summary.memories, named.activeCount);
  assert.equal(namedMap.nodes.filter(node => node.type === 'memory').length, named.activeCount);
});

test("deleting a project takes the engine's memories tagged with it and its conversations; the account's own stay", options, async (t) => {
  const { app, base, headers, user, stub, engineUser, seed, sessions } = await fixture(t);
  const projectId = "project-native-delete";
  assert.equal((await fetch(`${base}/api/projects`, { method: "POST", headers, body: JSON.stringify({ id: projectId, name: "Native deletion" }) })).status, 200);
  const tagged = seed("projects/mine.md", "# Mine\n## 目标\n- x", { type: "project_context", tags: [`project=${projectId}`] });
  const other = seed("project_facts/other.md", "Another project's fact.", { type: "project_facts", tags: ["project=another"] });
  const personal = seed("preferences/tone.md", "Plain.", { type: "preferences" });
  await app.nativeMemory.overlay.noteSession(user.id, "dsh-session_1", projectId);
  stub.sessions.set(`${engineUser}/dsh-session_1`, { id: "dsh-session_1", user: engineUser, messages: [], archives: 0, commitCount: 0 });
  stub.files.set(`viking://user/${engineUser}/sessions/dsh-session_1/history/archive_001/messages.jsonl`, "{}");
  assert.equal((await fetch(`${base}/api/projects/${projectId}`, { method: "DELETE", headers, body: JSON.stringify({ confirm: projectId }) })).status, 200);
  assert.equal(await sessions.read(user.id, tagged), null);
  assert.ok(await sessions.read(user.id, other));
  assert.ok(await sessions.read(user.id, personal));
  assert.equal(stub.sessions.has(`${engineUser}/dsh-session_1`), false, "the project's conversation left the engine");
});

test("the export carries the engine's pack, and deleting the account erases what the engine holds of it", options, async (t) => {
  const { app, base, headers, user, stub, engineUser, seed } = await fixture(t);
  seed("preferences/tone.md", "# Writing tone\nPlain.", { type: "preferences" });
  // The account is known to the engine's overlay once a conversation has reached it (a run, the gateway); this fixture writes the file directly.
  await app.nativeMemory.overlay.noteRegistered(user.id);
  const exported = await fetch(`${base}/api/account/export`, { headers });
  assert.equal(exported.status, 200);
  const tar = gunzipSync(Buffer.from(await exported.arrayBuffer()));
  assert.ok(tar.includes(Buffer.from("memory/native-memory.zip")), "the archive names the pack");
  // The pack is built from the current memory bodies behind the withdrawal readers (a manifest and one file per memory,
  // named opaquely), not the engine's raw pack: that one carries stale summaries and bytes a forget already withdrew.
  assert.equal(tar.includes(Buffer.from("PK-stub-pack:1")), false, "the engine's raw pack does not leave through the export");
  const pack = unzipSync(tarEntry(tar, "memory/native-memory.zip"));
  const manifest = JSON.parse(Buffer.from(pack["manifest.json"]).toString());
  assert.deepEqual(manifest.files.map((file) => file.type), ["preferences"], "the manifest lists the one memory by type");
  assert.match(Buffer.from(pack[manifest.files[0].path]).toString(), /Plain\./, "and the pack holds its current body");
  assert.deepEqual(JSON.parse(Buffer.from(pack[manifest.titles]).toString()),
    { schemaVersion: 1, files: [{ path: manifest.files[0].path, title: "Writing tone" }] });
  const deleted = await fetch(`${base}/api/account`, { method: "DELETE", headers, body: JSON.stringify({ confirm: user.id, password: PASSWORD }) });
  assert.equal(deleted.status, 200, await deleted.clone().text());
  assert.equal(stub.users.has(engineUser), false, "the engine no longer knows the account");
  assert.ok(![...stub.files.keys()].some((uri) => uri.startsWith(`viking://user/${engineUser}/`)), "and holds none of its files");
});

test("readiness says the memory engine is on, and what the overlay's worker did on its last pass", options, async (t) => {
  const { base, headers } = await fixture(t);
  const ready = await (await fetch(`${base}/api/ready`, { headers })).json();
  const memory = (ready.data?.checks ?? ready.checks ?? ready.data ?? {}).memory;
  assert.equal(memory?.engine, "on", JSON.stringify(ready).slice(0, 400));
  assert.ok(memory.native?.worker, "the worker's last pass is reported, never required");
  assert.equal("enginePaths" in memory.native, false, "there is no second path to walk");
});

test("with no memory engine, the memory page and the remember action say so by name, and readiness says memory is off", options, async (t) => {
  const { base, headers } = await fixture(t, { native: false });
  const profile = await fetch(`${base}/api/memory/profile`, { headers });
  assert.equal(profile.status, 503);
  assert.equal((await profile.json()).code, "memory_engine_unavailable");
  const remember = await fetch(`${base}/api/memory/remember`, { method: "POST", headers, body: JSON.stringify({ text: "x" }) });
  assert.equal(remember.status, 503);
  const ready = await (await fetch(`${base}/api/ready`, { headers })).json();
  assert.equal((ready.data?.checks ?? ready.checks ?? ready.data ?? {}).memory?.engine, "off");
});

test("the drawer's links for a native memory are the sources it names; the other three relations are empty", options, async (t) => {
  const { app, base, headers, user, seed } = await fixture(t);
  const uri = seed("project_facts/trial.md", "The trial reported a benefit (doi 10.1056/nejmoa0000001).", { type: "project_facts" });
  await app.nativeMemory.overlay.setSources(user.id, uri, [{ type: "doi", id: "10.1056/nejmoa0000001" }]);
  const record = (await (await fetch(`${base}/api/memory/records`, { headers })).json()).data.find((item) => item.uri === uri);
  const links = await (await fetch(`${base}/api/memory/records/${encodeURIComponent(record.id)}/links`, { headers })).json();
  assert.equal(links.data.rests.length, 1);
  assert.equal(links.data.rests[0].href, "https://doi.org/10.1056/nejmoa0000001");
  assert.deepEqual([links.data.replaced, links.data.replacedBy, links.data.conflicts, links.data.usedIn], [[], null, [], []]);
});

test("the conversation's forget tool is the page's own deletion: the file leaves, its lines are rejected, and the page can bring it back", options, async (t) => {
  const { app, user, engineUser, seed, sessions } = await fixture(t);
  const uri = seed("preferences/units.md", "Metric units.", { type: "preferences" });
  const project = await app.store.createProject(await app.store.userById(user.id), "p1", "Memory edits");
  const forgotten = await app.nativeMemory.forget({ id: user.id }, project, uri);
  assert.deepEqual(forgotten, { removed: true });
  assert.equal(await sessions.read(user.id, uri), null);
  assert.ok((await app.nativeMemory.overlay.rejectedFingerprints(user.id, "preferences")).size >= 1);
  const restored = await app.nativeMemory.undo(user.id, nativeFileId(uri), {});
  assert.equal(restored.undone, "restored");
  assert.equal(await sessions.read(user.id, uri), "Metric units.");
  assert.deepEqual(await app.nativeMemory.forget({ id: user.id }, project, `viking://user/${engineUser}/memories/preferences/none.md`), { removed: false });
});

test("the map's events of a native account are derived from the files' revisions, with the same events as another store's", options, async (t) => {
  const { app, base, headers, user, seed } = await fixture(t);
  const uri = seed("preferences/format.md", "Short answers.", { type: "preferences" });
  const record = (await (await fetch(`${base}/api/memory/records`, { headers })).json()).data.find((item) => item.uri === uri);
  const edited = await fetch(`${base}/api/memory/records/${encodeURIComponent(record.id)}`, { method: "PATCH", headers,
    body: JSON.stringify({ value: "Short answers, then detail.", expectedVersion: record.version }) });
  assert.equal(edited.status, 200, await edited.clone().text());
  assert.equal((await edited.json()).data.value, "Short answers, then detail.");
  // Keep the fixture inside the observation window even when the local DB clock is slightly ahead of the API clock.
  await app.store.database.query("UPDATE evimed_memory.native_revisions SET changed_at=$3 WHERE user_id=$1 AND uri=$2", [user.id, uri, new Date(Date.now() - 60_000).toISOString()]);
  const map = (await (await fetch(`${base}/api/memory/map?include=events,buckets`, { headers })).json()).data;
  const memory = map.events.filter((event) => event.type === "memory");
  assert.ok(memory.length >= 1, JSON.stringify(map.events.map((event) => event.type)));
  assert.ok(memory.some((event) => event.change === "updated" && /then detail/.test(event.text)), JSON.stringify(memory));
  // A calendar day holds only the documents added since 2026-10-27 (the memory dashboard reads nothing else of it): the memory's change is an event.
  assert.ok(map.buckets.series.every((day) => !("memory" in day)), JSON.stringify(map.buckets));
});
