"""Python mirror of packages/domain/src/rsiBudgetGuard.mjs.

Enforces the same fail-closed shared benchmark ceiling (CNY 3,000), balance stop floor
(CNY 200), weekday UTC peak windows (Mon-Fri 01:00-04:00 and 06:00-10:00 UTC), and
corrupt/torn spend-ledger refusal. Cross-language parity is verified against
rsi-budget-vectors.json by rsiBudgetGuard.test.mjs.
"""
from __future__ import annotations

from datetime import datetime, timezone
import json
import math
import re
import sys

RSI_SHARED_BENCHMARK_CEILING_CNY = 3000
RSI_BALANCE_STOP_FLOOR_CNY = 200
PEAK_WINDOWS_UTC = ((1, 4), (6, 10))
UNITS_PER_CNY = 100_000_000
MAX_SAFE_INT = (1 << 53) - 1
ISO_EXPLICIT_TZ = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$"
)


def _is_finite_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def parse_guard_instant(value) -> datetime | None:
    if isinstance(value, datetime):
        if value.tzinfo is None or value.utcoffset() is None:
            return None
        return value.astimezone(timezone.utc)
    if isinstance(value, str) and ISO_EXPLICIT_TZ.fullmatch(value):
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
        if parsed.tzinfo is None or parsed.utcoffset() is None:
            return None
        return parsed.astimezone(timezone.utc)
    return None


def is_restricted_utc_window(at) -> bool | None:
    instant = parse_guard_instant(at)
    if instant is None:
        return None
    if instant.weekday() >= 5:
        return False
    return any(start <= instant.hour < end for start, end in PEAK_WINDOWS_UTC)


def dispatch_allowed(now, *, override=None) -> bool:
    """Convenience helper matching evals/research-knowledge/blind/run_cases.py semantics."""
    instant = parse_guard_instant(now)
    if instant is None:
        return False
    restricted = is_restricted_utc_window(instant)
    if not restricted:
        return True
    return _valid_peak_override(override, instant)


def _valid_peak_override(override, at: datetime) -> bool:
    if not isinstance(override, dict):
        return False
    reason = override.get("reason")
    if not isinstance(reason, str) or not reason.strip() or len(reason) > 500:
        return False
    authorized_at = parse_guard_instant(override.get("authorizedAt"))
    expires_at = parse_guard_instant(override.get("expiresAt"))
    if authorized_at is None or expires_at is None:
        return False
    return authorized_at <= at < expires_at


def _ceil_units(value) -> int | None:
    if not _is_finite_number(value) or value < 0 or value > 100_000_000:
        return None
    units = math.ceil(float(value) * UNITS_PER_CNY)
    return units if 0 <= units <= MAX_SAFE_INT else None


def _floor_units(value) -> int | None:
    if not _is_finite_number(value) or value < 0 or value > 100_000_000:
        return None
    units = math.floor(float(value) * UNITS_PER_CNY)
    return units if 0 <= units <= MAX_SAFE_INT else None


def parse_spend_ledger_text(text) -> dict:
    if not isinstance(text, str):
        return {"ok": False, "code": "campaign_spend_ledger_corrupt", "recordedCny": None, "entries": [], "corruptLines": [1]}
    entries = []
    corrupt_lines = []
    total_units = 0
    for index, raw in enumerate(text.split("\n"), start=1):
        if not raw.strip():
            continue
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            corrupt_lines.append(index)
            continue
        if not isinstance(parsed, dict):
            corrupt_lines.append(index)
            continue
        cost_units = _ceil_units(parsed.get("costCny"))
        if cost_units is None:
            corrupt_lines.append(index)
            continue
        total_units += cost_units
        if total_units > MAX_SAFE_INT:
            corrupt_lines.append(index)
            continue
        entries.append(parsed)
    if corrupt_lines:
        return {"ok": False, "code": "campaign_spend_ledger_corrupt", "recordedCny": None, "entries": [], "corruptLines": corrupt_lines}
    return {
        "ok": True,
        "code": None,
        "recordedCny": round((total_units / UNITS_PER_CNY), 8),
        "entries": entries,
        "corruptLines": [],
    }


def check_rsi_paid_dispatch(payload) -> dict:
    def deny(code: str) -> dict:
        return {
            "allowed": False,
            "code": code,
            "remainingCeilingCny": None,
            "projectedBalanceCny": None,
            "peakOverrideActive": False,
        }

    if not isinstance(payload, dict):
        return deny("campaign_budget_unknown")

    spent_cny = payload.get("spentCny")
    reserved_cny = payload.get("reservedCny", 0)
    request_cny = payload.get("requestCny")
    balance_cny = payload.get("balanceCny")
    ceiling_cny = payload.get("ceilingCny", RSI_SHARED_BENCHMARK_CEILING_CNY)
    balance_floor_cny = payload.get("balanceFloorCny", RSI_BALANCE_STOP_FLOOR_CNY)
    at = payload.get("at")
    allow_peak_override = payload.get("allowPeakOverride")

    instant = parse_guard_instant(at)
    if instant is None:
        return deny("campaign_time_invalid")

    spent_units = _ceil_units(spent_cny)
    reserved_units = _ceil_units(reserved_cny)
    request_units = _ceil_units(request_cny)
    ceiling_units = _floor_units(ceiling_cny)
    floor_units = _ceil_units(balance_floor_cny)

    if (
        spent_units is None
        or reserved_units is None
        or request_units is None
        or ceiling_units is None
        or floor_units is None
        or ceiling_cny <= 0
        or ceiling_cny > RSI_SHARED_BENCHMARK_CEILING_CNY
        or balance_floor_cny < RSI_BALANCE_STOP_FLOOR_CNY
    ):
        return deny("campaign_budget_unknown")

    peak_override_active = False
    if is_restricted_utc_window(instant):
        if not _valid_peak_override(allow_peak_override, instant):
            return deny("campaign_restricted_utc_window")
        peak_override_active = True

    if not _is_finite_number(balance_cny):
        return deny("campaign_balance_unknown")
    balance_units = _floor_units(balance_cny)
    if balance_units is None or balance_units < floor_units or (balance_units - request_units) < floor_units:
        return deny("campaign_balance_below_floor")

    projected_spent_units = spent_units + reserved_units + request_units
    if projected_spent_units > MAX_SAFE_INT or projected_spent_units > ceiling_units:
        return deny("campaign_shared_ceiling_exceeded")

    return {
        "allowed": True,
        "code": None,
        "remainingCeilingCny": round((ceiling_units - projected_spent_units) / UNITS_PER_CNY, 8),
        "projectedBalanceCny": round((balance_units - request_units) / UNITS_PER_CNY, 8),
        "peakOverrideActive": peak_override_active,
    }


def main() -> int:
    data = json.loads(sys.stdin.read())
    dispatch = [check_rsi_paid_dispatch(item["input"]) for item in data["dispatchVectors"]]
    ledgers = [parse_spend_ledger_text(item["text"]) for item in data["ledgerVectors"]]
    sys.stdout.write(json.dumps({"dispatch": dispatch, "ledgers": ledgers}, allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
