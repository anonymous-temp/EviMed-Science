/**
 * What a capability's own run record says about whether its analysis ran (D4-5 / D5-1, 2026-12-10; widened 2026-12-12).
 *
 * A capability that hands a package over writes a record of what its engine did, a JSON file its manifest declares with
 * `role: work` (`peer-review-run.json`, `mendelian-randomization-run.json`, `meta-analysis-run.json`, the statistics
 * `analysis-run.json` receipt, ...). The run's outcome used to read only whether the files were there: a peer review with no
 * manuscript (job never started, recommendation withheld) and a Mendelian randomization that failed at its data source (nothing
 * computed, 105 minutes) were both recorded as succeeded. The 2026-12-12 review found the detector still answered "no evidence"
 * for an engine that was `running`, `queued`, `cancelled` or `timeout` when the run ended, and that it read a `status` word in
 * any `work` JSON, including an input manifest or a request file that records no execution at all.
 *
 * This reads the record's machine fields, never its prose, and answers one of five states:
 *
 *   computed    the engine says it finished, or `results.computed === true`, or an execution receipt holds an attempt that exited 0
 *               and wrote its results;
 *   partial     something was computed and a field also says the job failed, stopped or is still going: there is an analysis to
 *               read, and it is not the whole of what was asked;
 *   not_run     a closed vocabulary of terminal tokens says nothing was analysed (`failed`, `not_started`, `no_input`,
 *               `missing_input`, `error`, `cancelled`, `aborted`, `timeout`, `timed_out`, `killed`, `skipped`, `rejected`,
 *               `not_computed`, and their `_`-suffixed forms such as `failed_at_source_resolution`), `engineStarted: false`,
 *               `results.computed === false`, or a receipt whose every attempt failed or wrote nothing;
 *   incomplete  the engine had not reached an end when the record was written (`running`, `queued`, `pending`, `in_progress`,
 *               `started`, `submitted`, `processing`, `waiting`): no result to read yet, which is never a success;
 *   unknown     an engine record that states none of these, or a file that is no engine record (`engineRecord: false`).
 *
 * Whether a JSON file is an engine record at all is decided by format, not by words: it is an object carrying one of the engine's
 * own fields (`terminalStatus`, `terminalState`, `jobStatus`, `jobId`, `engineStarted`, `results.computed`, an execution receipt's
 * `schemaVersion` + `executions`), or its file name is a run record's (`…run.json`, `…receipt.json`), which is the only case a bare
 * `status` is read. An input manifest with `status: "error"` is therefore not an analysis that failed.
 *
 * It is a label for the run, never a condition for delivering its files: the caller hands the files over either way and says why
 * the analysis did not run.
 */

/** The fields an engine record states its end in, most specific first. */
export const ENGINE_STATE_FIELDS = Object.freeze(["terminalStatus", "terminalState", "jobStatus", "status"]);

/** The states `engineRecordState` answers. */
export const ENGINE_RECORD_STATES = Object.freeze(/** @type {const} */ (["computed", "partial", "not_run", "incomplete", "unknown"]));

/** A machine status token that means the analysis did not happen. A format of the token, not a word list over prose. */
const NOT_RUN_TOKEN = /^(failed|failure|not_started|no_input|missing_input|error|errored|cancelled|canceled|aborted|timeout|timed_out|killed|skipped|rejected|not_computed|no_computation)(_[a-z0-9_]+)?$/;
/** A token that means the engine had not reached an end. */
const INCOMPLETE_TOKEN = /^(running|queued|pending|in_progress|started|submitted|processing|waiting)(_[a-z0-9_]+)?$/;
/** A token that means the engine finished with only part of its work. */
const PARTIAL_TOKEN = /^(partial|partially_completed|partially_computed|degraded|completed_with_errors)(_[a-z0-9_]+)?$/;
/** A token that means the engine finished. */
const DONE_TOKEN = /^(succeeded|success|successful|completed|complete|done|finished|ready|ready_with_warnings|computed|ok)(_[a-z0-9_]+)?$/;

/** A run record's file name: `peer-review-run.json`, `analysis-run.json`, `gene-expression-receipt.json`. Format, not meaning. */
const RUN_RECORD_NAME = /(?:^|[-_.])(?:run|receipt)\.json$/;

