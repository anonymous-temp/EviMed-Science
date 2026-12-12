import assert from "node:assert/strict";
import test from "node:test";
import { createEvidenceZonePackages, EVIDENCE_ZONE_PACKAGE_KIND, evidenceZonePackageCardKey } from "../src/evidenceZonePackages.mjs";
import { PRODUCT_KINDS, productKind } from "../src/productPersistence.mjs";
import { productDocumentsDouble } from "./helpers/productDocumentsDouble.mjs";

const alice = { id: "alice" }, bob = { id: "bob" };
const now = () => new Date("2026-11-18T12:00:00Z");
function fixture() {
  const documents = productDocumentsDouble();
  const service = createEvidenceZonePackages({ documents, now });
  const material = {
    zone: { id: "zone_one", title: "Diabetes treatment", slug: "diabetes" },
    items: [
      { id: "news_one", title: "Trial report", summary: "Trial summary", source: { id: "pubmed", name: "Journal", homepage: "https://example.org/" }, url: "https://example.org/report", doi: "10.123/one", pmid: "123", publishedAt: "2026-11-17T00:00:00Z", body: "Never redistributed", raw: { credential: "private" } },
      { id: "news_two", title: "Another report", summary: "Second summary", source: { id: "pubmed", name: "Journal" }, doi: "10.123/one" },
    ],
    cards: [
      { provider: "mysql", id: "17", title: "Diabetes card", conclusion: "Supplied conclusion", version: "2", updatedAt: "2026-11-17T01:00:00Z", producer: { name: "Supplier", kind: "external" }, sourceCount: 3, status: "current", detail: { kind: "inline", href: "/app/frontier/zones/zone_one/cards/mysql/17" }, body: "Whole source must not be exported" },
      { provider: "other", id: "17", title: "Other provider card", conclusion: "Different card", producer: { name: "Other", kind: "external" }, detail: { kind: "link", url: "https://example.org/card" } },
    ],
    coverage: { dataCutoff: "2026-11-18T11:59:00Z", window: "all", itemLimit: 100, itemTotal: 2, itemHasMore: false, cardLimit: 50, cardHasMore: false },
  };
  const selection = { purpose: "Compare current evidence", scope: "Selected diabetes treatment records", itemIds: ["news_one"], cardIds: ["mysql:17"] };
  return { service, documents, material, selection };
}

test("creates an immutable explicit selection and bounded summary exports in the existing ledger", async () => {
  const { service, documents, material, selection } = fixture();
  assert.ok(PRODUCT_KINDS.includes(EVIDENCE_ZONE_PACKAGE_KIND));
  assert.equal(productKind(EVIDENCE_ZONE_PACKAGE_KIND), EVIDENCE_ZONE_PACKAGE_KIND);
  const result = await service.create(alice, material, selection);
  const saved = result.package;
  assert.equal(saved.items.length, 1);
  assert.equal(saved.cards.length, 1);
  assert.equal(saved.cards[0].key, "mysql:17");
  assert.equal(saved.items[0].readerHref, "/app/frontier/items/news_one");
  assert.deepEqual(saved.selection.excludedItemIds, ["news_two"]);
  assert.deepEqual(saved.selection.excludedCardIds, ["other:17"]);
  assert.equal(saved.generatedAt, "2026-11-18T12:00:00.000Z");
  assert.equal(saved.dataCutoff, "2026-11-18T11:59:00.000Z");
  assert.equal(saved.coverage.truncated, false);
  assert.equal(result.versions[0].id, saved.id);
  assert.deepEqual(JSON.parse(result.exports.json), saved);
  assert.match(result.exports.markdown, /不是完整检索或系统评价/);
  for (const forbidden of ["Never redistributed", "Whole source must not be exported", "credential"]) {
    assert.equal(result.exports.json.includes(forbidden), false);
    assert.equal(JSON.stringify([...documents.rows.values()]).includes(forbidden), false);
  }
  material.items[0].summary = "Changed upstream";
  material.zone.title = "Changed zone";
  saved.items[0].summary = "Changed returned object";
  const read = await service.read(alice, "zone_one", saved.id);
  assert.equal(read.package.items[0].summary, "Trial summary");
  assert.equal(read.package.zone.title, "Diabetes treatment");
  assert.equal((await documents.history(alice.id, EVIDENCE_ZONE_PACKAGE_KIND, saved.id)).length, 1);
});

