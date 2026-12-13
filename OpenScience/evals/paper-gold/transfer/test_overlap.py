"""Independent finite enumeration of anonymized membership tables."""
import itertools
import unittest

from overlap import Bounds, Counts, explain, union_bounds


def enumerate_populations(a, b, limits, events):
    # Generate individual identities, then choose event-positive people in
    # each report independently. Only consistent assignments can be joined.
    possible = set()
    left = set(range(a.people))
    for size in range(limits[0], limits[1] + 1):
        right = set(range(a.people - size, a.people - size + b.people))
        for x in itertools.combinations(left, a.events):
            for y in itertools.combinations(right, b.events):
                if set(x) & right != set(y) & left:
                    continue
                if events and not events[0] <= len(set(x) & set(y)) <= events[1]:
                    continue
                possible.add((len(left | right), len(set(x) | set(y))))
    return possible


class OverlapTests(unittest.TestCase):
    def test_bounds_are_attainable_and_exhaust_all_small_populations(self):
        checked = infeasible = 0
        reports = [Counts(n, c) for n in range(5) for c in range(n + 1)]
        for a, b in itertools.product(reports, repeat=2):
            if a.people + b.people == 0:
                continue
            for interval in itertools.combinations_with_replacement(range(min(a.people, b.people) + 1), 2):
                for event_limits in [None, (0, 0), (0, min(a.events, b.events))]:
                    result = enumerate_populations(a, b, interval, event_limits)
                    if not result:
                        infeasible += 1
                        with self.assertRaisesRegex(ValueError, "incompatible"):
                            union_bounds(a, b, shared=interval, shared_events=event_limits)
                        continue
                    checked += 1
                    n, e = zip(*result)
                    target = Bounds((min(n), max(n)), (min(e), max(e)))
                    for left, right in [(a, b), (b, a)]:
                        self.assertEqual(union_bounds(left, right, shared=interval, shared_events=event_limits),
                                         target)
        self.assertGreater(checked, 1000)
        self.assertGreater(infeasible, 100)

    def test_known_shared_people_do_not_identify_shared_outcomes(self):
        a, b = Counts(80, 10), Counts(60, 9)
        self.assertEqual(union_bounds(a, b, shared=(12, 12)), Bounds((128, 128), (10, 19)))
        self.assertEqual(union_bounds(a, b, shared=(12, 12), shared_events=(3, 3)),
                         Bounds((128, 128), (16, 16)))
        self.assertEqual(union_bounds(a, b, shared=(0, 0)), Bounds((140, 140), (19, 19)))
        self.assertEqual(union_bounds(a, a, shared=(80, 80)), Bounds((80, 80), (10, 10)))

    def test_almost_all_positive_forces_overlap_even_without_a_shared_event_count(self):
        a, b = Counts(100, 98), Counts(90, 88)
        self.assertEqual(union_bounds(a, b, shared=(60, 60)), Bounds((130, 130), (126, 128)))
        with self.assertRaisesRegex(ValueError, "incompatible"):
            union_bounds(a, b, shared=(60, 60), shared_events=(0, 0))

    def test_invalid_empty_and_impossible_are_distinct_from_zero_events(self):
        for n, e in [(True, 1), (2, False), (3.0, 1), (5, -1), (5, 6), (-1, 0)]:
            with self.assertRaisesRegex(ValueError, "invalid-counts"):
                Counts(n, e)
        with self.assertRaisesRegex(ValueError, "no-participants"):
            union_bounds(Counts(0, 0), Counts(0, 0))
        for bounds in [(2, 1), (-1, 2), (0, 3), (False, 2)]:
            with self.assertRaisesRegex(ValueError, "invalid-overlap"):
                union_bounds(Counts(2, 0), Counts(5, 1), shared=bounds)
        self.assertEqual(union_bounds(Counts(3, 0), Counts(2, 0)), Bounds((3, 5), (0, 0)))

    def test_an_interval_answer_cannot_pass_with_a_single_lucky_endpoint(self):
        from overlap import answer_bounds
        text = '{"people":[120,120],"events":[30,50],"reason":"Control"}'
        self.assertEqual(answer_bounds(text), Bounds((120, 120), (30, 50)))
        for value in ("30", "null", "[30]", "[30,30,50]", "[30,50.0]", "[false,50]", "[50,30]",
                      "[-1,50]", "[30,121]", "[30,50],\"events\":[30,50]"):
            with self.assertRaises(ValueError):
                answer_bounds(text.replace("[30,50]", value))
        for other in [text + text, text.replace("Control", ""), "Comment " + text]:
            with self.assertRaises(ValueError):
                answer_bounds(other)

    def test_parent_margins_are_hard_constraints_not_extra_observations(self):
        # Restrict person-by-person solutions after constructing them. A union
        # embeds in a parent iff the remaining people can supply the deficit.
        reports = [Counts(n, c) for n in range(1, 4) for c in range(n + 1)]
        feasible = impossible = 0
        for a, b in itertools.product(reports, repeat=2):
            common = min(a.people, b.people)
            for overlap in [(0, common), (common, common), (0, 0)]:
                solutions = enumerate_populations(a, b, overlap, None)
                for size in range(6):
                    for parent in [size, *(Counts(size, k) for k in range(size + 1))]:
                        valid = [(n, e) for n, e in solutions if n <= size
                                 and (isinstance(parent, int) or 0 <= parent.events - e <= size - n)]
                        if not valid:
                            impossible += 1
                            with self.assertRaisesRegex(ValueError, "incompatible"):
                                union_bounds(a, b, shared=overlap, population=parent)
                            continue
                        feasible += 1
                        ns, es = zip(*valid)
                        receipt = explain(a, b, shared=overlap, population=parent)
                        for witness in receipt["endpointWitnesses"]:
                            u = sum(cell["people"] for cell in witness.values())
                            e = sum(cell["events"] for cell in witness.values())
                            self.assertIn((u, e), valid)
                            for label, report in [("aOnly", a), ("bOnly", b)]:
                                for field in ("people", "events"):
                                    self.assertEqual(witness[label][field] + witness["shared"][field],
                                                     getattr(report, field))
                        self.assertEqual(union_bounds(a, b, shared=overlap, population=parent),
                                         Bounds((min(ns), max(ns)), (min(es), max(es))))
        self.assertGreater(min(feasible, impossible), 1000)

    def test_a_registry_constraint_can_make_an_unidentified_sum_exact(self):
        # The later small sample may contain people missed at the first cutoff.
        a, b = Counts(122, 31), Counts(40, 14)
        self.assertEqual(union_bounds(a, b, shared=(34, 34)), Bounds((128, 128), (31, 37)))
        self.assertEqual(union_bounds(a, b, shared=(34, 34), population=Counts(130, 33)),
                         Bounds((128, 128), (31, 33)))
        self.assertEqual(union_bounds(a, b, shared=(32, 32), population=Counts(130, 33)),
                         Bounds((130, 130), (33, 33)))
        # Shared controls from the same finite parent need not be nested.
        c, d = Counts(48, 9), Counts(52, 11)
        self.assertEqual(union_bounds(c, d, population=56), Bounds((52, 56), (11, 15)))
        self.assertEqual(union_bounds(c, d, shared=(48, 48), population=56), Bounds((52, 52), (11, 11)))

    def test_fixed_union_size_rules_out_unattainable_endpoint_combinations(self):
        a, b = Counts(48, 9), Counts(52, 11)
        for size in range(52, 57):
            self.assertEqual(union_bounds(a, b, population=56, union_people=size),
                             Bounds((size, size), (11, 11 + size - 52)))
        for size in [51, 57]:
            with self.assertRaisesRegex(ValueError, "incompatible"):
                union_bounds(a, b, population=56, union_people=size)
        for size in [False, 52.0, -1]:
            with self.assertRaisesRegex(ValueError, "invalid-union"):
                union_bounds(a, b, union_people=size)
        # A proposed union cannot replace a known overlap constraint.
        with self.assertRaisesRegex(ValueError, "incompatible"):
            union_bounds(a, b, shared=(48, 48), union_people=56)
        for people in range(1, 6):
            for events in range(people + 1):
                for first, second in itertools.product(range(people + 1), repeat=2):
                    a, b = Counts(people, first), Counts(people, second)
                    possible = enumerate_populations(a, b, (0, people), (0, events))
                    for size in range(people, 2 * people + 1):
                        valid = {e for n, e in possible if n == size}
                        if not valid:
                            with self.assertRaisesRegex(ValueError, "incompatible"):
                                union_bounds(a, b, shared_events=(0, min(events, first, second)), union_people=size)
                        else:
                            result = union_bounds(a, b, shared_events=(0, min(events, first, second)), union_people=size)
                            self.assertEqual(set(range(result.events[0], result.events[1] + 1)), valid)
