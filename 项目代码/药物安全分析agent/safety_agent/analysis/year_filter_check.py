"""Years the role and route filters nearly empty (round-2 finding D1-3).

A live drug count with the role/route filters on can collapse in a year whose
reports lack the filtered field (a different E2B revision stores the route
differently, for example). The ratios of such a year are then computed on a
fraction of its reports while the report presents them as complete. The check
compares each year with and without the filters and names the years that fall
well below the other years' retained share. It is a label on the result, never
a condition for the analysis.
"""

from __future__ import annotations

from statistics import median

from safety_agent.analysis.models import CountBucket

#: A year is reported when its retained share is below this fraction of the
#: median retained share of the other years (or it is empty while the
#: unfiltered year is not).
RELATIVE_FLOOR = 0.5


def collapsed_years(
    filtered: list[CountBucket], unfiltered: list[CountBucket]
) -> list[dict]:
    """Years whose filtered count is far below the unfiltered one, with both counts."""
    without = {bucket.term: bucket.count for bucket in unfiltered}
    shares: dict[str, float] = {}
    for bucket in filtered:
        base = without.get(bucket.term, 0)
        if base > 0:
            shares[bucket.term] = bucket.count / base
    if not shares:
        return []
    typical = median(shares.values())
    by_year = {bucket.term: bucket.count for bucket in filtered}
    flagged = []
    for year, share in sorted(shares.items()):
        count = by_year[year]
        if count == 0 or share < RELATIVE_FLOOR * typical:
            flagged.append(
                {"year": year, "filtered": count, "unfiltered": without[year],
                 "retained_share": share, "typical_share": typical}
            )
    return flagged
