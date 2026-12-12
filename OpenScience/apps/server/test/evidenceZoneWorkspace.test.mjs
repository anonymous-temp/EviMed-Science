import assert from "node:assert/strict";
import test from "node:test";
import { createEvidenceZoneWorkspace } from "../src/evidenceZoneWorkspace.mjs";
import { HttpError } from "../src/security.mjs";

const user = { id: "reader-a" };
const zone = { id: "zone-lung", title: "Lung cancer" };
const now = () => new Date("2026-11-18T12:00:00.000Z");
const query = value => new URLSearchParams(value);

function fixture({ allowed = true, pages = [{ items: [], total: 0, nextCursor: null }], cards = [],
  currentZone = zone, keywordGroups = [[currentZone.title]] } = {}) {
  const calls = [];
  let permitted = allowed;
  let page = 0;
  const reads = {
    async detail(actor, id) { calls.push(["authorize", actor.id, id]); if (!permitted) throw new HttpError(404, "evidence_zone_not_found", "Unavailable zone"); return { zone: currentZone }; },
    async workspaceKeywordGroups(actor, id) { calls.push(["keywordGroups", actor.id, id]); return keywordGroups; },
    async products(actor, id, ...selection) { calls.push(["products", actor.id, id, ...selection]); return { profiles: [], coverage: { itemsReviewed: 0, unassigned: 0, truncated: false } }; },
    async items(actor, id, params) { calls.push(["items", actor.id, id, Object.fromEntries(params)]); return pages[Math.min(page++, pages.length - 1)]; },
    async cards(actor, id) { calls.push(["cards", actor.id, id]); return { cards }; },
  };
  const trials = { async analyze(input) { calls.push(["trials", input]); return { status: "empty", records: [] }; } };
  const packages = {
    async list(actor, id) { calls.push(["list", actor.id, id]); return { packages: [] }; },
    async read(actor, id, packageId) { calls.push(["read", actor.id, id, packageId]); return { id: packageId }; },
    async create(actor, materials, selection) { calls.push(["create", actor.id, materials, selection]); return { id: "package-1" }; },
  };
  return { service: createEvidenceZoneWorkspace({ reads, trials, packages, now }), calls, revoke() { permitted = false; } };
}

test("every workspace operation authorizes the reader before registry, material or package access", async () => {
  for (const operation of [
    service => service.analyze(user, zone.id, query({ function: "pipeline", q: "lung cancer" })),
    service => service.analyze(user, zone.id, query({ function: "directory" })),
    service => service.analyze(user, zone.id, query({ function: "access" })),
    service => service.materials(user, zone.id),
    service => service.listPackages(user, zone.id),
    service => service.readPackage(user, zone.id, "package-1"),
    service => service.createPackage(user, zone.id, { itemIds: ["private-item"] }),
  ]) {
    const { service, calls } = fixture({ allowed: false });
    await assert.rejects(operation(service), error => error.status === 404);
    assert.deepEqual(calls, [["authorize", user.id, zone.id]]);
  }
});

test("catalog comparison and access use the saved zone title to narrow the official catalog", async () => {
  const diabetes = { id: "zone-diabetes", title: "糖尿病药物医保准入与支付" };
  const { service, calls } = fixture({ currentZone: diabetes, keywordGroups: [["糖尿病药物", "二甲双胍"], ["医保准入与支付", "医保准入"]] });
  const diff = await service.analyze(user, diabetes.id, query({ function: "directory", type: "basic" }));
  assert.equal(diff.status, "ready");
  assert.equal(diff.scopeTitle, diabetes.title);
  assert.ok(diff.total > 0 && diff.changes.every(entry => !entry.name.includes("瑞基奥仑赛")));
  const access = await service.analyze(user, diabetes.id, query({ function: "access" }));
  assert.equal(access.scopeTitle, diabetes.title);
  assert.ok(access.directory.total > 0);
  assert.deepEqual(calls, [["authorize", user.id, diabetes.id], ["keywordGroups", user.id, diabetes.id],
    ["authorize", user.id, diabetes.id], ["keywordGroups", user.id, diabetes.id]]);
  for (const feature of ["access", "directory"]) {
    const outside = await service.analyze(user, diabetes.id, query({ function: feature, q: "瑞基奥仑赛", title: "CAR-T" }));
    assert.equal(outside.directory?.total ?? outside.total, 0);
  }
});

test("an unmatched title keeps both catalog modules empty", async () => {
  const currentZone = { id: "zone-ecg", title: "人工智能辅助心电图诊断" };
  const { service } = fixture({ currentZone, keywordGroups: [["人工智能", "AI"], ["心电图", "ECG"]] });
  const diff = await service.analyze(user, currentZone.id, query({ function: "directory" }));
  const access = await service.analyze(user, currentZone.id, query({ function: "access" }));
  assert.equal(diff.total, 0);
  assert.deepEqual(diff.counts, { added: 0, changed: 0, removed: 0 });
  assert.equal(access.directory.total, 0);
});

test("explicit registry queries refine the authorized title's search", async () => {
  const { service, calls } = fixture();
  await service.analyze(user, zone.id, query({ function: "comparison", q: "  osimertinib lung cancer  " }));
  assert.deepEqual(calls, [
    ["authorize", user.id, zone.id],
    ["keywordGroups", user.id, zone.id],
    ["trials", { zone, keywordGroups: [[zone.title]], query: "osimertinib lung cancer" }],
  ]);
});

