"""Offline sensitivity analysis for geography in bibliometric counts.

Input is already resolved by a curator. An occurrence in correspondents
represents one author with one unambiguous country. An occurrence in
affiliations represents a country of an affiliation on the publication.
No names, titles, addresses, inferred countries or automatic entity matching.
"""
from collections import Counter, defaultdict
from fractions import Fraction

from paired import check


def _labels(values):
    check(isinstance(values, list) and all(isinstance(x, str) and x and x.strip() == x
                                            for x in values), "unresolved-label")
    return values


def _publication(row):
    check(isinstance(row, dict) and set(row) == {"publication", "affiliations", "correspondents"},
          "unexpected-fields")
    key = _labels([row["publication"]])[0]
    countries = frozenset(_labels(row["affiliations"]))
    correspondents = tuple(sorted(_labels(row["correspondents"])))
    check(set(correspondents) <= countries, "correspondent-outside-affiliations")
    return key, (countries, correspondents)


def country_credit(rows):
    """Compare three definitions on the same complete cases, with separate coverage.

    Repeated publication identifiers with conflicting inputs are unresolved.
    No empty slice or partial metadata can create a credit of zero for a country.
    Every credit is exact and ties stay ties. The rank shown is competition rank.
    """
    seen = defaultdict(set)
    count = 0
    for row in rows:
        key, data = _publication(row)
        seen[key].add(data)
        count += 1
    full, by_country, by_author = Counter(), Counter(), Counter()
    excluded = {}
    included = []
    for key in sorted(seen):
        versions = seen[key]
        if len(versions) > 1:
            excluded[key] = "conflicting-records"
            continue
        countries, correspondents = next(iter(versions))
        if not countries or not correspondents:
            excluded[key] = "missing-correspondents" if countries else "missing-affiliations"
            continue
        included.append(key)
        for country in countries:
            full[country] += 1
            by_country[country] += Fraction(1, len(countries))
        for country in correspondents:
            by_author[country] += Fraction(1, len(correspondents))
    check(sum(by_country.values()) == sum(by_author.values()) == len(included), "credit-not-conserved")

    def table(credits):
        # The set of countries is small. Include observed participation with
        # zero corresponding-author credit explicitly, distinct from no data.
        by_rank = Counter(credits[country] for country in full)
        rank = {}
        pos = 1
        for score in sorted(by_rank, reverse=True):
            rank[score] = pos
            pos += by_rank[score]
        return {k: dict(credit=str(credits[k]), rank=rank[credits[k]]) for k in sorted(full)}

    return dict(records=count, publications=len(seen), included=included, excluded=excluded,
                status="measured" if included else "no-data",
                participation=table(full), countryFraction=table(by_country),
                correspondentFraction=table(by_author), claims=[], promotionEligible=False)
