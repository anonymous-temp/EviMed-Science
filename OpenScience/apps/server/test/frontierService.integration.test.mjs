// What a reader is served, against a real PostgreSQL: lists and their keyset
// cursors, ETags and 304s, the in-process cache, a reader's own state, search
// legs, the status, follows and the operator's changes.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { FRONTIER_HIDE_REASONS } from "@evimed/domain";
import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";
import { bumpFrontierVersion, migrateFrontier } from "../src/frontierPersistence.mjs";
import { FrontierService, frontierVocabularyView } from "../src/frontierService.mjs";
import { TEST_VOCABULARY, insertItem, insertSource } from "./helpers/frontierFixtures.mjs";

const databaseUrl = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "localhost", "::1"].includes(parsed.hostname));
  assert.match(parsed.pathname, /evimed_test/);
}
const options = { skip: !databaseUrl && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };

const reader = { id: `reader_${randomUUID().slice(0, 8)}` };
const other = { id: `other_${randomUUID().slice(0, 8)}` };
const operator = { id: `operator_${randomUUID().slice(0, 8)}` };
const vocabulary = frontierVocabularyView(TEST_VOCABULARY);
const NOW = new Date("2026-09-22T04:00:00Z");

let database;
let capabilities;

before(async () => {
  if (!databaseUrl) return;
  database = new ControlPlaneDatabase({ databaseUrl, databasePoolMax: 6, databaseConnectionTimeoutMs: 2_000 });
  capabilities = await migrateFrontier(database, { dimension: 1024 });
  await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES ($1,'Reader','development'),($2,'Other','development'),($3,'Operator','development')",
    [reader.id, other.id, operator.id]);
});

after(async () => {
  if (!database) return;
  await database.query("DELETE FROM evimed_control.users WHERE id = ANY($1::text[])", [[reader.id, other.id, operator.id]]);
  await database.close();
});

beforeEach(async () => {
  if (!database) return;
  await database.query("DELETE FROM evimed_frontier.items");
  await database.query("DELETE FROM evimed_frontier.entries");
  await database.query("DELETE FROM evimed_frontier.sources");
  await database.query("DELETE FROM evimed_frontier.user_follows");
  await database.query("DELETE FROM evimed_frontier.user_prefs");
  await database.query("UPDATE evimed_frontier.meta SET value='0'::jsonb WHERE key IN ('content_version','plugin_cursor')");
  await insertSource(database, "nejm");
  await insertSource(database, "lancet", { name: "The Lancet" });
  await insertSource(database, "fda", { lane: "regulatory", source_type: "regulator" });
});

/** @param {Record<string, any>} [overrides] */
function serviceFor({ config: configOverrides = {}, ...overrides } = {}) {
  const config = { frontierEnabled: true, frontierAudience: "all", operatorUsers: [operator.id], frontierPreviewUsers: [],
    frontierDailyBudgetCny: 10, frontierTimeZone: "Asia/Shanghai", ...configOverrides };
  return new FrontierService({ database, vocabulary, now: () => NOW, ...overrides, config });
}

/** @param {Record<string, string>} values */
const params = (values = {}) => new URLSearchParams(values);

test("guest item detail respects publication and keeps reader state private", options, async () => {
  const visible = await insertItem(database, { title: "Public guest detail" });
  const withdrawn = await insertItem(database, { title: "Withdrawn guest detail" });
  const disabled = await insertItem(database, { sourceId: "lancet", title: "Disabled source detail" });
  await database.query("UPDATE evimed_frontier.items SET state='withdrawn' WHERE id=$1", [withdrawn.id]);
  await database.query("UPDATE evimed_frontier.sources SET enabled=false WHERE id='lancet'");
  let zoneReads = 0;
  const service = serviceFor();
  service.zonesForItem = async () => { zoneReads += 1; return [{ id: "private-zone", title: "Private zone" }]; };
  await service.setItemState(reader, visible.publicId, "star");
  const guest = await service.getItem(null, visible.publicId);
  assert.equal(guest.body.item.titleRaw, "Public guest detail");
  assert.deepEqual(guest.body.item.state, { starred: false, hidden: false, read: false });
  assert.deepEqual(guest.body.item.zones, []);
  assert.equal(Object.hasOwn(guest.body.item, "editorDiagnostics"), false);
  assert.equal(zoneReads, 0);
  assert.equal((await service.getItem(null, visible.publicId, guest.etag)).status, 304);
  const personal = await service.getItem(reader, visible.publicId, guest.etag);
  assert.equal(personal.status, 200);
  assert.notEqual(personal.etag, guest.etag);
  assert.equal(personal.body.item.state.starred, true);
  assert.equal(personal.body.item.zones[0].id, "private-zone");
  assert.equal(zoneReads, 1);
  await assert.rejects(service.getItem(null, withdrawn.publicId), { status: 404, code: "frontier_item_not_found" });
  await assert.rejects(service.getItem(null, disabled.publicId), { status: 404, code: "frontier_item_not_found" });
});

test("guest lists return published cards without reader state or model calls", options, async () => {
  const item = await insertItem(database, { title: "Published guest article" });
  const privateItem = await insertItem(database, { title: "Withdrawn guest article" });
  await database.query("UPDATE evimed_frontier.items SET state='withdrawn' WHERE id=$1", [privateItem.id]);
  let embeddings = 0;
  let impressions = 0;
  const service = serviceFor({
    embedder: { configured: true, async embedQuery() { embeddings += 1; throw new Error("Guest search must stay local"); } },
    interactions: { async serve() { impressions += 1; return "test-list"; } },
  });
  await service.setItemState(reader, item.publicId, "star");
  const query = params({ view: "all" });
  const guest = await service.listItems(null, query);
  const signedIn = await service.listItems(reader, query, guest.etag);
  assert.equal(signedIn.status, 200);
  assert.notEqual(signedIn.etag, guest.etag);
  assert.equal(signedIn.body.items[0].state.starred, true);
  assert.deepEqual(guest.body.items.map(({ id, state }) => [id, state]), [[item.publicId, { starred: false, hidden: false, read: false }]]);
  assert.equal(guest.body.listId, null);
  const found = await service.listItems(null, params({ view: "all", q: "guest" }));
  assert.equal(found.body.mode, "keyword");
  assert.deepEqual(found.body.items.map(({ id }) => id), [item.publicId]);
  assert.equal(Object.hasOwn(found.body.items[0], "editorDiagnostics"), false);
  assert.equal(embeddings, 0);
  assert.equal(impressions, 1);
  await assert.rejects(service.listItems(null, params({ starred: "1" })), { status: 401 });
});

test("saved items survive a muted source without exposing withdrawn or disabled content", options, async () => {
  const muted = await insertItem(database, { sourceId: "nejm", title: "Saved before muting" });
  const withdrawn = await insertItem(database, { sourceId: "nejm", title: "Withdrawn saved item" });
  const disabled = await insertItem(database, { sourceId: "lancet", title: "Disabled source saved item" });
  const service = serviceFor();
  for (const item of [muted, withdrawn, disabled]) await service.setItemState(reader, item.publicId, "star");
  await service.createFollow(reader, { kind: "source", key: "nejm", muted: true });
  await database.query("UPDATE evimed_frontier.items SET state='withdrawn' WHERE id=$1", [withdrawn.id]);
  await database.query("UPDATE evimed_frontier.sources SET enabled=false WHERE id='lancet'");
  const ordinary = await service.listItems(reader, params({ view: "all" }));
  const saved = await service.listItems(reader, params({ view: "all", starred: "1" }));
  assert.ok(!ordinary.body.items.some(item => item.id === muted.publicId));
  assert.deepEqual(saved.body.items.map(item => item.id), [muted.publicId]);
  const otherSaved = await service.listItems(other, params({ view: "all", starred: "1" }));
  assert.deepEqual(otherSaved.body.items, []);
});

