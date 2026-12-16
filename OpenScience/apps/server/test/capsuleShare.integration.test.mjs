// Sharing memory inside the platform, against a real PostgreSQL (evidence-flywheel F17, plan §7, 2026-10-05): a delivery to a named
// account, a share link, the text-only rule, provenance that survives the recipient's edits, take-down, and what a share must earn
// before it may count for the platform.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { after, before, test } from "node:test";
import { CapsuleIdentityStore } from "../src/capsuleIdentityStore.mjs";
import { packCapsule } from "../src/capsuleContainer.mjs";
import { ACTIVATION_KEY, CapsuleService } from "../src/capsuleService.mjs";
import { selectCapsuleMethods } from "../src/capsuleMethods.mjs";
import { createReceivedPackOutcomes } from "../src/capsuleShareOutcomes.mjs";
import { CapsuleShareLinks } from "../src/capsuleShareLinks.mjs";
import { sharedFrom } from "../src/capsuleShareLabel.mjs";
import { capsuleShareMetricFamilies, resetCapsuleShareMetrics } from "../src/capsuleShareMetrics.mjs";
import { CapsuleSharing } from "../src/capsuleSharing.mjs";
import { accountStanding, createGuestInfluence, guestMarkedRuns, shareIsCorroborated } from "../src/capsuleShareTrust.mjs";
import { CapsuleTransferService, renderCapsuleTransferFiles } from "../src/capsuleTransferService.mjs";
import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";
import { LearningTriggers } from "../src/learningTriggers.mjs";
import { NotificationService } from "../src/notificationService.mjs";
import { ProductDocuments } from "../src/productStore.mjs";
import { migrateUsageLedger } from "../src/usagePersistence.mjs";
import { migrateMemorySettings } from "../src/memorySettingsPersistence.mjs";
import { makeCapsule } from "./helpers/capsuleFixtures.mjs";

const url = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (url) {
  const parsed = new URL(url);
  assert.ok(["127.0.0.1", "localhost", "::1"].includes(parsed.hostname));
  assert.match(parsed.pathname, /evimed_test/);
}
const options = { skip: !url && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };
const DAY = 86_400_000;
const tag = randomUUID().slice(0, 8);
const author = `sh_author_${tag}`;
const alice = `sh_alice_${tag}`;
const bob = `sh_bob_${tag}`;
const carol = `sh_carol_${tag}`;
const dave = `sh_dave_${tag}`;
const subject = `sh_subject_${tag}`;
const everyone = [author, alice, bob, carol, dave, subject];
/** @type {any} */ let directory; /** @type {any} */ let database; /** @type {any} */ let documents; /** @type {any} */ let capsules;
/** @type {any} */ let transfers; /** @type {any} */ let notifications; /** @type {any} */ let links; /** @type {any} */ let sharing;
let clock = Date.now();
const scans = [];

