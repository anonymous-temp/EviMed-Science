"""INV-14: the restricted row predicate of the spend windows selects every row that can count (Z3).

`apps/server/src/usageLedger.mjs` sums four arms (`SPEND_WINDOW_SUMS`) and, in `reserveModel`, a fifth
(`run_committed`), but reads only the rows `RECENT_OR_OPEN_ROWS($2) OR run_id=$3` admits (round-1 fix, 2026-12-10).
The proof: for every row and every decision instant, if any arm would add a non-zero amount for the row, the
predicate admits the row. Restricting the scan therefore never changes a sum, for every limit configuration
(the limits only decide whether the sums are read, `INV-10`).

Interval semantics: `timestamptz - interval '24 hours'` is exactly 86 400 s; `- interval '7 days'` is calendar days
in the session time zone, so across a daylight-saving change it is 7 days ± 1 hour. Both are modelled.
Amounts are non-negative (CHECK constraints in usagePersistence.mjs), so "adds a non-zero amount" is "the arm's
condition holds"; the proof does not depend on the amount.

Exit status 0 when every implication is proved (`unsat` for its negation), 1 otherwise.
"""
from __future__ import annotations

import sys

from z3 import And, Bool, Bools, If, Int, Ints, Not, Or, Solver, String, StringVal, sat, unsat

DAY = 86_400
HOUR = 3_600


def main() -> int:
    created, expires, now, week = Ints("created expires now week")
    run_matches = Bool("run_matches")  # run_id = $3 (false when $3 is NULL: NULL = x is not true)
    status = String("status")
    statuses = [StringVal(name) for name in ("reserved", "settled", "uncertain", "released")]

    week_ok = And(week >= 7 * DAY - HOUR, week <= 7 * DAY + HOUR)
    # openCostPredicate(window, $2): (status='reserved' AND expires > $2) OR (status='uncertain' AND created >= $2 - window)
    def open_cost(window):
        return Or(And(status == StringVal("reserved"), expires > now), And(status == StringVal("uncertain"), created >= now - window))

    arms = {
        "day_settled": And(status == StringVal("settled"), created >= now - DAY),
        "week_settled": And(status == StringVal("settled"), created >= now - week),
        "day_open": open_cost(DAY),
        "week_open": open_cost(week),
        # reserveModel: run_id=$3 AND status='settled' THEN actual_cost WHEN run_id=$3 AND openCost(week) THEN …
        "run_committed": And(run_matches, Or(status == StringVal("settled"), open_cost(week))),
    }
    # RECENT_OR_OPEN_ROWS($2): (created_at >= $2 - interval '7 days' OR status='reserved'); reserveModel adds OR run_id=$3.
    admitted_assert = Or(created >= now - week, status == StringVal("reserved"))
    admitted_reserve = Or(admitted_assert, run_matches)

    failures = 0
    for name, condition in arms.items():
        for label, admitted in (("assertWithinLimits", admitted_assert), ("reserveModel", admitted_reserve)):
            if name == "run_committed" and label == "assertWithinLimits":
                continue  # assertWithinLimits has no run arm
            solver = Solver()
            solver.add(week_ok, Or(*[status == item for item in statuses]), condition, Not(admitted))
            verdict = solver.check()
            if verdict == unsat:
                print(f"PROVED  {label}: arm {name} ⇒ restricted predicate")
            else:
                failures += 1
                print(f"REFUTED {label}: arm {name} counts a row the predicate drops: {solver.model() if verdict == sat else verdict}")

    # The module budget (reserveModel, moduleLimit) reads `created_at >= $2 - interval '24 hours'` only. Its open arm
    # counts a reservation while it is open; that is inside the window because a reservation lives at most 24 h
    # (`productInteger(ttlMs, 60_000, 24*60*60_000)`) and is created at `$2` of its own reservation.
    ttl = Int("ttl")
    solver = Solver()
    solver.add(ttl >= 60, ttl <= DAY, expires == created + ttl, created <= now, status == StringVal("reserved"), expires > now,
               Not(created >= now - DAY))
    verdict = solver.check()
    if verdict == unsat:
        print("PROVED  module budget: an open reservation is inside its 24-hour window")
    else:
        failures += 1
        print(f"REFUTED module budget: an open reservation falls outside the window: {solver.model()}")

    if failures:
        print(f"{failures} implication(s) refuted")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