test("feeds page articles by date regardless of thumbnails and retain search and safety order", options, async () => {
  const fixtures = [
    { media: [{ id: "a".repeat(64), kind: "image" }], at: "2026-09-20T03:00:00Z" },
    { media: [{ id: "b".repeat(64) }], at: "2026-09-21T04:00:00Z" },
    { media: [{ id: "bad" }, { id: "c".repeat(64), kind: "video-poster" }], at: "2026-09-21T04:00:00Z" },
    { media: [{ id: "d".repeat(64), kind: "video" }], at: "2026-09-21T05:00:00Z" },
    { media: [{ id: "bad" }, [{ id: "e".repeat(64) }], { id: "f".repeat(64), kind: ["image"] }], at: "2026-09-22T01:00:00Z" },
    { media: [], at: "2026-09-22T02:00:00Z" },
  ];
  const ids = [];
  for (const [index, { media, at }] of fixtures.entries()) {
    const item = await insertItem(database, { title: `Notice article ${index}`, timelineAt: at, publishedAt: at, selected: true, safetyAlert: true });
    await database.query("UPDATE evimed_frontier.items SET media=$1::jsonb WHERE id=$2", [JSON.stringify(media), item.id]);
    ids.push(item.publicId);
  }
  const service = serviceFor();
  const newestFirst = [...ids].reverse();
  const follow = await service.createFollow(reader, { kind: "source", key: "nejm", label: "NEJM" });
  for (const scope of [{ view: "selected" }, { view: "all", by: "published" }, { view: "all", follow: follow.follow.id }]) {
    let cursor;
    const seen = [];
    do {
      const page = await service.listItems(reader, params({ ...scope, limit: "2", ...(cursor ? { cursor } : {}) }));
      seen.push(...page.body.items);
      cursor = page.body.nextCursor;
      assert.ok(seen.length <= fixtures.length);
    } while (cursor);
    assert.deepEqual(seen.map((item) => item.id), newestFirst);
    assert.deepEqual(seen.map((item) => Boolean(item.thumb)), [false, false, false, true, true, true]);
  }
  const page = await service.listItems(reader, params({ view: "all" }));
  const legacy = await service.listItems(reader, params({ view: "all", hasImage: "1" }));
  assert.deepEqual(legacy.body.items.map((item) => item.id), newestFirst);
  assert.equal(legacy.etag, page.etag);
  for (const query of [{ sort: "time" }, { q: "Notice", sort: "time" }, { safety: "1" }]) {
    const result = await service.listItems(reader, params({ view: "all", ...query }), page.etag);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.items.map((item) => item.id), newestFirst);
  }
  const followedTopic = await service.createFollow(reader, { kind: "topic", key: "Notice", label: "Notices" });
  const topic = await service.listItems(reader, params({ view: "all", follow: followedTopic.follow.id }));
  const search = await service.listItems(reader, params({ view: "all", q: "Notice" }));
  assert.deepEqual(topic.body.items.map(item => item.id), search.body.items.map(item => item.id), "implicit topic search uses relevance, not media order");
});

test("province lists use the publisher's explicit Chinese geography, preserve chronology and exclude national or unknown sources", options, async () => {
  await database.query("UPDATE evimed_frontier.sources SET region='CN', province='JS' WHERE id='nejm'");
  await database.query("UPDATE evimed_frontier.sources SET region='CN', province='ZJ' WHERE id='lancet'");
  await database.query("UPDATE evimed_frontier.sources SET region='US', province='JS' WHERE id='fda'");
  await insertSource(database, "national", { name: "江苏新闻全国发布" });
  await database.query("UPDATE evimed_frontier.sources SET region='CN' WHERE id='national'");
  await insertItem(database, { sourceId: "nejm", title: "Older province update", timelineAt: "2026-09-20T00:00:00Z" });
  await insertItem(database, { sourceId: "nejm", title: "Newest province update", timelineAt: "2026-09-22T03:00:00Z" });
  await insertItem(database, { sourceId: "lancet", title: "Other province update" });
  await insertItem(database, { sourceId: "national", title: "江苏省 national update" });
  await insertItem(database, { sourceId: "fda", title: "江苏省 overseas update" });
  const service = serviceFor();
  const titles = (answer) => answer.body.items.map((item) => item.titleRaw);
  const js = await service.listItems(reader, params({ view: "all", province: "JS" }));
  assert.deepEqual(titles(js), ["Newest province update", "Older province update"]);
  assert.deepEqual(js.body.items.map(({ source }) => [source.province, source.provinceLabel]), [["JS", "江苏"], ["JS", "江苏"]]);
  const detail = await service.getItem(reader, js.body.items[0].id);
  assert.deepEqual([detail.body.item.source.province, detail.body.item.source.provinceLabel], ["JS", "江苏"]);
  const zj = await service.listItems(reader, params({ view: "all", province: "ZJ" }), js.etag);
  assert.equal(zj.status, 200, "a province change cannot reuse another province's entity tag");
  assert.deepEqual(titles(zj), ["Other province update"], "cached lists do not cross province scopes");
  assert.equal((await service.listItems(reader, params({ view: "all" }))).body.items.length, 5);
  assert.deepEqual(titles(await service.listItems(reader, params({ view: "all", province: "JS", window: "24h" }))), ["Newest province update"]);
  assert.deepEqual(titles(await service.listItems(reader, params({ view: "all", province: "GD" }))), []);
  const sources = (await service.sources(reader)).sources;
  assert.deepEqual([sources.find((source) => source.id === "nejm").province, sources.find((source) => source.id === "nejm").provinceLabel], ["JS", "江苏"]);
  assert.equal(sources.find((source) => source.id === "national").province, null);
  assert.equal(sources.find((source) => source.id === "fda").province, null);
});

test("the source directory filters by publisher province without crossing audience or province caches", options, async () => {
  await database.query("UPDATE evimed_frontier.sources SET region='CN', province='JS' WHERE id='nejm'");
  await database.query("UPDATE evimed_frontier.sources SET region='CN', province='ZJ' WHERE id='lancet'");
  await database.query("UPDATE evimed_frontier.sources SET region='US', province='JS' WHERE id='fda'");
  await insertSource(database, "national");
  await insertSource(database, "js-hidden");
  await insertSource(database, "js-retired");
  await database.query("UPDATE evimed_frontier.sources SET region='CN', province='JS', enabled=false WHERE id='js-hidden'");
  await database.query("UPDATE evimed_frontier.sources SET region='CN', province='JS', retired_at=now() WHERE id='js-retired'");
  const service = serviceFor();
  const list = (user, province) => service.sources(user, params({ province }));
  const js = await list(reader, "JS");
  assert.deepEqual(js.sources.map(({ id }) => id), ["nejm"]);
  assert.equal(js.counts.total, 2, "counts include disabled sources but exclude retired sources within the province");
  assert.equal(js.counts.enabled, 1);
  assert.deepEqual((await list(reader, "ZJ")).sources.map(({ id }) => id), ["lancet"]);
  assert.deepEqual((await list(operator, "JS")).sources.map(({ id }) => id).sort(), ["js-hidden", "js-retired", "nejm"]);
  assert.deepEqual((await list(reader, "GD")).sources, []);
  assert.deepEqual((await list(reader, "JS")).sources.map(({ id }) => id), ["nejm"]);
  assert.ok((await service.sources(reader)).sources.some(({ id }) => id === "national"));
  await assert.rejects(list(reader, "ZZ"), { status: 400, code: "frontier_query_invalid" });
});

test("province scopes bind list and search cursors, rankings and time-sort caches", options, async () => {
  await database.query("UPDATE evimed_frontier.sources SET region='CN', province=CASE id WHEN 'nejm' THEN 'JS' ELSE 'ZJ' END");
  for (const [sourceId, title, timelineAt] of [
    ["nejm", "Provincial oldest JS", "2026-09-21T01:00:00Z"],
    ["nejm", "Provincial newest JS", "2026-09-22T03:00:00Z"],
    ["lancet", "Provincial update ZJ", "2026-09-22T02:00:00Z"],
  ]) await insertItem(database, { sourceId, title, timelineAt });
  const service = serviceFor();
  const first = await service.listItems(reader, params({ view: "all", province: "JS", limit: "1" }));
  assert.ok(first.body.nextCursor);
  assert.equal(first.body.items[0].titleRaw, "Provincial newest JS");
  const next = await service.listItems(reader, params({ view: "all", province: "JS", limit: "1", cursor: first.body.nextCursor }));
  assert.equal(next.body.items[0].titleRaw, "Provincial oldest JS");
  for (const province of ["ZJ", ""]) await assert.rejects(service.listItems(reader, params({ view: "all", province, limit: "1", cursor: first.body.nextCursor })), { code: "invalid_cursor" });
  for (const sort of ["relevance", "time"]) {
    const js = await service.listItems(reader, params({ view: "all", province: "JS", q: "Provincial", sort, limit: "1" }));
    assert.match(js.body.items[0].titleRaw, /JS$/);
    assert.ok(js.body.nextCursor);
    const zj = await service.listItems(reader, params({ view: "all", province: "ZJ", q: "Provincial", sort }));
    assert.deepEqual(zj.body.items.map((item) => item.titleRaw), ["Provincial update ZJ"]);
    await assert.rejects(service.listItems(reader, params({ view: "all", province: "ZJ", q: "Provincial", sort, cursor: js.body.nextCursor })), { code: "invalid_cursor" });
  }
  const followed = await service.createFollow(reader, { kind: "source", key: "nejm", label: "Province publisher" });
  assert.equal((await service.listItems(reader, params({ view: "all", province: "JS", follow: followed.follow.id }))).body.items.length, 2);
  assert.equal((await service.listItems(reader, params({ view: "all", province: "ZJ", follow: followed.follow.id }))).body.items.length, 0);
});

