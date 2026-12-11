/**
 * The time-outs of the control plane's calls to the runtime controller, each a configuration key with its reason (2026-12-11).
 *
 * They were literals in the client: 90 s here, 45 s there, and the default — 30 s in production — for the start of a runtime, which under
 * load took longer, so apply jobs failed on "runtime_controller_timeout". A call that does real work on the host (a container start with
 * its mount proofs, a render, a validation, a verification run) is given the time that work needs; an operator under load may lengthen it
 * (`OPEN_SCIENCE_RUNTIME_CONTROLLER_<NAME>_TIMEOUT_MS`) and the job that made the call retries on a timeout with a longer wait
 * (`productJobRetry.mjs`), so a slow host is a delay and not a failure.
 */
export const RUNTIME_CONTROLLER_CALL_TIMEOUTS = Object.freeze({
  start: { env: "OPEN_SCIENCE_RUNTIME_CONTROLLER_START_TIMEOUT_MS", defaultMs: 120_000, minMs: 10_000, maxMs: 600_000,
    reason: "container creation, up to three mount proofs (each up to OPEN_SCIENCE_RUNTIME_MOUNT_INSPECT_TIMEOUT_MS) and, when an optional mount cannot be proved, one more start without it" },
  compileObservation: { env: "OPEN_SCIENCE_RUNTIME_CONTROLLER_COMPILE_OBSERVATION_TIMEOUT_MS", defaultMs: 30_000, minMs: 1_000, maxMs: 300_000,
    reason: "reads the knowledge engine's compile state through the controller; a slow engine must not hold the control plane" },
  documentRender: { env: "OPEN_SCIENCE_RUNTIME_CONTROLLER_DOCUMENT_RENDER_TIMEOUT_MS", defaultMs: 210_000, minMs: 10_000, maxMs: 900_000,
    reason: "a document converted in a disposable container: the container's own limit plus its start" },
  skillValidate: { env: "OPEN_SCIENCE_RUNTIME_CONTROLLER_SKILL_VALIDATE_TIMEOUT_MS", defaultMs: 60_000, minMs: 5_000, maxMs: 600_000,
    reason: "a personal skill validated in a disposable container" },
  skillCancel: { env: "OPEN_SCIENCE_RUNTIME_CONTROLLER_SKILL_CANCEL_TIMEOUT_MS", defaultMs: 45_000, minMs: 5_000, maxMs: 300_000,
    reason: "stopping a validation and confirming nothing of it is left" },
  evolutionPrepare: { env: "OPEN_SCIENCE_RUNTIME_CONTROLLER_EVOLUTION_PREPARE_TIMEOUT_MS", defaultMs: 180_000, minMs: 10_000, maxMs: 900_000,
    reason: "installing a candidate's dependencies in its own container" },
  execVerify: { env: "OPEN_SCIENCE_RUNTIME_CONTROLLER_EXEC_VERIFY_TIMEOUT_MS", defaultMs: 75_000, minMs: 5_000, maxMs: 600_000,
    reason: "one verification command run in a candidate's container" },
  extensionTool: { env: "OPEN_SCIENCE_RUNTIME_CONTROLLER_EXTENSION_TOOL_TIMEOUT_MS", defaultMs: 45_000, minMs: 5_000, maxMs: 300_000,
    reason: "an isolated extension tool's call, and the cancel that joins it after a lost response" },
  sourceStorage: { env: "OPEN_SCIENCE_RUNTIME_CONTROLLER_SOURCE_STORAGE_TIMEOUT_MS", defaultMs: 90_000, minMs: 5_000, maxMs: 600_000,
    reason: "capturing or purging a conversation's sources, which copies files under the project" },
});

/**
 * The time-outs in force: each key's override, else its environment variable, else its default; a value outside its range is refused at start.
 * @param {Record<string, unknown>} [overrides] by key name @param {Record<string, string | undefined>} [env]
 * @returns {Record<keyof typeof RUNTIME_CONTROLLER_CALL_TIMEOUTS, number>}
 */
export function resolveRuntimeControllerCallTimeouts(overrides = {}, env = process.env) {
  /** @type {Record<string, number>} */
  const resolved = {};
  for (const [name, spec] of Object.entries(RUNTIME_CONTROLLER_CALL_TIMEOUTS)) {
    const value = Number(overrides?.[name] ?? env[spec.env] ?? spec.defaultMs);
    if (!Number.isSafeInteger(value) || value < spec.minMs || value > spec.maxMs) {
      throw new Error(`${spec.env} must be a whole number of milliseconds from ${spec.minMs} to ${spec.maxMs}.`);
    }
    resolved[name] = value;
  }
  return /** @type {any} */ (resolved);
}