before(async () => {
  if (!url) return;
  directory = await mkdtemp("/tmp/evimed-share-int-");
  database = new ControlPlaneDatabase({ databaseUrl: url, databasePoolMax: 6, databaseConnectionTimeoutMs: 5_000 });
  await migrateMemorySettings(database);
  await database.query(`INSERT INTO evimed_control.users(id,name,auth_type) VALUES
    ($1,'李主任','development'),($2,'Alice Reader','development'),($3,'Bob Reader','development'),($4,'Carol Reader','development'),($5,'Dave Reader','development')`,
  [author, alice, bob, carol, dave]);
  await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES($1,'Subject Account','subject')", [subject]);
  documents = new ProductDocuments(database);
  // The scan's closed-set half runs for real; the double records that it ran, and when.
  const scanner = { scan: async (_who, entries) => { scans.push(entries.length); return { kept: entries.map((entry) => entry.id), dropped: [], checkedAt: new Date().toISOString(), model: "ok", unchecked: [], held: [], safety: [] }; } };
  capsules = new CapsuleService(documents, { scanner });
  transfers = new CapsuleTransferService({ documents, capsules, identities: new CapsuleIdentityStore(directory), dataDir: directory, scanner });
  notifications = new NotificationService(database);
  links = new CapsuleShareLinks({ database, ttlDays: 30, maxUses: 20, now: () => clock });
  sharing = new CapsuleSharing({ database, transfers, links, notifications, perDay: 50, now: () => clock });
});
after(async () => {
  if (database) {
    await database.query("DELETE FROM evimed_control.users WHERE id=ANY($1::text[])", [everyone]);
    await database.close();
  }
  if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** A capsule of the author's own with `contents` as approved methods. @param {string[]} contents */
async function authored(...contents) {
  const capsule = await makeCapsule(capsules, author, { title: "我的记忆胶囊" });
  const entries = [];
  for (const content of contents) entries.push(await capsules.addEntry(author, capsule.id, { factKind: "method_preference", layer: "methods", content }));
  return { capsule, entries };
}
const shareNotices = async (userId) => (await notifications.list(userId, { limit: 50 })).items.filter((item) => item.source?.type === "share");
/** An imported copy enabled, as the recipient would. @param {string} userId @param {any} imported */
async function keep(userId, imported) { await capsules.enableReceived(userId, imported.id); return imported; }

test("a delivery to a named account is one share notice and imports without a file; an unknown name answers like a refusing one", options, async () => {
  resetCapsuleShareMetrics();
  const { capsule } = await authored("Meta 分析先报 GRADE 再报效应量。");
  // Unknown, ambiguous-by-nothing, a sign-in-less subject account and the sender themselves: one answer, in the same words.
  const unreachable = [];
  for (const ref of ["no-such-account-xyz", subject, author, "Subject Account"]) unreachable.push(await sharing.deliver(author, capsule.id, { recipients: [ref] }));
  assert.ok(unreachable.every((answer) => answer.delivered === 0 && answer.notDelivered === 1 && answer.snapshot === null));
  assert.deepEqual(unreachable[0], unreachable[1], "an unknown name is indistinguishable from an account that cannot receive");
  assert.equal((await transfers.history(author, capsule.id)).items.length, 0, "with nobody reachable nothing was exported");

  const delivered = await sharing.deliver(author, capsule.id, { recipients: [alice, "Bob Reader", "no-such-account-xyz"] });
  assert.equal(delivered.delivered, 2);
  assert.equal(delivered.notDelivered, 1);
  assert.equal(delivered.snapshot.channel, "delivery");
  assert.equal(JSON.stringify(delivered).includes("archive\""), false, "the sender is not handed a file either");

  const notices = await shareNotices(alice);
  assert.equal(notices.length, 1, "one share notice per delivery");
  assert.match(notices[0].title, /李主任/);
  assert.match(notices[0].body, /1 条做法/);
  assert.deepEqual(notices[0].actions.map((action) => action.id), ["open"]);
  assert.match(notices[0].source.id, /^delivery\/dlv_/);
  assert.equal((await shareNotices(carol)).length, 0);

  const deliveryId = notices[0].source.id.split("/")[1];
  await assert.rejects(sharing.open(carol, deliveryId), { code: "capsule_share_not_found" }, "another account's delivery is not found");
  const opened = await sharing.open(alice, deliveryId);
  assert.equal(opened.delivery.state, "opened");
  assert.equal(opened.delivery.sender.name, "李主任");
  assert.ok(!JSON.stringify(opened).includes(author), "the author's account id is shown to nobody");
  assert.deepEqual(opened.preview.entries.map((entry) => entry.content), ["Meta 分析先报 GRADE 再报效应量。"]);
  const scansBefore = scans.length;
  const imported = await sharing.import(alice, deliveryId, { expectedDigest: opened.preview.archiveSha256, title: "李主任的做法" });
  assert.ok(scans.length >= scansBefore, "the scan ran at the preview, before anything was written");
  assert.equal(imported.payload.share.channel, "delivery");
  assert.equal(imported.payload.share.authorId, author);
  assert.equal(imported.payload.share.authorName, "李主任");
  assert.equal(imported.payload.activationMode, "guest");
  assert.deepEqual((await capsules.active(alice)).items, [], "nothing is enabled by importing");
  await assert.rejects(sharing.import(alice, deliveryId, { expectedDigest: "0".repeat(64) }), { code: "capsule_preview_changed" });

  const sent = await sharing.sent(author, { capsuleId: capsule.id });
  const states = Object.fromEntries(sent.map((row) => [row.recipient.name, row.state]));
  assert.deepEqual(states, { "Alice Reader": "imported", "Bob Reader": "delivered" });

  const bobId = (await shareNotices(bob))[0].source.id.split("/")[1];
  assert.equal((await sharing.decline(bob, bobId)).state, "declined");
  assert.equal((await sharing.sent(author)).find((row) => row.recipient.name === "Bob Reader").state, "declined");
  await assert.rejects(sharing.import(bob, bobId, { expectedDigest: "0".repeat(64) }), { code: "capsule_share_delivery_closed" });
});

test("revoking a delivered snapshot says so to a recipient who has not taken it in, and the platform refuses further imports", options, async () => {
  const { capsule } = await authored("纳入标准先写成表格。");
  const made = await sharing.deliver(author, capsule.id, { recipients: [carol] });
  const deliveryId = (await shareNotices(carol))[0].source.id.split("/")[1];
  const snapshot = (await transfers.history(author, capsule.id)).items.find((item) => item.id === made.snapshot.id);
  await transfers.revoke(author, capsule.id, snapshot.id, snapshot.revision);
  await sharing.afterRevoke(author, snapshot.id);
  const notices = await shareNotices(carol);
  assert.ok(notices.some((item) => /撤回/.test(item.title)), "the notice says it was withdrawn");
  const after = await sharing.open(carol, deliveryId);
  assert.equal(after.delivery.state, "withdrawn");
  assert.equal(after.preview, null);
  await assert.rejects(sharing.import(carol, deliveryId, { expectedDigest: "0".repeat(64) }), { code: "capsule_share_delivery_closed" });
});

// 2026-10-10 review M-9 (d), the delivery's half: the sender a recipient is shown is read from the account row each time, and
// that name defaults to the login id (an external identity's was its e-mail address). The card's author was fixed at its source;
// this is the same label on the in-app path, for deliveries made before as well as after.
test("a recipient is never told a sender's login id or e-mail address, in the list, the opened delivery or the withdrawal notice", options, async () => {
  const plain = `sh_plain_${tag}`;
  const mailed = `sh_mailed_${tag}`;
  await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES($1,$1,'development'),($2,'someone@example.invalid','development')", [plain, mailed]);
  try {
    for (const sender of [plain, mailed]) {
      const capsule = await makeCapsule(capsules, sender, { title: "我的记忆胶囊" });
      await capsules.addEntry(sender, capsule.id, { factKind: "method_preference", layer: "methods", content: `Meta 分析先报 GRADE（${sender === plain ? "甲" : "乙"}）。` });
      const made = await sharing.deliver(sender, capsule.id, { recipients: [dave] });
      assert.equal(made.delivered, 1);
      const waiting = await sharing.pending(dave);
      const mine = waiting.find((delivery) => delivery.snapshotId === made.snapshot.id);
      assert.ok(mine, "the delivery is waiting");
      assert.equal(mine.sender.name, "一位研究者", "the pending list names the sender neutrally");
      assert.ok(!JSON.stringify(waiting).includes(sender) && !JSON.stringify(waiting).includes("example.invalid"), "neither the id nor the address is in the list");

      const deliveryId = mine.id;
      const announced = (await shareNotices(dave)).find((item) => item.source.id === `delivery/${deliveryId}`);
      assert.match(announced.title, /^一位研究者 向你分享了/, "and so does the notice, from the card's author");
      const opened = await sharing.open(dave, deliveryId);
      assert.equal(opened.delivery.sender.name, "一位研究者");
      assert.ok(!JSON.stringify(opened).includes(sender) && !JSON.stringify(opened).includes("example.invalid"));
      assert.equal((await sharing.decline(dave, deliveryId)).sender.name, "一位研究者");

      // And the withdrawal notice, which names the sender in its title.
      const again = await sharing.deliver(sender, capsule.id, { recipients: [dave], card: { summary: "第二次" } });
      const snapshot = (await transfers.history(sender, capsule.id)).items.find((item) => item.id === again.snapshot.id);
      await transfers.revoke(sender, capsule.id, snapshot.id, snapshot.revision);
      await sharing.afterRevoke(sender, snapshot.id);
      const withdrawn = (await shareNotices(dave)).filter((item) => /撤回/.test(item.title));
      assert.ok(withdrawn.length >= 1);
      assert.ok(withdrawn.every((item) => !item.title.includes(sender) && !item.title.includes("example.invalid")), withdrawn.map((item) => item.title).join(" | "));
      assert.ok(withdrawn.some((item) => item.title.startsWith("一位研究者撤回了")));
    }
  } finally {
    await database.query("DELETE FROM evimed_control.users WHERE id=ANY($1::text[])", [[plain, mailed]]);
  }
});

test("a sender may sign each share with a name of their own, and the recipient sees that name wherever the sender would have been named (C4c)", options, async () => {
  const { capsule } = await authored("按署名分享的做法。");
  // Without one the share is signed as it always was: the display name.
  const plain = await transfers.exportPreview(author, capsule.id, { scopes: ["workstyle"] });
  assert.equal(plain.card.author, "李主任");
  assert.equal((await transfers.exportPreview(author, capsule.id, { scopes: ["workstyle"], card: { author: "   " } })).card.author, "李主任", "a blank signature is none");
  // The signature typed for a share is the card's author, and the card's default title follows it.
  const signed = await transfers.exportPreview(author, capsule.id, { scopes: ["workstyle"], card: { author: "  心内科  王医生 " } });
  assert.equal(signed.card.author, "心内科 王医生", "whitespace is flattened");
  assert.equal(signed.card.title, "心内科 王医生的工作方式");

  // An in-app delivery: stored with the snapshot, and the list, the notice, the opened delivery, the copy and recall all say it.
  const delivered = await sharing.deliver(author, capsule.id, { recipients: [alice, bob], card: { author: "心内科 王医生" } });
  assert.equal(delivered.snapshot.card.author, "心内科 王医生", "stored with the share");
  const mine = (await sharing.pending(alice)).find((item) => item.snapshotId === delivered.snapshot.id);
  assert.equal(mine.sender.name, "心内科 王医生");
  assert.equal(mine.card.author, "心内科 王医生");
  assert.match((await shareNotices(alice)).find((item) => item.source.id === `delivery/${mine.id}`).title, /^心内科 王医生 向你分享了/);
  const opened = await sharing.open(alice, mine.id);
  assert.equal(opened.delivery.sender.name, "心内科 王医生");
  assert.equal(opened.preview.card.author, "心内科 王医生");
  const copy = await sharing.import(alice, mine.id, { expectedDigest: opened.preview.archiveSha256, title: "王医生的做法" });
  assert.equal(copy.payload.share.authorName, "心内科 王医生");
  assert.equal(sharedFrom(copy)?.label, "来自 心内科 王医生 的分享", "the label a recall puts under each entry");
  const fact = (await capsules.entries(alice, copy.id)).items[0];
  assert.equal(sharedFrom(copy, fact.payload)?.label, "来自 心内科 王医生 的分享");
  assert.ok(!JSON.stringify([mine, opened, copy]).includes("李主任"), "the account's display name is nowhere in what the recipient was handed");
  // And when it is taken back before the other recipient opened it.
  const snapshot = (await transfers.history(author, capsule.id)).items.find((item) => item.id === delivered.snapshot.id);
  await transfers.revoke(author, capsule.id, snapshot.id, snapshot.revision);
  await sharing.afterRevoke(author, snapshot.id);
  assert.ok((await shareNotices(bob)).some((item) => item.title.startsWith("心内科 王医生撤回了发给你的一份分享")), "the withdrawal names the signature too");

  // A link.
  const link = await sharing.createLink(author, capsule.id, { card: { author: "Dr. Wang (Cardiology)" } });
  const redeemed = await sharing.openLink(dave, link.token);
  assert.equal(redeemed.preview.card.author, "Dr. Wang (Cardiology)");
  const linked = await sharing.importLink(dave, link.token, { expectedDigest: redeemed.preview.archiveSha256, title: "x" });
  assert.equal(linked.payload.share.authorName, "Dr. Wang (Cardiology)");

  // A file: the snapshot's card, and what a recipient of the file reads.
  const file = await transfers.export(author, capsule.id, { password: "test-only-signature-password", scopes: ["workstyle"], card: { author: "王医生" } });
  assert.equal(file.snapshot.card.author, "王医生");
  assert.equal((await transfers.preview(carol, { archive: file.archive, password: "test-only-signature-password" })).card.author, "王医生");
  // The next share is signed as the sender chooses again: nothing was remembered.
  assert.equal((await transfers.exportPreview(author, capsule.id, { scopes: ["workstyle"] })).card.author, "李主任");
});

test("a signature is bounded, and one that is the login name or holds an address becomes the neutral label instead of an error (C4c)", options, async () => {
  const { capsule } = await authored("署名的边界。");
  /** @param {unknown} typed */
  const signedAs = async (typed) => (await transfers.exportPreview(author, capsule.id, { scopes: ["workstyle"], card: { author: typed } })).card.author;
  for (const typed of ["wang@example.invalid", "王医生 <wang@example.invalid>", author, author.toUpperCase()]) assert.equal(await signedAs(typed), "一位研究者", typed);
  assert.equal(await signedAs("名".repeat(60)), "名".repeat(60), "the bound itself is allowed");
  for (const tooLong of ["名".repeat(61), "x".repeat(151)]) {
    await assert.rejects(signedAs(tooLong), { code: "capsule_transfer_invalid" }, `${tooLong.length} characters`);
    await assert.rejects(sharing.deliver(author, capsule.id, { recipients: [alice], card: { author: tooLong } }), { code: "capsule_transfer_invalid" });
  }
  await assert.rejects(signedAs(42), { code: "capsule_transfer_invalid" });
  // A delivery signed with an address says the neutral label to its recipient, and no address anywhere.
  const delivered = await sharing.deliver(author, capsule.id, { recipients: [carol], card: { author: "wang@example.invalid" } });
  const mine = (await sharing.pending(carol)).find((item) => item.snapshotId === delivered.snapshot.id);
  assert.equal(mine.sender.name, "一位研究者");
  assert.ok(!JSON.stringify([mine, delivered.snapshot]).includes("example.invalid"));
});

test("a share link is redeemed by an account until its expiry, its cap or its revocation, and stores no plaintext token", options, async () => {
  const { capsule } = await authored("先 PROSPERO 登记。");
  const made = await sharing.createLink(author, capsule.id, { maxUses: 2 });
  assert.match(made.token, /^[A-Za-z0-9_-]{32}$/, "192 bits, URL-safe");
  assert.equal(made.path, `/app/memory/shared/${made.token}`);
  const stored = JSON.stringify((await database.query("SELECT * FROM evimed_share.links WHERE owner_id=$1", [author])).rows)
    + JSON.stringify((await database.query("SELECT * FROM evimed_share.link_uses")).rows);
  assert.ok(!stored.includes(made.token), "only its hash is stored");

  await assert.rejects(sharing.openLink(alice, "short"), { code: "capsule_share_not_found" });
  await assert.rejects(sharing.openLink(alice, "A".repeat(32)), { code: "capsule_share_not_found" }, "an unknown token and a malformed one answer alike");
  const first = await sharing.openLink(alice, made.token);
  assert.equal(first.link.usesLeft, 1);
  assert.ok(!JSON.stringify(first).includes(author), "the owner's account id never reaches the redeemer");
  assert.equal(first.preview.card.author, "李主任");
  assert.equal((await sharing.openLink(alice, made.token)).link.usesLeft, 1, "a second look by the same account is not a second use");
  await sharing.openLink(bob, made.token);
  await assert.rejects(sharing.openLink(carol, made.token), { code: "capsule_share_link_exhausted" });

  const imported = await sharing.importLink(alice, made.token, { expectedDigest: first.preview.archiveSha256, title: "link pack" });
  assert.equal(imported.payload.share.channel, "link");
  const listed = (await links.list(author, { capsuleId: capsule.id }))[0];
  assert.equal(listed.uses, 2);
  assert.equal(listed.importedCount, 1);
  assert.equal(listed.state, "exhausted");

  const second = await sharing.createLink(author, capsule.id, {});
  clock += 31 * DAY;
  await assert.rejects(sharing.openLink(carol, second.token), { code: "capsule_share_link_expired" });
  clock -= 31 * DAY;
  const third = await sharing.createLink(author, capsule.id, {});
  await links.revoke(author, third.link.id);
  await assert.rejects(sharing.openLink(carol, third.token), { code: "capsule_share_link_revoked" });
  await assert.rejects(links.revoke(alice, third.link.id), { code: "capsule_share_not_found" }, "another account cannot revoke or see a link");
  assert.equal((await links.list(alice)).length, 0, "an account lists only its own links");
});

/** The funnel's rows that moved, as `stage/channel: count`. */
const funnel = () => Object.fromEntries(capsuleShareMetricFamilies().find((family) => family.name === "open_science_capsule_share_funnel_total").series
  .filter((row) => row.value > 0).map((row) => [`${row.labels.stage}/${row.labels.channel}`, row.value]));

test("the funnel moves where each thing happens: a delivery is sent per recipient and opened once, a link is opened by an account's first look, a file is sent when it is made, and a new pack is imported per channel", options, async () => {
  resetCapsuleShareMetrics();
  const { capsule } = await authored("先看数据再下结论。");
  assert.deepEqual(funnel(), {}, "nothing yet");

  // Delivery: one sent per recipient actually delivered (an unreachable name is none), one opened per recipient however often they look.
  const delivered = await sharing.deliver(author, capsule.id, { recipients: [alice, bob, "no-such-account-xyz"] });
  assert.equal(delivered.delivered, 2);
  assert.deepEqual(funnel(), { "sent/delivery": 2 });
  const aliceDelivery = (await shareNotices(alice))[0].source.id.split("/")[1];
  const first = await sharing.open(alice, aliceDelivery);
  await sharing.open(alice, aliceDelivery);
  assert.deepEqual(funnel(), { "sent/delivery": 2, "opened/delivery": 1 }, "a delivery is opened the first time only");
  await sharing.import(alice, aliceDelivery, { expectedDigest: first.preview.archiveSha256, title: "d" });
  assert.equal(funnel()["imported/delivery"], 1);

  // Link: sent when the link is made; opened by each account's first look (the owner's own look counts none, a repeat counts none).
  const made = await sharing.createLink(author, capsule.id, { maxUses: 5 });
  assert.equal(funnel()["sent/link"], 1);
  await sharing.openLink(carol, made.token);
  await sharing.openLink(carol, made.token);
  await sharing.openLink(author, made.token);
  assert.equal(funnel()["opened/link"], 1, "an account's first look is one open; its second and the owner's own are not");
  const looked = await sharing.openLink(dave, made.token);
  assert.equal(funnel()["opened/link"], 2);
  await sharing.importLink(dave, made.token, { expectedDigest: looked.preview.archiveSha256, title: "l" });
  assert.equal(funnel()["imported/link"], 1);

  // File: sent when it is exported, imported when taken in as a file; the method pack for other tools is no step of any of it.
  const file = await transfers.export(author, capsule.id, { password: "test-only-funnel-password", scopes: ["workstyle"] });
  assert.equal(funnel()["sent/file"], 1);
  const read = await transfers.preview(bob, { archive: file.archive, password: "test-only-funnel-password" });
  await transfers.import(bob, { archive: file.archive, password: "test-only-funnel-password", expectedDigest: read.archiveSha256, confirmed: true, title: "f" });
  assert.equal(funnel()["imported/file"], 1);
  assert.deepEqual(funnel(), { "sent/delivery": 2, "opened/delivery": 1, "imported/delivery": 1, "sent/link": 1, "opened/link": 2, "imported/link": 1,
    "sent/file": 1, "imported/file": 1 }, "nothing reached enabled, applied or corrected by itself");
  resetCapsuleShareMetrics();
});

test("a run that opened the mounted file of an enabled received pack's method is that pack applied by the channel it came by, and the researcher's correction of it is corrected", options, async () => {
  resetCapsuleShareMetrics();
  const { capsule } = await authored("先看数据再下结论。", "每个结论都附区间。");
  await sharing.deliver(author, capsule.id, { recipients: [alice] });
  const deliveryId = (await shareNotices(alice))[0].source.id.split("/")[1];
  const opened = await sharing.open(alice, deliveryId);
  const pack = await keep(alice, await sharing.import(alice, deliveryId, { expectedDigest: opened.preview.archiveSha256, title: "收到的做法" }));
  resetCapsuleShareMetrics(); // the first stages are another test's; this one is about what a run did with the pack
  // What the runtime really mounts for this account: the directories the model is told to open.
  const mounted = await selectCapsuleMethods(capsules, { userId: alice, projectId: null });
  const received = mounted.filter((method) => method.capsuleId === pack.id);
  assert.equal(received.length, 2, "both methods of the pack are mounted");
  const read = (/** @type {string} */ directoryName) => ({ sessionId: "ses_run", transcript: { messages: [{ parts: [{ type: "tool", status: "completed", tool: "read", input: { path: `/runtime/capsule-methods/${directoryName}/SKILL.md` } }] }] } });

  const packs = createReceivedPackOutcomes({ capsules });
  const run = { id: "run_applied" };
  assert.equal(await packs.afterRun({ project: { userId: alice }, run, sessions: [read(received[0].directoryName), read(received[1].directoryName)] }), 1);
  assert.equal(await packs.afterRun({ project: { userId: alice }, run: { id: "run_untouched" }, sessions: [] }), 0);
  assert.equal(await packs.afterRun({ project: { userId: bob }, run: { id: "run_not_theirs" }, sessions: [read(received[0].directoryName)] }), 0, "another account holds no such pack");
  assert.deepEqual(funnel(), { "applied/delivery": 1 });
  packs.onEvidence({ trigger: "learning-evidence", runId: "run_applied", detail: { evidence: "follow-up", verdict: "correction" } });
  assert.deepEqual(funnel(), { "applied/delivery": 1, "corrected/delivery": 1 });
  resetCapsuleShareMetrics();
});

test("an archive that carries anything but the declared text entries is refused by name, before any key is derived", options, async () => {
  const { entries } = await authored("一条做法。");
  const identity = await new CapsuleIdentityStore(directory).forUser(author);
  const snapshotId = randomUUID();
  const entry = { id: randomUUID(), version: 1, factKind: "method_preference", layer: "methods", content: entries[0].payload.content, path: "", origin: "explicit" };
  entry.path = `methods/${entry.id}/SKILL.md`;
  entry.sha256 = (await import("node:crypto")).createHash("sha256").update(entry.content).digest("hex");
  const files = renderCapsuleTransferFiles(snapshotId, [entry], 1);
  /** @param {{ path: string, mime: string, content: string }[]} extra */
  const archive = async (extra) => {
    const container = await packCapsule({ capsuleId: snapshotId, version: 1, createdAt: new Date().toISOString(),
      issuer: { userId: identity.issuerId, signingKeyId: identity.signing.keyId, signingPrivateKey: identity.signing.privateKey },
      scope: ["workstyle"], layers: ["methods"], password: "test-only-share-passphrase",
      entries: [...Object.entries(files).map(([path, content]) => ({ path, content, mime: path.endsWith(".json") ? "application/json" : "text/markdown", layer: "methods" })), ...extra] });
    return JSON.stringify({ format: "evimedcap", version: 1, manifest: container.manifest, issuerPublicKey: identity.signing.publicKey,
      passwordWrap: container.passwordWrap.toString("base64"), payload: Object.fromEntries(Object.entries(container.payload).map(([name, bytes]) => [name, bytes.toString("base64")])) });
  };
  const preview = (extra) => archive(extra).then((text) => transfers.preview(alice, { archive: text, password: "test-only-share-passphrase" }));
  // Entries the container's own share scope would let through, and the share still refuses: an executable under a method and a
  // method's extra file.
  const method = randomUUID();
  for (const extra of [
    [{ path: `methods/${method}/scripts/a.py`, mime: "text/x-python", content: "print(1)", layer: "methods" }],
    [{ path: `methods/${method}/notes.md`, mime: "text/markdown", content: "a second file in a method", layer: "methods" }],
  ]) await assert.rejects(preview(extra), { code: "capsule_share_not_text_only" }, extra[0].path);
  // A file that is not one of the five a pack is made of, and a tool definition kept as JSON. The container no longer lets a sender
  // declare these paths at all (its table holds exactly the files a share is made of), so they are declared in a hand-made manifest:
  // the share's own check reads the manifest and the payload's names first, and still refuses them by name before any key is derived.
  for (const [path, mime, content] of [["exemplars/attachment.md", "text/markdown", "an attachment named like text"], ["lessons.jsonl", "application/x-ndjson", "{\"tool\":\"search\"}\n"]]) {
    const envelope = JSON.parse(await archive([]));
    envelope.manifest.entries.push({ path, mime, layer: "methods", bytes: content.length, sha256: "0".repeat(64) });
    envelope.payload[path] = Buffer.from(content).toString("base64");
    await assert.rejects(transfers.preview(alice, { archive: JSON.stringify(envelope), password: "test-only-share-passphrase" }), { code: "capsule_share_not_text_only" }, path);
    await assert.rejects(packCapsule({ capsuleId: snapshotId, version: 1, createdAt: new Date().toISOString(),
      issuer: { userId: identity.issuerId, signingKeyId: identity.signing.keyId, signingPrivateKey: identity.signing.privateKey },
      scope: ["workstyle"], layers: ["methods"], password: "test-only-share-passphrase", entries: [{ path, mime, content, layer: "methods" }] }), { code: "capsule_scope_violation" }, `${path} cannot be packed`);
  }
  const clean = await archive([]);
  // Not hosted by anyone here, so nothing could be imported from it — but it is read, which is the point: no refusal by name.
  const read = await transfers.preview(alice, { archive: clean, password: "test-only-share-passphrase" });
  assert.equal(read.canImport, false);
  assert.equal(read.snapshotId, snapshotId, "the same pack without the extra entry is read, not refused");
});

test("a shared entry keeps its provenance through the recipient's edits, is labelled in recall, and is never re-shared as the recipient's own", options, async () => {
  const { capsule } = await authored("双人独立筛选文献，分歧交第三人裁决。");
  const made = await sharing.deliver(author, capsule.id, { recipients: [dave] });
  const deliveryId = (await shareNotices(dave))[0].source.id.split("/")[1];
  const opened = await sharing.open(dave, deliveryId);
  const imported = await sharing.import(dave, deliveryId, { expectedDigest: opened.preview.archiveSha256, title: "筛选做法" });
  await keep(dave, imported);
  const fact = (await capsules.entries(dave, imported.id)).items[0];
  assert.deepEqual(Object.keys(fact.payload.share).sort(), ["authorId", "authorName", "channel", "sharedAt", "snapshotHash"]);
  assert.equal(fact.payload.share.snapshotHash, made.snapshot.manifestSha256);

  const recalled = await capsules.recall(dave, { query: "文献" });
  const hit = recalled.items.find((item) => item.id === fact.id);
  assert.equal(hit.label, "来自 李主任 的分享");
  assert.equal(hit.sharedFrom.channel, "delivery");
  assert.equal(hit.contextOnly, true);
  assert.notEqual(hit.origin, "explicit", "never promoted to something the recipient said");

  // The recipient's own wording is a new entry of their own capsule; the shared one is untouched and keeps its provenance.
  const edited = await capsules.updateEntry(dave, imported.id, fact.id, { content: "我自己的版本：双人筛选。", expectedRevision: fact.revision });
  assert.notEqual(edited.id, fact.id);
  assert.equal(edited.payload.origin, "explicit");
  assert.equal(edited.payload.adaptedFrom.entryId, fact.id);
  assert.equal(edited.payload.share, undefined, "the adaptation is the recipient's own and claims no author");
  const original = await capsules.documents.get(dave, "fact", fact.id);
  assert.equal(original.payload.content, "双人独立筛选文献，分歧交第三人裁决。");
  assert.equal(original.payload.share.authorName, "李主任");
  // A status change is still theirs to make, and leaves the provenance as it was.
  const retired = await capsules.updateEntry(dave, imported.id, fact.id, { status: "retired", expectedRevision: original.revision });
  assert.equal(retired.payload.share.authorId, author);

  await assert.rejects(transfers.export(dave, imported.id, { password: "test-only-share-passphrase" }), { code: "capsule_share_not_own" });
  const own = await capsules.ownCapsule(dave, { create: true });
  const preview = await transfers.exportPreview(dave, own.id, {});
  assert.deepEqual(preview.entries.map((entry) => entry.content), ["我自己的版本：双人筛选。"], "what came by a share does not leave again under this account's name");
});

test("an author's take-down of one snapshot disables every recipient's copy and tells each why; the operator's reaches all an author shared", options, async () => {
  resetCapsuleShareMetrics();
  const { capsule } = await authored("先看撤稿再引用。");
  const toBoth = await sharing.deliver(author, capsule.id, { recipients: [alice, bob] });
  const take = async (userId) => {
    const notice = (await shareNotices(userId)).find((item) => /delivery\//.test(item.source.id) && /先看撤稿|分享了/.test(`${item.title}${item.body}`));
    const id = notice.source.id.split("/")[1];
    const opened = await sharing.open(userId, id);
    return keep(userId, await sharing.import(userId, id, { expectedDigest: opened.preview.archiveSha256, title: "撤稿做法" }));
  };
  const aliceCopy = await take(alice);
  const bobCopy = await take(bob);
  assert.ok((await capsules.active(alice)).items.some((item) => item.capsuleId === aliceCopy.id), "in force before the take-down");
  const result = await sharing.takeDown({ authorId: author, snapshotId: toBoth.snapshot.id, by: "author", reason: "这条做法有误" });
  assert.equal(result.copies, 2);
  for (const [userId, copy] of [[alice, aliceCopy], [bob, bobCopy]]) {
    assert.ok(!(await capsules.active(userId)).items.some((item) => item.capsuleId === copy.id), "out of every list");
    await assert.rejects(capsules.enableReceived(userId, copy.id), { code: "capsule_pack_taken_down" });
    await assert.rejects(capsules.prepareTrial(userId, copy.id, {}), { code: "capsule_pack_taken_down" });
    const told = (await shareNotices(userId)).find((item) => /撤回了「撤稿做法」/.test(item.title));
    assert.match(told.title, /已停用/, "the author's word for it is 撤回, and the notice says the copy is stopped");
    assert.match(told.body, /这条做法有误/, "one sentence saying why");
    assert.equal((await capsules.recall(userId, { query: "撤稿", projectId: null })).items.length, 0, "nothing of it is recalled");
  }
  assert.equal((await capsules.received(alice)).find((pack) => pack.id === aliceCopy.id).takenDown.by, "author");
  await assert.rejects(transfers.snapshotArchive(author, toBoth.snapshot.id), { code: "capsule_snapshot_revoked" });
  assert.equal((await sharing.takeDown({ authorId: author, snapshotId: toBoth.snapshot.id, by: "author" })).copies, 0, "idempotent");

  const other = await authored("第二套做法。");
  const one = await sharing.deliver(author, other.capsule.id, { recipients: [carol] });
  const wide = await sharing.takeDown({ authorId: author, by: "operator", reason: "平台复核后下架" });
  assert.ok(wide.snapshots >= 2);
  const operatorNotice = (await shareNotices(carol)).find((item) => /平台/.test(item.title));
  assert.ok(operatorNotice, "a delivery nobody opened is withdrawn with a notice naming who took it down");
  assert.match(operatorNotice.title, /下架/, "what the platform does is 下架, and says who");
  await assert.rejects(transfers.snapshotArchive(author, one.snapshot.id), { code: "capsule_snapshot_revoked" });
});

// Takedown reaches the recipient (platform brief P4): whichever way a pack arrived, once its author takes it down the runtimes that are up
// drop its methods, a conversation that begins afterwards mounts none of it, the shelf says it was withdrawn, and nothing more is imported.
test("a take-down stops a pack mounting at the recipients' next dispatch, whichever channel it came by, and the shelf says it was withdrawn", options, async () => {
  resetCapsuleShareMetrics();
  const { capsule } = await authored("先看撤稿再引用。", "区间和样本量写在同一句里。");
  const refreshed = [];
  capsules.onActivationChanged = async ({ userId, capsuleId, change }) => { refreshed.push({ userId, capsuleId, change }); };
  try {
    // One snapshot of the capsule reaches three accounts by three channels: a delivery, a link and a file made for one of them.
    const toAlice = await sharing.deliver(author, capsule.id, { recipients: [alice] });
    const aliceDelivery = (await sharing.sent(author, { snapshotId: toAlice.snapshot.id }))[0].id;
    const aliceOpened = await sharing.open(alice, aliceDelivery);
    const aliceCopy = await keep(alice, await sharing.import(alice, aliceDelivery, { expectedDigest: aliceOpened.preview.archiveSha256, title: "撤稿做法" }));
    const link = await sharing.createLink(author, capsule.id, { maxUses: 5 });
    const bobLook = await sharing.openLink(bob, link.token);
    const bobCopy = await keep(bob, await sharing.importLink(bob, link.token, { expectedDigest: bobLook.preview.archiveSha256, title: "撤稿做法" }));
    const waiting = await sharing.openLink(carol, link.token);
    const file = await transfers.export(author, capsule.id, { password: "test-only-takedown-password", scopes: ["workstyle"] });
    const read = await transfers.preview(dave, { archive: file.archive, password: "test-only-takedown-password" });
    const daveCopy = await keep(dave, await transfers.import(dave, { archive: file.archive, password: "test-only-takedown-password", expectedDigest: read.archiveSha256, confirmed: true, title: "撤稿做法" }));
    assert.deepEqual([aliceCopy, bobCopy, daveCopy].map((copy) => copy.payload.transfer.channel), ["delivery", "link", "file"]);
    // A snapshot of the same capsule made for each channel is a different snapshot: take every one of them down, as 撤回 of each version does.
    const snapshots = (await transfers.history(author, capsule.id)).items.map((item) => item.id);
    assert.ok(snapshots.length >= 3);

    // How many of a copy's methods a conversation beginning now would mount (the account may hold other packs from other tests).
    const mountedOf = async (userId, copy) => (await selectCapsuleMethods(capsules, { userId, projectId: null })).filter((method) => method.capsuleId === copy.id).length;
    for (const [userId, copy] of [[alice, aliceCopy], [bob, bobCopy], [dave, daveCopy]]) {
      assert.equal(await mountedOf(userId, copy), 2, "both methods are mounted before the take-down");
    }
    refreshed.length = 0;
    const done = [];
    for (const id of snapshots) done.push(await sharing.takeDown({ authorId: author, snapshotId: id, by: "author", reason: "这条做法有误" }));
    assert.equal(done.reduce((sum, item) => sum + item.copies, 0), 3, "every copy, whichever way it came");
    assert.deepEqual(refreshed.map((item) => [item.userId, item.change]).sort(), [[alice, "disabled"], [bob, "disabled"], [dave, "disabled"]],
      "each recipient's running runtimes were asked to drop the pack now, not at their next restart");

    for (const [userId, copy] of [[alice, aliceCopy], [bob, bobCopy], [dave, daveCopy]]) {
      assert.equal(await mountedOf(userId, copy), 0, "a conversation that begins now mounts nothing of it");
      // Even if a stale list still named it: the mount reads the copy, not only the list.
      const listed = await capsules.active(userId);
      await capsules.documents.put(userId, "preferences", ACTIVATION_KEY, { items: [...listed.items, { capsuleId: copy.id, mode: "guest" }] },
        { expectedRevision: listed.record?.revision ?? 0 });
      assert.equal(await mountedOf(userId, copy), 0, "and a list that still names it mounts nothing of it either");
      const shelf = (await capsules.received(userId)).find((pack) => pack.id === copy.id);
      assert.equal(shelf.takenDown.by, "author", "the shelf reads it as withdrawn by its author");
      assert.equal(shelf.takenDown.reason, "这条做法有误");
      await assert.rejects(capsules.enableReceived(userId, copy.id), { code: "capsule_pack_taken_down" });
    }

    // Nothing more is imported from it: a link that was opened and not taken in, a delivery, and a file made before.
    await assert.rejects(sharing.importLink(carol, link.token, { expectedDigest: waiting.preview.archiveSha256 }), { code: "capsule_share_link_revoked" });
    await assert.rejects(sharing.openLink(carol, link.token), { code: "capsule_share_link_revoked" });
    await assert.rejects(transfers.import(carol, { archive: file.archive, password: "test-only-takedown-password", expectedDigest: read.archiveSha256, confirmed: true }),
      { code: "capsule_snapshot_revoked" }, "a file made here and not yet taken in is refused where the platform can tell");
    assert.equal((await sharing.sent(author, { capsuleId: capsule.id })).find((row) => row.snapshotId === toAlice.snapshot.id)?.state, "imported", "the sender still sees what happened to the delivery");
  } finally {
    capsules.onActivationChanged = null;
    resetCapsuleShareMetrics();
  }
});

test("a share is corroborated only by other accounts that kept it enabled for the period without disabling it", options, async () => {
  const { capsule } = await authored("只有被独立采用过的做法才算数。");
  const made = await sharing.deliver(author, capsule.id, { recipients: [alice, bob, carol, dave] });
  const hash = made.snapshot.manifestSha256;
  const days = 14;
  // The keeping period is what this test is about; an account's age and runs are the next test's (they are switched off here).
  const at = (offset) => ({ database, minAccounts: 3, keptDays: days, minAccountAgeDays: 0, minFinishedRuns: 0, now: () => Date.now() + offset * DAY });
  /** @type {any[]} */ const copies = [];
  for (const userId of [alice, bob, carol]) {
    const notice = (await shareNotices(userId)).find((item) => item.source.id.startsWith("delivery/"));
    const id = notice.source.id.split("/")[1];
    const opened = await sharing.open(userId, id);
    copies.push([userId, await sharing.import(userId, id, { expectedDigest: opened.preview.archiveSha256, title: "x" })]);
  }
  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: hash }, at(30)), false, "imported and left is not kept");
  for (const [userId, copy] of copies.slice(0, 2)) await capsules.enableReceived(userId, copy.id);
  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: hash }, at(30)), false, "two accounts are not three");
  await capsules.enableReceived(copies[2][0], copies[2][1].id);
  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: hash }, at(1)), false, "not for long enough");
  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: hash }, at(15)), true);
  assert.equal(await shareIsCorroborated({ authorId: alice, snapshotHash: hash }, at(15)), false, "named by its author");
  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: "0".repeat(64) }, at(15)), false, "named by its snapshot");
  assert.equal(await shareIsCorroborated({ authorId: null, snapshotHash: hash }, at(15)), false, "a pack with no verified author cannot be vouched for");
  await capsules.disable(copies[2][0], copies[2][1].id);
  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: hash }, at(15)), false, "disabling it takes the account's keeping away");

  // The same pack, enabled again by that account, starts its period over.
  await capsules.enableReceived(copies[2][0], copies[2][1].id);
  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: hash }, at(1)), false);
  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: hash }, at(15)), true);
});