test("policy lists and search stay within genre across lanes, pagination and shared caches", options, async () => {
  const first = await insertItem(database, { title: "Notice first policy", lane: "regulatory", timelineAt: "2026-09-22T03:00:00Z" });
  const second = await insertItem(database, { title: "Notice other lane policy", lane: "public-health", timelineAt: "2026-09-22T02:00:00Z" });
  const approval = await insertItem(database, { title: "Notice regulatory approval", lane: "regulatory", timelineAt: "2026-09-22T00:00:00Z" });
  await database.query("UPDATE evimed_frontier.items SET genre = CASE WHEN id = $1 THEN 'approval' ELSE 'policy' END", [approval.id]);
  const service = serviceFor();
  const titles = (page) => page.body.items.map(item => item.titleRaw);
  const firstPage = await service.listItems(reader, params({ view: "all", genre: "policy", limit: "1" }));
  assert.deepEqual(titles(firstPage), ["Notice first policy"]);
  const cursor = firstPage.body.nextCursor;
  const secondPage = await service.listItems(reader, params({ view: "all", genre: "policy", limit: "1", cursor }));
  assert.deepEqual(titles(secondPage), ["Notice other lane policy"]);
  await assert.rejects(service.listItems(reader, params({ view: "all", limit: "1", cursor })), { code: "invalid_cursor" });
  for (const genre of ["policy", "approval", "policy"]) {
    const search = await service.listItems(reader, params({ view: "all", genre, q: "Notice", sort: "time" }));
    assert.deepEqual(search.body.items.map(item => item.id), genre === "policy" ? [first.publicId, second.publicId] : [approval.publicId]);
  }
});

test("c3-select: a card carries 「可能改变实践」 only once it was admitted, and an item of a stream is named for its journal", options, async () => {
  await insertSource(database, "pubmed-core", { name: "PubMed 检索流 · 核心临床期刊", access: "eutils-query", owner_entity: "U.S. National Library of Medicine" });
  const admitted = await insertItem(database, { selected: true, timelineAt: "2026-09-22T03:00:00Z", title: "Approval with a label", scores: { authority: 24, impact: 20, novelty: 12, relevance: 12 } });
  const proposed = await insertItem(database, { selected: true, timelineAt: "2026-09-22T02:50:00Z", title: "Proposal not admitted" });
  const streamed = await insertItem(database, { selected: true, sourceId: "pubmed-core", timelineAt: "2026-09-22T02:40:00Z", title: "A paper found by the stream" });
  const bare = await insertItem(database, { selected: true, sourceId: "pubmed-core", timelineAt: "2026-09-22T02:30:00Z", title: "A paper without a journal" });
  await database.query("UPDATE evimed_frontier.items SET practice_changing = true, practice_zh = $2 WHERE id = $1", [admitted.id, "国内首个获批，改变一线用药选择。"]);
  await database.query("UPDATE evimed_frontier.items SET practice_changing = false, practice_zh = $2 WHERE id = $1", [proposed.id, "held, not admitted"]);
  await database.query("UPDATE evimed_frontier.item_texts SET journal = 'The lancet. Gastroenterology & hepatology' WHERE item_id = $1", [streamed.id]);
  const answer = await serviceFor().listItems(reader, params());
  const card = (/** @type {string} */ id) => answer.body.items.find((entry) => entry.id === id);
  assert.deepEqual(card(admitted.publicId).practice, { reason: "国内首个获批，改变一线用药选择。" });
  assert.equal(card(proposed.publicId).practice, null, "a proposal that was not admitted is never served");
  assert.equal(card(streamed.publicId).source.name, "The lancet. Gastroenterology & hepatology", "the journal, not 「PubMed」 or the stream");
  assert.equal(card(bare.publicId).source.name, "PubMed", "a stream's item without a journal reads as its institution");
  assert.equal(card(admitted.publicId).source.name, "NEJM Journal", "any other source keeps the registry's name");
  const detail = await serviceFor().getItem(reader, streamed.publicId);
  assert.equal(detail.body.item.source.name, "The lancet. Gastroenterology & hepatology");
});

test("the selected view lists selected, published items of enabled sources, newest first, with the card's fields", options, async () => {
  const selected = await insertItem(database, { selected: true, selectedRule: "threshold", timelineAt: "2026-09-22T03:00:00Z",
    title: "SGLT2 in heart failure", titleZh: "SGLT2 抑制剂用于心衰", summaryZh: "导读", reasonZh: "理由", specialties: ["cardiology", "bogus"],
    flags: ["preprint", "unknown-flag"], entities: { drugs: ["dapagliflozin"], trials: [], orgs: [], diseases: ["heart failure"] },
    openAccess: "gold", oaPdfUrl: "https://example.org/a.pdf", scores: { authority: 30, impact: 15, novelty: 3, relevance: null },
    mentions: [{ sourceId: "lancet", url: "https://lancet.example.org/1", publishedAt: "2026-09-22T02:00:00Z" },
      { sourceId: "nejm", url: "https://nejm.example.org/dup" }] });
  await insertItem(database, { selected: true, timelineAt: "2026-09-21T03:00:00Z", title: "Older selected" });
  await insertItem(database, { selected: false, timelineAt: "2026-09-22T03:30:00Z", title: "Not selected" });
  await insertItem(database, { selected: true, state: "withdrawn", title: "Withdrawn" });
  await insertItem(database, { selected: true, sourceId: "fda", title: "From a disabled source" });
  await database.query("UPDATE evimed_frontier.sources SET enabled=false WHERE id='fda'");

  const service = serviceFor();
  const answer = await service.listItems(reader, params());
  assert.equal(answer.status, 200);
  assert.match(answer.etag, /^W\/"0\.0\.[a-f0-9]{16}"$/);
  assert.equal(answer.body.mode, "list");
  assert.equal(answer.body.version, "0");
  assert.deepEqual(answer.body.items.map((item) => item.titleRaw), ["SGLT2 in heart failure", "Older selected"]);
  const card = answer.body.items[0];
  assert.equal(card.id, selected.publicId);
  assert.equal(card.title, "SGLT2 抑制剂用于心衰");
  assert.equal(card.laneLabel, "临床证据");
  assert.equal(card.sourceTypeLabel, "期刊");
  assert.equal(card.evidenceTypeLabel, "RCT");
  assert.deepEqual(card.specialties, [{ key: "cardiology", label: "心血管" }], "an unknown specialty never reaches a card");
  assert.deepEqual(card.flags, [{ key: "preprint", label: "未经同行评议" }]);
  assert.deepEqual(card.levels, { authority: "high", impact: "medium", novelty: "low", relevance: null });
  assert.deepEqual([card.score, card.scoreBand], [null, null], "an item not scored in full has no total to show");
  assert.equal(/"score(Authority|Impact|Novelty|Relevance|s)"|"scoreTotal"/.test(JSON.stringify(card)), false, "the four dimensions stay internal");
  assert.deepEqual(card.openAccess, { status: "gold", pdfUrl: "https://example.org/a.pdf" });
  assert.deepEqual(card.alsoReportedBy, [{ sourceId: "lancet", sourceName: "The Lancet", url: "https://lancet.example.org/1" }],
    "the primary source never reports itself");
  assert.equal(card.alsoReportedCount, 1);
  assert.deepEqual(card.source, { id: "nejm", name: "NEJM Journal", homepage: "https://nejm.example.org/", platformProduced: false,
    province: null, provinceLabel: null, followable: true });
  assert.deepEqual(card.state, { starred: false, hidden: false, read: false });
  assert.equal(card.selectedRule, "threshold");
  assert.equal(card.timelineAt, "2026-09-22T03:00:00.000Z");

  const all = await service.listItems(reader, params({ view: "all" }));
  assert.deepEqual(all.body.items.map((item) => item.titleRaw), ["Not selected", "SGLT2 in heart failure", "Older selected"]);
});

