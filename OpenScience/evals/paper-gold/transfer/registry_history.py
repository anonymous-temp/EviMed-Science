"""Reconstruct a dated registry screen from adjudicated, public version records.

The caller supplies stable study and registry IDs and an explicit definition of
which registry states count as ongoing. "posted" is when a version became
public. "assessed" is the status date it reports. A new version cannot rewrite
an earlier screen. A fresh registry search cannot make an old assessment fresh.
"""
from collections import defaultdict
from datetime import date

from paired import check


def _date(value):
    check(isinstance(value, str), "invalid-date")
    try:
        parsed = date.fromisoformat(value)
    except ValueError:
        raise ValueError("invalid-date") from None
    check(parsed.isoformat() == value, "invalid-date")
    return parsed


def registry_history(versions, *, cutoff, searched_through, status_since=None):
    """Count groups once after resolving version history within each registry.

    'ongoing' means the latest posted version meets the stated screen's status
    definition. 'ended' includes terminated studies in this input vocabulary.
    Results, relevance, and verification of underlying status are separate.
    Insufficiently recent or conflicting evidence gets no inferred resolution.
    """
    cutoff = _date(cutoff)
    through = _date(searched_through)
    floor = _date(status_since) if status_since is not None else None
    check(floor is None or floor <= cutoff, "reversed-window")
    latest, identities = {}, defaultdict(set)
    for v in versions:
        check(isinstance(v, dict), "invalid-version")
        posted = _date(v.get("posted"))
        if posted > min(cutoff, through):
            continue
        key, study = v.get("registry"), v.get("study")
        check(all(isinstance(s, str) and s and s == s.strip() for s in (key, study)), "invalid-identity")
        status = v.get("status")
        check(status in ("ongoing", "ended", "unknown"), "invalid-status")
        assessed = _date(v["assessed"]) if v.get("assessed") is not None else None
        check(assessed is None or assessed <= posted, "future-assessment")
        identities[key].add(study)
        if key not in latest or posted > latest[key][0]:
            latest[key] = (posted, set())
        if posted == latest[key][0]:
            latest[key][1].add((assessed, status))

    groups = defaultdict(dict)
    for key, (_, versions_at_date) in sorted(latest.items()):
        check(len(identities[key]) == 1, "conflicting-study-identity")
        study = next(iter(identities[key]))
        if len(versions_at_date) > 1:
            state = "conflict"
        else:
            assessed, state = next(iter(versions_at_date))
            if assessed is None:
                state = "undated"
            elif floor and assessed < floor:
                state = "stale"
        groups[study][key] = state

    summary = dict(ongoing=[], ended=[], unresolved=[])
    for study, evidence in sorted(groups.items()):
        states = set(evidence.values())
        state = "ongoing" if states == {"ongoing"} else "ended" if states == {"ended"} else "unresolved"
        summary[state].append(study)
    return dict(cutoff=cutoff.isoformat(), searchedThrough=through.isoformat(), statusSince=status_since,
                coverage="partial" if through < cutoff else "as-of-cutoff",
                status="recorded" if groups else "no-data", registries=len(latest), studies=len(groups),
                evidence=dict(groups), **summary, claims=[], promotionEligible=False)
