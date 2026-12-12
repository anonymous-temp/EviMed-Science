// F-SRV2b (2026-12-11): the second pg_stat_activity sample of the frontier database, after the first seven indexes were live.
// What these tests hold, without a database: how often each polling loop looks, and what the queries it issues are asked
// (the plans themselves are the controller's EXPLAIN; see the handoff). Seeded generators, no clock, no network.
import assert from "node:assert/strict";
import test from "node:test";
import { FRONTIER_CONGRESSES, frontierShiftDay } from "@evimed/domain";
import { EvidenceZoneMembership } from "../src/evidenceZoneMembership.mjs";
import { EVIDENCE_ZONE_TOPICS_SQL } from "../src/evidenceZonePersistence.mjs";
import { FrontierEvents } from "../src/frontierEvents.mjs";
import { FrontierStageRest } from "../src/frontierStageRest.mjs";
import { FRONTIER_RECAP_LIMITS, FrontierTrack } from "../src/frontierTrack.mjs";
import { ProductJobs } from "../src/productJobs.mjs";
import { migrateProductStore } from "../src/productPersistence.mjs";
import { JOB_RETRY_BY_KIND } from "../src/productJobRetry.mjs";
import { SourceService } from "../src/sourceService.mjs";

/** A small deterministic generator (mulberry32): the same seed, the same cases, on every machine. */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (/** @type {() => number} */ random, /** @type {number} */ low, /** @type {number} */ high) => low + Math.floor(random() * (high - low + 1));

// ───────────────────────── the congress recap round ─────────────────────────

const BASE = FRONTIER_CONGRESSES.find((entry) => entry.id === "esmo-2026") ?? FRONTIER_CONGRESSES[0];
const CONGRESS = { ...BASE, id: "load-2026", start: "2026-10-20", end: "2026-10-31" };

/**
 * A database that answers the recap round's statements by what they are: the window read (one statement for the congress, its due
 * days as the last parameter), the stored recap of a day (none), the write of one, and the version bump.
 * @param {Map<string, number>} itemsByDay
 */
function recapDatabase(itemsByDay) {
  /** @type {Array<{ days: string[] }>} */
  const windowReads = [];
  return {
    windowReads,
    async query(/** @type {string} */ sql, /** @type {any[]} */ params = []) {
      if (sql.includes("congress_window AS MATERIALIZED")) {
        const days = /** @type {string[]} */ (params[6]);
        windowReads.push({ days: [...days] });
        const rows = [];
        for (const day of days) {
          const count = Math.min(itemsByDay.get(day) ?? 0, FRONTIER_RECAP_LIMITS.items);
          for (let rank = 1; rank <= count; rank += 1) {
            rows.push({ id: `${day}-${rank}`.replace(/-/g, "").slice(-12), public_id: `p${day}${rank}`, published_at: null, primary_source_id: "s", source_name: "S", owner_entity: null,
              title: `item ${rank}`, summary: null, day, rank });
          }
        }
        return { rows };
      }
      return { rows: [] };
    },
    async transaction(/** @type {Function} */ work) { return work({ query: async () => ({ rows: [] }) }); },
  };
}

function round(/** @type {Date} */ now, /** @type {{ asked: number }} */ counter) {
  return {
    editor: { available: true, model: "m", writeJson: async () => { counter.asked += 1; return { verification: "passed", output: { recap_zh: null } }; } },
    workerId: "w", leaseMs: 60_000, now, budget: { state: "ok" }, providerPaused: () => false, onProviderRefused() {},
  };
}