/** A code the ledger keeps (`sanitizeErrorCode`'s alphabet), or null. @param {unknown} value */
function codeOf(value) {
  if (typeof value !== "string") return null;
  const code = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : null;
}

/** @param {unknown} source @returns {Record<string, any> | null} */
function recordOf(source) {
  let record = source;
  if (typeof source === "string") {
    try { record = JSON.parse(source); } catch { return null; }
  }
  return record && typeof record === "object" && !Array.isArray(record) ? /** @type {Record<string, any>} */ (record) : null;
}

/** Whether a workspace path is named like a run record. @param {unknown} path */
export function isRunRecordPath(path) {
  return typeof path === "string" && RUN_RECORD_NAME.test(path.slice(path.lastIndexOf("/") + 1).toLowerCase());
}

/**
 * Review questions follow the topic skill's no-job contract. The exact receipt accounts for the
 * required file without claiming an engine result. No other workflow or ambiguous receipt opts out.
 * @param {string} capability @param {string} name @param {ReadonlyMap<string, string>} files
 */
export function topicJobOmitted(capability, name, files) {
  if (capability !== "research-topic-selection" || name !== "research-topic-run.json") return false;
  const matches = [...files].filter(([key]) => key === name || key.endsWith(`/${name}`));
  if (matches.length !== 1) return false;
  const record = recordOf(matches[0][1]);
  return record?.jobStarted === false && typeof record.reason === "string" && record.reason.trim().length > 0
    && Object.keys(record).length === 2;
}

/** Whether the object carries an execution receipt (`run_analysis.py`'s ledger). @param {Record<string, any>} rec */
function isReceipt(rec) {
  return rec.schemaVersion === 1 && Array.isArray(rec.executions);
}

/**
 * Whether an object is an engine record: it carries a field only an engine record has, or (`status` alone) it sits at a run
 * record's name. With no path given, a bare `status` is read as before (the caller vouches for the file).
 * @param {Record<string, any>} rec @param {string | null} path
 */
function isEngineRecord(rec, path) {
  if (["terminalStatus", "terminalState", "jobStatus"].some((field) => codeOf(rec[field]))) return true;
  if (typeof rec.engineStarted === "boolean") return true;
  if (typeof rec.results?.computed === "boolean") return true;
  if (Object.hasOwn(rec, "jobId") && (rec.jobId === null || typeof rec.jobId === "string")) return true;
  if (isReceipt(rec)) return true;
  return codeOf(rec.status) !== null && (path === null || isRunRecordPath(path));
}

/**
 * The receipt's own word: an attempt that exited 0 and observed its results written is a computation.
 * @param {Record<string, any>} rec
 * @returns {{ state: 'computed' | 'not_run', code: string | null }}
 */
function receiptState(rec) {
  const attempts = rec.executions.filter((/** @type {any} */ item) => item && typeof item === "object");
  if (attempts.length === 0) return { state: "not_run", code: "no_execution" };
  const wrote = attempts.some((/** @type {any} */ item) => item.exitCode === 0 && item.output?.observedWrite === true);
  if (wrote) return { state: "computed", code: null };
  const ran = attempts.some((/** @type {any} */ item) => item.exitCode === 0);
  return { state: "not_run", code: ran ? "no_results_written" : "execution_failed" };
}

/**
 * @param {unknown} source the record's JSON text, or the parsed object
 * @param {{ path?: string | null }} [options] the record's workspace path, when known: a bare `status` is read only at a run record's name
 * @returns {{ engineRecord: boolean, state: typeof ENGINE_RECORD_STATES[number], code: string | null }}
 */