test("separates owners and zones on list and read and rejects unauthenticated calls", async () => {
  const { service, material, selection } = fixture();
  const one = await service.create(alice, material, selection);
  const two = await service.create(alice, { ...material, zone: { id: "zone_two", title: "Other zone" } }, selection);
  const three = await service.create(bob, material, selection);
  assert.deepEqual((await service.list(alice, "zone_one")).versions.map(row => row.id), [one.package.id]);
  assert.deepEqual((await service.list(bob, "zone_one")).versions.map(row => row.id), [three.package.id]);
  await assert.rejects(service.read(bob, "zone_one", one.package.id), { status: 404 });
  await assert.rejects(service.read(alice, "zone_one", two.package.id), { status: 404 });
  for (const user of [null, {}, { id: "" }]) {
    await assert.rejects(service.list(user, "zone_one"), { status: 401 });
    await assert.rejects(service.read(user, "zone_one", one.package.id), { status: 401 });
    await assert.rejects(service.create(user, material, selection), { status: 401 });
  }
});

test("requires explicit purpose, scope and bounded selection and refuses unknown or mixed-zone material", async () => {
  const { service, documents, material, selection } = fixture();
  for (const bad of [undefined, {}, { ...selection, purpose: " " }, { ...selection, scope: "" }, { ...selection, purpose: "x".repeat(501) },
    { ...selection, itemIds: undefined }, { ...selection, cardIds: undefined }, { ...selection, itemIds: [], cardIds: [] },
    { ...selection, itemIds: ["unknown"] }, { ...selection, cardIds: ["17"] }, { ...selection, cardIds: ["mysql:unknown"] },
    { ...selection, itemIds: Array(101).fill("news_one") }, { ...selection, cardIds: Array(51).fill("mysql:17") },
    { ...selection, ownerId: "bob" }]) {
    await assert.rejects(service.create(alice, material, bad), { status: 400 });
  }
  for (const patch of [{ zoneId: "wrong" }, { zones: [{ id: "wrong" }] }]) {
    await assert.rejects(service.create(alice, { ...material, items: [{ ...material.items[0], ...patch }] }, selection), { status: 400 });
  }
  await assert.rejects(service.create(alice, { ...material, cards: [{ ...material.cards[0], zoneId: "wrong" }] }, selection), { status: 400 });
  assert.equal(documents.rows.size, 0);
});

test("deduplicates selected record ids without merging distinct records with the same DOI or provider-local id", async () => {
  const { service, material, selection } = fixture();
  const result = await service.create(alice, material, { ...selection, itemIds: ["news_one", "news_one", "news_two"], cardIds: ["mysql:17", "other:17", "mysql:17"] });
  assert.deepEqual(result.package.items.map(item => item.id), ["news_one", "news_two"]);
  assert.deepEqual(result.package.cards.map(card => card.key), ["mysql:17", "other:17"]);
  assert.equal(evidenceZonePackageCardKey(material.cards[0]), "mysql:17");
});

test("concurrent saves at the same clock instant create distinct stable versions rather than overwrite", async () => {
  const { service, documents, material, selection } = fixture();
  const results = await Promise.all(Array.from({ length: 5 }, () => service.create(alice, material, selection)));
  assert.equal(new Set(results.map(row => row.package.id)).size, 5);
  assert.equal(new Set(results.map(row => row.package.version)).size, 5);
  assert.equal((await service.list(alice, material.zone.id)).versions.length, 5);
  for (const result of results) {
    assert.equal((await service.read(alice, material.zone.id, result.package.id)).exports.json, result.exports.json);
    assert.equal((await documents.get(alice.id, EVIDENCE_ZONE_PACKAGE_KIND, result.package.id)).revision, 1);
  }
});