test("F-SRV2b-1 property: one window read per congress per round whatever the days due, every day with two items asked once, nothing due reads nothing", async () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const random = prng(seed);
    const days = int(random, 1, 6);
    const today = frontierShiftDay(CONGRESS.start, days - 1);
    const now = new Date(`${today}T08:00:00Z`);
    const itemsByDay = new Map(Array.from({ length: days }, (_, index) => [frontierShiftDay(CONGRESS.start, index), int(random, 0, 14)]));
    const lookMs = int(random, 1, 600_000);
    const pastLookMs = int(random, 0, 3_600_000);
    const database = recapDatabase(itemsByDay);
    const track = new FrontierTrack({ database, now: () => now, timeZone: "Asia/Shanghai", calendar: [CONGRESS], recapLookMs: lookMs, recapPastLookMs: pastLookMs });
    const counter = { asked: 0 };
    const dueDays = Array.from({ length: days }, (_, index) => frontierShiftDay(CONGRESS.start, days - 1 - index));
    // Rounds at one instant until the round says it left nothing: each reads the window once, none more than that.
    let rounds = 0;
    do {
      rounds += 1;
      const before = database.windowReads.length;
      await track.recapRound(round(now, counter));
      assert.ok(database.windowReads.length - before <= 1, `seed ${seed}: more than one window read in a round`);
      assert.ok(rounds <= Math.ceil(days / FRONTIER_RECAP_LIMITS.perRound) + 1, `seed ${seed}: the rounds did not end`);
    } while (track.recapWork > 0);
    const expected = [...itemsByDay.values()].filter((count) => count >= FRONTIER_RECAP_LIMITS.minItems).length;
    assert.equal(counter.asked, expected, `seed ${seed}: each day with two items is asked once, no other`);
    assert.deepEqual(database.windowReads[0].days, dueDays, `seed ${seed}: the first read takes every day, newest first`);
    // Nothing is due at the same instant: the round reads nothing and says there was no work.
    const quiet = database.windowReads.length;
    assert.equal(await track.recapRound(round(now, counter)), 0);
    assert.equal(database.windowReads.length, quiet, `seed ${seed}: a round with nothing due still read the window`);
    assert.equal(track.recapWork, 0);
    // Later, the days whose own rest is over are due and no other: today after `lookMs`, a past day after `pastLookMs` (never less than `lookMs`).
    const later = new Date(now.getTime() + int(random, 0, 7_200_000));
    const elapsed = later.getTime() - now.getTime();
    const wanted = dueDays.filter((day) => elapsed >= (day === today ? lookMs : Math.max(lookMs, pastLookMs)));
    await track.recapRound(round(later, counter));
    if (wanted.length) assert.deepEqual(database.windowReads[database.windowReads.length - 1].days, wanted, `seed ${seed}: the days due at +${elapsed} ms`);
    else assert.equal(database.windowReads.length, quiet, `seed ${seed}: no day was due at +${elapsed} ms`);
  }
});

test("F-SRV2b-1 pinned: six days of a congress are one window read, not six", async () => {
  const today = frontierShiftDay(CONGRESS.start, 5);
  const now = new Date(`${today}T08:00:00Z`);
  const database = recapDatabase(new Map(Array.from({ length: 6 }, (_, index) => [frontierShiftDay(CONGRESS.start, index), 5])));
  const track = new FrontierTrack({ database, now: () => now, timeZone: "Asia/Shanghai", calendar: [CONGRESS], recapLookMs: 600_000, recapPastLookMs: 3_600_000 });
  await track.recapRound(round(now, { asked: 0 }));
  assert.equal(database.windowReads.length, 1);
  assert.equal(database.windowReads[0].days.length, 6);
});

test("F-SRV2b-4 property: an idle recap stage looks again within its rest, and a stage with work is not delayed", async () => {
  const REST = 120_000;
  for (let seed = 1; seed <= 200; seed += 1) {
    const random = prng(seed * 7919);
    const days = int(random, 1, 5);
    const today = frontierShiftDay(CONGRESS.start, days - 1);
    const start = new Date(`${today}T08:00:00Z`);
    const itemsByDay = new Map(Array.from({ length: days }, (_, index) => [frontierShiftDay(CONGRESS.start, index), int(random, 0, 6)]));
    const database = recapDatabase(itemsByDay);
    let clock = start;
    const track = new FrontierTrack({ database, now: () => clock, timeZone: "Asia/Shanghai", calendar: [CONGRESS], recapLookMs: 600_000, recapPastLookMs: 3_600_000 });
    const stage = new FrontierStageRest(REST);
    const counter = { asked: 0 };
    let idleRuns = 0;
    let lastIdleRun = -Infinity;
    for (let step = 0; step <= 720; step += 1) {          // two hours in rounds of ten seconds
      clock = new Date(start.getTime() + step * 10_000);
      if (stage.resting("track-recaps", clock.getTime())) continue;
      const answer = (await track.recapRound(round(clock, counter))) + track.recapWork;
      stage.settle("track-recaps", clock.getTime(), answer);
      if (answer === 0) {
        assert.ok(clock.getTime() - lastIdleRun >= REST || idleRuns === 0, `seed ${seed}: two idle looks closer than the rest`);
        lastIdleRun = clock.getTime();
        idleRuns += 1;
      } else {
        assert.equal(stage.resting("track-recaps", clock.getTime()), false, `seed ${seed}: a round that found work was rested`);
      }
    }
    assert.ok(idleRuns <= 7_200_000 / REST + 1, `seed ${seed}: ${idleRuns} idle looks in two hours`);
    // One read per look of the congress — today's day every ten minutes, a past day's every hour on the same reads — and the first rounds
    // that ask: never a read per day (the old loop made `days` reads at every look).
    const bound = 7_200_000 / 600_000 + 1 + Math.ceil(days / FRONTIER_RECAP_LIMITS.perRound) + 2;
    assert.ok(database.windowReads.length <= bound, `seed ${seed}: ${database.windowReads.length} window reads in two hours (bound ${bound})`);
  }
});