test("filters: lane, specialty, window and the published axis", options, async () => {
  await insertItem(database, { title: "Cardio today", specialties: ["cardiology"], timelineAt: "2026-09-22T02:00:00Z", publishedAt: "2026-09-20T00:00:00Z" });
  await insertItem(database, { title: "Regulatory", lane: "regulatory", sourceId: "fda", sourceType: "regulator", timelineAt: "2026-09-22T01:00:00Z", publishedAt: "2026-09-22T00:30:00Z" });
  await insertItem(database, { title: "Old", timelineAt: "2026-09-10T00:00:00Z", publishedAt: "2026-09-10T00:00:00Z" });
  await insertItem(database, { title: "Undated", timelineAt: "2026-09-21T00:00:00Z", publishedAt: null });
  const service = serviceFor();
  const titles = async (values) => (await service.listItems(reader, params({ view: "all", ...values }))).body.items.map((item) => item.titleRaw);
  assert.deepEqual(await titles({ lane: "regulatory" }), ["Regulatory"]);
  assert.deepEqual(await titles({ specialty: "cardiology" }), ["Cardio today"]);
  assert.deepEqual(await titles({ window: "24h" }), ["Cardio today", "Regulatory"]);
  assert.deepEqual(await titles({ window: "7d" }), ["Cardio today", "Regulatory", "Undated"]);
  assert.deepEqual(await titles({ by: "published" }), ["Regulatory", "Cardio today", "Old"], "the published axis has no undated item");
  for (const [name, value] of [["view", "hot"], ["by", "random"], ["lane", "mixed"], ["lane", "gossip"], ["specialty", "astrology"],
    ["window", "1y"], ["starred", "yes"], ["limit", "51"], ["limit", "0"], ["q", "x".repeat(201)]]) {
    await assert.rejects(service.listItems(reader, params({ [name]: value })), { code: "frontier_query_invalid" }, `${name}=${value}`);
  }
});

test("keyset pages cover the list once, reject different scopes and continue after a content change", options, async () => {
  for (let index = 0; index < 5; index += 1) {
    await insertItem(database, { title: `Row ${index}`, timelineAt: `2026-09-22T0${index}:00:00Z` });
  }
  const service = serviceFor();
  const seen = [];
  let cursor = null;
  for (let page = 0; page < 5; page += 1) {
    const answer = await service.listItems(reader, params({ view: "all", limit: "2", ...(cursor ? { cursor } : {}) }));
    seen.push(...answer.body.items.map((item) => item.titleRaw));
    cursor = answer.body.nextCursor;
    if (!cursor) break;
  }
  assert.deepEqual(seen, ["Row 4", "Row 3", "Row 2", "Row 1", "Row 0"]);

  const first = await service.listItems(reader, params({ view: "all", limit: "2" }));
  const next = first.body.nextCursor;
  await assert.rejects(service.listItems(reader, params({ view: "selected", limit: "2", cursor: next })), { code: "invalid_cursor" });
  await assert.rejects(service.listItems(reader, params({ view: "all", by: "published", limit: "2", cursor: next })), { code: "invalid_cursor" });
  await assert.rejects(service.listItems(reader, params({ view: "all", lane: "evidence", limit: "2", cursor: next })), { code: "invalid_cursor" });
  await assert.rejects(service.listItems(reader, params({ view: "all", limit: "2", cursor: "not-a-cursor" })), { code: "invalid_cursor" });
  await database.transaction((client) => bumpFrontierVersion(client));
  const continued = await service.listItems(reader, params({ view: "all", limit: "2", cursor: next }));
  assert.deepEqual(continued.body.items.map(item => item.titleRaw), ["Row 2", "Row 1"]);
  assert.ok(service.counters.invalidCursors >= 4);
});

test("timeline pages continue through content changes with the same filters", options, async () => {
  const service = serviceFor();
  for (const [title, timelineAt] of [["old", "2026-09-20T00:00:00.001Z"], ["tie first", "2026-09-21T00:00:00.123Z"],
    ["tie second", "2026-09-21T00:00:00.123Z"], ["new", "2026-09-22T00:00:00.999Z"]]) {
    await insertItem(database, { title, timelineAt, selected: true });
  }
  const scope = { view: "selected", by: "timeline", sort: "time", limit: "1" };
  const first = await service.listItems(reader, params(scope));
  assert.deepEqual(first.body.items.map(item => item.titleRaw), ["new"]);
  await service.setItemState(reader, first.body.items[0].id, "read");
  await insertItem(database, { title: "newer arrival", timelineAt: "2026-09-22T01:00:00.000Z", selected: true });
  await database.transaction(client => bumpFrontierVersion(client));
  let cursor = first.body.nextCursor;
  const seen = [];
  do {
    const next = await service.listItems(reader, params({ ...scope, cursor }));
    seen.push(...next.body.items.map(item => item.titleRaw));
    cursor = next.body.nextCursor;
  } while (cursor);
  assert.deepEqual(seen, ["tie second", "tie first", "old"], "the live keyset stays below the first page and preserves same-millisecond ties");
  assert.deepEqual((await service.listItems(reader, params(scope))).body.items.map(item => item.titleRaw), ["newer arrival"]);

  for (const change of [{ view: "all" }, { by: "published" }, { lane: "regulatory" }, { q: "new", sort: "time" }]) {
    await assert.rejects(service.listItems(reader, params({ ...scope, ...change, cursor: first.body.nextCursor })), { code: "invalid_cursor" });
  }
  assert.equal((await service.listItems(other, params({ ...scope, cursor: first.body.nextCursor }))).body.items[0].titleRaw, "tie second",
    "an unpersonalized public page and its cursor can be shared");
  const decoded = JSON.parse(Buffer.from(first.body.nextCursor, "base64url").toString());
  for (const change of [{ v: 999999 }, { v: -1 }, { v: "0" }, { t: "2026-02-30T00:00:00.000Z" },
    { id: "9223372036854775808" }, { image: true }, { image: false }, { o: 1 }]) {
    const forged = Buffer.from(JSON.stringify({ ...decoded, ...change })).toString("base64url");
    await assert.rejects(service.listItems(reader, params({ ...scope, cursor: forged })), { code: "invalid_cursor" });
  }
  const follow = await service.createFollow(reader, { kind: "source", key: "nejm", label: "NEJM" });
  const followedScope = { ...scope, follow: follow.follow.id };
  const followed = await service.listItems(reader, params(followedScope));
  await assert.rejects(service.listItems(other, params({ ...followedScope, cursor: followed.body.nextCursor })), { code: "frontier_follow_not_found" });
  await service.createFollow(reader, { kind: "topic", key: "another", label: "Another" });
  await assert.rejects(service.listItems(reader, params({ ...followedScope, cursor: followed.body.nextCursor })), { code: "invalid_cursor" },
    "a change in reader state invalidates a reader-bound follow cursor");
});

test("personal filter cursors are tied to their reader and personal state", options, async () => {
  const service = serviceFor();
  const items = [];
  for (let index = 0; index < 3; index++) items.push(await insertItem(database, { title: `Personal ${index}`, selected: true }));
  for (const item of items) {
    await service.setItemState(reader, item.publicId, "star");
    await service.setItemState(other, item.publicId, "star");
  }
  const scope = { view: "selected", starred: "1", limit: "1" };
  const first = await service.listItems(reader, params(scope));
  assert.ok(first.body.nextCursor);
  await assert.rejects(service.listItems(other, params({ ...scope, cursor: first.body.nextCursor })), { code: "invalid_cursor" });
  await service.setItemState(reader, items[0].publicId, "read");
  await assert.rejects(service.listItems(reader, params({ ...scope, cursor: first.body.nextCursor })), { code: "invalid_cursor" });
});

test("content changes still invalidate search and published-axis cursors", options, async () => {
  for (let index = 0; index < 3; index++) await insertItem(database, { title: `Notice ${index}`, selected: true });
  const service = serviceFor();
  for (const scope of [{ view: "all", q: "Notice", sort: "time" }, { view: "all", by: "published", sort: "time" }]) {
    const first = await service.listItems(reader, params({ ...scope, limit: "1" }));
    assert.ok(first.body.nextCursor);
    await database.transaction(client => bumpFrontierVersion(client));
    await assert.rejects(service.listItems(reader, params({ ...scope, limit: "1", cursor: first.body.nextCursor })), { code: "invalid_cursor" });
  }
});

test("an unchanged list is a 304 without a list query; a reader's own change or new content moves the tag", options, async () => {
  const item = await insertItem(database, { selected: true, title: "Tagged" });
  const service = serviceFor();
  const first = await service.listItems(reader, params());
  const statements = [];
  const patched = [];
  const connect = database.pool.connect;
  const recordClient = (client) => {
    if (patched.includes(client)) return client;
    const clientQuery = client.query;
    client.query = function recordingQuery(...queryArgs) {
      statements.push(String(queryArgs[0]?.text ?? queryArgs[0]));
      return clientQuery.apply(this, queryArgs);
    };
    patched.push(client);
    return client;
  };
  database.pool.connect = function recordingConnect(...args) {
    const callback = args.at(-1);
    if (typeof callback === "function") {
      args[args.length - 1] = (error, client, release) => callback(error, client ? recordClient(client) : client, release);
      return connect.apply(this, args);
    }
    return connect.apply(this, args).then(recordClient);
  };
  try {
    const again = await service.listItems(reader, params(), first.etag);
    assert.equal(again.status, 304);
    assert.ok(statements.length > 0, "the recorder saw the version read, so it can see a list read");
    assert.equal(statements.some((text) => /FROM evimed_frontier\.items i/.test(text)), false, "a 304 must not read the list");
  } finally {
    delete database.pool.connect;
    for (const client of patched) delete client.query;
  }
  assert.notEqual((await service.listItems(other, params())).etag, first.etag, "another account never shares a tag");
  await service.setItemState(reader, item.publicId, "star");
  const afterStar = await service.listItems(reader, params(), first.etag);
  assert.equal(afterStar.status, 200, "a star moves the reader's state version");
  await database.transaction((client) => bumpFrontierVersion(client));
  assert.equal((await service.listItems(reader, params(), afterStar.etag)).status, 200, "new content moves the content version");
  assert.equal((await service.listItems(reader, params(), `W/"x", ${afterStar.etag}`)).status, 200);
});

