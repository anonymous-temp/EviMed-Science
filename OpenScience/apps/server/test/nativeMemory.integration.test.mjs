// The native memory path end to end on a real PostgreSQL and a stub engine: the page's store (list, edit under compare-and-swap,
// delete and the rejection list, remember, undo, reset, project and account deletion) and the overlay's worker (the archive scan,
// the diff into revisions, the checks after the fact, the replay of a failed commit, the source labels). The stub records what
// reached the engine, so "the engine was not asked" is asserted on its side.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";
import { NativeMemoryOverlay, contentHash, lineFingerprint } from "../src/nativeMemoryOverlay.mjs";
import { NativeMemoryStore, nativeFileId, versionOfHash } from "../src/nativeMemoryStore.mjs";
import { NativeMemoryWorker, cleanBody, lineRefusal } from "../src/nativeMemoryWorker.mjs";
import { OpenVikingClient } from "../src/openVikingClient.mjs";
import { OpenVikingSessions } from "../src/openVikingSessions.mjs";
import { MemorySettingsStore } from "../src/memorySettings.mjs";
import { migrateMemorySettings } from "../src/memorySettingsPersistence.mjs";
import { resetNativeMemoryMetrics, nativeMemoryCounters } from "../src/nativeMemoryMetrics.mjs";
import { startOpenVikingStub } from "./helpers/openVikingStub.mjs";

const url = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (url) { const parsed = new URL(url); assert.ok(["127.0.0.1", "localhost", "::1"].includes(parsed.hostname)); assert.match(parsed.pathname, /evimed_test/); }
const options = { skip: !url && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };
const config = { memoryEngineEnabled: true, memoryContextLimit: 8, memoryContextMaxChars: 20_000, nativeMemoryReplayAttempts: 3 };

/** @type {ControlPlaneDatabase} */
let database;
const users = [];

before(async () => {
  if (!url) return;
  database = new ControlPlaneDatabase({ databaseUrl: url, databasePoolMax: 4, databaseConnectionTimeoutMs: 5_000 });
  await migrateMemorySettings(database);
});
after(async () => {
  if (!url) return;
  for (const id of users) await database.query("DELETE FROM evimed_control.users WHERE id=$1", [id]);
  await database.close();
});

/** A user, an engine stub, and the native pieces over them. */
async function fixture(t, { extract = () => ({}) } = {}) {
  resetNativeMemoryMetrics();
  const userId = `nm_${randomUUID().slice(0, 8)}`;
  users.push(userId);
  await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES($1,'Native memory test','development')", [userId]);
  const stub = await startOpenVikingStub(t, { extract });
  const client = new OpenVikingClient({ openVikingUrl: stub.url, openVikingApiKey: stub.apiKey, openVikingAccount: "evimed" });
  const sessions = new OpenVikingSessions(client, { timeoutMs: 2_000, fastTimeoutMs: 1_000 });
  const overlay = new NativeMemoryOverlay({ database });
  const memorySettings = new MemorySettingsStore(config, { database });
  let clock = new Date("2026-10-13T08:00:00.000Z");
  const store = new NativeMemoryStore({ sessions, overlay, now: () => clock });
  const worker = new NativeMemoryWorker({ config: { ...config, memoryEngineEnabled: true }, memorySettings, sessions, overlay, now: () => clock });
  const root = sessions.memoryRoot(userId);
  const engineUser = sessions.engineUser(userId);
  const seed = (relPath, text, { type, tags = [] } = {}) => stub.seedMemory(engineUser, relPath, text, { type, tags });
  await sessions.register(userId);
  await overlay.noteRegistered(userId);
  return { userId, stub, sessions, overlay, memorySettings, store, worker, root, engineUser, seed, advance: (ms) => { clock = new Date(clock.getTime() + ms); }, now: () => clock };
}

test("an account of a deployment with the engine is registered with it, and settings keep no word of which engine it is on", options, async (t) => {
  const { userId, memorySettings, overlay } = await fixture(t);
  assert.equal((await overlay.account(userId)).registeredAt !== null, true);
  assert.ok((await overlay.accounts()).some((entry) => (entry.userId ?? entry) === userId), "the worker's pass reaches it");
  assert.equal("engine" in await memorySettings.settings(userId), false, "there is one engine, and nothing to say about it per account");
});

