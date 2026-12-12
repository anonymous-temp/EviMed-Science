"""Property tests for the public-source connectors (audit 1210, lane mcp).

W2-1  one 2x2 universe for a dated signal
W2-2a the signal rule is the managed engine's; a zero cell follows the named correction
CL-52 the off-label / drug-assessment composite never turns free text into a record filter
Plus the arithmetic of the disproportionality metrics themselves.
"""

import datetime
import math
import pathlib
import sys
import unittest
from unittest import mock

from hypothesis import example, given, settings, strategies as st

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import disproportionality
import public_sources as sources


SETTINGS = settings(max_examples=200, deadline=None)
cells = st.integers(min_value=1, max_value=50_000)
dates = st.dates(min_value=datetime.date(2004, 1, 1), max_value=datetime.date(2026, 12, 1))


class DisproportionalityArithmetic(unittest.TestCase):
    @SETTINGS
    @given(st.integers(1, 2000), st.integers(1, 2000))
    @example(7, 13)
    def test_independence_gives_ratios_of_one_and_ic_of_zero(self, drug_share, event_share):
        # Build an exactly independent table: a:b = c:d  (a*d = b*c).
        a, b = drug_share, drug_share * 3
        c, d = event_share, event_share * 3
        metrics = disproportionality.contingency_metrics(a, b, c, d)
        self.assertTrue(math.isclose(metrics["ror"], 1.0, rel_tol=1e-9))
        self.assertTrue(math.isclose(metrics["prr"], 1.0, rel_tol=1e-9))
        self.assertTrue(math.isclose(metrics["crudeIc"], 0.0, abs_tol=1e-9))
        self.assertTrue(math.isclose(metrics["chiSquared"], 0.0, abs_tol=1e-6))
        self.assertFalse(metrics["signal"]["isSignal"])
        self.assertFalse(metrics["zeroCellCorrection"]["applied"])

    @SETTINGS
    @given(cells, cells, cells, cells)
    @example(10, 90, 40, 860)
    def test_intervals_contain_their_estimates_and_are_ordered(self, a, b, c, d):
        metrics = disproportionality.contingency_metrics(a, b, c, d)
        for estimate, interval in (("ror", "ror95CI"), ("prr", "prr95CI")):
            low, high = metrics[interval]
            self.assertTrue(0 < low <= metrics[estimate] <= high, (estimate, low, metrics[estimate], high))
        self.assertGreaterEqual(metrics["chiSquared"], metrics["chiSquaredYates"] - 1e-9)
        self.assertGreaterEqual(metrics["chiSquaredYates"], 0)

    @SETTINGS
    @given(cells, cells, cells, cells)
    def test_the_signal_is_the_managed_engines_rule(self, a, b, c, d):
        metrics = disproportionality.contingency_metrics(a, b, c, d)
        expected = a >= 3 and (metrics["ror95CI"][0] > 1 or (metrics["prr"] >= 2 and metrics["chiSquaredYates"] >= 4))
        self.assertEqual(metrics["signal"]["isSignal"], expected)
        if a < 3:
            self.assertFalse(metrics["signal"]["isSignal"], "fewer than three reports is never a signal")

    @SETTINGS
    @given(st.integers(0, 3), st.integers(0, 3), st.integers(0, 3), st.integers(0, 3))
    @example(0, 5, 4, 100)
    def test_a_zero_cell_adds_one_half_to_every_cell_and_says_so(self, a, b, c, d):
        if min(a + b, c + d, a + c, b + d) == 0:
            with self.assertRaises(ValueError):
                disproportionality.contingency_metrics(a, b, c, d)
            return
        metrics = disproportionality.contingency_metrics(a, b, c, d)
        self.assertEqual(metrics["cells"], {"a": a, "b": b, "c": c, "d": d}, "the reported cells stay the observed ones")
        applied = 0 in (a, b, c, d)
        self.assertEqual(metrics["zeroCellCorrection"]["applied"], applied)
        if applied:
            self.assertIn("0.5", metrics["zeroCellCorrection"]["rule"])
            corrected = disproportionality.contingency_metrics(a + 0.5, b + 0.5, c + 0.5, d + 0.5)
            self.assertTrue(math.isclose(metrics["ror"], corrected["ror"], rel_tol=1e-12))
            self.assertTrue(math.isfinite(metrics["ror"]) and metrics["ror"] > 0)
        self.assertFalse(metrics["signal"]["isSignal"] and a < 3, "an observed joint count below three is never a signal")


