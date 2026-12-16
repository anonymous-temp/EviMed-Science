/**
 * Failures the code isolates on purpose, counted (2026-12-11, the reliability audit E2 D3).
 *
 * Sixty-odd catch sites said `// isolated: evimed_<name>_total` — a failure that must not stop the operation around it, and the
 * counter an operator would watch for it. None of those counters existed: the comment read like observability and a dashboard
 * showed absence, which reads as zero. `noteIsolatedFailure` is the one thing such a site calls now. It counts by name in a
 * process-local table that `/api/ops/metrics` exports (one counter family per name, every family present at zero from the start so
 * the first failure is an increase `increase()` can see), and it writes one line to the process's error stream the first time a
 * name is met, so the log says that it happens without one line per occurrence. It never throws: telling must not fail the
 * operation that was being protected.
 *
 * The same small table carries the other process counters this round added (`defineProcessCounter`): the event pump's restarts
 * and the database's lock and statement time-outs by call site.
 *
 * Names are a closed list (`ISOLATED_FAILURE_METRICS`); `isolatedFailureSites.test.mjs` scans the source and fails when a site
 * names a counter the list does not carry. A name not on the list is still counted, under
 * `open_science_isolated_failures_unregistered_total{name}`, never dropped.
 */

/** @typedef {{ help: string, labelNames: readonly string[], values: Map<string, number> }} ProcessCounter */

/** @type {Map<string, ProcessCounter>} */
const counters = new Map();
/** How many distinct label sets one counter keeps before the rest are counted under `other`: a bound on the series count. */
const MAX_SERIES_PER_COUNTER = 64;

/**
 * Register a process counter. Idempotent for the same name; the help text of the first registration stands.
 * @param {string} name @param {string} help @param {readonly string[]} [labelNames]
 */
export function defineProcessCounter(name, help, labelNames = []) {
  if (!counters.has(name)) counters.set(name, { help, labelNames: [...labelNames], values: new Map() });
  return name;
}

/** @param {Record<string, unknown>} labels @param {readonly string[]} labelNames */
function seriesKey(labels, labelNames) {
  return JSON.stringify(labelNames.map((label) => {
    const value = labels?.[label];
    return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,79}$/.test(value) ? value : value == null ? "" : "other";
  }));
}

/**
 * Add to a registered counter. Never throws; an unregistered name is ignored here (the isolated-failure path registers its own).
 * @param {string} name @param {Record<string, unknown>} [labels] @param {number} [by]
 */
export function incrementProcessCounter(name, labels = {}, by = 1) {
  try {
    const counter = counters.get(name);
    if (!counter) return;
    let key = seriesKey(labels, counter.labelNames);
    if (!counter.values.has(key) && counter.values.size >= MAX_SERIES_PER_COUNTER) key = JSON.stringify(counter.labelNames.map(() => "other"));
    counter.values.set(key, (counter.values.get(key) ?? 0) + by);
  } catch { /* counting is best-effort */ }
}

/** @param {string} name @param {Record<string, unknown>} [labels] */
export function processCounterValue(name, labels = {}) {
  const counter = counters.get(name);
  if (!counter) return 0;
  return counter.values.get(seriesKey(labels, counter.labelNames)) ?? 0;
}

/**
 * Every registered counter as a Prometheus family: `{ name, help, type, samples }`, the shape `addMetric` takes. A counter with
 * no labels and nothing counted is exported at 0; one with labels exports the series it has.
 * @returns {Array<{ name: string, help: string, type: "counter", samples: Array<{ value: number, labels?: Record<string, string> }> }>}
 */
export function processCounterFamilies() {
  return [...counters].map(([name, counter]) => {
    const samples = [...counter.values].map(([key, value]) => {
      const parts = /** @type {string[]} */ (JSON.parse(key));
      return { value, labels: Object.fromEntries(counter.labelNames.map((label, index) => [label, parts[index] ?? ""])) };
    });
    if (!samples.length && counter.labelNames.length === 0) samples.push({ value: 0, labels: {} });
    return { name, help: counter.help, type: /** @type {const} */ ("counter"), samples };
  });
}

/**
 * The counters the isolated sites name, with what each counts. Names are the ones the code already carried in its comments, so an
 * operator who read a comment finds the series under the same name.
 */