test("a memory file is a record, the profile is a document of lines, and counts are counted here", options, async (t) => {
  const { userId, store, seed } = await fixture(t);
  const language = seed("preferences/language.md", "Replies in Simplified Chinese; code and commit messages in English.", { type: "preferences" });
  const profile = seed("profile.md", "# User\n- Works as a pharmacist in a hospital (as of 2026-09-01)\n- Based in Chengdu", { type: "profile" });
  seed("projects/oncology-review.md", "# Oncology review\n领域：肿瘤药学\n## 目标\n- 评价某药的疗效\n## 阶段\n- 检索中", { type: "project_context", tags: ["project=p_onc"] });
  seed("evimed/derived.md", "derived index, not a memory");
  const profilePage = await store.profile(userId, { holder: { id: userId, name: "T" } });
  assert.equal(profilePage.activeCount, 4, "one file, two profile lines, one project card");
  const lines = profilePage.records.filter((record) => record.document);
  assert.equal(lines.length, 2);
  assert.equal(profilePage.activeCount, profilePage.records.filter(record => record.status === 'active').length);
  assert.equal(profilePage.groups.profile.length, lines.length);
  assert.equal((await store.mapMemories(userId)).records.length, profilePage.activeCount);
  assert.equal(lines[0].document.uri, profile);
  assert.ok(lines.some((record) => record.value === "Works as a pharmacist in a hospital" && record.lastConfirmedAt === null), "an as-of date is not the line's text, and since the attribution round (a record's producer evidence is per statement and never a confirmation) it is no confirmation either");
  const preference = profilePage.records.find((record) => record.uri === language);
  assert.equal(preference.kind, "preference");
  assert.equal(preference.nativeType, "preferences");
  assert.equal(preference.version, versionOfHash(contentHash(preference.value)));
  assert.ok(Number.isSafeInteger(preference.version) && preference.version > 0);
  const project = profilePage.records.find((record) => record.nativeType === "project_context");
  assert.equal(project.scope, "project");
  assert.equal(project.scopeId, "p_onc", "the project is the tag the engine file carries");
  assert.ok(!profilePage.records.some((record) => record.uri.includes("/evimed/")), "the derived index is not a memory");
  const card = await store.projectCard(userId, "p_onc");
  assert.deepEqual(card.map((entry) => [entry.slot, entry.text]), [["field", "肿瘤药学"], ["goal", "评价某药的疗效"], ["stage", "检索中"]]);
  assert.deepEqual(await store.projectCard(userId, "p_other"), []);
  const filtered = await store.listRecords(userId, { kinds: ["preference"] });
  assert.deepEqual(filtered.map((record) => record.uri), [language]);
});

test("an edit is a compare-and-swap on the text last read, and it is revisioned and undoable", options, async (t) => {
  const { userId, store, seed, sessions, overlay } = await fixture(t);
  const uri = seed("preferences/format.md", "Answers as short paragraphs.", { type: "preferences" });
  const record = (await store.records(userId)).find((entry) => entry.uri === uri);
  const edited = await store.update(userId, record.id, { value: "Answers as short paragraphs; tables for comparisons.", expectedVersion: record.version });
  assert.equal(edited.value, "Answers as short paragraphs; tables for comparisons.");
  assert.equal(await sessions.read(userId, uri), "Answers as short paragraphs; tables for comparisons.");
  assert.notEqual(edited.version, record.version);
  // The stale token is refused and the file is not written.
  await assert.rejects(store.update(userId, record.id, { value: "overwritten", expectedVersion: record.version }), (error) => error.status === 409 && error.code === "memory_conflict");
  assert.equal(await sessions.read(userId, uri), "Answers as short paragraphs; tables for comparisons.");
  const history = await overlay.revisionsOf(userId, uri);
  assert.equal(history[0].actor, "user");
  assert.equal(history[0].before, "Answers as short paragraphs.");
  // A secret-shaped edit is refused at the door.
  await assert.rejects(store.update(userId, record.id, { value: "ID 110101199001011237", expectedVersion: edited.version }), (error) => error.code === "memory_content_refused");
  const contactUri = seed("project_facts/contact.md", "Contact for follow-up.", { type: "project_facts" });
  const contact = (await store.records(userId)).find((entry) => entry.uri === contactUri);
  const savedContact = await store.update(userId, contact.id, { value: "Phone 13800138000, e-mail someone@example.org", expectedVersion: contact.version });
  assert.equal(savedContact.value, "Phone 13800138000, e-mail someone@example.org");
  // Undo goes back to what the file said, and a second undo has nothing of the user's own to restore beyond that.
  const undone = await store.undo(userId, record.id, { expectedVersion: edited.version });
  assert.equal(undone.undone, "restored");
  assert.equal(await sessions.read(userId, uri), "Answers as short paragraphs.");
});

test("what a memory used to say comes back from its revisions for the map; an undo, a forget and a delete leave nothing to draw", options, async (t) => {
  const { userId, store, seed } = await fixture(t);
  const uri = seed("preferences/format.md", "Answers as short paragraphs.", { type: "preferences" });
  const profile = seed("profile.md", "# User\n- Target journal: Kidney International\n- Works in a hospital pharmacy", { type: "profile" });
  const edit = async (test_, value) => { const record = (await store.records(userId)).find(test_); return store.update(userId, record.id, { value, expectedVersion: record.version }); };

  await edit((entry) => entry.uri === uri, "Tables for comparisons.");
  await edit((entry) => entry.value?.startsWith("Target journal"), "Target journal: JASN");
  let map = await store.mapMemories(userId);
  const topic = map.replaced.find((statement) => statement.text === "Answers as short paragraphs.");
  assert.equal(topic.head, nativeFileId(uri));
  assert.equal(topic.successor, nativeFileId(uri));
  const line = map.replaced.find((statement) => statement.text.startsWith("Target journal: Kidney"));
  const now = map.records.find((entry) => entry.value?.startsWith("Target journal: JASN"));
  assert.equal(line.successor, now.id, "the old line points at the line that replaced it");
  assert.ok(map.records.some((entry) => entry.id === line.head));

  // The person may have the old words gone and keep what it says now; another memory's statement cannot be named through this one.
  await assert.rejects(store.forgetReplaced(userId, nativeFileId(uri), line.id), (error) => error.status === 404);
  await store.forgetReplaced(userId, line.head, line.id);
  map = await store.mapMemories(userId);
  assert.ok(!map.replaced.some((statement) => statement.id === line.id));
  assert.ok(map.records.some((entry) => entry.value?.startsWith("Target journal: JASN")));
  assert.ok(!(await store.overlay.revisionsOf(userId, profile)).some((revision) => /Kidney/.test(`${revision.before ?? ""}${revision.after ?? ""}`)), "no revision keeps it");
  assert.ok((await store.overlay.rejectedFingerprints(userId, "profile")).has(lineFingerprint("Target journal: Kidney International")));

  // An undo takes the change back, so nothing was replaced.
  const edited = (await store.records(userId)).find((entry) => entry.uri === uri);
  await store.undo(userId, edited.id, { expectedVersion: edited.version });
  map = await store.mapMemories(userId);
  assert.ok(!map.replaced.some((statement) => statement.text === "Answers as short paragraphs."));
  assert.ok(!map.replaced.some((statement) => statement.text === "Tables for comparisons."));

  // A forget is no replacement, and what is forgotten is not drawn from an older revision.
  const pharmacy = (await store.records(userId)).find((entry) => entry.value?.startsWith("Works in"));
  await store.update(userId, pharmacy.id, { status: "archived", expectedVersion: pharmacy.version });
  map = await store.mapMemories(userId);
  assert.ok(!map.replaced.some((statement) => statement.text.startsWith("Works in")));

  // A delete scrubs the history and rejects the line: what it replaced has nothing left to point at, and the line is not drawn.
  const journal = (await store.records(userId)).find((entry) => entry.value?.startsWith("Target journal: JASN"));
  await store.remove(userId, journal.id, { keepText: false });
  map = await store.mapMemories(userId);
  assert.ok(!map.replaced.some((statement) => statement.text.includes("JASN")));
  assert.ok(profile);
});