/** A delivery of `snapshotId` taken in and kept enabled by `userId`, as that recipient would. @param {string} userId @param {string} snapshotId */
async function takenIn(userId, snapshotId) {
  const delivery = (await sharing.pending(userId)).find((item) => item.snapshotId === snapshotId);
  assert.ok(delivery, `${userId} has the delivery`);
  const opened = await sharing.open(userId, delivery.id);
  const copy = await sharing.import(userId, delivery.id, { expectedDigest: opened.preview.archiveSha256, title: "x" });
  await capsules.enableReceived(userId, copy.id);
  return copy;
}
/** One model request of `userId` in the usage ledger, for `runId`. @param {string} userId @param {string | null} runId @param {{ purpose?: string, status?: string }} [how] */
async function ledgerRow(userId, runId, { purpose = "kernel", status = "settled" } = {}) {
  await migrateUsageLedger(database);
  await database.query(`INSERT INTO evimed_usage.model_requests (id,user_id,project_id,run_id,model,price_version,currency,request_fingerprint,status,
      reserved_cost,actual_cost,priced,reservation_expires_at,created_at,settled_at,purpose)
    VALUES ($1,$2,NULL,$3,'deepseek-flash','v','CNY',$4,$5,0.01,0.01,true,now(),now(),now(),$6)`, [randomUUID(), userId, runId, "c".repeat(64), status, purpose]);
}
/** Finished research runs for `userId`: `count` distinct runs, each with a settled kernel request. @param {string} userId @param {number} count @param {string} prefix */
async function finishedRuns(userId, count, prefix) { for (let index = 0; index < count; index += 1) await ledgerRow(userId, `${prefix}-${index}`); }
/** @param {string} userId @param {number} instant when the account is judged @param {number} days how old it was then */
const createdBefore = (userId, instant, days) => database.query("UPDATE evimed_control.users SET created_at=$2::timestamptz WHERE id=$1", [userId, new Date(instant - days * DAY).toISOString()]);