test("escapes supplied prose and rejects unsafe source destinations while retaining safe reader links", async () => {
  const { service, material, selection } = fixture();
  material.items[0].title = "[fake](javascript:alert(1)) <script>";
  material.items[0].summary = "# Injected\n![pixel](https://evil.example/x)";
  material.items[0].url = "javascript:alert(1)";
  material.items[0].source.homepage = "https://fixture-user:test-only-password@example.org";
  material.cards[0].detail.href = "/app/../../outside";
  const result = await service.create(alice, material, { ...selection, purpose: "<img src=x> **spoofed**" });
  assert.equal(result.package.items[0].source.url, null);
  assert.equal(result.package.items[0].source.homepage, null);
  assert.equal(result.package.cards[0].readerHref, null);
  assert.equal(result.exports.markdown.includes("<script>"), false);
  assert.equal(result.exports.markdown.includes("<img"), false);
  assert.equal(result.exports.markdown.includes("\n# Injected"), false);
  assert.equal(result.exports.markdown.includes("![pixel]"), false);
  assert.match(result.exports.markdown, /\\\[fake\\\]/);
  assert.match(result.exports.markdown, /查看资讯/);
});

test("records truncated coverage and summary limits without implying that a bounded collection is exhaustive", async () => {
  const { service, material, selection } = fixture();
  material.items[0].summary = "x".repeat(1500);
  const result = await service.create(alice, { ...material, coverage: { ...material.coverage, itemTotal: 1000, itemHasMore: true, cardHasMore: null } }, selection);
  assert.equal(result.package.items[0].summary.length, 1000);
  assert.equal(result.package.items[0].summaryTruncated, true);
  assert.equal(result.package.coverage.truncated, true);
  assert.equal(result.package.coverage.cards.hasMore, null);
  assert.equal(result.versions[0].truncated, true);
  assert.match(result.exports.markdown, /未读取续页或未知完整性/);
  await assert.rejects(service.create(alice, { ...material, items: Array(501).fill(material.items[0]) }, selection), { status: 400 });
  await assert.rejects(service.create(alice, { ...material, cards: Array(101).fill(material.cards[0]) }, selection), { status: 400 });
  await assert.rejects(service.create(alice, { ...material, coverage: { dataCutoff: "2027-01-01T00:00:00Z" } }, selection), { status: 400 });
});

test("reads snapshots after JSONB reorders every object's keys while preserving material array order", async () => {
  const { service, documents, material, selection } = fixture();
  const result = await service.create(alice, material, { ...selection, itemIds: ["news_two", "news_one"] });
  const reorder = value => Array.isArray(value) ? value.map(reorder)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.length - b.length || a.localeCompare(b)).map(([key, entry]) => [key, reorder(entry)]))
      : value;
  const row = [...documents.rows.values()][0];
  row.payload = reorder(row.payload);
  assert.notEqual(JSON.stringify(row.payload.snapshot), JSON.stringify(result.package));
  const read = await service.read(alice, material.zone.id, result.package.id);
  assert.deepEqual(read.package, result.package);
  assert.deepEqual(read.package.items.map(item => item.id), ["news_two", "news_one"]);
  assert.equal(read.exports.markdown, result.exports.markdown);
  assert.deepEqual(JSON.parse(read.exports.json), JSON.parse(result.exports.json));
  row.payload.snapshot.items.reverse();
  await assert.rejects(service.read(alice, material.zone.id, result.package.id), { status: 409, code: "evidence_package_changed" });
});

test("detects changed persisted snapshot values instead of presenting them as an original version", async () => {
  const { service, documents, material, selection } = fixture();
  const result = await service.create(alice, material, selection);
  const row = [...documents.rows.values()][0];
  row.payload.snapshot.items[0].summary = "Unauthorized mutation";
  await assert.rejects(service.read(alice, material.zone.id, result.package.id), { status: 409, code: "evidence_package_changed" });
});