export const ISOLATED_FAILURE_METRICS = Object.freeze({
  evimed_mock_kernel_write_failures_total: "The test kernel's writes to a watcher that failed (development runtime only).",
  evimed_run_state_listener_failures_total: "Run state listeners that threw while a run's state was published.",
  evimed_run_phase_projection_failures_total: "Run phase projections that could not be computed for a state event.",
  evimed_run_question_backfill_failures_total: "Runs whose first question could not be backfilled from the transcript.",
  evimed_agent_run_learning_write_failed_total: "Learning evidence of a finished run that could not be written.",
  evimed_run_brief_remove_failures_total: "Stale run briefs that could not be removed.",
  evimed_run_tool_failure_read_failures_total: "Runs whose tool-failure notices could not be read.",
  evimed_run_projection_unreadable_total: "Run projections that could not be read when a run settled.",
  evimed_run_projection_publish_failures_total: "Run projection listeners that threw.",
  evimed_run_deliverable_publish_failures_total: "Run deliverable listeners that threw.",
  evimed_run_progress_publish_failures_total: "Run progress publications that failed.",
  evimed_agent_run_dispatch_settlement_failures_total: "Background dispatch failures handed to the monitor after settlement failed.",
  evimed_agent_run_close_all_failures_total: "Projects whose runs could not be closed during shutdown.",
  open_science_attendance_receipt_write_failures_total: "Attended-turn receipts that could not be written (the turn reads as unattended).",
  evimed_usage_late_attribution_failures_total: "Late model-usage attributions that failed.",
  evimed_runtime_start_hook_failures_total: "Runtime start hooks that threw.",
  evimed_runtime_mirror_write_failures_total: "Runtime mirror writes that failed.",
  evimed_run_context_write_failures_total: "Run context files that could not be written into the runtime.",
  evimed_capsule_profile_write_failures_total: "Capsule profile files that could not be written into the runtime.",
  evimed_run_memory_write_failures_total: "Run memory files that could not be written into the runtime.",
  evimed_run_brief_index_write_failures_total: "Run brief index files that could not be written into the runtime.",
  evimed_session_release_failures_total: "Kernel sessions that could not be released.",
  evimed_session_binding_write_failures_total: "Session bindings that could not be written.",
  evimed_runtime_stopping_notify_failures_total: "Runtime stop notifications that failed.",
  evimed_runtime_pid_sample_failures_total: "Runtime process-count samples that could not be read.",
  evimed_im_events_total: "Messaging-channel hooks that failed, by kind.",
  evimed_learning_integrate_enqueue_failed_total: "Learned-method integrations that could not be queued (the hourly pass consolidates them).",
  evimed_run_title_record_failures_total: "Kernel conversation titles that could not be recorded on their run.",
  evimed_project_instructions_runtime_sync_failures_total: "Saved project instructions that could not be written into a running runtime's home; the next bootstrap writes them.",
  evimed_run_transcript_prune_failed_total: "Run transcript prunes that failed.",
  evimed_runtime_mux_decode_failures_total: "Kernel mux frames that could not be decoded.",
  evimed_runtime_event_pump_fatal_total: "Event pump loops that exited unexpectedly (the supervisor restarts them).",
  evimed_runtime_event_pump_reconnect_total: "Event pump connections that dropped or were refused and are being reconnected.",
  evimed_runtime_session_follow_failures_total: "Kernel session follow streams that failed.",
  evimed_runtime_child_mode_unresolved_total: "Sub-agent sessions whose address mode could not be resolved.",
  evimed_runtime_session_adoption_failed_total: "Kernel sessions whose adoption into the run ledger failed.",
  evimed_runtime_interaction_unrouted_total: "Kernel questions that no run owned (declined back to the kernel).",
  evimed_runtime_interaction_decline_failures_total: "Declines of kernel questions that could not be sent.",
  evimed_runtime_event_pump_unrouted_total: "Kernel events no run owned.",
  evimed_runtime_event_pump_progress_feed_failures_total: "Run progress feeds from the event pump that threw.",
  evimed_runtime_event_pump_compaction_record_failed_total: "Kernel compactions that could not be recorded.",
  evimed_run_stream_write_failures_total: "Run event stream writes to a browser that failed.",
  evimed_run_stream_heartbeat_failures_total: "Run event stream heartbeats that failed.",
  evimed_run_research_outcome_failures_total: "Finished runs whose research outcome or first usable file time could not be recorded.",
  evimed_runtime_event_pump_adoption_sweep_fatal_total: "Event pump adoption sweeps that exited unexpectedly (the supervisor restarts them).",
});

const UNREGISTERED = defineProcessCounter("open_science_isolated_failures_unregistered_total",
  "Isolated failures counted under a name the registry does not carry, by name.", ["name"]);
for (const [name, help] of Object.entries(ISOLATED_FAILURE_METRICS)) defineProcessCounter(name, help, name === "evimed_im_events_total" ? ["kind"] : []);

/** Names whose first occurrence was already written to the log in this process. @type {Set<string>} */
const told = new Set();

/**
 * Count one isolated failure and say so once. Never throws.
 * @param {string} name a key of `ISOLATED_FAILURE_METRICS`
 * @param {unknown} [error] what was caught, if anything (only its code or name reaches the log)
 * @param {Record<string, string | number | boolean | null | undefined>} [context] small identifiers for the first log line; labels
 *   for a counter that has them (`kind`)
 */
export function noteIsolatedFailure(name, error = undefined, context = {}) {
  try {
    if (counters.has(name) && name !== UNREGISTERED) incrementProcessCounter(name, context);
    else incrementProcessCounter(UNREGISTERED, { name });
    if (told.has(name)) return;
    told.add(name);
    const cause = /** @type {any} */ (error);
    const code = typeof cause?.code === "string" ? cause.code : typeof cause?.name === "string" ? cause.name : error === undefined ? "none" : typeof error;
    const detail = Object.entries(context ?? {}).filter(([, value]) => value != null && String(value).length <= 120)
      .map(([key, value]) => `${key}=${String(value).replace(/\s+/g, "_")}`).join(" ");
    process.stderr.write(`isolated failure: ${name} code=${code}${detail ? ` ${detail}` : ""} (first in this process; later ones are counted only)\n`);
  } catch { /* telling is best-effort */ }
}