// ───────────────────────── the zone stats due-scan ─────────────────────────

test("F-SRV2b-2 property: the zone stats due-scan looks at most once per rest when it found nothing, at once when roles were repaired", async () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const random = prng(seed * 104729);
    let dueScans = 0;
    const database = {
      async query(/** @type {string} */ sql) {
        if (sql.includes("SELECT z.id FROM evimed_frontier.evidence_zones z") && sql.includes("zi.judged_at > z.stats_at")) dueScans += 1;
        return { rows: [], rowCount: 0 };
      },
      async transaction(/** @type {Function} */ work) { return work({ query: async () => ({ rows: [] }) }); },
    };
    const start = new Date("2026-12-11T00:00:00Z");
    const membership = new EvidenceZoneMembership({ database, now: () => start, config: {} });
    membership.ready = async () => /** @type {any} */ ({ vector: false, trigram: false });
    const gap = int(random, 1, 40) * 1000;             // the worker's tick period
    const ticks = int(random, 5, 120);
    for (let index = 0; index < ticks; index += 1) await membership.tick(new Date(start.getTime() + index * gap));
    const spanMs = (ticks - 1) * gap;
    assert.ok(dueScans >= 1, `seed ${seed}: never looked`);
    assert.ok(dueScans <= Math.floor(spanMs / 30_000) + 1, `seed ${seed}: ${dueScans} scans in ${spanMs} ms`);
    // The bound the other way: a rest never outlasts 30 s, so a look is made within it of the last one that found nothing.
    assert.ok(dueScans >= Math.floor(spanMs / (30_000 + gap)), `seed ${seed}: the scan was rested for longer than its bound`);
  }
});

test("F-SRV2b-2 pinned: the two indexes the due-scan's EXISTS reads are in the zone module's schema", () => {
  assert.match(EVIDENCE_ZONE_TOPICS_SQL, /CREATE INDEX IF NOT EXISTS zone_items_stats_judged_idx ON evimed_frontier\.zone_items\(zone_id, judged_at\)/);
  assert.match(EVIDENCE_ZONE_TOPICS_SQL, /CREATE INDEX IF NOT EXISTS zone_items_stats_matched_idx ON evimed_frontier\.zone_items\(zone_id, matched_at\)/);
});

// ───────────────────────── the event recall's vector read ─────────────────────────

test("F-SRV2b-3 property: the recall reads vectors by key from the window's items, with its parameters in the order it always had", async () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const random = prng(seed * 31337);
    /** @type {Array<{ sql: string, params: any[] }>} */
    const seen = [];
    const visible = new Date(Date.UTC(2026, 11, 1) + int(random, 0, 86_400_000 * 9));
    const item = { id: String(int(random, 1, 1_000_000)), event_id: String(int(random, 1, 5000)), visible_at: visible, title_raw: "A trial", flags: [], genre: "paper", lane: "papers",
      doi: null, pmid: null, registry_ids: [], owner_entity: "owner", state: "published" };
    const database = {
      async query(/** @type {string} */ sql, /** @type {any[]} */ params = []) {
        seen.push({ sql, params });
        if (sql.includes("FROM evimed_frontier.items i JOIN evimed_frontier.sources s") && sql.includes("ORDER BY i.visible_at, i.id LIMIT")) return { rows: [item] };
        if (sql.includes("SELECT 1 FROM evimed_frontier.item_vectors")) return { rows: [{ "?column?": 1 }] };
        return { rows: [] };
      },
    };
    const events = new FrontierEvents({ database, embedder: { configured: true, modelKey: "model-x", dimension: 4 } });
    events.ready = async () => /** @type {any} */ ({ vector: true });
    await events.regroupRecent({ since: new Date(visible.getTime() - 1000), until: new Date(visible.getTime() + 1000), apply: false });
    const recall = seen.find((entry) => entry.sql.includes("<=> own.embedding"));
    assert.ok(recall, `seed ${seed}: no vector read`);
    assert.match(recall.sql, /CROSS JOIN LATERAL \(SELECT 1 - \(v\.embedding <=> own\.embedding\) AS cosine FROM evimed_frontier\.item_vectors v\s+WHERE v\.item_id = i\.id AND v\.model_key = \$2 OFFSET 0\) d/,
      `seed ${seed}: the distance is computed through the key lookup, once, for the window's rows`);
    assert.doesNotMatch(recall.sql, /JOIN evimed_frontier\.item_vectors v ON/, `seed ${seed}: a plain join lets the planner scan every vector`);
    assert.equal(recall.params.length, 6);
    assert.deepEqual([recall.params[0], recall.params[1], recall.params[4]], [item.id, "model-x", true]);
    assert.match(recall.sql, /ORDER BY d\.cosine DESC, i\.id LIMIT 200/);
  }
});

