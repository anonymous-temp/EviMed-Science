import assert from "node:assert/strict";
import test from "node:test";
import { createEvidenceZoneReads } from "../src/evidenceZoneReads.mjs";

const alice = { id: "reader-alice" };
const zone = {
  id: "zone-1", slug: "canonical-topic", title: "治疗专题", user_id: "platform-owner", state: "published", lifecycle: "active",
  definition: { keywords: [{ label: "治疗", terms: ["治疗"] }] },
};
const card = { id: "9007199254740993", title: "治疗证据" };

/** The query stub models only the existing zone visibility predicate; it never opens a supplier connection. */
function boundary({ row = zone, detail = async () => ({ card }), port = true } = {}) {
  const queries = [], sourceReads = [];
  const database = {
    async query(sql, params) {
      queries.push({ sql, params });
      assert.match(sql, /\(z\.state = 'published' OR z\.user_id = \$1\)/);
      assert.match(sql, /z\.lifecycle <> 'none'/);
      assert.match(sql, /\(z\.id = \$2 OR z\.slug = \$2\)/);
      const visible = row && (row.state === "published" || row.user_id === params[0]) && row.lifecycle !== "none"
        && (row.id === params[1] || row.slug === params[1]);
      return { rows: visible ? [row] : [] };
    },
  };
  const cards = port ? {
    provider: "external", list: async () => [],
    async detail(givenZone, id) { sourceReads.push({ zone: givenZone, id }); return detail(givenZone, id); },
  } : null;
  const reads = createEvidenceZoneReads({ database, service: { hydrate: async () => new Map() }, cards, config: {} });
  return { reads, queries, sourceReads };
}

test("a missing zone and another reader's private zone never invoke the supplier", async () => {
  for (const row of [null, { ...zone, state: "draft", user_id: "reader-bob" }, { ...zone, lifecycle: "none" }]) {
    const given = boundary({ row });
    await assert.rejects(given.reads.sourceCard(alice, "zone-1", card.id), { status: 404, code: "evidence_not_found" });
    assert.equal(given.sourceReads.length, 0);
    assert.deepEqual(given.queries[0].params, [alice.id, "zone-1"]);
  }
});

test("malformed zone references never reach either database or supplier", async () => {
  const given = boundary();
  await assert.rejects(given.reads.sourceCard(alice, "../../private-zone", card.id), { status: 404, code: "evidence_not_found" });
  assert.equal(given.sourceReads.length, 0);
  assert.equal(given.queries.length, 0);
});

test("an absent supplier and an unavailable source card both answer the same 404", async () => {
  for (const options of [{ port: false }, { detail: async () => null }]) {
    const given = boundary(options);
    await assert.rejects(given.reads.sourceCard(alice, "zone-1", card.id), { status: 404, code: "evidence_not_found" });
  }
});

test("supplier failures are generic and never expose endpoint, SQL or connection details", async () => {
  const secretFailure = "connect refused at db.private.test:3306; SELECT confidential_column FROM private_table";
  const given = boundary({ detail: async () => { throw Object.assign(new Error(secretFailure), { connection: "private-connection" }); } });
  await assert.rejects(given.reads.sourceCard(alice, "zone-1", card.id), error => {
    assert.equal(error.status, 503);
    assert.equal(error.code, "evidence_card_source_unavailable");
    assert.equal(error.message, "The evidence card source is temporarily unavailable.");
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(JSON.stringify(error), /db\.private|private_table|private-connection|confidential_column/);
    return true;
  });
});

test("a successful slug read passes only the zone's matching scope and returns its canonical identity", async () => {
  const supplied = { card, sections: [], sources: [], matchedTerms: ["治疗"], contentAvailable: false, zone: { id: "spoofed-zone", title: "untrusted" } };
  const given = boundary({ detail: async () => supplied });
  const result = await given.reads.sourceCard(alice, zone.slug, card.id);
  assert.deepEqual(result, { ...supplied, zone: { id: zone.id, slug: zone.slug, title: zone.title } });
  assert.deepEqual(given.sourceReads, [{ zone: { id: zone.id, slug: zone.slug, title: zone.title, definition: zone.definition }, id: card.id }]);
  assert.deepEqual(given.queries[0].params, [alice.id, zone.slug]);
});

test("an owner can read their unpublished topic without granting it to another account", async () => {
  const given = boundary({ row: { ...zone, state: "draft", user_id: alice.id } });
  assert.equal((await given.reads.sourceCard(alice, "zone-1", card.id)).card.id, card.id);
  await assert.rejects(given.reads.sourceCard({ id: "reader-bob" }, "zone-1", card.id), { status: 404, code: "evidence_not_found" });
  assert.equal(given.sourceReads.length, 1);
});