test("an implicit registry read starts from the authorized zone title", async () => {
  const { service, calls } = fixture();
  await service.analyze(user, zone.id, query({ function: "pipeline" }));
  assert.deepEqual(calls, [
    ["authorize", user.id, zone.id],
    ["keywordGroups", user.id, zone.id],
    ["trials", { zone, keywordGroups: [[zone.title]], query: null }],
  ]);
});

test("the product function uses the reader-aware workspace without a live registry or card read", async () => {
  const { service, calls } = fixture();
  const result = await service.analyze(user, zone.id, query({ function: "product" }));
  assert.deepEqual(result, { profiles: [], coverage: { itemsReviewed: 0, unassigned: 0, truncated: false } });
  assert.deepEqual(calls, [["products", user.id, zone.id]]);
});

test("the product source query requires two bounded fields and forwards the complete pair", async () => {
  const { service, calls } = fixture();
  await assert.rejects(service.analyze(user, zone.id, query({ function: "product", product: "达格列净" })), error => error.status === 400);
  await service.analyze(user, zone.id, query({ function: "product", product: " 达格列净  ", indication: " ２型糖尿病 " }));
  assert.deepEqual(calls, [["products", user.id, zone.id, { product: "达格列净", indication: "2型糖尿病" }]]);
});

test("unsupported function and oversized query never trigger an external read", async () => {
  const { service, calls } = fixture();
  for (const params of [{ function: "other" }, { function: "pipeline", q: "a".repeat(201) }]) {
    await assert.rejects(service.analyze(user, zone.id, query(params)), error => error.status === 400 && error.code === "evidence_query_invalid");
  }
  assert.deepEqual(calls, []);
});

test("materials keep at most 100 unique articles and the card reader's 50-card bound with truthful coverage", async () => {
  const pages = Array.from({ length: 4 }, (_, index) => ({
    items: Array.from({ length: 30 }, (unused, row) => ({ id: `item-${index * 30 + row}` })), total: 130, nextCursor: `page-${index + 1}`,
  }));
  const cards = Array.from({ length: 50 }, (_, index) => ({ id: `card-${index}` }));
  const { service, calls } = fixture({ pages, cards });
  const result = await service.materials(user, zone.id);
  assert.equal(result.items.length, 100);
  assert.equal(new Set(result.items.map(item => item.id)).size, 100);
  assert.equal(result.cards.length, 50);
  assert.deepEqual(result.coverage, { dataCutoff: now().toISOString(), window: "currently-collected", itemLimit: 100,
    itemTotal: 130, itemHasMore: true, cardLimit: 50, cardHasMore: null });
  assert.deepEqual(calls.filter(call => call[0] === "items").map(call => call[3]), [
    { window: "all" }, { window: "all", cursor: "page-1" }, { window: "all", cursor: "page-2" }, { window: "all", cursor: "page-3" },
  ]);
  assert.equal(calls[0][0], "authorize");
  assert.equal(calls.at(-1)[0], "cards");
});

test("a repeated cursor terminates, deduplicates overlapping records and preserves partial coverage", async () => {
  const { service, calls } = fixture({ pages: [
    { items: [{ id: "one" }, { id: "two" }], total: null, nextCursor: "same" },
    { items: [{ id: "two" }, { id: "three" }], total: null, nextCursor: "same" },
  ] });
  const result = await service.materials(user, zone.id);
  assert.deepEqual(result.items.map(item => item.id), ["one", "two", "three"]);
  assert.equal(result.coverage.itemTotal, null);
  assert.equal(result.coverage.itemHasMore, true);
  assert.equal(calls.filter(call => call[0] === "items").length, 2);
});

test("a changing cursor with repeated records is bounded to four pages", async () => {
  const { service, calls } = fixture({ pages: Array.from({ length: 6 }, (_, index) => ({ items: [{ id: "same-item" }], total: 100, nextCursor: `cursor-${index}` })) });
  const result = await service.materials(user, zone.id);
  assert.equal(result.items.length, 1);
  assert.equal(result.coverage.itemHasMore, true);
  assert.equal(calls.filter(call => call[0] === "items").length, 4);
});

test("each package operation reauthorizes after a previously permitted read", async () => {
  const { service, calls, revoke } = fixture();
  await service.listPackages(user, zone.id);
  await service.readPackage(user, zone.id, "package-1");
  const selection = { itemIds: ["item-1"], cardIds: [] };
  await service.createPackage(user, zone.id, selection);
  assert.equal(calls.filter(call => call[0] === "authorize").length, 3);
  const creation = calls.find(call => call[0] === "create");
  assert.equal(creation[2].zone.id, zone.id);
  assert.deepEqual(creation[3], selection);
  revoke();
  const previous = calls.length;
  await assert.rejects(service.listPackages(user, zone.id), error => error.status === 404);
  await assert.rejects(service.readPackage(user, zone.id, "package-1"), error => error.status === 404);
  await assert.rejects(service.createPackage(user, zone.id, selection), error => error.status === 404);
  assert.deepEqual(calls.slice(previous), Array.from({ length: 3 }, () => ["authorize", user.id, zone.id]));
});
