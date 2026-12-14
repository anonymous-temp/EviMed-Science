#!/usr/bin/env python3
"""Deterministic regimen comparator for off-label use analysis.

Compares a structured ordered regimen against one or more structured label
regimens using exact rational arithmetic (``fractions.Fraction``). Never parses
free-text prose with regexes and never guesses missing or unconvertible values.

Each of the six output dimensions (``singleDose``, ``frequency``,
``dailyAmount``, ``maximum``, ``route``, ``duration``) receives one of four
verdicts:
  - ``match``
  - ``mismatch``
  - ``within-range-but-different-schedule``
  - ``unclear``

with explicit arithmetic and the label ``sourceQuote``s backing the comparison.
Standard library only (Python 3.10+).
"""
from __future__ import annotations

import argparse
from fractions import Fraction
import json
import math
from pathlib import Path
import sys
from typing import Any


COMPARATOR_VERSION = "1.0.1"

VERDICT_MATCH = "match"
VERDICT_MISMATCH = "mismatch"
VERDICT_WITHIN_RANGE_DIFF_SCHEDULE = "within-range-but-different-schedule"
VERDICT_UNCLEAR = "unclear"

ALL_VERDICTS = (
    VERDICT_MATCH,
    VERDICT_MISMATCH,
    VERDICT_WITHIN_RANGE_DIFF_SCHEDULE,
    VERDICT_UNCLEAR,
)

DIMENSIONS = (
    "singleDose",
    "frequency",
    "dailyAmount",
    "maximum",
    "route",
    "duration",
)

# Closed unit tables: token (casefolded) -> (family, canonical_base_unit, factor_to_base)
_SINGLE_UNIT_TABLE: dict[str, tuple[str, str, Fraction]] = {
    # Mass (base: mg)
    "kg": ("mass", "mg", Fraction(1_000_000)),
    "g": ("mass", "mg", Fraction(1_000)),
    "mg": ("mass", "mg", Fraction(1)),
    "ug": ("mass", "mg", Fraction(1, 1_000)),
    "\u00b5g": ("mass", "mg", Fraction(1, 1_000)),  # micro sign µg
    "\u03bcg": ("mass", "mg", Fraction(1, 1_000)),  # greek mu μg
    "mcg": ("mass", "mg", Fraction(1, 1_000)),
    "ng": ("mass", "mg", Fraction(1, 1_000_000)),
    # Volume (base: mL)
    "l": ("volume", "mL", Fraction(1_000)),
    "ml": ("volume", "mL", Fraction(1)),
    "ul": ("volume", "mL", Fraction(1, 1_000)),
    "\u00b5l": ("volume", "mL", Fraction(1, 1_000)),
    "\u03bcl": ("volume", "mL", Fraction(1, 1_000)),
    "mcl": ("volume", "mL", Fraction(1, 1_000)),
    # Amount / molar (base: mmol)
    "mol": ("molar", "mmol", Fraction(1_000)),
    "mmol": ("molar", "mmol", Fraction(1)),
    "umol": ("molar", "mmol", Fraction(1, 1_000)),
    "\u00b5mol": ("molar", "mmol", Fraction(1, 1_000)),
    "\u03bcmol": ("molar", "mmol", Fraction(1, 1_000)),
    # Activity / units (base: IU)
    "miu": ("activity", "IU", Fraction(1_000_000)),
    "mu": ("activity", "IU", Fraction(1_000_000)),
    "kiu": ("activity", "IU", Fraction(1_000)),
    "ku": ("activity", "IU", Fraction(1_000)),
    "iu": ("activity", "IU", Fraction(1)),
    "u": ("activity", "IU", Fraction(1)),
    # Equivalents (base: mEq)
    "eq": ("equivalent", "mEq", Fraction(1_000)),
    "meq": ("equivalent", "mEq", Fraction(1)),
}

_BASIS_DENOMINATORS: dict[str, str] = {
    "kg": "kg",
    "m2": "m2",
    "m\u00b2": "m2",
}

# Closed interval units -> factor in hours (1 day = 24 hours)
_INTERVAL_HOURS: dict[str, Fraction] = {
    "minute": Fraction(1, 60),
    "minutes": Fraction(1, 60),
    "min": Fraction(1, 60),
    "mins": Fraction(1, 60),
    "hour": Fraction(1),
    "hours": Fraction(1),
    "h": Fraction(1),
    "hr": Fraction(1),
    "hrs": Fraction(1),
    "day": Fraction(24),
    "days": Fraction(24),
    "d": Fraction(24),
    "week": Fraction(168),
    "weeks": Fraction(168),
    "w": Fraction(168),
    "wk": Fraction(168),
    "wks": Fraction(168),
}

# Exact duration units in two non-overlapping exact families:
#   - duration_days (base: days): hours, days, weeks
#   - duration_months (base: months): months, years
_DURATION_UNITS: dict[str, tuple[str, str, Fraction]] = {
    "hour": ("duration_days", "days", Fraction(1, 24)),
    "hours": ("duration_days", "days", Fraction(1, 24)),
    "h": ("duration_days", "days", Fraction(1, 24)),
    "hr": ("duration_days", "days", Fraction(1, 24)),
    "hrs": ("duration_days", "days", Fraction(1, 24)),
    "day": ("duration_days", "days", Fraction(1)),
    "days": ("duration_days", "days", Fraction(1)),
    "d": ("duration_days", "days", Fraction(1)),
    "week": ("duration_days", "days", Fraction(7)),
    "weeks": ("duration_days", "days", Fraction(7)),
    "w": ("duration_days", "days", Fraction(7)),
    "wk": ("duration_days", "days", Fraction(7)),
    "wks": ("duration_days", "days", Fraction(7)),
    "month": ("duration_months", "months", Fraction(1)),
    "months": ("duration_months", "months", Fraction(1)),
    "mo": ("duration_months", "months", Fraction(1)),
    "mos": ("duration_months", "months", Fraction(1)),
    "year": ("duration_months", "months", Fraction(12)),
    "years": ("duration_months", "months", Fraction(12)),
    "y": ("duration_months", "months", Fraction(12)),
    "yr": ("duration_months", "months", Fraction(12)),
    "yrs": ("duration_months", "months", Fraction(12)),
}

# Conservative calendar bounds when comparing months/years against days/weeks/hours:
# 1 calendar month is in [28, 31] days; 1 calendar year is in [365, 366] days.
_DAYS_PER_MONTH_MIN = Fraction(28)
_DAYS_PER_MONTH_MAX = Fraction(31)
_DAYS_PER_YEAR_MIN = Fraction(365)
_DAYS_PER_YEAR_MAX = Fraction(366)

# Closed structured route codes -> canonical route token
_CANONICAL_ROUTES: dict[str, str] = {
    "po": "oral",
    "oral": "oral",
    "per os": "oral",
    "by mouth": "oral",
    "iv": "intravenous",
    "intravenous": "intravenous",
    "im": "intramuscular",
    "intramuscular": "intramuscular",
    "sc": "subcutaneous",
    "sq": "subcutaneous",
    "subq": "subcutaneous",
    "subcutaneous": "subcutaneous",
    "sl": "sublingual",
    "sublingual": "sublingual",
    "buccal": "buccal",
    "topical": "topical",
    "cutaneous": "topical",
    "inhalation": "inhalation",
    "inhaled": "inhalation",
    "inh": "inhalation",
    "nasal": "intranasal",
    "intranasal": "intranasal",
    "ophthalmic": "ophthalmic",
    "ocular": "ophthalmic",
    "otic": "otic",
    "auricular": "otic",
    "rectal": "rectal",
    "pr": "rectal",
    "vaginal": "vaginal",
    "pv": "vaginal",
    "transdermal": "transdermal",
    "td": "transdermal",
    "intrathecal": "intrathecal",
    "it": "intrathecal",
    "intravitreal": "intravitreal",
    "ivt": "intravitreal",
    "intra-articular": "intra-articular",
    "intraarticular": "intra-articular",
}

_CONDITION_OPERATORS = (">", ">=", "<", "<=", "==")

_RESTRICTED_STARTING_PHASES = frozenset({"initial", "starting", "loading"})


class UnitConversionError(ValueError):
    """Raised when units are unknown or belong to incompatible families."""


