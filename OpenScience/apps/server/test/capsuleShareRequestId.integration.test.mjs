// UX-capsule-send-request-id (2026-12-11): a capsule delivery carries one request id per intent of sending, and a repeat of the id — the
// sender pressing 发送 again after an answer that never reached them — exports no second snapshot, writes no second delivery row and
// sends no second inbox notice. Against a real PostgreSQL.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { after, before, test } from "node:test";
import fc from "fast-check";
import { CapsuleIdentityStore } from "../src/capsuleIdentityStore.mjs";
import { CapsuleService } from "../src/capsuleService.mjs";
import { CapsuleShareLinks, migrateCapsuleShare } from "../src/capsuleShareLinks.mjs";
import { CapsuleSharing } from "../src/capsuleSharing.mjs";
import { CapsuleTransferService } from "../src/capsuleTransferService.mjs";
import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";
import { NotificationService } from "../src/notificationService.mjs";
import { migrateNotifications } from "../src/notificationPersistence.mjs";
import { ProductDocuments } from "../src/productStore.mjs";
import { migrateMemorySettings } from "../src/memorySettingsPersistence.mjs";
import { makeCapsule } from "./helpers/capsuleFixtures.mjs";

const url = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (url) {
  const parsed = new URL(url);
  assert.ok(["127.0.0.1", "localhost", "::1"].includes(parsed.hostname));
  assert.match(parsed.pathname, /evimed_test/);
}
const options = { skip: !url && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };
const tag = randomUUID().slice(0, 8);
const author = `rq_author_${tag}`;
const alice = `rq_alice_${tag}`;
const bob = `rq_bob_${tag}`;
const everyone = [author, alice, bob];
/** @type {any} */ let directory; /** @type {any} */ let database; /** @type {any} */ let capsules; /** @type {any} */ let transfers;
/** @type {any} */ let sharing; /** @type {any} */ let capsule;
let exports = 0;

before(async () => {
  if (!url) return;
  directory = await mkdtemp("/tmp/evimed-share-request-");
  database = new ControlPlaneDatabase({ databaseUrl: url, databasePoolMax: 6, databaseConnectionTimeoutMs: 5_000 });
  await migrateMemorySettings(database);
  await database.query(`INSERT INTO evimed_control.users(id,name,auth_type) VALUES ($1,'李主任','development'),($2,'Alice Request','development'),($3,'Bob Request','development')`,
    [author, alice, bob]);
  await migrateCapsuleShare(database);
  await migrateNotifications(database);
  const documents = new ProductDocuments(database);
  capsules = new CapsuleService(documents);
  transfers = new CapsuleTransferService({ documents, capsules, identities: new CapsuleIdentityStore(directory), dataDir: directory });
  const exportOnce = transfers.export.bind(transfers);
  transfers.export = async (...args) => { exports += 1; return exportOnce(...args); };
  const links = new CapsuleShareLinks({ database, ttlDays: 30, maxUses: 20 });
  sharing = new CapsuleSharing({ database, transfers, links, notifications: new NotificationService(database), perDay: 1000 });
  capsule = await makeCapsule(capsules, author, { title: "我的记忆胶囊" });
  await capsules.addEntry(author, capsule.id, { factKind: "method_preference", layer: "methods", content: "纳入标准先写成表格再检索。" });
});
after(async () => {
  if (database) {
    await database.query("DELETE FROM evimed_control.users WHERE id=ANY($1::text[])", [everyone]);
    await database.close();
  }
  if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const counts = async () => {
  const rows = (await database.query(`SELECT
      (SELECT count(*)::int FROM evimed_share.deliveries WHERE owner_id=$1) AS deliveries,
      (SELECT count(DISTINCT snapshot_id)::int FROM evimed_share.deliveries WHERE owner_id=$1) AS snapshots,
      (SELECT count(*)::int FROM evimed_inbox.notifications WHERE user_id=ANY($2::text[]) AND source->>'type'='share') AS notices`, [author, [alice, bob]])).rows[0];
  return { ...rows, exports };
};

test("UX-capsule-send-request-id: repeats of one request id, in sequence and at once, do one delivery's work and give its answer", options, async () => {
  let generated = 0;
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 4 }), fc.boolean(), fc.subarray([alice, bob], { minLength: 1 }), async (repeats, together, recipients) => {
    generated += 1;
    const requestId = `req_${randomUUID().replaceAll("-", "")}`;
    const before = await counts();
    const send = () => sharing.deliver(author, capsule.id, { recipients, requestId });
    const answers = together ? await Promise.all(Array.from({ length: repeats }, send)) : await (async () => {
      const list = [];
      for (let index = 0; index < repeats; index += 1) list.push(await send());
      return list;
    })();
    const after = await counts();
    assert.equal(after.exports - before.exports, 1, "one snapshot exported");
    assert.equal(after.snapshots - before.snapshots, 1);
    assert.ok(after.deliveries - before.deliveries <= recipients.length);
    assert.ok(after.notices - before.notices <= recipients.length, "no second notice");
    for (const answer of answers) assert.deepEqual(answer, answers[0], "every repeat is given the first answer");
  }), { numRuns: 12 });
  assert.equal(generated, 12);
});

test("UX-capsule-send-request-id: the same id with a different delivery is refused, and a send with no id still sends each time", options, async () => {
  const requestId = `req_${randomUUID().replaceAll("-", "")}`;
  await sharing.deliver(author, capsule.id, { recipients: [alice], requestId });
  await assert.rejects(sharing.deliver(author, capsule.id, { recipients: [bob], requestId }), { status: 400, code: "capsule_payload_invalid" });
  await assert.rejects(sharing.deliver(author, capsule.id, { recipients: [alice], requestId: "bad id!" }), { status: 400, code: "capsule_payload_invalid" });
  const before = await counts();
  await sharing.deliver(author, capsule.id, { recipients: [alice] });
  await sharing.deliver(author, capsule.id, { recipients: [alice] });
  assert.equal((await counts()).exports - before.exports, 2);
});

test("UX-capsule-send-request-id: an attempt that failed releases its id, so the retry does the work", options, async () => {
  const requestId = `req_${randomUUID().replaceAll("-", "")}`;
  const original = transfers.export;
  transfers.export = async () => { throw Object.assign(new Error("export failed"), { status: 500 }); };
  try { await assert.rejects(sharing.deliver(author, capsule.id, { recipients: [alice], requestId })); }
  finally { transfers.export = original; }
  const before = await counts();
  const answer = await sharing.deliver(author, capsule.id, { recipients: [alice], requestId });
  assert.ok(answer.snapshot);
  assert.equal((await counts()).exports - before.exports, 1);
});
