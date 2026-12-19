/**
 * Shared offline benchmark & RSI paid-dispatch guard (AGENTS.md Data and learning).
 *
 * Enforces three invariants in code, never prose:
 *  1. Shared benchmark spend ceiling: spent + reserved + request <= CNY 3,000.
 *  2. Account balance stop floor: known finite balance >= CNY 200 before and after request.
 *  3. Restricted weekday UTC peak windows: Mon-Fri 01:00-04:00 and 06:00-10:00 UTC blocked
 *     unless an explicit, non-expired, logged owner override is supplied.
 *
 * Every unknown, NaN, infinite, negative or malformed value fails closed.
 * Pure module (zero node:fs imports) so @evimed/domain stays browser/sandbox-safe.
 * Line-for-line Python mirror: evals/paper-gold/rsi_budget_guard.py (parity vectors in
 * evals/paper-gold/rsi-budget-vectors.json).
 *
 * @module @evimed/domain/rsiBudgetGuard
 */
import { PEAK_WINDOWS_UTC, isPeak } from './metering.mjs'

export const RSI_SHARED_BENCHMARK_CEILING_CNY = 3000
export const RSI_BALANCE_STOP_FLOOR_CNY = 200
export const RSI_RESTRICTED_UTC_WINDOWS = PEAK_WINDOWS_UTC

const UNITS_PER_CNY = 100_000_000
const ISO_EXPLICIT_TZ = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

/** @param {unknown} value @returns {value is number} */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** @param {unknown} value @returns {Date | null} */
export function parseGuardInstant(value) {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null
  }
  if (typeof value === 'string' && ISO_EXPLICIT_TZ.test(value)) {
    const ms = Date.parse(value)
    return Number.isFinite(ms) ? new Date(ms) : null
  }
  return null
}

/**
 * Whether an instant falls inside the restricted weekday UTC peak windows
 * (Mon-Fri 01:00-04:00 and 06:00-10:00 UTC). Returns null if the instant is invalid.
 * @param {Date | string} at
 * @returns {boolean | null}
 */
export function isRestrictedUtcWindow(at) {
  const date = parseGuardInstant(at)
  if (!date) return null
  return isPeak(date)
}

/**
 * Validate an explicit owner peak-window override.
 * Never defaults to active; requires a non-empty reason and non-expired ISO window.
 * @param {any} override
 * @param {Date} at
 * @returns {boolean}
 */
function validPeakOverride(override, at) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) return false
  if (typeof override.reason !== 'string' || !override.reason.trim() || override.reason.length > 500) return false
  const authorizedAt = parseGuardInstant(override.authorizedAt)
  const expiresAt = parseGuardInstant(override.expiresAt)
  if (!authorizedAt || !expiresAt) return false
  const nowMs = at.getTime()
  return authorizedAt.getTime() <= nowMs && nowMs < expiresAt.getTime()
}

/**
 * Convert a non-negative CNY amount to exact 1e-8 integer units, rounding up so
 * floating-point arithmetic never under-counts spend.
 * @param {number} value
 * @returns {number | null}
 */
function ceilUnits(value) {
  if (!isFiniteNumber(value) || value < 0 || value > 100_000_000) return null
  const units = Math.ceil(value * UNITS_PER_CNY)
  return Number.isSafeInteger(units) ? units : null
}

/**
 * Convert a CNY limit to exact 1e-8 integer units, rounding down so limits are never loosened.
 * @param {number} value
 * @returns {number | null}
 */
function floorUnits(value) {
  if (!isFiniteNumber(value) || value < 0 || value > 100_000_000) return null
  const units = Math.floor(value * UNITS_PER_CNY)
  return Number.isSafeInteger(units) ? units : null
}

/**
 * Parse a JSONL spend ledger fail-closed. Any torn/unparseable line or entry with a
 * missing/non-finite/negative costCny invalidates the ledger rather than silently
 * dropping prior spend to zero.
 * @param {string} text
 * @returns {{ ok: boolean, code: string | null, recordedCny: number | null, entries: any[], corruptLines: number[] }}
 */