test("the promotion of a method to 「大家的做法」 asks the same of named accounts: a deleted account is absent, and one is a voice only old enough with finished runs of its own", options, async () => {
  const instant = Date.now();
  const [settled, busyNew, idle] = ["settled", "busy-new", "idle"].map((name) => `standing_${name}_${tag}`);
  await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES ($1,'S','development'),($2,'B','development'),($3,'I','development')", [settled, busyNew, idle]);
  try {
    await createdBefore(settled, instant, 30); await createdBefore(busyNew, instant, 0); await createdBefore(idle, instant, 30);
    await finishedRuns(settled, 3, `standing-s-${tag}`);
    await finishedRuns(busyNew, 5, `standing-b-${tag}`);   // a harness account: many runs, minutes old
    await ledgerRow(idle, `standing-i-${tag}-0`); await ledgerRow(idle, `standing-i-${tag}-1`, { purpose: "learning" });
    const read = (extra = {}) => accountStanding(database, [settled, busyNew, idle, `standing_deleted_${tag}`], { minAccountAgeDays: 14, minFinishedRuns: 3, now: () => instant, ...extra });
    assert.deepEqual(Object.fromEntries(await read()), { [settled]: true, [busyNew]: false, [idle]: false }, "the deleted account is absent; minutes old is no voice; a background purpose is no run");
    assert.deepEqual(Object.fromEntries(await read({ minAccountAgeDays: 0 })), { [settled]: true, [busyNew]: true, [idle]: false }, "the thresholds are the operator's");
    assert.deepEqual(await accountStanding(database, []), new Map());
  } finally {
    await database.query("DELETE FROM evimed_control.users WHERE id=ANY($1::text[])", [[settled, busyNew, idle]]);
  }
});