test("public pages come from the in-process cache until the content version moves", options, async () => {
  const item = await insertItem(database, { selected: true, title: "Cached" });
  const service = serviceFor();
  await service.listItems(reader, params());
  await service.listItems(other, params());
  assert.equal(service.counters.cacheHits, 1, "the second reader's page came from the cache");
  await service.setItemState(reader, item.publicId, "star");
  assert.equal((await service.listItems(reader, params())).body.items[0].state.starred, true);
  assert.equal(service.counters.cacheHits, 2, "a reader mark overlays the shared public page");
  await insertItem(database, { selected: true, title: "Fresh", timelineAt: "2026-09-22T03:59:00Z" });
  // Written without a version bump: the cache (rightly) does not see it.
  assert.deepEqual((await service.listItems(reader, params())).body.items.map((item) => item.titleRaw), ["Cached"]);
  await database.transaction((client) => bumpFrontierVersion(client));
  assert.deepEqual((await service.listItems(reader, params())).body.items.map((item) => item.titleRaw), ["Fresh", "Cached"]);
});

test("a reader's stars, hides and reads: hidden items leave lists unless the list is the reader's stars", options, async () => {
  const kept = await insertItem(database, { selected: true, title: "Kept", timelineAt: "2026-09-22T03:00:00Z" });
  const hidden = await insertItem(database, { selected: true, title: "Hidden", timelineAt: "2026-09-22T02:00:00Z" });
  const service = serviceFor();
  assert.deepEqual(await service.setItemState(reader, hidden.publicId, "hide"), { state: { starred: false, hidden: true, read: false } });
  assert.deepEqual(await service.setItemState(reader, hidden.publicId, "star"), { state: { starred: true, hidden: true, read: false } });
  assert.deepEqual(await service.setItemState(reader, kept.publicId, "read"), { state: { starred: false, hidden: false, read: true } });
  const listed = await service.listItems(reader, params());
  assert.deepEqual(listed.body.items.map((item) => item.titleRaw), ["Kept"]);
  assert.deepEqual(listed.body.items[0].state, { starred: false, hidden: false, read: true });
  const stars = await service.listItems(reader, params({ starred: "1" }));
  assert.deepEqual(stars.body.items.map((item) => [item.titleRaw, item.state.hidden]), [["Hidden", true]]);
  assert.deepEqual((await service.listItems(other, params())).body.items.map((item) => item.titleRaw), ["Kept", "Hidden"],
    "one reader's marks are theirs alone");
  await service.setItemState(reader, hidden.publicId, "unhide");
  await service.setItemState(reader, hidden.publicId, "unstar");
  assert.deepEqual((await service.listItems(reader, params())).body.items.map((item) => item.titleRaw), ["Kept", "Hidden"]);
  await assert.rejects(service.setItemState(reader, "nosuchitem0000", "star"), { code: "frontier_item_not_found" });
  const prefs = await database.query("SELECT state_version FROM evimed_frontier.user_prefs WHERE user_id=$1", [reader.id]);
  assert.equal(Number(prefs.rows[0].state_version), 5, "every write moved the reader's state version");
});

test("a hide keeps the reason it was given: a later one replaces it, one without leaves it, an unhide clears it, an unknown word is refused (c2-hide)", options, async () => {
  const item = await insertItem(database, { selected: true, title: "Reasoned" });
  const service = serviceFor();
  const stored = async (user = reader) => {
    const row = (await database.query(`SELECT hidden_at, hidden_reason FROM evimed_frontier.user_state us JOIN evimed_frontier.items i ON i.id = us.item_id
      WHERE us.user_id = $1 AND i.public_id = $2`, [user.id, item.publicId])).rows[0];
    return row ? [row.hidden_at !== null, row.hidden_reason] : null;
  };
  // Hidden at once with no reason (the card's first request), then the reason the reader chose a moment later.
  assert.deepEqual(await service.setItemState(reader, item.publicId, "hide"), { state: { starred: false, hidden: true, read: false } });
  assert.deepEqual(await stored(), [true, null]);
  const firstAt = (await database.query("SELECT hidden_at FROM evimed_frontier.user_state WHERE user_id = $1", [reader.id])).rows[0].hidden_at;
  assert.deepEqual(await service.setItemState(reader, item.publicId, "hide", { reason: "promotional" }), { state: { starred: false, hidden: true, read: false } });
  assert.deepEqual(await stored(), [true, "promotional"], "a reason on an item that is already hidden is set");
  assert.deepEqual((await database.query("SELECT hidden_at FROM evimed_frontier.user_state WHERE user_id = $1", [reader.id])).rows[0].hidden_at, firstAt,
    "the first time counts: the reason does not move when it was hidden");
  await service.setItemState(reader, item.publicId, "hide");
  assert.deepEqual(await stored(), [true, "promotional"], "a hide with no reason leaves the reason it has");
  await service.setItemState(reader, item.publicId, "hide", { reason: "low-quality" });
  assert.deepEqual(await stored(), [true, "low-quality"], "a later reason replaces the earlier");
  await service.setItemState(reader, item.publicId, "star");
  await service.setItemState(reader, item.publicId, "read");
  assert.deepEqual(await stored(), [true, "low-quality"], "a star or a read says nothing of the hide");
  await service.setItemState(reader, item.publicId, "unhide");
  assert.deepEqual(await stored(), [false, null], "an unhide clears the reason with the hide");
  await service.setItemState(reader, item.publicId, "hide");
  assert.deepEqual(await stored(), [true, null], "hidden again, it starts with none");
  // One reader's word is theirs alone.
  await service.setItemState(other, item.publicId, "hide", { reason: "source" });
  assert.deepEqual([await stored(), await stored(other)], [[true, null], [true, "source"]]);
  // Every closed word is accepted; anything else is refused by name before the table's own check could.
  for (const reason of FRONTIER_HIDE_REASONS) {
    await service.setItemState(reader, item.publicId, "hide", { reason });
    assert.deepEqual(await stored(), [true, reason]);
  }
  for (const reason of ["boring", "", "SOURCE"]) {
    await assert.rejects(service.setItemState(reader, item.publicId, "hide", { reason }), { status: 400, code: "frontier_payload_invalid" }, reason);
  }
  await assert.rejects(service.setItemState(reader, item.publicId, "star", { reason: "source" }), { status: 400, code: "frontier_payload_invalid" });
  assert.deepEqual(await stored(), [true, FRONTIER_HIDE_REASONS.at(-1)], "a refused call changed nothing");
});

test("search runs the keyword leg, widens 精选 to 全部, marks selected items, and pages by rank", options, async () => {
  await insertItem(database, { title: "Semaglutide cuts cardiovascular events", titleZh: "司美格鲁肽降低心血管事件", selected: true });
  await insertItem(database, { title: "Tirzepatide weight trial", titleZh: "替尔泊肽减重试验", selected: false });
  await insertItem(database, { title: "Unrelated oncology update", titleZh: "肿瘤进展" });
  const service = serviceFor();
  const zh = await service.listItems(reader, params({ q: "司美格鲁肽" }));
  assert.equal(zh.body.mode, "keyword");
  assert.equal(zh.body.related, false, "the words matched, so these are matches");
  assert.equal((await service.listItems(reader, params())).body.related, false, "a plain list is never related");
  assert.deepEqual(zh.body.items.map((item) => item.titleRaw), ["Semaglutide cuts cardiovascular events"]);
  const widened = await service.listItems(reader, params({ q: "trial weight" }));
  assert.deepEqual(widened.body.items.map((item) => [item.titleRaw, item.selected]), [["Tirzepatide weight trial", false]],
    "searching the selected view searches every published item");
  const paged = await service.listItems(reader, params({ view: "all", q: "试验 司美格鲁肽 肿瘤", limit: "1" }));
  assert.equal(paged.body.items.length, 1);
  assert.ok(paged.body.nextCursor);
  const second = await service.listItems(reader, params({ view: "all", q: "试验 司美格鲁肽 肿瘤", limit: "1", cursor: paged.body.nextCursor }));
  assert.equal(second.body.items.length, 1);
  assert.notEqual(second.body.items[0].id, paged.body.items[0].id);
  assert.equal(service.counters.searches, 3, "the second page reused the first page's ranking");
});