export function engineRecordState(source, { path = null } = {}) {
  const rec = recordOf(source);
  if (!rec || !isEngineRecord(rec, path)) return { engineRecord: false, state: "unknown", code: null };
  const computed = rec.results?.computed === true;
  const tokens = ENGINE_STATE_FIELDS.map((field) => codeOf(rec[field])).filter((token) => token !== null);
  // The most specific token that names a cause wins over a bare `failed`.
  const pickToken = (/** @type {RegExp} */ pattern) => {
    const found = tokens.filter((token) => pattern.test(token));
    return found.find((token) => token.includes("_")) ?? found[0] ?? null;
  };
  const notRun = pickToken(NOT_RUN_TOKEN);
  const incomplete = pickToken(INCOMPLETE_TOKEN);
  const partial = pickToken(PARTIAL_TOKEN);
  if (computed) {
    // Something was computed: whatever else the record says, there is an analysis to read — the whole of it only when nothing
    // says the job failed, stopped or is still going.
    const short = notRun ?? incomplete ?? partial;
    return { engineRecord: true, state: short ? "partial" : "computed", code: short };
  }
  if (notRun) return { engineRecord: true, state: "not_run", code: notRun };
  if (rec.engineStarted === false) return { engineRecord: true, state: "not_run", code: "engine_not_started" };
  if (rec.results?.computed === false) return { engineRecord: true, state: "not_run", code: "not_computed" };
  if (incomplete) return { engineRecord: true, state: "incomplete", code: `incomplete_${incomplete}`.slice(0, 64) };
  if (isReceipt(rec)) {
    const receipt = receiptState(rec);
    return { engineRecord: true, ...receipt };
  }
  if (partial) return { engineRecord: true, state: "partial", code: partial };
  if (pickToken(DONE_TOKEN)) return { engineRecord: true, state: "computed", code: null };
  return { engineRecord: true, state: "unknown", code: null };
}

/**
 * @param {unknown} source the record's JSON text, or the parsed object
 * @returns {{ code: string } | null} the engine's own code when the record says nothing was analysed or the engine had not
 *   finished; null when it says something was, says nothing about it, or cannot be read (an unreadable record is no evidence
 *   either way — null is inconclusive, never "it ran").
 */
export function engineRecordNotRun(source) {
  const found = engineRecordState(source);
  return (found.state === "not_run" || found.state === "incomplete") && found.code ? { code: found.code } : null;
}

/**
 * Every engine record among the `role: work` JSON outputs of a capability, read from the files a run wrote.
 * @param {ReadonlyArray<{ path: string, role?: string }>} outputs the capability's declared outputs
 * @param {ReadonlyMap<string, string>} files path -> text of the outputs the run wrote (a key may carry a deliverable prefix)
 * @returns {{ path: string, state: typeof ENGINE_RECORD_STATES[number], code: string | null }[]}
 */
export function engineRunRecords(outputs, files) {
  /** @type {{ path: string, state: typeof ENGINE_RECORD_STATES[number], code: string | null }[]} */
  const found = [];
  const declared = outputs.filter((output) => output?.role === "work" && typeof output.path === "string" && output.path.endsWith(".json"));
  for (const [key, text] of files) {
    if (typeof text !== "string") continue;
    const output = declared.find((item) => key === item.path || key.endsWith(`/${item.path}`));
    if (!output) continue;
    const state = engineRecordState(text, { path: output.path });
    if (state.engineRecord) found.push({ path: key, state: state.state, code: state.code });
  }
  return found;
}

/** How bad each state is for the run, worst first: one record that did not run outweighs one that did. */
const SEVERITY = Object.freeze({ not_run: 4, incomplete: 3, partial: 2, computed: 1, unknown: 0 });

/**
 * The run's engine state across all its records: the worst state any record states, with that record's path and code.
 * @param {ReadonlyArray<{ path: string, state: typeof ENGINE_RECORD_STATES[number], code: string | null }>} records
 * @returns {{ path: string, state: typeof ENGINE_RECORD_STATES[number], code: string | null } | null} null when no engine record was read
 */
export function worstEngineRecord(records) {
  let worst = null;
  for (const record of records) {
    if (!worst || SEVERITY[record.state] > SEVERITY[worst.state]) worst = record;
  }
  return worst;
}

/**
 * The first record among the `role: work` JSON outputs that says the analysis did not run or had not finished.
 * @param {ReadonlyArray<{ path: string, role?: string }>} outputs the capability's declared outputs
 * @param {ReadonlyMap<string, string>} files path -> text of the outputs the run wrote
 * @returns {{ path: string, code: string } | null}
 */
export function engineRunNotRun(outputs, files) {
  for (const record of engineRunRecords(outputs, files)) {
    if ((record.state === "not_run" || record.state === "incomplete") && record.code) return { path: record.path, code: record.code };
  }
  return null;
}