def _clean_token(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    return " ".join(value.strip().casefold().split())


def _to_fraction(value: Any) -> Fraction:
    if isinstance(value, bool):
        raise ValueError("boolean is not a valid numeric quantity")
    if isinstance(value, Fraction):
        return value
    if isinstance(value, int):
        return Fraction(value)
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("non-finite numeric quantity")
        return Fraction(str(value))
    raise ValueError(f"unsupported numeric type: {type(value).__name__}")


def _fmt_number(value: Fraction) -> str:
    if value.denominator == 1:
        return str(value.numerator)
    # Check if exact terminating decimal (denominator = 2^a * 5^b)
    d = value.denominator
    twos = 0
    while d % 2 == 0:
        d //= 2
        twos += 1
    fives = 0
    while d % 5 == 0:
        d //= 5
        fives += 1
    if d == 1 and max(twos, fives) <= 10:
        scale = 10 ** max(twos, fives)
        scaled = value * scale
        sign = "-" if scaled < 0 else ""
        digits = str(abs(scaled.numerator)).zfill(max(twos, fives) + 1)
        decimals = max(twos, fives)
        whole = digits[:-decimals] if decimals else digits
        frac = digits[-decimals:].rstrip("0") if decimals else ""
        return f"{sign}{whole}.{frac}" if frac else f"{sign}{whole}"
    return f"{float(value):.6g} ({value.numerator}/{value.denominator})"


def _json_number(value: Fraction) -> int | float:
    if value.denominator == 1:
        return int(value.numerator)
    return float(value)


def normalize_unit(unit: str) -> tuple[str, str, Fraction] | None:
    """Resolve a structured unit token to ``(family, base_unit, factor_to_base)``.

    Returns ``None`` for unrecognized units (never guesses).
    """
    token = _clean_token(unit)
    if not token:
        return None
    if token in _SINGLE_UNIT_TABLE:
        return _SINGLE_UNIT_TABLE[token]
    if "/" in token:
        parts = [part.strip() for part in token.split("/")]
        if len(parts) == 2 and parts[0] in _SINGLE_UNIT_TABLE and parts[1] in _BASIS_DENOMINATORS:
            family, base, factor = _SINGLE_UNIT_TABLE[parts[0]]
            basis = _BASIS_DENOMINATORS[parts[1]]
            return (f"{family}/{basis}", f"{base}/{basis}", factor)
    return None


def convert_quantity(amount: int | float | Fraction, from_unit: str, to_unit: str) -> Fraction:
    """Convert a structured numeric amount between compatible units using exact arithmetic."""
    value = _to_fraction(amount)
    src = normalize_unit(from_unit)
    dst = normalize_unit(to_unit)
    if src is not None and dst is not None:
        if src[0] != dst[0]:
            raise UnitConversionError(
                f"incompatible unit families: {from_unit!r} ({src[0]}) vs {to_unit!r} ({dst[0]})"
            )
        return value * src[2] / dst[2]
    src_tok = _clean_token(from_unit)
    dst_tok = _clean_token(to_unit)
    if src_tok and src_tok == dst_tok and src is None and dst is None:
        return value
    raise UnitConversionError(f"cannot convert unit {from_unit!r} to {to_unit!r}")


def interval_to_times_per_day(interval: int | float | Fraction, interval_unit: str) -> Fraction:
    """Convert a dosing interval (e.g. every 8 hours) to exact doses per day."""
    value = _to_fraction(interval)
    if value <= 0:
        raise ValueError("interval must be strictly positive")
    token = _clean_token(interval_unit)
    if token not in _INTERVAL_HOURS:
        raise UnitConversionError(f"unsupported interval unit: {interval_unit!r}")
    hours = value * _INTERVAL_HOURS[token]
    return Fraction(24) / hours


def times_per_day_to_interval(times_per_day: int | float | Fraction, interval_unit: str) -> Fraction:
    """Convert exact doses per day to a dosing interval in ``interval_unit``."""
    value = _to_fraction(times_per_day)
    if value <= 0:
        raise ValueError("times_per_day must be strictly positive")
    token = _clean_token(interval_unit)
    if token not in _INTERVAL_HOURS:
        raise UnitConversionError(f"unsupported interval unit: {interval_unit!r}")
    hours = Fraction(24) / value
    return hours / _INTERVAL_HOURS[token]


def normalize_duration_unit(unit: str) -> tuple[str, str, Fraction] | None:
    token = _clean_token(unit)
    return _DURATION_UNITS.get(token)


def convert_duration(amount: int | float | Fraction, from_unit: str, to_unit: str) -> Fraction:
    """Convert a structured duration within an exact unit family (h/d/w or mo/y)."""
    value = _to_fraction(amount)
    src = normalize_duration_unit(from_unit)
    dst = normalize_duration_unit(to_unit)
    if src is None or dst is None:
        raise UnitConversionError(f"unsupported duration unit: {from_unit!r} or {to_unit!r}")
    if src[0] != dst[0]:
        raise UnitConversionError(
            f"calendar-dependent duration conversion refused: {from_unit!r} ({src[0]}) vs {to_unit!r} ({dst[0]})"
        )
    return value * src[2] / dst[2]


def normalize_route(route: str) -> str | None:
    token = _clean_token(route)
    if not token:
        return None
    return _CANONICAL_ROUTES.get(token, token)


def _quote_from(obj: Any, fallback: str | None = None) -> str | None:
    if isinstance(obj, dict):
        q = obj.get("sourceQuote")
        if isinstance(q, str) and q.strip():
            return q.strip()
    if isinstance(fallback, str) and fallback.strip():
        return fallback.strip()
    return None


def _parse_unit_spec(raw_unit: Any) -> dict[str, Any] | None:
    if not isinstance(raw_unit, str) or not raw_unit.strip():
        return None
    token = _clean_token(raw_unit)
    known = normalize_unit(raw_unit)
    if known is not None:
        return {
            "raw": raw_unit.strip(),
            "family": known[0],
            "baseUnit": known[1],
            "factor": known[2],
            "known": True,
        }
    return {
        "raw": raw_unit.strip(),
        "family": f"custom:{token}",
        "baseUnit": raw_unit.strip(),
        "factor": Fraction(1),
        "known": False,
    }


def _parse_quantity(raw: Any, *, allow_range: bool, fallback_quote: str | None = None) -> dict[str, Any]:
    if raw is None:
        return {"status": "missing"}
    if not isinstance(raw, dict):
        return {"status": "invalid", "reason": "expected_object"}
    quote = _quote_from(raw, fallback_quote)
    unit_info = _parse_unit_spec(raw.get("unit"))
    if unit_info is None:
        return {"status": "invalid", "reason": "missing_or_invalid_unit", "sourceQuote": quote}

    has_amount = "amount" in raw and raw["amount"] is not None
    has_min = "min" in raw and raw["min"] is not None
    has_max = "max" in raw and raw["max"] is not None

    if has_amount and (has_min or has_max):
        return {"status": "invalid", "reason": "ambiguous_amount_and_range", "sourceQuote": quote}
    if not has_amount and not has_min and not has_max:
        return {"status": "missing", "sourceQuote": quote}
    if not allow_range and not has_amount:
        return {"status": "invalid", "reason": "ordered_quantity_requires_exact_amount", "sourceQuote": quote}

    try:
        if has_amount:
            val = _to_fraction(raw["amount"])
            if val <= 0:
                return {"status": "invalid", "reason": "non_positive_amount", "sourceQuote": quote}
            lo: Fraction | None = val
            hi: Fraction | None = val
        else:
            lo = _to_fraction(raw["min"]) if has_min else None
            hi = _to_fraction(raw["max"]) if has_max else None
            if lo is not None and lo < 0:
                return {"status": "invalid", "reason": "negative_min", "sourceQuote": quote}
            if hi is not None and hi <= 0:
                return {"status": "invalid", "reason": "non_positive_max", "sourceQuote": quote}
            if lo is not None and hi is not None and lo > hi:
                return {"status": "invalid", "reason": "inverted_range", "sourceQuote": quote}
    except ValueError as exc:
        return {"status": "invalid", "reason": str(exc), "sourceQuote": quote}

    factor = unit_info["factor"]
    lo_base = lo * factor if lo is not None else None
    hi_base = hi * factor if hi is not None else None
    return {
        "status": "ok",
        "isExact": has_amount or (lo is not None and hi is not None and lo == hi),
        "rawUnit": unit_info["raw"],
        "family": unit_info["family"],
        "baseUnit": unit_info["baseUnit"],
        "knownUnit": unit_info["known"],
        "rawMin": lo,
        "rawMax": hi,
        "minBase": lo_base,
        "maxBase": hi_base,
        "sourceQuote": quote,
    }


def _fmt_qty(q: dict[str, Any], *, use_base: bool = True) -> str:
    unit = q["baseUnit"] if use_base else q["rawUnit"]
    lo = q["minBase"] if use_base else q["rawMin"]
    hi = q["maxBase"] if use_base else q["rawMax"]
    if lo is not None and hi is not None and lo == hi:
        return f"{_fmt_number(lo)} {unit}"
    if lo is not None and hi is not None:
        return f"{_fmt_number(lo)}–{_fmt_number(hi)} {unit}"
    if lo is not None:
        return f">={_fmt_number(lo)} {unit}"
    if hi is not None:
        return f"<={_fmt_number(hi)} {unit}"
    return f"unspecified {unit}"


def _fmt_qty_with_conversion(q: dict[str, Any]) -> str:
    raw_str = _fmt_qty(q, use_base=False)
    base_str = _fmt_qty(q, use_base=True)
    if _clean_token(q["rawUnit"]) == _clean_token(q["baseUnit"]):
        return base_str
    return f"{raw_str} (= {base_str})"


def _serialize_qty(q: dict[str, Any]) -> dict[str, Any] | None:
    if q.get("status") != "ok":
        return None
    out: dict[str, Any] = {
        "raw": _fmt_qty(q, use_base=False),
        "normalized": _fmt_qty(q, use_base=True),
        "unit": q["baseUnit"],
        "family": q["family"],
    }
    if q["isExact"] and q["minBase"] is not None:
        out["amount"] = _json_number(q["minBase"])
        if q["minBase"].denominator != 1:
            out["exact"] = f"{q['minBase'].numerator}/{q['minBase'].denominator}"
    else:
        if q["minBase"] is not None:
            out["min"] = _json_number(q["minBase"])
        if q["maxBase"] is not None:
            out["max"] = _json_number(q["maxBase"])
    if q.get("sourceQuote"):
        out["sourceQuote"] = q["sourceQuote"]
    return out


def _parse_frequency(raw: Any, *, allow_range: bool, fallback_quote: str | None = None) -> dict[str, Any]:
    if raw is None:
        return {"status": "missing"}
    if not isinstance(raw, dict):
        return {"status": "invalid", "reason": "expected_object"}
    quote = _quote_from(raw, fallback_quote)

    has_tpd = raw.get("timesPerDay") is not None
    has_min_tpd = raw.get("minTimesPerDay") is not None
    has_max_tpd = raw.get("maxTimesPerDay") is not None
    has_iv = raw.get("interval") is not None
    has_min_iv = raw.get("minInterval") is not None
    has_max_iv = raw.get("maxInterval") is not None

    has_any_tpd = has_tpd or has_min_tpd or has_max_tpd
    has_any_iv = has_iv or has_min_iv or has_max_iv

    if not has_any_tpd and not has_any_iv:
        return {"status": "missing", "sourceQuote": quote}

    if not allow_range and (has_min_tpd or has_max_tpd or has_min_iv or has_max_iv):
        return {"status": "invalid", "reason": "ordered_frequency_requires_exact_value", "sourceQuote": quote}

    tpd_bounds: tuple[Fraction | None, Fraction | None] | None = None
    iv_bounds: tuple[Fraction | None, Fraction | None] | None = None
    notes: list[str] = []

    try:
        if has_any_tpd:
            if has_tpd and (has_min_tpd or has_max_tpd):
                return {"status": "invalid", "reason": "ambiguous_timesPerDay_and_range", "sourceQuote": quote}
            if has_tpd:
                v = _to_fraction(raw["timesPerDay"])
                if v <= 0:
                    return {"status": "invalid", "reason": "non_positive_timesPerDay", "sourceQuote": quote}
                tpd_bounds = (v, v)
                notes.append(f"{_fmt_number(v)}/day")
            else:
                lo = _to_fraction(raw["minTimesPerDay"]) if has_min_tpd else None
                hi = _to_fraction(raw["maxTimesPerDay"]) if has_max_tpd else None
                if (lo is not None and lo <= 0) or (hi is not None and hi <= 0):
                    return {"status": "invalid", "reason": "non_positive_timesPerDay", "sourceQuote": quote}
                if lo is not None and hi is not None and lo > hi:
                    return {"status": "invalid", "reason": "inverted_frequency_range", "sourceQuote": quote}
                tpd_bounds = (lo, hi)
                notes.append(_fmt_freq_bounds(lo, hi))

        if has_any_iv:
            if has_iv and (has_min_iv or has_max_iv):
                return {"status": "invalid", "reason": "ambiguous_interval_and_range", "sourceQuote": quote}
            iv_unit = raw.get("intervalUnit")
            if not isinstance(iv_unit, str) or not iv_unit.strip():
                return {"status": "invalid", "reason": "missing_intervalUnit", "sourceQuote": quote}
            if has_iv:
                iv = _to_fraction(raw["interval"])
                tpd = interval_to_times_per_day(iv, iv_unit)
                iv_bounds = (tpd, tpd)
                notes.append(f"every {_fmt_number(iv)} {iv_unit.strip()} (= {_fmt_number(tpd)}/day)")
            else:
                # Larger interval => lower frequency (minTimesPerDay); smaller interval => higher frequency
                lo_iv = _to_fraction(raw["minInterval"]) if has_min_iv else None
                hi_iv = _to_fraction(raw["maxInterval"]) if has_max_iv else None
                if lo_iv is not None and hi_iv is not None and lo_iv > hi_iv:
                    return {"status": "invalid", "reason": "inverted_interval_range", "sourceQuote": quote}
                max_tpd = interval_to_times_per_day(lo_iv, iv_unit) if lo_iv is not None else None
                min_tpd = interval_to_times_per_day(hi_iv, iv_unit) if hi_iv is not None else None
                iv_bounds = (min_tpd, max_tpd)
                if lo_iv is not None and hi_iv is not None:
                    notes.append(
                        f"every {_fmt_number(lo_iv)}–{_fmt_number(hi_iv)} {iv_unit.strip()} "
                        f"(= {_fmt_freq_bounds(min_tpd, max_tpd)})"
                    )
                elif lo_iv is not None:
                    notes.append(
                        f"every >={_fmt_number(lo_iv)} {iv_unit.strip()} (= <={_fmt_number(max_tpd)}/day)"
                    )
                elif hi_iv is not None:
                    notes.append(
                        f"every <={_fmt_number(hi_iv)} {iv_unit.strip()} (= >={_fmt_number(min_tpd)}/day)"
                    )
    except (ValueError, UnitConversionError) as exc:
        return {"status": "invalid", "reason": str(exc), "sourceQuote": quote}

    if tpd_bounds is not None and iv_bounds is not None:
        if tpd_bounds != iv_bounds:
            return {
                "status": "invalid",
                "reason": "inconsistent_frequency_fields",
                "detail": f"timesPerDay ({notes[0]}) disagrees with interval ({notes[1]})",
                "sourceQuote": quote,
            }
        lo_f, hi_f = tpd_bounds
    else:
        lo_f, hi_f = tpd_bounds if tpd_bounds is not None else iv_bounds  # type: ignore[misc]

    return {
        "status": "ok",
        "isExact": lo_f is not None and hi_f is not None and lo_f == hi_f,
        "minPerDay": lo_f,
        "maxPerDay": hi_f,
        "display": "; ".join(notes),
        "sourceQuote": quote,
    }


def _fmt_freq_bounds(lo: Fraction | None, hi: Fraction | None) -> str:
    if lo is not None and hi is not None and lo == hi:
        return f"{_fmt_number(lo)}/day"
    if lo is not None and hi is not None:
        return f"{_fmt_number(lo)}–{_fmt_number(hi)}/day"
    if lo is not None:
        return f">={_fmt_number(lo)}/day"
    if hi is not None:
        return f"<={_fmt_number(hi)}/day"
    return "unspecified"


def _serialize_freq(freq: dict[str, Any]) -> dict[str, Any] | None:
    if freq.get("status") != "ok":
        return None
    out: dict[str, Any] = {"display": freq["display"]}
    if freq["isExact"] and freq["minPerDay"] is not None:
        out["timesPerDay"] = _json_number(freq["minPerDay"])
        if freq["minPerDay"].denominator != 1:
            out["exactTimesPerDay"] = f"{freq['minPerDay'].numerator}/{freq['minPerDay'].denominator}"
    else:
        if freq["minPerDay"] is not None:
            out["minTimesPerDay"] = _json_number(freq["minPerDay"])
        if freq["maxPerDay"] is not None:
            out["maxTimesPerDay"] = _json_number(freq["maxPerDay"])
    if freq.get("sourceQuote"):
        out["sourceQuote"] = freq["sourceQuote"]
    return out


def _parse_duration(raw: Any, *, allow_range: bool, fallback_quote: str | None = None) -> dict[str, Any]:
    if raw is None:
        return {"status": "missing"}
    if not isinstance(raw, dict):
        return {"status": "invalid", "reason": "expected_object"}
    quote = _quote_from(raw, fallback_quote)
    raw_unit = raw.get("unit")
    unit_info = normalize_duration_unit(raw_unit) if isinstance(raw_unit, str) else None
    if unit_info is None:
        return {"status": "invalid", "reason": "unconvertible_duration_unit", "rawUnit": raw_unit, "sourceQuote": quote}

    has_amount = raw.get("amount") is not None
    has_min = raw.get("min") is not None
    has_max = raw.get("max") is not None

    if has_amount and (has_min or has_max):
        return {"status": "invalid", "reason": "ambiguous_amount_and_range", "sourceQuote": quote}
    if not has_amount and not has_min and not has_max:
        return {"status": "missing", "sourceQuote": quote}
    if not allow_range and not has_amount:
        return {"status": "invalid", "reason": "ordered_duration_requires_exact_amount", "sourceQuote": quote}

    try:
        if has_amount:
            val = _to_fraction(raw["amount"])
            if val <= 0:
                return {"status": "invalid", "reason": "non_positive_duration", "sourceQuote": quote}
            lo: Fraction | None = val
            hi: Fraction | None = val
        else:
            lo = _to_fraction(raw["min"]) if has_min else None
            hi = _to_fraction(raw["max"]) if has_max else None
            if lo is not None and lo < 0:
                return {"status": "invalid", "reason": "negative_min_duration", "sourceQuote": quote}
            if hi is not None and hi <= 0:
                return {"status": "invalid", "reason": "non_positive_max_duration", "sourceQuote": quote}
            if lo is not None and hi is not None and lo > hi:
                return {"status": "invalid", "reason": "inverted_duration_range", "sourceQuote": quote}
    except ValueError as exc:
        return {"status": "invalid", "reason": str(exc), "sourceQuote": quote}

    family, base_unit, factor = unit_info
    lo_base = lo * factor if lo is not None else None
    hi_base = hi * factor if hi is not None else None
    return {
        "status": "ok",
        "isExact": has_amount or (lo is not None and hi is not None and lo == hi),
        "rawUnit": raw_unit.strip(),
        "family": family,
        "baseUnit": base_unit,
        "rawMin": lo,
        "rawMax": hi,
        "minBase": lo_base,
        "maxBase": hi_base,
        "sourceQuote": quote,
    }


def _duration_day_bounds(dur: dict[str, Any]) -> tuple[Fraction | None, Fraction | None]:
    """Return conservative (min_days, max_days) interval for cross-family comparison."""
    if dur["family"] == "duration_days":
        return (dur["minBase"], dur["maxBase"])
    # duration_months: base unit is months. If raw unit was years, use exact year bounds [365, 366].
    raw_tok = _clean_token(dur["rawUnit"])
    if raw_tok in ("year", "years", "y", "yr", "yrs"):
        lo = dur["rawMin"] * _DAYS_PER_YEAR_MIN if dur["rawMin"] is not None else None
        hi = dur["rawMax"] * _DAYS_PER_YEAR_MAX if dur["rawMax"] is not None else None
        return (lo, hi)
    lo = dur["minBase"] * _DAYS_PER_MONTH_MIN if dur["minBase"] is not None else None
    hi = dur["maxBase"] * _DAYS_PER_MONTH_MAX if dur["maxBase"] is not None else None
    return (lo, hi)


def _compare_duration(ordered_dur: dict[str, Any], label_dur: dict[str, Any]) -> tuple[str, str, str]:
    o_str = _fmt_qty_with_conversion(ordered_dur)
    l_str = _fmt_qty_with_conversion(label_dur)
    if ordered_dur["family"] == label_dur["family"]:
        val = ordered_dur["minBase"]
        lo = label_dur["minBase"]
        hi = label_dur["maxBase"]
        in_lo = lo is None or val >= lo
        in_hi = hi is None or val <= hi
        if in_lo and in_hi:
            op = "==" if (lo == hi and lo is not None) else "within"
            return (VERDICT_MATCH, "exact_match", f"{o_str} {op} {l_str}")
        if lo is not None and val < lo:
            return (VERDICT_MISMATCH, "below_label_duration", f"{o_str} < {l_str}")
        return (VERDICT_MISMATCH, "exceeds_label_duration", f"{o_str} > {l_str}")

    # Cross-family comparison (calendar months/years vs exact hours/days/weeks)
    o_lo, o_hi = _duration_day_bounds(ordered_dur)
    l_lo, l_hi = _duration_day_bounds(label_dur)
    assert o_lo is not None and o_hi is not None
    o_days = (
        f"{_fmt_number(o_lo)} days"
        if o_lo == o_hi
        else f"[{_fmt_number(o_lo)}, {_fmt_number(o_hi)}] days"
    )
    if l_lo is not None and l_hi is not None:
        l_days = f"{_fmt_number(l_lo)} days" if l_lo == l_hi else f"[{_fmt_number(l_lo)}, {_fmt_number(l_hi)}] days"
    elif l_lo is not None:
        l_days = f">={_fmt_number(l_lo)} days"
    elif l_hi is not None:
        l_days = f"<={_fmt_number(l_hi)} days"
    else:
        return (VERDICT_UNCLEAR, "missing_label_duration", "label duration bounds missing")

    if (l_lo is None or o_lo >= l_lo) and (l_hi is None or o_hi <= l_hi):
        return (VERDICT_MATCH, "calendar_bounds_within", f"{o_str} ({o_days}) within {l_str} ({l_days})")
    if (l_hi is not None and o_lo > l_hi) or (l_lo is not None and o_hi < l_lo):
        rel = ">" if (l_hi is not None and o_lo > l_hi) else "<"
        return (VERDICT_MISMATCH, "outside_calendar_bounds", f"{o_str} ({o_days}) {rel} {l_str} ({l_days})")
    return (
        VERDICT_UNCLEAR,
        "calendar_boundary_overlap",
        f"{o_str} ({o_days}) overlaps {l_str} ({l_days}); exact calendar convention not specified",
    )


def _parse_route(raw: Any, *, allow_multiple: bool, fallback_quote: str | None = None) -> dict[str, Any]:
    if raw is None:
        return {"status": "missing"}
    quote = fallback_quote
    values: list[str] = []
    raw_display: list[str] = []
    if isinstance(raw, str):
        norm = normalize_route(raw)
        if not norm:
            return {"status": "missing"}
        values = [norm]
        raw_display = [raw.strip()]
    elif isinstance(raw, list) and allow_multiple:
        for item in raw:
            if isinstance(item, str) and item.strip():
                norm = normalize_route(item)
                if norm:
                    values.append(norm)
                    raw_display.append(item.strip())
        if not values:
            return {"status": "missing"}
    elif isinstance(raw, dict):
        quote = _quote_from(raw, fallback_quote)
        if isinstance(raw.get("value"), str) and raw["value"].strip():
            norm = normalize_route(raw["value"])
            if norm:
                values = [norm]
                raw_display = [raw["value"].strip()]
        elif allow_multiple and isinstance(raw.get("values"), list):
            for item in raw["values"]:
                if isinstance(item, str) and item.strip():
                    norm = normalize_route(item)
                    if norm:
                        values.append(norm)
                        raw_display.append(item.strip())
        if not values:
            return {"status": "missing", "sourceQuote": quote}
    else:
        return {"status": "invalid", "reason": "invalid_route_field", "sourceQuote": quote}

    return {
        "status": "ok",
        "values": list(dict.fromkeys(values)),
        "raw": raw_display,
        "sourceQuote": quote,
    }


def _derive_daily_from_single_and_freq(single: dict[str, Any], freq: dict[str, Any]) -> dict[str, Any]:
    if single.get("status") != "ok" or freq.get("status") != "ok":
        return {"status": "missing"}
    lo = (
        single["minBase"] * freq["minPerDay"]
        if single["minBase"] is not None and freq["minPerDay"] is not None
        else None
    )
    hi = (
        single["maxBase"] * freq["maxPerDay"]
        if single["maxBase"] is not None and freq["maxPerDay"] is not None
        else None
    )
    if lo is None and hi is None:
        return {"status": "missing"}
    arithmetic = (
        f"{_fmt_qty_with_conversion(single)} × {freq['display']} = "
        f"{_fmt_daily_bounds(lo, hi, single['baseUnit'])}"
    )
    return {
        "status": "ok",
        "isExact": lo is not None and hi is not None and lo == hi,
        "rawUnit": single["baseUnit"],
        "family": single["family"],
        "baseUnit": single["baseUnit"],
        "knownUnit": single["knownUnit"],
        "rawMin": lo,
        "rawMax": hi,
        "minBase": lo,
        "maxBase": hi,
        "derived": True,
        "arithmetic": arithmetic,
        "sourceQuote": single.get("sourceQuote") or freq.get("sourceQuote"),
    }


def _fmt_daily_bounds(lo: Fraction | None, hi: Fraction | None, unit: str) -> str:
    if lo is not None and hi is not None and lo == hi:
        return f"{_fmt_number(lo)} {unit}/day"
    if lo is not None and hi is not None:
        return f"{_fmt_number(lo)}–{_fmt_number(hi)} {unit}/day"
    if lo is not None:
        return f">={_fmt_number(lo)} {unit}/day"
    if hi is not None:
        return f"<={_fmt_number(hi)} {unit}/day"
    return f"unspecified {unit}/day"


def _compare_exact_against_qty(ordered_val: Fraction, ordered_family: str, ordered_unit: str, label_qty: dict[str, Any], *, per_day: bool = False) -> tuple[str, str, str]:
    suffix = "/day" if per_day else ""
    if ordered_family != label_qty["family"]:
        return (
            VERDICT_UNCLEAR,
            "unconvertible_units",
            f"cannot convert {ordered_unit}{suffix} ({ordered_family}) to {label_qty['baseUnit']}{suffix} ({label_qty['family']})",
        )
    lo = label_qty["minBase"]
    hi = label_qty["maxBase"]
    o_str = f"{_fmt_number(ordered_val)} {ordered_unit}{suffix}"
    l_str = _fmt_daily_bounds(lo, hi, label_qty["baseUnit"]) if per_day else _fmt_qty(label_qty, use_base=True)
    in_lo = lo is None or ordered_val >= lo
    in_hi = hi is None or ordered_val <= hi
    if in_lo and in_hi:
        op = "==" if (lo is not None and hi is not None and lo == hi) else "within"
        return (VERDICT_MATCH, "exact_match", f"{o_str} {op} {l_str}")
    if lo is not None and ordered_val < lo:
        return (VERDICT_MISMATCH, "below_label_value", f"{o_str} < {l_str}")
    return (VERDICT_MISMATCH, "exceeds_label_value", f"{o_str} > {l_str}")


def _compare_freq(ordered_freq: dict[str, Any], label_freq: dict[str, Any]) -> tuple[str, str, str]:
    val = ordered_freq["minPerDay"]
    lo = label_freq["minPerDay"]
    hi = label_freq["maxPerDay"]
    o_str = ordered_freq["display"]
    l_str = label_freq["display"]
    in_lo = lo is None or val >= lo
    in_hi = hi is None or val <= hi
    if in_lo and in_hi:
        op = "==" if (lo is not None and hi is not None and lo == hi) else "within"
        return (VERDICT_MATCH, "exact_match", f"{o_str} {op} {l_str}")
    if lo is not None and val < lo:
        return (VERDICT_MISMATCH, "schedule_mismatch", f"{o_str} < {l_str}")
    return (VERDICT_MISMATCH, "schedule_mismatch", f"{o_str} > {l_str}")


def _eval_operator(lhs: Fraction, op: str, rhs: Fraction) -> bool:
    if op == ">":
        return lhs > rhs
    if op == ">=":
        return lhs >= rhs
    if op == "<":
        return lhs < rhs
    if op == "<=":
        return lhs <= rhs
    if op == "==":
        return lhs == rhs
    raise ValueError(f"unsupported condition operator: {op!r}")


def _evaluate_condition(
    condition: Any,
    ordered_parsed: dict[str, Any],
    fallback_quote: str | None,
) -> dict[str, Any]:
    if condition is None:
        return {"present": False, "satisfied": True, "arithmetic": None, "sourceQuote": None}
    if not isinstance(condition, dict):
        return {"present": True, "satisfied": None, "reason": "invalid_condition_object", "arithmetic": "invalid condition"}

    quote = _quote_from(condition, fallback_quote)
    field = condition.get("field")
    op = condition.get("operator")
    if op not in _CONDITION_OPERATORS:
        return {
            "present": True,
            "satisfied": None,
            "reason": "unsupported_condition_operator",
            "arithmetic": f"unsupported operator {op!r}",
            "sourceQuote": quote,
        }

    if field in ("dailyDose", "singleDose"):
        target = ordered_parsed["dailyDose"] if field == "dailyDose" else ordered_parsed["singleDose"]
        cond_qty = _parse_quantity(condition, allow_range=False, fallback_quote=quote)
        if cond_qty["status"] != "ok":
            return {
                "present": True,
                "satisfied": None,
                "reason": f"invalid_condition_{field}",
                "arithmetic": f"condition on {field} has invalid value/unit",
                "sourceQuote": quote,
            }
        if target["status"] != "ok":
            return {
                "present": True,
                "satisfied": None,
                "reason": f"missing_ordered_{field}",
                "arithmetic": f"ordered {field} unavailable to evaluate condition {op} {_fmt_qty_with_conversion(cond_qty)}",
                "sourceQuote": quote,
            }
        if target["family"] != cond_qty["family"]:
            return {
                "present": True,
                "satisfied": None,
                "reason": "unconvertible_condition_units",
                "arithmetic": (
                    f"cannot compare ordered {field} ({target['baseUnit']}) against condition ({cond_qty['baseUnit']})"
                ),
                "sourceQuote": quote,
            }
        suffix = "/day" if field == "dailyDose" else ""
        lhs = target["minBase"]
        rhs = cond_qty["minBase"]
        sat = _eval_operator(lhs, op, rhs)
        return {
            "present": True,
            "satisfied": sat,
            "reason": "condition_met" if sat else "condition_unmet",
            "arithmetic": (
                f"{_fmt_number(lhs)} {target['baseUnit']}{suffix} {op} "
                f"{_fmt_number(rhs)} {cond_qty['baseUnit']}{suffix} is {'true' if sat else 'false'}"
            ),
            "sourceQuote": quote,
        }

    if field == "frequency":
        target = ordered_parsed["frequency"]
        try:
            rhs = _to_fraction(condition.get("amount"))
            if rhs <= 0:
                raise ValueError("non-positive frequency condition")
        except ValueError:
            return {
                "present": True,
                "satisfied": None,
                "reason": "invalid_condition_frequency",
                "arithmetic": "invalid frequency threshold in condition",
                "sourceQuote": quote,
            }
        if target["status"] != "ok":
            return {
                "present": True,
                "satisfied": None,
                "reason": "missing_ordered_frequency",
                "arithmetic": f"ordered frequency unavailable to evaluate condition {op} {_fmt_number(rhs)}/day",
                "sourceQuote": quote,
            }
        lhs = target["minPerDay"]
        sat = _eval_operator(lhs, op, rhs)
        return {
            "present": True,
            "satisfied": sat,
            "reason": "condition_met" if sat else "condition_unmet",
            "arithmetic": f"{_fmt_number(lhs)}/day {op} {_fmt_number(rhs)}/day is {'true' if sat else 'false'}",
            "sourceQuote": quote,
        }

    if field == "duration":
        target = ordered_parsed["duration"]
        cond_dur = _parse_duration(condition, allow_range=False, fallback_quote=quote)
        if cond_dur["status"] != "ok":
            return {
                "present": True,
                "satisfied": None,
                "reason": "invalid_condition_duration",
                "arithmetic": "invalid duration threshold in condition",
                "sourceQuote": quote,
            }
        if target["status"] != "ok":
            return {
                "present": True,
                "satisfied": None,
                "reason": "missing_ordered_duration",
                "arithmetic": f"ordered duration unavailable to evaluate condition {op} {_fmt_qty_with_conversion(cond_dur)}",
                "sourceQuote": quote,
            }
        if target["family"] == cond_dur["family"]:
            lhs = target["minBase"]
            rhs = cond_dur["minBase"]
            sat = _eval_operator(lhs, op, rhs)
            return {
                "present": True,
                "satisfied": sat,
                "reason": "condition_met" if sat else "condition_unmet",
                "arithmetic": (
                    f"{_fmt_number(lhs)} {target['baseUnit']} {op} "
                    f"{_fmt_number(rhs)} {cond_dur['baseUnit']} is {'true' if sat else 'false'}"
                ),
                "sourceQuote": quote,
            }
        return {
            "present": True,
            "satisfied": None,
            "reason": "calendar_dependent_duration_condition",
            "arithmetic": (
                f"cannot compare ordered duration ({target['baseUnit']}) against condition ({cond_dur['baseUnit']}) exactly"
            ),
            "sourceQuote": quote,
        }

    return {
        "present": True,
        "satisfied": None,
        "reason": "unsupported_condition_field",
        "arithmetic": f"unsupported condition field {field!r}",
        "sourceQuote": quote,
    }


def _dedup_quotes(items: list[str | None]) -> list[str]:
    seen: list[str] = []
    for item in items:
        if isinstance(item, str) and item.strip() and item.strip() not in seen:
            seen.append(item.strip())
    return seen


def compare_regimen(payload: dict[str, Any]) -> dict[str, Any]:
    """Deterministically compare an ordered regimen against structured label regimens."""
    if not isinstance(payload, dict):
        raise ValueError("input payload must be a JSON object")

    ordered_raw = payload.get("ordered")
    if not isinstance(ordered_raw, dict):
        raise ValueError("payload requires an 'ordered' object")

    label_regimens_raw = payload.get("labelRegimens")
    if not isinstance(label_regimens_raw, list):
        raise ValueError("payload requires a 'labelRegimens' array")

    warnings: list[str] = []

    # 1. Parse ordered regimen
    ord_single = _parse_quantity(ordered_raw.get("singleDose"), allow_range=False)
    ord_freq = _parse_frequency(ordered_raw.get("frequency"), allow_range=False)
    ord_daily_explicit = _parse_quantity(ordered_raw.get("dailyDose"), allow_range=False)
    ord_route = _parse_route(ordered_raw.get("route"), allow_multiple=False)
    ord_duration = _parse_duration(ordered_raw.get("duration"), allow_range=False)
    ord_pop = _clean_token(ordered_raw.get("population")) or None
    ord_phase = _clean_token(ordered_raw.get("phase")) or None

    # Compute ordered daily dose deterministically from singleDose × frequency
    ord_daily_derived = _derive_daily_from_single_and_freq(ord_single, ord_freq)
    ord_daily_note: str | None = None
    if ord_daily_derived["status"] == "ok" and ord_daily_explicit["status"] == "ok":
        if ord_daily_derived["family"] != ord_daily_explicit["family"]:
            ord_daily: dict[str, Any] = {
                "status": "invalid",
                "reason": "inconsistent_ordered_daily_dose_units",
                "detail": (
                    f"computed daily dose ({ord_daily_derived['arithmetic']}) uses {ord_daily_derived['baseUnit']} "
                    f"while supplied dailyDose uses {ord_daily_explicit['baseUnit']}"
                ),
            }
            warnings.append(ord_daily["detail"])
        elif ord_daily_derived["minBase"] != ord_daily_explicit["minBase"]:
            ord_daily = {
                "status": "invalid",
                "reason": "inconsistent_ordered_daily_dose",
                "detail": (
                    f"computed daily dose ({ord_daily_derived['arithmetic']}) disagrees with supplied dailyDose "
                    f"({_fmt_qty_with_conversion(ord_daily_explicit)}/day)"
                ),
            }
            warnings.append(ord_daily["detail"])
        else:
            ord_daily = ord_daily_derived
            ord_daily_note = ord_daily_derived["arithmetic"]
    elif ord_daily_derived["status"] == "ok":
        ord_daily = ord_daily_derived
        ord_daily_note = ord_daily_derived["arithmetic"]
    elif ord_daily_explicit["status"] == "ok":
        ord_daily = ord_daily_explicit
        ord_daily_note = f"supplied dailyDose = {_fmt_qty_with_conversion(ord_daily_explicit)}/day"
    elif ord_daily_explicit["status"] == "invalid":
        ord_daily = ord_daily_explicit
    else:
        ord_daily = {"status": "missing"}

    ordered_parsed = {
        "singleDose": ord_single,
        "frequency": ord_freq,
        "dailyDose": ord_daily,
        "route": ord_route,
        "duration": ord_duration,
        "population": ord_pop,
        "phase": ord_phase,
    }

    ordered_summary: dict[str, Any] = {
        "singleDose": _serialize_qty(ord_single),
        "frequency": _serialize_freq(ord_freq),
        "dailyDose": (
            {**_serialize_qty(ord_daily), "arithmetic": ord_daily_note}
            if ord_daily.get("status") == "ok" and _serialize_qty(ord_daily) is not None
            else None
        ),
        "route": ord_route["values"][0] if ord_route.get("status") == "ok" else None,
        "duration": _serialize_qty(ord_duration),
        "population": ord_pop,
        "phase": ord_phase,
    }

    # 2. Parse and evaluate every label regimen individually
    per_regimen: list[dict[str, Any]] = []
    missing_source_quotes: list[str] = []
    parsed_regimens: list[dict[str, Any]] = []

    for idx, raw_reg in enumerate(label_regimens_raw):
        if not isinstance(raw_reg, dict):
            raise ValueError(f"labelRegimens[{idx}] must be an object")
        reg_id = str(raw_reg.get("id") or f"label-{idx + 1}")
        reg_quote = _quote_from(raw_reg)
        reg_pop = _clean_token(raw_reg.get("population")) or None
        reg_phase = _clean_token(raw_reg.get("phase")) or None
        is_max_phase = reg_phase == "maximum"

        lbl_single = _parse_quantity(raw_reg.get("singleDose"), allow_range=True, fallback_quote=reg_quote)
        lbl_freq = _parse_frequency(raw_reg.get("frequency"), allow_range=True, fallback_quote=reg_quote)
        lbl_daily_explicit = _parse_quantity(raw_reg.get("dailyDose"), allow_range=True, fallback_quote=reg_quote)
        lbl_max_daily = _parse_quantity(raw_reg.get("maxDailyDose"), allow_range=False, fallback_quote=reg_quote)
        lbl_max_single = _parse_quantity(raw_reg.get("maxSingleDose"), allow_range=False, fallback_quote=reg_quote)
        lbl_route = _parse_route(raw_reg.get("route"), allow_multiple=True, fallback_quote=reg_quote)
        lbl_duration = _parse_duration(raw_reg.get("duration"), allow_range=True, fallback_quote=reg_quote)

        # In a maximum-phase regimen, dailyDose/singleDose act as ceilings if maxDailyDose/maxSingleDose omitted
        if is_max_phase:
            if lbl_max_daily["status"] == "missing" and lbl_daily_explicit["status"] == "ok" and lbl_daily_explicit["maxBase"] is not None:
                lbl_max_daily = {
                    **lbl_daily_explicit,
                    "isExact": True,
                    "minBase": lbl_daily_explicit["maxBase"],
                    "maxBase": lbl_daily_explicit["maxBase"],
                    "rawMin": lbl_daily_explicit["rawMax"],
                    "rawMax": lbl_daily_explicit["rawMax"],
                }
            if lbl_max_single["status"] == "missing" and lbl_single["status"] == "ok" and lbl_single["maxBase"] is not None:
                lbl_max_single = {
                    **lbl_single,
                    "isExact": True,
                    "minBase": lbl_single["maxBase"],
                    "maxBase": lbl_single["maxBase"],
                    "rawMin": lbl_single["rawMax"],
                    "rawMax": lbl_single["rawMax"],
                }

        # Derive label daily dose if not explicitly provided
        lbl_daily_derived = _derive_daily_from_single_and_freq(lbl_single, lbl_freq)
        if lbl_daily_explicit["status"] == "ok":
            lbl_daily = lbl_daily_explicit
        elif lbl_daily_derived["status"] == "ok" and not is_max_phase:
            lbl_daily = lbl_daily_derived
        elif lbl_daily_explicit["status"] == "invalid":
            lbl_daily = lbl_daily_explicit
        else:
            lbl_daily = {"status": "missing"}

        # Check provenance quotes
        field_quotes = _dedup_quotes([
            reg_quote,
            lbl_single.get("sourceQuote"),
            lbl_freq.get("sourceQuote"),
            lbl_daily.get("sourceQuote"),
            lbl_max_daily.get("sourceQuote"),
            lbl_max_single.get("sourceQuote"),
            lbl_route.get("sourceQuote"),
            lbl_duration.get("sourceQuote"),
        ])
        if not field_quotes:
            missing_source_quotes.append(reg_id)

        # Population applicability
        if ord_pop and reg_pop and ord_pop != reg_pop:
            pop_applicable = False
            pop_reason = f"population mismatch: ordered {ord_pop!r} vs label {reg_pop!r}"
        else:
            pop_applicable = True
            pop_reason = None

        # Phase applicability (for dosing regimens vs maximum ceilings)
        if is_max_phase:
            phase_applicable_for_dosing = False
            phase_applicable_for_max = True
            phase_reason = "maximum-bound regimen"
        elif ord_phase and reg_phase and ord_phase != reg_phase:
            phase_applicable_for_dosing = False
            phase_applicable_for_max = False
            phase_reason = f"phase mismatch: ordered {ord_phase!r} vs label {reg_phase!r}"
        else:
            phase_applicable_for_dosing = True
            phase_applicable_for_max = True
            phase_reason = None

        # Condition evaluation
        cond_eval = _evaluate_condition(raw_reg.get("condition"), ordered_parsed, reg_quote)
        cond_satisfied = cond_eval["satisfied"] is True

        applicable_dosing = pop_applicable and phase_applicable_for_dosing and cond_satisfied
        applicable_max = pop_applicable and phase_applicable_for_max and cond_satisfied

        # Per-regimen dimension checks
        reg_checks: dict[str, dict[str, Any]] = {}

        if not is_max_phase and lbl_single["status"] == "ok" and ord_single["status"] == "ok":
            v, r, a = _compare_exact_against_qty(
                ord_single["minBase"], ord_single["family"], ord_single["baseUnit"], lbl_single, per_day=False
            )
            reg_checks["singleDose"] = {"verdict": v, "reason": r, "arithmetic": a, "sourceQuote": lbl_single.get("sourceQuote")}

        if not is_max_phase and ord_freq["status"] == "ok":
            if lbl_freq["status"] == "ok":
                v, r, a = _compare_freq(ord_freq, lbl_freq)
            elif lbl_freq["status"] == "invalid":
                v, r = VERDICT_UNCLEAR, lbl_freq["reason"]
                a = f"{reg_id} has an invalid label frequency ({r})"
            else:
                v, r = VERDICT_UNCLEAR, "missing_label_frequency"
                a = f"{reg_id} does not specify a label frequency"
            reg_checks["frequency"] = {"verdict": v, "reason": r, "arithmetic": a, "sourceQuote": lbl_freq.get("sourceQuote")}

        if not is_max_phase and lbl_daily["status"] == "ok" and ord_daily["status"] == "ok":
            v, r, a = _compare_exact_against_qty(
                ord_daily["minBase"], ord_daily["family"], ord_daily["baseUnit"], lbl_daily, per_day=True
            )
            # If daily amount matches/lies inside this regimen's daily dose, check schedule concordance!
            frequency_check = reg_checks.get("frequency")
            if v == VERDICT_MATCH and frequency_check and frequency_check["verdict"] == VERDICT_MISMATCH:
                v = VERDICT_WITHIN_RANGE_DIFF_SCHEDULE
                r = "within_daily_range_schedule_mismatch"
                a = f"{a}, but schedule differs ({frequency_check['arithmetic']})"
            reg_checks["dailyAmount"] = {"verdict": v, "reason": r, "arithmetic": a, "sourceQuote": lbl_daily.get("sourceQuote")}

        # Maximum checks (daily and/or single ceiling)
        max_subchecks: list[dict[str, Any]] = []
        if lbl_max_daily["status"] == "ok":
            if ord_daily["status"] == "ok":
                if ord_daily["family"] != lbl_max_daily["family"]:
                    max_subchecks.append({
                        "kind": "maxDailyDose",
                        "verdict": VERDICT_UNCLEAR,
                        "reason": "unconvertible_units",
                        "arithmetic": f"cannot compare ordered daily dose ({ord_daily['baseUnit']}/day) with maxDailyDose ({lbl_max_daily['baseUnit']}/day)",
                        "sourceQuote": lbl_max_daily.get("sourceQuote"),
                    })
                elif ord_daily["minBase"] <= lbl_max_daily["maxBase"]:
                    max_subchecks.append({
                        "kind": "maxDailyDose",
                        "verdict": VERDICT_MATCH,
                        "reason": "within_maximum",
                        "arithmetic": f"{_fmt_number(ord_daily['minBase'])} {ord_daily['baseUnit']}/day <= {_fmt_number(lbl_max_daily['maxBase'])} {lbl_max_daily['baseUnit']}/day (max)",
                        "sourceQuote": lbl_max_daily.get("sourceQuote"),
                    })
                else:
                    max_subchecks.append({
                        "kind": "maxDailyDose",
                        "verdict": VERDICT_MISMATCH,
                        "reason": "exceeds_max_daily_dose",
                        "arithmetic": f"{_fmt_number(ord_daily['minBase'])} {ord_daily['baseUnit']}/day > {_fmt_number(lbl_max_daily['maxBase'])} {lbl_max_daily['baseUnit']}/day (max)",
                        "sourceQuote": lbl_max_daily.get("sourceQuote"),
                    })
            else:
                max_subchecks.append({
                    "kind": "maxDailyDose",
                    "verdict": VERDICT_UNCLEAR,
                    "reason": "missing_ordered_daily_dose",
                    "arithmetic": f"ordered daily dose unavailable to check against max {_fmt_qty_with_conversion(lbl_max_daily)}/day",
                    "sourceQuote": lbl_max_daily.get("sourceQuote"),
                })

        if lbl_max_single["status"] == "ok":
            if ord_single["status"] == "ok":
                if ord_single["family"] != lbl_max_single["family"]:
                    max_subchecks.append({
                        "kind": "maxSingleDose",
                        "verdict": VERDICT_UNCLEAR,
                        "reason": "unconvertible_units",
                        "arithmetic": f"cannot compare ordered single dose ({ord_single['baseUnit']}) with maxSingleDose ({lbl_max_single['baseUnit']})",
                        "sourceQuote": lbl_max_single.get("sourceQuote"),
                    })
                elif ord_single["minBase"] <= lbl_max_single["maxBase"]:
                    max_subchecks.append({
                        "kind": "maxSingleDose",
                        "verdict": VERDICT_MATCH,
                        "reason": "within_maximum",
                        "arithmetic": f"{_fmt_number(ord_single['minBase'])} {ord_single['baseUnit']} <= {_fmt_number(lbl_max_single['maxBase'])} {lbl_max_single['baseUnit']} (max single)",
                        "sourceQuote": lbl_max_single.get("sourceQuote"),
                    })
                else:
                    max_subchecks.append({
                        "kind": "maxSingleDose",
                        "verdict": VERDICT_MISMATCH,
                        "reason": "exceeds_max_single_dose",
                        "arithmetic": f"{_fmt_number(ord_single['minBase'])} {ord_single['baseUnit']} > {_fmt_number(lbl_max_single['maxBase'])} {lbl_max_single['baseUnit']} (max single)",
                        "sourceQuote": lbl_max_single.get("sourceQuote"),
                    })
            else:
                max_subchecks.append({
                    "kind": "maxSingleDose",
                    "verdict": VERDICT_UNCLEAR,
                    "reason": "missing_ordered_single_dose",
                    "arithmetic": f"ordered single dose unavailable to check against max single {_fmt_qty_with_conversion(lbl_max_single)}",
                    "sourceQuote": lbl_max_single.get("sourceQuote"),
                })

        if max_subchecks:
            if any(c["verdict"] == VERDICT_MISMATCH for c in max_subchecks):
                mv = VERDICT_MISMATCH
                mr = next(c["reason"] for c in max_subchecks if c["verdict"] == VERDICT_MISMATCH)
            elif any(c["verdict"] == VERDICT_UNCLEAR for c in max_subchecks):
                mv = VERDICT_UNCLEAR
                mr = next(c["reason"] for c in max_subchecks if c["verdict"] == VERDICT_UNCLEAR)
            else:
                mv = VERDICT_MATCH
                mr = "within_maximum"
            reg_checks["maximum"] = {
                "verdict": mv,
                "reason": mr,
                "arithmetic": "; ".join(c["arithmetic"] for c in max_subchecks),
                "sourceQuote": _dedup_quotes([c.get("sourceQuote") for c in max_subchecks])[0] if _dedup_quotes([c.get("sourceQuote") for c in max_subchecks]) else reg_quote,
            }

        if lbl_route["status"] == "ok" and ord_route["status"] == "ok":
            o_r = ord_route["values"][0]
            l_rs = lbl_route["values"]
            if o_r in l_rs:
                reg_checks["route"] = {
                    "verdict": VERDICT_MATCH,
                    "reason": "exact_match",
                    "arithmetic": f"route {o_r!r} in {l_rs}",
                    "sourceQuote": lbl_route.get("sourceQuote"),
                }
            else:
                reg_checks["route"] = {
                    "verdict": VERDICT_MISMATCH,
                    "reason": "route_mismatch",
                    "arithmetic": f"route {o_r!r} not in {l_rs}",
                    "sourceQuote": lbl_route.get("sourceQuote"),
                }

        if lbl_duration["status"] == "ok" and ord_duration["status"] == "ok":
            v, r, a = _compare_duration(ord_duration, lbl_duration)
            reg_checks["duration"] = {"verdict": v, "reason": r, "arithmetic": a, "sourceQuote": lbl_duration.get("sourceQuote")}

        record = {
            "id": reg_id,
            "evidenceId": raw_reg.get("evidenceId"),
            "jurisdiction": raw_reg.get("jurisdiction"),
            "labelVersion": raw_reg.get("labelVersion"),
            "population": reg_pop,
            "phase": reg_phase,
            "sourceQuote": reg_quote,
            "applicableForDosing": applicable_dosing,
            "applicableForMaximum": applicable_max,
            "populationApplicable": pop_applicable,
            "phaseApplicable": phase_applicable_for_dosing if not is_max_phase else True,
            "condition": cond_eval,
            "checks": reg_checks,
            "_parsed": {
                "singleDose": lbl_single,
                "frequency": lbl_freq,
                "dailyDose": lbl_daily,
                "maxDailyDose": lbl_max_daily,
                "maxSingleDose": lbl_max_single,
                "route": lbl_route,
                "duration": lbl_duration,
                "maxSubchecks": max_subchecks,
                "isMaxPhase": is_max_phase,
                "popReason": pop_reason,
                "phaseReason": phase_reason,
            },
        }
        parsed_regimens.append(record)
        per_regimen.append({k: v for k, v in record.items() if k != "_parsed"})

    if missing_source_quotes:
        warnings.append(
            f"Label regimens missing sourceQuote: {', '.join(missing_source_quotes)}. "
            "Supply verbatim label quotes verified with locate_quote."
        )
    if not ord_pop and any(r["population"] for r in parsed_regimens):
        warnings.append("Ordered population was not specified; label regimens were evaluated without population filtering.")

    # 3. Aggregate verdicts across all 6 dimensions
    applicable_dosing_regs = [r for r in parsed_regimens if r["applicableForDosing"]]
    applicable_max_regs = [r for r in parsed_regimens if r["applicableForMaximum"]]
    # Any label regimen whose condition could not be evaluated (satisfied is None) may leave ambiguity
    unclear_cond_regs = [
        r for r in parsed_regimens
        if r["populationApplicable"] and r["phaseApplicable"] and r["condition"]["present"] and r["condition"]["satisfied"] is None
    ]

    def _entry_for(reg: dict[str, Any], check: dict[str, Any]) -> dict[str, Any]:
        return {
            "regimenId": reg["id"],
            "evidenceId": reg["evidenceId"],
            "phase": reg["phase"],
            "verdict": check["verdict"],
            "arithmetic": check["arithmetic"],
            "sourceQuote": check.get("sourceQuote") or reg["sourceQuote"],
        }

    # --- Dimension 1: singleDose ---
    dim_single = _aggregate_simple_dimension(
        ordered_field=ord_single,
        missing_ordered_reason="missing_ordered_single_dose",
        invalid_ordered_reason=ord_single.get("reason", "invalid_ordered_single_dose"),
        dim_key="singleDose",
        applicable_regs=applicable_dosing_regs,
        unclear_cond_regs=unclear_cond_regs,
        all_regs=parsed_regimens,
        entry_fn=_entry_for,
        ordered_display=_fmt_qty_with_conversion(ord_single) if ord_single["status"] == "ok" else None,
        label_missing_reason="missing_label_single_dose",
    )

    # --- Dimension 2: frequency ---
    # Core F4 invariant: frequency is "match" ONLY when an applicable label regimen
    # explicitly specifies a frequency matching the ordered frequency. Daily amount
    # agreement or being within bounds NEVER grants a frequency match.
    # An applicable row without a usable frequency leaves the schedule unclear
    # when other applicable rows only specify differing schedules.
    dim_freq = _aggregate_simple_dimension(
        ordered_field=ord_freq,
        missing_ordered_reason="missing_ordered_frequency",
        invalid_ordered_reason=ord_freq.get("reason", "invalid_ordered_frequency"),
        dim_key="frequency",
        applicable_regs=applicable_dosing_regs,
        unclear_cond_regs=unclear_cond_regs,
        all_regs=parsed_regimens,
        entry_fn=_entry_for,
        ordered_display=ord_freq["display"] if ord_freq["status"] == "ok" else None,
        label_missing_reason="missing_label_frequency",
    )
    # Include unmet-condition regimens that had a matching frequency in the arithmetic explanation
    # so the reviewer immediately sees why e.g. >2000 mg/day TID did not apply.
    unmet_freq_notes: list[str] = []
    if dim_freq["verdict"] != VERDICT_MATCH and ord_freq["status"] == "ok":
        for reg in parsed_regimens:
            if reg["condition"]["present"] and reg["condition"]["satisfied"] is False:
                if "frequency" in reg["checks"] and reg["checks"]["frequency"]["verdict"] == VERDICT_MATCH:
                    unmet_freq_notes.append(
                        f"{reg['id']} ({reg['checks']['frequency']['arithmetic']}) not applicable: {reg['condition']['arithmetic']}"
                    )
        if unmet_freq_notes:
            dim_freq["arithmetic"] = f"{dim_freq['arithmetic']}; {'; '.join(unmet_freq_notes)}"
            dim_freq["excludedByCondition"] = unmet_freq_notes

    # --- Dimension 4: maximum (computed before dailyAmount so dailyAmount knows max bounds) ---
    dim_max = _aggregate_maximum(
        ord_single=ord_single,
        ord_daily=ord_daily,
        applicable_max_regs=applicable_max_regs,
        all_regs=parsed_regimens,
        entry_fn=_entry_for,
    )

    # --- Dimension 3: dailyAmount ---
    dim_daily = _aggregate_daily_amount(
        ord_daily=ord_daily,
        ord_daily_note=ord_daily_note,
        ord_freq=ord_freq,
        ord_phase=ord_phase,
        dim_freq=dim_freq,
        applicable_dosing_regs=applicable_dosing_regs,
        applicable_max_regs=applicable_max_regs,
        unclear_cond_regs=unclear_cond_regs,
        all_regs=parsed_regimens,
        entry_fn=_entry_for,
    )

    # --- Dimension 5: route ---
    dim_route = _aggregate_simple_dimension(
        ordered_field=ord_route,
        missing_ordered_reason="missing_ordered_route",
        invalid_ordered_reason=ord_route.get("reason", "invalid_ordered_route"),
        dim_key="route",
        applicable_regs=applicable_dosing_regs + [r for r in applicable_max_regs if r not in applicable_dosing_regs],
        unclear_cond_regs=unclear_cond_regs,
        all_regs=parsed_regimens,
        entry_fn=_entry_for,
        ordered_display=ord_route["values"][0] if ord_route["status"] == "ok" else None,
        label_missing_reason="missing_label_route",
    )

    # --- Dimension 6: duration ---
    dim_duration = _aggregate_simple_dimension(
        ordered_field=ord_duration,
        missing_ordered_reason="missing_ordered_duration",
        invalid_ordered_reason=ord_duration.get("reason", "invalid_ordered_duration"),
        dim_key="duration",
        applicable_regs=applicable_dosing_regs + [r for r in applicable_max_regs if r not in applicable_dosing_regs],
        unclear_cond_regs=unclear_cond_regs,
        all_regs=parsed_regimens,
        entry_fn=_entry_for,
        ordered_display=_fmt_qty_with_conversion(ord_duration) if ord_duration["status"] == "ok" else None,
        label_missing_reason="missing_label_duration",
    )

    dimensions = {
        "singleDose": dim_single,
        "frequency": dim_freq,
        "dailyAmount": dim_daily,
        "maximum": dim_max,
        "route": dim_route,
        "duration": dim_duration,
    }

    # Check whether any single applicable label regimen simultaneously matches all compared dosing dimensions
    coupled_match_ids: list[str] = []
    for reg in applicable_dosing_regs:
        checks = reg["checks"]
        if not checks:
            continue
        if all(c["verdict"] == VERDICT_MATCH for c in checks.values()):
            # Must match every present core dosing dimension (singleDose, frequency, dailyAmount) when present on ordered
            core_ok = True
            for k, ofield in (("singleDose", ord_single), ("frequency", ord_freq), ("dailyAmount", ord_daily)):
                if ofield["status"] == "ok" and k in checks and checks[k]["verdict"] != VERDICT_MATCH:
                    core_ok = False
            if core_ok and (
                (ord_freq["status"] != "ok" or "frequency" in checks)
                and (ord_daily["status"] != "ok" or "dailyAmount" in checks)
            ):
                coupled_match_ids.append(reg["id"])

    # Deterministic mapping into offlabel_evidence_packet labelComparisons axes
    guidance = _build_label_comparison_guidance(dimensions)

    return {
        "comparator": "evimed-offlabel-regimen-comparator",
        "comparatorVersion": COMPARATOR_VERSION,
        "ordered": ordered_summary,
        "dimensions": dimensions,
        "coupledRegimenMatch": {
            "matched": bool(coupled_match_ids),
            "matchedRegimenIds": coupled_match_ids,
        },
        "labelComparisonGuidance": guidance,
        "perRegimen": per_regimen,
        "provenanceComplete": len(missing_source_quotes) == 0,
        "missingSourceQuotes": missing_source_quotes,
        "warnings": warnings,
    }


def _aggregate_simple_dimension(
    *,
    ordered_field: dict[str, Any],
    missing_ordered_reason: str,
    invalid_ordered_reason: str,
    dim_key: str,
    applicable_regs: list[dict[str, Any]],
    unclear_cond_regs: list[dict[str, Any]],
    all_regs: list[dict[str, Any]],
    entry_fn: Any,
    ordered_display: str | None,
    label_missing_reason: str,
) -> dict[str, Any]:
    if ordered_field["status"] == "missing":
        return {
            "verdict": VERDICT_UNCLEAR,
            "reason": missing_ordered_reason,
            "ordered": None,
            "arithmetic": f"ordered {dim_key} is missing",
            "matchedRegimenIds": [],
            "comparedRegimens": [],
            "sourceQuotes": [],
        }
    if ordered_field["status"] == "invalid":
        detail = ordered_field.get("detail") or invalid_ordered_reason
        return {
            "verdict": VERDICT_UNCLEAR,
            "reason": invalid_ordered_reason,
            "ordered": None,
            "arithmetic": f"ordered {dim_key} invalid: {detail}",
            "matchedRegimenIds": [],
            "comparedRegimens": [],
            "sourceQuotes": [],
        }
    if not all_regs:
        return {
            "verdict": VERDICT_UNCLEAR,
            "reason": "no_label_regimens",
            "ordered": ordered_display,
            "arithmetic": f"ordered {dim_key} = {ordered_display}; no label regimens supplied",
            "matchedRegimenIds": [],
            "comparedRegimens": [],
            "sourceQuotes": [],
        }
    if not applicable_regs:
        return {
            "verdict": VERDICT_UNCLEAR,
            "reason": "no_applicable_label_regimen",
            "ordered": ordered_display,
            "arithmetic": f"ordered {dim_key} = {ordered_display}; no applicable label regimen for population/phase/condition",
            "matchedRegimenIds": [],
            "comparedRegimens": [],
            "sourceQuotes": [],
        }

    compared = []
    matches = []
    mismatches = []
    unclears = []
    invalid_label_fields = []
    for reg in applicable_regs:
        if dim_key in reg["checks"]:
            check = reg["checks"][dim_key]
            entry = entry_fn(reg, check)
            compared.append(entry)
            if check["verdict"] == VERDICT_MATCH:
                matches.append(entry)
            elif check["verdict"] == VERDICT_MISMATCH:
                mismatches.append(entry)
            else:
                unclears.append((entry, check["reason"]))
        elif reg["_parsed"][dim_key]["status"] == "invalid":
            invalid_label_fields.append((reg, reg["_parsed"][dim_key]["reason"]))

    quotes = _dedup_quotes([c["sourceQuote"] for c in compared])

    if matches:
        return {
            "verdict": VERDICT_MATCH,
            "reason": "exact_match",
            "ordered": ordered_display,
            "arithmetic": "; ".join(c["arithmetic"] for c in matches),
            "matchedRegimenIds": [c["regimenId"] for c in matches],
            "comparedRegimens": compared,
            "sourceQuotes": _dedup_quotes([c["sourceQuote"] for c in matches]),
        }
    if unclears:
        return {
            "verdict": VERDICT_UNCLEAR,
            "reason": unclears[0][1],
            "ordered": ordered_display,
            "arithmetic": "; ".join(c["arithmetic"] for c in compared),
            "matchedRegimenIds": [],
            "comparedRegimens": compared,
            "sourceQuotes": quotes,
        }
    if invalid_label_fields and not mismatches:
        reasons = "; ".join(f"{r['id']}: {reason}" for r, reason in invalid_label_fields)
        return {
            "verdict": VERDICT_UNCLEAR,
            "reason": invalid_label_fields[0][1],
            "ordered": ordered_display,
            "arithmetic": f"ordered {dim_key} = {ordered_display}; unconvertible or invalid label {dim_key} ({reasons})",
            "matchedRegimenIds": [],
            "comparedRegimens": compared,
            "sourceQuotes": _dedup_quotes([r["sourceQuote"] for r, _ in invalid_label_fields]),
        }
    if mismatches:
        # An unresolved condition can hide a matching schedule or a schedule
        # the label leaves unspecified.
        blocking_verdicts = (VERDICT_MATCH, VERDICT_UNCLEAR) if dim_key == "frequency" else (VERDICT_MATCH,)
        unresolved = [
            r for r in unclear_cond_regs
            if dim_key in r["checks"] and r["checks"][dim_key]["verdict"] in blocking_verdicts
        ]
        if unresolved:
            return {
                "verdict": VERDICT_UNCLEAR,
                "reason": "conditional_regimen_unresolved",
                "ordered": ordered_display,
                "arithmetic": "; ".join(c["arithmetic"] for c in mismatches) + "; conditional label regimen could not be evaluated",
                "matchedRegimenIds": [],
                "comparedRegimens": compared,
                "sourceQuotes": _dedup_quotes(quotes + [
                    r["condition"].get("sourceQuote") or r["sourceQuote"] for r in unresolved
                ]),
            }
        return {
            "verdict": VERDICT_MISMATCH,
            "reason": f"{dim_key}_mismatch" if dim_key != "frequency" else "schedule_mismatch",
            "ordered": ordered_display,
            "arithmetic": "; ".join(c["arithmetic"] for c in mismatches),
            "matchedRegimenIds": [],
            "comparedRegimens": compared,
            "sourceQuotes": quotes,
        }
    return {
        "verdict": VERDICT_UNCLEAR,
        "reason": label_missing_reason,
        "ordered": ordered_display,
        "arithmetic": f"ordered {dim_key} = {ordered_display}; no applicable label regimen specifies {dim_key}",
        "matchedRegimenIds": [],
        "comparedRegimens": [],
        "sourceQuotes": [],
    }


def _aggregate_maximum(
    *,
    ord_single: dict[str, Any],
    ord_daily: dict[str, Any],
    applicable_max_regs: list[dict[str, Any]],
    all_regs: list[dict[str, Any]],
    entry_fn: Any,
) -> dict[str, Any]:
    ordered_parts = []
    if ord_daily["status"] == "ok":
        ordered_parts.append(f"{_fmt_number(ord_daily['minBase'])} {ord_daily['baseUnit']}/day")
    if ord_single["status"] == "ok":
        ordered_parts.append(f"{_fmt_qty_with_conversion(ord_single)}/dose")
    ordered_disp = "; ".join(ordered_parts) if ordered_parts else None

    if not all_regs:
        return {
            "verdict": VERDICT_UNCLEAR,
            "reason": "no_label_regimens",
            "ordered": ordered_disp,
            "arithmetic": "no label regimens supplied",
            "matchedRegimenIds": [],
            "comparedRegimens": [],
            "sourceQuotes": [],
        }

    compared = []
    mismatches = []
    unclears = []
    matches = []
    for reg in applicable_max_regs:
        if "maximum" in reg["checks"]:
            check = reg["checks"]["maximum"]
            entry = entry_fn(reg, check)
            compared.append(entry)
            if check["verdict"] == VERDICT_MISMATCH:
                mismatches.append(entry)
            elif check["verdict"] == VERDICT_UNCLEAR:
                unclears.append((entry, check["reason"]))
            else:
                matches.append(entry)

    quotes = _dedup_quotes([c["sourceQuote"] for c in compared])
    if not compared:
        return {
            "verdict": VERDICT_UNCLEAR,
            "reason": "missing_label_maximum",
            "ordered": ordered_disp,
            "arithmetic": f"ordered = {ordered_disp or 'missing'}; no applicable label regimen specifies a maximum dose",
            "matchedRegimenIds": [],
            "comparedRegimens": [],
            "sourceQuotes": [],
        }
    if mismatches:
        return {
            "verdict": VERDICT_MISMATCH,
            "reason": "exceeds_maximum",
            "ordered": ordered_disp,
            "arithmetic": "; ".join(c["arithmetic"] for c in mismatches),
            "matchedRegimenIds": [],
            "comparedRegimens": compared,
            "sourceQuotes": _dedup_quotes([c["sourceQuote"] for c in mismatches]),
        }
    if unclears:
        return {
            "verdict": VERDICT_UNCLEAR,
            "reason": unclears[0][1],
            "ordered": ordered_disp,
            "arithmetic": "; ".join(c["arithmetic"] for c in compared),
            "matchedRegimenIds": [],
            "comparedRegimens": compared,
            "sourceQuotes": quotes,
        }
    return {
        "verdict": VERDICT_MATCH,
        "reason": "within_maximum",
        "ordered": ordered_disp,
        "arithmetic": "; ".join(c["arithmetic"] for c in matches),
        "matchedRegimenIds": [c["regimenId"] for c in matches],
        "comparedRegimens": compared,
        "sourceQuotes": quotes,
    }


def _aggregate_daily_amount(
    *,
    ord_daily: dict[str, Any],
    ord_daily_note: str | None,
    ord_freq: dict[str, Any],
    ord_phase: str | None,
    dim_freq: dict[str, Any],
    applicable_dosing_regs: list[dict[str, Any]],
    applicable_max_regs: list[dict[str, Any]],
    unclear_cond_regs: list[dict[str, Any]],
    all_regs: list[dict[str, Any]],
    entry_fn: Any,
) -> dict[str, Any]:
    if ord_daily["status"] == "missing":
        return {
            "verdict": VERDICT_UNCLEAR,
            "reason": "missing_ordered_daily_dose",
            "ordered": None,
            "arithmetic": "ordered daily amount cannot be computed (missing singleDose/frequency and dailyDose)",
            "matchedRegimenIds": [],
            "comparedRegimens": [],
            "sourceQuotes": [],
        }
    if ord_daily["status"] == "invalid":
        return {
            "verdict": VERDICT_UNCLEAR,
            "reason": ord_daily.get("reason", "invalid_ordered_daily_dose"),
            "ordered": None,
            "arithmetic": ord_daily.get("detail") or "ordered daily amount is invalid",
            "matchedRegimenIds": [],
            "comparedRegimens": [],
            "sourceQuotes": [],
        }

    ordered_disp = ord_daily_note or f"{_fmt_number(ord_daily['minBase'])} {ord_daily['baseUnit']}/day"
    if not all_regs:
        return {
            "verdict": VERDICT_UNCLEAR,
            "reason": "no_label_regimens",
            "ordered": ordered_disp,
            "arithmetic": f"{ordered_disp}; no label regimens supplied",
            "matchedRegimenIds": [],
            "comparedRegimens": [],
            "sourceQuotes": [],
        }
    if not applicable_dosing_regs and not applicable_max_regs:
        return {
            "verdict": VERDICT_UNCLEAR,
            "reason": "no_applicable_label_regimen",
            "ordered": ordered_disp,
            "arithmetic": f"{ordered_disp}; no applicable label regimen for population/phase/condition",
            "matchedRegimenIds": [],
            "comparedRegimens": [],
            "sourceQuotes": [],
        }

    compared = []
    full_matches = []
    within_diff_sched = []
    mismatches = []
    unclears = []

    for reg in applicable_dosing_regs:
        if "dailyAmount" not in reg["checks"]:
            continue
        check = reg["checks"]["dailyAmount"]
        entry = entry_fn(reg, check)
        compared.append(entry)
        if check["verdict"] == VERDICT_MATCH:
            full_matches.append(entry)
        elif check["verdict"] == VERDICT_WITHIN_RANGE_DIFF_SCHEDULE:
            within_diff_sched.append(entry)
        elif check["verdict"] == VERDICT_MISMATCH:
            mismatches.append(entry)
        else:
            unclears.append((entry, check["reason"]))

    quotes = _dedup_quotes([c["sourceQuote"] for c in compared])

    if full_matches:
        return {
            "verdict": VERDICT_MATCH,
            "reason": "exact_match",
            "ordered": ordered_disp,
            "arithmetic": f"{ordered_disp}; " + "; ".join(c["arithmetic"] for c in full_matches),
            "matchedRegimenIds": [c["regimenId"] for c in full_matches],
            "comparedRegimens": compared,
            "sourceQuotes": _dedup_quotes([c["sourceQuote"] for c in full_matches]),
        }

    if within_diff_sched:
        return {
            "verdict": VERDICT_WITHIN_RANGE_DIFF_SCHEDULE,
            "reason": "within_daily_range_schedule_mismatch",
            "ordered": ordered_disp,
            "arithmetic": f"{ordered_disp}; " + "; ".join(c["arithmetic"] for c in within_diff_sched),
            "matchedRegimenIds": [],
            "comparedRegimens": compared,
            "sourceQuotes": _dedup_quotes([c["sourceQuote"] for c in within_diff_sched]),
        }

    # Check implied daily span [min applicable labelled daily dose, applicable maxDailyDose]
    # when ordered phase is NOT restricted to a starting/initial/loading phase.
    # A daily amount inside this span NEVER becomes a plain "match" without an explicit daily range;
    # when the schedule differs from labelled schedules, it is "within-range-but-different-schedule".
    same_family_lows: list[tuple[Fraction, dict[str, Any]]] = []
    for reg in applicable_dosing_regs:
        ld = reg["_parsed"]["dailyDose"]
        if ld["status"] == "ok" and ld["family"] == ord_daily["family"] and ld["minBase"] is not None:
            same_family_lows.append((ld["minBase"], reg))
    same_family_maxes: list[tuple[Fraction, dict[str, Any]]] = []
    for reg in applicable_max_regs:
        lm = reg["_parsed"]["maxDailyDose"]
        if lm["status"] == "ok" and lm["family"] == ord_daily["family"] and lm["maxBase"] is not None:
            same_family_maxes.append((lm["maxBase"], reg))

    if (
        ord_phase not in _RESTRICTED_STARTING_PHASES
        and same_family_lows
        and same_family_maxes
    ):
        min_daily, min_reg = min(same_family_lows, key=lambda pair: pair[0])
        max_daily, max_reg = min(same_family_maxes, key=lambda pair: pair[0])
        if min_daily <= ord_daily["minBase"] <= max_daily:
            span_quotes = _dedup_quotes(quotes + [min_reg["sourceQuote"], max_reg["sourceQuote"]])
            span_desc = (
                f"{_fmt_number(ord_daily['minBase'])} {ord_daily['baseUnit']}/day lies within labelled daily span "
                f"[{_fmt_number(min_daily)}, {_fmt_number(max_daily)}] {ord_daily['baseUnit']}/day "
                f"({min_reg['id']} to {max_reg['id']})"
            )
            if dim_freq["verdict"] == VERDICT_MISMATCH:
                return {
                    "verdict": VERDICT_WITHIN_RANGE_DIFF_SCHEDULE,
                    "reason": "within_daily_range_schedule_mismatch",
                    "ordered": ordered_disp,
                    "arithmetic": (
                        f"{ordered_disp}; {span_desc}, but ordered frequency ({ord_freq['display']}) "
                        f"does not match applicable labelled schedules ({dim_freq['arithmetic']})"
                    ),
                    "matchedRegimenIds": [],
                    "comparedRegimens": compared,
                    "sourceQuotes": span_quotes,
                }
            # Schedule matched or was unspecified, yet no explicit labelled daily range covered this value
            return {
                "verdict": VERDICT_UNCLEAR,
                "reason": "within_implied_span_no_explicit_daily_range",
                "ordered": ordered_disp,
                "arithmetic": f"{ordered_disp}; {span_desc}, with no explicit labelled daily range for this value",
                "matchedRegimenIds": [],
                "comparedRegimens": compared,
                "sourceQuotes": span_quotes,
            }

    if unclears:
        return {
            "verdict": VERDICT_UNCLEAR,
            "reason": unclears[0][1],
            "ordered": ordered_disp,
            "arithmetic": f"{ordered_disp}; " + "; ".join(c["arithmetic"] for c in compared),
            "matchedRegimenIds": [],
            "comparedRegimens": compared,
            "sourceQuotes": quotes,
        }

    if mismatches:
        if any("dailyAmount" in r["checks"] and r["checks"]["dailyAmount"]["verdict"] == VERDICT_MATCH for r in unclear_cond_regs):
            return {
                "verdict": VERDICT_UNCLEAR,
                "reason": "conditional_regimen_unresolved",
                "ordered": ordered_disp,
                "arithmetic": f"{ordered_disp}; " + "; ".join(c["arithmetic"] for c in mismatches) + "; conditional label regimen could not be evaluated",
                "matchedRegimenIds": [],
                "comparedRegimens": compared,
                "sourceQuotes": quotes,
            }
        extra = ""
        if same_family_maxes:
            max_daily, max_reg = min(same_family_maxes, key=lambda pair: pair[0])
            if ord_daily["minBase"] <= max_daily:
                extra = f" (within maximum {_fmt_number(max_daily)} {ord_daily['baseUnit']}/day from {max_reg['id']})"
        return {
            "verdict": VERDICT_MISMATCH,
            "reason": "daily_amount_mismatch",
            "ordered": ordered_disp,
            "arithmetic": f"{ordered_disp}; " + "; ".join(c["arithmetic"] for c in mismatches) + extra,
            "matchedRegimenIds": [],
            "comparedRegimens": compared,
            "sourceQuotes": quotes,
        }

    # Only maximums were present (no dosing dailyAmount on applicable regimens)
    if same_family_maxes:
        max_daily, max_reg = min(same_family_maxes, key=lambda pair: pair[0])
        if ord_daily["minBase"] > max_daily:
            return {
                "verdict": VERDICT_MISMATCH,
                "reason": "exceeds_max_daily_dose",
                "ordered": ordered_disp,
                "arithmetic": f"{ordered_disp}; exceeds maxDailyDose {_fmt_number(max_daily)} {ord_daily['baseUnit']}/day ({max_reg['id']})",
                "matchedRegimenIds": [],
                "comparedRegimens": compared,
                "sourceQuotes": _dedup_quotes([max_reg["sourceQuote"]]),
            }

    return {
        "verdict": VERDICT_UNCLEAR,
        "reason": "missing_label_daily_dose",
        "ordered": ordered_disp,
        "arithmetic": f"{ordered_disp}; no applicable label regimen specifies a target daily dose",
        "matchedRegimenIds": [],
        "comparedRegimens": compared,
        "sourceQuotes": quotes,
    }


def _build_label_comparison_guidance(dimensions: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Map comparator dimensions to offlabel_evidence_packet labelComparisons statuses."""
    single_v = dimensions["singleDose"]["verdict"]
    daily_v = dimensions["dailyAmount"]["verdict"]
    max_v = dimensions["maximum"]["verdict"]
    freq_v = dimensions["frequency"]["verdict"]
    route_v = dimensions["route"]["verdict"]
    dur_v = dimensions["duration"]["verdict"]

    # Dose combines singleDose, dailyAmount and maximum without letting a within-range
    # daily amount hide a single-dose mismatch, maximum violation, or schedule conflict.
    max_ok = max_v == VERDICT_MATCH or (
        max_v == VERDICT_UNCLEAR and dimensions["maximum"]["reason"] == "missing_label_maximum"
    )
    if VERDICT_MISMATCH in (single_v, daily_v, max_v):
        dose_status = "mismatch"
    elif daily_v == VERDICT_WITHIN_RANGE_DIFF_SCHEDULE:
        dose_status = "unclear"
    elif daily_v == VERDICT_MATCH and max_ok and (
        single_v == VERDICT_MATCH
        or (single_v == VERDICT_UNCLEAR and dimensions["singleDose"]["reason"] == "missing_label_single_dose")
    ):
        dose_status = "match"
    else:
        dose_status = "unclear"

    def _direct(verdict: str) -> str:
        if verdict == VERDICT_MATCH:
            return "match"
        if verdict == VERDICT_MISMATCH:
            return "mismatch"
        return "unclear"

    return {
        "dose": {
            "status": dose_status,
            "basis": {
                "singleDose": single_v,
                "dailyAmount": daily_v,
                "maximum": max_v,
            },
            "rationale": (
                f"singleDose={single_v} ({dimensions['singleDose']['arithmetic']}); "
                f"dailyAmount={daily_v} ({dimensions['dailyAmount']['arithmetic']}); "
                f"maximum={max_v} ({dimensions['maximum']['arithmetic']})"
            ),
        },
        "frequency": {
            "status": _direct(freq_v),
            "basis": {"frequency": freq_v},
            "rationale": f"frequency={freq_v} ({dimensions['frequency']['arithmetic']})",
        },
        "route": {
            "status": _direct(route_v),
            "basis": {"route": route_v},
            "rationale": f"route={route_v} ({dimensions['route']['arithmetic']})",
        },
        "duration": {
            "status": _direct(dur_v),
            "basis": {"duration": dur_v},
            "rationale": f"duration={dur_v} ({dimensions['duration']['arithmetic']})",
        },
    }


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Deterministically compare an ordered dosing regimen against structured label regimens.",
    )
    parser.add_argument(
        "--input",
        "-i",
        required=True,
        type=Path,
        help="Path to the JSON input file containing 'ordered' and 'labelRegimens' (or '-' for stdin).",
    )
    parser.add_argument(
        "--output",
        "-o",
        type=Path,
        help="Optional path to write the JSON regimen comparison work file (e.g. regimen-comparison.json).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    if str(args.input) == "-":
        raw_text = sys.stdin.read()
    else:
        raw_text = args.input.read_text(encoding="utf-8")
    payload = json.loads(raw_text)
    result = compare_regimen(payload)
    encoded = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.output is not None:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(encoded, encoding="utf-8")
    sys.stdout.write(encoded)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
