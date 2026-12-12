// C-21 (E7, R2 #33): the person's own capsule never takes a pack out of force. For any order of pack activations, deactivations and
// own-capsule creations, the number of packs in force drops only by the person turning one off, every reader's window keeps every
// pack in the list, and the list holds at most eight packs.
import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";

import { ACTIVE_CAPSULE_LIMIT, activationWithOwn, activationWithPack, activationWithout, inForceWindow } from "../src/capsuleActivation.mjs";
import { CapsuleService } from "../src/capsuleService.mjs";
import { productDocumentsDouble } from "./helpers/productDocumentsDouble.mjs";

const USER = "user_1";
const packs = (/** @type {any[]} */ items) => items.filter((item) => item.mode !== "own").map((item) => item.capsuleId);

// Weighted towards enabling, so a list reaches eight packs before the own capsule is made in a good share of the runs.
const operation = fc.oneof(
  { arbitrary: fc.record({ op: fc.constant("activate"), pack: fc.integer({ min: 1, max: 11 }) }), weight: 8 },
  { arbitrary: fc.record({ op: fc.constant("disable"), pack: fc.integer({ min: 1, max: 11 }) }), weight: 1 },
  { arbitrary: fc.record({ op: fc.constant("own") }), weight: 1 },
);

test("C-21 property (pure): for any order of activations the packs in force never drop without the person turning one off", () => {
  let cases = 0;
  let sawNine = 0;
  fc.assert(fc.property(fc.array(operation, { minLength: 1, maxLength: 40, size: "max" }), (ops) => {
    /** @type {any[]} */ let items = [];
    for (const step of ops) {
      const before = packs(items);
      if (step.op === "activate") {
        const next = activationWithPack(items, `pack-${step.pack}`);
        if (next) items = next;
        else assert.ok(before.length >= ACTIVE_CAPSULE_LIMIT || items.length >= ACTIVE_CAPSULE_LIMIT, "a refusal only at the limit");
      } else if (step.op === "disable") {
        items = activationWithout(items, `pack-${step.pack}`);
        assert.deepEqual(packs(items), before.filter((id) => id !== `pack-${step.pack}`), "only the pack turned off leaves");
        continue;
      } else {
        items = activationWithOwn(items, "own-capsule");
        assert.equal(items[0].capsuleId, "own-capsule");
      }
      // Never a pack lost without a person's action, and every pack in the list is in every reader's window.
      for (const id of before) assert.ok(packs(items).includes(id), `pack ${id} stayed in force after ${step.op}`);
      assert.deepEqual(packs(inForceWindow(items)), packs(items));
      assert.ok(packs(items).length <= ACTIVE_CAPSULE_LIMIT, "at most eight packs");
      assert.ok(items.filter((item) => item.mode === "own").length <= 1, "one own capsule");
      assert.ok(items.length <= ACTIVE_CAPSULE_LIMIT + 1);
      if (items.length === ACTIVE_CAPSULE_LIMIT + 1) sawNine += 1;
      cases += 1;
    }
  }), { numRuns: 200 });
  assert.ok(cases > 0);
  assert.ok(sawNine > 0, "the generator reached the case of eight packs and the own capsule");
});

test("C-21: with eight packs in force, making the own capsule keeps all eight; another pack is refused until one is turned off", async () => {
  const documents = productDocumentsDouble();
  const service = new CapsuleService(/** @type {any} */ (documents));
  for (let index = 1; index <= 8; index += 1) {
    await documents.put(USER, "capsule", `pack-${index}`, { title: `参考胶囊 ${index}`, imported: true, activationMode: "guest" }, { expectedRevision: 0 });
    await service.activate(USER, `pack-${index}`);
  }
  const own = await service.ownCapsule(USER, { create: true });
  const { items } = await service.active(USER);
  assert.equal(items[0].capsuleId, own.id);
  assert.deepEqual(packs(items).sort(), Array.from({ length: 8 }, (_, i) => `pack-${i + 1}`).sort(), "no pack dropped");
  for (let index = 1; index <= 8; index += 1) assert.equal(await service.inForce(USER, `pack-${index}`), true, `pack-${index} still read`);
  assert.equal(await service.inForce(USER, own.id), true);
  // Re-enabling one already in force reorders it and is not refused; a ninth pack is.
  await service.activate(USER, "pack-1");
  await documents.put(USER, "capsule", "pack-9", { title: "参考胶囊 9", imported: true, activationMode: "guest" }, { expectedRevision: 0 });
  await assert.rejects(service.activate(USER, "pack-9"), { code: "capsule_activation_limit" });
  await service.disable(USER, "pack-2");
  await assert.rejects(service.activate(USER, "pack-9"), { code: "capsule_activation_limit" }, "eight in all again: own and seven packs");
  await service.disable(USER, "pack-3");
  await service.activate(USER, "pack-9");
  assert.equal((await service.active(USER)).items.length, 8);
});