test("with pgvector and an embedder the vector leg joins and the answer says hybrid", options, async (t) => {
  if (!capabilities.vector) { t.skip("this database has no pgvector"); return; }
  const paraphrased = await insertItem(database, { title: "Kidney outcomes with finerenone", titleZh: "非奈利酮肾脏结局" });
  const vector = (hot) => Array.from({ length: 1024 }, (_, index) => (index === hot ? 1 : 0.001));
  await database.query(`INSERT INTO evimed_frontier.item_vectors (item_id, model_key, embedding) VALUES ($1, 'fake@1024', $2::${capabilities.halfvec ? "halfvec" : "vector"})`,
    [paraphrased.id, `[${vector(7).join(",")}]`]);
  const embedder = { configured: true, modelKey: "fake@1024", async embedQuery() { return vector(7); } };
  const service = serviceFor({ embedder });
  const answer = await service.listItems(reader, params({ q: "diabetic nephropathy drug" }));
  assert.equal(answer.body.mode, "hybrid");
  assert.deepEqual(answer.body.items.map((item) => item.titleRaw), ["Kidney outcomes with finerenone"],
    "a question sharing no word with the item is found by the vector leg alone");
  assert.equal(answer.body.related, true, "the words matched nothing: the page says these are the nearest by meaning");
  const byTime = await service.listItems(reader, params({ q: "diabetic nephropathy drug", sort: "time" }));
  assert.equal(byTime.body.related, true, "the order by time keeps it");
  assert.equal((await service.listItems(reader, params({ q: "finerenone" }))).body.related, false, "a word that is in the title is a match, whatever the vector leg adds");
  const failing = serviceFor({ embedder: { configured: true, modelKey: "fake@1024", async embedQuery() { throw Object.assign(new Error("down"), { code: "kb_embedding_unavailable" }); } } });
  assert.equal((await failing.listItems(reader, params({ q: "finerenone" }))).body.mode, "keyword", "an embedding outage leaves keyword search standing");
});

test("one item: its abstract and enrichment, a 304 when unchanged, a 404 when withdrawn or unknown", options, async () => {
  const item = await insertItem(database, { title: "Detailed", abstract: "Background. 42% fewer events.", openAccess: "green", oaPdfUrl: "https://example.org/b.pdf" });
  const withdrawn = await insertItem(database, { title: "Gone", state: "withdrawn" });
  const service = serviceFor();
  const answer = await service.getItem(reader, item.publicId);
  assert.equal(answer.status, 200);
  assert.equal(answer.body.item.abstract, "Background. 42% fewer events.");
  assert.deepEqual(answer.body.item.enrichment.publicationTypes, ["Randomized Controlled Trial"]);
  assert.equal(answer.body.item.enrichment.impactFactor, 50.1);
  assert.equal((await service.getItem(reader, item.publicId, answer.etag)).status, 304);
  await assert.rejects(service.getItem(reader, withdrawn.publicId), { code: "frontier_item_not_found" });
  await assert.rejects(service.getItem(reader, "NOT-AN-ID"), { code: "frontier_item_not_found" });
});

test("status: sources by health, today's counts, versions, the plugin's state and the budget", options, async () => {
  await insertSource(database, "sleepy", { plugin_health: "weird-word" });
  await insertSource(database, "planned", { plugin_health: "disabled" });
  await insertSource(database, "broken", { plugin_health: "unreadable" });
  await insertSource(database, "gone", { retired_at: "2026-09-01T00:00:00Z" });
  await insertItem(database, { selected: true, visibleAt: "2026-09-22T01:00:00Z" });
  await insertItem(database, { selected: false, visibleAt: "2026-09-21T16:30:00Z" });
  await insertItem(database, { selected: true, visibleAt: "2026-09-21T15:00:00Z", timelineAt: "2026-09-21T15:00:00Z" });
  const ingest = { status: () => ({ state: "ok", contract: "1.0.0", version: "0.1.0", lastPullOkAt: "2026-09-22T03:59:00Z", latestSeq: 120 }) };
  await database.query("UPDATE evimed_frontier.meta SET value='100'::jsonb WHERE key='plugin_cursor'");
  const service = serviceFor({ ingest, budget: async () => ({ spentCny: 8.5, budgetCny: 10, state: "throttled" }) });
  const status = await service.status();
  assert.deepEqual(status.sources, { total: 6, enabled: 5, healthy: 3, degraded: 1, unreadable: 1, drifted: 0, planned: 1 },
    "a retired source is not counted; a planned one is not among those read");
  // 16:00 UTC on the 21st is midnight in Shanghai on the 22nd.
  assert.deepEqual(status.counts, { today: 2, selectedToday: 1 });
  assert.deepEqual(status.plugin, { state: "ok", contract: "1.0.0", version: "0.1.0", lastPullAt: "2026-09-22T03:59:00Z", cursor: 100, latestSeq: 120, lag: 20 });
  assert.deepEqual(status.budget, { spentCny: 8.5, budgetCny: 10, state: "throttled" });
  assert.equal(status.personalization, "off");
  assert.deepEqual(status.versions, { content: "0", hot: "0", daily: "0" });
  assert.equal(status.lastPublishedAt, "2026-09-22T01:00:00.000Z");
  const tagged = await service.statusAnswer();
  assert.equal((await service.statusAnswer(tagged.etag)).status, 304);
});

test("the budget shown is the pipeline's reading; without one, or when it fails, it is unavailable with no number", options, async () => {
  assert.deepEqual(await serviceFor().budget(), { spentCny: null, budgetCny: 10, state: "unavailable" });
  const read = serviceFor({ budget: async () => ({ spentCny: 9, budgetCny: 10, state: "throttled", measured: true }) });
  assert.deepEqual(await read.budget(), { spentCny: 9, budgetCny: 10, state: "throttled" });
  const failing = serviceFor({ budget: async () => { throw new Error("ledger down"); } });
  assert.deepEqual(await failing.budget(), { spentCny: null, budgetCny: 10, state: "unavailable" });
  assert.equal(failing.counters.budgetFailures, 1);
});

test("follows: upsert by kind and key, the reader's own, and bounded", options, async () => {
  const service = serviceFor();
  const created = await service.createFollow(reader, { kind: "specialty", key: "cardiology" });
  assert.equal(created.follow.label, "心血管");
  const drug = await service.createFollow(reader, { kind: "drug", key: "  Semaglutide ", label: "司美格鲁肽" });
  assert.equal(drug.follow.key, "semaglutide");
  const muted = await service.createFollow(reader, { kind: "drug", key: "semaglutide", label: "司美格鲁肽", muted: true });
  assert.equal(muted.follow.id, drug.follow.id, "following again changes the row, never adds one");
  assert.equal(muted.follow.muted, true);
  await service.createFollow(reader, { kind: "source", key: "nejm" });
  await assert.rejects(service.createFollow(reader, { kind: "source", key: "no-such-source" }), { code: "frontier_follow_invalid" });
  await assert.rejects(service.createFollow(reader, { kind: "specialty", key: "astrology" }), { code: "frontier_follow_invalid" });
  await assert.rejects(service.createFollow(reader, { kind: "author", key: "x" }), { code: "frontier_follow_invalid" });
  await assert.rejects(service.createFollow(reader, { kind: "topic", key: "x", muted: "yes" }), { code: "frontier_follow_invalid" });
  assert.equal((await service.listFollows(reader)).follows.length, 3);
  assert.equal((await service.listFollows(other)).follows.length, 0);
  await assert.rejects(service.deleteFollow(other, created.follow.id), { code: "frontier_follow_not_found" }, "another reader's follow is not theirs to delete");
  assert.deepEqual(await service.deleteFollow(reader, created.follow.id), { deleted: true });
  assert.equal((await service.listFollows(reader)).follows.length, 2);
});

