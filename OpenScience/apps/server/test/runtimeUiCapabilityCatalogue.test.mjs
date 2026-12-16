// UX-3 / UX-9 / W4-16a (round 2): the frame's tool cards say whether a tool can run here, as a label; a registry that failed is not cached as
// "no tools"; availability that could not be told in time is "not known" (null), never "available".
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { CAPABILITY_DISPLAY, personAvailabilityReasons } from "@evimed/domain";

import { createCapabilityCatalogue } from "../src/runtimeUiCapabilityCatalogue.mjs";

// The deadlines under test are unreferenced timers (`deadline.mjs`: a pending deadline must not keep a stopping server alive), and a
// test that waits only for one holds nothing else: on Node 22 the event loop then ends mid-test ("Promise resolution is still pending
// but the event loop has already resolved", the whole file cancelled, CI 2026-12-11; Node 24's runner happened to hold the loop).
// The file keeps one referenced handle for as long as its tests run.
const eventLoopHold = setInterval(() => {}, 60_000);
after(() => clearInterval(eventLoopHold));

const IDS = Object.keys(CAPABILITY_DISPLAY);
const registryOf = (/** @type {string[]} */ ids) => ({ list: () => ids.map((id) => ({ id, estimatedMinutes: [5, 20] })) });

/** @param {number} seed */
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A state entry as `AvailabilityService.capabilityStates` publishes it, for a reason the person's surface may draw. */
const limited = (/** @type {string} */ code) => ({ state: "limited", label: "受限", text: "需要在「设置 → 数据源」填写 OpenGWAS 令牌", reason: { code, source: "connector-registry" } });

test("UX-9: a registry that cannot be read is not cached as an empty catalogue: the cards come from the display table, and the registry is asked again", async () => {
  let clock = 1_000;
  let failing = true;
  const catalogue = createCapabilityCatalogue({
    agentRegistry: { then: (/** @type {any} */ resolve, /** @type {any} */ reject) => (failing ? reject(new Error("registry hiccup")) : resolve(registryOf(IDS.slice(0, 3)))) },
    now: () => clock,
  });
  const first = await catalogue.bootstrap({ id: "u" });
  assert.equal(first.catalogue, "partial");
  assert.equal(first.capabilities.length, IDS.length, "the display table's cards, not none");
  assert.ok(first.capabilities.every((/** @type {any} */ card) => Array.isArray(card.minutes) && card.minutes.length === 0), "no minutes without the registry");
  failing = false;
  assert.equal((await catalogue.bootstrap({ id: "u" })).catalogue, "partial", "not asked again inside the minute");
  clock += 61_000;
  const recovered = await catalogue.bootstrap({ id: "u" });
  assert.equal(recovered.catalogue, "ok");
  assert.equal(recovered.capabilities.length, 3);
  assert.deepEqual(recovered.capabilities[0].minutes, [5, 20]);
});

test("UX-3: availability is a label per card, per account: a limit is drawn, nothing to say is absent, and what could not be told in time is null (generated)", async () => {
  const reasons = personAvailabilityReasons("capability");
  assert.ok(reasons.includes("data-source-not-configured"), "the one reason a person can mend is drawn");
  const random = prng(316);
  for (let count = 0; count < 100; count += 1) {
    const ids = IDS.filter(() => random() < 0.6);
    /** @type {Map<string, any>} */
    const states = new Map();
    /** @type {Set<string>} */ const expectLimited = new Set();
    for (const id of ids) {
      const roll = random();
      if (roll < 0.3) { states.set(id, limited("data-source-not-configured")); expectLimited.add(id); }
      else if (roll < 0.5) states.set(id, limited("module-off")); // an operator's reason: not the person's to see
      else states.set(id, { state: "available", label: "可用", text: "", reason: { code: "verified", source: "operations" } });
    }
    const outcome = random();
    const capabilityStates = outcome < 0.2 ? async () => { throw new Error("service down"); }
      : outcome < 0.35 ? () => new Promise(() => {})
        : async () => states;
    const catalogue = createCapabilityCatalogue({ agentRegistry: registryOf(ids), capabilityStates, availabilityDeadlineMs: 20 });
    const { capabilities, availabilityKnown } = await catalogue.bootstrap({ id: "u" });
    assert.equal(availabilityKnown, outcome >= 0.35);
    assert.equal(capabilities.length, ids.filter((id) => CAPABILITY_DISPLAY[id]).length);
    for (const card of capabilities) {
      if (outcome < 0.35) assert.equal(card.availability, null, "not known is null, never 'available'");
      else if (expectLimited.has(card.id)) {
        assert.ok(card.availability && card.availability.label.length <= 12 && card.availability.text.length <= 120, card.id);
      } else assert.equal("availability" in card, false, `${card.id}: nothing to say draws nothing`);
    }
  }
});

test("UX-3: the label never takes a tool off the list: every registry card is still offered, limited or not", async () => {
  const states = new Map(IDS.map((id) => [id, limited("data-source-not-configured")]));
  const catalogue = createCapabilityCatalogue({ agentRegistry: registryOf(IDS), capabilityStates: async () => states });
  const { capabilities, catalogue: state } = await catalogue.bootstrap({ id: "u" });
  assert.equal(state, "ok");
  assert.equal(capabilities.length, IDS.length);
  assert.ok(capabilities.every((/** @type {any} */ card) => card.availability?.label));
});

test("A stalled or empty registry degrades, coalesces concurrent reads and can recover from a fresh load", async () => {
  for (const initial of [() => new Promise(() => {}), () => Promise.reject(new Error("offline")), () => registryOf([])]) {
    let clock = 0;
    let attempts = 0;
    const catalogue = createCapabilityCatalogue({
      agentRegistry: () => ++attempts === 1 ? initial() : registryOf(IDS),
      now: () => clock,
      availabilityDeadlineMs: 20,
      capabilityStates: async () => new Map(),
    });
    const read = () => catalogue.bootstrap({});
    const batch = await Promise.all(Array.from({ length: 12 }, read));
    for (const result of batch) {
      assert.equal(result.catalogue, "partial");
      assert.ok(result.capabilities.length > 0 && result.capabilities.every(card => card.availability === null));
    }
    assert.equal((await read()).catalogue, "partial");
    assert.equal(attempts, 1);
    clock = 61_000;
    assert.equal((await read()).catalogue, "ok");
    assert.equal(attempts, 2);
  }
});