// ───────────────────────── the admitted claim of a leased job ─────────────────────────

test("F-SRV2b-5 property: an admitted claim with nothing to claim takes no transaction, no lock and asks no admission", async () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const random = prng(seed * 65537);
    const found = random() < 0.5;
    let armed = false;
    let transactions = 0;
    let admissions = 0;
    /** @type {any[] | null} */
    let probeParams = null;
    const database = {
      async query(/** @type {string} */ sql, /** @type {any[]} */ params) {
        if (armed && sql.startsWith("SELECT 1 FROM evimed_product.jobs")) { probeParams = params; return { rows: found ? [{}] : [] }; }
        return { rows: [], rowCount: 0 };
      },
      // The product store's migration runs its statements on a fake client; once armed, a transaction is the claim's own and is only counted.
      async transaction(/** @type {Function} */ work) {
        if (!armed) return work({ query: async () => ({ rows: [], rowCount: 0 }) });
        transactions += 1;
        return null;
      },
    };
    const jobs = new ProductJobs(/** @type {any} */ (database));
    const kinds = ["extension-prepare", "document-export", "result-replay"].slice(0, int(random, 1, 3));
    const owner = random() < 0.3 ? `owner-${seed}` : null;
    await migrateProductStore(database);
    armed = true;
    const claimed = await jobs.claim(kinds, "worker-1", { ownerId: owner, admission: () => { admissions += 1; return Promise.resolve(true); } });
    assert.equal(claimed, null);
    assert.deepEqual(probeParams, [kinds, owner], `seed ${seed}: the probe asks about the claim's own kinds and owner`);
    assert.equal(transactions, found ? 1 : 0, `seed ${seed}: the transaction is taken only when there is something to claim`);
    assert.equal(admissions, 0, `seed ${seed}: admission runs inside the transaction only`);
  }
});

// ───────────────────────── the jobs that give themselves back ─────────────────────────

test("F-SRV2b-6 pinned: a source waiting for a runtime is given back through the ledger, refunded and bounded", async () => {
  /** @type {any[]} */
  const failures = [];
  const service = Object.create(SourceService.prototype);
  service.withSourceLease = async (/** @type {any} */ _job, /** @type {Function} */ work) => work({ payload: { analysis: {} }, id: "src", revision: 1, projectId: "p" }, {});
  service.jobs = { fail: async (...args) => { failures.push(args); return {}; } };
  const job = { userId: "u", id: "job", leaseToken: "lease", payload: { sourceId: "src" } };
  for (const delayMs of [0, 5000, 60_000]) await service.deferIngestion(job, null, delayMs);
  assert.deepEqual(failures.map((args) => [args[0], args[1], args[2], args[4]]),
    [0, 5000, 60_000].map((delayMs) => ["u", "job", "lease", { retry: true, refundAttempt: true, delayMs }]));
  assert.ok(failures.every((args) => /^[a-z_]+$/.test(args[3].code)));
});

test("F-SRV2b-6 pinned: the plugin apply job has the long-wait policy of a job that waits for a project to be opened", () => {
  assert.deepEqual(JOB_RETRY_BY_KIND["plugin-apply"], JOB_RETRY_BY_KIND["personal-skill-apply"]);
});