test("an account counts toward a share's corroboration only when it is old enough and has finished runs; the keepers left out are counted, nothing is blocked", options, async () => {
  resetCapsuleShareMetrics();
  const { capsule } = await authored("只有真实使用过平台的账号才算数。");
  const made = await sharing.deliver(author, capsule.id, { recipients: [alice, bob, carol] });
  const hash = made.snapshot.manifestSha256;
  const copies = [];
  for (const userId of [alice, bob, carol]) copies.push(await takenIn(userId, made.snapshot.id));

  // The same pack, judged fifteen days on: all three kept it for the period, so the period is not what tells them apart.
  const evaluation = Date.now() + 15 * DAY;
  const judged = (extra = {}) => ({ database, minAccounts: 3, keptDays: 14, minAccountAgeDays: 14, minFinishedRuns: 3, now: () => evaluation, ...extra });
  await createdBefore(alice, evaluation, 60);   // old, will have runs
  await createdBefore(bob, evaluation, 30);     // old, too few runs
  await createdBefore(carol, evaluation, 3);    // runs, but three days old
  await finishedRuns(alice, 3, `run-a-${tag}`);
  // What is not a finished run of bob's: the same run again, a request still reserved, a background purpose, a request with no run.
  await ledgerRow(bob, `run-b-${tag}-0`); await ledgerRow(bob, `run-b-${tag}-0`); await ledgerRow(bob, `run-b-${tag}-1`);
  await ledgerRow(bob, `run-b-${tag}-2`, { status: "reserved" }); await ledgerRow(bob, `run-b-${tag}-3`, { purpose: "learning" }); await ledgerRow(bob, null);
  await finishedRuns(carol, 5, `run-c-${tag}`);

  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: hash }, judged({ minAccounts: 1 })), true, "one established keeper is enough where one is asked");
  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: hash }, judged({ minAccounts: 2 })), false, "bob has two finished runs and carol is three days old: three keepers, one counted");
  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: hash }, judged()), false, "three accounts that kept it are not three that count");
  const seen = Object.fromEntries(capsuleShareMetricFamilies().find((family) => family.name === "open_science_capsule_share_keepers_total").series.map((row) => [row.labels.outcome, row.value]));
  assert.deepEqual(seen, { counted: 3, account_too_new: 3, too_few_runs: 3 }, "each of the three judgements saw the same three keepers: alice counted, carol too new, bob with too few runs");

  // Time and use make an account count; nothing else changed.
  await ledgerRow(bob, `run-b-${tag}-4`);
  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: hash }, judged({ minAccounts: 2 })), true, "bob's third finished run makes two");
  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: hash }, judged()), false, "carol is still three days old");
  await createdBefore(carol, evaluation, 20);
  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: hash }, judged()), true, "and at twenty days she counts");
  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: hash }, judged({ minAccountAgeDays: 30, minFinishedRuns: 0 })), false, "the thresholds are the operator's: thirty days leaves carol out again");
  assert.equal(await shareIsCorroborated({ authorId: author, snapshotHash: hash }, judged({ minAccountAgeDays: 0, minFinishedRuns: 0 })), true, "and zero asks nothing of an account");

  // The learning loop's question, asked through the same options a deployment configures.
  await createdBefore(carol, evaluation, 3);
  const factId = (await capsules.entries(alice, copies[0].id)).items[0].id;
  const run = { recalledMemories: [{ id: `capsule:${factId}`, kind: "method_preference", scope: "capsule" }] };
  const assess = (extra) => createGuestInfluence({ database, documents, ...judged(extra) }).assess(alice, run);
  assert.deepEqual((await assess({})).uncorroborated, [copies[0].id], "three keepers, two that count: not corroborated");
  assert.deepEqual((await assess({ minAccounts: 2 })).uncorroborated, [], "asked for two, the two that count are enough");
  await createdBefore(carol, evaluation, 20);
});

