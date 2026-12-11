// Usage ledger invariants (R-INV, INV-10 … INV-14), against the real `UsageLedger` on a database double that records
// every statement and answers the row the code locked. Postgres semantics the proofs rest on (the advisory lock is a
// mutex per account; `FOR UPDATE` serializes a row) are stated as ASSUMED in R-INV.md; the windows predicate itself
// is proved by Z3 in `scripts/ops/invariants/usage_window_predicate.py`.
import assert from "node:assert/strict";
import test from "node:test";
import { priceUsage } from "../../../../packages/domain/src/metering.mjs";
import { estimateModelReservation } from "../../src/modelGateway.mjs";
import { UsageLedger } from "../../src/usageLedger.mjs";
import { check, lockedStep } from "./modelChecker.mjs";

/** A database double: records statements, answers `SELECT … FOR UPDATE` with `row`, and turns UPDATE/INSERT into rows. */
function database(row = null) {
  /** @type {{ sql: string, params: any[] }[]} */
  const statements = [];
  const stamps = { reservation_expires_at: "2026-12-11T03:30:00.000Z", created_at: "2026-12-11T03:00:00.000Z" };
  const state = { row: row ? { ...stamps, ...row } : null };
  const client = {
    async query(/** @type {string} */ sql, /** @type {any[]} */ params = []) {
      statements.push({ sql, params });
      if (/FOR UPDATE/.test(sql) && /model_requests/.test(sql)) return state.row ? { rows: [{ ...state.row, reservation_active: true }], rowCount: 1 } : { rows: [], rowCount: 0 };
      if (/^\s*INSERT INTO evimed_usage\.model_requests/.test(sql)) {
        const inserted = { id: params[0], user_id: params[1], project_id: params[2], run_id: params[3], model: params[4], price_version: params[5], currency: params[6],
          request_fingerprint: params[7], status: "reserved", reserved_cost: params[8], reservation_expires_at: params[9], created_at: params[10], revision: 1 };
        state.row = inserted;
        return { rows: [inserted], rowCount: 1 };
      }
      if (/^\s*UPDATE evimed_usage\.model_requests SET status='settled'/.test(sql)) {
        state.row = { ...state.row, status: "settled", actual_cost: params[1], priced: params[2], cache_hit_tokens: params[3], cache_miss_tokens: params[4],
          output_tokens: params[5], provider_request_id: params[6], observed_model: params[7], settled_at: new Date().toISOString() };
        return { rows: [state.row], rowCount: 1 };
      }
      if (/^\s*UPDATE evimed_usage\.model_requests SET status=\$2/.test(sql)) {
        state.row = { ...state.row, status: params[1], error_code: params[2], provider_request_id: params[3], settled_at: new Date().toISOString() };
        return { rows: [state.row], rowCount: 1 };
      }
      if (/day_settled/.test(sql)) return { rows: [{ day_settled: 0, week_settled: 0, day_open: 0, week_open: 0, run_committed: 0 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  };
  return {
    statements, state,
    async transaction(/** @type {(client: any) => Promise<any>} */ work) { return work(client); },
    query: client.query,
  };
}

const fingerprint = "a".repeat(64);
const reservation = (/** @type {Record<string, any>} */ extra = {}) => ({
  id: "req-1", userId: "user-1", projectId: "project-1", model: "deepseek-v4-flash", priceVersion: "v1", currency: "CNY",
  requestFingerprint: fingerprint, estimatedCost: 0.5, now: new Date("2026-12-11T03:00:00.000Z"), ...extra,
});

test("INV-10 no limit configured: no spend sum is read and nothing is refused; a limit configured: the sum is read (exhaustive over limit configurations)", async () => {
  let configurations = 0;
  for (const dailyLimit of [0, 5]) for (const weeklyLimit of [0, 20]) for (const runLimit of [0, 2]) for (const runId of [null, "run-1"]) {
    const db = database();
    await new UsageLedger(db).reserveModel(reservation({ dailyLimit, weeklyLimit, runLimit, runId }));
    const read = db.statements.some(({ sql }) => /day_settled/.test(sql));
    const applies = dailyLimit > 0 || weeklyLimit > 0 || (runLimit > 0 && runId != null);
    assert.equal(read, applies, `daily ${dailyLimit} weekly ${weeklyLimit} run ${runLimit} runId ${runId}`);
    configurations += 1;
  }
  assert.equal(configurations, 16);
  for (const [dailyLimit, weeklyLimit] of [[0, 0], [5, 0], [0, 20], [5, 20]]) {
    const db = database();
    const answer = await new UsageLedger(db).assertWithinLimits("user-1", { dailyLimit, weeklyLimit });
    assert.deepEqual(answer, { allowed: true });
    const queried = db.statements.some(({ sql }) => /day_settled/.test(sql));
    assert.equal(queried, dailyLimit > 0 || weeklyLimit > 0, `assertWithinLimits ${dailyLimit}/${weeklyLimit}`);
    if (dailyLimit === 0 && weeklyLimit === 0) assert.equal(db.statements.length, 0, "no limit: not one statement is issued");
  }
});

/** Every status a row can be in when an operation arrives, and every operation, run through the real methods. */
const STARTS = [
  { status: "reserved", error_code: null },
  { status: "settled", error_code: null, actual_cost: 0.3, priced: true, cache_hit_tokens: 1, cache_miss_tokens: 2, output_tokens: 3, provider_request_id: "p", observed_model: null },
  { status: "released", error_code: "provider_not_accepted" },
  { status: "uncertain", error_code: "reservation_expired" },
  { status: "uncertain", error_code: "provider_response_incomplete" },
];
const settlement = { usage: { cacheHitTokens: 1, cacheMissTokens: 2, completionTokens: 3 }, actualCost: 0.3, priced: true, providerRequestId: "p" };
const OPERATIONS = {
  "settle (same)": (/** @type {UsageLedger} */ ledger) => ledger.settleModel("user-1", "req-1", settlement),
  "settle (other)": (/** @type {UsageLedger} */ ledger) => ledger.settleModel("user-1", "req-1", { ...settlement, actualCost: 0.4 }),
  release: (/** @type {UsageLedger} */ ledger) => ledger.release("user-1", "req-1", "provider_refused_400"),
  uncertain: (/** @type {UsageLedger} */ ledger) => ledger.markUncertain("user-1", "req-1", "provider_response_incomplete"),
};

test("INV-11 a usage row is settled at most once, and settled and released are absorbing (exhaustive: 5 start states × 4 operations, real methods)", async () => {
  const table = [];
  for (const start of STARTS) {
    for (const [name, operation] of Object.entries(OPERATIONS)) {
      const db = database({ id: "req-1", user_id: "user-1", reserved_cost: 0.5, revision: 1, ...start });
      const outcome = await operation(new UsageLedger(db)).then(() => "ok", (error) => error.code);
      const after = db.state.row;
      assert.ok(outcome === "ok" || outcome === "usage_settlement_conflict", `an operation failed for another reason: ${outcome}`);
      table.push(`${start.status}/${start.error_code} --${name}--> ${after.status} (${outcome})`);
      if (start.status === "settled") {
        assert.equal(after.status, "settled", `settled moved: ${table.at(-1)}`);
        assert.equal(after.actual_cost, start.actual_cost, `a settled amount was rewritten: ${table.at(-1)}`);
        const settles = db.statements.filter(({ sql }) => /SET status='settled'/.test(sql)).length;
        assert.equal(settles, 0, `a second settlement was written: ${table.at(-1)}`);
      }
      if (start.status === "released") assert.equal(after.status, "released", `released moved: ${table.at(-1)}`);
      // A swept placeholder keeps its money state: only its diagnosis may be replaced.
      if (start.status === "uncertain" && start.error_code === "reservation_expired" && name !== "settle (same)" && name !== "settle (other)") {
        assert.equal(after.status, "uncertain", `a swept reservation was released: ${table.at(-1)}`);
      }
    }
  }
  assert.equal(table.length, STARTS.length * Object.keys(OPERATIONS).length);
});

test("INV-12 model: reserve, settle, release and the expiry sweep under the account lock settle a reservation at most once in every interleaving", () => {
  // Every mutation takes `pg_advisory_xact_lock(hashtext('evimed-usage:<user>'))` first (usageLedger.mjs reserveModel,
  // settleModel, #terminal, reconcileExpiredReservations), then reads the row FOR UPDATE and decides from its status.
  const op = (/** @type {string} */ name, /** @type {(s: any) => any} */ decide, source) => ({
    name, steps: [lockedStep("account", { label: `${name} under the account lock`, source, apply: decide })],
  });
  const result = check({
    initial: { status: "reserved", settlements: 0, locks: {} },
    processes: [
      op("settle", (s) => { if (s.status === "reserved" || s.status === "uncertain") { s.status = "settled"; s.settlements += 1; } return s; }, "usageLedger.mjs settleModel"),
      op("settle-retry", (s) => { if (s.status === "reserved" || s.status === "uncertain") { s.status = "settled"; s.settlements += 1; } return s; }, "usageLedger.mjs settleModel (same id, replayed)"),
      op("release", (s) => { if (s.status === "reserved") s.status = "released"; return s; }, "usageLedger.mjs #terminal released"),
      op("sweep", (s) => { if (s.status === "reserved") s.status = "uncertain"; return s; }, "usageLedger.mjs reconcileExpiredReservations"),
    ],
    invariant: (s) => (s.settlements > 1 ? "settled twice" : s.status === "released" && s.settlements > 0 ? "released after settling" : null),
  });
  assert.ok(result.ok, `${result.violation}\n${result.trace.join("\n")}`);
});

test("INV-13 a settlement above its reservation is recorded as an overrun (currently fails: the excess is booked as an ordinary settlement)", async () => {
  // The gateway reserves at a prompt priced partly as cached (`estimateModelReservation`, `cachedTokens` from the
  // conversation's last prefix) and settles at the provider's own counts (`settleExact` → `settleModel`). When the
  // provider served no cache hit, the settlement exceeds the reservation and `settleModel` writes it with no mark.
  const at = new Date("2026-12-11T03:00:00.000Z");
  const body = { model: "deepseek-v4-flash", max_tokens: 1000, messages: [{ role: "user", content: "x".repeat(300_000) }] };
  const estimate = estimateModelReservation(body, {}, at, { cachedTokens: 100_000 });
  assert.equal(estimate.priced, true, "the model is on the price list");
  // The same rate window the reservation was priced in, so only the cache assumption differs.
  const peak = [true, false].find((candidate) => priceUsage({ resourceType: "model", model: body.model, cacheHit: estimate.cacheHitTokens,
    cacheMiss: estimate.promptTokens - estimate.cacheHitTokens, output: estimate.outputTokens, peak: candidate }).cost === estimate.cost);
  assert.notEqual(peak, undefined, "the reservation is reproduced by the price list");
  const actual = priceUsage({ resourceType: "model", model: body.model, cacheHit: 0, cacheMiss: estimate.promptTokens, output: estimate.outputTokens, peak });
  assert.ok(actual.cost > estimate.cost, `precondition: actual ${actual.cost} > reserved ${estimate.cost}`);
  const db = database({ id: "req-1", user_id: "user-1", reserved_cost: estimate.cost, revision: 1, status: "reserved", error_code: null });
  await new UsageLedger(db).settleModel("user-1", "req-1", { usage: { cacheHitTokens: 0, cacheMissTokens: estimate.promptTokens, completionTokens: estimate.outputTokens }, actualCost: actual.cost, priced: true });
  const written = db.statements.find(({ sql }) => /SET status='settled'/.test(sql));
  assert.ok(written, "the settlement was written");
  assert.match(written.sql, /overrun/, `settled ${actual.cost} against a reservation of ${estimate.cost} with nothing recording the excess`);
});
