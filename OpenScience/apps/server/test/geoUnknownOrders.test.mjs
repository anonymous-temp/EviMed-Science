// E2 Liveness-4 / E7 C-23: a GEO media order whose send outcome is unknown is told again with a growing interval to a widening
// audience (the operators, repeated; then the project owner's inbox), is re-checked with the vendor at most a bounded number of times
// where its number is known, and the age of the oldest is a gauge. E7 C-22: a move into a live state that the one-live-order-per-
// article index refuses no longer throws out of the tick; the order stays, the refusal is recorded and the operators are told.
import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";

import { consistencyMetricFamilies, resetConsistencyMetrics } from "../src/consistencyMetrics.mjs";
import { moveOrder, tickUnknownOrders, unknownOrderAnnouncementsDue, unknownOrderSchedule } from "../src/geoMarket.mjs";
import { GEO_ORDER_ARTICLE_LIVE_STATES } from "../src/geoPersistence.mjs";
import { GeoMarketStoreDouble } from "./helpers/geoMarketStoreDouble.mjs";

const HOUR = 3_600_000;
const START = Date.parse("2026-12-01T00:00:00Z");

/** One order made unknown at START; `nid` keeps a late order number in its history. */
async function unknownOrder(store, { id = "go_unknown_1", articleId = "ga_1", nid = null } = {}) {
  const at = new Date(START - 60_000).toISOString();
  const [order] = await store.insertOrders([{ id, userId: "owner", geoProjectId: "gp_1", articleId, mediaType: "website", resourceId: "r1", priceCny: 100, reserveCny: 100 }], at);
  await store.transitionOrder(order.id, { from: ["planned"], to: "reserved", at });
  await store.transitionOrder(order.id, { from: ["reserved"], to: "unknown", at: new Date(START).toISOString(), detail: { reason: "send_outcome_unknown" } });
  if (nid) await store.annotateOrder(order.id, { at: new Date(START + 1000).toISOString(), detail: { phase: "late_send_result", vendorOrderNid: nid } });
  return order;
}

function harness(store, { config = {}, vendor = null } = {}) {
  let clock = START;
  /** @type {any[]} */ const operator = [];
  /** @type {any[]} */ const owner = [];
  const deps = {
    store, config, now: () => new Date(clock),
    market: vendor ? { configured: true, ...vendor } : { configured: true, orderInfo: async () => [] },
    alertOperator: async (/** @type {any} */ event) => { operator.push(event); },
    notify: async (/** @type {any} */ event) => { owner.push(event); },
  };
  return { deps, operator, owner, at: (/** @type {number} */ hours) => { clock = START + hours * HOUR; } };
}

const gauge = () => consistencyMetricFamilies().find((family) => family.name === "open_science_geo_unknown_order_oldest_age_seconds")?.series[0].value;

test("E2-liveness-4: the announcements due grow as T, 2T, 4T … — floor(log2(age/T)) + 1 from T on", () => {
  let cases = 0;
  fc.assert(fc.property(fc.integer({ min: 1, max: 72 }), fc.integer({ min: 0, max: 90 * 24 }), (hoursT, ageHours) => {
    const due = unknownOrderAnnouncementsDue(ageHours * HOUR, hoursT * HOUR);
    if (ageHours < hoursT) assert.equal(due, 0);
    else {
      assert.ok(due >= 1);
      assert.ok(hoursT * 2 ** (due - 1) <= ageHours && ageHours < hoursT * 2 ** due, "the k-th announcement falls due at T·2^(k-1)");
    }
    cases += 1;
  }), { numRuns: 200 });
  assert.equal(cases, 200);
  assert.deepEqual(unknownOrderSchedule({}), { realertMs: 6 * HOUR, ownerAfterMs: 24 * HOUR, rechecksMax: 6 });
});