test("a line of the profile is edited and removed as a line of its document; a delete scrubs the history, a forget keeps it for the undo", options, async (t) => {
  const { userId, store, seed, sessions, overlay } = await fixture(t);
  const uri = seed("profile.md", "# User\n- Works in a hospital pharmacy (as of 2026-09-01)\n- Allergic to penicillin", { type: "profile" });
  const [first, second] = (await store.records(userId)).filter((entry) => entry.document).sort((a, b) => a.value.localeCompare(b.value));
  assert.match(first.id, /^nm_[a-f0-9]{24}_[a-f0-9]{12}$/);
  const dated = await store.update(userId, first.id, { value: "Allergic to penicillin and sulfonamides", expectedVersion: first.version });
  assert.equal(dated.value, "Allergic to penicillin and sulfonamides");
  assert.match(await sessions.read(userId, uri), /- Allergic to penicillin and sulfonamides \(as of 2026-10-13\)/);
  assert.match(await sessions.read(userId, uri), /Works in a hospital pharmacy/, "the other line stays");
  // Forget the other line with an undo: the text stays in the history, the line leaves the file.
  const current = (await store.records(userId)).find((entry) => entry.value.startsWith("Works in"));
  const forgotten = await store.update(userId, current.id, { status: "archived", expectedVersion: current.version });
  assert.equal(forgotten.status, "archived");
  assert.doesNotMatch(await sessions.read(userId, uri), /Works in a hospital/);
  assert.ok((await overlay.revisionsOf(userId, uri)).some((revision) => /Works in a hospital/.test(revision.before ?? "")), "a forget keeps the text for its undo");
  // A delete removes the line from the history too, and puts it on the rejection list.
  const sulfa = (await store.records(userId)).find((entry) => entry.value.startsWith("Allergic"));
  await store.remove(userId, sulfa.id, { keepText: false });
  assert.doesNotMatch(await sessions.read(userId, uri), /Allergic/);
  const revisions = await overlay.revisionsOf(userId, uri);
  assert.ok(!revisions.some((revision) => /Allergic/.test(`${revision.before ?? ""}${revision.after ?? ""}`)), "no revision keeps what the person deleted");
  assert.ok((await overlay.rejectedFingerprints(userId, "profile")).has(lineFingerprint("Allergic to penicillin and sulfonamides")));
  assert.ok(second, "two lines were listed");
});

test("deleting a file removes it, rejects its lines and keeps no text; a forget of a file can be undone as text", options, async (t) => {
  const { userId, store, seed, sessions, overlay, stub } = await fixture(t);
  const uri = seed("preferences/units.md", "Doses in mg/kg.", { type: "preferences" });
  const other = seed("preferences/tone.md", "Plain, no flattery.", { type: "preferences" });
  const [units, tone] = ["units", "tone"].map((name) => nativeFileId(`${sessions.memoryRoot(userId)}/preferences/${name}.md`));
  await store.remove(userId, units, { keepText: false });
  assert.equal(await sessions.read(userId, uri), null);
  assert.ok((await overlay.rejectedFingerprints(userId, "preferences")).has(lineFingerprint("Doses in mg/kg.")));
  assert.ok((await overlay.revisionsOf(userId, uri)).every((revision) => revision.before === null && revision.after === null), "a delete keeps no text");
  await assert.rejects(store.undo(userId, units, {}), (error) => error.status === 409);
  const record = (await store.records(userId)).find((entry) => entry.uri === other);
  const result = await store.update(userId, record.id, { status: "archived", expectedVersion: record.version });
  assert.equal(result.status, "archived");
  assert.equal(await sessions.read(userId, other), null);
  const undone = await store.undo(userId, tone, {});
  assert.equal(undone.undone, "restored");
  assert.equal(await sessions.read(userId, other), "Plain, no flattery.", "the text is back");
  assert.ok(stub.sent("DELETE", "/api/v1/fs").length >= 2);
});

