// INV-33: the locks the control plane takes form no order cycle (no deadlock by lock order).
//
// `lockOrder.mjs` extracts, per transaction callback / session-lock function / project-storage section, the order
// locks are taken in, and the cycles of the resulting graph. Each cycle the extraction reports is either a
// counterexample or a reading the extraction cannot avoid (it classes row locks by table and inlines a helper's
// locks whether or not the call asks for them). The cycles below were each read at the source and are recorded
// with the reason they cannot deadlock; any other cycle fails this test. Postgres also breaks a database-only cycle
// by its deadlock detector (`deadlock_timeout`, one transaction aborted), so a real database cycle would surface as
// an error, not a hang; an in-process mutex in a cycle would hang, and none appears.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { cycleSites, lockOrder } from "./lockOrder.mjs";

/** Reviewed cycles: the sorted node set, and why it is not a deadlock. */
const REVIEWED = new Map([
  ["advisory:evimed-inbox:|row:evimed_inbox.notifications",
    "notificationService.mjs create: the FOR UPDATE on the idempotency row (≈578) holds a lock only when the row exists, and then the "
    + "function returns; past it no notification row is held, so the group advisory lock (≈586) is never taken while holding a row."],
  ["advisory:extension-project:|row:evimed_product.documents",
    "extensionService.mjs install / setProjectExtensions: both take installation-document rows (sorted ids), then the project advisory "
    + "lock, then the project's defaults document. The table class merges two document kinds; per document the order is the same in both."],
  ["row:evimed_control.users|row:evimed_frontier.evidence_zones",
    "evidenceZoneService.mjs: the `users` class is the JOIN in zoneRow/cardRow's SQL, and the later edges come from zoneRow/cardRow "
    + "calls without their lock flag (plain reads). Locked order is zone → card → frontier items/sources (FOR SHARE) in every path."],
  ["row:evimed_control.users|row:evimed_frontier.evidence_zones|row:evimed_frontier.sources", "same as the zone/users entry"],
  ["row:evimed_control.users|row:evimed_frontier.sources", "same as the zone/users entry"],
  ["row:evimed_frontier.evidence_zones|row:evimed_frontier.sources", "same as the zone/users entry: the zone read after the FOR SHARE is unlocked"],
]);

test("INV-33/INV-34 the control plane's locks form no order cycle beyond the reviewed extraction artefacts, and no in-process mutex is re-entered", async () => {
  const order = await lockOrder(path.resolve(import.meta.dirname, "../../src"));
  assert.ok(order.spans.length > 100, `only ${order.spans.length} lock-taking spans found: the extraction is broken`);
  assert.ok(order.edges.size > 20, `only ${order.edges.size} order edges`);
  const unexplained = order.cycles.filter((cycle) => !REVIEWED.has([...cycle].sort().join("|")));
  assert.deepEqual(unexplained.map((cycle) => cycleSites(order, cycle).join("\n  ")), [], "lock-order cycles nobody has reviewed");
  // A reviewed cycle that is no longer reported is a stale entry: the list is kept to what the code still does.
  const reported = new Set(order.cycles.map((cycle) => [...cycle].sort().join("|")));
  assert.deepEqual([...REVIEWED.keys()].filter((key) => !reported.has(key)), [], "reviewed cycles that no longer occur (delete them)");
  // An in-process mutex is a promise chain with no time-out: taking one a span already holds waits for itself for ever.
  assert.deepEqual(order.sameClass.filter((entry) => entry.includes("mutex:")), [], "an in-process mutex taken again while held");
  const mutexBack = [...order.edges.values()].filter((edge) => edge.from === "mutex:ledger-files" && edge.to === "mutex:project-storage");
  assert.deepEqual(mutexBack, [], "the ledger-file lock is taken before the project lock somewhere");
  // The usage ledger's fixed order: account lock, then the request row, then a module budget lock — never the reverse.
  const reverse = [...order.edges.values()].filter((edge) => edge.from.startsWith("advisory:evimed-usage:module:") && edge.to === "advisory:evimed-usage:");
  assert.deepEqual(reverse, [], "a module budget lock taken before an account lock");
});
