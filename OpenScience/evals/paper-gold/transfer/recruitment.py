"""Offline checks for one nested, deduplicated recruitment cohort.

The caller establishes that screening precedes eligibility, invitation,
consent and enrollment. Do not use on quota sampling with consent before
screening, or on cumulative contacts with repeat participants. The optional
target is a planned enrollment count. Thresholds are stated proportions.
"""
from fractions import Fraction

from paired import check


def recruitment(*, screened, enrolled, eligible=None, unassessed=0, invited=None,
                consented=None, target=None, projected_screens=None, planned=None, exploratory=None):
    """Keep rates and the provenance of any feasibility criterion separate.

    'eligible' counts confirmed eligible people. Those not assessed have
    unknown eligibility and are outside the observed enrollment numerator.
    The bounds are best and worst completions of that missing count, without
    a probability model or an assumption that a larger site can match them.
    """
    counts = dict(screened=screened, eligible=eligible, invited=invited,
                  consented=consented, enrolled=enrolled, target=target)
    check(all(type(n) is int and n >= 0 for n in (screened, enrolled, unassessed)), "invalid-count")
    check(all(n is None or (type(n) is int and n >= 0)
              for n in (*counts.values(), projected_screens)) and target != 0, "invalid-count")
    check(not unassessed or (eligible is not None and eligible+unassessed <= screened),
          "invalid-eligibility-count")
    known = [n for n in (screened, eligible, invited, consented, enrolled) if n is not None]
    check(known == sorted(known, reverse=True), "non-nested-stages")

    def rate(top, bottom, extra=0):
        n, d = counts[top], counts[bottom]
        result = dict(numerator=top, denominator=bottom, range=None)
        if n is None or d is None:
            return dict(result, status="unreported")
        if not d:
            return dict(result, status="possibly-empty" if extra else "empty")
        return dict(result, status="bounded" if extra and n else "identified",
                    range=[str(Fraction(n, d+extra)), str(Fraction(n, d))])

    rates = dict(screeningYield=rate("enrolled", "screened"),
                 eligibleYield=rate("enrolled", "eligible", unassessed),
                 consent=rate("consented", "invited"),
                 targetAttainment=rate("enrolled", "target"))

    def compare(rule):
        if rule is None:
            return dict(status="unspecified")
        check(isinstance(rule, (list, tuple)) and len(rule) == 2 and
              isinstance(rule[0], str) and rule[0] in rates and isinstance(rule[1], str), "invalid-rule")
        key, value = rule
        try:
            threshold = Fraction(value)
        except (ValueError, ZeroDivisionError):
            raise ValueError("invalid-threshold") from None
        check(0 <= threshold <= 1, "invalid-threshold")
        bounds = rates[key]["range"]
        status = "unavailable"
        if bounds:
            lo, hi = map(Fraction, bounds)
            status = "met" if lo >= threshold else "below" if hi < threshold else "uncertain"
        return dict(rate=key, threshold=str(threshold), status=status)

    expected = None
    if projected_screens is not None and screened:
        expected = str(Fraction(projected_screens*enrolled, screened))
    return dict(counts=counts, unassessed=unassessed, rates=rates, planned=compare(planned),
                exploratory=compare(exploratory), projectedScreens=projected_screens,
                expectedIfYieldUnchanged=expected, claims=[], promotionEligible=False)
