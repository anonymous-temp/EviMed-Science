// R8 (2026-12-11): the person's own capsule is never put in force as a pack.
//
// `activationWithPack` filtered the id out and put it back as `guest`, so activating the own capsule through the pack path turned the
// person's own profile into somebody else's, and beside eight packs wrote nine non-own items, which the database's bound
// (`capsule_activation_packs_at_most_eight`, consistencyConstraints.mjs) refuses: a 500 for a request that should change nothing.
import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";

import { ACTIVE_CAPSULE_LIMIT, activationWithOwn, activationWithPack, activationWithout } from "../src/capsuleActivation.mjs";
import { CapsuleService } from "../src/capsuleService.mjs";
import { productDocumentsDouble } from "./helpers/productDocumentsDouble.mjs";

const OWN = "own-capsule";
const USER = "user_1";
const nonOwn = (/** @type {any[]} */ items) => items.filter((item) => item.mode !== "own");

const operation = fc.oneof(
  { arbitrary: fc.record({ op: fc.constant("activate"), pack: fc.integer({ min: 1, max: 11 }) }), weight: 8 },
  { arbitrary: fc.record({ op: fc.constant("disable"), pack: fc.integer({ min: 1, max: 11 }) }), weight: 1 },
  { arbitrary: fc.record({ op: fc.constant("own") }), weight: 2 },
  { arbitrary: fc.record({ op: fc.constant("own-as-pack") }), weight: 2 },
);

test("R8 property (pure): for any list the person reaches, activating the own capsule as a pack leaves the list exactly as it was", () => {
  let asked = 0;
  let besideEight = 0;
  fc.assert(fc.property(fc.array(operation, { minLength: 1, maxLength: 40, size: "max" }), (ops) => {
    /** @type {any[]} */ let items = [];
    for (const step of ops) {
      if (step.op === "activate") items = activationWithPack(items, `pack-${step.pack}`) ?? items;
      else if (step.op === "disable") items = activationWithout(items, `pack-${step.pack}`);
      else if (step.op === "own") items = activationWithOwn(items, OWN);
      else if (items.some((item) => item.capsuleId === OWN && item.mode === "own")) {
        asked += 1;
        if (nonOwn(items).length === ACTIVE_CAPSULE_LIMIT) besideEight += 1;
        const next = activationWithPack(items, OWN);
        assert.deepEqual(next, items, "the own capsule stays the own capsule, and nothing else moves");
      }
      // What the database's bound holds, whatever the order: at most eight packs, one own capsule.
      assert.ok(nonOwn(items).length <= ACTIVE_CAPSULE_LIMIT, "at most eight packs");
      assert.ok(items.filter((item) => item.mode === "own").length <= 1);
      assert.ok(!nonOwn(items).some((item) => item.capsuleId === OWN), "the own capsule is never a guest");
    }
  }), {
    numRuns: 200,
    // Activating the own capsule first leaves room for seven packs. Only packs-first reaches eight beside it.
    examples: [
      [[{ op: "own" }, ...Array.from({ length: 8 }, (_, index) => ({ op: "activate", pack: index + 1 })), { op: "own-as-pack" }]],
      [[...Array.from({ length: 8 }, (_, index) => ({ op: "activate", pack: index + 1 })), { op: "own" }, { op: "own-as-pack" }]],
    ],
  });
  assert.ok(asked > 0, "the generator asked to activate the own capsule as a pack");
  assert.ok(besideEight > 0, "and did so beside eight packs, where the old answer broke the bound");
});

test("R8 the service: activating the own capsule (or any capsule not received) writes nothing, beside eight packs or none", async () => {
  for (const packsInForce of [0, 3, 8]) {
    const documents = productDocumentsDouble();
    const service = new CapsuleService(/** @type {any} */ (documents));
    for (let index = 1; index <= packsInForce; index += 1) {
      await documents.put(USER, "capsule", `pack-${index}`, { title: `参考胶囊 ${index}`, imported: true, activationMode: "guest" }, { expectedRevision: 0 });
      await service.activate(USER, `pack-${index}`);
    }
    const own = await service.ownCapsule(USER, { create: true });
    const before = await service.active(USER);
    await service.activate(USER, own.id);
    const after = await service.active(USER);
    assert.equal(after.record.revision, before.record.revision, `${packsInForce} packs: nothing written`);
    assert.deepEqual(after.items, before.items);
    assert.equal(after.items.find((item) => item.capsuleId === own.id)?.mode, "own");
    assert.ok(nonOwn(after.items).length <= ACTIVE_CAPSULE_LIMIT);
    // Out of force (the person turned it off), it is still never made a guest here: `ownCapsule` is what puts it back.
    await service.disable(USER, own.id);
    await service.activate(USER, own.id);
    assert.equal((await service.active(USER)).items.some((item) => item.capsuleId === own.id), false);
    await service.ownCapsule(USER, { create: true });
    assert.equal((await service.active(USER)).items.find((item) => item.capsuleId === own.id)?.mode, "own");
  }
});
