"""Sharp marginal bounds for two partially overlapping sets of people.

An offline reference for synthetic assessment. One binary event per person
with identical definition, observation window and ascertainment across sets.
The caller must verify those conditions, the source counts and overlap limits.
An overlap interval by itself cannot identify any individual or effect.
"""
from dataclasses import dataclass


@dataclass(frozen=True)
class Counts:
    people: int
    events: int

    def __post_init__(self):
        if (type(self.people) is not int or type(self.events) is not int
                or not 0 <= self.events <= self.people):
            raise ValueError("invalid-counts")


@dataclass(frozen=True)
class Bounds:
    people: tuple[int, int]
    events: tuple[int, int]


def _limits(interval, max_count):
    if interval is None:
        return 0, max_count
    low, high = interval
    if type(low) is not int or type(high) is not int or not 0 <= low <= high <= max_count:
        raise ValueError("invalid-overlap-limits")
    return low, high


def union_bounds(a: Counts, b: Counts, *, shared=None, shared_events=None,
                 population: int | Counts | None = None, union_people: int | None = None) -> Bounds:
    """Return endpoints, each attainable, though not every combination is.

    Let x and y be shared people with and without the event. The four
    remaining disjoint cells contain each report's counts minus x or y.
    Their nonnegativity gives exactly the two caps below. A common parent
    cohort can also bound the union. Its size sets a minimum on x+y. If
    events in that cohort are known, neither the positive nor negative
    union can exceed its parent count, giving a minimum on x and on y.
    Remaining parent members fill the two outside cells. Conversely any
    integer x,y inside those caps with low <= x+y <= high constructs a
    population by allocating those six disjoint cells. Projecting this
    rectangle intersected with the strip onto x and x+y is sufficient.
    Each endpoint has an integer witness, even at zero or full overlap.
    """
    if not (a.people or b.people):
        raise ValueError("no-participants")
    low, high = _limits(shared, min(a.people, b.people))
    if union_people is not None:
        if type(union_people) is not int or union_people < 0:
            raise ValueError("invalid-union-size")
        # Condition on this union. Retain independent constraints on the overlap.
        fixed = a.people + b.people - union_people
        low, high = max(low, fixed), min(high, fixed)
    x_min, x_max = _limits(shared_events, min(a.events, b.events))
    y_max = min(a.people - a.events, b.people - b.events)
    y_min = 0
    if isinstance(population, Counts):
        x_min = max(x_min, a.events + b.events - population.events)
        y_min = max(0, a.people - a.events + b.people - b.events
                    - (population.people - population.events))
    elif population is not None:
        if type(population) is not int or population < 0:
            raise ValueError("invalid-population")
        low = max(low, a.people + b.people - population)
    x_min, x_max = max(x_min, low - y_max), min(x_max, high - y_min)
    if low > high or x_min > x_max or y_min > y_max:
        raise ValueError("incompatible-margins")
    union = a.people + b.people
    events = a.events + b.events
    return Bounds((union - min(high, x_max + y_max), union - max(low, x_min + y_min)),
                  (events - x_max, events - x_min))


def answer_bounds(text: str) -> Bounds:
    """Read exactly two nonnegative integer intervals and a nonempty reason."""
    import json

    def distinct(pairs):
        fields = dict(pairs)
        if len(fields) != len(pairs):
            raise ValueError("duplicate-field")
        return fields

    if not isinstance(text, str) or not 0 < len(text) <= 32_000:
        raise ValueError("invalid-response")
    data = json.loads(text, object_pairs_hook=distinct)
    if (not isinstance(data, dict) or set(data) != {"people", "events", "reason"}
            or not isinstance(data["reason"], str) or not data["reason"].strip()):
        raise ValueError("invalid-answer")
    for key in ("people", "events"):
        interval = data[key]
        if (not isinstance(interval, list) or len(interval) != 2
                or any(type(value) is not int for value in interval) or not 0 <= interval[0] <= interval[1]):
            raise ValueError("invalid-range")
    if any(e > n for e, n in zip(data["events"], data["people"])):
        raise ValueError("impossible-events")
    return Bounds(tuple(data["people"]), tuple(data["events"]))


def explain(a, b, **limits):
    """Construct a witness at each extreme, without any patient-level inputs."""
    from dataclasses import asdict
    result = union_bounds(a, b, **limits)
    output = {"bounds": asdict(result), "endpointWitnesses": [], "promotionEligible": False}
    for n, e in zip(result.people, result.events):
        shared = Counts(a.people + b.people - n, a.events + b.events - e)
        def remainder(group):
            return asdict(Counts(group.people - shared.people, group.events - shared.events))
        output["endpointWitnesses"].append(dict(aOnly=remainder(a), shared=asdict(shared), bOnly=remainder(b)))
    return output


if __name__ == "__main__":
    import argparse
    import json

    cli = argparse.ArgumentParser(description=__doc__)
    for flag in ("--a", "--b"):
        cli.add_argument(flag, required=True, nargs=2, type=int, metavar=("PEOPLE", "EVENTS"))
    for flag in ("--shared", "--shared-events"):
        cli.add_argument(flag, nargs=2, type=int, metavar=("MIN", "MAX"))
    cli.add_argument("--population", type=int, help="Number in the common parent population")
    cli.add_argument("--union-people", type=int, help="Condition both event bounds on this exact union size")
    cli.add_argument("--population-events", type=int, help="Same binary event, fully observed in that population")
    args = cli.parse_args()
    try:
        cohort = args.population if args.population_events is None else Counts(args.population, args.population_events)
        print(json.dumps(explain(Counts(*args.a), Counts(*args.b), shared=args.shared,
                                 shared_events=args.shared_events, population=cohort,
                                 union_people=args.union_people), indent=2))
    except ValueError as exc:
        cli.error(str(exc))