test("remember from the page goes through the engine as a conversation, shows as pending, and is settled by the worker", options, async (t) => {
  let seen = null;
  const { userId, store, worker, overlay, sessions, root } = await fixture(t, {
    extract: ({ messages }) => { seen = messages; return { adds: [{ uri: `${`viking://user/${"__USER__"}`}`, memory_type: "preferences", after: "x" }].slice(0, 0) }; },
  });
  const pending = await store.remember(userId, { text: "我习惯用中文写综述的摘要", projectId: null });
  assert.equal(pending.pending.state, "pending");
  assert.match(JSON.stringify(seen), /请记住：我习惯用中文写综述的摘要/);
  const page = await store.profile(userId);
  assert.equal(page.pending.length, 1, "until the engine has written it the page says it is pending");
  assert.equal(page.pending[0].text, "我习惯用中文写综述的摘要");
  // Remembered from a named project's page: the engine is told which project first, as a conversation of it is; the catch-all says none.
  await database.query("INSERT INTO evimed_control.projects(user_id,id,name,active_workspace) VALUES ($1,'p-orders','订单服务重构','w') ON CONFLICT DO NOTHING", [userId]).catch(() => null);
  await store.remember(userId, { text: "这个仓库里测试文件一律不要动", projectId: "p-orders", projectName: "订单服务重构" }).catch(() => null);
  assert.match(JSON.stringify(seen), /这段对话在用户的项目「订单服务重构」里进行。.*请记住：这个仓库里测试文件一律不要动/s);
  assert.equal(JSON.parse(JSON.stringify(seen))[0].role, "assistant", "the platform's line comes first, as the assistant's, never as the person's");
  await store.remember(userId, { text: "默认项目里的一句话", projectId: "default", projectName: "默认" }).catch(() => null);
  assert.doesNotMatch(JSON.stringify(seen), /这段对话在用户的项目/);
  await assert.rejects(store.remember(userId, { text: "   " }), (error) => error.code === "memory_payload_invalid");
  await store.remember(userId, { text: "my phone is 13800138000 and email someone@example.org please keep them" });
  assert.match(JSON.stringify(seen), /13800138000.*someone@example.org/);
  await assert.rejects(store.remember(userId, { text: "ID 110101199001011237" }), (error) => error.code === "memory_content_refused");
  await assert.rejects(store.remember(userId, { text: "password: secret123" }), (error) => error.code === "memory_content_refused");
  assert.ok(root.startsWith("viking://user/"));
  await worker.processCommits({ userId });
  assert.equal((await store.profile(userId)).pending.length, 0, "settled: the ledger row is complete and the text cleared");
  assert.equal((await overlay.pendingCommits(userId, { origins: ["page"] })).length, 0);
  assert.equal((await overlay.commit(userId, pending.pending.id)).pendingText, null);
  assert.ok(await sessions.read(userId, `${pending.pending.id}/messages.jsonl`) !== null);
});

test("the worker enters an idle commit it never saw, ingests the diff into revisions once, and 刚记住了 reads them", options, async (t) => {
  const state = { engineUser: null };
  const { userId, store, worker, overlay, stub, engineUser, sessions, root } = await fixture(t, {
    extract: ({ user }) => ({ adds: [{ uri: `viking://user/${user}/memories/preferences/citation.md`, memory_type: "preferences", after: "Cites with numbered references." }] }),
  });
  state.engineUser = engineUser;
  // A conversation the engine committed by itself (idle timeout): the control plane never saw the commit.
  const session = "dsh-session_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  stub.sessions.set(`${engineUser}/${session}`, { id: session, user: engineUser, messages: [{ role: "user", parts: [{ type: "text", text: "Please cite with numbered references." }] }], archives: 0, commitCount: 0 });
  stub.commitSession(engineUser, session);
  const entered = await worker.scanArchives(userId);
  assert.equal(entered, 1);
  assert.equal(await worker.scanArchives(userId), 0, "an archive is entered once");
  assert.equal(nativeMemoryCounters().workerCommits.found_by_scan, 1);
  assert.equal(await worker.processCommits({ userId }), 1);
  assert.equal(await worker.processCommits({ userId }), 0, "a diff is read once");
  const uri = `${root}/preferences/citation.md`;
  const revisions = await overlay.revisionsOf(userId, uri);
  assert.equal(revisions.length, 1);
  assert.equal(revisions[0].actor, "engine");
  assert.equal(revisions[0].change, "added");
  const changes = await store.changes(userId, { since: "2026-01-01T00:00:00.000Z", sessionId: session.slice(4) });
  assert.equal(changes.length, 1);
  assert.equal(changes[0].change, "created");
  assert.equal(changes[0].id, nativeFileId(uri));
  // 「刚记住了」's one-click undo removes an engine addition and keeps the line from coming back.
  const undone = await store.undo(userId, changes[0].id, { expectedVersion: changes[0].version });
  assert.equal(undone.undone, "removed");
  assert.equal(await sessions.read(userId, uri), null);
  assert.ok((await overlay.rejectedFingerprints(userId, "preferences")).has(lineFingerprint("Cites with numbered references.")));
});

test("the checks after the fact: an identifier, platform text and a line the person removed are taken out of what the engine wrote, with the reason", options, async (t) => {
  const { userId, store, worker, overlay, stub, engineUser, sessions, root, seed } = await fixture(t);
  assert.equal(lineRefusal("- My e-mail is someone@example.org", new Set()), null);
  assert.equal(lineRefusal("- Likes tea", new Set()), null);
  assert.equal(lineRefusal("- Likes tea", new Set([lineFingerprint("Likes tea")])), "rejected_line");
  assert.deepEqual(cleanBody("# T\n- keep\n- 13800138000 is the phone", new Set()).hasStatements, true);
  // The person deleted a line; the engine writes it back verbatim in a later commit.
  seed("preferences/old.md", "Likes tea.", { type: "preferences" });
  await store.remove(userId, nativeFileId(`${root}/preferences/old.md`), { keepText: false });
  stub.extract = ({ user }) => ({
    adds: [
      { uri: `viking://user/${user}/memories/preferences/old.md`, memory_type: "preferences", after: "Likes tea." },
      { uri: `viking://user/${user}/memories/preferences/contact.md`, memory_type: "preferences", after: "- Reach me at someone@example.org\n- Prefers morning meetings" },
      { uri: `viking://user/${user}/memories/preferences/phone.md`, memory_type: "preferences", after: "Phone 13800138000" },
      { uri: `viking://user/${user}/memories/preferences/id.md`, memory_type: "preferences", after: "ID 110101199001011237" },
      { uri: `viking://user/${user}/memories/preferences/key.md`, memory_type: "preferences", after: "password: secret123" },
    ],
  });
  const session = "dsh-session_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  stub.sessions.set(`${engineUser}/${session}`, { id: session, user: engineUser, messages: [{ role: "user", parts: [{ type: "text", text: "x" }] }], archives: 0, commitCount: 0 });
  stub.commitSession(engineUser, session);
  await worker.scanArchives(userId);
  await worker.processCommits({ userId });
  assert.equal(await sessions.read(userId, `${root}/preferences/old.md`), null, "the line the person deleted is deleted again");
  assert.equal(await sessions.read(userId, `${root}/preferences/contact.md`), "- Reach me at someone@example.org\n- Prefers morning meetings", "useful email and preference both stay");
  assert.equal(await sessions.read(userId, `${root}/preferences/phone.md`), "Phone 13800138000", "phone context is eligible");
  assert.equal(await sessions.read(userId, `${root}/preferences/id.md`), null, "government ID is still refused");
  assert.equal(await sessions.read(userId, `${root}/preferences/key.md`), null, "password is still refused");
  const why = (await overlay.revisionsOf(userId, `${root}/preferences/id.md`)).find((revision) => revision.actor === "platform");
  assert.match(why.reason, /identifier_shape/);
  assert.equal(nativeMemoryCounters().checkActions.identifier_shape, 2, "the government ID and password lines");
  assert.equal(nativeMemoryCounters().checkActions.rejected_line, 1);
});

test("a failed extraction is replayed from its archive as a new session, with a cap and a back-off, and is abandoned when it cannot succeed", options, async (t) => {
  let fail = true;
  const { userId, worker, overlay, stub, engineUser, sessions, root, advance } = await fixture(t, {
    extract: ({ user }) => (fail ? "fail" : { adds: [{ uri: `viking://user/${user}/memories/preferences/replayed.md`, memory_type: "preferences", after: "Prefers metric units." }] }),
  });
  const session = "dsh-session_cccccccccccccccccccccccccccccccc";
  stub.sessions.set(`${engineUser}/${session}`, { id: session, user: engineUser, messages: [
    { role: "user", parts: [{ type: "text", text: "I prefer metric units." }] },
    { role: "assistant", parts: [{ type: "text", text: "Noted, metric units." }] },
  ], archives: 0, commitCount: 0 });
  const committed = stub.commitSession(engineUser, session);
  await overlay.recordCommit({ userId, archiveUri: committed.archive_uri, engineSession: session, origin: "gateway", taskId: committed.task_id });
  await worker.processCommits({ userId });
  assert.equal((await overlay.commit(userId, committed.archive_uri)).state, "failed", "the engine's failure marker is read");
  // The first replay fails again: attempts counted, the next try is later.
  advance(1);
  await worker.processCommits({ userId });
  const afterFirst = await overlay.commit(userId, committed.archive_uri);
  assert.equal(afterFirst.state, "replayed");
  const replays = [...stub.sessions.keys()].filter((key) => key.includes("evimed-replay-"));
  assert.equal(replays.length, 1);
  fail = false;
  // The replayed commit failed in turn (the engine was still rate-limited): its own row is failed, replayed again with the back-off.
  const replayRow = (await overlay.openCommits({ userId, limit: 10 })).find((row) => row.origin === "replay");
  assert.ok(replayRow, "the replay is a commit of its own in the ledger");
  await worker.processCommits({ userId });
  const next = await overlay.commit(userId, replayRow.archiveUri);
  assert.ok(["failed", "replayed"].includes(next.state));
  assert.ok(next.nextAttemptAt === null || Date.parse(next.nextAttemptAt) >= worker.now().getTime(), "a replay is not retried before its back-off");
  // Past the back-off the next replay succeeds and the memory is written.
  advance(3 * 3_600_000);
  for (let round = 0; round < 4; round += 1) { await worker.processCommits({ userId }); advance(3_600_000); }
  assert.equal(await sessions.read(userId, `${root}/preferences/replayed.md`), "Prefers metric units.");
});

test("a replay is capped: after the attempts it is abandoned and the reason is on the row", options, async (t) => {
  const { userId, worker, overlay, stub, engineUser, advance } = await fixture(t, { extract: () => "fail" });
  const session = "dsh-session_dddddddddddddddddddddddddddddddd";
  stub.sessions.set(`${engineUser}/${session}`, { id: session, user: engineUser, messages: [{ role: "user", parts: [{ type: "text", text: "A real statement worth keeping." }] }], archives: 0, commitCount: 0 });
  const committed = stub.commitSession(engineUser, session);
  await overlay.recordCommit({ userId, archiveUri: committed.archive_uri, engineSession: session, origin: "gateway", taskId: committed.task_id });
  for (let round = 0; round < 12; round += 1) { await worker.processCommits({ userId }); advance(2 * 3_600_000); }
  const open = (await overlay.openCommits({ userId, limit: 50 })).length;
  assert.equal(open, 0, "nothing is retried without bound");
  assert.equal(nativeMemoryCounters().workerCommits.abandoned >= 1, true);
  const replays = stub.sent("POST", "/api/v1/sessions").filter((request) => String(request.body?.session_id).startsWith("evimed-replay-"));
  assert.ok(replays.length <= 3, "the cap bounds what one conversation costs");
});

test("learning paused: a failed commit is abandoned and not replayed into a paused account", options, async (t) => {
  const { userId, worker, overlay, stub, engineUser, memorySettings } = await fixture(t, { extract: () => "fail" });
  const session = "dsh-session_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
  stub.sessions.set(`${engineUser}/${session}`, { id: session, user: engineUser, messages: [{ role: "user", parts: [{ type: "text", text: "something" }] }], archives: 0, commitCount: 0 });
  const committed = stub.commitSession(engineUser, session);
  await overlay.recordCommit({ userId, archiveUri: committed.archive_uri, engineSession: session, origin: "gateway", taskId: committed.task_id });
  await memorySettings.updateSettings(userId, { learningPaused: true });
  await worker.processCommits({ userId });
  await worker.processCommits({ userId });
  assert.equal((await overlay.commit(userId, committed.archive_uri)).state, "abandoned");
  assert.equal(stub.sent("POST", "/api/v1/sessions").filter((request) => String(request.body?.session_id).startsWith("evimed-replay-")).length, 0);
});

test("a source that changed is a label line on the memory that names it, removed when the state clears, and never a hidden memory", options, async (t) => {
  const { userId, worker, store, sessions, root, seed, overlay } = await fixture(t, {});
  const doi = "10.1056/nejmoa0000001";
  const uri = seed("project_facts/trial.md", `The trial reported a benefit (doi ${doi}).`, { type: "project_facts" });
  await overlay.upsertFile({ userId, uri, memoryType: "project_facts", body: `The trial reported a benefit (doi ${doi}).` });
  await overlay.setSources(userId, uri, [{ type: "doi", id: doi }]);
  assert.equal(await worker.labelSource(userId, { type: "doi", id: doi }, "retracted"), 1);
  const labelled = await sessions.read(userId, uri);
  assert.match(labelled, /> 来源变更：10\.1056\/nejmoa0000001 已撤稿/);
  assert.match(labelled, /The trial reported a benefit/, "the statement is still there");
  const records = await store.records(userId);
  const record = records.find((entry) => entry.uri === uri);
  assert.equal(record.relations.sources[0].state, "retracted");
  assert.match(record.value, /已撤稿/, "the label travels with the text; the record's relations carry the state");
  assert.equal(await worker.labelSource(userId, { type: "doi", id: doi }, "retracted"), 0, "the same state twice writes nothing");
  // A later clean check of the same source does not undo the retraction (`linkStatesLeftFor`): the label stays, the state stays.
  assert.equal(await worker.labelSource(userId, { type: "doi", id: doi }, "current"), 0);
  assert.equal(await worker.labelSource(userId, { type: "doi", id: doi }, "unknown"), 0);
  assert.match(await sessions.read(userId, uri), /已撤稿/, "the label survives a clean answer and an outage");
  assert.equal((await overlay.sources(userId, [uri]))[0].state, "retracted");
  assert.equal(await worker.labelSource(userId, { type: "doi", id: doi }, "changed"), 0, "a correction never lowers a retraction");
  assert.ok(root.length > 0);
});

test("a clean answer sets right a link no check had answered, and a document that is back in the library lifts its removal label", options, async (t) => {
  const { userId, worker, sessions, seed, overlay } = await fixture(t, {});
  const doi = "10.1056/nejmoa0000002";
  const sourceId = `src_${"a".repeat(64)}`;
  const uri = seed("project_facts/trial.md", `The trial reported a benefit (doi ${doi}, ${sourceId}).`, { type: "project_facts" });
  await overlay.upsertFile({ userId, uri, memoryType: "project_facts", body: `The trial reported a benefit (doi ${doi}, ${sourceId}).` });
  await overlay.setSources(userId, uri, [{ type: "doi", id: doi }, { type: "knowledge_source", id: sourceId }]);
  const stateOf = async (/** @type {string} */ id) => (await overlay.sources(userId, [uri])).find((link) => link.id === id)?.state;
  // A check that could not answer is `unknown`, and the clean answer after it sets that right: no label was ever written for it.
  assert.equal(await worker.labelSource(userId, { type: "doi", id: doi }, "unknown"), 0);
  assert.equal(await stateOf(doi), "unknown");
  assert.equal(await worker.labelSource(userId, { type: "doi", id: doi }, "current"), 0);
  assert.equal(await stateOf(doi), "current");
  // The library's own fact: a deleted document is labelled, and the same bytes added again take the label off.
  assert.equal(await worker.labelSource(userId, { type: "knowledge_source", id: sourceId }, "removed"), 1);
  assert.match(await sessions.read(userId, uri), /已从资料库删除/);
  assert.equal(await worker.labelSource(userId, { type: "knowledge_source", id: sourceId }, "current"), 1);
  assert.doesNotMatch(await sessions.read(userId, uri), /已从资料库删除/);
  assert.equal(await stateOf(sourceId), "current");
});

test("reset, a deleted project and an erased account take what the engine holds with them", options, async (t) => {
  const { userId, store, seed, sessions, overlay, stub, worker, engineUser } = await fixture(t);
  const keep = seed("preferences/keep.md", "Keeps.", { type: "preferences" });
  const projectFile = seed("projects/alpha.md", "# Alpha\n## 目标\n- one", { type: "project_context", tags: ["project=p_alpha"] });
  const otherProject = seed("project_facts/beta.md", "Beta fact.", { type: "project_facts", tags: ["project=p_beta"] });
  await overlay.recordCommit({ userId, archiveUri: `viking://user/${engineUser}/sessions/dsh-s1/history/archive_001`, engineSession: "dsh-s1", projectId: "p_alpha", origin: "gateway", state: "completed" });
  stub.files.set(`viking://user/${engineUser}/sessions/dsh-s1/history/archive_001/messages.jsonl`, "{}");
  stub.sessions.set(`${engineUser}/dsh-s1`, { id: "dsh-s1", user: engineUser, messages: [], archives: 1, commitCount: 1 });
  const deleted = await store.deleteProject(userId, "p_alpha");
  assert.equal(deleted.files, 1);
  assert.equal(await sessions.read(userId, projectFile), null);
  assert.ok(await sessions.read(userId, keep), "what is not the project's stays");
  assert.ok(await sessions.read(userId, otherProject), "another project's stays");
  assert.equal(stub.sessions.has(`${engineUser}/dsh-s1`), false, "the project's conversation is deleted in the engine");
  const reset = await store.reset(userId);
  assert.ok(reset.files >= 1);
  assert.equal(await sessions.read(userId, keep), null);
  assert.equal((await store.records(userId)).length, 0);
  await store.eraseAccount(userId);
  assert.equal(stub.users.has(engineUser), false);
  assert.equal((await overlay.account(userId)).registeredAt, null, "the registration is forgotten");
  assert.ok(worker);
});

test("the map's reader: the same records, sources and no sensitive file", options, async (t) => {
  const { userId, store, seed, overlay } = await fixture(t);
  const open = seed("preferences/a.md", "Open preference.", { type: "preferences" });
  const secret = seed("preferences/b.md", "Sensitive preference.", { type: "preferences" });
  await overlay.upsertFile({ userId, uri: secret, memoryType: "preferences", sensitive: true });
  await overlay.setSources(userId, open, [{ type: "doi", id: "10.1000/xyz123" }]);
  const map = await store.mapMemories(userId);
  assert.deepEqual(map.records.map((record) => record.uri), [open]);
  assert.equal(map.sources.length, 1);
  assert.equal(map.sources[0].recordId, map.records[0].id);
  assert.deepEqual(map.conflicts, []);
});

test("the person's own words win over their deletion: a dated restatement stays while the old conversation remains rejected", options, async (t) => {
  const { userId, store, worker, overlay, stub, engineUser, sessions, root, seed } = await fixture(t);
  seed("preferences/window.md", "Release window is Wednesday night.", { type: "preferences" });
  await store.remove(userId, nativeFileId(`${root}/preferences/window.md`), { keepText: false });
  assert.ok((await overlay.rejectedFingerprints(userId, "preferences")).has(lineFingerprint("Release window is Wednesday night.")));
  stub.extract = ({ user }) => ({ adds: [{ uri: `viking://user/${user}/memories/preferences/window.md`, memory_type: "preferences", after: "Release window is Wednesday night." }] });
  const session = "dsh-session_9999999999999999999999999999999a";
  stub.sessions.set(`${engineUser}/${session}`, { id: session, user: engineUser, archives: 0, commitCount: 0,
    messages: [{ role: "user", created_at: "2099-01-01T00:00:00.000Z", parts: [{ type: "text", text: "To be clear: Release window is Wednesday night. Please keep that." }] }] });
  stub.commitSession(engineUser, session);
  await worker.scanArchives(userId);
  await worker.processCommits({ userId });
  assert.equal(await sessions.read(userId, `${root}/preferences/window.md`), "Release window is Wednesday night.", "said again by the person: it stays");
  assert.ok((await overlay.rejectedFingerprints(userId, "preferences")).has(lineFingerprint("Release window is Wednesday night.")), "old archives still cannot restore it without a dated restatement");
});

test("the project tab's card reads the labels of an English conversation as well as a Chinese one", options, async (t) => {
  const { userId, store, seed } = await fixture(t);
  seed("projects/billing.md", "# Billing pipeline\nField: data engineering\n\n## Goal\n- Zero missed runs\n## Scope\n- The nightly billing jobs\n## Materials and data\n- Cron jobs, Airflow\n## Decisions\n- Invoice export first\n## Stage\n- Waiting for the retry proposal\n## Constraints\n- End of the quarter\n## Study elements\n- Design: not a study", { type: "project_context", tags: ["project=p_bill"] });
  const card = await store.projectCard(userId, "p_bill");
  assert.deepEqual(card.map((entry) => entry.slot), ["field", "goal", "subject", "data_source", "stage", "constraints", "design"]);
  assert.equal(card.find((entry) => entry.slot === "field").text, "data engineering");
  assert.equal(card.find((entry) => entry.slot === "stage").text, "Waiting for the retry proposal");
});

test("the actual overlay returns the 201st sensitive URI and refuses any incomplete bounded enumeration", options, async t => {
  const { userId, overlay, root } = await fixture(t);
  const uris = Array.from({ length: 201 }, (_, i) => `${root}/preferences/sensitive-${String(i).padStart(3, "0")}.md`);
  for (const uri of uris) await overlay.upsertFile({ userId, uri, memoryType: "preferences", body: "Private preference", sensitive: true });
  const complete = await overlay.sensitiveUris(userId);
  assert.deepEqual(complete, uris);
  await assert.rejects(overlay.sensitiveUris(userId, 200), { code: "memory_index_listing_too_large" });
});

test("the files of another named project are what a project's conversation does not read; the catch-all's and the account's are read everywhere", options, async (t) => {
  const { userId, overlay, root } = await fixture(t);
  const file = (rel) => `${root}/${rel}`;
  await overlay.upsertFile({ userId, uri: file("projects/review.md"), memoryType: "project_context", projectId: "p-review", body: "## 约束\n- 一律用英文" });
  await overlay.upsertFile({ userId, uri: file("decisions/review.md"), memoryType: "decisions", projectId: "p-review", body: "- 先做检索" });
  await overlay.upsertFile({ userId, uri: file("projects/outreach.md"), memoryType: "project_context", projectId: "p-outreach", body: "## 目标\n- 社区科普" });
  await overlay.upsertFile({ userId, uri: file("recent_work/default.md"), memoryType: "recent_work", projectId: "default", body: "- 写了一封邮件" });
  await overlay.upsertFile({ userId, uri: file("preferences/self/short.md"), memoryType: "preferences", projectId: null, body: "- 回答短一点" });
  assert.deepEqual(await overlay.otherProjectUris(userId, "p-outreach"), [file("decisions/review.md"), file("projects/review.md")]);
  assert.deepEqual(await overlay.otherProjectUris(userId, "p-review"), [file("projects/outreach.md")]);
  assert.deepEqual(await overlay.otherProjectUris(userId, "default"), [file("decisions/review.md"), file("projects/outreach.md"), file("projects/review.md")],
    "the catch-all is inside no project: it reads no named project's files");
  await assert.rejects(overlay.otherProjectUris(userId, "p-outreach", 1), /memory_index_listing_too_large|exceeds/);
});

test("a failed native commit is immediately returned by openCommits without timestamptz(3) rounding pushing next_attempt_at past clock_timestamp()", options, async (t) => {
  const { userId, overlay } = await fixture(t);
  await overlay.openCommits({ userId, limit: 1 });
  await database.transaction(async (client) => {
    const txDb = {
      query: (/** @type {string} */ text, /** @type {unknown[]} */ values = []) => client.query(text, values),
      transaction: async (/** @type {(c: any) => Promise<any>} */ fn) => fn(client),
    };
    const txOverlay = new NativeMemoryOverlay({ database: txDb });
    await txOverlay.openCommits({ userId, limit: 1 });
    let recordFailedMisses = 0;
    let failCommitMisses = 0;
    const trials = 100;
    for (let i = 0; i < trials; i += 1) {
      const archiveUri = `viking://session/evimed/${userId}/due-${i}-${randomUUID().slice(0, 8)}/archive_001`;
      // 1. recordCommit with state='failed' writes next_attempt_at=clock_timestamp() -> immediate openCommits().
      await txOverlay.recordCommit({
        userId, archiveUri, engineSession: `sess_${i}`, origin: "gateway", state: "failed", error: "transient",
      });
      const openAfterRecord = await txOverlay.openCommits({ userId, limit: 10 });
      if (!openAfterRecord.some((row) => row.archiveUri === archiveUri)) recordFailedMisses += 1;

      // 2. Positive control: a failed commit scheduled in the future is NOT returned early.
      await txOverlay.failCommit(userId, archiveUri, { error: "backoff", nextAttemptAt: new Date(Date.now() + 60_000) });
      const premature = await txOverlay.openCommits({ userId, limit: 10 });
      assert.equal(premature.some((row) => row.archiveUri === archiveUri), false, "a future-scheduled failed commit must not be returned early");

      // 3. failCommit without nextAttemptAt writes next_attempt_at=clock_timestamp() -> immediate openCommits().
      await txOverlay.failCommit(userId, archiveUri, { error: "due-now" });
      const openAfterFail = await txOverlay.openCommits({ userId, limit: 10 });
      if (!openAfterFail.some((row) => row.archiveUri === archiveUri)) failCommitMisses += 1;

      await client.query("DELETE FROM evimed_memory.native_commits WHERE user_id=$1 AND archive_uri=$2", [userId, archiveUri]);
    }
    assert.deepEqual(
      { recordFailedMisses, failCommitMisses },
      { recordFailedMisses: 0, failCommitMisses: 0 },
      `failed native commit immediate openCommits missed out of ${trials} trials`,
    );
  });
});
