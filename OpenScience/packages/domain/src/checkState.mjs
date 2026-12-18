/**
 * Shared four-state check vocabulary (Wave 2 — L2 / V2 anti-vacuous-truth).
 *
 * Distinguishes an actual clean check from empty data, an unchecked run, and an
 * unavailable checker. A `checked_clean` verdict without a positive scope (such
 * as `checkedCount > 0` or an explicit non-empty scope) is never presented as
 * clean: it degrades to `unchecked`.
 *
 * Pure and browser-safe; one implementation shared by the control plane, frame
 * panels, and web UI.
 *
 * @module @evimed/domain/checkState
 */

export const CHECK_STATES = Object.freeze(/** @type {const} */ ({
  CHECKED_CLEAN: "checked_clean",
  EMPTY: "empty",
  UNCHECKED: "unchecked",
  UNAVAILABLE: "unavailable",
}));

/** @typedef {typeof CHECK_STATES[keyof typeof CHECK_STATES]} CheckState */

export const CHECK_STATE_VALUES = Object.freeze(/** @type {readonly CheckState[]} */ ([
  CHECK_STATES.CHECKED_CLEAN,
  CHECK_STATES.EMPTY,
  CHECK_STATES.UNCHECKED,
  CHECK_STATES.UNAVAILABLE,
]));

/**
 * Normalize a check state, refusing vacuous `checked_clean` verdicts when no
 * items were checked or no positive scope is given.
 *
 * @param {unknown} state
 * @param {{ checkedCount?: number | null, scope?: string | null }} [options]
 * @returns {CheckState}
 */
export function normalizeCheckState(state, options = {}) {
  const raw = typeof state === "string" ? state.trim() : "";
  if (raw === CHECK_STATES.EMPTY) return CHECK_STATES.EMPTY;
  if (raw === CHECK_STATES.UNAVAILABLE) return CHECK_STATES.UNAVAILABLE;
  if (raw === CHECK_STATES.UNCHECKED) return CHECK_STATES.UNCHECKED;
  if (raw === CHECK_STATES.CHECKED_CLEAN) {
    const count = options?.checkedCount;
    const scope = typeof options?.scope === "string" ? options.scope.trim() : "";
    const hasCount = typeof count === "number" && Number.isFinite(count);
    if (hasCount && count <= 0) return CHECK_STATES.UNCHECKED;
    if (!hasCount && !scope) return CHECK_STATES.UNCHECKED;
    return CHECK_STATES.CHECKED_CLEAN;
  }
  return CHECK_STATES.UNCHECKED;
}

/**
 * Human-readable Simplified Chinese label and optional detail for a check state.
 * Never presents a zero-scope or zero-count check as clean.
 *
 * @param {unknown} state
 * @param {{ checkedCount?: number | null, scope?: string | null, reason?: string | null, nextAction?: string | null, retryable?: boolean, staleAt?: string | null }} [options]
 * @returns {{ state: CheckState, label: string, detail: string | null }}
 */
export function checkStateWords(state, options = {}) {
  const resolved = normalizeCheckState(state, options);
  const count = typeof options?.checkedCount === "number" && Number.isFinite(options.checkedCount) && options.checkedCount > 0
    ? Math.trunc(options.checkedCount)
    : null;
  const scope = typeof options?.scope === "string" ? options.scope.trim() : "";
  const reason = typeof options?.reason === "string" ? options.reason.trim() : "";
  const nextAction = typeof options?.nextAction === "string" ? options.nextAction.trim() : "";
  const staleAt = typeof options?.staleAt === "string" ? options.staleAt.trim() : "";

  if (resolved === CHECK_STATES.CHECKED_CLEAN) {
    const scopePart = count !== null ? `共 ${count} 条` : scope;
    return {
      state: resolved,
      label: scopePart ? `已检查，未发现问题（${scopePart}）` : "已检查，未发现问题",
      detail: scope && count !== null ? scope : null,
    };
  }
  if (resolved === CHECK_STATES.EMPTY) {
    const parts = [reason, nextAction].filter(Boolean);
    return {
      state: resolved,
      label: "暂无数据",
      detail: parts.length ? parts.join("；") : null,
    };
  }
  if (resolved === CHECK_STATES.UNAVAILABLE) {
    const parts = [
      reason,
      staleAt ? `上次结果：${staleAt}` : "",
      options?.retryable === false ? "" : (nextAction || "可重试"),
    ].filter(Boolean);
    return {
      state: resolved,
      label: "服务暂不可用",
      detail: parts.length ? parts.join("；") : null,
    };
  }
  const parts = [reason, nextAction].filter(Boolean);
  return {
    state: CHECK_STATES.UNCHECKED,
    label: "未检查",
    detail: parts.length ? parts.join("；") : null,
  };
}

/**
 * Single-line Simplified Chinese label for a check state.
 *
 * @param {unknown} state
 * @param {{ checkedCount?: number | null, scope?: string | null, reason?: string | null, nextAction?: string | null, retryable?: boolean, staleAt?: string | null }} [options]
 * @returns {string}
 */
export function formatCheckStateLabel(state, options = {}) {
  return checkStateWords(state, options).label;
}
