// The operator's counters and gauges for the consistency requirements of `packages/domain/src/consistency.json` (2026-12-11, lane
// L2b): what holds a data class at its level, and what happened when it had to act.
//
// - `open_science_data_semantics_confirmation_total{outcome}`: a conversation's `researcher_confirmed` write — `kept` (its statement is
//   in what the person typed), `downgraded` (stored as model_inferred), `ledger_unreadable` (the human messages could not be read, so it
//   was downgraded too). E7 C-07.
// - `open_science_geo_unknown_order_oldest_age_seconds`: the age of the oldest media order whose send outcome is unknown, 0 when there is
//   none; `…_unknown_order_announcements_total{audience}` and `…_unknown_order_rechecks_total{outcome}`. E2 Liveness-4, E7 C-23.
// - `open_science_knowledge_writeback_lease_total{outcome}`: the per-target lease a knowledge-page write-back and a compile share —
//   `acquired`, `busy` (the other side held it; the save stays queued), `released`, `expired_taken` (a holder that died). E7 C-11.
//
// Module-level like `dataAnalysisMetrics.mjs`: one process, one table, read by `/api/ops/metrics`. Every series exists from the start at
// zero; an unknown label is ignored, never counted under a made-up one.

const SEMANTICS_OUTCOMES = Object.freeze(["kept", "downgraded", "ledger_unreadable"]);
const ANNOUNCE_AUDIENCES = Object.freeze(["operator", "project_owner"]);
const RECHECK_OUTCOMES = Object.freeze(["resolved", "still_unknown", "failed", "skipped_no_order_number"]);
const LEASE_OUTCOMES = Object.freeze(["acquired", "busy", "released", "expired_taken"]);

/** @param {readonly string[]} labels */
const table = (labels) => new Map(labels.map((label) => [label, 0]));

const semantics = table(SEMANTICS_OUTCOMES);
const announcements = table(ANNOUNCE_AUDIENCES);
const rechecks = table(RECHECK_OUTCOMES);
const lease = table(LEASE_OUTCOMES);
let oldestUnknownSeconds = 0;

/** @param {Map<string, number>} counters @param {string} label */
function bump(counters, label) {
  if (!counters.has(label)) return false;
  counters.set(label, (counters.get(label) ?? 0) + 1);
  return true;
}

/** @param {string} outcome */
export const recordSemanticsConfirmation = (outcome) => bump(semantics, outcome);
/** @param {string} audience */
export const recordUnknownOrderAnnouncement = (audience) => bump(announcements, audience);
/** @param {string} outcome */
export const recordUnknownOrderRecheck = (outcome) => bump(rechecks, outcome);
/** @param {string} outcome */
export const recordKnowledgeWritebackLease = (outcome) => bump(lease, outcome);
/** @param {number} seconds */
export function setOldestUnknownOrderAge(seconds) {
  oldestUnknownSeconds = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
}

/** The test hook: counters are process state. */
export function resetConsistencyMetrics() {
  for (const counters of [semantics, announcements, rechecks, lease]) for (const key of counters.keys()) counters.set(key, 0);
  oldestUnknownSeconds = 0;
}

/** @param {Map<string, number>} counters @param {string} label */
const series = (counters, label) => [...counters].map(([value, count]) => ({ value: count, labels: { [label]: value } }));

/**
 * @returns {Array<{ name: string, help: string, type: "counter" | "gauge", series: Array<{ value: number, labels: Record<string, string> }> }>}
 */
export function consistencyMetricFamilies() {
  return [
    { name: "open_science_data_semantics_confirmation_total", type: "counter", series: series(semantics, "outcome"),
      help: "Conversation writes that named researcher_confirmed, by outcome: kept (the statement is in what the person typed), downgraded (stored as model_inferred), ledger_unreadable (downgraded because the recorded messages could not be read)." },
    { name: "open_science_geo_unknown_order_oldest_age_seconds", type: "gauge", series: [{ value: oldestUnknownSeconds, labels: {} }],
      help: "Age of the oldest GEO media order whose send outcome is unknown; 0 when there is none. It holds money and blocks an outlet until it is resolved." },
    { name: "open_science_geo_unknown_order_announcements_total", type: "counter", series: series(announcements, "audience"),
      help: "Re-announcements of unknown GEO media orders, by audience: operator (the alert again), project_owner (the owner's inbox once the order is old)." },
    { name: "open_science_geo_unknown_order_rechecks_total", type: "counter", series: series(rechecks, "outcome"),
      help: "Automatic status re-checks of unknown GEO media orders with the vendor, by outcome." },
    { name: "open_science_knowledge_writeback_lease_total", type: "counter", series: series(lease, "outcome"),
      help: "The per-target lease a knowledge-page write-back and a compile share, by outcome: acquired, busy (the other side held it), released, expired_taken (a dead holder's lease taken over)." },
  ];
}