class OneUniverseForADatedSignalW21(unittest.TestCase):
    @SETTINGS
    @given(st.integers(1, 500), st.integers(0, 4000), st.integers(0, 4000), st.integers(0, 100_000), st.one_of(st.none(), dates),
           st.one_of(st.none(), dates))
    @example(10, 90, 40, 860, datetime.date(2019, 1, 1), datetime.date(2020, 12, 31))
    def test_W2_1_all_four_counts_carry_the_same_window_and_the_cells_are_one_table(self, a, b, c, rest, date_from, date_to):
        drug_total, event_total, total = a + b, a + c, a + b + c + rest
        issued = []

        def count(base, search=None):
            issued.append(search)
            has_drug = "medicinalproduct" in (search or "")
            has_event = "reactionmeddrapt" in (search or "")
            value = a if has_drug and has_event else drug_total if has_drug else event_total if has_event else total
            return value, "https://source.test/" + str(len(issued))

        arguments = {"drug": "observed drug", "adverseEvent": "observed event"}
        if date_from:
            arguments["dateFrom"] = date_from.isoformat()
        if date_to:
            arguments["dateTo"] = date_to.isoformat()
        windowed = bool(date_from or date_to)
        with mock.patch.object(sources, "_openfda_total", side_effect=count):
            result = sources.adr_signal(arguments)
        self.assertEqual(len(issued), 4)
        clause = sources._date_clause(arguments)
        for search in issued:
            if windowed:
                self.assertIn(clause, search or "")
            else:
                self.assertTrue(search is None or "receivedate" not in search)
        # the window is applied to all four counts and says so
        scope = result["data"]["countScope"]
        self.assertEqual(scope["windowAppliesTo"], "all four counts" if windowed else None)
        self.assertEqual(result["data"]["cells"], {"a": a, "b": b, "c": c, "d": rest})
        self.assertEqual(sum(result["data"]["cells"].values()), total)


class CompositeNeverFiltersByFreeTextCL52(unittest.TestCase):
    @SETTINGS
    @given(st.text(min_size=1, max_size=40).filter(lambda value: value.strip()),
           st.text(min_size=1, max_size=80).filter(lambda value: value.strip()))
    @example("左乙拉西坦", "adjunctive therapy for refractory focal seizures in children")
    def test_CL_52_the_drug_and_the_use_are_query_terms_and_never_a_record_filter(self, drug, use):
        record = {"id": "r1", "title": "Epilepsy, Partial: a trial", "url": "https://example.org/r1"}
        result = {"status": "success", "data": {"items": [record]}, "sources": [{"id": "r1", "source": "s", "url": "https://example.org/r1"}], "warnings": []}
        seen = {}

        def tool(name):
            def call(arguments):
                seen[name] = arguments
                return result
            return call

        with mock.patch.object(sources, "labels", tool("labels")), mock.patch.object(sources, "guideline", tool("guideline")), \
             mock.patch.object(sources, "trials", tool("trials")), mock.patch.object(sources, "literature", tool("literature")):
            composite = sources._composite({"drug": drug, "proposedUse": use}, "offlabel-evidence-packet")
        for name in ("guideline", "trials", "literature"):
            self.assertNotIn("requiredConcepts", seen[name])
            self.assertNotIn("requiredTitleConcepts", seen[name])
            self.assertIn(drug, seen[name]["query"])
        # every record the searches returned reaches the model: the model reads the titles and judges relevance
        self.assertEqual(composite["data"]["trials"], [record])
        self.assertEqual(composite["data"]["literature"], [record])
        self.assertEqual(composite["data"]["guidelines"], [record])


class RepeatedLookupsAreCachedB13(unittest.TestCase):
    @SETTINGS
    @given(st.lists(st.tuples(st.sampled_from("abcdefgh"), st.integers(0, 5)), min_size=1, max_size=60), st.integers(1, 5))
    def test_B13_the_cache_is_bounded_serves_copies_and_expires(self, operations, capacity):
        now = [0.0]
        cache = sources.UrlCache(capacity=capacity, ttl_seconds=10, clock=lambda: now[0])
        for key, step in operations:
            now[0] += step
            cache.put(key, {"value": [key]})
            self.assertLessEqual(len(cache._items), capacity)
            got = cache.get(key)
            self.assertEqual(got, {"value": [key]})
            got["value"].append("mutated")
            self.assertEqual(cache.get(key), {"value": [key]}, "a caller's edit never reaches the next caller")
        now[0] += 11
        self.assertTrue(all(cache.get(key) is None for key in "abcdefgh"), "entries expire")

    def test_B13_a_repeated_pmid_lookup_is_fetched_once_and_a_failure_is_never_cached(self):
        url = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=1"
        sources._NCBI_JSON_CACHE._items.clear()
        calls = []

        def fetch(requested, **kwargs):
            calls.append(requested)
            if len(calls) == 1:
                raise sources.PublicSourceError("public_source_unavailable", "down", True)
            return {"result": {"1": {"title": "t"}}}

        with mock.patch.object(sources, "_get_json", side_effect=fetch), mock.patch.object(sources.time, "sleep"):
            first = sources._ncbi_get_json(url)      # the failure is retried, then answered
            second = sources._ncbi_get_json(url)
        self.assertEqual(first, second)
        self.assertEqual(len(calls), 2, "one failed attempt, one answer; the repeat came from the cache")
        with mock.patch.object(sources, "_get_json", side_effect=sources.PublicSourceError("public_source_unavailable", "down", False)):
            sources._NCBI_JSON_CACHE._items.clear()
            for _ in range(2):
                with self.assertRaises(sources.PublicSourceError):
                    sources._ncbi_get_json(url)
        self.assertEqual(len(sources._NCBI_JSON_CACHE._items), 0, "a failure is not stored as an answer")


if __name__ == "__main__":
    unittest.main()
