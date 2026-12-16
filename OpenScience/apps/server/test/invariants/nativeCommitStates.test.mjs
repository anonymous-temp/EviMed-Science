// The native commit ledger's state machine and the page's pending text (E7-SM-NATIVE-COMMIT, E7-X4), driven exhaustively through
// the real `NativeMemoryOverlay` writers on a real PostgreSQL (2026-12-12). Every (state, writer) pair is executed; nothing here reads
// source text. The separate privacy sweep may erase any state.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { ControlPlaneDatabase } from "../../src/controlPlaneDatabase.mjs";
import { migrateMemorySettings } from "../../src/memorySettingsPersistence.mjs";
import { NativeMemoryOverlay } from "../../src/nativeMemoryOverlay.mjs";
import { NATIVE_COMMIT_STATES } from "../../src/nativeMemoryPersistence.mjs";

const url = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (url) { const parsed = new URL(url); assert.ok(["127.0.0.1", "localhost", "::1"].includes(parsed.hostname)); assert.match(parsed.pathname, /evimed_test/); }
const options = { skip: !url && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };

/** @type {ControlPlaneDatabase} */
let database;
/** @type {NativeMemoryOverlay} */
let overlay;
const users = /** @type {string[]} */ ([]);

before(async () => {
  if (!url) return;
  database = new ControlPlaneDatabase({ databaseUrl: url, databasePoolMax: 2, databaseConnectionTimeoutMs: 5_000 });
  await migrateMemorySettings(database);
  overlay = new NativeMemoryOverlay({ database });
});
after(async () => {
  if (!url) return;
  for (const id of users) await database.query("DELETE FROM evimed_control.users WHERE id=$1", [id]);
  await database.close();
});

const TERMINAL = ["replayed", "abandoned"];
/** Every writer of `native_commits.state` the overlay has (nativeMemoryOverlay.mjs: completeCommit, failCommit, markReplayed, abandonCommit). */
const WRITERS = {
  complete: (/** @type {string} */ userId, /** @type {string} */ uri) => overlay.completeCommit(userId, uri, { operations: 1 }),
  fail: (/** @type {string} */ userId, /** @type {string} */ uri) => overlay.failCommit(userId, uri, { error: "engine_timeout" }),
  replay: (/** @type {string} */ userId, /** @type {string} */ uri) => overlay.markReplayed(userId, uri, `${uri}-next`),
  abandon: (/** @type {string} */ userId, /** @type {string} */ uri) => overlay.abandonCommit(userId, uri, "learning is paused"),
};

/** A user and one commit in the given state, carrying the page's text. */
async function commitIn(/** @type {string} */ state) {
  const userId = `inv_nc_${randomUUID().slice(0, 8)}`;
  users.push(userId);
  await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES($1,'Invariant native commit','development')", [userId]);
  const archiveUri = `viking://user/${userId}/sessions/dsh-inv/history/archive_${randomUUID().slice(0, 6)}`;
  await overlay.recordCommit({ userId, archiveUri, engineSession: "dsh-inv", origin: "page", pendingText: "记住：周报标题用项目编号。" });
  if (state === "completed") await WRITERS.complete(userId, archiveUri);
  if (state === "failed") await WRITERS.fail(userId, archiveUri);
  if (state === "replayed") await WRITERS.replay(userId, archiveUri);
  if (state === "abandoned") await WRITERS.abandon(userId, archiveUri);
  const row = await read(userId, archiveUri);
  assert.equal(row.state, state, "the fixture reached its state through the writers");
  return { userId, archiveUri };
}
const read = async (/** @type {string} */ userId, /** @type {string} */ uri) =>
  (await database.query("SELECT state, pending_text FROM evimed_memory.native_commits WHERE user_id=$1 AND archive_uri=$2", [userId, uri])).rows[0];

/** Execute every (state, writer) pair; return the moves that took effect. */
async function transitions() {
  const moves = [];
  for (const state of NATIVE_COMMIT_STATES) {
    for (const [name, write] of Object.entries(WRITERS)) {
      const { userId, archiveUri } = await commitIn(state);
      await write(userId, archiveUri);
      const now = (await read(userId, archiveUri)).state;
      moves.push({ from: state, writer: name, to: now });
    }
  }
  return moves;
}

test("E7-SM-NATIVE-COMMIT the completing and failing writers never move a replayed or abandoned commit, and every state is reachable through the writers (real PostgreSQL, every state × writer)", options, async () => {
  const moves = await transitions();
  assert.equal(moves.length, NATIVE_COMMIT_STATES.length * Object.keys(WRITERS).length);
  for (const move of moves.filter((item) => TERMINAL.includes(item.from) && ["complete", "fail"].includes(item.writer))) {
    assert.equal(move.to, move.from, `${move.writer} moved a ${move.from} commit to ${move.to}`);
  }
  // completed is not left by completing or failing either (the SQL guards `state IN ('pending','failed')`).
  for (const move of moves.filter((item) => item.from === "completed" && ["complete", "fail"].includes(item.writer))) assert.equal(move.to, "completed");
});

test("E7-SM-NATIVE-COMMIT stale replay and abandonment cannot replace a settled state or reschedule it", options, async () => {
  for (const state of ["completed", ...TERMINAL]) {
    const { userId, archiveUri } = await commitIn(state);
    const snapshot = async () => (await database.query(
      "SELECT * FROM evimed_memory.native_commits WHERE user_id=$1 AND archive_uri=$2", [userId, archiveUri])).rows[0];
    const before = await snapshot();
    await overlay.noteReplayAttempt(userId, archiveUri, { nextAttemptAt: new Date(), error: "late retry" });
    await WRITERS.replay(userId, archiveUri);
    await WRITERS.abandon(userId, archiveUri);
    assert.deepEqual(await snapshot(), before, state);
  }
});

test("E7-X4 the page's pending text is shown exactly while its commit is pending or failed, unchanged; once completed (the engine wrote it) it is cleared — and an abandoned or replayed commit clears it too, unwritten (real PostgreSQL, every writer sequence up to length 3)", options, async () => {
  const names = Object.keys(WRITERS);
  /** @type {string[][]} */
  const sequences = [[]];
  for (let length = 1; length <= 3; length += 1) for (const prefix of sequences.filter((item) => item.length === length - 1)) for (const name of names) sequences.push([...prefix, name]);
  let observed = 0;
  let clearedUnwritten = 0;
  for (const sequence of sequences) {
    const { userId, archiveUri } = await commitIn("pending");
    for (const name of [null, ...sequence]) {
      if (name) await WRITERS[/** @type {keyof typeof WRITERS} */ (name)](userId, archiveUri);
      const row = await read(userId, archiveUri);
      const shown = (await overlay.pendingCommits(userId, { origins: ["page"] })).filter((commit) => commit.archiveUri === archiveUri);
      const open = row.state === "pending" || row.state === "failed";
      assert.equal(shown.length, open ? 1 : 0, `${sequence.join(" → ")}: ${row.state} shown ${shown.length}`);
      if (open) assert.equal(shown[0].pendingText, "记住：周报标题用项目编号。", "the text is shown unchanged while it waits");
      else assert.equal(row.pending_text, null, `${row.state} keeps the pending text`);
      if (!open && row.state !== "completed") clearedUnwritten += 1;
      observed += 1;
    }
  }
  assert.equal(sequences.length, 1 + 4 + 16 + 64);
  assert.ok(observed > 200, `${observed} observations`);
  // The register's wording ("until the engine writes it") is wider than the code: these states hid text the engine never wrote.
  assert.ok(clearedUnwritten > 0, "no sequence reached replayed or abandoned: the counterexample half was not exercised");
});