export function parseSpendLedgerText(text) {
  if (typeof text !== 'string') {
    return { ok: false, code: 'campaign_spend_ledger_corrupt', recordedCny: null, entries: [], corruptLines: [1] }
  }
  const lines = text.split('\n')
  /** @type {any[]} */
  const entries = []
  /** @type {number[]} */
  const corruptLines = []
  let totalUnits = 0
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]
    if (!raw.trim()) continue
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      corruptLines.push(index + 1)
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      corruptLines.push(index + 1)
      continue
    }
    const costUnits = ceilUnits(parsed.costCny)
    if (costUnits === null) {
      corruptLines.push(index + 1)
      continue
    }
    totalUnits += costUnits
    if (!Number.isSafeInteger(totalUnits)) {
      corruptLines.push(index + 1)
      continue
    }
    entries.push(parsed)
  }
  if (corruptLines.length > 0) {
    return { ok: false, code: 'campaign_spend_ledger_corrupt', recordedCny: null, entries: [], corruptLines }
  }
  return {
    ok: true,
    code: null,
    recordedCny: Math.round((totalUnits / UNITS_PER_CNY) * 1e8) / 1e8,
    entries,
    corruptLines: [],
  }
}

/**
 * Fail-closed admission check for any paid offline RSI or benchmark dispatch.
 * @param {{
 *   spentCny: number,
 *   reservedCny?: number,
 *   requestCny: number,
 *   balanceCny: number | null | undefined,
 *   ceilingCny?: number,
 *   balanceFloorCny?: number,
 *   at: Date | string,
 *   allowPeakOverride?: { reason: string, authorizedAt: string | Date, expiresAt: string | Date } | null,
 * }} input
 * @returns {{
 *   allowed: boolean,
 *   code: string | null,
 *   remainingCeilingCny: number | null,
 *   projectedBalanceCny: number | null,
 *   peakOverrideActive: boolean,
 * }}
 */
export function checkRsiPaidDispatch(input) {
  const deny = (/** @type {string} */ code) => ({
    allowed: false,
    code,
    remainingCeilingCny: null,
    projectedBalanceCny: null,
    peakOverrideActive: false,
  })
  if (!input || typeof input !== 'object' || Array.isArray(input)) return deny('campaign_budget_unknown')
  const {
    spentCny,
    reservedCny = 0,
    requestCny,
    balanceCny,
    ceilingCny = RSI_SHARED_BENCHMARK_CEILING_CNY,
    balanceFloorCny = RSI_BALANCE_STOP_FLOOR_CNY,
    at,
    allowPeakOverride = null,
  } = input

  const instant = parseGuardInstant(at)
  if (!instant) return deny('campaign_time_invalid')

  const spentUnits = ceilUnits(spentCny)
  const reservedUnits = ceilUnits(reservedCny)
  const requestUnits = ceilUnits(requestCny)
  const ceilingUnits = floorUnits(ceilingCny)
  const floorValUnits = ceilUnits(balanceFloorCny)

  if (
    spentUnits === null
    || reservedUnits === null
    || requestUnits === null
    || ceilingUnits === null
    || floorValUnits === null
    || ceilingCny <= 0
    || ceilingCny > RSI_SHARED_BENCHMARK_CEILING_CNY
    || balanceFloorCny < RSI_BALANCE_STOP_FLOOR_CNY
  ) {
    return deny('campaign_budget_unknown')
  }

  let peakOverrideActive = false
  if (isPeak(instant)) {
    if (!validPeakOverride(allowPeakOverride, instant)) return deny('campaign_restricted_utc_window')
    peakOverrideActive = true
  }

  if (!isFiniteNumber(balanceCny)) return deny('campaign_balance_unknown')
  const balanceUnits = floorUnits(balanceCny)
  if (balanceUnits === null) return deny('campaign_balance_below_floor')
  if (balanceUnits < floorValUnits || balanceUnits - requestUnits < floorValUnits) {
    return deny('campaign_balance_below_floor')
  }

  const projectedSpentUnits = spentUnits + reservedUnits + requestUnits
  if (!Number.isSafeInteger(projectedSpentUnits) || projectedSpentUnits > ceilingUnits) {
    return deny('campaign_shared_ceiling_exceeded')
  }

  return {
    allowed: true,
    code: null,
    remainingCeilingCny: Math.round(((ceilingUnits - projectedSpentUnits) / UNITS_PER_CNY) * 1e8) / 1e8,
    projectedBalanceCny: Math.round(((balanceUnits - requestUnits) / UNITS_PER_CNY) * 1e8) / 1e8,
    peakOverrideActive,
  }
}

/**
 * Assert that a paid offline RSI/benchmark dispatch is permitted; throws an Error whose
 * `.message` and `.code` are the closed refusal code.
 * @param {Parameters<typeof checkRsiPaidDispatch>[0]} input
 */
export function assertRsiPaidDispatchAllowed(input) {
  const verdict = checkRsiPaidDispatch(input)
  if (!verdict.allowed) {
    const error = Object.assign(new Error(verdict.code ?? 'campaign_budget_unknown'), { code: verdict.code ?? 'campaign_budget_unknown' })
    throw error
  }
  return verdict
}