test("operators withdraw with a reason, pin and unpin, and switch a source off for readers at once", options, async () => {
  const item = await insertItem(database, { selected: false, title: "Operated" });
  const service = serviceFor();
  await assert.rejects(service.operateItem(item.publicId, "withdraw", {}), { code: "frontier_operation_invalid" });
  const pinned = await service.operateItem(item.publicId, "pin", { reason: "important" });
  assert.deepEqual([pinned.item.selected, pinned.item.selectedRule], [true, "operator-pin"]);
  assert.deepEqual((await service.listItems(reader, params())).body.items.map((entry) => entry.titleRaw), ["Operated"]);
  const unpinned = await service.operateItem(item.publicId, "unpin", {});
  assert.equal(unpinned.item.selected, false);
  await assert.rejects(service.operateItem(item.publicId, "unpin", {}), { code: "frontier_item_not_pinned" });
  const withdrawn = await service.operateItem(item.publicId, "withdraw", { reason: "Retracted by the journal" });
  assert.equal(withdrawn.item.state, "withdrawn");
  assert.equal(withdrawn.item.withdrawnReason, "Retracted by the journal");
  assert.deepEqual((await service.listItems(reader, params({ view: "all" }))).body.items, []);
  const changes = (await database.query("SELECT op, reason FROM evimed_frontier.item_changes WHERE item_id=$1 ORDER BY seq", [item.id])).rows;
  assert.deepEqual(changes.map((row) => [row.op, row.reason]), [["upsert", "selected"], ["upsert", "selected"], ["remove", "withdrawn"]]);
  await assert.rejects(service.operateItem(item.publicId, "pin", {}), { code: "frontier_item_withdrawn" });

  await insertItem(database, { title: "From Lancet", sourceId: "lancet" });
  const off = await service.setSourceEnabled("lancet", false);
  assert.equal(off.source.enabled, false);
  assert.deepEqual((await service.listItems(reader, params({ view: "all" }))).body.items, [], "a source switched off leaves every list at once");
  const listing = await service.sources(reader);
  assert.equal(listing.sources.some((source) => source.id === "lancet"), false, "readers do not see a switched-off source");
  assert.equal((await service.sources(operator)).sources.some((source) => source.id === "lancet"), true, "operators see every row");
  await assert.rejects(service.setSourceEnabled("lancet", "no"), { code: "frontier_operation_invalid" });
  await assert.rejects(service.setSourceEnabled("nope", true), { code: "frontier_source_not_found" });
});

