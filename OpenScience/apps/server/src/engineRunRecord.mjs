/**
 * What a capability's own run record says about whether its analysis ran (D4-5 / D5-1, 2026-12-10).
 *
 * A capability that hands a package over writes a record of what its engine did, a JSON file its manifest declares with
 * `role: work` (`peer-review-run.json`, `mendelian-randomization-run.json`, `meta-analysis-run.json`, ...). The run's outcome used
 * to read only whether the files were there: a peer review with no manuscript (job never started, recommendation withheld) and a
 * Mendelian randomization that failed at its data source (nothing computed, 105 minutes) were both recorded as succeeded.
 *
 * This reads the record's machine fields, never its prose: a closed vocabulary of status tokens (`failed`, `not_started`, `no_input`, `error`
 * and their `_`-suffixed forms such as `failed_at_source_resolution` and `not_started_missing_input`) in the fields the engines
 * write them to, the engine's own `engineStarted: false`, and `results.computed`. It is a label for the run, never a condition
 * for delivering its files: the caller hands the files over either way and says why the analysis did not run.
 */

/** The fields an engine record states its end in, most specific first. */
export const ENGINE_STATE_FIELDS = Object.freeze(["terminalStatus", "terminalState", "jobStatus", "status"]);

/** A machine status token that means the analysis did not happen. A format of the token, not a word list over prose. */
const NOT_RUN_TOKEN = /^(failed|not_started|no_input|error)(_[a-z0-9_]+)?$/;

/** A code the ledger keeps (`sanitizeErrorCode`'s alphabet), or null. @param {unknown} value */
function codeOf(value) {
  if (typeof value !== "string") return null;
  const code = value.trim().toLowerCase();
  return /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : null;
}

/**
 * @param {unknown} source the record's JSON text, or the parsed object
 * @returns {{ code: string } | null} the engine's own code when the record says nothing was analysed; null when it says something
 *   was, says nothing about it, or cannot be read (an unreadable record is no evidence either way).
 */
export function engineRecordNotRun(source) {
  let record = source;
  if (typeof source === "string") {
    try { record = JSON.parse(source); } catch { return null; }
  }
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  const rec = /** @type {Record<string, any>} */ (record);
  // Something was computed: whatever else the record says, there is an analysis to read.
  if (rec.results?.computed === true) return null;
  for (const field of ENGINE_STATE_FIELDS) {
    const token = codeOf(rec[field]);
    if (token && NOT_RUN_TOKEN.test(token)) {
      // The most specific token that names a cause wins over a bare `failed`.
      const specific = ENGINE_STATE_FIELDS.map((name) => codeOf(rec[name])).find((value) => value && NOT_RUN_TOKEN.test(value) && value.includes("_"));
      return { code: specific ?? token };
    }
  }
  if (rec.engineStarted === false) return { code: "engine_not_started" };
  if (rec.results?.computed === false) return { code: "not_computed" };
  return null;
}

/**
 * The first not-run record among the `role: work` JSON outputs of a capability, read from the files a run wrote.
 * @param {ReadonlyArray<{ path: string, role?: string }>} outputs the capability's declared outputs
 * @param {ReadonlyMap<string, string>} files path -> text of the outputs the run wrote
 * @returns {{ path: string, code: string } | null}
 */
export function engineRunNotRun(outputs, files) {
  for (const output of outputs) {
    if (output.role !== "work" || !output.path.endsWith(".json")) continue;
    const text = files.get(output.path);
    if (typeof text !== "string") continue;
    const found = engineRecordNotRun(text);
    if (found) return { path: output.path, code: found.code };
  }
  return null;
}