test("E2-liveness-4 / C-23: an unknown order is announced again on a growing schedule, then to its owner once, and the oldest is a gauge", async () => {
  resetConsistencyMetrics();
  const store = new GeoMarketStoreDouble();
  const order = await unknownOrder(store);
  const { deps, operator, owner, at } = harness(store, { config: { geoUnknownOrderRealertHours: 6, geoUnknownOrderOwnerAfterHours: 24 } });
  at(5);
  assert.equal((await tickUnknownOrders(deps)).announced, 0, "nothing before T");
  assert.equal(gauge(), 5 * 3600);
  // Every ten minutes for three days: announcements at 6, 12, 24, 48 h, and never twice for one level.
  for (let minutes = 5 * 60; minutes <= 72 * 60; minutes += 10) { at(minutes / 60); await tickUnknownOrders(deps); }
  assert.deepEqual(operator.map((event) => event.level), [1, 2, 3, 4]);
  assert.deepEqual(operator.map((event) => event.idempotencyKey), [1, 2, 3, 4].map((level) => `geo:order:${order.id}:unknown:${level}`));
  assert.equal(owner.length, 1, "the owner is told once, after the owner threshold");
  assert.equal(owner[0].type, "order_unknown");
  assert.equal(owner[0].userId, "owner");
  assert.equal(gauge(), 72 * 3600);
  const events = await store.listOrderEvents(order.id, 500);
  assert.equal(events.filter((event) => event.detail?.phase === "unknown_reannounced").length, 4, "each announcement is in the order's history");
  // A restart forgets nothing and repeats nothing: a fresh pass at the same moment announces none.
  assert.equal((await tickUnknownOrders(deps)).announced, 0);
  // No unknown order left: the gauge reads 0.
  await store.transitionOrder(order.id, { from: ["unknown"], to: "cancelled", at: new Date(START + 73 * HOUR).toISOString() });
  at(73);
  await tickUnknownOrders(deps);
  assert.equal(gauge(), 0);
});

test("E2-liveness-4: where the vendor's order number is known the order is re-checked, a bounded number of times, and settled when the vendor has it", async () => {
  const store = new GeoMarketStoreDouble();
  const missing = await unknownOrder(store, { id: "go_unknown_2", articleId: "ga_2", nid: "88001" });
  /** @type {string[][]} */ const asked = [];
  const { deps, at } = harness(store, { config: { geoUnknownOrderRealertHours: 1, geoUnknownOrderRechecksMax: 2 },
    vendor: { orderInfo: async (/** @type {string} */ _type, /** @type {string[]} */ nids) => { asked.push(nids); return []; } } });
  for (let hours = 1; hours <= 70; hours += 1) { at(hours); await tickUnknownOrders(deps); }
  assert.equal(asked.length, 2, "at most the configured number of re-checks");
  assert.deepEqual(asked[0], ["88001"]);
  assert.equal((await store.getOrder(missing.id)).state, "unknown");

  const store2 = new GeoMarketStoreDouble();
  const found = await unknownOrder(store2, { id: "go_unknown_3", articleId: "ga_3", nid: "88002" });
  const second = harness(store2, { config: { geoUnknownOrderRealertHours: 1 },
    vendor: { orderInfo: async () => [{ orderNid: "88002", resourceId: "r1", status: 0 }] } });
  second.at(1);
  assert.equal((await tickUnknownOrders(second.deps)).resolved, 1);
  const settled = await store2.getOrder(found.id);
  assert.deepEqual([settled.state, settled.vendorOrderNid], ["submitted", "88002"]);
  assert.equal(second.operator.length, 0, "a resolved order is not announced");
});

test("C-22: a problem order whose article was placed again is not resolved into a second live order; it stays, the refusal is recorded, operators are told", async () => {
  // The planner's live set is the index's plus `problem`, by construction (one constant in geoMarket.mjs).
  assert.ok(!GEO_ORDER_ARTICLE_LIVE_STATES.includes("problem"));
  const store = new GeoMarketStoreDouble();
  const at = new Date(START).toISOString();
  const [old] = await store.insertOrders([{ id: "go_old", userId: "owner", geoProjectId: "gp_1", articleId: "ga_9", mediaType: "website", resourceId: "r1", priceCny: 50, reserveCny: 50 }], at);
  for (const [from, to] of [["planned", "reserved"], ["reserved", "submitted"], ["submitted", "rejected"]]) await store.transitionOrder(old.id, { from: [from], to, at });
  await store.insertOrders([{ id: "go_new", userId: "owner", geoProjectId: "gp_1", articleId: "ga_9", mediaType: "website", resourceId: "r2", priceCny: 50, reserveCny: 50 }], at);
  // The vendor reports on the rejected order after its article was placed again: into `problem`, which the index allows.
  const problem = await moveOrder(harness(store).deps, await store.getOrder(old.id), "problem", { detail: { reason: "vendor_after_sale" } });
  assert.equal(problem.state, "problem");
  // A resolution into `verified` would be a second live order of the article. It used to throw out of the tick (articleLiveError).
  const { deps, operator } = harness(store);
  assert.equal(await moveOrder(deps, problem, "verified"), null);
  assert.equal((await store.getOrder(old.id)).state, "problem", "the order stays where it was");
  const refused = (await store.listOrderEvents(old.id, 50)).filter((event) => event.detail?.phase === "move_refused_article_live");
  assert.deepEqual(refused.map((event) => event.detail.to), ["verified"]);
  assert.deepEqual(operator.map((event) => event.type), ["order_article_conflict"]);
  // It can still be settled: written off as lost, which the index allows.
  assert.equal((await moveOrder(deps, problem, "lost", { detail: { reason: "written_off" } })).state, "lost");
});