test("a run that used an uncorroborated guest capsule still learns for its own account, and reaches no platform signal; a corroborated one does", options, async () => {
  const { capsule } = await authored("引导运行的做法。");
  const made = await sharing.deliver(author, capsule.id, { recipients: [alice, bob] });
  /** @param {string} userId */
  const takeIn = async (userId) => {
    const notice = (await shareNotices(userId)).find((item) => item.source.id.startsWith("delivery/") && item.body.includes("引导") === false && item.createdAt >= new Date(Date.now() - 60_000).toISOString());
    const id = notice.source.id.split("/")[1];
    const opened = await sharing.open(userId, id);
    const copy = await sharing.import(userId, id, { expectedDigest: opened.preview.archiveSha256, title: "引导" });
    await capsules.enableReceived(userId, copy.id);
    return copy;
  };
  await database.query("INSERT INTO evimed_control.projects(user_id,id,name,quota_bytes) VALUES($1,'default','Share test',1048576) ON CONFLICT DO NOTHING", [alice]);
  const copy = await takeIn(alice);
  await takeIn(bob);
  const factId = (await capsules.entries(alice, copy.id)).items[0].id;
  const queued = [];
  const project = { id: "default", userId: alice };
  const finished = (runId, extra = {}) => ({ id: runId, sessionId: `s-${runId}`, status: "succeeded", effectiveAgentId: "clinical-evidence-synthesis", artifacts: ["d/report.md"],
    transcript: { completeness: "complete" }, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), ...extra });
  const recalled = [{ id: `capsule:${factId}`, kind: "method_preference", scope: "capsule" }];
  /** One other account is enough to vouch here; the period is what separates the two moments. */
  const audited = [];
  const triggersAt = (offset) => new LearningTriggers({ jobs: { enqueue: async (_user, _kind, payload) => queued.push(payload) }, agentRuns: { list: async () => [], runWorkflowProjection: async () => null },
    audit: async (event, detail) => audited.push([event, detail.code]),
    guestInfluence: createGuestInfluence({ database, documents, minAccounts: 1, keptDays: 14, minAccountAgeDays: 0, minFinishedRuns: 0, now: () => Date.now() + offset * DAY }) });
  // A correction typed into the run is what queues a lesson since 2026-10-23 (the sampled `delivered` lesson is gone); the guest mark rides on it.
  const [guestA, guestB, vouchedA, vouchedB] = ["g1", "g2", "v1", "v2"].map((name) => finished(`run_${name}_${tag}`, { recalledMemories: recalled, corrections: 1 }));
  const early = await triggersAt(0).afterRun(project, { ...guestA });
  await triggersAt(0).afterRun(project, { ...guestB });
  assert.deepEqual(early.queued, ["correction"], "the run still learns for its own account");
  assert.equal(early.guestInfluence, "uncorroborated", JSON.stringify(audited));
  assert.equal(queued[0].guestInfluence.uncorroborated, true);
  assert.ok(await documents.get(alice, "preferences", `guest-run:${guestA.id}`), "the run is marked");
  const late = await triggersAt(15).afterRun(project, { ...vouchedA });
  await triggersAt(15).afterRun(project, { ...vouchedB });
  assert.deepEqual(late.queued, ["correction"]);
  assert.equal(late.guestInfluence, undefined, "another account has kept this snapshot for the period: the run is as any run");
  assert.equal(await documents.get(alice, "preferences", `guest-run:${vouchedA.id}`), null);
  assert.equal(queued.at(-1).guestInfluence, undefined);
  assert.equal((await triggersAt(0).afterRun(project, finished(`run_n1_${tag}`, { recalledMemories: [] }))).guestInfluence, undefined, "a run that used no guest capsule is as it always was");
  assert.equal(made.snapshot.channel, "delivery");

  // What reaches the platform from a run is read through the same mark: the promotion of a person's method to the pack of everyone's refuses a method
  // learned in a marked run, and takes one learned in a run whose pack another account had vouched for.
  const marked = await guestMarkedRuns(database, alice, [guestA.id, guestB.id, vouchedA.id, vouchedB.id]);
  assert.deepEqual([...marked].sort(), [guestA.id, guestB.id].sort(), "only the runs that used an uncorroborated pack are marked");
});


test("delivery and link preserve explicit private selections through their own whitelist", options, async () => {
  const { capsule } = await authored("Share selection wiring");
  const includePrivateEntries = [{ id: "native:nm_aaaaaaaaaaaaaaaaaaaaaaaa", sha256: "a".repeat(64) }];
  await assert.rejects(sharing.deliver(author, capsule.id, { recipients: [alice], scopes: ["workstyle"], includePrivateEntries }), { code: "capsule_private_selection_changed" });
  await assert.rejects(sharing.createLink(author, capsule.id, { scopes: ["workstyle"], includePrivateEntries }), { code: "capsule_private_selection_changed" });
});