test("the sources page reads the mirror, maps unknown health to degraded, and names the plugin's fields", options, async () => {
  await insertSource(database, "odd", { plugin_health: "weird-word" });
  await database.query(`INSERT INTO evimed_frontier.meta(key, value) VALUES ('plugin_manifest', $1::jsonb)
    ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify({ manifest: { plugin: { version: "0.2.0" }, contract: { version: "1.1.0" },
    fields: { entry: ["summary"], facts: [], enrichment: ["publication_types"] } }, compatible: true })]);
  const service = serviceFor();
  const listing = await service.sources(reader);
  assert.deepEqual(listing.plugin, { version: "0.2.0", contract: "1.1.0", fields: { entry: ["summary"], facts: [], enrichment: ["publication_types"] } });
  const odd = listing.sources.find((source) => source.id === "odd");
  assert.deepEqual([odd.health, odd.healthLabel], ["degraded", "退化"]);
  assert.deepEqual(Object.keys(odd).sort(), ["access", "displayName", "egress", "enabled", "entries7d", "health", "healthLabel", "homepage", "id", "lane",
    "laneLabel", "lastNewEntryAt", "lastOkAt", "launchTier", "name", "province", "provinceLabel", "retired", "selected30d", "sourceType", "sourceTypeLabel"]);
});

test("the sources list names each feed and its institution, with its selected items of the last 30 days", options, async () => {
  await insertSource(database, "openfda-drug-enforcement-api", { name: "openFDA 药品召回（enforcement）API", lane: "safety", source_type: "regulator",
    owner_entity: "U.S. Food and Drug Administration" });
  await database.query("UPDATE evimed_frontier.sources SET selected_30d = 7 WHERE id = 'openfda-drug-enforcement-api'");
  const listing = await serviceFor().sources(reader);
  const fda = listing.sources.find((source) => source.id === "openfda-drug-enforcement-api");
  assert.deepEqual([fda.name, fda.displayName, fda.selected30d], ["openFDA 药品召回（enforcement）API", "FDA", 7],
    "the list is a list of feeds, so it keeps the feed's name — and says whose it is");
  const nejm = listing.sources.find((source) => source.id === "nejm");
  assert.deepEqual([nejm.displayName, nejm.selected30d], ["NEJM Journal", 0], "an institution the table does not name keeps the registry's name");
});

test("a card carries the AI 评分, its tier (76 / 60, owner 2026-10-23, moved with the score 2026-10-25) and its four parts; a safety alert carries none of them", options, async () => {
  const scored = async (title, total, overrides = {}) => {
    const row = await insertItem(database, { title, selected: true, ...overrides });
    await database.query("UPDATE evimed_frontier.items SET score_total = $2 WHERE id = $1", [row.id, total]);
    return row;
  };
  const top = await scored("Top", 86, { timelineAt: "2026-09-22T03:00:00Z" });
  await database.query("UPDATE evimed_frontier.items SET score_authority = 30, score_impact = 26, score_novelty = 18, score_relevance = 12 WHERE id = $1", [top.id]);
  await scored("Middle", 74, { timelineAt: "2026-09-22T02:00:00Z" });
  await scored("Low", 54, { timelineAt: "2026-09-22T01:00:00Z" });
  await scored("Alert", 90, { timelineAt: "2026-09-22T00:30:00Z", safetyAlert: true, selectedRule: "safety-bypass" });
  const listed = (await serviceFor({ config: { frontierSelectThreshold: 90 } }).listItems(reader, params({ view: "all" }))).body.items;
  const cards = Object.fromEntries(listed.map((item) => [item.titleRaw, [item.score, item.scoreBand]]));
  assert.deepEqual(cards, { Top: [86, "high"], Middle: [74, "medium"], Low: [54, "low"], Alert: [null, null] },
    "the tiers are fixed, whatever the deployment's selection line");
  assert.deepEqual(listed.find((item) => item.titleRaw === "Top").scoreParts, { authority: 30, impact: 26, novelty: 18, relevance: 12 });
  assert.equal(listed.find((item) => item.titleRaw === "Alert").scoreParts, null);
});

test("a source reaches a reader by its institution: the card, and 「另有 N 家」 counted by institution, never a feed of the card's own", options, async () => {
  await insertSource(database, "openfda-drug-enforcement-api", { name: "openFDA 药品召回（enforcement）API", lane: "safety", source_type: "regulator",
    owner_entity: "U.S. Food and Drug Administration" });
  await insertSource(database, "fda-medwatch-safety-alerts", { name: "美国FDA MedWatch 安全警示 MedWatch Safety Alerts", lane: "safety",
    source_type: "regulator", owner_entity: "U.S. Food and Drug Administration" });
  await insertSource(database, "mhra-alerts-recalls", { name: "英国MHRA 警示与召回 Alerts and recalls", lane: "safety", source_type: "regulator",
    owner_entity: "Medicines and Healthcare products Regulatory Agency" });
  await insertSource(database, "stat-biotech", { name: "STAT Biotech 频道", source_type: "media", owner_entity: "Boston Globe Media" });
  await insertSource(database, "stat-news", { name: "STAT News", source_type: "media", owner_entity: "Boston Globe Media" });
  await insertItem(database, { title: "Class I recall", sourceId: "openfda-drug-enforcement-api", sourceType: "regulator", lane: "safety",
    safetyAlert: true, selected: true, mentions: [
      { sourceId: "fda-medwatch-safety-alerts", url: "https://fda.example.org/medwatch", publishedAt: "2026-09-22T02:30:00Z" },
      { sourceId: "mhra-alerts-recalls", url: "https://mhra.example.org/1", publishedAt: "2026-09-22T02:00:00Z" },
      { sourceId: "stat-biotech", url: "https://stat.example.org/b", publishedAt: "2026-09-22T01:00:00Z" },
      { sourceId: "stat-news", url: "https://stat.example.org/n", publishedAt: "2026-09-22T01:30:00Z" },
    ] });
  const [card] = (await serviceFor().listItems(reader, params({ safety: "1", view: "all" }))).body.items;
  assert.equal(card.source.name, "FDA", "not 「openFDA 药品召回（enforcement）API」");
  assert.deepEqual(card.alsoReportedBy.map((mention) => [mention.sourceName, mention.url]),
    [["英国 MHRA", "https://mhra.example.org/1"], ["STAT", "https://stat.example.org/n"]],
    "one row per other institution, its latest mention; the FDA's own second feed is not another report");
  assert.equal(card.alsoReportedCount, 2);
});

test("search by time: the items the words match, newest first; by relevance otherwise; the order is part of the cursor", options, async () => {
  await insertItem(database, { title: "Semaglutide heart failure outcomes", titleZh: "司美格鲁肽心衰结局", timelineAt: "2026-09-20T00:00:00Z" });
  await insertItem(database, { title: "Semaglutide kidney trial", titleZh: "司美格鲁肽肾脏试验", timelineAt: "2026-09-22T00:00:00Z" });
  await insertItem(database, { title: "Semaglutide semaglutide weight semaglutide", titleZh: "司美格鲁肽 司美格鲁肽 减重", timelineAt: "2026-09-21T00:00:00Z" });
  await insertItem(database, { title: "Unrelated oncology", titleZh: "肿瘤", timelineAt: "2026-09-22T03:00:00Z" });
  const service = serviceFor();
  const byTime = await service.listItems(reader, params({ view: "all", q: "司美格鲁肽", sort: "time" }));
  assert.equal(byTime.body.mode, "keyword");
  assert.deepEqual(byTime.body.items.map((item) => item.titleRaw),
    ["Semaglutide kidney trial", "Semaglutide semaglutide weight semaglutide", "Semaglutide heart failure outcomes"]);
  const byRelevance = await service.listItems(reader, params({ view: "all", q: "司美格鲁肽" }));
  assert.equal(byRelevance.body.items.length, 3);
  const paged = await service.listItems(reader, params({ view: "all", q: "司美格鲁肽", sort: "time", limit: "2" }));
  assert.deepEqual(paged.body.items.map((item) => item.titleRaw), ["Semaglutide kidney trial", "Semaglutide semaglutide weight semaglutide"]);
  const next = await service.listItems(reader, params({ view: "all", q: "司美格鲁肽", sort: "time", limit: "2", cursor: paged.body.nextCursor }));
  assert.deepEqual(next.body.items.map((item) => item.titleRaw), ["Semaglutide heart failure outcomes"]);
  await assert.rejects(service.listItems(reader, params({ view: "all", q: "司美格鲁肽", limit: "2", cursor: paged.body.nextCursor })),
    { code: "invalid_cursor" }, "a cursor of the time order is not one of the relevance order");
  await assert.rejects(service.listItems(reader, params({ sort: "random" })), { code: "frontier_query_invalid" });
});


test("editor diagnostics survive a new service and expose only bounded metadata", options, async () => {
  const inserted = await insertItem(database, { title: "Original headline", verification: "title-only" });
  const unknown = await serviceFor().getItem(reader, inserted.publicId);
  assert.equal(unknown.body.item.editorDiagnostics, null, "historical rejection reasons are unknown");
  const metadata = { schemaVersion: 1, outcome: "title-only", attempts: 2, inputSha256: "a".repeat(64),
    editorVersion: "policy:v2", checkedAt: NOW.toISOString(), reason: null,
    fields: { title_zh: ["language", "private answer"], summary_zh: ["number"] }, answer: "private answer", error: "private error" };
  await database.query("UPDATE evimed_frontier.items SET editor_diagnostics=$2::jsonb WHERE id=$1", [inserted.id, JSON.stringify(metadata)]);
  const reopened = new ControlPlaneDatabase({ databaseUrl, databasePoolMax: 2, databaseConnectionTimeoutMs: 2_000 });
  try {
    await migrateFrontier(reopened, { dimension: 1024 });
    const raw = (await reopened.query("SELECT editor_diagnostics FROM evimed_frontier.items WHERE id=$1", [inserted.id])).rows[0];
    assert.equal(raw.editor_diagnostics.attempts, 2);
    const answer = await serviceFor().getItem(reader, inserted.publicId);
    assert.deepEqual(answer.body.item.editorDiagnostics, { schemaVersion: 1, outcome: "title-only", attempts: 2,
      inputSha256: "a".repeat(64), editorVersion: "policy:v2", checkedAt: NOW.toISOString(), reason: null,
      fields: { title_zh: ["language"], summary_zh: ["number"] } });
    assert.ok(!JSON.stringify(answer.body.item.editorDiagnostics).includes("private"));
  } finally { await reopened.close(); }
});

// ez-api-read 2026-10-29: the topic zones an item stands in, and a list read inside one zone.
test("an item's page carries up to three topic zones from the hook the server sets, and a hook that fails leaves the item as it was", options, async () => {
  const item = await insertItem(database, { title: "Zoned item", selected: true, timelineAt: "2026-09-22T03:00:00Z" });
  const service = serviceFor();
  assert.deepEqual((await service.getItem(reader, item.publicId)).body.item.zones, [], "no zones module: an empty list, the same shape");
  /** @type {any[]} */ const asked = [];
  service.zonesForItem = async (rowId, userId) => {
    asked.push([rowId, userId]);
    return [{ id: "ez_1", slug: "glp1-obesity", title: "GLP-1 受体激动剂减重" }, { id: "ez_2", title: "二" }, { id: "ez_3", title: "三" }, { id: "ez_4", title: "四" }];
  };
  const served = await service.getItem(reader, item.publicId);
  assert.deepEqual(asked, [[item.id, reader.id]]);
  assert.deepEqual(served.body.item.zones, [{ id: "ez_1", slug: "glp1-obesity", title: "GLP-1 受体激动剂减重" }, { id: "ez_2", title: "二" }, { id: "ez_3", title: "三" }]);
  service.zonesForItem = async () => { throw new Error("the zones module is down"); };
  const failed = await service.getItem(reader, item.publicId);
  assert.equal(failed.status, 200);
  assert.deepEqual(failed.body.item.zones, []);
  assert.equal(failed.body.item.title, "Zoned item");
});

test("a list inside a topic zone holds only its judged members, for a zone the reader may see, in the list and in a search", options, async () => {
  const inside = await insertItem(database, { title: "Alpha inside", selected: true, timelineAt: "2026-09-22T03:00:00Z" });
  const pinned = await insertItem(database, { title: "Alpha pinned", timelineAt: "2026-09-22T02:00:00Z" });
  const judgedOut = await insertItem(database, { title: "Alpha judged out", timelineAt: "2026-09-22T02:30:00Z" });
  await insertItem(database, { title: "Alpha outside", timelineAt: "2026-09-22T01:00:00Z" });
  const zones = [["ez_read_public", "published", other.id], ["ez_read_private", "draft", other.id], ["ez_read_own", "draft", reader.id]];
  try {
    for (const [id, state, owner] of zones) {
      await database.query("INSERT INTO evimed_frontier.evidence_zones (id, user_id, title, state, kind, lifecycle) VALUES ($1,$2,'t',$3,'user','active')", [id, owner, state]);
      for (const [member, memberState] of [[inside, "in"], [pinned, "pinned"], [judgedOut, "out"]]) {
        await database.query("INSERT INTO evimed_frontier.zone_items (zone_id, item_id, state, via, role) VALUES ($1,$2,$3,'tag','research')", [id, member.id, memberState]);
      }
    }
    const service = serviceFor();
    const listed = async (/** @type {string} */ zoneId, /** @type {Record<string, string>} */ query = {}) =>
      (await service.listItems(reader, params({ view: "all", ...query }), null, { zoneId })).body.items.map((/** @type {any} */ item) => item.titleRaw);
    assert.deepEqual(await listed("ez_read_public"), ["Alpha inside", "Alpha pinned"], "the in and pinned rows, not the judged-out one, not the item that is in no zone");
    assert.deepEqual(await listed("ez_read_public", { q: "Alpha" }), ["Alpha inside", "Alpha pinned"], "a search keeps to the zone: the unjudged items match the words too");
    assert.deepEqual(await listed("ez_read_own"), ["Alpha inside", "Alpha pinned"], "a reader's own unpublished zone");
    assert.deepEqual(await listed("ez_read_private"), [], "another reader's unpublished zone is the reader's to see nothing of, whatever the caller resolved");
    assert.deepEqual(await listed("ez_nothing"), []);
    // The route's own parameters never name a zone: the same list without the option is the whole feed.
    assert.equal((await service.listItems(reader, params({ view: "all", zone: "ez_read_public" }))).body.items.length, 4);
    // A zone's list is read fresh and cursors belong to it.
    const first = await service.listItems(reader, params({ view: "all", limit: "1" }), null, { zoneId: "ez_read_public" });
    assert.ok(first.body.nextCursor);
    await assert.rejects(service.listItems(reader, params({ view: "all", limit: "1", cursor: first.body.nextCursor })), { code: "invalid_cursor" },
      "a cursor minted inside a zone is not one of the whole list");
    const second = await service.listItems(reader, params({ view: "all", limit: "1", cursor: first.body.nextCursor }), null, { zoneId: "ez_read_public" });
    assert.deepEqual(second.body.items.map((/** @type {any} */ item) => item.titleRaw), ["Alpha pinned"]);
  } finally {
    await database.query("DELETE FROM evimed_frontier.evidence_zones WHERE id = ANY($1::text[])", [zones.map(([id]) => id)]);
  }
});
